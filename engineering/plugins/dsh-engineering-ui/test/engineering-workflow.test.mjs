import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunLogHandler, projectEngineeringWorkflow } from '../lib/run-log/run-log-route.mjs';

// 【2026-12-10 · 七阶段下线】本用例原本读 dsh-engineering-seven-stage/lib/steps.json
// 来断言"7 阶段 / 63 小步"的投影。引擎已整体删除，分析只剩专家卡，
// 因此这里改为断言【专家卡侧车】的投影：开工审核 / 按卡求解 / 人工审核。
test('工程流程首页读取专家卡侧车与当前会话的已落盘进度', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-workflow-view-'));
  const taskId = 'task';
  const stateFile = join(dir, taskId + '.expert.json');
  const cards = [
    { id: 'V3-L02-002', problem: '传动轴强度', outputs: [{ key: 'diameter', unit: 'mm' }] },
    { id: 'V3-U02-002', problem: '密封选型', outputs: [{ key: 'section', unit: 'mm' }] },
  ];
  const state = {
    schema: 'dsh-expert-cards@1', root: 'session-active', taskId, baselineVersion: '1',
    phase: 'solving', cards, results: {}, workers: { design: 'worker-1' },
    startupApproval: { messageId: 'answer-startup', question: 'expert_startup' },
    requirements: { text: '私有草稿' },
  };
  writeFileSync(stateFile, JSON.stringify(state));
  const route = createRunLogHandler({
    readSessionLog: () => assert.fail('首页不需要读取会话日志'),
    listDescendants: () => assert.fail('首页不需要遍历子代理'),
    stateDirCandidates: () => [dir],
    queryOf: req => req.query,
    send: (_, status, body) => ({ status, body }),
  });
  const getWorkflow = async rootSessionId => {
    const res = await route({ method: 'GET', query: new URLSearchParams({ rootSessionId, view: 'workflow' }) }, {});
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    return res.body;
  };

  // ① 开工审核已登记 → 阶段 1 完成；阶段 2 等第一张卡
  const first = await getWorkflow('session-active');
  assert.equal(first.expert, true);
  assert.deepEqual(first.stages.map(stage => stage.title), ['开工审核', '按卡求解', '人工审核']);
  assert.equal(first.total, 2);
  assert.equal(first.completed, 0);
  assert.equal(first.stages[0].steps[0].status, 'complete');
  assert.equal(first.stages[2].steps[0].status, 'pending');
  assert.equal(JSON.stringify(first).includes('私有草稿'), false);

  // ② 第一张卡出结果 → 完成 1 张，阶段 3 仍待人工审核
  state.results = { 'V3-L02-002': { parameters: { diameter: { value: 25, unit: 'mm' } } } };
  state.phase = 'ready_for_review';
  writeFileSync(stateFile, JSON.stringify(state));
  const advanced = await getWorkflow('session-active');
  assert.equal(advanced.completed, 1);
  assert.equal(advanced.stages[1].steps[0].status, 'complete');
  assert.equal(advanced.stages[2].steps[0].status, 'waiting');

  // ③ 真人退回 → 阶段 3 变成待复核
  state.phase = 'returned';
  writeFileSync(stateFile, JSON.stringify(state));
  const returned = await getWorkflow('session-active');
  assert.equal(returned.stages[2].steps[0].status, 'revisit');

  // ④ 真人批准 → 全部完成
  state.phase = 'approved';
  writeFileSync(stateFile, JSON.stringify(state));
  const approved = await getWorkflow('session-active');
  assert.equal(approved.phase, 'ready');
  assert.equal(approved.stages[2].steps[0].status, 'complete');

  // ⑤ 别的根会话：读不到本任务的状态 → 明确"尚未开始"，绝不串数据
  const separate = await getWorkflow('session-other');
  assert.equal(separate.expert, false);
  assert.equal(separate.taskId, null);
  assert.equal(separate.current, null);
  assert.deepEqual(separate.stages, []);
});

test('没有专家卡侧车时明确返回"尚未开始分析"，不再回退七阶段步号投影', () => {
  const projected = projectEngineeringWorkflow(null);
  assert.equal(projected.ok, true);
  assert.equal(projected.expert, false);
  assert.equal(projected.total, 0);
  assert.deepEqual(projected.stages, []);
  // 旧引擎的状态文件（dsh-engineering/seven-stage-state@1）必须被忽略
  const legacy = projectEngineeringWorkflow({
    schema: 'dsh-engineering/seven-stage-state@1', root: 'r', taskId: 't',
    phase: 'design', cursor: 3, records: [{ step: '1.1' }], specHash: 'x',
  });
  assert.equal(legacy.expert, false);
  assert.deepEqual(legacy.stages, []);
});
