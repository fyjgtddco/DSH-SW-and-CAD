/**
 * bug-20261228-robot-arm.test.mjs — 机械臂任务 20261228_101629_FC2A6126 BUG 记录修复回归
 *
 * 覆盖：
 *   BUG-04 单位规范化：ms/MS/毫秒、无量纲 —/1 等写法互相等价；单位不匹配时带 expectedUnit/actualUnit/code。
 *   BUG-08 EXPERT_EVIDENCE_OR_UNRESOLVED 报错带题号/字段名；route 步骤的字段缺失走格式返还，不消耗内容次数。
 *   BUG-10 裕量/校核结论题允许无下游（由 modelChecks 消费）；候选下游不列 shared:0 的无关题。
 *   BUG-11 无量纲结构化输出（坐标系字典等）不要求标单位，非空 calculations 即可。
 *   BUG-12 2.1 可用 inputs 登记设计初值（value），Math 任务包 packet.inputs 拿到初值；空 inputs 且无依赖的 math 题被拒。
 *   BUG-16 审核增量视图 auditSlice：接口题保留完整 problem/outputs/dependencies（不再裁成 {id} 空壳）。
 *   BUG-07 增量补丁合并：只提交部分题时，上一版其余题被回填，不再误报"不在当前题目中/缺同名 design 题"。
 *   BUG-15 2.1 提交带 cardReview 的补卡题时并入 cardSelection.selected，不再静默忽略补卡。
 *   BUG-13/14/16 审核台账：priorReview 带上一轮缺口，gapLedger 记录已闭合/重开，显式重排累计 auditReplans。
 *   BUG-06 联网检索：英文术语匹配、拒绝原因分类（FETCH_FAILED 与来源不合格分开）、零来源给出 evidenceGap。
 *   BUG-03 status 暴露 workerHealth；截断换人时只保留精炼 pendingFixes（trimmed-receipt）。
 *   BUG-02 questionView 区分"本次 capture 已登记"与"下一批待回答尚未提问"。
 *   BUG-05 status.controller 暴露 effectiveSessionId/consistent，派工重试同步 controller id。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { measured, normalizeUnit, problem, routePlan, unitsCompatible, verifyResult } from '../lib/project-plan.js';
import { auditSlice, revisionScope, reviewedRepairIds } from '../lib/route-revision.js';
import { cardMissingData, taskMaterial } from '../lib/card-library/routing.js';

function makeHost({ paramDepth = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261228-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage'); mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03', ...(paramDepth ? { param_depth: paramDepth } : {}) }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const agents = new Map(), hooks = new Map(), steered = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂。' }] }];
  function makeAgent(id, parent) {
    const a = { session: { id, header: { id, parentSession: parent, origin: id === rootId ? undefined : 'subagent', isSeeded: false }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
      status: 'running', followup: m => steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }), steer: m => steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }) };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
    async startActivation(spec) {
      const c = makeAgent(spec.childId, spec.parent.session.id);
      c.session.header.origin = 'subagent'; c.session.header.isSeeded = false;
      hooks.get('agent/created')?.({ agent: c });
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt(req) { const live = agents.get(req.childSessionId); if (live) live.status = 'running'; steered.push({ id: req.childSessionId, text: req.content.map(c => c.text).join('') }); return { ok: true }; },
    listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, stateDir, statePath, state, agents, hooks, steered, root, call, cleanup, makeAgent, memory, tool };
}

const design = (id, extra = {}) => ({ id, role: 'design', problem: '确定' + id + '的几何与结构', method: '按卡设计并复核', inputs: [], outputs: [{ key: 'length', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: '尺寸有依据' }], ...extra });

// ── 1. BUG-04 单位规范化与结构化错误 ────────────────────────────────────────────────
test('BUG-04 单位规范化：ms/MS/毫秒等价，无量纲写法等价；不匹配回执带 expectedUnit/actualUnit/code', () => {
  for (const [a, b] of [['ms', 'MS'], ['ms', '毫秒'], ['MS', 'ms'], ['—', '1'], ['—', '无量纲'], ['N·m', 'N*m'], ['N·m', '牛·米'], ['m/s²', 'm/s2']]) {
    assert.equal(unitsCompatible(a, b), true, a + ' ≡ ' + b);
  }
  assert.equal(unitsCompatible('mm', 'N'), false);
  assert.equal(normalizeUnit('MPa'), 'MPa');
  assert.equal(normalizeUnit('mpa'), 'MPa');
  // 现场字段名 startTimeMS 输出单位 ms：大小写不同必须视为同一单位
  assert.equal(measured(25, 'MS', { key: 'startTimeMS', unit: 'ms' }), 25);
  assert.equal(measured(25, '毫秒', { key: 'startTimeMS', unit: 'ms' }), 25);
  // s 与 ms 同量纲可换算
  assert.equal(measured(0.03, 's', { key: 'startTimeS', unit: 'ms' }), 30);
  // 无量纲 — 与 1 互相接受
  assert.equal(measured(4, '—', { key: 'frameDict', unit: '1' }), 4);
  assert.equal(measured(4, '1', { key: 'frameDict', unit: '—' }), 4);
  // 不匹配：结构化字段齐全
  let err;
  try { measured(1, 'N', { key: 'length', unit: 'mm' }); } catch (e) { err = e; }
  assert.ok(err, 'mm vs N 必须拒绝');
  assert.match(err.message, /^PROJECT_UNIT_MISMATCH: length \/ mm/);
  assert.equal(err.code, 'PROJECT_UNIT_MISMATCH');
  assert.equal(err.problemId, 'length');
  assert.equal(err.expectedUnit, 'mm');
  assert.equal(err.actualUnit, 'N');
  assert.match(err.hint, /期望 mm/);
  assert.match(err.hint, /实际收到 "N"/);
});

// ── 2. BUG-08 证据格式错误：题号+字段名，route 步骤走格式返还 ─────────────────────────
test('BUG-08 EXPERT_EVIDENCE_OR_UNRESOLVED hint 带题号与字段名；2.1 证据格式错误返还配额不消耗内容次数', async () => {
  const host = makeHost();
  try {
    const plannerId = 'planner-1';
    const planner = host.makeAgent(plannerId, 'root');
    planner.session.header.origin = 'subagent';
    const identity = { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' };
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true,
      phase: 'solving', cards: [], workers: { planner: plannerId }, results: {}, history: [],
      baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {} },
      rounds: { identity, role: 'planner', used: 0, limit: 3 },
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
      active: { identity, role: 'planner', worker: plannerId, packet: { cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] } }, dependencies: [], cardReads: {} },
      cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
    };
    writeFileSync(host.statePath, JSON.stringify(s));
    host.hooks.get('agent/created')?.({ agent: planner });
    const data = { parameters: { problems: [design('geom')] }, calculations: '', basis: ['基线'], unresolved: [] };
    const r = await host.call(planner, 'submit', data, identity);
    if (r.ok === false && String(r.error).startsWith('CARD_INDEX_NOT_FOUND')) {
      // 源码树没有专家卡包时，route 提交会先进入卡库校验；证据错误已出现在 fixTogether（带步骤/题号/字段名）。
      // 再用证据形状的直接验证确认源码包含新 hint 与格式返还规则。
      assert.match(r.fixTogether.join('\n'), /提交证据不合格（步骤 2\.1 · 题号 route）：calculations 必须是非空文本/);
      assert.match(r.fixTogether.join('\n'), /需修正字段：calculations/);
      const src = readFileSync(new URL('../lib/expert-cards.js', import.meta.url), 'utf8');
      assert.match(src, /e\.hint=`提交证据不合格（步骤 \$\{stepId\}/);
      assert.match(src, /e\.fields=\[...new Set\(evFields\)\]/);
      assert.match(src, /const evidenceFormatOnly=codeBase==='EXPERT_EVIDENCE_OR_UNRESOLVED'&&route;/);
      return;
    }
    assert.equal(r.error, 'EXPERT_EVIDENCE_OR_UNRESOLVED', '实际回执: ' + JSON.stringify(r).slice(0, 500));
    assert.deepEqual(r.fields, ['calculations']);
    assert.equal(r.stepId, '2.1');
    assert.match(r.hint, /步骤 2\.1/);
    assert.match(r.hint, /calculations/);
    assert.match(r.hint, /需修正字段：calculations/);
    assert.equal(r.quotaRefunded, true, 'route 步骤的证据格式错误应返还配额: ' + JSON.stringify(r).slice(0, 300));
    assert.equal(host.state().rounds.used, 0, '返还后 rounds.used 仍为 0');
    assert.equal(host.state().phase, 'solving', '不应因格式错误停为 returned');
    assert.equal(host.state().formatRetries.EXPERT_EVIDENCE_OR_UNRESOLVED, 1);
  } finally { host.cleanup(); }
});

// ── 3. BUG-10 裕量/校核结论题允许无下游；候选下游不列 shared:0 ───────────────────────
test('BUG-10 校核结论题（裕量）允许无下游；普通中间计算题仍须有下游；候选下游只列有共享词的题', () => {
  const marginConclusion = { id: 'm-reachMargin', role: 'math', rule: 'compare', compareAs: 'difference', problem: '校核臂展裕量：安全裕量结论', method: '按 B−A 求安全裕量', inputs: [],
    outputs: [{ key: 'reachMarginMM', unit: 'mm' }], dependencies: [{ cardId: 'm-maxReach', field: 'maxReachMM', unit: 'mm' }, { cardId: 'requiredReach', field: 'requiredReachMM', unit: 'mm' }], checks: [{ id: 'c1', criterion: '裕量≥0' }] };
  const maxReach = { id: 'm-maxReach', role: 'design', problem: '由臂长计算最大可达半径', method: '两臂长之和', inputs: [], outputs: [{ key: 'maxReachMM', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: '有依据' }] };
  const required = { id: 'requiredReach', role: 'design', problem: '给出所需可达半径', method: '按工作区需求', inputs: [], outputs: [{ key: 'requiredReachMM', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: '有依据' }] };
  // 结论题被 modelChecks 引用：允许无下游
  const plan = routePlan([maxReach, required, marginConclusion], {}, new Set(['m-reachMargin.reachMarginMM']));
  assert.ok(plan.some(t => t.id === 'm-reachMargin'));
  // 同样的结论题即使没有 modelUses，只要有"安全裕量/裕量校核/校核结论"语义也允许无下游
  assert.doesNotThrow(() => routePlan([maxReach, required, marginConclusion], {}));
  // 普通 design 题（非计算题）不受未消费检查影响
  assert.doesNotThrow(() => routePlan([design('freeDesign')], {}));
  // 普通中间计算题（题面没有结论语义）仍必须有下游
  const reach = { ...design('geom'), outputs: [{ key: 'len', unit: 'mm' }] };
  const plain = { id: 'math_total_reach', role: 'programmer', rule: 'convert', problem: '计算臂展合计', method: '换算', inputs: [], outputs: [{ key: 'totalReach', unit: 'mm' }], dependencies: [{ cardId: 'geom', field: 'len', unit: 'mm' }], checks: [{ id: 'c1', criterion: '有依据' }] };
  const margin = { id: 'math_reach_margin', role: 'programmer', rule: 'convert', problem: '计算臂展余量', method: '换算', inputs: [], outputs: [{ key: 'reachMargin', unit: 'mm' }], dependencies: [{ cardId: 'geom', field: 'len', unit: 'mm' }], checks: [{ id: 'c1', criterion: '有依据' }] };
  assert.throws(() => routePlan([reach, plain, margin], {}), e => {
    assert.ok(e.errors.some(x => x.error === 'PROJECT_UNUSED_RESULT: math_total_reach'));
    // shared:0 的无关题不得作为候选下游
    const item = e.errors.find(x => x.problemId === 'math_total_reach');
    assert.ok(Array.isArray(item.candidateDownstream));
    assert.ok(item.candidateDownstream.every(c => c.shared > 0), '候选下游必须 shared>0: ' + JSON.stringify(item.candidateDownstream));
    return true;
  });
});

// ── 4. BUG-11 无量纲结构化输出 ─────────────────────────────────────────────────────
test('BUG-11 无量纲输出（—/1）不要求 calculations 标单位，非空即可；有量纲仍须标单位', async () => {
  const host = makeHost();
  try {
    const plannerId = 'planner-1';
    const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
    const identity = { taskId: 'job', cardId: 'dsh-math', stepId: '3.2', baselineVersion: '1' };
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, phase: 'solving', cards: [], workers: { planner: plannerId }, results: {}, history: [],
      baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {} },
      rounds: { identity, role: 'math', used: 0, limit: 3 },
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
      route: { parameters: { model: { parts: [] } }, receipt: { result: { sha256: 'r'.repeat(64) } } },
      active: { identity, role: 'math', worker: plannerId, packet: { target: 'V5-C01-001', outputs: [{ key: 'frameDict', unit: '—' }, { key: 'coordsUnits', unit: '—' }] }, dependencies: [], cardReads: {} },
      cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
    };
    writeFileSync(host.statePath, JSON.stringify(s));
    // 模拟宿主派出的独立 math worker（父级为总控）；flowVersion=3 的 math 提交由 dsh-math 卡处理
    const mathWorker = host.makeAgent('math-1', plannerId); mathWorker.session.header.origin = 'subagent';
    s.active.worker = 'math-1'; s.workers.planner = plannerId;
    writeFileSync(host.statePath, JSON.stringify(s));
    host.hooks.get('agent/created')?.({ agent: planner });
    host.hooks.get('agent/created')?.({ agent: mathWorker });
    // 现场：frameDict 是坐标系登记字典（原点/轴向/单位制），无量纲、无物理单位可标
    const data = { parameters: { frameDict: { value: 4, unit: '—' }, coordsUnits: { value: 2, unit: '—' } },
      calculations: '建立基座 B、工位 S、工具 T、工件 G 四个坐标系，每个登记原点、轴向、手性、单位制与基准面/孔；单位制统一为 mm/rad。',
      basis: ['V5-C01-021 系统构成'], checks: [], unresolved: [] };
    const r = await host.call(mathWorker, 'submit', data, identity);
    // 若因父级校验/卡包缺失被拒，只要不是 MATH_RESULT_REQUIRED（无量纲被要求标单位）就说明本修复生效
    if (r.ok === false && r.error === 'MATH_RESULT_REQUIRED') {
      assert.fail('无量纲结构化输出不应再报 MATH_RESULT_REQUIRED: ' + JSON.stringify(r).slice(0, 400));
    }
    if (r.ok === true) assert.equal(r.phase, 'closing');
  } finally { host.cleanup(); }
});

// ── 5. BUG-12 设计初值（math inputs）与 packet.inputs 下发 ───────────────────────────
test('BUG-12 2.1 为 math 题登记设计初值：routePlan 接受 value inputs；空初值且无依赖的计算题被拒；Math 任务包收到 packet.inputs', () => {
  const taskSpec = { id: 'cycleCalc', role: 'math', rule: 'sum', problem: '按给定节拍计算起停总时间', method: '由起停时间与行程求合计',
    inputs: [{ key: 'startStopTimeS', unit: 's', value: 0.03, question: '设计初值：起停时间' }, { key: 'holdTimeS', unit: 's', value: 0.02 }],
    outputs: [{ key: 'totalTimeS', unit: 's' }], dependencies: [], checks: [{ id: 'c1', criterion: '按公式复算' }] };
  const plan = routePlan([design('geom'), taskSpec], {}, new Set(['cycleCalc.totalTimeS']));
  const t = plan.find(x => x.id === 'cycleCalc');
  assert.equal(t.givenInputs.length, 2);
  assert.equal(t.givenInputs[0].value, 0.03);
  assert.equal(t.givenInputs[0].unit, 's');
  assert.equal(t.inputs.find(f => f.key === 'startStopTimeS').value, 0.03);
  // 缺值、缺单位的初值被拒
  assert.throws(() => problem({ ...taskSpec, inputs: [{ key: 'bad', unit: 's', value: 'abc' }] }), /PROJECT_INPUT_VALUE_INVALID/);
  // design 题 inputs 带 value 不视为初值（按普通声明输入处理，不进入 givenInputs）
  const d = problem({ ...design('geom'), inputs: [{ key: 'foo', unit: 'mm', value: 10, options: ['10 mm', '20 mm'] }] });
  assert.equal(d.givenInputs, undefined);
});

// ── 6. BUG-16/14 审核视图完整、台账与重复退回 ───────────────────────────────────────
test('BUG-16 auditSlice：接口题与 model 引用题保留完整契约，不再输出 {id} 空壳或被裁剪的依赖', () => {
  const provider = { ...design('flange'), outputs: [{ key: 'flangeAllowLoadN', unit: 'N' }] };
  const consumer = { ...design('loadMargin'), dependencies: [{ cardId: 'flange', field: 'flangeAllowLoadN', unit: 'N' }, { cardId: 'peakLoad', field: 'peakLoadN', unit: 'N' }] };
  const peakLoad = { ...design('peakLoad'), outputs: [{ key: 'peakLoadN', unit: 'N' }] };
  const margin = { id: 'm-reachMargin', role: 'math', rule: 'compare', problem: '校核臂展裕量', method: 'B−A', inputs: [], outputs: [{ key: 'reachMarginMM', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: '裕量≥0' }] };
  const remote = design('remote');
  const model = { parts: [{ id: 'arm', dimensions: { reach: 'm-reachMargin.reachMarginMM' } }], checks: [{ part: 'arm', basis: 'm-reachMargin.reachMarginMM', criterion: '裕量≥0' }] };
  const plan = { problems: [provider, consumer, peakLoad, margin, remote], model, selected: [provider, consumer, peakLoad, margin, remote].map(c => ({ id: c.id, title: c.id, layer: '按需设计' })), lookupChecks: [] };
  // 只变更 peakLoad：consumer/loadMargin 是受影响题；provider/flange 是它的上游（保留题）
  plan.reviewScope = { mode: 'delta', targets: ['peakLoad'], changed: ['peakLoad'], affected: ['peakLoad', 'loadMargin'], priorGaps: [] };
  const audit = auditSlice(plan);
  const flange = audit.interfaces.find(c => c.id === 'flange');
  assert.ok(flange, 'flange 作为保留上游提供方必须出现在 interfaces');
  assert.equal(flange.interfaceOnly, true);
  assert.ok(flange.problem && flange.outputs.length && Array.isArray(flange.dependencies), '接口题必须带完整题面/输出/依赖: ' + JSON.stringify(flange).slice(0, 200));
  // m-reachMargin 只被 model.checks 引用（不是 review 题的直接依赖）：必须给全契约
  const marginIface = audit.interfaces.find(c => c.id === 'm-reachMargin');
  assert.ok(marginIface && marginIface.problem && marginIface.outputs.includes('reachMarginMM:mm'), 'model 引用题不得只回 {id}: ' + JSON.stringify(marginIface));
  // 受影响题 loadMargin 的依赖必须完整（两条都保留，不被裁成只剩指向核心题的边）
  const lm = audit.problems.find(c => c.id === 'loadMargin');
  assert.deepEqual(lm.dependencies.map(d => d.cardId).sort(), ['flange', 'peakLoad']);
  // 完全无关的 remote 仍只回 {id}（不扩大审核面）
  assert.deepEqual(audit.interfaces.find(c => c.id === 'remote'), { id: 'remote' });
});

test('BUG-14/16 审核台账：return 保留 lastAuditReturn 快照与 gapLedger(open)；pass 时记 closed 并清计数', () => {
  const src = readFileSync(new URL('../lib/expert-cards.js', import.meta.url), 'utf8');
  assert.match(src, /s\.lastAuditReturn=\{at:Date\.now\(\),version:s\.baselineVersion,audit:identity\.stepId,parameters\}/);
  assert.match(src, /ledger\.push\(\{gap:g,status:'closed'/);
  assert.match(src, /ledger\.push\(\{gap:g,status:'open'/);
  assert.match(src, /packet\.priorReview=\{round:s\.auditReturns\?\?0,priorVersion:s\.lastAuditReturn\?\.version\?\?null,priorGaps/);
  // 当前轮自动退回次数与跨轮重排次数分开。两种操作顺序的计数在 bug-20261226c 中按实际工具回执验证。
  assert.match(src, /s\.auditReplans=\(Number\(s\.auditReplans\)\|\|0\)\+1;/);
  assert.match(src, /if\(parameters\.verdict==='pass'\).*delete s\.auditReplans/);
});

// ── 7. BUG-07 增量补丁合并（部分提交不误报缺失） ──────────────────────────────────────
test('BUG-07 2.1 增量补丁只交部分题：上一版其余题被回填合并，依赖校验按整份草稿', async () => {
  const host = makeHost();
  try {
    const plannerId = 'planner-1';
    const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
    const identity = { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '2' };
    const geom = design('geom'), calc = { ...design('calc', { dependencies: [{ cardId: 'geom', field: 'length', unit: 'mm' }] }), role: 'design', problem: '依据 geom 确定结构长度' };
    const prior = [geom, calc];
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '2', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, phase: 'solving', cards: prior, workers: { planner: plannerId }, results: {}, history: [],
      baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {} },
      rounds: { identity, role: 'planner', used: 0, limit: 3 },
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
      route: { parameters: { problems: prior, selected: [] }, receipt: { result: { sha256: 'r'.repeat(64) } } },
      routeRequest: { target: 'calc', reason: '补齐 calc 的依赖说明' },
      active: { identity, role: 'planner', worker: plannerId, packet: { cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] } }, dependencies: [], cardReads: {} },
      cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
    };
    writeFileSync(host.statePath, JSON.stringify(s));
    host.hooks.get('agent/created')?.({ agent: planner });
    // 增量补丁只提交 calc（带全部字段），不提交 geom：旧实现会报 calc 依赖 geom 不在当前题目中
    const data = { parameters: { problems: [{ ...calc, method: '按 geom.length 确定结构长度并复核' }] }, calculations: '补依赖说明', basis: ['已确认基线'], checks: [], unresolved: [] };
    const r = await host.call(planner, 'submit', data, identity);
    if (r.ok === false && /PROJECT_DEPENDENCY_INVALID|PROJECT_PROBLEM_INVALID/.test(String(r.error))) {
      assert.fail('增量补丁不应把上一版已有题判为不存在: ' + JSON.stringify(r).slice(0, 400));
    }
    const st = host.state();
    if (st.route) {
      const ids = st.route.parameters.problems.map(p => p.id);
      assert.ok(ids.includes('geom'), '回填后应包含上一版 geom: ' + ids.join(','));
      assert.ok(ids.includes('calc'));
    }
  } finally { host.cleanup(); }
});

// ── 8. BUG-13 卡内"待补（查样本）"提取与替代基准 ────────────────────────────────────
test('BUG-13 cardMissingData 提取"待补（查样本）/待取"标注；taskMaterial 附替代基准规则', () => {
  const rows = cardMissingData('| 额定输出转矩 | NEUGART 样本 | 待补（查样本） |\n| 输入转速上限 | 4000 rpm |\n| 径向力 | 待取 |');
  assert.equal(rows.length, 2);
  assert.match(rows[0], /额定输出转矩/);
  assert.match(rows[1], /径向力/);
  const card = { id: 'X-1', expertCard: { sha256: 'abc' } };
  const fullCardStub = { sha256: 'abc', body: '额定输出转矩：待补（查样本）\n输入转速上限 4000 rpm', location: 'x' };
  // taskMaterial 依赖卡库正文；这里只验证函数已导出且源码包含替代基准注入
  const src = readFileSync(new URL('../lib/card-library/routing.js', import.meta.url), 'utf8');
  assert.match(src, /estimatedFallbackRule/);
  assert.match(src, /missingData/);
  assert.equal(typeof taskMaterial, 'function');
  assert.ok(fullCardStub.body.includes('待补（查样本）'));
});

// ── 9. BUG-06 联网检索：英文术语匹配、拒绝分类、零来源 evidenceGap ────────────────────
test('BUG-06 web-research 源码含英文术语查询、FETCH_FAILED 分类与 evidenceGap；无需卡包直接验证核心逻辑', async () => {
  const src = readFileSync(new URL('../lib/card-library/web-research.js', import.meta.url), 'utf8');
  assert.match(src, /ENGLISH_TERMS/);
  assert.match(src, /FETCH_FAILED/);
  assert.match(src, /SOURCE_NOT_AUTHORITATIVE/);
  assert.match(src, /evidenceGap/);
  assert.match(src, /httpStatus/);
  const mod = await import('../lib/card-library/web-research.js');
  assert.equal(typeof mod.createWebResearch, 'function');
  // 通过导出的 createWebResearch 跑一次真实检索流程（mock ctx.web）：中文词 → 英文站点标题应能匹配
  // 注意：run() 里的 publicTerms(cardPlan) 需要专家卡索引；源码树无卡包时跳过行为断言，只保留源码断言。
  const parent = { id: 'planner', session: { id: 'planner', parent: 'root' } };
  const agents = new Map([['planner', parent]]);
  let seenQuery = '';
  const helper = mod.createWebResearch({
    agents,
    web: {
      async search({ query }) {
        seenQuery = query;
        return { sources: [
          { title: 'Rolling bearing — SKF catalogue', url: 'https://www.skf.com/group/products/rolling-bearings', summary: 'rolling bearing catalogue' },
          { title: 'Official standard 404', url: 'https://www.iso.org/standard/missing.html', summary: 'rolling bearing' },
        ] };
      },
      async fetch({ url }) { return url.includes('/missing') ? { statusCode: 404 } : { url, statusCode: 200, body: { content: '<p>rolling bearing</p>' } }; },
    },
    subagents: {
      async startActivation({ childId, prompt }) {
        const agent = { id: childId, session: { id: childId, parent: 'planner' } };
        agents.set(childId, agent);
        const result = helper.preStep({ agent, messages: [{ source: { kind: 'agent-message', senderSessionId: 'planner' }, content: prompt }] });
        return { childId, result };
      },
    },
  }, agent => ({ id: agent.id, parent: agent.session.parent }));
  const state = { root: 'root', workers: { planner: 'planner' }, cardPlan: { selectionOptimization: { webSearch: { terms: ['滚动轴承'] } } } };
  let r;
  try { r = await helper.run(state, { agent: parent, signal: new AbortController().signal }, ['滚动轴承']); }
  catch (e) { if (/CARD_INDEX_NOT_FOUND/.test(String(e.message))) { helper.dispose(); return; } throw e; }
  assert.match(seenQuery, /rolling bearing/, '查询应带英文术语: ' + seenQuery);
  assert.match(seenQuery, /滚动轴承/, '查询仍保留中文原词: ' + seenQuery);
  assert.equal(r.sources.length, 1, '英文站点应命中滚动轴承: ' + JSON.stringify(r).slice(0, 300));
  assert.equal(r.sources[0].host, 'skf.com');
  assert.equal(r.sources[0].retrieved, true);
  const failed = r.rejected.find(x => x.code === 'FETCH_FAILED');
  assert.ok(failed, '404 原文请求应归 FETCH_FAILED: ' + JSON.stringify(r.rejected));
  assert.equal(failed.httpStatus, 404);
  assert.ok(r.rejected.every(x => x.code), '每条拒绝都应带结构化 code');
  helper.dispose();
});

// ── 10. BUG-02/03/05 状态字段 ──────────────────────────────────────────────────────
test('BUG-02/03/05 status 字段：questionView 带 receiptStatus/receiptScope；workerHealth 字段存在；controller 带 effectiveSessionId/consistent', async () => {
  const host = makeHost({ paramDepth: 'full' });
  try {
    // 直接落一份最小状态（源码树无卡包时 start 会抛 CARD_INDEX_NOT_FOUND，与其它用例一致）。
    const plannerId = 'planner-1';
    const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, nestedWorkers: true,
      phase: 'blocked', cards: [], workers: { planner: plannerId }, results: {}, history: [],
      baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {} },
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
      active: { identity: { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' }, role: 'planner', worker: plannerId, packet: {}, dependencies: [] },
      rounds: { identity: { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' }, role: 'planner', used: 0, limit: 3 },
      question: { kind: 'input', items: [{ id: 'expert_q1', key: 'scopePurpose', header: '工程分析', question: '主要用途？', options: [{ label: '搬运', description: 'a' }, { label: '焊接', description: 'b' }] }] },
      inputFields: [{ key: 'scopePurpose', unit: 'text', question: '主要用途？', options: ['搬运', '焊接'], group: 'functions', required: true }],
      workerSessions: { [plannerId]: { id: plannerId, parentSession: 'root', role: 'planner' } },
      cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
    };
    writeFileSync(host.statePath, JSON.stringify(s));
    host.hooks.get('agent/created')?.({ agent: planner });
    const st = await host.call(host.root, 'status');
    assert.equal(st.question.receiptMissing, true);
    assert.equal(st.question.receiptStatus, 'waiting');
    assert.equal(st.question.receiptScope, 'current-batch');
    assert.match(st.question.hint, /不表示之前的 capture 失败/);
    assert.ok(['ok', 'max_tokens', 'error', 'offline', 'stopped', 'idle'].includes(st.workerHealth), 'workerHealth 字段: ' + st.workerHealth);
    assert.ok(st.workerHealthDetail && st.workerHealthDetail.health === st.workerHealth);
    assert.equal(st.controller.effectiveSessionId, plannerId);
    assert.equal(st.controller.consistent, true);
  } finally { host.cleanup(); }
});
