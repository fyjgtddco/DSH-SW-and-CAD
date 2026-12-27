const clean = value => typeof value === 'string' && Boolean(value.trim());
const key = value => clean(value) && /^[a-zA-Z][\w-]{0,63}$/.test(value) &&
  !['constructor', 'prototype', '__proto__'].includes(value);
// 【2026-12-20 · BUG-001 修复】错误不再只有裸错误码：
//   第三参数 hint 说明「哪个字段/哪条规则不满足、应当怎么改」。error 文案保持原样以兼容旧断言，
//   tool.execute 会把 hint 随回执一起返回，worker 不需要再靠猜错误码反复试错。
const need = (ok, code, hint) => {
  if (!ok) {
    const error = Error(code);
    if (hint) error.hint = hint;
    throw error;
  }
};
const scales = [
  {mm:1, cm:10, m:1000, in:25.4},
  {N:1, kN:1000},
  {Pa:1, kPa:1000, MPa:1e6, GPa:1e9},
  {'N·mm':1, 'N·m':1000, 'N*mm':1, 'N*m':1000},
  {g:1, kg:1000},
  {'°':1,'′':1/60,'″':1/3600},
];

export const reviewAreas = ['function', 'performance', 'risk', 'interfaces'];
export const conditionGroups = ['functions','operatingConditions','boundaries','acceptance'];

// ══ 【2026-12-19 · BUG-007 修复】选项上限从 8 收紧到 4 ══════════════════════
// 现场（机械臂任务「主用途」题）：插件给了 6 个选项，DSH 宿主的 ask_user_question
//   弹窗在选项数 ≥5 时会把最下方那个「自定义填空」输入区顶出可视范围/压在选项行下面，
//   用户既看不到也点不到，只能被迫选预设项。
// 结论：宿主弹窗的选项区高度是按 ≤4 行设计的；选项 ≥5 就吃掉自定义输入区。
// 处理：插件侧统一限制 2–4 个选项。需要第 5 种可能时，靠宿主自带的「自定义」填空表达，
//   不再由插件枚举——这样既不丢表达能力，也不会把填空区挤掉。
// 是非题固定使用 是/否/未知（未知可在基线阶段延后，不能自拟同义词）。
export const MAX_OPTIONS = 4;
export function fieldOptions(options, unit, name = '') {
  if (unit === 'yes-no') return ['是','否','未知'];
  need(Array.isArray(options) && options.length >= 2,
    'PROJECT_FIELD_OPTIONS_REQUIRED: ' + name,
    `inputs 字段 ${name} 缺少 options：每个 inputs 项必须带 2–4 个具体、互斥、可直接采用的候选答案（推荐项放首位）；文本字段用具体事实，数值字段写可换算的数值并可带单位。`);
  need(options.length <= MAX_OPTIONS,
    'PROJECT_FIELD_OPTIONS_TOO_MANY: ' + name + '（最多 ' + MAX_OPTIONS + ' 个，多余候选留给宿主「自定义」填空）',
    `inputs 字段 ${name} 给了 ${options.length} 个选项，最多只能 ${MAX_OPTIONS} 个；请精简为 2–4 个，其余留给宿主「自定义」填空。`);
  const labels = options.map(option => typeof option === 'string' ? option : option?.label);
  need(labels.every(clean) && distinct(labels.map(label => label.trim())),
    'PROJECT_FIELD_OPTIONS_INVALID: ' + name,
    `inputs 字段 ${name} 的 options 必须全部是非空字符串且互不重复。`);
  const cleanLabels = labels.map(label => label.trim());
  // 数值题的可选项必须是可直接换算的数值（可带单位），不能是“待核实”这类非数值标签；
  // 否则真人选了也过不了 measured()/userValue() 的数值校验。
  if (!['text','yes-no'].includes(unit)) need(cleanLabels.every(label =>
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:\s*\S+)?$/i.test(label)),
    'PROJECT_FIELD_OPTIONS_NUMERIC_REQUIRED: ' + name,
    `inputs 字段 ${name} 的 unit=${JSON.stringify(unit)} 是数值单位，其 options 必须全部写成可直接换算的数值（可带单位，如 "50 mm"、"2 个"，或纯数字），不能写“待核实/待定”等文字。`);
  return cleanLabels;
}

export function field(spec, input = false) {
  const reasons = [];
  if (!key(spec?.key)) reasons.push('key 必须是字母开头、仅含字母数字/下划线/连字符的英文标识');
  if (!clean(spec?.unit)) reasons.push('unit 必须是非空字符串：文本字段用 "text"，无量纲数值用 "1"，其余用具体单位（如 mm、N、个）');
  if (input && !clean(spec?.question)) reasons.push('inputs 项必须带非空 question 文字');
  if (spec?.min !== undefined && !Number.isFinite(spec.min)) reasons.push('min 必须是有限数字');
  if (spec?.max !== undefined && !Number.isFinite(spec.max)) reasons.push('max 必须是有限数字');
  if (spec?.min !== undefined && spec?.max !== undefined && Number.isFinite(spec.min) && Number.isFinite(spec.max) && spec.min > spec.max) reasons.push('min 不能大于 max');
  if (spec?.unit === 'text' && (spec?.min !== undefined || spec?.max !== undefined)) reasons.push('unit 为 "text" 时不能带 min/max');
  need(!reasons.length, 'PROJECT_FIELD_INVALID: ' + spec?.key,
    reasons.length ? `${input ? 'inputs' : 'outputs'} 字段 ${JSON.stringify(spec?.key)} 不合法：${reasons.join('；')}。` : undefined);
  const {key: name, unit, min, max, question} = spec;
  const options = input ? fieldOptions(spec.options, unit, name) : undefined;
  return {key:name, unit, min, max, ...(input ? {question, options, required:true} : {})};
}

