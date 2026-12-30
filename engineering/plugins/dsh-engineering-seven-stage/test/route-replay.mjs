// node test/route-replay.mjs <20261228_101629_FC2A6126.expert.json>
// 在能读到专家卡包的隔离副本中运行，改动前的副本加 --before。回放不调用模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {install} from '../lib/index.js';
import {resolveCardPackageDir} from '../lib/card-library/card-package.js';
import {decide} from '../lib/card-library/catalog.js';
import {applyRevision,revisionScope,auditSlice} from '../lib/route-revision.js';

const file=process.argv.find(arg=>arg.endsWith('.expert.json'));
const before=process.argv.includes('--before');
const chars=data=>JSON.stringify(data).length;
const cardIds=route=>route.parameters.selected.map(c=>c.id).sort();

function archive(file,state){
  const records=file.replace(/\.json$/,'-records');
  return state.history.map(({archiveId,identity,receipt})=>{
    assert.match(archiveId,/^[\w-]+$/);
    function read(kind){
      // 不使用回执内指向原宿主的绝对路径。
      const bytes=readFileSync(join(records,archiveId+'.'+kind+'.json'));
      assert.equal(createHash('sha256').update(bytes).digest('hex'),receipt[kind].sha256);
      const row=JSON.parse(bytes);
      assert.deepEqual(row.identity,identity);
      return row;
    }
    return {...read('result'),calculations:read('calculations').calculations};
  }).filter(r=>r.identity.cardId==='route'&&r.parameters.problems);
}

function submission({parameters:p,checks,basis,calculations,unresolved}){
  const problems=p.problems.filter(t=>t.id!=='dsh-cad-handoff').map(({expertCard,source,model,...t})=>{
    const card=p.selected.find(c=>c.id===t.id);
    if(card?.review){
      assert.equal(card.sha256,expertCard.sha256);
      t.cardReview=card.review;
    }
    return t;
  });
  return {parameters:{problems,modelParts:p.model.parts,modelChecks:p.model.checks,
    specialtyReviews:p.specialtyReviews,noMatchReason:p.noMatchReason},checks,basis,calculations,unresolved};
}

// 只在回放中使用的设计初值。检查来源和单位是否能进入流程，不对工程数值或材料性能作认证。
const fixture={
  'V7-J02-R3-01-005':[['travelTarget','mm',150],['cyclePeriod','s',4]],
  'V7-J02-R3-01-008':[['nominalForce','N',20],['movingMass','kg',2],['acceleration','m/s²',3]],
  toolInterface:[['endPayload','kg',2]],
  'D03-012':[['totalAccuracy','mm',0.1],['leverArm','mm',250]],
  'V5-C01-019':[['driveForce','N',20]],
  'V1-A05-005':[['materialStrengthTarget','MPa',200]],
  'D01-01':[['period','s',4],['targetLife','h',1000]],
  'V5-C04-005':[['shaftEnvelope','mm',15]],
  jointShaftBearing:[['radialDemand','N',25]],
  reducerSelection:[['radialDemand','N',25],['stiffnessTarget','N·m/rad',1500],['inputShaftEnvelope','mm',15]],
  'V2-E02-012':[['screwDiameter','mm',8],['threadPitch','mm',1.25],['strengthTarget','MPa',400]],
  'B07-011':[['shapeTolerance','mm',0.01],['positionTolerance','mm',0.02]]
};

