import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStepMemory } from '../lib/step-memory.js';
import { openJournal } from '../lib/guarded-memory.js';

// 回归（2026-12-18 · BUG-002）：模型退化时把同一句话复述到 10 万字符，旧实现照常写入 outputs 指纹，
//   随后每次 project() 都把这段垃圾回放（单次请求 6.7 万 token）。修复：流式记账与投影两端都过滤退化块。
const dir = mkdtempSync(join(tmpdir(), 'step-degenerate-'));
try {
  const events = [];
  const session = { id: 'logical-child', header: {}, snapshotEvents: () => events };
  const agent = { session };
  const ctx = { sessions: { get: () => session },
    sessionPersistence: { locate: () => ({ path: join(dir, 'session.jsonl') }) } };
  const key = { taskId: 'task', cardId: 'baseline', stepId: '1.1', baselineVersion: '1' };
  const api = createStepMemory(ctx);
  const input = { sessionId: 'logical-child', messages: [], tools: [] };
  api.enroll(agent);
  api.activate(agent, { ...key, base: 'BASE', packet: '{}', dependencies: [] });
  const journal = openJournal(dir, session.id);
  const stateOf = () => journal.state().stepMemory;
  // ① 退化输出：14000 字符的同一句复述，字符去重率远低于 2% → 不得写入指纹、不得回放。
  const garbage = '请回答刚才那 3 道题。'.repeat(1400);
  assert.ok(garbage.length >= 6000 && new Set(garbage).size / garbage.length < 0.02);
  for await (const _ of api.stream(input, async function* () {
    yield { type: 'block-end', block: { type: 'text', text: garbage } };
  })) {}
  assert.equal(stateOf().outputs.length, 0, '退化输出不得写入 outputs 指纹');
  events.push({ seq: 1, type: 'assistant/message', data: { message: { id: 'a-bad', role: 'assistant',
    source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: garbage }] } } });
  assert.equal(api.project(input).options.messages.some(m => m.role === 'assistant'), false, '退化历史不得回放');
  // ② 正常长输出（>6000 字符但字符多样）必须照常记账并投影。
  const normal = Array.from({ length: 900 }, (_, i) => 'step ' + i + ' alpha' + (i * 7919 % 10007) + '; ').join('');
  assert.ok(normal.length > 6000);
  // 中文正常长文本（字符去重率~0.5%，但 8-gram 多样）绝不能被误判为退化。
  const cjkTerms = ['底板','立柱','大臂','小臂','腕部','夹爪','减速器','轴承座','联轴器','导轨','丝杠','伺服电机','限位块','安装支架','紧固螺钉','密封圈','线缆槽','配重块','回转台','传动轴'];
  const cjk = Array.from({ length: 260 }, (_, i) => '第' + (i + 1) + '条：' + cjkTerms[i % cjkTerms.length] + '的尺寸为 ' + (12 + (i * 17) % 180) + ' 毫米，材料选用 ' + ['6061-T6 铝合金','45 钢调质','304 不锈钢','QT500-7 球墨铸铁'][i % 4] + '，加工工序为车削、铣削与钻孔攻丝。').join('');
  assert.ok(cjk.length > 6000 && new Set(cjk).size / cjk.length < 0.05, '测试夹具：真实中文长文的字符去重率确实很低');
  for await (const _ of api.stream(input, async function* () {
    yield { type: 'block-end', block: { type: 'text', text: normal } };
  })) {}
  assert.equal(stateOf().outputs.length, 1, '正常输出必须记账');
  events.push({ seq: 2, type: 'assistant/message', data: { message: { id: 'a-ok', role: 'assistant',
    source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: normal }] } } });
  const projected = api.project(input).options.messages.filter(m => m.role === 'assistant');
  assert.equal(projected.length, 1, '正常助手消息必须进入投影');
  assert.equal(projected[0].content[0].text, normal);
  // ③ 历史日志里已经记账的旧退化输出（修复前写入的指纹）即使命中 outputs 也不得回放。
  const stale = { ...stateOf(), outputs: [...stateOf().outputs, createHash('sha256').update(JSON.stringify([{ type: 'text', text: garbage }])).digest('hex')] };
  journal.save({ ...journal.state(), stepMemory: stale });
  events.push({ seq: 3, type: 'assistant/message', data: { message: { id: 'a-old-garbage', role: 'assistant',
    source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: garbage }] } } });
  const all = api.project(input).options.messages.filter(m => m.role === 'assistant');
  assert.equal(all.length, 1, '已记账的旧退化输出也必须被跳过');
  assert.equal(all[0].content[0].text, normal);
  // ④ 中文正常长文本必须照常记账与投影。
  for await (const _ of api.stream(input, async function* () {
    yield { type: 'block-end', block: { type: 'text', text: cjk } };
  })) {}
  events.push({ seq: 4, type: 'assistant/message', data: { message: { id: 'a-cjk', role: 'assistant',
    source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: cjk }] } } });
  const after = api.project(input).options.messages.filter(m => m.role === 'assistant');
  assert.ok(after.some(m => m.content[0].text === cjk), '中文正常长文本必须进入投影');
  console.log('PASS step-memory degenerate-output filter');
} finally { rmSync(dir, { recursive: true, force: true }); }