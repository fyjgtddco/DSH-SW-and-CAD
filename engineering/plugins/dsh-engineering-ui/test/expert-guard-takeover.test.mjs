/** turn-guard · 专家卡接管让位回归（2026-12-18 BUG-001/002） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isExpertStateFilename, expertCardsOwnSession } from '../lib/turn-guard.js';

test('专家卡侧车文件名 <taskId>.expert.json 必须被识别', () => {
  assert.equal(isExpertStateFilename('20261218_190807_2462AEBA.expert.json'), true);
  assert.equal(isExpertStateFilename('some-task.json'), true);
  assert.equal(isExpertStateFilename('../evil.json'), false);
  assert.equal(isExpertStateFilename('a/b.json'), false);
  assert.equal(isExpertStateFilename('.hidden.json'), false);
  assert.equal(isExpertStateFilename('foo.txt'), false);
});

test('未终结专家卡任务的 root/workers/active.worker 判定为接管', () => {
  const state = { schema: 'dsh-expert-cards@1', root: 'root-1', phase: 'solving',
    workers: { planner: 'worker-1' }, active: { worker: 'worker-2' } };
  assert.equal(expertCardsOwnSession([state], 'root-1'), true);
  assert.equal(expertCardsOwnSession([state], 'worker-1'), true);
  assert.equal(expertCardsOwnSession([state], 'worker-2'), true);
  assert.equal(expertCardsOwnSession([state], 'worker-other'), false);
  // 其它 schema 的旧状态文件不认
  assert.equal(expertCardsOwnSession([{ ...state, schema: 'dsh-engineering/seven-stage-state@1' }], 'root-1'), false);
  // 已批准=分析终结，旧守卫不再让位
  assert.equal(expertCardsOwnSession([{ ...state, phase: 'approved' }], 'root-1'), false);
  // 截断的坏数据不抛
  assert.equal(expertCardsOwnSession([null, 42, 'bad', undefined], 'root-1'), false);
  assert.equal(expertCardsOwnSession(undefined, 'root-1'), false);
});

test('分析岗位接替后，旧会话应能按停止回执收尾，不触发建模守卫', () => {
  const state = { schema: 'dsh-expert-cards@1', phase: 'blocked', workers: { design: 'new' },
    workerSessions: { old: { id: 'old', role: 'design', retired: true } } };
  assert.equal(expertCardsOwnSession([state], 'old'), true);
  assert.equal(expertCardsOwnSession([state], 'new'), true);
  assert.equal(expertCardsOwnSession([state], 'modeler'), false);
});

test('并行分析中未作为当前代表的其他 Worker 也由专家卡守卫接管', () => {
  const state = { schema: 'dsh-expert-cards@1', phase: 'solving', active: { worker: 'first' },
    parallel: { tasks: { b: { worker: 'second', status: 'running' } } } };
  for (const status of ['running', 'closing', 'staged', 'committed', 'cancelled']) {
    state.parallel.tasks.b.status = status;
    assert.equal(expertCardsOwnSession([state], 'second'), ['running', 'closing', 'staged'].includes(status));
  }
});
