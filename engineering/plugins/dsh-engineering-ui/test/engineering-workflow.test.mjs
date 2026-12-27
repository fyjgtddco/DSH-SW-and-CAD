import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunLogHandler, projectEngineeringWorkflow } from '../lib/run-log/run-log-route.mjs';
import { buildSnapshot } from '../lib/run-log/model.mjs';

// 【2026-12-10 · 七阶段下线】本用例原本读 dsh-engineering-seven-stage/lib/steps.json
// 来断言"7 阶段 / 63 小步"的投影。引擎已整体删除，分析只剩专家卡，
// 因此这里改为断言【专家卡侧车】的投影：需求确认 / 选卡与审核 / 求解 / 复核与批准。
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

  // ① 开工审核已登记 → 阶段 1 完成；阶段 3 等第一张卡
  const first = await getWorkflow('session-active');
  assert.equal(first.expert, true);
  assert.deepEqual(first.stages.map(stage => stage.title), ['设计需求确认', '专家卡选择与方案审核', '按卡求解', '人工审核']);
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
  assert.equal(advanced.stages[2].steps[0].status, 'complete');
  assert.deepEqual(advanced.stages[2].steps[0].outputs,['diameter = 25 mm']);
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

test('按图和按完整方案建模只显示当前会话的直接任务与交付文件', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-direct-mode-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'workflow_state.json');
  const route = createRunLogHandler({
    readSessionLog: () => [], listDescendants: () => [], workflowFile: () => file,
    stateDirCandidates: () => [dir], readMonitorBoard: () => assert.fail('不读取模式 2 的房间看板'),
    queryOf: req => req.query, send: (_, status, body) => { assert.equal(status, 200); return body; },
  });
  const poll = (rootSessionId = 'root') =>
    route({ method: 'GET', query: new URLSearchParams({ rootSessionId, view: 'workflow' }) }, {});
  for (const [task_mode, mode_name, tool] of [['1', '直接画图型任务', 'CAD'], ['3', '完备方案下的直接建模任务', 'SolidWorks']]) {
    const wf = { task_mode, mode_name, task_id: 'direct', seven_stage_root_session_id: 'root', step: 'direct_modeling' };
    writeFileSync(file, JSON.stringify(wf));
    const start = await poll();
    assert.equal(start.current, null);
    assert.equal(start.execution.direct, true);
    assert.equal(start.execution.stages.length, 1);
    assert.equal(start.execution.modeName, mode_name);
    assert.equal(start.execution.stages[0].status, 'active');
    assert.ok(start.execution.stages[0].detail.includes(tool));
    assert.doesNotMatch(JSON.stringify(start.execution), /1\.1|房间|专家卡/);
    writeFileSync(file, JSON.stringify({ ...wf, step: 'finished', deliverables: [join(dir, '夹具.SLDASM')] }));
    const done = await poll();
    assert.equal(done.execution.finished, true);
    assert.equal(done.execution.stages[0].status, 'complete');
    assert.deepEqual(done.execution.files, ['夹具.SLDASM']);
    assert.deepEqual((await poll('other')).execution.files, []);
  }
});

