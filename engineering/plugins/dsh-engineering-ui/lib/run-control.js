import { randomUUID } from 'node:crypto';

// The trigger and display copy are independent of the native question and its answers.
export const startupPause = {
  questionId: 'engineering_startup_parallel',
  title: '① 并行策略',
  text: '① 并行策略（D / E）\nD = 部分小屋并行（按波次分批启动）\nE = 单小屋串联（一次一个房间，完成后开下一个）',
};

const stopMessage =
  '按照用户提示，目前立马停止所有的任务，并且做好你目前的会话的善后工作，不能影响目前正在进行的插件的运行情况。请勿启动新任务或委派新子代理。';

function isStartupQuestion(question) {
  if (question.intent) return false;
  if (question.id === startupPause.questionId) return true;
  // Older workflow instructions did not supply a stable question ID.
  return [question.header, question.question].some(text => /^\s*①\s*并行策略/.test(text ?? ''))
    && ['D', 'E'].every(letter => question.options?.some(({ label }) =>
      label === letter || (label.startsWith(letter) && /^[\s=（(:：]/.test(label[1] ?? ''))));
}

export function createRunControl(ctx, { isEngineering, makeMessage }) {
  const pauses = new Map();
  const safeStops = new WeakSet();
  const signals = new WeakMap();
  const externalRuns = new Set();
  let stopping;

  async function beforeQuestion(request, next) {
    const { agent, signal, questions } = request;
    if (!agent || request.wait || signal?.aborted || agent.session?.header?.origin === 'subagent'
      || !questions.some(isStartupQuestion) || !isEngineering(agent)) return next();
    if (safeStops.has(agent)) throw new Error('用户已要求安全停止');
    const sessionId = agent.id;
    const existing = pauses.get(sessionId);
    if (existing?.agent === agent) {
      await existing.promise;
    } else {
      existing?.reject(new Error('会话已重新打开'));
      const { promise, resolve, reject } = Promise.withResolvers();
      const pause = {
        agent, promise, resolve, reject,
        view: { id: randomUUID(), title: startupPause.title, text: startupPause.text },
      };
      const abort = () => reject(signal.reason ?? new Error('会话已停止'));
      pauses.set(sessionId, pause);
      signal?.addEventListener('abort', abort, { once: true });
      try {
        await promise;
      } finally {
        signal?.removeEventListener('abort', abort);
        if (pauses.get(sessionId) === pause) pauses.delete(sessionId);
      }
    }
    signal?.throwIfAborted();
    if (safeStops.has(agent)) throw new Error('用户已要求安全停止');
    return next();
  }

  function confirm(sessionId, id) {
    const pause = pauses.get(sessionId);
    if (!pause || pause.view.id !== id) return false;
    pauses.delete(sessionId);
    pause.resolve();
    return true;
  }

  function safeStop() {
    let sent = 0;
    let alreadySent = 0;
    let failed = 0;
    for (const agent of ctx.agents.list()) {
      if (agent.status !== 'running' || signals.get(agent)?.aborted) continue;
      if (safeStops.has(agent)) {
        alreadySent++;
        continue;
      }
      safeStops.add(agent);
      try {
        // Non-waking delivery stays in this running turn and cannot open an idle conversation.
        agent.inject(makeMessage(stopMessage));
        sent++;
        pauses.get(agent.id)?.reject(new Error('用户已要求安全停止'));
      } catch {
        safeStops.delete(agent);
        failed++;
      }
    }
    return { sent, alreadySent, failed, external: externalRuns.size };
  }

  async function stopAll() {
    const agents = ctx.agents.list();
    const roots = agents.filter(agent => agent.session?.header?.origin !== 'subagent');
    const active = agents.filter(agent => agent.status === 'running').length + externalRuns.size;
    // Close descendant admission before cancelling the root turns. The host drains
    // every managed activation by tree root, including external providers.
    const drain = (async () => ctx.subagents.drainDescendants(roots))();
    let failed = 0;
    for (const agent of agents) {
      try {
        agent.cancel({ kind: 'user' });
      } catch {
        failed++;
      }
    }
    const results = await Promise.allSettled([drain, ...agents.map(async agent => agent.whenIdle())]);
    failed += results.filter(result => result.status === 'rejected').length;
    return { active, failed };
  }

  return {
    beforeQuestion,
    pending: sessionId => pauses.get(sessionId)?.view ?? null,
    confirm,
    safeStop: () => stopping ? null : safeStop(),
    immediateStop() {
      if (!stopping) stopping = stopAll().finally(() => { stopping = undefined; });
      return stopping;
    },
    isSafeStopping: agent => safeStops.has(agent),
    recordStep: ({ agent, signal }) => { if (agent && signal) signals.set(agent, signal); },
    recordStatus: ({ agent, status }) => {
      if (status === 'idle') {
        safeStops.delete(agent);
        signals.delete(agent);
      }
    },
    recordExternalStart: info => { if (info.local === false) externalRuns.add(info.runId); },
    recordExternalEnd: info => externalRuns.delete(info.runId),
    dispose() {
      // Hot reload resumes the original question when the agent is still live.
      for (const pause of pauses.values()) pause.resolve();
      pauses.clear();
      externalRuns.clear();
    },
  };
}
