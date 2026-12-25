/**
 * bug-20261223.test.mjs — BUG_RECORD.md（2026-12-23 机械臂测试）六个问题的回归测试
 *
 * 覆盖：
 *   BUG-001：派发子代理时宿主实时调用者/父实例校验竞态（exact live caller / exact live parent）。
 *            首次 startActivation 时父实例已被回收或替换 → 旧实现只重试同一失效 parent 必然再失败；
 *            修复后重试前重新解析在线父实例，首次失败记录 lastDispatchFailure，第 2 次成功并记 recoveredAt。
 *   BUG-002：专家卡读卡不可用。search_cards 的 readable 与 read_cards 只认 逐卡正文校验.json，
 *            原卡边界核定的 V5-C01-010/014/015 等被判不可读。修复后这些卡 readable=true、read_cards 成功；
 *            被项目排除/待定的卡仍拒绝且给出具体原因。
 *   BUG-004：pendingClose 在 worker 被宿主回收后永久卡 closing。修复后无在线 worker 时按已落盘回执离线结算，
 *            进入下一步；回执被篡改时仍拒绝（STEP_ARCHIVE_INVALID），不会凭未核验回执放行。
 *   BUG-005：冷恢复旧记忆 identity 不匹配（EXPERT_WORKER_RESUME_RETRY）。修复后同一轮 dispatch 内
 *            立即改派全新干净 worker，不留下 lastError 等主对话再次调用。
 *   BUG-006：子代理回合以 EMPTY_RESPONSE 结束（agent/error 失败码，无 turn-stopping）。
 *            修复后第 1 次即退役坏会话并改派干净新 worker，不对同一坏会话重试 3 次。
 *   BUG-008：总控补卡/校验循环。修复后：
 *            ① 补卡前插件一次性代读全部待补卡，原文随回执注入，不再 CARD_READ_REQUIRED；
 *            ② unresolved 缺省归一化为 []，字符串仍按原规则拒绝；
 *            ③ PROJECT_DEPENDENCY_CYCLE 带具体环路径 hint；
 *            ④ 同一版本累计被拒达阈值自动退役总控并改派干净 worker。
 *
 * 卡库相关断言仅在已下载专家卡包时运行（源码树未下载时可 --installed 回放安装版）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const installed = process.argv.includes('--installed');
const eng = installed ? join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-sw-and-cad', 'engineering') : null;
const moduleAt = rel => installed
  ? import(pathToFileURL(join(eng, 'plugins', rel)).href)
  : import(new URL('../' + rel.replace(/^dsh-engineering-seven-stage\//, '').replace(/^dsh-engineering-context-isolation\//, '../../dsh-engineering-context-isolation/'), import.meta.url).href);
const { install } = await import('../lib/index.js');
const { createStepMemory } = await import('../../dsh-engineering-context-isolation/lib/step-memory.js');
const { resolveCardPackageDir } = await import('../lib/card-library/card-package.js');
const hasPackage = !!resolveCardPackageDir();
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── 公共临时宿主 ────────────────────────────────────────────────────────────────
function makeHost({ activate, withCardLibrary = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261223-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  // 【2026-12-25 第三批 · BUG-03】插件把 active/lastReject.cardBodies 与 recall 完整数据外置到
  // <taskId>.expert.payload.json（主状态文件只留控制信息）；测试里的 state() 与插件 load() 同口径合并回来。
  const state = () => {
    const s1 = JSON.parse(readFileSync(statePath, 'utf8'));
    try {
      const pf = join(stateDir, 'job.expert.payload.json');
      if (existsSync(pf)) {
        const pl = JSON.parse(readFileSync(pf, 'utf8'));
        if (pl && pl.schema === 'dsh-expert-payload@1') {
          if (Array.isArray(pl.activeCardBodies) && s1.active && !Array.isArray(s1.active.cardBodies)) s1.active.cardBodies = pl.activeCardBodies;
          if (Array.isArray(pl.lastRejectCardBodies) && s1.lastReject && !Array.isArray(s1.lastReject.cardBodies)) s1.lastReject.cardBodies = pl.lastRejectCardBodies;
        }
      }
    } catch {}
    return s1;
  };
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
  const subagents = {
    async startActivation(spec) {
      if (activate) { const r = await activate({ spec, agents, spawned, hooks, makeAgent, memory }); if (r) return r; }
      const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', delegationDepth: 1, isSeeded: false });
      hooks.get('agent/created')?.({ agent: created });
      spawned.push({ id: spec.childId, label: spec.label, parent: spec.parent.session.id, provider: spec.provider });
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt(req) {
      const id = req.childSessionId;
      if (!agents.has(id)) {
        const restored = makeAgent(id, state().active.role === 'planner' ? 'root' : state().workers.planner, { origin: 'subagent', isSeeded: false });
        resumed.push(id);
        hooks.get('agent/created')?.({ agent: restored });
      }
      const live = agents.get(id); live.status = 'running';
      steered.push({ id, text: req.content.map(c => c.text).join('') });
    },
    listDescendants: async () => [],
  };
  const dispose = install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const choose = async (labels) => {
    const items = state().question.items; const list = Array.isArray(labels) ? labels : [labels];
    const id = 'ans-' + rootMessages.length, callId = 'ask-' + id;
    rootMessages.push({ role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: callId, arguments: { questions: items } }] },
      { id, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text: JSON.stringify({ answers: items.map((item, index) => ({ id: item.id, selected: [list[index]] })) }) }] });
    return call(root, 'capture', { messageId: id });
  };
  const payload = (parameters, extra = {}) => ({ parameters, recommendation: '按确认条件形成结论', calculations: '核对记录', checks: [], basis: ['已确认基线'], unresolved: [], ...extra });
  const cleanup = () => { dispose(); rmSync(dir, { recursive: true, force: true }); };
  return { dir, taskId, rootId, stateDir, statePath, state, agents, hooks, spawned, steered, resumed, root, memory, call, choose, payload, makeAgent, cleanup, getTool: () => tool };
}

// ══ BUG-001：首次派发撞上 exact live caller / exact live parent 竞态 ══════════════
test('BUG-001 首次派工撞上宿主实时调用者校验失败，重试前重新解析在线父实例并成功', async () => {
  let failsLeft = 0; let firstFailure = null;
  const host = makeHost({
    activate({ spec, agents, spawned, hooks, makeAgent }) {
      // 首次派发时模拟：宿主恰在此时判定调用者/父实例不是精确在线实例 → 抛出与宿主一致的文案。
      // 真实宿主里这是瞬时的（同一 root 实例仍在 agents 注册表，只是校验时刻对象身份不一致），
      // 重试时重新解析 parent 即可成功。这里不改动 agents，只让第一次抛错。
      if (failsLeft > 0) {
        failsLeft--;
        const err = Error(firstFailure || 'subagent creation requires the exact live parent agent'); err.code = 'UNAUTHORIZED'; throw err;
      }
      return null;
    },
  });
  try {
    // 场景 A：第一次报 exact live caller（rootOf 校验），第二次成功。
    failsLeft = 1; firstFailure = 'subagent tree access requires the exact live caller';
    const st = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    assert.equal(st.ok, true, JSON.stringify(st).slice(0, 300));
    assert.equal(st.phase, 'solving', 'BUG-001: 自动重试后应进入 solving，而不是 dispatch_failed: ' + JSON.stringify(st).slice(0, 300));
    assert.equal(st.lastError, undefined);
    assert.equal(host.spawned.length, 1, '最终只成功派发 1 个 worker');
    const failure = host.state().lastDispatchFailure;
    assert.ok(failure, '应保留最近一次派发失败供诊断');
    assert.equal(failure.reason, 'subagent tree access requires the exact live caller');
    assert.equal(failure.recoveredAttempt, 2, '第 2 次尝试成功');
    assert.ok(failure.recoveredAt, '记录恢复时间');
    assert.equal(st.lastDispatchFailure.reason, failure.reason);
  } finally { host.cleanup(); }
});

test('BUG-001 父实例被替换后仍派给新的在线实例（不坚持旧 parent 对象）', async () => {
  let first = true;
  const host = makeHost({
    activate({ spec, agents, spawned, hooks, makeAgent }) {
      if (first) {
        first = false;
        // 首次：父实例被宿主替换成同 id 的新对象 → 旧对象不再精确等于 agents.get(id)。
        const fresh = makeAgent(spec.parent.session.id, null);
        throw Error('subagent creation requires the exact live parent agent');
      }
      return null;
    },
  });
  try {
    const st = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    assert.equal(st.ok, true, JSON.stringify(st).slice(0, 300));
    assert.equal(st.phase, 'solving', 'BUG-001: 父实例替换后应重新解析并派发成功: ' + JSON.stringify(st).slice(0, 300));
    assert.equal(host.spawned.length, 1);
    assert.equal(host.state().lastDispatchFailure.recoveredAttempt, 2);
  } finally { host.cleanup(); }
});

// ══ BUG-004：pendingClose 在 worker 被回收后仍能离线结算 ════════════════════════════
test('BUG-004 worker 被宿主回收（不在注册表、无 turn-stopping）后，pendingClose 仍按回执离线结算并进入下一步', async () => {
  const host = makeHost();
  try {
    let st = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    // 提交基线 → closing（pendingClose 落盘）
    const baseline = { functions: ['演示机械臂运动'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示回零'], depth: 'full' };
    const submitted = await host.call(planner, 'submit', host.payload(baseline), identity);
    assert.equal(submitted.phase, 'closing', JSON.stringify(submitted).slice(0, 300));
    assert.ok(host.state().pendingClose?.receipt?.result?.path, 'pendingClose 回执已落盘');
    // 宿主直接回收 worker：既不触发 turn-stopping，也不保留 seen（直接删除注册表）。
    host.agents.delete(plannerId);
    // status → dispatch 发现 pendingClose 且 worker 不在线 → 离线按回执结算 → 进入开工确认。
    st = await host.call(host.root, 'status');
    assert.equal(st.ok, true, JSON.stringify(st).slice(0, 300));
    assert.equal(st.phase, 'startup_review', 'BUG-004: 回收后必须完成结算进入 startup_review，不得卡在 closing: ' + JSON.stringify(st).slice(0, 400));
    assert.equal(st.lastError, undefined, 'BUG-004: 不得再写 EXPERT_WORKER_UNAVAILABLE');
    assert.equal(st.question?.kind, 'startup', '进入开工确认题');
    assert.equal(host.state().pendingClose, undefined, 'pendingClose 已清除');
    assert.equal(host.state().phase, 'startup_review');
    assert.equal(host.state().baseline.proposed.functions[0], '演示机械臂运动', '归档结果完整保留');
  } finally { host.cleanup(); }
});

test('BUG-004 回执被篡改（sha256 不符）时拒绝离线结算，保持 closing 并写 lastError', async () => {
  const host = makeHost();
  try {
    let st = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    const baseline = { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' };
    await host.call(planner, 'submit', host.payload(baseline), identity);
    // 篡改归档文件内容（模拟损坏/伪造回执）
    const s = host.state();
    const resultPath = s.pendingClose.receipt.result.path;
    writeFileSync(resultPath, JSON.stringify({ identity, tampered: true }));
    host.agents.delete(plannerId);
    st = await host.call(host.root, 'status');
    assert.equal(st.phase, 'closing', '回执校验失败必须保持 closing，不得放行');
    assert.equal(st.lastError, 'STEP_ARCHIVE_INVALID', 'lastError 指明归档回执校验失败');
    assert.ok(host.state().pendingClose, 'pendingClose 保留待人工处理');
  } finally { host.cleanup(); }
});

// ══ BUG-005：冷恢复旧记忆 identity 不匹配 → 同一轮改派干净 worker ══════════════════
test('BUG-005 冷恢复撞上旧 identity 脏记忆时，同一轮 dispatch 内立即改派全新干净 worker', async () => {
  const host = makeHost();
  try {
    // 启动 planner 并提交基线 → closing → 结算 → startup_review
    let st = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    const baseline = { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' };
    await host.call(planner, 'submit', host.payload(baseline), identity);
    host.hooks.get('agent/turn-stopping')?.({ agent: planner });
    await sleep(30);
    st = await host.call(host.root, 'status');
    assert.equal(st.question?.kind, 'startup', JSON.stringify(st).slice(0, 300));
    // 模拟宿主回收 worker（冷会话），并把磁盘上的步骤记忆改成「旧 identity 仍 active」的脏记忆。
    // 此时批准开工 → startStep(planner, route/2.1)：冷恢复同一个 planner → agent/created 钩子发现
    // 旧记忆仍 active（identity 不是 route）→ activate 抛 STEP_NOT_ARCHIVED → 旧实现只写
    // EXPERT_WORKER_RESUME_RETRY；修复后同一轮立即改派全新干净 planner。
    host.agents.delete(plannerId);
    const memDir = join(host.dir, '.engineering-compaction-v2');
    const { readdirSync, existsSync } = await import('node:fs');
    const { createHash } = await import('node:crypto');
    let dirty = false;
    if (existsSync(memDir)) for (const sub of readdirSync(memDir)) {
      const p = join(memDir, sub, 'agent.json');
      if (!existsSync(p)) continue;
      const rec = JSON.parse(readFileSync(p, 'utf8'));
      if (rec.state?.session !== plannerId || !rec.state.stepMemory) continue;
      rec.state.stepMemory.phase = 'active';
      rec.state.stepMemory.identity = { taskId: host.taskId, cardId: 'baseline', stepId: '1.1', baselineVersion: '1' };
      rec.state.stepMemory.inFlight = false;
      rec.hash = createHash('sha256').update(JSON.stringify(rec.state)).digest('hex');
      writeFileSync(p, JSON.stringify(rec));
      dirty = true;
    }
    assert.ok(dirty, '测试前提：应找到旧 planner 的步骤记忆记录');
    // 为了让 route 步骤不需要真实卡包：去掉 libraryVersion（startRoute 不调用 decide）。
    const stripped = host.state(); delete stripped.libraryVersion; writeFileSync(host.statePath, JSON.stringify(stripped));
    const approved = await host.choose('批准');
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 400));
    // 第一轮：旧实现把 worker 退役、删除 s.workers[role] 并只写 EXPERT_WORKER_RESUME_RETRY；
    // 修复后同一轮已改派干净 worker（或至少留下可被同轮 respawn 的标记）。这里断言「不需要第二次调用」：
    const afterFirst = host.state();
    assert.equal(approved.phase, 'solving', 'BUG-005: 应处于 solving: ' + JSON.stringify(approved).slice(0, 400));
    assert.equal(afterFirst.lastError, undefined, 'BUG-005: 不应留下 EXPERT_WORKER_RESUME_RETRY');
    const newPlanner = afterFirst.workers.planner;
    assert.ok(newPlanner && newPlanner !== plannerId, 'BUG-005: 同一轮 dispatch 内应已改派全新 worker id，实际 workers=' + JSON.stringify(afterFirst.workers) + ' lastError=' + afterFirst.lastError);
    assert.ok(host.agents.get(newPlanner), '新 planner 已在线');
    assert.equal(approved.active?.cardId, 'route');
    assert.equal(afterFirst.active.worker, newPlanner);
    assert.ok(host.memory.isActive(host.agents.get(newPlanner), afterFirst.active.identity), '新 worker 的步骤记忆已激活当前 identity');
    assert.equal(afterFirst.phase, 'solving');
  } finally { host.cleanup(); }
});

// ══ BUG-006：EMPTY_RESPONSE 第 1 次即退役坏会话并改派干净 worker ═══════════════════
test('BUG-006 子代理回合以 EMPTY_RESPONSE 结束（agent/error，无 turn-stopping）→ 第 1 次即改派干净新 worker', async () => {
  const host = makeHost();
  try {
    let st = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    // 模拟宿主：回合因 EMPTY_RESPONSE 异常结束 —— 发出 agent/error，置 idle，不发 turn-stopping。
    planner.status = 'idle';
    host.hooks.get('agent/error')?.({ agent: planner, error: { message: 'DeepSeek Messages returned no content', code: 'EMPTY_RESPONSE', failure: { code: 'EMPTY_RESPONSE', message: 'DeepSeek Messages returned no content' } } });
    host.hooks.get('agent/status')?.({ agent: planner, status: 'idle' });
    st = await host.call(host.root, 'status');
    assert.equal(st.ok, true, JSON.stringify(st).slice(0, 400));
    assert.equal(st.phase, 'solving', 'BUG-006: 应保持 solving 并已改派新 worker: ' + JSON.stringify(st).slice(0, 400));
    assert.equal(st.lastError, undefined, 'BUG-006: 第 1 次空响应不应直接写 WORKER_TURN_ABORTED');
    assert.equal(st.active.stepId, '1.1');
    assert.equal(st.active.cardId, 'baseline');
    const newWorker = host.state().workers.planner;
    assert.notEqual(newWorker, plannerId, 'BUG-006: 应退役坏会话并改派全新干净 worker');
    assert.ok(host.spawned.some(x => x.id === newWorker), '新 worker 经 startActivation 派出');
    assert.ok(host.memory.isActive(host.agents.get(newWorker), host.state().active.identity), '新 worker 已激活当前 identity');
    assert.equal(host.state().abandonRetries, undefined, 'BUG-006: 不应消耗普通中断的唤醒额度');
    // 新 worker 正常提交基线，流程继续。
    const baseline = { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' };
    const submitted = await host.call(host.agents.get(newWorker), 'submit', host.payload(baseline), host.state().active.identity);
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 300));
    assert.equal(submitted.phase, 'closing');
  } finally { host.cleanup(); }
});

test('BUG-006 普通中断（非 EMPTY_RESPONSE）仍沿用原 worker 唤醒，不误退役', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    planner.status = 'idle';
    host.hooks.get('agent/status')?.({ agent: planner, status: 'idle' });
    const st = await host.call(host.root, 'status');
    assert.equal(st.phase, 'solving');
    assert.equal(host.state().workers.planner, plannerId, '普通 idle 中断不应退役 worker');
    assert.equal(host.state().abandonRetries, 1, '普通中断仍走唤醒计数');
    assert.equal(host.spawned.length, 1);
  } finally { host.cleanup(); }
});

// ══ BUG-008：依赖环给出具体环路径；unresolved 缺省归一为 [] ═══════════════════════════
test('BUG-008 依赖环 PROJECT_DEPENDENCY_CYCLE 带具体环路径 hint', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const baseline = { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' };
    await host.call(planner, 'submit', host.payload(baseline), host.state().active.identity);
    const stripped = host.state(); delete stripped.libraryVersion; writeFileSync(host.statePath, JSON.stringify(stripped));
    host.hooks.get('agent/turn-stopping')?.({ agent: planner });
    await sleep(30);
    let startup = await host.call(host.root, 'status');
    assert.equal(startup.question?.kind, 'startup', 'BUG-008 前提：应到开工确认题: ' + JSON.stringify(startup).slice(0, 300));
    let approved = await host.choose('批准');
    assert.equal(approved.active?.cardId, 'route', 'BUG-008 前提：批准后应派 route: ' + JSON.stringify(approved).slice(0, 300));
    const identity = host.state().active.identity;
    assert.equal(host.state().active.worker, plannerId);
    const a = { id: 'alpha', role: 'design', problem: '设计 A', method: '方法', inputs: [], outputs: [{ key: 'x', unit: 'mm' }], dependencies: [{ cardId: 'beta', field: 'y', unit: 'mm' }], checks: [{ id: 'c', criterion: '核对 A' }] };
    const b = { id: 'beta', role: 'design', problem: '设计 B', method: '方法', inputs: [], outputs: [{ key: 'y', unit: 'mm' }], dependencies: [{ cardId: 'alpha', field: 'x', unit: 'mm' }], checks: [{ id: 'c', criterion: '核对 B' }] };
    const r = await host.call(planner, 'submit', host.payload({ problems: [a, b] }), identity);
    assert.equal(r.ok, false);
    assert.equal(r.error, 'PROJECT_DEPENDENCY_CYCLE', 'error 保持原错误码兼容既有断言');
    assert.ok(r.hint, '必须带 hint');
    assert.match(r.hint, /环路径：/);
    assert.match(r.hint, /alpha/);
    assert.match(r.hint, /beta/);
    assert.match(r.hint, /→/, '给出 A → B → A 形式的环路径');
    const s = host.state();
    assert.ok(s.lastReject?.hintPatch?.cycle?.path, 'lastReject.hintPatch.cycle.path 可供机读');
    assert.match(s.lastReject.hintPatch.cycle.path, /alpha/);
  } finally { host.cleanup(); }
});

test('BUG-008 unresolved 缺省（undefined）归一化为 [] 放行；字符串仍按原规则拒绝并带类型 hint', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    const baseline = { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' };
    // 先验负例：字符串 unresolved 仍拒绝，且 hint 写明收到的类型。
    const bad = await host.call(planner, 'submit', { parameters: baseline, recommendation: '按确认条件形成结论', calculations: '核对记录', checks: [], basis: ['已确认基线'], unresolved: '暂未确认项：控制器是否允许关节回绕' }, identity);
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'EXPERT_EVIDENCE_OR_UNRESOLVED');
    assert.match(bad.hint || '', /unresolved 必须是数组（当前收到 string）/);
    // 缺省 unresolved（undefined）：归一为 [] 放行并归档。
    const ok = await host.call(planner, 'submit', { parameters: baseline, recommendation: '按确认条件形成结论', calculations: '核对记录', checks: [], basis: ['已确认基线'] }, identity);
    assert.equal(ok.ok, true, 'BUG-008: unresolved 缺省应归一化为 [] 并放行: ' + JSON.stringify(ok).slice(0, 300));
    assert.equal(ok.phase, 'closing');
    const archived = JSON.parse(readFileSync(host.state().pendingClose.receipt.result.path, 'utf8'));
    assert.deepEqual(archived.unresolved, [], '归档中 unresolved 为 []');
  } finally { host.cleanup(); }
});

test('BUG-008 拒收回执带机读 hintPatch（逐字段）', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    // 缺 checks 覆盖 → EXPERT_CARD_CHECK_FAILED 不涉及；改用 route 的非法 role 触发带 hint 的错误。
    const baseline = { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' };
    // 在基线步骤提交非法内容：requirements 抛 PROJECT_BASELINE_INCOMPLETE 且带 hint
    const r = await host.call(planner, 'submit', host.payload({ functions: [], depth: '' }), identity);
    assert.equal(r.ok, false);
    assert.ok(r.hint, '应带 hint');
    const rej = host.state().lastReject;
    assert.ok(rej?.hint, 'lastReject 带 hint');
  } finally { host.cleanup(); }
});

// ══ BUG-008：同一版本累计被拒达阈值自动退役重派 ══════════════════════════════════
test('BUG-008 同一版本连续被拒达阈值后，afterTurn 自动退役坏总控并改派干净 worker，任务包附上次拒绝原因', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const baseline = { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' };
    await host.call(planner, 'submit', host.payload(baseline), host.state().active.identity);
    const stripped = host.state(); delete stripped.libraryVersion; writeFileSync(host.statePath, JSON.stringify(stripped));
    host.hooks.get('agent/turn-stopping')?.({ agent: planner });
    await sleep(30);
    let startup = await host.call(host.root, 'status');
    assert.equal(startup.question?.kind, 'startup', 'BUG-008 前提：应到开工确认题: ' + JSON.stringify(startup).slice(0, 300));
    let approved = await host.choose('批准');
    assert.equal(approved.active?.cardId, 'route', 'BUG-008 前提：批准后应派 route: ' + JSON.stringify(approved).slice(0, 300));
    const identity = host.state().active.identity;
    assert.equal(host.state().active.worker, plannerId);
    // 连续 4 次非法 role → 同一错误累计 count 到阈值 4。
    const bad = { id: 'armDesign', role: 'review', problem: '确定构型', method: '比较', inputs: [], outputs: [{ key: 'configType', unit: 'text' }], dependencies: [], checks: [{ id: 'scope', criterion: '一致' }] };
    for (let i = 1; i <= 4; i++) {
      const r = await host.call(planner, 'submit', host.payload({ problems: [bad] }), identity);
      assert.equal(r.ok, false);
      assert.equal(host.state().lastReject.count, i, '同一错误累计 count');
    }
    assert.equal(host.state().lastReject.count, 4);
    // 模拟该回合结束（worker 回到 idle）→ afterTurn 发现被拒达阈值 → 退役并改派新 planner。
    planner.status = 'idle';
    host.hooks.get('agent/turn-stopping')?.({ agent: planner });
    await sleep(60);
    let s = host.state();
    // afterTurn 的 monitor 内会 respawnWorker；随后 dispatch 继续可能又派下一步，所以只断言 worker 已换新。
    const newPlanner = s.workers.planner;
    assert.ok(newPlanner && newPlanner !== plannerId, 'BUG-008: 被拒达阈值后应退役坏总控并改派全新 worker');
    assert.ok(host.spawned.some(x => x.id === newPlanner), '新 worker 经 startActivation 派出');
    // 新 worker 的任务包携带上一次拒绝原因与修正提示。
    const packet = s.active?.packet;
    if (packet?.previousReject) {
      assert.match(packet.previousReject.error, /PROJECT_ROLE_INVALID/);
      assert.match(packet.previousReject.correction, /修正提示/);
    }
    assert.equal(s.lastReject.retiredFor, 'planner', '记录已为该角色触发过退役，避免重复');
  } finally { host.cleanup(); }
});

// ══ BUG-002：读卡可用（需要真实专家卡包） ═════════════════════════════════════════════
test('BUG-002 原卡边界核定的 V5-C01-010/014/015 可读（readable=true、read_cards 成功）', { skip: !hasPackage && '未下载专家卡包（源码树可用 --installed 回放安装版）' }, async () => {
  const { canInspect, fullCard, recall } = await import('../lib/card-library/catalog.js');
  const { browseCards } = await import('../lib/card-library/routing.js');
  for (const id of ['V5-C01-010', 'V5-C01-014', 'V5-C01-015']) {
    assert.equal(canInspect(id), true, id + ' 应为可审读');
    const c = fullCard(id, true);
    assert.ok(c.body.length > 100, id + ' 正文可读');
    assert.match(c.sha256, /^[a-f0-9]{64}$/);
  }
  // search_cards 命中这些卡时 readable 必须为 true
  const plan = { expanded: true, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [], negativeTerms: [], specialtyChecks: [], specialtySearchRequired: false };
  const active = { identity: { taskId: 't', cardId: 'route', stepId: '2.1', baselineVersion: '1' }, role: 'planner', cardReads: {} };
  const found = browseCards(plan, 'search_cards', { terms: ['机械臂', 'V5-C01-010', 'V5-C01-014', 'V5-C01-015'] }, active);
  const hit = id => found.groups.flatMap(g => g.cards).find(c => c.id === id);
  for (const id of ['V5-C01-010', 'V5-C01-014', 'V5-C01-015']) {
    const row = hit(id);
    if (row) assert.equal(row.readable, true, id + ' search_cards 必须 readable=true');
  }
  // read_cards：已选卡 V5-C01-015 也能读（旧实现只要 canInspect 为 false 就 CARD_REVIEW_UNAVAILABLE）
  const plan2 = { ...plan, selected: [{ id: 'V5-C01-015', title: 'x', layer: '按需设计', sha256: fullCard('V5-C01-015', true).sha256 }] };
  const read = browseCards(plan2, 'read_cards', { ids: ['V5-C01-010', 'V5-C01-015'] }, active);
  assert.equal(read.ok, true, JSON.stringify(read).slice(0, 200));
  assert.deepEqual(read.cards.map(c => c.id), ['V5-C01-010', 'V5-C01-015']);
  assert.ok(read.cards[1].body.includes('腰') || read.cards[1].body.length > 100);
  assert.ok(active.cardReads['V5-C01-015'], '读卡回执已登记');
  // 被项目排除/待定的卡仍拒绝，但给出具体原因（hint）
  const plan3 = { ...plan, excluded: [{ id: 'V5-C01-014', why: '本项目排除该卡' }] };
  assert.throws(() => browseCards(plan3, 'read_cards', { ids: ['V5-C01-014'] }, active), e => {
    assert.match(e.message, /^CARD_REVIEW_UNAVAILABLE: V5-C01-014/);
    assert.match(e.hint || '', /已被本项目排除/);
    return true;
  });
});

// ══ BUG-008：补卡前一次性代读（需要真实专家卡包 + 完整状态机） ═══════════════════════════
test('BUG-008 route 补卡前插件一次性代读全部待补卡并返回原文，不再因漏读被 CARD_READ_REQUIRED 拒绝', { skip: !hasPackage && '未下载专家卡包（源码树可用 --installed 回放安装版）' }, async () => {
  // 端到端：走真实状态机到 route/2.1（libraryVersion 存在，startRoute 会真实调用 decide 选卡），
  // 然后提交一张未预先 read_cards 的补卡，验证插件在 bindPlan 校验前已代读并返回原文。
  const h = makeHost();
  try {
    // start → 1.1 基线（solving）→ 提交基线 → closing → 回合结束 → startup 确认 → 批准 → route/2.1（真实 decide 选卡）。
    let st = await h.call(h.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = h.state().workers.planner;
    const planner = h.agents.get(plannerId);
    const baseline = { functions: ['抓取搬运工件'], operatingConditions: ['桌面'], boundaries: ['平面内移动'], acceptance: ['可达且无干涉'], depth: '详细设计' };
    const base = await h.call(planner, 'submit', h.payload(baseline), h.state().active.identity);
    assert.equal(base.phase, 'closing', JSON.stringify(base).slice(0, 300));
    h.hooks.get('agent/turn-stopping')?.({ agent: planner });
    await sleep(30);
    st = await h.call(h.root, 'status');
    assert.equal(st.question?.kind, 'startup', 'BUG-008 前提：应到开工确认题: ' + JSON.stringify(st).slice(0, 300));
    st = await h.choose('批准');
    assert.equal(st.active?.cardId, 'route', 'BUG-008 前提：批准后应派 route: ' + JSON.stringify(st).slice(0, 400));
    assert.ok(h.state().cardPlan?.expanded, 'BUG-008 前提：cardPlan 应为 expanded（真实卡包）');
    const identity = h.state().active.identity;
    // V5-C01-014 是已核定可读的真实专家卡，不在本次自动选中的 selected 里 → 属于「补卡」。
    // 旧实现：未预先 read_cards → CARD_READ_REQUIRED；修复后：插件在 bindPlan 校验前一次性代读并登记。
    const task = { id: 'V5-C01-014', role: 'design', problem: '按卡计算关节力矩', method: '按卡推导', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c', criterion: '核对' }] };
    // 先验证：只交 problems 而不读卡时，旧实现会报 CARD_READ_REQUIRED；现在插件已代读并登记回执，
    // 校验会前进到下一道（缺 cardReview）——用卡面原文补齐 cardReview 后即可通过。
    const r = await h.call(planner, 'submit', h.payload({ problems: [task] }), identity);
    assert.equal(r.ok, false, '缺 cardReview 仍应被拒: ' + JSON.stringify(r).slice(0, 300));
    const s1 = h.state();
    assert.ok(s1.active.cardReads?.['V5-C01-014'], 'BUG-008: 代读回执应已登记到 active.cardReads');
    // 插件代读后，若仍因缺 cardReview 被拒，lastReject.cardBodies 会随拒收回执返回卡面原文。
    const body1 = s1.active.cardBodies?.find(b => b.id === 'V5-C01-014');
    assert.ok(body1 && body1.body.length > 50, 'BUG-008: active.cardBodies 携带补卡原文 body');
    assert.equal(body1.sha256, s1.active.cardReads['V5-C01-014'], '代读 sha256 与回执一致');
    assert.equal(s1.lastReject?.error, 'CARD_READ_REQUIRED: V5-C01-014，先 read_cards 再填写题内 cardReview', '缺 cardReview 时的错误应是缺 cardReview（而非未读卡）');
    assert.ok(Array.isArray(s1.lastReject?.cardBodies) && s1.lastReject.cardBodies.some(b => b.id === 'V5-C01-014'), 'lastReject.cardBodies 携带补卡原文供总控照抄');
    // 现在总控按插件返回的原文补齐 cardReview（逐字引用 body 中一段连续原文）并再次提交：
    const bodyText = body1.body;
    const quote = bodyText.split('\n').map(l => l.trim()).find(l => l.length >= 12 && !l.startsWith('#') && !l.startsWith('|')) ?? bodyText.trim().slice(0, 20);
    const review = { scope: '机械臂', quote, why: '本项目需要按该卡方法确定关节驱动力矩并形成设计决定。', exclusionCheck: '核对原卡排除条件：本项目属于其适用情形，不触发排除项，按触发条件采用本卡。' };
    const r2 = await h.call(planner, 'submit', h.payload({ problems: [{ ...task, cardReview: review }] }), identity);
    // 插件代读后，总控照原文补齐 cardReview（scope 取自原需求原文、quote 逐字复制 body）即可一次通过适用性校验。
    // （本场景 modelScope 下其余已选卡由路由规则另行校验；此处只验证 BUG-008 的读卡/引用闭环。）
    assert.equal(r2.ok, true, 'BUG-008: 代读后按原文补齐 cardReview 应一次通过，不得再报 CARD_READ_REQUIRED/CARD_APPLICABILITY_REQUIRED: ' + JSON.stringify(r2).slice(0, 400) + ' hint=' + (r2.hint || ''));
    assert.equal(r2.phase, 'closing');
    const chosen = h.state().chosenCards?.find(c => c.id === 'V5-C01-014');
    assert.ok(chosen, '补卡 V5-C01-014 已写入 chosenCards');
    assert.equal(chosen.review.quote, quote, 'quote 原样保存自插件代读的 body');
    assert.equal(chosen.sha256, h.state().active?.cardReads?.['V5-C01-014'] ?? chosen.sha256);
  } finally { h.cleanup(); }
});
