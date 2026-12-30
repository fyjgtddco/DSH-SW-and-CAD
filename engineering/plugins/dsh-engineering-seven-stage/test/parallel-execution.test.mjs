import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {install} from '../lib/index.js';
import {createParallelState,registerParallelTask} from '../lib/parallel-runtime.js';

const dir=mkdtempSync(join(tmpdir(),'dsh-parallel-execution-'));
const taskId='parallel-job';
const workflowFile=join(dir,'workflow.json');
const statePath=join(dir,taskId+'.expert.json');
const agents=new Map(),hooks=new Map();
const makeAgent=(id,parent)=>{
  const agent={session:{id,header:{id,parentSession:parent},snapshotEvents:()=>[],deriveMessages:()=>[]},status:'running',steer:()=>{},followup:()=>{}};
  agents.set(id,agent); return agent;
};
const root=makeAgent('root',null), workerA=makeAgent('worker-a','root'), workerB=makeAgent('worker-b','root');
writeFileSync(workflowFile,JSON.stringify({task_id:taskId,seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
const makeCard=id=>({id,role:'design',problem:'并行设计 '+id,method:'按独立约束完成设计',inputs:[],
  outputs:[{key:'answer',unit:'text'}],dependencies:[],checks:[{id:'check',criterion:'独立核对'}]});
const cards=[makeCard('card-a'),makeCard('card-b')];
const ia={taskId,cardId:'card-a',stepId:'3.1',baselineVersion:'1'};
const ib={taskId,cardId:'card-b',stepId:'3.2',baselineVersion:'1'};
const active=(identity,worker)=>({identity,role:'design',worker,packet:{outputs:[{key:'answer',unit:'text'}]},dependencies:[]});
const parallel=createParallelState({maxConcurrency:2});
parallel.enabled=true;
registerParallelTask(parallel,{id:'card-a',worker:'worker-a',role:'design',identity:ia,active:active(ia,'worker-a'),reads:[],writes:['card-a.answer'],runtime:{rounds:{identity:ia,role:'design',used:0,limit:3}}});
registerParallelTask(parallel,{id:'card-b',worker:'worker-b',role:'design',identity:ib,active:active(ib,'worker-b'),reads:[],writes:['card-b.answer'],runtime:{rounds:{identity:ib,role:'design',used:2,limit:3}}});
writeFileSync(statePath,JSON.stringify({schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,libraryVersion:1,
  taskId,root:'root',baselineVersion:'1',cards,workers:{},results:{},flowVersion:3,fourRoles:true,scopeFirst:true,
  expandCards:true,modelScope:false,phase:'solving',parallel,baseline:{requirement:{id:'raw',text:'并行测试'},frozen:{},inputs:{}},history:[]}));
let tool;
const memory={close:async()=>{},activate(){},enroll(){},isActive:()=>false};
install({agents,engineeringStepMemory:memory,subagents:{startActivation:async spec=>{
  const agent=makeAgent(spec.childId,spec.parent.session.id);
  hooks.get('agent/created')({agent});
  return {childId:spec.childId,result:Promise.resolve()};
},prompt:async()=>{},listDescendants:async()=>[]},
  tools:{register:t=>{tool=t;}},on:(event,fn)=>hooks.set(event,fn)}, {stateDir:dir,workflowFile}, text=>text);
const call=async(agent,action,data,identity)=>JSON.parse((await tool.execute({taskId,action,...identity,dataJson:JSON.stringify(data)}, {agent})).text);
try {
  const payload={parameters:{answer:{value:'done-a',unit:'text'}},recommendation:'采用独立方案 A',checks:[{id:'check',passed:true,evidence:'独立回执 A'}],
    calculations:'A calculations',basis:['A basis'],unresolved:[]};
  const original=readFileSync(statePath), read=()=>JSON.parse(readFileSync(statePath,'utf8'));
  const conflict=read();
  conflict.parallel.committedWrites['card-a.answer']='another';
  writeFileSync(statePath,JSON.stringify(conflict));
  const clash=await call(workerA,'submit',payload,ia);
  assert.match(clash.error,/PARALLEL_COMMIT_CONFLICT/);
  assert.equal(read().parallel.tasks['card-a'].status,'running');
  assert.equal(read().parallel.commitVersion,0);
  assert.equal(read().history.length,0);
  assert.equal(existsSync(join(dir,taskId+'.expert-records')),false);
  writeFileSync(statePath,original);
  const missing=await call(workerB,'submit',{...payload,basis:[]},ib);
  assert.ok(missing.draftId&&missing.quotaRefunded,JSON.stringify(missing));
  const stop=await call(workerB,'submit',{...payload,unresolved:[{blocking:true}]},ib);
  assert.ok(stop.stopped,JSON.stringify(stop));
  assert.equal(read().phase,'solving');
  assert.equal(read().active.worker,'worker-a');
  assert.equal(read().parallel.tasks['card-b'].runtime.stepLimit.identity.cardId,'card-b');
  assert.equal((await call(workerA,'submit',payload,ia)).ok,true);
  const paused=await call(root,'status',{},{});
  assert.equal(paused.nextAction,'replan',JSON.stringify(paused).slice(0,400));
  assert.equal(paused.stepLimit.identity.cardId,'card-b');
  assert.equal(read().parallel.tasks['card-a'].status,'committed');
  const repaired=await call(root,'replan',{reason:'补充第二题缺失的有效设计依据并复核'},{});
  assert.equal(repaired.active?.cardId,'card-b',JSON.stringify(repaired).slice(-500));
  const retry=read();
  assert.equal(retry.parallel.tasks['card-b'].runtime.rounds.used,0);
  assert.notEqual(retry.parallel.tasks['card-b'].worker,'worker-b');
  assert.equal(retry.results['card-a'].parameters.answer.value,'done-a');
  assert.equal((await call(workerB,'submit',payload,ib)).ok,false);
  assert.equal((await call(agents.get(retry.active.worker),'submit',payload,retry.active.identity)).ok,true);
  writeFileSync(statePath,original);
  const first=await call(workerA,'submit',payload,ia);
  assert.equal(first.ok,true,JSON.stringify(first));
  let state=JSON.parse(readFileSync(statePath,'utf8'));
  assert.equal(state.parallel.tasks['card-a'].status,'closing');
  assert.equal(state.parallel.tasks['card-b'].status,'running');
  assert.equal(state.results['card-a'].parameters.answer.value,'done-a');
  assert.equal(state.results['card-b'],undefined);
  assert.equal(state.active.identity.cardId,'card-b');
  await call(root,'status',{},{});
  state=JSON.parse(readFileSync(statePath,'utf8'));
  assert.equal(state.parallel.tasks['card-a'].status,'committed');
  assert.equal(state.parallel.tasks['card-b'].status,'running');
  assert.equal(state.active.identity.cardId,'card-b');

  const second=await call(workerB,'submit',{...payload,parameters:{answer:{value:'done-b',unit:'text'}},
    checks:[{id:'check',passed:true,evidence:'独立回执 B'}]},ib);
  assert.equal(second.ok,true,JSON.stringify(second));
  state=JSON.parse(readFileSync(statePath,'utf8'));
  assert.equal(state.parallel.tasks['card-a'].status,'committed');
  assert.equal(state.parallel.tasks['card-b'].status,'closing');
  assert.equal(state.results['card-a'].parameters.answer.value,'done-a');
  assert.equal(state.results['card-b'].parameters.answer.value,'done-b');
  assert.equal(state.parallel.commitVersion,2);
  assert.equal(state.parallel.tasks['card-b'].runtime.rounds.used,3);
  assert.deepEqual(Object.keys(state.parallel.workerToTask).sort(),['worker-b']);
  console.log('parallel execution OK');
} finally { rmSync(dir,{recursive:true,force:true}); }
