/**
 * bug-20261228b-robot-arm.test.mjs — 机械臂任务 20261228_171302_DF3A139E BUG 记录（BUG-001~019）回归
 *
 * 覆盖：
 *   BUG-019 绑定 part 归一化：装配级复合标签（basePedestal/waistBearing(J1)、link1Arm,link2Arm）放行，
 *           单一未知零件/含未知零件标签仍拒绝；checkModel 同步按命中零件判断；Python expert_stage_gate 同口径。
 *   BUG-006/009/018 Design 顶层 recommendation 必填：错误带 missingPath/hint（含放错 parameters 的提示），派工说明前置。
 *   BUG-016/017 Math 必填顶层键（calculations/basis/unresolved=[]）前置；calculations 按原始精度/容差识别四舍五入结果。
 *   BUG-010/015 compileDrafts 失败细化到具体零件、op/plane/dimensions 具体哪条不合规。
 *   BUG-002 根会话 wait 被拒时明确指向宿主 wait_agent；status nextAction=wait 时带 waitWith/waitHint。
 *   BUG-001 workflow_gate.py status/gate-summary 与 mode2_flow.py seven-status 检测 stopped 回执统一报告 stopped。
 *   BUG-007 第 2 次内容性拒绝时回执前置“仅剩 1 次、下一次必须终稿”的终稿约束。
 *   BUG-013 closing 在途不再按固定 8 次计数提前超时，只按真实等待时长。
 *   BUG-014 controller.effectiveSessionId 只指向真正持有总控派工的会话；旧总控报错提示已被接替。
 *   BUG-011 ROUTE_DRAFT_STALE 回执带当前有效 draftId 与题数，提示沿用修补。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { bindingPartIds, bindingPartAllowed, checkModel, compileDrafts } from '../lib/cad-contract.js';
import { verifyResult } from '../lib/project-plan.js';

const here = import.meta.dirname;
const toolsDir = join(here, '..', '..', '..', 'tools');

function makeHost() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261228b-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage'); mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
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

const ids9 = ['basePedestal', 'waistBearing', 'link1Arm', 'link2Arm', 'wristHousing', 'toolFlange', 'endEffector', 'j2BearingHousing', 'j3HousingFlange'];

// ── BUG-019 绑定归一化 ───────────────────────────────────────────────────────────────
test('BUG-019 bindingPartIds/bindingPartAllowed：装配级复合标签命中真实零件，未知标签仍拒绝', () => {
  assert.equal(bindingPartIds('assembly', ids9), null);
  assert.deepEqual(bindingPartIds('basePedestal', ids9), ['basePedestal']);
  assert.deepEqual(bindingPartIds('basePedestal/waistBearing(J1)', ids9), ['basePedestal', 'waistBearing']);
  assert.deepEqual(bindingPartIds('link1Arm,link2Arm', ids9), ['link1Arm', 'link2Arm']);
  assert.deepEqual(bindingPartIds('basePedestal / waistBearing（J1）', ids9), ['basePedestal', 'waistBearing']);
  assert.deepEqual(bindingPartIds('link1Arm 和 link2Arm', ids9), ['link1Arm', 'link2Arm']);
  for (const bad of ['orphan', '', null, undefined, 'J1', 'basePedestal waistBearing', 'basePedestal,']) {
    assert.deepEqual(bindingPartIds(bad, ids9), [], '未知标签必须拒绝: ' + JSON.stringify(bad));
    assert.equal(bindingPartAllowed(bad, ids9), false, '单一未知标签必须拒绝: ' + JSON.stringify(bad));
  }
  assert.equal(bindingPartAllowed('basePedestal/waistBearing(J1)', ids9), true);
  assert.equal(bindingPartAllowed('assembly', ids9), true);
  // 复合标签：至少一段命中真实零件 id 即视为装配级归属标签（其余段视为未在本模型声明的部件）
  assert.equal(bindingPartAllowed('basePedestal/ghost', ids9), true);
  assert.equal(bindingPartAllowed('basePedestal/waistBearing(J1)', ['basePedestal', 'endEffector']), true, '未建模的 waistBearing 不阻断含真实零件 basePedestal 的复合标签');
  assert.equal(bindingPartAllowed('basePedestal/waistBearing(J1)', ['endEffector']), false, '复合标签一段真实零件都不含时仍拒绝');
});

test('BUG-019 checkModel：复合标签包含本零件即可用于其尺寸，与当前零件无关或未知仍拒绝', () => {
  const model = { parts: [
    { id: 'basePedestal', to: 'ground', datum: '底面中心', shape: 'box', dimensions: { length: 'V5-C01-014.gravityTorqueNM' } },
    { id: 'link1Arm', to: 'basePedestal', datum: '左端面', shape: 'box', dimensions: { width: 'V5-C01-015.armWallThicknessMM' } },
  ] };
  const spec = { parts: [
    { id: 'basePedestal', geometry: '底座', materialOrModel: 'Q235', dimensions: [{ name: 'length', value: 10, unit: 'mm', basis: 'V5-C01-014.gravityTorqueNM' }] },
    { id: 'link1Arm', geometry: '大臂', materialOrModel: 'Q235', dimensions: [{ name: 'width', value: 8, unit: 'mm', basis: 'V5-C01-015.armWallThicknessMM' }] },
  ], placement: [
    { part: 'basePedestal', to: 'ground', datum: '底面中心', position_mm: [0, 0, 0], rotation_deg: [0, 0, 0] },
    { part: 'link1Arm', to: 'basePedestal', datum: '左端面', position_mm: [0, 0, 10], rotation_deg: [0, 0, 0] },
  ] };
  const results = {
    'V5-C01-014': { boundParameters: { gravityTorqueNM: { part: 'basePedestal/waistBearing(J1)' } } },
    'V5-C01-015': { boundParameters: { armWallThicknessMM: { part: 'link1Arm,link2Arm' } } },
  };
  assert.doesNotThrow(() => checkModel(spec, model, results), '复合标签含本零件应放行');
  // 与当前零件无关的复合标签仍拒绝
  const wrong = structuredClone(results); wrong['V5-C01-014'].boundParameters.gravityTorqueNM.part = 'wristHousing/toolFlange';
  assert.throws(() => checkModel(spec, model, wrong), /不能用作/);
  // 单一未知标签仍拒绝
  const orphan = structuredClone(results); orphan['V5-C01-014'].boundParameters.gravityTorqueNM.part = 'orphan';
  assert.throws(() => checkModel(spec, model, orphan), /不能用作/);
});

test('BUG-019 Python expert_stage_gate._binding_part_ids 与 JS 同口径', () => {
  const r = spawnSync('python', ['-B', '-c', [
    'import sys; sys.path.insert(0, sys.argv[1]);',
    'from expert_stage_gate import _binding_part_ids as f;',
    'ids={"basePedestal","waistBearing","link1Arm","link2Arm"};',
    'assert f("assembly",ids) is None;',
    'assert f("basePedestal",ids)=={"basePedestal"};',
    'assert f("basePedestal/waistBearing(J1)",ids)=={"basePedestal","waistBearing"};',
    'assert f("link1Arm,link2Arm",ids)=={"link1Arm","link2Arm"};',
    'from expert_stage_gate import _binding_part_allowed as ok;',
    'assert f("orphan",ids)==set(); assert f("basePedestal/ghost",ids)==set(); assert f("",ids)==set();',
    'assert ok("basePedestal/waistBearing(J1)",ids) and ok("link1Arm,link2Arm",ids) and ok("assembly",ids);',
    'assert ok("basePedestal/ghost",ids) and not ok("orphan",ids) and not ok("J1",ids) and not ok("",ids);',
    'print("OK")'
  ].join(' '), toolsDir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /OK/);
});

// ── BUG-006/009/018 recommendation ───────────────────────────────────────────────────
test('BUG-006/009/018 verifyResult：design 缺顶层 recommendation 报错带 missingPath/hint；放错 parameters 时明确提示移到顶层', () => {
  const task = { role: 'design' };
  let err;
  try { verifyResult(task, {}, { parameters: { length: { value: 10, unit: 'mm' } } }); } catch (e) { err = e; }
  assert.ok(err, '缺 recommendation 必须拒绝');
  assert.equal(err.message, 'PROJECT_RECOMMENDATION_REQUIRED');
  assert.equal(err.missingPath, 'recommendation');
  assert.match(err.hint, /顶层 recommendation/);
  assert.match(err.hint, /当前顶层 recommendation 为 undefined/);
  let inParams;
  try { verifyResult(task, {}, { parameters: { recommendation: '推荐并直接深化唯一合规路线', length: { value: 10, unit: 'mm' } } }); } catch (e) { inParams = e; }
  assert.equal(inParams.message, 'PROJECT_RECOMMENDATION_REQUIRED');
  assert.match(inParams.hint, /放进了 parameters\.recommendation/);
  assert.doesNotThrow(() => verifyResult(task, {}, { recommendation: '推荐并直接深化唯一合规路线：采用三轴串联', parameters: {} }));
});

test('BUG-006/009/018 派工说明前置 recommendation 必填（design）与 Math 必填顶层键（BUG-016/017）', () => {
  const src = readFileSync(new URL('../lib/expert-cards.js', import.meta.url), 'utf8');
  assert.match(src, /顶层 recommendation 必填且为非空文本/);
  assert.match(src, /提交必填顶层键：parameters（仅 outputs 数值项/);
  assert.match(src, /四舍五入值不被识别为结果/);
  assert.match(src, /顶层必填：calculations（非空文本）、basis（非空文本或字符串数组）、unresolved 仅可交 \[\]/);
});

// ── BUG-016/017 Math 提交 ─────────────────────────────────────────────────────────────
test('BUG-016 Math 缺 basis 时错误带字段名与提示；BUG-017 calculations 四舍五入结果可识别、过度简写仍拒绝', async () => {
  const host = makeHost();
  try {
    const plannerId = 'planner-1', mathId = 'math-1';
    const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
    const identity = { taskId: 'job', cardId: 'dsh-math', stepId: '3.27', baselineVersion: '14' };
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '14', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true,
      phase: 'solving', cards: [{ id: 'massPropertyVerify', role: 'design', outputs: [{ key: 'verifiedLink2MassKg', unit: 'kg' }], dependencies: [], checks: [] }],
      workers: { planner: plannerId, math: mathId }, results: {}, history: [],
      workerSessions: { [plannerId]: { id: plannerId, parentSession: 'root', role: 'planner' }, [mathId]: { id: mathId, parentSession: plannerId, role: 'math' } },
      workerProviders: { [plannerId]: 'spawn', [mathId]: 'spawn' },
      baseline: { requirement: { id: 'raw', text: '机械臂' }, depth: 'full', inputs: {} },
      rounds: { identity, role: 'math', used: 0, limit: 3 },
      route: { parameters: { model: { parts: [{ id: 'link2Arm', dimensions: { mass: 'massPropertyVerify.verifiedLink2MassKg' } }] } }, receipt: { result: { sha256: 'r'.repeat(64) } } },
      active: { identity, role: 'math', worker: mathId, packet: { target: 'massPropertyVerify', outputs: [{ key: 'verifiedLink2MassKg', unit: 'kg' }], inputs: [], checks: [{ id: 'c1' }] }, dependencies: [], cardReads: {} },
      cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
    };
    const mathWorker = host.makeAgent(mathId, plannerId); mathWorker.session.header.origin = 'subagent';
    writeFileSync(host.statePath, JSON.stringify(s));
    host.hooks.get('agent/created')?.({ agent: planner });
    host.hooks.get('agent/created')?.({ agent: mathWorker });
    // 缺 basis → EXPERT_EVIDENCE_OR_UNRESOLVED，hint 点名 basis
    const noBasis = await host.call(mathWorker, 'submit', {
      parameters: { verifiedLink2MassKg: { value: 14.018805, unit: 'kg' } },
      calculations: 'verifiedLink2MassKg=8.782+5.237=14.019 kg', checks: [{ id: 'c1', passed: true, evidence: '复算' }], unresolved: [],
    }, identity);
    assert.equal(noBasis.error, 'EXPERT_EVIDENCE_OR_UNRESOLVED', JSON.stringify(noBasis).slice(0, 400));
    assert.deepEqual(noBasis.fields, ['basis']);
    assert.match(noBasis.hint, /basis/);
    // 带 basis，calculations 写四舍五入后的 14.019（原始精度 14.018805）→ 通过
    const okRounded = await host.call(mathWorker, 'submit', {
      parameters: { verifiedLink2MassKg: { value: 14.018805, unit: 'kg' } },
      calculations: 'verifiedLink2MassKg=8.782+5.237=14.019 kg，Izz=0.1771 kg·m²', basis: ['j2BearingHousingSpec v14 质量'], checks: [{ id: 'c1', passed: true, evidence: '复算' }], unresolved: [],
    }, identity);
    if (okRounded.error) assert.doesNotMatch(okRounded.error, /MATH_RESULT_REQUIRED/, '四舍五入后的结果应被识别: ' + JSON.stringify(okRounded).slice(0, 500));
    // 四舍五入/截断到 4 位有效数字的 14.02 / 14.0188 同样可识别；无关数字仍拒绝
    const host3 = makeHost();
    try {
      const planner3 = host3.makeAgent(plannerId, 'root'); planner3.session.header.origin = 'subagent';
      const math3 = host3.makeAgent(mathId, plannerId); math3.session.header.origin = 'subagent';
      writeFileSync(host3.statePath, JSON.stringify(s));
      host3.hooks.get('agent/created')?.({ agent: planner3 });
      host3.hooks.get('agent/created')?.({ agent: math3 });
      const rounded2 = await host3.call(math3, 'submit', {
        parameters: { verifiedLink2MassKg: { value: 14.018805, unit: 'kg' } },
        calculations: 'verifiedLink2MassKg=8.782+5.237=14.02 kg', basis: ['j2BearingHousingSpec v14 质量'], checks: [{ id: 'c1', passed: true, evidence: '复算' }], unresolved: [],
      }, identity);
      if (rounded2.error) assert.doesNotMatch(rounded2.error, /MATH_RESULT_REQUIRED/, '14.02 应被识别: ' + JSON.stringify(rounded2).slice(0, 300));
      const host4 = makeHost();
      try {
        const planner4 = host4.makeAgent(plannerId, 'root'); planner4.session.header.origin = 'subagent';
        const math4 = host4.makeAgent(mathId, plannerId); math4.session.header.origin = 'subagent';
        writeFileSync(host4.statePath, JSON.stringify(s));
        host4.hooks.get('agent/created')?.({ agent: planner4 });
        host4.hooks.get('agent/created')?.({ agent: math4 });
        const unrelated = await host4.call(math4, 'submit', {
          parameters: { verifiedLink2MassKg: { value: 14.018805, unit: 'kg' } },
          calculations: 'verifiedLink2MassKg 见附录，另列质量 9.8 kg 与 0.1771 kg·m²', basis: ['j2BearingHousingSpec v14 质量'], checks: [{ id: 'c1', passed: true, evidence: '复算' }], unresolved: [],
        }, identity);
        assert.match(unrelated.error || '', /MATH_RESULT_REQUIRED: verifiedLink2MassKg/, '无关数字不得冒充结果: ' + JSON.stringify(unrelated).slice(0, 300));
      } finally { host4.cleanup(); }
    } finally { host3.cleanup(); }
    // 过度简写 14.0（仅 3 位有效数字但相对偏差 >0.05%）→ 拒绝
    const s2 = host.state();
    if (s2.pendingClose || s2.phase === 'closing') { // 第一次成功会进入 closing；另造一个干净 host 验证拒绝分支
      const host2 = makeHost();
      try {
        const planner2 = host2.makeAgent(plannerId, 'root'); planner2.session.header.origin = 'subagent';
        const math2 = host2.makeAgent(mathId, plannerId); math2.session.header.origin = 'subagent';
        writeFileSync(host2.statePath, JSON.stringify(s));
        host2.hooks.get('agent/created')?.({ agent: planner2 });
        host2.hooks.get('agent/created')?.({ agent: math2 });
        const tooCoarse = await host2.call(math2, 'submit', {
          parameters: { verifiedLink2MassKg: { value: 14.018805, unit: 'kg' } },
          calculations: 'verifiedLink2MassKg=8.782+5.237=14.0 kg', basis: ['j2BearingHousingSpec v14 质量'], checks: [{ id: 'c1', passed: true, evidence: '复算' }], unresolved: [],
        }, identity);
        assert.match(tooCoarse.error || '', /MATH_RESULT_REQUIRED: verifiedLink2MassKg/, '过度简写 14.0 仍应拒绝: ' + JSON.stringify(tooCoarse).slice(0, 300));
      } finally { host2.cleanup(); }
    }
  } finally { host.cleanup(); }
});

// ── BUG-010/015 compileDrafts 细化报错 ───────────────────────────────────────────────
test('BUG-010/015 compileDrafts：报错细化到具体零件、op/plane/dimensions 具体哪条不合规', () => {
  const parts = [
    { id: 'toolFlange', shape: 'tube', dimensions: [{ name: 'outerDiameter', mm: 80 }, { name: 'innerDiameter', mm: 40 }, { name: 'length', mm: 16 }] },
    { id: 'endEffector', shape: 'custom', dimensions: [{ name: 'boltCircleDiameter', mm: 62 }, { name: 'overallLength', mm: 120 }, { name: 'width', mm: 80 }] },
  ];
  const ok = compileDrafts(parts, [
    { part: 'toolFlange', op: 'tube', dimensions: ['outerDiameter', 'innerDiameter', 'length'], plane: 'Front Plane', note: '管件初版' },
    { part: 'endEffector', op: 'manual', dimensions: [], plane: 'Front Plane', note: '夹爪异形件，手工建模' },
  ]);
  assert.equal(ok.length, 2);
  // op 错误
  let e1; try { compileDrafts(parts, [{ part: 'toolFlange', op: 'eval', dimensions: ['outerDiameter', 'innerDiameter', 'length'], plane: 'Front Plane', note: '管件初版' }, { part: 'endEffector', op: 'manual', dimensions: [], plane: 'Front Plane', note: '夹爪初版' }]); } catch (e) { e1 = e; }
  assert.match(e1.message, /^DRAFT_SCRIPT_INVALID: toolFlange/);
  assert.match(e1.hint, /op="eval"/);
  assert.match(e1.hint, /tube/);
  // dimensions 顺序/名称错误
  let e2; try { compileDrafts(parts, [{ part: 'toolFlange', op: 'tube', dimensions: ['innerDiameter', 'outerDiameter', 'length'], plane: 'Front Plane', note: '管件初版' }, { part: 'endEffector', op: 'manual', dimensions: [], plane: 'Front Plane', note: '夹爪初版' }]); } catch (e) { e2 = e; }
  assert.match(e2.message, /^DRAFT_SCRIPT_INVALID: toolFlange/);
  assert.match(e2.hint, /尺寸顺序应为 \[外径, 内径, 深度\]/);
  assert.match(e2.hint, /第 1 项是内径 "innerDiameter"=40mm、第 2 项是外径 "outerDiameter"=80mm/);
  assert.match(e2.hint, /外径在前、内径在后/);
  // 未知尺寸名
  let e2b; try { compileDrafts(parts, [{ part: 'toolFlange', op: 'tube', dimensions: ['outerDiameter', 'innerDiameter', 'thickness'], plane: 'Front Plane', note: '管件初版' }, { part: 'endEffector', op: 'manual', dimensions: [], plane: 'Front Plane', note: '夹爪初版' }]); } catch (e) { e2b = e; }
  assert.match(e2b.hint, /第 3 项 "thickness" 不是该零件的可用尺寸名/);
  assert.match(e2b.hint, /outerDiameter=80mm/);
  // 数量错误
  let e3; try { compileDrafts(parts, [{ part: 'toolFlange', op: 'tube', dimensions: ['outerDiameter', 'length'], plane: 'Front Plane', note: '管件初版' }, { part: 'endEffector', op: 'manual', dimensions: [], plane: 'Front Plane', note: '夹爪初版' }]); } catch (e) { e3 = e; }
  assert.match(e3.hint, /需要 3 个尺寸名/);
  // plane 错误
  let e4; try { compileDrafts(parts, [{ part: 'toolFlange', op: 'tube', dimensions: ['outerDiameter', 'innerDiameter', 'length'], plane: 'XY', note: '管件初版' }, { part: 'endEffector', op: 'manual', dimensions: [], plane: 'Front Plane', note: '夹爪初版' }]); } catch (e) { e4 = e; }
  assert.match(e4.hint, /plane="XY" 不合格/);
  // 内径 ≥ 外径
  let e5; try { compileDrafts([{ id: 'ring', shape: 'tube', dimensions: [{ name: 'outerDiameter', mm: 40 }, { name: 'innerDiameter', mm: 50 }, { name: 'length', mm: 10 }] }], [{ part: 'ring', op: 'tube', dimensions: ['outerDiameter', 'innerDiameter', 'length'], plane: 'Front Plane', note: '套环初版' }]); } catch (e) { e5 = e; }
  assert.match(e5.hint, /外径必须大于内径/);
  // 缺条目
  let e6; try { compileDrafts(parts, [{ part: 'toolFlange', op: 'tube', dimensions: ['outerDiameter', 'innerDiameter', 'length'], plane: 'Front Plane', note: '管件初版' }]); } catch (e) { e6 = e; }
  assert.equal(e6.message, 'DRAFT_PARTS_REQUIRED');
});

// ── BUG-002 wait ─────────────────────────────────────────────────────────────────────
test('BUG-002 根会话 action="wait" 被拒时 hint 指向宿主 wait_agent；nextAction=wait 时 status 带 waitWith/waitHint', async () => {
  const host = makeHost();
  try {
    const plannerId = 'planner-1';
    const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
    const identity = { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' };
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, nestedWorkers: true,
      phase: 'solving', cards: [], workers: { planner: plannerId }, results: {}, history: [],
      baseline: { requirement: { id: 'raw', text: '机械臂' }, depth: 'full', inputs: {} },
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
      active: { identity, role: 'planner', worker: plannerId, packet: {}, dependencies: [] },
      rounds: { identity, role: 'planner', used: 0, limit: 3 },
      workerSessions: { [plannerId]: { id: plannerId, parentSession: 'root', role: 'planner' } },
      workerProviders: { [plannerId]: 'spawn' },
      cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
    };
    writeFileSync(host.statePath, JSON.stringify(s));
    host.hooks.get('agent/created')?.({ agent: planner });
    const wait = await host.call(host.root, 'wait');
    assert.equal(wait.ok, false);
    assert.equal(wait.error, 'EXPERT_ROOT_ACTION_DENIED');
    assert.match(wait.hint, /wait_agent/);
    assert.match(wait.hint, /没有 wait 动作/);
    const st = await host.call(host.root, 'status');
    if (st.nextAction === 'wait') {
      assert.equal(st.waitWith, 'wait_agent');
      assert.match(st.waitHint, /wait_agent\(timeout_ms=30000\)/);
    }
    // 未知动作也给出可用动作提示
    const bogus = await host.call(host.root, 'sleep');
    assert.equal(bogus.error, 'EXPERT_ROOT_ACTION_DENIED');
    assert.match(bogus.hint, /wait_agent/);
  } finally { host.cleanup(); }
});

// ── BUG-001 Python 状态口径 ───────────────────────────────────────────────────────────
test('BUG-001 workflow_gate status 与 mode2_flow seven-status 检测到 stopped 回执统一报告 stopped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-stopped-'));
  try {
    const taskId = '20261228_170035_E90F04B1', root = 'session-root';
    const wf = { task_id: taskId, step: 'context_asked', task: '机械臂', task_mode: '2', analysis_engine: 'seven_v03',
      seven_stage_root_session_id: root, session_started_ts: 1798449183.0, analysis_entry: 'direct', work_dir: dir };
    writeFileSync(join(dir, 'workflow_state.json'), JSON.stringify(wf));
    writeFileSync(join(dir, taskId + '.expert.json'), JSON.stringify({ taskId, root, phase: 'solving', baselineVersion: '2',
      cards: [{ id: 'a' }], results: {}, active: { identity: { cardId: 'route', stepId: '2.1', baselineVersion: '2' } } }));
    writeFileSync(join(dir, taskId + '.stopped.json'), JSON.stringify({ taskId, root, at: Date.now(), reason: 'user', workers: [] }));
    const env = { ...process.env, DSH_SEVEN_STAGE_STATE_DIR: dir, DSH_STATE_DIR: dir };
    const gate = spawnSync('python', ['-B', join(toolsDir, 'workflow_gate.py'), 'status'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(gate.status, 0, gate.stderr);
    const gs = JSON.parse(gate.stdout);
    assert.equal(gs.step, 'stopped', 'status 必须报告 stopped: ' + gate.stdout.slice(0, 300));
    assert.equal(gs.stopped, true);
    assert.equal(gs.stoppedByUser, true);
    assert.equal(gs.next_action, 'stop');
    assert.equal(gs.can_resume_automatically, false);
    assert.equal(gs.previous_step, 'context_asked');
    // 去掉停止回执后恢复原口径
    rmSync(join(dir, taskId + '.stopped.json'));
    const gate2 = spawnSync('python', ['-B', join(toolsDir, 'workflow_gate.py'), 'status'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(JSON.parse(gate2.stdout).step, 'context_asked');
    // seven-status 的 question_report 同口径
    const r = spawnSync('python', ['-B', '-c', [
      'import sys, json; sys.path.insert(0, sys.argv[1]);',
      'import mode2_flow as m; m._state_dir=lambda: sys.argv[2];',
      'out=m.question_report(sys.argv[2]); print(json.dumps(out, ensure_ascii=False))'
    ].join(' '), toolsDir, dir], { env, encoding: 'utf8' });
    // 先写回停止回执再测
    writeFileSync(join(dir, taskId + '.stopped.json'), JSON.stringify({ taskId, root, at: Date.now(), reason: 'user', workers: [] }));
    const r2 = spawnSync('python', ['-B', '-c', [
      'import sys, json; sys.path.insert(0, sys.argv[1]);',
      'import mode2_flow as m; m._state_dir=lambda: sys.argv[2];',
      'out=m.question_report(sys.argv[2]); print(json.dumps(out, ensure_ascii=False))'
    ].join(' '), toolsDir, dir], { env, encoding: 'utf8' });
    assert.equal(r2.status, 0, r2.stderr || r2.stdout);
    const q = JSON.parse(r2.stdout);
    assert.equal(q.phase, 'stopped', 'seven-status 必须报告 stopped: ' + r2.stdout.slice(0, 400));
    assert.equal(q.stopped, true);
    assert.equal(q.stoppedByUser, true);
    assert.equal(q.nextAction, 'stop');
    assert.equal(q.canResumeAutomatically, false);
    assert.match(q.note, /禁止自动续跑/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── BUG-007 终稿前置提示（源码级验证 + 状态机行为） ─────────────────────────────────────
test('BUG-007 第 2 次内容性拒绝回执前置 finalSubmissionWarning（仅剩 1 次、下一次必须终稿）', () => {
  const src = readFileSync(new URL('../lib/expert-cards.js', import.meta.url), 'utf8');
  assert.match(src, /const contentCharged=charged&&Number\(s\.rounds\?\.used\)===2&&!usage\.refunded&&!formatFree;/);
  assert.match(src, /rej\.finalSubmissionWarning=finalNotice;/);
  assert.match(src, /【仅剩最后 1 次提交机会】下一次提交必须是完整终稿/);
  assert.match(src, /attempted\.role==='design'\?'，以及顶层 recommendation/);
});

// ── BUG-013 closing 超时只按真实等待时长 ─────────────────────────────────────────────
test('BUG-013 closing 在途不再按固定 8 次计数提前超时（只按 waited 时长）', () => {
  const src = readFileSync(new URL('../lib/expert-cards.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /waited>=CLOSE_INFLIGHT_TIMEOUT_MS \|\| wait\.count>=8/);
  assert.match(src, /const timedOut=CLOSE_INFLIGHT_TIMEOUT_MS>0 && waited>=CLOSE_INFLIGHT_TIMEOUT_MS;/);
  assert.doesNotMatch(src, /inFlightWait\?\.count<8/);
  assert.match(src, /_waitedSince<CLOSE_INFLIGHT_TIMEOUT_MS/);
});

// ── BUG-014 controller 视图与旧总控提示 ──────────────────────────────────────────────
test('BUG-014 status.controller：总控在线时 effectiveSessionId=planner、consistent=true；下级岗位活跃时不再误报总控失控', async () => {
  const host = makeHost();
  try {
    const plannerId = 'planner-1', designId = 'design-1';
    const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
    const design = host.makeAgent(designId, plannerId); design.session.header.origin = 'subagent';
    const identity = { taskId: 'job', cardId: 'V5-C01-015', stepId: '3.22', baselineVersion: '12' };
    const s = {
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
      baselineVersion: '12', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, nestedWorkers: true,
      phase: 'solving', cards: [], workers: { planner: plannerId, design: designId }, results: {}, history: [],
      baseline: { requirement: { id: 'raw', text: '机械臂' }, depth: 'full', inputs: {} },
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
      active: { identity, role: 'design', worker: designId, packet: {}, dependencies: [] },
      rounds: { identity, role: 'design', used: 0, limit: 3 },
      workerSessions: { [plannerId]: { id: plannerId, parentSession: 'root', role: 'planner' }, [designId]: { id: designId, parentSession: plannerId, role: 'design' } },
      workerProviders: { [plannerId]: 'spawn', [designId]: 'spawn' },
      controllerTransfers: [{ from: 'old-planner', to: plannerId, root: 'root', taskId: 'job', reason: 'TURN_FAILURE:INVALID_REQUEST', at: 1, kept: {}, archived: {} }],
      cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
    };
    writeFileSync(host.statePath, JSON.stringify(s));
    host.hooks.get('agent/created')?.({ agent: planner });
    host.hooks.get('agent/created')?.({ agent: design });
    const st = await host.call(host.root, 'status');
    assert.equal(st.controller.sessionId, plannerId);
    assert.equal(st.controller.effectiveSessionId, plannerId, '下级岗位活跃时 effectiveSessionId 仍必须是总控');
    assert.equal(st.controller.consistent, true);
    assert.equal(st.controller.assigned, false, '当前 active 是 design，不是总控派工');
    assert.equal(st.controller.activeRole, 'design');
    assert.deepEqual(st.controller.retiredSessions, ['old-planner']);
    // 被接替的旧总控提交应被拒，并提示已被接替
    const old = host.makeAgent('old-planner', 'root'); old.session.header.origin = 'subagent';
    const late = await host.call(old, 'submit', { parameters: {}, calculations: 'x', basis: ['x'], unresolved: [] }, identity);
    assert.equal(late.error, 'EXPERT_STEP_IDENTITY_MISMATCH');
    assert.match(late.hint, /已被 .* 接替/);
    assert.match(late.hint, /不要再次提交/);
  } finally { host.cleanup(); }
});

// ── BUG-011 ROUTE_DRAFT_STALE 回执带当前 draftId ─────────────────────────────────────
test('BUG-011 ROUTE_DRAFT_STALE：当前存在有效草稿时回执携带 draftId 与题数并提示沿用修补', () => {
  const src = readFileSync(new URL('../lib/expert-cards.js', import.meta.url), 'utf8');
  assert.match(src, /if\(!err\.draftId&&draft&&draft\.id\)err\.draftId=draft\.id;/);
  assert.match(src, /err\.currentDraftProblems=draft\?\.data\?\.parameters\?\.problems\?\.length\?\?0;/);
  assert.match(src, /当前有效 draftId=/);
  assert.match(src, /不要重写整份方案或新增题目/);
});
