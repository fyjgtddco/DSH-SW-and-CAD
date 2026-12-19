import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStepMemory, apply as applyStepMemory } from '../lib/step-memory.js';

// 回归（2026-12-18 · BUG-001/002）：worker 冷恢复/唤醒消息从未被 admit，project() 把它们整条过滤掉，
//   模型只能反复复述旧题直至 EMPTY_RESPONSE。修复：agent/pre-step 认领消息时自动 admitPending。
const dir = mkdtempSync(join(tmpdir(), 'step-admit-'));
try {
  const events = [];
  const session = { id: 'logical-child', header: {}, snapshotEvents: () => events };
  const agent = { session };
  const ctx = { sessions: { get: () => session },
    sessionPersistence: { locate: () => ({ path: join(dir, 'x.jsonl') }) } };
  const key = { taskId: 'task', cardId: 'baseline', stepId: '1.1', baselineVersion: '1' };
  const api = createStepMemory(ctx);
  api.enroll(agent);
  api.activate(agent, { ...key, base: 'BASE', packet: '{"confirmedInputs":{}}', dependencies: [] });
  const input = { sessionId: 'logical-child', messages: [], tools: [] };
  const mk = (id, text, sourceKind, extra = {}) => ({ id, role: 'user',
    source: { kind: sourceKind }, content: [{ type: 'text', text }], ...extra });
  // ① 宿主侧 user 消息（subagents.prompt 冷恢复 / 唤醒文案投递）必须自动准入并出现在投影里。
  const wake = mk('msg-wake', '继续处理当前步骤 1.1 的任务包。请复用已确认输入并 submit。', 'user');
  events.push({ seq: 12, type: 'user/message', data: wake });
  assert.equal(api.admitPending(agent, wake), true);
  // project 投影出的 user 消息不带 id 字段，以文本内容判断已进入模型上下文。
  assert.ok(JSON.stringify(api.project(input).options.messages).includes('请复用已确认输入并 submit'), '准入后必须投影给模型');
  // ② 父代理转身消息（agent-message）同样准入。
  const relay = mk('msg-relay', '重要：这 3 题已作答回填，请以 status 为准推进。', 'agent-message');
  events.push({ seq: 13, type: 'user/message', data: relay });
  assert.equal(api.admitPending(agent, relay), true);
  const users = api.project(input).options.messages.filter(m => m.role === 'user');
  assert.equal(api.admitPending(agent, wake), true, '重复 admit 幂等');
  assert.ok(JSON.stringify(users).includes('请复用已确认输入并 submit'));
  assert.ok(JSON.stringify(users).includes('请以 status 为准推进'));
  // ③ 插件自身的唤醒文案 source=plugin:dsh-engineering-seven-stage 准入；UI 守卫催办/系统提醒不透传。
  assert.equal(api.admitPending(agent, mk('msg-plugin', '当前步已补齐真人确认的输入。', 'plugin:dsh-engineering-seven-stage')), true);
  assert.equal(api.admitPending(agent, mk('msg-guard', '你是建模子代理，继续调 sw_bridge。', 'plugin:dsh-engineering-ui')), false);
  assert.equal(api.admitPending(agent, mk('msg-ptc', '<system-reminder>...', 'ptc-mode')), false);
  // ④ 无效消息不写；非文本块的消息也不准入。
  assert.equal(api.admitPending(agent, { role: 'user', content: [{ type: 'text', text: 'x' }], source: { kind: 'user' } }), false);
  assert.equal(api.admitPending(agent, { id: 'not-user', role: 'assistant', content: [{ type: 'text', text: 'x' }], source: { kind: 'user' } }), false);
  assert.equal(api.admitPending(agent, { id: 'img', role: 'user', content: [{ type: 'image', data: 'x' }], source: { kind: 'user' } }), false);
  assert.equal(api.admitPending(agent, null), false);
  // ⑤ 未注册的会话/非 active 步骤不写状态。
  assert.equal(api.admitPending({ session: { id: 'stranger' } }, mk('stranger-msg', 'x', 'user')), false);
  const closed = createStepMemory({ sessions: { get: () => ({ id: 'other' }) },
    sessionPersistence: { locate: () => ({ path: join(dir, 'other.jsonl') }) } });
  assert.equal(closed.admitPending({ session: { id: 'other' } }, mk('m1', 'x', 'user')), false);
  // ⑥ 真实接线：apply(ctx) 必须注册 agent/pre-step 钩子，冷恢复/唤醒消息在先于模型请求前被准入。
  const hooked = [];
  const fakeLlm = { stream: () => {}, prepareCall: async () => ({}) };
  let provided = null, guardFn = null;
  const wiredEvents = [];
  const realSession = { id: 'wired', header: {}, snapshotEvents: () => wiredEvents };
  const realAgent = { session: realSession };
  const realCtx = {
    llm: fakeLlm,
    sessions: { get: id => (id === 'wired' ? realSession : undefined) },
    sessionPersistence: { locate: () => ({ path: join(dir, 'wired.jsonl') }) },
    tools: { guard: fn => { guardFn = fn; } },
    provide: (name, value) => { if (name === 'engineeringStepMemory') provided = value; },
    on: (name, fn) => { hooked.push([name, fn]); },
    effect: fn => fn(),
  };
  applyStepMemory(realCtx);
  assert.ok(provided, 'apply() 必须 provide engineeringStepMemory');
  assert.equal(typeof guardFn, 'function', 'apply() 必须注册工具守卫');
  const pre = hooked.find(([n]) => n === 'agent/pre-step');
  assert.ok(pre, 'apply() 必须注册 agent/pre-step 监听器');
  provided.enroll(realAgent);
  provided.activate(realAgent, { taskId: 't2', cardId: 'baseline', stepId: '1.1', baselineVersion: '1', base: 'B', packet: '{}', dependencies: [] });
  const wired = mk('wired-msg', '请复用已确认输入并 submit。', 'user');
  wiredEvents.push({ seq: 2, type: 'user/message', data: wired });
  let nextCalled = 0;
  const decision = await pre[1]({ agent: realAgent, messages: [wired, mk('ptc-x', '<system-reminder>', 'ptc-mode'), mk('guard-x', '你是建模子代理', 'plugin:dsh-engineering-ui')] },
    () => { nextCalled++; return Promise.resolve({ kind: 'enter' }); });
  assert.equal(nextCalled, 1, '必须调用 next() 不阻断宿主');
  assert.deepEqual(decision, { kind: 'enter' });
  const projected = JSON.stringify(provided.project({ sessionId: 'wired', messages: [], tools: [] }).options.messages);
  assert.ok(projected.includes('请复用已确认输入并 submit'), 'pre-step 认领的 user 消息必须被准入并投影');
  assert.ok(!projected.includes('你是建模子代理'), 'UI 守卫催办不得进入投影');
  assert.ok(!projected.includes('<system-reminder>'), '系统提醒不得进入投影');
  // 传递给 next 之前的决策与后续异常均不影响宿主：钩子内部已吞掉异常。
  let threw = false;
  const badNext = await pre[1]({ agent: { session: { id: 'unknown' } }, messages: [wired] }, () => { threw = true; return Promise.resolve('pass'); });
  assert.equal(threw, true, '未纳管会话仍必须放行');
  console.log('PASS step-memory admitPending + pre-step hook wiring');
} finally { rmSync(dir, { recursive: true, force: true }); }
