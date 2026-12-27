import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MonitorBridge } from '../lib/sw-monitor.js';
import { createMonitorHost } from '../../../tools/sw_monitor/host-adapter.mjs';

test('直接建模只允许登记的工程主会话按监控器工序逐件提交', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-direct-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workflow = (task_mode, step = 'direct_modeling') => writeFileSync(path.join(dir, 'workflow_state.json'),
    JSON.stringify({ task_mode, step, task_id: 'T', work_dir: dir, seven_stage_root_session_id: 'root' }));
  const bridge = new MonitorBridge({ stateDir: dir });
  const tokenFile = path.join(dir, 'token');
  writeFileSync(tokenFile, 'x'.repeat(48));
  bridge.host = await createMonitorHost({ tokenFile });
  bridge.connect = async () => bridge.host;
  const calls = [];
  let done, result = 'saved';
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const op = url.pathname.split('/').at(-1);
    calls.push({ op, ...JSON.parse(body) });
    const reply = {
      board: { task: 'T', parts: ['底板', '上盖'].map(name =>
        ({ name, room: '主会话建模', state: 'not_started', generation: 0 })) },
      request: { state: 'reserved' }, claim: { lease: 'lease' },
      'com-build': { state: 'running' }, 'com-status': { state: result },
    };
    return Response.json({ ok: true, ...reply[op] });
  });
  const jobs = { start(spec) {
    assert.equal(spec.owner, 'root');
    done = spec.run().done;
    return 'job1';
  } };
  const tool = bridge.directPartTool({ get: () => jobs }, () => true, { isSafeStopping: () => false });
  const steps = [{ op: 'sketch', args: ['Top Plane'] }, { op: 'rectangle', args: [0, 0, 20, 30] },
    { op: 'end_sketch', args: [] }, { op: 'extrude', args: [5] }];
  const run = async (data = {}, session = { id: 'root' }) => JSON.parse((await tool.execute(
    { taskId: 'T', part: '底板', material: 'Q235', steps, ...data }, { agent: { session } })).text);
  workflow('2');
  assert.equal((await run()).ok, false);
  workflow('3', 'finished');
  assert.equal((await run()).ok, false);
  workflow('1');
  assert.equal((await run({}, { id: 'root', header: { parentSession: 'x' } })).ok, false);
  assert.equal((await run({}, { id: 'other' })).ok, false);
  for (const data of [{ taskId: 'other' }, { part: '../abc' }, { part: 'NUL' }, { parts: ['上盖'] },
    { steps: [{ op: 'Dispatch', args: [] }] }]) assert.equal((await run(data)).ok, false);
  const stop = path.join(dir, 'STOP_ALL');
  writeFileSync(stop, '');
  assert.equal((await run()).error, 'TASK_STOPPED');
  rmSync(stop);
  assert.equal(calls.length, 0);
  assert.match((await run()).error, /MONITOR_NOT_ATTACHED/);
  bridge.attached = true;
  assert.equal((await run()).job_id, 'job1');
  assert.equal((await done).status, 'completed');
  assert.deepEqual(calls.map(c => c.op), ['plan', 'board', 'request', 'claim', 'com-build', 'com-status']);
  assert.equal(calls[4].session, 'root');
  assert.equal(calls[4].file, 'parts/底板.SLDPRT');
  assert.deepEqual(calls[4].steps, steps);
  workflow('3');
  result = 'failed';
  const parts = ['底板', '上盖'];
  assert.equal((await run({ part: '上盖', parts })).job_id, 'job1');
  assert.deepEqual(calls[6].rooms, [{ name: '主会话建模', type: 'model', parts }]);
  assert.equal((await done).status, 'failed');
});
