import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';

// 回归（2026-12-18）：宿主子代理树处于 draining（closingRoots 已关闭本树派生准入）时，
//   插件不得丢 active/identity/baseline，也不得把任务标成终态；lastError 要给出可操作提示。
//   宿主恢复准入后（重启 DSH / root 重新登记），dispatch/status 必须自动改派干净 worker 续跑。
const dir=mkdtempSync(join(tmpdir(),'dsh-draining-recovery-'));
try {
  const workflowFile=join(dir,'workflow.json'), statePath=join(dir,'job.expert.json');
  const state=()=>JSON.parse(readFileSync(statePath,'utf8'));
  writeFileSync(workflowFile,JSON.stringify({task_id:'job',seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
  const agents=new Map(), hooks=new Map(), spawned=[], resumed=[], followups=[];
  const rootMessages=[{id:'raw',role:'user',source:{kind:'user'},content:[{type:'text',text:'帮我建造一个机械臂。'}]}];
  function makeAgent(id,parentSession,header={}) {
    const events=[];
    const a={session:{id,header:{id,parentSession,...header},snapshotEvents:()=>events,deriveMessages:()=>id==='root'?rootMessages:[]},events,status:'running',followup:()=>{},steer:()=>{}};
    agents.set(id,a); return a;
  }
  const root=makeAgent('root',null);
  const memory=createStepMemory({sessions:{get:id=>agents.get(id)?.session},sessionPersistence:{locate:h=>({path:join(dir,h.id+'.jsonl')})}});
  // 模拟宿主 SubagentManager.closingRoots：draining=true 时所有派生/冷恢复都被拒（DRAINING）。
  let draining=false;
  const DRAIN='subagent tree "root" is draining; the operation was not admitted';
  let tool;
  install({agents,engineeringStepMemory:memory,subagents:{
    async startActivation(spec){
      if (draining) { const e=new Error(DRAIN); e.code='DRAINING'; throw e; }
      const created=makeAgent(spec.childId,spec.parent.session.id);
      hooks.get('agent/created')({agent:created});
      spawned.push({id:spec.childId,provider:spec.provider});
      return {childId:spec.childId,result:Promise.resolve()};
    },
    async prompt(req){
      if (draining) { const e=new Error(DRAIN); e.code='DRAINING'; throw e; }
      const id=req.childSessionId;
      if (!agents.has(id)) { const restored=makeAgent(id,'root',{origin:'subagent',isSeeded:false}); resumed.push(id); hooks.get('agent/created')({agent:restored}); }
      const live=agents.get(id); live.status='running'; followups.push({id,text:req.content.map(c=>c.text).join('')});
    },
    listDescendants:async()=>[]
  },tools:{register:t=>{tool=t;}},on:(k,f)=>hooks.set(k,f)}, {stateDir:dir,workflowFile}, x=>x);
  const call=async (a,action,data={},identity={})=>JSON.parse((await tool.execute({taskId:'job',action,...identity,dataJson:JSON.stringify(data)},{agent:a})).text);
  const choose=async (labels)=>{
    const items=state().question.items; const list=Array.isArray(labels)?labels:[labels];
    const id='ans-'+rootMessages.length, callId='ask-'+id;
    rootMessages.push({role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:callId,arguments:{questions:items}}]},
      {id,role:'tool',toolCallId:callId,source:{kind:'tool',callId},content:[{type:'text',text:JSON.stringify({answers:items.map((item,index)=>({id:item.id,selected:[list[index]]}))})}]});
    return call(root,'capture',{messageId:id});
  };
  // ① 宿主已 draining 时 start：任务进入 dispatch_failed，但 active/identity 保留，lastError 给出重启提示。
  draining=true;
  let status=await call(root,'start',{requirementMessageId:'raw'});
  assert.equal(status.ok,true,JSON.stringify(status).slice(0,300));
  assert.equal(status.phase,'dispatch_failed');
  assert.equal(status.active.stepId,'1.1');
  assert.equal(status.active.cardId,'baseline');
  assert.match(status.lastError,/is draining; the operation was not admitted/);
  assert.match(status.lastError,/重启 DSH 后再次调用 dispatch 或 status/);
  assert.equal(spawned.length,0);
  const failedWorker=state().active.worker;
  assert.ok(failedWorker,'失败时 active.worker 仍保留（待恢复重派）');
  // ② 仍然 draining 时重复 dispatch/status：不抛异常、不丢步骤、不产生半初始化 worker。
  status=await call(root,'dispatch');
  assert.equal(status.phase,'dispatch_failed');
  assert.equal(status.active.stepId,'1.1');
  status=await call(root,'status');
  assert.equal(status.phase,'dispatch_failed');
  assert.equal(spawned.length,0);
  // ③ 宿主恢复（重启 DSH）：status 触发 dispatch_failed 自愈，改派干净 spawn worker 继续同一 identity。
  draining=false;
  status=await call(root,'status');
  assert.equal(status.ok,true,JSON.stringify(status).slice(0,300));
  assert.equal(status.error,undefined,JSON.stringify(status).slice(0,300));
  assert.equal(status.phase,'solving');
  assert.equal(status.active.stepId,'1.1');
  assert.equal(spawned.length,1,'恢复后应改派一个新的 spawn worker');
  assert.equal(spawned[0].provider,'spawn');
  assert.equal(state().workers.planner,spawned[0].id);
  assert.notEqual(state().workers.planner,failedWorker);
  assert.ok(memory.isActive(agents.get(spawned[0].id),state().active.identity));
  const worker=spawned[0].id, identity=state().active.identity;
  // ④ worker 发起选择题 → 真人作答 → 宿主恰在此时 draining：pendingSupply 必须保留，不能自锁丢输入。
  const fields=[{key:'object',unit:'text',question:'要抓取什么对象？',options:['抓取桌面小物','搬运重型工件']}];
  const requested=await call(agents.get(worker),'request',{group:'functions',fields},identity);
  assert.equal(requested.phase,'blocked',JSON.stringify(requested));
  agents.delete(worker); // 宿主回收成冷会话
  draining=true;
  status=await choose(['抓取桌面小物']);
  assert.equal(status.ok,true,JSON.stringify(status).slice(0,300));
  assert.equal(status.phase,'solving');
  assert.match(status.lastError,/is draining; the operation was not admitted/);
  assert.match(status.lastError,/重启 DSH 后再次调用 dispatch 或 status/);
  assert.equal(state().pendingSupply.length,1,'真人已确认的输入必须保留在 pendingSupply');
  assert.equal(state().baseline.inputs.object.value,'抓取桌面小物');
  assert.equal(state().active.worker,worker,'不得因一次投递失败换掉原 worker');
  // ⑤ 准入恢复后 dispatch：冷恢复同一个 worker，补写输入并清空 pendingSupply。
  draining=false;
  status=await call(root,'dispatch');
  assert.equal(status.ok,true,JSON.stringify(status).slice(0,300));
  assert.equal(status.error,undefined);
  assert.equal(status.phase,'solving');
  assert.equal(status.lastError,undefined);
  assert.deepEqual(resumed,[worker],'恢复后应冷恢复原 worker 而不是新开');
  assert.equal(spawned.length,1,'续跑不得新开 worker');
  assert.equal(state().pendingSupply,undefined);
  assert.equal(state().active.worker,worker);
  assert.equal(followups.at(-1).id,worker);
  assert.equal(followups.at(-1).text,'当前步已补齐真人确认的输入。');
  const restored=agents.get(worker);
  assert.ok(memory.isActive(restored,identity));
  const projected=memory.project({sessionId:worker,messages:[{role:'user',content:[{type:'text',text:'OLD'}]}],tools:[{name:'engineering_analysis_step'}]}).options;
  const packet=JSON.parse(projected.messages[1].content[0].text);
  assert.deepEqual(Object.fromEntries(packet.dependencies.map(d=>[d.name,d.value])),{object:'抓取桌面小物'});
  console.log('Draining recovery regression passed');
} finally { rmSync(dir,{recursive:true,force:true}); }
