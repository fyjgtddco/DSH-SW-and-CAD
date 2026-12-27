import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {install} from '../lib/index.js';
import {createParallelState} from '../lib/parallel-runtime.js';
import {resolveCardPackageDir} from '../lib/card-library/card-package.js';
import {fullCard} from '../lib/card-library/catalog.js';

function fixture(t){
  const stateDir=mkdtempSync(join(tmpdir(),'dsh-frontload-test-')),taskId='test',root='root';
  const workflowFile=join(stateDir,'workflow.json'),file=join(stateDir,taskId+'.expert.json');
  const write=s=>writeFileSync(file,JSON.stringify(s)),read=()=>JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(workflowFile,JSON.stringify({task_id:taskId,seven_stage_root_session_id:root,analysis_engine:'seven_v03',analysis_entry:'direct'}));
  const agents=new Map(),hooks=new Map(),messages=[{id:'raw',role:'user',source:{kind:'user'},content:[{type:'text',text:'帮我建造一个机械臂'}]}];
  function make(id,parentSession){
    const agent={session:{id,header:{id,parentSession,isSeeded:false},snapshotEvents:()=>[],deriveMessages:()=>id===root?messages:[]},
      status:'running',steer(){},followup(){}};
    agents.set(id,agent);return agent;
  }
  make(root);make('planner',root);
  let tool;
  const dispose=install({agents,on:(event,fn)=>hooks.set(event,fn),tools:{register:t=>{tool=t;}},
    engineeringStepMemory:{isActive:()=>false,close:async()=>{},activate(){},enroll(){}},
    subagents:{startActivation:async spec=>{
      const agent=make(spec.childId,spec.parent.session.id);
      hooks.get('agent/created')({agent});
      return {childId:spec.childId,result:Promise.resolve()};
    },prompt:async()=>{},listDescendants:async()=>[]}}, {stateDir,workflowFile},text=>text);
  t.after(()=>{dispose?.();rmSync(stateDir,{recursive:true,force:true});});
  const call=async(id,action,data={},identity={})=>JSON.parse((await tool.execute({taskId,action,data,...identity},{agent:agents.get(id)})).text);
  const state={schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,libraryVersion:1,taskId,root,
    baselineVersion:'1',cards:[],workers:{planner:'planner'},results:{},flowVersion:3,fourRoles:true,scopeFirst:true,
    phase:'solving',baseline:{requirement:{id:'raw',text:'机械臂'},frozen:{},inputs:{}},history:[]};
  return {call,state,write,read,messages};
}

function hostForm(messages,items,wrong=false){
  const questions=items.map(i=>({id:i.key,question:i.question,options:i.options}));
  if(wrong)questions[0]={...questions[0],options:[...questions[0].options].reverse()};
  const answers=questions.map(q=>({id:q.id,selected:[q.options[0].label]}));
  const id='q-'+messages.length;
  messages.push({role:'assistant',content:[{type:'tool-call',id,name:'ask_user_question',arguments:{questions}}]},
    {role:'tool',id:'receipt-'+id,toolCallId:id,source:{kind:'tool',callId:id},content:[{type:'text',text:JSON.stringify({answers})}]});
}
test('1.1 仅复用本次原题原选项的宿主回执，不能复用上一轮同名键或篡改答案', {skip:!resolveCardPackageDir()},async t=>{
  const {call,messages,read,write}=fixture(t);
  const start=await call('root','start');
  assert.equal(start.question.stepId,'1.1');
  const items=start.question.items;
  hostForm(messages,items);
  write({...read(),scopeReceiptAfter:messages.at(-1).id});
  assert.equal((await call('root','capture')).error,'EXPERT_HOST_ANSWER_REQUIRED');
  hostForm(messages,items,true);
  assert.equal((await call('root','capture')).error,'EXPERT_ANSWER_INCOMPLETE');
  hostForm(messages,items);
  const r=await call('root','capture',{answers:[{id:items[0].key,selected:[items[0].options[1].label]}]});
  assert.ok(r.ok,JSON.stringify(r).slice(0,200));
  const answer=read().baseline.inputs[items[0].key];
  assert.equal(answer.value,items[0].options[0].label);
  assert.equal(answer.source.messageId,messages.at(-1).id);
  assert.equal(answer.source.questionId,items[0].key);
});
test('1.1 使用原题号时重传的 answers 不能覆盖宿主回执',{skip:!resolveCardPackageDir()},async t=>{
  const {call,messages,read}=fixture(t);
  const {items}=(await call('root','start')).question;
  hostForm(messages,items.map(i=>({...i,key:i.id})));
  const r=await call('root','capture',{answers:items.map(i=>({id:i.id,selected:[i.options.at(-1).label]}))});
  assert.ok(r.ok,JSON.stringify(r).slice(0,200));
  const answer=read().baseline.inputs[items[0].key];
  assert.equal(answer.value,items[0].options[0].label);
  assert.equal(answer.source.questionId,items[0].id);
});

