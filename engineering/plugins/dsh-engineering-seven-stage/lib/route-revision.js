import {isDeepStrictEqual as same} from 'node:util';
import {compileDrafts,readyParts} from './cad-contract.js';
import {sameFailureInputs,comparisonContract} from './calculation-evidence.js';

const fields=['problems','requirements','modelParts','modelChecks','replaceModelChecks','choice','specialtyReviews','candidateReviews','cardDecisions','noMatchReason'];
function reject(code,hint) {
  throw Object.assign(Error(code),{hint});
}

// Show the planner exactly which input fields changed. Sign-off still uses revisionScope on the full plan.
export function routeChanges(previous,next){
  if(!Array.isArray(previous?.problems)||!Array.isArray(next?.problems))return;
  const rows=new Map(previous.problems.map(r=>[r.id,r])),problems=[];
  for(const row of next.problems){
    const before=rows.get(row.id);
    if(!before)problems.push({id:row.id,added:true});
    else{
      const keys=[...new Set([...Object.keys(row),...Object.keys(before)])].filter(k=>!same(row[k],before[k]));
      if(keys.length)problems.push({id:row.id,fields:keys});
    }
    rows.delete(row.id);
  }
  return {problems,omitted:[...rows.keys()],fields:fields.filter(k=>k!=='problems'&&!same(previous[k],next[k]))};
}

// Some hosts flatten route fields while converting the model's arguments.
// Normalize before merging a draft. Never let the old value win silently.
export function routePayload(data) {
  if(!data || typeof data!=='object' || Array.isArray(data))reject('ROUTE_PATCH_INVALID','编排须为对象。');
  const row={...data};
  const p=row.parameters;
  if(p!==undefined && (!p||typeof p!=='object'||Array.isArray(p)))reject('ROUTE_PATCH_INVALID','parameters 必须是对象。');
  const parameters={...p};
  if(Object.keys(parameters).some(key=>key.includes('.')))
    reject('ROUTE_PATCH_INVALID','parameters 对象内请用裸字段名，如 modelParts，不要再加 parameters. 前缀。');
  for(const path of Object.keys(row))if(path.startsWith('parameters.')){
    const key=path.slice('parameters.'.length);
    if(!fields.includes(key))reject('ROUTE_PATCH_INVALID','无法识别 '+path+'。请用 parameters 下的已声明字段。');
    if(Object.hasOwn(row,key))reject('ROUTE_PATCH_INVALID',key+' 重复，请只提交一次。');
    row[key]=row[path];
    delete row[path];
  }
  // Some tool arguments close the parameters object after the evidence block.
  // Move only explicitly supplied fields, never synthesize or choose between two versions.
  for(const key of ['calculations','basis','checks','unresolved'])if(Object.hasOwn(parameters,key)){
    if(Object.hasOwn(row,key))reject('ROUTE_PATCH_INVALID',key+' 重复。证据只填一次，与 parameters 同级。');
    row[key]=parameters[key];
    delete parameters[key];
  }
  if(row.requirementIds!==undefined||parameters.requirementIds!==undefined||row.matchedIds!==undefined||parameters.matchedIds!==undefined)
    reject('ROUTE_PATCH_INVALID','requirementIds 归属具体题，matchedIds 归属具体需求。请用 parameters.problems 或 parameters.requirements。');
  for(const key of ['draftId','previewId'])if(Object.hasOwn(parameters,key)){
    if(Object.hasOwn(row,key))reject('ROUTE_PATCH_INVALID',key+' 只能提供一次。');
    row[key]=parameters[key];delete parameters[key];
  }
  if(Object.hasOwn(row,'draftId')&&Object.hasOwn(row,'previewId'))
    reject('ROUTE_PATCH_INVALID','previewId 与 draftId 二选一。只传最新 previewId 即可，系统按本次预检内容重新核验并归档；不要再带 draftId。');
  for(const key of fields)if(Object.hasOwn(row,key)){
    if(Object.hasOwn(parameters,key))reject('ROUTE_PATCH_INVALID',key+' 重复，请只提交 parameters.'+key+'。');
    parameters[key]=row[key];delete row[key];
  }
  if(parameters.cardDecisions?.requirements!==undefined){
    if(parameters.requirements!==undefined)reject('ROUTE_PATCH_INVALID','requirements 重复。');
    const {requirements,...rest}=parameters.cardDecisions;
    parameters.requirements=requirements;
    parameters.cardDecisions=rest;
  }
  if(Object.hasOwn(parameters,'replaceModelChecks')&&
     (parameters.replaceModelChecks!==true||!Array.isArray(parameters.modelChecks)))
    reject('ROUTE_PATCH_INVALID','整表替换须同时提供 replaceModelChecks:true 和完整 modelChecks 数组。');
  if((Object.hasOwn(row,'draftId')||Object.hasOwn(row,'previewId'))&&!fields.some(k=>Object.hasOwn(parameters,k))&&
    (Object.keys(parameters).some(k=>k!=='revisionNote')||
     Object.keys(row).some(k=>!['draftId','previewId','basis','checks','calculations','unresolved','parameters','revisionNote','evidenceStatus'].includes(k))))
    reject('ROUTE_PATCH_INVALID','未识别的草稿字段。请在 parameters.problems 提交改动。');
  if(p!==undefined||Object.keys(parameters).length)row.parameters=parameters;
  return row;
}

