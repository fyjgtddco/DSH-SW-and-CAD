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
  const workflow = (task_mode, step = 'direct_modeling', requires_subagent) => writeFileSync(path.join(dir, 'workflow_state.json'),
    JSON.stringify({ task_mode, step, requires_subagent, task_id: 'T', work_dir: dir, seven_stage_root_session_id: 'root' }));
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
  for (const step of ['direct_planning', 'user_selected', 'direct_modeling']) {
    workflow('3', step, true);
    assert.match((await run()).error, /SUBAGENT_REQUIRED/);
  }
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

test('模式 3 建模子代理只提交所属零件，复用 select 已登记的房间和监控器计划', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-assigned-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (file, data) => writeFileSync(path.join(dir, file), JSON.stringify(data));
  const task = { task_id: 'T', requires_subagent: true };
  const wf = { ...task, task_mode: '3', step: 'user_selected', seven_stage_root_session_id: 'root',
    work_dir: dir, monitor_plan: { ok: true } };
  const state = { ...task, mode: '3', rooms: { 支撑: { task_id: 'T', active: true } }, subagents: { 支撑: { id: 'child' } } };
  const plan = { task_id: 'T', decided_by: 'supplied_design', rooms: [
    { name: '支撑', type: 'structural', parts: ['底板'] }, { name: '外壳', type: 'housing', parts: ['上盖'] }] };
  wf.direct_rooms = plan.rooms;
  save('workflow_state.json', wf);
  save('mode_state.json', state);
  save('mode2_plan.json', { subagent_plan: plan });
  const calls = [];
  const bridge = new MonitorBridge({ stateDir: dir });
  bridge.call = async (op, payload) => {
    calls.push({ op, ...payload });
    if (op === 'claim') return { state: 'claimed', lease: 'mock-lease' };
    return { task: 'T', state: 'reserved', parts: [{ name: '底板', room: '支撑', state: 'not_started', generation: 1 }] };
  };
  bridge.host = { startComBuildJob(_, scope) { calls.push({ op: 'build', ...scope }); return 'job1'; } };
  const tool = bridge.directPartTool({ get: () => ({ start() {} }) }, () => true, { isSafeStopping: () => false });
  const run = async (data = {}, id = 'child', parentSession = 'root') => JSON.parse((await tool.execute(
    { taskId: 'T', part: '底板', material: 'Q235', steps: [{ op: 'extrude', args: [5] }], ...data },
    { agent: { id, session: { id, header: { origin: 'subagent', parentSession } } } })).text);
  for (const args of [[{ part: '上盖' }], [{ parts: ['底板', '上盖'] }], [{ taskId: 'old' }], [{}, 'other'], [{}, 'child', 'other']]) {
    assert.equal((await run(...args)).ok, false);
  }
  for (const patch of [{ step: 'direct_planning' }, { step: 'finished' }, { monitor_plan: { ok: false } }]) {
    save('workflow_state.json', { ...wf, ...patch });
    assert.equal((await run()).ok, false);
  }
  for (const type of ['assembly', 'drafting']) {
    const rooms = [{ ...plan.rooms[0], type }];
    save('workflow_state.json', { ...wf, direct_rooms: rooms });
    save('mode2_plan.json', { subagent_plan: { ...plan, rooms } });
    assert.match((await run()).error, /PART_NOT_ASSIGNED/);
  }
  save('workflow_state.json', wf);
  save('mode2_plan.json', { subagent_plan: { ...plan, task_id: 'old' } });
  assert.equal((await run()).ok, false);
  save('mode2_plan.json', { subagent_plan: { ...plan, rooms: [plan.rooms[0]] } });
  assert.match((await run()).error, /DIRECT_PLAN_MISMATCH/);
  save('mode2_plan.json', { subagent_plan: plan });
  for (const session of ['root', '', 'other']) await assert.rejects(bridge.acquire({ room: '支撑', session }), /SUBAGENT/);
  await assert.rejects(bridge.acquire({ room: '外壳', session: 'child' }), /SUBAGENT/);
  assert.deepEqual(calls, []);
  assert.equal((await run()).job_id, 'job1');
  assert.deepEqual(calls.map(c => c.op), ['board', 'build']);
  assert.equal(calls[1].session, 'child');
  assert.equal(calls[1].room, '支撑');
  assert.equal(calls[1].recipe.part, '底板');
  const permit = await bridge.acquire({ room: '支撑', session: 'child' });
  assert.deepEqual(permit.binding, { task: 'T', room: '支撑', session: 'child', ticket: calls[2].ticket, lease: 'mock-lease' });
  assert.deepEqual(calls.slice(2).map(c => c.session), ['child', 'child']);
  state.rooms.支撑.active = false;
  save('mode_state.json', state);
  assert.equal((await run()).ok, false);
});
