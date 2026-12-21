import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-memory-guarded/lib/step-memory.js';
import { projectEngineeringWorkflow } from '../../dsh-engineering-ui/lib/run-log/run-log-route.mjs';

const dir=mkdtempSync(join(tmpdir(),'dsh-project-'));
try {
  const workflowFile=join(dir,'workflow.json');
  const statePath=join(dir,'job.expert.json');
  const state=()=>JSON.parse(readFileSync(statePath,'utf8'));
  writeFileSync(workflowFile,JSON.stringify({task_id:'job',seven_stage_root_session_id:'root',analysis_engine:'seven_v03',param_depth:'full'}));
  const awakenings=[], agents=new Map(), hooks=new Map();
  const rootMessages=[{id:'raw',role:'user',source:{kind:'user'},
    content:[{type:'text',text:'Civilian shaft and hub fixture. Width is to be measured. No axial sliding.'}]}];
  const workers={planner:'planner',review:'review',design:'design',programmer:'programmer',analyst:'analyst'};
  function agent(id,parentSession) {
    const events=[];
    const a={session:{id,header:{id,parentSession},snapshotEvents:()=>events,
      deriveMessages:()=>id==='root' ? rootMessages : []},events,
      followup:()=>{ awakenings.push(id); }};
    agents.set(id,a);
    return a;
  }
  const root=agent('root',null), review=agent('review','planner'), design=agent('design','planner');
  const planner=agent('planner','root'), programmer=agent('programmer','planner'), analyst=agent('analyst','planner');
  const foreign=agent('foreign','planner');
  const memory=createStepMemory({sessions:{get:id=>agents.get(id)?.session},
    sessionPersistence:{locate:h=>({path:join(dir,h.id+'.jsonl')})}});
  let tool, attemptsToSpawn=0;
  const fresh=process.argv.includes('--fresh');
  const launched=[];
  install({agents,engineeringStepMemory:memory,subagents:{
    async startActivation(spec){
      attemptsToSpawn++;
      assert.ok(fresh);
      const created=agent(spec.childId,spec.parent.session.id);
      hooks.get('agent/created')({agent:created});
      launched.push({label:spec.label,parent:spec.parent.session.id});
      assert.ok(memory.isActive(created,state().active.identity));
      return {childId:spec.childId,result:Promise.resolve()};
    },prompt:async()=>{},
    listDescendants:async()=>fresh ? [] : [
      {id:workers.planner,label:'总计子代理'},{id:workers.review,label:'反驳'},
      {id:workers.design,label:'设计'},{id:workers.programmer,label:'编程助手'},{id:workers.analyst,label:'分析师'}
    ]
  },tools:{register:t=>{ tool=t; }},on:(k,f)=>hooks.set(k,f)},
  {stateDir:dir,workflowFile},x=>x);
  const call=async (a,action,data={},identity={})=>JSON.parse((await tool.execute({
    taskId:'job',action,...identity,dataJson:JSON.stringify(data)
  },{agent:a})).text);
  const reply=async (question,answer,selected=false)=>{
    const questions=Array.isArray(question)?question:[question];
    const id='answer-'+rootMessages.length+'-'+question.id, callId='ask-'+id;
    rootMessages.push({role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:callId,
      arguments:{questions}}]},
    {id,role:'tool',toolCallId:callId,source:{kind:'tool',callId},content:[{type:'text',
      text:JSON.stringify({answers:questions.map(q=>({id:q.id,selected:selected ? [answer] : [],
        ...(selected ? {} : {custom:typeof answer==='string'?answer:answer[q.key]})}))})}]});
    return call(root,'capture',{messageId:id});
  };
  const payload=(parameters,check='fit')=>({parameters,recommendation:'Select the verified mounting envelope',calculations:'Fixture calculation',
    checks:[{id:check,passed:true,evidence:'Fixture evidence'}],basis:['Fixture evidence'],unresolved:[]});
  const submit=(worker,parameters,check)=>call(worker,'submit',payload(parameters,check),state().active.identity);
  const turn=async a=>{
    hooks.get('agent/turn-stopping')({agent:a});
    await new Promise(resolve=>setTimeout(resolve,25));
    return call(root,'status');
  };
  const projected=a=>memory.project({sessionId:a.session.id,previous_response_id:'STALE',
    messages:[{role:'user',content:[{type:'text',text:'OLD_HISTORY'}]}],
    tools:['engineering_analysis_step','ask_user_question','web_search','write'].map(name=>({name}))}).options;
  const gate=expected=>{
    const toolsPath=fileURLToPath(new URL('../../../tools/',import.meta.url));
    const code='import sys; sys.path.insert(0,sys.argv[1]); from expert_stage_gate import read_design; r=read_design("job","root"); assert r["ok"] is (sys.argv[2]=="true"),r';
    const run=spawnSync('python',['-B','-c',code,toolsPath,String(expected)],
      {env:{...process.env,DSH_SEVEN_STAGE_STATE_DIR:dir,PYTHONIOENCODING:'utf8'},encoding:'utf8'});
    assert.equal(run.status,0,run.error?.message || run.stdout+run.stderr);
  };
  const width={key:'maxWidth',unit:'mm',question:'What maximum installation width was measured?',min:1,max:400,
    options:['50 cm','28 cm','30 cm']};
  const fit={id:'fit',problem:'Size the fixture to the mounting width',method:'Compare against available space',
    inputs:[width],outputs:[{key:'width',unit:'mm',min:1,max:400}],dependencies:[],
    checks:[{id:'fit',criterion:'The fixture fits the mounting envelope'}]};

  let status=await call(root,'start',{requirementMessageId:'raw'});
  assert.deepEqual(status.question.items.map(q=>q.key),['use','load','space','acceptance']);
  assert.equal(status.active,undefined);
  const fields=status.question.items;
  assert.equal((await reply(fields.map(q=>({...q,question:'改写'})),'伪造')).error,'EXPERT_ANSWER_INCOMPLETE');
  status=await reply(fields,{use:'轴毂定位',load:'空载 0 N',space:'300',acceptance:''});
  assert.equal(status.question.waitingForData,true);
  assert.deepEqual(status.question.items.map(q=>q.key),['space','acceptance']);
  assert.equal((await call(root,'dispatch')).question.items[0].id,status.question.items[0].id);
  status=await reply(status.question.items,{space:'300 mm 台面螺栓安装',acceptance:'室内重复定位误差 1 mm'});
  assert.equal(state().active.packet.confirmedInputs.load.value,'空载 0 N');
  assert.equal(status.active.stepId,'1.1',JSON.stringify(status));
  if (fresh) {
    assert.deepEqual(launched,[{label:'工程总控',parent:'root'}]);
    const owner=agents.get(state().workers.planner);
    const baseline={functions:['Position shaft hub'],boundaries:['Mounting envelope'],
      operatingConditions:['Indoor'],acceptance:['Fit confirmed'],depth:'CAD'};
    await submit(owner,baseline);
    status=await turn(owner);
    await reply(status.question.items[0],'批准',true);
    await submit(owner,{problems:[{...fit,inputs:[]}]});
    status=await turn(owner);
    assert.equal(status.role,'design');
    assert.equal(launched.length,2);
    assert.deepEqual(launched[1],{label:'设计工程师',parent:owner.session.id});
    console.log('On-demand creation passed');
  } else {
  assert.deepEqual(awakenings,['planner']);
  assert.equal(attemptsToSpawn,0);
  assert.equal((await call(foreign,'read',{},status.active)).error,'EXPERT_STEP_IDENTITY_MISMATCH');
  assert.match(JSON.stringify(projected(planner).messages),/Width is to be measured/);
  assert.deepEqual(projected(planner).tools.map(t=>t.name),['engineering_analysis_step']);
  gate(false);
  const condition={key:'sliding',unit:'yes-no',question:'Is sliding required?'};
  assert.equal((await call(planner,'request',{group:'functions',fields:[condition]},status.active)).phase,'blocked');
  status=await call(root,'status');
  status=await reply(status.question.items[0],'未知',true);
  assert.equal(status.phase,'blocked');
  status=await reply(status.question.items[0],'否',true);
  assert.equal(state().baseline.inputs.sliding.value,'否');
  assert.equal((await call(planner,'request',{group:'boundaries',fields:[width]},status.active)).phase,'blocked');
  status=await call(root,'status');
  assert.equal((await call(root,'capture',{messageId:'raw'})).error,'EXPERT_HOST_ANSWER_REQUIRED');
  assert.ok(status.question.items.every(item=>Array.isArray(item.options)&&item.options.length>=2),'每个输入题都必须是选择题');
  assert.deepEqual(status.question.items[0].options.map(o=>o.label),['50 cm','28 cm','30 cm']);
  assert.match((await reply(status.question.items[0],'50 cm',true)).error,/OUT_OF_RANGE/);
  status=await reply(status.question.items[0],'28 cm',true);
  assert.equal(state().baseline.inputs.maxWidth.value,280);
  assert.equal(JSON.parse(projected(planner).messages[1].content[0].text).dependencies.find(dep=>dep.name==='maxWidth').value,280);
  const baseline={functions:['Locate a hub on a civilian shaft'],boundaries:['Mounting envelope'],
    operatingConditions:['Room-temperature operation'],acceptance:['Repeatable fit on the mounting surface'],depth:'CAD'};
  assert.equal((await submit(planner,{...baseline,problems:[fit]})).error,'PROJECT_BASELINE_INCOMPLETE');
  assert.equal((await submit(planner,baseline)).phase,'closing');
  status=await turn(planner);
  assert.equal(status.question.kind,'startup');
  assert.equal(state().cards.length,0);
  status=await reply(status.question.items[0],'批准',true);
  assert.equal(status.active.stepId,'2.1');
  assert.equal(state().active.worker,'planner');
  assert.equal((await submit(planner,{problems:[{...fit,role:'review'}]})).error,'PROJECT_ROLE_INVALID');
  assert.equal((await submit(planner,{problems:[{...fit,role:'programmer',rule:'unapproved'}]})).error,'PROJECT_CALCULATION_RULE_REQUIRED');
  assert.equal((await submit(planner,{problems:[{...fit,role:'analyst'}]})).error,'PROJECT_COMPARABLE_RESULTS_REQUIRED');
  const extended=process.argv.includes('--support');
  const jobs=[fit];
  if (extended) {
    const gap={key:'gap',unit:'mm',question:'What is the observed gap?',options:['25 mm','30 mm','35 mm']};
    const left={...fit,id:'first',role:'programmer',rule:'convert',inputs:[width]};
    const right={...fit,id:'second',role:'programmer',rule:'difference',inputs:[width,gap]};
    const compare={...fit,id:'comparison',role:'analyst',inputs:[],
      dependencies:['first','second'].map(cardId=>({cardId,field:'width',unit:'mm'}))};
    jobs.unshift(left,right,compare);
    fit.dependencies=[{cardId:'comparison',field:'width',unit:'mm'}];
    compare.outputs=[{key:'width',unit:'mm'}];
  }
  assert.equal((await submit(planner,{problems:jobs})).phase,'closing');
  status=await turn(planner);
  assert.equal(status.active.stepId,'2.2');
  if (extended) {
    assert.equal(state().active.worker,'programmer');
    assert.equal((await submit(programmer,{width:{value:240,unit:'mm'}})).error,'PROJECT_CALCULATION_MISMATCH: width');
    assert.equal((await submit(programmer,{width:{value:280,unit:'mm'}})).phase,'closing');
    status=await turn(programmer);
    assert.equal(status.phase,'blocked');
    assert.ok(status.question.items.every(item=>Array.isArray(item.options)&&item.options.length>=2));
    status=await reply(status.question.items[0],'30 mm',true);
    assert.equal((await submit(programmer,{width:{value:250,unit:'mm'}})).phase,'closing');
    status=await turn(programmer);
    assert.equal(state().active.worker,'analyst');
    assert.equal(state().active.dependencies.length,2);
    assert.equal((await submit(analyst,{width:{value:-30,unit:'mm'}})).phase,'closing');
    status=await turn(analyst);
    assert.equal(state().active.dependencies.length,1);
    assert.equal(state().active.dependencies[0].value,-30);
  }
  assert.equal(state().active.worker,'design');
  assert.equal((await call(design,'support',{},status.active)).error,'PROJECT_SUPPORT_REASON_INVALID');
  if (process.argv.includes('--reroute')) {
    const before=state().cards;
    assert.equal((await call(design,'support',{reason:'Missing confirmed datum',problems:[]},status.active)).phase,'closing');
    status=await turn(design);
    assert.equal(status.role,'planner');
    assert.equal(status.active.stepId,'2.1');
    assert.deepEqual(state().cards,before);
    assert.equal((await call(design,'submit',payload({problems:[]}),status.active)).error,'EXPERT_STEP_IDENTITY_MISMATCH');
    assert.equal((await submit(planner,{problems:jobs})).phase,'closing');
    status=await turn(planner);
    assert.equal(status.role,'design');
  }
  const first=projected(design);
  assert.doesNotMatch(JSON.stringify(first),/OLD_HISTORY|previous_response_id|first.width/);
  assert.match((await submit(design,{width:{value:500,unit:'mm'}})).error,/OUT_OF_RANGE/);
  assert.equal((await call(design,'submit',{...payload({width:{value:250,unit:'mm'}}),evidenceStatus:'reference'},status.active)).error,'PROJECT_REFERENCE_ONLY');
  const archives=join(dir,'job.expert-records');
  renameSync(archives,archives+'-saved');
  writeFileSync(archives,'simulated archive failure');
  assert.equal((await submit(design,{width:{value:25,unit:'cm'}})).ok,false);
  assert.equal(state().active.identity.cardId,'fit');
  rmSync(archives);
  renameSync(archives+'-saved',archives);
  assert.equal((await submit(design,{width:{value:25,unit:'cm'}})).phase,'closing');
  status=await turn(design);
  assert.equal(status.phase,'blocked');
  assert.equal(status.active,undefined);
  const baseVersion=status.baselineVersion, priorFit=state().results.fit.receipt;
  assert.deepEqual(status.question.items.map(q=>q.key),['cad_dimensions','cad_datum','cad_fit','cad_material','cad_source']);
  status=await reply(status.question.items,{cad_dimensions:'需按图纸或实测补证',cad_datum:'底面中心',
    cad_fit:'H7/g6',cad_material:'6061',cad_source:'图纸 F-01 R2'});
  assert.deepEqual(status.question.items.map(q=>q.key),['cad_dimensions']);
  status=await reply(status.question.items,'定位板宽 250 mm');
  assert.equal(status.active.cardId,'dsh-cad-handoff');
  assert.equal(state().active.packet.inputs.cad_material.value,'6061');
  assert.equal((await call(design,'support',{reason:'还缺固定孔间距及图纸位置'},status.active)).phase,'blocked');
  status=await call(root,'status');
  assert.equal(status.question.items[0].key,'cad_supplement_1');
  assert.equal((await call(design,'submit',{},status.active)).error,'EXPERT_STEP_ACTION_DENIED');
  status=await reply(status.question.items,'图纸 F-01 R2 固定孔距 50 mm');
  assert.equal(status.baselineVersion,baseVersion);
  assert.deepEqual(state().results.fit.receipt,priorFit);
  assert.equal(state().active.dependencies.find(dep=>dep.name==='cad_supplement_1').value,'图纸 F-01 R2 固定孔距 50 mm');
  assert.notEqual(first.sessionId,projected(design).sessionId);
  assert.equal(state().active.dependencies.find(item=>item.name==='fit.width').value,250);
  assert.doesNotMatch(JSON.stringify(projected(design)),/OLD_HISTORY/);
  const cad={parts:[{id:'plate',geometry:'Rectangular fixture plate',materialOrModel:'6061',
    dimensions:[{name:'width',value:250,unit:'mm',basis:'Verified mounting width'}]}],
    placement:[{part:'plate',to:'ground',datum:'Upper mounting face',position_mm:[0,0,0],rotation_deg:[0,0,0]}]};
  const rooms=[{name:'Fixture',type:'structural',parts:['plate'],why:'Fixture structure',depends_on:[]}];
  const handoff={cadSpec:{value:cad,unit:'1'},rooms:{value:rooms,unit:'1'}};
  assert.equal((await submit(design,handoff,'real-geometry')).phase,'closing');
  status=await turn(design);
  assert.equal(status.phase,'independent_review',JSON.stringify(status));
  assert.equal(status.question,undefined);
  assert.equal((await call(root,'review',{rooms})).error,'PROJECT_REVIEW_AUTOMATIC');
  assert.equal(state().active.worker,'review');
  assert.doesNotMatch(JSON.stringify(projected(review)),/OLD_HISTORY|originalRequirement/);
  gate(false);
  const findings={function:'Location checked',performance:'Fit checked',risk:'Envelope checked',
    interfaces:'Plate stock only, interface remains unchanged'};
  if (process.argv.includes('--return')) {
    assert.equal((await submit(review,{verdict:'return',findings,
      issues:[{problemId:'fit',reason:'Confirm build tolerance'}]})).phase,'closing');
    status=await turn(review);
    assert.equal(status.phase,'returned');
    assert.equal(status.question,undefined);
    gate(false);
    assert.equal((await call(root,'retry_cards',{cardIds:['dsh-cad-handoff']})).error,'EXPERT_RETRY_CARDS_INVALID');
    assert.equal((await call(root,'retry_cards',{cardIds:['fit']})).active.cardId,'fit');
    assert.equal((await submit(design,{width:{value:25,unit:'cm'}})).phase,'closing');
    await turn(design);
    assert.equal((await submit(design,handoff,'real-geometry')).phase,'closing');
    assert.equal((await turn(design)).phase,'independent_review');
  }
  assert.equal((await submit(review,{verdict:'pass',findings,issues:[]})).phase,'closing');
  gate(false);
  status=await turn(review);
  assert.equal(status.question.kind,'final');
  gate(false);
  assert.equal((await reply(status.question.items[0],'批准',true)).phase,'approved');
  gate(true);
  assert.equal(projectEngineeringWorkflow(state()).stages[2].steps[1].status,'complete');
  assert.equal(projectEngineeringWorkflow({...state(),analysisKind:undefined}).stages[1].title,'按卡求解');
  assert.deepEqual([...new Set(awakenings)],process.argv.includes('--support') ?
    ['planner','programmer','analyst','design','review'] : ['planner','design','review']);
  const history=await call(root,'record',{history:true});
  const prior=await call(root,'record',{archiveId:history.history[0].archiveId});
  assert.equal(prior.calculations.identity.stepId,'1.1');
  const approved=state();
  if (extended) {
    const revision=await call(root,'revise',{keys:['gap']});
    assert.equal(revision.phase,'blocked');
    gate(false);
    assert.equal(state().results.first.receipt.result.sha256,approved.results.first.receipt.result.sha256);
    assert.equal(state().results.second,undefined);
    assert.equal(state().results.fit,undefined);
    assert.equal(state().results.comparison,undefined);
    assert.equal(state().approval,undefined);
    assert.ok(revision.question.items.every(item=>Array.isArray(item.options)&&item.options.length>=2),'修订重问也必须是选择题');
    assert.equal((await reply(revision.question.items[0],'25 mm',true)).active.cardId,'second');
    writeFileSync(statePath,JSON.stringify(approved));
  }
  const forged=state();
  forged.handoff.rooms[0].name='Modified';
  writeFileSync(statePath,JSON.stringify(forged));
  gate(false);
  writeFileSync(statePath,JSON.stringify(approved));
  writeFileSync(state().independentReview.receipt.result.path,'{}');
  gate(false);
  const historical=state();
  delete historical.analysisKind;
  writeFileSync(statePath,JSON.stringify(historical));
  assert.equal((await call(root,'status')).historical,true);
  assert.equal((await call(root,'record',{cardId:'fit'})).record.parameters.width.value,250);
  assert.equal((await call(root,'dispatch')).error,'PROJECT_LEGACY_READ_ONLY');
  assert.equal((await call(root,'templates')).ok,false);
  console.log('Shaft-hub replay passed:',[...new Set(awakenings)].join(', '));
  }
} finally {
  rmSync(dir,{recursive:true,force:true});
}