// Canonical storage is on problems. A matrix patch replaces only the named
// requirement rows. Never let an old preview's matrix override a newer edit.
export function applyRequirementPatch(parameters,patchRows,selection,previewErrors){
  const matrix=parameters.requirements;
  if(selection?.requirements?.length===0&&Array.isArray(parameters.problems)){
    const mapped=p=>p?.requirementIds!==undefined&&(!Array.isArray(p.requirementIds)||p.requirementIds.length);
    if(Array.isArray(matrix)&&!matrix.length&&!patchRows?.some(mapped)){
      // 仅在没有可关联需求时允许显式清除旧稿的无效引用。
      parameters.problems=parameters.problems.map(({requirementIds,...row})=>row);
      delete parameters.requirements;
      return;
    }
    if(matrix!==undefined||parameters.problems.some(mapped)){
      const hint='当前没有可关联的需求编号，消息 ID 不能作需求编号。保留全部题和验收条件，用 parameters.requirements:[] 清除误引。';
      if(!previewErrors)reject('ROUTE_PATCH_INVALID',hint);
      previewErrors.push({error:'ROUTE_PATCH_INVALID',missingPath:'parameters.requirements',hint});
    }
    return;
  }
  if(matrix===undefined)return;
  const fail=reason=>reject('ROUTE_PATCH_INVALID',reason+'。用 requirements:[{id,matchedIds:[题号]}] 或题内 requirementIds:[需求id]，按当前题和基线需求修订。');
  if(!Array.isArray(parameters.problems)||parameters.problems.some(p=>!p?.id)||!matrix||typeof matrix!=='object')
    fail('缺少题目或需求映射格式错误');
  const rows=Array.isArray(matrix)?matrix:Object.entries(matrix).map(([id,r])=>{
    if(!r||typeof r!=='object'||r.id!==undefined&&r.id!==id)fail('需求 id 冲突 '+id);
    return {...r,id};
  });
  const known=new Map(selection?.requirements?.map(r=>[r.id,r]));
  const ids=new Set(parameters.problems.map(p=>p?.id)),seen=new Set();
  const provided=new Map((patchRows??[]).filter(p=>p?.requirementIds!==undefined).map(p=>[p.id,p.requirementIds]));
  if(!rows.length)fail('需指定要更新的需求');
  for(const r of rows){
    const def=known.get(r?.id);
    if(!def||seen.has(r.id))fail('未知或重复需求 '+r?.id);
    seen.add(r.id);
    if(['source','goal','evidence'].some(k=>r[k]!==undefined&&r[k]!==def[k]))fail('不得改写基线需求 '+r.id);
    if(!Array.isArray(r.matchedIds)||new Set(r.matchedIds).size!==r.matchedIds.length)fail('未给出唯一题号列表 '+r.id);
    for(const id of r.matchedIds)if(!ids.has(id)||id==='dsh-cad-handoff')fail('未声明或已失效的题 '+id);
    parameters.problems=parameters.problems.map(p=>{
      const add=r.matchedIds.includes(p.id),given=provided.get(p.id),prior=p.requirementIds??[];
      if(!Array.isArray(prior)||given!==undefined&&(!Array.isArray(given)||given.includes(r.id)!==add))
        fail(p.id+' 的 requirementIds 与需求 '+r.id+' 映射冲突');
      if(add===prior.includes(r.id))return p;
      return {...p,requirementIds:add?[...prior,r.id]:prior.filter(id=>id!==r.id)};
    });
  }
  delete parameters.requirements;
}

