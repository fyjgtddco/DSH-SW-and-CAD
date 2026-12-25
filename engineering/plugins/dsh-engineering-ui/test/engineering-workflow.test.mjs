import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunLogHandler, projectEngineeringWorkflow } from '../lib/run-log/run-log-route.mjs';

// 【2026-12-10 · 七阶段下线】本用例原本读 dsh-engineering-seven-stage/lib/steps.json
// 来断言"7 阶段 / 63 小步"的投影。引擎已整体删除，分析只剩专家卡，
// 因此这里改为断言【专家卡侧车】的投影：开工审核 / 按卡求解 / 已选专家卡 / 人工审核。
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
  assert.deepEqual(first.stages.map(stage => stage.title), ['开工审核', '按卡求解', '已选专家卡', '人工审核']);
  assert.equal(first.total, 2);
  assert.equal(first.completed, 0);
  assert.equal(first.stages[0].steps[0].status, 'complete');
  assert.equal(first.stages[3].steps[0].status, 'pending');
  assert.equal(JSON.stringify(first).includes('私有草稿'), false);

  // ② 第一张卡出结果 → 完成 1 张，阶段 4 仍待人工审核
  state.results = { 'V3-L02-002': { parameters: { diameter: { value: 25, unit: 'mm' } } } };
  state.phase = 'ready_for_review';
  writeFileSync(stateFile, JSON.stringify(state));
  const advanced = await getWorkflow('session-active');
  assert.equal(advanced.completed, 1);
  assert.equal(advanced.stages[1].steps[0].status, 'complete');
  assert.equal(advanced.stages[3].steps[0].status, 'waiting');

  // ③ 真人退回 → 阶段 4 变成待复核
  state.phase = 'returned';
  writeFileSync(stateFile, JSON.stringify(state));
  const returned = await getWorkflow('session-active');
  assert.equal(returned.stages[3].steps[0].status, 'revisit');

  // ④ 真人批准 → 全部完成
  state.phase = 'approved';
  writeFileSync(stateFile, JSON.stringify(state));
  const approved = await getWorkflow('session-active');
  assert.equal(approved.phase, 'ready');
  assert.equal(approved.stages[3].steps[0].status, 'complete');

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

test('第 3 栏仅列出本版实际选卡，第 4 栏匹配旧版和新版复核，选卡不增加工程题数',()=>{
  const card={id:'V5-C01-008',title:'工作空间',layer:'按需设计',why:'按范围校核可达性'};
  const s={schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,startupApproval:{},route:{},
    cards:[{id:'proposal',outputs:[]},{id:card.id,expertCard:{id:card.id},outputs:[]},{id:'dsh-cad-handoff',outputs:[]}],
    chosenCards:[card],cardPlan:{alternatives:[{id:'候选'}]},active:{identity:{cardId:'final-review',stepId:'3.1'}}};
  const data=projectEngineeringWorkflow(s);
  assert.equal(data.total,3);
  assert.equal(data.stages[2].summary,'已选 1 张');
  assert.deepEqual(data.stages[2].steps.map(x=>x.cardId),[card.id]);
  assert.equal(data.stages[2].steps[0].title,card.id+' · 工作空间');
  assert.match(data.stages[2].steps[0].detail,/可达性/);
  assert.equal(data.current.id,'4.1');
  assert.equal(data.stages[3].steps[0].id,'4.1');
  assert.equal(projectEngineeringWorkflow({...s,pendingRoute:true}).stages[2].summary,'待选卡');
  assert.equal(projectEngineeringWorkflow({...s,chosenCards:[]}).stages[2].summary,'无选卡记录');
});

test('两层召回与签发分开统计，重排显示上版，候选不能泄露原始匹配词',()=>{
  const selected=['基础原则','按需设计'].map((layer,i)=>({id:'V5-C01-00'+(i+1),layer,title:'设计'+i}));
  const state={schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,startupApproval:{},
    cards:selected.map(c=>({id:c.id,outputs:[]})),chosenCards:selected,baselineVersion:'6',
    route:{identity:{baselineVersion:'6'},parameters:{selected}},
    cardPlan:{recall:selected.map((c,i)=>({layer:c.layer,count:i?181:23,examples:[{...c,matches:['原始需求']}] }))}};
  const stage=projectEngineeringWorkflow(state).stages[2];
  assert.equal(stage.summary,'已选 2 张 · 召回 204 张');
  assert.deepEqual(stage.steps.map(s=>s.layer),['基础原则','按需设计']);
  assert.deepEqual(stage.recall.map(g=>g.count),[23,181]);
  assert.ok(!JSON.stringify(stage).includes('原始需求'));
  const pending=projectEngineeringWorkflow({...state,chosenCards:undefined,baselineVersion:'7',active:{identity:{cardId:'route'}}}).stages[2];
  assert.equal(pending.previous,true);
  assert.match(pending.note,/v6/);
  assert.deepEqual(pending.steps.map(s=>s.cardId),selected.map(c=>c.id));
});
