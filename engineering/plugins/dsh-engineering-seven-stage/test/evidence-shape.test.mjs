import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';

// 回归（2026-12-18 · BUG-005，现场任务 20261218_203331_BEE3FA79 的第二次撞墙）：
//   profile 校验通过后，同一份真实 payload 又因 evidence 形状被 EXPERT_EVIDENCE_OR_UNRESOLVED 拒绝：
//   calculations 写成对象数组 [{id,value,evidence}]、basis 写成 [{location,version,summary}]（角色提示词里
//   写的就是 basis:[定位与版本]），unresolved 如实列出两条未知项。修法：形状归一为文本，不丢内容；
//   只有显式标注阻断的未决项才阻止归档。
const dir=mkdtempSync(join(tmpdir(),'dsh-evidence-shape-'));
try {
  const workflowFile=join(dir,'workflow.json'), statePath=join(dir,'job.expert.json');
  const state=()=>JSON.parse(readFileSync(statePath,'utf8'));
  writeFileSync(workflowFile,JSON.stringify({task_id:'job',seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
  const agents=new Map(), hooks=new Map();
  const rootMessages=[{id:'raw',role:'user',source:{kind:'user'},content:[{type:'text',text:'帮我建造一个机械臂。'}]}];
  function makeAgent(id,parentSession,header={}) {
    const events=[];
    const a={session:{id,header:{id,parentSession,...header},snapshotEvents:()=>events,deriveMessages:()=>id==='root' ? rootMessages : []},
      events,status:'running',followup:()=>{},steer:()=>{}};
    agents.set(id,a); return a;
  }
  const root=makeAgent('root',null);
  const memory=createStepMemory({sessions:{get:id=>agents.get(id)?.session},sessionPersistence:{locate:h=>({path:join(dir,h.id+'.jsonl')})}});
  let tool;
  install({agents,engineeringStepMemory:memory,subagents:{
    async startActivation(spec){ const created=makeAgent(spec.childId,spec.parent.session.id,{origin:'subagent',isSeeded:false}); hooks.get('agent/created')({agent:created}); return {childId:spec.childId,result:Promise.resolve()}; },
    async prompt(req){ const id=req.childSessionId; if(!agents.has(id)){ const restored=makeAgent(id,'root',{origin:'subagent',isSeeded:false}); hooks.get('agent/created')({agent:restored}); } },
    listDescendants:async()=>[]
  },tools:{register:t=>{tool=t;}},on:(k,f)=>hooks.set(k,f)},{stateDir:dir,workflowFile},x=>x);
  const call=async(a,action,data={},identity={})=>JSON.parse((await tool.execute({taskId:'job',action,...identity,dataJson:JSON.stringify(data)},{agent:a})).text);
  let status=await call(root,'start',{requirementMessageId:'raw'});
  const worker=state().workers.planner, identity=status.active, agent=agents.get(worker);
  const parameters={functions:['抓取搬运小物'],operatingConditions:['常温室内'],boundaries:['桌面工作空间'],acceptance:['抓取稳定'],depth:'full'};
  // ① 现场形状：对象数组 calculations/basis + 非空 unresolved（未知项如实登记，不是阻断）。
  const evidence={
    calculations:[{id:'none',value:'基线步骤不进行计算',evidence:'本步只核实功能、工况、边界与验收前提'}],
    basis:[{location:'packet.originalRequirement.text',version:'1',summary:'建造机械臂'},{location:'dependencies.primaryTask',version:'1',summary:'抓取搬运小物'}],
    unresolved:[{key:'mechanicalSpecs',value:'自由度、负载未确认',state:'未知',reason:'后续步骤按影响采集'},{key:'trajectoryDetails',value:'轨迹点位未确认',reason:'不影响本步基线归类'}],
  };
  // ① 先验负例（此时步骤仍 active）：
  // 真正阻断（blocking:true）的未决项必须仍然拒绝归档。
  const blocked=await call(agent,'submit',{parameters,checks:[{id:'c1',passed:true,evidence:'x'}],calculations:'记录',basis:['依据'],unresolved:[{key:'critical',reason:'缺关键实测',blocking:true}]},identity);
  assert.equal(blocked.ok,false);
  assert.equal(blocked.error,'EXPERT_EVIDENCE_OR_UNRESOLVED');
  // 空 calculations / 空 basis / 非数组 unresolved 仍拒绝。
  for(const bad of [{calculations:'',basis:['依据'],unresolved:[]},{calculations:'记录',basis:[],unresolved:[]},{calculations:'记录',basis:['依据'],unresolved:'无'}]){
    const r=await call(agent,'submit',{parameters,checks:[],...bad},identity);
    assert.equal(r.ok,false,JSON.stringify(bad)); assert.equal(r.error,'EXPERT_EVIDENCE_OR_UNRESOLVED');
  }
  assert.equal(state().active.identity.stepId,'1.1','负例不得改变活动步骤');
  // ② 现场形状：对象数组 calculations/basis + 非空 unresolved（未知项如实登记，不是阻断）。
  const submitted=await call(agent,'submit',{parameters,checks:[{id:'c1',passed:true,evidence:'已复用真人确认'}],...evidence},identity);
  assert.equal(submitted.ok,true,JSON.stringify(submitted).slice(0,300));
  assert.equal(submitted.phase,'closing','非阻断的未知项不得阻止基线归档');
  // 归档内容不丢：calculations 归一为 JSON 文本，basis 每条归一为文本，unresolved 原样保留。
  const pending=state().pendingClose; assert.ok(pending);
  const calculations=JSON.parse(readFileSync(pending.receipt.calculations.path,'utf8'));
  assert.equal(typeof calculations.calculations,'string');
  assert.match(calculations.calculations,/基线步骤不进行计算/);
  const result=JSON.parse(readFileSync(pending.receipt.result.path,'utf8'));
  assert.ok(result.basis.length===2 && result.basis.every(b=>typeof b==='string'),'basis 归一为字符串数组');
  assert.match(result.basis[0],/originalRequirement\.text/);
  assert.equal(result.unresolved.length,2,'未知项如实保留，不丢');
  hooks.get('agent/turn-stopping')({agent});
  await new Promise(resolve=>setTimeout(resolve,30));
  status=await call(root,'status');
  assert.equal(status.question.kind,'startup');
  console.log('PASS evidence shape normalization + non-blocking unresolved (BUG-005)');
} finally { rmSync(dir,{recursive:true,force:true}); }