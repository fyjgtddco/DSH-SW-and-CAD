import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStepMemory} from '../lib/step-memory.js';
import {openJournal} from '../lib/journal.js';

const name='engineering_analysis_step';
const route={taskId:'fixture',cardId:'route',stepId:'2.1',baselineVersion:'1'};
const audit={...route,stepId:'2.4',cardId:'dsh-design-audit'};
const data={parameters:{problems:[{id:'area',method:'保留原文 } 和 "stepId" 及 \\ 号'}]},
  checks:[],calculations:'核算面积',basis:['原始设计要求'],unresolved:[]};
const args={...route,action:'submit',data};

function fixture(t,key=route,isolated=true){
  const dir=mkdtempSync(join(tmpdir(),'dsh-extra-brace-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const events=[],session={id:'worker',header:{},snapshotEvents:()=>events},agent={session};
  const memory=createStepMemory({sessions:{get:()=>session},sessionPersistence:{locate:()=>({path:join(dir,'worker.jsonl')})}});
  memory.enroll(agent);
  memory.activate(agent,{...key,base:'测试',packet:'{}',isolated,dependencies:[]});
  const request={sessionId:session.id,tools:[{name}],maxTokens:16000};
  let seq=0;
  return async function run(raw,{finish='max-tokens',tool=name,extra=[],tokens=5000,options={},delta=raw,
      start=[],replayState,stopAtBlock=false}={}){
    const id='call-'+(++seq);
    const block={type:'tool-call',name:tool,id,arguments:raw};
    const frames=[
      {type:'block-start',index:0,blockType:'reasoning'},
      ...start,
      {type:'block-start',index:1,blockType:'tool-call'},
      {type:'tool-call-delta',index:1,id,name:tool,argumentsDelta:delta},
      ...(tokens?[{type:'usage',usage:{inputTokens:1000,cacheReadTokens:2000,outputTokens:tokens,totalTokens:3000+tokens}}]:[]),
      {type:'block-end',index:1,block},
      {type:'block-end',index:0,block:{type:'reasoning',text:'test'}},
      ...extra,{type:'finish',reason:{kind:finish},replayState}];
    const output=[];
    let drained=false;
    for await(const chunk of memory.stream({...request,...options},async function*(){yield* frames;drained=true;})){
      output.push(chunk);
      if(stopAtBlock&&chunk.block?.type==='tool-call')break;
    }
    const end=output.find(c=>c.type==='block-end'&&c.index===1).block;
    const entry=openJournal(dir,session.id).state().stepMemory.calls[id];
    return {frames,output,kind:output.at(-1).reason?.kind,end,drained,entry,usage:memory.lastUsage(agent,key),
      guard:parameters=>memory.guard({agent,callId:id,name:tool,arguments:parameters}),
      replay(){
        events.push({seq:2*seq,type:'assistant/message',data:{message:{role:'assistant',content:[end],source:{kind:'model',provider:'mock',model:'test'}}}});
        events.push({seq:2*seq+1,type:'tool/result',data:{message:{role:'tool',toolCallId:id,content:[{type:'text',text:'ok'}]}}});
        return memory.project(request).options.messages.at(-2).content[0];
      }};
  };
}

test('同一步按宿主内容序号回放并发读卡，仍拒绝错参、重复序号和跨步结果',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dsh-order-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const events=[],session={id:'plan',header:{},snapshotEvents:()=>events},agent={session};
  const memory=createStepMemory({sessions:{get:()=>session},sessionPersistence:{locate:()=>({path:join(dir,'plan.jsonl')})}});
  const request={sessionId:session.id,tools:[{name}]};
  memory.enroll(agent);
  memory.activate(agent,{...route,base:'测试',packet:'{}',isolated:true,dependencies:[]});
  const calls=['A','B'].map(id=>({type:'tool-call',name,id,arguments:JSON.stringify({...route,action:'read_cards',data:{ids:[id]}})}));
  const note={type:'text',text:'核对两个零件'};
  const content=[note,...calls];
  const source={kind:'model',provider:'mock',model:'test'};
  const run=async indices=>{
    for await (const _ of memory.stream(request,async function*(){
      yield* [...calls,note].map((block,i)=>({type:'block-end',index:indices[i],block}));
    })) {}
  };
  const results=()=>memory.project(request).options.messages.filter(m=>m.role==='tool').map(m=>m.toolCallId);
  await run([2,2,1]);
  events.push({seq:1,type:'assistant/message',data:{message:{role:'assistant',source,content}}});
  for(const [i,c] of calls.entries())events.push({seq:i+2,type:'tool/result',data:{message:{role:'tool',toolCallId:c.id,content:[note]}}});
  assert.deepEqual(results(),[]);
  await run([2,3,1]);
  assert.deepEqual(results(),['A','B']);
  events[0].data.message.content=[note,{...calls[0],arguments:'{}'},calls[1]];
  assert.deepEqual(results(),[]);
  assert.equal(memory.guard({agent,name,callId:'A',arguments:{...audit,action:'read_cards',data:{ids:['A']}}}),'STEP_TOOL_NOT_ISSUED');
});

test('压缩只原位替换本步同一回执，缺失、重复、错位和跨步结果不能混入投影或冒充完成',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dsh-prune-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const receipt=(seq,id,text,target)=>({seq,type:'tool/result',
    ...(target===undefined?{surfaceOp:'append'}:{surfaceOp:{op:'replace',startSeq:target,endSeq:target},sourceEventSeqs:[target]}),
    data:{turn:1,step:1,message:{role:'tool',id:'result-'+id,toolCallId:id,source:{kind:'tool',callId:id},
      isError:id==='B',content:[{type:'text',text}]}}});
  const events=[receipt(0,'A','上一步')],session={id:'worker',header:{},snapshotEvents:()=>events},agent={session};
  const memory=createStepMemory({sessions:{get:()=>session},sessionPersistence:{locate:()=>({path:join(dir,'worker.jsonl')})}});
  memory.activate(agent,{...route,base:'测试',packet:'{}',isolated:true,dependencies:[]});
  const request={sessionId:session.id,tools:[{name}]};
  const calls=['A','B'].map(id=>({type:'tool-call',name,id,arguments:JSON.stringify({...route,action:'read_cards',data:{ids:[id]}})}));
  for await(const _ of memory.stream(request,async function*(){
    for(const [index,block] of calls.entries())yield {type:'block-end',index,block};
  })){}
  const assistant={seq:1,type:'assistant/message',data:{turn:1,step:1,message:{role:'assistant',content:calls}}};
  events.push(assistant,receipt(2,'A','来自旧步',0),receipt(3,'B','无原文',2));
  const misplaced=receipt(4,'A','错轮回执');
  misplaced.data.turn=0;
  events.push(misplaced);
  const projected=()=>memory.project(request).options.messages.slice(2);
  assert.deepEqual(projected(),[]);
  assert.equal(memory.usedTool(agent,route,name),false);
  assert.throws(()=>memory.close(agent,route,{}),/STEP_TOOLS_PENDING/);
  events.pop();
  events.push(receipt(4,'B','真实拒绝'));
  assert.equal(memory.usedTool(agent,route,name),false);
  assert.deepEqual(projected().map(m=>m.role),['assistant','tool']);
  assert.deepEqual(projected()[0].content,[calls[1]]);
  events.push(receipt(5,'A','初始'),receipt(6,'A','重复追加'),receipt(7,'A','摘要',5),receipt(8,'A','短摘要',7));
  const changed=receipt(9,'B','伪装成功',4);
  changed.data.message.isError=false;
  const forged=receipt(10,'A','错误来源',8);
  forged.data.message.source.callId='B';
  events.push(changed,forged,receipt(11,'A','指向另一调用',4),{...assistant,seq:12},receipt(13,'other','孤儿'));
  const badTurn=receipt(14,'A','旧轮',8),badId=receipt(15,'A','冒名',8),badContent=receipt(16,'A','',8);
  badTurn.data.turn=0;
  badId.data.message.id='result-B';
  badContent.data.message.content=[calls[0]];
  events.push(badTurn,badId,badContent,{...receipt(17,'A','来源不符',8),sourceEventSeqs:[0]});
  assert.equal(memory.guard({agent,name,callId:'other',arguments:route}),'STEP_TOOL_NOT_ISSUED');
  const before=JSON.stringify(events);
  const sent=[];
  for await(const _ of memory.stream(request,async function*(options){sent.push(...options.messages.slice(2))})){}
  assert.deepEqual(sent.map(m=>m.role),['assistant','tool','tool']);
  assert.deepEqual(sent[0].content,calls);
  assert.deepEqual(sent.slice(1).map(m=>[m.toolCallId,m.content[0].text,m.isError]),[['A','短摘要',false],['B','真实拒绝',true]]);
  assert.equal(before,JSON.stringify(events));
  assert.equal(memory.usedTool(agent,route,name),true);
});

