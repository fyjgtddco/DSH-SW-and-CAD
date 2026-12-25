import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStepMemory } from '../lib/step-memory.js';

// 回归（2026-12-18 · BUG-01）：capture 后 supply 的真人答案必须进入 packet.confirmedInputs，
// 并且 project() 的请求里出现明确的“真人已确认的输入”提示块，避免 worker 冷恢复后仍以为回执未到。
const directory = mkdtempSync(join(tmpdir(), 'bug01-'));
try {
  const events = [];
  const agent = { session: { id: 'logical-child', header: {}, snapshotEvents: () => events } };
  const ctx = { sessions: { get: () => agent.session },
    sessionPersistence: { locate: () => ({ path: join(directory, 'session.jsonl') }) } };
  const key = { taskId: 'task', cardId: 'baseline', stepId: '1.1', baselineVersion: '1' };
  const api = createStepMemory(ctx);
  const input = { sessionId: 'logical-child', provider: 'mock', model: 'test', system: 'S',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [{ name: 'engineering_analysis_step' }] };
  api.enroll(agent);
  api.activate(agent, { ...key, base: 'BASE', packet: JSON.stringify({ problem: 'p', confirmedInputs: {} }), dependencies: [] });
  let env = JSON.parse(api.project(input).options.messages[1].content[0].text);
  assert.deepEqual(JSON.parse(env.packet).confirmedInputs, {}, '初始无确认输入');
  assert.equal(api.project(input).options.messages[1].content.length, 1, '无确认输入时不追加提示块');
  api.supply(agent, key, [{ name: 'object', value: '科研实验平台', unit: 'text', source: key, status: 'human-confirmed' }]);
  const projected = api.project(input).options;
  env = JSON.parse(projected.messages[1].content[0].text);
  const taskPacket = JSON.parse(env.packet);
  assert.equal(taskPacket.confirmedInputs.object.value, '科研实验平台');
  assert.equal(taskPacket.confirmedInputs.object.status, 'human-confirmed');
  assert.equal(projected.messages[1].content.length, 2, '有确认输入时追加显式提示块');
  const note = projected.messages[1].content[1].text;
  assert.match(note, /科研实验平台/);
  assert.match(note, /不要再次 request/);
  assert.match(note, /action=submit/);
  console.log('PASS BUG-01 supply confirmedInputs + projection note');
} finally { rmSync(directory, { recursive: true, force: true }); }