export function measured(value, unit, spec) {
  if (spec.unit === 'yes-no') {
    need(unit === 'yes-no' && ['是','否'].includes(value), 'PROJECT_CONDITION_UNCONFIRMED: ' + spec.key);
    return value;
  }
  if (spec.unit === 'text') {
    need(unit === 'text' && clean(value), 'PROJECT_INPUT_VALUE_REQUIRED: ' + spec.key);
    return value;
  }
  const scale = scales.find(group => Object.hasOwn(group, unit) && Object.hasOwn(group, spec.unit));
  need(unit === spec.unit || scale, 'PROJECT_UNIT_MISMATCH: ' + spec.key + ' / ' + spec.unit);
  const converted = scale && unit !== spec.unit
    ? Number((value * scale[unit] / scale[spec.unit]).toPrecision(15)) : value;
  need(Number.isFinite(value) && Number.isFinite(converted), 'PROJECT_NUMBER_REQUIRED: ' + spec.key);
  need((spec.min === undefined || converted >= spec.min) && (spec.max === undefined || converted <= spec.max),
    'PROJECT_OUT_OF_RANGE: ' + spec.key + ' / ' + spec.unit);
  return converted;
}

export function userValue(answer, spec) {
  if (['text','yes-no'].includes(spec.unit)) return measured(answer, spec.unit, spec);
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(.*)$/i.exec(answer.trim());
  need(match, 'PROJECT_NUMBER_REQUIRED: ' + spec.key);
  // 选择题的数值选项可以写带单位的 "28 cm"，也可以写纯数字 "28"；纯数字按字段声明的单位解释。
  return measured(Number(match[1]), match[2] || spec.unit, spec);
}

function distinct(values) {
  return new Set(values).size === values.length;
}

// Only an explicit, complete upstream reference can replace an input. A plain
// {key,unit} remains a baseline input even if another task uses the same key.
export function normalizeDependencyInputs(row) {
  if(!Array.isArray(row?.inputs)||!Array.isArray(row.dependencies))return row;
  const ref=x=>key(x?.cardId)&&key(x.field)&&clean(x.unit)&&
    Object.keys(x).every(k=>['cardId','field','unit'].includes(k));
  const refs=row.inputs.filter(ref);
  return refs.length?{...row,inputs:row.inputs.filter(x=>!ref(x)),dependencies:[...refs,...row.dependencies]}:row;
}

// Keep the actual operand keys. Only strip role markers and the declared
// unit, never a component/axis identifier or a substring of another word.
function metricName({field,unit}) {
  let metric=field.replace(/([a-z0-9])([A-Z])/g,'$1_$2').toLowerCase().replace(/-/g,'_');
  const suffix=unit.toLowerCase().replace(/[·*]/g,'');
  if(metric.endsWith('_'+suffix))metric=metric.slice(0,-suffix.length-1);
  return metric.replace(/^(?:(?:max|min|actual|required|target|rated|allowable|working|nominal|available)_)+/,'')
    .replace(/^torque_total$/,'torque');
}

