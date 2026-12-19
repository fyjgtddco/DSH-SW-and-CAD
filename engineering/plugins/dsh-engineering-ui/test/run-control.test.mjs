import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRunControl, startupPause } from '../lib/run-control.js';

function agent(id, { child = false, status = 'running', engineering = true, parent = null } = {}) {
  const messages = [];
  const controller = new AbortController();
  return {
    id, status, messages, controller, engineering,
    session: { header: { origin: child ? 'subagent' : 'local', ...(parent ? { parentSession: parent } : {}) } },
    inject: message => messages.push(message),
    cancel: cause => controller.abort(cause),
    async whenIdle() {},
  };
}

function controls(agents, subagents = {}) {
  return createRunControl({
    agents: { list: () => agents },
    subagents: { drainDescendants: async () => {}, interrupt: () => {}, ...subagents },
  }, { isEngineering: current => current.engineering, makeMessage: text => ({ text }) });
}

function firstQuestion(current) {
  return {
    agent: current,
    signal: current.controller.signal,
    questions: [{ id: startupPause.questionId, question: '① 并行策略（D / E）' }],
  };
}

test('confirmation releases the separate pause and calls the original question once', async () => {
  const root = agent('root');
  const control = controls([root]);
  let calls = 0;
  const nativeAnswer = { answers: [{ id: startupPause.questionId, selected: ['D'] }] };
  const result = control.beforeQuestion(firstQuestion(root), () => {
    calls++;
    return nativeAnswer;
  });
  const pause = control.pending(root.id);
  assert.equal(pause.text, startupPause.text);
  assert.equal(calls, 0);
  assert.equal(control.pending('other'), null);
  assert.equal(control.confirm('other', pause.id), false);
  assert.equal(control.confirm(root.id, 'expired'), false);
  assert.equal(control.confirm(root.id, pause.id), true);
  assert.equal(control.confirm(root.id, pause.id), false);
  assert.equal(await result, nativeAnswer);
  assert.equal(calls, 1);
  assert.equal(control.pending(root.id), null);
});

test('later D/E questions and other modes use the native question directly', async () => {
  const root = agent('root');
  const other = agent('other', { engineering: false });
  const control = controls([root, other]);
  const later = { ...firstQuestion(root), questions: [{ id: 'parallel_mode', question: '请选择并行策略（D/E）' }] };
  assert.equal(await control.beforeQuestion(later, () => 'E'), 'E');
  assert.equal(await control.beforeQuestion(firstQuestion(other), () => 'D'), 'D');
  assert.equal(control.pending(root.id), null);
  assert.equal(control.pending(other.id), null);
});

test('cancel while paused discards the popup without asking the native question', async () => {
  const root = agent('root');
  const control = controls([root]);
  const result = control.beforeQuestion(firstQuestion(root), () => assert.fail('Native question should stay closed'));
  const pause = control.pending(root.id);
  root.cancel(new Error('已取消'));
  await assert.rejects(result, /已取消/);
  assert.equal(control.pending(root.id), null);
  assert.equal(control.confirm(root.id, pause.id), false);
});

test('safe stop notifies only running conversations in THIS session tree', async () => {
  // ══ 【2026-12-01 BUG 修复】停止必须限定在"当前工程会话树"内 ══════════
  // 现场：点停止把整个 DSH 所有会话都停了（含别的标签页、普通对话、
  //   正在跑的子代理）。所以这里除了"本树内该停的"，还必须断言
  //   "旁支一个都不许碰"。
  const root = agent('root');
  const child = agent('child', { child: true, parent: 'root' });
  const idle = agent('completed', { child: true, parent: 'root', status: 'idle' });
  const cancelling = agent('cancelling');
  // 旁支：另一棵树 + 一个独立会话 —— 它们绝不能收到停止指令
  const otherRoot = agent('other-root');
  const otherChild = agent('other-child', { child: true, parent: 'other-root' });
  const solo = agent('solo');
  const control = controls(
    [root, child, idle, cancelling, otherRoot, otherChild, solo],
    () => assert.fail('Safe stop must leave the plugin running'));
  control.recordStep({ agent: cancelling, signal: cancelling.controller.signal });
  cancelling.cancel({ kind: 'user' });
  control.recordExternalStart({ runId: 'external', local: false });
  const result = control.beforeQuestion(firstQuestion(root), () => assert.fail('Safe stop should skip the native question'));
  const stopped = control.safeStop('root');
  assert.equal(stopped.sent, 2);
  assert.equal(stopped.alreadySent, 0);
  assert.equal(stopped.failed, 0);
  assert.equal(stopped.external, 1);
  assert.equal(stopped.scope, 'session-tree');
  // 旁支被明确跳过（4 个：other-root / other-child / solo / cancelling）
  // 注意 cancelling 也是【独立会话】（parent 不是 root），所以同样在树外。
  assert.equal(stopped.skipped, 4);
  await assert.rejects(result, /安全终止任务/);
  assert.equal(control.pending(root.id), null);
  assert.equal(control.safeStop('root').alreadySent, 2);
  assert.equal(root.messages.length, 1);
  assert.match(root.messages[0].text, /不能影响目前正在进行的插件/);
  assert.deepEqual(child.messages, root.messages);
  assert.deepEqual(idle.messages, []);
  assert.deepEqual(cancelling.messages, []);
  // ★ 核心断言：旁支会话一条消息都不该收到
  assert.deepEqual(otherRoot.messages, []);
  assert.deepEqual(otherChild.messages, []);
  assert.deepEqual(solo.messages, []);
  assert.equal(root.controller.signal.aborted, false);
  assert.equal(child.controller.signal.aborted, false);
});

