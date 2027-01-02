import test from 'node:test';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {install} from '../lib/index.js';
import {createParallelState} from '../lib/parallel-runtime.js';
import {resolveCardPackageDir} from '../lib/card-library/card-package.js';
import {fullCard,scopeDetails} from '../lib/card-library/catalog.js';
import {retainedInterface} from '../lib/card-library/fields.js';

function fixture(t,web,onStart){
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
  const searches=[],interrupted=[],researchEvents=[];
  agents.withInitiator=(agent,fn)=>{searches.push(agent.session.id);return fn();};
  const preStep=async(agent,source,content)=>{
    agent.session.append=type=>researchEvents.push(type);
    const decision=await hooks.get('agent/pre-step')({agent,messages:[{role:'user',source,content}]},
      ()=>assert.fail('联网检索不得转入模型回合'));
    // 宿主 dsh-tool-skill 只绕过 reject。enter + [] 会被追加目录并进入模型。
    if(decision.kind!=='reject'){
      decision.messages.push({source:{kind:'skill-catalog'}});
      researchEvents.push('model');
    }
    researchEvents.push(decision.kind);
    return decision;
  };
  let tool,guard;
  const dispose=install({agents,web,on:(event,fn)=>hooks.set(event,fn),tools:{register:t=>{tool=t;},guard:fn=>{guard=fn;}},
    engineeringStepMemory:{isActive:()=>false,close:async()=>{},activate(){},enroll(){}},
    subagents:{interrupt:id=>interrupted.push(id),startActivation:async spec=>{
      const agent=make(spec.childId,spec.parent.session.id);
      hooks.get('agent/created')({agent});
      onStart?.(spec.childId);
      if(spec.label==='联网检索'){
        assert.equal(spec.parent,agents.get('planner'));
        assert.equal(spec.maxDepth,2);
        assert.equal(spec.provider,'spawn');
        assert.doesNotMatch(JSON.stringify(spec.prompt),/客户|X903836|https?:/);
        const result=preStep(agent,{kind:'agent-message',senderSessionId:spec.parent.session.id},spec.prompt);
        return {childId:spec.childId,result};
      }
      return {childId:spec.childId,result:Promise.resolve()};
    },prompt:async spec=>{
      if(spec.content?.[0]?.text?.startsWith('联网检索。'))
        return preStep(agents.get(spec.childSessionId),{kind:'user',rpcId:spec.requestId},spec.content);
    },listDescendants:async()=>[]}}, {stateDir,workflowFile},text=>text);
  t.after(()=>{dispose?.();rmSync(stateDir,{recursive:true,force:true});});
  const call=async(id,action,data={},identity={})=>JSON.parse((await tool.execute({taskId,action,data,...identity},{agent:agents.get(id)})).text);
  const state={schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,libraryVersion:1,taskId,root,
    baselineVersion:'1',cards:[],workers:{planner:'planner'},results:{},flowVersion:3,fourRoles:true,scopeFirst:true,
    phase:'solving',baseline:{requirement:{id:'raw',text:'机械臂'},frozen:{},inputs:{}},history:[]};
  const finish=id=>hooks.get('agent/turn-stopping')({agent:agents.get(id)});
  return {call,state,write,read,messages,searches,workflowFile,interrupted,make,finish,researchEvents,guard:(id,name)=>guard({agent:agents.get(id),name})};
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
test('1.1 独立整机不虚设沿用条件，配套、工位和范围不清仍核对接口',()=>{
  const ask=text=>scopeDetails({requirement:{text},inputs:{},expandCards:true,modelScope:true}).questions.map(q=>q.key);
  assert.deepEqual(ask('帮我建造一个专门用来在野外供水的净水机\n要求雨天可以使用，日处理量超过2吨'),[]);
  assert.deepEqual(ask('设计一台用于露营的便携制冷设备，电池供电，连续运行6小时'),['scopeThermal']);
  for(const text of ['设计一套用于试验的夹具，适配既有工作台','全新设计一台包装机，需和上游工位交接',
    '改造单机设备并配套新输送系统，保留原有节拍','设计一个支撑机构，尽量紧凑且便于操作'])
    assert.ok(ask(text).includes('scopeInterface'),text);
  const receipt=value=>({unit:'text',value,source:{messageId:'m'}});
  assert.ok(retainedInterface('',{scopePurpose:receipt('沿用现有安装面和孔位')}));
  assert.ok(!retainedInterface('',{scopePurpose:receipt('独立设计（例如沿用安装面）')}));
  assert.ok(!retainedInterface('沿用安装面',{scopeInterface:receipt('不沿用现有安装面和孔位')}));
});

test('1.1 确认新整机后直接进入基线，不生成接口回执',{skip:!resolveCardPackageDir()},async t=>{
  const {call,messages,read}=fixture(t);
  messages[0].content[0].text='请设计一台净水设备';
  const first=await call('root','start');
  assert.deepEqual(first.question.items.map(i=>i.key),['scopeMaterials']);
  hostForm(messages,first.question.items);
  const second=await call('root','capture');
  const [item]=second.question.items;
  assert.equal(item.options[0].label,'新整机');  hostForm(messages,[item]);
  const reply=await call('root','capture');
  assert.equal(reply.active?.cardId,'baseline');
  assert.deepEqual(Object.keys(read().baseline.inputs),['scopeMaterials','scopePurpose']);
  assert.equal(read().active.packet.interfaceEvidence,undefined);
});

test('沿用外部接口先确认资料状态，改为全新仅重开接口，旧回执和聊天均不能代答',{skip:!resolveCardPackageDir()},async t=>{
  for(const [name,index,status] of [['精密滑台',0,'available'],['齿轮减速机',1,'missing']]){
    const {call,messages,read}=fixture(t);
    messages[0].content[0].text='请设计一台'+name;
    let reply=await call('root','start');
    for(let i=0;i<6&&reply.question;i++){
      const items=reply.question.items;
      hostForm(messages,items);
      const form=messages.at(-1).content[0],result=JSON.parse(form.text);
      for(const a of result.answers){
        const item=items.find(q=>q.key===a.id);
        a.selected=[item.options[a.id==='scopeInterface'?1:a.id==='scopeInterfaceData'?index:0].label];
      }
      form.text=JSON.stringify(result);
      reply=await call('root','capture');
      assert.ok(reply.ok,reply.error);
    }
    const before=read();
    assert.equal(before.active.packet.interfaceEvidence.state,status);
    assert.equal(before.active.packet.interfaceEvidence.verified,false);
    const say=(id,text)=>messages.push({id,role:'user',source:{kind:'user'},content:[{type:'text',text}]});
    say('other','使用新的轴承');
    assert.equal((await call('root','status')).scopeChange,undefined);
    say('negative','安装接口不要改用新的，其他条件保持不变。');
    assert.equal((await call('root','status')).scopeChange,undefined);
    say('change',index?'因为这是流程测试，使用新的吧，之后我不在电脑前。':'使用新的吧');
    const hint=await call('root','status');
    assert.deepEqual(hint.scopeChange?.keys,['scopeInterface']);
    assert.equal(hint.nextAction,'revise');
    assert.deepEqual(read().baseline.inputs,before.baseline.inputs);
    const q=await call('root','revise',{keys:hint.scopeChange.keys});
    assert.deepEqual(q.question.items.map(i=>i.key),['scopeInterface']);
    assert.equal((await call('root','capture')).error,'EXPERT_HOST_ANSWER_REQUIRED');
    hostForm(messages,q.question.items);
    const updated=await call('root','capture');
    assert.equal(updated.interfaceEvidence,undefined);
    const after=read().baseline.inputs;
    assert.match(after.scopeInterface.value,/全新/);
    assert.equal(after.scopeInterfaceData,undefined);
    for(const [key,input] of Object.entries(before.baseline.inputs))if(!key.startsWith('scopeInterface'))assert.deepEqual(after[key],input);
    assert.equal((await call('root','status')).scopeChange,undefined);
  }
});

test('1.1 误答可改，重开只认新回执，换原文后重新确认范围',{skip:!resolveCardPackageDir()},async t=>{
  const {call,messages,read,write}=fixture(t);
  const first=await call('root','start');
  assert.deepEqual(first.question.items.map(i=>i.key),['scopeMaterials']);
  hostForm(messages,first.question.items);
  const second=await call('root','capture');
  assert.deepEqual(second.question.items.map(i=>i.key),['scopePurpose','scopeSite','scopeMotion']);
  hostForm(messages,second.question.items);
  const third=await call('root','capture');
  assert.ok(third.ok,JSON.stringify(third).slice(-300));
  const before=read();
  const revised=await call('root','revise',{keys:['scopePurpose']});
  assert.equal(revised.question.stepId,'1.1');
  assert.equal(revised.question.receiptMissing,true);
  assert.equal((await call('root','capture')).error,'EXPERT_HOST_ANSWER_REQUIRED');
  const [q]=revised.question.items;
  hostForm(messages,[q]);
  messages.at(-1).content[0].text=JSON.stringify({answers:[{id:q.key,selected:[q.options[1].label]}]});
  await call('root','capture');
  assert.equal(read().baseline.inputs.scopePurpose.value,q.options[1].label);
  assert.deepEqual(read().baseline.inputs.scopeSite,before.baseline.inputs.scopeSite);
  before.baseline.requirement={id:'bad',text:'当成bug记录吧'};
  write(before);
  assert.equal((await call('root','revise',{requirementMessageId:'unknown'})).ok,false);
  assert.deepEqual(read(),before);
  const fixed=await call('root','revise',{requirementMessageId:'raw'});
  assert.equal(fixed.baseline.requirement.id,'raw');
  assert.deepEqual(read().baseline.inputs,{});
  assert.equal(fixed.question.receiptMissing,true);
});

test('2.1 已签范围排除 cadSpec，旧草稿和显式排除均可交付方案，未签不可排除',{skip:!resolveCardPackageDir()},async t=>{
  const {call,state:s,write,read,workflowFile,make,finish}=fixture(t);
  make('design','planner');
  s.workers.design='design';
  s.modelScope=true;
  const depth='交付方案层分析与关键尺寸推导，排除完整 CAD 零件规格 dsh-cad-handoff.cadSpec';
  const depthDecision={messageId:'scope',humanConfirmed:true,verified:false,depth,
    scope:['【验收缺证】dsh-cad-handoff.cadSpec 缺原厂试验记录'],excludedOutputs:['dsh-cad-handoff.cadSpec']};
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'1'};
  const record={identity:{...identity,cardId:'baseline',stepId:'1.1'},worker:'planner',parameters:{depth,depthDecision}};
  const path=workflowFile+'.result',bytes=JSON.stringify(record),sha256=createHash('sha256').update(bytes).digest('hex');
  writeFileSync(path,bytes);
  s.baselineAssessment={...record,receipt:{result:{path,sha256}}};
  Object.assign(s.baseline,{depth,depthDecision,frozen:record.parameters});
  s.startupApproval={actor:'root',question:'startup',messageId:'signed',planner:'planner',result:sha256};
  s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  const problems=[{...card('frame'),inputs:[{key:'stock',value:20,unit:'mm',question:'按初选毛坯直径'}],
    outputs:[{key:'width',unit:'mm'}]}];
  const draft={id:'kept',worker:'planner',identity,data:{...submit,checks:[],parameters:{problems,modelParts:[{}],modelChecks:[{}]}}};
  s.active={identity,worker:'planner',role:'planner',packet:{cardPlan:s.cardPlan,previousModel:{}},routeDraft:draft,dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  const act=(action,data)=>call('planner',action,data,identity);
  const excluded={cardDecisions:{excluded:[{cardId:'dsh-cad-handoff',reason:'不交付 CAD'}]}};
  write(s);
  for(const parameters of [{},excluded]){
    const v=await act('validate_route',{draftId:'kept',parameters,basis:submit.basis});
    assert.ok(v.valid,JSON.stringify(v).slice(0,450));
    assert.equal(v.modelParts,0);
  }
  writeFileSync(path,bytes+' ');
  assert.equal((await act('validate_route',{draftId:'kept',parameters:excluded})).error,'PROJECT_DELIVERY_CONFIRMATION_REQUIRED');
  writeFileSync(path,bytes);
  const retry=await act('validate_route',{draftId:'kept',basis:submit.basis});
  assert.ok(retry.valid,JSON.stringify(retry).slice(0,450));
  const result=await act('submit',{previewId:retry.previewId});
  assert.ok(result.ok,JSON.stringify(result).slice(0,450));
  assert.equal(read().analysisOnly,true);
  assert.deepEqual(read().cards.map(c=>c.id),['frame']);
  await finish('planner');
  const status=await call('root','status');
  assert.equal(status.active?.stepId,'2.4',JSON.stringify(status).slice(0,300));
  assert.equal(status.simulationOnly,false);
  assert.match(read().active.packet.scopeRule,/完整 CAD 交接已排除/);
});

test('2.1 人货分计只补问人员边界，禁止零占位、代答和询问设计尺寸',async t=>{
  const {call,state:s,write,read,messages}=fixture(t);
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'1'};
  s.active={identity,role:'planner',worker:'planner',packet:{},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  const ask=(options,key='passengerMassKG')=>call('planner','request',{group:'boundaries',fields:[{key,unit:'kg',options}]},identity);
  const options=['75 kg','100 kg'];
  write(s);
  assert.equal((await ask(options)).error,'PROJECT_SCOPE_ONLY');
  s.baseline.inputs.scopeLoad={value:'只指货物，人员另计',unit:'text',source:{messageId:'cargo'}};
  write(s);
  assert.equal((await ask(options,'frameWidth')).error,'PROJECT_SCOPE_ONLY');
  assert.equal((await ask(['0 kg','100 kg'])).ok,false);
  write(s);
  const requested=await ask(options);
  assert.equal(requested.phase,'blocked',JSON.stringify(requested));
  assert.equal((await call('root','capture',{answers:[{key:'passengerMassKG',value:100}]})).error,'EXPERT_HOST_ANSWER_REQUIRED');
  hostForm(messages,read().question.items.map(i=>({...i,key:i.id})));
  const done=await call('root','capture');
  assert.ok(done.ok,JSON.stringify(done).slice(0,240));
  assert.equal(read().baseline.inputs.passengerMassKG.value,75);
  assert.equal(read().active.packet.confirmedInputs.passengerMassKG.value,75);
  assert.equal(read().baseline.inputs.passengerMassKG.source.messageId,messages.at(-1).id);
});

test('2.4 改答中断审核并撤销旧路线，迟交不能扣新版本配额',async t=>{
  const {call,state:s,write,read,make,interrupted}=fixture(t);
  make('design','planner');
  s.workers.design='design';
  s.nestedWorkers=true;
  s.startupApproval={planner:'planner'};
  s.baseline.inputs.scopePurpose={value:'旧用途',unit:'text',group:'functions',question:'用途？',
    options:['旧用途','新用途'],source:{messageId:'prior'}};
  s.cards=[card('load')];
  s.results.load={};
  s.route={receipt:{result:{sha256:'route'}}};
  const identity={taskId:s.taskId,cardId:'dsh-design-audit',stepId:'2.4',baselineVersion:'1'};
  s.active={identity,role:'design',worker:'design',packet:{}};
  write(s);
  const error=await call('root','revise',{keys:['notAnswered']});
  assert.deepEqual(error.errors[0].unknownKeys,['notAnswered']);
  assert.equal(error.errors[0].active.stepId,'2.4');
  assert.deepEqual(read(),s);
  assert.deepEqual(interrupted,[]);
  const result=await call('root','revise',{keys:['scopePurpose']});
  assert.equal(result.baselineVersion,'2');
  assert.deepEqual(interrupted,['design']);
  const revised=read();
  for(const key of ['startupApproval','route','active','stepLimit'])assert.equal(revised[key],undefined);
  assert.deepEqual(revised.results,{});
  assert.equal((await call('design','submit',{},identity)).stopped,true);
  assert.deepEqual(read(),revised);
});

test('reset 通知在途 worker，旧任务调用直接停止且不改归档',{skip:!resolveCardPackageDir()},async t=>{
  const {call,read,messages,workflowFile,interrupted}=fixture(t);
  let result=await call('root','start');
  for(let i=0;i<4&&result.question;i++){
    hostForm(messages,result.question.items);
    result=await call('root','capture');
  }
  const old=read(),{worker,identity}=old.active;
  writeFileSync(workflowFile,JSON.stringify({step:'idle'}));
  const late=await call(worker,'prepare',{},identity);
  assert.equal(late.error,'WRONG_DSH_WORKFLOW_TASK');
  assert.equal(late.retryable,false);
  assert.equal(late.nextAction,'stop');
  await t.waitFor(()=>assert.deepEqual(interrupted,[worker]),{timeout:4000});
  assert.deepEqual(read(),old);
});

test('并发按界面实时限额和实际岗位补位，Design 和数值预派 Math 各最多两个',async t=>{
  const {call,state:s,write,read,workflowFile}=fixture(t);
  const config=workflowFile.replace('workflow.json','mem_guard.json');
  const cap=n=>writeFileSync(config,JSON.stringify({max_subagents:n}));
  s.cards=['a','b','c','d','e','f'].map((id,i)=>i<3?card(id):{...card(id),outputs:[{key:'length',unit:'mm'}],
    inputs:[{key:'stock',value:6,unit:'mm',question:'按现有型材初选'}]});
  s.chosenCards=[];
  s.parallel={...createParallelState({maxConcurrency:8}),requestedLimit:null};
  s.startupApproval={planner:'planner'};
  s.route={worker:'planner',role:'planner',parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  s.designAudit={role:'design',parameters:{verdict:'pass',selected:[],route:'route'},receipt:{result:{sha256:'audit'}}};
  write(s);
  const jobs=()=>Object.values(read().parallel.tasks).filter(j=>j.status==='running');
  cap(1);
  assert.equal((await call('root','schedule_preview',{maxConcurrency:12})).maxConcurrency,1);
  const started=await call('root','dispatch');
  assert.ok(started.ok,JSON.stringify(started).slice(0,260));
  assert.equal(jobs().length,1);
  cap(3);await call('root','status');
  assert.deepEqual(jobs().map(j=>j.role).sort(),['design','design','math']);
  cap(12);await call('root','status');
  assert.deepEqual(jobs().map(j=>j.role).sort(),['design','design','math','math']);
  const [a,b]=jobs();
  cap(1);
  const raw=JSON.stringify(submit).replace(',"basis"', '},"basis"');
  const bad=await call(a.worker,'submit',raw.replace(',"basis"',',"parameters":{},"basis"'),a.identity);
  assert.equal(bad.error,'EXPERT_DATA_OBJECT_INVALID');
  const prepared=await call(a.worker,'prepare',{},a.identity);
  assert.ok(prepared.alreadyPrepared);
  const done=await Promise.all([call(a.worker,'submit',raw,a.identity),call(b.worker,'submit',submit,b.identity)]);
  assert.ok(done.every(r=>r.ok),JSON.stringify(done));
  await call('root','status');
  assert.deepEqual(jobs().map(j=>j.role),['math','math']);
});

test('派工成功后状态替换遇 EPERM，重试落盘时仍只有同一个执行 ID',async t=>{
  const launched=[];
  const {call,write,read,state:s}=fixture(t,undefined,id=>launched.push(id));
  s.cards=[card('tank')];s.startupApproval={planner:'planner'};s.chosenCards=[];
  s.route={worker:'planner',role:'planner',parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  s.designAudit={role:'design',parameters:{verdict:'pass',route:'route',selected:[]},receipt:{result:{sha256:'audit'}}};
  write(s);
  let blocked=0;
  const rename=fs.renameSync;
  fs.renameSync=(from,to)=>{
    if(launched.length&&to.endsWith('test.expert.json')&&blocked<5){
      blocked++;
      throw Object.assign(Error('EPERM'),{code:'EPERM'});
    }
    return rename(from,to);
  };
  syncBuiltinESMExports();
  try{
    const result=await call('root','dispatch');
    assert.ok(result.ok,JSON.stringify(result).slice(0,250));
    assert.equal(blocked,5);
    assert.deepEqual(launched,[read().active.worker]);
    assert.equal(read().lastDispatch.workerSessionId,launched[0]);
  }finally{fs.renameSync=rename;syncBuiltinESMExports();}
});

test('3.x 缺证据只补字段，禁止串岗借用，最终保留原参数和实际次数',async t=>{
  const {call,state:s,write,read,make}=fixture(t);
  const identity={taskId:s.taskId,cardId:'frame',stepId:'3.1',baselineVersion:'1'};
  make('design','planner');
  s.workers.design='design';
  s.cards=[card('frame')];s.route={parameters:{}};
  s.active={identity,role:'design',worker:'design',packet:{},dependencies:[]};
  s.rounds={identity,role:'design',used:0,limit:3};
  write(s);
  const send=data=>call('design','submit',data,identity);
  assert.equal((await call('design','status',{},identity)).error,'EXPERT_STEP_ACTION_DENIED');
  assert.equal(read().rounds.used,0);
  const {draftId,error,quotaRefunded}=await send({...submit,basis:[]});
  assert.equal(quotaRefunded,true);
  assert.equal(error,'EXPERT_EVIDENCE_OR_UNRESOLVED');assert.ok(draftId);
  assert.equal((await send({draftId:'old',basis:submit.basis})).error,'STEP_DRAFT_STALE');
  const result=await send({draftId,basis:submit.basis});
  assert.equal(result.phase,'closing',JSON.stringify(result));
  assert.deepEqual(read().results.frame.parameters,submit.parameters);
  assert.equal(read().history.at(-1).rounds,2); // 错票与正式提交计次，格式补交另计。
});

test('泵站交接限次与主动退回均定位来源，只撤销故障支路，重新交给总控和独立审核',async t=>{
  for(const limited of [true,false]){
    const {call,state:s,write,read,make}=fixture(t);
    const source=card('pump'),down=card('shaft','pump'),other=card('tank');
    const cad={...card('dsh-cad-handoff','shaft'),model:{parts:[{id:'rotor',dimensions:{diameter:'pump.diameter'}}],checks:[]}};
    s.cards=[source,down,other,cad];s.nestedWorkers=true;s.startupApproval={planner:'planner'};
    s.chosenCards=[{id:source.id}];s.cardPlan={selected:s.chosenCards,pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
    const key=(cardId,stepId)=>({taskId:s.taskId,cardId,stepId,baselineVersion:'1'});
    for(const [i,c] of s.cards.slice(0,3).entries())
      s.results[c.id]={identity:key(c.id,'3.'+(i+1)),parameters:submit.parameters,receipt:{result:{sha256:c.id}}};
    s.results.pump.boundParameters={answer:{part:'unknown',identity:s.results.pump.identity}};
    s.results.pump.parameters={...submit.parameters,diameter:{value:20,unit:'mm'}};
    s.route={identity:key('route','2.1'),worker:'planner',role:'planner',parameters:{problems:s.cards,model:cad.model},receipt:{result:{sha256:'route'}}};
    s.designAudit={role:'design',parameters:{verdict:'pass',route:'route',selected:['pump']},receipt:{result:{sha256:'audit'}}};
    s.executionPlan={route:'route',audit:'audit',baselineVersion:'1'};
    const identity=key(cad.id,'3.4');
    make('design','planner');s.workers.design='design';
    s.active={worker:'design',identity,role:'design',packet:{model:cad.model},dependencies:[]};
    s.rounds={identity,role:'design',used:limited?3:0,limit:3};
    if(limited){s.stepLimit={...s.rounds,error:'CARD_BINDING_PART_UNKNOWN: unknown'};s.phase='returned';}
    write(s);
    const reason='修正源头泵体归属，核查关联轴件';
    if(limited){
      assert.equal((await call('design','replan',{reason},identity)).ok,false);
      const result=await call('root','replan',{reason});
      assert.ok(result.ok,JSON.stringify(result).slice(0,300));
    }else{
      assert.ok((await call('design','support',{reason},identity)).ok);
      await call('root','status');
    }
    const after=read();
    assert.equal(after.active?.identity.cardId,'route');
    assert.deepEqual(after.routeRequest.targets,['pump']);
    assert.deepEqual(after.lastInvalidation.invalidatedCompleted,['pump','shaft']);
    assert.deepEqual(after.results,{tank:s.results.tank});
    assert.equal(after.designAudit,undefined);
    assert.equal(after.active.packet.request.sourceIssues[0].key,'answer');
    assert.equal(after.active.packet.request.sourceIssues[0].part,'unknown');
    assert.equal(after.baselineVersion,'2');
  }
});

test('脚本独立占一个名额，编程退回和收尾不占用前台预算，归档后继续补位',async t=>{
  const {call,state:s,write,read}=fixture(t);
  const dims={...card('size'),outputs:[{key:'od',unit:'mm'}],inputs:[{key:'blank',value:10,unit:'mm',question:'按现有毛坯取值'}]};
  s.cards=[dims,card('pump'),card('pipe')];
  s.parallel=createParallelState({maxConcurrency:2});
  s.startupApproval={planner:'planner'};s.chosenCards=[];
  s.route={worker:'planner',role:'planner',parameters:{problems:s.cards,
    model:{parts:[{id:'ball',shape:'sphere',dimensions:{diameter:'size.od'}}]}},receipt:{result:{sha256:'route'}}};
  s.designAudit={role:'design',parameters:{verdict:'pass',route:'route',selected:[]},receipt:{result:{sha256:'audit'}}};
  s.history=[{identity:{cardId:'size',stepId:'3.1',baselineVersion:'1'}}];
  s.results.size={identity:s.history[0].identity,parameters:{od:{unit:'mm',value:10}}};
  write(s);
  const start=await call('root','dispatch');
  assert.ok(start.ok,JSON.stringify(start));
  const first=read(),job=first.codingJob.active;
  assert.equal(start.parallel.active.length,1);
  assert.equal(first.active.role,'design');
  const send=scripts=>call(job.worker,'submit',{...submit,parameters:{scripts}},job.identity);
  assert.equal((await send([])).error,'DRAFT_PARTS_REQUIRED');
  assert.deepEqual(read().active,first.active);
  assert.deepEqual(read().rounds,first.rounds);
  const done=await send([{part:'ball',op:'sphere',dimensions:['diameter'],plane:'Front Plane',note:'先建基准球体'}]);
  assert.equal(done.phase,'closing',JSON.stringify(done));
  await call('root','status');
  const next=read();
  assert.equal(next.codingJob,undefined);
  assert.equal(next.coding.length,1);
  assert.equal(Object.keys(next.parallel.tasks).length,2);
  assert.equal(next.active.worker,first.active.worker);
});

test('2.1 旧基线重排不能把已澄清的货重再从原文取作人重，独立来源或单独确认可同值',async t=>{
  const {call,state:s,write}=fixture(t);
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'1'};
  s.startupApproval={planner:'planner'};
  s.baseline.requirement.text='救援无人机可以搭载物质运送，和可以载人大概在200kg的范围内';
  s.baseline.inputs.scopeLoad={value:'只指货物，人员另计',unit:'text',source:{messageId:'load'}};
  s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.active={identity,role:'planner',worker:'planner',packet:{cardPlan:s.cardPlan},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  const person={key:'designPassengerMassKG',unit:'kg',value:200,question:'依据原始需求“可以载人大概在200kg的范围之内”，取单人设计质量'};
  const cargo={key:'designCargoMassKG',unit:'kg',value:200,question:'依据原始需求和 scopeLoad 取货物质量'};
  const load={...card('payloadCombined'),role:'math',rule:'sum',inputs:[person,cargo],outputs:[{key:'load',unit:'kg'}]};
  const frame={...card('frame'),inputs:[{key:'seatPitch',unit:'mm',value:900,question:'按样机座椅间距'}],
    dependencies:[{cardId:load.id,field:'load',unit:'kg'}],outputs:[{key:'length',unit:'mm'}]};
  const send=async(action='validate_route')=>{
    write(s);
    return call('planner',action,{...submit,checks:[],parameters:{problems:[load,frame]}},identity);
  };
  for(const action of ['validate_route','submit']){
    const bad=await send(action);
    assert.equal(bad.error,'PROJECT_SCOPE_CONFLICT',JSON.stringify(bad).slice(0,450));
    assert.equal(bad.missingPath,'parameters.problems[id=payloadCombined].inputs[0]');
  }
  const accepted=async()=>{
    const result=await send();
    if(!resolveCardPackageDir())assert.match(result.error,/^CARD_INDEX_NOT_FOUND/);
    else assert.ok(result.valid,JSON.stringify(result).slice(0,800));
  };
  person.question='按独立座椅承载试验记录的实测上限选取单人设计质量';
  await accepted();
  s.baseline.inputs[person.key]={value:200,unit:'kg',source:{messageId:'passenger'}};
  load.inputs[0]={key:person.key,unit:'kg'};
  await accepted();
});

test('反向必选依赖明确给出待删引用和可用来源，修补时保留无关前置',async t=>{
  const {call,state:s,write,read}=fixture(t);
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'1'};
  s.startupApproval={planner:'planner'};
  s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[{owner:'post',target:'pre',mode:'全选'}]};
  s.active={identity,role:'planner',worker:'planner',packet:{cardPlan:s.cardPlan},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  write(s);
  const preview=data=>call('planner','validate_route',data,identity);
  const first=await preview({...submit,parameters:{problems:[card('base'),card('pre','post'),card('post','base')]}});
  const [link]=first.reverseLinks;
  assert.equal(link.first,'pre');assert.equal(link.then,'post');
  assert.deepEqual(link.remove.removeDependencies,card('pre','post').dependencies);
  const second=await preview({previewId:first.previewId,parameters:{problems:[
    link.remove,{id:link.addTo,addDependencies:link.chooseOutputs}]}});
  assert.ok(second.previewId);assert.equal(second.reverseLinks,undefined);
  assert.doesNotMatch(JSON.stringify(second),/CARD_DEPENDENCY_MISSING|PROJECT_DEPENDENCY_CYCLE/);
  const third=await preview({previewId:second.previewId,parameters:{problems:[
    {id:'post',removeDependencies:card('post','base').dependencies}]}});
  assert.notEqual(third.error,'ROUTE_PATCH_INVALID');
  assert.deepEqual(read(),s);
});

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
  assert.deepEqual(waiting.deferredDetails,[{cardId:'material',status:'queued',deferredTo:'planner',reason:'上游未确定查表用的材料牌号'}]);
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
  assert.equal(repaired.deferredDetails[0].status,'replanning');
  assert.deepEqual(after.lastInvalidation.cause.targets,['material']);
  assert.equal(after.lastInvalidation.cause.kind,'support');
  assert.deepEqual(after.lastInvalidation.invalidatedCompleted,[]);
  assert.equal(after.lastInvalidation.retainedCount,2);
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
  assert.deepEqual(ok.outputs.task43,['answer:text']);
});

test('必选关系本身有环时不派 2.1，直接定位卡库关系',async t=>{
  const {call,state:s,write,read}=fixture(t);
  s.libraryVersion=0;s.startupApproval={planner:'planner'};s.pendingRoute=true;
  s.cardPlan={selected:[{id:'a'},{id:'b'}],pending:[],excluded:[],alternatives:[],questions:[],
    relations:[{owner:'a',target:'b',mode:'全选'},{owner:'b',target:'a',mode:'全选'}]};
  write(s);
  await call('root','dispatch');
  const after=read();
  assert.match(after.lastError,/REQUIRED_CARDS_CYCLIC: 环路径：a → b → a/);
  assert.equal(after.phase,'returned');
  assert.equal(after.active,undefined);
});

test('2.1 修补允许直接接入缺失的几何来源，仍拒绝增添无关题',{skip:!resolveCardPackageDir()},async t=>{
  const {call,state:s,write,read}=fixture(t);
  const id='V5-C01-008',item=fullCard(id,true);
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'1'};
  s.scopeFirst=false;s.startupApproval={planner:'planner'};
  s.cardPlan={selected:[{id,title:item.title,sha256:item.sha256,layer:item.layer,why:'核对半径'}],
    pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.active={identity,role:'planner',worker:'planner',packet:{cardPlan:s.cardPlan},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  write(s);
  const workspace={...card(id),outputs:[{key:'envelopeRadius',unit:'mm'}],
    inputs:[{cardId:'linkGeometry',field:'toolOffset',unit:'mm'}]};
  const geometry={...card('linkGeometry'),outputs:[{key:'toolOffset',unit:'mm'}]};
  const send=(problems,draftId,action='validate_route')=>call('planner',action,{...(draftId?{draftId}:{}),
    parameters:{problems},basis:['基线'],checks:[],unresolved:[],calculations:'核对几何'},identity);
  const preview=await send([workspace]);
  assert.deepEqual(preview.outputs[id],['envelopeRadius:mm']);
  assert.ok(preview.errors.some(e=>e.error.startsWith('PROJECT_WORKSPACE_GEOMETRY_REQUIRED')));
  assert.deepEqual(read(),s);
  const bad=await send([workspace],null,'submit');
  assert.ok(bad.draftId);
  const extra=await send([geometry,card('extra')],bad.draftId);
  assert.equal(extra.error,'ROUTE_REPAIR_GROWTH');
  const repaired=await send([geometry],bad.draftId);
  assert.ok(repaired.valid,JSON.stringify(repaired).slice(0,400));
  assert.deepEqual(repaired.outputs.linkGeometry,['toolOffset:mm']);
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

test('输送能力超限可如实落支援档，不签成通过，原算值与检查证据保留到复审',async t=>{
  const {call,state:s,write,read,make}=fixture(t);
  const key=(cardId,stepId)=>({taskId:s.taskId,cardId,stepId,baselineVersion:'1'});
  const work={...card('capacity'),outputs:[{key:'margin',unit:'kg/h'}],checks:[{id:'load',criterion:'margin ≥ 0'}]};
  s.cards=[work];s.nestedWorkers=true;s.startupApproval={planner:'planner'};
  s.chosenCards=[];s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.route={identity:key('route','2.1'),worker:'planner',role:'planner',parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  s.designAudit={role:'design',parameters:{verdict:'pass',route:'route',selected:[]},receipt:{result:{sha256:'audit'}}};
  s.executionPlan={route:'route',audit:'audit',baselineVersion:'1'};
  const identity=key('dsh-math','3.1');
  make('math','planner');s.workers.math='math';
  s.active={identity,role:'math',worker:'math',packet:{target:work.id,outputs:work.outputs,checks:work.checks},dependencies:[]};
  s.rounds={identity,role:'math',used:0,limit:3};
  write(s);
  const checks=[{id:'load',passed:false,evidence:'输送能力低于额定载荷需求'}];
  const r=await call('math','submit',{checks,parameters:{margin:{value:-2,unit:'kg/h'}},
    calculations:'margin=20−22=−2 kg/h',basis:['输送试验报告'],unresolved:['需更换输送模块']},identity);
  assert.equal(r.acceptedAs,'support',JSON.stringify(r));
  assert.equal(r.passed,false);
  const entry=read().referrals.at(-1);
  assert.equal(entry.parameters.submitted.values.margin.value,-2);
  assert.deepEqual(entry.checks,checks);
  assert.equal(entry.parameters.assessment[0].status,'failed');
  assert.deepEqual(entry.parameters.openItems,['需更换输送模块']);
  await call('root','status');
  const after=read();
  assert.equal(after.active?.identity.cardId,'route');
  assert.equal(after.designAudit,undefined);
  assert.equal(after.mathResults?.capacity,undefined);
  assert.equal(after.results.capacity,undefined);
  assert.deepEqual(after.priorAssessment.capacity,entry.parameters.assessment);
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

test('预检保留有效底稿，非法题号、伪删除和越权状态查询不污染下一次增量', {skip:!resolveCardPackageDir()}, async t=>{
  const {send,read,draftId,call}=await repairDraft(t,false);
  const pre=data=>send(data,'validate_route');
  const changed={id:'geometry',method:'按机座外形复核安装间距'};
  const bad=await pre({draftId,problems:[changed,{id:'frame:review.why'}, {id:'route'}, {id:'constructor'}, {id:'frame',delete:true}]});
  assert.equal(bad.previewId,undefined);
  assert.equal(bad.draftId,draftId);
  assert.equal(bad.errors.length,4);
  assert.equal(bad.errors[0].missingPath,'parameters.problems[1].id');
  assert.equal((await pre({draftId,problems:[changed,changed]})).previewId,undefined);
  const valid=await pre({draftId,problems:[changed]});
  assert.equal(valid.problems,4,JSON.stringify(valid));
  const previewId=valid.previewId;
  const more=await pre({previewId,problems:[{id:'bad:id'}]});
  assert.equal(more.previewId,undefined);
  assert.deepEqual(more.retryFrom,{previewId,problems:4});
  const {identity,worker}=read().active;
  assert.equal((await call(worker,'status',{},identity)).error,'EXPERT_STEP_ACTION_DENIED');
  const result=await call(worker,'read',{ids:['geometry'],previewId},identity);
  assert.equal(result.problems[0].method,changed.method);
  const links=await call(worker,'read',{ids:['geometry'],previewId,trace:true},identity);
  assert.deepEqual(links.trace.geometry[0].consumers,['ik']);
  assert.deepEqual(valid.changes.problems,[{id:'geometry',fields:['method']}]);
  const full=await call(worker,'read',{},identity);
  assert.equal(full.packet.submission.data.draftId,draftId);
  assert.equal(full.packet.submission.dataJson,undefined);
  assert.equal(read().rounds.used,0);
  const committed=await send({previewId});
  assert.equal(committed.phase,'closing',JSON.stringify(committed));
  assert.equal(read().routeMetrics.previewFailures,3);
});

test('同一步换人仅接替已预检通过的方案，草稿号刷新且旧预检号不能复用',{skip:!resolveCardPackageDir()},async t=>{
  const {send,call,read,draftId}=await repairDraft(t,false);
  const first=await send({draftId,problems:[{id:'geometry',method:'按实测底座尺寸和安装间距核对'}]},'validate_route');
  assert.equal(first.valid,true,JSON.stringify(first));
  const old=read().active;
  const replaced=await call('root','retry_step');
  assert.equal(replaced.ok,true,replaced.error);
  const a=read().active;
  assert.notEqual(a.worker,old.worker);
  const current=a.packet.submission.dataJson.draftId;
  assert.notEqual(current,draftId);
  assert.equal(a.packet.draftKept?.draftId,current);
  assert.equal(a.packet.draftKept.problems,4);
  assert.deepEqual(a.packet.draftKept.changes.problems,[{id:'geometry',fields:['method']}]);
  const result=await call(a.worker,'read',{ids:['geometry'],draftId:current},a.identity);
  assert.equal(result.problems[0].method,'按实测底座尺寸和安装间距核对');
  assert.equal((await call(a.worker,'validate_route',{previewId:first.previewId},a.identity)).error,'ROUTE_DRAFT_STALE');
  assert.equal(read().rounds.used,0);
});

test('上游进入模型仍提示未接出的最终量，接入真实终点后不再提示',async()=>{
  const {reviewSignals}=await import('../lib/card-library/engineering-coverage.js');
  const model={parts:[],checks:[{basis:'load.force'}]};
  const load={...card('load'),outputs:[{key:'force',unit:'N'}]};
  const output={...card('brace'),problem:'螺栓支座承载复核',outputs:[{key:'safetyMargin',unit:'1'}],
    dependencies:[{cardId:'load',field:'force',unit:'N'}]};
  const rows=[load,output];
  const result=reviewSignals(rows,model,[{id:'toolInterface'}]);
  assert.deepEqual(result.find(r=>r.kind==='endpoint').fields,['safetyMargin:1']);
  assert.ok(result.some(r=>r.kind==='component'));
  assert.deepEqual(result.find(r=>r.kind==='toolInterface').forces,['load.force']);
  model.checks.push({basis:'brace.safetyMargin'});
  assert.ok(!reviewSignals(rows,model).some(r=>r.kind==='endpoint'));
});

test('首次预检一次显示悬空链、缺输入和受损理由，按题号修正不会添加假题', async t=>{
  const {call,write,state:s}=fixture(t);
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'1'};
  s.modelScope=true;s.startupApproval={planner:'planner'};
  s.cardPlan={selected:[{id:'load'}],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.active={identity,role:'planner',worker:'planner',packet:{cardPlan:s.cardPlan},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  write(s);
  const load={...card('load'),outputs:[{key:'force',unit:'N'}]};
  const fatigue={...card('life'),outputs:[{key:'margin',unit:'1'}],dependencies:[{cardId:'load',field:'force',unit:'N'}]};
  const bad={...card('offset'),role:'math',rule:'multiply',outputs:[{key:'x',unit:'mm'}]};
  const geom={...card('geom'),outputs:[{key:'size',unit:'mm'}]};
  const modelParts=[{id:'ball',shape:'sphere',datum:'基准球心',to:'ground',dimensions:{diameter:'geom.size'}}];
  const pre=data=>call('planner','validate_route',data,identity);
  const first=await pre({...submit,parameters:{problems:[load,fatigue,bad,geom],modelParts}});
  assert.match(JSON.stringify(first.errors),/load → life.*life.margin/);
  assert.match(JSON.stringify(first.errors),/PROJECT_MATH_INPUTS_REQUIRED/);
  const second=await pre({previewId:first.previewId,problems:[{id:'load',cardReview:{why:'损坏\uFFFD理由'}}]});
  assert.match(second.missingPath,/cardReview\.why/);
  const third=await pre({previewId:second.previewId});
  assert.match(third.retry,/相同|同一组/);
  assert.equal((await call('root','status')).previewWarning.repeats,2);
});

async function repairDraft(t,local=true,web){
  const {call,state:s,write,read,searches,researchEvents,messages,guard}=fixture(t,web);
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
  const confirm=async data=>{
    const count=searches.length;
    const request=await send(data,'prepare');
    assert.equal(request.phase,'blocked',JSON.stringify(request).slice(0,280));
    assert.equal(searches.length,count);
    const q=read().question;
    hostForm(messages,q.items.map(i=>({...i,key:i.id})));
    const captured=await call('root','capture');
    assert.ok(captured.ok,captured.error);
    return send(data,'prepare');
  };
  return {send,read,write,draftId,call,searches,researchEvents,confirm,messages,guard};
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

test('2.1 把基线分类误作输入时合并定位，不诱导补选项，不修改预检草稿',async t=>{
  const {call,read,write,state:s}=fixture(t);
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'1'};
  s.startupApproval={planner:'planner'};
  s.baseline.inputs={duty:{value:'连续',unit:'text'},span:{value:80,unit:'mm'}};
  s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.active={identity,role:'planner',worker:'planner',packet:{cardPlan:s.cardPlan},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  write(s);
  const bad={key:'function',unit:'text'};
  const problems=[{...card('outline'),inputs:[bad,{key:'conditions',unit:'text',question:'哪种条件'}],
    outputs:[{key:'width',unit:'mm'}]},{...card('check'),inputs:[bad]}];
  const preview=data=>call('planner','validate_route',data,identity);
  const first=await preview({...submit,parameters:{problems}});
  assert.equal(first.error,'PROJECT_SCOPE_ONLY');
  assert.match(first.hint,/duty:text/);
  assert.deepEqual(first.errors[0].unconfirmed,{function:['outline','check'],conditions:['outline']});
  assert.ok(first.errors.some(e=>e.error.startsWith('PROJECT_MATH_INPUTS_REQUIRED')));
  assert.doesNotMatch(JSON.stringify(first),/PROJECT_FIELD_INVALID|PROJECT_FIELD_OPTIONS_REQUIRED/);
  const second=await preview({previewId:first.previewId,parameters:{problems:[
    {id:'outline',inputs:[{key:'span',unit:'mm'}]}]}});
  assert.deepEqual(second.errors[0].unconfirmed,{function:['check']});
  const third=await preview({previewId:second.previewId,parameters:{problems:[
    {id:'check',inputs:[{key:'duty',unit:'text'}]}]}});
  if(resolveCardPackageDir())assert.equal(third.valid,true,JSON.stringify(third).slice(0,250));
  else assert.match(third.error,/^CARD_INDEX_NOT_FOUND/);
  assert.deepEqual(read(),s);
});

test('预检同时定位计算规则、依赖、模型、初值，预检回执只在当前步骤复用',async t=>{
  const {call,read,write,state:s}=fixture(t);
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'1'};
  s.modelScope=true;s.startupApproval={planner:'planner'};
  s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.active={identity,role:'planner',worker:'planner',packet:{cardPlan:s.cardPlan},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  write(s);
  const checks=[],basis=['合成工况'],calculations='按选定初始直径换算';
  const demand={...card('diameter'),problem:'根据负载计算直径',outputs:[{key:'size',unit:'mm'}]};
  const math={...card('offset'),role:'math',rule:'multiply',outputs:[{key:'distance',unit:'mm'}],
    dependencies:[{cardId:'diameter',field:'noSuchValue',unit:'mm'}]};
  const part={id:'ball',shape:'sphere',datum:'基准球心',to:'ground',dimensions:{diameter:'offset.unknown'}};
  const act=(action,data)=>call('planner',action,data,identity);
  const first=await act('validate_route',{problems:[demand,math],modelParts:[part],checks,basis,calculations});
  assert.ok(first.previewId&&!first.valid&&first.readOnly,JSON.stringify(first));
  for(const code of ['PROJECT_CALCULATION_RULE_REQUIRED','PROJECT_DEPENDENCY_INVALID','PROJECT_MODEL_PLAN_INVALID','PROJECT_MATH_INPUTS_REQUIRED'])
    assert.ok(first.errors.some(e=>e.error.startsWith(code)),code);
  assert.equal(first.errors.filter(e=>e.error.startsWith('PROJECT_DEPENDENCY_INVALID')).length,1);
  assert.deepEqual(read(),s);
  const patch={previewId:first.previewId,parameters:{problems:[
    {id:'diameter',inputs:[{key:'stock',unit:'mm',value:25,question:'按现有毛坯初选'}]},
    {id:'offset',rule:'convert',removeDependencies:math.dependencies,addDependencies:[{cardId:'diameter',field:'size',unit:'mm'}]}],
    modelParts:[{...part,dimensions:{diameter:'offset.distance'}}]}};
  const second=await act('validate_route',patch);
  assert.notEqual(first.previewId,second.previewId);
  assert.deepEqual(read(),s);
  const stalePreview=await act('validate_route',{previewId:first.previewId});
  assert.equal(stalePreview.error,'ROUTE_DRAFT_STALE');
  assert.equal(stalePreview.retryFrom.previewId,second.previewId);
  assert.equal((await act('validate_route',{previewId:second.previewId,draftId:'wrong'})).error,'ROUTE_PATCH_INVALID');
  // 校验只读：预检与混用被拒都不改题目草稿，也不消耗提交次数。
  assert.deepEqual(read(),s);
  const next=structuredClone(s);
  next.active.identity.baselineVersion=next.baselineVersion='2';
  write(next);
  assert.equal((await call('planner','validate_route',{previewId:second.previewId},next.active.identity)).error,'ROUTE_DRAFT_STALE');
  if(!resolveCardPackageDir())return;
  write(s);
  assert.equal(second.valid,true,JSON.stringify(second));
  assert.equal((await act('submit',{previewId:second.previewId})).phase,'closing');
  const issued=read();
  assert.equal(issued.history[0].rounds,1);
  assert.equal(issued.cards[0].inputs[0].value,25);
  assert.equal(issued.cards[1].rule,'convert');
  assert.equal(issued.routeMetrics.submits,1);
});

test('过期审核不能让没有输入的设计题在 2.5 派发',async t=>{
  const {call,write,read,state:s}=fixture(t);
  s.cards=[{...card('drive'),problem:'选驱动并计算出力',outputs:[{key:'force',unit:'N'}]}];
  s.startupApproval={planner:'planner'};s.chosenCards=[];
  s.route={role:'planner',worker:'planner',parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  s.designAudit={role:'design',parameters:{verdict:'pass',route:'route',selected:[]},receipt:{result:{sha256:'audit'}}};
  write(s);
  const result=await call('root','dispatch');
  assert.match(result.error,/PROJECT_MATH_INPUTS_REQUIRED/);
  assert.equal(read().executionPlan,undefined);
  assert.equal(read().active,undefined);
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

test('一次按工况分组召回，两层卡片不重发，读卡成功和标准排队失败分开显示',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,write}=await repairDraft(t,false);
  const s=read();
  Object.assign(s.cardPlan,{expanded:true,negativeTerms:[],specialtyChecks:[],requiredReview:[]});write(s);
  const searchGroups=[['滚动轴承'],['深沟球轴承','滚动轴承']];
  const batch=await send({searchGroups,ids:['V5-H04-003'],standards:['客户代号 X903836 滚动轴承 技术条件']},'prepare');
  assert.equal(batch.ok,true);
  assert.equal(batch.partial,true);
  assert.equal(batch.results.cards.bodies,1);
  assert.equal(batch.results.standards.queued,0);
  assert.equal(batch.errors[0].error,'DESIGN_PUBLIC_TERMS_ONLY');
  assert.ok(batch.publicTerms.includes('滚动轴承'));
  assert.doesNotMatch(JSON.stringify(batch.publicTerms),/客户|X903836/);
  assert.equal(batch.searchGroups.length,2);
  const ids=batch.searchGroups.flatMap(group=>group.layers.flatMap(l=>l.ids));
  assert.ok(ids.length>0);
  assert.deepEqual(batch.matches.map(c=>c.id),[...new Set(ids)]);
  const id=batch.matches.find(c=>c.readable&&!c.readState).id;
  const find=async()=>(await send({searchGroups},'prepare')).matches.find(c=>c.id===id).readState;
  const {cards:[full]}=await send({ids:[id]},'prepare');
  assert.ok(full.body);
  assert.equal(await find(),'本步已读');
  const handoff=read();
  handoff.active.cardReaders[id]='previous-worker';
  write(handoff);
  assert.equal(await find(),'仅回执');
  assert.equal((await send({ids:[id]},'prepare')).cards[0].body,full.body);
  assert.equal((await send({ids:[id]},'prepare')).cards[0].bodyOmitted,true);
  const stale=read();stale.active.cardReads[id]='old-version';write(stale);
  assert.equal(await find(),'版本已变');
  assert.equal((await send({ids:[id]},'prepare')).cards[0].body,full.body);
  const queued=await send({standards:['滚动轴承']},'prepare');
  assert.equal(queued.partial,false);
  assert.deepEqual(queued.results.standards,{queued:1,receipts:0,referenceOnly:true});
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
  const alt={reference:'frame',from:'ik.answer',unit:'text',basis:'依据上游运动限位记录核对同一工况',status:'verified'};
  const proposed=input=>send({draftId,problems:[{id:'hardStop',inputSources:[input]}]},'validate_route');
  assert.match((await proposed({...alt,unit:'N'})).error,/ROUTE_INPUT_SOURCE_INVALID/);
  assert.match((await proposed({...alt,from:'geometry.answer'})).error,/ROUTE_INPUT_SOURCE_INVALID/);
  const alternate=await proposed(alt);
  assert.equal(alternate.valid,true,JSON.stringify(alternate));
  assert.equal(alternate.sourceGaps[0].alternatives[0].status,'pending_review');
  assert.deepEqual(alternate.sourceGaps[0].missing,['frame']);
  const corrected=await send({draftId,problems:[{id:'geometry',dependencies:card('x','frame').dependencies}]},'validate_route');
  assert.ok(corrected.valid);
  assert.equal(corrected.sourceGaps,undefined);
  assert.deepEqual(read(),s);
});

test('建模缺口可选联网，只发公开词，同基线复用且外部线索不能充当卡片或标准回执',{skip:!resolveCardPackageDir()},async t=>{
  const queries=[];
  const web={searchReady:async()=>true,async search(request,signal){
    queries.push(request.query);
    assert.ok(!signal.aborted);
    return {sources:[
      {title:'滚动轴承测试条目',url:'https://www.iso.org/standard/sample.html',snippet:'不可直接采用'},
      {title:'高温管道元件',url:'https://www.iso.org/standard/unrelated-heat.html'},
      {title:'滚动轴承',url:'https://www.iso.org/standard/sample.html#repeat'},
      {title:'滚动轴承',url:'https://www.iso.org.example.org/guide'},
      {title:'滚动轴承',url:'https://support.industry.siemens.com/forum/test'},
      {title:'滚动轴承',url:'https://www.iso.org/redirect?url=https://example.org'},
      {title:'滚动轴承',url:'https://www.iso.org/%62log/test'},
      {title:'其他标准',url:'https://www.iso.org/standard/unrelated.html'},
      {title:'滚动轴承',url:'http://www.iso.org/standard/notls'},
      {title:'滚动轴承',url:'javascript:bad()'},{title:'滚动轴承',url:'https://private:secret@www.iso.org/standard/bad'}
    ]};
  }};
  const {send,read,write,searches,confirm,guard}=await repairDraft(t,false,web);
  assert.match(guard('root','web_search'),/ENGINEERING_RESEARCH_ONLY/);
  assert.match(guard('root','web_fetch'),/ENGINEERING_RESEARCH_ONLY/);
  assert.equal(guard('root','pwsh'),undefined);
  assert.equal(guard('planner','web_search'),undefined);
  assert.equal((await send({web:true},'prepare')).error,'MODEL_WEB_SCOPE_REQUIRED');
  const s=read();
  s.baseline.requirement.text='不公开客户代号 X903836';
  Object.assign(s.cardPlan,{expanded:true,selectionOptimization:{webSearch:{terms:['滚动轴承','高温','客户代号 X903836']}}});
  write(s);
  assert.equal((await send({web:'https://example.org/private'},'prepare')).error,'MODEL_WEB_SCOPE_REQUIRED');
  assert.equal(queries.length,0);
  const answer=await confirm({web:true});
  assert.ok(answer.ok,JSON.stringify(answer).slice(0,250));
  assert.equal(answer.webReceipt.status,'官方来源待核');
  assert.equal(answer.webReceipt.sources.length,1);
  assert.equal(answer.webReceipt.sources[0].host,'iso.org');
  assert.equal(answer.webReceipt.sources[0].snippet,undefined);
  assert.deepEqual(searches,[answer.webReceipt.sessionId]);
  assert.equal(answer.webReceipt.parentSession,'planner');
  assert.equal(answer.webReceipt.referenceOnly,true);
  assert.deepEqual((await send({web:true},'prepare')).webReceipt,answer.webReceipt);
  assert.equal(queries.length,1);
  assert.match(queries[0],/滚动轴承/);
  assert.match(queries[0],/高温/);
  assert.doesNotMatch(queries[0],/客户|X903836|https?:/);
  const after=read();
  assert.deepEqual(after.active.packet.webReceipt,answer.webReceipt);
  assert.equal(after.workerSessions[after.workers.research].parentSession,'planner');
  assert.deepEqual(after.active.standards,s.active.standards);
  assert.deepEqual(after.active.cardReads,s.active.cardReads);
  assert.equal(after.rounds.used,s.rounds.used);
  delete after.webReceipt;
  write(after);
  const resumed=await confirm({web:true});
  assert.equal(resumed.webReceipt.sessionId,answer.webReceipt.sessionId);
  assert.deepEqual(searches,[after.workers.research,after.workers.research]);
  assert.equal(resumed.webReceipt.retrievedCount,0);
  assert.equal(resumed.webReceipt.evidenceGap.available,false);
  assert.equal((await send({web:true,webTerms:['客户代号 X903836']},'prepare')).error,'DESIGN_PUBLIC_TERMS_ONLY');
  const selected=await confirm({web:true,webTerms:['齿轮']});
  assert.deepEqual(selected.webReceipt.terms,['齿轮']);
  assert.equal(selected.results.web.retrieved,0);
  assert.equal(queries.length,3);
  const again=await send({web:true},'prepare');
  assert.deepEqual(again.webReceipt,resumed.webReceipt);
  assert.equal(queries.length,3);
});
test('题录退审后先确认正文方向，旧档重新分离设计缺口，跳过后不追问',{skip:!resolveCardPackageDir()},async t=>{
  const {call,state:s,read,write,searches,messages}=fixture(t);
  const gaps=['无对应校核题，可靠性数据另取证，后续无承接题','【验收缺证】pump.answer：低温性能缺原厂曲线'];
  s.phase='returned';s.startupApproval={planner:'planner'};s.cards=[card('pump')];
  s.baseline.requirement.text='设计低温离心泵';
  s.route={parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  const decision={terms:['离心泵'],declinedTerms:['低温'],baselineVersion:'1',messageId:'catalog'};
  s.designAudit={identity:{cardId:'dsh-design-audit',baselineVersion:'1'},parameters:{route:'route',verdict:'return',gaps,standardDecision:decision}};
  s.evidenceUnavailable={terms:[],required:gaps.slice(1),gaps,blockingGaps:0};
  write(s);
  const view=await call('root','status');
  assert.deepEqual(read(),s);
  assert.equal(view.nextAction,'research');
  assert.deepEqual(view.evidenceUnavailable.gaps,gaps.slice(1));
  assert.deepEqual(view.gaps.map(g=>g.action),['replan','research']);
  const ask=await call('root','research');
  assert.deepEqual(read().question.web,['离心泵']);
  assert.deepEqual(searches,[]);
  const questions=ask.question.items,id='skip-all';
  const answers=questions.map(q=>({id:q.id,selected:['不查此项']}));
  messages.push({role:'assistant',content:[{type:'tool-call',id,name:'ask_user_question',arguments:{questions}}]},
    {role:'tool',id:'answer',toolCallId:id,source:{kind:'tool',callId:id},content:[{type:'text',text:JSON.stringify({answers})}]});
  assert.equal((await call('root','capture')).nextAction,'decide_evidence');
  assert.equal((await call('root','status')).nextAction,'decide_evidence');
  assert.deepEqual(searches,[]);
  assert.equal((await call('root','decide_evidence',{choice:'relax'})).error,'EVIDENCE_ACCEPTANCE_REQUIRED');
});

test('旧任务缺工况时拒绝重复补证，按原需求补问，草稿不继承签核',{skip:!resolveCardPackageDir()},async t=>{
  const {call,state:s,write,read,messages}=fixture(t);
  const gap='【验收缺证】boat.reserve：返程余量尚未确认',url='https://example.org/sheet?v=2';
  s.modelScope=true;s.expandCards=true;s.phase='returned';
  s.baseline.requirement.text='全新设计一艘巡检艇，航程10海里';
  s.startupApproval={planner:'planner'};s.cards=[card('boat')];
  s.route={identity:{taskId:s.taskId,cardId:'route'},parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  s.designAudit={identity:{cardId:'dsh-design-audit',baselineVersion:'1'},parameters:{route:'route',verdict:'return',gaps:[gap]}};
  s.evidenceUnavailable={terms:[],required:[gap],gaps:[gap],blockingGaps:0};
  s.evidencePolicy={choice:'supplement',sources:[url+'（手册封面）']};
  write(s);
  const status=await call('root','status');
  assert.deepEqual(status.evidenceUnavailable.missingScope,['scopeRange','scopeReserve']);
  for(const action of ['reaudit','decide_evidence'])
    assert.equal((await call('root',action,{choice:'supplement',sources:[url]})).error,'EVIDENCE_UNCHANGED');
  assert.deepEqual(read(),s);
  const revise=()=>call('root','revise',{missingScope:true});
  assert.equal((await call('planner','revise',{missingScope:true})).ok,false);
  const q=(await revise()).question;
  assert.deepEqual(q.items.map(i=>i.key),status.evidenceUnavailable.missingScope);
  assert.equal((await revise()).ok,false);
  assert.equal((await call('root','capture')).ok,false);
  const next=read();
  assert.equal(next.baselineVersion,'2');
  assert.equal(next.scopeRepairDraft.problems[0].id,'boat');
  assert.deepEqual(next.routeRequest.priorGaps,[gap]);
  for(const key of ['route','startupApproval','designAudit','evidencePolicy'])assert.equal(next[key],undefined);
  hostForm(messages,q.items);
  assert.equal((await call('root','capture')).ok,true);
  assert.equal(read().active.identity.cardId,'baseline');
});

test('旧档仅缺未执行题的输出时可原路复审，不能自动通过、反复重排或换审核对象',{skip:!resolveCardPackageDir()},async t=>{
  const {call,state:s,write,read}=fixture(t);
  const gap='【验收缺证】pump.answer：尚未提供专家卡实际输出文本';
  s.baseline.requirement.text='设计循环泵';
  s.phase='returned';s.startupApproval={planner:'planner'};s.cards=[card('pump')];
  s.route={parameters:{problems:s.cards,selected:[],excluded:[]},receipt:{result:{sha256:'route'}}};
  s.designAudit={identity:{cardId:'dsh-design-audit',baselineVersion:'1'},parameters:{route:'route',verdict:'return',gaps:[gap]}};
  s.evidenceUnavailable={terms:[],required:[gap],gaps:[gap],blockingGaps:0};
  write(s);
  const status=await call('root','status');
  assert.equal(status.nextAction,'reaudit');
  assert.deepEqual(status.executionChecks,[gap]);
  assert.deepEqual(read().designAudit,s.designAudit);
  const reason='原审稿把待求输出当成了输入，复查求解条件';
  assert.equal((await call('root','replan',{reason})).error,'DESIGN_SCOPE_REVIEW_REQUIRED');
  assert.equal((await call('planner','reaudit',{reason})).ok,false);
  const next=await call('root','reaudit',{reason});
  assert.equal(next.ok,true,JSON.stringify(next).slice(0,250));
  assert.equal(read().active.identity.cardId,'dsh-design-audit');
  assert.equal(read().designAudit,undefined);
  assert.deepEqual(read().results,{});
  assert.equal((await call('root','reaudit',{reason})).ok,false);
});

test('同一签发范围只隔离原缺证。设计错误、新工况与失效回执仍拦截',async t=>{
  const {call,state:s,read,write,workflowFile}=fixture(t);
  const gap='【验收缺证】fan.noise：低速工况缺少原厂噪声测试报告';
  const fault='【设计错误】fan.method：叶轮直径大于壳体内径，存在干涉。';
  const depth='通风机概念设计，不含噪声验收',worker='planner';
  const depthDecision={messageId:'answer',humanConfirmed:true,verified:false,depth,scope:[gap],excludedChecks:[],excludedOutputs:[]};
  const initial={worker,identity:{taskId:s.taskId,cardId:'baseline',baselineVersion:'1'},parameters:{depth,depthDecision}};
  const bytes=JSON.stringify(initial),sha256=createHash('sha256').update(bytes).digest('hex'),path=workflowFile+'.baseline';
  writeFileSync(path,bytes);
  s.baselineAssessment={...initial,receipt:{result:{path,sha256}}};
  s.startupApproval={actor:s.root,messageId:'startup',question:'approval',planner:worker,result:sha256};
  Object.assign(s.baseline,{depth,depthDecision,frozen:initial.parameters});
  s.baselineVersion='2';s.phase='returned';s.cards=[card('fan')];
  s.route={parameters:{problems:s.cards},receipt:{result:{sha256:'route'}}};
  s.designAudit={identity:{cardId:'dsh-design-audit',baselineVersion:'2'},parameters:{route:'route',verdict:'return',gaps:[gap,fault]}};
  s.evidenceUnavailable={required:[gap],gaps:[gap],blockingGaps:1};
  write(s);
  const view=await call('root','status');
  assert.equal(view.nextAction,'replan',JSON.stringify(view).slice(0,200));
  assert.deepEqual(view.gaps.map(x=>x.gap),[fault]);
  assert.deepEqual(view.deferredEvidence.gaps,[gap]);
  assert.equal(view.deferredEvidence.verified,false);
  assert.deepEqual(read().designAudit,s.designAudit);
  s.designAudit.parameters.gaps=[gap];write(s);
  assert.equal((await call('root','status')).nextAction,'reaudit');
  const both='【验收缺证】fan.noise、fan.speed：工况为低速；所缺依据为原厂噪声测试 900 rpm';
  const reordered=both.replace('fan.noise、fan.speed','fan.speed、fan.noise');
  const logged='【验收缺证】fan.sound：工况为夜间额定转速；所缺依据为噪声试验正文，standardReceipts仅题录待核且webReceipt FETCH_FAILED(retrievedCount=0)，ISO 9999-2020其他产品不适用。';
  depthDecision.scope.push(both,logged);
  const current=JSON.stringify(initial);
  writeFileSync(path,current);
  s.startupApproval.result=s.baselineAssessment.receipt.result.sha256=createHash('sha256').update(current).digest('hex');
  const modified=[reordered.replace('900','950'),reordered.replace('低速','高速'),reordered.replace('fan.speed','fan.power')];
  s.designAudit.parameters.gaps=[reordered,...modified];write(s);
  const next=await call('root','status');
  assert.deepEqual(next.deferredEvidence.gaps,[reordered]);
  assert.deepEqual(next.evidenceUnavailable.required,modified);
  assert.equal(next.evidenceUnavailable.scopeUpdate,undefined);
  const retry=logged.replace('仅题录待核且','为空、').replace('其他产品','').replace('。','；与上轮v7同因未闭合。');
  const changed=[retry.replace('2020','2021'),retry.replace('噪声试验','振动试验'),retry.replace('Count=0','Count=1'),
    retry.replace('夜间','白天'),retry.replace('不适用','且方案错误不适用'),retry+'还缺高温工况的声学数据。',retry+'设计校核未计冲击。'];
  s.designAudit.parameters.gaps=[retry,...changed,fault];write(s);
  const again=await call('root','status');
  assert.deepEqual(again.deferredEvidence.gaps,[retry]);
  assert.equal(again.deferredEvidence.verified,false);
  assert.deepEqual(again.gaps.map(r=>r.gap),[...changed,fault]);
  assert.deepEqual(read().designAudit,s.designAudit);
  s.designAudit.parameters.gaps=[gap];
  const other=gap.replace('低速','高速');
  s.designAudit.parameters.gaps.push(other);write(s);
  assert.deepEqual((await call('root','status')).evidenceUnavailable.required,[other]);
  s.designAudit.parameters.gaps=[gap];write(s);
  writeFileSync(path,bytes+' ');
  assert.equal((await call('root','status')).nextAction,'decide_evidence');
});

test('摘要匹配不能代替正文，零正文只在再次确认后按主题拆查',{skip:!resolveCardPackageDir()},async t=>{
  const queries=[];
  const web={search:async({query})=>{
    queries.push(query);
    return {sources:[{title:'无关的传动件目录',summary:'密封件',url:'https://www.iso.org/standard/123'}]};
  },fetch:async({url})=>({url,statusCode:200,body:{content:'其他零件'}})};
  const {call,state:s,messages,read,write}=fixture(t,web);
  s.baseline.requirement.text='低温密封件，客户 X903836';
  s.phase='returned';s.designAudit={parameters:{verdict:'return'}};
  s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  write(s);
  const ask=data=>call('root','research',data);
  const confirm=async q=>{
    hostForm(messages,q.items.map(i=>({...i,key:i.id})));
    return (await call('root','capture')).webReceipt;
  };
  const rejected=await ask({webTerms:['客户 X903836 的低温密封设备']});
  assert.deepEqual(rejected.allowed,['密封件','低温']);
  const proposal=await ask({});
  assert.ok(proposal.ok,JSON.stringify([proposal.error,proposal.hint]));
  const original=proposal.question;
  assert.deepEqual((await ask({})).question,original);
  assert.equal(queries.length,0);
  const first=await confirm(original);
  assert.deepEqual(first.sources,[]);
  assert.equal(first.evidenceGap.reason,'BODY_TOPIC_MISMATCH');
  const cached=await ask({});
  assert.equal(cached.webReceipt.retrievedCount,0);
  assert.equal(cached.searched,false);
  assert.equal(cached.reused,true);
  assert.match(cached.researchNext,/retry:true/);
  const redo=await ask({retry:true});
  assert.equal(queries.length,1);
  assert.equal((await call('root','capture')).error,'EXPERT_HOST_ANSWER_REQUIRED');
  web.fetchReady=()=>false;
  const retry=await confirm(redo.question);
  assert.equal(retry.evidenceGap.reason,'FETCH_NOT_READY');
  assert.equal((await ask({retry:true})).error,'RESEARCH_RETRY_DENIED');
  assert.equal(queries.length,3);
  for(const q of queries.slice(1))assert.equal(['密封','低温'].filter(t=>q.includes(t)).length,1);
  assert.doesNotMatch(queries.join(' '),/客户|X903836/);
  assert.equal(read().phase,'returned');
  assert.equal(read().executionPlan,undefined);
});

test('2.4 分词后正文偏题，换版或显式重试须重新确认并更换查询，不能无限重查',{skip:!resolveCardPackageDir()},async t=>{
  const terms=['无人机','低温','电池'],queries=[],fetched=[];
  const old='https://ieeexplore.ieee.org/document/123';
  const {call,state:s,messages,write,read}=fixture(t,{
    search:async({query})=>{
      queries.push(query);
      return {sources:[{url:old,title:'Battery'},{url:'https://ntrs.nasa.gov/citations/456',title:'UAV test report'}]};
    },
    fetch:async({url})=>{fetched.push(url);return {url,statusCode:200,body:{content:'未匹配正文'}};}
  });
  s.baseline.requirement.text='客户 X903836 的低温无人机电池';
  s.phase='returned';s.designAudit={parameters:{verdict:'return'}};
  s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.webReceipt={terms,requestedTerms:terms,focused:true,finished:true,baselineVersion:'1',messageId:'prior',
    retrievedCount:0,fetchIssues:['BODY_TOPIC_MISMATCH'],sources:[{url:old,host:'ieeexplore.ieee.org',fetchStatus:'BODY_TOPIC_MISMATCH'}]};
  write(s);
  const ask=data=>call('root','research',data);
  const invalid=await ask({webTerms:['无人机 结冰 防冰 试验方法','客户 X903836']});
  assert.match(invalid.hint,/示例.*完整词库/);
  assert.ok(invalid.allowed.includes('结冰'));
  assert.doesNotMatch(JSON.stringify(invalid),/X903836/);
  assert.match((await ask({webTerms:terms})).researchNext,/retry:true/);
  for(const version of ['1','2']){
    s.baselineVersion=version;write(s);
    const proposal=await ask(version==='1'?{retry:true}:{webTerms:terms});
    assert.match(proposal.question.items[0].question,/上次/);
    assert.equal(queries.length,0);
    hostForm(messages,proposal.question.items.map(i=>({...i,key:i.id})));
    const result=await call('root','capture');
    assert.equal(result.webReceipt.alternate,true);
    assert.equal(result.webReceipt.retrievedCount,0);
    assert.equal(queries.length,3);
    assert.match(queries[0],/UAV/);
    assert.doesNotMatch(queries.join(' '),/客户|X903836|ieeexplore/);
    assert.deepEqual(fetched,['https://ntrs.nasa.gov/citations/456']);
    assert.equal((await ask({retry:true})).error,'RESEARCH_RETRY_DENIED');
    assert.equal((await ask({webTerms:terms})).reused,true);
    assert.equal(read().phase,'returned');
    queries.length=fetched.length=0;
  }
});

test('旧方案改用确认工况提问，跳过或自填不外发，换范围须新回执',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,write,call,searches,messages,confirm}=await repairDraft(t,false,{search:async()=>({sources:[]})});
  const s=read();
  s.baseline.requirement.text='客户 X903836 的低温输送机';
  s.cardPlan.selectionOptimization={webSearch:{terms:['专门','物质'],data:{web:true}}};
  write(s);
  assert.equal((await send({web:true},'prepare')).phase,'blocked');
  const q=read().question;
  assert.deepEqual(q.topics,['输送机','低温']);
  assert.equal((await call('root','capture',{answers:[{id:q.items[0].id,selected:['性能与适用工况']}]})).error,'EXPERT_HOST_ANSWER_REQUIRED');
  assert.equal((await send({web:true},'prepare')).stopped,true);
  assert.deepEqual(read().question,q);
  const items=q.items.map(i=>({...i,key:i.id}));
  hostForm(messages,items,true);
  assert.equal((await call('root','capture')).error,'EXPERT_ANSWER_INCOMPLETE');
  hostForm(messages,items);
  messages.at(-1).content[0].text=JSON.stringify({answers:items.map(({id},i)=>({id,selected:[],custom:i?'X903836':''}))});
  const local=await call('root','capture');
  assert.equal(local.webReceipt.skipped,true);
  assert.deepEqual(local.webReceipt.terms,[]);
  assert.equal((await send({research:true},'read')).webReceipt.skipped,true);
  assert.equal((await send({web:true},'prepare')).webReceipt.skipped,true);
  assert.equal(searches.length,0);
  assert.equal(read().rounds.used,0);
  await confirm({web:true,webTerms:['滚动轴承']});
  assert.equal(searches.length,1);
  assert.doesNotMatch(JSON.stringify(read().webReceipt),/X903836/);
});

test('检索零结果可追溯，不手写历史首条或误开技能模型，旧会话避开、同版复用',{skip:!resolveCardPackageDir()},async t=>{
  const queries=[];
  const {send,call,read,write,researchEvents,confirm}=await repairDraft(t,false,{search:async({query})=>{
    queries.push(query);
    return {sources:[
      {url:'https://x:secret@example.org/doc?private=foo#bad',title:'滚动轴承',summary:'禁止转发摘要'},
      {url:'https://www.iso.org/standard/other',title:'无关资料'},
      {url:'https://www.iso.org/standard/404',title:'滚动轴承'}
    ]};
  },fetch:async()=>({statusCode:404})});
  const s=read();
  Object.assign(s.cardPlan,{expanded:true,selectionOptimization:{webSearch:{terms:['滚动轴承']}}});
  s.workers.research='old';s.workerSessions={old:{parentSession:'planner'}};
  write(s);
  const {webReceipt:r}=await confirm({web:true});
  assert.notEqual(r.sessionId,'old');
  assert.equal(r.finished,true);
  assert.equal(r.resultCount,3);
  assert.deepEqual(r.sources,[]);
  assert.equal(queries.length,1);
  assert.deepEqual(r.queries,queries);
  assert.ok(r.attempted_domains.includes('iso.org'));
  assert.equal(r.rejected.length,3);
  assert.ok(r.rejected.every(x=>x.reason&&x.url));
  assert.doesNotMatch(JSON.stringify(r),/secret|private|foo|#bad|禁止转发/);
  const poll=(await call('root','status')).webReceipt;
  assert.equal(poll.sourceCount,0);
  assert.equal(poll.finished,true);
  assert.deepEqual(poll.rejected,r.rejected);
  const next=read();delete next.webReceipt;write(next);
  assert.equal((await confirm({web:true})).webReceipt.sessionId,r.sessionId);
  assert.deepEqual(researchEvents,['reject','reject']);
});
test('联网不可用时保留本地卡片和缺口，不把网络失败当作审核通过',{skip:!resolveCardPackageDir()},async t=>{
  const {confirm,read,write}=await repairDraft(t,false,{searchReady:async()=>false,search(){throw Error('offline')}});
  const s=read();
  Object.assign(s.cardPlan,{expanded:true,selectionOptimization:{webSearch:{terms:['尺寸公差']}}});
  write(s);
  const reply=await confirm({web:true,terms:['尺寸公差']});
  assert.ok(reply.ok&&reply.groups.length===2);
  assert.equal(reply.webReceipt.status,'宿主未启用联网检索');
  assert.equal(reply.webReceipt.finished,true);
  assert.deepEqual(reply.webReceipt.queries,[]);
  assert.deepEqual(reply.webReceipt.attempted_domains,[]);
  assert.deepEqual(reply.webReceipt.sources,[]);
  assert.equal(read().executionPlan,undefined);
});

test('只读取合格发布站点，跨站跳转和非成功状态不给原文回执',{skip:!resolveCardPackageDir()},async t=>{
  const seen=[];
  const web={search:async()=>({sources:['good','jump','missing','blog'].map(name=>({
    url:'https://www.iso.org/'+name+'/doc',title:'滚动轴承',summary:'搜索摘要不应进入回执'
  }))}),fetch:async({url})=>{
    seen.push(url);
    return {url:url.includes('/jump/')?'https://example.org/unofficial':url,statusCode:url.includes('/missing/')?404:200,
      body:{content:'<script>untrusted()</script><p>滚动轴承   原文片段</p>'}};
  }};
  const {confirm,read,write}=await repairDraft(t,false,web);
  const s=read();
  Object.assign(s.cardPlan,{expanded:true,selectionOptimization:{webSearch:{terms:['滚动轴承']}}});
  write(s);
  const {webReceipt:r}=await confirm({web:true});
  assert.equal(seen.length,3);
  assert.equal(r.sources.length,1);
  assert.equal(r.sources[0].retrieved,true);
  assert.equal(r.sources[0].excerpt,'滚动轴承 原文片段');
  assert.equal(r.referenceOnly,true);
  // A temperature alone cannot verify the application in the actual body.
  const next=read();
  delete next.webReceipt;
  next.cardPlan.selectionOptimization.webSearch.terms=['滚动轴承','高温'];
  web.search=async()=>({sources:[{url:'https://www.iso.org/good/doc',title:'高温滚动轴承'}]});
  web.fetch=async({url})=>({url,statusCode:200,body:{content:'高温环境下的其他设备'}});
  write(next);
  const lead=(await confirm({web:true})).webReceipt.sources[0];
  assert.equal(lead.retrieved,false);
  assert.equal(lead.excerpt,undefined);
});

test('检索代理错误父级、提前结束、调用取消时不转入模型或占用提交',{skip:!resolveCardPackageDir(),timeout:2500},async()=>{
  const {createWebResearch}=await import('../lib/card-library/web-research.js');
  for(const mode of ['parent','ended','cancel']){
    const parent={id:'planner',session:{id:'planner',parent:'root'}},agents=new Map([['planner',parent]]);
    const signal=new AbortController();
    let calls=0;
    const ctx={agents,web:{search(){calls++;return new Promise(()=>{})}},subagents:{
      async startActivation({childId,prompt}){
        if(mode==='ended')return {childId,result:Promise.resolve()};
        const agent={id:childId,session:{id:childId,parent:mode==='parent'?'root':'planner'}};
        agents.set(childId,agent);
        const result=helper.preStep({agent,messages:[{source:{kind:'agent-message',senderSessionId:'planner'},content:prompt}]});
        if(mode==='cancel')setImmediate(()=>signal.abort());
        return {childId,result};
      }
    }};
    const helper=createWebResearch(ctx,agent=>({id:agent.id,parent:agent.session.parent}));
    const state={root:'root',workers:{planner:'planner'},cardPlan:{selectionOptimization:{webSearch:{terms:['滚动轴承']}}}};
    const r=await helper.run(state,{agent:parent,signal:signal.signal},['滚动轴承']);
    assert.match(r.status,mode==='parent'?/身份不匹配/:mode==='ended'?/提前结束/:/取消|中止/);
    assert.equal(calls,mode==='cancel'?1:0);
    assert.deepEqual(r.sources,[]);
    helper.dispose();
  }
});

test('离线检索另起 caller，在线复用，只消费已绑定总控的检索拒绝通知',{skip:!resolveCardPackageDir()},async t=>{
  const {createWebResearch}=await import('../lib/card-library/web-research.js');
  const parent={id:'planner',session:{id:'planner',parent:'root'}};
  const agents=new Map([['planner',parent]]),started=[],resumed=[];
  const ctx={agents,web:{search:async()=>({sources:[]})},subagents:{
    async startActivation({childId,delivery,prompt}){
      started.push(delivery);
      const agent={id:childId,session:{id:childId,parent:'planner'}};
      agents.set(childId,agent);
      const result=helper.preStep({agent,messages:[{source:{kind:'agent-message',senderSessionId:'planner'},content:prompt}]});
      return {childId,result};
    },
    async prompt({childSessionId,requestId,content}){
      resumed.push(childSessionId);
      await helper.preStep({agent:agents.get(childSessionId),messages:[{source:{kind:'user',rpcId:requestId},content}]});
    }
  }};
  const helper=createWebResearch(ctx,a=>({id:a.id,parent:a.session.parent}));
  t.after(helper.dispose);
  const state={root:'root',workers:{planner:'planner',research:'cold'},workerSessions:{cold:{parentSession:'planner',researchProtocol:2}}};
  helper.restore('cold','planner');
  const source={kind:'subagent-settled',form:'notice',stopReason:'refusal',senderSessionId:'cold'};
  assert.equal(helper.isSettlement('planner',source),true);
  assert.equal(helper.isSettlement('root',source),false);
  assert.equal(helper.isSettlement('planner',{...source,stopReason:'error'}),false);
  assert.equal(helper.isSettlement('planner',{...source,senderSessionId:'design'}),false);
  const run=()=>helper.run(state,{agent:parent},['滚动轴承']);
  const {sessionId}=await run();
  assert.ok(sessionId&&sessionId!=='cold');
  assert.equal((await run()).sessionId,sessionId);
  assert.deepEqual(started,['caller']);assert.deepEqual(resumed,[sessionId]);
});

test('BUG-01 通过预检后同时误带 draftId 与 previewId 仍按预检内容归档；错号或过期仍拒绝',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,call,draftId}=await repairDraft(t,false);
  const first=await send({draftId,problems:[{id:'geometry',method:'按实测底座尺寸与安装间距复核'}]},'validate_route');
  assert.equal(first.valid,true,JSON.stringify(first).slice(0,300));
  // 预检号与当前底稿号同时出现时，按预检内容归档，回执明确采用了 previewId，不扣额外次数。
  const committed=await send({previewId:first.previewId,draftId});
  assert.equal(committed.phase,'closing',JSON.stringify(committed).slice(0,300));
  assert.equal(committed.previewIdUsed,true);
  const done=read();
  assert.equal(done.routeMetrics.submits,1);
  assert.equal(done.history[0].rounds,1);
  assert.equal(done.cards.find(c=>c.id==='geometry').method,'按实测底座尺寸与安装间距复核');
});

test('BUG-01 预检混用错号不污染草稿，正式提交按错误原因分类且退还格式次数',{skip:!resolveCardPackageDir()},async t=>{
  const {send,read,draftId}=await repairDraft(t,false);
  const first=await send({draftId,problems:[{id:'geometry',method:'按实测底座尺寸复核'}]},'validate_route');
  assert.ok(first.valid,JSON.stringify(first).slice(0,300));
  const wrong=await send({previewId:first.previewId,draftId:'wrong'});
  assert.equal(wrong.error,'ROUTE_PATCH_INVALID');
  assert.match(wrong.hint,/previewId 与 draftId 二选一/);
  assert.match(wrong.hint,/只传最新 previewId/);
  const s=read();
  assert.equal(s.rounds.used,0);
  // 错号正式提交：同时带 previewId 与不匹配的 draftId 时仍拒绝并退还格式次数，不改写当前预检。
  const rej=await send({previewId:first.previewId,draftId:'wrong'});
  assert.equal(rej.error,'ROUTE_PATCH_INVALID');
  assert.equal(rej.quotaRefunded,true);
  assert.equal(read().rounds.used,0);
  // 同一次错误之后仍能按原 previewId 正确归档。
  const ok=await send({previewId:first.previewId});
  assert.equal(ok.phase,'closing',JSON.stringify(ok).slice(0,300));
  const done=read();
  assert.equal(done.routeMetrics.submits,3,'submits 统计全部正式调用（含格式拒收）；内容计次仍为 1');
  assert.equal(done.history[0].rounds,1);
});

test('BUG-01 单位不匹配报错带量纲说明，错误单位不会被静默换算或放行',async t=>{
  const {call,read,write,state:s}=fixture(t);
  const identity={taskId:s.taskId,cardId:'route',stepId:'2.1',baselineVersion:'1'};
  s.modelScope=true;s.startupApproval={planner:'planner'};
  s.cardPlan={selected:[],pending:[],excluded:[],alternatives:[],questions:[],relations:[]};
  s.active={identity,role:'planner',worker:'planner',packet:{cardPlan:s.cardPlan},dependencies:[]};
  s.rounds={identity,role:'planner',used:0,limit:3};
  write(s);
  const bad={id:'missionTimeCalc',role:'math',rule:'sum',problem:'累计分阶段任务时间',
    inputs:[{key:'takeoffDurationS',unit:'s',value:30,question:'设计初值：按任务剖面取30s'}],
    outputs:[{key:'missionTimeS',unit:'m'}],dependencies:[],checks:[{id:'check',criterion:'单位与求和复核'}]};
  const r=await call('planner','validate_route',{problems:[bad],basis:['合成工况'],calculations:'按任务剖面求和'},identity);
  assert.equal(r.valid,false);
  assert.ok(r.errors?.length||r.error,JSON.stringify(r).slice(0,300));
  assert.equal(read().routeMetrics?.submits??0,0,'预检只读不计正式提交');
});