export function problem(spec) {
  spec=normalizeDependencyInputs(spec);
  const missing = [];
  if (!key(spec?.id)) missing.push('id（字母开头的英文标识）');
  else if (['baseline','route','route-options','route-screen','dsh-design-audit','dsh-math','dsh-coding','dsh-cad-handoff','final-review'].includes(spec.id)) missing.push(`id（${spec.id} 是插件保留名，请改用自定英文 id）`);
  if (!clean(spec?.problem)) missing.push('problem（非空文字，说明要解决什么）');
  if (!clean(spec?.method)) missing.push('method（非空文字，说明采用的方法）');
  if (!Array.isArray(spec?.inputs)) missing.push('inputs（数组，可为空 []）');
  if (!Array.isArray(spec?.outputs) || !spec.outputs.length) missing.push('outputs（非空数组，每项 {key,unit}）');
  if (!Array.isArray(spec?.dependencies)) missing.push('dependencies（数组，可为空 []）');
  if (!Array.isArray(spec?.checks) || !spec.checks.length) missing.push('checks（非空数组，每项 {id,criterion}）');
  if(missing.length){
    const e=Error('PROJECT_PROBLEM_INVALID: '+spec?.id);
    e.hint=`题目 ${JSON.stringify(spec?.id)} 缺少必填项或形状不符：${missing.join('；')}。`;
    e.fields=missing.map(item=>item.split('（')[0]);
    throw e;
  }
  const inputs = spec.inputs.map(x => field(x, true)), outputs = spec.outputs.map(x => field(x));
  const reserved = outputs.filter(x => ['cadSpec','rooms'].includes(x.key)).map(x => x.key);
  const badUnit = outputs.filter(x => x.unit === 'yes-no').map(x => x.key);
  const duplicateInputs = inputs.map(x => x.key).filter((k, i, a) => a.indexOf(k) !== i);
  const duplicateOutputs = outputs.map(x => x.key).filter((k, i, a) => a.indexOf(k) !== i);
  const fieldHint = reserved.length
    ? `题目 ${spec.id} 的 outputs 使用了保留键 ${reserved.join('、')}：cadSpec/rooms 只能由插件在路线末尾自动追加的 dsh-cad-handoff 题产出，不能作为自编题目的输出。请改名为普通字段（如 axisMap、testPlan、designSummary 等）；若本次明确排除制造级 CAD 交接（例如只交付仿真程序），请在 parameters.cardDecisions.excluded 登记 {"cardId":"dsh-cad-handoff","decision":"...","reason":"..."}。`
    : badUnit.length
      ? `题目 ${spec.id} 的 outputs ${badUnit.join('、')} 的 unit 不能是 "yes-no"；outputs 只支持具体单位或 "text"/"1"。`
      : duplicateInputs.length ? `题目 ${spec.id} 的 inputs key 重复：${[...new Set(duplicateInputs)].join('、')}。`
        : duplicateOutputs.length ? `题目 ${spec.id} 的 outputs key 重复：${[...new Set(duplicateOutputs)].join('、')}。` : undefined;
  need(distinct(inputs.map(x => x.key)) && distinct(outputs.map(x => x.key)) &&
    !outputs.some(x => ['cadSpec','rooms','yes-no'].includes(x.key) || x.unit==='yes-no'), 'PROJECT_PROBLEM_FIELDS: ' + spec.id, fieldHint);
  const dependencies = spec.dependencies.map(d => {
    need(key(d?.cardId) && key(d.field) && clean(d.unit), 'PROJECT_DEPENDENCY_INVALID: ' + spec.id,
      `题目 ${spec.id} 的 dependencies 每项必须写成 {cardId,field,unit} 且三者都是非空合法标识；当前项=${JSON.stringify(d)}。`);
    return {cardId:d.cardId, field:d.field, unit:d.unit};
  });
  const checks = spec.checks.map(check => {
    need(key(check?.id) && clean(check.criterion), 'PROJECT_CHECK_INVALID: ' + spec.id,
      `题目 ${spec.id} 的 checks 每项必须写成 {id,criterion}：id 为字母开头的英文标识，criterion 为非空验收判据。`);
    return {id:check.id, criterion:check.criterion};
  });
  need(distinct(dependencies.map(d => d.cardId + '.' + d.field)) &&
    distinct(checks.map(x => x.id)), 'PROJECT_DUPLICATE_CHECK_OR_DEPENDENCY: ' + spec.id,
    `题目 ${spec.id} 的 dependencies（cardId.field）或 checks.id 有重复，请去重。`);
  const role = spec.role==='math' ? (spec.rule==='compare'?'analyst':'programmer') : spec.role ?? 'design';
  need(['design','programmer','analyst'].includes(role), 'PROJECT_ROLE_INVALID',
    `题目 ${spec.id} 的 role=${JSON.stringify(role)} 不合法：problems 里只允许 design（设计取舍）、math（单项算术或 rule=compare 比较，兼容 programmer、analyst）。独立复核 review 由插件自动追加，不要写进 problems；最终交付用的 CAD 汇总题 dsh-cad-handoff 也由插件自动追加。`);
  const task = {id:spec.id, problem:spec.problem, method:spec.method, inputs, outputs, dependencies, checks,
    role, source:'经人工确认的本项目需求'};
  if (role === 'programmer') {
    if (spec.rule==='spurDistance') {
      const teeth=inputs.length ? inputs : dependencies.slice(0,2);
      const mod=dependencies.at(-1);
      need(teeth.length===2 && teeth.every((f,i)=>(f.key??f.field)==='z'+(i+1) && f.unit==='1') &&
        outputs.length===1 && outputs[0].unit==='mm' && dependencies.length===(inputs.length?1:3) &&
        mod.cardId==='V2-H01-003' && mod.field==='module' && mod.unit==='mm',
        'CARD_SPUR_OPERANDS_REQUIRED',
        '中心距计算按顺序依赖 z1、z2（单位 1）、V2-H01-003.module（mm），输出一个 mm 中心距。');
      return {...task,rule:spec.rule,source:'标准直齿中心距，须核对已选啮合路线与独立依据'};
    }
    const count=inputs.length+dependencies.length;
    need(['convert','sum','difference'].includes(spec.rule) && outputs.length === 1 &&
      (spec.rule==='sum' ? count>=2 : count===(spec.rule==='convert'?1:2)) &&
      [...inputs,...dependencies,...outputs].every(item=>!['text','yes-no'].includes(item.unit)),
      'PROJECT_CALCULATION_RULE_REQUIRED',
      `题 ${spec.id} 当前 rule=${JSON.stringify(spec.rule)}，操作数 ${count} 个，输出 ${outputs.length} 个。仅限数值，输出 1 个。rule 选 convert（1 项）、sum（至少 2 项）、difference（2 项 A−B），直齿中心距用 spurDistance。设计结论用 role:"design"。`);
    task.rule = spec.rule;
    task.source = 'DSH arithmetic v1 / ' + spec.rule;
    for (const operand of [...inputs,...dependencies]) measured(1, operand.unit, {key:spec.id+'.'+outputs[0].key,unit:outputs[0].unit});
  }
  if (role === 'analyst') {
    // ══ 【2026-12-25 第二轮 · BUG-09 修复】旧 hint 把四条形式规则整段罗列，不指出本次究竟哪条不满足；
    //   现场 reachSum.reachRadius 与 V5-C01-008.targetReachRadius 字段名不同、结果也尚未产出，
    //   但 hint 末尾只说「没有两个可比结果」，planner 只能盲改 dependencies 数量。现在逐条给出实际失败原因。
    const why=[];
    if (inputs.length) why.push(`inputs 必须为空数组 []，当前有 ${inputs.length} 项`);
    if (![2,4].includes(dependencies.length)) why.push(`dependencies 必须为 2 项或 4 项，当前 ${dependencies.length} 项`);
    if (outputs.length !== 1) why.push(`outputs 必须恰好 1 个，当前 ${outputs.length} 个`);
    if (dependencies.length >= 2) {
      const [a,b]=dependencies;
      if (a.field !== b.field) {
        const metric=metricName(a);
        if(!metric||metric!==metricName(b)||spec.compareAs!=='difference')
          why.push(`前两项指标字段名不同：${a.cardId}.${a.field} 与 ${b.cardId}.${b.field}。`+
            (metric&&metric===metricName(b)?'同量异名请在本题加 compareAs:"difference"，按 B−A 排列（如需求、能力）':'指标不一致，请核对物理量与轴号，不能只按单位相同进行比较'));
      }
      if(spec.compareAs!==undefined){
        if(spec.compareAs!=='difference')why.push('compareAs 仅支持 difference（B−A）');
        else task.compareAs=spec.compareAs;
      }
      if (a.unit !== b.unit) why.push(`前两项单位不同：${a.field}:${a.unit} 与 ${b.field}:${b.unit}，必须同单位`);
      if (['text','yes-no'].includes(a.unit)) why.push('comparison 指标单位不能是 text 或 yes-no');
      if (outputs.length === 1 && a.unit !== 'text' && outputs[0].unit !== a.unit) why.push(`输出 ${outputs[0].key}:${outputs[0].unit} 的单位必须与依赖指标单位 ${a.unit} 相同`);
    }
    need(!why.length, 'PROJECT_COMPARABLE_RESULTS_REQUIRED',
      `analyst 题 ${spec.id} 校验失败，实际原因：${why.join('；')}。`);
    if (dependencies.length === 4) {
      const [first,second,left,right] = dependencies;
      need(left.field === right.field && left.unit === right.unit && !['text','yes-no'].includes(left.unit) &&
        first.cardId === left.cardId && second.cardId === right.cardId && first.field !== left.field && second.field !== right.field,
        'PROJECT_SENSITIVITY_PAIR_REQUIRED',
        `analyst 题 ${spec.id} 带 4 个依赖时：第 3、4 项必须是同一自变量字段同单位（顺序为变化前、变化后），且分别属于第 1、2 项的两个方案题，自变量字段名不能与指标字段名相同。`);
    }
  }
  return task;
}

