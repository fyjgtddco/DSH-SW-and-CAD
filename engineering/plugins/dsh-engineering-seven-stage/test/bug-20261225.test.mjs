/**
 * bug-20261225.test.mjs — 会话回放 session-c8c23bc6 的撞墙点回归
 *
 * 覆盖：
 *   1. dataJson 末尾多写 } / ]（日志 44 次）→ 自动截掉多余闭合符并正常提交；
 *   2. dataJson 顶层对象闭合后又追加 ,"calculations":...（日志 10 次）→ 并回同一对象；
 *   3. 无法修复的畸形 dataJson → 返回 {ok:false,error:'EXPERT_DATA_JSON_INVALID',hint}，
 *      hint 带出错位置与片段，且子代理调用会写入 lastReject（含 count）；
 *   4. status 视图瘦身：cardSelection.selected 不再带 sha256/location 整卡对象，
 *      lastReject.cardBodies 只带摘要（bodyOmitted:true），落盘状态仍保留完整正文。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';

function makeHost() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261225-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const agents = new Map(), hooks = new Map(), spawned = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂。' }] }];
  function makeAgent(id, parentSession) {
    const a = { session: { id, header: { id, parentSession }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
      status: 'running', followup: () => {}, steer: () => {} };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
    async startActivation(spec) {
      const created = makeAgent(spec.childId, spec.parent.session.id);
      hooks.get('agent/created')?.({ agent: created });
      spawned.push(created);
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt() {}, listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const raw = async (a, action, dataJson, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson }, { agent: a })).text);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, taskId, stateDir, statePath, state, agents, hooks, root, call, raw, cleanup };
}

test('20261225 dataJson 末尾多写闭合符：自动截掉并提交成功', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const baseline = { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' };
    const good = { parameters: baseline, recommendation: '按确认条件形成结论', calculations: '核对记录', checks: [], basis: ['已确认基线'], unresolved: [] };
    // 现场形态：顶层对象闭合后又多写一个 }（或 ]）。
    const r = await host.raw(planner, 'submit', JSON.stringify(good) + '}', host.state().active.identity);
    assert.equal(r.ok, true, '多余闭合符应被自动容错: ' + JSON.stringify(r).slice(0, 300));
    assert.equal(r.phase, 'closing');
  } finally { host.cleanup(); }
});

test('20261225 dataJson 顶层对象闭合后又追加成员：并回同一对象后提交成功', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const baseline = { functions: ['演示'], boundaries: ['仅演示'], operatingConditions: ['室内'], acceptance: ['可演示'], depth: 'full' };
    // 现场形态：{"parameters":{...}}, "calculations":"...", "basis":[...]}（早闭合后追加成员）
    const malformed = '{"parameters":' + JSON.stringify(baseline) + '},'
      + '"recommendation":"按确认条件形成结论","calculations":"核对记录","checks":[],"basis":["已确认基线"],"unresolved":[]}';
    const r = await host.raw(planner, 'submit', malformed, host.state().active.identity);
    assert.equal(r.ok, true, '追加成员应被并回同一对象: ' + JSON.stringify(r).slice(0, 300));
    assert.equal(r.phase, 'closing');
  } finally { host.cleanup(); }
});

test('20261225 无法修复的 dataJson：回可操作 hint、不抛原始 JS 报错，并写入 lastReject', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const plannerId = host.state().workers.planner;
    const planner = host.agents.get(plannerId);
    const identity = host.state().active.identity;
    const bad = '{"parameters":{"a":1, "b": }'; // 语法错误，且无法靠去尾闭合符修复
    for (let i = 1; i <= 2; i++) {
      const r = await host.raw(planner, 'submit', bad, identity);
      assert.equal(r.ok, false);
      assert.equal(r.error, 'EXPERT_DATA_JSON_INVALID');
      assert.match(r.hint || '', /dataJson 不是合法 JSON/);
      assert.match(r.hint || '', /出错位置|开头/);
      assert.doesNotMatch(r.error, /Unexpected non-whitespace/);
      const rej = host.state().lastReject;
      assert.equal(rej?.error, 'EXPERT_DATA_JSON_INVALID');
      assert.match(rej?.hint || '', /dataJson/);
      assert.equal(rej?.count, i, '同一错误连续出现应累加 count');
    }
  } finally { host.cleanup(); }
});

test('20261225 status 只回摘要：cardSelection/lastReject.cardBodies 不带整卡与正文，落盘仍保留', async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const s = host.state();
    s.cardPlan = {
      expanded: true,
      selected: [{ id: 'V5-C01-021', title: '机器人系统接口', layer: '按需设计', why: '确定边界', sha256: 'a'.repeat(64), location: '5/x.md#L1', exclusionCheck: { huge: 'x'.repeat(4000) } }],
      excluded: [], pending: [], alternatives: [],
    };
    s.lastReject = { error: 'CARD_READ_REQUIRED', count: 1, hint: '补卡', cardBodies: [{ id: 'V5-C01-021', title: '机器人系统接口', layer: '按需设计', sha256: 'b'.repeat(64), location: '5/x.md#L1', body: '正文'.repeat(3000), alreadyRead: false }] };
    writeFileSync(host.statePath, JSON.stringify(s));
    const st = await host.call(host.root, 'status');
    assert.equal(st.cardSelection.selected[0].id, 'V5-C01-021');
    assert.equal(st.cardSelection.selected[0].title, '机器人系统接口');
    assert.equal(st.cardSelection.selected[0].sha256, undefined, 'status 不再暴露整卡 sha256 等大字段');
    assert.equal(st.cardSelection.selected[0].exclusionCheck, undefined);
    const b = st.lastReject.cardBodies[0];
    assert.equal(b.bodyOmitted, true);
    assert.equal(b.body, undefined, 'status 不再内联完整卡正文');
    assert.equal(b.bodyLength, 6000);
    assert.match(b.bodyPreview || '', /^正文/);
    // 落盘状态未被视图瘦身改动：完整正文仍在。
    assert.equal(host.state().lastReject.cardBodies[0].body.length, 6000);
    assert.ok(host.state().cardPlan.selected[0].sha256);
  } finally { host.cleanup(); }
});
