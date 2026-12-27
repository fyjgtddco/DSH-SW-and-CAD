/**
 * bug-20261224-deadlocks.test.mjs — 2026-12-24 日志调查后的四类死锁/缺陷回归测试
 *
 * 背景（task 20261224_083351_20641E31 的日志复盘）：
 *   1. 上游 TRANSPORT / HTTP 400 INVALID_REQUEST 等回合级失败不在 RETIRABLE_TURN_ERRORS 里，
 *      插件只会唤醒同一个坏会话到 abandonRetries=3，然后写 WORKER_TURN_ABORTED 并 return，
 *      active 仍在 → 主对话 dispatch/status 永远静默返回，状态卡死在 solving（BUG-004/BUG-005 真死锁）。
 *   2. 错误码提取只读 error.failure.code / error.code；宿主报 STEP_CONTEXT_UNAVAILABLE 时 code 是 UNKNOWN，
 *      漏过按错误码白名单的判定（OBS-006）。
 *   3. 异常回合（agent/error）结束时宿主不发 agent/turn-stopping，插件不会自动处理坏 worker（BUG-005）。
 *   4. DSH 异常停机/重启后，步骤记忆 agent.json 残留 inFlight:true，冷恢复第一回合即零输出报
 *      STEP_CONTEXT_UNAVAILABLE（OBS-006）。
 *   5. Math support 触发的 route 重排无条件 delete s.designAudit，每次补算都重跑整轮 Design 审核，
 *      baselineVersion 被推到 17（OBS-007b）。
 *   6. 根会话没有官方入口退役被上游 400 永久污染的 worker（BUG-005 无法解锁）。
 *   7. view(s) 不透出真实回合失败码与最近一次自动恢复诊断（观测性缺陷）。
 *   8. sw-monitor.js readConfig 不剥 UTF-8 BOM，PS 5.1 写的 sw_monitor.json 被 Node 当成不存在（BUG-003）。
 *
 * 全部使用临时目录 + 模拟宿主，不接触真实 DSH / SolidWorks / 监控器。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { resolveCardPackageDir } from '../lib/card-library/card-package.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cardPackageAvailable = !!resolveCardPackageDir();

// ── 公共临时宿主（与 bug-20261223.test.mjs 同构的精简版） ───────────────────────────
function makeHost() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261224-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage');
  // 默认不启用 fourRoles（与 bug-20261223.test.mjs 同构的最小宿主）；OBS-007b 用例在 start 前单独写入
  // param_depth 以启用四角色分工（dsh-design-audit 步骤只在 fourRoles=true 时出现）。
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const agents = new Map(), hooks = new Map(), spawned = [], steered = [], resumed = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂。' }] }];
  function makeAgent(id, parentSession, header = {}) {
    const events = [];
    const a = { session: { id, header: { id, parentSession, ...header }, snapshotEvents: () => events, deriveMessages: () => id === rootId ? rootMessages : [] },
      events, status: 'running', followup: m => { a.status = 'running'; steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }); }, steer: () => {} };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
    async startActivation(spec) {
      const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', delegationDepth: 1, isSeeded: false });
      hooks.get('agent/created')?.({ agent: created });
      spawned.push({ id: spec.childId, label: spec.label, parent: spec.parent.session.id });
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt(req) {
      const id = req.childSessionId;
      if (!agents.has(id)) { const restored = makeAgent(id, 'root', { origin: 'subagent', isSeeded: false }); resumed.push(id); hooks.get('agent/created')?.({ agent: restored }); }
      agents.get(id).status = 'running';
      steered.push({ id, text: req.content.map(c => c.text).join('') });
    },
    listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const payload = parameters => ({ parameters, recommendation: '按确认条件形成结论', calculations: '核对记录', checks: [], basis: ['已确认基线'], unresolved: [] });
  const choose = async (labels) => {
    const items = state().question.items; const list = Array.isArray(labels) ? labels : [labels];
    const id = 'ans-' + rootMessages.length, callId = 'ask-' + id;
    rootMessages.push({ role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: callId, arguments: { questions: items } }] },
      { id, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text: JSON.stringify({ answers: items.map((item, index) => ({ id: item.id, selected: [list[index]] })) }) }] });
    return call(root, 'capture', { messageId: id });
  };
  const toRoute = async () => {
    await call(root, 'start', { requirementMessageId: 'raw' });
    const plannerId = state().workers.planner; const planner = agents.get(plannerId);
    // 四角色模式下 startBaseline 先由插件出范围选择题（question.kind='input'）：逐题选第一项直到出现 startup。
    let st = await call(root, 'status');
    let guard = 0;
    while (st.question && st.question.kind !== 'startup' && guard++ < 12) {
      const items = st.question.items;
      const ans = items.map(it => {
        const o = it.options?.[0];
        return typeof o === 'string' ? o : (o?.label ?? o?.value ?? '空载轨迹演示');
      });
      st = await choose(ans);
      if (!st.ok) throw new Error('capture 失败: ' + JSON.stringify(st).slice(0, 300));
    }
    // 范围采集完成后插件派 planner 求解 2.1 基线（capture 内部已派任务包）：提交基线。
    if (!st.question && st.phase === 'solving' && st.active) {
      const baseline = { functions: ['演示空载轨迹'], boundaries: ['仅桌面平面内移动'], operatingConditions: ['常温室内'], acceptance: ['轨迹可复现'], depth: '详细设计' };
      // 四角色模式下 capture 内部会重新派 planner（worker id 可能变化），这里取当前在线的 planner 实例提交。
      const activePlanner = agents.get(state().active.worker) ?? planner;
      const submit = await call(activePlanner, 'submit', payload(baseline), state().active.identity);
      if (!submit.ok) throw new Error('基线提交失败: ' + JSON.stringify(submit).slice(0, 400));
      const stripped = state(); delete stripped.libraryVersion; writeFileSync(statePath, JSON.stringify(stripped));
      hooks.get('agent/turn-stopping')?.({ agent: planner });
      await sleep(30);
      st = await call(root, 'status');
    }
    if (st.question?.kind !== 'startup') throw new Error('未到 startup 题: ' + JSON.stringify(st).slice(0, 400));
    const approved = await choose('批准');
    return { plannerId, planner, approved };
  };
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, taskId, stateDir, statePath, state, agents, hooks, spawned, steered, resumed, root, memory, call, payload, choose, toRoute, makeAgent, cleanup: cleanup && (() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} }) };
}

// ── 1. 上游失败码（TRANSPORT / INVALID_REQUEST / TIMEOUT）计为可退役 ─────────────────────
test('BUG-004/005 上游 TRANSPORT 回合失败：自动退役坏 worker 并改派干净新 worker（即使已无 turn-stopping）', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const badId = host.state().workers.planner;
    const bad = host.agents.get(badId);
    // 宿主：回合以 TRANSPORT 异常结束（agent/error，置 idle，不发 turn-stopping）
    bad.status = 'idle';
    host.hooks.get('agent/error')?.({ agent: bad, error: { message: 'workbuddy: sse transport error: terminated', code: 'TRANSPORT', failure: { code: 'TRANSPORT' } } });
    host.hooks.get('agent/status')?.({ agent: bad, status: 'idle' });
    await sleep(80);
    const s = host.state();
    assert.notEqual(s.workers.planner, badId, 'TRANSPORT 回合失败应退役坏 worker 并改派全新干净 worker（无 turn-stopping 也能自动处理）');
    assert.ok(host.spawned.some(x => x.id === s.workers.planner), '新 worker 经 startActivation 派出');
    assert.equal(s.lastRecovery?.reason, 'TURN_FAILURE:TRANSPORT', '记录最近一次自动恢复原因');
    assert.equal(s.phase, 'solving');
    assert.equal(s.active.worker, s.workers.planner);
    assert.equal(s.abandonRetries, undefined, '不消耗普通中断的唤醒额度');
    assert.ok(host.memory.isActive(host.agents.get(s.workers.planner), s.active.identity), '新 worker 的步骤记忆已激活当前 identity');
  } finally { host.cleanup(); }
});

test('BUG-005 上游 HTTP 400 INVALID_REQUEST 回合失败：同样自动退役改派，不被计为不可退役', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const badId = host.state().workers.planner;
    const bad = host.agents.get(badId);
    bad.status = 'idle';
    host.hooks.get('agent/error')?.({ agent: bad, error: { message: '会话历史里的工具调用记录不完整（工具结果找不到对应的调用），本轮请求被上游拒绝。请新建会话后重试', code: 'INVALID_REQUEST', failure: { code: 'INVALID_REQUEST' } } });
    host.hooks.get('agent/status')?.({ agent: bad, status: 'idle' });
    await sleep(80);
    const s = host.state();
    assert.notEqual(s.workers.planner, badId, 'INVALID_REQUEST 应退役并改派干净新会话');
    assert.equal(s.lastRecovery?.reason, 'TURN_FAILURE:INVALID_REQUEST');
    assert.equal(s.phase, 'solving');
  } finally { host.cleanup(); }
});

// ── 2. OBS-006：错误码为 UNKNOWN 但消息是 STEP_CONTEXT_UNAVAILABLE 也要识别为可退役 ────────
test('OBS-006 回合错误 code=UNKNOWN、message=STEP_CONTEXT_UNAVAILABLE：按错误文本识别并退役改派', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const badId = host.state().workers.planner;
    const bad = host.agents.get(badId);
    bad.status = 'idle';
    host.hooks.get('agent/error')?.({ agent: bad, error: { message: 'STEP_CONTEXT_UNAVAILABLE', code: 'UNKNOWN' } });
    host.hooks.get('agent/status')?.({ agent: bad, status: 'idle' });
    await sleep(80);
    const s = host.state();
    assert.notEqual(s.workers.planner, badId, 'STEP_CONTEXT_UNAVAILABLE 应被识别为可退役码，而不是只看到 UNKNOWN 漏过');
    assert.equal(s.lastRecovery?.reason, 'TURN_FAILURE:STEP_CONTEXT_UNAVAILABLE');
  } finally { host.cleanup(); }
});

// ── 3. 达到唤醒上限不再永久锁死：自动换新干净 worker；status 透出诊断 ────────────────────
test('BUG-004 唤醒次数达上限后自动退役改派干净 worker（不再写 WORKER_TURN_ABORTED 永久卡死），status 透出诊断', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const badId = host.state().workers.planner;
    const bad = host.agents.get(badId);
    // 连续普通 idle 中断（无回合失败码）：前 3 次沿用同一 worker 唤醒
    for (let i = 1; i <= 3; i++) {
      bad.status = 'idle';
      host.hooks.get('agent/status')?.({ agent: bad, status: 'idle' });
      await host.call(host.root, 'status');
      assert.equal(host.state().abandonRetries, i, '普通中断唤醒累计第 ' + i + ' 次');
    }
    assert.equal(host.state().workers.planner, badId, '前 3 次不换人');
    // 第 4 次 idle：达到 MAX_ABANDON_RETRIES → 自动退役重派
    bad.status = 'idle';
    host.hooks.get('agent/status')?.({ agent: bad, status: 'idle' });
    const notice = await host.call(host.root, 'status');
    await sleep(20);
    const s = host.state();
    assert.notEqual(s.workers.planner, badId, '达到唤醒上限应自动退役改派全新干净 worker');
    assert.equal(s.lastRecovery?.reason, 'WORKER_TURN_ABORTED');
    assert.equal(s.lastRecovery?.attempts, 3);
    assert.equal(notice.lastRecovery?.reason, 'WORKER_TURN_ABORTED', 'view(s) 透出最近一次自动恢复诊断');
    assert.doesNotMatch(notice.lastError || '', /WORKER_TURN_ABORTED/, '自动换人后不把 WORKER_TURN_ABORTED 常驻为阻断性 lastError');
    assert.equal(notice.phase, 'solving', '不再卡在 solving 空转不可恢复');
    assert.equal(s.abandonRetries, undefined);
    // 新 worker 可以正常提交
    const ok = await host.call(host.agents.get(s.workers.planner), 'submit', host.payload({ functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' }), s.active.identity);
    assert.equal(ok.ok, true, '新 worker 应能正常提交: ' + JSON.stringify(ok).slice(0, 200));
  } finally { host.cleanup(); }
});

// ── 4. OBS-006：冷恢复时步骤记忆残留 inFlight:true 被复位，不再第一回合即死 ─────────────────
test('OBS-006 冷恢复遇到磁盘步骤记忆残留 inFlight:true：复位后可正常投影与提交（不再 STEP_CONTEXT_UNAVAILABLE）', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const wid = host.state().workers.planner;
    const identity = host.state().active.identity;
    // 模拟 14:12 DSH 关闭打断模型流：inFlight:true 残留在磁盘步骤记忆里（finally 未执行）。
    // 直接向磁盘 journal 写入 inFlight:true 来模拟「stream() 已写 inFlight:true 但进程被杀、finally 未执行」。
    const live = host.agents.get(wid);
    const { openJournal } = await import('../../dsh-engineering-context-isolation/lib/journal.js');
    const journal = openJournal(host.dir, wid);
    const st = journal.state();
    assert.ok(st.stepMemory, '步骤记忆已存在');
    journal.save({ ...st, stepMemory: { ...st.stepMemory, inFlight: true } });
    // 验证「修复前」状态：project 会抛 STEP_CONTEXT_UNAVAILABLE
    assert.throws(() => host.memory.project({ sessionId: wid, messages: [], tools: [] }), /STEP_CONTEXT_UNAVAILABLE/);
    // 宿主冷恢复（重启后原 worker 不在 agents 注册表）：prompt 冷恢复同一 childId → agent/created 钩子清理残留。
    host.agents.delete(wid);
    live.status = 'idle';
    host.hooks.get('agent/status')?.({ agent: live, status: 'idle' });
    const st1 = await host.call(host.root, 'status');
    assert.equal(st1.ok, true, JSON.stringify(st1).slice(0, 200));
    assert.equal(st1.lastError, undefined, '冷恢复不应报错: ' + JSON.stringify(st1).slice(0, 300));
    const restored = host.agents.get(wid);
    assert.ok(restored, '宿主冷恢复同一 worker（不因残留 inFlight 盲目换人）');
    const after = journal.state().stepMemory;
    assert.equal(after.inFlight, false, '残留 inFlight:true 已被复位为 false');
    assert.equal(after.phase, 'active');
    // 复位后 worker 可以正常投影（不再 STEP_CONTEXT_UNAVAILABLE）并提交。
    const projected = host.memory.project({ sessionId: wid, messages: [{ role: 'user', content: [{ type: 'text', text: 'ignored' }] }], tools: [] });
    assert.ok(projected?.options?.messages?.length > 0, '投影可正常构建');
    const submitted = await host.call(restored, 'submit', host.payload({ functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' }), identity);
    assert.equal(submitted.ok, true, '复位后 worker 应可正常提交: ' + JSON.stringify(submitted).slice(0, 200));
    assert.equal(submitted.phase, 'closing');
  } finally { host.cleanup(); }
});

test('step-memory 单元：isInFlight / clearStaleInflight 只清 active 步骤的残留 inFlight，不碰其他记录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-inflight-unit-'));
  try {
    const session = { id: 'w1', header: { id: 'w1' }, snapshotEvents: () => [] };
    const ctx = { sessions: { get: id => id === 'w1' ? session : undefined }, sessionPersistence: { locate: () => ({ path: join(dir, 'w1.jsonl') }) } };
    const api = createStepMemory(ctx);
    const key = { taskId: 't', cardId: 'route', stepId: '2.1', baselineVersion: '1' };
    const agent = { session };
    assert.equal(api.isInFlight(agent, key), false);
    assert.equal(api.clearStaleInflight('w1'), false, '未激活时无残留可清');
    api.enroll(agent);
    api.activate(agent, { ...key, base: 'base', packet: 'packet', dependencies: [] });
    assert.equal(api.isInFlight(agent, key), false, '新激活步骤 inFlight=false');
    // 改写磁盘 journal 模拟「stream() 已写 inFlight:true 但进程被杀、finally 未执行」的残留态。
    const { openJournal } = await import('../../dsh-engineering-context-isolation/lib/journal.js');
    const journal = openJournal(dir, 'w1');
    journal.save({ ...journal.state(), stepMemory: { ...journal.state().stepMemory, inFlight: true } });
    assert.equal(api.isInFlight(agent, key), true, '残留 inFlight 应被探测到');
    assert.equal(api.clearStaleInflight('w1'), true, '应能清理残留');
    assert.equal(api.isInFlight(agent, key), false);
    assert.equal(journal.state().stepMemory.phase, 'active', '清理不改 phase');
    assert.equal(journal.state().stepMemory.inFlight, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── 5. BUG-005 解锁入口：根会话 retry_step 官方换人 ───────────────────────────────────────
test('BUG-005 根会话 retry_step：退役被上游污染的总控，保留 identity/packet/已确认输入并改派干净新会话', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const badId = host.state().workers.planner;
    const bad = host.agents.get(badId);
    const before = host.state().active;
    // 污染：模拟坏会话的失败码/唤醒计数残留
    bad.status = 'idle';
    const s0 = host.state(); s0.abandonRetries = 3; s0.lastReject = { error: 'X', count: 3 }; writeFileSync(host.statePath, JSON.stringify(s0));
    // 仅根会话可调用；子代理调用被拒
    const denied = await host.call(bad, 'retry_step', {}, {});
    assert.equal(denied.ok, false);
    assert.match(denied.error || denied.hint || '', /EXPERT_STEP_IDENTITY_MISMATCH|retry_step|ROOT_ACTION|EXPERT_STEP_ACTION/, '子代理路径不能拿到 retry_step（会被身份校验或根权限拒绝）');
    const r = await host.call(host.root, 'retry_step');
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    const s = host.state();
    assert.notEqual(s.workers.planner, badId, 'retry_step 必须改派全新干净 worker');
    assert.equal(s.active.worker, s.workers.planner);
    assert.equal(s.active.identity.stepId, before.identity.stepId, 'identity 不变');
    assert.equal(s.active.identity.cardId, before.identity.cardId);
    assert.equal(s.active.identity.baselineVersion, before.identity.baselineVersion);
    assert.deepEqual(s.active.packet, before.packet, 'packet 原样保留');
    assert.deepEqual(s.active.dependencies, before.dependencies, '依赖/已确认输入原样保留');
    assert.equal(s.abandonRetries, undefined, '重置唤醒计数');
    assert.equal(s.lastError, undefined, '清除 lastError');
    assert.ok(host.agents.get(s.workers.planner), '新会话在线');
    assert.ok(host.memory.isActive(host.agents.get(s.workers.planner), s.active.identity), '新会话步骤记忆已激活');
  } finally { host.cleanup(); }
});

// ── 6. OBS-007b：Math support 触发的 route 重排保留已通过的 Design 审核 ────────────────────
test('OBS-007b Math support 触发 route 重排：保留已 pass 的 Design 审核与已选卡，不重跑 Design、不再递增版本',
  { skip: !cardPackageAvailable && '源码树未下载专家卡包，跳过依赖 scopePlan 的回放' }, async () => {
  const host = makeHost();
  try {
    // 启用四角色分工：wf.param_depth 存在 → fourRoles=true（route 后有 dsh-design-audit 审核步骤）。
    writeFileSync(join(host.dir, 'workflow.json'), JSON.stringify({ task_id: 'job', seven_stage_root_session_id: 'root', analysis_engine: 'seven_v03', param_depth: 'full' }));
    const { planner, plannerId } = await host.toRoute();
    // 本用例走「纯自编题路线」，不依赖真实专家卡包：手工给一个最小 cardPlan，selected 里放一张
    // layer=按需设计 的自编题 id（与下面的 armDesign 对应）→ Design 审核 mustSearch=false，无需检索标准；
    // bindPlan 允许 selected 中的 id 是本次 problems 的自编题。
    const seeded = host.state();
    seeded.cardPlan = { expanded: false, selected: [{ id: 'armDesign', title: '自编构型设计题', layer: '按需设计', sha256: 'x' }], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] };
    writeFileSync(host.statePath, JSON.stringify(seeded));
    const identity = host.state().active.identity;
    // 四角色模式下 capture 内部重新派了 planner：取当前在线的 planner 实例（不是 capture 前的旧引用）。
    const plannerNow = host.agents.get(host.state().active.worker) ?? planner;
    // 仅提交合法 route（含一道带数值输出的设计题）
    const design = { id: 'armDesign', role: 'design', problem: '确定机械臂构型与尺寸', method: '按卡比较构型并取舍',
      inputs: [], outputs: [{ key: 'length', unit: 'mm' }, { key: 'width', unit: 'mm' }, { key: 'height', unit: 'mm' }], dependencies: [],
      checks: [{ id: 'c1', criterion: '尺寸为毫米且覆盖工况' }] };
    const modelParts = [{ id: 'link', to: 'ground', datum: '基座中心', shape: 'box', dimensions: { 长度: 'armDesign.length', 宽度: 'armDesign.width', 高度: 'armDesign.height' } }];
    // modelChecks 为空数组（modelPart.invoke 的 modelParts 已把两件模型定义清楚）；允许可选。
    // 注：四角色下 Design pass 后进入首道题求解（armDesign 由 design 岗处理，因输出是 mm 数值，
    // readyParts 在尚无归档尺寸时不触发 coding）。model.checks 省略等价于 []。
    const routePayload = parameters => host.payload(parameters);
    const route = await host.call(plannerNow, 'submit', host.payload({ problems: [design], modelParts }), identity);
    assert.equal(route.phase, 'closing', JSON.stringify(route).slice(0, 400));
    host.hooks.get('agent/turn-stopping')?.({ agent: plannerNow });
    await sleep(40);
    let st = await host.call(host.root, 'status');
    assert.equal(st.active?.cardId, 'dsh-design-audit', 'route 归档后应派 Design 审核: ' + JSON.stringify(st).slice(0, 300));
    const designId = host.state().workers.design;
    const designWorker = host.agents.get(designId);
    // Design 提交 pass（需要五项 findings 且引用实际题号）
    const findings = { 相关性: 'armDesign 决定构型与毫米长度', 完整性: '已覆盖构型与长度两个设计输出', 必要性: '该设计决定后续计算载荷', 专业性: '按工程卡方法逐项核对', 组合合理性: 'armDesign 前置已完成才进入后续计算' };
    if (host.state().active.packet.mustSearch) {
      // mustSearch=true 时 Design 必须先 search_standards 并给 alternative；再给一个真实可用的检索词。
      const searched = await host.call(designWorker, 'search_standards', { terms: ['机械安全'] }, host.state().active.identity);
      assert.equal(searched.ok, true, 'search_standards 应成功: ' + JSON.stringify(searched).slice(0, 300));
    }
    const alt = host.state().active.packet.mustSearch ? { alternative: 'armDesign 由该设计题独立给出构型与尺寸依据，并经后续 review 复核' } : {};
    const pass = await host.call(designWorker, 'submit', host.payload({ verdict: 'pass', findings, missingSpecialty: false, gaps: [], ...alt }), host.state().active.identity);
    assert.equal(pass.phase, 'closing', JSON.stringify(pass).slice(0, 300) + ' ' + (pass.hint || ''));
    host.hooks.get('agent/turn-stopping')?.({ agent: designWorker });
    await sleep(40);
    st = await host.call(host.root, 'status');
    // 四角色下带 mm 数值输出的题由 Math 岗求解（dsh-math）；view 的 role 是当前活跃角色，active 是 identity。
    assert.equal(st.role, 'math', 'Design pass 后应先派 Math 求解 armDesign 的数值输出: ' + JSON.stringify(st).slice(0, 400));
    assert.ok(host.state().designAudit?.parameters?.verdict === 'pass', 'designAudit pass 已记录');
    // 模拟中途某题 Math 发现缺前置：Math worker 用 support 退回总控补排（现场：Math support → route 重排）
    const mathId = host.state().workers.math;
    const mathAgent = host.agents.get(mathId);
    assert.ok(mathAgent, '求解 armDesign 的 math worker 在线');
    const sup = await host.call(mathAgent, 'support', { reason: '缺少连杆长度前置计算，需总控补排' }, host.state().active.identity);
    assert.equal(sup.ok, true, 'support 应被接受: ' + JSON.stringify(sup).slice(0, 300));
    assert.equal(sup.phase, 'closing');
    host.hooks.get('agent/turn-stopping')?.({ agent: mathAgent });
    await sleep(60);
    st = await host.call(host.root, 'status');
    const s = host.state();
    // view 的 role/active 是当前活跃角色与 identity 对象；四角色下 support 归档后回到 planner 重排 route/2.1。
    assert.equal(st.role, 'planner', 'support 归档后应由总控重排 route: ' + JSON.stringify(st).slice(0, 300));
    assert.equal(st.active?.cardId ?? s.active?.identity?.cardId, 'route');
    assert.equal(st.active?.cardId, 'route');
    assert.equal(s.designAudit?.parameters?.verdict, 'pass', 'BUG OBS-007b: 已通过的 Design 审核必须保留，不得被重排删除');
    assert.ok(s.chosenCards?.length > 0, 'chosenCards 保留');
    assert.equal(s.active.packet.request?.target, 'armDesign', '重排任务包带 support 请求');
    assert.ok(s.active.packet.request?.inheritedDesignAudit?.verdict === 'pass', '重排任务包明确告知继承已通过的 Design 审核');
    // 总控补排同一批题目（原样重提）：由于 Design 审核已 pass 且 problems 未变，应直接进入求解，不重跑 Design
    // 用当前在线的 planner 实例提交（原 worker 可能已退役改派）。
    const livePlanner = host.agents.get(host.state().workers.planner);
    assert.ok(livePlanner, '重排后的 planner 在线');
    const re = await host.call(livePlanner, 'submit', host.payload({ problems: [design], modelParts }), st.active);
    assert.equal(re.phase, 'closing', JSON.stringify(re).slice(0, 400) + ' ' + (re.hint || ''));
    host.hooks.get('agent/turn-stopping')?.({ agent: livePlanner });
    await sleep(60);
    const s2 = host.state();
    const after = await host.call(host.root, 'status');
    // 重排 route 提交后：Design 审核仍为 pass 且 problems 未变 → 直接进入求解（math 岗的 dsh-math），不重跑 dsh-design-audit。
    assert.notEqual(after.active?.cardId, 'dsh-design-audit', 'OBS-007b: 补算重排后不得重跑 dsh-design-audit；实际 active=' + JSON.stringify(after.active));
    assert.equal(after.role, 'math', 'OBS-007b: 应直接回到求解（math 岗），实际 role=' + after.role + ' active=' + JSON.stringify(after.active));
    assert.equal(s2.designAudit?.parameters?.verdict, 'pass', 'Design 审核仍为已通过');
  } finally { host.cleanup(); }
});

// ── 7. sw-monitor.js readConfig 剥 BOM（BUG-003） ────────────────────────────────────────
test('BUG-003 sw-monitor readConfig 能读取带 UTF-8 BOM 的 sw_monitor.json（PowerShell Set-Content 写法）', async () => {
  const { readConfig } = await import('../../dsh-engineering-ui/lib/sw-monitor.js');
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bom-'));
  try {
    const cfg = { url: 'http://127.0.0.1:18779', tokenFile: join(dir, 'host.token'), enabled: true };
    // 带 BOM 写入（模拟 PS5.1 Set-Content -Encoding UTF8）
    writeFileSync(join(dir, 'sw_monitor.json'), '\uFEFF' + JSON.stringify(cfg, null, 2), 'utf8');
    const got = readConfig(dir);
    assert.ok(got, '带 BOM 的配置必须能被 readConfig 读取，不再被当成不存在');
    assert.equal(got.url, cfg.url);
    assert.equal(got.enabled, true);
    // 无 BOM 仍然可读；损坏 JSON 仍返回 null
    writeFileSync(join(dir, 'sw_monitor.json'), JSON.stringify(cfg), 'utf8');
    assert.equal(readConfig(dir)?.url, cfg.url);
    writeFileSync(join(dir, 'sw_monitor.json'), '{bad json', 'utf8');
    assert.equal(readConfig(dir), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
