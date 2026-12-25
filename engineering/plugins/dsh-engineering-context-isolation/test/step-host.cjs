
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const runtime = 'Z:/DSH/resources/app.asar/dsh/node_modules/@deepseek-ai';
async function load(name) {
  const pkg = JSON.parse(readFileSync(join(runtime, name, 'package.json')));
  return import(pathToFileURL(join(runtime, name, pkg.exports?.['.']?.default ?? pkg.main)));
}

async function check() {
  const { Context } = await load('cordis');
  const { default: Llm, LlmAdapter } = await load('dsh-llm');
  // 【2026-12-22】步骤记忆已并入金鱼记忆插件：context-isolation/lib/index.js 在 apply()
  //   里一并安装 engineeringStepMemory 服务并提供 engineeringContextIsolation。
  const plugin = await import(pathToFileURL(resolve(
    'engineering/plugins/dsh-engineering-context-isolation/lib/index.js')));
  const directory = mkdtempSync(join(process.cwd(), 'step-host-'));
  const events = [];
  const received = [];
  const agent = { session: { id: 'logical-child', header: {}, snapshotEvents: () => events } };
  const ctx = new Context();
  try {
    await ctx.plugin(Llm);
    ctx.provide('sessions', { get: id => id === 'logical-child' ? agent.session : null });
    ctx.provide('sessionPersistence', { locate: () => ({ path: join(directory, 'session.jsonl') }) });
    let toolGuard;
    ctx.provide('tools', { guard(fn) { toolGuard = fn; } });
    class FakeModel extends LlmAdapter {
      async resolveModel(provider, model) {
        return { provider, id: model, name: model, context: { contextWindow: 960000 } };
      }
      async *stream(options) {
        received.push(options);
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '求解完成' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
    ctx.llm.registerAdapter(['fake'], new FakeModel());
    const analysisScope = () => ctx.isolate('engineeringStepMemory', 'dsh-engineering-step-memory')
      .isolate('engineeringContextIsolation', 'dsh-engineering-context-isolation');
    await analysisScope().plugin(plugin);
    const isolation = analysisScope().get('engineeringContextIsolation');
    const api = analysisScope().get('engineeringStepMemory');
    assert.ok(!ctx.get('engineeringContextIsolation'));
    const key = { taskId: 'task', cardId: 'card', stepId: '2.1', baselineVersion: 'v1' };
    for (const stepId of ['2.1', '2.1.options', '2.1.screen', '2.10', '3.1', '3.357']) {
      assert.equal(isolation.covers({ ...key, stepId }), true);
    }
    for (const [cardId, stepId] of [['baseline','2.1'], ['final-review','3.1'], ['card','1.1'], ['card','4.1']]) {
      assert.equal(isolation.covers({ cardId, stepId }), false);
    }
    const options = Object.freeze({
      provider: 'fake', model: 'm', sessionId: 'logical-child',
      messages: Object.freeze([{ role: 'user', content: [{ type: 'text', text: 'OLD_MARKER' }] }]),
      toolHistory: { past: true }, previous_response_id: 'old-id', system: 'OLD_MARKER',
    });
    api.enroll(agent, { project: true });
    assert.throws(() => api.project(options), /CONTEXT_UNAVAILABLE/);
    for await (const chunk of ctx.llm.stream(options)) {}
    assert.doesNotMatch(JSON.stringify(received.shift()), /OLD_MARKER|old-id/);
    api.activate(agent, { ...key, isolated: isolation.covers(key), base: '分析员通用约定', packet: '计算2.1', dependencies: [] });
    for await (const chunk of ctx.llm.stream(options)) {}
    events.push({ seq: 1, type: 'assistant/message', data: { message: {
      role: 'assistant', content: [{ type: 'text', text: '求解完成' }],
      source: { kind: 'model', provider: 'fake', model: 'm', replayState: { blocks: [{ type: 'text' }], ref: 'OLD_MARKER' } }
    } } });
    assert.match(JSON.stringify(api.project(options).options), /求解完成/);
    assert.doesNotMatch(JSON.stringify(api.project(options).options), /OLD_MARKER/);
    const receipt = {};
    for (const name of ['result', 'calculations']) {
      const path = join(directory, name + '.json');
      const bytes = Buffer.from(JSON.stringify({ identity: key, data: name }));
      writeFileSync(path, bytes);
      receipt[name] = { path, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    api.close(agent, key, receipt);
    assert.throws(() => ctx.llm.stream(options), /CONTEXT_UNAVAILABLE/);
    const next = { ...key, stepId: '2.2' };
    api.activate(agent, {
      ...next, isolated: isolation.covers(next), base: '分析员通用约定', packet: '计算2.2',
      dependencies: [{ name: '最大宽度', value: 280, unit: 'mm', source: key, status: 'human-confirmed' }],
    });
    const wake = '请继续本步';
    isolation.expectWake(agent.session.id, next, wake);
    const messages = ['agent-message', 'user', 'plugin:dsh-engineering-seven-stage', 'user'].map((kind, i) => ({
      id: 'm' + i, role: 'user', source: { kind }, content: [{ type: 'text', text: i === 3 ? wake : 'LATE_' + i }],
    }));
    await ctx.waterfall('agent/pre-step', { agent, messages }, () => ({ kind: 'enter' }));
    messages.forEach((data, i) => events.push({ seq: i + 2, type: 'user/message', data }));
    const prepared = await ctx.llm.prepareCall({ provider: 'fake', model: 'm' });
    for await (const chunk of prepared.stream(options)) {}
    assert.equal(received.length, 2);
    assert.notEqual(received[0].sessionId, received[1].sessionId);
    const sent = JSON.stringify(received[1]);
    assert.ok(sent.includes(wake));
    for (const forbidden of ['计算2.1', '求解完成', 'LATE_', 'OLD_MARKER', 'old-id', 'toolHistory', 'logical-child']) {
      assert.ok(!sent.includes(forbidden), forbidden);
    }
    assert.equal(JSON.parse(received[1].messages[1].content[0].text).dependencies[0].value, 280);
    assert.ok(toolGuard({ agent, name: 'read', callId: 'old-call', arguments: {} }));
    console.log('PASS 金鱼记忆 · DSH stream + prepared stream, scoped steps, wake and delayed messages');
  } finally {
    await ctx.fiber.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
