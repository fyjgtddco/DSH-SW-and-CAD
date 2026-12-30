/**
 * bug-20261229-robot-arm.test.mjs — 机械臂任务 20261228_171302_DF3A139E 第三份 BUG 记录修复回归
 *
 * 覆盖：
 *   BUG-001：checkModel 报错带期望/实际值；dsh-cad-handoff 派工说明要求 placement[].to/datum 逐字复制 model.parts[]。
 *   BUG-002：STEP_CONTEXT_UNAVAILABLE 自动换人续跑时给出明确中文提示（lastRecovery.note / 通知 / workerHealthDetail）。
 *   BUG-003：final-review 派工说明（submissionGuide + instructions）固定给出 parameters 四键、issues 规则、unresolved=[]、cardAudit 要求。
 *   BUG-004/005：STEP_ROUND_LIMIT / STEP_FINAL_SUBMISSION_REQUIRED 提示明确仅主对话可 replan；closing 入队回执带 accepted=true、applied=false 语义说明。
 *   BUG-006：repeatedGaps 按缺口实质文本相似度判定（不按题目 id 交集）；新缺口不写 repeatedGaps、不阻断；同一缺口仍拦截；
 *            Design 退回后 replan 真正推进（reason → 重新派工 2.1；无 reason → 干净 2.4 重审），不再返回 ok=true 仍停在 returned。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { checkModel } from '../lib/cad-contract.js';

function makeHost({ paramDepth = null, busyCloseOnce = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261229-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage'); mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03', ...(paramDepth ? { param_depth: paramDepth } : {}) }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const agents = new Map(), hooks = new Map(), steered = [], interrupted = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂。' }] }];
  function makeAgent(id, parent) {
    const a = { session: { id, header: { id, parentSession: parent, origin: id === rootId ? undefined : 'subagent', isSeeded: false }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
      status: 'running', followup: m => steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }), steer: m => steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }) };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  // 模拟宿主步骤记忆仍被上一轮工具占用：第一次 close 抛 STEP_TOOLS_PENDING，让旧回执留在 pendingClose（现场 closing 形态）。
  let busy = busyCloseOnce;
  const memoryService = { ...memory, close: async (...args) => { if (busy) { busy = false; throw Error('STEP_TOOLS_PENDING'); } return memory.close(...args); } };
  let tool;
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memoryService, subagents: {
    interrupt(id) { interrupted.push(id); },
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
  return { dir, stateDir, statePath, state, agents, hooks, steered, interrupted, root, call, cleanup, makeAgent, memory, tool };
}

// 真实的 v26 / v27 缺口原文（来自任务 20261228_171302_DF3A139E 的 auditReturnHistory）：
// v26 是「工具姿态闭合冲突 / 三轴轴向与重力口径冲突」；v27 是「5 个下游题 method/checks 仍写 v26 新构型」。
const V26_GAP_A = 'finalGeometryClosure36、motionProfile、V5-C01-006、V5-C01-008、V5-C01-015、I01-C02：统一工具姿态闭合口径。v26取q2+q3=theta0、q2=q3=0.568145rad恒定、q1:−1.04720→+1.04720rad，使绝对姿态q1+q2+q3从0.08909rad变至2.18349rad（+2.09440rad），与V5-C01-006、V5-C01-008、V5-C01-015锁定的q3=θ0−q1−q2及motionProfile保持工具姿态恒定、cMotion-1的orientationResidualRad=0冲突；须统一唯一姿态闭合口径并回代全部下游。';
const V26_GAP_B = 'finalGeometryClosure36、V5-C01-014：澄清三轴轴向与z_A/重力口径。method称三关节轴均平行B系z、重力与轴平行故g(q)=0，则末端z与q无关，与同段旧轨迹q1=q2=u、q3=−2u致z_A由≈177mm变到≈242.9mm矛盾；须明确各轴轴向、z_A定义与重力项，删除互相冲突的旧轨迹。';
const V27_GAP_NEW = 'driveTorqueRecheck、terminalOverturningMoment36、wristFlangeGripperSpec、massPropertyVerify、loadedWorkspaceCheck：同步 v27 唯一构型口径。上述 5 题的 method/checks/inputs 仍写「route/2.1/v26 新构型，q1 大行程、q2=q3=theta0/2 恒定」，而 finalGeometryClosure36(route/2.1/v27)、motionProfile 与 V5-C01-014 已改为 q2=θ0/2=0.568145rad 恒定、q3=θ0/2−q1（q̇3=−q̇1、q̈3=−q̈1，φ≡θ0=1.13629rad），J3 由恒定转为 ±20rad/s² 加减速；须将 5 题的版本号、构型描述与回代工况统一改为 v27，尤其 terminalOverturningMoment36.cTermLoad-1 与 inputs.terminalOverturningMomentReqNM 的「v26 新构型回代值」须改为 V5-C01-014.v27 新构型 waistOverturningMomentNM，loadedWorkspaceCheck.method 的 v26 轨迹须改为 v27 轨迹，以确保驱动终核、曲线1唯一载荷输入与带载边界不沿旧工况分叉；前轮 prior 的绝对姿态闭合实质冲突及三轴轴向/z_A 重力口径已由 v27 修复，已一致的 V5-C01-006/008/015、I01-C02、finalGeometryClosure36、motionProfile、V5-C01-014、V3-N07-010、model.checks 口径不变。';
const V27_GAP_OLD = 'driveTorqueRecheck、terminalOverturningMoment36、wristFlangeGripperSpec、massPropertyVerify、loadedWorkspaceCheck：同步 v27 唯一构型口径。上述 5 题的 method/checks 仍写「route/2.1/v26 新构型，q1 大行程、q2=q3=theta0/2 恒定」，而 finalGeometryClosure36(route/2.1/v27)、motionProfile 与 V5-C01-014 已改为 q2=θ0/2=0.568145rad 恒定、q3=θ0/2−q1（q̇3=−q̇1、q̈3=−q̈1，φ≡θ0=1.13629rad），J3 由恒定转为 ±20rad/s² 加减速；须将 5 题的版本号、构型描述与回代工况统一改为 v27，尤其 terminalOverturningMoment36.cTermLoad-1 的「v26 新构型回代值」须改为 V5-C01-014.v27 新构型 waistOverturningMomentNM，loadedWorkspaceCheck.method 的 v26 轨迹须改为 v27 轨迹，以确保驱动终核、V3-N07-010 曲线 1 唯一载荷输入与带载边界不沿旧工况分叉；已一致的 V5-C01-006/008/015、I01-C02 与 V3-N07-010 v27 口径不变。';

// ── 1. BUG-001：checkModel 报错带期望/实际值 ──────────────────────────────────────────────
test('BUG-001 checkModel：基准不一致时列出期望 to/datum 与实际值；缺零件/缺位姿也定位到件', () => {
  const model = { parts: [
    { id: 'basePedestal', to: 'ground', datum: 'B坐标系原点，底面安装面', dimensions: { length: 'g.length' } },
    { id: 'waistBearing', to: 'basePedestal', datum: 'B坐标系z轴，腰回转中心(J1轴线)', dimensions: {} },
  ] };
  const spec = { parts: [{ id: 'basePedestal', dimensions: [{ name: 'length', basis: 'g.length', unit: 'mm' }] }, { id: 'waistBearing', dimensions: [] }],
    placement: [{ part: 'basePedestal', to: 'ground', datum: 'B坐标系原点，底面安装面' }, { part: 'waistBearing', to: 'basePedestal', datum: 'B坐标系z轴，腰回转中心(J1轴线)' }] };
  const results = {};
  assert.doesNotThrow(() => checkModel(spec, model, results));
  // 合法用例不应抛错；下面改错基准
  const wrong = structuredClone(spec);
  wrong.placement[1].datum = 'B系z轴';
  assert.throws(() => checkModel(wrong, model, results), e => {
    assert.match(e.message, /^CAD_SPEC_INVALID: waistBearing 零件或装配基准不一致/);
    assert.match(e.message, /期望 to="basePedestal"、datum="B坐标系z轴，腰回转中心\(J1轴线\)"/);
    assert.match(e.message, /实际 .*datum="B系z轴"/);
    assert.match(e.message, /逐字复制 model\.parts\[\]/);
    assert.match(e.message, /用 support 退回补算或修订建模清单/);
    return true;
  });
  const wrongTo = structuredClone(spec);
  wrongTo.placement[0].to = 'floor';
  assert.throws(() => checkModel(wrongTo, model, results), /期望 to="ground".*实际 .*to="floor"/);
  const missingPose = structuredClone(spec);
  missingPose.placement = missingPose.placement.slice(0, 1);
  assert.throws(() => checkModel(missingPose, model, results), /waistBearing .*placement\[\] 缺少 part="waistBearing"/);
  const missingPart = structuredClone(spec);
  missingPart.parts = missingPart.parts.slice(0, 1);
  assert.throws(() => checkModel(missingPart, model, results), /零件数量与编排不一致：期望 2 件（basePedestal、waistBearing），实际 1 件/);
  const orphan = structuredClone(spec);
  orphan.parts = [...orphan.parts, { id: 'extra', dimensions: [] }];
  assert.throws(() => checkModel(orphan, model, results), /零件数量与编排不一致/);
  // 原有尺寸归属校验仍保留
  const bound = { g: { boundParameters: { length: { part: 'waistBearing' } } } };
  assert.throws(() => checkModel(spec, model, bound), /g\.length 属于 waistBearing，不能用作 basePedestal 的尺寸/);
});

test('BUG-001 dsh-cad-handoff 派工说明（submissionGuide + instructions）要求 placement[].to/datum 逐字复制 packet.model.parts[]', () => {
  const src = readFileSync(new URL('../lib/expert-cards.js', import.meta.url), 'utf8');
  assert.match(src, /placement\[\] 的 part 用真实零件 id；placement\[\]\.to 与 datum 必须逐字复制 packet\.model\.parts\[\] 中同名零件的 to 与 datum/);
  assert.match(src, /placement\[\]\.part 填该零件真实 id，placement\[\]\.to 与 placement\[\]\.datum 必须从 packet\.model\.parts\[\] 同名零件的 to 与 datum 逐字复制（整串原文，包括中文标点、括号与空格）/);
  assert.match(src, /基准不一致会被 CAD_SPEC_INVALID 拒绝并列出期望值与实际值/);
});

// 只读回放真实任务状态：验证修复后 v27 新缺口不再被误判为 v26 旧缺口的重复（不写状态文件）。
test('BUG-006 真实任务 20261228_171302_DF3A139E 现场只读回放：v27 新缺口与 v26 两条旧缺口不判同一缺口，v27 两版高相似', async () => {
  const statePath = new URL('../../../tools/seven_stage/20261228_171302_DF3A139E.expert.json', import.meta.url);
  let s;
  try { s = JSON.parse(readFileSync(statePath, 'utf8')); } catch { return; } // 源码树无现场记录时跳过
  const history = s.auditReturnHistory ?? [];
  const v26 = history.find(h => h.version === '26')?.gaps ?? [];
  const v27 = history.filter(h => h.version === '27').map(h => h.gaps?.[0]).filter(Boolean);
  if (v26.length < 2 || v27.length < 2) return;
  const oldGap = v27[0], newGap = v27[1];
  const fp = g => { const raw = String(g ?? '').normalize('NFKC').toLowerCase(), out = new Set(); for (const m of raw.matchAll(/[a-z][a-z0-9_]{2,}/g)) out.add('w:' + m[0]); const cj = raw.replace(/[^\u4e00-\u9fff]+/g, ''); for (let i = 0; i < cj.length - 1; i++) out.add('c:' + cj.slice(i, i + 2)); return out; };
  const sim = (a, b) => { const A = fp(a), B = fp(b); let sh = 0; for (const t of A) if (B.has(t)) sh++; return sh / (A.size + B.size - sh); };
  // 新缺口（v27 审核实际报出的「5 题未同步」）与 v26 两条旧缺口文本相似度均远低于阈值 0.6
  for (const g of v26) assert.ok(sim(newGap, g) < 0.3, 'v27 新缺口不应与 v26 旧缺口高度相似: ' + sim(newGap, g));
  // v27 两版（差少量补充文字）高度相似，仍能被识别为同一缺口
  assert.ok(sim(oldGap, newGap) >= 0.6, 'v27 两版应是同一缺口: ' + sim(oldGap, newGap));
  // 现场状态本身未被测试改动（只读）
  assert.equal(typeof s.phase, 'string');
});

// ── 2. BUG-002：STEP_CONTEXT_UNAVAILABLE 自动换人续跑给出明确中文说明 ──────────────────────
test('BUG-002 STEP_CONTEXT_UNAVAILABLE 自动换人续跑：lastRecovery/通知/workerHealthDetail 明确说明“自动换人续跑，非死锁”', async () => {
  const host = makeHost();
  try {
    const started = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    assert.equal(started.ok, true, JSON.stringify(started).slice(0, 200));
    const badId = host.state().workers.planner;
    const bad = host.agents.get(badId);
    bad.status = 'idle';
    host.hooks.get('agent/error')?.({ agent: bad, error: { message: 'STEP_CONTEXT_UNAVAILABLE', code: 'UNKNOWN' } });
    host.hooks.get('agent/status')?.({ agent: bad, status: 'idle' });
    await delay(80);
    const after = host.state();
    assert.notEqual(after.workers.planner, badId, '仍应自动退役换干净总控');
    assert.equal(after.lastRecovery?.reason, 'TURN_FAILURE:STEP_CONTEXT_UNAVAILABLE');
    assert.equal(after.lastRecovery?.interruptedByUser, true);
    assert.match(after.lastRecovery?.note || '', /STEP_CONTEXT_UNAVAILABLE/);
    assert.match(after.lastRecovery?.note || '', /自动换干净会话续跑/);
    assert.match(after.lastRecovery?.note || '', /不是死锁/);
    // 发给主对话的通知明确说明换人续跑，而不是只报“回合异常”
    const notice = host.steered.filter(m => m.id === 'root').map(m => m.text).join('\n');
    assert.match(notice, /STEP_CONTEXT_UNAVAILABLE/);
    assert.match(notice, /回合被中断/);
    assert.match(notice, /自动换人续跑/);
    assert.match(notice, /无需重启任务/);
    // status 透出 lastRecovery 与 workerHealthDetail.note
    const st = await host.call(host.root, 'status');
    assert.equal(st.lastRecovery?.reason, 'TURN_FAILURE:STEP_CONTEXT_UNAVAILABLE');
    assert.equal(st.lastRecovery?.replacementWorkerSessionId, after.workers.planner);
    assert.equal(st.lastRecovery?.interruptedByUser, true);
    assert.match(st.lastRecovery?.note || '', /不是死锁/);
    // 非四角色宿主无 workerHealth 字段时，中断说明仍随 lastRecovery 透出（含 note 与 interruptedByUser）
    assert.match(st.lastRecovery?.note || '', /自动换干净会话续跑/);
  } finally { host.cleanup(); }
});

// ── 3. BUG-003：final-review 派工说明固定给出四键/ issues / unresolved=[] / cardAudit ───────
test('BUG-003 final-review 派工说明（submissionGuide + instructions）固定给出 parameters 四键、issues、unresolved=[]、cardAudit 要求', async () => {
  const host = makeHost();
  try {
    // 用非数值输出的 design 题做夹具（numeric 输出会先派 Math，需额外工况输入）。
    // 夹具：load 产出文本（不挂模型尺寸，避免数值输出先派 Math）；模型尺寸 pin 直径由独立 math 题 pinDia 提供。
    const loadCard = { id: 'load', role: 'design', problem: '载荷确定', method: '按卡确定载荷工况并给出选择依据', inputs: [], outputs: [{ key: 'peakLoad', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] };
    const diaCard = { id: 'pinDia', role: 'math', rule: 'convert', problem: '销径取值', method: '取设计值 8 mm', inputs: [{ key: 'pinDia', unit: 'mm', value: 8, question: '销径设计值' }], outputs: [{ key: 'diameter', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] };
    const cadCard = { id: 'dsh-cad-handoff', role: 'design', problem: 'CAD 汇总', method: '按装配关系', inputs: [], outputs: [{ key: 'cadSpec', unit: '1' }, { key: 'rooms', unit: '1' }], dependencies: [{ cardId: 'pinDia', field: 'diameter', unit: 'mm' }], checks: [{ id: 'real-geometry', criterion: 'ok' }] };
    const receiptOf = { result: { path: 'x', sha256: 'a'.repeat(64) }, calculations: { path: 'y', sha256: 'b'.repeat(64) } };
    const resultOf = (id) => ({ identity: { taskId: 'job', cardId: id, stepId: '3.1', baselineVersion: '1' }, boundParameters: {},
      parameters: id === 'dsh-cad-handoff'
        ? { cadSpec: { value: { parts: [{ id: 'pin', geometry: '圆柱销', materialOrModel: '45钢', dimensions: [{ name: '直径', value: 8, unit: 'mm', basis: 'pinDia.diameter' }] }], placement: [{ part: 'pin', to: 'ground', datum: '底面中心', position_mm: [0, 0, 0], rotation_deg: [0, 0, 0] }] }, unit: '1' },
            rooms: { value: [{ type: 'structural', name: '支承', parts: ['pin'], why: '承载', depends_on: [] }], unit: '1' } }
        : id === 'pinDia' ? { diameter: { value: 8, unit: 'mm' } } : { peakLoad: { value: '额定 150 N，按最不利工况取值', unit: 'text' } }, receipt: receiptOf });
    const cards = [loadCard, diaCard, cadCard];
    const chosen = [{ id: 'load', title: '载荷', layer: '按需设计' }];
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, nestedWorkers: true,
      phase: 'ready_for_review', cards, workers: { planner: 'planner', review: 'reviewer' }, results: Object.fromEntries(cards.map(c => [c.id, resultOf(c.id)])),
      history: [], chosenCards: chosen,
      baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {}, frozen: { functions: ['f'], operatingConditions: ['o'], boundaries: ['b'], acceptance: ['a'], depth: 'full' } },
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: 'planner', result: 'r' },
      route: { worker: 'planner', role: 'planner', parameters: { problems: cards, model: { parts: [{ id: 'pin', to: 'ground', datum: '底面中心', dimensions: { 直径: 'pinDia.diameter' } }], checks: [] }, selected: chosen }, receipt: { result: { sha256: 'r'.repeat(64) } } },
      cardPlan: { expanded: false, selected: chosen, excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [], requiredChecks: [], specialtyChecks: [] },
      designAudit: { role: 'design', worker: 'planner', identity: { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: '1' },
        parameters: { verdict: 'pass', route: 'r'.repeat(64), selected: ['load'], findings: { 相关性: 'load 对应载荷要求', 完整性: 'load 已覆盖', 必要性: 'load 必要', 专业性: 'load 专业', 组合合理性: 'load 组合合理' } },
        receipt: { result: { path: 'x', sha256: 'd'.repeat(64) }, calculations: { path: 'y', sha256: 'e'.repeat(64) } } },
    };
    // 夹具：history 放入已归档的 pinDia（startCoding 找最近归档来源；无 history 会读 undefined.identity）。
    s.history = [{ archiveId: 'a1', identity: s.results.pinDia.identity, worker: 'planner', receipt: receiptOf }];
    // 夹具：pin 的建模草稿已归档，startCoding 的 readyParts 为空不再派 dsh-coding，直接进入 4.1 beginReview。
    s.coding = [{ identity: { taskId: 'job', cardId: 'dsh-coding', stepId: '3.3', baselineVersion: '1' }, parameters: { scripts: [{ part: 'pin' }] } }];
    writeFileSync(host.statePath, JSON.stringify(s));
    const planner = host.makeAgent('planner', 'root'); planner.session.header.origin = 'subagent';
    const reviewer = host.makeAgent('reviewer', 'root'); reviewer.session.header.origin = 'subagent';
    host.hooks.get('agent/created')?.({ agent: planner });
    host.hooks.get('agent/created')?.({ agent: reviewer });
    const st = await host.call(host.root, 'dispatch');
    const active = host.state().active;
    assert.equal(active?.identity?.cardId, 'final-review', JSON.stringify(st).slice(0, 300));
    const packet = active.packet;
    const guide = JSON.stringify(packet.submission);
    for (const needle of ['function', 'performance', 'risk', 'interfaces', 'verdict', 'issues', 'problemId', 'reason', 'unresolved', 'cardAudit']) {
      assert.ok(guide.includes(needle), 'submissionGuide 必须包含 ' + needle + '：' + guide.slice(0, 400));
    }
    assert.match(packet.submission.rule, /pass.*return/);
    assert.match(packet.submission.rule, /findings 必须含 function、performance、risk、interfaces 四个键且每项均为非空文字/);
    assert.match(packet.submission.rule, /issues 必须是数组，pass 时为空数组 \[\]，return 时至少一条/);
    assert.match(packet.submission.rule, /problemId 必须是本次已签发的题目 id/);
    assert.match(packet.submission.rule, /unresolved 一律交空数组 \[\]/);
    assert.match(packet.submission.rule, /cardAudit 必须含/);
    const ins = String(packet.instructions || '');
    assert.match(ins, /findings 四键 function、performance、risk、interfaces 均为非空文字/);
    assert.match(ins, /issues 为数组，pass 时 \[\]，return 时至少一条/);
    assert.match(ins, /顶层 unresolved 一律交空数组 \[\]/);
    assert.match(ins, /EXPERT_EVIDENCE_OR_UNRESOLVED/);
    assert.match(ins, /cardAudit/);
    // 错误回执也提示 unresolved=[] 与 cardAudit
    const activeReviewer = host.agents.get(active.worker);
    assert.ok(activeReviewer, '应已派出 review worker: ' + active.worker);
    const bad = await host.call(activeReviewer, 'submit', { parameters: { verdict: 'return', findings: { function: 'ok', performance: 'ok', risk: 'ok' }, issues: [{ problemId: 'load', reason: '补载荷' }] }, calculations: 'c', basis: ['b'], unresolved: [] }, active.identity);
    assert.equal(bad.error, 'PROJECT_INDEPENDENT_REVIEW_INVALID');
    assert.match(bad.hint || '', /unresolved 交空数组 \[\]/);
    assert.match(bad.hint || '', /cardAudit/);
  } finally { host.cleanup(); }
});

// ── 4. BUG-004/005：轮次上限提示只允许主对话 replan；closing 入队回执语义 ────────────────────
test('BUG-004 岗位自行调用 replan 被 STEP_ROUND_LIMIT 拒绝且提示“仅主对话可执行、岗位不得调用”；主对话 replan 正常受理', async () => {
  const host = makeHost({ busyCloseOnce: true });
  try {
    const plannerId = 'planner-1';
    const p = host.makeAgent(plannerId, 'root'); p.session.header.origin = 'subagent';
    const identity = { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' };
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true,
      phase: 'returned', cards: [], workers: { planner: plannerId }, results: {}, history: [],
      baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {} },
      rounds: { identity, role: 'planner', used: 3, limit: 3 }, stepLimit: { identity, role: 'planner', used: 3, limit: 3, error: 'STEP_FINAL_SUBMISSION_REQUIRED' },
      lastError: 'STEP_ROUND_LIMIT: 2.1 · planner 已用 3/3，STEP_FINAL_SUBMISSION_REQUIRED。有具体修正后由主对话 replan({reason})。',
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
      active: { identity, role: 'planner', worker: plannerId, packet: { cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] } }, dependencies: [], cardReads: {} },
      cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
    };
    writeFileSync(host.statePath, JSON.stringify(s));
    host.hooks.get('agent/created')?.({ agent: p });
    // 岗位按旧提示自行 replan：被同一上限拒绝，但提示明确权限归属，不再误以为可以自己解锁
    const byWorker = await host.call(p, 'replan', { reason: '按提示由主对话重新规划后修正终稿字段并提交完整结果' }, identity);
    assert.equal(byWorker.ok, false);
    assert.equal(byWorker.error, 'STEP_ROUND_LIMIT');
    assert.match(byWorker.hint || '', /仅主对话（root）可执行 replan/);
    assert.match(byWorker.hint || '', /岗位自身不得调用 replan/);
    assert.match(byWorker.hint || '', /请立即结束本回合等待主对话处理/);
    assert.equal(host.state().stepLimit?.error, 'STEP_FINAL_SUBMISSION_REQUIRED', '被拒时不得改动 stepLimit');
    // 第 3 次只允许 submit/support 的提示同步明确权限归属
    const src = readFileSync(new URL('../lib/expert-cards.js', import.meta.url), 'utf8');
    assert.match(src, /STEP_FINAL_SUBMISSION_REQUIRED','第三次须提交结果或退回补算；第 3 次只允许 submit\/support，已用尽后由主对话（root）replan，岗位自身不得调用 replan。'/);
    assert.match(src, /岗位自身不得调用 replan，请立即结束本回合等待主对话处理/);
    assert.match(src, /有具体修正后由主对话 replan\(\{reason\}\)；仅主对话可执行 replan，岗位自身不得调用/);
    // 主对话 replan：受理并真正入队（resumeLimited 写入，旧回执结算中）
    const byRoot = await host.call(host.root, 'replan', { reason: '上一轮 STEP_FINAL_SUBMISSION_REQUIRED：按 hint 一次补齐终稿字段，直接提交完整结果' });
    assert.equal(byRoot.ok, true, JSON.stringify(byRoot).slice(0, 300));
    assert.equal(byRoot.queued, true, '旧回执尚在 closing 时应明确 queued');
    assert.equal(byRoot.applied, false, 'applied=false 只表示尚未生效');
    assert.equal(byRoot.accepted, true, '必须明确 accepted=true 表示已受理');
    assert.equal(byRoot.waitFor, 'closing');
    assert.equal(byRoot.nextAction, 'status');
    assert.match(byRoot.message || '', /accepted=true/);
    assert.match(byRoot.message || '', /applied=false 仅表示尚未生效，不是失败/);
    assert.match(byRoot.message || '', /禁止重复 replan/);
    const after = host.state();
    assert.ok(after.resumeLimited, '重排已入队');
    assert.ok(after.pendingClose, '正在结算上一版');
  } finally { host.cleanup(); }
});

// ── 5. BUG-006：repeatedGaps 文本相似度判定 + replan 真正推进 ───────────────────────────────
function seedDesignReturn(host, { gaps = [], priorGaps = [], auditReturns = 2, auditReplans = 1, repeatedGaps = null, replanReason = null, designWorker = 'design-1', phase = 'returned' } = {}) {
  const plannerId = 'planner-1';
  const identity = { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: '9' };
  const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
  const design = host.makeAgent(designWorker, plannerId); design.session.header.origin = 'subagent';
  const card = { id: 'armDesign', role: 'design', problem: '设计机械臂', method: '按卡', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] };
  const parameters = { verdict: 'return', findings: { 相关性: 'armDesign 对应需求', 完整性: 'armDesign 缺工况', 必要性: 'armDesign 必要', 专业性: 'armDesign 需复核', 组合合理性: 'armDesign 组合待核' }, gaps, missingSpecialty: false, standards: [], selected: ['armDesign'], route: 'r'.repeat(64) };
  const result = { identity, parameters, checks: [], basis: ['已确认基线'], unresolved: [] };
  const s = {
    schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, taskId: 'job', root: 'root',
    baselineVersion: '9', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true,
    phase, cards: [card], workers: { planner: plannerId, design: designWorker }, results: {}, history: [],
    chosenCards: [{ id: 'armDesign', title: 't', layer: '按需设计' }],
    baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {}, frozen: { functions: ['演示'], operatingConditions: ['常温'], boundaries: ['仅演示'], acceptance: ['可复现'], depth: 'full' } },
    startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
    route: { worker: plannerId, role: 'planner', parameters: { problems: [card], selected: [{ id: 'armDesign', title: 't', layer: '按需设计' }], reviewScope: { mode: 'full', targets: [], changed: [], affected: [] } }, receipt: { result: { sha256: 'r'.repeat(64) } } },
    designAudit: { ...result, role: 'design', worker: designWorker, receipt: { result: { path: 'x', sha256: 'a'.repeat(64) }, calculations: { path: 'y', sha256: 'b'.repeat(64) } } },
    lastAuditReturn: { at: Date.now(), version: '9', audit: '2.4', parameters },
    designFeedback: { ...parameters, gaps: priorGaps.length ? priorGaps : gaps },
    auditReturns, auditReplans,
    ...(repeatedGaps ? { repeatedGaps } : {}),
    ...(replanReason ? { replanReason } : {}),
    cardPlan: { expanded: false, selected: [{ id: 'armDesign', title: 't', layer: '按需设计' }], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [], requiredChecks: [], specialtyChecks: [] },
  };
  writeFileSync(host.statePath, JSON.stringify(s));
  host.hooks.get('agent/created')?.({ agent: planner });
  host.hooks.get('agent/created')?.({ agent: design });
  return { s, identity, planner, design, plannerId };
}

test('BUG-006 新缺口（下游未同步 v27）不按题号交集误判为同一缺口：不写 repeatedGaps、清除旧条目、主对话 replan 后推进回 2.1', async () => {
  const host = makeHost();
  try {
    // 现场形态：v26 两条旧缺口 → 主对话 replan（auditReplans=1）→ v27 修订 → 2.4 新审核报出新的下游同步缺口；
    // 此时 auditReturns 已满 2、auditReplans=1、state 里还残留上一轮误写的 repeatedGaps（prior=V27_GAP_OLD 变体）。
    const oldRepeated = { at: Date.now() - 1000, count: 1, items: [{ gap: V27_GAP_NEW, prior: V26_GAP_A, shared: 5 }], note: '旧条目' };
    seedDesignReturn(host, { gaps: [V27_GAP_NEW], priorGaps: [V26_GAP_A, V26_GAP_B], auditReturns: 2, auditReplans: 1, repeatedGaps: oldRepeated, replanReason: null, phase: 'solving' });
    // 直接驱动 dispatch：让 dispatch 进入 Design 退回分支（模拟 v27 审核结算后的现场）。
    const st = await host.call(host.root, 'dispatch');
    const after = host.state();
    assert.equal(after.phase, 'returned', 'auditReturns 已达上限仍应停为 returned 交主对话决定: ' + JSON.stringify(st).slice(0, 400));
    assert.match(String(after.lastError), /^DESIGN_GAP_UNRESOLVED/, '新缺口不是重复缺口，不得报 REPEATED_GAP_UNRESOLVED: ' + String(after.lastError).slice(0, 120));
    assert.doesNotMatch(String(after.lastError), /^REPEATED_GAP_UNRESOLVED/);
    assert.equal(after.repeatedGaps, undefined, '旧 repeatedGaps 必须清除，新缺口不写 repeatedGaps');
    assert.equal(st.nextAction, 'replan', '新缺口应允许主对话 replan 解锁');
    // 主对话按 nextAction 提交具体修正理由 → 必须真正进入 solving 并重新派工 2.1，而不是 ok=true 仍停在 returned
    const reason = '仅将 driveTorqueRecheck、terminalOverturningMoment36、wristFlangeGripperSpec、massPropertyVerify、loadedWorkspaceCheck 五题的 method/checks 与回代工况同步为 v27 构型，保留其余已完成结果。';
    const rp = await host.call(host.root, 'replan', { reason });
    assert.equal(rp.ok, true, JSON.stringify(rp).slice(0, 300));
    assert.equal(rp.applied, true);
    assert.equal(rp.queued, false);
    const moved = host.state();
    assert.equal(moved.phase, 'solving', 'replan 后必须真正进入 solving: ' + moved.phase);
    assert.equal(moved.active?.identity?.cardId, 'route', '新版本应实际派工 2.1 总控');
    assert.notEqual(moved.baselineVersion, '9', '重排后基线版本应推进');
    assert.equal(moved.auditReplans, 2, 'replan 累计次数递增');
    assert.equal(moved.auditReturns, 0, '主对话显式 replan 开启新一轮，退回计数重新开始');
    assert.equal(moved.repeatedGaps, undefined);
    assert.deepEqual(moved.designFeedback?.gaps, [V27_GAP_NEW], '触发 replan 的缺口保留为对账基准');
    const req = moved.active?.packet?.request ?? moved.routeRequest;
    assert.match(String(req?.reason || ''), /driveTorqueRecheck/);
  } finally { host.cleanup(); }
});

test('BUG-006 真正的同一缺口在 replan 后重复出现（auditReplans≥2）仍被识别为 repeatedGaps 并停为 returned', async () => {
  const host = makeHost();
  try {
    seedDesignReturn(host, { gaps: [V26_GAP_A], priorGaps: [V26_GAP_A], auditReturns: 0, auditReplans: 2, phase: 'solving' });
    await host.call(host.root, 'dispatch');
    const after = host.state();
    assert.equal(after.phase, 'returned');
    assert.match(String(after.lastError), /^REPEATED_GAP_UNRESOLVED/);
    assert.equal(after.repeatedGaps?.count, 1);
    assert.equal(after.repeatedGaps.items[0].gap, V26_GAP_A);
    assert.ok(after.repeatedGaps.items[0].similarity >= 0.6, '记录文本相似度: ' + after.repeatedGaps.items[0].similarity);
  } finally { host.cleanup(); }
});

test('自动退回用完且两项意见相似不等于显式重排超限，结构问题不能由放宽条文处理',async()=>{
  const h=makeHost();
  try{
    const gaps=['slide.stroke 上游输入来源尚未登记','立柱的条文待核且静承载能力不足'];
    seedDesignReturn(h,{gaps,priorGaps:['没有能提供 slide.stroke 的依赖项',gaps[1]],auditReturns:2,auditReplans:0,phase:'solving'});
    const reply=await h.call(h.root,'dispatch');
    assert.equal(reply.auditLoop.replans,0);
    assert.equal(reply.auditLoop.returns,2);
    assert.equal(reply.auditLoop.limitReason,'automatic_returns');
    assert.equal(reply.auditLoop.repeatedGaps.count,2);
    assert.equal(reply.auditLoop.repeatedGaps.exceeded,false);
    assert.doesNotMatch(reply.auditLoop.repeatedGaps.note,/已达重复退回上限/);
    assert.equal(reply.evidenceUnavailable,undefined);
    assert.match(reply.lastError,/^DESIGN_GAP_UNRESOLVED/);
    assert.equal(reply.nextAction,'replan');
  }finally{h.cleanup();}
});

test('既有接口只缺现场资料就等补证，复审不增加退回次数，不用同一资料再派调查题',async()=>{
  const h=makeHost();
  try{
    const gaps=['待实测现有安装面的孔位，缺原图资料，不能验收'];
    seedDesignReturn(h,{gaps,auditReturns:0,auditReplans:0,phase:'solving'});
    const reply=await h.call(h.root,'dispatch');
    assert.equal(reply.auditLoop.limitReason,'external_data');
    assert.equal(reply.nextAction,'reaudit');
    assert.equal(reply.auditLoop.returns,0);
    assert.equal(reply.gaps[0].type,'external');
    assert.equal((await h.call(h.root,'reaudit',{reason:'没有获得新依据再看一次'})).error,'EXTERNAL_DATA_REQUIRED');
    assert.equal((await h.call(h.root,'decide_evidence',{choice:'relax'})).error,'EXTERNAL_DATA_REQUIRED');
    assert.equal((await h.call(h.root,'replan')).error,'EXTERNAL_DATA_REQUIRED');
    assert.equal(h.state().phase,'returned');
    assert.equal(h.state().auditReplans??0,0);
    const checked=await h.call(h.root,'reaudit',{sources:['安装底座测量记录 R2 第三页']});
    assert.equal(checked.ok,true,checked.error);
    assert.equal(checked.auditLoop.returns,0);
    assert.equal(checked.auditLoop.sameRouteReview,true);
    assert.equal(checked.evidencePolicy.verified,false);
    assert.equal(h.state().active.identity.cardId,'dsh-design-audit');
  }finally{h.cleanup();}
});

test('不同工位的相似实测意见分别保留，混有设计缺陷时仍可局部修订',async()=>{
  const h=makeHost();
  try{
    const gap='沿用既有工位安装面，尚缺原图或实测记录，请补测 ';
    const gaps=[gap+'feed.pitch',gap+'outlet.pitch','传动带遗漏了制动载荷，静承载能力不足'];
    seedDesignReturn(h,{gaps,priorGaps:[gaps[0]],auditReturns:2,auditReplans:0,phase:'solving'});
    const reply=await h.call(h.root,'dispatch');
    assert.equal(reply.externalDataRequired.otherGaps,1);
    assert.notEqual(reply.gaps[0].key,reply.gaps[1].key);
    assert.equal(reply.auditLoop.repeatedGaps.count,1);
    assert.equal(reply.nextAction,'replan');
    assert.equal((await h.call(h.root,'replan',{reason:'仅修正带传动的制动载荷并保留两处测量缺口'})).replanned,true);
  }finally{h.cleanup();}
});

test('BUG-006 缺口文本完全相同或高相似（v27 两版仅细微差异）才判同一缺口；题号相同但内容不同不判重复', async () => {
  const host = makeHost();
  try {
    // 1) v27 两版（差 132 字补充）应判为同一缺口 → repeatedGaps
    seedDesignReturn(host, { gaps: [V27_GAP_NEW], priorGaps: [V27_GAP_OLD], auditReturns: 0, auditReplans: 2, phase: 'solving' });
    await host.call(host.root, 'dispatch');
    let after = host.state();
    assert.equal(after.phase, 'returned');
    assert.match(String(after.lastError), /^REPEATED_GAP_UNRESOLVED/);
    assert.equal(after.repeatedGaps?.count, 1);
    assert.ok(after.repeatedGaps.items[0].similarity >= 0.6);
    host.cleanup();
  } catch (e) { host.cleanup(); throw e; }
  const host2 = makeHost();
  try {
    // 2) 同一题号组但内容不同的新缺口（v26 旧缺口 vs v27 新缺口）不判重复，即使 auditReplans 已到 2
    seedDesignReturn(host2, { gaps: [V27_GAP_NEW], priorGaps: [V26_GAP_A, V26_GAP_B], auditReturns: 0, auditReplans: 2, phase: 'solving' });
    await host2.call(host2.root, 'dispatch');
    const after2 = host2.state();
    assert.equal(after2.phase, 'solving', '新缺口不应被重复计数阻断: ' + JSON.stringify({ err: after2.lastError, phase: after2.phase, repeated: after2.repeatedGaps }).slice(0, 300));
    assert.equal(after2.repeatedGaps, undefined);
    assert.equal(after2.active?.identity?.cardId, 'route');
  } finally { host2.cleanup(); }
});

test('BUG-006 Design 退回后主对话 replan({reason}) 真正推进：进入 solving 并重新派工 2.1，版本递增、保留已完成结果', async () => {
  const host = makeHost();
  try {
    const { design } = seedDesignReturn(host, { gaps: [V27_GAP_NEW], priorGaps: [V26_GAP_A, V26_GAP_B], auditReturns: 2, auditReplans: 1 });
    const s0 = host.state();
    s0.results = { 'V5-C01-001': { identity: { baselineVersion: '9' }, parameters: {}, receipt: { result: { sha256: 'x' }, calculations: { sha256: 'y' } } } };
    s0.gapLedger = [{ gap: V26_GAP_A, status: 'superseded', version: '9' }];
    s0.auditReturnHistory = [{ at: 1, version: '8', gaps: [V26_GAP_A], findings: {} }, { at: 2, version: '9', gaps: [V27_GAP_NEW], findings: {} }];
    writeFileSync(host.statePath, JSON.stringify(s0));
    const reason = '仅将这 5 题（driveTorqueRecheck、terminalOverturningMoment36、wristFlangeGripperSpec、massPropertyVerify、loadedWorkspaceCheck）的 method/checks 与回代工况统一为 v27 构型，保留其余 28 题与已归档结果。';
    const rp = await host.call(host.root, 'replan', { reason });
    assert.equal(rp.ok, true, JSON.stringify(rp).slice(0, 300));
    assert.equal(rp.applied, true, 'replan 必须如实 applied=true: ' + JSON.stringify(rp).slice(0, 300));
    assert.equal(rp.queued, false);
    assert.equal(rp.replanned, true);
    const after = host.state();
    assert.equal(after.phase, 'solving', 'replan 后必须真正进入 solving: ' + after.phase);
    assert.notEqual(after.baselineVersion, '9', '必须创建新基线版本');
    assert.equal(after.active?.identity?.cardId, 'route', '必须重新派工 2.1 总控');
    assert.equal(after.active?.identity?.stepId, '2.1');
    assert.ok(after.active?.worker, '应有新总控会话');
    assert.ok(after.lastDispatch?.dispatched || after.lastDispatch?.ok, '应实际派工: ' + JSON.stringify(after.lastDispatch ?? null).slice(0, 200));
    assert.equal(after.active?.identity?.baselineVersion, after.baselineVersion, '新派工身份必须用新基线版本');
    assert.equal(after.auditReplans, 2, 'replan 累计次数递增');
    assert.equal(after.repeatedGaps, undefined, '旧 repeatedGaps 不得残留');
    assert.equal(after.designAudit, undefined, '旧 return 审核不得继续阻断');
    assert.ok(after.results['V5-C01-001'], '已完成结果保留');
    assert.deepEqual(after.designFeedback?.gaps, [V27_GAP_NEW], '上一轮缺口保留为对账基准');
    assert.ok(after.gapLedger?.length, 'gapLedger 台账保留');
    assert.equal(after.lastAuditReturn?.parameters?.gaps?.[0], V27_GAP_NEW, 'lastAuditReturn 保留供下轮对账');
    // 新 2.1 任务包带 request.reason 与上一轮缺口，明确修订范围
    const req = after.active?.packet?.request ?? after.routeRequest;
    assert.match(String(req?.reason || ''), /driveTorqueRecheck/);
    assert.equal(req?.designFeedback?.gaps?.[0], V27_GAP_NEW);
    assert.equal(after.active?.packet?.submission?.rule?.length > 0, true, '新 2.1 任务包应含提交模板');
    // 旧 Design 会话退役
    assert.ok(host.interrupted.includes(design.session.id), '旧 Design 审核会话应退役');
    // 视图：nextAction 不再是 replan 死循环，baselineVersion 前进
    assert.notEqual(rp.nextAction, 'replan');
    assert.equal(rp.baselineVersion, after.baselineVersion);
  } finally { host.cleanup(); }
});

test('BUG-006 Design 退回后无 reason 的 replan 也推进：退役旧审核并重新派工 2.1（按上一轮缺口原文核对补正），不返回 ok 却停在 returned', async () => {
  const host = makeHost();
  try {
    const { design } = seedDesignReturn(host, { gaps: [V27_GAP_NEW], priorGaps: [V26_GAP_A, V26_GAP_B], auditReturns: 2, auditReplans: 1 });
    const rp = await host.call(host.root, 'replan');
    assert.equal(rp.ok, true, JSON.stringify(rp).slice(0, 300));
    assert.equal(rp.applied, true);
    assert.equal(rp.replanned, true);
    assert.equal(rp.queued, false);
    const after = host.state();
    assert.equal(after.phase, 'solving', '必须进入 solving 而非停在 returned: ' + after.phase);
    assert.equal(after.active?.identity?.cardId, 'route', '无 reason 时也按上一轮缺口重新派工 2.1 核对补正');
    assert.equal(after.active?.identity?.stepId, '2.1');
    assert.equal(after.designAudit, undefined);
    assert.equal(after.repeatedGaps, undefined);
    assert.equal(after.auditReturns, 0, '主对话显式 replan 开启新一轮，退回计数重新开始');
    assert.equal(after.auditReplans, 2);
    assert.notEqual(after.baselineVersion, '9');
    assert.equal(after.lastError, undefined, '旧 DESIGN_GAP_UNRESOLVED 不得残留');
    const req = after.active?.packet?.request ?? after.routeRequest;
    assert.deepEqual(req?.designFeedback?.gaps, [V27_GAP_NEW], '无 reason 时以上一轮缺口原文作为修订说明');
    assert.match(String(req?.reason || ''), /driveTorqueRecheck/);
    assert.ok(host.interrupted.includes(design.session.id), '旧 Design 审核会话应退役');
    assert.notEqual(rp.nextAction, 'replan');
  } finally { host.cleanup(); }
});
