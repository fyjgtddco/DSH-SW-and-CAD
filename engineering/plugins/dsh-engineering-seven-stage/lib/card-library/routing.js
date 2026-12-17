import {catalog, connections, fullCard, requireCard as check} from './catalog.js';

const text=v=>typeof v==='string' && !!v.trim();
const unique=rows=>new Set(rows).size===rows.length;
export const taskHelp='每一张 selected 卡分别绑定一个同名设计题（id 为卡号），交付一个可检查决定。按 relations 全选前置，dependencies 列出其具体字段与单位。未决分支推迟到补齐后另行编排。额外计算、比较或新结构题用自定英文 id，禁止借用未选卡号。每个采用的卡在输出时按要求填 bindings，并提供与卡片独立的项目证据。';
export const bindingHelp='每个输出在顶层 bindings[输出名] 填 {part,location,meaning,datum,condition,source,sourceVersion,evidenceKey}。part 须为交付零件 id，装配级参数用 assembly。evidenceKey 指向真人提供的独立图纸、实测记录或已核验文件的 text 输入。source 原样引用该字段，sourceVersion 须在原文内。卡片只引导方法。缺依据用 request 或 support，禁止自行放行。';

export function proposals(plan,rows) {
  const ids=plan.alternatives.map(x=>x.id);
  check(Array.isArray(rows) && rows.length===ids.length && unique(rows.map(r=>r.id)) &&
    rows.every(r=>ids.includes(r.id) && text(r.structure) && text(r.interfaces)),'CARD_OPTIONS_INCOMPLETE');
  return rows.map(({id,structure,interfaces})=>({id,structure,interfaces}));
}

export function examine(plan,data) {
  const rows=data?.assessments;
  const ids=plan.alternatives.map(r=>r.id);
  check(Array.isArray(rows) && rows.length===ids.length && unique(rows.map(r=>r.id)) &&
    rows.every(r=>ids.includes(r.id) && ['可行','排除','待核'].includes(r.verdict) &&
      [r.structure,r.omissions,r.feasibility].every(text)),'CARD_DESIGN_SCREEN_REQUIRED');
  return {assessments:rows.map(({id,structure,omissions,feasibility,verdict})=>({id,structure,omissions,feasibility,verdict})),
    requests:(data.requests ?? []).map(r=>{
      check(['补卡','排卡','替代'].includes(r.kind) && text(r.target) && text(r.reason),'CARD_CHANGE_REQUEST_INVALID');
      return {kind:r.kind,target:r.target,reason:r.reason};
    })};
}

export function bindPlan(plan,screen,submission,problems) {
  const db=catalog();
  const selected=plan.selected.slice();
  if (plan.alternatives.length) {
    const choice=submission.choice;
    const option=plan.alternatives.find(r=>r.id===choice?.id);
    check(screen && option && text(choice.reason) &&
      screen.assessments.some(r=>r.id===option.id && r.verdict==='可行'),'CARD_CHOICE_NOT_SCREENED');
    if (screen.requests.length) check(Array.isArray(choice.dispositions) &&
      screen.requests.every(r=>choice.dispositions.some(d=>d.target===r.target && text(d.reason))),
      'CARD_CHANGE_DISPOSITION_REQUIRED');
    selected.push({id:option.id,why:choice.reason,sha256:option.sha256});
  }
  const ids=new Set(selected.map(r=>r.id));
  const known=new Map(problems.map(p=>[p.id,p]));
  for (const task of problems.filter(p=>p.rule==='spurDistance')) {
    const gear=selected.find(c=>['V2-H01-004','V2-H01-005'].includes(c.id));
    check(gear && plan.straight==='是','CARD_STANDARD_SPUR_REQUIRED');
    check(known.get(gear.id)?.dependencies.some(d=>d.cardId===task.id),'CARD_GEAR_CALCULATION_UNUSED');
    task.geometrySource=gear.id;
  }
  for (const p of problems) if(db.cards.has(p.id.toUpperCase())) {
    check(ids.has(p.id) && p.role==='design','CARD_NOT_AUTHORIZED: '+p.id);
    const card=selected.find(r=>r.id===p.id);
    p.expertCard={id:p.id,sha256:card.sha256,reason:card.why};
  }
  for(const id of ids) check(known.has(id),'CARD_DECISION_MISSING: '+id);
  const links=plan.relations.filter(r=>r.mode.startsWith('全选') || r.mode.startsWith('仅取本路线'));
  for(const id of Object.values(connections)) if (ids.has(id)) links.push({owner:id,target:'V3-L01-006'});
  for(const {owner,target} of links) check(known.get(owner)?.dependencies.some(d=>d.cardId===target),
    'CARD_DEPENDENCY_MISSING: '+owner+' <- '+target);
  return selected;
}

export function taskMaterial(card) {
  if (card.geometrySource) {
    const body=fullCard(card.geometrySource);
    const start=body.id==='V2-H01-004'?189:250;
    const end=body.id==='V2-H01-004'?202:261;
    return {gearMode:body.id==='V2-H01-004'?'external':'internal',
      formulaSource:{id:body.id,sha256:body.sha256,location:body.location,firstLine:start,lastLine:end,
        originalRows:body.body.split('\n').slice(start-Number(body.location.split('#L')[1]),
          end-Number(body.location.split('#L')[1])+1).join('\n')},
      calculationScope:'仅标准中心距、无变位、直齿。输出中心距 mm。内啮合取齿数差，外啮合取和。验算分度圆，另核干涉和强度。'};
  }
  if (!card.expertCard) return {};
  const body=fullCard(card.id);
  check(body.sha256===card.expertCard.sha256,'CARD_RECEIPT_STALE: '+card.id);
  return {expertMaterial:body,bindingHelp};
}

export function bindParameters(task,active,baseline,data) {
  const rows={};
  for(const {key,unit} of task.outputs) {
    const b=data.bindings?.[key];
    check(b && [b.part,b.location,b.meaning,b.datum,b.condition,b.source,b.sourceVersion,b.evidenceKey].every(text),
      'CARD_BINDING_REQUIRED: '+task.id+'.'+key);
    const input=baseline.inputs[b.evidenceKey];
    const realInput=active.packet.inputs[b.evidenceKey] || active.dependencies.some(d=>
      d.name===b.evidenceKey && d.status==='human-confirmed');
    check(realInput && input?.unit==='text' && input.source?.messageId && input.value===b.source &&
      !/仅参考|仅供参考|参考值|待核|算例|假设|未复核|勘误|模拟|测试|试跑|未知|换算值|旧号|仅标题|A01-C11|V2-J06-005|\b(?:TEST|MOCK|SIMULATED)\b/i.test(input.value) &&
      input.value.includes(b.sourceVersion) && input.value.trim()!==b.sourceVersion.trim() &&
      !(input.value.toUpperCase().match(/[A-Z][A-Z0-9]*-[A-Z0-9]+(?:-[A-Z0-9]+)*/g) ?? []).some(id=>catalog().cards.has(id)),
      'CARD_INDEPENDENT_EVIDENCE_REQUIRED: '+task.id+'.'+key);
    rows[key]={part:b.part,location:b.location,meaning:b.meaning,datum:b.datum,condition:b.condition,
      source:b.source,sourceVersion:b.sourceVersion,receipt:input.source,identity:active.identity,
      value:data.parameters[key].value,unit,status:'待系统复核及真人签核'};
  }
  return rows;
}

export function assertComplete(plan) {
  check(!plan.questions.length && !plan.pending.length,'CARD_BRANCH_UNRESOLVED: '+plan.pending.map(r=>r.id).join(','));
}
