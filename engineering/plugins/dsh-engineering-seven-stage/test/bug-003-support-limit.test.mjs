/**
 * bug-003-support-limit.test.mjs — BUG-003（状态机死锁）回归测试（2026-12-20）
 *
 * 现场：task 20261220_210451_DC4F219E。design 在 v1 对 dsh-cad-handoff 提交了一次合法的
 *   support（缺逐件几何依据，转总控），插件归档 referral（identity.baselineVersion="1"）并把
 *   baselineVersion 推到 2。v2 重排后同一张卡再次发给 design，design 仍无法 submit：
 *     · request  → EXPERT_NO_UNCONFIRMED_DECLARED_INPUT（输入已确认，属缺参语义，不在本测试范围）
 *     · submit   → CAD_SPEC_INVALID 等校验拒绝（属缺参语义，不在本测试范围）
 *     · support  → PROJECT_SUPPORT_LIMIT（旧代码只按 target 题目 id 判重，v1 的旧 referral 永久挡住 v2）
 *   唯一合法退路被旧版本的退回记录封死，active 永远停在 solving。
 *
 * 本测试只锁定状态机层面：
 *   A. v1 对某题的 support 被接受后，基线版本升到 v2；v2 再次对同一题 support 必须被接受
 *      （不再被 v1 的旧 referral 拒绝），且状态正常流转：closing → 归档 → 总控重排下一版本；
 *   B. 同一 baselineVersion 内对同一题的重复 support 仍被 PROJECT_SUPPORT_LIMIT 拒绝（限制保留）；
 *   C. 多次 support 后 referrals 保留每次的版本出处（v1、v2…），不丢历史；
 *   D. 之后的正常 submit 路径不受影响，流程能走到独立复核。
 *   E. 不改动缺参/几何证据校验：空 cadSpec 仍按原错误码拒绝（由 ChatGPT 另行处理语义）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-memory-guarded/lib/step-memory.js';

const dir = mkdtempSync(join(tmpdir(), 'dsh-bug003-support-limit-'));
try {
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const agents = new Map(), hooks = new Map(), spawned = [], steered = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂（演示用）。' }] }];
  function makeAgent(id, parentSession, header = {}) {
    const a = { session: { id, header: { id, parentSession, ...header }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
      status: 'running', followup: m => { a.status = 'running'; steered.push({ id, text: JSON.stringify(m) }); }, steer: () => {} };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  install({ agents, engineeringStepMemory: memory, subagents: {
    async startActivation(spec) {
      assert.equal(agents.get(spec.parent.session.id), spec.parent, 'parent 必须在线');
      const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', delegationDepth: 1, isSeeded: false });
      hooks.get('agent/created')({ agent: created });
      spawned.push({ id: spec.childId, label: spec.label, parent: spec.parent.session.id });
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt(req) {
      const live = agents.get(req.childSessionId);
      if (live) live.status = 'running';
      steered.push({ id: req.childSessionId, text: req.content.map(c => c.text).join('') });
      return { ok: true };
    },
    listDescendants: async () => [],
    lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);

  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const payload = (parameters, checks = []) => ({ parameters, recommendation: '按已确认基线形成结论', calculations: '核对记录', checks, basis: ['已确认基线'], unresolved: [] });
  const submit = (worker, parameters, checks) => call(worker, 'submit', payload(parameters, checks), state().active.identity);
  const turn = async a => {
    hooks.get('agent/turn-stopping')({ agent: a });
    await sleep(30);
    return call(root, 'status');
  };

  // 启动 → planner 处理 1.1 → 批准基线
  let st = await call(root, 'start', { requirementMessageId: 'raw' });
  assert.equal(st.ok, true, JSON.stringify(st).slice(0, 300));
  const plannerId = state().workers.planner;
  const planner = agents.get(plannerId);
  const baseline = { functions: ['演示机械臂运动'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示回零'], depth: 'full' };
  assert.equal((await submit(planner, baseline)).ok, true);
  // 测试环境不需要卡库：去掉 libraryVersion，批准后直接进 route/2.1
  const stripped = state(); delete stripped.libraryVersion; writeFileSync(statePath, JSON.stringify(stripped));
  planner.status = 'idle';
  hooks.get('agent/turn-stopping')({ agent: planner });
  await sleep(40);
  st = await call(root, 'status');
  assert.equal(st.question?.kind, 'startup');
  const record = (items, selected) => {
    const id = 'ans-' + rootMessages.length, callId = 'ask-' + id;
    rootMessages.push({ role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: callId, arguments: { questions: items } }] },
      { id, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId },
        content: [{ type: 'text', text: JSON.stringify({ answers: items.map((item, i) => {
          // 审批类题（批准/退回）点选；参数采集题（answers 为按 key 的映射）走宿主「自定义」栏填写实际数值。
          const byChoice = item.options && (typeof selected === 'string' || Array.isArray(selected));
          return byChoice
            ? {id:item.id,selected:[Array.isArray(selected)?selected[i]:selected]}
            : {id:item.id,selected:[],custom:selected[item.key]};
        }) }) }] });
    return id;
  };
  const approved = await call(root, 'capture', { messageId: record(st.question.items, '批准') });
  assert.equal(approved.active?.cardId, 'route', JSON.stringify(approved).slice(0, 300));

  // 现场最小复现：design 的 fit 题在 v1 退回一次，v2 同一题再次退回
  const fit = { id: 'fit', role: 'design', problem: '按已确认的安装宽度设计夹具', method: '对照安装空间做尺寸取舍',
    inputs: [], outputs: [{ key: 'width', unit: 'mm', min: 1, max: 400 }], dependencies: [],
    checks: [{ id: 'fit', criterion: '夹具尺寸覆盖安装包络' }] };
  const route = async () => {
    assert.equal((await submit(planner, { problems: [fit] })).phase, 'closing');
    st = await turn(planner);
  };
  await route();
  let s = state();
  assert.equal(s.baselineVersion, '1');
  assert.equal(s.active.identity.cardId, 'fit', 'v1 应先派 design 的 fit 题');
  assert.equal(s.active.worker, s.workers.design);
  const designId = s.workers.design;
  const design = agents.get(designId);

  // ── A. v1 第一次 support：合法接受，版本 1→2 ──────────────────────────────────
  const first = await call(design, 'support', { reason: '缺少已确认的安装基准，无法确定夹具宽度依据' }, s.active.identity);
  assert.equal(first.ok, true, 'v1 首次 support 应被接受: ' + JSON.stringify(first));
  assert.equal(first.phase, 'closing');
  s = state();
  assert.equal(s.baselineVersion, '2', 'support 退回应使基线版本递增');
  assert.equal(s.pendingClose?.identity?.baselineVersion, '1', '归档身份保留发起退回时的版本 v1');
  assert.equal(s.referrals?.length, 1);
  assert.equal(s.referrals[0].parameters.target, 'fit');
  assert.equal(s.referrals[0].identity.baselineVersion, '1');
  const closingSnapshot = JSON.stringify(s);

  // ── B. 同一版本内重复 support 仍应被拒绝（限制保留，不是把限制删掉）────────────
  const forged = JSON.parse(closingSnapshot);
  delete forged.pendingClose;
  forged.active = { identity: { taskId, cardId: 'fit', stepId: '2.2', baselineVersion: '1' }, role: 'design', worker: designId, packet: {}, dependencies: [] };
  forged.phase = 'solving';
  writeFileSync(statePath, JSON.stringify(forged));
  const dup = await call(design, 'support', { reason: '同一版本内再次退回' }, forged.active.identity);
  assert.equal(dup.ok, false, '同一 baselineVersion 内对同一题重复 support 必须仍被拒绝');
  assert.equal(dup.error, 'PROJECT_SUPPORT_LIMIT');
  assert.match(dup.hint || '', /v1/, 'hint 应说明是当前版本 v1 内已退回');
  writeFileSync(statePath, closingSnapshot); // 还原真实 closing 状态继续流程

  // ── A(续). v1 support 结算：closing → 总控在 v2 重排 → 同一张卡再次发给 design ──
  st = await turn(design);
  s = state();
  assert.equal(st.phase, 'solving');
  assert.equal(st.baselineVersion, '2');
  assert.equal(st.role, 'planner', 'support 归档后应由总控重新编排');
  assert.equal(st.active.stepId, '2.1');
  assert.equal(s.active.identity.baselineVersion, '2');
  assert.equal(s.routeRequest?.target, 'fit', '总控重排任务包应带上退回请求');
  assert.match(s.routeRequest?.reason || '', /安装基准/);
  await route();
  s = state();
  assert.equal(s.baselineVersion, '2');
  assert.equal(s.active.identity.cardId, 'fit', 'v2 重排后同一张卡再次派给 design');
  assert.equal(s.active.identity.baselineVersion, '2');
  assert.equal(s.active.worker, designId, '沿用同一 design worker');

  // ── A(核心). v2 对同一题再次 support：旧代码在此报 PROJECT_SUPPORT_LIMIT 并永久卡死 ──
  const second = await call(design, 'support', { reason: 'v2 仍缺少逐件几何依据，再次请求总控处理前置资料' }, s.active.identity);
  assert.equal(second.ok, true, 'v2 再次 support 必须被接受（不能沿用 v1 的旧限制）: ' + JSON.stringify(second));
  assert.equal(second.phase, 'closing');
  s = state();
  assert.equal(s.baselineVersion, '3', 'v2 的 support 使版本 2→3');
  assert.equal(s.referrals?.length, 2, '两次退回都应保留在 referrals');
  assert.deepEqual(s.referrals.map(r => r.identity.baselineVersion), ['1', '2'], 'referrals 应分别记录 v1、v2 出处');
  assert.equal(s.referrals[1].parameters.target, 'fit');
  assert.equal(s.pendingClose.identity.baselineVersion, '2');

  // ── C. v3 重排 → design 正常 submit → 进入 dsh-cad-handoff ─────────────────────
  st = await turn(design);
  assert.equal(st.role, 'planner');
  assert.equal(st.baselineVersion, '3');
  assert.match(state().routeRequest?.reason || '', /逐件几何依据/);
  await route();
  s = state();
  assert.equal(s.active.identity.cardId, 'fit');
  assert.equal(s.active.identity.baselineVersion, '3');
  const good = await submit(design, { width: { value: 250, unit: 'mm' } }, [{ id: 'fit', passed: true, evidence: '已核对安装宽度 250 mm 覆盖包络' }]);
  assert.equal(good.ok, true, 'v3 design 正常提交应成功: ' + JSON.stringify(good));
  assert.equal(good.phase, 'closing');
  st = await turn(design);
  s = state();
  assert.equal(st.phase,'blocked');
  assert.equal(st.question.stage,'cad');
  assert.equal(st.active,undefined);
  const answers={use:'模拟空运行',load:'0 N',space:'桌面安装 300 mm',acceptance:'末端误差 5 mm',
    cad_dimensions:'安装板宽 250 mm',cad_datum:'底面中心',cad_fit:'H7/g6',cad_material:'铝 6061',
    cad_source:'测试图纸 TEST-01 V1',cad_links:'L1 150 mm，L2 150 mm',cad_offsets:'同轴 0 mm',
    cad_limits:'零位 0°，限位 ±45°',cad_reach:'基座半径 300 mm'};
  assert.deepEqual(st.question.items.map(i=>i.key).sort(),Object.keys(answers).sort());
  st=await call(root,'capture',{messageId:record(st.question.items,answers)});
  assert.equal(st.active.cardId, 'dsh-cad-handoff', '补齐参数后应进入 CAD 交接题: ' + JSON.stringify(st).slice(0, 300));
  assert.equal(st.baselineVersion, '3');
  assert.equal(s.results.fit?.parameters?.width?.value, 250, '成功结果写入 results');

  // ── E. 缺参/几何校验规则保持不变（语义由 ChatGPT 另行处理，这里只确认没被本次改动波及）──
  const bad = await submit(design, { cadSpec: { value: { parts: [], placement: [] }, unit: '1' }, rooms: { value: [], unit: '1' } }, []);
  assert.equal(bad.ok, false, '缺几何依据的 cadSpec 仍应被原校验规则拒绝');
  assert.match(bad.error || '', /CAD_SPEC_INVALID/, '错误码与缺参校验规则保持原样');
  s = state();
  assert.equal(s.active.identity.cardId, 'dsh-cad-handoff', '被拒后仍停在本步（由缺参语义修复处理）');
  assert.equal(s.baselineVersion, '3', '普通校验拒绝不得改变 baselineVersion');

  console.log('BUG-003 support-limit state-machine deadlock regression passed');
} finally { rmSync(dir, { recursive: true, force: true }); }