test('immediate stop aborts THIS tree only, never other sessions, and never drains the host tree', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // 本树：root-a + 它的 12000 个子代理
  const rootA = agent('root-a');
  const nested = Array.from({ length: 12000 }, (_, i) =>
    agent('child-' + i, { child: true, parent: 'root-a' }));
  // 旁支树：root-b 及一个子代理 —— 必须完全不受影响
  const rootB = agent('root-b', { status: 'idle' });
  const rootBChild = agent('b-child', { child: true, parent: 'root-b' });
  const solo = agent('solo');
  const agents = [rootA, ...nested, rootB, rootBChild, solo];
  // ══ 【2026-12-18 BUG 修复】强行终止绝不能调用 drainDescendants ══════════════
  // 宿主 drainDescendants([root]) 会把 root 放进 closingRoots，而 closingRoots 只在
  // root agent 自己被 disposed 时清除；强行终止并不销毁 root 会话，于是整棵树被永久
  // 关闭派生准入（subagent tree "... " is draining），之后 dispatch 冷恢复全部失败。
  // 这里用假宿主模拟这一语义：只要 drainDescendants 被调用，admissionClosed 就置位。
  let admissionClosed = false;
  const interrupted = [];
  const control = controls(agents, {
    drainDescendants: targets => {
      admissionClosed = true;
      assert.fail('immediate stop must not call drainDescendants: ' + JSON.stringify(targets.map(x => x.id)));
    },
    interrupt: (childId, authority) => { interrupted.push([childId, authority]); },
  });
  // 外部 provider 的激活不在 agents.list() 里，只能逐个 interrupt（不能 drain 整棵树）。
  control.recordExternalStart({ runId: 'ext-run-1', id: 'ext-child-1', local: false });
  const stopping = control.immediateStop('root-a');
  assert.equal(control.immediateStop('root-a'), stopping);
  assert.equal(control.safeStop('root-a'), null);
  assert.ok([rootA, ...nested].every(current => current.controller.signal.aborted));
  // ★ 旁支必须仍然活着
  assert.equal(rootB.controller.signal.aborted, false);
  assert.equal(rootBChild.controller.signal.aborted, false);
  assert.equal(solo.controller.signal.aborted, false);
  // ★ 宿主派生准入没有被关闭：停止之后同一棵树仍可派生新子代理。
  assert.equal(admissionClosed, false);
  // ★ 外部运行被按 childId 单独中断，只中断一次。
  assert.deepEqual(interrupted, [['ext-child-1', { kind: 'user' }]]);
  control.recordExternalEnd({ runId: 'ext-run-1', id: 'ext-child-1', local: false });
  // A background notification can restart a root or materialize a replacement agent.
  const restarted = agent('root-a');
  const unrelated = agent('new-root');
  agents[0] = restarted;
  agents.push(unrelated);
  t.mock.timers.tick(2999);
  await Promise.resolve();
  assert.equal(restarted.controller.signal.aborted, false);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(restarted.controller.signal.aborted, true);
  assert.equal(unrelated.controller.signal.aborted, false);

  const final = await stopping;
  assert.equal(final.failed, 0);
  assert.equal(final.scope, 'session-tree');
  // 本树 12001 个运行中的会话 + 1 个外部 provider 运行
  assert.equal(final.active, nested.length + 2);
  assert.equal(admissionClosed, false);
});

test('stop without a root session id refuses to touch anything', () => {
  // fail-closed：拿不到"停哪一棵树"就不动手，避免退化成"停整个 DSH"。
  const a = agent('a');
  const b = agent('b');
  const control = controls([a, b]);
  const stopped = control.safeStop(undefined);
  assert.equal(stopped.sent, 0);
  assert.equal(stopped.scope, 'none');
  assert.deepEqual(a.messages, []);
  assert.deepEqual(b.messages, []);
});
