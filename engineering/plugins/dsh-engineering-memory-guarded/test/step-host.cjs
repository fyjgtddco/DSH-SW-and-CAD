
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
  const plugin = await import(pathToFileURL(resolve(
    'engineering/plugins/dsh-engineering-memory-guarded/lib/step-memory.js')));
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
    await ctx.plugin(plugin);
    const api = ctx.get('engineeringStepMemory');
    const key = { taskId: 'task', cardId: 'card', stepId: '2.1', baselineVersion: 'v1' };
    const options = Object.freeze({
      provider: 'fake', model: 'm', sessionId: 'logical-child',
      messages: Object.freeze([{ role: 'user', content: [{ type: 'text', text: 'OLD_MARKER' }] }]),
      toolHistory: { past: true }, previous_response_id: 'old-id', system: 'OLD_MARKER',
    });
    api.enroll(agent);
    assert.throws(() => ctx.llm.stream(options), /CONTEXT_UNAVAILABLE/);
    api.activate(agent, { ...key, base: '分析员通用约定', packet: '计算2.1', dependencies: [] });
    for await (const chunk of ctx.llm.stream(options)) {}
    const receipt = {};
    for (const name of ['result', 'calculations']) {
      const path = join(directory, name + '.json');
      const bytes = Buffer.from(JSON.stringify({ identity: key, data: name }));
      writeFileSync(path, bytes);
      receipt[name] = { path, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    api.close(agent, key, receipt);
    api.activate(agent, {
      ...key, stepId: '2.2', base: '分析员通用约定', packet: '计算2.2',
      dependencies: [{ name: '最大宽度', value: 280, unit: 'mm', source: key, status: 'human-confirmed' }],
    });
    const prepared = await ctx.llm.prepareCall({ provider: 'fake', model: 'm' });
    for await (const chunk of prepared.stream(options)) {}
    assert.equal(received.length, 2);
    assert.notEqual(received[0].sessionId, received[1].sessionId);
    const sent = JSON.stringify(received[1]);
    for (const forbidden of ['OLD_MARKER', 'old-id', 'toolHistory', 'logical-child']) {
      assert.ok(!sent.includes(forbidden), forbidden);
    }
    assert.equal(JSON.parse(received[1].messages[1].content[0].text).dependencies[0].value, 280);
    assert.ok(toolGuard({ agent, name: 'read', callId: 'old-call', arguments: {} }));
    console.log('PASS DSH rc.5 stream and prepared stream reach adapter with isolated step contexts');
  } finally {
    await ctx.fiber.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
