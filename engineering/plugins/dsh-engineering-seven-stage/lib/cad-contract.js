// 【2026-12-23 · BUG-003 后续修复】usable 的不确定措辞判定不能再裸子串一票否决：
//   现场（task 20261223_174157_2462AEBA，2.1 route）modelChecks 的 criterion 里
//   「缺证不采购不填占位」「占位禁止验收：未核型号规格不进入model.parts」都是合规的否定句/规则声明，
//   旧正则只看到「占位」二字就判非法，导致 modelPlan 抛「校核缺少对象或判据」，总控连续 5 次盲改。
//   现在：先剥离引号内引用（「…」/“…”/"…"），再按小句判断；命中词所在小句含否定/排除/规则措辞
//   （不、未、禁止、严禁、不得、无、免、非、排除…）时视为合规声明，只有非否定地使用不确定措辞才拒绝。
//   同时保留整串为占位标签（TBD、N/A、无、略…）的拦截。
const UNCERTAIN_WORDS=/未知|待定|留空|占位|随便|没有数据|不清楚|不知道|待填|TBD|N\/A/i;
const PLACEHOLDER_TAGS=/^(?:TBD|N\/A|无|略|未知|待定|占位|待填)$/i;
// 否定/规则线索：只认明确的否定动词或规则措辞，不认裸「未/无」——避免「型号未定」这类真占位被放行。
const NEGATION_CUES=/(?:禁止|严禁|不得|不能|不可|不允许|不[准可]|不需要|不用|不要|不填|不[能会]?填|不[会能]?虚构|不[会能]?带|不含|不涉及|不作|不[会能]?作|不[会能]?视为|不视为|不算|不[会能]?算|不以|不凭|不靠|不依赖|不[会能]?输出|不[会能]?进入|不[会能]?采用|不[会能]?作为|不[会能]?列入|不[会能]?给出|未(?:虚构|核|经|作|做|进行|采用|涉及|包含|使用|提供|得到|获得|输出|给出|列入|填入|进入|开展)|无需|无须|免除|排除|避免|免填|勿|没有任何?|没有|并非|不是|而非|而不是)/;
const stripQuoted=v=>String(v??'').replace(/「[^」]*」/g,'').replace(/“[^”]*”/g,'').replace(/"[^"]*"/g,'');
function uncertainIn(v){
  const s=stripQuoted(v);
  if(PLACEHOLDER_TAGS.test(s.trim()))return true;
  for(const clause of s.split(/[，。；;,.!?！？\n]/)){
    if(!UNCERTAIN_WORDS.test(clause))continue;
    if(NEGATION_CUES.test(clause))continue;
    return true;
  }
  return false;
}
const usable = v => typeof v==='string' && v.trim().length>=3 && v.length<=2000 && !uncertainIn(v);
const token = value => typeof value==='string' && /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u.test(value) && value!=='ground';
const vector = value => Array.isArray(value) && value.length===3 && value.every(Number.isFinite);
const dimensionUnits = ['mm','deg'];
export function checkCadSpec(spec,dependencies) {
  const bad = message => { throw Error('CAD_SPEC_INVALID: '+message); };
  const parts = spec?.parts, placement = spec?.placement;
  if (!Array.isArray(parts) || !parts.length || parts.length>200 || !Array.isArray(placement) ||
      placement.length!==parts.length) bad('需要 1～200 个具体零件，并为每个零件提供装配定位。');
  const ids = new Set();
  for (const p of parts) {
    if (!token(p?.id) || ids.has(p.id)) bad('零件 ID 缺失或重复。');
    ids.add(p.id);
    if (!usable(p.geometry) || !usable(p.materialOrModel) ||
        !Array.isArray(p.dimensions) || !p.dimensions.length || p.dimensions.length>100 ||
        !p.dimensions.every(d=>typeof d?.name==='string' && d.name.trim() && Number.isFinite(d.value) && d.value>0 &&
          dimensionUnits.includes(d.unit) && usable(d.basis)) ||
        !p.dimensions.some(d=>d.unit==='mm') ||
        new Set(p.dimensions.map(d=>d.name)).size!==p.dimensions.length)
      bad(p.id+' 需要成形定义、材料或型号，以及有依据的毫米尺寸；拒绝空白参数。');
    if (dependencies) for (const d of p.dimensions) {
      const source=dependencies.find(row=>row.name===d.basis);
      if(!source || source.unit!==d.unit || source.value!==d.value)
        bad(p.id+'.'+d.name+' 的 basis 必须指向数值、单位相同的已归档 卡号.输出名。缺计算用 support 退回总控。');
    }
  }
  const linked = new Map();
  for (const row of placement) {
    if (!ids.has(row?.part) || linked.has(row.part) || (row.to!=='ground' && !ids.has(row.to)) ||
        !usable(row.datum) || !vector(row.position_mm) || !vector(row.rotation_deg))
      bad('装配定位项缺少零件、参照、基准或数值位姿。');
    linked.set(row.part,row.to);
  }
  for (const part of ids) {
    let pos = part;
    for (let n=0;n<=ids.size && pos!=='ground';n++) pos=linked.get(pos);
    if (pos!=='ground') bad('装配定位链必须连到 ground，且不能循环。');
  }
  return spec;
}
export const selectionCriteria=['相关性','完整性','必要性','专业性','组合合理性'];
export const modelHelp='实体建模同时提交 parameters.modelParts 数组。每件 {id,to,datum,shape,dimensions}，id 是零件名，to 为 ground 或父零件 id，datum 为定位基准，shape 取 box/cylinder/tube/sphere/custom，dimensions 是尺寸名到 题号.输出名 的对象，单位 mm。箱体长宽高，圆柱直径和长度，管外径内径和长度，球直径，异形至少两个独立成形尺寸并说明特征。只声明实际需要的零件，不得用包络代替机构。每个已选卡及专项题都要经 dependencies 通向零件尺寸，或由 parameters.modelChecks:[{part,basis,criterion}] 关联到具体的验收项（part 为零件 id 或 assembly，basis 为题号.输出名）。cardPlan.requiredChecks 中每个已确认条件必须在相应 modelChecks 条目用 scopeKey 引用，并写实际判据。';
const minimum={box:3,cylinder:2,tube:3,sphere:1,custom:2};
// ══ 【2026-12-25 第二轮 · BUG-08 修复】methodOnly 卡清单：复核退回常补的材料/紧固/安全/接口/公差选法
//   等方法类卡天然难以挂到成形尺寸或校核上；过去它们被悬空题判据一律打回 →「补卡→判悬空→再补」循环。
//   现在这些卡在 route 里被标为 methodOnly（不强制挂尺寸），但必须写清采用依据/落到哪道题或零件。
//   其余卡（结构、尺寸、计算类）仍按严格判据：未接入尺寸/校核即打回。
//   白名单只收真正的条款/方法类卡（公差选法、术语、控制方式归档、材料牌号、紧固件等级、行程开关等）；
//   尺寸结果题（如 V5-C01-015）、设计计算题（V5-C01-019）等必须照常接入尺寸或校核，不得借此绕过。
export const methodOnlyCards=new Set([
  'B04-027','B03-006','B03-007','B03-017','B02-DIM-002','B02-TOL-001',
  'V3-L01-014','V3-N04-006','V5-A01-061','V5-B04-018','D01-015',
  'V5-C01-001','V5-C01-002','V5-C01-003',
  'V5-H04-003','V5-H04-006','C02-023','C02-024','V2-E02-008','V2-E02-011','V5-H03-011','V5-H03-016',
]);
export function modelPlan(parts,checks,tasks,assembly,reviews=[],requiredChecks=[]){
  // 【2026-12-23 · BUG-003 后续修复】modelPlan 的每个校验失败都带可操作 hint：error 仍以
  //   PROJECT_MODEL_PLAN_INVALID 开头（兼容旧断言），hint 精确指出出错条目、字段与改法；
  //   与 bindParameters / additions 同一条约定，工具回执会把 hint 直接交给总控，不再盲改。
  const fail=(msg,hint,missingPath)=>{const e=Error('PROJECT_MODEL_PLAN_INVALID: '+msg);if(hint)e.hint=hint;if(missingPath)e.missingPath='parameters.'+missingPath;throw e;};
  if(!Array.isArray(parts)||!parts.length||parts.length>200||!Array.isArray(checks))fail('需提交 modelParts 和可选的 modelChecks',
    'parameters.modelParts 必须是 1～200 项的数组，每件 {id,to,datum,shape,dimensions}；parameters.modelChecks 必须是数组（可为空 []）。',
    !Array.isArray(parts)||!parts.length||parts.length>200?'modelParts':'modelChecks');
  if(assembly && parts.length<2)fail('整机或机构只列了一件，缺少配套零件及装配接口',
    '本项目需要整机/机构装配，modelParts 至少列出 2 件实际零件（不能只列包络件），并用 to 指向 ground 或父零件 id。');
  const outputs=new Map(tasks.flatMap(t=>t.outputs.map(f=>[t.id+'.'+f.key,{task:t,unit:f.unit}])));
  const ids=new Set(parts.map(p=>p?.id));
  const used=new Set();
  const invalid=[];
  const use=(basis,size,path)=>{
    const src=outputs.get(basis);
    if(!src || size && (src.unit!=='mm'||src.task.role==='analyst')){
      const [id,field]=String(basis).split('.');
      const candidates=[...outputs].filter(([,o])=>!size||o.unit==='mm'&&o.task.role!=='analyst').map(([key])=>key);
      const related=candidates.filter(k=>k.endsWith('.'+field)||k.startsWith(id+'.'));
      const allowedValues=(related.length?related:candidates).slice(0,8);
      invalid.push({error:'PROJECT_MODEL_PLAN_INVALID: 缺少已声明的'+(size?'毫米尺寸':'校核输出')+' '+basis,
        missingPath:'parameters.'+path,received:basis,allowedValues,
        hint:'请核对题号.输出名'+(size?'，尺寸须为非 analyst 的 mm 输出':'')+'。可用输出：'+(allowedValues.join('、')||'（无）')+'。'});
      return;
    }
    used.add(src.task.id);
  };
  if(ids.size!==parts.length)fail('零件 id 重复',`modelParts 的 id 有重复：${parts.map(p=>p?.id).join('、')}。每个零件 id 必须唯一。`);
  for(const p of parts){
    const why=[];
    if(!token(p?.id)||p.id==='assembly')why.push('id 须为字母或数字开头的合法标识且不能叫 assembly');
    if(!usable(p?.datum))why.push('datum 须为 ≥3 字的确定定位基准（不得含未知/待定/占位等字样）');
    if(!Object.hasOwn(minimum,p?.shape))why.push('shape 须取 box/cylinder/tube/sphere/custom 之一');
    if(!p?.dimensions||typeof p.dimensions!=='object'||Array.isArray(p.dimensions))why.push('dimensions 须为 {尺寸名:"题号.输出名"} 对象');
    if(why.length)fail('零件、形状、尺寸或定位基准缺失 '+p?.id,`modelParts 中 id=${JSON.stringify(p?.id)} 不合格：${why.join('；')}。`,'modelParts['+parts.indexOf(p)+']');
    const names=Object.keys(p.dimensions), refs=Object.values(p.dimensions);
    if(names.some(n=>!n.trim())||refs.length>100||new Set(refs).size<minimum[p.shape]){
      // ══ 【2026-12-25 第二轮 · BUG-06 修复】旧 hint 写「当前 N 个」却列出全部尺寸名，
      //   个数是去重后的参数引用数、列举却是尺寸名，导致「当前 2 个：length、width、height」自相矛盾。
      //   现在直接列出每个尺寸名→参数引用，并点明被重复引用的参数 ID（真正要改的地方）。
      const pairs=names.map(n=>`${n}→${String(p.dimensions[n])}`);
      const counts=new Map();
      for(const r of refs)counts.set(r,(counts.get(r)||0)+1);
      const dup=[...counts].filter(([,n])=>n>1).map(([r,n])=>`${r}（被 ${n} 个尺寸名引用）`);
      const why=[];
      if(names.some(n=>!n.trim()))why.push('存在空的尺寸名');
      if(refs.length>100)why.push(`尺寸引用 ${refs.length} 个，超过 100 个上限`);
      if(dup.length)why.push(`重复引用的参数：${dup.join('、')}`);
      else if(names.length<minimum[p.shape])why.push(`只提供了 ${names.length} 个尺寸名，还缺 ${minimum[p.shape]-names.length} 个`);
      fail(p.id+' 成形尺寸不足 '+p.shape,
        `零件 ${p.id}（shape=${p.shape}）至少需要 ${minimum[p.shape]} 个互不相同的成形尺寸引用（不同尺寸名必须指向不同的 题号.输出名 参数）。`
        + `当前共 ${names.length} 个尺寸名、去重后 ${new Set(refs).size} 个不同参数引用：${pairs.join('、')||'无'}。`
        + (why.length ? `原因：${why.join('；')}。` : '')
        + `请把重复引用改成不同参数，或补足缺失的成形尺寸后重新提交（若本件确为异形件，shape 可改用 custom）。`);
    }
    for(const name of names)use(p.dimensions[name],true,'modelParts[id='+p.id+'].dimensions.'+name);
    let parent=p.to;
    for(let i=0;i<ids.size&&parent!=='ground';i++)parent=parts.find(r=>r.id===parent)?.to;
    if(parent!=='ground')fail(p.id+' 装配参照缺失或循环',
      `零件 ${p.id} 的 to=${JSON.stringify(p.to)} 必须指向 "ground" 或某个已在 modelParts 声明的父零件 id，且最终能连到 ground、不能成环。`);
  }
  if(assembly && parts.every(p=>p.to==='ground'))fail('缺少零件间装配参照',
    '整机/机构至少有一个零件的 to 应指向另一零件 id（装配参照），不能全部直接挂 ground。');
  for(const [i,c] of checks.entries()){
    if(!usable(c?.criterion)||c.part!=='assembly'&&!ids.has(c.part)){
      const why=[];
      if(!usable(c?.criterion)){
        const v=typeof c?.criterion==='string'?c.criterion:'';
        const hits=(v.match(/未知|待定|留空|占位|随便|没有数据|不清楚|不知道|待填|TBD|N\/A/gi)||[]);
        why.push(v.trim().length<3?'criterion 须为 ≥3 字的确定验收判据':hits.length?`criterion 含不确定措辞（${[...new Set(hits)].join('、')}），且不在否定/规则声明语境中；若是否定句或规则声明请写成「不得…/不填…/禁止…」等明确否定措辞，或改用确定判据`:'criterion 超过 2000 字');
      }
      if(c?.part!=='assembly'&&!ids.has(c.part))why.push(`part=${JSON.stringify(c?.part)} 既不是 assembly 也不是已声明的零件 id（已声明：${[...ids].join('、')}）`);
      fail('校核缺少对象或判据',
        `modelChecks[${i}]（basis=${JSON.stringify(c?.basis)}）不合格：${why.join('；')}。modelChecks 每条须为 {part, basis, criterion}：part 填零件 id 或 assembly，basis 填 题号.输出名 且必须是本次已声明的输出，criterion 写 ≥3 字的确定判据（可用否定句如「不得…」表达禁止项）。`,'modelChecks['+i+'].'+(!usable(c?.criterion)?'criterion':'part'));
    }
    use(c.basis,false,'modelChecks['+i+'].basis');
  }
  if(invalid.length){
    const {error,missingPath,hint,allowedValues}=invalid[0];
    throw Object.assign(Error(error),{missingPath,allowedValues,errors:invalid,hint:missingPath+' '+hint+
      (invalid.length>1?' 共 '+invalid.length+' 处引用无效，请按 errors 一次核对。':'')});
  }
  for(const key of requiredChecks)if(!checks.some(c=>c.scopeKey===key))fail('缺少 modelChecks 中的现场条件校核 '+key+'，请用 scopeKey 关联',
    `cardPlan.requiredChecks 的每个已确认条件 ${key} 都必须在某条 modelChecks 里用 scopeKey:${JSON.stringify(key)} 引用，并写实际判据。`);
  const byId=new Map(tasks.map(t=>[t.id,t]));
  for(const id of used)for(const d of byId.get(id).dependencies)used.add(d.cardId);
  const detached=tasks.filter(t=>!used.has(t.id)&&(t.expertCard||reviews.some(r=>r.problemId===t.id)));
  if(detached.length){
    // 【BUG-08】区分两类未接入题：
    //   · 方法类卡（methodOnlyCards）—— 不强制挂尺寸/校核；只要题内 cardReview.why / 题目说明写清
    //     采用依据即可留在题集（仍参与求解，但不会被判成悬空题）；
    //   · 其余（结构/尺寸/计算类）—— 仍严格判悬空，并指明具体缺什么。
    const methodOnly=[], structural=[];
    for(const t of detached){
      const why=String(t?.cardReview?.why ?? t?.method ?? '').trim();
      if(methodOnlyCards.has(t.id) && why.length>=6) methodOnly.push(t); else structural.push(t);
    }
    if(structural.length){
      const names=structural.map(t=>t.id);
      const missing=structural.map(t=>{
        const hasCard=!!t.expertCard;
        return `${t.id}${hasCard?'（专家卡）':''}：既未出现在任何零件尺寸的 dimensions 引用里，也未被 modelChecks 的 basis 引用，也没有设计/计算题依赖它`;
      });
      fail('没有接入尺寸或校核的题 '+names.join('、'),
        `以下题目悬空：${missing.join('；')}。请任选其一修正：① 在某个零件 dimensions 里引用它的 mm 输出（题号.输出名）；② 在 modelChecks 里用 basis 引用它的输出；③ 让下游题在 dependencies 登记它。若它是方法/条款类卡（如公差选法、停止类别、安全等级）且确不需要接入尺寸，请在其题内 cardReview.why 写明本项目采用证据（≥6 字），系统将按方法类卡放行。`);
    }
    if(methodOnly.length) return {parts,checks,methodOnly:methodOnly.map(t=>t.id)};
  }
  return {parts,checks};
}

