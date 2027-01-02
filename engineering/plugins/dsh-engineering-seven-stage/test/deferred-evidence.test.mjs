import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {trustedDepthDecision,deferredCheckIds,deferredCheckState,pendingReviewChecks} from '../lib/deferred-evidence.js';
import {routeConsistencyGaps} from '../lib/route-consistency.js';

function approved(t,scope={}){
  const dir=mkdtempSync(join(tmpdir(),'dsh-depth-'));
  const path=join(dir,'baseline.result.json');
  t.after(()=>{unlinkSync(path);rmdirSync(dir);});
  const depth='仅作几何布置和气动初估';
  const depthDecision={humanConfirmed:true,verified:false,messageId:'approved-depth',depth,
    scope:['【验收缺证】fan-A.c-sound-1/c-sound-2：缺声学测试报告','【验收缺证】temperature：缺热试验'],...scope};
  const initial={identity:{taskId:'fixture',cardId:'baseline',baselineVersion:'2'},worker:'old',
    parameters:{depth,depthDecision}};
  const bytes=JSON.stringify(initial);
  writeFileSync(path,bytes);
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const checks=[{id:'c-sound-1',criterion:'额定转速下噪声待实测，暂不作性能验收'},
    {id:'c-sound-2',criterion:'独立核对机座装配方向'},
    {id:'temperature',criterion:'温升待实测，暂不验收'}];
  return {root:'root',taskId:'fixture',baselineVersion:'9',cards:[{id:'fan-A',checks},{id:'fan-B',checks:checks.slice(0,1)}],
    startupApproval:{actor:'root',question:'startup',messageId:'yes',planner:'new',originalPlanner:'old',result:sha256},
    baseline:{depth,depthDecision:structuredClone(depthDecision),frozen:structuredClone(initial.parameters)},
    baselineAssessment:{...initial,receipt:{result:{path,sha256}}}};
}

test('原签发跨重排及总控接替仍有效，旧审批只恢复有题号的检查，独立校核照常执行',t=>{
  const s=approved(t);
  assert.deepEqual(trustedDepthDecision(s).excludedChecks,['fan-A.c-sound-1','fan-A.c-sound-2']);
  assert.deepEqual(deferredCheckIds(s,s.cards[0]),['c-sound-1']);
  assert.deepEqual(deferredCheckIds(s,s.cards[1]),[]);
  assert.equal(s.baseline.depthDecision.excludedChecks,undefined);
  const empty=approved(t,{excludedChecks:[]});
  assert.deepEqual(deferredCheckIds(empty,empty.cards[0]),[]);
  const current=approved(t,{excludedChecks:['fan-A.temperature']});
  assert.deepEqual(deferredCheckIds(current,current.cards[0]),['temperature']);
});

test('补充确认只提议独立的外证，保留失败、比较和设计校核',t=>{
  const id='fan-A.c-sound-1',ref={target:'fan-A',checkId:'c-sound-1',status:'unverified',fields:[]};
  const s=approved(t,{excludedChecks:[id],reviewChecks:[{id,criterion:'原设计噪声与外证待核'}]});
  const card=s.cards[0],check=card.checks[0];
  s.route={parameters:{reviewScope:{sourceIssues:[ref,{...ref,checkId:'temperature',fields:['temperature']}]}}};
  assert.deepEqual(pendingReviewChecks(s).map(c=>c.id),[id]);
  const state=row=>deferredCheckState(s,card,check,{id:check.id,evidence:'仅按设计初值核对，试验待核',...row});
  assert.equal(state({passed:true}),'invalid');
  assert.equal(state({passed:false,status:'unverified'}),'deferred');
  assert.deepEqual(routeConsistencyGaps(s.cards,null,s.baseline.depthDecision),[]);
  card.checks=[check];
  assert.match(routeConsistencyGaps(s.cards,null,s.baseline.depthDecision)[0].hint,/独立设计校核/);
  check.comparison={actual:'noise',operator:'<=',limit:50};
  assert.deepEqual(pendingReviewChecks(s),[]);
  delete check.comparison;
  s.referrals=[{parameters:{assessment:[{...ref,status:'failed'}]}}];
  assert.deepEqual(pendingReviewChecks(s),[]);
});

test('不采信自报降深、已改审批、跨任务凭证、变造的原始文件',t=>{
  const s=approved(t);
  for(const change of [
    x=>delete x.startupApproval,x=>x.startupApproval.actor='another',x=>x.taskId='another',
    x=>x.baseline.depthDecision.messageId='',x=>x.baseline.frozen.depthDecision.humanConfirmed=false,
    x=>x.baselineAssessment.parameters.depthDecision.excludedChecks=['fan-A.temperature'],
    x=>x.startupApproval.result='wrong',x=>x.baseline.depth='full'
  ]){
    const clone=structuredClone(s);change(clone);
    assert.equal(trustedDepthDecision(clone),null);
  }
  writeFileSync(s.baselineAssessment.receipt.result.path,'{}');
  assert.equal(trustedDepthDecision(s),null);
});

test('待核只解除原检查的验收要求，保留计算失败并拦截伪造实测或放行',t=>{
  const s=approved(t),card=s.cards[0],check=card.checks[0];
  const state=(evidence,flags={passed:true})=>deferredCheckState(s,card,check,{id:check.id,evidence,...flags});
  const deferred={passed:false,status:'unverified'};
  assert.equal(state('额定转速下声压级未实测，报告待核',deferred),'deferred');
  assert.equal(state('设计初值与估算一致，实测噪声数据缺失，不作性能放行。'),'deferred');
  assert.equal(state('压头计算完成，测点待核，不构成性能验收。'),'deferred');
  assert.equal(state('温升超限',{passed:false,status:'failed'}),'ordinary');
  assert.equal(state('温升计算超限，试验报告待核',deferred),'ordinary');
  for(const claim of ['待核但已达标','报告缺失，验收通过','已实测噪声，暂不作验收','实测值为45dB，不作放行']){
    assert.equal(state(claim,deferred),'invalid',claim);
    assert.equal(state(claim),'invalid',claim);
  }
  assert.equal(state('按设计初值完成计算'),'invalid');
  check.comparison={actual:'noise',operator:'<=',limit:50};
  assert.equal(state('声学测量待核',deferred),'ordinary');
});
