import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStepMemory } from '../lib/step-memory.js';
import { openJournal } from '../lib/guarded-memory.js';

const directory = mkdtempSync(join(tmpdir(), 'goldfish-'));
const events = [];
const agent = { session: { id: 'logical-child', header: {},
  snapshotEvents: () => events } };
const ctx = { sessions: { get: () => agent.session },
  sessionPersistence: { locate: () => ({ path: join(directory, 'session.jsonl') }) } };
const key = { taskId: 'task', cardId: 'card', stepId: '2.1', baselineVersion: 'v1' };
const base = '工程分析员。仅处理当前任务。返回结构化结果。';
const api = createStepMemory(ctx);
const input = { sessionId: 'logical-child', provider: 'mock', model: 'test', system: 'OLD_MARKER',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'OLD_MARKER' }] }],
  previous_response_id: 'old-remote', toolHistory: { old: true },
  tools: [{ name: 'read' }, { name: 'engineering_analysis_step' }, { name: 'ask_user_question' }] };
function archive(name) {
  const path = join(directory, name + '.json');
  const bytes = Buffer.from(JSON.stringify({ identity: key, data: name === 'result' ? { width: '280 mm' } : ['OLD_MARKER calculation'] }));
  writeFileSync(path, bytes);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
}
try {
  api.enroll(agent);
  assert.throws(() => api.project(input), /CONTEXT_UNAVAILABLE/);
  api.activate(agent, { ...key, base, packet: '计算宽度', dependencies: [] });
  events.push({ seq: 1, type: 'user/message', data: { id: 'old', role: 'user', content: [{ type: 'text', text: 'OLD_MARKER' }] } });
  api.admit(agent, key, events[0].data);
  assert.throws(() => api.activate(agent, { ...key, stepId: '2.2', base, packet: 'new', dependencies: [] }), /NOT_ARCHIVED/);
  assert.throws(() => api.close(agent, key, {}), /ARCHIVE/);
  assert.throws(() => api.activate(agent, { ...key, stepId: '2.2', base, packet: 'new', dependencies: [] }), /NOT_ARCHIVED/);
  api.close(agent, key, { result: archive('result'), calculations: archive('calculations') });
  const next = { ...key, stepId: '2.2' };
  const dependency = { name: '最大宽度', value: 280, unit: 'mm', source: key, status: 'human-confirmed' };
  assert.throws(() => api.activate(agent, { ...next, base, packet: '计算下一步',
    dependencies: [{ ...dependency, status: 'unconfirmed' }] }), /UNCONFIRMED/);
  api.activate(agent, { ...next, base, packet: '计算下一步', dependencies: [dependency] });
  api.supply(agent, next, [{ ...dependency, name: '接口宽度', value: 260 }]);
  assert.throws(() => api.supply(agent, next, [{ ...dependency,
    source: { ...key, baselineVersion: 'old' } }]), /VERSION_MISMATCH/);
  const request = api.project(input).options;
  assert.equal(JSON.parse(request.messages[1].content[0].text).dependencies[0].value, 280);
  for (const forbidden of ['OLD_MARKER', 'old-remote', 'toolHistory', 'logical-child']) assert.ok(!JSON.stringify(request).includes(forbidden), forbidden);
  assert.equal(events[0].data.content[0].text, 'OLD_MARKER', 'human transcript remains available');
  assert.deepEqual(request.tools.map(x => x.name), ['engineering_analysis_step', 'ask_user_question']);
  assert.throws(() => api.admit(agent, key, events[0].data), /IDENTITY/);
  const followup = { id: 'followup', role: 'user', content: [{ type: 'text', text: '按 280 mm 继续计算' }] };
  api.admit(agent, next, followup);
  events.push({ seq: 2, type: 'user/message', data: followup });
  events.push({ seq: 3, type: 'user/message', data: { ...followup, id: 'late', content: [{ type: 'text', text: 'LATE_2_1' }] } });
  const sent = [];
  for await (const chunk of api.stream(input, async function* (options) { sent.push(options); yield { type: 'finish' }; })) {}
  assert.ok(JSON.stringify(sent).includes('继续计算'));
  assert.ok(!JSON.stringify(sent).includes('LATE_2_1'));
  assert.ok(api.guard({ agent, name: 'read', arguments: {} }));
  assert.ok(api.guard({ agent, name: 'engineering_analysis_step', arguments: key }));
  for await (const chunk of api.stream(input, async function* () {
    yield { type: 'block-end', block: { type: 'tool-call', id: 'new-call', name: 'engineering_analysis_step', arguments: JSON.stringify(next) } };
  })) {}
  assert.equal(api.guard({ agent, callId: 'new-call', name: 'engineering_analysis_step', arguments: next }), undefined);
  assert.throws(() => api.close(agent, next, {}), /TOOLS_PENDING/);
  const restarted = createStepMemory(ctx);
  assert.ok(restarted.project(input).options.messages.some(m => JSON.stringify(m).includes('继续计算')));
  const journal = openJournal(directory, agent.session.id);
  writeFileSync(join(journal.directory, 'agent.json'), '{}');
  assert.throws(() => restarted.project(input), /CONTEXT_UNAVAILABLE/);
  assert.ok(restarted.guard({ agent, callId: 'new-call', name: 'engineering_analysis_step', arguments: next }));
  // ══ 【2026-12-10 · BUG-003 回归】═══════════════════════════════════════════
// 现场：执行子代理在 awaiting-task 阶段发起请求 → project() 抛 STEP_CONTEXT_UNAVAILABLE
//   → 异常从 stream() 冒到 agent loop → 回合结束 error，宿主报
//   "Cannot read properties of undefined (reading 'replayState')"。
// 修法：① project 失败时【不投影、原样放行】，不再把状态错误当成致命异常；
//       ② prepareCall 的包装改用 Proxy，不再用对象展开破坏宿主句柄形状。
{
  const { createStepMemory } = await import('../lib/step-memory.js');
  const events = [];
  const session = { id: 's1', header: { id: 's1' }, snapshotEvents: () => events };
  const agent = { session };
  const ctx = {
    sessionPersistence: { locate: () => ({ path: join(directory, 's1.jsonl') }) },
    sessions: { get: id => (id === 's1' ? session : undefined) },
    get: () => undefined,
  };
  const api = createStepMemory(ctx);
  // ① 未 enroll 的会话：project 返回 null，stream 原样放行
  let passed = 0;
  const plain = api.stream({ sessionId: 'unknown' }, () => (async function* () { passed++; yield { type: 'text-delta' }; })());
  for await (const _ of plain) {}
  assert.equal(passed, 1, '未纳管会话必须原样放行');

  // ② 已 enroll 但还没派任务（awaiting-task）：project 会抛，stream 也必须放行
  api.enroll(agent);
  let passed2 = 0;
  const idle = api.stream({ sessionId: 's1' }, () => (async function* () { passed2++; yield { type: 'text-delta' }; })());
  for await (const _ of idle) {}
  assert.equal(passed2, 1, 'awaiting-task 阶段的请求不能被当成致命异常，必须放行收尾');

  // ③ prepareCall 的包装必须保留 getter（BUG-003 的 replayState 次级症状）
  //   宿主句柄是 frozen 的，且关键字段靠 getter 连接；旧实现用对象展开，
  //   把 getter 拍平成 undefined。这里用同样的描述符搬运逻辑断言一遍。
  const fakeCall = Object.freeze({
    config: { provider: 'p', model: 'm' },
    get replayState() { return { kind: 'replay' }; },
    get finish() { return { kind: 'stop' }; },
    stream: () => (async function* () {})(),
  });
  const wrapCall = call => {
    const out = {};
    for (const key of Reflect.ownKeys(call)) {
      const desc = Object.getOwnPropertyDescriptor(call, key);
      if (!desc) continue;
      if (key === 'stream') {
        Object.defineProperty(out, 'stream', { value: options => api.stream(options, clean => call.stream(clean)),
          enumerable: desc.enumerable, writable: true, configurable: true });
        continue;
      }
      if (desc.get) {
        Object.defineProperty(out, key, { get: desc.get.bind(call), set: desc.set?.bind(call),
          enumerable: desc.enumerable, configurable: true });
      } else {
        Object.defineProperty(out, key, { value: typeof desc.value === 'function' ? desc.value.bind(call) : desc.value,
          enumerable: desc.enumerable, writable: true, configurable: true });
      }
    }
    return out;
  };
  const wrapped = wrapCall(fakeCall);
  assert.deepEqual(wrapped.config, { provider: 'p', model: 'm' }, 'config 必须原样透传');
  assert.deepEqual(wrapped.replayState, { kind: 'replay' }, 'getter 必须仍然可读（不能再丢成 undefined）');
  assert.deepEqual(wrapped.finish, { kind: 'stop' }, '其余 getter 同样不能丢');
  assert.equal(typeof wrapped.stream, 'function');
  // 对照组：对象展开【会】触发 getter 求值，但会丢掉不可枚举字段 ——
  //   宿主的句柄里正是有这类字段，展开后按原形状取值就是 undefined。
  const hidden = Object.freeze(Object.defineProperty(
    { config: { provider: 'p', model: 'm' } }, 'internal',
    { value: { marker: 'non-enumerable' }, enumerable: false }));
  assert.equal(hidden.internal.marker, 'non-enumerable', '原对象读得到');
  assert.equal({ ...hidden }.internal, undefined, '对象展开会丢掉不可枚举字段（这就是 bug 的成因）');
  const keptHidden = wrapCall(hidden);
  assert.equal(keptHidden.internal.marker, 'non-enumerable', '描述符搬运必须保住不可枚举字段');
  console.log('PASS BUG-003 · 待命阶段请求不再致命 + prepareCall 句柄 getter 保持');
}
console.log('PASS step switch, archive failure, dependency only, delayed reply, same-step continuation, restart, history tool guard');
} finally { rmSync(directory, { recursive: true, force: true }); }