export function requirements(parameters) {
  const missing = [];
  const forbidden = [];
  if (!parameters || typeof parameters !== 'object') missing.push('parameters 对象');
  else {
    if (Object.hasOwn(parameters,'problems')) forbidden.push('problems（编排是 2.1 route 阶段的事，范围基线不能包含 problems）');
    if (!clean(parameters.depth)) missing.push('depth（非空字符串，如 "full"/"CAD"）');
    for (const group of conditionGroups) {
      if (!Array.isArray(parameters[group]) || !parameters[group].length || !parameters[group].every(clean)) missing.push(`${group}（非空字符串数组）`);
    }
  }
  // ══ 【2026-12-25 第二轮 · BUG-04 修复】旧 hint 把「多了 problems」和「缺字段」混在同一句
  //   「缺少或形状不符」里，读的人先去找缺项。现在拆成「不允许包含的字段」与「缺失/形状不符」两段。
  need(!missing.length && !forbidden.length, 'PROJECT_BASELINE_INCOMPLETE',
    (forbidden.length || missing.length) ? [
      ...(forbidden.length ? [`parameters 不允许包含的字段：${forbidden.join('；')}。`] : []),
      ...(missing.length ? [`parameters 缺失或形状不符的字段：${missing.join('；')}。`] : []),
      forbidden.length ? '请删除上述不允许的字段' + (missing.length ? '并补齐缺失字段后重新提交。' : '后直接重新提交（不需要改其他字段）。') : '请补齐上述字段后重新提交。',
    ].join('') : undefined);
  return Object.fromEntries([...conditionGroups,'depth'].map(name=>[name,parameters[name]]));
}

export const ROUTE_BUDGET=40;
// Read usable edges even when another field on the same row is invalid.
// Only back edges on the active DFS path are cycles, never their consumers.
export function dependencyCycleHint(rows,requiredOnly=false) {
  const graph=new Map(rows.filter(c=>key(c?.id)).map(c=>[c.id,new Set()]));
  for(const c of rows)if(graph.has(c?.id)&&Array.isArray(c.dependencies))
    for(const d of c.dependencies)graph.get(d?.cardId)?.add(c.id);
  const visited=new Set(),path=[],positions=new Map(),rings=new Map();
  function visit(id) {
    visited.add(id);positions.set(id,path.length);path.push(id);
    for(const next of graph.get(id)){
      if(positions.has(next)&&!rings.has(next))rings.set(next,[...path.slice(positions.get(next)),next]);
      else if(!visited.has(next))visit(next);
    }
    positions.delete(id);path.pop();
  }
  for(const id of graph.keys())if(!visited.has(id))visit(id);
  if(!rings.size)return;
  return [...rings.values()].map(ring=>'环路径：'+ring.join(' → ')+'。').join('')+
    '箭头表示后者依赖前者。'+(requiredOnly?'必选卡本身成环，请复核选卡及卡库前置关系，不可删去必选依赖。':
    '每个环至少断开一条非必选依赖边，改用独立上游初值，再在下游校核终值。');
}

