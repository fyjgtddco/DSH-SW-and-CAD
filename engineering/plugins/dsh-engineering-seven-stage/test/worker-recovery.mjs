import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';

// 回归（2026-12-18）：
//   A. worker 被宿主回收成冷会话后，插件必须用 ctx.subagents.prompt 冷恢复同一个 worker 续跑，
//      不得每次新开子代理、不得丢 identity / 已确认输入、不得卡在 EXPERT_WORKER_UNAVAILABLE；
//   B. 只有 fork 时代 seed 了父历史的脏 worker / 来历不明的旧 worker 才退役改派干净的新 worker；
//   C. 新派 worker 必须使用不继承父对话的 spawn provider；
//   D. 所有面向用户的问题都是选择题（缺 options 直接拒绝；custom 文本答案不接受）。
const dir=mkdtempSync(join(tmpdir(),'dsh-worker-recovery-'));
try {
  const workflowFile=join(dir,'workflow.json'), statePath=join(dir,'job.expert.json');
  const state=()=>JSON.parse(readFileSync(statePath,'utf8'));
  writeFileSync(workflowFile,JSON.stringify({task_id:'job',seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
  const agents=new Map(), hooks=new Map(), spawned=[], resumed=[], followups=[];
  const rootMessages=[{id:'raw',role:'user',source:{kind:'user'},
    content:[{type:'text',text:'帮我建造一个机械臂，同时这也是一个测试。'}]}];
  // cold=true 模拟宿主 dispose 后的冷会话：不在 agents 注册表里，只保留可冷恢复的会话日志。
  function makeAgent(id,parentSession,header={}) {
    const events=[];
    const a={session:{id,header:{id,parentSession,...header},snapshotEvents:()=>events,
      deriveMessages:()=>id==='root' ? rootMessages : []},events,status:'running',
      followup:(m)=>{ followups.push({id,text:JSON.stringify(m)}); },steer:()=>{}};
    agents.set(id,a);
    return a;
  }
  const root=makeAgent('root',null);
  const memory=createStepMemory({sessions:{get:id=>agents.get(id)?.session},
    sessionPersistence:{locate:h=>({path:join(dir,h.id+'.jsonl')})}});
  let tool;
  // 真实宿主的两种入口：
  //   startActivation：新建子代理（provider 决定是否继承父对话）。
  //   prompt：对在线 worker 投递；对冷会话恢复同一个 childSessionId（触发 agent/created），然后投递。
  install({agents,engineeringStepMemory:memory,subagents:{
    async startActivation(spec){
      const created=makeAgent(spec.childId,spec.parent.session.id);
      hooks.get('agent/created')({agent:created});
      spawned.push({id:spec.childId,provider:spec.provider,label:spec.label,parent:spec.parent.session.id});
      assert.ok(memory.isActive(created,state().active.identity),'新 worker 必须已激活当前 identity');
      return {childId:spec.childId,result:Promise.resolve()};
    },
    async prompt(req){
      const id=req.childSessionId;
      if (!agents.has(id)) {
        // 宿主冷恢复：同一个 sessionId 重新物化，再触发 agent/created。
        assert.ok(req.requestId,'冷恢复必须带 requestId');
        const header=state().workerProviders?.[id]? {origin:'subagent',isSeeded:false} : {origin:'subagent',isSeeded:true};
        const restored=makeAgent(id,state().active.role==='planner'?'root':state().workers.planner,header);
        resumed.push(id);
        hooks.get('agent/created')({agent:restored});
      }
      const live=agents.get(id);
      live.status='running';
      (req.delivery==='steer'? live : live).steer?.();
      followups.push({id,text:req.content.map(c=>c.text).join('')});
    },
    listDescendants:async()=>[]
  },tools:{register:t=>{tool=t;}},on:(k,f)=>hooks.set(k,f)},
  {stateDir:dir,workflowFile},x=>x);
  const call=async (a,action,data={},identity={})=>JSON.parse((await tool.execute(
    {taskId:'job',action,...identity,dataJson:JSON.stringify(data)},{agent:a})).text);
  const choose=async (labels,selected=true)=>{
    const items=state().question.items;
    const list=Array.isArray(labels)?labels:[labels];
    const id='ans-'+rootMessages.length,callId='ask-'+id;
    rootMessages.push({role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:callId,
      arguments:{questions:items}}]},
    {id,role:'tool',toolCallId:callId,source:{kind:'tool',callId},content:[{type:'text',
      text:JSON.stringify({answers:items.map((item,index)=>({id:item.id,
        selected:selected?[list[index]]:[],...(selected?{}:{custom:list[index]})}))})}]});
    return call(root,'capture',{messageId:id});
  };
  const payload=(parameters)=>({parameters,recommendation:'按确认条件形成基线',calculations:'基线整理记录',
    checks:[],basis:['真人确认'],unresolved:[]});
  // 宿主回收 worker：从注册表移除（会话日志仍在磁盘，宿主可用同一 id 冷恢复）。
  const hostDispose=id=>{ agents.delete(id); };
  // ① 启动：新建 planner worker，provider 必须是 spawn（不继承父对话）。
  let status=await call(root,'start',{requirementMessageId:'raw'});
  assert.equal(status.active.stepId,'1.1',JSON.stringify(status).slice(0,300));
  assert.equal(status.phase,'solving');
  const firstWorker=state().workers.planner;
  assert.ok(firstWorker && spawned.length===1);
  assert.equal(spawned[0].provider,'spawn','worker 不得使用继承父对话的 fork provider');
  assert.equal(spawned[0].parent,'root');
  assert.equal(spawned[0].label,'工程总控');
  // ② 缺选项的填空题被拒。
  const identity=status.active;
  const noOptions={key:'object',unit:'text',question:'要抓取什么对象？'};
  const rejected=await call(agents.get(firstWorker),'request',{group:'functions',fields:[noOptions]},identity);
  assert.match(rejected.error,/PROJECT_FIELD_OPTIONS_REQUIRED/);
  assert.equal(state().question,undefined,'被拒后不应产生题面');
  // ②b BUG-007 回归：选项最多 4 个。DSH 宿主 ask_user_question 弹窗在选项 ≥5 时会把
  //     最下方的「自定义填空」输入区顶掉，用户既看不到也点不到，只剩预设项可选。
  const tooMany={key:'purpose',unit:'text',question:'主用途是哪一类？',
    options:['抓取搬运','教学演示','装配插接','焊接喷涂','码垛分拣']};
  const overflow=await call(agents.get(firstWorker),'request',{group:'functions',fields:[tooMany]},identity);
  assert.match(overflow.error,/PROJECT_FIELD_OPTIONS_TOO_MANY/);
  assert.equal(state().question,undefined,'超限选项被拒后不应产生题面');
  // ③ 带 options 的请求：题面每项都有选项。
  const fields=[
    {key:'object',unit:'text',question:'要抓取什么对象？',options:['抓取桌面小物','搬运重型工件','焊接定位']},
    {key:'function',unit:'text',question:'主要完成什么功能？',options:['末端抓取搬运','连续输送','精密装配']},
    {key:'action',unit:'text',question:'主要动作是什么？',options:['抓取','旋转','切割']},
  ];
  const requested=await call(agents.get(firstWorker),'request',{group:'functions',fields},identity);
  assert.equal(requested.phase,'blocked',JSON.stringify(requested));
  status=await call(root,'status');
  assert.equal(status.question.kind,'input');
  assert.equal(status.question.items.length,3);
  for (const item of status.question.items) {
    assert.ok(Array.isArray(item.options)&&item.options.length>=2,'每个输入题必须有非空 options: '+item.key);
    assert.ok(item.options.length<=4,'选项最多 4 个（≥5 会挤掉宿主弹窗的自定义填空区）: '+item.key);
    assert.ok(item.options.every(o=>typeof o.label==='string'&&o.label.trim()&&typeof o.description==='string'));
  }
  // 非选择题（custom 文本）作答必须被拒。
  const customRejected=await choose(['随便写点别的','末端抓取搬运','抓取'],false);
  assert.equal(customRejected.ok,false);
  assert.match(customRejected.error,/EXPERT_ANSWER_INCOMPLETE/);
  assert.equal(state().question.kind,'input','拒绝后题面必须保留');
  // ④ 宿主回收 worker（正常结算或崩溃都会 dispose）：status 仍可用，题面保留。
  hostDispose(firstWorker);
  status=await call(root,'status');
  assert.equal(status.ok,true);
  assert.equal(status.error,undefined);
  assert.equal(status.question.kind,'input');
  // ⑤ 真人逐项作答 → capture → pendingSupply → dispatch：必须冷恢复同一个 worker，而不是新开。
  const afterFirst=await choose(['抓取桌面小物','末端抓取搬运','抓取']);
  assert.equal(afterFirst.ok,true,JSON.stringify(afterFirst));
  assert.equal(afterFirst.error,undefined,'不得再出现 EXPERT_WORKER_UNAVAILABLE');
  assert.equal(spawned.length,1,'续跑不得新开子代理');
  assert.deepEqual(resumed,[firstWorker],'必须冷恢复同一个 worker 会话');
  assert.equal(state().workers.planner,firstWorker,'worker id 不变');
  assert.equal(state().active.worker,firstWorker);
  assert.equal(afterFirst.phase,'solving');
  assert.equal(afterFirst.active.stepId,'1.1');
  assert.equal(afterFirst.active.baselineVersion,'1');
  assert.equal(afterFirst.active.cardId,'baseline');
  assert.equal(afterFirst.baselineVersion,'1');
  // 冷恢复后同一个 worker 的步骤记忆：仍 active 于同一 identity，且三项已确认输入在依赖里。
  const restored=agents.get(firstWorker);
  assert.ok(memory.isActive(restored,identity),'冷恢复后原 worker 的步骤记忆仍对当前 identity 生效');
  const projected=memory.project({sessionId:firstWorker,previous_response_id:'STALE',
    messages:[{role:'user',content:[{type:'text',text:'OLD'}]}],tools:[{name:'engineering_analysis_step'}]}).options;
  const packet=JSON.parse(projected.messages[1].content[0].text);
  const {packet:packetText,dependencies:suppliedDependencies,...packetIdentity}=packet;
  assert.deepEqual(packetIdentity,{taskId:'job',cardId:'baseline',stepId:'1.1',baselineVersion:'1'});
  assert.equal(typeof packetText,'string');
  assert.ok(packetText.includes('只核实功能、工况、边界约束和验收前提'),'原任务包文本必须保留');
  assert.deepEqual(Object.fromEntries(suppliedDependencies.map(d=>[d.name,d.value])),
    {object:'抓取桌面小物',function:'末端抓取搬运',action:'抓取'});
  assert.ok(suppliedDependencies.every(d=>d.status==='human-confirmed'));
  assert.equal(followups.at(-1).id,firstWorker,'唤醒消息必须投递给原 worker');
  assert.equal(followups.at(-1).text,'当前步已补齐真人确认的输入。');
  assert.equal(state().pendingSupply,undefined,'pendingSupply 必须已清空');
  assert.equal(state().lastError,undefined);
  // 旧身份校验：别的会话不能冒充当前 worker 提交。
  const stale=await call({session:{id:'foreign',header:{id:'foreign',parentSession:'root'}}},'submit',payload({}),identity);
  assert.equal(stale.error,'EXPERT_STEP_IDENTITY_MISMATCH');
  // ⑥ 同一个 worker 提交基线 → pendingClose → 回合结束（turn-stopping 后宿主 dispose）→ 正常进入 startup_review。
  const baseline={functions:['抓取桌面小物并搬运'],boundaries:['桌面工作空间'],
    operatingConditions:['常温室内'],acceptance:['能稳定抓取小物'],depth:'CAD'};
  const submitted=await call(agents.get(firstWorker),'submit',payload(baseline),identity);
  assert.equal(submitted.phase,'closing',JSON.stringify(submitted));
  assert.equal(submitted.done,true,'submit 成功必须明确告知 worker 结束回合');
  assert.match(submitted.message,/立即结束本回合/);
  // BUG-006 回归：提交成功进入 pendingClose 后，同一个 worker 再调用任何动作都必须得到
  // “已提交，立即结束回合”的明确拒绝，而不是误导性的 EXPERT_STEP_IDENTITY_MISMATCH。
  const again=await call(agents.get(firstWorker),'submit',payload(baseline),identity);
  assert.equal(again.ok,false);
  assert.match(again.error,/^EXPERT_STEP_ALREADY_SUBMITTED/);
  assert.match(again.error,/立即结束本回合/);
  assert.equal(state().pendingClose.worker,firstWorker,'重复调用不得破坏待归档状态');
  hooks.get('agent/turn-stopping')({agent:agents.get(firstWorker)});
  await new Promise(resolve=>setTimeout(resolve,30));
  hostDispose(firstWorker); // 回合结束，宿主回收
  status=await call(root,'status');
  assert.equal(status.ok,true,JSON.stringify(status).slice(0,300));
  assert.equal(status.question.kind,'startup');
  assert.ok(status.question.items.every(i=>Array.isArray(i.options)&&i.options.length>=2));
  assert.equal(state().pendingClose,undefined,'pendingClose 必须在 worker 被回收后仍能结算');
  assert.equal(state().baseline.inputs.object.value,'抓取桌面小物');
  assert.equal(state().baseline.inputs.function.value,'末端抓取搬运');
  assert.equal(state().baseline.inputs.action.value,'抓取');
  assert.equal(spawned.length,1,'提交结算也不得新开 worker');
  // ⑦ 退回修订也是选择题；修订后重新整理基线仍复用同一个 worker。
  status=await choose('退回');
  assert.equal(status.question.kind,'startup_correction');
  assert.ok(status.question.items.every(i=>Array.isArray(i.options)&&i.options.length>=2),'退回修订题必须是选择题');
  status=await choose('补充实际工况或环境条件');
  assert.equal(status.ok,true,JSON.stringify(status).slice(0,300));
  assert.equal(state().active.role,'planner');
  assert.equal(state().workers.planner,firstWorker,'退回修订后仍复用同一个 planner worker');
  assert.equal(spawned.length,1,'退回修订不得新开 worker');
  assert.equal(state().phase,'solving');
  // ⑧ 旧 fork 时代 seed 了父对话的脏 worker：视为不可续跑，退役并改派干净的新 worker。
  // 旧状态没有 workerProviders 记录；旧 worker 若还在线且是 fork 时代 seed 的（isSeeded=true），
  // 或者已离线且无 provider 记录，都视为不可续跑。
  const seeded=makeAgent(firstWorker,'root',{origin:'subagent',isSeeded:true,inheritedEventCount:3});
  const legacyState=state(); delete legacyState.workerProviders;
  writeFileSync(statePath,JSON.stringify(legacyState));
  status=await call(root,'status');
  assert.equal(status.ok,true,JSON.stringify(status).slice(0,300));
  assert.equal(spawned.length,2,'旧 fork 脏 worker 必须被改派为干净的新 worker');
  const secondWorker=state().workers.planner;
  assert.notEqual(secondWorker,firstWorker);
  assert.equal(spawned[1].provider,'spawn');
  assert.equal(spawned[1].parent,'root');
  assert.equal(state().workerProviders[secondWorker],'spawn');
  assert.ok(memory.isActive(agents.get(secondWorker),state().active.identity),'新 worker 已激活当前 identity');
  // 新 worker 的投影里不含父对话历史（无 isSeeded、无父消息），只有任务信封。
  const freshProjection=memory.project({sessionId:secondWorker,previous_response_id:'STALE',
    messages:[{role:'user',content:[{type:'text',text:'OLD_PARENT_DIALOGUE'}]}],tools:[{name:'engineering_analysis_step'}]}).options;
  assert.ok(!JSON.stringify(freshProjection).includes('OLD_PARENT_DIALOGUE'),'父会话历史绝不能被投影进 worker');
  // 任务包里的 originalRequirement 是插件登记的任务输入（允许），但不能带任何父对话消息。
  assert.deepEqual(freshProjection.messages.map(m=>m.role),['system','user'],'干净 worker 只有系统提示+任务信封');
  assert.equal(freshProjection.messages.filter(m=>m.role==='user').length,1);
  // 新 worker 正常提交基线。
  const baseline2={...baseline,functions:['抓取桌面小物并搬运到指定位置'],operatingConditions:['常温室内，固定平整桌面']};
  const identity2=state().active.identity;
  const submitted2=await call(agents.get(secondWorker),'submit',payload(baseline2),identity2);
  assert.equal(submitted2.phase,'closing',JSON.stringify(submitted2));
  hooks.get('agent/turn-stopping')({agent:agents.get(secondWorker)});
  await new Promise(resolve=>setTimeout(resolve,30));
  status=await call(root,'status');
  assert.equal(status.question.kind,'startup');
  console.log('Worker cold-resume + spawn provider + multiple-choice questions passed');
} finally { rmSync(dir,{recursive:true,force:true}); }