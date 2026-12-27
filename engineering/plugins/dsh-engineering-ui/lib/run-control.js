import { randomUUID } from 'node:crypto';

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
    const p = h.parentSession ?? agent?.parentSessionId ?? agent?.parentSession ?? agent?.parentId ?? null;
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

export function createRunControl(ctx, { isEngineering, makeMessage, taskOf, markStopped }) {
  const pauses = new Map();
  const safeStops = new WeakSet();
  const signals = new WeakMap();
  const externalTargets = new Map();
  const stopping = new Map();

  function openManual(agent) {
    const current = pauses.get(agent.id);
    if (current?.agent === agent) return current.view;
    current?.resolve();
    const { promise, resolve } = Promise.withResolvers();
    const pause = {
      agent, promise, resolve,
      view: { id: randomUUID(), title: '工程任务已暂停', text: '请核对当前进度和设计结果，签名后继续。',
        phase: agent.status === 'running' ? 'requested' : 'ready' },
    };
    pauses.set(agent.id, pause);
    return pause.view;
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
    const tree = sessionTreeOf([...all, ...externalTargets.values()], rootId);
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
    const external = [...externalTargets.values()].filter(info => tree.has(info.id)).length;
    return { sent, alreadySent, failed, skipped, scope: 'session-tree', rootSessionId: String(rootId), external };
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
  async function stopAll(rootId, taskId) {
    const all = ctx.agents.list();
    const tree = sessionTreeOf([...all, ...externalTargets.values()], rootId);
    if (!tree) return { active: 0, failed: 0, scope: 'none', error: '缺少根会话 ID' };
    for (const id of [...pauses.keys()]) if (tree.has(String(id))) dismiss(id);
    const scoped = all.filter(agent => tree.has(String(agent?.id ?? agent?.session?.id ?? '')));
    const root = scoped.find(agent => agent.id === rootId);
    const events = agent => agent.session?.snapshotEvents?.() ?? agent.session?.events ?? [];
    const before = root ? events(root).at(-1)?.seq ?? 0 : 0;
    const external = [...externalTargets.values()].filter(info => tree.has(info.id));
    const active = scoped.filter(agent => agent.status === 'running').length + external.length;
    const workers = [];
    let failed = 0;
    // 外部 provider 的激活不在 agents.list() 里：按 childId 逐个 interrupt，只停这一个运行，
    // 不走 drainDescendants（后者会顺带把 root 记入 closingRoots）。
    for (const {id} of external) {
      try {
        ctx.subagents.interrupt(id, { kind: 'user' });
        workers.push(id);
      } catch { failed++; }
    }
    function cancel(agent) {
      try {
        const running = agent.status === 'running';
        agent.cancel({ kind: 'user' });
        if (running && agent.id !== rootId) workers.push(agent.id);
      } catch {
        failed++;
      }
    }
    // ★ 只取消本树的会话。
    for (const agent of scoped) cancel(agent);
    // 闲置主会话不会产生 turn/end。同步取消后立即记录，不等二次检查再写旧任务。
    if (!failed && root && taskId && taskOf(rootId) === taskId) markStopped(rootId, taskId, workers);

    // A child stop notification can start a new turn after the first cancellation.
    // Start the timer now so a slow descendant drain cannot delay this second pass.
    async function cancelReactivatedRoots() {
      if (!root) return;
      await new Promise(resolve => setTimeout(resolve, 3000));
      if (taskOf?.(rootId) !== taskId) return;
      const agent = ctx.agents.list().find(a => a.id === rootId && a.status === 'running');
      if (!agent || agent.session?.header?.origin === 'subagent') return;
      // 真人输入先进入 inbox，稍后才投影为 user/message。两处都要识别。
      if (events(agent).some(e => e.seq > before && (
        e.type === 'user/message' && (e.data?.source ?? e.data?.message?.source)?.kind === 'user' ||
        e.type === 'agent/inbox/spliced' && e.data?.inserted?.some(m => m.source?.kind === 'user')
      ))) return;
      cancel(agent);
      await agent.whenIdle();
    }

    const results = await Promise.allSettled([
      cancelReactivatedRoots(), ...scoped.map(async agent => agent.whenIdle()),
    ]);
    failed += results.filter(result => result.status === 'rejected').length;
    return { active, failed, scope: 'session-tree', rootSessionId: String(rootId),
      sessions: scoped.length };
  }

  return {
    openManual,
    async waitAtBoundary({ agent, signal }) {
      const pause = agent && pauses.get(agent.id);
      if (!pause || pause.agent !== agent) return;
      if (!isEngineering(agent)) dismiss(agent.id);
      else {
        await wait(pause, signal);
        if (safeStops.has(agent)) throw new Error('用户已要求安全终止任务');
      }
    },
    pending: sessionId => pauses.get(sessionId)?.view ?? null,
    confirm,
    // 只读：调用方用它决定"先判 409 还是先判签名"，不改变状态。
    canConfirm,
    safeStop: rootId => stopping.has(rootId) ? null : safeStop(rootId),
    immediateStop(rootId) {
      const taskId = taskOf?.(rootId);
      const current = stopping.get(rootId);
      if (current && current.taskId === taskId) return current.promise;
      const promise = stopAll(rootId, taskId).finally(() => {
        if (stopping.get(rootId)?.promise === promise) stopping.delete(rootId);
      });
      stopping.set(rootId, { taskId, promise });
      return promise;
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
      if (info.local === false && info.id && info.parentSessionId) externalTargets.set(info.runId, info);
    },
    recordExternalEnd: info => externalTargets.delete(info.runId),
    dispose() {
      // Release manual pauses on hot reload.
      for (const pause of pauses.values()) pause.resolve();
      pauses.clear();
      stopping.clear();
      externalTargets.clear();
    },
  };
}