test('直接进入 1.1，实际问题才显示等待，批准后可读取看板且不依赖旧选项', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-direct-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'workflow_state.json');
  const wf = { task_id: 'arm', seven_stage_root_session_id: 'root', work_dir: dir,
    step: 'context_asked', analysis_entry: 'direct' };
  writeFileSync(file, JSON.stringify(wf));
  const state = { schema: 'dsh-expert-cards@1', root: 'root', taskId: 'arm', baselineVersion: '1',
    flowVersion: 3, analysisKind: 'project', phase: 'startup_review', question: { items: [] } };
  const reads = [];
  const route = createRunLogHandler({
    readSessionLog: () => [], listDescendants: () => [], stateDirCandidates: () => [dir],
    workflowFile: () => file,
    readMonitorBoard: async task => { reads.push(task); return { task, parts: [{ room: '主臂', name: '轴', state: 'building' }] }; },
    queryOf: req => req.query, send: (_, status, body) => { assert.equal(status, 200); return body; },
  });
  const poll = async (rootSessionId = 'root') => {
    writeFileSync(join(dir, 'arm.expert.json'), JSON.stringify(state));
    return route({ method: 'GET', query: new URLSearchParams({ rootSessionId, view: 'workflow' }) }, {});
  };
  const start = await poll();
  assert.equal(start.current.id, '1.1');
  assert.equal(start.current.waiting, false);
  assert.equal(start.execution.stages[0].status, 'active');
  assert.doesNotMatch(JSON.stringify(start.execution), /并行策略|搭建方式|搭建策略|参数需求强度/);
  state.question.items.push({ question: '确认机械臂额定载荷。' });
  assert.equal((await poll()).execution.stages[0].status, 'waiting');
  state.startupApproval = { messageId: 'user' };
  state.phase = 'solving';
  delete state.question;
  assert.equal((await poll()).execution.stages[0].status, 'complete');
  state.phase = 'final_review';
  state.question = { kind: 'final', items: [{ question: '批准当前版本？' }] };
  const review = await poll();
  assert.equal(review.current.id, '4.2');
  assert.equal(review.current.waiting, true);
  assert.deepEqual(reads, []);
  state.phase = 'approved';
  delete state.question;
  writeFileSync(join(dir, 'mode2_plan.json'), JSON.stringify({
    seven_stage: { task_id: 'arm', revision: 1 },
    subagent_plan: { task_id: 'arm', rooms: [{ name: '主臂', parts: ['轴'] }] },
  }));
  const approved = await poll();
  assert.equal(approved.execution.stages.find(s => s.id === 'model').status, 'active');
  await poll('other');
  assert.deepEqual(reads, ['arm']);
  writeFileSync(file, JSON.stringify({ ...wf, step: 'user_selected' }));
  rmSync(join(dir, 'arm.expert.json'));
  const delivered = await route({ method: 'GET', query: new URLSearchParams({ rootSessionId: 'root', view: 'workflow' }) }, {});
  assert.equal(delivered.execution.stages[0].status, 'complete');
  assert.deepEqual(reads, ['arm', 'arm']);
});

test('多 Worker 并行时显示各自的进度，尚未提交的结果不计入完成数', () => {
  const state = { schema: 'dsh-expert-cards@1', root: 'root', taskId: 'arm', flowVersion: 3,
    startupApproval: {}, phase: 'solving', question: { id: 'empty', items: [] },
    active: { identity: { cardId: 'a' } }, cards: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    results: { b: {}, c: {} }, parallel: { tasks: {
      a: { status: 'running' }, b: { status: 'staged', worker: 'second', role: 'math' }, c: { status: 'committed' },
    } } };
  const view = projectEngineeringWorkflow(state);
  assert.equal(view.completed, 1);
  assert.deepEqual(view.stages[2].steps.map(s => s.status), ['active', 'active', 'complete']);
  const log = buildSnapshot({ state, rootSessionId: 'root', sessions: [
    { header: { id: 'root' }, events: [] }, { header: { id: 'second', parentSession: 'root' }, events: [] },
  ] });
  assert.equal(log.workflow.done, view.completed);
  assert.equal(log.workflow.waitingOn, null);
  assert.equal(log.workflow.question, null);
  assert.equal(log.agents.find(a => a.id === 'second').role, 'math');
});

