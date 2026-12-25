/**
 * bug-20261225-round3.test.mjs — 第三批修复回归（BUG-03/07/08 收尾）
 *
 *   BUG-03：* .expert.json 主状态文件瘦身：active/lastReject.cardBodies 与 recall 完整数据外置到
 *           <taskId>.expert.payload.json；主文件保留 recall 摘要（examples:[] omitted:true）；
 *           load() 读回时还原完整 recall / cardBodies，内部逻辑无感。
 *   BUG-07：首次派生撞宿主 exact live caller 校验失败、第 2 次成功 → lastDispatch.firstAttemptRejected=true，
 *           lastDispatchFailure 保留 lastAttemptError/recoveredAttempt；短退避不拖满默认间隔。
 *   BUG-08：route 连续被拒达 ROUTE_REJECT_CAP 后不再原地无限重排：phase=returned、routeOverflow 带
 *           未决清单；replan 可清零预算并恢复 route 步骤。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeHost({ activateLine = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261225r3-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const agents = new Map(), hooks = new Map(), spawned = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂。' }] }];
  function makeAgent(id, parentSession, header = {}) {
    const a = { session: { id, header: { id, parentSession, ...header }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
      status: 'running', followup: () => {}, steer: () => {} };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  const activate = activateLine ? async spec => {
    const r = await activateLine({ spec, agents, spawned, hooks, makeAgent });
    if (r) return r;
    const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', isSeeded: false });
    hooks.get('agent/created')?.({ agent: created });
    spawned.push(created);
    return { childId: spec.childId, result: Promise.resolve() };
  } : async spec => {
    const created = makeAgent(spec.childId, spec.parent.session.id, { origin: 'subagent', isSeeded: false });
    hooks.get('agent/created')?.({ agent: created });
    spawned.push(created);
    return { childId: spec.childId, result: Promise.resolve() };
  };
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
    startActivation: activate,
    async prompt() {}, listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, taskId, stateDir, statePath, state, agents, hooks, spawned, root, call, cleanup };
}

test('BUG-03 主状态文件不再内联 cardBodies/recall 完整数据，payload 伴随文件保存并在 load 时还原', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const sp = host.statePath;
    const s = host.state();
    const big = 'X'.repeat(30000);
    s.active.cardBodies = [{ id: 'V5-C01-014', title: 'x', layer: '按需设计', sha256: 'a'.repeat(64), location: 'x', body: big }];
    s.active.packet = { ...(s.active.packet || {}), recall: [{ layer: '基础原则', count: 90, examples: [{ id: 'a', title: 't', reason: 'r' }] }] };
    s.cardPlan = { recall: [{ layer: '基础原则', count: 90, examples: [{ id: 'a' }] }], selected: [], excluded: [], pending: [], alternatives: [] };
    writeFileSync(sp, JSON.stringify(s));
    const planner = host.agents.get(s.workers.planner);
    const identity = s.active.identity;
    const bad = await host.call(planner, 'submit', { parameters: { functions: ['x'] }, checks: [], calculations: '', basis: [] }, identity);
    assert.equal(bad.ok, false);
    const files = readdirSync(host.stateDir).filter(n => n.startsWith('job.expert'));
    assert.ok(files.includes('job.expert.payload.json'), '应生成 payload 伴随文件: ' + files);
    const main = host.state();
    assert.equal(main.active.cardBodies, undefined, '主状态不再内联 active.cardBodies');
    assert.ok(Array.isArray(main.active?.packet?.recall), '主状态保留 recall 摘要数组');
    assert.equal(main.active.packet.recall[0].examples.length, 0, '主状态 recall examples 摘要为空');
    assert.equal(main.active.packet.recall[0].omitted, true);
    assert.equal(main.active.packet.recallRef, 'payload');
    assert.equal(main.lastReject?.cardBodies, undefined, '主状态 lastReject 不再内联 cardBodies');
    const payload = JSON.parse(readFileSync(join(host.stateDir, 'job.expert.payload.json'), 'utf8'));
    assert.equal(payload.activeCardBodies[0].body.length, 30000);
    assert.equal(payload.lastRejectCardBodies[0].body.length, 30000);
    assert.equal(payload.packetRecall[0].examples[0].id, 'a');
    assert.ok(statSync(sp).size < 30000, '主状态文件应远小于原始 60KB+，实际 ' + statSync(sp).size);
    // load() 还原：read 动作返回完整 packet.recall
    const rule = await host.call(planner, 'read', {}, identity);
    assert.equal(rule.ok, true, JSON.stringify(rule).slice(0, 300));
    assert.equal(rule.packet?.recall?.[0]?.examples?.[0]?.id, 'a', 'load 后 packet.recall 完整还原');
  } finally { host.cleanup(); }
});

test('BUG-07 首次派生撞 exact live caller 失败、第 2 次成功：lastDispatch 标 firstAttemptRejected 且短退避', async () => {
  let fails = 1;
  const host = makeHost({ activateLine: async () => {
    if (fails > 0) { fails--; const e = Error('subagent tree access requires the exact live caller'); throw e; }
    return null;
  } });
  try {
    const t0 = Date.now();
    const r = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    assert.equal(r.lastDispatch?.dispatched, true);
    assert.equal(r.lastDispatch?.attempt, 2);
    assert.equal(r.lastDispatch?.firstAttemptRejected, true, '首次被拒应如实标记');
    assert.match(r.lastDispatch?.lastAttemptError || '', /exact live caller/);
    assert.equal(r.lastDispatchFailure?.recoveredAttempt, 2);
    assert.ok(Date.now() - t0 < 400, '短退避不应拖慢到秒级');
  } finally { host.cleanup(); }
});

test('BUG-08 route 连续被拒达上限转 returned 并给出未决清单；replan 清零预算并恢复 route 步骤', async () => {
  process.env.DSH_EXPERT_ROUTE_CAP = '3';
  // 重新 import 才能读到新的 ROUTE_REJECT_CAP 常量（ESM 模块缓存）。
  const { install: install2 } = await import('../lib/index.js?r3cap=' + Date.now());
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const sp = host.statePath;
    const s = host.state();
    // 手工把任务推进到 route/planner，带齐通过身份校验与 startRoute 所需的最小结构。
    s.phase = 'solving';
    s.baseline = { ...s.baseline, frozen: { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full', requirement: s.baseline.requirement }, depth: 'full' };
    s.startupApproval = { messageId: 'ans', question: 'q', actor: 'root', planner: s.workers.planner, result: 'r' };
    s.libraryVersion = 1;
    s.cardPlan = { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredChecks: [] };
    s.active = { identity: { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' }, role: 'planner', worker: s.workers.planner, packet: {}, dependencies: [] };
    writeFileSync(sp, JSON.stringify(s));
    const planner = host.agents.get(s.workers.planner);
    const identity = s.active.identity;
    for (let i = 1; i <= 3; i++) {
      const r = await host.call(planner, 'submit', { problems: [{ id: 'bad', role: 'review' }] }, identity);
      assert.equal(r.ok, false);
      if (i < 3) assert.equal(host.state().phase, 'solving', '未达上限仍为 solving');
    }
    const st = host.state();
    assert.equal(st.phase, 'returned', '达上限应转 returned');
    assert.equal(st.routeOverflow?.reason, 'ROUTE_REJECT_CAP_EXCEEDED');
    assert.equal(st.routeOverflow?.attempts, 3);
    assert.ok(Array.isArray(st.routeOverflow?.unresolved) && st.routeOverflow.unresolved.length >= 1);
    assert.match(st.lastError, /ROUTE_REJECT_CAP_EXCEEDED/);
    const view = await host.call(host.root, 'status');
    assert.equal(view.nextAction, 'replan');
    assert.equal(view.routeOverflow?.reason, 'ROUTE_REJECT_CAP_EXCEEDED');
    // 达上限后 dispatch 不应自动换人重试（retireRejectedController 被禁用）
    const before = st.workers.planner;
    await host.call(host.root, 'dispatch');
    assert.equal(host.state().workers.planner, before, 'over flow 后不自动换人重试');
    // replan 清零预算并恢复 route 步骤
    const rp = await host.call(host.root, 'replan');
    assert.equal(rp.ok, true, JSON.stringify(rp).slice(0, 300));
    const st2 = host.state();
    assert.equal(st2.routeOverflow, undefined, 'replan 清零 routeOverflow');
    assert.equal(st2.routeRejects, undefined, 'replan 清零 routeRejects');
    assert.equal(st2.phase, 'solving');
    assert.equal(st2.active?.identity?.cardId, 'route', 'replan 后恢复 route 步骤');
  } finally { delete process.env.DSH_EXPERT_ROUTE_CAP; host.cleanup(); }
});
