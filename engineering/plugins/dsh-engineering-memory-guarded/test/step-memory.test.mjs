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
  console.log('PASS step switch, archive failure, dependency only, delayed reply, same-step continuation, restart, history tool guard');
} finally { rmSync(directory, { recursive: true, force: true }); }
