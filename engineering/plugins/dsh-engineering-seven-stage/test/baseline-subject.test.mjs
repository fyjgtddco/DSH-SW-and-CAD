import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {install} from '../lib/index.js';
import {createStepMemory} from '../../dsh-engineering-context-isolation/lib/step-memory.js';

// BUG-02/04：从当前工单找真人原话。审批内容不能靠自动回填的 profile.object 蒙混过关。
const dir=mkdtempSync(join(tmpdir(),'dsh-subject-'));
try {
  const workflowFile=join(dir,'workflow.json'),path=join(dir,'job.expert.json');
  const state=()=>JSON.parse(readFileSync(path,'utf8'));
  writeFileSync(workflowFile,JSON.stringify({task_id:'job',task:'建造一台机械臂：从功能与工况出发，完成机构方案与选型计算。',
    seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
  const user=(id,text)=>({id,role:'user',source:{kind:'user'},content:[{type:'text',text}]});
  const messages=[user('raw','帮我建造一个机械臂，这是功能测试，遇到死锁可以停下来。'),
    user('manual','机械手册和 CAD 的测试情况如何？'),user('aside','当成bug记录吧')];
  const agents=new Map(),hooks=new Map();
  function agent(id,parentSession){
    const a={session:{id,header:{id,parentSession,origin:parentSession?'subagent':'user',isSeeded:false},
      snapshotEvents:()=>[],deriveMessages:()=>parentSession?[]:messages},status:'running',followup(){},steer(){}};
    agents.set(id,a);
    return a;
  }
  const root=agent('root',null);
  const memory=createStepMemory({sessions:{get:id=>agents.get(id)?.session},
    sessionPersistence:{locate:h=>({path:join(dir,h.id+'.jsonl')})}});
  let tool;
  install({agents,engineeringStepMemory:memory,tools:{register:t=>{tool=t;}},on:(k,f)=>hooks.set(k,f),
    subagents:{async startActivation({childId,parent}){
      hooks.get('agent/created')({agent:agent(childId,parent.session.id)});
      return {childId,result:Promise.resolve()};
    },async prompt(){},listDescendants:async()=>[]}}, {stateDir:dir,workflowFile},x=>x);
  const call=async(a,action,data={},identity={})=>JSON.parse((await tool.execute({taskId:'job',action,...identity,data},{agent:a})).text);
  assert.equal((await call(root,'start',{requirementMessageId:'missing'})).error,'PROJECT_BASELINE_REQUIRED');
  assert.equal((await call(root,'start',{requirementMessageId:'aside'})).error,'BASELINE_OFF_TASK');
  messages.push(user('other','上次机械臂任务也要记录'));
  const ambiguous=await call(root,'start');
  assert.equal(ambiguous.error,'PROJECT_BASELINE_REQUIRED');
  assert.match(ambiguous.hint,/requirementMessageId/);
  assert.ok(!existsSync(path));
  messages.pop();
  const started=await call(root,'start');
  assert.ok(started.ok,JSON.stringify(started));
  assert.deepEqual(state().baseline.requirement,{id:'raw',text:messages[0].content[0].text});
  const {identity,worker}=state().active;
  const submit=parameters=>call(agents.get(worker),'submit',{parameters,
    basis:['真人确认'],calculations:'按原文核实',checks:[],unresolved:[]},identity);
  const wrong={functions:['通过联轴器实现旋转传动'],boundaries:['产线局部改造，不含机械臂'],
    acceptance:['连续传动无打滑'],operatingConditions:['室内'],depth:'局部机构级'};
  const rejected=await submit(wrong);
  assert.equal(rejected.error,'BASELINE_OFF_TASK');
  assert.match(rejected.hint,/机械臂/);
  assert.equal(state().active.worker,worker);
  assert.ok(!state().baseline.proposed&&!state().pendingClose);
  const accepted=await submit({functions:['机械手在工位之间搬运'],boundaries:['固定工具方向'],
    acceptance:['可达各工位'],operatingConditions:['室内'],depth:'整机级'});
  assert.equal(accepted.phase,'closing',JSON.stringify(accepted));
  hooks.get('agent/turn-stopping')({agent:agents.get(worker)});
  await new Promise(resolve=>setTimeout(resolve,30));
  await call(root,'status');
  const legacy=state();
  assert.equal(legacy.question.kind,'startup');
  legacy.baseline.proposed=wrong;
  legacy.baseline.requirement={id:'aside',text:'当成bug记录吧'};
  writeFileSync(path,JSON.stringify(legacy));
  const questions=legacy.question.items;
  messages.push({role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:'ask',arguments:{questions}}]},
    {id:'answer',role:'tool',toolCallId:'ask',source:{kind:'tool',callId:'ask'},
      content:[{type:'text',text:JSON.stringify({answers:[{id:questions[0].id,selected:['批准']}]})}]});
  assert.equal((await call(root,'capture',{messageId:'answer'})).error,'BASELINE_OFF_TASK');
  assert.ok(!state().startupApproval&&state().question.kind==='startup');
  console.log('PASS baseline subject and human message selection');
} finally {rmSync(dir,{recursive:true,force:true});}