const card=(id,source)=>({id,role:'design',source:'经人工确认的本项目需求',problem:'核对'+id,method:'按输入核对',inputs:[],
  outputs:[{key:'answer',unit:'text'}],dependencies:source?[{cardId:source,field:'answer',unit:'text'}]:[],
  checks:[{id:'check',criterion:'独立复核'}]});
const submit={parameters:{answer:{value:'独立结论',unit:'text'}},recommendation:'采用已核构型',basis:['试验资料'],calculations:'核对约束',
  checks:[{id:'check',passed:true,evidence:'复核记录'}],unresolved:[]};
test('一题求助后补位执行无关分支，依赖题停派，收尾只回传一个局部补排请求',async t=>{
  const {call,state:s,write,read}=fixture(t);
  s.cards=[card('material'),card('frame'),card('strength','material'),card('extra','frame')];
  s.scopeFirst=false;
  s.parallel=createParallelState({maxConcurrency:2});
  s.startupApproval={planner:'planner'};
  s.chosenCards=[{id:'frame'}];s.cardPlan={selected:s.chosenCards,pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.route={identity:{taskId:'test',cardId:'route',stepId:'2.1',baselineVersion:'1'},worker:'planner',role:'planner',parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  s.designAudit={role:'design',parameters:{verdict:'pass',route:'route',selected:['frame']},receipt:{result:{sha256:'audit'}}};
  write(s);
  const status=()=>call('root','status');
  assert.equal((await call('root','dispatch')).ok,true);
  const late=await call('planner','submit',{parameters:{problems:[]}},s.route.identity);
  assert.equal(late.ok,false);
  assert.equal(read().executionPlan.route,'route');
  assert.equal(read().baselineVersion,'1');
  const act=(key,action,data)=>{
    const slot=read().parallel.tasks[key];return call(slot.worker,action,data,slot.identity);
  };
  assert.ok((await act('material','support',{reason:'上游未确定查表用的材料牌号'})).ok);
  const waiting=await status();
  assert.deepEqual(waiting.deferred,['material']);
  assert.equal(read().parallel.committedWrites['material.answer'],undefined);
  assert.equal(read().baselineVersion,'1');
  assert.ok((await act('frame','submit',submit)).ok);
  await status();
  const progressing=read();
  assert.equal(progressing.parallel.tasks.extra.status,'running');
  assert.equal(progressing.parallel.tasks.strength,undefined);
  assert.equal(progressing.baselineVersion,'1');
  assert.ok((await act('extra','submit',submit)).ok);
  const repaired=await status();
  const after=read();
  assert.ok(repaired.ok&&after.active,JSON.stringify(repaired).slice(0,560));
  assert.equal(after.active.identity.cardId,'route');
  assert.deepEqual(after.active.packet.request.targets,['material']);
  assert.deepEqual(after.lastInvalidation.affected,['material','strength']);
  assert.deepEqual(Object.keys(after.results),['frame','extra']);
  assert.equal(after.baselineVersion,'2');
  assert.ok(after.active.packet.submission.dataJson.draftId);
  if(!resolveCardPackageDir())return;
  const a=after.active,draftId=a.packet.submission.dataJson.draftId;
  const patch=problems=>call(a.worker,'submit',{draftId,problems,basis:['查表依据'],checks:[],unresolved:[],
    calculations:'补充材料前置，不改其他题'},a.identity);
  const overreach=await patch([{id:'frame',method:'更改无关题'}]);
  assert.equal(overreach.error,'ROUTE_REPAIR_SCOPE');
  assert.equal(overreach.draftId,draftId);
  const fixed=await patch([card('gradeSource'),{id:'material',dependencies:[{cardId:'gradeSource',field:'answer',unit:'text'}]}]);
  assert.ok(fixed.ok,JSON.stringify(fixed).slice(0,400));
  await status();
  const updated=read(),audit=updated.active.packet;
  assert.deepEqual(updated.results,after.results);
  assert.equal(audit.reviewScope.mode,'delta');
  assert.deepEqual(audit.interfaces.map(x=>x.id),['frame','extra']);
  assert.ok(audit.problems.some(c=>c.id==='gradeSource'));
  assert.ok(!audit.problems.some(c=>c.id==='frame'));
});

test('2.1 必选卡预留位置，合并后计数，超过容量时保留原稿和剩余次数',{skip:!resolveCardPackageDir()},async t=>{
  const {call,state:s,write,read}=fixture(t);
  const rows=Array.from({length:49},(_,i)=>card('task'+i));
  s.scopeFirst=false;s.libraryVersion=0;s.startupApproval={planner:'planner'};
  s.cardPlan={selected:rows.slice(0,8).map(({id})=>({id})),pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.cards=rows.slice(0,36);
  s.route={identity:{taskId:s.taskId,cardId:'route'},role:'planner',worker:'planner',
    parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  s.routeRequest={designFeedback:{gaps:['补充必要的连接和接口校核']}};
  s.pendingRoute=true;write(s);
  await call('root','dispatch');
  const a=read().active,draftId=a.packet.submission.dataJson.draftId;
  assert.deepEqual(a.packet.submission.capacity,{reserved:8,limit:48,count:36,remaining:12});
  assert.ok(Object.hasOwn(a.packet.submission.newProblem,'method'));
  const check=(count,action='validate_route')=>call(a.worker,action,{draftId,problems:rows.slice(36,count),
    checks:[],calculations:'补充下游工程判据',basis:['已核定基线'],unresolved:[]},a.identity);
  const over=await check(49,'submit');
  assert.equal(over.error,'ROUTE_CAPACITY_EXCEEDED');
  assert.match(over.hint,/49.*48.*至少合并 1/);
  assert.equal(over.draftId,draftId);assert.equal(read().rounds.used,0);
  const ok=await check(44);
  assert.ok(ok.valid,JSON.stringify(ok).slice(0,280));
  assert.equal(ok.problems,44);
});

test('同任务全案重交和 null 占位复用有效卡审，换卡或更改基线时不能沿用',{skip:!resolveCardPackageDir()},async t=>{
  const {call,state:s,write}=fixture(t);
  const id='C09-003',c=fullCard(id,true);
  const review={scope:'机械臂',quote:c.body.slice(0,16),why:'按实际手臂材料确定数据范围',exclusionCheck:'只用于强度前期筛选与刚度估算'};
  const selected={id,sha256:c.sha256,layer:c.layer,review};
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'2'};
  s.baselineVersion='2';s.scopeFirst=false;s.startupApproval={planner:'planner'};
  s.cardPlan={selected:[],expanded:true,requiredReview:[],negativeTerms:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.route={identity:{...identity,baselineVersion:'1'},parameters:{selected:[selected],problems:[card(id)]}};
  s.active={identity,role:'planner',worker:'planner',cardReads:{[id]:c.sha256},packet:{cardPlan:s.cardPlan},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  const preview=async fields=>{
    write(s);
    return call('planner','validate_route',{parameters:{problems:[{...card(id),...fields}]},checks:[],
      calculations:'按上次读卡记录核对适用性',basis:['原始卡版本'],unresolved:[]},identity);
  };
  for(const fields of [{},{cardReview:null}]){
    const result=await preview(fields);assert.ok(result.valid,JSON.stringify(result).slice(0,255));
  }
  assert.match((await preview({cardReview:{}})).error,/CARD_APPLICABILITY_REQUIRED/);
  selected.sha256='0'.repeat(64);
  assert.match((await preview({})).error,/CARD_READ_REQUIRED/);
  selected.sha256=c.sha256;s.routeRequest={changedInputs:['scopeSite']};
  assert.match((await preview({})).error,/CARD_READ_REQUIRED/);
});

test('4.1 退回默认按题重做，显式要求重排也仅修复点名分支',async t=>{
  const {call,state:s,write,read}=fixture(t);
  s.cards=[card('load'),card('frame'),card('strength','load')];
  s.results=Object.fromEntries(s.cards.map(c=>[c.id,{identity:{baselineVersion:'1'},parameters:submit.parameters}]));
  s.startupApproval={planner:'planner'};s.chosenCards=[{id:'load'}];
  s.cardPlan={selected:s.chosenCards,pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.route={identity:{taskId:'test',cardId:'route',stepId:'2.1',baselineVersion:'1'},role:'planner',worker:'planner',
    parameters:{problems:s.cards,selected:s.chosenCards},receipt:{result:{sha256:'route'}}};
  s.designAudit={role:'design',parameters:{verdict:'pass',route:'route',selected:['load']},receipt:{result:{sha256:'audit'}}};
  s.independentReview={parameters:{verdict:'return',issues:[
    {problemId:'load',reason:'补峰值载荷'},{problemId:'load',reason:'核对冲击系数'}]}};
  s.phase='returned';write(s);
  const status=await call('root','status');
  assert.equal(status.nextAction,'retry_cards');
  assert.deepEqual(status.retryCards,['load']);
  const direct=await call('root',status.nextAction,{cardIds:status.retryCards});
  assert.ok(direct.ok,JSON.stringify(direct).slice(0,260));
  assert.equal(read().active.identity.cardId,'load');
  assert.match(read().active.packet.correction,/峰值载荷.*冲击系数/);
  assert.deepEqual(Object.keys(read().results),['frame']);
  write(s);
  const replan=await call('root','replan',{reason:'在载荷题中补充冲击项的前置依据'});
  assert.ok(replan.ok,JSON.stringify(replan).slice(0,260));
  const revised=read();
  assert.deepEqual(revised.active.packet.request.targets,['load']);
  assert.deepEqual(revised.lastInvalidation.affected,['load','strength']);
  assert.deepEqual(Object.keys(revised.results),['frame']);
  assert.ok(revised.active.packet.submission.dataJson.draftId);
});

test('真实材料卡在 2.1 拦截反向查表，增量修复后 Math 仅收到选中行和原始出处',
  {skip:!resolveCardPackageDir()},async t=>{
  const {call,state:s,write,read}=fixture(t);
  const id='C09-003',item=fullCard(id,true);
  const selected={id,layer:item.layer,title:item.title,sha256:item.sha256,why:'查表取铁基材料强度值'};
  const identity={taskId:'test',cardId:'route',stepId:'2.1',baselineVersion:'1'};
  const mat={...card(id),method:'按牌号查表取材料数据',outputs:[{key:'grade',unit:'text'},{key:'Rp02Min',unit:'MPa'}]};
  const source={...card('gradeSource'),outputs:[{key:'grade',unit:'text'}]};
  s.startupApproval={planner:'planner'};s.scopeFirst=false;
  s.cardPlan={selected:[selected],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.active={identity,role:'planner',worker:'planner',packet:{cardPlan:s.cardPlan},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  write(s);
  const data={parameters:{problems:[source,mat]},checks:[],basis:['离线测试'],calculations:'依据原卡和表头核对',unresolved:[]};
  const planner=(action,body)=>call('planner',action,body,identity);
  const preview=await planner('validate_route',data);
  assert.match(preview.error,/ROUTE_LOOKUP_INCOMPLETE/,JSON.stringify(preview).slice(0,250));
  assert.deepEqual(read(),s);
  // A broken edge and a missing lookup key should be repairable together.
  const broken={...mat,dependencies:[{cardId:'absent',field:'unrelated',unit:'text'}]};
  const rejected=await planner('submit',{...data,parameters:{problems:[broken]}});
  assert.match(rejected.error,/PROJECT_DEPENDENCY_INVALID/);
  assert.ok(rejected.draftId);
  const keyError=rejected.errors.find(e=>e.error.startsWith('LOOKUP_KEY_REQUIRED'));
  assert.ok(keyError?.lookupKeys[0].outputOnly);
  if(rejected.errors.some(e=>e.error.startsWith('TABLE_'))){
    assert.ok(!read().route,'原表不可核验时不得签发');
    t.diagnostic('当前卡包缺少可验证的原始表，只验缺表阻断');return;
  }
  const grade=keyError.lookupKeys[0].options[0];
  assert.ok(grade);
  const patch={draftId:rejected.draftId,problems:[{id,dependencies:[{cardId:source.id,field:'grade',unit:'text'}]},source]};
  const extra=await planner('validate_route',{...patch,problems:[...patch.problems,card('unrelated')]});
  assert.equal(extra.error,'ROUTE_REPAIR_GROWTH');
  const submitted=await planner('submit',JSON.stringify(patch));
  assert.ok(submitted.ok,JSON.stringify(submitted).slice(0,260));
  const ready=read();
  assert.equal(ready.route.parameters.lookupChecks[0].status,'ready');
  assert.deepEqual(ready.cards[1].dependencies,patch.problems[0].dependencies);
  // Fixture a passed audit. An invalid choice must stay in the provider step.
  delete ready.pendingClose;ready.phase='solving';
  ready.designAudit={role:'design',parameters:{verdict:'pass',route:ready.route.receipt.result.sha256,selected:[id]},receipt:{result:{sha256:'audit'}}};
  write(ready);
  const started=await call('root','dispatch');
  assert.ok(started.ok,JSON.stringify(started).slice(0,256));
  const provider=read().active;
  assert.equal(provider.identity.cardId,source.id);
  assert.ok(provider.packet.lookupConstraints[0].options.includes(grade));
  const choose=value=>call(provider.worker,'submit',{...submit,parameters:{grade:{value,unit:'text'}}},provider.identity);
  const invalid=await choose('UNLISTED-GRADE');
  assert.match(invalid.error,/PROJECT_LOOKUP_VALUE_INVALID/,JSON.stringify(invalid).slice(0,280));
  assert.equal(read().results[source.id],undefined);
  assert.equal(read().baselineVersion,'1');
  const accepted=await choose(grade);
  assert.ok(accepted.ok,JSON.stringify(accepted).slice(0,280));
  await call('root','status');
  const a=read().active;
  assert.equal(a.identity.cardId,'dsh-math');
  assert.equal(a.packet.lookupEvidence.lookupKeys[0].value,grade);
  const table=a.packet.lookupEvidence.tables[0];
  assert.match(table.sha256,/^[\da-f]{64}$/);
  assert.equal(table.rows.length,1);assert.ok(table.rows[0].values.includes(grade));
});

test('轮询只带调度摘要，verbose 可读方案正文，问题和待修项不截断',async t=>{
  const {call,state:s,write}=fixture(t);
  const content='完整工作范围'.repeat(450);
  s.cards=Array.from({length:36},(_,i)=>({...card('job'+i),problem:content}));
  s.executionPlan={stepId:'2.5',order:s.cards.map(p=>p.id),parallelPlan:{waves:[s.cards]}};
  s.cardPlan={selected:[],alternatives:[],pending:[],excluded:[]};
  s.chosenCards=[{id:'job1',why:content}];s.baseline.frozen={functions:[content]};
  s.phase='blocked';s.question={kind:'input',items:[{key:'action',question:'安装位置？'}]};
  write(s);
  const small=await call('root','status'),large=await call('root','status',{verbose:true});
  assert.ok(small.ok&&large.ok);
  assert.equal(small.total,36);
  assert.equal(small.question.items[0].question,'安装位置？');
  assert.equal(small.nextAction,'capture');
  assert.ok(JSON.stringify(small).length<3500,'轮询不重复模型、基线及题目正文');
  assert.equal(large.executionPlan.parallelPlan.waves[0].length,36);
  assert.equal(large.problems[3].problem,content);
  assert.equal(large.cardSelection.selected[0].why,content);
});

test('计数单位允许第 2 关节或 J2，保留有量纲证据和数值校验',async t=>{
  const {call,state:s,write}=fixture(t);
  const identity={taskId:'test',cardId:'dsh-math',stepId:'3.12',baselineVersion:'1'};
  const outputs=[{key:'peakJointIndex',unit:'个'},{key:'torque',unit:'N·m'}];
  s.cards=[{...card('servo'),outputs}];s.workers.math='planner';s.route={parameters:{}};
  s.active={identity,role:'math',worker:'planner',packet:{target:'servo',outputs},dependencies:[]};
  s.rounds={identity,role:'math',used:0,limit:3};
  const run=async(calculations,index=2,unit='个')=>{
    write(s);
    return call('planner','submit',{...submit,checks:[],calculations,parameters:{peakJointIndex:{value:index,unit},torque:{value:3.5,unit:'N·m'}}},identity);
  };
  for(const log of ['峰值出现在第 2 关节，估算力矩 3.5 N·m','J2 测算力矩 3.5 N*m']){
    const r=await run(log);assert.ok(r.ok,JSON.stringify(r).slice(0,300));
  }
  assert.match((await run('J2 测算力矩 3.5')).hint,/N·m/);
  assert.match((await run('J2 测算力矩 3.5 N·m',4)).error,/peakJointIndex/);
  assert.match((await run('J2 测算力矩 3.5 N·m',2,'')).error,/peakJointIndex/);
});

async function repairDraft(t,local=true){
  const {call,state:s,write,read}=fixture(t);
  s.scopeFirst=false;s.libraryVersion=0;s.startupApproval={planner:'planner'};
  s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.cards=[card('geometry'),card('ik','geometry'),card('hardStop','ik'),card('frame')];
  s.route={identity:{taskId:s.taskId,cardId:'route'},role:'planner',worker:'planner',
    parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  s.routeRequest={...(local?{target:'ik',targets:['ik']}:{}),designFeedback:{gaps:['geometry 缺设计依据，hardStop 缺前置']}};
  s.pendingRoute=true;write(s);
  await call('root','dispatch');
  const a=read().active,draftId=a.packet.submission.dataJson.draftId;
  const send=(data,action='submit')=>call(a.worker,action,{basis:['已确认输入'],calculations:'只改动复审缺口',checks:[],unresolved:[],...data},a.identity);
  return {send,read,write,draftId,call};
}

test('局部修补遇到题面错误也不接受越界草稿，下一次可补接审核点名题的上游',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,draftId}=await repairDraft(t);
  assert.deepEqual(read().active.packet.request.reviewIds,['geometry','hardStop']);
  const bad=await send({draftId,problems:[{id:'frame',method:'越界重写'},{id:'ik',outputs:[]}]});
  assert.match(bad.error,/PROJECT_PROBLEM_INVALID/);
  assert.ok(bad.errors.some(e=>e.error==='ROUTE_REPAIR_SCOPE'&&e.hint.includes('frame')));
  assert.equal(bad.draftId,draftId);
  const cycle=await send({draftId,problems:[{id:'ik',dependencies:card('ik','hardStop').dependencies}]});
  assert.match(cycle.error,/PROJECT_DEPENDENCY_CYCLE/);
  const fixed=await send({draftId:cycle.draftId,problems:[{id:'geometry',method:'引用已核对的坐标系资料'},
    {id:'ik',dependencies:card('ik','geometry').dependencies},card('limit'),{id:'hardStop',dependencies:[...card('x','ik').dependencies,...card('x','limit').dependencies]}]});
  assert.ok(fixed.ok,JSON.stringify(fixed).slice(0,320));
  assert.equal(read().cards.find(c=>c.id==='frame').method,'按输入核对');
});

test('同一有效草稿仅交模型或题目变化能继承原题，失效 ID 与退回的短稿不能覆盖原稿',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,draftId}=await repairDraft(t,false);
  const model=await send({modelChecks:[]},'validate_route');
  assert.equal(model.problems,4,JSON.stringify(model).slice(0,300));
  const partial=await send({parameters:{problems:[{id:'geometry',method:'按新审查依据绘制'}]}},'validate_route');
  assert.equal(partial.problems,4);
  const bad=await send({parameters:{problems:[card('new','missing')]}});
  assert.match(bad.error,/PROJECT_DEPENDENCY_INVALID/);
  assert.equal(bad.draftId,draftId);
  assert.equal(read().active.packet.revision.length,4);
  const stale=await send({draftId:'stale',modelChecks:[]});
  assert.equal(stale.error,'ROUTE_DRAFT_STALE');
  assert.equal(stale.draftId,draftId);
  assert.equal(read().rounds.used,0);
  assert.equal(read().routeRejects,1);
});

test('无效格式和过期草稿不冲掉上次查出的悬空题，修复后旧错误退出待办',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,write,draftId}=await repairDraft(t,false);
  const math={...card('reach','geometry'),role:'math',rule:'convert',outputs:[{key:'distance',unit:'mm'}]};
  const provider={id:'geometry',outputs:[{key:'answer',unit:'mm'}]};
  math.dependencies[0].unit='mm';
  const bad=await send({draftId,problems:[provider,math,{id:'ik',dependencies:math.dependencies}]});
  assert.match(bad.error,/PROJECT_UNUSED_RESULT: reach/);
  const s=read();s.rounds.used=2;s.formatRefunded=8;write(s);
  const stop=await send({draftId:'expired'});
  assert.equal(stop.stopped,true);
  assert.ok(stop.pendingFixes.some(r=>r.error==='ROUTE_DRAFT_STALE'));
  assert.ok(stop.pendingFixes.some(r=>r.error==='PROJECT_UNUSED_RESULT: reach'));
  assert.deepEqual(read().stepLimit.pendingFixes,stop.pendingFixes);
});

test('重复 prepare 只回同版本回执，显式重读仍取完整原文。图和补卡错误一次给出',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,write,draftId}=await repairDraft(t,false);
  const s=read(),id='V5-H04-003';
  Object.assign(s.cardPlan,{expanded:true,negativeTerms:[],specialtyChecks:[],requiredReview:[]});write(s);
  const pull=(action='prepare',verbose=false)=>send({ids:[id],verbose},action);
  const first=await pull(),second=await pull();
  assert.ok(first.cards[0].body.length>20);
  assert.equal(second.cards[0].body,undefined);
  assert.ok(second.cards[0].bodyOmitted);
  assert.equal(second.cards[0].sha256,first.cards[0].sha256);
  assert.equal((await pull('read_cards')).cards[0].body,first.cards[0].body);
  assert.equal((await pull('prepare',true)).cards[0].body,first.cards[0].body);
  const bad=await send({draftId,problems:[card(id),{id:'ik',dependencies:card('x','hardStop').dependencies}]});
  assert.equal(bad.error,'PROJECT_DEPENDENCY_CYCLE');
  assert.ok(bad.errors.some(row=>row.error.startsWith('CARD_READ_REQUIRED')&&row.problemId===id));
  const receipt=read().active.packet.pendingFixes.find(r=>r.problemId===id).receipt;
  assert.equal(receipt.sha256,first.cards[0].sha256);
  assert.equal(receipt.body,undefined);
});

test('旧版越界暂停点按持久化草稿重检，过期的范围错误不会遮住补卡缺口',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,write,draftId,call}=await repairDraft(t);
  const s=read(),id='V5-H04-003';
  Object.assign(s.cardPlan,{expanded:true,negativeTerms:[],specialtyChecks:[],requiredReview:[]});write(s);
  const bad=await send({draftId,problems:[card(id),{id:'hardStop',dependencies:[...card('x','ik').dependencies,...card('x',id).dependencies]}]});
  assert.match(bad.error,/CARD_READ_REQUIRED/);
  const state=read();state.phase='returned';state.rounds.used=3;
  state.stepLimit={...state.rounds,error:'ROUTE_REPAIR_SCOPE',pendingFixes:[{error:'ROUTE_REPAIR_SCOPE',hint:'旧版越界'}]};
  write(state);
  const resume=await call('root','replan',{reason:'按审核意见恢复限位题所需的前置，核对原卡引文'});
  assert.equal(resume.active.cardId,'route');
  const packet=read().active.packet;
  assert.ok(!packet.pendingFixes.some(f=>f.error==='ROUTE_REPAIR_SCOPE'));
  assert.ok(packet.pendingFixes.some(f=>f.problemId===id&&f.error.startsWith('CARD_READ_REQUIRED')));
  assert.ok(packet.feedbackCards.find(c=>c.id===id)?.body);
  assert.equal(read().rounds.used,0);
});

test('只读预检提前提示原卡输入来源，已有间接来源不重复增题或占用次数',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,write,draftId}=await repairDraft(t,false);
  const s=read();
  s.cardPlan.inputGuide={hardStop:{inputs:'校核载荷',references:['geometry','frame']}};
  write(s);
  const preview=await send({draftId},'validate_route');
  assert.ok(preview.valid);
  assert.deepEqual(preview.sourceGaps,[{id:'hardStop',inputs:'校核载荷',missing:['frame']}]);
  const corrected=await send({draftId,problems:[{id:'geometry',dependencies:card('x','frame').dependencies}]},'validate_route');
  assert.ok(corrected.valid);
  assert.equal(corrected.sourceGaps,undefined);
  assert.deepEqual(read(),s);
});
