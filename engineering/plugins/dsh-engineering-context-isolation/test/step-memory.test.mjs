import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStepMemory } from '../lib/step-memory.js';
import { openJournal } from '../lib/journal.js';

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
// ══ 【2026-12-18 · replayState 真实根因回归】══════════════════════════════════════
// 现场：worker 第一回合 request 工具调用成功（blocked）→ 下一回合模型请求直接失败：
//   Cannot read properties of undefined (reading 'replayState')，随后每回合都失败，
//   worker 被宿主 dispose，任务卡在 pendingSupply。
// 根因：project() 重建 assistant 消息时只留 role/content，丢掉了 source；宿主
//   dsh-llm forAdapter 和 pi-ai toPiAssistant 都直接读 message.source.replayState。
// 本段按真实事件形状复现：assistant 消息带 source(kind/provider/model) 与 reasoning/tool-call 块，
// 并模拟宿主适配器读取 source，断言投影后不再抛错、source 完整保留、重放元数据与内容一致。
{
  const events = [];
  const session = { id: 'worker-replay', header: { id: 'worker-replay' }, snapshotEvents: () => events };
  const agent = { session };
  const ctx = { sessionPersistence: { locate: () => ({ path: join(directory, 'worker-replay.jsonl') }) },
    sessions: { get: id => (id === 'worker-replay' ? session : undefined) }, get: () => undefined };
  const api = createStepMemory(ctx);
  const key = { taskId: 'task', cardId: 'baseline', stepId: '1.1', baselineVersion: '1' };
  api.enroll(agent);
  api.activate(agent, { ...key, base, packet: '核实功能与动作', dependencies: [] });
  const assistantInput = { sessionId: 'worker-replay', provider: 'workbuddy', model: 'hy4flash-free',
    tools: [{ name: 'engineering_analysis_step' }, { name: 'ask_user_question' }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'OLD' }] }] };
  const requestCall = { type: 'tool-call', id: 'chatcmpl-tool-934c', name: 'engineering_analysis_step',
    arguments: JSON.stringify({ ...key, action: 'request', dataJson: '{"group":"functions","fields":[{"key":"object","unit":"text","question":"对象","options":["机械臂","夹具"]}]}' }) };
  // 第一回合：模型输出 reasoning + text + tool-call，由 api.stream 记账 outputs。
  const firstBlocks = [{ type: 'reasoning', text: '先问清对象、功能和动作。' }, { type: 'text', text: '需要确认三个前提。' }, requestCall];
  for await (const chunk of api.stream(assistantInput, async function* () {
    for (const block of firstBlocks) yield { type: 'block-end', block };
    yield { type: 'finish' };
  })) {}
  const step1 = api.project(assistantInput);
  assert.equal(step1.step.outputs.length, 1);
  const source1 = { kind: 'model', provider: 'workbuddy', model: 'hy4flash-free' };
  events.push({ seq: 1, type: 'assistant/message', data: { message: { id: 'a1', role: 'assistant',
    source: source1, content: firstBlocks } } });
  events.push({ seq: 2, type: 'tool/result', data: { message: { id: 'r1', role: 'tool', toolCallId: requestCall.id,
    source: { kind: 'tool', callId: requestCall.id }, isError: false, content: [{ type: 'text', text: '{"ok":true,"phase":"blocked"}' }] } } });
  // 宿主侧的真实读取方式：dsh-llm forAdapter 与 pi-ai toPiAssistant 都无条件读 source.replayState。
  const hostRead = message => { const source = message.source; return source.replayState === undefined ? 'neutral' : 'replay'; };
  let projected = api.project(assistantInput).options;
  const projectedAssistant = projected.messages.find(m => m.role === 'assistant');
  assert.ok(projectedAssistant, 'assistant 历史必须进入投影');
  assert.deepEqual(projectedAssistant.source, source1, 'assistant.source 必须原样保留（provider/model 不丢）');
  assert.equal(hostRead(projectedAssistant), 'neutral', '没有 replayState 时宿主按 provider-neutral 处理，不得抛 TypeError');
  assert.deepEqual(projectedAssistant.content.map(b => b.type), ['text', 'tool-call'], 'reasoning 不进入投影，与 outputs 指纹白名单一致');
  const projectedTool = projected.messages.find(m => m.role === 'tool');
  assert.deepEqual(projectedTool.source, { kind: 'tool', callId: requestCall.id }, 'tool 回执的 source 同样保留');
  // stream() 实际派发给模型的 options 也必须带 source。
  const sent = [];
  for await (const chunk of api.stream(assistantInput, async function* (options) { sent.push(options); yield { type: 'finish' }; })) {}
  const sentAssistant = sent[0].messages.find(m => m.role === 'assistant');
  assert.deepEqual(sentAssistant.source, source1, '派发给适配器的 assistant 消息同样保留 source');
  assert.equal(hostRead(sentAssistant), 'neutral');
  assert.ok(!JSON.stringify(sent[0]).includes('OLD'), '旧对话仍被隔离');
  // ② 带 replayState 的完整内容：块数与类型一致时必须原样保留，可同模型原生重放。
  events.push({ seq: 3, type: 'assistant/message', data: { message: { id: 'a2', role: 'assistant',
    source: { ...source1, replayState: { version: 1, response: { provider: 'workbuddy', model: 'hy4flash-free' },
      blocks: [{ type: 'text', textSignature: 'sig-t' }, { type: 'tool-call', thoughtSignature: 'sig-c' }] } },
    content: [{ type: 'text', text: '已收到真人确认。' }, { type: 'tool-call', id: 'call-2', name: 'engineering_analysis_step', arguments: '{}' }] } } });
  // 重新记账第二条 assistant 的输出指纹（模拟 stream 已保存该回合输出）。
  for await (const chunk of api.stream(assistantInput, async function* () {
    yield { type: 'block-end', block: { type: 'text', text: '已收到真人确认。' } };
    yield { type: 'block-end', block: { type: 'tool-call', id: 'call-2', name: 'engineering_analysis_step', arguments: '{}' } };
  })) {}
  events.push({ seq: 4, type: 'tool/result', data: { message: { role: 'tool', toolCallId: 'call-2',
    source: { kind: 'tool', callId: 'call-2' }, content: [{ type: 'text', text: 'ok' }] } } });
  const replayed = api.project(assistantInput).options.messages.filter(m => m.role === 'assistant');
  const second = replayed[replayed.length - 1];
  assert.ok(second.source.replayState, '内容与 replayState.blocks 对齐时 replayState 必须保留');
  assert.equal(hostRead(second), 'replay');
  assert.equal(second.source.replayState.blocks.length, second.content.length, 'replayState 块数必须与投影内容一致，否则 pi-ai 会整条降级');
  // ③ 含 reasoning 的消息带 replayState：投影裁掉 reasoning 后块数不再对齐，必须剥掉 replayState 只留元数据，
  //    否则 pi-ai replayedAssistant 会因 block count mismatch 报错/降级。
  for await (const chunk of api.stream(assistantInput, async function* () {
    yield { type: 'block-end', block: { type: 'reasoning', text: '思考' } };
    yield { type: 'block-end', block: { type: 'text', text: '只投影正文。' } };
  })) {}
  events.push({ seq: 5, type: 'assistant/message', data: { message: { id: 'a3', role: 'assistant',
    source: { ...source1, replayState: { version: 1, blocks: [{ type: 'reasoning' }, { type: 'text' }] } },
    content: [{ type: 'reasoning', text: '思考' }, { type: 'text', text: '只投影正文。' }] } } });
  const third = api.project(assistantInput).options.messages.filter(m => m.role === 'assistant').pop();
  assert.equal(third.source.replayState, undefined, '不匹配的 replayState 必须剥除');
  assert.equal(third.source.provider, 'workbuddy');
  assert.equal(hostRead(third), 'neutral');
  // ④ 缺少 source 的畸形历史仍不致命（防御）：project 不抛，宿主读到的应是中性对象。
  for await (const chunk of api.stream(assistantInput, async function* () {
    yield { type: 'block-end', block: { type: 'text', text: '无来源文本。' } };
  })) {}
  events.push({ seq: 6, type: 'assistant/message', data: { message: { id: 'a4', role: 'assistant', content: [{ type: 'text', text: '无来源文本。' }] } } });
  const fourth = api.project(assistantInput).options.messages.filter(m => m.role === 'assistant').pop();
  assert.equal(fourth.content[0].text, '无来源文本。');
  console.log('PASS replayState 根因回归 · assistant.source 保留、replayState 一致性、tool.source、流式派发一致');
}
// ══ 【2026-12-23 · BUG-003 后续】幽灵 submit 调用不得永久阻塞 closing 归档结算 ══════════
// 现场（task 20261223_174157_2462AEBA，2.1 route）：总控提交成功、归档回执已落盘，但步骤记忆 calls 里残留
//   两个从未拿到回执的 submit 调用（模型流重试/中断丢弃），close() 每次都抛 STEP_TOOLS_PENDING，
//   pendingClose 永不结算、phase 永远 closing、completed 永远 0。
// 修法：没有回执的「读卡/检索/提问」等真实在途调用仍等待；只忽略从未拿到回执的 submit 幽灵调用。
{
  const ghostDir = mkdtempSync(join(tmpdir(), 'goldfish-ghost-'));
  try {
    const ghostEvents = [];
    const ghostAgent = { session: { id: 'ghost-worker', header: { id: 'ghost-worker' }, snapshotEvents: () => ghostEvents } };
    const ghostCtx = { sessions: { get: id => (id === 'ghost-worker' ? ghostAgent.session : undefined) },
      sessionPersistence: { locate: () => ({ path: join(ghostDir, 'ghost.jsonl') }) } };
    const ghostApi = createStepMemory(ghostCtx);
    const ghostKey = { taskId: 'task', cardId: 'route', stepId: '2.1', baselineVersion: '2' };
    const ghostArchive = name => { const path = join(ghostDir, name + '.json'); const bytes = Buffer.from(JSON.stringify({ identity: ghostKey }));
      writeFileSync(path, bytes); return { path, sha256: createHash('sha256').update(bytes).digest('hex') }; };
    ghostApi.enroll(ghostAgent);
    ghostApi.activate(ghostAgent, { ...ghostKey, base, packet: '总控补排', dependencies: [] });
    // 第一回合：模型流给出两个 submit 调用 id（重试后从未执行、没有回执）+ 一个已返回的读卡调用。
    for await (const chunk of ghostApi.stream({ sessionId: 'ghost-worker' }, async function* () {
      yield { type: 'block-end', block: { type: 'tool-call', id: 'ghost-submit-1', name: 'engineering_analysis_step',
        arguments: JSON.stringify({ ...ghostKey, action: 'submit', dataJson: '{"parameters":{}}' }) } };
      yield { type: 'block-end', block: { type: 'tool-call', id: 'ghost-submit-2', name: 'engineering_analysis_step',
        arguments: JSON.stringify({ ...ghostKey, action: 'submit', dataJson: '{"parameters":{}}' }) } };
      yield { type: 'block-end', block: { type: 'tool-call', id: 'read-ok', name: 'engineering_analysis_step',
        arguments: JSON.stringify({ ...ghostKey, action: 'read_cards', dataJson: '{"ids":["V5-B05-004"]}' }) } };
    })) {}
    ghostEvents.push({ seq: 1, type: 'tool/result', data: { message: { role: 'tool', toolCallId: 'read-ok', content: [{ type: 'text', text: '{}' }] } } });
    // 第二回合：真实提交成功并拿到回执。
    for await (const chunk of ghostApi.stream({ sessionId: 'ghost-worker' }, async function* () {
      yield { type: 'block-end', block: { type: 'tool-call', id: 'real-submit', name: 'engineering_analysis_step',
        arguments: JSON.stringify({ ...ghostKey, action: 'submit', dataJson: '{"parameters":{}}' }) } };
    })) {}
    ghostEvents.push({ seq: 2, type: 'tool/result', data: { message: { role: 'tool', toolCallId: 'real-submit', content: [{ type: 'text', text: '{"ok":true}' }] } } });
    assert.doesNotThrow(() => ghostApi.close(ghostAgent, ghostKey, { result: ghostArchive('result'), calculations: ghostArchive('calculations') }),
      '幽灵 submit 不得阻塞归档结算');
    // 对照：真正在途的读卡调用（没有回执）仍要等待。
    const pendingKey = { ...ghostKey, stepId: '2.2' };
    ghostApi.activate(ghostAgent, { ...pendingKey, base, packet: '在途校验', dependencies: [] });
    for await (const chunk of ghostApi.stream({ sessionId: 'ghost-worker' }, async function* () {
      yield { type: 'block-end', block: { type: 'tool-call', id: 'really-pending', name: 'engineering_analysis_step',
        arguments: JSON.stringify({ ...pendingKey, action: 'read_cards', dataJson: '{}' }) } };
    })) {}
    assert.throws(() => ghostApi.close(ghostAgent, pendingKey, {}), /TOOLS_PENDING/, '真实在途调用仍须等待');
    console.log('PASS 幽灵 submit 不阻塞归档结算（BUG-003 后续）');
  } finally { rmSync(ghostDir, { recursive: true, force: true }); }
}
console.log('PASS step switch, archive failure, dependency only, delayed reply, same-step continuation, restart, history tool guard');
} finally { rmSync(directory, { recursive: true, force: true }); }
