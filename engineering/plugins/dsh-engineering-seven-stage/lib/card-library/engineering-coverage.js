import { optimizeCardSelection } from '../analysis-optimizer.js';
import { scopeText } from './fields.js';

// A short excerpt from a verified card. References are reading leads only,
// never extra mandatory dependencies or proof that an input was supplied.
export function cardInputGuide(card,body) {
  // Normalise heading styles before looking for rows. A value beside the
  // header belongs to this field, not to the following procedure or checks.
  const lines=body.split(/\r?\n/).map(raw=>{
    const line=raw.trim().replace(/^(?:-|#{1,6})\s+/,'').replaceAll('**','').replaceAll('｜','|');
    if(!line.startsWith('输'))return line;
    return line.replace(/^(输入|输出)(?:[：:]\s*)?字段\s*[|/／][^：:]*[：:]\s*(?=\S)/,'$1字段：')
      .replace(/^(输入|输出)(?:和所有者|及接口|与接收方|字段\s*→\s*接收方)[：:\s]+/,'$1：')
      .replace(/^输出[：:](?:候选、数字、模型接口、试验要求或验收结论|字段、状态、单位、接收岗位和建模\/检验用途)([：:\s]+|$)/,
        (_,separator)=>separator?'输出字段：':'输出字段')
      .replace(/^输出字段\s*→\s*接收方$/,'输出字段 | 接收方');
  });
  // Ignore pipes only inside paired parentheses. A source label such as
  // "table 5 a)" must not absorb the preceding column separator.
  const cells=line=>line.replace(/^\||\|$/g,'').replace(/[（(][^（）()]*[）)]/g,
    group=>group.replaceAll('|','｜')).split('|').map(x=>x.trim());
  const inputs=[],references=new Set();
  function add(value,source='',unit=''){
    if(!value)return;
    inputs.push([value,unit==='—'?'':unit,source&&'←'+source].filter(Boolean).join(' '));
    for(const m of source.matchAll(/(?:^|[，,、；;：:\s(（])([A-Z][A-Z0-9]*-(?:[A-Z0-9]+-)*\d{2,4})(?![\w-])/g))references.add(m[1]);
    const local=/^(\d{3})\s*卡(?:输出|给出|提供|结果)?$/.exec(source);
    if(local&&/-\d{3}$/.test(card.id))references.add(card.id.slice(0,-3)+local[1]);
  }
  const start=lines.findIndex(t=>/^(?:输入(?:字段|（requires)|requires(?:（输入|\s*\/\s*source_of_input))/.test(t));
  const out=lines.findIndex(t=>/^(?:输出字段(?:\s*\||$)|provides\s*\/\s*consumers$)/.test(t));
  const header=lines.findIndex((t,i)=>i>start&&(out<0||i<out)&&
    (/^\|\s*(?:输入|输入字段|输入量|必需输入|名称|字段|信号|参数|数据)\s*\|/.test(t)||
     start>=0&&i<=start+2&&t.startsWith('|')&&t.includes('来源'))&&/来源|单位|量纲/.test(t)&&
    (start>=0||!t.includes('接收方')&&!t.includes('用途')));
  if(header>=0){
    const columns=cells(lines[header]),source=columns.findIndex(c=>c.includes('来源')),unit=columns.findIndex(c=>/单位|量纲/.test(c));
    for(let i=header+1;lines[i]?.startsWith('|');i++){
      const row=cells(lines[i]);
      if(row.length===columns.length&&!/^:?-+:?$/.test(row[0]))add(row[0],row[source],row[unit]);
    }
  }
  if(!inputs.length){
    const index=lines.findIndex(t=>/^输入字段\s*\|.*(?:来源|单位)/.test(t));
    if(index>=0){
      const columns=cells(lines[index]),source=columns.findIndex(c=>c.includes('来源')),unit=columns.findIndex(c=>c.includes('单位'));
      for(const line of lines.slice(index+1)){
        if(!line||/^(?:\||顺序|操作顺序|执行(?:[：:、与和／/|]|$)|输出字段|输出[：:]|判据|通过证据|取数)/.test(line))break;
        const row=cells(line);
        if(row.length!==columns.length){
          if(!inputs.length&&row.length===1)add(line);
          else if(!inputs.length&&row[0].includes('。'))add(row[0].split('。',1)[0]);
          else if(columns.length===2&&source===1&&row.length===3)add(row[0],row[1]);
          break;
        }
        add(row[0],row[source],row[unit]);
      }
    }
  }
  if(!inputs.length){
    const inline=lines.find(t=>/^(?:-\s*|\|\s*)?(?:必需输入|输入字段|必要输入|输入(?:（requires[^）]*）)?)\s*[:：|]/.test(t)&&!/\|.*(?:来源|单位)/.test(t));
    const value=inline?.replace(/^(?:-\s*|\|\s*)?[^:：|]+[:：|]\s*/,'').replace(/\|$/,'')||
      lines.find(t=>t.startsWith('责任岗位与状态'))?.match(/触发。输入([^。]+)/)?.[1]||card.inputs;
    if(typeof value==='string'&&!/^(?:来源\/回执|单位.*\||\||无$|未拆出|—|待补)/.test(value.trim()))
      add(value.split(/[；;]\s*(?:输出|接口|操作顺序)[：:]/,1)[0].trim());
  }
  references.delete(card.id);
  // Some indexes store the table header in outputs. Only expose the
  // actual values below it, including CAD features from the source.
  const values=[];
  let use=out>=0?cells(lines[out]).findIndex(s=>/用途|特征/.test(s)):-1;
  const outputRow=out<0?-1:lines.findIndex((line,i)=>i>out&&line);
  if(outputRow>=0)for(const line of lines.slice(outputRow)){
    if(!line||/^(?:通过证据|失败|验收|操作顺序|输入字段|判据|依据与资源|原始依据|返工)/.test(line)||
        lines[outputRow].startsWith('|')&&!line.startsWith('|'))break;
    if(/^\|[\s:|-]+\|$/.test(line))continue;
    const row=cells(line.replace(/^-\s*/,''));
    if(/^(?:输出|名称|字段|输出字段|结果)$/.test(row[0])){
      use=row.findIndex(s=>/用途|特征|供谁用/.test(s));
      continue;
    }
    values.push([row[0],row[use]].filter(s=>s&&s!=='—').join(' '));
  }
  if(!values.length){
    const inline=lines.find(t=>/^(?:-\s*)?输出(?:字段|（provides[^）]*）)?\s*[:：]\s*\S/.test(t));
    const value=inline?.replace(/^[^:：]+[:：]\s*/,'')||
      lines.find(t=>t.startsWith('输出与失败恢复'))?.match(/^输出与失败恢复\s*[：:]?\s*([^。]+)/)?.[1]||card.outputs;
    if(typeof value==='string'&&value.trim()&&!/^(?:工作状态|状态\/公差|单位.*\||未拆出|无$|—|待补)/.test(value))values.push(value.trim());
  }
  if(!inputs.length&&!values.length)return;
  function summary(rows,limit){
    const text=rows.join('；');
    if(text.length<=limit)return text;
    const width=Math.max(12,Math.floor(limit/rows.length)-1);
    return rows.map(t=>t.length>width?t.slice(0,width-1)+'…':t).join('；').slice(0,limit);
  }
  return {...(inputs.length?{inputs:summary(inputs,240)}:{}),...(values.length?{outputs:summary(values,160)}:{}),
    ...(references.size?{references:[...references]}:{})};
}

// A frozen engineering baseline may describe scope in prose, even on tasks
// predating the current workflow. Never promote keyword hints, question text,
// an unconfirmed input or a depth preset into an engineering obligation.
export function scopeFacts(baseline) {
  const facts = [];
  function add(source, value, direct) {
    if (typeof value !== 'string') return;
    for (const clause of scopeText(value).split(/[，。；,;!?！？\n]|但(?:仍|需|要)?|而是/)) {
      const text = clause.trim();
      if (!text || /^(?:full|lite)$/i.test(text)) continue;
      // Preserve an entire negative enumeration, e.g. 不含视觉、测温和寿命校核.
      const neg = text.search(/无需|不(?:用|必|需|要|含|做|涉及|考虑|校核|包含|采用|要求|设计|适用|使用)|不在.*范围|排除|取消|禁止|无(?:明显|显著|额外|任何)?(?:冲击|载荷突变|定位|精度|疲劳|振动)|未(?:要求|确定)|是否|待定/);
      if (neg !== 0) facts.push({ source, text: neg < 0 ? text : text.slice(0, neg), direct });
      if (neg >= 0) facts.push({ source, text: text.slice(neg), direct, negative: true });
    }
  }
  for (const [key, input] of Object.entries(baseline.inputs ?? {})) {
    if (input?.source?.messageId && input.unit === 'text') add('inputs.' + key, input.value, true);
  }
  add('requirement', baseline.requirement?.text, true);
  for (const key of ['acceptance', 'operatingConditions', 'functions', 'boundaries', 'depth']) {
    const values = baseline[key];
    for (const text of Array.isArray(values) ? values : [values]) add(key, text, false);
  }
  return facts;
}

// A method ID is an exact mapping to a reviewed catalogue entry. Conditional
// leads are offered for reading only, never counted as a match or auto-selected.
function engineeringRequirements(baseline, plan) {
  const facts = scopeFacts(baseline);
  const find = pattern => {
    const fact = facts.find(f => (f.direct || !f.negative) && pattern.test(f.text));
    if (!fact || fact.negative) return null;
    // Preserve the matched fragment even when it occurs late in a long list.
    const offset = Math.max(0, fact.text.search(pattern) - 32);
    return {source: fact.source, text: fact.text.slice(offset, offset + 100)};
  };
  const requirements = [];
  const add = (id, goal, fact, checks, methods = [], leads = []) => {
    if (!fact) return;
    requirements.push({ id, goal, source: fact.source, evidence: fact.text.slice(0, 100),
      suggestedChecks: checks, methods, leads });
  };
  const arm = find(/机械臂|机械手|机器人手臂|机器人关节|robot(?:ic)? arm|manipulator/i);
  const shaft = find(/传动轴|转轴|关节轴|轴系|轴强度/);
  const impact = find(/冲击(?:载荷|负荷|工况|或突变|下|力)|(?:载荷|负荷|负载).{0,6}(?:冲击|突变|突增|骤变)|重复冲击|单次冲击|冲击$/);
  const variable = find(/变幅|分级载荷|多级载荷/);
  const repeated = find(/重复冲击|反复冲击|冲击次数/);
  const rod = find(/杆件|杆结构|连杆|梁结构/);
  const motor = find(/电机|电动机|电驱动/);
  const servo = find(/交流伺服/);
  const electric = motor || !find(/气动|液压|气缸|油缸|手动驱动|纯机械驱动/);
  add('impact', '冲击峰值与载荷谱', impact,
    ['区分单次冲击与重复冲击，核对作用点、方向、峰值、持续时间与频次来源', '把最不利载荷传给受力件和驱动校核', '受冲击的接合面若采用螺栓连接，一并核对螺栓组载荷、预紧力、强度和防松措施'],
    [], [repeated && 'D05-C05', rod && 'A06-004', 'V7-J02-R3-01-008']);
  if (!impact) add('duty', '动载荷与工作循环', find(/载荷谱|负载谱|反复启停|频繁换向|动载荷|循环载荷/),
    ['核对载荷历程、工作循环、采样与换算依据'], ['V7-J02-R3-01-008']);
  add('strength', '危险截面与强度校核', find(/(?<!疲劳|抗拉|屈服|材料)强度|危险截面|承受冲击|应力校核|承载能力校核/),
    ['从作用点追溯受力路径和危险截面', '用截面尺寸、材料许用值与峰值应力给出裕量，说明适用的强度准则'],
    [], [shaft && 'V3-L02-006', 'V1-A05-005']);
  add('life', '疲劳与寿命校核', find(/疲劳|(?<!磨损|润滑)寿命(?:校核|验算|计算|要求|目标|设计|评估|验证)|循环寿命|耐久性/),
    ['核对循环次数和载荷谱，区分疲劳、磨损和额定寿命', '依据材料或部件数据核验寿命与安全裕量'],
    [], [variable && 'D03-04', repeated && 'D05-C05', 'D01-01']);
  add('drive', '驱动与传动匹配', find(/驱动(?:器|与传动|选型|系统|方案|匹配|与结构)|传动(?:与驱动|选型|方案|系统|匹配)|电机选型|电动机选型|减速器选型/),
    ['从工作循环、运动和负载推导峰值与持续需求', '按实际驱动形式核对速比、效率、惯量与额定能力，选型结果回算负载',
      '按实有部件逐级核对电机、减速器、联轴器与关节轴的接口和验收依据。先初算轴径再选轴承，选定后回代校核'],
    [], [arm && electric && 'V5-C04-005', servo && 'V5-B04-018', motor && 'V5-A05-002', find(/减速器|减速机/) && 'V5-B04-031']);
  add('accuracy', '定位精度与误差预算', find(/定位精度|重复定位|一般定位|精密定位|绝对定位|定位能力|定位与承载|轮廓精度|误差预算|测量精度|定位误差|公差分配/),
    ['区分准确度与重复性，核对基准、误差传递和验收方法', '涉及轴孔配合与形位公差时，统一要素清单、配合代号与基准，避免两题分别定值'], [], [arm && 'V5-C01-003', 'D03-012']);
  add('stiffness', '刚度与变形校核', find(/刚度|挠度|变形校核/),
    ['由载荷、支承边界和截面核对变形，传递至定位或接口验收'], [], [arm && 'V5-C01-016', rod && 'V1-A05-013']);
  add('toolInterface', '工具接口与末端载荷', find(/带工具|工具接口|工具安装|末端接口|末端执行器接口|末端工具/),
    ['核对安装基准、连接方式与工作净空', '工具质量、重心和作业反力须进入上游负载模型', '核对载荷路径中各安装座、座孔和法兰的实体归属及尺寸来源']);
  const freeInterface=facts.some(f=>f.source==='inputs.scopeInterface'&&!f.negative&&/全新设计|接口可自定/.test(f.text));
  add('interface', '安装接口与约束', find(freeInterface?/安装空间受限|安装空间有限|受限安装空间/:
    /沿用现有|沿用既有|已有安装|安装孔位|安装空间受限|安装空间有限|受限安装空间/),
    ['核实沿用条件、安装基准、外形净空与装配干涉']);
  add('hold', '失电保持与防回驱', find(/失电.*保持|断电.*保持|断电制动|停机保持|防坠|防回驱|不允许回退/),
    ['区分停车与保持，按实际载荷核对失电后的受力路径与保持能力'], [], ['V3-O06-001']);
  add('wear', '磨损寿命与维护', find(/磨损寿命|磨损率|耐磨性/),
    ['核对接触副、材料、润滑、工作循环与允许磨损量，明确检修判据']);
  add('thermal', '温度监测与热边界', find(/温度监测|温度闭环|测温|温度报警|热变形校核/),
    ['核对温度范围、测点、热源和验收条件，区分监测与闭环控制']);
  add('contact', '接触限制与夹持', find(/非接触搬运|仅边缘接触|只能接触边缘|不能夹压/),
    ['核对允许接触区、受力方向和工件损伤风险，按实际限制排除不适用的末端方案']);
  add('freedom', '构型与自由度', find(/自由度|构型选择/),
    ['按位置、姿态与约束核实所需独立运动'], ['V5-C01-006', 'V5-C02-004']);
  add('reach', '工作空间与带载可达性', find(/工作空间|可达范围|可达性|作业半径/),
    ['按实际作用点和工况区分几何可达、姿态与带载范围'], ['V5-C01-008']);

  // Preserve checks already emitted by the scope and specialty rules. These
  // are still review obligations, even where an index search returns a hit.
  for (const key of plan.requiredChecks ?? []) {
    if (requirements.some(r => r.source === 'inputs.' + key)) continue;
    const input = baseline.inputs?.[key];
    const answer = input?.source?.messageId ? input.value : null;
    const goal = typeof answer === 'string' && answer.trim() ? answer.slice(0, 60) : key;
    add(key, goal, { source: 'inputs.' + key, text: goal }, ['核对适用边界、验收指标与证据来源']);
  }
  for (const spec of plan.specialtyChecks ?? []) {
    add('specialty.' + spec.subject, spec.subject, { source: 'specialtyChecks', text: spec.topic || spec.subject },
      [spec.topic || '核对专项工况和验证办法']);
  }
  for (const [index, topic] of (plan.reviewTopics ?? []).entries()) {
    if (!(plan.specialtyChecks ?? []).some(spec => spec.topic === topic))
      add('review.' + index, topic, { source: 'reviewTopics', text: topic }, [topic]);
  }
  // A general method for the assembly cannot certify either component's
  // geometry. Keep their evidence gaps independent, even after a match.
  if(plan.specialtySearchRequired||plan.expanded&&(baseline.modelScope||!plan.selected.some(c=>c.layer==='按需设计'))){
    const title=baseline.requirement?.text?.trim()??'';
    const parts=title.length<=70&&!/[，。；,;!！?？\n]|无需|不需要|不使用|不用|不含|排除|禁止|取消/.test(title)?
      [...new Set(title.split(/以及|与|及其?|、|(?<!饱|混|温)和/).map(t=>t.trim()).filter(t=>t.length>=2&&t.length<=32))]:[];
    const targets=parts.length>=2&&parts.length<=4?parts:plan.specialtySearchRequired&&!requirements.length?
      [parts.length===1?parts[0]:'专项机构']:[];
    for(const [index,part] of targets.entries()){
      add('modelScope.'+index,part+'的建模依据',{source:'requirement',text:title},
        ['核对实际尺寸、接口、运动约束与参数出处，缺少专项依据时标明缺口']);
    }
  }
  return requirements;
}

export function cardEligibility(plan, db, canInspect) {
  const blocked = new Set([...(plan.pending ?? []), ...(plan.excluded ?? []), ...(plan.alternatives ?? [])].map(c => c.id));
  return id => {
    const card = db.cards.get(id);
    return card && !blocked.has(id) && canInspect(id) && !db.paused.has(id) &&
      !db.unresolved.has(id) && !db.cycles.has(id) && card.use !== '仅参考' &&
      !(plan.negativeTerms ?? []).some(term => term && (id === term || card.title.includes(term)));
  };
}

// An alternative never changes the original guide or grants an extra card.
export function bindInputSources(guide,raw,tasks){
  const byId=new Map(tasks.map(t=>[t.id,t]));
  for(const row of raw){
    if(row.inputSources===undefined)continue;
    const task=byId.get(row.id),refs=guide?.[row.id]?.references??[];
    const seen=new Set();
    if(!task||!Array.isArray(row.inputSources)||row.inputSources.length>refs.length||row.inputSources.some(r=>{
      if(!refs.includes(r?.reference)||seen.has(r.reference))return true;
      seen.add(r.reference);
      return typeof r.basis!=='string'||r.basis.trim().length<8||r.basis.length>900||r.basis.includes('\uFFFD')||
        !(r.from==='self'||task.dependencies.some(d=>d.cardId+'.'+d.field===r.from&&d.unit===r.unit));
    }))throw Object.assign(Error('ROUTE_INPUT_SOURCE_INVALID: '+row.id),{problemId:row.id,
      missingPath:'parameters.problems[id='+row.id+'].inputSources',
      hint:'逐项登记原卡 reference、from（self 或已声明的直接上游 题号.字段）、上游 unit 与可复核的等价推导 basis，交独立审核。'});
    if(row.inputSources.length)task.inputSources=row.inputSources.map(({reference,from,unit,basis})=>({
      reference,from,...(from==='self'?{}:{unit}),basis,status:'pending_review'}));
  }
}

// Numeric results can remain unconsumed even when an earlier method card is connected.
export function reviewSignals(tasks,model,requirements=[]){
  if(!model?.parts)return [];
  const rows=tasks.filter(t=>t.id!=='dsh-cad-handoff');
  const refs=new Set([...model.parts.flatMap(p=>Object.values(p.dimensions??{})),...(model.checks??[]).map(c=>c.basis)]);
  for(const t of rows)for(const d of t.dependencies??[])refs.add(d.cardId+'.'+d.field);
  const signals=[];
  for(const row of rows){
    const unused=(row.outputs??[]).filter(o=>o.unit!=='text'&&!refs.has(row.id+'.'+o.key));
    const terminal=unused.filter(o=>/margin|safetyfactor|utilization|liferatio|裕量|安全系数|利用率/i.test(o.key));
    if(terminal.length)signals.push({id:row.id,kind:'endpoint',fields:terminal.map(o=>o.key+':'+o.unit),
      check:'最终量未被消费，核对是否应作为 modelChecks.basis，不能只挂中间量。'});
  }
  const topics=rows.map(t=>t.problem+' '+t.method).join('。');
  for(const [pattern,check] of [
    [/螺栓|螺钉|定位销/,'区分定位与承载，核对连接受力、预紧或挤压、载荷变化的上游依据。'],
    [/滚动轴承|轴承选型|回转支承/,'核对实际载荷、动静额定值、寿命与适用的样本来源。'],
    [/疲劳|循环寿命/,'区分方法、应力历程、曲线及修正依据、寿命计算和最终判据。'],
    [/带传动|链传动|传动链/,'核对传力路径、各级效率与峰值工况，逐级落实强度和寿命。']
  ])if(pattern.test(topics))signals.push({kind:'component',check});
  if(requirements.some(r=>r.id==='toolInterface')){
    const forces=rows.flatMap(r=>r.outputs.filter(o=>/^(?:k|m)?N$/.test(o.unit)).map(o=>r.id+'.'+o.key));
    signals.push({kind:'toolInterface',forces,check:'分别核对自重、作业反力及作用点到刚度、强度和验收的取数方向与单位。'});
  }
  return signals;
}

// A reference may be satisfied transitively or by a different method.
// Surface missing links for review without imposing another approval step.
export function inputSourceGaps(guide,rows,focus=rows) {
  if(!guide)return [];
  const byId=new Map(rows.map(c=>[c.id,c])),gaps=[];
  for(const {id} of focus){
    const refs=guide[id]?.references;
    if(!refs?.length)continue;
    const upstream=new Set([id]);
    for(const key of upstream)for(const d of byId.get(key)?.dependencies??[])upstream.add(d.cardId);
    const missing=refs.filter(ref=>!upstream.has(ref));
    if(missing.length){
      const alternatives=byId.get(id)?.inputSources?.filter(r=>missing.includes(r.reference));
      gaps.push({id,missing,inputs:guide[id].inputs,...(alternatives?.length?{alternatives}:{})});
    }
  }
  return gaps;
}

// Rebuild associations from the current plan. matchedIds is a review index,
// never a verdict or a source of authority for the next revision.
export function syncRequirementCoverage(opt, problems, model, {reviewedIds=[]}={}) {
  const tasks=(problems??[]).filter(p=>p?.id&&p.id!=='dsh-cad-handoff');
  const known=new Set(opt?.requirements?.map(r=>r.id));
  const errors=[];
  const report=(p,id,why)=>{
    errors.push({error:'PROJECT_REQUIREMENT_INVALID: '+p.id,problemId:p.id,requirementId:id,
      missingPath:'parameters.problems[id='+p.id+'].requirementIds',fields:known.has(id)?['requirementIds','checks']:['requirementIds'],
      hint:p.id+' → '+id+' '+why});
  };
  for(const p of tasks)for(const id of p.requirementIds??[])if(!known.has(id))
    report(p,id,'需求不存在或已失效。请从该题 requirementIds 移除此项。当前可用 '+([...known].join('、')||'无')+'。');
  const byId=new Map(tasks.map(p=>[p.id,p]));
  const references=d=>byId.get(d.cardId)?.outputs?.some(o=>o.key===d.field&&o.unit===d.unit);
  const checked=new Set((model?.checks??[]).filter(c=>typeof c?.criterion==='string'&&c.criterion.trim()).map(c=>c.basis));
  const requirements=(opt?.requirements??[]).map(r=>{
    const linked=new Set();
    // Catalogue matches survive only while the reviewed method is in the plan.
    const methods=opt.selectedCards?.filter(c=>c.coverage?.includes(r.goal)).map(c=>c.id)??r.matchedIds??[];
    for(const id of methods)if(byId.get(id)?.expertCard||byId.has(id)&&reviewedIds.includes(id))linked.add(id);
    const key=r.source?.startsWith('inputs.')?r.source.slice(7):undefined;
    const scoped=new Set((model?.checks??[]).filter(c=>key&&c.scopeKey===key).map(c=>c.basis));
    // A label alone cannot prove applicability. Require a specific check
    // that names both the requirement and an output used by model acceptance.
    const proven=new Map();
    for(const p of tasks)for(const c of p.checks??[]){
      if(typeof c?.criterion!=='string')continue;
      const terms=c.criterion.split(/[^\w-]+/);
      if(terms.includes(r.id)&&p.outputs?.some(o=>terms.includes(o.key)&&checked.has(p.id+'.'+o.key))){
        const match=r.suggestedChecks?.some(t=>t&&c.criterion.includes(t));
        proven.set(p.id,proven.get(p.id)||match||false);
      }
    }
    const unassigned=!linked.size&&!tasks.some(p=>p.requirementIds?.includes(r.id));
    const anchors=tasks.filter(p=>{
      if(!p.outputs?.length||!p.checks?.length)return false;
      if(proven.get(p.id)&&(unassigned||p.requirementIds?.includes(r.id)))return true;
      const named=r.goal&&p.problem?.includes(r.goal);
      if(p.requirementIds?!p.requirementIds.includes(r.id):p.id!==r.id&&!named)return false;
      return p.outputs.some(o=>scoped.has(p.id+'.'+o.key))||p.checks.some(c=>
        r.goal&&c.criterion?.includes(r.goal)||key&&c.criterion?.split(/[^\w-]+/).includes(key));
    });
    for(const p of anchors)linked.add(p.id);
    // A method supplied by another problem must actually consume a declared
    // field of that provider. The aggregate CAD handoff cannot serve as proof.
    const providers=new Set(tasks.filter(p=>linked.has(p.id)).flatMap(p=>(p.dependencies??[])
      .filter(references).map(d=>d.cardId)));
    // Only one real edge from an acceptance anchor. Do not make the
    // outcome depend on task order or propagate to arbitrary descendants.
    const consumers=tasks.filter(p=>proven.has(p.id)&&(unassigned||p.requirementIds?.includes(r.id))&&
      p.dependencies?.some(d=>linked.has(d.cardId)&&references(d)));
    for(const p of consumers)linked.add(p.id);
    for(const p of tasks)if(p.requirementIds?.includes(r.id)&&!linked.has(p.id)){
      if(providers.has(p.id)&&p.checks?.length){linked.add(p.id);continue;}
      const basis=p.outputs?.map(o=>p.id+'.'+o.key).find(ref=>checked.has(ref));
      report(p,r.id,'缺少「'+r.goal+'」的验收或直接供数依据。'+
        (key&&basis?'若该输出确为验收项，请核实 modelChecks 中 '+basis+' 并按原 part+basis 填 scopeKey="'+key+'" 和真实判据。':'')+
        '或在 checks.criterion 引用 '+(key||r.goal)+' 并说明实际核验条件。若仅为背景题，仅移除本题 requirementIds 中的 '+r.id+'，保留其他关联。');
    }
    return {...r,matchedIds:[...linked]};
  });
  if(errors.length)throw Object.assign(Error(errors[0].error),{...errors[0],errors});
  if(!known.size)return opt;
  const goals=new Set(requirements.map(r=>r.goal));
  const select=(prior,covered)=>[...new Set([...(prior??[]).filter(g=>!goals.has(g)),
    ...requirements.filter(r=>Boolean(r.matchedIds.length)===covered).map(r=>r.goal)])];
  return {...opt,requirements,covered:select(opt.covered,true),uncovered:select(opt.uncovered,false)};
}

export function planEngineeringCoverage(baseline, plan, db, canInspect,topics=[]) {
  const selected = new Map(plan.selected.map(card => [card.id, card]));
  const eligible = cardEligibility(plan, db, canInspect);
  const requirements = engineeringRequirements(baseline, plan).map(({ methods, leads, ...goal }) => {
    const matchedIds = methods.filter(id => {
      const card = selected.get(id);
      return card?.sha256 && card.why && card.exclusionCheck && eligible(id);
    });
    const candidateIds = matchedIds.length ? [] : [...methods, ...leads].filter(id =>
      id && !selected.has(id) && eligible(id)).slice(0, 2);
    return { ...goal, matchedIds, candidateIds };
  });
  const selection = optimizeCardSelection({
    goals: requirements.map(r => r.goal), requiredIds: [...selected.keys()],
    candidates: [...selected.values()].map(card => ({
      id: card.id, layer: card.layer, cost: card.layer === '按需设计' ? 1.2 : 1,
      coverage: requirements.filter(r => r.matchedIds.includes(card.id)).map(r => r.goal)
    }))
  });
  // Rank the whole review, not just the first tool page. Multiple candidates
  // for one requirement may cover different methods or exclusion conditions.
  const leads = new Map();
  const sources=Object.entries(plan.inputGuide??{}).flatMap(([id,guide])=>{
    const references=guide.references?.filter(ref=>!selected.has(ref)&&eligible(ref))??[];
    return references.length?[{goal:id+' 的输入来源',candidateIds:references,priority:3}]:[];
  });
  for (const {candidateIds, goal,priority=1} of [...sources,...requirements,...topics]) {
    for (const [rank, id] of candidateIds.entries()) {
      if(selected.has(id)||!eligible(id))continue;
      if (!leads.has(id)) leads.set(id, { id, coverage: [], priority: priority - rank });
      const lead=leads.get(id);
      lead.priority=Math.max(lead.priority,priority-rank);
      if(!lead.coverage.includes(goal))lead.coverage.push(goal);
    }
  }
  const ranked = optimizeCardSelection({
    goals: [...selection.uncovered,...sources.map(r=>r.goal),...topics.map(r=>r.goal)], candidates: [...leads.values()]
  }).selected;
  const direct=new Set([...requirements,...sources,...topics.filter(t=>t.direct)].flatMap(r=>r.candidateIds));
  const review=[...new Set([...ranked,...direct])].filter(id=>leads.has(id))
    .sort((a,b)=>Number(direct.has(b))-Number(direct.has(a)));
  const readingHints = review.map(id => {
    const {title, layer, trigger, exclude,up=[]} = db.cards.get(id);
    const prerequisites=up.filter(ref=>!selected.has(ref));
    return {id, title, layer, for:leads.get(id).coverage,trigger: trigger?.slice(0, 80), exclude: exclude?.slice(0, 80),
      ...(prerequisites.length?{prerequisites}: {})};
  });
  return { ...selection, requirements, optionalRecommendations:review.slice(0,4), readingHints,...(topics.length?{topics}:{}),
    ...(plan.expanded&&baseline.modelScope&&baseline.scopeFirst!==false?{dispositionIds:review.filter(id=>direct.has(id))}:{}),
    complete: selection.complete && !sources.length && !topics.length && plan.selected.some(card => card.layer === '按需设计') &&
      !plan.questions?.length && !plan.pending?.length &&
      !plan.alternatives?.length && !plan.requiredReview?.length && !plan.specialtySearchRequired };
}
