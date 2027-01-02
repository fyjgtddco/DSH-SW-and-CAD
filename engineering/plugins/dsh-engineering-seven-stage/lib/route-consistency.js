// Only check complete, locally identifiable claims. Free-form methods are never evaluated.
const comparisons=/(?<![\w.+*/×÷-])([+-]?\d+(?:\.\d+)?)(?:[~～至]([+-]?\d+(?:\.\d+)?))?([a-zA-Zμ°%·²³]+)(<=|>=|<|>|≤|≥)(?:\d+(?:\.\d+)?[a-zA-Z]\w*=)?([+-]?\d+(?:\.\d+)?)\3(?![\w·²³/^+*×-])/g;
const ring=/(?:π|pi)\/4[*×·]?\((\d+(?:\.\d+)?)²-(\d+(?:\.\d+)?)²\)(?:=|≈)(\d+(?:\.\d+)?)(mm|cm|m)²/gi;
const inertia=/\bm(?:_\w+|\d+)?[*×·]?\[(\d+)\(D²\+d²\)\+(\d*)L(?:_\w+|\d+)?²\]\/(\d+)(?![\d.])/g;

const array=value=>Array.isArray(value)?value:[];
const differs=(value,token)=>Number.isFinite(value)&&Math.abs(token-value)>0.5*10**-(token.split('.')[1]?.length??0)+1e-9;

// A draft estimate is a review hint, never a new acceptance threshold.
export function projectionNotes(rows){
  const notes=[];
  for(const row of rows)for(const check of array(row.checks)){
    const text=String(check.criterion).replace(/\s+/g,'').replace(/[−－]/g,'-');
    for(const clause of text.split(/[；;。，,]/)){
      if(/错误|原稿|作废|反例|不成立/.test(clause))continue;
      const m=clause.match(/(?:^|[=＝:：])((?:[+-]?\d+(?:\.\d+)?[×*·])*)(sin|cos)\(([+-]?\d+(?:\.\d+)?)°\)[=≈]([+-]?\d+(?:\.\d+)?)(mm|cm|m|kN|N)?$/i);
      if(!m)continue;
      const [,factors,fn,angle,result,unit='']=m;
      const value=factors.split(/[×*·]/).filter(Boolean).reduce((n,x)=>n*x,Math[fn.toLowerCase()](angle*Math.PI/180));
      if(differs(value,result))notes.push({id:row.id,check:check.id,
        hint:result+unit+' 与原式复算约 '+Number(value.toPrecision(9))+unit+' 不一致。请核对初算及后续引用，不能据此认定达标。'});
    }
  }
  return notes;
}

// verifyResult takes inputs first, then dependencies. Check only an explicit
// leading formula, never a later example, intermediate value or alternate case.
function checkSubtraction(row,report){
  const compare=row.rule==='compare'||row.role==='analyst';
  if(row.role==='design'||!compare&&row.rule!=='difference')return;
  const operands=[...array(row.inputs),...array(row.dependencies)].slice(0,2);
  if(operands.length!==2||operands.some(f=>!f?.key&&!(f?.cardId&&f.field)))return;
  const names=operands.map(f=>f.key??f.cardId+'.'+f.field);
  const normal=row.method.split(/[；;。，,\n]/,1)[0].trim().replace(/[−－]/g,'-').replace(/×/g,'*').replace(/＝/g,'=');
  const expressions=normal.split(/[:：]/,2);
  if(expressions.length>1&&!/^[AB]\s*-\s*[AB]$/.test(expressions[0].trim()))return;
  const output=row.outputs?.[0];
  const aliases=operands.map((f,i)=>[names[i],f.field,i?'B':'A']);
  function resolve(term){
    const parts=term.trim().split(/\s*\*\s*/);
    if(parts.length>2)return;
    if(/^\d/.test(parts[0]))parts.reverse();
    const [key,factor='1']=parts;
    const index=aliases.findIndex(a=>a.includes(key));
    if(index<0||aliases[1-index].includes(key)||!/^\d+(?:\.\d+)?$/.test(factor))return;
    return {index,scaled:+factor!==1&&output?.unit&&operands[index].unit===output.unit};
  }
  const issues=new Set();
  for(let expr of expressions){
    const parts=expr.split('=');
    if(parts.length===2&&parts[0].trim()===output?.key)expr=parts[1];
    // A hyphen may belong to the card id. Resolve both sides independently.
    if(expr.length>320)continue; // Two qualified identifiers (4 × 64 chars) plus operators.
    for(const {index} of expr.matchAll(/-/g)){
      const left=resolve(expr.slice(0,index)),right=resolve(expr.slice(index+1));
      if(!left||!right||left.index===right.index)continue;
      if(left.index!==Number(compare))issues.add('减法方向相反');
      if(left.scaled||right.scaled)issues.add('二元规则不会额外乘系数，须另列前置计算并引用其输出');
    }
  }
  if(issues.size)report((compare?'compare 固定 B−A':'difference 固定 A−B')+'，实际执行 '+
    (compare?names.reverse():names).join(' − ')+'。'+[...issues].join('；')+'。请同步核对操作数顺序和判据。');
}

