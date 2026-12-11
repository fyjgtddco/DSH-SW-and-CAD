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
  writeFileSync(workflowFile,JSON.stringify({task_id:'job',seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
  const awakenings=[], agents=new Map(), hooks=new Map();
  const rootMessages=[{id:'raw',role:'user',source:{kind:'user'},
    content:[{type:'text',text:'Make a fixture. Width is to be measured. Fit must be repeatable.'}]}];
  const workers={planner:'planner',review:'review',design:'design',knowledge:'knowledge'};
  function agent(id,parentSession) {
    const events=[];
    const a={session:{id,header:{id,parentSession},snapshotEvents:()=>events,
      deriveMessages:()=>id==='root' ? rootMessages : []},events,
      followup:()=>{ awakenings.push(id); }};
    agents.set(id,a);
    return a;
  }
  const root=agent('root',null), review=agent('review','planner'), design=agent('design','planner');
  agent('planner','root');
  const knowledge=agent('knowledge','planner');
  const foreign=agent('foreign','planner');
  const memory=createStepMemory({sessions:{get:id=>agents.get(id)?.session},
    sessionPersistence:{locate:h=>({path:join(dir,h.id+'.jsonl')})}});
  let tool, attemptsToSpawn=0;
  install({agents,engineeringStepMemory:memory,subagents:{
    startActivation(){ attemptsToSpawn++; throw Error('existing topology should be reused'); },prompt:async()=>{},
    listDescendants:async()=>[
      {id:workers.planner,label:'总计子代理'},{id:workers.review,label:'反驳'},
      {id:workers.design,label:'设计'},{id:workers.knowledge,label:'知识'}
    ]
  },tools:{register:t=>{ tool=t; }},on:(k,f)=>hooks.set(k,f)},
  {stateDir:dir,workflowFile,expertTemplates:join(dir,'absent.json')},x=>x);
  const call=async (a,action,data={},identity={})=>JSON.parse((await tool.execute({
    taskId:'job',action,...identity,dataJson:JSON.stringify(data)
  },{agent:a})).text);
  const reply=async (question,answer,selected=false)=>{
    const id='answer-'+rootMessages.length+'-'+question.id, callId='ask-'+id;
    rootMessages.push({role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:callId,
      arguments:{questions:[question]}}]},
    {id,role:'tool',toolCallId:callId,source:{kind:'tool',callId},content:[{type:'text',
      text:JSON.stringify({answers:[{id:question.id,selected:selected ? [answer] : [],
        ...(selected ? {} : {custom:answer})}]})}]});
    return call(root,'capture',{messageId:id});
  };
  const payload=(parameters,check='fit')=>({parameters,calculations:'Fixture calculation',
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
  const width={key:'maxWidth',unit:'mm',question:'What maximum installation width was measured?',min:1,max:400};
  const fit={id:'fit',problem:'Size the fixture to the mounting width',method:'Compare against available space',
    inputs:[width],outputs:[{key:'width',unit:'mm',min:1,max:400}],dependencies:[],
    checks:[{id:'fit',criterion:'The fixture fits the mounting envelope'}]};

  let status=await call(root,'start',{requirementMessageId:'raw'});
  assert.equal(status.active.stepId,'1.1',JSON.stringify(status));
  assert.deepEqual(awakenings,['review']);
  assert.equal(attemptsToSpawn,0);
  assert.equal((await call(foreign,'read',{},status.active)).error,'EXPERT_STEP_IDENTITY_MISMATCH');
  assert.match(JSON.stringify(projected(review).messages),/Width is to be measured/);
  assert.deepEqual(projected(review).tools.map(t=>t.name),['engineering_analysis_step']);
  gate(false);
  assert.equal((await call(review,'request',{fields:[width]},status.active)).phase,'blocked');
  status=await call(root,'status');
  assert.equal((await call(root,'capture',{messageId:'raw'})).error,'EXPERT_HOST_ANSWER_REQUIRED');
  assert.match((await reply(status.question.items[0],'50 cm')).error,/OUT_OF_RANGE/);
  status=await reply(status.question.items[0],'28 cm');
  assert.equal(state().baseline.inputs.maxWidth.value,280);
  assert.equal(JSON.parse(projected(review).messages[1].content[0].text).dependencies[0].value,280);
  assert.equal((await submit(review,{functions:['Locate workpiece'],boundaries:['Mounting envelope'],
    operatingConditions:['Room-temperature operation'],acceptance:['Repeatable fit on the mounting surface'],
    depth:'CAD',problems:[fit]})).phase,'closing');
  status=await turn(review);
  assert.equal(status.question.kind,'startup');
  status=await reply(status.question.items[0],'批准',true);
  assert.equal(status.active.stepId,'2.1');
  assert.equal((await call(design,'support',{reason:'speculative'},status.active)).error,'PROJECT_SUPPORT_REASON_INVALID');
  const first=projected(design);
  assert.doesNotMatch(JSON.stringify(first),/OLD_HISTORY|previous_response_id/);
  assert.match((await submit(design,{width:{value:500,unit:'mm'}})).error,/OUT_OF_RANGE/);
  if (process.argv.includes('--support')) {
    const referral={reason:'vendor-spec',problem:'Verify supplier mounting specification',method:'Find primary source',
      inputs:[],outputs:[{key:'vendorWidth',unit:'mm'}],dependencies:[],
      checks:[{id:'vendor',criterion:'Correct mounting interface'}]};
    assert.equal((await call(design,'support',referral,status.active)).phase,'closing');
    status=await turn(design);
    assert.equal(state().active.worker,'knowledge');
    assert.deepEqual(projected(knowledge).tools.map(t=>t.name),['engineering_analysis_step','web_search']);
    const parameters={vendorWidth:{value:300,unit:'mm'}};
    const request={...payload(parameters,'vendor'),basis:['https://manufacturer.invalid/fixture-data']};
    assert.equal((await call(knowledge,'submit',request,status.active)).error,'PROJECT_KNOWLEDGE_WEB_EVIDENCE_REQUIRED');
    const search={type:'tool-call',id:'search',name:'web_search',arguments:'{"query":"fixture data"}'};
    for await (const _ of memory.stream({sessionId:'knowledge'},async function*(){
      yield {type:'block-end',block:search};
    })) { /* simulated provider output */ }
    assert.equal(memory.guard({agent:knowledge,name:'web_search',callId:'search',arguments:{query:'fixture data'}}),undefined);
    knowledge.events.push({seq:1,type:'tool/result',data:{message:{toolCallId:'search',isError:false,role:'tool',content:[]}}});
    assert.equal((await call(knowledge,'submit',request,status.active)).phase,'closing');
    status=await turn(knowledge);
    assert.equal(state().active.worker,'design');
    assert.equal(state().active.dependencies[0].value,300);
    assert.equal((await call(design,'support',referral,status.active)).error,'PROJECT_SUPPORT_LIMIT');
  }
  const archives=join(dir,'job.expert-records');
  renameSync(archives,archives+'-saved');
  writeFileSync(archives,'simulated archive failure');
  assert.equal((await submit(design,{width:{value:25,unit:'cm'}})).ok,false);
  assert.equal(state().active.identity.cardId,'fit');
  rmSync(archives);
  renameSync(archives+'-saved',archives);
  assert.equal((await submit(design,{width:{value:25,unit:'cm'}})).phase,'closing');
  status=await turn(design);
  assert.equal(status.active.cardId,'dsh-cad-handoff');
  assert.notEqual(first.sessionId,projected(design).sessionId);
  assert.equal(state().active.dependencies[0].value,250);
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
  const findings={function:'Location checked',mechanism:'Fit checked',variation:'Envelope checked',
    interchangeability:'Plate stock only, interface remains unchanged'};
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
    ['review','design','knowledge'] : ['review','design']);
  const history=await call(root,'record',{history:true});
  const prior=await call(root,'record',{archiveId:history.history[0].archiveId});
  assert.equal(prior.calculations.identity.stepId,'1.1');
  writeFileSync(state().independentReview.receipt.result.path,'{}');
  gate(false);
  const historical=state();
  delete historical.analysisKind;
  writeFileSync(statePath,JSON.stringify(historical));
  assert.equal((await call(root,'status')).historical,true);
  assert.equal((await call(root,'record',{cardId:'fit'})).record.parameters.width.value,250);
  assert.equal((await call(root,'dispatch')).error,'PROJECT_LEGACY_READ_ONLY');
  assert.equal((await call(root,'templates')).ok,false);
  console.log('Project replay passed: existing roles, no library, verified input, archives, isolation, desktop projection and CAD gate');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