test('连续增量之间日志被替换，旧会话立即停止且不能覆盖新步骤或签发工具',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dsh-stream-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const session={id:'watch',header:{},snapshotEvents:()=>[]},agent={session};
  const memory=createStepMemory({sessions:{get:()=>session},sessionPersistence:{locate:()=>({path:join(dir,'watch.jsonl')})}});
  memory.enroll(agent);
  memory.activate(agent,{...route,base:'测试',packet:'{}',isolated:true,dependencies:[]});
  const journal=openJournal(dir,session.id),seen=[];
  const run=async()=>{
    for await(const part of memory.stream({sessionId:session.id,tools:[{name}]},async function*(){
      yield {type:'block-start',index:1,blockType:'tool-call'};
      yield {type:'tool-call-delta',index:1,id:'abc',name,argumentsDelta:'{'};
      const state=journal.state();
      state.stepMemory.executionId='replaced';
      journal.save(state);
      yield {type:'tool-call-delta',index:1,id:'abc',name,argumentsDelta:'}'};
    }))seen.push(part.type);
  };
  await assert.rejects(run,/STEP_STALE_RESPONSE/);
  assert.deepEqual(seen,['block-start','tool-call-delta']);
  assert.equal(journal.state().stepMemory.executionId,'replaced');
  assert.deepEqual(journal.state().stepMemory.calls,{});
});

