import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {assertsAcceptance,excludedEvidence} from './route-consistency.js';

// A replan changes the live version, not the original human-approved baseline.
// Recover only the scope signed in that baseline, never a worker's packet or
// an evidencePolicy which may already describe a later decision.
export function trustedDepthDecision(s){
  const baseline=s?.baseline,decision=baseline?.frozen?.depthDecision;
  const startup=s?.startupApproval,initial=s?.baselineAssessment,proof=initial?.receipt?.result;
  if(decision?.humanConfirmed!==true||decision.verified!==false||!decision.messageId||
    !decision.depth||decision.depth!==baseline.depth||decision.depth!==baseline.frozen.depth||
    !Array.isArray(decision.scope)||!decision.scope.length||!decision.scope.every(x=>typeof x==='string'&&x.trim())||
    !equal(decision,baseline.depthDecision)||!equal(decision,initial?.parameters?.depthDecision)||
    !s.root||startup?.actor!==s.root||!startup.messageId||!startup.question||
    !proof?.path||!proof.sha256||startup.result!==proof.sha256||
    initial.identity?.taskId!==s.taskId||initial.identity?.cardId!=='baseline'||
    !initial.worker||initial.worker!==(startup.originalPlanner??startup.planner))return null;
  try{
    const bytes=readFileSync(proof.path);
    if(createHash('sha256').update(bytes).digest('hex')!==proof.sha256)return null;
    const record=JSON.parse(bytes);
    if(!equal(record.identity,initial.identity)||record.worker!==initial.worker||
       record.parameters?.depth!==decision.depth||!equal(record.parameters,initial.parameters))return null;
  }catch{return null;}
  // Empty is an explicit selection. A legacy short name might be unique only
  // because a replan removed another owner, so never infer it retroactively.
  const excludedChecks=Object.hasOwn(decision,'excludedChecks')?decision.excludedChecks:
    excludedEvidence({cards:s.cards},decision.scope,{qualifiedOnly:true}).excludedChecks;
  if(!Array.isArray(excludedChecks)||!excludedChecks.every(id=>typeof id==='string'))return null;
  return {...decision,excludedChecks};
}

const pending=/待核|待查|待补|待测|待按|待实测|未核|未测|未实测|缺证|未验证|未定前|补齐前|(?:不作|不得|不签发|不予|不构成|不纳入|不能|暂不)[^；;。，,]{0,22}(?:验收|放行|达标)/;
const measured=/(?:已(?:经)?|(?<!未)经)实测|实测(?:数据|结果|值)?(?:为|约为|等于|[=:：])?[+-]?\d|实测(?:数据|报告|结果|记录)?(?:确认|验证|证明|完成|合格|通过|符合|满足|齐全|已取得)/;

export function provisionalComparison(row){
  const proof=typeof row?.evidence==='string'?row.evidence.replace(/\s+/g,''):'';
  return pending.test(proof)&&!measured.test(proof)&&!assertsAcceptance({criterion:proof},{evidence:true});
}

// These are proposals for a NEW human decision, never implied exemptions.
// A comparison, failed calculation or mixed set of findings stays mandatory.
export function pendingReviewChecks(s){
  const issues=s.route?.parameters?.reviewScope?.sourceIssues??[];
  const rows=[];
  for(const {target,checkId,status,fields} of issues){
    if(status!=='unverified'||fields?.length)continue;
    const id=target+'.'+checkId;
    if(rows.some(r=>r.id===id)||issues.some(i=>i.target===target&&i.checkId===checkId&&
      (i.status!=='unverified'||i.fields?.length||i.requiresProof||i.arithmeticCorrection)))continue;
    const check=s.cards.find(c=>c.id===target)?.checks?.find(c=>c.id===checkId);
    if(!check?.comparison&&check?.criterion&&pending.test(check.criterion)&&
      !s.referrals?.some(r=>r.parameters?.assessment?.some(i=>i.target===target&&i.checkId===checkId&&i.status==='failed')))
      rows.push({id,criterion:check.criterion});
  }
  return rows;
}

export function deferredCheckIds(s,card){
  const candidates=(card?.checks??[]).filter(check=>typeof check?.criterion==='string'&&
    pending.test(check.criterion)&&!assertsAcceptance(check));
  if(!candidates.length)return [];
  const decision=trustedDepthDecision(s);
  if(!decision)return [];
  return candidates.filter(check=>decision.excludedChecks.includes(card.id+'.'+check.id)).map(check=>check.id);
}

// Only the status of this single check is deferred. Numeric agreement,
// comparison rules, binding conflicts and actual failures remain independent.
export function deferredCheckState(s,card,check,row){
  if(!row||row.id!==check.id||!deferredCheckIds(s,card).includes(check.id))return 'ordinary';
  if(row.passed===false&&row.status!=='unverified')return 'ordinary';
  const evidence=typeof row.evidence==='string'?row.evidence.replace(/\s+/g,''):'';
  if(!evidence||measured.test(evidence)||assertsAcceptance({criterion:evidence},{evidence:true}))return 'invalid';
  if(row.passed===false&&row.status==='unverified'){
    if(/超限|不合格|不满足|不达标|超(?:出|过)允许|计算错误/.test(evidence))return 'ordinary';
    return 'deferred';
  }
  // Legacy records sometimes marked the *design calculation* complete. Keep
  // the original receipt while requiring explicit limits on its use.
  if(row.passed===true&&!s.baseline.frozen.depthDecision.reviewChecks?.some(c=>c.id===card.id+'.'+check.id)&&pending.test(evidence)&&
    /设计初值|初估|估算|初选|仅作|仅供|按确认范围|按已确认|按批准|核对|登记|记录|算术|数值校核|计算/.test(evidence))return 'deferred';
  return 'invalid';
}
