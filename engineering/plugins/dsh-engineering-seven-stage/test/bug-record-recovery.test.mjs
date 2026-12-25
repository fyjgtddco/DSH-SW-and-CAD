/**
 * bug-record-recovery.test.mjs — BUG记录.md 三个阻塞问题的回归测试（2026-12-20）
 *
 * BUG-001：工程分析插件状态目录错配（ENOENT）。
 *   ~/.dsh/.agent-presets/engineering/tools 不存在、环境变量未设置时，
 *   旧版 resolveWorkflowFile 仍返回不存在的安装路径；而门禁 CLI 把状态写在
 *   <仓库>/engineering/tools。修复后：安装副本 tools 不存在时，按 _root.py 的双指纹
 *   （mode_gate.py + workflow_gate.py）探测插件随包 tools / cwd 工程根。
 *
 * BUG-002：seven_stage 目录不自动创建。persist() 直接写临时文件会 ENOENT；
 *   修复后 persist 写前 mkdirSync(dirname, {recursive:true})。
 *
 * BUG-003：总控（planner）提交 2.1 编排后回合结束被宿主回收，
 *   旧代码 check(workerOf(planner), 'PROJECT_PARENT_UNAVAILABLE: design') 失败，
 *   因为 workerOf 只返回 {session} 轻量对象，不是宿主 startActivation 要求的在线 Agent。
 *   修复后：非总控角色在总控休眠时改挂到在线根会话（parent=root），
 *   宿主 startActivation 收到的 parent 必须是真实在线 Agent；worker 仍可正常 submit。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install, resolvePaths } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';

const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-record-'));
try {
  // ══ BUG-001：源码/仓库工程根探测 ══════════════════════════════════════════
  {
    const saved = {};
    for (const k of ['DSH_SEVEN_STAGE_WORKFLOW_FILE', 'DSH_STATE_DIR', 'DSH_ENGINEERING_ROOT', 'DSH_SEVEN_STAGE_STATE_DIR']) {
      saved[k] = process.env[k]; delete process.env[k];
    }
    const fakeHome = join(dir, 'fake-home');
    const oldHome = process.env.DSH_HOME; process.env.DSH_HOME = fakeHome;
    try {
      const r = resolvePaths({});
      assert.ok(r.workflowFile, 'BUG-001: 应该探测到仓库工程根的 workflow_state.json，而不是 undefined');
      assert.ok(!r.workflowFile.startsWith(fakeHome), 'BUG-001: 不得停留在不存在的安装副本路径: ' + r.workflowFile);
      assert.ok(r.stateDir && r.stateDir.endsWith('seven_stage'), 'BUG-001: stateDir 应来自 workflow 同级 seven_stage');
      process.env.DSH_STATE_DIR = join(dir, 'explicit-state');
      assert.equal(resolvePaths({}).workflowFile, join(dir, 'explicit-state', 'workflow_state.json'),
        'BUG-001: 显式 DSH_STATE_DIR 必须最先胜出（即使该目录尚未 init）');
      delete process.env.DSH_STATE_DIR;
    } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
      for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    }
  }

  // ══ BUG-002：seven_stage 目录不存在时 persist 自动创建 ════════════════════
  // ══ BUG-003：dispatch_failed + 总控休眠（不在 agents 注册表）→ design 仍可派工 ═
  {
    const fresh = join(dir, 'fresh-state');
    const stateDir = join(fresh, 'seven_stage');
    assert.equal(existsSync(stateDir), false, 'BUG-002: 起始状态目录不存在');
    const taskId = 'job', rootId = 'root';
    const workflowFile = join(fresh, 'workflow.json');
    mkdirSync(fresh, { recursive: true });
    writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
    const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我设计一个定位夹具。' }] }];
    const agents = new Map(), hooks = new Map(), spawned = [];
    function makeAgent(id, parentSession, header = {}) {
      const events = [];
      const a = { session: { id, header: { id, parentSession, ...header }, snapshotEvents: () => events, deriveMessages: () => id === rootId ? rootMessages : [] },
        events, status: 'running', followup: () => {}, steer: () => {} };
      agents.set(id, a); return a;
    }
    const root = makeAgent(rootId, null);
    const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session },
      sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
    let tool;
    // 复刻真实宿主 SubagentRuntime.startActivation 的在线 parent 校验
    //   （manager.ts: if (ctx.get('agents')?.get(spec.parent.id) !== spec.parent) throw UNAUTHORIZED）
    // 以及 manager 的 delegationDepth 约束：childDepth = delegationDepthOf(parent)+1，且须 <= maxDepth。
    const depthOf = a => a.session.header.delegationDepth ?? 0;
    install({ agents, engineeringStepMemory: memory, subagents: {
      async startActivation(spec) {
        assert.equal(agents.get(spec.parent.session.id), spec.parent, 'startActivation.parent 必须是在线 Agent 实例');
        const childDepth = depthOf(spec.parent) + 1;
        assert.ok(spec.maxDepth === undefined || childDepth <= spec.maxDepth, `delegation depth ${childDepth} exceeds maxDepth ${spec.maxDepth}`);
        const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', delegationDepth: childDepth });
        hooks.get('agent/created')({ agent: created });
        spawned.push({ id: spec.childId, provider: spec.provider, parent: spec.parent.session.id, depth: childDepth, maxDepth: spec.maxDepth });
        return { childId: spec.childId, result: Promise.resolve() };
      },
      async prompt() { throw Error('unexpected prompt in this scenario'); },
      listDescendants: async () => []
    }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);

    const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute(
      { taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);

    // BUG-002：stateDir 不存在时，start 的第一次 persist 必须自动建目录，不能 ENOENT。
    // start 由在线的 planner 子代理处理：先登记 planner（模拟已存在、但在 design 派工时会被回收）。
    const plannerId = 'planner-cold';
    const planner = makeAgent(plannerId, rootId, { origin: 'subagent', delegationDepth: 1, isSeeded: false });
    hooks.get('agent/created')({ agent: planner });
    const plannerSeed = { schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1,
      taskId, root: rootId, baselineVersion: '1', cards: [], workers: {}, results: {},
      baseline: { requirement: { id: 'raw', text: '帮我设计一个定位夹具。' }, depth: 'CAD', inputs: {} } };
    // 用 start 的等价路径触发 persist：直接把预置状态写到不存在的目录会先失败；
    // 这里改为调用一个会写状态文件的工具动作（messages 只读；status 对不存在的状态返回错误不写）。
    // 因此用 start 本身触发首次写入：
    mkdirSync(stateDir, { recursive: true }); rmSync(stateDir, { recursive: true, force: true });
    const started = await call(root, 'start', { requirementMessageId: 'raw' });
    assert.equal(started.ok, true, 'BUG-002: 目录不存在时 start 不得 ENOENT: ' + JSON.stringify(started).slice(0, 300));
    assert.equal(started.active.stepId, '1.1');
    assert.ok(existsSync(join(stateDir, taskId + '.expert.json')), 'BUG-002: persist 应自动创建 seven_stage 目录并写入状态');

    // 现在构造 BUG-003 现场：总控提交 2.1 后回合结束被宿主回收（从 agents 注册表消失），
    // 状态停在 dispatch_failed / active.role=design / lastError=PROJECT_PARENT_UNAVAILABLE: design。
    const st = JSON.parse(readFileSync(join(stateDir, taskId + '.expert.json'), 'utf8'));
    st.phase = 'dispatch_failed';
    st.lastError = 'PROJECT_PARENT_UNAVAILABLE: design';
    st.workers = { planner: plannerId };
    st.workerProviders = { [plannerId]: 'spawn' };
    st.cards = [{ id: 'armArchitectureTradeoff', role: 'design', problem: '机械臂构型取舍',
      outputs: [{ key: 'width', unit: 'mm', min: 1, max: 400 }],
      checks: [{ id: 'static', criterion: '静力校核满足' }], inputs: [], dependencies: [] }];
    st.active = { identity: { taskId, cardId: 'armArchitectureTradeoff', stepId: '2.2', baselineVersion: '1' },
      role: 'design', packet: { problem: '机械臂构型取舍', instructions: '按任务包作答' }, dependencies: [] };
    writeFileSync(join(stateDir, taskId + '.expert.json'), JSON.stringify(st));
    agents.delete(plannerId); // 总控回合结束，宿主回收：不在线了

    // 触发自愈：status 对 dispatch_failed 会自动重派（旧代码在这里再次 PROJECT_PARENT_UNAVAILABLE: design）
    const status = await call(root, 'status');
    assert.equal(status.ok, true, 'BUG-003: status 不应再抛错: ' + JSON.stringify(status).slice(0, 400));
    assert.equal(status.error, undefined, 'BUG-003: 不得再出现 PROJECT_PARENT_UNAVAILABLE: ' + String(status.error || status.lastError));
    assert.equal(status.phase, 'solving', 'BUG-003: 应已恢复为 solving');
    assert.equal(status.role, 'design');
    assert.equal(status.active.stepId, '2.2');
    assert.equal(status.lastError, undefined);
    // spawned[0] 是上面 start 派出的 1.1 planner；这里应新派 1 个 design worker = spawned[1]
    assert.equal(spawned.length, 2, '应新派一个 design worker');
    assert.equal(spawned[1].parent, rootId, '总控休眠时 design 改挂在线根会话');
    assert.equal(spawned[1].provider, 'spawn');
    assert.equal(spawned[1].depth, 1, '挂在 root 下时 delegationDepth=1');
    const after = JSON.parse(readFileSync(join(stateDir, taskId + '.expert.json'), 'utf8'));
    const designWorkerId = after.active.worker;
    assert.ok(designWorkerId && after.workers.design === designWorkerId);
    const design = agents.get(designWorkerId);
    assert.ok(design, 'design worker 应已创建并激活');
    const identity = after.active.identity;
    // 新 worker 的任务包与记忆应正确激活
    const readBack = await call(design, 'read', {}, identity);
    assert.equal(readBack.ok, true, 'design worker 应能读任务包: ' + JSON.stringify(readBack).slice(0, 200));
    assert.equal(readBack.packet.problem, '机械臂构型取舍');
    assert.ok(memory.isActive(design, identity), '新 design worker 的步骤记忆应 active 于当前 identity');
    // design 提交应被接受（closing），走 pendingClose 归档路径（这一步会写 seven_stage 归档文件）
    const payload = { parameters: { width: { value: 120, unit: 'mm' } }, recommendation: '选平行二指夹爪结构',
      calculations: '静态校核满足 50N', checks: [{ id: 'static', passed: true, evidence: '安全系数 2.1' }],
      basis: ['夹具设计手册'], unresolved: [] };
    const submitted = await call(design, 'submit', payload, identity);
    assert.equal(submitted.ok, true, 'design 提交应被接受: ' + JSON.stringify(submitted).slice(0, 300));
    assert.equal(submitted.phase, 'closing');
    assert.equal(submitted.done, true);

    // 补充：总控重新上线时，非总控角色仍优先挂在总控下（保持原拓扑），且 maxDepth=2 让 depth=2 合法。
    const st2 = JSON.parse(readFileSync(join(stateDir, taskId + '.expert.json'), 'utf8'));
    delete st2.pendingClose; delete st2.active;
    st2.phase = 'dispatch_failed';
    st2.cards = [{ id: 'armArchitectureTradeoff', role: 'design', problem: '构型复核',
      outputs: [{ key: 'width', unit: 'mm', min: 1, max: 400 }],
      checks: [{ id: 'static', criterion: '静力校核满足' }], inputs: [], dependencies: [] }];
    st2.active = { identity: { taskId, cardId: 'armArchitectureTradeoff', stepId: '3.1', baselineVersion: '1' },
      role: 'design', packet: { problem: '构型复核' }, dependencies: [] };
    delete st2.workers.design;
    writeFileSync(join(stateDir, taskId + '.expert.json'), JSON.stringify(st2));
    hooks.get('agent/created')({ agent: null }); // no-op guard for hosts that emit on startup
    const plannerLive = makeAgent(plannerId, rootId, { origin: 'subagent', delegationDepth: 1, isSeeded: false });
    const status2 = await call(root, 'status');
    assert.equal(status2.ok, true, JSON.stringify(status2).slice(0, 300));
    assert.equal(status2.phase, 'solving');
    assert.equal(spawned.length, 3, '应给 design 再派一个 worker（前一个已提交归档）');
    assert.equal(spawned[2].parent, plannerId, '在线总控在场时仍挂在总控下');
    assert.equal(spawned[2].depth, 2, '总控的子角色 delegationDepth=2');
    assert.equal(spawned[2].maxDepth, 2, 'maxDepth 必须允许 depth=2');
    void plannerLive; void plannerSeed;
  }
  console.log('PASS bug-record BUG-001/002/003 recovery');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
