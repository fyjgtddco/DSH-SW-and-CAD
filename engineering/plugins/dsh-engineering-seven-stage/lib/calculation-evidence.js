import {boundEvidenceIssues} from './bound-evidence.js';
import {deferredCheckState,provisionalComparison} from './deferred-evidence.js';
import {createHash} from 'node:crypto';
import {normalizeUnit,measured,unitsCompatible} from './project-plan.js';
import {bindingPartIssues} from './cad-contract.js';

const counts=new Set(['个','件','台','级','套','处','根','对','次','轴','齿','项','种','组','枚','count']);
const number=String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`;
const unitSymbol=String.raw`(?:[A-Za-zμΩ°℃%‰′″人个件台级套处根对次轴齿项种组枚](?:[A-Za-zμΩ°℃%‰′″²³⁴⁵⁶⁻¹^0-9]|[·⋅*×/](?=[A-Za-zμΩ°℃%‰′″]))*|无量纲|无单位|[—–1])`;
const wrapped=['()','（）','[]','［］','【】'].map(([left,right])=>
  '\\'+left+'[ \\t]*'+unitSymbol+'[ \\t]*\\'+right).join('|');
const wrapper=new RegExp('^(?:'+wrapped+')$');
const inlineUnit=new RegExp('(\\d)[ \\t]*('+wrapped+')','g');
const bareUnit=u=>wrapper.test(u)?u.slice(1,-1).trim():u;
// Remove only complete unit wrappers next to a number, before splitting notes.
// Never borrow a unit from a later clause or change the signed field schema.
const unitText=text=>text.replace(inlineUnit,(_,digit,u)=>digit+' '+bareUnit(u));
// Do not let backtracking drop a symbol such as ° to make an operand look final.
const quantity='('+number+')(?!\\d)(?:[ \\t]*('+unitSymbol+')|(?![ \\t]*'+unitSymbol+'))'+
  String.raw`(?![\w.²³⁴])(?!\s*[+\-*/×÷·^])`;
function sameValue(token,value){
  if(Number(token)===value)return true;
  const digits=token.replace(/^[+-]/,'').split(/[eE]/)[0].replace('.','').replace(/^0+/,'').length;
  return digits>=3&&digits<=100&&Math.abs(Number(token)-value)<=Math.abs(value)*5e-4&&
    Number(value.toPrecision(digits))===Number(token);
}
const matchUnit=(found,unit)=>normalizeUnit(found??'')===normalizeUnit(bareUnit(unit))||(!found&&counts.has(bareUnit(unit)));

function rejectionReason(entries,value,unit){
  if(!entries.length)return 'missing';
  const units=new Set(entries.filter(([,u])=>u).map(([,u])=>normalizeUnit(u)));
  if(units.size>1||entries.some(([n])=>Number(n)!==Number(entries[0][0])))return 'contradiction';
  if(entries.some(([,u])=>!u&&!matchUnit(u,unit)))return 'unit_missing';
  if(entries.some(([,u])=>!matchUnit(u,unit)))return 'unit_mismatch';
  if(entries.some(([n])=>!sameValue(n,value)))return 'value_mismatch';
}

// Only an assignment's result can support a named field. Never look for a number
// and a unit independently, or treat an operand after subtraction as a result.
export function numericEvidence(log,outputs,values,owner){
  log=unitText(log.replace(/[−－]/g,'-').replace(/＝/g,'='));
  const keys=new Set(outputs.map(f=>f.key)), rows=new Map();
  const names=[...log.matchAll(/(?<![\w.*/×÷·^+-])(?<!\S[ \t]*[*/×÷·^+-][ \t]+)(?:([A-Za-z][\w-]*)\.)?([A-Za-z][\w-]*)\s*(?=[=≈：:])/g)]
    .filter(m=>{
      if(m[1]&&m[1]!==owner&&m[1]!=='f')m[2]=m[1]+'.'+m[2];
      return keys.has(m[2]);
    });
  for(const [i,m] of names.entries()){
    const body=log.slice(m.index+m[0].length,Math.min(m.index+1000,names[i+1]?.index??Infinity)).split(/[。\n]/,1)[0];
    // Skip inline factor labels and argument commas, never a separate equation.
    const clause=body.replace(/(?<=[\w°℃%‰²³])[ \t]*(?:（\p{Script=Han}+）|\(\p{Script=Han}+\))(?=[ \t]*[*/×÷·^+=≈-])/gu,'')
      .split(/[;；（【]|[,，](?![^()=;；]*\))/,1)[0];
    // Portable older receipts also pack "owner.a=2/b=3/c=4" together.
    const packed=/^=\s*([+-]?[\d.]+)\/([a-zA-Z][\w-]*)\s*=/.exec(clause);
    if(packed&&m[1]&&keys.has(m[1]+'.'+packed[2]))continue;
    if(/核查来源|来源核查|错误值|作废|不采用|已否定|有误|不应取|(?:^|[（(，])错误/.test(body.slice(0,80)))continue;
    const result=new RegExp('(?<![<>])(?:=|≈|:|：)\\s*'+quantity,'g');
    const answers=[...clause.matchAll(result)];
    const answer=answers[0]?.index===0?answers[0]:answers.at(-1);
    if(!answer)continue;
    const entries=rows.get(m[2])??[];
    entries.push(answer.slice(1));rows.set(m[2],entries);
  }
  // Older briefs list dimensions in output order, or use J2 / 第 2 关节.
  // Accept a complete ordered list only, never fill gaps in a named answer.
  if(!names.length&&!/[a-zA-Z]\w*\s*=|[a-zA-Z][\w-]*\.[a-zA-Z][\w-]*\s*[≈：:]|核查|有误|错误|否定|作废|不采用/.test(log)){
    const all=[...log.matchAll(new RegExp('(?<![\\w.+-])'+quantity,'g'))].filter(m=>m[2]&&outputs.some(f=>matchUnit(m[2],f.unit)));
    const physical=outputs.filter(f=>!counts.has(bareUnit(f.unit))&&normalizeUnit(bareUnit(f.unit))!=='1');
    if(all.length===physical.length&&physical.length>0&&
      (physical.length>1||outputs.some(f=>counts.has(bareUnit(f.unit)))||/=\s*[-+.\d]/.test(log))){
      physical.forEach((f,i)=>rows.set(f.key,[all[i].slice(1)]));
    }
    const count=outputs.filter(f=>counts.has(bareUnit(f.unit)));
    const indices=[...log.matchAll(/(?:第\s*|(?<!\w)J)(\d+)(?!\d)/g)];
    if(count.length===1&&indices.length===1)rows.set(count[0].key,[[indices[0][1]]]);
  }
  return outputs.flatMap(({key,unit})=>{
    const row=values[key], entries=rows.get(key)??[];
    if(entries.length&&entries.every(([n,u])=>sameValue(n,row.value)&&matchUnit(u,unit)))return [];
    return [{field:key,expected:row.value,unit,actual:entries.map(([n,u])=>[Number(n),u]),named:names.some(m=>m[2]===key),
      reason:rejectionReason(entries,row.value,unit)}];
  });
}

const contextKeys=['part','condition','datum','direction'];
const pending=/设计占位|仅为占位|待补证|待实测|待样本复核|待试验确认|不得作为定稿|unverified|placeholder/i;

// 工况由产出字段的已审方案声明。不能从消费方要求反填，也不能把两个不同工况拼在一起。
const contextOf=row=>Object.fromEntries(contextKeys.filter(k=>row?.[k]).map(k=>[k,row[k]]));
const differences=(expected,actual)=>contextKeys.filter(k=>expected?.[k]&&
  (typeof actual?.[k]!=='string'||expected[k].trim()!==actual[k].trim()));
export function outputContext(card,field){
  const explicit=card?.outputs?.find(f=>f.key===field)?.context;
  if(explicit)return explicit;
  const rows=card?.checks?.map(c=>c.comparison).filter(c=>c?.actual===field)??[];
  if(rows.length&&!rows.some(c=>differences(c,rows[0]).length||differences(rows[0],c).length))
    return contextOf(rows[0]);
}

// 仅签发端核实的共享尺寸有 scopePart。保留原档的复合 part 给 CAD，证据与比较只投影对象。
function evidenceBinding(binding,card,field,value){
  if(!binding?.scopePart)return binding;
  const output=card?.outputs?.find(f=>f.key===field);
  if(output?.unit!=='mm'||binding.unit!=='mm'||value?.unit!=='mm'||value.value!==binding.value||
    outputContext(card,field)?.part!==binding.scopePart)return {...binding,status:'unverified'};
  return {...binding,part:binding.scopePart};
}

function bindingRepair(s,card,key,keys,declared,bound){
  if(bound.status==='unverified')return;
  // 不能通过修改本题绑定来推翻已审模型或判据。两者冲突仍交来源复核。
  const parts=s.simulationOnly?[]:s.route?.parameters?.model?.parts;
  if(keys.includes('part')&&bindingPartIssues(card.id,{[key]:declared},parts).length)return;
  const select=row=>Object.fromEntries(keys.map(k=>[k,row[k]??null]));
  const expected=select(declared);
  if(card.checks?.some(({comparison:c})=>c&&[c.actual,c.limit].includes(key)&&
    differences(c,{...bound,...expected}).length))return;
  return {key,keys,expected,actual:select(bound)};
}

export function contextReview(cards){
  const index=new Map(cards.map(c=>[c.id,c])),contextGaps=[];
  for(const card of cards)for(const {id,comparison:c} of card.checks??[]){
    if(!c)continue;
    for(const key of [c.actual,c.limit]){
      if(typeof key!=='string')continue;
      const [source,field]=key.includes('.')?key.split('.'):[card.id,key];
      const provider=index.get(source);
      if(!provider?.outputs?.some(f=>f.key===field))continue;
      const declared=outputContext(provider,field);
      // 专家题可在签发时提供绑定，普通题没有单独的绑定步骤。
      if(!declared&&provider.expertCard&&!provider.checks?.some(check=>check.comparison?.actual===field))continue;
      const missing=differences(c,declared);
      if(missing.length)contextGaps.push({target:card.id,checkId:id,field:source+'.'+field,
        keys:missing,expected:contextOf(c),declared:declared??null});
    }
  }
  return contextGaps.length?{contextGaps,contextRule:'逐项核对来源题的 outputs[].context 与消费判据，统一对象、工况、基准、方向。不同工况须分字段计算，不能改写数值或判据来消除缺口。'}:{};
}

// 只从已签发的判据、依赖和原始结果推导可修订的来源，不信任补交的题号或自然语言。
export function contextRepairTargets(s,requests){
  const targets=new Set(requests.map(r=>r.target));
  for(const request of requests){
    const card=s.cards.find(c=>c.id===request.target);
    for(const issue of request.assessment??request.sourceIssues??[]){
      if(issue.status!=='unverified')continue;
      const c=card?.checks?.find(row=>row.id===issue.checkId)?.comparison;
      if(!c)continue;
      for(const {cardId,field} of card.dependencies??[]){
        const key=cardId+'.'+field, result=s.results[cardId];
        if(!issue.fields?.includes(key)||![c.actual,c.limit].includes(key)||!result?.parameters?.[field])continue;
        const source=dependencyEvidence(result,field,s.cards.find(p=>p.id===cardId));
        if(source.status==='unverified'||differences(c,source).some(k=>!source[k]))targets.add(cardId);
      }
    }
  }
  return [...targets];
}

// Keep the scope and receipt of the specific value, not the entire calculation.
export function dependencyEvidence(result,field,card){
  const binding=evidenceBinding(result.boundParameters?.[field],card,field,result.parameters[field])??
    (card?.expertCard?undefined:outputContext(card,field));
  const context=Object.fromEntries([...contextKeys,'meaning','location','sourceVersion'].filter(k=>binding?.[k]).map(k=>[k,binding[k]]));
  const explanation=Object.entries(result.parameters).find(([k,p])=>k!==field&&p.unit==='text'&&
    typeof p.value==='string'&&p.value.includes(field));
  if(explanation){
    const [key,{value}]=explanation, pos=value.indexOf(field);
    context.annotation={key,excerpt:value.slice(Math.max(0,pos-100),pos+100)};
  }
  const qualifier=Object.entries(result.parameters).find(([k,p])=>p.unit==='text'&&
    (k.toLowerCase().startsWith(field.toLowerCase())||/(?:source|basis|evidence|note|condition|direction)$/i.test(k))&&pending.test(p.value));
  const uncertain=binding?.status==='unverified'||result.unresolved?.some(r=>!r?.field||r.field===field)||pending.test(binding?.source)||qualifier;
  return {...context,status:uncertain?'unverified':'reviewed',
    ...(qualifier?{qualifier:qualifier[0],note:qualifier[1].value.slice(0,170)}:{}),
    ...(result.receipt?.result?.path?{archiveId:result.receipt.result.path.split(/[\\/]/).pop().split('.')[0]}:{})};
}

const ops={'<':(a,b)=>a<b,'>':(a,b)=>a>b,'<=':(a,b)=>a<=b,'>=':(a,b)=>a>=b};
const signs={'≤':'<=','≥':'>=','不超过':'<=','不小于':'>=','不低于':'>=','不大于':'<='};
const reference=String.raw`[a-zA-Z][\w-]*(?:\.[a-zA-Z][\w-]*)?`;

// Older plans express bounds inline. Interpret only declared operands and
// unambiguous comparisons, never infer a minimum just from a negative value.
function comparisons(check,rows,outputs){
  const list=check.comparison?[check.comparison]:[];
  const expression=new RegExp('(?<![\\w.])('+reference+')\\s*(<=|>=|[<>≤≥]|不超过|不小于|不低于|不大于)\\s*(?:'+quantity+'|('+reference+')(?![\\w.]))','g');
  const text=unitText((check.criterion??'').replace(/[−－]/g,'-'));
  for(const [,actual,op,n,unit,rhs] of text.matchAll(expression)){
    if(!rows.has(actual)||rhs&&!rows.has(rhs))continue;
    const limit=rhs??Number(n),operator=signs[op]??op;
    if(!list.some(r=>r.actual===actual&&r.limit===limit&&r.operator===operator&&unit===r.unit))list.push({actual,operator,limit,unit});
  }
  if(!list.length)for(const [,op,provider] of text.matchAll(/(不超过|不小于|不低于|不大于)\s*([a-zA-Z][\w-]*)\s*的/g)){
    const pairs=[];
    for(const [ref,row] of rows)if(ref.startsWith(provider+'.')&&Number.isFinite(row.value))
      for(const [actual,f] of Object.entries(outputs))if(unitsCompatible(bareUnit(f.unit),bareUnit(row.unit)))pairs.push({actual,operator:signs[op],limit:ref});
    if(pairs.length===1)list.push(pairs[0]);
  }
  return list;
}

const requirement=/(?:^|[._(（,，\s])(?:req(?:uired|uirement)?|demand|target|minimum)(?=[A-Z_]|\b)|需求|要求/;
const clamps=/(?:max|min)\s*[(（][^()（）\n]{1,200}[)）]/gi;
const digest=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const compact=s=>String(s??'').replace(/\s/g,'').replace(/[−－]/g,'-');
const needsReview=issue=>issue.status==='failed'||issue.requiresProof;

// Recompute a complete two-number equality only. Never execute a formula
// from a packet or treat a suffix of a longer calculation as a standalone sum.
function arithmeticConflict(text){
  const equality=new RegExp('(?:^|[=≥≤；，：:;\\n])\\s*('+number+')\\s*([+*/×÷-])\\s*('+number+')\\s*=\\s*'+quantity,'g');
  const source=unitText(String(text??'').replace(/[−－]/g,'-').replace(/％/g,'%').replace(/＝/g,'='));
  for(const [line,x,op,y,answer,unit] of source.matchAll(equality)){
    const a=Number(x), b=Number(y);
    const scale=unit==='%'?100:unit==='‰'?1000:1;
    const value=(op==='+'?a+b:op==='-'?a-b:op==='*'||op==='×'?a*b:a/b)*scale;
    // Only round displayed substitutions. Limits and signed values use their own checks.
    const digits=answer.split(/[eE]/)[0].replace(/^[+-]/,'').replace('.','').replace(/^0+/,'').length;
    if(Number.isFinite(value)&&Number.isFinite(Number(answer))&&(
      Math.abs(Number(answer)-value)<=4*Number.EPSILON*Math.abs(value)||
      digits>=3&&digits<=100&&Number(value.toPrecision(digits))===Number(answer)))continue;
    return line.trim()+'，复算 '+value+(unit??'');
  }
}

// Numeric limits inherit the unit of the actual operand, not of the prose.
export function comparisonContract(card,check){
  if(!check?.comparison)return;
  const units=new Map([...(card.inputs??[]),...(card.outputs??[]),...(card.dependencies??[])].map(f=>
    [f.key??f.cardId+'.'+f.field,f.unit]));
  const {actual,limit}=check.comparison;
  return {...check.comparison,unit:units.get(actual),...(typeof limit==='string'?{limitUnit:units.get(limit)}:{})};
}

export function sameFailureInputs(s,card,issue){
  if(!issue.inputs?.length)return false;
  const {inputRows}=calculationInputs(s,card);
  return digest(inputRows.filter(([key])=>issue.inputs.includes(key)))===issue.fingerprint;
}

export function recalculationCandidates(s){
  const issues=s.route.parameters.reviewScope?.sourceIssues??[];
  return issues.filter(i=>{
    if(!needsReview(i)||!i.inputs?.length||!i.method)return false;
    const card=s.cards.find(c=>c.id===i.target);
    const criterion=card?.checks.find(c=>c.id===i.checkId);
    if(!criterion||digest(criterion)!==i.criterionHash||compact(card.method)===compact(i.method))return false;
    return sameFailureInputs(s,card,i);
  });
}

// A re-analysis authorizes a different calculation, never a weaker criterion.
// The independent reviewer quotes the changed formula from this signed route.
export function checkRecalculations(s,entries){
  if(entries===undefined)return [];
  const issues=recalculationCandidates(s);
  const valid=e=>{
    const prior=issues.find(i=>e&&i.target===e.target&&needsReview(i)&&i.checkId===e.checkId&&i.fingerprint===e.fingerprint);
    const card=s.cards.find(c=>c.id===e?.target);
    if(!prior||!card||!prior.method||typeof e.formula!=='string'||typeof e.evidence!=='string')return false;
    const formula=compact(e.formula);
    const criterion=card.checks.find(c=>c.id===e.checkId);
    return criterion&&digest(criterion)===prior.criterionHash&&formula.includes('=')&&/[+×*/÷^√−-]/.test(formula)&&
      compact(card.method).includes(formula)&&!compact(prior.method).includes(formula)&&
      card.outputs.some(f=>formula.startsWith(f.key+'='))&&prior.inputs.some(key=>e.evidence.includes(key));
  };
  const bad=Array.isArray(entries)?entries.filter(e=>!valid(e)).map(e=>e?.target+'.'+e?.checkId):[];
  if(!Array.isArray(entries)||!s.active.worker||!s.route.worker||s.active.worker===s.route.worker||bad.length)
    throw Object.assign(Error('DESIGN_RECALCULATION_INVALID'),{hint:'需更正 '+bad.join('、')+'。'+
      (issues.length?'仅可独立复算 '+issues.map(i=>i.target+'.'+i.checkId).join('、')+'，指纹须一致，formula 摘自新 method 的 输出键=公式，evidence 指明原输入键及改法依据。':
        '本版没有原输入和判据不变的复算候选。不要提交 recalculations。已变更的来源须执行重签，缺证项仍须核实。')});
  return entries.map(({target,checkId,fingerprint,formula,evidence})=>({target,checkId,fingerprint,formula,evidence}));
}

function calculationInputs(s,card){
  const rows=new Map();
  for(const f of card.inputs??[]){
    const input=s.baseline?.inputs?.[f.key]??f;
    rows.set(f.key,{...input,status:input===f?'design':'confirmed'});
  }
  for(const {cardId,field} of card.dependencies??[]){
    const result=s.results?.[cardId];
    if(result?.parameters?.[field])rows.set(cardId+'.'+field,{...result.parameters[field],...dependencyEvidence(result,field,s.cards?.find(c=>c.id===cardId))});
  }
  const inputRows=[...rows].sort(([a],[b])=>a.localeCompare(b)).map(([key,r])=>
    [key,r.value,r.unit,r.status,...contextKeys.map(k=>r[k])]);
  return {rows,inputRows};
}

export function assessmentIssues(s,card,data){
  if(!data?.parameters)return [];
  const math=s.mathResults?.[card.id];
  const calc=data.parameters?.target===card.id&&data.parameters?.values;
  const values=calc||data.parameters;
  const {rows,inputRows}=calculationInputs(s,card),issues=[];
  const fingerprint=digest(inputRows);
  const repairs=new Map();
  const add=(checkId,status,fields,reason,requiresProof=false,bindingMismatch)=>{
    const check=card.checks?.find(c=>c.id===checkId);
    issues.push({target:card.id,checkId,status,fields,fingerprint,reason:card.id+' / '+checkId+' '+reason,
      ...(requiresProof?{requiresProof}:{}),...(bindingMismatch?{bindingMismatch}:{}),
      ...((status==='failed'||requiresProof)&&check?{inputs:inputRows.map(r=>r[0]),method:card.method,criterionHash:digest(check),
        ...(check.comparison?{originalComparison:comparisonContract(card,check),originalCriterion:check.criterion}:{})}:{})});
  };
  for(const [key,row] of Object.entries(values)){
    const declared=card.outputs?.find(f=>f.key===key)?.context;
    const bound=evidenceBinding(data.boundParameters?.[key],card,key,row);
    rows.set(key,{...row,...(bound??declared)});
    const conflict=bound&&differences(declared,bound);
    if(conflict?.length){
      const repair=bindingRepair(s,card,key,conflict,declared,bound);
      if(repair)repairs.set(key,repair);
      add(key,'unverified',[key],'签发绑定与本题 outputs[].context 不一致 '+conflict.join('、'),false,repair);
    }
  }
  // A scalar element has to be named as such when the method explicitly describes a matrix.
  if(/(?:矩阵|matrix|\[\[)/i.test(card.method)&&/(?:(?<![\d.])(?:[2-9]|\d{2,})\s*[×xX]\s*(?:[2-9]|\d{2,})(?![\d.])|\]\s*,\s*\[)/.test(card.method)){
    for(const [key,row] of Object.entries(values))if(/matrix$/i.test(key)&&Number.isFinite(row.value))
      add(key,'unverified',[key],'多行列矩阵 '+key+' 只收到标量。请分行列声明分量和单位，明确坐标、工况及对称关系，核对推导后重签。');
  }
  const derivation=calc?data.parameters.derivation:math?.parameters?.derivation;
  for(const e of boundEvidenceIssues(card,data,math))
    add(e.checkId,'unverified',e.fields,e.reason,e.requiresProof);
  const discrepancy=arithmeticConflict(calc?derivation:data.calculations);
  if(discrepancy){
    add('calculations','unverified',[],'代入式不符 '+discrepancy);
    issues.at(-1).arithmeticCorrection=true;
  }
  if(math&&!calc&&derivation){
    const outputs=(card.outputs??[]).filter(f=>Number.isFinite(math.parameters.values?.[f.key]?.value));
    for(const e of numericEvidence(derivation,outputs,math.parameters.values,card.id))
      if(e.named&&e.actual.length&&(e.reason==='contradiction'||e.actual.every(([n,u])=>matchUnit(u,e.unit)&&!sameValue(String(n),e.expected))))
        add(e.field,'unverified',[e.field],'计算书与签发数值不一致 '+JSON.stringify(e.actual.slice(-2))+' / '+e.expected+' '+e.unit);
  }
  const numbers=[...rows].filter(([,r])=>Number.isFinite(r.value)).map(([key,r])=>({key,unit:r.unit}));
  const limits=[...(derivation??'').matchAll(clamps)].filter(m=>requirement.test(m[0]));
  if(limits.length)for(const [key,r] of rows){
    if(!requirement.test(key)||!Number.isFinite(r.value))continue;
    const actual=Object.keys(values).find(k=>values[k].unit===r.unit&&values[k].value===r.value&&
      /capacity|capability|effective|boundary|available|allowable|verified|measured|actual/i.test(k));
    const gate=card.checks?.find(c=>/覆盖|需求|能力|capacity|demand/i.test(c.criterion));
    if(actual)add(gate?.id??actual,'unverified',[actual,key],'实算能力不可用需求值 '+key+' 截定，须独立核实可行范围并与需求比较。',true);
  }
  for(const check of card.checks??[]){
    const submitted=Array.isArray(data.checks)&&data.checks.find(r=>r?.id===check.id);
    const calculated=Array.isArray(math?.checks)&&math.checks.find(r=>r?.id===check.id);
    if(submitted?.passed===true&&(s.active?.comparisonRetry?.includes(check.id)||calculated?.acceptance==='unverified')){
      if(!provisionalComparison(submitted))add(check.id,'unverified',[],'仅可确认本次设计比较，外证仍待核。禁止把未核依据改为验收通过。');
      else submitted.acceptance='unverified';
    }
    const mismatch=arithmeticConflict(submitted?.evidence);
    if(mismatch){
      add(check.id,'unverified',[],'检查依据算式不符 '+mismatch);
      issues.at(-1).arithmeticCorrection=true;
    }
    if(typeof submitted?.evidence==='string'&&/[=≈]/.test(submitted.evidence))for(const e of numericEvidence(submitted.evidence,numbers,Object.fromEntries(rows),card.id)){
      if(e.named&&e.actual.length&&(e.reason==='contradiction'||e.actual.every(([n,u])=>u&&!matchUnit(u,e.unit)||!sameValue(String(n),e.expected))))
        add(check.id,'unverified',[e.field],'检查证据与 '+e.field+' 的归档值或单位冲突，应核对 '+e.expected+' '+e.unit);
    }
    // A demand recalibrated as its own allowance is not an independent limit.
    const source=/(?:上限|允许值|限值)[^。；\n]*?(?:同源按|按需求|按载荷)\s*([\w-]+\.[\w-]+)\s*(?:标定|反算|确定)/.exec(check.criterion)?.[1];
    if(source&&rows.has(source)){
      const load=rows.get(source);
      const limit=Object.keys(values).find(k=>/(?:limit|allowable|capacity)/i.test(k)&&values[k].unit===load.unit&&values[k].value===load.value);
      if(limit&&card.inputs?.some(i=>i.value===load.value&&i.unit===load.unit&&/(?:允许|上限|限值)/.test(i.question)))
        add(check.id,'unverified',[limit,source],'允许值 '+limit+' 由同一载荷 '+source+' 标定，须提供独立限值来源。');
    }
    const rules=comparisons(check,rows,values);
    for(const row of [calculated,submitted]){
      if(!row)continue;
      const state=deferredCheckState(s,card,check,row);
      if(state==='invalid'){
        add(check.id,'unverified',[],'已确认暂缓数值验收，不能声明实测或通过。保留未核范围。');
        if(row===submitted)issues.at(-1).checkCorrection=true;
      }else if(row.passed===false&&(state!=='deferred'||rules.length)){
        add(check.id,row.status==='unverified'?'unverified':'failed',rules.flatMap(r=>[r.actual,r.limit]).filter(v=>typeof v==='string'),check.criterion+'。'+String(row.evidence).slice(0,180));
        // Offer a local clarification only if every numerical comparison
        // below is independently decidable and there are no other findings.
        if(row===submitted&&row.status==='unverified'&&check.comparison&&rules.every(r=>
          Number.isFinite(rows.get(r.actual)?.value)&&(Number.isFinite(r.limit)||Number.isFinite(rows.get(r.limit)?.value))))
          issues.at(-1).comparisonReview=true;
      }
    }
    for(const comparison of rules){
      const {actual,limit,operator}=comparison;
      const fields=[actual,...(typeof limit==='string'?[limit]:[])];
      const a=rows.get(actual), b=typeof limit==='string'?rows.get(limit):{value:limit,unit:comparison.unit??a?.unit};
      if(!Number.isFinite(a?.value)||!Number.isFinite(b?.value)){
        if(!calc)add(check.id,'unverified',fields,'判据缺少数值来源 '+fields.join('、'));
        continue;
      }
      let threshold;
      try{threshold=measured(b.value,bareUnit(b.unit),{key:actual,unit:bareUnit(a.unit)});}
      catch{add(check.id,'unverified',fields,'单位不可比 '+a.unit+' / '+b.unit);continue;}
      if(!ops[operator](a.value,threshold)){
        if(![calculated,submitted].some(row=>row?.passed===false&&row.status!=='unverified'))
          add(check.id,'failed',fields,actual+'='+a.value+' '+a.unit+' 不满足 '+operator+' '+threshold+' '+a.unit);
        continue;
      }
      for(const key of fields){
        const row=rows.get(key);
        const bound=key.includes('.')||data.boundParameters?.[key]||card.outputs?.find(f=>f.key===key)?.context;
        const conflicts=differences(comparison,row).filter(k=>bound||row[k]);
        if(row.status==='unverified'||conflicts.length){
          const repair=repairs.get(key);
          const secondary=repair&&row.status!=='unverified'&&conflicts.every(k=>repair.expected[k]?.trim()===comparison[k].trim());
          add(check.id,'unverified',fields,key+(row.status==='unverified'?' 来源待核。':' ')+
            conflicts.map(k=>k+' 需 '+JSON.stringify(comparison[k])+'，当前 '+JSON.stringify(row[k]??null)).join('；')+
            (key.includes('.')?' 核实来源题的 outputs[].context 或绑定，重签后再比对。':' 核实本题绑定与已审判据。'),
            false,secondary?{...repair,secondary:true}:undefined);
        }
      }
      if(typeof limit==='string'&&(Object.hasOwn(values,limit)||b.status==='design'))
        add(check.id,'unverified',fields,limit+' 是本题自定值，须独立提供限值来源。');
    }
  }
  const prior=[...(s.priorAssessment?.[card.id]??[]),...(s.referrals??[]).flatMap(r=>r.parameters?.assessment??[])];
  const audit=s.designAudit?.parameters;
  const failure=prior.find(p=>{
    if(p.target!==card.id||!needsReview(p))return false;
    const original=inputRows.filter(([key])=>p.inputs?.includes(key));
    if(p.inputs&&original.length===p.inputs.length&&digest(original)!==p.fingerprint)return false;
    if(!p.inputs&&p.fingerprint!==fingerprint)return false;
    // Replacing a dependency removes the old key. Only a reviewed, signed
    // replacement in a deterministic calculation can supersede that input.
    if(p.inputs?.length>original.length&&p.status==='failed'&&card.role==='math'&&
      ['difference','compare','sum','convert'].includes(card.rule)&&audit?.verdict==='pass'&&
      s.designAudit.worker&&s.route?.worker&&s.designAudit.worker!==s.route.worker&&
      audit.route&&audit.route===s.route.receipt?.result?.sha256){
      const check=card.checks.find(c=>c.id===p.checkId);
      const replacements=card.dependencies.filter(d=>!p.inputs.includes(d.cardId+'.'+d.field));
      if(check?.comparison&&digest(check)===p.criterionHash&&
        s.route.parameters.reviewScope?.sourceIssues?.some(i=>i.target===card.id&&i.checkId===p.checkId&&i.fingerprint===p.fingerprint)&&
        p.inputs.every(key=>key.includes('.')||rows.has(key))&&replacements.length>=p.inputs.length-original.length&&
        replacements.every(({cardId,field})=>{
          const r=s.results?.[cardId];
          return r?.identity?.taskId===s.taskId&&r?.identity?.cardId===cardId&&r.receipt?.result?.sha256&&
            Number.isFinite(r.parameters[field]?.value)&&rows.get(cardId+'.'+field)?.status==='reviewed';
        }))return false;
    }
    return !(audit?.verdict==='pass'&&audit.route===s.route?.receipt?.result?.sha256&&
      audit.recalculations?.some(e=>e.target===card.id&&e.checkId===p.checkId&&e.fingerprint===p.fingerprint));
  });
  if(data!==s.results?.[card.id]&&failure&&!issues.some(needsReview))
    issues.push({...failure,reason:'原有输入未变，须先复核改动方法，不能仅改结论。'+failure.reason.slice(-160)});
  return issues;
}
