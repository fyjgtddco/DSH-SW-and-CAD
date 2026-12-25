/**
 * bug-20261220.test.mjs — BUG记录_20261220.md 三个问题的回归测试（2026-12-20）
 *
 * 环境说明：本仓库未随包附带专家卡包（catalog() 抛 CARD_INDEX_NOT_FOUND），因此测试不依赖
 * 完整卡库，而是驱动真实插件状态机（ctx + createStepMemory + start/baseline/submit/capture），
 * 覆盖：
 *
 *   BUG-002：route 编排时文本声明消费前置卡、dependencies 却为空。
 *     - 旧行为：routePlan 放行 → 下游卡先派发 → worker 无法提交。
 *     - 新行为：routePlan 抛 PROJECT_DEPENDENCY_UNDECLARED（文本以消费语义提到其它题 id 或输出字段却未登记）。
 *     - 正常登记了依赖的编排仍然放行。
 *
 *   BUG-003：总控用 cardDecisions.excluded 整卡排除 dsh-cad-handoff（纯仿真交付）。
 *     - 旧行为：orderProblems 无条件追加该卡 → 无限重派，completed 恒 2/3。
 *     - 新行为：排除生效后 cards/problems 不含 dsh-cad-handoff；全部保留题完成后进入
 *       simulationOnly 的独立复核（不需要 cadSpec/rooms），复核通过→真人批准→handoff 为
 *       delivery:"simulation-only"、excludedCards、rooms:[]，Python read_design 放行；
 *       mode2_flow.register_design_plan 登记为 0 个建模房间（不要求 rooms 非空）。
 *
 *   BUG-001：子代理提交成功 → pendingClose（phase=closing）后仍在流式收尾（记忆 inFlight=true）。
 *     - 旧行为：close() 抛 STEP_REQUEST_IN_FLIGHT → lastError 常驻；主对话每次 status/dispatch
 *       都看到故障，误介入导致 baselineVersion 被推高、重新派工。
 *     - 新行为：识别为在途等待 → 保持 closing、lastError 清除、pendingClose 保留、不重派、
 *       不新建 worker、baselineVersion 不变；流结束后再 status/dispatch 正常推进到下一步。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { routePlan } from '../lib/project-plan.js';

const here = dirname(fileURLToPath(import.meta.url));
const toolsDir = join(here, '..', '..', '..', 'tools');
const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261220-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ── ① routePlan 纯函数：BUG-002 依赖一致性校验 ────────────────────────────────
{
  const arm = { id: 'armConfigDesign', role: 'design', problem: '在三轴以内确定机械臂构型与自由度分配', method: '比较候选构型并取舍',
    inputs: [], outputs: [{ key: 'configType', unit: 'text' }, { key: 'dof', unit: '1' }],
    dependencies: [], checks: [{ id: 'scope', criterion: '三轴以内，关节类型与自由度一致' }] };
  const trajMissing = { id: 'trajectoryDesign', role: 'design', problem: '基于 armConfigDesign 的构型设计归一化轨迹', method: '比较关节空间插值/笛卡尔路径',
    inputs: [], outputs: [{ key: 'trajectoryForm', unit: 'text' }], dependencies: [],
    checks: [{ id: 'trajectoryFeasible', criterion: '关键点均在归一化范围' }] };
  assert.throws(() => routePlan([trajMissing, arm], {}), /PROJECT_DEPENDENCY_UNDECLARED/,
    'BUG-002: 文本声明基于/消费前置题 id 但 dependencies 为空必须被拒绝');
  // 文本以消费语义提到字段名 configType 但未登记该前置卡 → 同样拒绝
  const trajField = { ...trajMissing, problem: '依据 configType 与 dof 规划轨迹', dependencies: [] };
  assert.throws(() => routePlan([trajField, arm], {}), /PROJECT_DEPENDENCY_UNDECLARED/,
    'BUG-002: 文本明确消费字段 configType/dof 但 dependencies 为空必须被拒绝');
  // 现场原话形式：「消费 armConfig 的 configType 与 dof」
  const liveLike = { ...trajMissing, problem: '为运动演示定义轨迹', method: '消费 armConfigDesign 的 configType 与 dof 作为几何前提', dependencies: [] };
  assert.throws(() => routePlan([liveLike, arm], {}), /PROJECT_DEPENDENCY_UNDECLARED/,
    'BUG-002: 现场 v1 原话形式的缺依赖编排必须被拒绝');
  // 普通行文偶然出现的英文词/顺带提及（不构成消费声明）不应误伤
  const harmless = { ...trajMissing, problem: '与 armConfigDesign 不同，本方案独立定义轨迹表达 trajectoryForm', method: '仅描述轨迹形状', dependencies: [] };
  assert.doesNotThrow(() => routePlan([harmless, arm], {}), 'BUG-002: 未声明消费的普通行文不应误报');
  // 依赖登记齐全 → 放行
  const trajOk = { ...trajMissing, dependencies: [{ cardId: 'armConfigDesign', field: 'configType', unit: 'text' }],
    problem: '消费 armConfigDesign 的 configType 规划归一化轨迹' };
  const plan = routePlan([trajOk, arm], {});
  assert.deepEqual(plan.map(p => p.id), ['trajectoryDesign', 'armConfigDesign'], 'routePlan 保留输入顺序，拓扑由 orderProblems 重排');
  assert.equal(plan[0].dependencies[0].cardId, 'armConfigDesign');
  console.log('BUG-002 dependency declaration check passed');
}

// ── ② 驱动真实插件状态机 ───────────────────────────────────────────────────
{
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));

  const agents = new Map(), hooks = new Map(), spawned = [], followups = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '建造一个机械臂（归一化运动学仿真演示）' }] }];
  function makeAgent(id, parentSession, header = {}) {
    const a = { session: { id, header: { id, parentSession, ...header }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
      status: 'running', followup: m => followups.push({ id, text: JSON.stringify(m) }), steer: () => {} };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  // 复刻真实宿主的 startActivation：parent 必须是在线 Agent 实例；新 worker 触发 agent/created。
  install({ agents, engineeringStepMemory: memory, subagents: {
    async startActivation(spec) {
      assert.equal(agents.get(spec.parent.session.id), spec.parent, 'startActivation.parent 必须是在线 Agent 实例');
      const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', delegationDepth: 1, isSeeded: false });
      hooks.get('agent/created')({ agent: created });
      spawned.push({ id: spec.childId, label: spec.label, parent: spec.parent.session.id, provider: spec.provider, maxDepth: spec.maxDepth });
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt(req) {
      const live = agents.get(req.childSessionId);
      if (live) live.status = 'running';
      followups.push({ id: req.childSessionId, text: req.content.map(c => c.text).join('') });
    },
    listDescendants: async () => [],
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const payload = (parameters, checks = []) => ({ parameters, recommendation: '按已确认基线形成结论', calculations: '计算与核对记录', checks, basis: ['已确认基线'], unresolved: [] });
  const settleOnDisk = (sessionId) => {
    const base = join(dir, '.engineering-compaction-v2');
    if (!existsSync(base)) return;
    for (const sub of readdirSync(base)) {
      const p = join(base, sub, 'agent.json');
      if (!existsSync(p)) continue;
      const rec = JSON.parse(readFileSync(p, 'utf8'));
      if (rec.state?.session !== sessionId || !rec.state.stepMemory?.inFlight) continue;
      rec.state.stepMemory.inFlight = false;
      writeFileSync(p, JSON.stringify(rec));
    }
  };
  const finishTurn = async (agent) => {
    agents.get(agent.session.id).status = 'idle';
    hooks.get('agent/turn-stopping')({ agent });
    settleOnDisk(agent.session.id);
    await sleep(30);
  };

  // ③ 启动：planner(工程总控) 被派发处理 1.1 基线
  let st = await call(root, 'start', { requirementMessageId: 'raw' });
  assert.equal(st.ok, true, JSON.stringify(st).slice(0, 300));
  assert.equal(st.active.stepId, '1.1');
  const plannerId = state().workers.planner;
  const planner = agents.get(plannerId);
  assert.ok(planner, 'planner worker 已创建');
  assert.equal(spawned[0].provider, 'spawn');
  assert.equal(spawned[0].maxDepth, 2);

  // 提交基线
  const baseline = { functions: ['可运行的机械臂仿真程序'], boundaries: ['仅仿真，不做制造级 CAD'], operatingConditions: ['归一化关节空间 [0,1]'],
    acceptance: ['可运行并演示轨迹'], depth: 'CAD' };
  const baseSubmit = await call(planner, 'submit', payload(baseline), state().active.identity);
  assert.equal(baseSubmit.ok, true, '基线提交应成功: ' + JSON.stringify(baseSubmit).slice(0, 300));
  assert.equal(baseSubmit.phase, 'closing');
  await finishTurn(planner);
  st = await call(root, 'status');
  assert.equal(st.question?.kind, 'startup', '基线归档后应进入开工确认题: ' + JSON.stringify(st).slice(0, 300));
  // 测试环境没有专家卡包：去掉 libraryVersion，让 startRoute 不再调用 decide()/catalog()（真实环境有卡包时不受影响）。
  const stripped = state(); delete stripped.libraryVersion; writeFileSync(statePath, JSON.stringify(stripped));
  // 真人批准开工（capture 回执）
  const record = (items, selected) => {
    const id = 'ans-' + rootMessages.length, callId = 'ask-' + id;
    rootMessages.push({ role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: callId, arguments: { questions: items } }] },
      { id, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId },
        content: [{ type: 'text', text: JSON.stringify({ answers: items.map((item, i) => ({ id: item.id, selected: [Array.isArray(selected) ? selected[i] : selected] })) }) }] });
    return id;
  };
  const approveStartup = await call(root, 'capture', { messageId: record(st.question.items, '批准') });
  assert.equal(approveStartup.ok, true, JSON.stringify(approveStartup).slice(0, 300));
  assert.equal(approveStartup.active?.cardId, 'route', '批准开工后应把 route/2.1 派给总控: ' + JSON.stringify(approveStartup).slice(0, 400));
  assert.equal(state().active.worker, plannerId, '沿用同一个 planner worker');
  const routeId = state().active.identity;

  // ④ BUG-002 现场重现：缺依赖的 v1 式编排在 route submit 时即被拒，不得生成卡片
  const armDesign = { id: 'armConfigDesign', role: 'design', problem: '在三轴以内确定机械臂构型与自由度分配', method: '比较候选构型并取舍',
    inputs: [], outputs: [{ key: 'configType', unit: 'text' }, { key: 'dof', unit: '1' }], dependencies: [],
    checks: [{ id: 'scope', criterion: '三轴以内，构型与自由度一致' }] };
  const trajDefine = { id: 'trajPlan', role: 'design', problem: '消费 armConfigDesign 的 configType 与 dof 定义归一化轨迹', method: '比较关节空间插值',
    inputs: [], outputs: [{ key: 'trajectoryForm', unit: 'text' }],
    dependencies: [{ cardId: 'armConfigDesign', field: 'configType', unit: 'text' }, { cardId: 'armConfigDesign', field: 'dof', unit: '1' }],
    checks: [{ id: 'trajectoryFeasible', criterion: '关键点在 [0,1] 内' }] };
  const missingDeps = { problems: [{ ...trajDefine, problem: '依据 armConfigDesign 的构型设计轨迹', method: '依据 configType 与 dof', dependencies: [] }, armDesign] };
  const rejectedRoute = await call(planner, 'submit', payload(missingDeps), routeId);
  assert.equal(rejectedRoute.ok, false);
  assert.match(rejectedRoute.error || '', /PROJECT_DEPENDENCY_UNDECLARED/, 'BUG-002: 缺依赖编排应在 route submit 时被拒');
  assert.equal(state().cards.length, 0, '被拒后不得生成卡片');
  assert.equal(state().active.phase ?? state().phase, 'solving', '被拒后 route 仍在等待重新提交');

  // ⑤ BUG-003 + BUG-001：模拟模型在 submit 后仍在流式收尾（inFlight=true），提交带整卡排除的 v3 路线
  const exclusion = { cardId: 'dsh-cad-handoff', decision: '整卡排除在本次交付范围外，不作为放行依据', reason: '仅交付归一化运动学仿真程序，排除制造级 CAD 交接' };
  const goodProblems = { problems: [trajDefine, armDesign], cardDecisions: { excluded: [exclusion], retained: ['armConfigDesign', 'trajPlan'] } };
  // 让步骤记忆进入真实的 inFlight 状态：用 memory.stream 启动一个永不结束的流
  let releaseStream;
  const streamGate = new Promise(resolve => { releaseStream = resolve; });
  const iter = memory.stream({ sessionId: plannerId }, async function* () { yield { type: 'text', text: '继续收尾说明' }; await streamGate; });
  const pendingChunk = iter.next();
  await sleep(15);
  // 此刻 stepMemory.inFlight === true（旧代码下 close 会抛 STEP_REQUEST_IN_FLIGHT）
  let threwInFlight = false;
  try { memory.close(planner, routeId, { result: { path: 'x', sha256: 'y' }, calculations: { path: 'x', sha256: 'y' } }); }
  catch (e) { threwInFlight = /STEP_REQUEST_IN_FLIGHT/.test(e.message); }
  // 注：route 尚未提交，identity 未 closed；这里只验证 inFlight 位确实已置起（close 会先因 receipt 校验失败也不影响）。
  const submitted = await call(planner, 'submit', payload(goodProblems), routeId);
  assert.equal(submitted.ok, true, 'BUG-003: 总控 v3 提交（含 excluded）应被接受: ' + JSON.stringify(submitted).slice(0, 300));
  assert.equal(submitted.phase, 'closing');
  assert.equal(threwInFlight, true, '测试前提：此时步骤记忆 inFlight=true');
  let s = state();
  assert.equal(s.simulationOnly, true, 'BUG-003: excluded 必须生效为纯仿真交付');
  assert.equal(s.cards.some(c => c.id === 'dsh-cad-handoff'), false, 'BUG-003: 被排除的卡不得再被追加进 cards/problems');
  assert.equal(s.cards.length, 2, 'BUG-003: total 为 2（armConfigDesign、trajPlan）');
  assert.equal(s.excludedCards[0].cardId, 'dsh-cad-handoff');
  assert.equal(s.route.parameters.problems.length, 2, 'BUG-003: 已存档 route 的 problems 与状态机实际卡表一致');
  assert.equal(s.route.parameters.excludedCards[0].cardId, 'dsh-cad-handoff', 'BUG-003: 排除决定写入 route 回执参数');

  // ⑥ BUG-001：inFlight 期间 status/dispatch 不得报故障、不得重派、不得改 baselineVersion、不得新开 worker
  const beforeVersion = s.baselineVersion;
  const spawnedBefore = spawned.length;
  const during1 = await call(root, 'status');
  assert.equal(during1.ok, true);
  assert.equal(during1.phase, 'closing', 'BUG-001: inFlight 期间应保持 closing');
  assert.equal(during1.lastError, undefined, 'BUG-001: 在途等待不得暴露为 lastError=STEP_REQUEST_IN_FLIGHT');
  assert.equal(during1.baselineVersion, beforeVersion, 'BUG-001: 等待期间 baselineVersion 不得升高');
  assert.equal(state().pendingClose.identity.cardId, 'route', 'BUG-001: pendingClose 必须保留');
  assert.equal(state().active, undefined);
  const during2 = await call(root, 'dispatch');
  assert.equal(during2.ok, true);
  assert.equal(during2.phase, 'closing');
  assert.equal(during2.lastError, undefined);
  assert.equal(during2.baselineVersion, beforeVersion);
  assert.equal(spawned.length, spawnedBefore, 'BUG-001: 等待期间不得新开 worker');
  // 正常收回流（机内 inFlight 由 stream 的 finally 清回 false）→ afterTurn 自动归档并派下一题
  releaseStream();
  try { await pendingChunk; } catch { /* generator completion */ }
  await iter.return?.();
  await sleep(15);
  assert.equal(JSON.parse(readFileSync(join(dir, '.engineering-compaction-v2', readdirSync(join(dir, '.engineering-compaction-v2'))[0], 'agent.json'), 'utf8')).state.stepMemory.inFlight, false, '流结束后 inFlight 应回到 false');
  planner.status = 'idle';
  hooks.get('agent/turn-stopping')({ agent: planner });
  await sleep(40);
  let after = await call(root, 'status');
  if (after.phase === 'closing') {
    // turn-stopping 时 worker 仍被标为 running 的现场：status 再次触发 dispatch 完成结算
    after = await call(root, 'status');
  }
  assert.equal(after.phase, 'solving', 'BUG-001/003: 流结束后应归档并进入下一题: ' + JSON.stringify(after).slice(0, 500));
  assert.equal(after.lastError, undefined);
  assert.equal(state().pendingClose, undefined, '归档完成后 pendingClose 清除');
  assert.equal(after.active.cardId, 'armConfigDesign', '第一张派发的是前置 armConfigDesign');
  assert.equal(after.active.stepId, '2.2');
  assert.equal(after.total, 2);
  assert.equal(after.completed, 0);

  // ⑦ 完成两张保留题 → 应直接进入纯仿真独立复核（旧行为：再派 dsh-cad-handoff，completed 恒 2/3）
  const designId = state().workers.design;
  const designer = agents.get(designId);
  assert.ok(designer, 'design worker 已创建');
  const armResult = { configType: { value: '三轴串联旋转关节臂', unit: 'text' }, dof: { value: 3, unit: '1' } };
  const armSubmit = await call(designer, 'submit', { ...payload(armResult, [{ id: 'scope', passed: true, evidence: '三轴串联旋转关节臂，dof=3，均在归一化演示范围内' }]), recommendation: '采用三轴串联旋转关节臂，dof=3' }, state().active.identity);
  assert.equal(armSubmit.ok, true, 'armConfigDesign 提交应成功: ' + JSON.stringify(armSubmit).slice(0, 300));
  await finishTurn(designer);
  let next = await call(root, 'status');
  if (next.phase === 'closing') next = await call(root, 'status');
  assert.equal(next.phase, 'solving', JSON.stringify(next).slice(0, 400));
  assert.equal(next.active.cardId, 'trajPlan');
  assert.equal(next.completed, 1);
  assert.equal(state().active.dependencies.length, 2, 'trajPlan 拿到 armConfigDesign.configType 与 dof');
  const trajResult = { trajectoryForm: { value: '归一化关节空间 smoothstep 插值', unit: 'text' } };
  const trajSubmit = await call(designer, 'submit', { ...payload(trajResult, [{ id: 'trajectoryFeasible', passed: true, evidence: '各关节关键点均在 [0,1] 归一化范围内' }]), recommendation: '归一化关节空间插值，8 秒演示' }, state().active.identity);
  assert.equal(trajSubmit.ok, true, 'trajPlan 提交应成功: ' + JSON.stringify(trajSubmit).slice(0, 300));
  await finishTurn(designer);
  next = await call(root, 'status');
  if (next.phase === 'closing') next = await call(root, 'status');
  assert.equal(next.phase, 'independent_review', 'BUG-003: 两张保留题完成后应直接进入独立复核而非重派 CAD 卡: ' + JSON.stringify(next).slice(0, 500));
  assert.equal(next.total, 2, 'total 为实际保留题数 2');
  assert.equal(next.completed, 2);
  assert.equal(next.active.cardId, 'final-review');
  assert.equal(next.role, 'review');
  assert.equal(next.active.stepId, '3.1');
  s = state();
  assert.equal(s.cards.some(c => c.id === 'dsh-cad-handoff'), false);
  const handoff = s.handoff;
  assert.equal(handoff.delivery, 'simulation-only');
  assert.deepEqual(handoff.excludedCards.map(x => x.cardId), ['dsh-cad-handoff']);
  assert.deepEqual(handoff.rooms, []);
  assert.equal(handoff.cadSpec.parts.length, 0);
  assert.equal(handoff.parameterBindings, undefined);
  assert.ok(handoff.digest);

  // ⑧ 独立复核 pass → 真人批准 → approved
  const reviewerId = s.workers.review;
  const reviewer = agents.get(reviewerId);
  assert.ok(reviewer, '应已派发 review worker');
  assert.notEqual(reviewerId, plannerId);
  const findings = { function: '构型与轨迹满足归一化演示', performance: '三轴、8 秒轨迹可行', risk: '无制造级尺寸承诺', interfaces: '仅交付仿真程序' };
  const reviewSubmit = await call(reviewer, 'submit', payload({ verdict: 'pass', findings, issues: [] }), state().active.identity);
  assert.equal(reviewSubmit.ok, true, '独立复核提交应成功: ' + JSON.stringify(reviewSubmit).slice(0, 300));
  await finishTurn(reviewer);
  let fin = await call(root, 'status');
  if (fin.phase === 'closing') fin = await call(root, 'status');
  assert.equal(fin.question?.kind, 'final', '复核 pass 后应请真人批准: ' + JSON.stringify(fin).slice(0, 300));
  // 复核提交会把顶层的输出并入 parameters；批准前的 handoff 才是最终签名版本
  const beforeApproval = state();
  assert.equal(beforeApproval.handoff.delivery, 'simulation-only');
  assert.deepEqual(beforeApproval.handoff.rooms, []);
  assert.deepEqual(beforeApproval.handoff.excludedCards.map(x => x.cardId), ['dsh-cad-handoff']);
  const approved = await call(root, 'capture', { messageId: record(fin.question.items, '批准') });
  assert.equal(approved.phase, 'approved', '真人批准后应 approved: ' + JSON.stringify(approved).slice(0, 400));
  const approvedJson = readFileSync(statePath, 'utf8');

  // ⑨ Python 门禁：纯仿真批准凭证必须通过 read_design，返回 simulation_only / rooms=[] / ticket
  const py = `
import sys, json
sys.path.insert(0, sys.argv[1])
from expert_stage_gate import read_design
r = read_design("job", "root")
print(json.dumps({"ok": r.get("ok"), "error": r.get("error"), "code": r.get("code"), "sim": r.get("simulation_only"),
  "rooms": r.get("rooms"), "delivery": r.get("delivery"), "ticket": bool(r.get("ticket")), "excluded": r.get("excluded_cards")}, ensure_ascii=False))
`;
  const runPy = (code, extraArgs = []) => spawnSync('python', ['-B', '-c', code, toolsDir, ...extraArgs],
    { env: { ...process.env, DSH_SEVEN_STAGE_STATE_DIR: stateDir, DSH_STATE_DIR: dir, PYTHONIOENCODING: 'utf8' }, encoding: 'utf8' });
  const run = runPy(py);
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const gateResult = JSON.parse(run.stdout.trim().split(/\r?\n/).pop());
  assert.equal(gateResult.ok, true, 'Python read_design 必须接受纯仿真凭证: ' + JSON.stringify(gateResult));
  assert.equal(gateResult.sim, true, '必须标记 simulation_only=true');
  assert.equal(gateResult.delivery, 'simulation-only');
  assert.deepEqual(gateResult.rooms, [], '纯仿真凭证不得带建模房间');
  assert.equal(gateResult.ticket, true);
  assert.equal(gateResult.excluded[0].cardId, 'dsh-cad-handoff');

  // 篡改校验：把已排除的卡塞回 results → read_design 必须拒绝
  const tampered = state();
  tampered.results['dsh-cad-handoff'] = { parameters: { rooms: { value: [] } } };
  writeFileSync(statePath, JSON.stringify(tampered));
  const run2 = runPy(py);
  const g2 = JSON.parse(run2.stdout.trim().split(/\r?\n/).pop());
  assert.equal(g2.ok, false, '被排除的卡出现在 results 中时门禁必须拒绝: ' + JSON.stringify(g2));
  // 篡改校验：伪造 delivery 但保留旧制造 cadSpec 结构不一致 → 拒绝
  const forged = JSON.parse(approvedJson);
  forged.handoff.cadSpec.parts = [{ id: 'BASE' }];
  writeFileSync(statePath, JSON.stringify(forged));
  const g3 = JSON.parse(runPy(py).stdout.trim().split(/\r?\n/).pop());
  assert.equal(g3.ok, false, '伪造的纯仿真 cadSpec 必须被门禁拒绝: ' + JSON.stringify(g3));
  writeFileSync(statePath, approvedJson);

  // ⑩ mode2_flow.register_design_plan：纯仿真凭证登记为 0 个建模房间
  const py2 = `
import sys, json
sys.path.insert(0, sys.argv[1])
import mode2_flow
work = sys.argv[2]
mode2_flow.save_plan({"task_id": "job"}, work)
r = mode2_flow.register_design_plan(work)
print(json.dumps({"ok": r.get("ok"), "error": r.get("error") or r.get("gate"), "count": r.get("count"),
  "rooms": r.get("rooms"), "sim": r.get("simulation_only"), "ticket": bool(r.get("ticket")),
  "skip": r.get("skip_modeling")}, ensure_ascii=False))
`;
  const workDir = join(dir, 'work');
  mkdirSync(workDir, { recursive: true });
  // 权威状态目录（DSH_STATE_DIR）里需要有 workflow_state.json：登记 plan 与 _guard_engine 都读它
  writeFileSync(join(dir, 'workflow_state.json'), JSON.stringify({ task_id: 'job', work_dir: workDir,
    seven_stage_root_session_id: 'root', analysis_engine: 'seven_v03' }));
  const run3 = runPy(py2, [workDir]);
  assert.equal(run3.status, 0, run3.stderr || run3.stdout);
  const reg = JSON.parse(run3.stdout.trim().split(/\r?\n/).pop());
  assert.equal(reg.ok, true, 'register_design_plan 必须接受纯仿真批准凭证: ' + JSON.stringify(reg));
  assert.equal(reg.sim, true);
  assert.equal(reg.skip, true);
  assert.equal(reg.count, 0, '纯仿真交付登记 0 个建模房间');
  assert.deepEqual(reg.rooms, []);
  assert.equal(reg.ticket, true);
  const planFile = join(workDir, 'mode2_plan.json');
  assert.ok(existsSync(planFile), 'plan 文件应已落盘: ' + planFile);
  const plan = JSON.parse(readFileSync(planFile, 'utf8'));
  assert.equal(plan.seven_stage.delivery, 'simulation-only');
  assert.deepEqual(plan.subagent_plan.rooms, []);
  assert.equal(plan.subagent_plan.simulation_only, true);

  console.log('BUG-003 exclusion -> simulation review -> approval -> Python gate -> register-design passed');
  console.log('BUG-001/002/003 regression (2026-12-20) passed');
  rmSync(dir, { recursive: true, force: true });
}

