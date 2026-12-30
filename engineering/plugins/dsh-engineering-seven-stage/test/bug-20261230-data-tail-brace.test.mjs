/**
 * bug-20261230-data-tail-brace.test.mjs — BUG-03 回归测试
 *
 * 现场（task 20261230_104158_D4ACC10B，session-69301500-443c-49bb-9eb9-d0159d9bd7cd）：
 *   2.1 路线基线 2 反复 validate_route 报 EXPERT_DATA_OBJECT_INVALID（previews=40, failures=22），
 *   总控 activeRole=planner 一直停留 stepId=2.1、cardId=route，从不提交、不推进存档，形成死锁。
 *
 * 根因：
 *   总控把 data 二次序列化成字符串后，根对象少了结尾的 }（括号栈最终深度=1，内容本身完整）。
 *   submissionObject 既有修复只覆盖「多写 }」与「根对象提前闭合再追加成员」，
 *   不覆盖「少写结尾 }」，于是合法内容被整段丢弃、总控反复重交。
 *
 * 修复：submissionObject 在 end<0 时用括号栈补齐必需的闭括号（不补值、不改内容、不覆盖重名字段），
 *       补齐后仍须解析为对象且 parameters 为对象，才走原 uniqueFields 重键核对。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';

test('BUG-03：字符串式 data 缺少根对象结尾 } 时无损补齐，非法输入仍拒绝', async t => {
  const stateDir = mkdtempSync(join(tmpdir(), 'bug03-'));
  const workflowFile = join(stateDir, 'wf.json');
  const path = join(stateDir, 'test.expert.json');
  const identity = { taskId: 'test', baselineVersion: '1', cardId: 'route', stepId: '2.1' };
  const worker = 'planner', root = 'root';
  const agent = { session: { id: worker, header: { parentSession: root } } };
  let tool;
  const dispose = install({ agents: new Map([[worker, agent]]), on() {}, tools: { register: v => { tool = v; } },
    subagents: { prompt: assert.fail, startActivation: assert.fail } }, { stateDir, workflowFile }, x => x);
  t.after(() => { dispose(); rmSync(stateDir, { recursive: true, force: true }); });

  writeFileSync(workflowFile, JSON.stringify({ task_id: 'test', seven_stage_root_session_id: root, analysis_engine: 'seven_v03' }));
  const cardPlan = { selected: [], alternatives: [], pending: [], excluded: [], relations: [], questions: [] };
  const before = JSON.stringify({ schema: 'dsh-expert-cards@1', flowVersion: 3, routingVersion: 2, analysisKind: 'project', taskId: 'test', root, baselineVersion: '1',
    cards: [], workers: { planner: worker }, startupApproval: { planner: worker }, results: {}, phase: 'solving', cardPlan,
    baseline: { requirement: { text: '校核容器' }, inputs: {} }, active: { identity, worker, role: 'planner', packet: { cardPlan }, dependencies: [] },
    rounds: { identity, role: 'planner', used: 0, limit: 3, formatScoped: true } });
  writeFileSync(path, before);
  const call = async (action, data) => JSON.parse((await tool.execute({ ...identity, action, data }, { agent })).text);

  const row = { id: 'tank', problem: '容器装配', method: '核对支承基准', inputs: [], dependencies: [],
    checks: [{ id: 'datum', criterion: '核对基准' }], outputs: [{ key: 'description', unit: 'text' }] };
  const good = JSON.stringify({ parameters: { problems: [row], modelChecks: [] }, basis: ['确认范围'], calculations: '核对方案', unresolved: [], checks: [] });

  // ① 核心：字符串式 data 少写结尾 }（真实现场的 7 次失败都是这种形态）→ 不再报 EXPERT_DATA_OBJECT_INVALID
  const tailMissing = await call('validate_route', good.slice(0, -1));
  assert.notEqual(tailMissing.error, 'EXPERT_DATA_OBJECT_INVALID', JSON.stringify(tailMissing));
  // 本隔离环境无专家卡包，业务校验会停在卡索引；关键是它已越过解析层（若仍解析失败会直接报 EXPERT_DATA_OBJECT_INVALID）
  assert.ok(tailMissing.valid === true || String(tailMissing.error || '').startsWith('CARD_INDEX_NOT_FOUND'), JSON.stringify(tailMissing));

  // ② 同样缺结尾 } 但存在重键 → 仍必须拒绝，不能被补括号掩盖
  const dup = good.replace('"unit":"text"', '"unit":"","un\\u0069t":"text"').slice(0, -1);
  const dupRes = await call('validate_route', dup);
  assert.equal(dupRes.error, 'EXPERT_DATA_OBJECT_INVALID');

  // ③ 各种非法输入仍拒绝
  for (const [label, data] of [
    ['括号乱序', good.slice(0, -1) + ']'],
    ['非对象数组', '[1,2,3'],
    ['纯数字', '123'],
    ['未闭合字符串', '{"parameters":{"problems":[{"id":"tank","problem":"未闭合'],
    ['缺 parameters 的残缺对象', '{"basis":["x"]'],
  ]) {
    const r = await call('validate_route', data);
    assert.equal(r.error, 'EXPERT_DATA_OBJECT_INVALID', label + ' -> ' + JSON.stringify(r));
  }

  // ④ 不写任务状态：只读预检不落盘
  assert.equal(readFileSync(path, 'utf8'), before);
});
