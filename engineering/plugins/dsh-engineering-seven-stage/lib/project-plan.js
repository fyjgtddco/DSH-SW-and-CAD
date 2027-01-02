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
// 单位族：键为规范化后的单位（见 normalizeUnit），值为相对该族基准的倍率。
const scales = [
  {mm:1, cm:10, m:1000, km:1e6, in:25.4, μm:0.001, um:0.001},
  {N:1, kN:1000},
  {Pa:1, kPa:1000, MPa:1e6, GPa:1e9},
  {'N·mm':1, 'N·m':1000},
  {g:1, kg:1000},
  {'°':1,'′':1/60,'″':1/3600, rad:180/Math.PI},
  {ms:1, s:1000, min:60000, h:3600000},
  {w:1, kw:1000},
  {j:1, kj:1000, wh:3600, kwh:3.6e6},
  {'w/kg':1, 'kw/kg':1000},
  {'j/kg':1, 'kj/kg':1000, 'wh/kg':3600, 'kwh/kg':3.6e6},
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

// ══ 【2026-12-28 · 机械臂任务 20261228_101629_FC2A6126 · BUG-04 修复】单位比对规范化 ══════
//   现场：字段 startTimeMS 输出单位 ms，却报 PROJECT_UNIT_MISMATCH 且没有 expectedUnit/actualUnit。
//   原因：单位匹配是大小写敏感的精确字符串比较（'ms' 与 'MS'/'mS' 被当作不同符号），
//   且无量纲标记 '—'/'1'/'' 等写法不统一时也互相不认；错误只有裸错误码，没有期望/实际单位。
//   修复：比较前统一规范化（大小写、空白、上标/乘号、无量纲同义写法），并始终附带
//   expectedUnit / actualUnit / code / message 结构化字段，worker 不必再盲猜。
const DIMENSIONLESS_UNITS=new Set(['—','–','-','−','1','','none','dimensionless','无量纲','无单位','无']);
const UNIT_ALIASES=new Map([
  ['毫秒','ms'],['微秒','μs'],['秒','s'],['分钟','min'],['小时','h'],
  ['毫米','mm'],['厘米','cm'],['米','m'],['千米','km'],['公里','km'],['英寸','in'],['微米','μm'],
  ['千克','kg'],['克','g'],['牛顿','N'],['千牛','kN'],['牛','N'],
  ['兆帕','MPa'],['千帕','kPa'],['帕','Pa'],['吉帕','GPa'],
  ['度','°'],['deg','°'],['角分','′'],['角秒','″'],['弧度','rad'],
  ['牛米','N·m'],['牛·米','N·m'],['牛毫米','N·mm'],['牛·毫米','N·mm'],
  ['个','个'],['件','件'],['台','台'],['套','套'],['次','次'],['根','根'],['对','对'],['处','处'],['级','级'],
]);
export function normalizeUnit(unit) {
  if (typeof unit !== 'string') return '';
  const u = unit.trim().replace(/\s+/g, '').replace(/[⋅×*]/g, '·').replace(/²/g, '^2').replace(/³/g, '^3')
    .replace(/(^|[·/])([mkcuμ]?m|in)([23])(?=$|[·/])/gi, '$1$2^$3');
  if (DIMENSIONLESS_UNITS.has(u)) return '1';
  if (DIMENSIONLESS_UNITS.has(u.toLowerCase())) return '1';
  if (UNIT_ALIASES.has(u)) return UNIT_ALIASES.get(u);
  // 大小写不敏感：ms/MS/mS 统一为小写；但 MPa/kPa/GPa/N·m/N·mm 等带大写前缀的保持可读规范形。
  // 压力单位统一为 kPa/MPa/GPa/Pa（千前缀 k 永远小写，避免 kPa→KPa 的误规范化；兆/吉大写）。
  if (/^(?:pa|n\/m\^?2)$/i.test(u)) return 'Pa';
  const pa = /^([kKmMgG])pa$/i.exec(u);
  if (pa) return (pa[1].toLowerCase() === 'k' ? 'k' : pa[1].toUpperCase()) + 'Pa';
  if (/^kn$/i.test(u)) return 'kN';
  if (/^n[·.]?mm$/i.test(u)) return 'N·mm';
  if (/^n[·.]?m$/i.test(u)) return 'N·m';
  if (/^m\/s[²^]?2$/i.test(u)) return 'm/s²';
  if (/^rad\/s[²^]?2$/i.test(u)) return 'rad/s²';
  if (/^n$/i.test(u)) return 'N';
  // 其余单位统一小写（mm、cm、m、in、ms、s、min、h、kg、g、°、′、″、rad、μm…）。
  return u.toLowerCase();
}
export function unitsCompatible(a, b) {
  const ua = normalizeUnit(a), ub = normalizeUnit(b);
  if (ua === ub) return true;
  return Boolean(scales.find(group => Object.hasOwn(group, ua) && Object.hasOwn(group, ub)));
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
  const want = normalizeUnit(spec.unit), got = normalizeUnit(unit);
  const scale = scales.find(group => Object.hasOwn(group, got) && Object.hasOwn(group, want));
  if (got !== want && !scale) {
    const e = Error('PROJECT_UNIT_MISMATCH: ' + spec.key + ' / ' + spec.unit);
    e.code = 'PROJECT_UNIT_MISMATCH';
    e.problemId = spec.key;
    e.expectedUnit = spec.unit;
    e.actualUnit = unit;
    const familiesHint = '功率 kW 与能量 kWh、时间 s 与能量 kWh 不能互换；请核对字段含义，不要用时间单位 m 代替 s 填进时长字段。';
    e.hint = `字段 ${spec.key} 的单位不匹配：期望 ${spec.unit}（规范化 ${want}），实际收到 ${unit === undefined ? '未提供' : JSON.stringify(unit)}（规范化 ${got}）。请按期望单位提交，或改用同一量纲族内的可换算单位（如 mm/cm/m、s/ms）。`+
      (String(spec.key).includes('.')?'字段名 '+spec.key.split('.').pop()+' 已写明的单位也须与 unit 一致。':'')+familiesHint;
    throw e;
  }
  const converted = scale && got !== want
    ? Number((value * scale[got] / scale[want]).toPrecision(15)) : value;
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

// 只建议可用字段名。不能代改输入，更不能把待求量当作初值依据。
function initialKeyHint(row,confirmed,name) {
  const taken=new Set([...row.inputs,...row.outputs].map(f=>f?.key));
  for(let n=1;;n++){
    const suffix='_init'+(n===1?'':n);
    const candidate=name.slice(0,64-suffix.length)+suffix;
    if(!taken.has(candidate)&&!Object.hasOwn(confirmed,candidate))
      return name+' 与待求输出重名。仅当 '+candidate+' 有独立依据时才可作为初值，在 question 说明来源，勿只改名。';
  }
}

// 与实际下发一致。用户已确认的数据只引用，不把题内同名初值冒充真人回执。
function planInput(raw, confirmed, row, index) {
  const given=raw?.value!=null, known=key(raw?.key)&&Object.hasOwn(confirmed,raw.key);
  if(!given&&!known)return field(raw,true);
  const spec=field(raw), name=row.id+'.'+spec.key;
  if(known){
    const answer=confirmed[spec.key];
    need(clean(answer?.unit),'PROJECT_INPUT_SOURCE_INVALID: '+name,name+' 缺已确认单位。');
    const actual=measured(answer.value,answer.unit,spec);
    need(!given||raw.value===actual,'PROJECT_INPUT_VALUE_CONFLICT: '+name,
      name+' 与已确认输入冲突。仅保留 {key,unit} 引用真人回执，独立初选值另起字段名。');
    // A prior choice keeps its archived field definition after capture.
    if(!given&&raw.question&&(raw.options||raw.unit==='yes-no'))return field(raw,true);
    return {...spec,source:'confirmed'};
  }
  const reasons=[];
  if(raw.cardId||raw.field)reasons.push('cardId/field 属于上游引用');
  if(spec.unit!=='text'&&(/placeholder/i.test(spec.key)||/(?:待定|临时|未定)占位/.test(raw.question)))
    reasons.push('占位数值没有独立取值依据');
  if(![undefined,'design','设计初值','2.1 设计初值'].includes(raw.source))
    reasons.push('source='+String(raw.source).slice(0,40)+' 不是设计初值来源');
  for(const fieldName of ['question','status','evidenceStatus']){
    const pattern=fieldName==='question'?/待核|待取|未核|待查|未确认|待确认|待实测|pending|unverified/i:
      /待核|待取|未核|待实测|实测|真人|外部|pending|external|unverified/i;
    const match=pattern.exec(raw[fieldName]);
    if(match)reasons.push(fieldName+' 含“'+match[0]+'”');
  }
  if(reasons.length){
    const collision=Array.isArray(row.outputs)&&row.outputs.some(o=>o?.key===spec.key);
    throw Object.assign(Error('PROJECT_INPUT_SOURCE_INVALID: '+name),{
      missingPath:'parameters.problems[id='+row.id+'].inputs['+index+']',
      hint:name+' 的 '+reasons.join('、')+'。'+(collision?initialKeyHint(row,confirmed,spec.key):'')+
        '保留已确认的 {key,unit}，上游用 dependencies。待核值先核源，无独立依据不得代入、改名、删待核说明或移到 method。'
    });
  }
  const text=spec.unit==='text';
  const value=text&&clean(raw.value)?raw.value.trim():
    !text&&typeof raw.value==='string'&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.value.trim())
      ?Number(raw.value):raw.value;
  need(text?clean(value):Number.isFinite(value),'PROJECT_INPUT_VALUE_INVALID: '+name,
    name+' 设计初值需填'+(text?'非空文本':'有限数值')+'，取值依据写在 question 或 method。');
  measured(value,spec.unit,{...spec,key:name});
  return {...spec,value,question:clean(raw.question)?raw.question:'设计初值 '+spec.key,source:'2.1 设计初值'};
}

// 与 dispatchExecution 共用同一份 Math 预派清单，保留原字段对象供结果校验。
export const numeric=row=>(row.role??'design')==='design'&&row.id!=='dsh-cad-handoff'&&Array.isArray(row.outputs)
  ?row.outputs.filter(o=>clean(o?.unit)&&!['text','yes-no'].includes(o.unit)):[];

const nonPhysical=new Set(['1','text','yes-no','个','件','台','级','套','处','根','对','次','轴','齿','项','种','组','枚','count']);
const dimensionless=unit=>nonPhysical.has(unit)&&unit!=='text'&&unit!=='yes-no';
const descriptive=unit=>/清单|说明|字典|文本|结论|方案|枚举|时程|(?:表|图)$|^(?:string|dict(?:ionary)?|enum|list|object|bool(?:ean)?)$/i.test(unit);
const physical=f=>!nonPhysical.has(normalizeUnit(f.unit))&&!descriptive(f.unit);
const families=new Map(scales.flatMap(group=>{
  const units=Object.keys(group), base=units.find(unit=>group[unit]===1);
  return units.map(unit=>[unit,base]);
}));
function unitFamily(unit){
  const normalized=normalizeUnit(unit);
  return families.get(normalized)??normalized;
}

// 原表只为名称及单位相符的列提供依据，不得给同题其它输出放行。
function tableProvides(check,output){
  if(check?.status!=='ready')return false;
  const norm=s=>s.toLowerCase().replace(/[\s_.()（）-]/g,'');
  const key=norm(output.key),withUnit=key+norm(output.unit);
  return check.tables?.some(t=>t.columns?.some(c=>norm(c)===key||norm(c)===withUnit));
}

// 只核对明确写入等式的上游字段。局部中间量和公式中的常量不能当成其它题的输出。
function unboundOperands(equations,outputs,sources,produced){
  const available=new Set([...sources.filter(f=>!['text','yes-no'].includes(f.unit)).flatMap(f=>[f.key,f.ref]),
    ...outputs.map(o=>o.key)]);
  const local=new Map(equations.map(([,name,rhs])=>[name,rhs.trim()]));
  const missing=new Map();
  const data=outputs.filter(o=>/[÷×*/]/.test(o.context?.datum)).map(o=>[null,o.key,String(o.context.datum)]);
  for(const [,name,rhs] of [...equations,...data]){
    if(!outputs.some(o=>o.key===name))continue;
    for(const token of rhs.match(/\b[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)?/g)??[]){
      const ref=local.get(token);
      if(ref&&!/^[A-Za-z][\w-]*\.[A-Za-z][\w-]*$/.test(ref))continue;
      const operand=ref??token;
      if(available.has(operand)||!operand.includes('.')&&!produced.has(operand))continue;
      if(!missing.has(name))missing.set(name,new Set());
      missing.get(name).add(operand);
    }
  }
  return missing;
}

// 识别 method 里显式的 v=drive.speed 一类变量声明。别名区分大小写，不能重复计算同一来源。
function formulaInputs(equations,output,values){
  const symbols=new Map();
  function bind(name,source){
    symbols.set(name,symbols.has(name)&&symbols.get(name)!==source?null:source);
  }
  for(const f of values){
    bind(f.key,f.ref??f.key);
    if(f.ref)bind(f.ref,f.ref);
  }
  for(const [,name,rhs] of equations){
    const ref=rhs.trim();
    if(/^[a-zA-Z][\w-]*\.[a-zA-Z][\w-]*$/.test(ref))bind(name,symbols.get(ref));
  }
  const suffix=output.unit.normalize('NFKC').replace(/[^\w]/g,'');
  const base=suffix&&output.key.toLowerCase().endsWith(suffix.toLowerCase())?
    output.key.slice(0,-suffix.length).replaceAll('_',''):output.key;
  for(const [,name,rhs] of equations){
    if((name!==output.key&&name.replaceAll('_','')!==base)||!/[×÷*/]/.test(rhs))continue;
    const used=new Set();
    for(const [token,source] of symbols)
      if(source&&new RegExp('(?:^|[^\\w.])'+token.replace('.','\\.')+'(?![\\w.])').test(rhs))used.add(source);
    if(used.size>=2)return true;
  }
  return false;
}

// 预派工只检查能否代入，不代替后续数值复算。datum 可逐字段写出操作数，method 则常用缩写。
// 仅处理以下简单乘除及受力面积开方。返回 undefined 的其它推导沿用显式公式检查。
const quantityPairs={
  j:[['w','*','ms'],['g','*','j/kg']],
  w:[['g','*','w/kg']],
  g:[['j','/','j/kg'],['w','/','w/kg']]
};
function derivedQuantity(row,output,sources){
  const unit=unitFamily(output.unit);
  if(!Object.hasOwn(quantityPairs,unit)&&unit!=='mm')return;
  const equations=[...String(row.method??'').matchAll(/([A-Za-z]\w*)\s*[=＝]\s*([^=＝,，、;；。\n]+)/g)];
  const datum=String(output.context?.datum??'').trim();
  const single=row.outputs.length===1&&equations.length===1&&
    (equations[0][1]===output.key||/^[A-Za-z](?:_\w+)?$/.test(equations[0][1]));
  const expression=datum||(single?equations[0][2]:'');
  if(!expression)return;
  const resolve=name=>{
    const matches=sources.filter(f=>f.ref===name||f.key===name);
    if(matches.length)return matches.length===1?unitFamily(matches[0].unit):null;
    // 常规力符号和省略尾部单位的字段只在有唯一对应量时可用。
    const aliases=sources.filter(f=>{
      const suffix=f.unit.normalize('NFKC').replace(/[^\w]/g,'');
      return suffix&&f.key.startsWith(name)&&f.key.slice(name.length).toLowerCase()===suffix.toLowerCase()
        ||/^[FT]$/.test(name)&&unitFamily(f.unit)==='N';
    });
    return aliases.length===1?unitFamily(aliases[0].unit):null;
  };
  if(unit==='mm'){
    const root=/^(?:sqrt\s*|√)\(\s*(?:\d+\s*[×*]?\s*)?([A-Za-z]\w*)\s*(?:[÷/×*)]|$)/i.exec(expression);
    if(!root)return;
    const extra=expression.slice(root[0].length);
    if(!expression.includes(')')||/[÷/]\s*\(?\s*0(?![\d.])/.test(expression)||
       (extra.match(/[A-Za-z]\w*/g)??[]).some(name=>name!=='pi'&&!dimensionless(resolve(name))))return false;
    const areas=equations.filter(([,name])=>name===root[1]);
    if(areas.length===1){
      const rhs=areas[0][2];
      const ratio=/^\s*([\w.]+)\s*[÷/]\s*([\w.]+)\s*$/.exec(rhs);
      if(ratio&&resolve(ratio[1])==='N'&&resolve(ratio[2])==='Pa')return true;
    }
    return;
  }
  const factors=expression.replace(/\s+/g,'').split(/([×*÷/])/);
  const terms=[];
  let unresolved=false;
  for(let i=0;i<factors.length;i+=2){
    const name=factors[i];
    const divide=i>0&&/[÷/]/.test(factors[i-1]);
    if(divide&&Number(name)===0)return false;
    if(/^\d+(?:\.\d+)?$/.test(name))continue;
    const family=resolve(name);
    if(!family){
      if(!/^[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)?$/.test(name))return;
      unresolved=true;
      continue;
    }
    if(!dimensionless(family))terms.push({family,divide});
  }
  if(terms.length!==2){
    if(terms.length>2&&quantityPairs[unit].some(([x,,y])=>terms.some(t=>t.family===x)&&terms.some(t=>t.family===y)))return false;
    return;
  }
  const [a,b]=terms;
  for(const [left,op,right] of quantityPairs[unit]){
    if(a.family===left&&b.family===right)return !unresolved&&!a.divide&&b.divide===(op==='/');
    if(b.family===left&&a.family===right)return !unresolved&&!b.divide&&a.divide===(op==='/');
  }
}

// ponytail: 检查直接可代入的量纲和常见组合；跨量纲公式仍须在 method 点名操作数，由 Design 审核推导。
function missingQuantities(row, outputs, sources, produced) {
  const values=sources.filter(physical), prose=[row.problem,row.method].join(' ');
  const equations=[...String(row.method??'').matchAll(/(?<![\w.])([A-Za-z][\w-]*)\s*[=＝]\s*([^=＝,，、;；。\n]+)/g)];
  const unbound=unboundOperands(equations,outputs,sources,produced);
  const units=new Set(values.map(f=>unitFamily(f.unit)));
  const has=(...unitsNeeded)=>unitsNeeded.some(u=>units.has(unitFamily(u)));
  const length=has('mm'), time=has('s'), area=has('mm²','m²','cm²');
  const speed=has('m/s','mm/s'), accel=has('m/s²','mm/s²'), rate=has('Hz','r/min','rpm','rad/s');
  const force=has('N')||has('kg')&&(/重力|自重|静载/.test(prose)||accel||time&&(length||speed))
    ||has('N·m')&&length||has('Pa')&&area;
  const sizing=outputs.every(o=>unitsCompatible(o.unit,'mm'))&&
    !/计算|求解|推算|反算|校核|分配|查表|验收|限值|行程|精度|公差|误差|实测|外部/.test(prose)&&
    /设计|初选|自定|几何|构造|布置|尺寸|geometry/i.test(prose);
  const budget=/(?:精度|误差|公差).{0,16}(?:分配|预算)|(?:分配|预算).{0,16}(?:精度|误差|公差)/.test(prose);
  const target=f=>/accuracy|precision|repeatability|error|tolerance|allowance|budget|target|goal|limit|total|requirement|精度|准确度|重复性|误差|公差|目标|总指标/i.test([f.key,f.question].join(' '));
  const missing=new Set();
  let lengthOutput;
  for(const output of outputs){
    const unit=unitFamily(output.unit);
    if(unbound.has(output.key)){
      missing.add(output.key+' 公式的上游操作数 '+[...unbound.get(output.key)].join('、'));
      continue;
    }
    // 分项预算不能拿同单位的几何尺寸冒充目标。线量与角量互换还需独立的折算长度。
    if(/budget/i.test(output.key)||budget&&['mm','°'].includes(unit)){
      if(!values.some(f=>target(f)&&unitsCompatible(f.unit,output.unit))&&
        !(unit==='°'&&values.some(f=>target(f)&&unitsCompatible(f.unit,'mm'))&&
          values.some(f=>!target(f)&&unitsCompatible(f.unit,'mm'))))missing.add('同量纲总目标或允许偏差');
      continue;
    }
    // 这里只核对派工所需的操作数。待求量的同单位猜值不构成来源，计算仍由下游复核。
    const stiffness=/^k?n\/(?:mm|m)$/.test(unit)&&/stiff|spring(?:rate|constant)|刚度|弹簧常数/i.test(output.key+' '+prose);
    if(unit==='rad/s²'||stiffness){
      if(values.some(f=>unitFamily(f.unit)===unit&&f.source!=='2.1 设计初值'))continue;
      if(unit==='rad/s²'){
        if(time&&has('°','rad/s','deg/s','°/s','rpm','r/min'))continue;
        missing.add(output.key+'（'+output.unit+'）需角位移或角速度和对应时长，注明运动规律及单位换算');
      }else{
        const lengths=values.filter(f=>unitFamily(f.unit)==='mm');
        const displacement=lengths.some(f=>/deflect|displacement|deformation|extension|compression|挠度|位移|变形量/i.test(f.key+' '+(f.question??''))&&
          !/allow|limit|target|budget|tolerance|permissible|required|许用|允许|容许|要求|目标|限值/i.test(f.key+' '+(f.question??'')));
        const dimension=re=>lengths.some(f=>re.test(f.key+' '+(f.question??'')));
        const span=dimension(/span|length|跨距|长度|悬臂长/i);
        const modulus=values.some(f=>unitFamily(f.unit)==='Pa'&&
          (/modulus|young|elastic|模量/i.test(f.key+' '+(f.question??''))||/^E(?:MPa|GPa)?$/.test(f.key)));
        const section=has('mm⁴','mm^4','m⁴','m^4','cm⁴','cm^4')||
          dimension(/diameter|dia(?:mm)?\b|直径/i)&&(!dimension(/outer|外径/i)||dimension(/inner|wall|thick|内径|壁厚/i))||
          dimension(/width|breadth|宽度/i)&&dimension(/height|thick|高度|厚度/i);
        if(has('N')&&displacement||modulus&&span&&section)continue;
        missing.add(output.key+'（'+output.unit+'）需力和对应的实际位移，或材料弹性模量、截面与跨距。许用位移只能用来定要求');
      }
      continue;
    }
    const derived=derivedQuantity(row,output,sources);
    if(derived===false){
      missing.add(output.key+' 可代入且量纲正确的公式，请核对操作数和乘除方向');
      continue;
    }
    if(units.has(unit))continue;
    if(unit==='ms'&&(length&&(speed||accel)||rate))continue;
    if(unit==='mm'&&(sizing||time&&(speed||accel)))continue;
    if(unit==='N'&&force)continue;
    if(unit==='N·mm'&&(force&&length||has('kg·m²')&&has('rad/s²')||has('W','kW')&&rate))continue;
    if(unit==='Pa'&&force&&(area||length)&&/应力|压强|压力/.test(prose)&&!/屈服|弹性模量|材料/.test(prose))continue;
    if(['mm^2','m^2','cm^2'].includes(unit)&&length)continue;
    if(['r/min','rpm','hz','rad/s'].includes(unit)&&(time||rate||speed&&length))continue;
    if(['m/s','mm/s','m/s²','mm/s^2'].includes(unit)&&time&&(length||speed||accel))continue;
    if(['w','kw'].includes(unit)&&(has('V')&&has('A')||has('J','kJ')&&time||force&&speed||has('N·m')&&rate||
      has('kg')&&has('J/(kg·K)','kJ/(kg·K)')&&has('K','℃','°C')&&time))continue;
    // 非内置公式只能解释明确写入等式左边的那一项，不能给同题其它输出兜底。
    if(derived??formulaInputs(equations,output,values))continue;
    if(unit==='mm')lengthOutput??=output;
    missing.add(({ms:'时间或节拍',mm:'长度或行程',N:'力或可推算载荷的工况量','N·mm':'转矩或力与力臂'})[unit]??output.unit+' 的定量依据');
  }
  return {missing:[...missing],lengthOutput};
}

// 求和保留文本前置的派工顺序和来源校验，只有声明为 text 的依赖不参加算术。
const sumContext=(rule,d)=>rule==='sum'&&d?.unit==='text';
const arithmeticOperands=({inputs,dependencies,rule})=>[...inputs,...dependencies.filter(d=>!sumContext(rule,d))];

// 只信实际进包的输入和直接上游的真实输出，题面示例、卡号、间接依赖不能提供参数。
export function dispatchInputGaps(rows,confirmed={}, {focus,lookupChecks=[]}={}) {
  const tasks=rows.filter(r=>key(r?.id)).map(normalizeDependencyInputs);
  const byId=new Map(tasks.map(t=>[t.id,t])), gaps=[];
  const produced=new Set(tasks.flatMap(t=>Array.isArray(t.outputs)?t.outputs.map(o=>o?.key):[]));
  const review=focus&&new Set(focus.map(t=>t.id??t));
  const tables=new Map(lookupChecks.map(c=>[c.cardId,c]));
  for(const row of tasks){
    if(row.id==='dsh-cad-handoff'||review&&!review.has(row.id))continue;
    const explicit=['math','analyst','programmer'].includes(row.role);
    const outputs=(explicit&&Array.isArray(row.outputs)?row.outputs:numeric(row)).filter(o=>key(o?.key)&&clean(o.unit));
    const issue=(code,hint,path='inputs')=>gaps.push({code,error:code+': '+row.id,problemId:row.id,
      missingPath:'parameters.problems[id='+row.id+'].'+path,hint});
    const labels=outputs.filter(o=>descriptive(o.unit));
    if(labels.length)issue('PROJECT_FIELD_INVALID',labels.map(o=>o.key+':'+o.unit).join('、')+
      ' 是描述性输出。文本用 unit:"text"，可代入数值另列字段和物理单位，并同步下游依赖。','outputs');
    const sources=[];
    for(const [i,f] of (Array.isArray(row.inputs)?row.inputs:[]).entries()){
      try{
        const input=planInput(f,confirmed,row,i);
        if(!Object.hasOwn(confirmed,input.key)&&input.value===undefined)
          issue('PROJECT_INPUT_SOURCE_INVALID',input.key+' 尚无真人确认，不能在派工时索要设计值。','inputs['+i+']');
        else if(input.value!==undefined&&outputs.some(o=>o.key===input.key))
          issue('PROJECT_INPUT_SOURCE_INVALID',initialKeyHint(row,confirmed,input.key),'inputs['+i+']');
        else sources.push(input);
      }catch(e){issue(e.message.split(':')[0],e.hint||e.message,'inputs['+i+']');}
    }
    for(const [i,d] of (Array.isArray(row.dependencies)?row.dependencies:[]).entries()){
      const upstream=byId.get(d?.cardId);
      const f=upstream&&upstream!==row&&Array.isArray(upstream.outputs)
        &&upstream.outputs.find(o=>key(o?.key)&&o.key===d.field&&clean(o.unit)&&o.unit===d.unit);
      if(!f)issue('PROJECT_DEPENDENCY_INVALID',row.id+' 未接入有效上游 '+d?.cardId+'.'+d?.field+':'+d?.unit+
        '，请核对题号、输出名和原单位。','dependencies['+i+']');
      else if(!explicit||!sumContext(row.rule,d))sources.push({...f,ref:d.cardId+'.'+d.field});
    }
    const quantities=outputs.filter(o=>physical(o)&&!tableProvides(tables.get(row.id),o));
    if(!outputs.length||!explicit&&!quantities.length)continue;
    let missing,lengthOutput;
    if(explicit){
      // 比较灵敏度的后两个自变量及齿数不与目标同量纲。
      const operands=row.rule==='spurDistance'?sources.slice(-1):
        row.rule==='compare'||row.role==='analyst'?sources.slice(0,2):sources;
      missing=operands.length&&operands.every(f=>!['text','yes-no'].includes(f.unit)&&unitsCompatible(f.unit,outputs[0].unit))
        ?[]:['与输出同量纲的数值操作数'];
    }else ({missing,lengthOutput}=missingQuantities(row,quantities,sources,produced));
    if(missing.length){
      const lengthHint=lengthOutput?'待求 '+lengthOutput.key+'（'+lengthOutput.unit+'）。'+
        (sources.length?'已接入 '+sources.slice(0,3).map(f=>(f.ref??f.key)+'（'+f.unit+'）').join('、')+'，仍缺定量依据。':'')+
        'outputs 的 value 不能充当操作数。若允许自主初选，独立基准可用 inputs:[{key,unit,value,question}]，question 写明依据，后续复核。无需索要设计尺寸。':'';
      issue('PROJECT_MATH_INPUTS_REQUIRED',
        row.id+' 将派 Math，缺'+missing.join('、')+'。'+lengthHint+'用 dependencies 绑定上游实际字段，已确认条件用 inputs:[{key,unit}]。在 method 写明输出与操作数的推导关系，勿把待求值填回输入。');
      gaps.at(-1).fields=['dependencies','inputs','method'];
    }
  }
  return gaps;
}

const reservedProblems=new Set(['baseline','route','route-options','route-screen','dsh-design-audit','dsh-math','dsh-coding','dsh-cad-handoff','final-review']);
export const validProblemId=id=>key(id)&&!reservedProblems.has(id);

// 元数只依赖声明的字段，不能因某个输入尚未核源而少算一个操作数。
function arithmeticHint(spec) {
  const {id,rule,inputs,dependencies,outputs}=spec;
  const operands=arithmeticOperands(spec),count=operands.length;
  const invalid=[...operands,...outputs].filter(f=>['text','yes-no'].includes(f?.unit)).map(f=>f.key??f.cardId+'.'+f.field);
  if(['convert','sum','difference'].includes(rule)&&outputs.length===1&&
    (rule==='sum'?count>=2:count===(rule==='convert'?1:2))&&!invalid.length)return;
  const context=inputs.length+dependencies.length-count;
  const note=context?'另有 '+context+' 项文本前置，仅作依据，不参与求和。':'';
  const wrong=invalid.length?'非数值字段：'+invalid.join('、')+'。':'';
  return `题 ${id} 当前 rule=${JSON.stringify(rule)}，操作数 ${count} 个，输出 ${outputs.length} 个。${note}${wrong}仅限数值，输出 1 个。rule 选 convert（1 项）、sum（至少 2 项）、difference（2 项 A−B），直齿中心距用 spurDistance。自定义公式用 role:"design" 并写明操作数和推导关系。`;
}

export function problem(spec,confirmed={}) {
  spec=normalizeDependencyInputs(spec);
  const missing = [];
  if (!key(spec?.id)) missing.push('id（字母开头的英文标识）');
  else if (reservedProblems.has(spec.id)) missing.push(`id（${spec.id} 是插件保留名，请改用自定英文 id）`);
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
  const inputs = spec.inputs.map((x,i)=>planInput(x,confirmed,spec,i)), outputs = spec.outputs.map(x => {
    const out=field(x), ctx=x.context;
    if(ctx===undefined)return out;
    const known=v=>clean(v)&&!/^(?:待定|待核|占位|未知|未定|TBD|unknown|[?？-]+)$/i.test(v.trim());
    need(!['text','yes-no'].includes(out.unit)&&known(ctx?.part)&&known(ctx?.condition)&&
      Object.entries(ctx).every(([key,value])=>['part','condition','datum','direction'].includes(key)&&known(value)),
      'PROJECT_FIELD_INVALID: '+out.key, spec.id+'.'+out.key+' 的 context 仅限数值输出，须明确 part、condition，可附 datum、direction，均为确定文本。');
    return {...out,context:{...ctx}};
  });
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
    const row={id:check.id, criterion:check.criterion};
    if(check.comparison!==undefined){
      const {actual,operator,limit,part,condition,datum,direction}=check.comparison??{};
      const refs=new Map([...inputs,...outputs,...dependencies].map(f=>[f.key??f.cardId+'.'+f.field,f.unit]));
      const unit=refs.get(actual);
      need(unit&&!['text','yes-no'].includes(unit)&&['<','<=','>','>='].includes(operator)&&
        actual!==limit&&(Number.isFinite(limit)||refs.has(limit)&&unitsCompatible(unit,refs.get(limit)))&&
        clean(part)&&clean(condition)&&[datum,direction].every(v=>v===undefined||clean(v)),
        'PROJECT_CHECK_INVALID: '+spec.id+'.'+check.id,
        'comparison 需要 actual、operator、limit、part、condition，可附 datum、direction。actual 与 limit 使用不同且单位相容的本题字段或依赖 题号.字段，固定阈值用同单位数字，operator 用 <、<=、> 或 >=。');
      row.comparison={actual,operator,limit,part,condition,...(datum?{datum}:{}),...(direction?{direction}:{})};
    }
    return row;
  });
  need(distinct(dependencies.map(d => d.cardId + '.' + d.field)) &&
    distinct(checks.map(x => x.id)), 'PROJECT_DUPLICATE_CHECK_OR_DEPENDENCY: ' + spec.id,
    `题目 ${spec.id} 的 dependencies（cardId.field）或 checks.id 有重复，请去重。`);
  const role = spec.role==='math' ? (spec.rule==='compare'?'analyst':'programmer') : spec.role ?? 'design';
  need(['design','programmer','analyst'].includes(role), 'PROJECT_ROLE_INVALID',
    `题目 ${spec.id} 的 role=${JSON.stringify(role)} 不合法：problems 里只允许 design（设计取舍）、math（单项算术或 rule=compare 比较，兼容 programmer、analyst）。独立复核 review 由插件自动追加，不要写进 problems；最终交付用的 CAD 汇总题 dsh-cad-handoff 也由插件自动追加。`);
  // BUG-12 兼容既有算术档案。design 的数值预派同样从已校验的 inputs 下发。
  const givenInputs=role==='design'?[]:inputs.filter(f=>f.value!==undefined);
  const task = {id:spec.id, problem:spec.problem, method:spec.method, inputs, outputs, dependencies, checks,
    role, source:'经人工确认的本项目需求', ...(givenInputs.length?{givenInputs}:{})};
  need(spec.requirements===undefined&&spec.matchedIds===undefined,
    'PROJECT_PROBLEM_FIELDS: '+spec.id,'题内需求关联请使用 requirementIds，矩阵请用 parameters.requirements。');
  if(spec.requirementIds!==undefined){
    need(Array.isArray(spec.requirementIds)&&spec.requirementIds.every(clean)&&distinct(spec.requirementIds),
      'PROJECT_PROBLEM_FIELDS: '+spec.id,'requirementIds 应为不重复的需求 id 数组。');
    task.requirementIds=spec.requirementIds.toSorted();
  }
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
    const hint=arithmeticHint(spec);
    need(!hint,'PROJECT_CALCULATION_RULE_REQUIRED',hint);
    task.rule = spec.rule;
    task.source = 'DSH arithmetic v1 / ' + spec.rule;
    for (const operand of arithmeticOperands(task)) measured(1, operand.unit, {key:spec.id+'.'+outputs[0].key,unit:outputs[0].unit});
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
  const rings=dependencyCycles(graph);
  if(!rings.length)return;
  return rings.map(ring=>'环路径：'+ring.join(' → ')+'。').join('')+
    '箭头表示后者依赖前者。'+(requiredOnly?'必选卡本身成环，请复核选卡及卡库前置关系，不可删去必选依赖。':
    '每个环至少断开一条非必选依赖边，改用独立上游初值，再在下游校核终值。');
}