test('2.1 隔离回放首批选卡、首次 support 前的派工缺口及退回影响',{
  skip:!file?'传入原案 .expert.json 可回放':!resolveCardPackageDir()?'需本地专家卡包':false
},async t=>{
  const state=JSON.parse(readFileSync(file));
  const routes=archive(file,state),version=r=>Number(r.identity.baselineVersion);
  const route=routes.find(r=>version(r)===6),next=routes.find(r=>version(r)===8);
  const targets=state.referrals.map(r=>r.parameters.target);
  assert.equal(new Set(targets).size,3);
  const changes=routes.filter((r,i)=>!i||!isDeepStrictEqual(cardIds(r),cardIds(routes[i-1])));
  console.log({archivePairs:state.history.length,versions:routes.map(version),cards:routes.map(r=>cardIds(r).length),
    cardSetVersions:changes.map(version)});
  const {schema,analysisKind,routingVersion,libraryVersion,flowVersion,fourRoles,scopeFirst,expandCards,modelScope,baseline,startupApproval}=state;
  const start=performance.now();
  const plan=decide({...baseline.frozen,inputs:baseline.inputs,scopeFirst,expandCards,modelScope});
  const decideMs=performance.now()-start;
  const opt=plan.selectionOptimization,batches=opt.readBatches??[opt.optionalRecommendations];
  assert.deepEqual(plan.selected.map(c=>c.id).sort(),cardIds(routes[0]));
  if(!before)for(const r of state.cardPlan.selectionOptimization.requirements){
    for(const id of r.candidateIds)assert.ok(batches.flat().includes(id),id);
  }
  const actual=cardIds(route).filter(id=>!plan.selected.some(c=>c.id===id));
  const identity={...route.identity,taskId:'replay'},worker='planner',root='root';
  const active={identity,worker,role:'planner',packet:{cardPlan:plan},dependencies:[],searchTerms:route.parameters.searchTerms,
    standardRequests:route.parameters.standardRequests};
  const stateDir=mkdtempSync(join(tmpdir(),'dsh-replay-')),workflowFile=join(stateDir,'workflow.json');
  const path=join(stateDir,'replay.expert.json'),agent={session:{id:worker,header:{parentSession:root}}};
  writeFileSync(workflowFile,JSON.stringify({task_id:identity.taskId,seven_stage_root_session_id:root,analysis_engine:'seven_v03'}));
  let tool;
  const dispose=install({agents:new Map([[worker,agent]]),on(){},tools:{register:t=>{tool=t;}},
    subagents:{prompt:assert.fail,startActivation:assert.fail}},{stateDir,workflowFile},x=>x);
  t.after(()=>{dispose();rmSync(stateDir,{recursive:true,force:true});});
  writeFileSync(path,JSON.stringify({schema,analysisKind,routingVersion,libraryVersion,flowVersion,fourRoles,scopeFirst,expandCards,modelScope,
    baseline,startupApproval,taskId:identity.taskId,root,active,cardPlan:plan,baselineVersion:identity.baselineVersion,
    cards:[],results:{},workers:{planner:worker},phase:'solving',rounds:{identity,role:'planner',used:0,limit:3}}));
  const call=async(action,data)=>JSON.parse((await tool.execute({...identity,action,data},{agent})).text);
  let pending=batches.map((_,i)=>i),readChars=0,readCalls=0;
  const readStart=performance.now();
  while(pending.length){
    const batch=await call('prepare',before?{ids:batches[0]}:{batchIds:pending});
    assert.ok(batch.ok&&!batch.errors,JSON.stringify(batch.errors??batch.error));
    readCalls++;
    readChars+=chars(batch);
    pending=batch.remainingBatchIds??[];
    assert.ok(readCalls<=batches.length);
  }
  const receipts=()=>JSON.parse(readFileSync(path)).active.cardReads;
  const reads=receipts(),missing=actual.filter(id=>!reads[id]);
  console.log({required:plan.selected.length,firstCandidates:batches.flat().length,batches:batches.length,
    firstCalls:readCalls,firstReadChars:readChars,adoptedLater:actual.length-missing.length,missing});
  // 只有历史版本确定要用的缺项才补读。该步骤不能推断真实模型需要几轮判断。
  for(let i=0;i<missing.length;i+=4){
    const batch=await call('read_cards',{ids:missing.slice(i,i+4)});
    assert.ok(batch.ok,batch.error);
    readChars+=chars(batch);
    readCalls++;
  }
  console.log({readCalls,readChars,decideMs,readMs:performance.now()-readStart});
  const allReads=receipts();
  for(const c of route.parameters.selected.filter(c=>c.review))assert.equal(allReads[c.id],c.sha256);

  const full=submission(route),snapshot=readFileSync(path,'utf8');
  async function preview(data){
    const start=performance.now();
    const reply=await call('validate_route',data);
    const ms=performance.now()-start;
    assert.equal(readFileSync(path,'utf8'),snapshot);
    assert.equal(reply.readOnly,true,reply.error);
    console.log({requestChars:chars(data),replyChars:chars(reply),ms,valid:reply.valid,
      errors:reply.errors.map(e=>e.error)});
    return reply;
  }
  const first=await preview(full);
  assert.equal(first.valid,before);
  let final=full;
  if(!before){
    for(const id of targets)assert.ok(first.errors.some(e=>e.problemId===id&&e.error.startsWith('PROJECT_MATH_INPUTS_REQUIRED')),id);
    const problems=Object.entries(fixture).map(([id,items])=>({id,
      inputs:items.map(([key,unit,value])=>({key,unit,value,question:'合成测试设计初值，仅供回放'}))}));
    const corrected=await preview({previewId:first.previewId,parameters:{problems}});
    assert.ok(corrected.valid&&corrected.previewId);
    final={previewId:corrected.previewId};
    for(const t of problems)full.parameters.problems.find(r=>r.id===t.id).inputs=t.inputs;
    console.log({equivalentFullChars:chars(full)});
  }
  const submitStart=performance.now(),result=await call('submit',final);
  const submitMs=performance.now()-submitStart;
  assert.equal(result.phase,'closing',JSON.stringify(result).slice(0,500));
  const saved=JSON.parse(readFileSync(path));
  const [issued]=archive(path,saved);
  assert.deepEqual(cardIds(issued),cardIds(route));
  assert.equal(saved.history.length,1);
  for(const row of full.parameters.problems){
    const task=issued.parameters.problems.find(r=>r.id===row.id);
    assert.deepEqual(task.inputs.map(({key,unit,value,question})=>({key,unit,value,question})),row.inputs);
  }
  console.log({submitChars:chars(final),submitReplyChars:chars(result),submitMs,routeMetrics:saved.routeMetrics});
  if(!before){
    const {previewMs,...counts}=saved.routeMetrics;
    assert.ok(Number.isSafeInteger(previewMs)&&previewMs>=0);
    assert.deepEqual(counts,{selectionRounds:1,readCalls,previews:2,previewFailures:1,submits:1,rejected:0});
  }

  const cards=route.parameters.problems,after=next.parameters.problems;
  const delta=revisionScope(cards,after,targets);
  assert.deepEqual(new Set(delta.affected),new Set(next.parameters.reviewScope.affected));
  const trial={cards,results:structuredClone(state.results)};
  applyRevision(trial,after,delta);
  assert.deepEqual(trial.results,state.results);
  console.log({changed:delta.changed.length,affected:delta.affected.length,total:after.length,retained:Object.keys(trial.results).length,
    auditFullChars:chars(auditSlice({...next.parameters,reviewScope:null})),auditDeltaChars:chars(auditSlice(next.parameters))});
});