// Resolve against one snapshot so two edits cannot silently overwrite the same row.
export function patchModelChecks(previous,patch){
  if(!Array.isArray(patch))reject('ROUTE_PATCH_INVALID','modelChecks 须为数组。');
  const merged=previous.slice(),changed=new Set();
  const named=s=>typeof s==='string'&&s.trim();
  for(const [i,row] of patch.entries()){
    const error=why=>reject('ROUTE_PATCH_INVALID','modelChecks['+i+'] '+why+'。用 read({modelChecks:true}) 取原表，整表替换须明确 replaceModelChecks:true。');
    if(!row||typeof row!=='object'||Array.isArray(row)||'delete' in row||('scopeKey' in row&&!named(row.scopeKey)))
      error('须按唯一 scopeKey 或 part+basis 定位，局部修改不支持删除');
    const pair=named(row.part)&&named(row.basis);
    let matches=previous.filter(c=>c&&(row.scopeKey?c.scopeKey===row.scopeKey:
      pair&&c.part===row.part&&c.basis===row.basis));
    // Assigning a scope to a legacy check must not append a contradictory copy.
    if(!matches.length&&row.scopeKey&&pair)
      matches=previous.filter(c=>c&&!c.scopeKey&&c.part===row.part&&c.basis===row.basis);
    const refined=matches.length>1?matches.filter(c=>pair&&c.part===row.part&&c.basis===row.basis):matches;
    if(matches.length&&refined.length!==1)error('有多条对应判据，须同时提供原 part 和 basis 以唯一定位');
    if(!refined.length){
      if(!pair||!named(row.criterion))error('未找到对应判据，新增须提交 part、basis、criterion');
      if(merged.slice(previous.length).some(c=>c.scopeKey===row.scopeKey&&c.part===row.part&&c.basis===row.basis))
        error('新增重复');
      merged.push(row);
    }else{
      const index=previous.indexOf(refined[0]);
      if(changed.has(index))error('重复修改同一判据，请合并改动');
      changed.add(index);
      merged[index]={...previous[index],...row};
    }
  }
  return merged;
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
  const gaps=request.designFeedback.gaps.join(' ');
  const cited=new Set(gaps.split(/[^A-Za-z0-9_-]+/));
  for(const id of request.priorRepairIds??[])cited.add(id);
  // Signed rows stay locked unless an independent return names the actual
  // signed field on an existing path into a failed check. Never follow a
  // proposed edge or the aggregate handoff back into unrelated branches.
  const sources=new Set(),byId=new Map(cards.map(c=>[c.id,c]));
  if(request.designFeedback.verdict==='return'){
    const refs=new Set(gaps.match(/\b[A-Za-z][\w-]*\.[A-Za-z][\w-]*\b/g)??[]);
    const targets=request.targets??[request.target];
    const queue=new Set((request.sourceIssues??[]).filter(i=>targets.includes(i.target)&&
      (i.status==='failed'||i.requiresProof)).map(i=>i.target));
    for(const id of queue)if(id!=='dsh-cad-handoff'){
      for(const {cardId,field} of byId.get(id)?.dependencies??[]){
        queue.add(cardId);
        if(refs.has(cardId+'.'+field)&&Object.hasOwn(results[cardId]?.parameters??{},field))sources.add(cardId);
      }
    }
  }
  return cards.filter(c=>c.id!=='dsh-cad-handoff'&&(sources.has(c.id)||cited.has(c.id)&&!results[c.id])).map(c=>c.id);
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

// A support repair cannot change a failed acceptance limit. Keep unrelated
// checks and new evidence editable without asking for a full plan rewrite.
export function repairGaps(s,after,revision){
  const {cards:before,routeRequest:request}=s;
  const failed=request?.sourceIssues?.filter(i=>i.status==='failed'||i.requiresProof)??[];
  const pending=request?.sourceIssues?.filter(i=>i.status==='unverified'&&i.fingerprint&&!i.fields?.length&&
    !i.arithmeticCorrection&&!i.requiresProof)??[];
  if(!failed.length&&!pending.length)return [];
  const errors=[],old=new Map(before.map(c=>[c.id,c])),next=new Map(after.map(c=>[c.id,c]));
  const inputs=c=>(c.inputs??[]).map(({key,unit,value})=>[key,unit,value]);
  const changes=revision.changed.filter(id=>{
    const a=old.get(id),b=next.get(id);
    if(!a||!same(inputs(a),inputs(b))||!same(a.dependencies,b.dependencies)||a.rule!==b.rule)return true;
    if(['compare','difference','sum','convert'].includes(b.rule))return false;
    const method=c=>String(c.method??'').replace(/\s/g,'');
    return !method(b).startsWith(method(a))||!same(a.outputs,b.outputs);
  });
  const affected=downstream(after,changes);
  // A missing external basis will not appear by dispatching the same check again.
  // Compare the persisted revision, not optional undefined fields in a draft.
  for(const {target:id,checkId} of pending){
    const row=next.get(id),check=c=>c?.checks?.find(k=>k.id===checkId);
    if(!row||!check(old.get(id))||affected.has(id))continue;
    const prior=check(old.get(id)),current=check(row);
    if(!prior.comparison&&current&&!current.comparison&&prior.criterion!==current.criterion&&
      row.checks.some(c=>!old.get(id).checks.some(k=>c.id===k.id)))continue;
    errors.push({error:'PROJECT_REPAIR_UNCHANGED',problemId:id,fields:['inputs','dependencies','method','checks'],
      hint:id+'.'+checkId+' 仍是原题。补入真正的依据或修正方法。按已批范围拆开设计校核与待核验收，保留原约束和未核说明，不能原样重派。'});
  }
  for(const issue of failed){
    const {target:id,checkId,originalComparison:from}=issue;
    const card=next.get(id);
    const check=card?.checks?.find(c=>c.id===checkId);
    const to=comparisonContract(card,check);
    const replaced=issue.inputs?.some(key=>key.includes('.')&&!card?.dependencies?.some(d=>d.cardId+'.'+d.field===key));
    if(from&&(!same(from,to)||replaced&&issue.originalCriterion&&check.criterion!==issue.originalCriterion)){
      errors.push({error:'PROJECT_REPAIR_CRITERION_CHANGED',problemId:id,fields:['checks'],
        hint:id+'.'+checkId+' 应保留原判据 '+(issue.originalCriterion??'')+' '+JSON.stringify(from)+'。单位沿用原字段。修改设计来源或补独立复算，不得替换验收边界。'});
    }
    if(request.designFeedback&&card&&!affected.has(id)&&
      (['compare','difference','sum','convert'].includes(card.rule)||issue.method&&card.method.startsWith(issue.method))&&
      sameFailureInputs(s,card,issue)){
      errors.push({error:'PROJECT_REPAIR_UNCHANGED',problemId:id,fields:['inputs','dependencies'],
        hint:id+'.'+checkId+' 仍按原规则使用相同输入 '+issue.inputs.join('、')+'。只改说明不能改变结果，请修正审核点名的来源或实际取数。'});
    }
  }
  return errors;
}

// A delta review is a review of the plan. A missing future execution receipt
// is not a plan defect. Return contradictions to the reviewer, never auto-pass.
// 2.4 审路线。仅识别点名未执行输出、明确索要执行产物的意见，混合或不明缺证留给审核岗。
export function executionGaps(s,gaps){
  const pending=new Set((s.cards??[]).filter(c=>!s.results?.[c.id]).flatMap(c=>
    (c.outputs??[]).map(o=>c.id+'.'+o.key)));
  return gaps.filter(g=>{
    if(typeof g!=='string'||!/已核定输出|实际输出(?:文本|记录|结果)?|(?:推导|计算|求解|签发|执行)记录|未签发|签发结果|待\s*3\.[xX]\s*(?:执行|签发|计算)/.test(g))return false;
    if(!/所缺依据|缺少|缺失|尚无|没有|未见|未提供|未签发|尚未|无法核对|须提供|【验收缺证】/.test(g)||
       /原厂|厂家|厂商|供应商|原图|实测|试验|测试报告|检测报告|样本|曲线|手册|标准|条文|外部|出处|(?:无|缺少|缺乏)来源|输入|依赖(?!题完成后)|前提|超限|冒充|当作|宣称|不一致|矛盾|不符|不得|不满足|不达标|错误|违规|用作|代替|缺少上游/.test(g))return false;
    const refs=g.match(/\b[A-Za-z][\w-]*\.[A-Za-z][\w-]*\b/g);
    return refs?.length&&refs.every(ref=>pending.has(ref));
  });
}

// orderProblems 已按依赖排序。仅当逐条引用的消费题、来源和字段都匹配才拦截，混合缺口留给审核岗。
function alreadyOrdered(cards,gap){
  if(!/重排|缺少依赖|未登记依赖/.test(gap))return false;
  const rows=gap.replace(/^【[^】]+】/,'').split(/[，,；;。\n]/).map(t=>t.trim()).filter(Boolean);
  let found=false;
  for(const row of rows){
    if(/^(?:须|需|应|请)?按依赖(?:排序|顺序)?重排(?:并在上游(?:输出)?(?:落定|完成|签发)后再?派工)?$/.test(row))continue;
    const match=row.match(/^([\w-]+)\s*(?:缺少|未登记)?依赖\s*(.+)$/);
    if(!match)return false;
    const deps=cards.find(c=>c.id===match[1])?.dependencies;
    if(!deps||!match[2].split('、').every(ref=>deps.some(d=>d.cardId+'.'+d.field===ref.trim())))return false;
    found=true;
  }
  return found;
}

export function reviewConflicts(s,gaps){
  const a=s.active,scope=s.route?.parameters?.reviewScope;
  const errors=new Set();
  for(const gap of gaps)if(alreadyOrdered(s.cards,gap))
    errors.add('「'+gap.slice(0,45)+'」所列依赖已登记，派工按上游签发顺序执行。请核实消费题、来源题和字段，只退回实际缺失或错误的接口，保留其他缺证。');
  if(scope?.mode!=='delta')return [...errors];
  const current=new Set([...(scope.targets??[]),...(scope.changed??[]),...(scope.affected??[])]);
  const prior=a.packet.priorReview?.priorGaps??scope.priorGaps??[];
  const ids=new Set(s.cards.map(c=>c.id));
  const pending=new Set(Object.keys(a.packet.pendingSignatures??{}));
  for(const id of current)if(!s.results[id])pending.add(id);
  for(const gap of gaps){
    const cited=gap.split(/[^A-Za-z0-9_-]+/).filter(id=>ids.has(id));
    const fields=gap.match(/\b[A-Za-z][\w-]*\.[A-Za-z][\w-]*\b/g)??[];
    const seen=fields.some(ref=>{
      const [id,key]=ref.split('.');
      return a.reviewReads?.includes(id)&&Object.hasOwn(s.results[id]?.parameters??{},key);
    });
    const closed=s.gapLedger?.some(row=>row.status==='closed'&&row.gap===gap);
    const retained=cited.length&&cited.every(id=>!current.has(id)&&s.results[id]&&a.packet.signedResults?.[id]);
    const modelFinding=scope.modelChanged&&/model[.\[]|装配|布置|干涉|几何|建模/.test(gap);
    if(!seen&&(retained||closed&&!cited.some(id=>current.has(id)))&&!modelFinding)
      errors.add('沿用已核结论。确有新冲突时，先用 read({signedResults:[题号]}) 核实并在缺口中指明题号.字段及冲突依据。');
    if(prior.includes(gap)&&cited.some(id=>scope.affected?.includes(id))&&!seen)
      errors.add('该分支已修订，不能照搬原退稿。请核对当前输入和判据，指出仍存在的具体冲突。');
    for(const phrase of gap.split(/[；;。，,：:\n]/)){
      if(!/(?:未|尚无|缺少|没有|未见|无)(?:提供|对应|找到|查到)?(?:已)?签发(?:记录|结果|值|输出|数据|$)|signedResults(?:中)?(?:没有|缺少|未见|无)/i.test(phrase)||
        /冒充|宣称|声称|承诺|放行|误用|当作|当成|用作|代替|替代|矛盾|冲突|不一致|不符|越界|超限|不得/.test(phrase))continue;
      for(const id of phrase.split(/[^A-Za-z0-9_-]+/).filter(id=>ids.has(id))){
        const keys=fields.filter(f=>f.startsWith(id+'.')).map(f=>f.slice(id.length+1));
        if(pending.has(id))errors.add(id+' 待执行，审核计算前提和验收方法，不能要求事先签发。');
        else if(s.results[id]&&keys.every(k=>Object.hasOwn(s.results[id].parameters,k)))
          errors.add(id+' 已签发，核实原值后再指出具体问题。');
      }
    }
  }
  return [...errors];
}

// Invalidation follows the entire downstream graph. Review needs the changed
// contracts and their immediate interfaces, not a copy of the whole graph.
// ══ 【2026-12-28 · 机械臂任务 20261228_101629_FC2A6126 · BUG-16 修复】═══════════════
//   现场：v12 的 m-flangeCapacity 实际 14 条依赖、m-loadMargin 实际 2 条(含 m-flangeCapacity.flangeAllowLoadN)，
//   但 v13 审核说前者"只剩 3 条依赖"、后者"缺 A 侧来源"——审核看到的是被裁过的接口视图，不是真实题目。
//   根因：旧 auditSlice 把保留题(interfaces)裁成只含指向核心题的依赖边，且没有 problem/outputs 时只留 {id}，
//   审核于是把"视图裁剪"当成"题目缺失/依赖缺失"，每次退回都让 2.1 去补本来就在的字段 → 永不收敛(死锁)。
//   修复：审核范围(哪些题要逐题重审)仍按增量收敛，但接口题必须携带完整的题面、输出、依赖与 checks，
//   并显式标明 interfaceOnly(保留题、未要求重审)，审核不得据裁剪后的字段判缺失。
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
  // 接口题保留完整题目契约（problem/outputs/dependencies/checks/role），仅以 interfaceOnly 标记"保留、未要求重审"。
  // 不再输出只有 {id} 的空壳，也不再把依赖裁剪成只剩指向核心题的边。
  // 接口题保留完整题目契约（problem/outputs/dependencies/checks/role），仅以 interfaceOnly 标记"保留、未要求重审"。
  // 不再输出只有 {id} 的空壳，也不再把依赖裁剪成只剩指向核心题的边：旧视图让审核把"视图裁剪"误判成
  // "依赖缺失/题目未立题"，退回 2.1 去补本来就在的字段，形成永不收敛的死锁。
  // 被 model.checks/model.parts 引用的题（即使不是 review 题的直接依赖）也必须给全契约：
  //   现场 v13 的 m-reachMargin、B07-011 只被 model.checks 引用，旧视图只回 {id}，审核据此误判"未立题"。
  const modelRefs=new Set();
  for(const c of model?.checks??[])modelRefs.add(String(c?.basis??'').split('.')[0]);
  for(const p of model?.parts??[])for(const v of Object.values(p?.dimensions??{}))modelRefs.add(String(v).split('.')[0]);
  const interfaces=rows.filter(c=>!ids.has(c.id)).map(c=>(providers.has(c.id)||modelRefs.has(c.id)||c.requirementIds?.length)
    ? {id:c.id,role:c.role,problem:c.problem,method:c.method,inputs:c.inputs,rule:c.rule,
       ...(c.requirementIds?.length?{requirementIds:c.requirementIds}:{}),
       outputs:c.outputs.some(o=>o.context)?c.outputs:c.outputs.map(o=>o.key+':'+o.unit),
       checks:c.checks,dependencies:c.dependencies,interfaceOnly:true}
    : {id:c.id});
  if(model&&!scope.modelChanged){
    const refers=ref=>ids.has(String(ref).split('.')[0]);
    const checks=model.checks?.filter(c=>refers(c.basis));
    const parts=model.parts?.filter(p=>checks?.some(c=>c.part===p.id)||Object.values(p.dimensions??{}).some(refers));
    model={...model,parts,checks};
  }
  // selected 仅列与本次复审直接相关的卡；完整已选卡清单由任务包 selectedAll 单独给出，不裁剪。
  const cards=selected?.filter(c=>ids.has(c.id)||providers.has(c.id)).map(c=>{
    if(!core.has(c.id))return {id:c.id,title:c.title,layer:c.layer,sha256:c.sha256,interfaceOnly:true};
    if(!c.review)return c;
    const {why,exclusionCheck,...proof}=c; // Already in review.
    return proof;
  });
  const tasks=review.map(c=>core.has(c.id)?c:{
    id:c.id,role:c.role,problem:c.problem,method:c.method,inputs:c.inputs,rule:c.rule,interfaceOnly:true,checks:c.checks,
    ...(c.requirementIds?.length?{requirementIds:c.requirementIds}:{}),
    dependencies:c.dependencies,outputs:c.outputs
  });
  return {problems:tasks,interfaces,model,selected:cards,
    lookupChecks:lookupChecks?.filter(c=>ids.has(c.cardId))};
}

const batchScripts=batch=>batch.parameters.scripts.filter(d=>!batch.retainedParts||batch.retainedParts.includes(d.part));
export const drafts=s=>Object.fromEntries((s.coding??[]).flatMap(r=>batchScripts(r).map(d=>[d.part,d])));

// 不改写原批次的参数和回执。只有原输入、取数档和重编译程序全部相同的零件才参与本版交付。
export function retainDrafts(s,model) {
  if(!s.coding?.length)return;
  const parts=new Map((model?.parts??[]).map(p=>[p.id,p]));
  s.coding=s.coding.flatMap(batch=>{
    const {partInputs,sources,sourceResults}=batch.parameters;
    if(!partInputs?.length||!sources?.length||batch.identity?.taskId!==s.taskId||batch.identity?.cardId!=='dsh-coding')return [];
    // 旧批次未记来源摘要，从脚本签发前的台账核对当前取数档。
    const issued=sourceResults?-1:s.history?.findIndex(h=>h.receipt?.result?.sha256===batch.receipt?.result?.sha256);
    const retainedParts=[];
    for(const script of batchScripts(batch)){
      const part=parts.get(script.part),input=partInputs.find(p=>p.id===script.part);
      if(!part||!input?.dimensions?.length||!input.dimensions.every(d=>{
        const id=d.basis.split('.')[0],source=s.results[id],hash=source?.receipt?.result?.sha256;
        return sources.includes(id)&&hash&&source.identity?.taskId===s.taskId&&source.identity.cardId===id&&
          (sourceResults?sourceResults[id]===hash:s.history?.some((h,i)=>i<issued&&h.identity.cardId===id&&h.receipt?.result?.sha256===hash));
      }))continue;
      try{
        const [current]=readyParts({parts:[part]},s.results);
        if(!same(current,input))continue;
        const [compiled]=compileDrafts([current],[script.op==='manual'?{...script,dimensions:[]}:script]);
        if(same(compiled,script))retainedParts.push(script.part);
      }catch(e){
        if(!e.message.startsWith('DRAFT_'))throw e;
      }
    }
    if(!retainedParts.length)return [];
    return [retainedParts.length===batch.parameters.scripts.length?batch:{...batch,retainedParts}];
  });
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
  retainDrafts(s,plan.find(c=>c.id==='dsh-cad-handoff')?.model);
  if(s.cards.length){
    s.retainedCompleted=Object.keys(s.results);
    s.lastRevision={...revision,baselineVersion:s.baselineVersion,retainedMath:Object.keys(s.mathResults??{})};
  }
  s.cards=plan;
}