test('暂停审核和并行局部求助不显示为执行中，保留真实步骤和独立分支状态', () => {
  const state={schema:'dsh-expert-cards@1',root:'root',taskId:'arm',analysisKind:'project',routingVersion:2,
    startupApproval:{},flowVersion:3,fourRoles:true,phase:'paused',route:{parameters:{}},cards:[{id:'a'},{id:'b'}],
    active:{identity:{cardId:'dsh-design-audit',stepId:'2.4'},userStopped:true}};
  const view=projectEngineeringWorkflow(state);
  assert.equal(view.current.id,'2.4');
  assert.equal(view.stages[1].steps.find(r=>r.id==='2.4').status,'blocked');
  assert.equal(buildSnapshot({state,rootSessionId:'root',sessions:[{header:{id:'root'},events:[]}]}).workflow.waitingOn,'已暂停，等待手动继续');
  state.phase='solving';
  state.active={identity:{cardId:'b'}};
  state.parallel={support:[{target:'a',reason:'欠缺牌号'}],tasks:{b:{status:'running'}}};
  const rows=projectEngineeringWorkflow(state).stages[2].steps;
  assert.deepEqual(rows.map(r=>r.status),['blocked','active']);
  assert.match(rows[0].detail,/局部修正.*牌号/);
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

test('第 2 栏列出本版实际选卡，第 4 栏匹配旧版和新版复核，选卡不增加工程题数',()=>{
  const card={id:'V5-C01-008',title:'工作空间',layer:'按需设计',why:'按范围校核可达性'};
  const s={schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,startupApproval:{},route:{},
    cards:[{id:'proposal',outputs:[]},{id:card.id,expertCard:{id:card.id},outputs:[]},{id:'dsh-cad-handoff',outputs:[]}],
    chosenCards:[card],cardPlan:{alternatives:[{id:'候选'}]},active:{identity:{cardId:'final-review',stepId:'3.1'}}};
  const data=projectEngineeringWorkflow(s);
  assert.equal(data.total,3);
  assert.deepEqual(data.stages.map(stage => stage.title), ['设计需求确认', '专家卡选择与方案审核', '机械设计与计算', '独立复核与人工批准']);
  assert.deepEqual(data.stages[1].steps.map(r=>r.id),['2.1','2.2','2.3','2.4','2.5']);
  assert.deepEqual(data.stages[1].picks.map(x=>x.cardId),[card.id]);
  assert.equal(data.stages[1].picks[0].title,'工作空间');
  assert.match(data.stages[1].picks[0].why,/可达性/);
  assert.deepEqual(data.stages[2].steps.map(x=>x.id),['3.1','3.2','3.3']);
  assert.equal(data.stages[2].picks,undefined);
  assert.equal(data.current.id,'4.1');
  assert.equal(data.stages[3].steps[0].id,'4.1');
  assert.equal(projectEngineeringWorkflow({...s,pendingRoute:true}).stages[1].summary,'待选卡');
  assert.equal(projectEngineeringWorkflow({...s,chosenCards:[]}).stages[1].summary,'无选卡记录');
});

test('两层召回与签发分开统计，重排显示上版，候选不能泄露原始匹配词',()=>{
  const selected=['基础原则','按需设计'].map((layer,i)=>({id:'V5-C01-00'+(i+1),layer,title:'设计'+i}));
  const state={schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,startupApproval:{},
    cards:selected.map(c=>({id:c.id,outputs:[]})),chosenCards:selected,baselineVersion:'6',
    route:{identity:{baselineVersion:'6'},parameters:{selected}},
    cardPlan:{recall:selected.map((c,i)=>({layer:c.layer,count:i?181:23,examples:[{...c,matches:['原始需求']}] }))}};
  const stage=projectEngineeringWorkflow(state).stages[1];
  assert.match(stage.summary,/已选 2 张/);
  assert.match(stage.steps[0].detail,/召回 204 张/);
  assert.deepEqual(stage.picks.map(s=>s.layer),['基础原则','按需设计']);
  assert.deepEqual(stage.recall.map(g=>g.count),[23,181]);
  assert.ok(!JSON.stringify(stage).includes('原始需求'));
  const pending=projectEngineeringWorkflow({...state,chosenCards:undefined,baselineVersion:'7',active:{identity:{cardId:'route'}}}).stages[1];
  assert.equal(pending.previous,true);
  assert.match(pending.note,/v6/);
  assert.deepEqual(pending.picks.map(s=>s.cardId),selected.map(c=>c.id));
});

test('选卡清单与求解独立，旧任务按题号映射，结算及退回不虚报完成',()=>{
  const c={id:'shaft',title:'轴系',layer:'按需设计',why:'明确轴系布置'};
  const s={schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,fourRoles:true,startupApproval:{},
    cards:[{id:'shaft',problem:'计算轴径',outputs:[{key:'d',unit:'mm'}]}],chosenCards:[c],route:{parameters:{required:['shaft']}},
    cardPlan:{excluded:[{id:'gear',why:'不用齿轮'}]},phase:'solving',active:{identity:{cardId:'dsh-design-audit',stepId:'2.1'}}};
  assert.equal(projectEngineeringWorkflow(s).current.id,'2.4');
  s.designAudit={parameters:{verdict:'pass'}};
  s.active={identity:{cardId:'dsh-math',stepId:'2.2'},packet:{target:'shaft'},role:'math'};
  const first=projectEngineeringWorkflow(s);
  assert.equal(first.current.id,'3.1');
  assert.ok(first.stages[1].picks[0].mandatory);
  assert.equal(first.stages[1].excluded[0].id,'gear');
  s.results={shaft:{parameters:{d:{value:25,unit:'mm'}}}};
  s.active=null;s.pendingClose={identity:{cardId:'shaft',stepId:'2.2'}};
  assert.equal(projectEngineeringWorkflow(s).completed,0);
  delete s.pendingClose;
  s.phase='final_review';
  const done=projectEngineeringWorkflow(s);
  assert.deepEqual(first.stages[1],done.stages[1]);
  assert.equal(done.current.id,'4.2');
  assert.equal(done.completed,1);
  s.phase='returned';s.designAudit.parameters.verdict='return';
  const ret=projectEngineeringWorkflow(s);
  assert.equal(ret.stages[1].steps[3].status,'revisit');
  assert.equal(ret.stages[3].steps[0].status,'pending');
});
