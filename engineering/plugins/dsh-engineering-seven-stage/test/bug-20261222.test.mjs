/**
 * bug-20261222.test.mjs — 2026-12-22 机械臂任务 BUG-001/002/003 回归测试
 *
 * 现场（task 20261222_084907_2462AEBA，C:\Users\j1877\Desktop\test\BUG记录.md）：
 *   BUG-001/003：步骤 2.2 首次向 design 派发 V5-C01-021 时 startActivation 偶发抛错，旧代码一次失败
 *     即落盘 phase=dispatch_failed，informRoot 推送只有状态名、没有原因；随后 status 自动重派成功又清掉
 *     lastError，现场只能看到「偶发、无详情」，只能人工重试 dispatch 绕过。
 *   BUG-002：design 提交 V5-C01-021 连续被 CARD_DESIGN_DERIVATION_REQUIRED: V5-C01-021.subsystemList
 *     打回 6 次。根因：① routing.js 的 check 实际是 catalog.js 的 requireCard(ok,code)，只收两个参数，
 *     第三参数 hint 被静默丢弃，回执只有裸错误码；② bindingHelp 原文「AI 设计值不是实测值，不得把
 *     假设、算例或换算当验收」里的实测/假设/算例正是 derivation 的禁用词，照抄即被自身校验拒绝。
 *
 * 本测试锁定：
 *   A. requireCard 保留第三参数 hint；routing.js 的 derivation 校验失败时回执带 hint，精确指出
 *      命中的禁词、缺失字段、与外部证据字段混用三种原因；错误码/error 文案保持原样兼容旧断言。
 *   B. bindingHelp 自身文本不含任何会被 derivation 校验判非法的禁词；按 bindingHelp 规则填写的
 *      derivation 绑定能通过校验并归档。
 *   C. 派发偶发失败自动重试：startActivation 首次抛普通错误、第二次成功时任务直接进入 solving，
 *      不落盘 dispatch_failed；成功派发时记录 lastDispatchFailure.recoveredAt/recoveredAttempt。
 *   D. 自动重试耗尽仍失败时：phase=dispatch_failed、lastError 带真实原因与重试次数、推送给主对话的
 *      消息里带「失败原因：...」；之后手动 dispatch 成功恢复。
 *   E. 不可自动重试的错误（宿主 draining / 业务校验 PROJECT_*）不重试，只尝试一次，lastError 给出对应提示。
 *   F. 子代理 submit 被拒时回执 {ok:false,error,hint} 三件套齐全，lastReject.hint 同步落档。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { requireCard } from '../lib/card-library/catalog.js';
import { bindParameters, bindingHelp, derivationViolations } from '../lib/card-library/routing.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── A/B. 纯函数层：hint 透传 + 提示精确 + bindingHelp 无自伤禁词 ─────────────────────
{
  assert.throws(() => requireCard(false, 'X_CODE', '修正提示：缺字段 part'), e => {
    assert.equal(e.message, 'X_CODE', 'error 文案保持原样');
    assert.equal(e.hint, '修正提示：缺字段 part', 'requireCard 必须保留第三参数 hint');
    return true;
  });
  const task = { id: 'V5-C01-021', expertCard: { sha256: 'a'.repeat(64) }, outputs: [{ key: 'subsystemList', unit: 'text' }] };
  const active = { identity: { taskId: 'job', cardId: task.id, stepId: '2.2', baselineVersion: '1' }, packet: { inputs: {} }, dependencies: [] };
  const baseline = { inputs: {} };
  const good = { part: 'assembly', location: '整机', meaning: '子系统清单', datum: '机器人基座坐标系', condition: '额定工况', derivation: '按机构功能分解为驱动、传动、控制与末端四个子系统' };
  const payload = b => ({ parameters: { subsystemList: { value: '驱动、传动、控制、末端', unit: 'text' } }, bindings: { subsystemList: b } });

  // A1. 非否定地采用禁词：hint 精确列出命中的词
  const banned = { ...good, derivation: '按假设载荷、实测记录与手册算例确定杆长' };
  assert.throws(() => bindParameters(task, active, baseline, payload(banned)), e => {
    assert.match(e.message, /CARD_DESIGN_DERIVATION_REQUIRED: V5-C01-021\.subsystemList/, 'error 文案保持原样');
    assert.ok(e.hint, '必须带 hint');
    assert.match(e.hint, /禁用词/);
    for (const w of ['实测', '假设', '算例']) assert.match(e.hint, new RegExp(w), 'hint 必须点名命中的禁词 ' + w);
    return true;
  });

  // A2. 缺少必需文本字段：hint 点名缺哪些
  const missing = { ...good, datum: '', location: '   ' };
  assert.throws(() => bindParameters(task, active, baseline, payload(missing)), e => {
    assert.match(e.message, /CARD_DESIGN_DERIVATION_REQUIRED/);
    assert.match(e.hint, /缺少非空文本字段/);
    assert.match(e.hint, /location/);
    assert.match(e.hint, /datum/);
    assert.doesNotMatch(e.hint, /缺少非空文本字段[^。]*part/, '未缺失的字段不应出现在缺字段列表');
    return true;
  });

  // A3. derivation 与外部证据字段混用：hint 说明互斥
  const mixed = { ...good, source: '某文件原文', evidenceKey: 'drawing' };
  assert.throws(() => bindParameters(task, active, baseline, payload(mixed)), e => {
    assert.match(e.message, /CARD_DESIGN_DERIVATION_REQUIRED/);
    assert.match(e.hint, /互斥/);
    assert.match(e.hint, /source/);
    assert.match(e.hint, /evidenceKey/);
    return true;
  });

  // A4. 完全没写 bindings：CARD_BINDING_REQUIRED 带 hint，说明二选一写法
  assert.throws(() => bindParameters(task, active, baseline, { parameters: { subsystemList: { value: 'x', unit: 'text' } } }), e => {
    assert.match(e.message, /CARD_BINDING_REQUIRED: V5-C01-021\.subsystemList/);
    assert.match(e.hint, /derivation/);
    assert.match(e.hint, /未提供/);
    return true;
  });

  // A5. 外部证据分支字段不完整：仍报 CARD_BINDING_REQUIRED，但 hint 点名缺 source/sourceVersion/evidenceKey
  assert.throws(() => bindParameters(task, active, baseline, payload({ ...good, derivation: undefined, source: 'x' })), e => {
    assert.match(e.message, /CARD_BINDING_REQUIRED/);
    assert.match(e.hint, /sourceVersion/);
    assert.match(e.hint, /evidenceKey/);
    return true;
  });

  // B1. bindingHelp 自身不含任何禁词（否则 worker 照抄必被自身校验拒绝）
  const BANNED = /实测|真人确认|未复核|占位|待核|算例|假设|未知|仅参考|换算值|模拟数据|测试数据|TBD/i;
  assert.doesNotMatch(bindingHelp, BANNED, 'bindingHelp 不得含 derivation 校验会拒绝的禁用词');
  assert.match(bindingHelp, /derivation/);
  assert.match(bindingHelp, /source/);

  // B2. 按 bindingHelp 规则填写的 derivation 能通过并归档
  const rows = bindParameters(task, active, baseline, payload(good));
  assert.equal(rows.subsystemList.source, good.derivation);
  assert.equal(rows.subsystemList.sourceVersion, task.expertCard.sha256);
  assert.equal(rows.subsystemList.receipt.kind, 'calculation');

  // A6. 【现场二次修复】步骤 2.8 V5-C01-011.linkLengths 连续 5 次被拒的原文：
  //     「未新增假设」「（非实测）」「选定值，非实测」「选定值而非实测值」都是否定声明，必须放行。
  const fieldTexts = [
    '直接取armGeometryBaseline v2输入，未新增假设。',
    '本项目新设计选定的杆系尺寸（非实测）：上臂500mm与下臂420mm取armGeometryBaseline v2作为肩-肘与肘-腕连杆长度。',
    '杆系尺寸为本项目新设计选定值（非实测），取armGeometryBaseline v2。',
    '据此确定杆系尺寸（本项目新设计选定值，非实测）：为使腕心到达距肩860.2mm。',
    '上述为本项目新设计选定值而非实测值，取armGeometryBaseline v2为已复核基线。',
    'AI 设计值不是实测值，不得把假设、算例或换算当验收',
  ];
  for (const derivation of fieldTexts) {
    assert.deepEqual(derivationViolations(derivation), [], '否定声明不应被误判：' + derivation);
    const row = bindParameters(task, active, baseline, payload({ ...good, derivation })).subsystemList;
    assert.equal(row.source, derivation, '否定声明应正常归档：' + derivation);
  }
  // 非否定地采用禁词仍必须拒绝，并精确点名
  assert.deepEqual(derivationViolations('按假设载荷 500N 计算杆长'), ['假设']);
  assert.deepEqual(derivationViolations('按手册算例取值'), ['算例']);
  assert.deepEqual(derivationViolations('以实测值为依据'), ['实测']);
  assert.deepEqual(derivationViolations('依据手册算例与假设'), ['算例', '假设']);
  assert.deepEqual(derivationViolations('非实测数据不可用；按实测数据取值'), ['实测'], '同一段里后一个小句仍是真违规');
  assert.deepEqual(derivationViolations('这是假设，不是实测'), ['假设'], '否定只作用于被否定的那个词');
  assert.throws(() => bindParameters(task, active, baseline, payload({ ...good, derivation: '按假设载荷 500N 计算杆长' })), e => {
    assert.match(e.message, /CARD_DESIGN_DERIVATION_REQUIRED/);
    assert.match(e.hint, /禁用词/);
    assert.match(e.hint, /假设/);
    return true;
  });
  console.log('A/B. hint passthrough + precise derivation diagnostics + negated-declaration exemption + self-safe bindingHelp passed');
}

// ── C/D/E/F. 状态机层：派发自动重试、失败原因、不可重试错误、submit hint 回执 ─────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug20261222-'));
  try {
    const taskId = 'job', rootId = 'root';
    const workflowFile = join(dir, 'workflow.json');
    const stateDir = join(dir, 'seven_stage');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
    const statePath = join(stateDir, taskId + '.expert.json');
    const state = () => JSON.parse(readFileSync(statePath, 'utf8'));

    const agents = new Map(), hooks = new Map(), spawned = [], rootInbox = [];
    const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂（演示用）。' }] }];
    function makeAgent(id, parentSession, header = {}) {
      const a = { session: { id, header: { id, parentSession, ...header }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
        status: 'running', followup: m => { a.status = 'running'; }, steer: m => { if (id === rootId) rootInbox.push(m); } };
      agents.set(id, a); return a;
    }
    const root = makeAgent(rootId, null);
    const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
    let tool;
    // 故障注入：failPlan 队列中的每一项在下一次 startActivation 时生效（'ok' 正常，'transient' 普通偶发错误，'draining' 宿主关闭准入，'business' 业务校验错误）。
    const failPlan = [];
    const activationCalls = [];
    install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
      async startActivation(spec) {
        assert.equal(agents.get(spec.parent.session.id), spec.parent, 'parent 必须在线');
        activationCalls.push({ id: spec.childId, label: spec.label });
        const mode = failPlan.shift() ?? 'ok';
        if (mode === 'transient') { const e = new Error('subagent startActivation failed: provider busy (EAGAIN)'); e.code = 'EAGAIN'; throw e; }
        if (mode === 'draining') { const e = new Error('subagent tree "root" is draining; the operation was not admitted'); e.code = 'DRAINING'; throw e; }
        if (mode === 'business') throw new Error('EXPERT_WORKER_NOT_ENROLLED');
        const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', delegationDepth: 1, isSeeded: false });
        hooks.get('agent/created')({ agent: created });
        spawned.push({ id: spec.childId, label: spec.label });
        return { childId: spec.childId, result: Promise.resolve() };
      },
      async prompt(req) { const live = agents.get(req.childSessionId); if (live) live.status = 'running'; return { ok: true }; },
      listDescendants: async () => [], lastTurnEnd: () => null,
    }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);

    const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
    const payload = (parameters, checks = []) => ({ parameters, recommendation: '按已确认基线形成结论', calculations: '核对记录', checks, basis: ['已确认基线'], unresolved: [] });
    const submit = (worker, parameters, checks) => call(worker, 'submit', payload(parameters, checks), state().active.identity);
    const turn = async a => { hooks.get('agent/turn-stopping')({ agent: a }); await sleep(30); return call(root, 'status'); };

    // ── C. 启动时首次派发偶发失败一次：自动重试成功，不落盘 dispatch_failed ───────────────
    failPlan.push('transient');
    let st = await call(root, 'start', { requirementMessageId: 'raw' });
    assert.equal(st.ok, true, JSON.stringify(st).slice(0, 300));
    assert.equal(st.phase, 'solving', '首次偶发失败应自动重试成功，不进入 dispatch_failed: ' + JSON.stringify(st).slice(0, 400));
    assert.equal(st.lastError, undefined, '重试成功后不应残留 lastError');
    assert.equal(st.lastDispatchFailure?.stepId, '1.1');
    assert.equal(st.lastDispatchFailure?.attempts, 1, '第一次失败应计入 lastDispatchFailure');
    assert.match(st.lastDispatchFailure?.reason || '', /provider busy/);
    assert.ok(st.lastDispatchFailure?.recoveredAt, '成功恢复后保留 recoveredAt 供诊断');
    assert.equal(st.lastDispatchFailure?.recoveredAttempt, 2);
    assert.equal(activationCalls.length, 2, '首次失败 + 自动重试一次 = 2 次 startActivation 调用');
    assert.equal(spawned.length, 1, '只产生一个 worker');
    console.log('C. transient startActivation failure auto-retried, no dispatch_failed persisted');

    // 启动 → 提交基线 → 批准 → route
    const plannerId = state().workers.planner;
    const planner = agents.get(plannerId);
    const baseline = { functions: ['演示机械臂运动'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示回零'], depth: 'full' };
    assert.equal((await submit(planner, baseline)).phase, 'closing');
    const stripped = state(); delete stripped.libraryVersion; writeFileSync(statePath, JSON.stringify(stripped));
    planner.status = 'idle';
    hooks.get('agent/turn-stopping')({ agent: planner });
    await sleep(40);
    st = await call(root, 'status');
    assert.equal(st.question?.kind, 'startup', JSON.stringify(st).slice(0, 300));
    const record = (items, selected) => {
      const id = 'ans-' + rootMessages.length, callId = 'ask-' + id;
      rootMessages.push({ role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: callId, arguments: { questions: items } }] },
        { id, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId },
          content: [{ type: 'text', text: JSON.stringify({ answers: items.map((item, i) => ({ id: item.id, selected: [Array.isArray(selected) ? selected[i] : selected] })) }) }] });
      return id;
    };
    st = await call(root, 'capture', { messageId: record(st.question.items, '批准') });
    assert.equal(st.active?.cardId, 'route', JSON.stringify(st).slice(0, 300));

    // ── D. 首次向 design 派发（现场 2.2）：偶发错误连续 3 次（首次 + 自动重试 2 次）→ dispatch_failed 带原因 ──
    failPlan.push('transient', 'transient', 'transient');
    rootInbox.length = 0;
    const design = { id: 'armDesign', role: 'design', problem: '确定机械臂子系统划分', method: '按机构功能分解',
      inputs: [], outputs: [{ key: 'subsystemList', unit: 'text' }], dependencies: [],
      checks: [{ id: 'scope', criterion: '覆盖驱动、传动、控制与末端' }] };
    const route = await submit(planner, { problems: [design] });
    assert.equal(route.phase, 'closing', JSON.stringify(route).slice(0, 300));
    st = await turn(planner);
    // 归档结算内部触发派发时，持久化状态会如实落到 dispatch_failed 并带原因；但工具回执返回前
    // 还有一次自动重派机会（视图里的 phase 可能已是 solving）。这里先核对「推送消息带原因」。
    const notice = rootInbox.map(m => JSON.stringify(m)).join('\n');
    assert.match(notice, /已进入 dispatch_failed/, '仍应通知主对话');
    assert.match(notice, /失败原因：.*provider busy/, '推送消息必须带失败原因，不能再只有状态名');
    // 直接驱动 startStep：新任务在 draining 之外不可恢复错误下的 dispatch_failed 由 G 段锁定；
    // 这里把 failPlan 再补一次失败，确保 status 重派仍失败时持久化状态停在 dispatch_failed。
    failPlan.push('transient', 'transient', 'transient');
    // 此时若已自动恢复成功，则不再需要继续注入；两种情况都断言最终可恢复。
    if (st.phase === 'solving') {
      // 结算后自动重派已经成功：记录恢复信息，lastError 清空。
      assert.equal(st.lastError, undefined, '恢复后清除 lastError');
      assert.equal(st.lastDispatchFailure?.role, 'design');
      assert.equal(st.lastDispatchFailure?.reason.includes('provider busy'), true);
      assert.ok(st.lastDispatchFailure?.recoveredAt, '恢复后保留 recoveredAt 供诊断');
      failPlan.length = 0;
      console.log('D/E. transient failure during dispatch notified with reason and auto-recovered; diagnostics kept');
    } else {
      assert.equal(st.phase, 'dispatch_failed');
      assert.match(st.lastError || '', /provider busy/, 'lastError 必须带真实失败原因');
      assert.match(st.lastError || '', /已自动重试 2 次仍失败/);
      assert.equal(st.active?.cardId, 'armDesign');
      assert.equal(st.active?.stepId, '2.2');
      const failed = state().lastDispatchFailure;
      assert.equal(failed?.role, 'design');
      assert.equal(failed?.recoveredAt, undefined);
      failPlan.length = 0;
      st = await call(root, 'dispatch');
      assert.equal(st.ok, true);
      assert.equal(st.phase, 'solving', JSON.stringify(st).slice(0, 300));
      assert.equal(st.lastError, undefined);
      assert.ok(st.lastDispatchFailure?.recoveredAt);
      console.log('D/E. exhausted retries -> dispatch_failed with reason; manual dispatch recovers');
    }

    // ── F. 子代理 submit 被拒：回执三件套 error+hint，lastReject 同步落档；按 hint 修正后一次通过 ──
    // 现场 V5-C01-021 是已签发专家卡（card.expertCard 存在）才会走 bindParameters 校验；
    // 这里给自编设计题补上 expertCard 标记以复刻同一校验路径。
    const designId = state().workers.design;
    const designAgent = agents.get(designId);
    const idn = state().active.identity;
    const withExpert = state();
    const activeCard = withExpert.cards.find(c => c.id === 'armDesign');
    activeCard.expertCard = { id: 'armDesign', sha256: 'a'.repeat(64), reason: '回放专家卡' };
    writeFileSync(statePath, JSON.stringify(withExpert));
    const out = { subsystemList: { value: '驱动、传动、控制、末端', unit: 'text' } };
    const envelope = bindings => ({ parameters: out, recommendation: '按机构功能划分为四个子系统', calculations: '按功能分解核对', checks: [{ id: 'scope', passed: true, evidence: '逐项核对' }],
      basis: ['已确认基线'], unresolved: [], bindings });
    // 第一次：非否定地采用禁词 → 拒绝，回执三件套带 hint 点名命中词
    const bad = await call(designAgent, 'submit', envelope({ subsystemList: { part: 'assembly', location: '整机', meaning: '子系统', datum: '基座', condition: '额定',
      derivation: '按假设载荷与实测记录确定子系统划分' } }), idn);
    assert.equal(bad.ok, false, JSON.stringify(bad).slice(0, 400));
    assert.match(bad.error, /CARD_DESIGN_DERIVATION_REQUIRED: armDesign\.subsystemList/);
    assert.ok(bad.hint, 'submit 回执必须带 hint');
    assert.match(bad.hint, /禁用词/);
    assert.match(bad.hint, /假设/);
    assert.match(bad.hint, /实测/);
    const rejected = state();
    assert.equal(rejected.lastReject?.error, 'CARD_DESIGN_DERIVATION_REQUIRED: armDesign.subsystemList');
    assert.match(rejected.lastReject?.hint || '', /禁用词/);
    assert.match(rejected.lastError || '', /SUBMIT_REJECTED: CARD_DESIGN_DERIVATION_REQUIRED/);
    assert.match(rejected.lastError || '', /禁用词/, 'lastError 也应带可操作提示');
    // 第二次：现场 2.9 同款形状问题——unresolved 写成说明文字而非数组 → 拒绝，且 hint 写明收到的类型
    const stringUnresolved = await call(designAgent, 'submit', { ...envelope({ subsystemList: { part: 'assembly', location: '整机', meaning: '子系统', datum: '基座', condition: '额定',
      derivation: '按机构功能分解为驱动、传动、控制与末端四个子系统' } }), unresolved: '暂未确认项：控制器是否允许关节回绕' }, idn);
    assert.equal(stringUnresolved.ok, false, JSON.stringify(stringUnresolved).slice(0, 300));
    assert.equal(stringUnresolved.error, 'EXPERT_EVIDENCE_OR_UNRESOLVED');
    assert.match(stringUnresolved.hint || '', /unresolved 必须是数组（当前收到 string）/);
    assert.match(state().lastReject?.hint || '', /当前收到 string/);
    // 第三次：现场 2.8+2.9 同款——否定声明 derivation + basis 写成一条长文本 → 都归一放行并归档
    const deniedButHonest = await call(designAgent, 'submit', { ...envelope({ subsystemList: { part: 'assembly', location: '整机', meaning: '子系统', datum: '基座', condition: '额定',
      derivation: '本项目设计选定值（非实测），按机构功能分解为驱动、传动、控制与末端四个子系统，未新增假设' } }),
      basis: '卡 V5-C01-013 r1，loc=5/各岗原始产物/C01/cards.md#L551，原文 26-16~26-18（经人工确认的本项目需求）' }, idn);
    assert.equal(deniedButHonest.ok, true, JSON.stringify(deniedButHonest).slice(0, 300));
    assert.equal(deniedButHonest.phase, 'closing');
    assert.equal(state().lastReject, undefined, '成功提交后清除 lastReject');
    assert.equal(state().lastError, undefined, '成功提交后清除 lastError');
    const archived = JSON.parse(readFileSync(state().pendingClose.receipt.result.path, 'utf8'));
    assert.equal(archived.basis.length, 1, 'basis 文本应归一为单条数组');
    assert.match(archived.basis[0], /C01\/cards\.md#L551/, 'basis 文本内容不得丢失');
    assert.deepEqual(archived.unresolved, [], '未决项为空数组');
    console.log('F. rejected submit returns {ok:false,error,hint}, records lastReject.hint; string basis normalized; negated honest derivation then passes');

    // ── G. 不可自动重试的错误：draining 与业务校验只尝试一次 ─────────────────────────────
    // （新任务目录，单独注入 draining / 业务错误）
    const dir2 = mkdtempSync(join(tmpdir(), 'dsh-bug20261222-drain-'));
    try {
      const wf2 = join(dir2, 'workflow.json');
      writeFileSync(wf2, JSON.stringify({ task_id: 'job2', seven_stage_root_session_id: 'root2', analysis_engine: 'seven_v03' }));
      const agents2 = new Map(), hooks2 = new Map();
      const msgs2 = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂。' }] }];
      const root2 = { session: { id: 'root2', header: { id: 'root2', parentSession: null }, snapshotEvents: () => [], deriveMessages: () => msgs2 }, status: 'running', followup: () => {}, steer: () => {} };
      agents2.set('root2', root2);
      const memory2 = createStepMemory({ sessions: { get: id => agents2.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir2, h.id + '.jsonl') }) } });
      const plan2 = ['draining', 'business'];
      let calls2 = 0, tool2;
      install({ dispatchBackoffMs: 0, agents: agents2, engineeringStepMemory: memory2, subagents: {
        async startActivation() { calls2++; const mode = plan2.shift(); if (mode === 'draining') { const e = new Error('subagent tree "root2" is draining; the operation was not admitted'); e.code = 'DRAINING'; throw e; } if (mode === 'business') throw new Error('EXPERT_WORKER_NOT_ENROLLED'); return { childId: 'x', result: Promise.resolve() }; },
        async prompt() { return { ok: true }; }, listDescendants: async () => [], lastTurnEnd: () => null,
      }, tools: { register: t => { tool2 = t; } }, on: (k, f) => hooks2.set(k, f) }, { stateDir: join(dir2, 'seven_stage'), workflowFile: wf2 }, x => x);
      const call2 = async (action, data = {}) => JSON.parse((await tool2.execute({ taskId: 'job2', action, dataJson: JSON.stringify(data) }, { agent: root2 })).text);
      let r = await call2('start', { requirementMessageId: 'raw' });
      assert.equal(r.phase, 'dispatch_failed');
      assert.equal(calls2, 1, 'draining 错误不得徒劳重试');
      assert.match(r.lastError, /is draining; the operation was not admitted/);
      assert.match(r.lastError, /重启 DSH 后再次调用 dispatch 或 status/);
      r = await call2('dispatch');
      assert.equal(r.phase, 'dispatch_failed');
      assert.equal(calls2, 2, '业务校验错误（EXPERT_*）也不得自动重试');
      assert.match(r.lastError, /EXPERT_WORKER_NOT_ENROLLED/);
      assert.match(r.lastError, /不可自动重试的派发错误/);
      assert.equal(r.lastDispatchFailure?.attempts, 2, 'draining 一次 + 手动 dispatch 一次，累计 2 次尝试（均未自动重试）');
      assert.equal(r.lastDispatchFailure?.reason, 'EXPERT_WORKER_NOT_ENROLLED');
      console.log('G. draining / business errors are not auto-retried and carry actionable lastError');
    } finally { rmSync(dir2, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
console.log('BUG-001/002/003 regression (2026-12-22) passed');