// 只在相关来源都已归档后派发。几何参数来自上游，Coding 只编排工序和尺寸引用。
export function readyParts(model,results,drafts) {
  return (model?.parts??[]).flatMap(p=>{
    if(Object.hasOwn(drafts??{},p.id))return [];
    const dimensions=[];
    for(const [name,basis] of Object.entries(p.dimensions)){
      const [card,key]=basis.split('.');
      const d=results[card]?.parameters[key];
      if(!d)return [];
      if(d.unit!=='mm'||!Number.isFinite(d.value)||d.value<=0)throw Error('DRAFT_DIMENSION_INVALID: '+basis);
      dimensions.push({name,basis,mm:d.value});
    }
    return [{...p,dimensions}];
  });
}

export const codingHelp='为 parts 中每件编写受限 SW COM 初版。提交 parameters:{scripts:[{part,op,dimensions,plane,note}]}。op 为 box、cylinder、tube、sphere，dimensions 只填尺寸名数组，依次为宽高深、直径和深度、外径内径和深度、球直径。plane 为 Front Plane、Top Plane 或 Right Plane，球用 Front Plane。note 写依据、未完成特征与后续加工。异形件如有明确基础特征，可用已有尺寸建立该特征并标明尚缺内容。无法表达时仅异形件用 op:"manual",dimensions:[],note 写明原因。严禁估尺寸、写任意 Python 或声称已建模。';

