import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';

// 回归（2026-12-18 · BUG-004，现场任务 20261218_203331_BEE3FA79）：
//   真人已确认 3 项输入，worker 把归纳后的 profile 条目标成 origin=真人确认 提交 baseline 1.1，
//   旧校验要求逐字匹配，连续 12 次 CARD_BASELINE_SOURCE_REQUIRED 打回，任务永远停在 solving。
//   本测试用与现场相同的形状（libraryVersion=1）走完整 submit → turn-stopping → startup_review。
const dir=mkdtempSync(join(tmpdir(),'dsh-baseline-provenance-'));
try {
  const workflowFile=join(dir,'workflow.json'), statePath=join(dir,'job.expert.json');
  const state=()=>JSON.parse(readFileSync(statePath,'utf8'));
  writeFileSync(workflowFile,JSON.stringify({task_id:'job',seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
  const agents=new Map(), hooks=new Map(), followups=[];
  const rootMessages=[{id:'raw',role:'user',source:{kind:'user'},content:[{type:'text',text:'帮我建造一个机械臂，同时这也是一个测试，所以如果有bug，请你写一个.md帮我记录下来。如果有死锁，可以停下来让我修好再说。\n同时所有的文字输出都要和我用中文交流'}]}];
  function makeAgent(id,parentSession,header={}) {
    const events=[];
    const a={session:{id,header:{id,parentSession,...header},snapshotEvents:()=>events,
      deriveMessages:()=>id==='root' ? rootMessages : []},events,status:'running',
      followup:(m)=>{ followups.push({id,text:JSON.stringify(m)}); },steer:()=>{}};
    agents.set(id,a); return a;
  }
  const root=makeAgent('root',null);
  const memory=createStepMemory({sessions:{get:id=>agents.get(id)?.session},
    sessionPersistence:{locate:h=>({path:join(dir,h.id+'.jsonl')})}});
  let tool;
  install({agents,engineeringStepMemory:memory,subagents:{
    async startActivation(spec){
      const created=makeAgent(spec.childId,spec.parent.session.id,{origin:'subagent',isSeeded:false});
      hooks.get('agent/created')({agent:created});
      return {childId:spec.childId,result:Promise.resolve()};
    },
    async prompt(req){
      const id=req.childSessionId;
      if(!agents.has(id)){ const restored=makeAgent(id,'root',{origin:'subagent',isSeeded:false}); hooks.get('agent/created')({agent:restored}); }
      followups.push({id,text:req.content.map(c=>c.text).join('')});
    },
    listDescendants:async()=>[]
  },tools:{register:t=>{tool=t;}},on:(k,f)=>hooks.set(k,f)},
  {stateDir:dir,workflowFile},x=>x);
  const call=async(a,action,data={},identity={})=>JSON.parse((await tool.execute(
    {taskId:'job',action,...identity,dataJson:JSON.stringify(data)},{agent:a})).text);
  const payload=parameters=>({parameters,recommendation:'按确认条件形成基线',calculations:'基线整理记录',checks:[],basis:['真人确认'],unresolved:[]});
  const choose=async(labels)=>{
    const items=state().question.items, id='ans-'+rootMessages.length, callId='ask-'+id;
    rootMessages.push({role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:callId,arguments:{questions:items}}]},
      {id,role:'tool',toolCallId:callId,source:{kind:'tool',callId},content:[{type:'text',text:JSON.stringify({answers:items.map((item,i)=>({id:item.id,selected:[labels[i]]}))})}]});
    return call(root,'capture',{messageId:id});
  };
  let status=await call(root,'start',{requirementMessageId:'raw'});
  assert.equal(status.active.stepId,'1.1');
  assert.equal(state().libraryVersion,1);
  const worker=state().workers.planner, identity=status.active;
  // 任务包文本必须把来源规则讲清楚（旧包只说“value 为原文或简述字符串”，worker 只能猜）。
  const projected=memory.project({sessionId:worker,messages:[],tools:[{name:'engineering_analysis_step'}]}).options;
  const envelopeMessage=projected.messages.find(m=>m.role==='user');
  const envelope=JSON.parse(envelopeMessage.content[0].text);
  const packet=typeof envelope.packet==='string' ? JSON.parse(envelope.packet) : envelope.packet;
  assert.match(packet.profileFormat,/只有逐字来自原始需求原文、或与某条已确认输入完全相同的 value 才算 真人确认/);
  // 真人确认 3 项输入（与现场一致的字段名）。
  const fields=[
    {key:'deliveryForm',unit:'text',question:'交付形态？',options:['实物+仿真+控制程序全套','仅设计方案']},
    {key:'primaryTask',unit:'text',question:'主功能？',options:['按预设轨迹做运动演示（测试基线）','仅静态展示']},
    {key:'controlInput',unit:'text',question:'控制输入？',options:['脚本或代码接口控制','手动按钮']},
  ];
  const requested=await call(agents.get(worker),'request',{group:'functions',fields},identity);
  assert.equal(requested.phase,'blocked');
  status=await choose(['实物+仿真+控制程序全套','按预设轨迹做运动演示（测试基线）','脚本或代码接口控制']);
  assert.equal(status.phase,'solving',JSON.stringify(status).slice(0,300));
  assert.deepEqual(Object.keys(state().baseline.inputs).sort(),['controlInput','deliveryForm','primaryTask']);
  // 冷恢复（worker 被宿主回收后再次 dispatch/status）的唤醒消息也要带上来源规则。
  agents.get(worker).status='idle';
  status=await call(root,'status');
  assert.match(followups.at(-1).text,/profile 来源规则：只有逐字来自原始需求原文/);
  assert.equal(followups.at(-1).id,worker,'唤醒仍投递给同一个 worker');
  agents.get(worker).status='running';
  // 现场 payload 的归纳条目：旧代码在这里抛 CARD_BASELINE_SOURCE_REQUIRED: function。
  const baseline={
    functions:['对象：机械臂；主功能：按预设轨迹做运动演示（测试基线）【真人确认】','交付：实物+仿真+控制程序全套【真人确认】','控制：通过脚本或代码接口控制机械臂【真人确认】'],
    operatingConditions:['本任务作为测试基线运行【原文要求】','输入条件：脚本或代码接口控制【真人确认】'],
    boundaries:['所有面向真人的文字输出使用中文【原文要求】','发现 bug 必须以 .md 文件记录【原文要求】','发生死锁时可停止，待真人修复后再说【原文要求】'],
    acceptance:['交付形态满足实物+仿真+控制程序全套【真人确认】','机械臂能按预设轨迹完成运动演示【真人确认】'],
    depth:'full',
    profile:[
      {key:'object',value:'机械臂',state:'是',origin:'真人确认',evidence:'originalRequirement.text: 帮我建造一个机械臂'},{
      key:'function',value:'按预设轨迹做运动演示（测试基线）；交付实物+仿真+控制程序全套',state:'是',origin:'真人确认',evidence:'dependencies.primaryTask + dependencies.deliveryForm'},
      {key:'action',value:'接收脚本或代码接口指令，驱动机械臂按预设轨迹运动演示；发现 bug 写入 .md；遇死锁停止并等待真人修复；文字输出使用中文',state:'是',origin:'真人确认',evidence:'dependencies.controlInput 与原文要求'},
      {key:'conditions',value:'测试基线；脚本或代码接口控制；预设轨迹运动演示；死锁异常时停止等待修复',state:'是',origin:'真人确认',evidence:'多条输入归纳'},
      {key:'limits',value:'所有文字输出必须中文；bug 用 .md 记录；死锁可停止待修复；本步禁止选型和拆设计题',state:'是',origin:'真人确认',evidence:'原文要求归纳'},
      {key:'acceptance',value:'具备实物、仿真、控制程序全套；能按预设轨迹演示；可由脚本或代码接口控制；bug 有 .md 记录；死锁停止待修复；文字输出中文',state:'是',origin:'真人确认',evidence:'多条输入归纳'},
      {key:'keywords',value:'机械臂, 预设轨迹, 运动演示, 测试基线, 脚本控制, 代码接口, 实物, 仿真, 控制程序, bug记录, .md, 死锁, 中文输出',state:'是',origin:'真人确认',evidence:'归纳关键词'},
      {key:'unconfirmedSpecs',value:'机械臂自由度、负载、行程、精度、速度、工作环境、安全边界未确认',state:'未知',origin:'模型假设',evidence:'未提供'},
    ],
  };
  // 1.1 的 support 无处可转：必须明确说明“尚无已签发的前置卡”，不再误报 reason 格式错误。
  const support=await call(agents.get(worker),'support',{reason:'需要基线来源规则说明'},identity);
  assert.equal(support.ok,false);
  assert.match(support.error,/PROJECT_SUPPORT_UNAVAILABLE/);
  assert.doesNotMatch(support.error,/PROJECT_SUPPORT_REASON_INVALID/);
  const submitted=await call(agents.get(worker),'submit',payload(baseline),identity);
  assert.equal(submitted.ok,true,JSON.stringify(submitted).slice(0,400));
  assert.equal(submitted.error,undefined,'归纳条目不得再触发 CARD_BASELINE_SOURCE_REQUIRED');
  assert.equal(submitted.phase,'closing');
  hooks.get('agent/turn-stopping')({agent:agents.get(worker)});
  await new Promise(resolve=>setTimeout(resolve,30));
  agents.delete(worker);
  status=await call(root,'status');
  assert.equal(status.ok,true,JSON.stringify(status).slice(0,300));
  assert.equal(status.question.kind,'startup','应进入人工确认基线阶段');
  const profile=state().baseline.proposed.profile;
  const byKey=Object.fromEntries(profile.map(r=>[r.key,r]));
  assert.equal(byKey.object.origin,'真人确认','逐字原文保留真人确认');
  for(const k of ['function','action','conditions','limits','acceptance','keywords'])
    assert.equal(byKey[k].origin,'模型假设','归纳条目 '+k+' 降为模型假设，不冒充真人逐字确认');
  console.log('PASS baseline 1.1 provenance submit (BUG-004)');
} finally { rmSync(dir,{recursive:true,force:true}); }