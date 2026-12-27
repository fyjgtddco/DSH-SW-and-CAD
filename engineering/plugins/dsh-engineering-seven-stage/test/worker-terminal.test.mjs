import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {registerHooks} from 'node:module';
import {createParallelState} from '../lib/parallel-runtime.js';

// Only the standards vocabulary needs the separately downloaded card pack.
const stub=registerHooks({load(url,context,next){
  if(url===new URL('../lib/card-library/standards.js',import.meta.url).href)
    return {format:'module',shortCircuit:true,source:'export const publicTerms=()=>new Set(),lookup=()=>{throw Error("Unexpected lookup")}'};
  return next(url,context);
}});
const {install}=await import('../lib/index.js');
stub.deregister();

// The desktop host delivers caller-owned children through session/event and handle.result.
// Its wait_agent only observes the caller's own next-step inbox.
async function fixture(t,{parallel=false,busyOnce=false,refuse=false,denyOnce=false}={}) {
  const dir=mkdtempSync(join(tmpdir(),'dsh-terminal-')), taskId='terminal-fixture';
  const workflowFile=join(dir,'workflow.json'), stateFile=join(dir,taskId+'.expert.json');
  const read=()=>JSON.parse(readFileSync(stateFile,'utf8'));
  const save=s=>writeFileSync(stateFile,JSON.stringify(s));
  writeFileSync(workflowFile,JSON.stringify({task_id:taskId,seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
  const agents=new Map(), hooks=new Map(), spawned=[], notifications=[], prompts=[],closed=[];
  const make=(id,parentSession)=> {
    const a={id,status:'running',session:{id,header:{id,parentSession},deriveMessages:()=>[]},
      steer:m=>notifications.push([id,m.content[0].text]),followup:()=>prompts.push(id)};
    agents.set(id,a);
    return a;
  };
  const root=make('root',null), planner=make('planner','root');
  const cards=['left','right'].map(id=>({id,role:'design',problem:id,method:'independent',
    inputs:[],outputs:[{key:'answer',unit:'text'}],dependencies:[],checks:[{id:'check',criterion:'verify'}]}));
  const batch=createParallelState({maxConcurrency:2}); batch.enabled=parallel;
  save({schema:'dsh-expert-cards@1',taskId,analysisKind:'project',routingVersion:2,libraryVersion:1,
    root:root.id,baselineVersion:'1',cards,chosenCards:[],workers:{planner:planner.id},results:{},flowVersion:3,
    fourRoles:true,scopeFirst:true,nestedWorkers:true,expandCards:true,modelScope:false,phase:'solving',
    baseline:{requirement:{id:'raw',text:'fixture'},frozen:{},inputs:{}},history:[],startupApproval:{planner:planner.id},
    route:{worker:planner.id,role:'planner',parameters:{problems:cards,selected:[{layer:'按需设计'}]},receipt:{result:{sha256:'hash'}}},
    ...(parallel?{parallel:batch,designAudit:{role:'design',parameters:{verdict:'pass',route:'hash',selected:[]},receipt:{result:{sha256:'accepted'}}}}:{})});
  let tool,dispose;
  const hook=(key,...args)=>hooks.get(key)?.(...args);
  function boot(){
    dispose?.();hooks.clear();
    dispose=install({agents,dispatchBackoffMs:0,
      engineeringStepMemory:{enroll(){},activate(){},close(agent){
        if(busyOnce){const code=busyOnce===true?'STEP_TOOLS_PENDING':busyOnce;busyOnce=false;throw Error(code);}
        closed.push(agent.session.id);
      },isActive:()=>true},
      tools:{register:def=>{tool=def;}},on:(event,fn)=>hooks.set(event,fn),
      subagents:{
        startActivation(spec){
          assert.equal(spec.parent,spec.label==='工程总控'?root:agents.get(read().workers.planner));
          assert.equal(spec.delivery,'caller');
          if(denyOnce&&spec.parent===root){denyOnce=false;throw Error('ACTIVATION_LIMIT_REACHED');}
          const agent=make(spec.childId,spec.parent.id);
          const result=new Promise((resolve,reject)=>Object.assign(agent,{resolve,reject}));
          spawned.push(agent);hook('agent/created',{agent});
          return {childId:spec.childId,result};
        },
        prompt:async req=>{
          prompts.push(req.childSessionId);
          if(refuse&&req.childSessionId==='planner')throw Object.assign(Error('unavailable'),{code:'subagent/not-resumable'});
        },listDescendants:async()=>[]
      }},{stateDir:dir,workflowFile},x=>x);
  }
  boot();
  t.after(()=>{dispose();rmSync(dir,{recursive:true,force:true});});
  const call=async(action='status',data={},agent=root)=>JSON.parse((await tool.execute({taskId,action,data},{agent})).text);
  const event=(agent,reason,turn=1)=>hook('session/event',agent.session,{type:'turn/end',seq:turn*3,data:{turn,reason}});
  const drop=agent=>{agents.delete(agent.id);hook('agent/disposed',{agent});};
  const start=await call('dispatch');
  assert.ok(start.ok,JSON.stringify(start));
  assert.equal(spawned.length,parallel?2:1,JSON.stringify(start));
  const act=async(agent,identity)=>JSON.parse((await tool.execute({...identity,action:'submit',data:{}},{agent})).text);
  return {hook,spawned,notifications,prompts,closed,call,read,save,event,drop,boot,agents,root,act,dir};
}

const failure={kind:'error',error:{code:'TOOL_ARGS_INVALID',message:'bad request'}};

test('输出截断独立限次，接替后保留原内容额度并标出会话，第三次截断停派',async t=>{
  const h=await fixture(t);
  for(let i=0;i<3;i++){
    const agent=h.spawned[i];
    h.event(agent,{kind:'max-tokens'});
    h.event(agent,{kind:'max-tokens'});
    await delay(55);
    const s=h.read();
    assert.equal(s.rounds.used,0);
    assert.equal(s.rounds.runtimeFailures,i+1);
    assert.equal(s.lastRecovery.reason,'TURN_FAILURE:WORKER_MAX_TOKENS');
    assert.ok(h.notifications.at(-1)[1].includes(agent.id));
    if(i<2)assert.equal(s.lastRecovery.replacementWorkerSessionId,s.active.worker);
  }
  assert.equal(h.read().stepLimit.runtimeFailures,3);
  assert.equal(h.read().phase,'returned');
  await h.call();await h.call('dispatch');
  assert.equal(h.spawned.length,3);
});

test('并行 worker 未提交就结束，重启只累计本槽的运行时失败',async t=>{
  const h=await fixture(t,{parallel:true});
  h.event(h.spawned[1],{kind:'completed'});
  await delay(60);
  const {left,right}=h.read().parallel.tasks;
  assert.equal(right.runtime.rounds.used,0);
  assert.equal(right.runtime.rounds.runtimeFailures,1);
  assert.equal(left.runtime.rounds.runtimeFailures,undefined);
  assert.equal(left.worker,h.spawned[0].id);
});

test('2.4 子代理异常后自动续跑，重复 turn/end、idle、disposed、result 只处理一次',async t=>{
  const h=await fixture(t), a=h.spawned[0], original=h.read().active.identity;
  assert.equal(original.stepId,'2.4');
  h.hook('agent/error',{agent:a,error:failure.error,turn:1});
  h.event(a,failure);h.event(a,failure);
  h.hook('agent/status',{agent:a,status:'idle'});h.drop(a);
  a.resolve({stopReason:'error',diagnostic:'Subagent failure (code: TOOL_ARGS_INVALID)'});
  await delay(60);
  assert.equal(h.spawned.length,2);
  const s=h.read();
  assert.deepEqual(s.active.identity,original);
  assert.equal(s.active.worker,h.spawned[1].id);
  assert.equal(s.lastRecovery.reason,'TURN_FAILURE:TOOL_ARGS_INVALID');
  assert.equal(s.rounds.used,1);
  assert.equal(h.notifications.length,1);
  assert.equal(h.notifications[0][0],'root');
  assert.match(h.notifications[0][1],/2\.4.*TOOL_ARGS_INVALID/);
  h.event(a,failure);h.drop(a);
  await delay(25);
  assert.equal(h.spawned.length,2);assert.equal(h.notifications.length,1);
});

test('同一步累计三次异常即停，根 status 和 dispatch 均不能重派绕过上限',async t=>{
  const h=await fixture(t);
  for(let i=0;i<3;i++){
    assert.equal(h.spawned.length,i+1);
    h.event(h.spawned[i],failure);
    await delay(40);
  }
  assert.equal(h.read().phase,'returned');
  assert.equal(h.read().stepLimit.used,3);
  assert.match(h.read().lastError,/TOOL_ARGS_INVALID/);
  await h.call();await h.call('dispatch');
  assert.equal(h.spawned.length,3);assert.equal(h.notifications.length,3);
});

test('重排等待归档时明确返回 queued，归档释放后自动恢复且不重复记录旧派工故障',async t=>{
  const h=await fixture(t,{busyOnce:true}), initial=h.read();
  const old={stepId:'2.1',cardId:'route',role:'planner',at:1,resolved:true,recoveredAt:2};
  initial.lastDispatchFailure=old;initial.lastDispatchFailures=[old];
  initial.phase='returned';initial.rounds.used=3;
  initial.stepLimit={...initial.rounds,error:'TOOL_ARGS_INVALID'};
  h.save(initial);
  const result=await h.call('replan',{reason:'修复工具调用参数，改用规范对象提交'});
  assert.equal(result.queued,true,JSON.stringify(result).slice(0,220));
  assert.equal(result.applied,false);
  assert.equal(result.nextAction,'status');
  for(let i=0;i<40&&h.read().pendingClose;i++)await delay(30);
  const s=h.read();
  assert.equal(s.pendingClose,undefined);
  assert.equal(s.active.identity.stepId,'2.4');
  assert.equal(s.baselineVersion,'2');
  assert.equal(s.rounds.used,0);
  assert.deepEqual(s.lastDispatchFailures,[old]);
});

test('冷加载后仍能识别持久化的活动 worker，插件卸载后忽略过期结果',async t=>{
  const h=await fixture(t), a=h.spawned[0];
  h.boot();h.event(a,failure);h.drop(a);
  await delay(50);
  assert.equal(h.spawned.length,2);
  a.reject(Error('late failure'));
  await delay(25);
  assert.equal(h.notifications.length,1);
});

test('用户主动停止时不再自动派生，查状态也不会复活',async t=>{
  const h=await fixture(t), a=h.spawned[0];
  h.event(a,{kind:'aborted',reason:{kind:'user'}});
  h.hook('agent/status',{agent:a,status:'idle'});h.drop(a);
  a.resolve({stopReason:'aborted',diagnostic:'The user stopped this subagent.'});
  await delay(45);
  await h.call();await h.call();
  assert.equal(h.spawned.length,1);assert.equal(h.prompts.length,0);assert.equal(h.notifications.length,0);
  assert.equal(h.read().rounds.used,0);
  await h.call('dispatch');
  assert.equal(h.spawned.length+h.prompts.length,2);
});

test('宿主仅报告 offline 时主动恢复，stopped 单独到达时保留手动停止',async t=>{
  const h=await fixture(t);
  const offline=h.spawned[0];
  h.hook('agent/status',{agent:offline,status:'offline'});
  await delay(60);
  assert.equal(h.spawned.length,2);
  assert.equal(h.read().lastRecovery.reason,'TURN_FAILURE:WORKER_OFFLINE');
  assert.equal(h.notifications.length,1);
  h.hook('agent/status',{agent:h.spawned[1],status:'stopped'});
  await delay(40);
  assert.equal((await h.call()).phase,'paused');
  assert.equal(h.spawned.length,2);
  assert.equal(h.read().rounds.used,1);
});

test('仅 handle.result 报错也能恢复，未结束的请求异常不误重派',async t=>{
  const h=await fixture(t), a=h.spawned[0];
  h.hook('agent/error',{agent:a,error:failure.error,turn:1});
  await delay(40);
  assert.equal(h.spawned.length,1);
  a.resolve({stopReason:'error',diagnostic:'Subagent failure (code: TOOL_ARGS_INVALID)'});
  await delay(50);
  assert.equal(h.spawned.length,2);assert.equal(h.notifications.length,1);
});

test('非前台并行 worker 报错仅替换它自己，保留另一个 worker 的状态和配额',async t=>{
  const h=await fixture(t,{parallel:true}), prev=h.read();
  const [front,other]=h.spawned;
  assert.equal(prev.active.worker,front.id);
  h.event(other,failure);h.drop(other);
  await delay(50);
  const s=h.read(), slots=Object.values(s.parallel.tasks);
  assert.equal(h.spawned.length,3);
  assert.equal(s.active.worker,front.id);
  assert.equal(slots.find(row=>row.worker===front.id).runtime.rounds.used,0);
  assert.equal(slots.find(row=>row.worker===h.spawned[2].id).runtime.rounds.used,1);
  assert.equal(slots.length,2);
  assert.equal(h.notifications.length,1);
});

test('已提交的 worker 即使随后报错，也只结算一次，不重派和扣次数',async t=>{
  const h=await fixture(t), a=h.spawned[0], s=h.read();
  s.pendingClose={worker:a.id,identity:s.active.identity,receipt:{},submittedAt:Date.now()};
  s.phase='closing';delete s.active;
  s.question={kind:'input',items:[{id:'choice'}]};
  h.save(s);
  h.hook('agent/turn-stopping',{agent:a,turn:1});
  h.event(a,failure);h.drop(a);
  await delay(50);
  h.event(a,failure);h.drop(a);
  await delay(30);
  assert.equal(h.read().pendingClose,undefined);
  assert.equal(h.read().rounds.used,0);
  assert.equal(h.read().lastRecovery,undefined);
  assert.deepEqual(h.closed,[a.id]);
  assert.equal(h.spawned.length,1);
});

test('同一批双故障分别恢复，各自的往返次数独立累计',async t=>{
  const h=await fixture(t,{parallel:true}), [a,b]=h.spawned;
  const s=h.read();
  s.parallel.tasks.left.runtime.rounds.used=2;
  h.save(s);
  h.event(a,failure);h.event(b,failure);
  await delay(170);
  const now=h.read();
  assert.equal(now.parallel.tasks.left.runtime.stepLimit.used,3);
  assert.equal(now.parallel.tasks.left.worker,a.id);
  assert.equal(now.parallel.tasks.right.runtime.rounds.used,1);
  assert.equal(now.parallel.tasks.right.worker,h.spawned[2].id);
  assert.equal(h.spawned.length,3);
  assert.equal(h.notifications.length,2);
  await h.call();assert.equal(h.spawned.length,3);
});

test('只收到 agent/error 和回收信号也保留真实错误码',async t=>{
  const h=await fixture(t), a=h.spawned[0];
  h.hook('agent/error',{agent:a,turn:1,error:failure.error});h.drop(a);
  await delay(50);
  assert.equal(h.read().lastRecovery.reason,'TURN_FAILURE:TOOL_ARGS_INVALID');
  assert.equal(h.spawned.length,2);
});

test('晚到的旧 turn/end 不得打断已经开始的新回合',async t=>{
  const h=await fixture(t), a=h.spawned[0];
  h.hook('session/event',a.session,{type:'turn/start',seq:4,data:{turn:2}});
  h.event(a,failure,1);
  await delay(30);
  assert.equal(h.spawned.length,1);
  h.event(a,failure,2);
  await delay(45);
  assert.equal(h.spawned.length,2);
});

test('主会话被用户停止，子会话级联回收时不派工、不发 steer',async t=>{
  const h=await fixture(t), a=h.spawned[0];
  h.event(h.root,{kind:'aborted',reason:{kind:'user'}});h.event(a,failure);h.drop(a);
  await delay(50);
  await h.call();
  assert.equal(h.notifications.length,0);
  assert.equal(h.spawned.length,1);
  assert.equal(h.prompts.length,0);
  assert.equal(h.read().rounds.used,0);
});

test('同一个 worker 显式恢复后，旧 activation 的晚到拒绝不触发重复恢复',async t=>{
  const h=await fixture(t), a=h.spawned[0];
  h.event(a,{kind:'aborted',reason:{kind:'user'}});
  h.drop(a);
  await delay(40);
  await h.call('dispatch');
  h.hook('session/event',a.session,{type:'turn/start',seq:4,data:{turn:2}});
  a.reject(Object.assign(new Error('old result'),{code:'TOOL_ARGS_INVALID'}));
  await delay(40);
  assert.equal(h.read().rounds.used,0);
  assert.equal(h.notifications.length,0);
  assert.equal(h.spawned.length,1);
});

test('并行岗位提交后消失，残留 inFlight 只凭双份完整归档结算，损坏时保持阻断',async t=>{
  const h=await fixture(t,{parallel:true,busyOnce:'STEP_REQUEST_IN_FLIGHT'}),[a,b]=h.spawned;
  const s=h.read(), task=s.parallel.tasks.left, receipt={};
  for(const name of ['result','calculations']){
    const path=join(h.dir,name+'.json'), body=JSON.stringify({identity:task.identity,name});
    writeFileSync(path,body);
    receipt[name]={path,sha256:createHash('sha256').update(body).digest('hex')};
  }
  const original=readFileSync(receipt.calculations.path);
  writeFileSync(receipt.calculations.path,'{}');
  task.status='closing';
  s.parallel.closing.left={worker:a.id,identity:task.identity,receipt,submittedAt:Date.now()};
  s.results.left={identity:task.identity,receipt};
  h.save(s);
  h.drop(a);
  await delay(50);
  const blocked=h.read();
  assert.equal(blocked.parallel.tasks.left.status,'closing');
  assert.match(blocked.lastError,/STEP_ARCHIVE_INVALID/);
  writeFileSync(receipt.calculations.path,original);
  await h.call();
  const done=h.read();
  assert.equal(done.parallel.tasks.left.status,'committed');
  assert.equal(done.parallel.closing.left,undefined);
  assert.equal(done.parallel.tasks.right.worker,b.id);
  assert.equal(done.lastError,undefined);
  assert.equal(h.spawned.length,2);
  assert.equal(done.lastRecovery,undefined);
});

test('二级岗位无事件消失，只接替失联的一岗。慢任务与短暂掉线不受影响',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const h=await fixture(t,{parallel:true}),[front,other]=h.spawned;
  const before=h.read().parallel.tasks.right;
  h.agents.delete(other.id);
  t.mock.timers.tick(5000);
  await delay(25);
  assert.equal(h.spawned.length,2);
  h.agents.set(other.id,other);
  t.mock.timers.tick(60000);
  await delay(25);
  assert.equal(h.spawned.length,2);
  h.agents.delete(other.id);
  t.mock.timers.tick(10000);
  await delay(45);
  const s=h.read(),slot=s.parallel.tasks.right;
  assert.equal(h.spawned.length,3);
  assert.equal(slot.worker,h.spawned[2].id);
  assert.deepEqual(slot.identity,before.identity);
  assert.equal(slot.runtime.rounds.used,1);
  assert.equal(s.lastRecovery.reason,'TURN_FAILURE:WORKER_OFFLINE');
  assert.equal(s.lastRecovery.workerSessionId,other.id);
  assert.equal(s.lastRecovery.replacementWorkerSessionId,slot.worker);
  assert.equal(s.lastRecovery.parentSessionId,s.workers.planner);
  assert.equal(s.parallel.tasks.left.worker,front.id);
  assert.equal(s.parallel.tasks.left.runtime.rounds.used,0);
  assert.equal(h.notifications.length,1);
});

test('轮询遇到失联的二级代理，三次后停在原题，不能通过换人重置预算',async t=>{
  const h=await fixture(t,{parallel:true});
  for(let n=1;n<=3;n++){
    h.agents.delete(h.read().parallel.tasks.right.worker);
    await h.call();
    assert.equal(h.read().parallel.tasks.right.runtime.rounds.used,n);
  }
  await h.call('dispatch');
  const s=h.read();
  assert.equal(s.parallel.tasks.right.runtime.stepLimit.used,3);
  assert.equal(h.spawned.length,4);
  assert.equal(s.parallel.tasks.left.runtime.rounds.used,0);
});

test('旧代理迟交结果不能更改接替者的状态或拒绝记录，重载后也一样',async t=>{
  const h=await fixture(t), a=h.spawned[0];
  h.event(a,failure);h.drop(a);await delay(50);
  assert.equal(h.spawned.length,2);
  const before=h.read();
  for(const reload of [false,true]){
    if(reload)h.boot();
    const r=await h.act(a,before.active.identity);
    assert.equal(r.ok,false);
    assert.equal(r.error,'EXPERT_STEP_IDENTITY_MISMATCH');
    assert.deepEqual(h.read(),before);
  }
});

test('主对话可单独接替失效总控，原父级并行岗位保留，重载后仍能交回结果',async t=>{
  const h=await fixture(t,{parallel:true}),[left,right]=h.spawned;
  const {controller}=await h.call(), old=h.agents.get('planner');
  assert.equal(controller.sessionId,old.id);
  const recover=()=>h.call('recover_controller',{sessionId:old.id});
  assert.equal((await recover()).error,'PROJECT_CONTROLLER_STILL_RUNNING');
  h.agents.delete(old.id);
  const before=h.read();
  const r=await recover();
  assert.equal(r.ok,true,JSON.stringify(r).slice(-380));
  assert.equal(h.spawned.length,3);
  const successor=h.spawned[2],after=h.read();
  assert.equal(successor.session.header.parentSession,h.root.id);
  assert.equal(r.controller.sessionId,successor.id);
  assert.equal(after.workers.planner,successor.id);
  assert.equal(after.startupApproval.planner,successor.id);
  assert.equal(after.startupApproval.originalPlanner,old.id);
  for(const key of ['active','parallel','history','baseline','executionPlan','route','rounds','results','phase'])
    assert.deepEqual(after[key],before[key],key);
  assert.equal((await recover()).error,'PROJECT_CONTROLLER_STALE');
  assert.equal(h.spawned.length,3);
  h.boot();
  assert.equal((await h.act(old,after.active.identity)).error,'EXPERT_STEP_IDENTITY_MISMATCH');
  const forged={session:{id:left.id,header:{id:left.id,parentSession:'foreign'}}};
  assert.equal((await h.act(forged,before.active.identity)).error,'PROJECT_WORKER_WRONG_PARENT');
  assert.deepEqual(h.read(),after);
  assert.equal((await h.act(left,before.parallel.tasks.left.identity)).round,1);
  assert.equal(h.read().parallel.tasks.right.runtime.rounds.used,0);
  h.event(right,failure);h.drop(right);await delay(60);
  assert.equal(h.spawned.length,4);
  assert.equal(h.spawned[3].session.header.parentSession,successor.id);
  assert.equal(h.read().parallel.tasks.left.worker,left.id);
});

test('子任务派发需要总控时，宿主拒绝冷恢复才换总控，保留并行同伴和原计划',async t=>{
  const h=await fixture(t,{parallel:true,refuse:true}),[left,right]=h.spawned;
  const before=h.read();
  h.agents.delete('planner');
  await h.call();
  assert.equal(h.spawned.length,2,'休眠本身不是故障');
  h.event(right,failure);h.drop(right);await delay(65);
  const s=h.read();
  assert.equal(s.phase,'solving',s.lastError);
  assert.equal(h.spawned.length,4);
  assert.deepEqual(h.prompts,['planner']);
  assert.equal(s.workers.planner,h.spawned[2].id);
  assert.equal(h.spawned[3].session.header.parentSession,s.workers.planner);
  assert.equal(s.parallel.tasks.left.worker,left.id);
  assert.equal(s.parallel.tasks.right.runtime.rounds.used,1);
  assert.equal(s.lastRecovery.parentSessionId,s.workers.planner);
  assert.deepEqual(s.executionPlan,before.executionPlan);
  assert.equal((await h.act(left,before.active.identity)).round,1);
});

test('正在编排的总控无事件消失，只换总控并沿用次数、输入、原 Design 会话',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const h=await fixture(t), design=h.spawned[0],s=h.read();
  const identity={...s.active.identity,cardId:'baseline',stepId:'1.1'};
  s.active={role:'planner',worker:'planner',identity,packet:{},dependencies:[{name:'scope',value:'轴毂连接'}]};
  s.workerProviders.planner='spawn';
  s.workerSessions.planner={id:'planner',parentSession:h.root.id};
  s.rounds={identity,role:'planner',limit:3,used:1};
  h.save(s);h.boot();
  h.agents.delete('planner');
  t.mock.timers.tick(10000);
  await delay(55);
  const next=h.read();
  assert.equal(h.spawned.length,2,next.lastError);
  assert.equal(next.active.worker,h.spawned[1].id);
  assert.equal(next.workers.design,design.id);
  assert.deepEqual(next.active.identity,identity);
  assert.deepEqual(next.active.dependencies,s.active.dependencies);
  assert.equal(next.rounds.used,2);
  assert.equal(next.startupApproval.planner,next.active.worker);
  next.lastError='EXPERT_WORKER_RESUME_RETRY';
  h.save(next);
  await h.call('dispatch');
  const clean=h.read();
  assert.equal(clean.workerProviders[next.active.worker],'spawn','保留上一任的来源，才能回查接替链');
  assert.equal(clean.workers.design,design.id);
  assert.equal(clean.rounds.used,2);
  assert.equal(clean.controllerTransfers.at(-1).from,next.active.worker);
  assert.equal(clean.active.worker,h.spawned[2].id);
  h.event(h.spawned[2],failure);await delay(45);
  assert.equal(h.read().stepLimit.used,3);
  assert.equal((await h.call('recover_controller',{sessionId:clean.active.worker})).error,'STEP_ROUND_LIMIT');
  assert.equal(h.spawned.length,3);
});

test('只有本任务主对话可接替，宿主无空位时保留现场，释放后可重试',async t=>{
  const h=await fixture(t,{denyOnce:true}), design=h.spawned[0], before=h.read();
  const old=before.workers.planner, command={sessionId:old};
  h.agents.delete(old);
  assert.equal((await h.call('recover_controller',command,design)).error,'PROJECT_CONTROLLER_RECOVERY_DENIED');
  assert.equal((await h.call('recover_controller',command)).error,'ACTIVATION_LIMIT_REACHED');
  assert.deepEqual(h.read(),before);
  h.boot();
  const result=await h.call('recover_controller',command);
  assert.ok(result.ok);
  assert.equal(result.controller.transfers,1);
  assert.equal(h.spawned.length,2);
  assert.equal(h.read().workers.design,design.id);
  assert.deepEqual(h.read().active,before.active);
  assert.equal((await h.act(design,before.active.identity)).round,1);
});

test('待真人回答或用户停止时，换总控不能绕过等待，也不唤醒下级',async t=>{
  const h=await fixture(t), waiting=h.read(), command={sessionId:'planner'};
  h.agents.delete('planner');
  waiting.question={kind:'input',items:[{key:'scope'}]};
  h.save(waiting);
  assert.equal((await h.call('recover_controller',command)).error,'PROJECT_CONTROLLER_WAITING');
  assert.deepEqual(h.read(),waiting);
  delete waiting.question;
  h.save(waiting);
  h.event(h.root,{kind:'aborted',reason:{kind:'user'}});
  assert.equal((await h.call('recover_controller',command)).error,'WORKER_STOPPED_BY_USER');
  assert.equal(h.spawned.length,1);
  assert.deepEqual(h.read(),waiting);
});

test('只有 stopped 再接 disposed 时不重派，暂停期间没有后台唤醒',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const h=await fixture(t), a=h.spawned[0];
  h.hook('agent/status',{agent:a,status:'stopped'});h.drop(a);
  await delay(40);
  t.mock.timers.tick(30000);
  await delay(30);
  assert.equal((await h.call()).phase,'paused');
  assert.equal((await h.act(a,h.read().active.identity)).error,'WORKER_STOPPED_BY_USER');
  assert.equal(h.read().rounds.used,0);
  assert.equal(h.spawned.length,1);
  assert.equal(h.notifications.length,0);
});
