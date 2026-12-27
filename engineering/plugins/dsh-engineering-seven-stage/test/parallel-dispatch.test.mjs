import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {install} from '../lib/index.js';
import {createParallelState} from '../lib/parallel-runtime.js';

const dir=mkdtempSync(join(tmpdir(),'dsh-parallel-dispatch-'));
const taskId='parallel-dispatch-job', workflowFile=join(dir,'workflow.json'), statePath=join(dir,taskId+'.expert.json');
writeFileSync(workflowFile,JSON.stringify({task_id:taskId,seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
const agents=new Map(), hooks=new Map(), spawned=[];
const make=(id,parent)=>{const a={session:{id,header:{id,parentSession:parent},snapshotEvents:()=>[],deriveMessages:()=>[]},status:'running',steer:()=>{},followup:()=>{}};agents.set(id,a);return a;};
const root=make('root',null), planner=make('planner','root');
const card=id=>({id,role:'design',problem:id+' design',method:'independent',inputs:[],outputs:[{key:'answer',unit:'text'}],dependencies:[],checks:[{id:'check',criterion:'independent'}]});
const cards=[card('card-a'),card('card-b'),card('card-c')];
const parallel=createParallelState({maxConcurrency:2}); parallel.enabled=true;
const routeHash='route-hash', auditHash='audit-hash';
writeFileSync(statePath,JSON.stringify({schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,libraryVersion:1,taskId,root:'root',baselineVersion:'1',cards,
  workers:{planner:'planner'},results:{},flowVersion:3,fourRoles:true,scopeFirst:true,expandCards:true,modelScope:false,phase:'solving',parallel,
  baseline:{requirement:{id:'raw',text:'parallel'},frozen:{},inputs:{}},history:[],startupApproval:{planner:'planner'},chosenCards:[],
  route:{worker:'planner',role:'planner',parameters:{problems:cards},receipt:{result:{sha256:routeHash}}},
  designAudit:{role:'design',parameters:{verdict:'pass',route:routeHash,selected:[]},receipt:{result:{sha256:auditHash}}}}));
let tool;
install({agents,engineeringStepMemory:{close:async()=>{},enroll:()=>{},activate:()=>{},isActive:()=>false},subagents:{startActivation:async spec=>{const worker=make(spec.childId,spec.parent.session.id);spawned.push(worker);hooks.get('agent/created')?.({agent:worker});return {childId:spec.childId,result:Promise.resolve()};},prompt:async()=>{},listDescendants:async()=>[]},
  tools:{register:t=>{tool=t;}},on:(event,fn)=>hooks.set(event,fn)}, {stateDir:dir,workflowFile}, text=>text);
const call=async(action,data={})=>JSON.parse((await tool.execute({taskId,action,dataJson:JSON.stringify(data)}, {agent:root})).text);
try {
  const result=await call('dispatch');
  assert.equal(result.ok,true,JSON.stringify(result));
  const state=JSON.parse(readFileSync(statePath,'utf8'));
 
  assert.equal(Object.keys(state.parallel.tasks).length,2);
  assert.equal(Object.values(state.parallel.tasks).filter(t=>t.status==='running').length,2);
  assert.equal(spawned.length,2);
  assert.equal(new Set(spawned.map(a=>a.session.id)).size,2);
  state.parallel.tasks['card-a'].runtime.question={kind:'input',items:[{id:'scope',key:'scope',options:['A','B']}]};
  writeFileSync(statePath,JSON.stringify(state));
  const blocked=await call('dispatch');
  assert.equal(blocked.question.kind,'input');
  assert.equal(spawned.length,2);
  const preview=JSON.parse((await tool.execute({taskId,action:'schedule_preview',data:{maxConcurrency:2}},{agent:root})).text);
  assert.equal(preview.maxConcurrency,2,'结构化 data 应直接进入只读调度预演');
  const duplicate=JSON.parse((await tool.execute({taskId,action:'schedule_preview',data:{maxConcurrency:2},dataJson:'{}'},{agent:root})).text);
  assert.equal(duplicate.ok,false);
  assert.equal(duplicate.error,'EXPERT_DATA_DUPLICATE');
  console.log('parallel dispatch OK');
} finally {rmSync(dir,{recursive:true,force:true});}
