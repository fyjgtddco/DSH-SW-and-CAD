/**
 * bug-20261225-round2.test.mjs — 第二轮机械臂测试（任务 20261225_201840_06276B7D）回归
 *
 * 覆盖：
 *   BUG-06：modelPlan 尺寸不足的 hint 不再「当前 2 个：length、width、height」自相矛盾，
 *           改为列出每个尺寸名→参数引用，并点明被重复引用的参数 ID。
 *   BUG-04：requirements 的 hint 把「不允许包含的字段」与「缺失/形状不符字段」分开。
 *   BUG-09：analyst 校验失败 hint 给出实际原因（字段名/单位不同等），而不是只罗列四条形式规则。
 *   BUG-12：身份不匹配回执带 expectedIdentity/mismatchFields/callerSessionId，worker 可原地自愈；
 *           连续 mismatch 触发自动换人（不再无限重试）。
 *   BUG-02/13：status 返回 lastDispatch/workerAlive/nextAction；dispatch 返回 lastDispatch 可判读；
 *              内部瞬断恢复（lastRecovery）不再误报 nextAction=dispatch。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { modelPlan } from '../lib/cad-contract.js';
import { requirements } from '../lib/project-plan.js';

function makeHost() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261225r2-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const agents = new Map(), hooks = new Map(), spawned = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂。' }] }];
  function makeAgent(id, parentSession, header = {}) {
    const a = { session: { id, header: { id, parentSession, ...header }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
      status: 'running', followup: () => {}, steer: () => {} };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
    async startActivation(spec) {
      const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', isSeeded: false });
      hooks.get('agent/created')?.({ agent: created });
      spawned.push(created);
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt() {}, listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, taskId, stateDir, statePath, state, agents, hooks, spawned, root, call, cleanup };
}

test('BUG-06 尺寸不足 hint 不再自相矛盾：列出尺寸名→参数引用并点明重复参数', () => {
  const tasks = [
    { id: 'shaft', role: 'design', outputs: [{ key: 'd', unit: 'mm' }, { key: 'l', unit: 'mm' }], dependencies: [], expertCard: {} },
  ];
  // 三个尺寸名都指向同一参数 shaft.l，实际只有 1 个不同引用 → box 需要 3 个。
  const parts = [{ id: 'endPlate', shape: 'box', to: 'ground', datum: '底面中心',
    dimensions: { length: 'shaft.l', width: 'shaft.l', height: 'shaft.l' } }];
  assert.throws(() => modelPlan(parts, [], tasks, false), (e) => {
    assert.match(e.message, /^PROJECT_MODEL_PLAN_INVALID: endPlate 成形尺寸不足 box/);
    assert.match(e.hint, /length→shaft\.l、width→shaft\.l、height→shaft\.l/);
    assert.match(e.hint, /重复引用的参数：shaft\.l（被 3 个尺寸名引用）/);
    assert.doesNotMatch(e.hint, /当前 2 个/);
    return true;
  });
});

test('BUG-04 基线 hint 区分「不允许包含的字段」与「缺失/形状不符」', () => {
  assert.throws(() => requirements({ functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full', problems: [] }), (e) => {
    assert.match(e.message, /^PROJECT_BASELINE_INCOMPLETE/);
    assert.match(e.hint, /不允许包含的字段：problems/);
    assert.doesNotMatch(e.hint, /缺少或形状不符的字段：.*problems/);
    assert.match(e.hint, /请删除上述不允许的字段后直接重新提交/);
    return true;
  });
  // 同时缺字段与多字段时两段都列出
  assert.throws(() => requirements({ problems: [] }), (e) => {
    assert.match(e.hint, /不允许包含的字段：problems/);
    assert.match(e.hint, /缺失或形状不符的字段：.*depth/);
    return true;
  });
});

test('BUG-09 analyst hint 指出实际原因（字段名不同/结果未产出）', async () => {
  const { problem } = await import('../lib/project-plan.js');
  const fit = { id: 'reachMargin', role: 'analyst', problem: '比较两种可达半径', method: '同一指标相减',
    inputs: [], outputs: [{ key: 'reachMargin', unit: 'mm' }],
    dependencies: [{ cardId: 'reachSum', field: 'reachRadius', unit: 'mm' }, { cardId: 'V5-C01-008', field: 'targetReachRadius', unit: 'mm' }],
    checks: [{ id: 'c1', criterion: '同一指标可比' }] };
  assert.throws(() => problem(fit), (e) => {
    assert.match(e.message, /^PROJECT_COMPARABLE_RESULTS_REQUIRED/);
    assert.match(e.hint, /实际原因：.*字段名不同：reachSum\.reachRadius 与 V5-C01-008\.targetReachRadius/);
    return true;
  });
});

test('BUG-12 身份不匹配回执带 expectedIdentity 等机读字段；worker 按提示回填即可自愈', async () => {
  const host = makeHost();
  try {
    const start = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    assert.equal(start.lastDispatch?.dispatched, true);
    assert.equal(start.lastDispatch?.workerRole, 'planner');
    assert.equal(start.lastDispatch?.workerSessionId, host.state().workers.planner);
    assert.equal(start.lastDispatch?.stepId, '1.1');
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const expected = host.state().active.identity;
    // 旧身份（例如重派前缓存）提交 → 回执带当前有效身份，而不是裸错误码。
    const stale = { ...expected, baselineVersion: '0' };
    const r = await host.call(planner, 'read', {}, stale);
    assert.equal(r.error, 'EXPERT_STEP_IDENTITY_MISMATCH');
    assert.deepEqual(r.expectedIdentity, expected);
    assert.deepEqual(r.mismatchFields, ['baselineVersion']);
    assert.equal(r.callerSessionId, plannerId);
    assert.equal(r.activeSessionId, plannerId);
    assert.match(r.hint, /当前有效身份（expectedIdentity）为/);
    // worker 原地回填 expectedIdentity 后即可继续，不需要主对话下发新 packet。
    const ok = await host.call(planner, 'read', {}, r.expectedIdentity);
    assert.equal(ok.ok, true);
    assert.ok(ok.packet);
  } finally { host.cleanup(); }
});

test('BUG-12 连续身份 mismatch 达阈值后自动退役改派干净 worker', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const oldId = host.state().workers.planner;
    const planner = host.agents.get(oldId);
    const expected = host.state().active.identity;
    const stale = { ...expected, baselineVersion: '0' };
    const r1 = await host.call(planner, 'read', {}, stale);
    assert.equal(r1.error, 'EXPERT_STEP_IDENTITY_MISMATCH');
    await host.call(planner, 'read', {}, stale);
    // 让 dispatch 认为该 worker 已空闲，触发自愈换人。
    planner.status = 'idle';
    await host.call(host.root, 'dispatch');
    const s = host.state();
    assert.notEqual(s.workers.planner, oldId, '连续 mismatch 应自动换人');
    assert.equal(s.active.worker, s.workers.planner);
    assert.equal(s.active.identity.stepId, '1.1', 'identity 原样保留');
    assert.equal(s.active.identity.baselineVersion, '1');
  } finally { host.cleanup(); }
});

test('BUG-02/13 status 返回 workerAlive / nextAction；内部恢复后 nextAction 不误报 dispatch', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const st = await host.call(host.root, 'status');
    assert.equal(st.viewFormat, 'compact-2');
    assert.equal(st.workerAlive, true);
    assert.equal(st.nextAction, 'wait');
    assert.equal(st.lastDispatch?.dispatched, true);
    // 模拟 worker 被宿主回收成冷会话 → nextAction=dispatch 且 workerAlive=false。
    const id = host.state().workers.planner;
    host.agents.delete(id);
    const st2 = await host.call(host.root, 'status');
    assert.equal(st2.workerAlive, false, 'worker 已不在注册表 → workerAlive 必须如实为 false');
    assert.equal(st2.nextAction, 'dispatch', 'worker 不在线 → nextAction 必须提示 dispatch');
    // 恢复在线后，仅有 lastRecovery（TRANSPORT 已自动重派成功、新 worker 仍在跑）不应误报 dispatch。
    host.agents.set(id, host.agents.get(id) ?? { status: 'running' });
    host.hooks.get('agent/created')?.({ agent: host.agents.get(id) });
    const live = host.agents.get(id);
    live.status = 'running';
    const s = host.state();
    s.lastRecovery = { reason: 'TURN_FAILURE:TRANSPORT', role: 'planner', stepId: '1.1', at: Date.now() };
    writeFileSync(host.statePath, JSON.stringify(s));
    const st3 = await host.call(host.root, 'status');
    assert.equal(st3.nextAction, 'wait', '新 worker 在线运行中，lastRecovery 只是历史诊断，不应误报 dispatch');
    assert.equal(st3.lastRecovery?.reason, 'TURN_FAILURE:TRANSPORT');
  } finally { host.cleanup(); }
});

// ══ 【2026-12-25 第三批】BUG-05/08/11 回归 ══
import { routePlan } from '../lib/project-plan.js';
import { modelPlan as modelPlan2 } from '../lib/cad-contract.js';

test('BUG-05 capture 支持直接传 answers（免 messages 取 ID 的一跳），支持 key/id 且非法选项被拒', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const sp = host.statePath;
    const q = { kind: 'input', scope: true, items: [{ key: 'scopePurpose', id: 'expert_x1', header: '工程分析', question: '主要用途？', options: [{ label: '空载轨迹演示', description: 'a' }, { label: '抓取搬运', description: 'b' }] }] };
    const seed = () => { const s = JSON.parse(readFileSync(sp, 'utf8')); s.question = q; s.phase = 'blocked'; s.inputFields = [{ key: 'scopePurpose', unit: 'text', question: '主要用途？', options: ['空载轨迹演示', '抓取搬运'], group: 'functions' }]; writeFileSync(sp, JSON.stringify(s)); };
    seed(); let r = await host.call(host.root, 'capture', { answers: [{ id: 'scopePurpose', selected: ['空载轨迹演示'] }] });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.equal(host.state().baseline.inputs.scopePurpose.value, '空载轨迹演示');
    seed(); r = await host.call(host.root, 'capture', { answers: [{ id: 'expert_x1', selected: ['抓取搬运'] }] });
    assert.equal(r.ok, true);
    assert.equal(host.state().baseline.inputs.scopePurpose.value, '抓取搬运');
    seed(); r = await host.call(host.root, 'capture', { answers: [{ id: 'scopePurpose', selected: ['不存在的选项'] }] });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'EXPERT_ANSWER_INCOMPLETE');
    seed(); r = await host.call(host.root, 'capture', {});
    assert.equal(r.ok, false, '既无 messageId 也无 answers 时明确拒绝');
  } finally { host.cleanup(); }
});

test('BUG-003/004 flowVersion3 有宿主回执时直填答案可覆盖，三轮耗尽后 capture 仍能收口', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const s = host.state();
    const items = [{ id: 'expert_q1', key: 'scopePurpose', header: '工程分析', question: '主要用途？',
      options: [{ label: '搬运', description: 'a' }, { label: '焊接', description: 'b' }] }];
    s.flowVersion = 3;
    s.question = { kind: 'input', scope: true, items };
    s.inputFields = [{ key: 'scopePurpose', unit: 'text', question: '主要用途？', options: ['搬运', '焊接'], group: 'functions', required: true }];
    s.active.requestKeys = ['scopePurpose'];
    s.phase = 'returned';
    s.rounds = { identity: s.active.identity, role: s.active.role, used: 3, limit: 3 };
    s.stepLimit = { ...s.rounds, error: 'STEP_FINAL_SUBMISSION_REQUIRED' };
    writeFileSync(host.statePath, JSON.stringify(s));
    host.root.session.deriveMessages = () => [
      { id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '机械臂' }] },
      { role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: 'call_1', arguments: JSON.stringify({ questions: items }) }] },
      { id: 'real-host-answer-id', role: 'tool', toolCallId: 'call_1', source: { kind: 'tool', callId: 'call_1' },
        content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'expert_q1', selected: ['焊接'] }] }) }] },
    ];
    const r = await host.call(host.root, 'capture', { answers: [{ id: 'expert_q1', selected: ['搬运'] }] });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 500));
    assert.equal(host.state().baseline.inputs.scopePurpose.value, '搬运');
    assert.equal(host.state().stepLimit, undefined);
    assert.equal(host.state().rounds.used, 0);
  } finally { host.cleanup(); }
});

test('BUG-004 replan：已有宿主回执时直接收口，不重复保留 question', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const s = host.state();
    const items = [{ id: 'expert_q1', key: 'scopePurpose', header: '工程分析', question: '主要用途？',
      options: [{ label: '搬运', description: 'a' }, { label: '焊接', description: 'b' }] }];
    s.flowVersion = 3;
    s.question = { kind: 'input', scope: true, items };
    s.inputFields = [{ key: 'scopePurpose', unit: 'text', question: '主要用途？', options: ['搬运', '焊接'], group: 'functions', required: true }];
    s.active.requestKeys = ['scopePurpose'];
    s.phase = 'returned';
    s.rounds = { identity: s.active.identity, role: s.active.role, used: 3, limit: 3 };
    s.stepLimit = { ...s.rounds, error: 'STEP_FINAL_SUBMISSION_REQUIRED' };
    writeFileSync(host.statePath, JSON.stringify(s));
    host.root.session.deriveMessages = () => [
      { id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '机械臂' }] },
      { role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: 'call_1', arguments: JSON.stringify({ questions: items }) }] },
      { id: 'real-host-answer-id', role: 'tool', toolCallId: 'call_1', source: { kind: 'tool', callId: 'call_1' },
        content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'expert_q1', selected: ['焊接'] }] }) }] },
    ];
    const r = await host.call(host.root, 'replan', { reason: '上一轮已收到真人回执，直接采纳当前答案并继续当前步骤' });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 500));
    assert.equal(r.adoptedHumanAnswer, true);
    assert.equal(host.state().baseline.inputs.scopePurpose.value, '焊接');
    assert.equal(host.state().question, undefined);
    assert.equal(host.state().stepLimit, undefined);
  } finally { host.cleanup(); }
});

test('BUG-11 routePlan 聚合多道坏题：一次列出全部不合格题目', () => {
  const goodDesign = { id: 'designA', role: 'design', problem: '确定连杆几何', method: '按卡设计', inputs: [], outputs: [{ key: 'len', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: '尺寸有依据' }] };
  const bad1 = { id: 'bad1', role: 'design', problem: '', method: 'x', inputs: [], outputs: [], dependencies: [], checks: [] };
  const bad2 = { id: 'bad2', role: 'programmer', rule: 'sum', problem: 'p', method: 'm', inputs: [], outputs: [{ key: 'v', unit: 'mm' }, { key: 'w', unit: 'mm' }], dependencies: [], checks: [{ id: 'c', criterion: 'ok' }] };
  let caught;
  try { routePlan([goodDesign, bad1, bad2], {}); } catch (e) { caught = e; }
  assert.ok(caught);
  assert.ok(Array.isArray(caught.errors) && caught.errors.length >= 2, '应聚合 >=2 个错误: ' + JSON.stringify(caught.errors));
  assert.match(caught.hint, /共 2 道题校验不合格/);
});

test('BUG-08 方法类卡（cardReview.why 写明依据）不判悬空；结构类未接入题仍严格拒绝', () => {
  const tasks = [
    { id: 'V5-C01-001', role: 'design', problem: '术语统一', method: '按卡确认', inputs: [], outputs: [{ key: 't', unit: 'text' }], dependencies: [], checks: [{ id: 'c', criterion: 'ok' }], expertCard: { id: 'V5-C01-001' }, cardReview: { why: '本项目按该卡统一坐标系术语后归档' } },
    { id: 'B04-027', role: 'design', problem: '公差选法', method: '按卡', inputs: [], outputs: [{ key: 't', unit: 'text' }], dependencies: [], checks: [{ id: 'c', criterion: 'ok' }], expertCard: { id: 'B04-027' }, cardReview: { why: '本项目按类比法确定公差并按该卡核对' } },
    { id: 'shaft', role: 'design', problem: '设计轴', method: '按卡', inputs: [], outputs: [{ key: 'd', unit: 'mm' }, { key: 'l', unit: 'mm' }], dependencies: [], checks: [{ id: 'c', criterion: 'ok' }], expertCard: { id: 'shaft' } },
  ];
  const parts = [{ id: 'pin', shape: 'cylinder', to: 'ground', datum: '底面中心', dimensions: { 直径: 'shaft.d', 长度: 'shaft.l' } }];
  const model = modelPlan2(parts, [], tasks, false);
  assert.deepEqual(model.methodOnly.sort(), ['B04-027', 'V5-C01-001']);
  const tasks2 = [...tasks, { id: 'V5-C99-999', role: 'design', problem: '未接入结构题', method: '按卡', inputs: [], outputs: [{ key: 'x', unit: 'mm' }], dependencies: [], checks: [{ id: 'c', criterion: 'ok' }], expertCard: { id: 'V5-C99-999' } }];
  assert.throws(() => modelPlan2(parts, [], tasks2, false), (e) => {
    assert.match(e.message, /没有接入尺寸或校核的题 V5-C99-999/);
    assert.ok(!/B04-027|V5-C01-001/.test(e.message), '方法类卡不应出现在悬空名单');
    return true;
  });
});