function checkNumbers(text,report,inputs){
  const compact=text.replace(/\s+/g,'').replace(/[−－]/g,'-').replace(/＝/g,'=').replace(/\^2/g,'²');
  const tube=/(?:圆筒|圆管|空心圆柱)/.test(compact)&&compact.includes('外径')&&compact.includes('内径');
  for(const clause of compact.split(/[；;。，,]/)){
    if(/错误|误写|原稿|作废|改为|不成立|不满足|未满足|反例|不得采用/.test(clause))continue;
    for(const m of clause.matchAll(comparisons)){
      const [claim,a,b=a,,op,c]=m;
      const fails=x=>op==='<'?+x>=+c:op==='>'?+x<=+c:op.startsWith('<')||op==='≤'?+x>+c:+x<+c;
      if(fails(a)&&fails(b))report(claim+' 不成立，核对量值、区间及比较方向。');
    }
    for(const match of clause.matchAll(ring)){
      const [claim,D,d,stated,unit]=match;
      const before=clause.slice(0,match.index);
      if(/[\w.+*/×÷-]$/.test(before))continue;
      const area=Math.PI/4*(D**2-d**2);
      const problems=[];
      if(differs(area,stated))problems.push(claim+' 算术不符，圆环面积应为 '+area.toFixed(2)+' '+unit+'²');
      // Only follow an explicit A_i → mass claim with the same L_i and one material density.
      const label=before.match(/(?:^|\W)A_?(\d{1,3})=$/);
      const mass=clause.slice(match.index+claim.length).match(/^→[杆管筒]?质量[=≈]?(\d+(?:\.\d+)?)kg\b/);
      if(label&&mass&&unit==='mm'){
        const lengths=[...compact.matchAll(new RegExp('(?:^|\\W)L_?'+label[1]+'=(\\d+(?:\\.\\d+)?)mm\\b','g'))];
        const density=array(inputs).filter(f=>/^kg\/m(?:³|\^3)$/.test(f?.unit)&&+f.value>0);
        if(lengths.length===1&&density.length===1){
          const kg=area*lengths[0][1]*density[0].value*1e-9;
          if(differs(kg,mass[1]))problems.push('按 L'+label[1]+' 和材料密度复算，杆质量应为 '+kg.toFixed(2)+' kg');
        }
      }
      if(problems.length)report(problems.join('，')+'。请同步复核体积、质量、惯量及其下游。');
    }
    if(tube&&/(?:横向|横轴)/.test(clause)&&/(?:质心|形心)/.test(clause)){
      for(const [claim,k,l,den] of clause.matchAll(inertia)){
        if(16*k!==+den||12*(l||1)!==+den)
          report(claim+' 系数与直径定义不符。均质圆管绕质心横轴的惯量为 m[3(D²+d²)+4L²]/48。附加件另计。');
      }
    }
  }
}