export function routePlan(problems, confirmed, modelUses=new Set(), limit=ROUTE_BUDGET, required=[]) {
  need(Array.isArray(problems) && problems.length, 'PROJECT_ROUTE_REQUIRED',
    'route/2.1 的 parameters 必须是 {problems:[...]}，problems 为非空数组。');
  need(problems.length<=limit,'ROUTE_CAPACITY_EXCEEDED',
    '合并后共 '+problems.length+' 题，上限 '+limit+' 题，至少合并 '+(problems.length-limit)+' 题。');
  problems=problems.map(normalizeDependencyInputs);
  // ══ 【2026-12-25 第二轮 · BUG-11 修复】per-problem 校验聚合：先把每道题的 problem() 校验全部跑完，
  //   收集所有不合格题目的错误，而不是第一题出错就抛，让总控一轮看到所有坏题。
  const plan = [];
  const perProblem = [];
  for (const [i,raw] of problems.entries()) {
    try { plan.push(problem(raw)); }
    catch (e) {
      const path='parameters.problems['+i+']';
      perProblem.push({error:String(e.message),problemId:raw?.id,missingPath:e.fields?path+'.'+e.fields[0]:path,
        ...(e.fields?{fields:e.fields}:{}),...(e.hint?{hint:String(e.hint)}:{})});
    }
  }
  if(!perProblem.length&&!plan.some(task=>task.role==='design'))perProblem.push({
    error:'PROJECT_DESIGN_REQUIRED',hint:'problems 里至少要有 1 个 role:"design" 的设计取舍题。'});
  const invalidIds=new Set(perProblem.map(e=>e.problemId));
  const index = new Map(plan.map(p => [p.id, p]));
  const length=f=>['mm','cm','m','in'].includes(f.unit);
  const produces=d=>index.get(d.cardId)?.outputs.some(o=>o.key===d.field&&o.unit===d.unit);
  const graph=new Map(problems.filter(p=>key(p?.id)).map(p=>[p.id,new Set(
    Array.isArray(p.dependencies)?p.dependencies.filter(d=>key(d?.cardId)).map(d=>d.cardId):[])]));
  for(const {owner,target} of required)graph.get(owner)?.add(target);
  const ancestors=new Map();
  function upstreamOf(id){
    if(ancestors.has(id))return ancestors.get(id);
    const upstream=new Set([id]);
    for(const next of upstream)for(const parent of graph.get(next)??[])upstream.add(parent);
    ancestors.set(id,upstream);
    return upstream;
  }
  // Candidate producers must be actual outputs and cannot consume the task,
  // even indirectly. A missing card is different from a misspelled field.
  function candidates(owner,accept){
    return plan.filter(t=>!upstreamOf(t.id).has(owner)).flatMap(t=>t.outputs.filter(o=>accept(o,t))
      .map(o=>t.id+'.'+o.key+':'+o.unit));
  }
  const inputUnits = new Map(Object.entries(confirmed).map(([name, row]) => [name, row.unit]));
  // ══ 【2026-12-26 · 机械臂任务 20261226_175022_BAEE38D7 · BUG-009 修复】一次报全 ═══════════
  //   旧实现每个阶段都「先抛先停」：字段/依赖 → 未登记依赖 → 未消费结果，前一类不通过后一类根本不跑。
  //   现场 2.1 连续 9 次 STEP_ROUND_LIMIT，就是修好 A 报 B、修好 B 报 C 的逐项暴露循环。
  //   现在：一次提交把所有阶段都跑完，收集全部违规项到 errors[]，hint 汇总全部可操作改法；
  //   error 仍是第一项（兼容既有断言）。case='all' 时全部收集完后统一抛出。
  const allErrors = [...perProblem];
  const pushErrors = list => { if (list.length) allErrors.push(...list); };
  let undeclaredFirst = null;
  const fieldErrors = [];
  for (const p of plan) {
    for (const f of p.inputs) {
      try {
        need(!inputUnits.has(f.key) || inputUnits.get(f.key) === f.unit, 'PROJECT_INPUT_UNIT_CONFLICT: ' + f.key,
          `inputs 字段 ${f.key} 的单位 ${f.unit} 与已确认输入/其他题同名输入的单位 ${inputUnits.get(f.key)} 冲突，请统一单位或改用不同的 key。`);
        if (Object.hasOwn(confirmed, f.key)) measured(confirmed[f.key].value, confirmed[f.key].unit, f);
        inputUnits.set(f.key, f.unit);
      } catch (e) { fieldErrors.push({error:String(e.message),...(e.hint ? {hint:String(e.hint)} : {}),category:'field'}); }
    }
    for (const [i,d] of p.dependencies.entries()) {
      if(invalidIds.has(d.cardId))continue;
      if(produces(d))continue;
      const known=index.has(d.cardId);
      const allowedValues=candidates(p.id,(o,t)=>known?t.id===d.cardId:o.unit===d.unit);
      fieldErrors.push({error:'PROJECT_DEPENDENCY_INVALID: '+p.id+' / '+d.cardId+'.'+d.field,category:'field',
        problemId:p.id,missingPath:`parameters.problems[id=${p.id}].dependencies[${i}]`,received:d,allowedValues,
        hint:(known?'字段或单位错误。':d.cardId+' 不在当前题目中。')+
          (allowedValues.length?'按 {cardId,field,unit} 选实际使用的上游输出，见 allowedValues。':'无可接入的输出。')+
          '若缺来源，先给独立上游题补相应输出，勿从下游反取。'});
    }
  }
  // V5-C01-008 数值边界必须有几何输入，题序排列正确也无法从关节数推出长度。
  const workspace=index.get('V5-C01-008');
  if(workspace?.outputs.some(f=>length(f)&&/radius|reach|workspace|range|span/i.test(f.key))&&
    !workspace.inputs.some(length)&&!workspace.dependencies.some(d=>length(d)&&produces(d))){
    const allowedValues=candidates(workspace.id,length);
    fieldErrors.push({error:'PROJECT_WORKSPACE_GEOMETRY_REQUIRED: '+workspace.id,category:'field',problemId:workspace.id,
      missingPath:'parameters.problems[id='+workspace.id+'].dependencies',allowedValues,
      hint:(allowedValues.length?'从 allowedValues 核对长度来源。':'当前没有可用的上游长度。')+
        '若缺几何，先在独立上游设计题声明初选连杆长度、工具偏距等实际尺寸，再用 dependencies 绑定。终值与载荷在下游复核。'});
  }
  pushErrors(fieldErrors);
  // ══ 【2026-12-20 · BUG-002 修复】编排文本声明了前置、dependencies 却没有登记 ══════
  // 现场（task 20261220_154814_2FFA2504 route v1）：
  //   trajectoryDesign 的 problem/method 明写「消费 armConfig 的 configType 与 dof 作为几何前提」，
  //   但该题 dependencies=[] → orderProblems 只按 dependencies 拓扑，把它排在 armConfig 之前派发，
  //   设计工程师拿不到 configType/dof，只能 support 退回，白白废掉一轮求解（baselineVersion 1→2）。
  // 处理：检测两种「声明消费」信号，任一命中却未登记对应前置卡 → 拒绝编排并给出错误码：
  //   (a) 文本以消费语义提到前置题 id：消费/依赖/读取/取自/依据/引用/基于…<id>，或反引号/带引号 id，
  //       或 id 后紧跟「的/给出的/提供的/产出的」输出；
  //   (b) 以消费语义提到前置题的输出字段名：消费/输入/字段/参数…configType，或反引号字段、cardId.field 形式。
  // 纯顺带提及（如「与 armConfigDesign 不同，本方案……」）不视为声明，避免把普通行文误判成依赖。
  const consumption = '(?:消费|依赖|读取|取自|来自|引用|调用|继承|依据|输入|输出|字段|参数|使用|采用|对照|结合)';
  const pronoun = '(?:的|所给|给出的|提供的|产出|输出|选定|确定|已给)';
  const proseCheck = (prose, other, outKey = null) => {
    if(!prose.includes(other.id)&&(!outKey||!prose.includes(outKey)))return false;
    const id = other.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const idPattern = new RegExp(
      `${consumption}[^\\n]{0,24}?([^A-Za-z0-9_-])${id}([^A-Za-z0-9_-])` + `|` +
      `[\`"'「『（(]${id}[\`"'」』）)]` + `|` +
      `([^A-Za-z0-9_-])${id}[\\s]?${pronoun}`
    );
    // “速度上限由 B 单独输出”只说明分工。移除这一次提及，其余消费声明和字段引用照常检查。
    const references=prose
      .replace(new RegExp('(?:另由\\s*'+id+'\\s*|由\\s*'+id+'\\s*(?:另行|单独|独立))(?:输出|计算|校核|核算|处理|给出|出)','g'),'')
      .replace(new RegExp('(?:无需|不再|不必|不)(?:依赖|读取|引用|采用|使用|消费)\\s*'+id+'(?![A-Za-z0-9_.．-])','g'),'')
      .replace(new RegExp('(?:作为|供给?)\\s*'+id+'(?![A-Za-z0-9_-])[^，。；、\\n.．]{0,32}?(?:依据|来源|使用|校核|选型)','g'),
        clause=>/(?:读取|取自|依赖|引用|采用|来自|调用)/.test(clause)?clause:'');
    // “不得替代 B 的校核”划定责任范围，“作为…的来源”说明输出去向。
    const inputs=references.replace(new RegExp('(?:不得|不能|不可|并非|不)(?:代替|替代)\\s*'+id+'(?=的|所做|[，。；、\\s]|$)','g'),'')
      .replace(/(?:作为[^，。；\n]{1,120}的(?:上游取值)?来源|供\s*[A-Za-z][\w-]*(?:\s*(?:与|和|、)\s*[A-Za-z][\w-]*)*\s*的[^，。；\n]{1,22}校核)/g,clause=>/(?:读取|取自|依据|依赖|输入|使用|消费|来自|引用|调用|[.．])/.test(clause)?clause:'');
    if (idPattern.test(inputs)) return true;
    if (!outKey) return false;
    const key = outKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fieldPattern = new RegExp(
      `${consumption}[^\\n]{0,24}?(?:${id}[\\.．]|[^A-Za-z0-9_-])${key}(?:$|[^A-Za-z0-9_-])` + `|` +
      `[\`"']${key}[\`"']` + `|` +
      `${id}[\\.．]${key}`
    );
    return fieldPattern.test(inputs)||new RegExp(id+'[.．]'+key).test(prose);
  };
  // 声明消费未登记依赖：聚合全部命中项，避免改一条又撞下一条。
  const undeclaredErrors = [];
  const sharesInput=(a,b,source)=>a?.dependencies.some(d=>(!source||d.cardId===source)&&
    b?.dependencies.some(e=>e.cardId===d.cardId&&e.field===d.field&&e.unit===d.unit));
  for (const p of plan) {
    // Suppress just the description of a fan-out already proved by the graph.
    // Keep other references, including any explicit reads in the same sentence.
    const prose = [p.problem, p.method].filter(Boolean).join('\n')
      .replace(/(?:使|让)\s*([\w-]+)\s*的\s*(\w+)\s*[与和]\s*([\w-]+)\s*的\s*(\w+)\s*(?:引用|共用|使用)同一(?:份)?清单/g,
        (part,a,x,b,y)=>sharesInput(index.get(a),index.get(b),p.id)&&
          index.get(a).outputs.some(o=>o.key===x)&&index.get(b).outputs.some(o=>o.key===y)?'':part)
      .replace(/[与和]\s*([\w-]+)\s*(?:共用同一份?|同)清单/g,
        (part,id)=>sharesInput(p,index.get(id))?'':part);
    if (!prose) continue;
    const declared = new Set(p.dependencies.map(d => d.cardId));
    for (const other of plan) {
      if (other.id === p.id || declared.has(other.id)) continue;
      if (proseCheck(prose, other)) {
        undeclaredErrors.push(`PROJECT_DEPENDENCY_UNDECLARED: ${p.id} 文本声明消费 ${other.id}，但 dependencies 未登记；` +
          `请在 ${p.id}.dependencies 补上 ${other.id} 的输出字段（${other.outputs.map(o => o.key + ':' + o.unit).join(', ')}）`);
        continue;
      }
      for (const out of other.outputs) {
        // 过短的通用词只在明确带前置题 id 前缀（cardId.field）时才算字段引用；否则一律不据以报错。
        const shortGeneric = out.unit === 'text' && out.key.length < 5;
        if (shortGeneric && !new RegExp(`${other.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\.．]${out.key}`).test(prose)) continue;
        if (proseCheck(prose, other, out.key)) {
          undeclaredErrors.push(`PROJECT_DEPENDENCY_UNDECLARED: ${p.id} 文本声明消费 ${other.id} 的输出字段 ${out.key}，` +
            `但 dependencies 未登记 ${other.id}.${out.key}；请补登记（字段 ${out.key}，单位 ${out.unit}）`);
          break;
        }
      }
    }
  }
  if (undeclaredErrors.length) {
    // 【2026-12-26 · 机械臂任务 BUG-006/009】每条未登记依赖附上可直接照抄的 dependencies 条目形状。
    const withShape = undeclaredErrors.map(x => {
      const m = /^PROJECT_DEPENDENCY_UNDECLARED: (\S+) 文本声明消费 (\S+?)(?: 的输出字段 (\S+?))?，/.exec(x);
      if (!m) return {error:x, category:'dependency'};
      const [, owner, otherId, field] = m;
      const other = index.get(otherId);
      if(upstreamOf(otherId).has(owner)){
        const fix=owner+' 反向读取 '+otherId+' 会成环。先用独立初值，终值对照放到下游。若只说明供下游使用，请明确流向并去掉反向取数表述。';
        return {error:x.split('；')[0],problemId:owner,category:'dependency',fix,hint:fix};
      }
      // 明确到字段时只补该字段；只提到题号时补该题全部输出。
      const outs = field ? [field] : (other?.outputs ?? []).map(o => o.key);
      const shapes = outs.map(k => {
        const out = other?.outputs.find(o => o.key === k);
        return `{cardId:"${otherId}",field:"${k}",unit:"${out?.unit ?? '<单位>'}"}`;
      });
      return {error:x, category:'dependency',problemId:owner,
        fix: `请在 ${owner}.dependencies 补登记：${shapes.join('、')}`,
        patch: {id: owner, dependencies: outs.map(k => {
          const out = other?.outputs.find(o => o.key === k);
          return {cardId: otherId, field: k, unit: out?.unit ?? '<单位>'};
        })}};
    });
    undeclaredFirst = withShape[0];
    pushErrors(withShape);
  }
  // 无下游的结果题：聚合全部未被依赖的计算/比较题，而不是只报第一道。
  // 只有紧接着执行 modelPlan 完整校验的建模路线才可提供直接消费的输出。
  // A malformed comparison can still name its operands correctly. Avoid
  // suggesting deletion of a real producer while that consumer is repaired.
  const unused = plan.filter(task=>task.role !== 'design' && !problems.some(item=>item?.id!==task.id&&
    Array.isArray(item?.dependencies)&&item.dependencies.some(dep=>dep?.cardId===task.id&&produces(dep)))
    && !task.outputs.some(out=>modelUses.has(task.id+'.'+out.key)));
  if (unused.length) {
    // ══ 【2026-12-26 · BUG-09 修复】不再只说“没人用”，给出未消费输出、可挂靠的候选下游题与补法 ══
    const tail=t=>String(typeof t==='string' ? t : (t?.id??'')).split(/[_-]/).filter(x=>x.length>=3).pop()??'';
    const tokens=t=>new Set([t.id,...t.outputs.map(o=>o?.key),String(t.problem??''),String(t.method??'')]
      .flatMap(x=>String(x??'').split(/[\s，。；、,.;:()（）]+/)).flatMap(x=>x.split(/[_-]/)).filter(x=>x&&x.length>=3));
    const candidatesFor=t=>{
      const mine=tokens(t);
      // 上游题再消费本题会成环，不能建议为下游。
      const upstream=upstreamOf(t.id);
      return plan.filter(o=>!upstream.has(o.id) && (!unused.includes(o)||plan.indexOf(o)>plan.indexOf(t))).map(o=>{
        const theirs=tokens(o); let shared=0;
        for(const x of mine) if(theirs.has(x)) shared++;
        return {id:o.id,role:o.role,shared};
      }).sort((a,b)=>b.shared-a.shared || (tail(a.id).length-tail(b.id).length)).slice(0,5);
    };
    const lines=unused.map(t=>{
      const outs=t.outputs.map(o=>`${o.key}:${o.unit}`).join(', ');
      const cands=candidatesFor(t);
      const first=cands[0];
      return `· ${t.id}（role=${t.role}）未消费输出：${outs}（或去掉这道多余题）。`+
        (cands.length
          ? `候选下游：${cands.map(c=>`${c.id}${c.shared?`[共享词×${c.shared}]`:''}`).join('、')}；`+
            `核实确实使用该结果并满足算术规则后，可在 ${first.id} 的 dependencies 补登记 {cardId:"${t.id}",field:"${t.outputs[0]?.key??'<输出字段>'}",unit:"${t.outputs[0]?.unit??'<单位>'}"}`+
            (t.outputs.length>1?`（该题还输出 ${t.outputs.slice(1).map(o=>o.key).join('、')}，按需一并登记）`:'')+'。'
          : '当前无可直接连接的下游。核实该结果是否用于 modelChecks，或删去多余题目。');
    });
    const unusedHint=`${unused.length===1?'题目 '+unused[0].id:`本次共有 ${unused.length} 道计算/比较题`}的结果没有任何下游题依赖：\n`+
      lines.join('\n')+
      (unused.length>1?'\n可按题增量修正，使用 validate_route 核对。':'');
    pushErrors(unused.map(t => ({error:'PROJECT_UNUSED_RESULT: '+t.id,category:'unused',problemId:t.id,
      missingPath:'parameters.problems[].dependencies',hint:'将真实使用该结果的下游依赖按 {cardId,field,unit} 登记，或在 modelChecks.basis、零件尺寸引用该输出。无实际用途时删题。',
      unusedOutputs:t.outputs.map(o=>({key:o.key,unit:o.unit})),candidateDownstream:candidatesFor(t)})));
    allErrors.unusedHint = unusedHint;
    allErrors.unusedFirst = 'PROJECT_UNUSED_RESULT: '+unused[0].id;
  }
  const cycle=dependencyCycleHint(problems);
  if(cycle)allErrors.push({error:'PROJECT_DEPENDENCY_CYCLE',hint:cycle,category:'dependencyCycle'});
  if (allErrors.length) {
    // 一次报全：error 保持第一项的错误码（字段/依赖 → 未登记依赖 → 未消费结果），
    // hint 汇总所有阶段的全部违规项与可操作改法，errors 带全部结构化条目。
    const first = allErrors[0];
    const e = Error(first.error ?? String(first));
    e.missingPath=first.missingPath;
    e.allowedValues=first.allowedValues;
    const hints = [];
    if(perProblem.length)hints.push((perProblem.length>1?'本次提交共 '+perProblem.length+' 道题校验不合格，可按题增量修正。':'')+
      perProblem.map(x=>x.hint||x.error).join('；'));
    if(cycle)hints.push(cycle);
    if (fieldErrors.length) hints.push('字段/依赖问题：' + fieldErrors.map(x => (x.error ?? '') + (x.hint ? ' → ' + x.hint : '')).join('；'));
    if (undeclaredErrors.length) hints.push(`文本声明消费但未登记依赖（${undeclaredErrors.length} 处）：` + allErrors.filter(x => x.category === 'dependency').map(x => `${x.error}${x.fix ? ' → ' + x.fix : ''}`).join('；'));
    if (allErrors.unusedHint) hints.push(allErrors.unusedHint);
    e.hint = hints.join('\n');
    if (first.hint&&!e.hint.includes(first.hint)) e.hint = first.hint + (e.hint ? '\n' + e.hint : '');
    e.errors = allErrors.slice();
    if (allErrors.unusedHint) e.unusedHint = allErrors.unusedHint;
    throw e;
  }
  return plan;
}

