import {isDeepStrictEqual as same} from 'node:util';

const fields=['problems','modelParts','modelChecks','choice','specialtyReviews','cardDecisions','noMatchReason'];
function reject(code,hint) {
  throw Object.assign(Error(code),{hint});
}

// Some hosts flatten route fields while converting the model's arguments.
// Normalize before merging a draft. Never let the old value win silently.
export function routePayload(data) {
  if(!data || typeof data!=='object' || Array.isArray(data))reject('ROUTE_PATCH_INVALID','编排须为对象。');
  const row={...data};
  const p=row.parameters;
  if(p!==undefined && (!p||typeof p!=='object'||Array.isArray(p)))reject('ROUTE_PATCH_INVALID','parameters 必须是对象。');
  const parameters={...p};
  if(Object.hasOwn(parameters,'draftId')){
    if(Object.hasOwn(row,'draftId'))reject('ROUTE_PATCH_INVALID','draftId 只能提供一次。');
    row.draftId=parameters.draftId;delete parameters.draftId;
  }
  for(const key of fields)if(Object.hasOwn(row,key)){
    if(Object.hasOwn(parameters,key))reject('ROUTE_PATCH_INVALID',key+' 重复，请只提交 parameters.'+key+'。');
    parameters[key]=row[key];delete row[key];
  }
  if(Object.hasOwn(row,'draftId')&&!fields.some(k=>Object.hasOwn(parameters,k))&&
    (Object.keys(parameters).some(k=>k!=='revisionNote')||
     Object.keys(row).some(k=>!['draftId','basis','checks','calculations','unresolved','parameters','revisionNote','evidenceStatus'].includes(k))))
    reject('ROUTE_PATCH_INVALID','未识别的草稿字段。请在 parameters.problems 提交改动。');
  if(p!==undefined||Object.keys(parameters).length)row.parameters=parameters;
  return row;
}

export function downstream(cards,ids) {
  const affected=new Set(ids);
  const consumers=new Map();
  for(const card of cards)for(const d of card.dependencies??[]){
    if(!consumers.has(d.cardId))consumers.set(d.cardId,[]);
    consumers.get(d.cardId).push(card.id);
  }
  for(const id of affected)for(const child of consumers.get(id)??[])affected.add(child);
  return affected;
}

// Only the archived repair scope and Design findings can widen a support
// request. Never infer permission from a planner's proposed dependencies.
export function reviewedRepairIds(cards,request,results) {
  if(!request?.target||!request.designFeedback?.gaps?.length)return [];
  const cited=new Set(request.designFeedback.gaps.join(' ').split(/[^A-Za-z0-9_-]+/));
  for(const id of request.priorRepairIds??[])cited.add(id);
  return cards.filter(c=>c.id!=='dsh-cad-handoff'&&cited.has(c.id)&&!results[c.id]).map(c=>c.id);
}

// Only new provider chains directly connected to a legitimate repair count.
export function repairProviders(before,after,targets,named=[]) {
  const old=new Set(before.map(c=>c.id)),next=new Map(after.map(c=>[c.id,c]));
  const allowed=downstream(before,targets);
  for(const id of named)allowed.add(id);
  const providers=new Set();
  for(const id of allowed)if(id!=='dsh-cad-handoff')
    for(const d of next.get(id)?.dependencies??[])if(!old.has(d.cardId)&&next.has(d.cardId)){
      providers.add(d.cardId);allowed.add(d.cardId);
    }
  return providers;
}

// Compare the actual task definition, including the method, evidence revision
// and acceptance checks. List order outside the task does not affect the result.
export function revisionScope(before,after,targets,named=[]) {
  // Persisted records omit optional undefined properties.
  after=JSON.parse(JSON.stringify(after));
  const old=new Map(before.map(c=>[c.id,c])),next=new Map(after.map(c=>[c.id,c]));
  const changed=after.filter(c=>!same(old.get(c.id),c)).map(c=>c.id);
  const removed=before.filter(c=>!next.has(c.id)).map(c=>c.id);
  const affected=downstream(after,changed);
  if(targets?.length){
    const allowed=downstream(before,targets);
    // A new dependency alone cannot turn an existing unrelated task into
    // an editable one. Only the old branch and named findings may do so.
    for(const id of downstream(after,targets))if(!old.has(id))allowed.add(id);
    for(const id of named)allowed.add(id);
    for(const id of repairProviders(before,after,targets,named))allowed.add(id);
    const outside=changed.filter(id=>!allowed.has(id));
    for(const id of removed)if(!allowed.has(id)||targets.includes(id)||named.includes(id))outside.push(id);
    if(outside.length)reject('ROUTE_REPAIR_SCOPE',
      '本次只修正 '+targets.join('、')+' 及受影响下游'+(named.length?'，另可修正审核涉及的 '+named.join('、'):'')+
      '。新增前置需接入上述题目。请从增量补丁中移除越界改动，已有题保留原定义，不要删题：'+outside.join('、'));
  }
  return {changed,removed,affected:[...affected]};
}

