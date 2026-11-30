import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRunControl, startupPause } from '../lib/run-control.js';

function agent(id, { child = false, status = 'running', engineering = true } = {}) {
  const messages = [];
  const controller = new AbortController();
  return {
    id, status, messages, controller, engineering,
    session: { header: { origin: child ? 'subagent' : 'local' } },
    inject: message => messages.push(message),
    cancel: cause => controller.abort(cause),
    async whenIdle() {},
  };
}

function controls(agents, drainDescendants = async () => {}) {
  return createRunControl({
    agents: { list: () => agents },
    subagents: { drainDescendants },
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

test('safe stop notifies only running conversations and releases a paused one for cleanup', async () => {
  const root = agent('root');
  const child = agent('child', { child: true });
  const idle = agent('completed', { child: true, status: 'idle' });
  const cancelling = agent('cancelling');
  const control = controls([root, child, idle, cancelling], () => assert.fail('Safe stop must leave the plugin running'));
  control.recordStep({ agent: cancelling, signal: cancelling.controller.signal });
  cancelling.cancel({ kind: 'user' });
  control.recordExternalStart({ runId: 'external', local: false });
  const result = control.beforeQuestion(firstQuestion(root), () => assert.fail('Safe stop should skip the native question'));
  assert.deepEqual(control.safeStop(), { sent: 2, alreadySent: 0, failed: 0, external: 1 });
  await assert.rejects(result, /安全停止/);
  assert.equal(control.pending(root.id), null);
  assert.equal(control.safeStop().alreadySent, 2);
  assert.equal(root.messages.length, 1);
  assert.match(root.messages[0].text, /不能影响目前正在进行的插件/);
  assert.deepEqual(child.messages, root.messages);
  assert.deepEqual(idle.messages, []);
  assert.deepEqual(cancelling.messages, []);
  assert.equal(root.controller.signal.aborted, false);
  assert.equal(child.controller.signal.aborted, false);
});

test('immediate stop closes tree admission and aborts all live agents without a depth limit', async () => {
  const roots = [agent('root-a'), agent('root-b', { status: 'idle' })];
  const nested = Array.from({ length: 12000 }, (_, i) => agent('child-' + i, { child: true }));
  let finishDrain;
  const control = controls([...roots, ...nested], targets => {
    assert.deepEqual(targets, roots);
    assert.equal(roots[0].controller.signal.aborted, false);
    return new Promise(resolve => { finishDrain = resolve; });
  });
  const stopping = control.immediateStop();
  assert.equal(control.immediateStop(), stopping);
  assert.equal(control.safeStop(), null);
  assert.ok([...roots, ...nested].every(current => current.controller.signal.aborted));
  finishDrain();
  assert.deepEqual(await stopping, { active: nested.length + 1, failed: 0 });
});
