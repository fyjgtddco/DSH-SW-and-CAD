import { randomUUID } from 'node:crypto';

// The trigger and display copy are independent of the native question and its answers.
export const startupPause = {
  questionId: 'engineering_startup_parallel',
  title: '请认真核实AI生成结果！AI也会有错误！请认真核实，并签上你的名字',
  text: '① 并行策略（D / E）\nD = 部分小屋并行（按波次分批启动）\nE = 单小屋串联（一次一个房间，完成后开下一个）',
};

const stopMessage =
  '按照用户提示，目前立马停止所有的任务，并且做好你目前的会话的善后工作，不能影响目前正在进行的插件的运行情况。请勿启动新任务或委派新子代理。';

/**
 * ══ 【BUG 修复 · 现场 2026-12-01】工程模式的「停止任务」不得波及别的会话 ═══════
 *
 * 现场（用户原话）：
 *   「工程模式的停止任务会导致一整个 DSH 的任务都停掉，改成只能停掉对于对话的任务」。
 *   我这一轮的会话就是这么被误停的（两个调查子代理在跑，点了个停止，全没了）。
 *
 * 根因（两处都是"对整个进程动手"，与工程模式毫无关系）：
 *   ① safeStop()：遍历 **ctx.agents.list()** —— 那是 DSH 里**所有会话**
 *      （所有标签页、所有普通对话、别人的子代理都在里面），逐个 inject 停止指令。
 *   ② stopAll()：同样遍历所有 agent 逐个 cancel，并且对**所有根会话**
 *      （`roots = agents.filter(origin !== 'subagent')`）无条件调
 *      `ctx.subagents.drainDescendants(roots)` —— 这等于把整个宿主的
 *      子代理派生通道全部关闭一次。
 *   用户点的是"停掉这个工程任务"，实际效果是"停掉整个 DSH"。
 *
 * 正确边界（**这就是本次修复的核心**）：
 *   · 停止只能作用于【发起停止的那个根会话】及其【派生出来的子代理树】；
 *   · 判定"属于同一棵会话树"的口径与工具门完全一致：沿 parentSession 上溯，
 *     能追到该根会话的就是自己人；
 *   · 其它会话（别的标签页、普通对话、别人的子代理）**一个都不许碰**。
 *     它们既不该被 cancel，也不该被 drainDescendants 牵连。
 *
 * ⚠️ 为什么不能用 isEngineering() 来筛：子代理会话的 header 未必带
 *   agentPreset（七阶段二级角色的 header 只有 parentSession），
 *   用预设筛会漏掉真正要停的子代理，于是任务停不干净 —— 那比误停更难查。
 *   所以这里用【谱系】而不是【预设】做边界：先由调用方给出根会话，
 *   再把整棵树算出来。
 */
function sessionTreeOf(agents, rootId) {
  const id = String(rootId ?? '');
  if (!id) return null;
  const all = Array.isArray(agents) ? agents : [];
  const parentOf = agent => {
    const h = agent?.session?.header ?? {};
    const p = h.parentSession ?? agent?.parentSession ?? agent?.parentId ?? null;
    return p ? String(p) : null;
  };
  const tree = new Set([id]);
  // 迭代到不动点：agents.list() 不保证父在前，所以要多轮（深度通常很小）
  let grew = true;
  let guard = 0;
  while (grew && guard++ < 64) {
    grew = false;
    for (const agent of all) {
      const aid = String(agent?.id ?? agent?.session?.id ?? '');
      if (!aid || tree.has(aid)) continue;
      const p = parentOf(agent);
      if (p && tree.has(p)) { tree.add(aid); grew = true; }
    }
  }
  return tree;
}