// Invalidation follows the entire downstream graph. Review needs the changed
// contracts and their immediate interfaces, not a copy of the whole graph.
export function auditSlice({reviewScope:scope,problems,model,selected,lookupChecks}) {
  const full={problems,model,selected,lookupChecks};
  if(scope?.mode!=='delta'||scope.targets?.includes('dsh-cad-handoff'))return full;
  const core=new Set([...(scope.targets??[]),...(scope.changed??scope.affected??[])]);
  const cited=new Set((scope.priorGaps??[]).join(' ').split(/[^A-Za-z0-9_-]+/));
  for(const c of problems)if(cited.has(c.id))core.add(c.id);
  core.delete('dsh-cad-handoff');
  if(!core.size)return full;
  const rows=problems.filter(c=>c.id!=='dsh-cad-handoff');
  const review=rows.filter(c=>core.has(c.id)||c.dependencies.some(d=>core.has(d.cardId)));
  if(!review.length)return full;
  const ids=new Set(review.map(c=>c.id));
  const providers=new Set(review.flatMap(c=>c.dependencies.map(d=>d.cardId)));
  const interfaces=rows.filter(c=>!ids.has(c.id)).map(c=>providers.has(c.id)
    ? {id:c.id,problem:c.problem.slice(0,80),outputs:c.outputs.map(o=>o.key+':'+o.unit)}:{id:c.id});
  if(model&&!scope.modelChanged){
    const refers=ref=>ids.has(String(ref).split('.')[0]);
    const checks=model.checks?.filter(c=>refers(c.basis));
    const parts=model.parts?.filter(p=>checks?.some(c=>c.part===p.id)||Object.values(p.dimensions??{}).some(refers));
    model={...model,parts,checks};
  }
  const cards=selected?.filter(c=>ids.has(c.id)||providers.has(c.id)).map(c=>{
    if(!core.has(c.id))return {id:c.id,title:c.title,layer:c.layer,sha256:c.sha256,interfaceOnly:true};
    if(!c.review)return c;
    const {why,exclusionCheck,...proof}=c; // Already in review.
    return proof;
  });
  const tasks=review.map(c=>core.has(c.id)?c:{
    id:c.id,role:c.role,problem:c.problem,interfaceOnly:true,checks:c.checks,
    dependencies:c.dependencies.filter(d=>core.has(d.cardId)),outputs:c.outputs
  });
  return {problems:tasks,interfaces,model,selected:cards,
    lookupChecks:lookupChecks?.filter(c=>ids.has(c.cardId))};
}

export function applyRevision(s,plan,revision) {
  const affected=new Set(revision.affected);
  const keep=plan.filter(c=>!affected.has(c.id));
  const retain=(rows,valid)=>Object.fromEntries(keep.filter(c=>Object.hasOwn(rows,c.id)&&valid(rows[c.id],c)).map(c=>[c.id,rows[c.id]]));
  s.results=retain(s.results,()=>true);
  if(s.mathResults)s.mathResults=retain(s.mathResults,(row,card)=>{
    const values=row?.parameters?.values;
    const fields=card.outputs.filter(f=>!['text','yes-no'].includes(f.unit));
    return card.role==='design'&&row?.identity?.taskId===s.taskId&&row.identity.cardId==='dsh-math'&&
      row.parameters?.target===card.id&&fields.length>0&&fields.length===Object.keys(values??{}).length&&
      fields.every(f=>values?.[f.key]?.unit===f.unit&&Number.isFinite(values[f.key].value));
  });
  if(s.coding)s.coding=s.coding.filter(r=>r.parameters.sources.every(id=>s.results[id]));
  if(s.cards.length){
    s.retainedCompleted=Object.keys(s.results);
    s.lastRevision={...revision,baselineVersion:s.baselineVersion,retainedMath:Object.keys(s.mathResults??{})};
  }
  s.cards=plan;
}
