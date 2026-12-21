/**
 * bug-008-parameter-choices.test.mjs — BUG-008（参数采集题变回填空题）回归测试（2026-12-21）
 *
 * 现场：task 20261221_113838_F9990C1E。codex 把 INPUT_FIELDS / cadFields 的必填参数追问接入主流程后，
 *   inputQuestion() 生成的题面 items 只有 question 文字、没有 options，主对话只能把
 *   「用途与工件 / 工作载荷 / 尺寸与安装 / 验收要求」等题当填空题弹给真人（真人取消了作答）。
 *
 * 用户要求：参数题必须是选择题，每题最多 4 个选项。
 *
 * 本测试锁定：
 *   A. 开工基线参数题（use/load/space/acceptance）：每个 item 都有 options，2–4 个（≤4），
 *      选项格式 {label,description}，文案非空不重复；题面/题号保持原样；instruction 不再要求“不加选项”。
 *   B. 每个候选项都能被 inputIssue() 接受（真人点选后不会被判无效重复追问）；也可在「自定义」栏
 *      填写实际数值/单位/依据并正常回填（选项只是快捷候选）。
 *   C. CAD 交接参数题（cad_dimensions/cad_datum/cad_fit/cad_material/cad_source 及机械臂的
 *      cad_reach/cad_links/cad_offsets/cad_limits）同样每题 2–4 个选项，且全部能过 inputIssue()。
 *   D. 设计岗补料题（cad_supplement_N）也有 2–4 个选项。
 *   E. 参数题的作答校验：点选一个候选项有效；自填实际值有效；改写题面/选项/题号、同时点选又自填、
 *      点选不在候选里的值仍被拒（EXPERT_ANSWER_INCOMPLETE）；普通 request 选择题维持原严格规则。
 *   F. 升级前已落盘的旧填空题题面（无 options）：status 后自动补齐为选择题并保留 waitingForData，
 *      题号/题面不变；之后按选择题正常 capture。
 *   G. 参数仍是必填且要有据：自填“待补/无”等无效内容仍登记为缺口（inputIssue 行为不变）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-memory-guarded/lib/step-memory.js';
import { INPUT_FIELDS, cadFields, inputIssue, parameterOptions, inputQuestion } from '../lib/cad-contract.js';

// ── A/B. 题面结构：每个参数题都带 2–4 个选项，且每个选项都能通过 inputIssue ──────────────
{
  const armState = { baseline: { requirement: { text: '帮我建造一个机械臂' }, inputs: { use: { value: '机械臂' } },
    frozen: { functions: ['机械臂'] } } };
  const genericState = { baseline: { requirement: { text: '民用输送机齿轮轴毂' }, inputs: {} } };
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug008-choices-'));
  try {
    const taskId = 'job', rootId = 'root';
    const workflowFile = join(dir, 'workflow.json');
    const stateDir = join(dir, 'seven_stage');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03', param_depth: 'full' }));
    const statePath = join(stateDir, taskId + '.expert.json');
    const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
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
        const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', delegationDepth: 1, isSeeded: false });
        hooks.get('agent/created')({ agent: created });
        spawned.push({ id: spec.childId, label: spec.label });
        return { childId: spec.childId, result: Promise.resolve() };
      },
      async prompt(req) { const live = agents.get(req.childSessionId); if (live) live.status = 'running'; steered.push({ id: req.childSessionId, text: req.content.map(c => c.text).join('') }); return { ok: true }; },
      listDescendants: async () => [], lastTurnEnd: () => null,
    }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
    const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);

    // 宿主 ask_user_question 的真实回执形状：{id,selected:[label]} 或 {id,selected:[],custom:'...'}
    const hostReply = (items, mode) => {
      const id = 'ans-' + rootMessages.length, callId = 'ask-' + id;
      const questions = items.map(q => ({ ...q, options: q.options ? q.options.map(o => ({ label: o.label, description: o.description })) : undefined }));
      rootMessages.push({ role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: callId, arguments: { questions } }] },
        { id, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId },
          content: [{ type: 'text', text: JSON.stringify({ answers: mode(items) }) }] });
      return id;
    };
    const expectChoices = (items, label) => {
      assert.ok(items.length > 0, label + ': 应有题目');
      for (const item of items) {
        assert.ok(Array.isArray(item.options), `${label}: 参数题 ${item.key} 必须带 options（不能是填空题）`);
        assert.ok(item.options.length >= 2 && item.options.length <= 4, `${label}: ${item.key} 选项数必须为 2–4，实际 ${item.options.length}`);
        const labels = item.options.map(o => o.label);
        assert.ok(item.options.every(o => typeof o.label === 'string' && o.label.trim() && typeof o.description === 'string'), `${label}: ${item.key} 选项须为 {label,description}`);
        assert.equal(new Set(labels).size, labels.length, `${label}: ${item.key} 选项不得重复`);
      }
    };

    // ── A. start → 开工参数题 ────────────────────────────────────────────────
    let st = await call(root, 'start', { requirementMessageId: 'raw' });
    assert.equal(st.phase, 'blocked');
    assert.deepEqual(st.question.items.map(q => q.key), ['use', 'load', 'space', 'acceptance']);
    expectChoices(st.question.items, '开工参数题');
    assert.match(st.question.instruction, /options/, 'instruction 应明确要求带 options 原样转述');
    assert.doesNotMatch(st.question.instruction, /不加预设数值或选项|不加选项/, '不得再要求主对话不加选项');

    // ── B. 开工四题：每个候选项都能被 inputIssue 接受（点选候选项 = 有效答案）──────────
    for (const f of INPUT_FIELDS) {
      const item = st.question.items.find(q => q.key === f[0]);
      assert.ok(item && Array.isArray(item.options) && item.options.length >= 2, `${f[0]} 应有候选项`);
      for (const label of item.options.map(o => o.label)) {
        const issue = inputIssue(f, { value: label, source: { messageId: 'm', questionId: 'q' } });
        assert.equal(issue, undefined, `候选项「${label}」必须能通过 inputIssue（${f[0]}），否则真人点选后会被判无效：${issue}`);
      }
    }
    // ── C. CAD 交接参数题（通用 + 机械臂专有）：同样每题 2–4 个选项，且全部能过 inputIssue ──
    const cadArmFields = cadFields(armState);
    assert.deepEqual(cadArmFields.map(f => f[0]), ['cad_dimensions', 'cad_datum', 'cad_fit', 'cad_material', 'cad_source',
      'cad_reach', 'cad_links', 'cad_offsets', 'cad_limits'], '机械臂 CAD 参数题清单保持原样');
    assert.deepEqual(cadFields(genericState).map(f => f[0]), ['cad_dimensions', 'cad_datum', 'cad_fit', 'cad_material', 'cad_source']);
    for (const f of cadArmFields) {
    const q = inputQuestion({ ...armState, cards: [], active: undefined }, [f], 'cad');
      expectChoices(q.items, 'CAD 参数题');
      for (const label of q.items[0].options.map(o => o.label)) {
        const issue = inputIssue(f, { value: label, source: { messageId: 'm', questionId: 'q' } });
        assert.equal(issue, undefined, `CAD 候选项「${label}」必须能通过 inputIssue（${f[0]}）：${issue}`);
      }
    }
    // ── D. 设计岗补料题（cad_supplement_N，无固定单位校验）：同样 2–4 个选项 ──────────
    const supp = inputQuestion({ ...armState, cards: [], active: undefined }, [['cad_supplement_1', '补充建模资料', '请补充具体参数、单位或可核对的依据。']], 'cad');
    expectChoices(supp.items, '补充建模资料题');
    assert.ok(parameterOptions('cad_supplement_1').length >= 2 && parameterOptions('cad_supplement_1').length <= 4);
    for (const label of supp.items[0].options.map(o => o.label)) {
      assert.equal(inputIssue(['cad_supplement_1', '补充建模资料', ''], { value: label, source: { messageId: 'm', questionId: 'q' } }), undefined, '补料题选项应有效：' + label);
    }

    // ── E. 作答校验：点选候选项有效；自填实际值有效；篡改/混合/越界被拒 ─────────────
    const items = st.question.items;
    // E1. 篡改题面 → 拒绝
    const tampered = items.map(q => ({ ...q, question: '改写' }));
    let r = await call(root, 'capture', { messageId: hostReply(tampered, () => items.map(q => ({ id: q.id, selected: [q.options[0].label] }))) });
    assert.equal(r.ok, false); assert.match(r.error, /EXPERT_ANSWER_INCOMPLETE/);
    // E2. 篡改选项标签 → 拒绝
    const swapped = items.map(q => ({ ...q, options: [...q.options].reverse() }));
    r = await call(root, 'capture', { messageId: hostReply(swapped, () => items.map(q => ({ id: q.id, selected: [q.options[0].label] }))) });
    assert.equal(r.ok, false); assert.match(r.error, /EXPERT_ANSWER_INCOMPLETE/);
    // E3. 同时点选 + 自填 → 拒绝
    r = await call(root, 'capture', { messageId: hostReply(items, () => items.map(q => ({ id: q.id, selected: [q.options[0].label], custom: '随便' }))) });
    assert.equal(r.ok, false); assert.match(r.error, /EXPERT_ANSWER_INCOMPLETE/);
    // E4. 点选不在候选里的值 → 拒绝
    r = await call(root, 'capture', { messageId: hostReply(items, () => items.map(q => ({ id: q.id, selected: ['不在候选里的值'] }))) });
    assert.equal(r.ok, false); assert.match(r.error, /EXPERT_ANSWER_INCOMPLETE/);
    // E5. 点选候选项 → 有效：use 点选，load 走自定义栏填实际值
    const pickedUse = items.find(q => q.key === 'use').options[0].label;
    r = await call(root, 'capture', { messageId: hostReply(items, () => items.map(q => q.key === 'use'
      ? { id: q.id, selected: [pickedUse] } : { id: q.id, selected: [], custom: q.key === 'load' ? '12 N（含末端工具）' : q.key === 'space' ? '桌面固定安装，工作范围 450 mm' : '重复定位误差 ≤ 0.5 mm' })) });
    assert.equal(r.ok, true, '点选候选项或自填实际值都应有效: ' + JSON.stringify(r).slice(0, 300));
    assert.equal(state().baseline.inputs.use.value, pickedUse, '点选的候选项应写入 baseline.inputs');
    assert.equal(state().baseline.inputs.load.value, '12 N（含末端工具）', '自定义栏实际值应写入 baseline.inputs');
    assert.equal(state().baseline.inputs.space.value, '桌面固定安装，工作范围 450 mm');
    assert.equal(state().baseline.inputs.acceptance.value, '重复定位误差 ≤ 0.5 mm');
    assert.equal(spawned.length, 1, '四项参数齐备后应进入基线 1.1，派给总控');

    // E6. 普通 request 选择题（非 designIntake）维持原严格规则：不能自填、不能改写选项。
    //      直接用 worker 视角走一遍 request：planner 在 1.1 用 request 提一个带选项的条件题。
    const plannerId = state().workers.planner, planner = agents.get(plannerId);
    let s = state();
    const req = await call(planner, 'request', { group: 'functions', fields: [{ key: 'purpose', unit: 'text', question: '用途？', options: ['定位', '夹紧'] }] }, s.active.identity);
    assert.equal(req.phase, 'blocked');
    st = await call(root, 'status');
    const qItem = st.question.items[0];
    assert.equal(st.question.designIntake, undefined, 'request 题不是 designIntake');
    assert.ok(Array.isArray(qItem.options) && qItem.options.length === 2);
    // 自填 → 拒绝（原规则）
    r = await call(root, 'capture', { messageId: hostReply(st.question.items, () => [{ id: qItem.id, selected: [], custom: '随便写' }]) });
    assert.equal(r.ok, false); assert.match(r.error, /EXPERT_ANSWER_INCOMPLETE/);
    // 点选 → 有效
    r = await call(root, 'capture', { messageId: hostReply(st.question.items, () => [{ id: qItem.id, selected: ['定位'] }]) });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.equal(state().baseline.inputs.purpose.value, '定位');

    // ── G. 参数仍必填且有据：自填无效内容仍登记为缺口，重问题面保持选择题并保留 waitingForData ──
    // 构造一个“开工参数题待回答”的状态（与 start 后、尚未作答时同形）。
    const fresh = { ...state(), baselineVersion: '1', phase: 'blocked', results: {}, cards: [], history: [],
      baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂（演示用）。' }, depth: 'full', inputs: {} },
      parameterFields: INPUT_FIELDS.map(f => [...f]), parameterGaps: undefined };
    delete fresh.active; delete fresh.pendingClose; delete fresh.pendingSupply; delete fresh.startupApproval; delete fresh.libraryVersion;
    fresh.question = inputQuestion(fresh, fresh.parameterFields, 'baseline');
    writeFileSync(statePath, JSON.stringify(fresh));
    const gapItems = fresh.question.items;
    expectChoices(gapItems, '缺口登记前');
    // 全部走自定义栏：use 填有效值，其余三项填无效内容（“待补”/占位）→ 应登记为缺口并保留 waitingForData
    r = await call(root, 'capture', { messageId: hostReply(gapItems, () => gapItems.map(q => ({ id: q.id, selected: [], custom: q.key === 'use' ? '搬运工件' : q.key === 'load' ? '待补' : '随便写点占位' }))) });
    assert.equal(r.ok, true, '缺口登记应保留题面');
    assert.equal(r.question.waitingForData, true, '无效内容应登记为缺口并保留 waitingForData');
    assert.deepEqual(r.question.items.map(q => q.key), ['load', 'space', 'acceptance'], '只重问仍有缺口的题');
    expectChoices(r.question.items, '缺口重问题');
    assert.equal(state().baseline.inputs.use.value, '搬运工件', '有效的自填值仍正常回填');

    // ── F. 旧版落盘填空题（无 options）升级后自动补齐为选择题，题号/题面不变 ─────────────
    const oldQ = JSON.parse(JSON.stringify(state().question));
    for (const item of oldQ.items) delete item.options;
    oldQ.instruction = '主对话将 items 原样交给 ask_user_question，不加预设数值或选项。仅用宿主答复消息 ID 调用 capture。缺资料可填待补。';
    const patched = state(); patched.question = oldQ;
    writeFileSync(statePath, JSON.stringify(patched));
    const stOld = await call(root, 'status');
    expectChoices(stOld.question.items, '旧填空题升级');
    assert.match(stOld.question.instruction, /options/);
    assert.deepEqual(stOld.question.items.map(q => q.id), patched.question.items.map(q => q.id), '升级补齐选项不得改变题号');
    assert.deepEqual(stOld.question.items.map(q => q.question), patched.question.items.map(q => q.question), '升级补齐选项不得改变题面文字');
    assert.equal(stOld.question.waitingForData, true, '升级补齐后保留 waitingForData 语义');
    // 升级后的旧题面可直接按选择题作答（这里用自定义栏补上实际值）
    const upgraded = stOld.question.items;
    r = await call(root, 'capture', { messageId: hostReply(upgraded, () => upgraded.map(q => ({ id: q.id, selected: [], custom: q.key === 'load' ? '8 N' : q.key === 'space' ? '台面安装，工作范围 300 mm' : '重复定位误差 ≤ 1 mm' }))) });
    assert.equal(r.ok, true, '升级后的题面应可正常作答: ' + JSON.stringify(r).slice(0, 300));
    assert.equal(state().baseline.inputs.load.value, '8 N');

    console.log('BUG-008 parameter choices (2-4 options, choice/custom answers, legacy upgrade) passed');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