test('仅完整身份、可唯一补齐外层的只读预检可恢复，绝不补签正式提交',async t=>{
  const run=fixture(t);
  const obj={...args,action:'validate_route'};
  const raw=JSON.stringify(obj).slice(0,-1);
  const r=await run(raw);
  assert.equal(r.kind,'tool-calls');
  assert.deepEqual(JSON.parse(r.end.arguments),obj);
  assert.equal(r.guard(obj),undefined);
  assert.equal(r.entry.repair,'missing-root-brace');
  assert.deepEqual(r.usage,{maxTokens:16000,inputTokens:1000,cacheReadTokens:2000,outputTokens:5000,totalTokens:8000});
  const badEnvelope=await run(raw.slice(0,-1));
  assert.equal(badEnvelope.usage.invalidToolArguments,true);
  for(const [input,opts] of [
    [raw.slice(0,-1)], [raw.replace('"checks":[]','"checks":[1],"checks":[]')], [raw,{tokens:16000}],
    [raw,{finish:'aborted'}], [raw.replace('"2.1"','"2.4"')], [raw.replace('validate_route','submit')],
    [raw.replace('"parameters"','"taskId":"other","parameters"')], [raw,{replayState:{blocks:[]}}]
  ]){
    const bad=await run(input,opts);
    assert.deepEqual(bad.output,bad.frames);
    assert.equal(bad.entry,undefined);
  }
});

