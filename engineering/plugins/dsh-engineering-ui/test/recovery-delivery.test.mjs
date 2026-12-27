import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildSnapshot} from '../lib/run-log/model.mjs';
import {cardDirOf, createFirstRunController, installCard, CARD_PACKAGE} from '../lib/first-run.mjs';

test('首次安装拒绝残留清单和缺正文的包，完整安装可复用，丢失时恢复引导', async t => {
  const root=mkdtempSync(join(tmpdir(),'card-check-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const ctl=createFirstRunController({profileDir:()=>root,packageRoot:()=>root,
    readBody:async()=>JSON.stringify({action:'complete'}), send:(_,code,body)=>({code,body})});
  const complete=()=>ctl.handle({method:'POST'},{});
  const card=cardDirOf(root), index=join(card,'数据与核对'), bodies=join(card,'逐卡','基础原则');
  mkdirSync(index,{recursive:true});
  writeFileSync(join(card,'package.json'), JSON.stringify({name:CARD_PACKAGE,version:'1.0.0'}));
  assert.equal((await complete()).code,409);
  for(const file of ['全卡.jsonl','关系.jsonl','标准与企标.jsonl','复核线索.json'])
    writeFileSync(join(index,file),'{"id":"R1"}');
  writeFileSync(join(index,'验证报告.json'),'{"Excel回读":{"全卡分类":1}}');
  assert.equal(ctl.status().cardInstalled,false);
  mkdirSync(bodies,{recursive:true});
  const body=join(bodies,'R1.md');
  writeFileSync(body,'');
  assert.equal((await complete()).code,409);
  writeFileSync(body,'示例正文');
  assert.equal((await complete()).body.completed,true);
  assert.equal((await installCard({packageRoot:root})).already,true);
  unlinkSync(body);
  assert.equal(ctl.status().completed,false);
  assert.equal((await complete()).code,409);
});

test('专家卡状态可显示及导出，保留本轮步骤与工具失败原因', () => {
  const tool='engineering_analysis_step', events=[
    {type:'tool/call',seq:1,time:101,data:{callId:'c1',name:tool,arguments:{action:'submit',stepId:'2.1'}}},
    {type:'tool/result',seq:2,time:103,data:{message:{toolCallId:'c1',content:[
      {type:'text',text:JSON.stringify({ok:false,error:'WRONG_DSH_WORKFLOW_TASK'})}]}}}];
  for (const phase of ['solving','dispatch_failed','approved','unknown']) {
    const state={schema:'dsh-expert-cards@1',taskId:'job',root:'r',phase,baselineVersion:4,
      active:{role:'design',worker:'child',identity:{stepId:'2.2'}},cards:[{id:'x'},{id:'y'}],results:{x:{}}};
    const snap=buildSnapshot({rootSessionId:'r',sessions:[{header:{id:'r'},events}],state,includeAll:true});
    const w=snap.workflow;
    assert.deepEqual([w.done,w.total,w.revision,w.phase],[1,2,4,phase]);
    // 批准后，旧 active 仍可追溯，但不再显示正在进行的步骤或等待中的 Worker。
    if (phase === 'approved') {
      assert.equal(w.step,null);
      assert.equal(w.waitingOn,null);
    } else {
      assert.equal(w.step,'2.2');
    }
    const failed=snap.events.find(e=>e.failed);
    assert.equal(failed.errorCode,'WRONG_DSH_WORKFLOW_TASK');
    assert.equal(failed.action,'submit');
  }
});