export function verifyResult(task, active, data) {
  if (task.role === 'design') {
    need(clean(data.recommendation), 'PROJECT_RECOMMENDATION_REQUIRED');
    return;
  }
  const output=task.outputs[0];
  const operands=[...task.inputs.map(input=>active.packet.inputs[input.key]),...active.dependencies];
  if (task.rule==='spurDistance') {
    const [z1,z2,m]=operands.map(item=>item.value);
    const expected=spurGeometry(z1,z2,m,active.packet.gearMode);
    const submitted=data.parameters[output.key].value;
    need(Number.isFinite(submitted) && Math.abs(submitted-expected.center)<=1e-10*Math.max(1,expected.center),
      'PROJECT_CALCULATION_MISMATCH: '+output.key);
    data.basis=[task.source,...data.basis];
    return;
  }
  // 补充资料可以随包附带，求和只取计划登记的操作数。
  const count=task.rule==='sum'?task.inputs.length+task.dependencies.length:2;
  if(task.rule==='sum')need(count>=2&&operands.length>=count,'PROJECT_CALCULATION_RULE_REQUIRED');
  const values=operands.slice(0,count).map(item=>measured(item.value,item.unit,{key:output.key,unit:output.unit}));
  const [first,second]=values;
  let expected;
  if (task.role === 'analyst' || task.rule==='compare') {
    expected=second-first;
    if (operands.length === 4) {
      const change=operands[3].value-operands[2].value;
      need(Number.isFinite(change) && change !== 0 && Number.isFinite(expected/change),
        'PROJECT_SENSITIVITY_ZERO_CHANGE');
      data.sensitivity={value:expected/change,unit:output.unit+'/'+operands[2].unit};
    }
  } else {
    expected=task.rule==='convert' ? first : task.rule==='sum' ? values.reduce((sum,v)=>sum+v,0) : first-second;
    data.basis=[task.source,...data.basis];
  }
  const submitted=data.parameters[output.key].value;
  need(Number.isFinite(expected) && Math.abs(submitted-expected) <= 1e-10*Math.max(1, Math.abs(expected)),
    'PROJECT_CALCULATION_MISMATCH: '+output.key);
}

export function spurGeometry(z1,z2,m,mode) {
  need(['external','internal'].includes(mode) && [z1,z2].every(z=>Number.isSafeInteger(z) && z>0) &&
    (mode!=='internal' || z2>z1) && Number.isFinite(m) && m>0,'CARD_SPUR_RANGE_OR_MODE');
  const d1=z1*m, d2=z2*m;
  const center=(mode==='internal' ? d2-d1 : d1+d2)/2;
  const check=m*(mode==='internal' ? z2-z1 : z2+z1)/2;
  need(Number.isFinite(center) && center>0 && Math.abs(check-center)<1e-10*Math.max(1,center),
    'CARD_SPUR_RECHECK_FAILED');
  return {d1,d2,center,unit:'mm'};
}
