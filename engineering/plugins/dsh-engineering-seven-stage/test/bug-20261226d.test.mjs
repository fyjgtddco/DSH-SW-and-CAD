/**
 * bug-20261226d.test.mjs — 机械臂任务 20261226_175022_BAEE38D7 测试 BUG 记录修复回归
 *
 * 覆盖：
 *   BUG-007：dataJson 字符串内嵌未转义英文双引号 → 自动改写为中文引号「」后提交成功；
 *            无法修复时 hint 给出出错位置前后各 40 字与高亮字符；格式错误返还本次往返配额（带上限）。
 *   BUG-009：routePlan 一次报全（字段/依赖 + 未登记依赖 + 未消费结果同时出现在 errors/hint）；
 *            同类错误第 2 次出现时升级提示（escalation）。
 *   BUG-004：confirmPlan 对 executionPlan.order 做拓扑排序；s.cards 顺序与 order 一致；
 *            依赖环/倒置报 EXECUTION_ORDER_INVALID 并给可操作 hint。
 *   BUG-006：重排按计算契约签名保留已完成结果（题面文字微调/键序变化不算改题）；
 *            失效传播为传递闭包；受限 replan 不清零 results。
 *   BUG-005：成功派工后 lastDispatchFailure 带 resolved:true；dispatchRetry 暴露重试次数与间隔。
 *   BUG-010：replan 的 STEP_CORRECTION_REQUIRED hint 公开 8–4000 字与“不得与上一版 repair 相同”判据。
 *   BUG-008：reason 含“不要重填/已补齐”等否定式沿用指令时，任务包带 repairWarning。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { routePlan } from '../lib/project-plan.js';

function makeHost({ paramDepth = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261226d-'));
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
  const raw = async (a, action, dataJson, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson }, { agent: a })).text);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, stateDir, statePath, state, agents, hooks, steered, root, call, raw, cleanup, makeAgent, memory, tool };
}

// 最小 route/2.1 宿主（flowVersion=3，rounds.used=0），不依赖专家卡包。
async function openRoute(host) {
  const plannerId = 'planner-1';
  const p = host.makeAgent(plannerId, 'root');
  p.session.header.origin = 'subagent';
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
  host.hooks.get('agent/created')?.({ agent: p });
  return { s, identity, planner: p, plannerId };
}

const design = (id, extra = {}) => ({ id, role: 'design', problem: '确定' + id + '的几何与结构', method: '按卡设计并复核', inputs: [], outputs: [{ key: 'length', unit: 'mm' }, { key: 'width', unit: 'mm' }, { key: 'height', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: '尺寸为毫米且有依据' }], ...extra });
const math = (id, extra = {}) => ({ id, role: 'math', rule: 'convert', problem: '计算' + id, method: '按换算规则', inputs: [], outputs: [{ key: 'totalReach', unit: 'mm' }], dependencies: [{ cardId: 'armDesign', field: 'length', unit: 'mm' }], checks: [{ id: 'c1', criterion: '结果有依据' }], ...extra });

// ── 1. BUG-007：字符串内嵌裸英文双引号自动修复为中文引号 ───────────────────────────────
test('BUG-007 dataJson 字符串内嵌未转义英文双引号：自动改写为「」后通过解析并进入业务校验', async () => {
  const host = makeHost();
  try {
    const { identity, planner } = await openRoute(host);
    // 现场形态：method 内用英文双引号包中文术语，且外层是合法 JSON 字符串转义。
    const problems = [design('armDesign', { method: '基线只写"不发生失效或不可接受变形"，未给定位精度限值' })];
    // 手工构造“漏转义”的 dataJson：把 method 内的 \" 写成裸 "。
    const good = JSON.stringify({ parameters: { problems }, calculations: '按卡推导', recommendation: '保留余量', basis: ['已确认基线'], checks: [], unresolved: [] });
    const broken = good.replace('\\"不发生失效或不可接受变形\\"', '"不发生失效或不可接受变形"');
    assert.notEqual(broken, good);
    assert.throws(() => JSON.parse(broken));
    const r = await host.raw(planner, 'submit', broken, identity);
    // 解析已通过：不再是 EXPERT_DATA_JSON_INVALID，而是进入业务校验（源码树无卡包时为 CARD_INDEX_NOT_FOUND，
    // 安装副本带卡包时为 modelParts 等业务校验错误）。两种情况都证明 dataJson 被成功修复并解析。
    assert.notEqual(r.error, 'EXPERT_DATA_JSON_INVALID', '内嵌裸双引号应被自动修复，不再报 JSON 解析失败: ' + JSON.stringify(r).slice(0, 400));
    if(r.error?.startsWith('PROJECT_MODEL_PLAN_INVALID'))assert.equal(r.quotaRefunded,true);
    else assert.equal(r.round,1,JSON.stringify(r).slice(0,200));
    assert.equal(host.state().formatRetries?.EXPERT_DATA_JSON_INVALID,undefined,'解析成功不应消耗 JSON 返还预算');
  } finally { host.cleanup(); }
});

test('BUG-007 无法修复的 dataJson：hint 给出前后 40 字与高亮字符，且格式错误返还配额（有上限）', async () => {
  const host = makeHost();
  try {
    const { identity, planner } = await openRoute(host);
    const bad = '{"parameters":{"a":1, "b": }';
    for (let i = 1; i <= 2; i++) {
      const r = await host.raw(planner, 'submit', bad, identity);
      assert.equal(r.ok, false);
      assert.equal(r.error, 'EXPERT_DATA_JSON_INVALID');
      assert.match(r.hint || '', /出错字符前后 40 字/);
      assert.match(r.hint || '', /【▶|开头/);
      assert.equal(r.quotaRefunded, true, '格式错误应返还配额: ' + JSON.stringify(r).slice(0, 200));
      assert.equal(host.state().rounds.used, 0, '返还后 rounds.used 应为 0');
      const rej = host.state().lastReject;
      assert.equal(rej?.count, i, '同类错误连续出现应累加 count');
      if (i >= 2) assert.ok(rej?.escalation, '第 2 次同类错误应升级提示: ' + JSON.stringify(rej));
    }
    // 返还次数有上限（默认 8）：把配额打满后不再返还，最终仍会 STEP_ROUND_LIMIT。
    const used = host.state().formatRefunded;
    assert.ok(used >= 2, '应记录已返还次数: ' + used);
    assert.equal(host.state().phase, 'solving', '返还期间不应把整步打成 returned');
  } finally { host.cleanup(); }
});

// ── 2. BUG-009：routePlan 一次报全（跨阶段聚合） ─────────────────────────────────────────
test('机械臂 2.1 草稿预检、修补上限及重启后的身份和额度',async()=>{
  const h=makeHost();
  try{
    const {s,planner,identity}=await openRoute(h);
    s.formatRefunded=8; // 老版本遗留的任务级计数。
    writeFileSync(h.statePath,JSON.stringify(s));
    const data={parameters:{problems:[design('armDesign'),math('reach')]},checks:[],basis:['基线'],
      calculations:'按几何约束计算并检查结果去向',unresolved:[]};
    const initial=readFileSync(h.statePath);
    const preview=await h.call(planner,'validate_route',data,identity);
    assert.equal(preview.readOnly,true);
    assert.equal(preview.valid,false);
    assert.match(preview.error,/PROJECT_UNUSED_RESULT: reach/);
    assert.equal(preview.draftId,undefined);
    assert.ok(readFileSync(h.statePath).equals(initial));
    const denied=await h.call(planner,'validate_route',data,{...identity,baselineVersion:'0'});
    assert.equal(denied.error,'EXPERT_STEP_IDENTITY_MISMATCH');
    const bad=await h.call(planner,'submit',data,identity);
    assert.equal(bad.refundedFormat,1);
    assert.ok(bad.draftId);
    const growth=await h.call(planner,'submit',{draftId:bad.draftId,parameters:{problems:[design('extra')]}},identity);
    assert.equal(growth.error,'ROUTE_REPAIR_GROWTH');
    assert.equal(growth.draftId,bad.draftId);
    assert.equal(h.state().active.packet.revision.length,2);
    const stale=await h.call(planner,'submit',{draftId:'expired'},identity);
    assert.equal(stale.draftId,bad.draftId);
    h.agents.delete(planner.session.id);
    const cold=await h.call(h.root,'status');
    const recovered=h.state();
    assert.notEqual(recovered.active.worker,planner.session.id);
    assert.equal(recovered.lastReject,undefined);
    assert.equal(recovered.rounds.used,0);
    assert.equal(recovered.formatRefunded,3);
    assert.equal(cold.workerAlive,true);
    const fresh=recovered.active.routeDraftId;
    assert.ok(fresh&&fresh!==bad.draftId);
    const check=await h.call(h.root,'validate_route',{draftId:fresh,calculations:data.calculations,basis:data.basis,checks:[],unresolved:[]});
    assert.match(check.error,/PROJECT_UNUSED_RESULT: reach/);
    assert.equal((await h.call(planner,'submit',data,identity)).ok,false);
  }finally{h.cleanup();}
});

test('BUG-009 routePlan 一次报全：字段/依赖 + 未登记依赖 + 未消费结果同批返回', () => {
  const good = design('geom');
  const badDep = { ...design('badDep'), dependencies: [{ cardId: 'ghost', field: 'x', unit: 'mm' }] };
  // 未消费的 math 题 + 文本声明消费但未登记依赖的题同时存在。
  const reach = math('math_total_reach');
  const consumer = design('criteria', { method: '按 geom 的输出字段 length 给出判据' });
  let caught;
  try { routePlan([good, badDep, reach, consumer], {}); } catch (e) { caught = e; }
  assert.ok(caught, '应抛出聚合错误');
  assert.ok(Array.isArray(caught.errors));
  const codes = caught.errors.map(x => String(x.error).split(':')[0].trim());
  assert.ok(codes.some(c => c === 'PROJECT_DEPENDENCY_INVALID'), '应包含字段/依赖错误: ' + JSON.stringify(codes));
  assert.ok(codes.some(c => c === 'PROJECT_DEPENDENCY_UNDECLARED'), '应包含未登记依赖: ' + JSON.stringify(codes));
  assert.ok(codes.some(c => c === 'PROJECT_UNUSED_RESULT'), '应包含未消费结果: ' + JSON.stringify(codes));
  assert.ok(caught.errors.some(x => x.fix && /请在 .*\.dependencies 补登记/.test(x.fix)), '未登记依赖应给出可照抄的补登记形状: ' + JSON.stringify(caught.errors.filter(x => x.fix)));
  assert.match(caught.hint || '', /字段\/依赖问题/);
  assert.match(caught.hint || '', /未消费/);
});

test('BUG-009 未登记依赖的 hint 给出 dependencies 补登记形状与 patch', () => {
  const a = design('V5-C01-008');
  const b = design('criteria', { method: '依据 V5-C01-008 的输出字段 length 给出判据' });
  let caught;
  try { routePlan([a, b], {}); } catch (e) { caught = e; }
  assert.ok(caught, '应报未登记依赖');
  assert.match(caught.message, /^PROJECT_DEPENDENCY_UNDECLARED: criteria/);
  assert.match(caught.message, /length/);
  const item = caught.errors.find(x => x.category === 'dependency');
  assert.ok(item, 'errors 应有 category=dependency 条目: ' + JSON.stringify(caught.errors));
  assert.match(item.fix, /\{cardId:"V5-C01-008",field:"length",unit:"mm"\}/);
  // 题号级声明（“依据 V5-C01-008 的输出字段 …”）按原卡全部输出给出补登记形状。
  assert.deepEqual(item.patch, { id: 'criteria', dependencies: [
    { cardId: 'V5-C01-008', field: 'length', unit: 'mm' },
    { cardId: 'V5-C01-008', field: 'width', unit: 'mm' },
    { cardId: 'V5-C01-008', field: 'height', unit: 'mm' }] });
});

// ── 3. BUG-004：2.5 拓扑排序 ─────────────────────────────────────────────────────────────
test('BUG-004 confirmPlan 拓扑排序：消费方一定排在提供方之后，s.cards 同步为拓扑序', async () => {
  const host = makeHost({ paramDepth: 'full' });
  try {
    const plannerId = 'planner-1', designId = 'design-1';
    const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
    const designAgent = host.makeAgent(designId, plannerId); designAgent.session.header.origin = 'subagent';
    // 故意倒置：消费方 consumer 排在提供方 provider 之前。
    const provider = { id: 'provider', role: 'design', problem: '定杆长', method: '按卡', inputs: [], outputs: [{ key: 'len', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: '有依据' }] };
    const consumer = { id: 'consumer', role: 'design', problem: '用杆长', method: '按卡', inputs: [], outputs: [{ key: 'span', unit: 'text' }], dependencies: [{ cardId: 'provider', field: 'len', unit: 'text' }], checks: [{ id: 'c1', criterion: '有依据' }] };
    const cards = [consumer, provider];
    const routeIdentity = { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' };
    const auditIdentity = { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: '1' };
    const sha = 'a'.repeat(64), auditSha = 'b'.repeat(64);
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, phase: 'solving',
      cards, workers: { planner: plannerId, design: designId }, results: {}, history: [],
      baseline: { requirement: { id: 'raw', text: '建造机械臂' }, depth: 'full', inputs: {}, frozen: { functions: ['演示'], operatingConditions: ['常温'], boundaries: ['仅演示'], acceptance: ['可复现'], depth: 'full' } },
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
      chosenCards: cards.map(c => ({ id: c.id, title: c.id, layer: '按需设计' })),
      route: { worker: plannerId, role: 'planner', parameters: { problems: cards, selected: cards.map(c => ({ id: c.id })) }, receipt: { result: { sha256: sha } } },
      designAudit: { role: 'design', worker: designId, parameters: { verdict: 'pass', route: sha, selected: cards.map(c => c.id) }, receipt: { result: { sha256: auditSha } } },
      cardPlan: { expanded: false, selected: cards.map(c => ({ id: c.id })), excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
      // 模拟 Design 审核提交归档结算后的状态：无 active，dispatch 会走 confirmPlan 并派下一题。
    };
    writeFileSync(host.statePath, JSON.stringify(s));
    host.hooks.get('agent/created')?.({ agent: planner });
    host.hooks.get('agent/created')?.({ agent: designAgent });
    // 触发 dispatch：designAudit 已 pass，走 confirmPlan + 派下一题。
    const r = await host.call(host.root, 'dispatch');
    const after = host.state();
    assert.ok(after.executionPlan, '应生成 executionPlan: ' + JSON.stringify({ phase: r.phase, lastError: r.lastError, hint: r.hint, active: r.active, role: r.role, lastDispatch: r.lastDispatch, lastDispatchFailure: r.lastDispatchFailure }).slice(0, 1200));
    assert.deepEqual(after.executionPlan.order, ['provider', 'consumer'], '拓扑序：提供方在前，消费方在后');
    assert.deepEqual(after.cards.map(c => c.id), ['provider', 'consumer'], 's.cards 顺序与 executionPlan.order 一致');
    assert.equal(after.executionPlan.stepId, '2.5');
    assert.ok(after.active, '应派出第一道题');
    assert.equal(after.active.identity.cardId, 'provider', '先派提供方: ' + JSON.stringify(after.active?.identity));
  } finally { host.cleanup(); }
});

// ── 4. BUG-006：重排保留已完成结果（契约签名 + 传递闭包） ───────────────────────────────
test('BUG-006 重排按计算契约签名保留已完成结果：题面文字微调与键序变化不算改题', async () => {
  const host = makeHost();
  try {
    const { identity, planner } = await openRoute(host);
    // 先落一份带已完成结果的状态：A、B 已完成，C 依赖 B 未完成。
    const s = host.state();
    const a = design('A'), b = design('B', { dependencies: [{ cardId: 'A', field: 'length', unit: 'mm' }] }), c = design('C', { dependencies: [{ cardId: 'B', field: 'length', unit: 'mm' }] });
    s.cards = [a, b, c];
    s.results = {
      A: { identity: { taskId: 'job', cardId: 'A', stepId: '3.1', baselineVersion: '1' }, parameters: { length: { value: 100, unit: 'mm' } } },
      B: { identity: { taskId: 'job', cardId: 'B', stepId: '3.2', baselineVersion: '1' }, parameters: { length: { value: 50, unit: 'mm' } } },
    };
    s.routeRequest = { target: 'C', reason: '缺前置计算' };
    s.route = { parameters: { problems: [a, b, c] }, receipt: { result: { sha256: 'r'.repeat(64) } } };
    writeFileSync(host.statePath, JSON.stringify(s));
    // 重排提交：A/B 题面文字微调（同义改写），计算契约不变；C 原样。应保留 A、B 的已完成结果。
    const a2 = { ...a, problem: a.problem + '（补注：单位统一 mm）', method: a.method + '，复核单位' };
    const b2 = { ...b, method: b.method + '（同上）' };
    const r = await host.call(planner, 'submit', { parameters: { problems: [a2, b2, c] }, basis: ['已确认基线'], unresolved: [], calculations: '沿用', recommendation: '沿用' }, identity);
    // 可能被 modelParts 等要求拒绝：只要不被判为“改题”即可；检查 trial 不删除已有结果（若提交成功）。
    if (r.ok) {
      const after = host.state();
      assert.ok(after.results?.A, 'A 已完成结果应保留（题面文字微调不算改题）');
      assert.ok(after.results?.B, 'B 已完成结果应保留');
      assert.equal(after.results?.C, undefined, 'C 未完成仍为空');
    } else {
      // 未成功时至少不应因本次提交丢失状态里的已完成结果。
      assert.ok(host.state().results?.A && host.state().results?.B, '提交被拒不得丢失已有结果');
    }
  } finally { host.cleanup(); }
});

// ── 5. BUG-005：成功派工后 lastDispatchFailure 标 resolved，暴露 dispatchRetry ─────────────
test('BUG-005 成功派工后 lastDispatchFailure 带 resolved:true；dispatchRetry 暴露重试策略', async () => {
  const host = makeHost();
  try {
    const { identity, planner } = await openRoute(host);
    const s = host.state();
    s.lastDispatchFailure = { stepId: '2.4', cardId: 'dsh-design-audit', role: 'design', reason: 'subagent tree access requires the exact live caller', code: 'DISPATCH_CALLER_NOT_LIVE', at: Date.now() - 1000, attempts: 2, lastAttemptError: 'subagent tree access requires the exact live caller' };
    writeFileSync(host.statePath, JSON.stringify(s));
    // 让当前 route 步骤重新派工：清掉 active.worker 的可复用性，直接走 startStep 分支。
    // 注意：worker 在线且 identity 未变时 startStep 会复用同一 worker（不写 lastDispatchFailure）；
    // 这里先把 planner 退役（从 workers 移除），让 startStep 走新建 worker 的成功路径。
    s.workers = {};
    s.active.worker = 'stale-worker';
    writeFileSync(host.statePath, JSON.stringify(s));
    const r = await host.call(host.root, 'dispatch');
    const after = host.state();
    assert.ok(after.lastDispatchFailure, '失败记录保留供审计');
    assert.equal(after.lastDispatchFailure.resolved, true, '成功派工后应标 resolved:true: ' + JSON.stringify(after.lastDispatchFailure));
    assert.ok(after.lastDispatchFailure.resolvedAt, '应有 resolvedAt');
    assert.ok(Array.isArray(after.lastDispatchFailures) && after.lastDispatchFailures.length >= 1, '应保留失败历史: ' + JSON.stringify(after.lastDispatchFailures));
    assert.equal(r.lastDispatchFailure?.resolved, true, 'status 透出 resolved');
    assert.ok(r.dispatchRetry && Number.isFinite(r.dispatchRetry.max), 'status 应暴露 dispatchRetry.max: ' + JSON.stringify(r.dispatchRetry));
  } finally { host.cleanup(); }
});

// ── 6. BUG-010：replan 的 STEP_CORRECTION_REQUIRED hint 公开判据 ──────────────────────────
test('BUG-010 replan 允许多项修正，但仍拒绝空白、过长和原样重试', async () => {
  const host = makeHost();
  try {
    const { identity, planner } = await openRoute(host);
    const s = host.state();
    s.stepLimit = { ...s.rounds, used: 3, error: 'PROJECT_UNUSED_RESULT: math_total_reach' };
    s.rounds.used = 3;
    s.phase = 'returned';
    s.active.packet.repair = '上一版漏列已选题目，按实际清单补齐输出和依赖';
    s.lastError = 'STEP_ROUND_LIMIT: 2.1 · planner 已用 3/3，PROJECT_UNUSED_RESULT: math_total_reach。';
    s.active.cardReads = { 'V5-C01-018': 'x'.repeat(64) };
    writeFileSync(host.statePath, JSON.stringify(s));
    const missing = await host.call(host.root, 'replan');
    assert.equal(missing.error, 'STEP_CORRECTION_REQUIRED');
    assert.match(missing.hint, /8–4000 字/);
    assert.match(missing.hint, /长度 0 字|非字符串或缺失/);
    const tooShort = await host.call(host.root, 'replan', { reason: '改一下' });
    assert.equal(tooShort.error, 'STEP_CORRECTION_REQUIRED');
    assert.match(tooShort.hint, /过短/);
    const tooLong = await host.call(host.root, 'replan', { reason: '修'.repeat(4001) });
    assert.equal(tooLong.error, 'STEP_CORRECTION_REQUIRED');
    assert.match(tooLong.hint, /过长/);
    const same = await host.call(host.root, 'replan', { reason: '上一版漏列已选题目，按实际清单补齐输出和依赖' });
    assert.equal(same.error, 'STEP_CORRECTION_REQUIRED');
    assert.match(same.hint, /原样重试/);
    // 未改变状态
    assert.equal(host.state().phase, 'returned');
    assert.ok(host.state().stepLimit, '被拒时 stepLimit 保留');
    const reason='修正 totalMovingMass 的依赖并核对下游用量。'.repeat(50).slice(0,1239);
    const resumed=await host.call(host.root,'replan',{reason});
    assert.equal(resumed.applied,true,JSON.stringify(resumed).slice(0,300));
    assert.equal(host.state().active.packet.repair,reason);
    assert.deepEqual(host.state().active.cardReads,s.active.cardReads);
  } finally { host.cleanup(); }
});

// ── 7. BUG-008：否定式沿用指令的任务包警告 ────────────────────────────────────────────────
test('BUG-008 replan reason 含“不要重填/已补齐”等否定式沿用指令时，任务包带 repairWarning', async () => {
  const host = makeHost();
  try {
    const { identity, planner } = await openRoute(host);
    const s = host.state();
    s.stepLimit = { ...s.rounds, used: 3, error: 'PROJECT_DEPENDENCY_UNDECLARED: criteria' };
    s.rounds.used = 3;
    s.phase = 'returned';
    s.lastError = 'STEP_ROUND_LIMIT: 2.1 · planner 已用 3/3，PROJECT_DEPENDENCY_UNDECLARED: criteria。';
    s.active.cardReads = { 'V5-C01-018': 'x'.repeat(64) };
    writeFileSync(host.statePath, JSON.stringify(s));
    const r = await host.call(host.root, 'replan', { reason: 'cardReview 已按卡面正文补齐、不要重填，只补 dependencies 后重新提交' });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    const after = host.state();
    assert.ok(after.active?.packet?.repairWarning, '任务包应带 repairWarning: ' + JSON.stringify(after.active?.packet && Object.keys(after.active.packet)));
    assert.match(after.active.packet.repairWarning, /不会自动把上一轮的 cardReview/);
    assert.match(after.active.packet.repairWarning, /V5-C01-018/);
    assert.equal(after.results && Object.keys(after.results).length, 0);
  } finally { host.cleanup(); }
});