export function isReviewSignature(signature) {
  const name = typeof signature === 'string' ? signature.trim() : '';
  return name.length <= 80 && /^\p{L}[\p{L}\p{M}]*(?:[ .·'’-]+\p{L}[\p{L}\p{M}]*)*\.?$/u.test(name);
}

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
  const externalTargets = new Map();
  let stopping;

  function open(agent, phase = 'ready') {
    const current = pauses.get(agent.id);
    if (current?.agent === agent) return current;
    current?.resolve();
    const { promise, resolve } = Promise.withResolvers();
    const pause = {
      agent, promise, resolve,
      view: { id: randomUUID(), title: startupPause.title, text: startupPause.text, phase },
    };
    pauses.set(agent.id, pause);
    return pause;
  }

  function dismiss(sessionId) {
    const pause = pauses.get(sessionId);
    if (!pause) return;
    pauses.delete(sessionId);
    pause.resolve();
  }

  async function wait(pause, signal) {
    const { agent } = pause;
    pause.view.phase = 'paused';
    const abort = () => {
      if (pauses.get(agent.id) === pause) dismiss(agent.id);
    };
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    try {
      await pause.promise;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
    signal?.throwIfAborted();
  }

  async function beforeQuestion(request, next) {
    const { agent, signal, questions } = request;
    if (!agent || request.wait || signal?.aborted || agent.session?.header?.origin === 'subagent'
      || !questions.some(isStartupQuestion) || !isEngineering(agent)) return next();
    if (safeStops.has(agent)) throw new Error('用户已要求安全终止任务');
    await wait(open(agent), signal);
    if (safeStops.has(agent)) throw new Error('用户已要求安全终止任务');
    return next();
  }

  /**
   * 只读判断「这次确认是否还成立」：会话还对得上、暂停还在、id 一致。
   *
   * ── 为什么需要它（2026-11-30 顺序修正）───────────────────────────────
   * 调用方（/run-control 的 confirm 分支）必须**先**判定"有没有对象可确认"，
   * 再要求签名。否则会话已切走时，调用方拿到的是"签名无效"（400/403），
   * 而它真正需要知道的是"状态变了，重读 status"（409）—— 两者处置完全不同。
   * 本函数不修改任何状态，仅供调用方排序使用；真正的放行仍走 confirm()。
   */
  function canConfirm(sessionId, id) {
    const pause = pauses.get(sessionId);
    return Boolean(pause && pause.view.id === id);
  }

  function confirm(sessionId, id) {
    const pause = pauses.get(sessionId);
    if (!pause || pause.view.id !== id) return false;
    dismiss(sessionId);
    return true;
  }

  /**
   * 安全停止（温和）：给【本会话树内】正在跑的会话注入停止指令。
   * 【BUG 修复 2026-12-01】必须限定在本会话树内，见文件头的说明。
   */
  function safeStop(rootId) {
    let sent = 0;
    let alreadySent = 0;
    let failed = 0;
    let skipped = 0;
    const all = ctx.agents.list();
    const tree = sessionTreeOf(all, rootId);
    if (!tree) return { sent, alreadySent, failed, skipped, scope: 'none', error: '缺少根会话 ID' };
    for (const agent of all) {
      const aid = String(agent?.id ?? agent?.session?.id ?? '');
      // ★ 只碰本会话树：别的标签页/普通对话/别人的子代理一律跳过。
      if (!tree.has(aid)) { skipped++; continue; }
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
        dismiss(agent.id);
      } catch {
        safeStops.delete(agent);
        failed++;
      }
    }
    return { sent, alreadySent, failed, skipped, scope: 'session-tree', rootSessionId: String(rootId), external: externalRuns.size };
  }

  /**
   * 强制停止：只取消【本会话树内】的会话，绝不关闭整棵子代理树的派生准入。
   * 【BUG 修复 2026-12-01】旧实现动的是全进程，等于停掉整个 DSH。
   * 【BUG 修复 2026-12-18】旧实现还在取消前调用 ctx.subagents.drainDescendants([root])。
   *   宿主 drainDescendants 会把 root 放进 SubagentManager.closingRoots，而 closingRoots
   *   只在【root agent 自己被 disposed】时才删除。强行终止并不会销毁 root 会话，于是
   *   root 还活着、整棵树的派生准入却被永久关闭：之后 startActivation / prompt 冷恢复
   *   一律抛 `subagent tree "<root>" is draining; the operation was not admitted`，
   *   工程分析插件每次 dispatch 都失败（现场 2026-12-18 机械臂任务 15:29 被强行终止，
   *   15:50 点「继续」后连续 6 次 dispatch_failed，只能重启 DSH）。
   *   停止只需要取消树内每个正在运行的会话（下方 cancel 循环，含所有子代理）；
   *   子代理回合结束由宿主自行结算回收，外部 provider 的运行用 interrupt 停止。
   *   ★ 不调用 drainDescendants：它唯一多做的事就是把 root 永久关闸。
   */
  async function stopAll(rootId) {
    const all = ctx.agents.list();
    const tree = sessionTreeOf(all, rootId);
    if (!tree) return { active: 0, failed: 0, scope: 'none', error: '缺少根会话 ID' };
    for (const id of [...pauses.keys()]) if (tree.has(String(id))) dismiss(id);
    const scoped = all.filter(agent => tree.has(String(agent?.id ?? agent?.session?.id ?? '')));
    const roots = scoped.filter(agent => String(agent?.id) === String(rootId));
    const rootIds = new Set(roots.map(agent => agent.id));
    const active = scoped.filter(agent => agent.status === 'running').length + externalRuns.size;
    // 外部 provider 的激活不在 agents.list() 里：按 childId 逐个 interrupt，只停这一个运行，
    // 不走 drainDescendants（后者会顺带把 root 记入 closingRoots）。
    for (const [runId, childId] of [...externalTargets]) {
      try { ctx.subagents?.interrupt?.(childId ?? runId, { kind: 'user' }); } catch { /* 已结束或已回收 */ }
    }
    let failed = 0;
    function cancel(agent) {
      try {
        agent.cancel({ kind: 'user' });
      } catch {
        failed++;
      }
    }
    // ★ 只取消本树的会话。
    for (const agent of scoped) cancel(agent);

    // A child stop notification can start a new turn after the first cancellation.
    // Start the timer now so a slow descendant drain cannot delay this second pass.
    async function cancelReactivatedRoots() {
      if (!rootIds.size) return;
      await new Promise(resolve => setTimeout(resolve, 3000));
      const reactivated = ctx.agents.list().filter(agent =>
        rootIds.has(agent.id) && agent.status === 'running'
          && agent.session?.header?.origin !== 'subagent');
      for (const agent of reactivated) cancel(agent);
      const results = await Promise.allSettled(reactivated.map(async agent => agent.whenIdle()));
      failed += results.filter(result => result.status === 'rejected').length;
    }

    const results = await Promise.allSettled([
      cancelReactivatedRoots(), ...scoped.map(async agent => agent.whenIdle()),
    ]);
    failed += results.filter(result => result.status === 'rejected').length;
    return { active, failed, scope: 'session-tree', rootSessionId: String(rootId),
      sessions: scoped.length };
  }

  return {
    beforeQuestion,
    openManual: agent => open(agent, agent.status === 'running' ? 'requested' : 'ready').view,
    async waitAtBoundary({ agent, signal }) {
      const pause = agent && pauses.get(agent.id);
      if (!pause || pause.agent !== agent) return;
      if (!isEngineering(agent)) dismiss(agent.id);
      else await wait(pause, signal);
    },
    pending: sessionId => pauses.get(sessionId)?.view ?? null,
    confirm,
    // 只读：调用方用它决定"先判 409 还是先判签名"，不改变状态。
    canConfirm,
    safeStop: rootId => stopping ? null : safeStop(rootId),
    immediateStop(rootId) {
      if (!stopping) stopping = stopAll(rootId).finally(() => { stopping = undefined; });
      return stopping;
    },
    isSafeStopping: agent => safeStops.has(agent),
    recordStep: ({ agent, signal }) => { if (agent && signal) signals.set(agent, signal); },
    recordStatus: ({ agent, status }) => {
      if (status === 'idle') {
        safeStops.delete(agent);
        signals.delete(agent);
        const pause = pauses.get(agent.id);
        if (pause?.agent === agent && pause.view.phase === 'requested') pause.view.phase = 'ready';
      }
    },
    recordExternalStart: info => {
      if (info.local === false) {
        externalRuns.add(info.runId);
        if (info.id) externalTargets.set(info.runId, info.id);
      }
    },
    recordExternalEnd: info => { externalRuns.delete(info.runId); externalTargets.delete(info.runId); },
    dispose() {
      // Hot reload resumes the original question when the agent is still live.
      for (const pause of pauses.values()) pause.resolve();
      pauses.clear();
      externalRuns.clear();
      externalTargets.clear();
    },
  };
}