export function compileDrafts(parts,scripts) {
  if(!Array.isArray(scripts)||scripts.length!==parts.length)throw Error('DRAFT_PARTS_REQUIRED');
  return parts.map(p=>{
    const {op,plane,dimensions,note}=scripts.find(x=>x?.part===p.id)??{};
    const fail=()=>{throw Error('DRAFT_SCRIPT_INVALID: '+p.id+'，核对 op、基准面和尺寸名称及顺序')};
    if(!usable(note)||!Array.isArray(dimensions)||p.shape!=='custom'&&op!==p.shape)fail();
    if(op==='manual'&&!dimensions.length)return {part:p.id,op,note,program:[]};
    if(!Object.hasOwn(minimum,op)||op==='custom'||dimensions.length!==minimum[op]||
      !['Front Plane','Top Plane','Right Plane'].includes(plane)||op==='sphere'&&plane!=='Front Plane')fail();
    const mm=dimensions.map(name=>p.dimensions.find(d=>d.name===name)?.mm);
    if(!mm.every(v=>Number.isFinite(v)&&v>0)||new Set(dimensions).size!==dimensions.length||op==='tube'&&mm[0]<=mm[1])fail();
    const [a,b]=mm;
    const program=op==='sphere' ? [['create_sphere',0,0,0,a/2]] : [
      ['begin_sketch',plane],op==='box'?['rect',0,0,a,b]:['circle',0,0,a/2],
      ...(op==='tube'?[['circle',0,0,b/2]]:[]),['end_sketch'],['extrude',mm.at(-1)]
    ];
    return {part:p.id,op,dimensions,plane,note,program};
  });
}

export function checkModel(spec,model,results){
  if(!model)return;
  const fail=msg=>{throw Error('CAD_SPEC_INVALID: '+msg+'，用 support 退回补算或修订建模清单')};
  if(spec.parts.length!==model.parts.length)fail('零件数量与编排不一致');
  for(const item of model.parts){
    const part=spec.parts.find(p=>p.id===item.id), pose=spec.placement.find(p=>p.part===item.id);
    if(!part||pose?.to!==item.to||pose.datum!==item.datum)fail(item.id+' 零件或装配基准不一致');
    for(const [name,ref] of Object.entries(item.dimensions)){
      if(!part.dimensions.some(d=>d.name===name&&d.basis===ref&&d.unit==='mm'))fail(item.id+' 缺少 '+name+' ← '+ref);
    }
    for(const d of part.dimensions){
      const [id,key]=d.basis.split('.');
      const b=results[id]?.boundParameters?.[key];
      if(b && b.part!==item.id && b.part!=='assembly')fail(d.basis+' 属于 '+b.part+'，不能用作 '+item.id+' 的尺寸');
    }
  }
}