// Require both a matching object name and a direct diameter source. A similar
// value on a different part, or a nominal thread size, does not prove clearance.
const stem=key=>key.replace(/_/g,'').replace(/(?:outer)?(?:diameter|dia|od|spec)(?:init|initial)?(?:mm)?$/i,'').toLowerCase();
function checkCircles(row,byId,report){
  if(!/分布圆|分度圆/.test(row.method))return;
  const diameters=new Map();
  function collect(owner,output){
    for(const f of array(owner.inputs)){
      if(f?.unit!=='mm'||typeof f.question!=='string'||!(Number(f.value)>0)||!Number.isFinite(+f.value)||typeof f.key!=='string')continue;
      if(output&&stem(output)!==stem(f.key))continue;
      const name=f.question.match(/^([\u4e00-\u9fff]{2,20}?)(?:连接|安装|固定)?外径/)?.[1];
      if(!name)continue;
      const values=diameters.get(name)??new Map();
      values.set(+f.value,owner.id+'.'+f.key);
      diameters.set(name,values);
    }
  }
  collect(row);
  for(const d of array(row.dependencies)){
    const owner=byId.get(d?.cardId);
    if(d?.unit==='mm'&&typeof d.field==='string'&&array(owner?.outputs).some(f=>f?.key===d.field&&f.unit==='mm'))collect(owner,d.field);
  }
  for(const clause of row.method.split(/[；;。，,]/)){
    if(/错误|原稿|作废|不采用|已取消/.test(clause))continue;
    for(const [name,values] of diameters){
      if(values.size!==1||!clause.trimStart().startsWith(name))continue;
      const text=clause.trimStart().slice(name.length).replace(/\s+/g,'').replace(/^(?:安装|固定|连接)?(?:螺栓|孔阵|\d+孔)?(?:沿|的)?/,'');
      const m=text.match(/^(?:直径|[ΦφØ])(\d+(?:\.\d+)?)mm(?:分布圆|分度圆)/)||
        text.match(/^(?:分布圆|分度圆)(?:直径|[ΦφØ])[:：=]?(\d+(?:\.\d+)?)mm/);
      if(!m)continue;
      const [[outer,source]]=values;
      if(+m[1]>=outer)report(name+'分布圆直径 '+m[1]+' mm 不小于外径 '+outer+' mm（'+source+'），孔心已无边距。请按实际孔径与边距要求修正并同步安装孔阵。');
    }
  }
}

// A check can compare a valid design input while the performance it assesses
// still lacks evidence. Never infer an excluded output from comparison.actual.
export function excludedEvidence(s,gaps,{qualifiedOnly=false}={}){
  const prior=s.baseline?.depthDecision;
  const outputs=new Set(array(prior?.excludedOutputs)),checks=new Set(array(prior?.excludedChecks));
  const refs=new Map();
  function register(owner,kind,key,eligible=true){
    if(!owner||!key)return;
    const id=owner+'.'+key;
    // Ambiguous short forms (including output/check collisions) resolve to
    // neither. A fully typed reference can still name the intended member.
    for(const name of [key,id,owner+'.'+kind+'.'+key])
      refs.set(name,eligible&&!refs.has(name)?{id,kind}:null);
  }
  for(const card of array(s.cards)){
    for(const f of array(card?.outputs))register(card.id,'outputs',f?.key,f?.unit!=='text');
    for(const c of array(card?.checks))register(card.id,'checks',c?.id);
  }
  for(const gap of array(gaps)){
    if(typeof gap!=='string')continue;
    const listed=gap.trim().match(/^【验收缺证】([^：:\n]+)/)?.[1];
    const clauses=listed?[listed]:gap.split(/[；;。，,：:\n]/).filter(c=>/待核(?:冻结)?值|无验收凭据|不得用.*(?:放宽|relax).*替代/.test(c));
    for(const clause of clauses){
      let owner,end=0;
      for(const m of clause.matchAll(/(?<![\w.-])(?:([a-zA-Z][\w-]*)\.(?:(outputs|checks)\.)?)?([a-zA-Z][\w-]*)(?![\w.-])/g)){
        const [,problem,kind,key]=m;
        // In A.x/y, y belongs to A even if B.y is the only known y.
        if(problem||!/^\s*[/／、,，]\s*$/.test(clause.slice(end,m.index)))owner=problem;
        end=m.index+m[0].length;
        if(!owner&&qualifiedOnly)continue;
        const ref=refs.get(owner?[owner,kind,key].filter(Boolean).join('.'):key);
        if(ref?.kind==='outputs')outputs.add(ref.id);
        if(listed&&ref?.kind==='checks')checks.add(ref.id);
      }
    }
  }
  return {excludedOutputs:[...outputs],excludedChecks:[...checks]};
}