export function dependencyCycles(graph) {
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
  return [...rings.values()];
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
  const inspect = [];
  const perProblem = [];
  for (const [i,raw] of problems.entries()) {
    try {
      const task=problem(raw,confirmed);
      plan.push(task);
      inspect.push(task);
    }
    catch (e) {
      const path='parameters.problems['+i+']';
      const fields=e.fields??(e.message.startsWith('PROJECT_COMPARABLE_RESULTS_REQUIRED')?['dependencies','compareAs']:
        e.message.startsWith('PROJECT_UNIT_MISMATCH')?['inputs','dependencies','outputs']:undefined);
      perProblem.push({error:String(e.message),problemId:raw?.id,missingPath:e.missingPath??(fields?path+'.'+fields[0]:path),
        ...(fields?{fields}:{}),...(e.hint?{hint:String(e.hint)}:{})});
      if(e.message!=='PROJECT_CALCULATION_RULE_REQUIRED'&&raw?.rule!=='spurDistance'&&
        (raw?.role==='programmer'||raw?.role==='math'&&raw.rule!=='compare')&&
        [raw.inputs,raw.dependencies,raw.outputs].every(Array.isArray)){
        const hint=arithmeticHint(raw);
        if(hint)perProblem.push({error:'PROJECT_CALCULATION_RULE_REQUIRED',problemId:raw.id,
          missingPath:'parameters.problems[id='+raw.id+'].rule',fields:['rule','role','inputs','dependencies','outputs'],hint});
      }
      // 角色或算术规则不合格，仍可检查本题声明的输入、输出及依赖。只诊断，不签发。
      if(raw?.role&&raw.role!=='design')try{inspect.push(problem({...raw,role:'design'},confirmed));}
      catch { /* 字段本身不完整，保留上面的主错。 */ }
    }
  }
  if(!perProblem.length&&!plan.some(task=>task.role==='design'))perProblem.push({
    error:'PROJECT_DESIGN_REQUIRED',hint:'problems 里至少要有 1 个 role:"design" 的设计取舍题。'});
  const invalidIds=new Set(perProblem.map(e=>e.problemId));
  const index = new Map(inspect.map(p => [p.id, p]));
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
    return inspect.filter(t=>!upstreamOf(t.id).has(owner)).flatMap(t=>t.outputs.filter(o=>accept(o,t))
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
  for (const p of inspect) {
    for (const f of p.inputs) {
      try {
        if(f.value!==undefined||f.source==='confirmed')continue; // planInput 已核实名义值及范围
        need(!inputUnits.has(f.key) || inputUnits.get(f.key) === f.unit, 'PROJECT_INPUT_UNIT_CONFLICT: ' + f.key,
          `inputs 字段 ${f.key} 的单位 ${f.unit} 与已确认输入/其他题同名输入的单位 ${inputUnits.get(f.key)} 冲突，请统一单位或改用不同的 key。`);
        inputUnits.set(f.key, f.unit);
      } catch (e) { fieldErrors.push({error:String(e.message),...(e.hint ? {hint:String(e.hint)} : {}),category:'field'}); }
    }
    for (const [i,d] of p.dependencies.entries()) {
      if(invalidIds.has(d.cardId)&&!index.has(d.cardId))continue;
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
  const consumption = '(?:消费|依赖|读取|取自|来自|引用|调用|继承|依据|输入|输出|字段|参数|使用|采用|对照|结合)(?![，。；,;])';
  const pronoun = '(?:的|所给|给出的|提供的|产出|输出|选定|确定|已给)';
  const proseCheck = (prose, other, outKey = null) => {
    if(!prose.includes(other.id)&&(!outKey||!prose.includes(outKey)))return false;
    const id = other.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const idPattern = new RegExp(
      `${consumption}[^\\n。；;]{0,24}?([^A-Za-z0-9_-])${id}([^A-Za-z0-9_-])` + `|` +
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
      `${consumption}[^\\n。；;]{0,24}?(?:${id}[\\.．]|[^A-Za-z0-9_-])${key}(?:$|[^A-Za-z0-9_-])` + `|` +
      `[\`"']${key}[\`"']` + `|` +
      `${id}[\\.．]${key}`
    );
    return fieldPattern.test(inputs)||new RegExp(id+'[.．]'+key).test(prose);
  };
  // 声明消费未登记依赖：聚合全部命中项，避免改一条又撞下一条。
  const undeclaredErrors = [];
  const sharesInput=(a,b,source)=>a?.dependencies.some(d=>(!source||d.cardId===source)&&
    b?.dependencies.some(e=>e.cardId===d.cardId&&e.field===d.field&&e.unit===d.unit));
  for (const p of inspect) {
    // Suppress just the description of a fan-out already proved by the graph.
    // Keep other references, including any explicit reads in the same sentence.
    const prose = [p.problem, p.method].filter(Boolean).join('\n')
      .replace(/作为\s*([A-Za-z][\w-]*(?:\s*、\s*[A-Za-z][\w-]*)*)\s*的[\p{Script=Han}]{1,12}来源/gu,
        (phrase,ids)=>ids.split(/\s*、\s*/).every(id=>upstreamOf(id).has(p.id))?'':phrase)
      .replace(/(?:使|让)\s*([\w-]+)\s*的\s*(\w+)\s*[与和]\s*([\w-]+)\s*的\s*(\w+)\s*(?:引用|共用|使用)同一(?:份)?清单/g,
        (part,a,x,b,y)=>sharesInput(index.get(a),index.get(b),p.id)&&
          index.get(a).outputs.some(o=>o.key===x)&&index.get(b).outputs.some(o=>o.key===y)?'':part)
      .replace(/[与和]\s*([\w-]+)\s*(?:共用同一份?|同)清单/g,
        (part,id)=>sharesInput(p,index.get(id))?'':part);
    if (!prose) continue;
    const declared = new Set(p.dependencies.map(d => d.cardId));
    for (const other of inspect) {
      if (other.id === p.id || declared.has(other.id)) continue;
      // 仅在依赖图已证明下游实际取数时，忽略说明结果去向的短语。显式读取其它字段仍须登记。
      const references=upstreamOf(other.id).has(p.id)?prose.replace(new RegExp(
        '(?:结果\\s*(?:传入|传给|交给?|送入)|(?<!提)供)\\s*'+other.id+'(?![\\w.．-])','g'),''):prose;
      if (proseCheck(references, other)) {
        undeclaredErrors.push(`PROJECT_DEPENDENCY_UNDECLARED: ${p.id} 文本声明消费 ${other.id}，但 dependencies 未登记；` +
          `请在 ${p.id}.dependencies 补上 ${other.id} 的输出字段（${other.outputs.map(o => o.key + ':' + o.unit).join(', ')}）`);
        continue;
      }
      for (const out of other.outputs) {
        // 过短的通用词只在明确带前置题 id 前缀（cardId.field）时才算字段引用；否则一律不据以报错。
        const shortGeneric = out.unit === 'text' && out.key.length < 5;
        if (shortGeneric && !new RegExp(`${other.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\.．]${out.key}`).test(prose)) continue;
        if (proseCheck(references, other, out.key)) {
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
        return {error:x.split('；')[0],problemId:owner,category:'dependency',missingPath:'parameters.problems[id='+owner+'].method',fix,hint:fix};
      }
      // 明确到字段时只补该字段；只提到题号时补该题全部输出。
      const outs = field ? [field] : (other?.outputs ?? []).map(o => o.key);
      const shapes = outs.map(k => {
        const out = other?.outputs.find(o => o.key === k);
        return `{cardId:"${otherId}",field:"${k}",unit:"${out?.unit ?? '<单位>'}"}`;
      });
      return {error:x, category:'dependency',problemId:owner,missingPath:'parameters.problems[id='+owner+'].dependencies',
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
  // ══ 【2026-12-28 · 机械臂任务 20261228_101629_FC2A6126 · BUG-10 修复】═══════════════════
  //   现场：7 道 m-*Margin 安全裕量校核结论题（B−A=裕量）被 PROJECT_UNUSED_RESULT 判为"多余题"，
  //   逼着删掉有价值的强度/寿命/精度/转矩裕量校核或挂到 shared:0 的无关下游造假依赖。
  //   修复：裕量/校核结论题天然是叶子节点——其消费者是验收报告/modelChecks/交付结论，不需要再喂给下一道计算题。
  //   · 识别"结论题"：role 为 math/analyst/programmer，且 id/输出字段/题面表明是裕量、余量、结论或校核结论
  //     （Margin / marginMM / 裕量 / 余量 / 校核结论），或其输出已被 modelChecks 直接作为判据引用；
  //   · 结论题不再进入 unused 列表，也不再把 shared:0 的无关题列为候选下游；
  //   · 其余计算题仍严格检查下游消费，提示中明确区分"真实下游"与"验收报告消费者"。
  // 【2026-12-28 · BUG-10 收紧】"结论题"必须是真正的叶子结论，而不是名字里带 margin 的普通中间计算题：
  //   ① 已被 modelChecks/modelParts 直接引用（modelUses）——验收报告消费者已存在，天然有下游；
  //   ② 或题面/方法/字段明确是"校核结论/安全裕量/验收判据"语义（校核结论、安全裕量、验收判据、结论题、
  //      或 rule=compare 的差值裕量且题面写有校核/裕量/余量/结论/验收）。
  //   普通"计算臂展余量"类中间题（如 math_reach_margin 的 reachMargin 还要喂给 consumer）不算结论题，仍须有下游。
  const conclusionRe=/(?:margin|reserve|allowance|conclusion|verdict|passFail|safetyFactorActual|utilization)/i;
  const usedByModel=t=>t.outputs.some(out=>modelUses.has(t.id+'.'+out.key));
  const isConclusionTask=t=>{
    if(usedByModel(t))return true;
    const ids=[t.id,...t.outputs.map(o=>o?.key)].join(' ');
    const prose=`${t.problem??''} ${t.method??''}`;
    const explicit=/(?:校核结论|安全裕量|安全余量|验收判据|结论题|裕量校核|余量校核|强度裕量|寿命裕量|精度裕量|转矩裕量|载荷裕量)/.test(prose)||
      /(?:校核结论|安全裕量|安全余量|验收判据|结论题|裕量校核|余量校核)/.test(ids);
    const compareMargin=t.role==='analyst'&&conclusionRe.test(ids)&&/(?:裕量|余量|校核|结论|验收)/.test(prose);
    return explicit||compareMargin;
  };
  const unused = plan.filter(task=>task.role !== 'design' && !isConclusionTask(task) && !usedByModel(task) &&
    !problems.some(item=>item?.id!==task.id&&
    Array.isArray(item?.dependencies)&&item.dependencies.some(dep=>dep?.cardId===task.id&&produces(dep))));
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
      })
      // 【2026-12-28 · BUG-10】shared:0 的题不是"候选下游"：只保留真正有共享词的候选，避免教模型造假依赖。
      .filter(c=>c.shared>0)
      .sort((a,b)=>b.shared-a.shared || (tail(a.id).length-tail(b.id).length)).slice(0,5);
    };
    const lines=unused.map(t=>{
      const outs=t.outputs.map(o=>`${o.key}:${o.unit}`).join(', ');
      const cands=candidatesFor(t);
      const first=cands[0];
      // 【2026-12-28 · BUG-10】三条真实出路并列：登记真实下游依赖 / 在 modelChecks.basis 引用（验收报告消费者）/
      // 确属无用途才删题。不再把 shared:0 的无关题当作可挂靠的候选下游。
      return `· ${t.id}（role=${t.role}）未消费输出：${outs}。`+
        (cands.length
          ? `候选下游（共享词匹配）：${cands.map(c=>`${c.id}[共享词×${c.shared}]`).join('、')}；`+
            `核实确实使用该结果并满足算术规则后，可在 ${first.id} 的 dependencies 补登记 {cardId:"${t.id}",field:"${t.outputs[0]?.key??'<输出字段>'}",unit:"${t.outputs[0]?.unit??'<单位>'}"}`+
            (t.outputs.length>1?`（该题还输出 ${t.outputs.slice(1).map(o=>o.key).join('、')}，按需一并登记）`:'')+'。'
          : '当前没有共享词匹配的下游题。若该结果是裕量/校核结论，直接在 modelChecks.basis 引用（验收报告消费者）即可；否则核实是否确无用途再删题。');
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
    if(perProblem.length)hints.push((invalidIds.size>1?'首轮字段校验共 '+invalidIds.size+' 道题校验不合格，可按题增量修正。':'')+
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
    // ══ 【2026-12-28 · 机械臂任务 20261228_171302_DF3A139E · BUG-006/009/018 修复】═════════════
    // 现场：initialGeometry(3.4)、V5-C01-015(3.22)、loadedWorkspaceCheck(3.28) 连续三次被
    //   PROJECT_RECOMMENDATION_REQUIRED 打回并耗尽 3/3 次，只因 Design 岗位没写顶层 recommendation；
    //   旧提示只有一个裸错误码，模型无从知道缺哪个字段、该放哪一层。
    // 修复：错误仍是 PROJECT_RECOMMENDATION_REQUIRED（兼容既有断言），但补上可操作 hint，
    //   指明必填字段、所在层级（顶层 data.recommendation，不是 parameters 里）与合格写法。
    const rec = data.recommendation;
    const recText = clean(rec) ? rec.trim()
      : (typeof rec === 'string' ? rec.trim() : rec && typeof rec === 'object' ? (JSON.stringify(rec).length > 2 ? JSON.stringify(rec) : '') : '');
    if (!recText) {
      const inParams = data.parameters && typeof data.parameters === 'object' && !Array.isArray(data.parameters)
        && Object.prototype.hasOwnProperty.call(data.parameters, 'recommendation');
      const error = Error('PROJECT_RECOMMENDATION_REQUIRED');
      error.hint = 'Design 岗位必须提交顶层 recommendation（与 parameters 同级，非空文本）：写清取舍结论与唯一推荐并直接深化的合规路线，例如 "推荐并直接深化唯一合规路线：……"。'
        + (inParams ? ' 检测到 recommendation 被放进了 parameters.recommendation：它必须移到顶层 data.recommendation，parameters 只放本题输出键。' : ' 当前顶层 recommendation 为 ' + (rec === undefined ? 'undefined' : rec === null ? 'null' : typeof rec) + '。');
      error.missingPath = 'recommendation';
      error.received = rec === undefined ? 'undefined' : typeof rec;
      throw error;
    }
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
  const values=operands.slice(0,count).flatMap((item,i)=>{
    if(sumContext(task.rule,task.dependencies?.[i-task.inputs.length])){
      need(item?.unit==='text'&&clean(item.value),'PROJECT_CALCULATION_RULE_REQUIRED');
      return [];
    }
    need(item,'PROJECT_CALCULATION_RULE_REQUIRED');
    return [measured(item.value,item.unit,{key:output.key,unit:output.unit})];
  });
  if(task.rule==='sum')need(values.length>=2,'PROJECT_CALCULATION_RULE_REQUIRED');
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
