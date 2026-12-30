import {measured} from './project-plan.js';

// A bound and the claimed extremum must both be explicit quantities in one
// comparison. A list of dimensions, a design target or a bare number is not one.
const number=String.raw`([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)`;
const symbol=String.raw`[A-Za-zμΩ°℃%‰′″][A-Za-zμΩ°℃%‰′″·⋅*×²³⁴⁵⁶⁻¹^/0-9]*`;
const unit='('+[symbol,'\\('+symbol+'\\)','（'+symbol+'）','\\['+symbol+'\\]'].join('|')+')';
const quantity=number+'\\s*'+unit;
const comparison=new RegExp('(下界|上界|下限|上限|lower bound|upper bound)\\s*(?:约为|约|为|≈|=|:|：)?\\s*'+
  quantity+'\\s*(>|<|高于|低于|大于|小于)\\s*'+quantity+'(?=\\s*(?:$|[，,。；;、）)\\n]))','gi');
const bare=u=>u?.trim().replace(/^(?:\((.+)\)|（(.+)）|\[(.+)\])$/,'$1$2$3');
function convert(value,from,to){
  if(!from||!to)return;
  try{return measured(Number(value),bare(from),{unit:bare(to)});}catch{return;}
}
const same=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=Math.max(Math.abs(a),Math.abs(b))*1e-9;
const named=(text,key,owner)=>String(text??'').split(/[^\w.-]+/).some(word=>
  word===key||word==='f.'+key||word===owner+'.'+key);
const theoretical=/无约束|不受限|忽略限制|不计限位|解除约束|不考虑限位|理论|理想状态|不作为|不代表|仅供参考|unconstrained|theoretical/i;
const capability=/可达|可用|可行|能力|实测|实算|实际|有效|capacity|achievable|feasible|measured/i;
const contextKeys=['part','condition','datum','direction'];
const differs=(a,b)=>contextKeys.some(k=>a?.[k]&&b?.[k]&&a[k]!==b[k]);

function extremum(field,binding,card){
  const label=binding?.meaning||field.context?.condition||'';
  const words=field.key.replace(/([a-z])([A-Z])/g,'$1 $2').replaceAll('_',' ');
  const name=label+' '+words;
  if(theoretical.test(name)||/\b(?:init|initial|target|required|demand|seed)\b|设计初值|仅作初值|初选值|预设值|需求值|上限要求|下限要求/i.test(name))return;
  if(binding?.meaning){
    if(!capability.test(label))return;
  }else if(!capability.test(name)&&!/(?:求|算|验证|校核).{0,10}(?:可达|可用|可行|能力)/.test(card.method))return;
  const low=/最小|最低|下界|内边界|\bmin(?:imum)?\b/i.test(name);
  const high=/最大|最高|上界|外边界|\bmax(?:imum)?\b/i.test(name);
  if(low!==high)return low?'min':'max';
}

// Bound source text belongs to one field. In a calculation book use only the
// named result's paragraph, stopping at the next output or a different owner.
function paragraphs(text,card,key){
  const out=[];
  for(const line of String(text??'').split('\n')){
    const labels=[...line.matchAll(/(?<![\w.])(?:([A-Za-z][\w-]*)\.)?([A-Za-z][\w-]*)\s*(?=[=≈:：])/g)]
      .filter(m=>card.outputs.some(f=>f.key===m[2]));
    for(const [i,m] of labels.entries())if(m[2]===key&&(!m[1]||m[1]==='f'||m[1]===card.id))
      out.push(line.slice(m.index,labels[i+1]?.index));
  }
  return out;
}

function contradiction(text,row,side,label){
  if(typeof text!=='string')return;
  text=text.replace(/[−－]/g,'-').replace(/＞/g,'>').replace(/＜/g,'<');
  for(const m of text.matchAll(comparison)){
    const [,kind,a,ua,op,b,ub]=m;
    const low=side==='min';
    if(low!==/^(下|lower)/i.test(kind)||low!==/^(>|大于|高于)$/.test(op))continue;
    const sentence=text.slice(0,m.index).split(/[。；;\n]/).at(-1);
    if(theoretical.test(sentence)||/其他|另一|不同工况|另一个|非本|对照组/.test(sentence))continue;
    const subject=sentence.split(/[，,：:]/).at(-1).trim()
      .replace(/^(?:扣减|减去|加上|扣除)[^，。；]*\d\s*[a-zA-Z]*\s*得/,'')
      .replace(/^(?:得|计算|校核|受约束|受限|实测|实际|全程|可达|验证|独立|实算)+/,'');
    if(label&&subject&&!label.includes(subject)&&!/^可[\p{Script=Han}]{1,3}$/u.test(subject))continue;
    const limit=convert(a,ua,row.unit),reported=convert(b,ub,row.unit);
    if(!same(reported,row.value)||!Number.isFinite(limit)||same(limit,reported))continue;
    if(low?limit>reported:limit<reported)return {limit,text:m[0]};
  }
}

export function boundEvidenceIssues(card,data,math){
  if(!card?.checks?.length||!card.outputs?.length)return [];
  const calc=data.parameters?.target===card.id&&data.parameters.values;
  const values=calc||data.parameters, issues=[];
  for(const field of card.outputs){
    const key=field.key,row=values?.[key],binding=data.boundParameters?.[key];
    if(!Number.isFinite(row?.value)||differs(binding,field.context))continue;
    const side=extremum(field,binding,card);
    if(!side)continue;
    const label=[key,binding?.meaning,field.context?.condition,binding?.part,field.context?.part].join(' ');
    const texts=[binding?.source,...paragraphs(calc?data.parameters.derivation:data.calculations,card,key)];
    const original=math?.parameters?.values?.[key];
    if(!calc&&math?.parameters?.target===card.id&&same(convert(original?.value,original?.unit,row.unit),row.value))
      texts.push(...paragraphs(math.parameters.derivation,card,key));
    for(const check of card.checks){
      if(!check.id||check.comparison&&(check.comparison.actual!==key||differs(check.comparison,binding??field.context)))continue;
      const submitted=data.checks?.find(c=>c.id===check.id);
      if(submitted?.passed===false)continue;
      const evidence=submitted?.evidence;
      const direct=check.comparison||named(check.criterion,key,card.id)||named(evidence,key,card.id);
      const candidates=[...texts,...paragraphs(evidence,card,key)];
      if(check.comparison)candidates.push(evidence);
      const hit=candidates.map(t=>contradiction(t,row,side,label)).find(Boolean);
      if(!hit)continue;
      // A sole unlabelled check must itself cite the same comparison.
      if(!direct&&(card.checks.length!==1||!same(contradiction(evidence,row,side)?.limit,hit.limit)))continue;
      const inputs=(card.inputs??[]).filter(i=>i.source==='2.1 设计初值'&&same(convert(i.value,i.unit,row.unit),row.value)&&
        candidates.some(t=>named(t,i.key,'inputs')));
      issues.push({checkId:check.id,fields:[key,...inputs.map(i=>i.key)],requiresProof:true,
        reason:key+' 的可达'+(side==='min'?'最小值':'最大值')+'与同字段校核冲突，'+hit.text+'。请区分设计初值和实际能力，按相同对象、工况及基准复核极值与可行条件。'});
      break;
    }
  }
  return issues;
}