const denial=/(?:不作(?:为)?|不得(?!超过|低于|大于|小于)|不予|不签发|不代表|不构成|不承诺|不纳入|不用于|不能|不可|暂不|禁止)[^但却仍]{0,18}?(?:放行|验收|达标|通过|合格|满足)(?:[或及与、/]?(?:放行|验收|达标|通过|合格))*|(?:未|不)(?:通过|满足|合格|达标|放行)/g;
// Only strip the named document or conclusion, never a following release claim.
const noStatement=/(?:不列出?|未列出?|不出具|未出具|不提供)(?:(?:数值|定量|性能)?验收(?:判据|标准|条件|依据|结论)[或及与、/])?(?:验收)?放行(?:结论|依据|声明)/g;
const pending=/是否(?:达标|通过|合格|放行)|(?:达标|合格|放行)(?:依据|结论|证据|条件|与否)?(?:待核|待补|待审|待定|尚未确认)/g;
const release=/达标|合格|放行|(?:符合|满足)(?:要求|指标|条件|目标|规范|限值|标准|验收|$)|(?:验收|校核|核验|验证|复核|测试|已|判定|判为)通过|通过验收|^通过$|(?:按此|允许|可以|可直接|已完成|保证|作为)验收|验收(?:值|指标|限值)[取为=:：]?[+-]?\d/;
export function assertsAcceptance(check,{evidence=false}={}){
  if(check.comparison!=null)return true;
  // Separate an explicit pass from a deferred decision. A "待核" in another
  // clause cannot cancel a live limit or a positive release statement.
  const text=check.criterion.replace(/\s+/g,'');
  const deferred=/(?:不作|不予|不得作为|不用于|不纳入)[^；;。，,]{0,18}(?:验收|放行)/.test(text);
  for(const clause of text.split(/[；;。，,]/)){
    const claim=clause.replace(noStatement,'').replace(denial,'').replace(pending,'');
    if(release.test(claim))return true;
    if(evidence)continue; // Arithmetic checks are independent of performance acceptance.
    const provisional=/初值|初估|预估|仅供参考/.test(claim)||deferred&&/设计|初选|估算/.test(claim);
    if(provisional&&!/验收|保证|必须|要求/.test(claim))continue;
    if(/(?:[<>≤≥]=?|不低于|不高于|不得低于|不得超过|不超过|不大于|不小于|至少|至多)[+-]?\d/.test(clause))return true;
  }
  return false;
}

export function routeConsistencyGaps(rows,model,depthDecision){
  const excluded=new Set(depthDecision?.excludedOutputs);
  // Older approved depth decisions saved only their original gap text.
  // Recover check references, never reinterpret changed outputs retroactively.
  const excludedChecks=new Set(depthDecision?.excludedChecks??
    (depthDecision?.scope?excludedEvidence({cards:rows},depthDecision.scope,{qualifiedOnly:true}).excludedChecks:[]));
  const byId=new Map(rows.filter(p=>p?.id).map(p=>[p.id,p]));
  const errors=[];
  for(const row of byId.values()){
    const report=field=>hint=>errors.push({error:'PROJECT_ROUTE_INCONSISTENT: '+row.id,problemId:row.id,
      missingPath:'parameters.problems[id='+row.id+'].'+field,fields:[field],hint});
    for(const held of array(depthDecision?.reviewChecks)){
      if(!held.id.startsWith(row.id+'.'))continue;
      const checks=array(row.checks);
      if(!checks.some(c=>row.id+'.'+c.id===held.id&&/待核|未核|待补|暂缓|待实测|不作验收/.test(c.criterion))||
         !checks.some(c=>!excludedChecks.has(row.id+'.'+c.id)))
        report('checks')(held.id+' 原编号须保留外证待核说明，另列独立设计校核，保留原工况、限值与计算。');
    }
    for(const out of array(row.outputs)){
      const id=row.id+'.'+out?.key;
      if(out?.unit!=='text'&&excluded.has(id))
        report('outputs')(id+' 已确认不作数值验收。保留未核说明，移除原数值承诺，并同步修订引用它的依赖和验收项。');
    }
    if(typeof row.method==='string'){
      checkSubtraction(row,report('method'));
      checkNumbers(row.method,report('method'),row.inputs);
      checkCircles(row,byId,report('method'));
    }
    for(const c of array(row.checks))if(typeof c?.criterion==='string'){
      const id=row.id+'.'+c.id;
      if(excludedChecks.has(id)&&assertsAcceptance(c))
        report('checks')(id+' 属于已确认暂不验收的检查。保留待核说明，移除该项的数值验收判据或放行结论。独立设计校核请另设检查号。');
      checkNumbers(c.criterion,report('checks'));
    }
  }
  for(const c of array(model?.checks)){
    const id=typeof c?.basis==='string'&&c.basis.split('.')[0];
    if(excluded.has(c?.basis))errors.push({error:'PROJECT_ROUTE_INCONSISTENT: '+id,problemId:id,
      missingPath:'parameters.modelChecks',fields:['modelChecks'],hint:c.basis+' 已排除验收，请换用确认范围内的有效依据。'});
    if(byId.has(id)&&typeof c.criterion==='string')checkNumbers(c.criterion,hint=>errors.push({
      error:'PROJECT_ROUTE_INCONSISTENT: '+id,problemId:id,missingPath:'parameters.modelChecks',fields:['modelChecks'],hint:c.basis+' '+hint}));
  }
  return errors;
}