test('单个完整编排调用多一个右括号，流、工具授权和步骤回放都使用同一份参数',async t=>{
  const run=fixture(t);
  for(const action of ['submit','validate_route']){
    const obj={...args,action},valid=JSON.stringify(obj);
    const r=await run(valid+'}');
    assert.equal(r.kind,'tool-calls');
    assert.equal(r.end.arguments,valid);
    assert.equal(r.drained,true);
    assert.equal(r.entry.repair,'extra-root-brace');
    assert.equal(r.guard(obj),undefined);
    assert.equal(r.guard({...obj,stepId:'3.1'}),'STEP_TOOL_NOT_ISSUED');
    assert.deepEqual(r.replay(),r.end);
    assert.deepEqual(r.output.find(c=>c.type==='usage'),r.frames[3]);
  }
});

test('data 提前关闭外层后仍有身份字段，保留原有预检引用及审核结论',async t=>{
  for(const key of [route,audit]){
    const run=fixture(t,key);
    const obj={action:key===route?'validate_route':'submit',cardId:key.cardId,
      data:key===route?{previewId:'p',...data}:{...data,parameters:{verdict:'return',gaps:['缺少热源']}},
      stepId:key.stepId,taskId:key.taskId,baselineVersion:key.baselineVersion};
    const valid=JSON.stringify(obj),raw=valid.replace(',"stepId":','}, "stepId":');
    const r=await run(raw);
    assert.equal(r.kind,'tool-calls');
    assert.deepEqual(JSON.parse(r.end.arguments),obj);
    assert.equal(r.guard(obj),undefined);
  }
});

test('截断、冲突、跨步、多工具、取消或已达输出预算时不改写终态，不给坏参数执行许可',async t=>{
  const run=fixture(t),valid=JSON.stringify(args),raw=valid+'}';
  for(const [input,opts] of [
    [valid.slice(0,-1)], [valid.slice(0,-12)], [valid+'}}'],[valid+'{}'],[valid+', "stepId":"2.1"}'],
    [valid.replace('"taskId":','"taskId":"other","taskId":')+'}'],
    [valid.replace('"checks":[]','"checks":[1],"checks":[]')+'}'],
    [JSON.stringify({...args,taskId:'other'})+'}'],[JSON.stringify({...args,baselineVersion:'2'})+'}'],
    [JSON.stringify({...args,action:'replan'})+'}'],[JSON.stringify({...args,dataJson:'{}'})+'}'],
    [JSON.stringify({...args,data:{}})+'}'],[raw,{replayState:{blocks:[]}}],
    [raw,{start:[{type:'block-start',index:2,blockType:'text'},{type:'block-end',index:2,block:{type:'text',text:'仍有正文'}}]}],
    [raw,{finish:'aborted'}],[raw,{finish:'error'}],[raw,{tool:'other'}],[raw,{tokens:16000}],[raw,{tokens:0}],
    [raw,{delta:valid.slice(5)}],[raw,{options:{signal:AbortSignal.abort()}}],
    [raw,{extra:[{type:'block-start',index:2,blockType:'tool-call'}]}],
    [raw,{extra:[{type:'block-end',index:2,block:{type:'tool-call',id:'next',name,arguments:'{}'}}]}]
  ]){
    const r=await run(input,opts);
    assert.deepEqual(r.output,r.frames);
    assert.equal(r.guard(args),'STEP_TOOL_NOT_ISSUED');
  }
  const plain=await run(valid,{finish:'tool-calls'});
  assert.deepEqual(plain.output,plain.frames);
  const interrupted=await run(raw,{stopAtBlock:true});
  assert.equal(interrupted.entry,undefined);
  assert.equal(interrupted.guard(args),'STEP_TOOL_NOT_ISSUED');
  const limit=await run(valid);
  assert.equal(limit.kind,'max-tokens');
  const other=await fixture(t,route,false)(raw);
  assert.deepEqual(other.output,other.frames);
});
