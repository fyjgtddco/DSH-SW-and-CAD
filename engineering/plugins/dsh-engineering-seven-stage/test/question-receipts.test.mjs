import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {install} from '../lib/index.js';

test('重启后核对本任务回执，题尾注解可用，题意、选项和真人选择不可替换',async t=>{
  const stateDir=mkdtempSync(join(tmpdir(),'dsh-receipt-')),taskId='new';
  const workflowFile=join(stateDir,'workflow.json'),file=join(stateDir,taskId+'.expert.json');
  writeFileSync(workflowFile,JSON.stringify({task_id:taskId,analysis_engine:'seven_v03',seven_stage_root_session_id:'root'}));
  const item={key:'startup',id:'expert_confirm',question:'是否按这份需求基线开工？',options:[{label:'批准'},{label:'退回'}]};
  const saved=JSON.stringify({schema:'dsh-expert-cards@1',taskId,root:'root',analysisKind:'project',
    routingVersion:2,flowVersion:3,baselineVersion:'1',cards:[],workers:{},results:{},phase:'startup_review',
    baseline:{inputs:{purpose:{value:'新整机',source:{messageId:'accepted'}}}},receiptAfter:'raw',
    question:{kind:'startup',items:[item]}});
  writeFileSync(file,saved);
  const messages=[],agent={session:{id:'root',deriveMessages:()=>messages}};
  function ask(id,q=item,taskId){
    const callId='ask-'+id;
    messages.push({role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:callId,arguments:{questions:[q]}}]},
      {role:'tool',id,taskId,toolCallId:callId,source:{kind:'tool',callId},
        content:[{type:'text',text:JSON.stringify({answers:[{id:q.id,selected:['退回']}]})}]});
  }
  ask('before-reset');
  messages.push({id:'raw',role:'user',source:{kind:'user'},content:[{type:'text',text:'机械臂'}]});
  ask('accepted',{...item,id:'expert_purpose'});
  ask('unrelated',{...item,id:'fix_route'});
  ask('other-task',item,'old');
  ask('lost');
  messages.pop();
  let tool;
  const dispose=install({agents:new Map([['root',agent]]),on(){},tools:{register:x=>{tool=x;}},
    subagents:{async startActivation(){},async prompt(){}}},{stateDir,workflowFile},x=>x);
  t.after(()=>{dispose();rmSync(stateDir,{recursive:true,force:true});});
  const call=async(action,data={})=>JSON.parse((await tool.execute({action,taskId,data},{agent})).text);
  const status=await call('status');
  assert.equal(status.question.receiptMissing,true);
  assert.match(status.question.hint,/重问/);
  assert.deepEqual((await call('messages')).messages.map(x=>x.id),['raw','accepted']);
  const missing=await call('capture');
  assert.equal(missing.error,'EXPERT_HOST_ANSWER_REQUIRED');
  assert.match(missing.hint,/startup/);
  assert.doesNotMatch(missing.hint,/before-reset|other-task|unrelated/);
  ask('wrong-question',{...item,question:'是否拒绝这份需求基线？'});
  assert.equal((await call('status')).question.receiptInvalid,true);
  const wrong=await call('capture',{answers:[{id:item.id,selected:['批准']}]});
  assert.equal(wrong.error,'EXPERT_ANSWER_INCOMPLETE');
  assert.equal(wrong.errors[0].field,'question');
  assert.equal(wrong.errors[0].expected,item.question);
  ask('wrong-label',{...item,options:[...item.options].reverse()});
  assert.equal((await call('capture')).errors[0].field,'options.label');
  ask('earlier');
  ask('interrupted');
  messages.pop();
  assert.equal((await call('status')).question.receiptMissing,true);
  assert.equal((await call('capture')).error,'EXPERT_HOST_ANSWER_REQUIRED');
  ask('valid',{...item,question:item.question+'（注：基线范围有偏差，建议退回）'});
  assert.equal((await call('status')).question.receiptId,'valid');
  assert.equal((await call('capture',{messageId:'other-task'})).error,'EXPERT_HOST_ANSWER_REQUIRED');
  const list=await call('messages');
  assert.equal(list.taskId,taskId);
  assert.deepEqual(list.messages.map(x=>x.id),['raw','accepted','valid']);
  assert.equal(list.messages.at(-1).taskId,taskId);
  assert.equal(readFileSync(file,'utf8'),saved);
  const done=await call('capture',{answers:[{id:item.id,selected:['批准']}]});
  assert.equal(done.question.kind,'startup_correction');
  assert.match(done.captureWarning,/真人/);
});
