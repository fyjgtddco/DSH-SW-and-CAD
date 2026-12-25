/**
 * bug-001-route-stall.test.mjs — BUG-001（工程分析 route/2.1 死锁）回归测试（2026-12-20）
 *
 * 现场：task 20261220_194307_DC4F219E，总控子代理在 route/2.1 连续 10 次 submit 被拒：
 *   #1 PROJECT_ROLE_INVALID（把 review 当 role）
 *   #3 PROJECT_CALCULATION_RULE_REQUIRED（programmer 题没写 rule 字段）
 *   #4~#10 PROJECT_PROBLEM_FIELDS（把保留输出键 cadSpec/rooms 写进自编题）
 * 旧回执只有裸错误码，worker 只能盲猜字段，最终回合被中断（turn/end reason=aborted），
 * 但状态仍是 phase=solving / active.worker 指向该 worker，主对话的 status/dispatch 永久空转。
 *
 * 本测试锁定四件事：
 *   A. 校验失败回执带可操作 hint（error 文案保持原样兼容旧断言）；
 *   B. 现场的错误载荷在新代码下得到精确到字段的提示；
 *   C. 子代理提交被拒时状态文件记录 lastReject（错误码 + hint + 连续次数），成功提交后清除；
 *   D. 子代理回合中断（agent/status=idle 或宿主 lastTurnEnd=aborted）后，
 *      主对话 status/dispatch 会自动唤醒同一 worker 续跑（有上限，超限写 lastError）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { routePlan } from '../lib/project-plan.js';

// ── A. routePlan 纯函数：错误码不变，新增 hint 指明具体字段 ───────────────────────
{
  const arm = { id: 'armDesign', role: 'design', problem: '确定构型', method: '比较候选',
    inputs: [], outputs: [{ key: 'configType', unit: 'text' }], dependencies: [],
    checks: [{ id: 'scope', criterion: '构型一致' }] };

  // A1: role=review（现场 #1）
  let err;
  try { routePlan([arm, { ...arm, id: 'armReview', role: 'review' }], {}); } catch (e) { err = e; }
  assert.equal(err?.message, 'PROJECT_ROLE_INVALID', '错误码文案必须保持原样');
  assert.match(err?.hint || '', /review/, 'hint 必须点名不合法的 role=review');
  assert.match(err?.hint || '', /不要写进 problems/, 'hint 必须说明独立复核由插件追加');

  // A2: programmer 缺 rule（现场 #3）
  const calc = { id: 'reachSum', role: 'programmer', problem: '算总长', method: '相加',
    inputs: [{ key: 'a', unit: 'mm', question: 'a?', options: ['10 mm', '20 mm'] },
      { key: 'b', unit: 'mm', question: 'b?', options: ['10 mm', '20 mm'] }],
    outputs: [{ key: 'maxReach', unit: 'mm' }], dependencies: [],
    checks: [{ id: 'c1', criterion: '等于 a+b' }] };
  err = undefined;
  try { routePlan([arm, calc], {}); } catch (e) { err = e; }
  assert.equal(err?.message, 'PROJECT_CALCULATION_RULE_REQUIRED');
  assert.match(err?.hint || '', /rule=undefined/, 'hint 必须指出题目没有写 rule');
  assert.match(err?.hint || '', /convert/, 'hint 必须列出合法 rule');

  // A3: 保留输出键 cadSpec/rooms（现场 #4~#10）
  for (const key of ['cadSpec', 'rooms']) {
    const bad = { ...arm, id: 'armSpec', outputs: [{ key: 'axisMap', unit: 'text' }, { key, unit: 'text' }] };
    err = undefined;
    try { routePlan([bad], {}); } catch (e) { err = e; }
    assert.equal(err?.message, 'PROJECT_PROBLEM_FIELDS: armSpec', 'error 文案保持原样');
    assert.match(err?.hint || '', new RegExp(key), 'hint 必须点名保留键 ' + key);
    assert.match(err?.hint || '', /dsh-cad-handoff/, 'hint 必须说明由 dsh-cad-handoff 产出');
    assert.match(err?.hint || '', /cardDecisions\.excluded/, 'hint 必须给出纯仿真排除写法');
  }

  // A4: 合法的普通输出名不受影响
  const good = routePlan([{ ...arm, outputs: [{ key: 'axisMap', unit: 'text' }, { key: 'testPlan', unit: 'text' }] }], {});
  assert.equal(good.length, 1);
  assert.equal(good[0].id, 'armDesign');
  console.log('A. routePlan hints for role/rule/reserved outputs passed');
}

// ── B. 驱动真实插件状态机：拒绝记录 + 回合中断自愈 ─────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug001-route-stall-'));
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
    const lastEnd = new Map();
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
      lastTurnEnd: id => lastEnd.get(id) ?? null,
    }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);

    const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
    const payload = (parameters, checks = []) => ({ parameters, recommendation: '按已确认基线形成结论', calculations: '核对记录', checks, basis: ['已确认基线'], unresolved: [] });

    // 启动 → planner 处理 1.1
    let st = await call(root, 'start', { requirementMessageId: 'raw' });
    assert.equal(st.ok, true, JSON.stringify(st).slice(0, 300));
    const plannerId = state().workers.planner;
    const planner = agents.get(plannerId);
    // 提交基线 → closing → 回合结束 → status 自动结算进 startup_review
    const baseline = { functions: ['演示机械臂运动'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示回零'], depth: 'full' };
    const baseSubmit = await call(planner, 'submit', payload(baseline), state().active.identity);
    assert.equal(baseSubmit.ok, true, JSON.stringify(baseSubmit).slice(0, 300));
    // 测试环境不需要卡库：去掉 libraryVersion，批准后直接进 route/2.1
    const stripped = state(); delete stripped.libraryVersion; writeFileSync(statePath, JSON.stringify(stripped));
    planner.status = 'idle';
    hooks.get('agent/turn-stopping')({ agent: planner });
    await sleep(40);
    st = await call(root, 'status');
    assert.equal(st.question?.kind, 'startup', '基线归档后应进入开工确认: ' + JSON.stringify(st).slice(0, 300));
    const record = (items, selected) => {
      const id = 'ans-' + rootMessages.length, callId = 'ask-' + id;
      rootMessages.push({ role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: callId, arguments: { questions: items } }] },
        { id, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId },
          content: [{ type: 'text', text: JSON.stringify({ answers: items.map((item, i) => ({ id: item.id, selected: [Array.isArray(selected) ? selected[i] : selected] })) }) }] });
      return id;
    };
    const approved = await call(root, 'capture', { messageId: record(st.question.items, '批准') });
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 300));
    assert.equal(approved.active?.cardId, 'route', '批准后进入 route/2.1: ' + JSON.stringify(approved).slice(0, 300));
    assert.equal(state().active.worker, plannerId, '沿用同一 planner worker');
    const routeId = state().active.identity;
    const plannerTurnsBefore = steered.filter(x => x.id === plannerId).length;

    // ── C. 现场复现：连续被拒时回执带 hint，状态记录 lastReject ──────────────────
    const armDesign = { id: 'armDesign', role: 'design', problem: '确定 2 自由度构型', method: '比较候选',
      inputs: [], outputs: [{ key: 'configType', unit: 'text' }], dependencies: [],
      checks: [{ id: 'scope', criterion: '构型与自由度一致' }] };
    const badRole = await call(planner, 'submit', payload({ problems: [armDesign, { ...armDesign, id: 'armReview', role: 'review' }] }), routeId);
    assert.equal(badRole.ok, false);
    assert.equal(badRole.error, 'PROJECT_ROLE_INVALID');
    assert.match(badRole.hint || '', /review/, '回执必须带可操作 hint');
    let s = state();
    assert.equal(s.lastReject?.error, 'PROJECT_ROLE_INVALID', '被拒后状态应记录 lastReject');
    assert.match(s.lastReject?.hint || '', /review/);
    assert.equal(s.lastReject?.count, 1);
    assert.equal(s.phase, 'solving', '被拒不改变阶段');
    assert.equal(s.active.worker, plannerId);

    // 同一错误第二次 → count 累加；不同错误 → 重新计数
    const again = await call(planner, 'submit', payload({ problems: [armDesign, { ...armDesign, id: 'armReview', role: 'review' }] }), routeId);
    assert.equal(again.ok, false);
    assert.equal(state().lastReject?.count, 2, '同一错误连续出现应累加 count');
    const reservedOut = await call(planner, 'submit', payload({ problems: [{ ...armDesign, outputs: [{ key: 'cadSpec', unit: 'text' }, { key: 'rooms', unit: 'text' }] }] }), routeId);
    assert.equal(reservedOut.ok, false);
    assert.equal(reservedOut.error, 'PROJECT_PROBLEM_FIELDS: armDesign');
    assert.match(reservedOut.hint || '', /保留键/);
    assert.match(reservedOut.hint || '', /cadSpec/);
    s = state();
    assert.equal(s.lastReject?.error, 'PROJECT_PROBLEM_FIELDS: armDesign');
    assert.equal(s.lastReject?.count, 1, '换了错误码应重新计数');
    // 主对话 status 能看到失败原因（不再只是 solving 空转）
    const visible = await call(root, 'status');
    assert.equal(visible.ok, true);
    assert.match(visible.lastError || '', /SUBMIT_REJECTED: PROJECT_PROBLEM_FIELDS: armDesign/);
    assert.match(visible.lastReject?.hint || '', /cadSpec/);
    console.log('C. rejected submit records lastReject + hint + count passed');

    // ── D. 回合被中断：agent/status=idle 后主对话 status/dispatch 自动唤醒同一 worker ──
    // 模拟宿主在 worker 回合被中断后置 idle（现场：turn/end aborted，但 worker 对象仍在注册表）
    hooks.get('agent/status')?.({ agent: planner, status: 'idle' });
    const steeredBefore = steered.filter(x => x.id === plannerId).length;
    const recovered = await call(root, 'status');
    assert.equal(recovered.ok, true, JSON.stringify(recovered).slice(0, 300));
    assert.equal(recovered.phase, 'solving');
    const steeredNow = steered.filter(x => x.id === plannerId).length;
    assert.equal(steeredNow, steeredBefore + 1, 'status 应自动唤醒被中断的 planner worker');
    const wakeText = steered.filter(x => x.id === plannerId).at(-1)?.text || '';
    assert.match(wakeText, /上一次回合已经结束|上一次提交被拒绝/, '唤醒文案应说明上次回合已结束并附上被拒提示');
    assert.match(wakeText, /PROJECT_PROBLEM_FIELDS: armDesign/, '唤醒文案应附上最近一次错误码');
    assert.match(wakeText, /cadSpec/, '唤醒文案应附上修正提示 hint');
    assert.equal(spawned.length, 1, '自愈不得新开 worker，沿用同一 planner 会话');
    s = state();
    assert.equal(s.abandonRetries, 1, '记录自动唤醒次数');
    assert.equal(s.active.worker, plannerId);
    assert.equal(s.active.identity.stepId, '2.1', 'identity/packet 不变');

    // 唤醒后 worker 重新 running；若再次中断（例如用户再次 interrupt），dispatch 仍能再次唤醒
    hooks.get('agent/status')?.({ agent: planner, status: 'idle' });
    const again2 = await call(root, 'dispatch');
    assert.equal(again2.ok, true);
    assert.equal(state().abandonRetries, 2, '再次中断应再次唤醒并累计次数');
    // 正常回到 running 且未中断时，status 不得重复唤醒
    hooks.get('agent/status')?.({ agent: planner, status: 'running' });
    planner.status = 'running';
    const before = steered.filter(x => x.id === plannerId).length;
    await call(root, 'status');
    assert.equal(steered.filter(x => x.id === plannerId).length, before, 'worker 正常 running 时不得重复唤醒');
    // 超过上限（3 次）后不再把坏会话永久锁死：自动退役并改派全新干净 worker 接替同一 identity/packet
    // （2026-12-24 修复：旧实现写完 WORKER_TURN_ABORTED 就 return，active 非空导致 dispatch 永远静默返回）。
    for (let i = 0; i < 3; i++) { hooks.get('agent/status')?.({ agent: planner, status: 'idle' }); await call(root, 'status'); }
    s = state();
    assert.equal(s.abandonRetries, undefined, '自动唤醒不超过上限 3 次：超限后不再累计，改为改派干净 worker');
    assert.equal(s.lastError, undefined, '自动换人后不把 WORKER_TURN_ABORTED 常驻为阻断性 lastError');
    assert.equal(s.lastRecovery?.reason, 'WORKER_TURN_ABORTED', 'lastRecovery 保留超限原因供诊断');
    assert.equal(s.lastRecovery?.attempts, 3, '记录达到上限时的唤醒次数');
    assert.equal(spawned.length, 2, '超限后应改派一个全新干净 planner worker（原 worker + 新 worker）');
    assert.notEqual(s.workers.planner, plannerId, 'workers.planner 应指向新 worker');
    assert.equal(s.active.worker, s.workers.planner, 'active.worker 与新 worker 一致');
    assert.equal(s.active.identity.stepId, '2.1', 'identity/packet 不变');
    const successor = agents.get(s.workers.planner);
    assert.ok(successor, '新 worker 已在线');
    const notice = await call(root, 'status');
    assert.equal(notice.phase, 'solving');
    assert.equal(notice.lastRecovery?.reason, 'WORKER_TURN_ABORTED', 'status 透出最近一次自动恢复诊断');
    console.log('D. aborted-turn auto-resume (same worker, bounded) passed');

    // ── E. 正常提交路径不受影响：成功的 route 提交清除 lastReject/abandonRetries ──
    // 新 worker 接替后由它提交合法 route。
    hooks.get('agent/status')?.({ agent: successor, status: 'running' });
    const traj = { id: 'trajPlan', role: 'design', problem: '定义归一化演示轨迹', method: '比较关节空间插值',
      inputs: [], outputs: [{ key: 'trajectoryForm', unit: 'text' }],
      dependencies: [{ cardId: 'armDesign', field: 'configType', unit: 'text' }],
      checks: [{ id: 'trajectoryFeasible', criterion: '关键点在 [0,1] 内' }] };
    const exclusion = { cardId: 'dsh-cad-handoff', decision: '整卡排除制造级 CAD 交接', reason: '仅交付归一化运动学演示' };
    const good = await call(successor, 'submit', payload({ problems: [traj, armDesign], cardDecisions: { excluded: [exclusion] } }), routeId);
    assert.equal(good.ok, true, '修正后的合法 route 提交应成功: ' + JSON.stringify(good).slice(0, 300));
    assert.equal(good.phase, 'closing');
    s = state();
    assert.equal(s.lastReject, undefined, '成功提交后清除 lastReject');
    assert.equal(s.lastError, undefined, '成功提交后清除 lastError');
    assert.equal(s.abandonRetries, undefined, '成功提交后清除 abandonRetries');
    assert.equal(s.simulationOnly, true);
    assert.equal(s.cards.length, 2);
    console.log('E. successful submit clears rejection/abandon state passed');

    console.log('BUG-001 route/2.1 stall regression passed');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
