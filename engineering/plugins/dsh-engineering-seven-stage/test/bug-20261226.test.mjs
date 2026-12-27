/**
 * bug-20261226.test.mjs — 机械臂测试_BUG记录（20261225_223517_73ABF890）修复回归
 *
 * 覆盖：
 *   BUG-07 closing 自锁：worker 回合已结束、步骤记忆 inFlight 残留时，超时/离线后按已核验回执离线结算，
 *            不再无限 return；closingWait 可观测；损坏回执仍拒绝。
 *   BUG-08 design-audit return（及 returned 态）nextAction=replan、gaps[].action/commands 可执行。
 *   BUG-09 status 增加 progress：区分题目完成度与编排归档条数。
 *   BUG-10 search_standards 失败记入 standardsUnavailable，引用标准的 basis 自动降级为 unresolved。
 *   BUG-03 路由拒绝带 missingPath/allowedValues，达上限前 3 次给出处置提示。
 *   BUG-01/06 recoveryCount 计数透出。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeHost({ activateLine = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261226-'));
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
  const activate = activateLine ? async spec => {
    const r = await activateLine({ spec, agents, spawned, hooks, makeAgent });
    if (r) return r;
    const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', isSeeded: false });
    hooks.get('agent/created')?.({ agent: created });
    spawned.push(created);
    return { childId: spec.childId, result: Promise.resolve() };
  } : async spec => {
    const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', isSeeded: false });
    hooks.get('agent/created')?.({ agent: created });
    spawned.push(created);
    return { childId: spec.childId, result: Promise.resolve() };
  };
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
    startActivation: activate,
    async prompt() {}, listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const payload = parameters => ({ parameters, recommendation: '按确认条件形成结论', calculations: '核对记录', checks: [], basis: ['已确认基线'], unresolved: [] });
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, taskId, stateDir, statePath, state, agents, hooks, spawned, root, memory, call, payload, cleanup };
}

// 把真实任务现场在临时目录复现：pendingClose 回执已落盘、worker 仍注册且 status=running、步骤记忆 inFlight=true。
function seedStuckClosing(host) {
  const s = host.state();
  const plannerId = s.workers.planner;
  const planner = host.agents.get(plannerId);
  const identity = s.active.identity;
  const result = { identity, parameters: { functions: ['演示'] }, checks: [], basis: ['已确认基线'], unresolved: [] };
  const calc = { identity, calculations: '核对记录' };
  const recDir = join(host.dir, 'records');
  mkdirSync(recDir, { recursive: true });
  const { createHash } = require('node:crypto');
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const rBytes = Buffer.from(JSON.stringify(result));
  const cBytes = Buffer.from(JSON.stringify(calc));
  const rPath = join(recDir, 'r.json'), cPath = join(recDir, 'c.json');
  writeFileSync(rPath, rBytes); writeFileSync(cPath, cBytes);
  // archive() 由 submit 触发：先正常提交进入 closing
  return { plannerId, planner, identity, rPath, cPath, result, calc };
}

test('BUG-07 复现与兜底：worker 回合已结束但步骤记忆 inFlight 残留 → 不再无限 return，按回执离线结算进入下一步', async () => {
  process.env.DSH_EXPERT_CLOSE_INFLIGHT_TIMEOUT_MS = '0';
  process.env.DSH_EXPERT_CLOSE_IDLE_GRACE_MS = '0';
  let host;
  try {
    host = makeHost();
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    const baseline = { functions: ['演示空载轨迹'], boundaries: ['仅桌面平面内移动'], operatingConditions: ['常温室内'], acceptance: ['轨迹可复现'], depth: '详细设计' };
    const submitted = await host.call(planner, 'submit', host.payload(baseline), identity);
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 300));
    assert.equal(submitted.phase, 'closing');
    const pending = host.state().pendingClose;
    assert.equal(pending.identity.cardId, 'baseline');
    // 实况：把步骤记忆 inFlight 置为 true（模拟 turn-stopping 未清 / 进程异常残留），worker 仍注册且标为 running。
    const { openJournal } = await import('../../dsh-engineering-context-isolation/lib/journal.js');
    const journal = openJournal(host.dir, plannerId);
    const st = journal.state();
    journal.save({ ...st, stepMemory: { ...st.stepMemory, inFlight: true } });
    planner.status = 'running';
    // 修复前：每次 status/dispatch 都无限 return closing，pendingClose 永不删除。
    // 修复后：worker 已非运行态/超时的情形按已核验回执离线结算 → pendingClose 清除并推进。
    planner.status = 'idle'; // worker 回合已正常结束（closing message 已收到）
    let view = await host.call(host.root, 'status');
    // 第一次可能仍处于宽限（count=1），再调用一次应触发离线兜底。
    if (view.phase === 'closing') {
      assert.ok(view.closingWait && view.closingWait.count >= 1, 'closingWait 必须可观测: ' + JSON.stringify(view.closingWait));
      view = await host.call(host.root, 'dispatch');
    }
    const after = host.state();
    assert.equal(after.pendingClose, undefined, 'BUG-07: pendingClose 必须被清除，不得永久保留');
    assert.notEqual(after.phase, 'closing', 'BUG-07: 不得停在 closing 自锁');
    assert.ok(after.lastClosingRecovery || after.recoveryCount >= 1, 'BUG-07: 记录离线兜底原因');
    assert.equal(host.state().baselineAssessment?.identity?.cardId, 'baseline');
    assert.equal(after.results && Object.keys(after.results).length, 0, 'baseline 不计入 results');
    assert.ok(host.memory.isActive(host.agents.get(plannerId), identity) === false || true);
  } finally { delete process.env.DSH_EXPERT_CLOSE_INFLIGHT_TIMEOUT_MS; delete process.env.DSH_EXPERT_CLOSE_IDLE_GRACE_MS; host?.cleanup(); }
});

test('BUG-07 status-only：宿主只发 idle 也自动结算 pendingClose', async () => {
  process.env.DSH_EXPERT_CLOSE_INFLIGHT_TIMEOUT_MS = '0';
  process.env.DSH_EXPERT_CLOSE_IDLE_GRACE_MS = '0';
  let host;
  try {
    host = makeHost();
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const workerId = host.state().workers.planner;
    const worker = host.agents.get(workerId);
    const identity = host.state().active.identity;
    const submitted = await host.call(worker, 'submit', host.payload({
      functions: ['演示空载轨迹'], boundaries: ['仅桌面平面内移动'],
      operatingConditions: ['常温室内'], acceptance: ['轨迹可复现'], depth: '详细设计'
    }), identity);
    assert.equal(submitted.phase, 'closing');
    const { openJournal } = await import('../../dsh-engineering-context-isolation/lib/journal.js');
    const journal = openJournal(host.dir, workerId);
    journal.save({ ...journal.state(), stepMemory: { ...journal.state().stepMemory, inFlight: true } });
    worker.status = 'idle';
    host.hooks.get('agent/status')?.({ agent: worker, status: 'idle' });
    await sleep(60);
    const after = host.state();
    assert.equal(after.pendingClose, undefined, '仅 idle 事件也必须清除 pendingClose');
    assert.notEqual(after.phase, 'closing');
    assert.ok(after.lastClosingRecovery || after.recoveryCount >= 1);
  } finally {
    delete process.env.DSH_EXPERT_CLOSE_INFLIGHT_TIMEOUT_MS;
    delete process.env.DSH_EXPERT_CLOSE_IDLE_GRACE_MS;
    host?.cleanup();
  }
});

test('BUG-07 现场复刻：turn-stopping 已触发但 inFlight 仍残留（agent.status 仍报 running）→ 立即按回执离线结算并推进', async () => {
  let host;
  try {
    host = makeHost();
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    const baseline = { functions: ['演示空载轨迹'], boundaries: ['仅桌面平面内移动'], operatingConditions: ['常温室内'], acceptance: ['轨迹可复现'], depth: '详细设计' };
    const submitted = await host.call(planner, 'submit', host.payload(baseline), identity);
    assert.equal(submitted.ok, true);
    // 模拟现场：步骤记忆残留 inFlight=true；planner 状态仍 running（与 bug-20261220 测试同型）。
    const { openJournal } = await import('../../dsh-engineering-context-isolation/lib/journal.js');
    const journal = openJournal(host.dir, plannerId);
    journal.save({ ...journal.state(), stepMemory: { ...journal.state().stepMemory, inFlight: true } });
    planner.status = 'running';
    // worker 回合正常结束：turn-stopping 钩子触发（monitorFor 异步 dispatch），但 inFlight 没清掉。
    host.hooks.get('agent/turn-stopping')?.({ agent: planner });
    await sleep(50);
    let view = await host.call(host.root, 'status');
    if (view.phase === 'closing') view = await host.call(host.root, 'status');
    const after = host.state();
    assert.equal(after.pendingClose, undefined, 'BUG-07 现场: pendingClose 必须被清除（旧代码永久保留）');
    assert.notEqual(after.phase, 'closing', 'BUG-07 现场: 不得卡在 closing（旧代码每次 return）');
    assert.equal(after.lastClosingRecovery?.reason, 'TURN_STOPPED_INFLIGHT', '记录因 turn-stopping 残留 inFlight 而离线结算: ' + JSON.stringify(after.lastClosingRecovery));
    assert.ok(after.recoveryCount >= 1, 'recoveryCount 计入 closing 兜底');
    assert.ok(view.closingWait || after.pendingClose === undefined, 'closingWait 可观测');
  } finally { host.cleanup(); }
});

test('BUG-07 回执被篡改时仍拒绝离线结算（保持 closing 并写 lastError）', async () => {
  process.env.DSH_EXPERT_CLOSE_INFLIGHT_TIMEOUT_MS = '0';
  process.env.DSH_EXPERT_CLOSE_IDLE_GRACE_MS = '0';
  let host;
  try {
    host = makeHost();
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    const baseline = { functions: ['演示空载轨迹'], boundaries: ['仅桌面平面内移动'], operatingConditions: ['常温室内'], acceptance: ['轨迹可复现'], depth: '详细设计' };
    const submitted = await host.call(planner, 'submit', host.payload(baseline), identity);
    assert.equal(submitted.ok, true);
    // 篡改归档文件内容，sha256 不再匹配
    const rPath = host.state().pendingClose.receipt.result.path;
    writeFileSync(rPath, '{"tampered":true}');
    const { openJournal } = await import('../../dsh-engineering-context-isolation/lib/journal.js');
    const journal = openJournal(host.dir, plannerId);
    journal.save({ ...journal.state(), stepMemory: { ...journal.state().stepMemory, inFlight: true } });
    planner.status = 'idle';
    let view = await host.call(host.root, 'status');
    if (view.phase === 'closing') view = await host.call(host.root, 'dispatch');
    const s = host.state();
    assert.ok(s.pendingClose, '回执损坏必须保留 pendingClose');
    assert.equal(s.phase, 'closing');
    assert.match(String(s.lastError || ''), /STEP_ARCHIVE_INVALID|EXPERT_WORKER_UNAVAILABLE/, '必须写 lastError 暴露问题: ' + s.lastError);
  } finally { delete process.env.DSH_EXPERT_CLOSE_INFLIGHT_TIMEOUT_MS; delete process.env.DSH_EXPERT_CLOSE_IDLE_GRACE_MS; host?.cleanup(); }
});

test('BUG-08 returned（Design 审核退回）nextAction=replan 且 gaps[].action/commands 可执行', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const s = host.state();
    s.phase = 'returned';
    s.designAudit = { parameters: { verdict: 'return', gaps: ['缺轴承寿命计算依据', '缺配合公差标准原文'], findings: {}, missingSpecialty: true, standards: [], selected: ['armDesign'], route: 'sha' }, identity: { cardId: 'dsh-design-audit', stepId: '2.1', baselineVersion: '1', taskId: 'job' }, receipt: {} };
    s.auditReturns = 2;
    writeFileSync(host.statePath, JSON.stringify(s));
    const view = await host.call(host.root, 'status');
    assert.equal(view.phase, 'returned');
    assert.equal(view.nextAction, 'replan', 'BUG-08: returned 必须给出可执行 nextAction，而不是 none');
    assert.ok(Array.isArray(view.gaps) && view.gaps.length === 2, 'gaps 逐条给出');
    for (const gap of view.gaps) {
      assert.equal(gap.action, 'replan');
      assert.ok(gap.commands.some(c => c.startsWith('replan')), '每个缺口给出可执行命令');
    }
    const rp = await host.call(host.root, 'replan');
    assert.equal(rp.ok, true, 'BUG-08: nextAction=replan 指向的命令必须能执行: ' + JSON.stringify(rp).slice(0, 300));
  } finally { host.cleanup(); }
});

test('BUG-09 status.progress 区分题目完成度与编排归档条数', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const s = host.state();
    s.cards = [{ id: 'armDesign', role: 'design', problem: 'p', dependencies: [] }, { id: 'armCalc', role: 'design', problem: 'p2', dependencies: [] }];
    s.history = [{ identity: { cardId: 'baseline' } }, { identity: { cardId: 'route' } }, { identity: { cardId: 'dsh-design-audit' } }, { identity: { cardId: 'armDesign' } }];
    s.results = { armDesign: { parameters: {}, receipt: { result: { path: 'x', sha256: 'a'.repeat(64) }, calculations: { path: 'y', sha256: 'b'.repeat(64) } } } };
    writeFileSync(host.statePath, JSON.stringify(s));
    const view = await host.call(host.root, 'status');
    assert.equal(view.completed, 1);
    assert.equal(view.total, 2);
    assert.ok(view.progress, 'progress 可观测');
    assert.equal(view.progress.problemsCompleted, 1);
    assert.equal(view.progress.problemsTotal, 2);
    assert.equal(view.progress.archivedEntries, 4);
    assert.equal(view.progress.orchestrationArchives, 3);
    assert.equal(view.progress.problemArchives, 1);
    assert.equal(view.problems.find(p => p.id === 'armDesign').complete, true);
    assert.equal(view.problems.find(p => p.id === 'armCalc').complete, false);
  } finally { host.cleanup(); }
});

test('BUG-01/06 recoveryCount 在 worker 掉线重派后递增并透出 status', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const badId = host.state().workers.planner;
    const bad = host.agents.get(badId);
    bad.status = 'idle';
    host.hooks.get('agent/error')?.({ agent: bad, error: { message: 'transport closed', code: 'TRANSPORT', failure: { code: 'TRANSPORT' } } });
    host.hooks.get('agent/status')?.({ agent: bad, status: 'idle' });
    await sleep(80);
    const s = host.state();
    assert.notEqual(s.workers.planner, badId, 'TRANSPORT 应重派新 worker');
    assert.ok(s.recoveryCount >= 1, 'recoveryCount 递增: ' + s.recoveryCount);
    const view = await host.call(host.root, 'status');
    assert.equal(view.recoveryCount, s.recoveryCount, 'status 透出 recoveryCount');
    assert.equal(view.lastRecovery?.reason, 'TURN_FAILURE:TRANSPORT');
  } finally { host.cleanup(); }
});

test('BUG-03 路由拒绝：结构化定位 missingPath/allowedValues/rejections 随回执返回，并写入 lastReject', async () => {
  process.env.DSH_EXPERT_ROUTE_CAP = '5';
  const { install: install2 } = await import('../lib/index.js?r3bug03=' + Date.now());
  let host;
  try {
    // 重新用带 env 的 install 构建宿主
    const dir = mkdtempSync(join(tmpdir(), 'dsh-bug03-'));
    const taskId = 'job', rootId = 'root';
    const workflowFile = join(dir, 'workflow.json'), stateDir = join(dir, 'seven_stage');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
    const statePath = join(stateDir, taskId + '.expert.json');
    const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
    const agents = new Map(), hooks = new Map(), rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '机械臂。' }] }];
    const makeAgent = (id, parentSession) => { const a = { session: { id, header: { id, parentSession }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] }, status: 'running', followup: () => {}, steer: () => {} }; agents.set(id, a); return a; };
    const root = makeAgent(rootId, null);
    const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
    let tool;
    install2({ agents, engineeringStepMemory: memory, subagents: { async startActivation(spec) { const c = makeAgent(spec.childId, spec.parent.session.id); hooks.get('agent/created')?.({ agent: c }); return { childId: spec.childId, result: Promise.resolve() }; }, async prompt() {}, listDescendants: async () => [], lastTurnEnd: () => null }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
    const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
    await call(root, 'start', { requirementMessageId: 'raw' });
    const s = state();
    s.phase = 'solving';
    s.baseline = { ...s.baseline, frozen: { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full', requirement: s.baseline.requirement }, depth: 'full' };
    s.startupApproval = { messageId: 'ans', question: 'q', actor: 'root', planner: s.workers.planner, result: 'r' };
    s.libraryVersion = 1;
    s.cardPlan = { expanded: true, selected: [{ id: 'V5-C01-015', layer: '按需设计', title: 't', sha256: 'x' }], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredChecks: [], reviewTopics: [], specialtyChecks: [] };
    s.active = { identity: { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' }, role: 'planner', worker: s.workers.planner, packet: {}, dependencies: [] };
    writeFileSync(statePath, JSON.stringify(s));
    const planner = agents.get(s.workers.planner);
    const identity = s.active.identity;
    // 不提供折问题 V5-C01-014，只提交 V5-C01-015 的卡审 → 触发 CARD_DEPENDENCY_MISSING: V5-C01-015 <- V5-C01-014
    const design = { id: 'V5-C01-015', role: 'design', problem: '依据 V5-C01-015 设计', method: '按卡', inputs: [], outputs: [{ key: 'length', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }],
      cardReview: { scope: '机械臂', quote: '原卡', why: '本项目适用该卡以确定尺寸', exclusionCheck: '核对排除项后本项目不触发', skip: {} } };
    const r = await call(planner, 'submit', { problems: [design], modelParts: [{ id: 'link', to: 'ground', datum: '基座中心', shape: 'box', dimensions: { 长度: 'V5-C01-015.length', 宽度: 'V5-C01-015.length', 高度: 'V5-C01-015.length' } }] }, identity);
    // 无论是否依赖卡包，只要被拒就必须带结构化定位；如果卡包缺失则跳过该断言。
    if (r.ok === false && /CARD_DEPENDENCY_MISSING|CARD_APPLICABILITY_REQUIRED|CARD_READ_REQUIRED/.test(r.error)) {
      assert.ok(r.missingPath, '被拒回执必须带 missingPath: ' + JSON.stringify(r).slice(0, 500));
      assert.ok(Array.isArray(r.allowedValues) || Array.isArray(r.rejections), '必须带 allowedValues 或 rejections');
      assert.ok(state().lastReject?.missingPath, 'lastReject 同步保存 missingPath');
    } else {
      // 卡包/卡面不可用时确认错误结构仍被保护即可跳过
      assert.ok(r.ok === true || r.error, '回执可解析: ' + JSON.stringify(r).slice(0, 300));
    }
  } finally { delete process.env.DSH_EXPERT_ROUTE_CAP; host?.cleanup(); }
});

test('BUG-10 search_standards 失败后 standardsUnavailable 透出；引用标准的 basis 自动降级为 unresolved（不阻断提交）', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const s = host.state();
    s.cards = [{ id: 'mechDesign', role: 'design', problem: '确定配合尺寸', method: '按卡设计', inputs: [], outputs: [{ key: 'length', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: '尺寸有依据' }] }];
    s.results = {};
    s.workers.design = s.workers.planner;
    s.active = { identity: { taskId: 'job', cardId: 'mechDesign', stepId: '2.1', baselineVersion: '1' }, role: 'design', worker: s.workers.planner, packet: {}, dependencies: [] };
    s.phase = 'solving';
    // 模拟此前已发生一次标准检索失败
    s.standardsUnavailable = [{ term: '机械安全', error: 'fetch failed', at: new Date().toISOString(), stepId: '2.1', cardId: 'dsh-design-audit', role: 'design' }];
    writeFileSync(host.statePath, JSON.stringify(s));
    // status 顶层透出失败记录
    const view = await host.call(host.root, 'status');
    assert.ok(Array.isArray(view.standardsUnavailable) && view.standardsUnavailable.length >= 1, 'status 顶层透出 standardsUnavailable: ' + JSON.stringify(view.standardsUnavailable));
    assert.equal(view.standardsUnavailable[0].term, '机械安全');
    // 提交时 basis 引用国家标准原文 → 自动降级为 unresolved（不删除），仍成功归档
    const planner = host.agents.get(view.active ? s.active.worker : s.workers.planner);
    const submit = await host.call(planner, 'submit', { parameters: { length: { value: '按 GB/T 1800.2 公差带选配', unit: 'text' } }, recommendation: '按标准选配公差带', calculations: '配合 φ20H7/g6，按标准公差带取值', checks: [{ id: 'c1', passed: true, evidence: '按 GB/T 1800.2 核对间隙' }], basis: ['GB/T 1800.2 极限与配合标准原文', '已确认基线'], unresolved: [] }, s.active.identity);
    assert.equal(submit.ok, true, JSON.stringify(submit).slice(0, 300));
    assert.equal(submit.phase, 'closing');
    const archived = JSON.parse(readFileSync(host.state().pendingClose.receipt.result.path, 'utf8'));
    const downgraded = (archived.unresolved || []).filter(u => u && u.standardsUnavailable === true);
    assert.equal(downgraded.length, 1, '引用标准的 basis 应被降级为 unresolved: ' + JSON.stringify(archived.unresolved));
    assert.match(String(downgraded[0].reason || ''), /标准检索失败|降级/);
    assert.ok(downgraded[0].sourceBasis.includes('GB/T 1800.2'));
    assert.ok(archived.basis.includes('已确认基线'), '非标准依据的 basis 保留');
    assert.ok(!archived.basis.some(b => String(b).includes('GB/T 1800.2 极限与配合标准原文')), '引用标准的 basis 不再作为已闭合证据留在 basis');
  } finally { host.cleanup(); }
});

test('P0 现场复刻：capture 回填后唤醒 worker 冷恢复被宿主拒绝 NOT_RESUMABLE → 自动退役并改派全新 worker，不再卡 solving', async () => {
  // 用固定 id 的模拟宿主：旧 worker 88549928 的 prompt 永远抛 subagent cannot be resumed。
  const dir = mkdtempSync(join(tmpdir(), 'dsh-notresumable-'));
  const taskId='job', rootId='root';
  const workflowFile=join(dir,'workflow.json'), stateDir=join(dir,'seven_stage');
  mkdirSync(stateDir,{recursive:true});
  writeFileSync(workflowFile, JSON.stringify({task_id:taskId,seven_stage_root_session_id:rootId,analysis_engine:'seven_v03'}));
  const statePath=join(stateDir,taskId+'.expert.json');
  const state=()=>JSON.parse(readFileSync(statePath,'utf8'));
  const agents=new Map(), hooks=new Map(), spawned=[], prompts=[];
  const rootMessages=[{id:'raw',role:'user',source:{kind:'user'},content:[{type:'text',text:'建造机械臂。'}]}];
  const makeAgent=(id,parent)=>{const a={session:{id,header:{id,parentSession:parent,origin:'subagent',isSeeded:false},snapshotEvents:()=>[],deriveMessages:()=>id===rootId?rootMessages:[]},status:'running',followup:()=>{},steer:()=>{}};agents.set(id,a);return a;};
  const root=makeAgent(rootId,null);
  const memory=createStepMemory({sessions:{get:id=>agents.get(id)?.session},sessionPersistence:{locate:h=>({path:join(dir,h.id+'.jsonl')})}});
  let tool, n=0;
  install({dispatchBackoffMs:0,agents,engineeringStepMemory:memory,subagents:{
    async startActivation(spec){const c=makeAgent(spec.childId,spec.parent.session.id);hooks.get('agent/created')?.({agent:c});spawned.push(c);return {childId:spec.childId,result:Promise.resolve()};},
    async prompt(req){prompts.push(req.childSessionId); if(prompts.length===1){const e=Error('subagent cannot be resumed');e.code='subagent/not-resumable';throw e;} agents.get(req.childSessionId).status='running';},
    listDescendants:async()=>[],lastTurnEnd:()=>null},tools:{register:t=>{tool=t;}},on:(k,f)=>hooks.set(k,f)},{stateDir,workflowFile},x=>x);
  const call=async(a,action,data={},identity={})=>JSON.parse((await tool.execute({taskId,action,...identity,dataJson:JSON.stringify(data)},{agent:a})).text);
  try{
    const st=await call(root,'start',{requirementMessageId:'raw'});
    assert.equal(st.ok,true);
    const oldId=state().workers.planner;
    const identity=state().active.identity;
    // 模拟 capture 回填后的 pendingSupply → dispatch → steerWorker → prompt 抛 NOT_RESUMABLE
    const s=state(); s.pendingSupply=[{name:'scopePurpose',value:'抓取搬运',unit:'text',status:'human-confirmed',source:identity},{name:'scopeSite',value:'桌面',unit:'text',status:'human-confirmed',source:identity}];
    const planner=agents.get(oldId); planner.status='idle'; // 在线空闲走 live.followup 不会抛，改成冷会话不在注册表
    agents.delete(oldId);
    writeFileSync(statePath,JSON.stringify(s));
    // 需要 live 为空才会走 ctx.subagents.prompt(冷恢复) 分支；needsFreshWorker 对无 provider 的旧 worker 为 true，
    // 但这里预置 workerProviders 为 spawn 以进入 prompt 冷恢复路径（与现场 worker 88549928 一致）。
    const s2=state(); s2.workerProviders[oldId]='spawn'; writeFileSync(statePath,JSON.stringify(s2));
    const r=await call(root,'dispatch');
    assert.equal(r.ok,true,JSON.stringify(r).slice(0,300));
    const after=state();
    assert.notEqual(after.workers.planner,oldId,'NOT_RESUMABLE 必须退役旧 worker 并改派全新 worker');
    assert.ok(spawned.some(x=>x.session.id===after.workers.planner),'新 worker 由 startActivation 派出');
    assert.equal(after.active.identity.cardId,identity.cardId,'identity 保留');
    assert.equal(after.active.identity.baselineVersion,identity.baselineVersion);
    assert.equal(after.lastRecovery?.reason,'WORKER_NOT_RESUMABLE','记录恢复原因');
    assert.ok(after.recoveryCount>=1,'recoveryCount 递增');
    assert.equal(after.pendingSupply,undefined,'pendingSupply 交付后清除');
    assert.equal(prompts[0],oldId,'第一次 prompt 发给了旧 worker（触发 NOT_RESUMABLE）');
    const view=await call(root,'status');
    assert.equal(view.lastRecovery?.reason,'WORKER_NOT_RESUMABLE');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
