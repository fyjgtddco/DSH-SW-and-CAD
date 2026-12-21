import { randomUUID } from 'node:crypto';

export const INPUT_FIELDS = [
  ['use','用途与工件','要完成什么动作？操作什么工件或对象？说明实际使用场景。',null],
  ['load','工作载荷','最不利工况的载荷、单位和作用条件是什么？若空载可填 0 N，并说明末端工具情况。','kg|g|kN|N|N[·⋅]m|Nm|kPa|MPa|Pa|千克|公斤|牛顿'],
  ['space','尺寸与安装','请给工作范围、行程或空间上限的数值和单位，并说明安装位置、基座或对接条件。','mm|cm|m|°|deg|毫米|厘米|米|度'],
  ['acceptance','验收要求','请给至少一个带数值和单位的验收指标，例如定位误差、节拍、速度或工作寿命，并说明验收条件。','mm/s|m/s|mm|µm|μm|um|ms|s|min|h|rpm|°C|℃|°|deg|%|MPa|dB|次/分|次/min|件/小时|件/分|小时|分钟|毫米|秒|次'],
];
const usable = v => typeof v==='string' && v.trim().length>=3 && v.length<=2000
  && !/未知|待定|留空|占位|随便|没有数据|不清楚|不知道|待填|^(?:TBD|N\/A|无|略)$/i.test(v.trim());
const lengthUnits='mm|cm|m|毫米|厘米|米';
const geometry=[
  ['cad_dimensions','逐件尺寸','请按零件名称填写外形、截面和安装孔位等关键尺寸，逐项带单位。',lengthUnits],
  ['cad_datum','装配基准','基座装在哪个面？请注明定位面、轴线、原点和各部件的相对位置。'],
  ['cad_fit','配合与公差','对接尺寸、间隙、公差带或配合代号是什么？无配合要求请写明原因。'],
  ['cad_material','材料与型号','请逐件填写材料牌号或采购件型号，以及需要的表面处理。'],
  ['cad_source','尺寸依据','请给出对应的图号及版次、实测记录编号，或明确哪些尺寸是本次新设计的确认目标和依据。']
];
const armGeometry=[
  ['cad_reach','工作空间定义','工作空间的实际数值、单位和基准是什么？说明是半径、直径、行程还是包络边长。',lengthUnits],
  ['cad_links','连杆长度','各连杆（L1、L2 等）的两端轴心距分别是多少？请注明单位。',lengthUnits],
  ['cad_offsets','轴心偏置','逐关节填写轴心相对上一级基准的偏置及方向，同轴请明确填 0 mm。',lengthUnits],
  ['cad_limits','零位与限位','各关节的零位和允许运动区间是多少？转动用 °，直线用 mm。','deg|°|度|mm|毫米']
];
export function cadFields(s) {
  const arm=/机械臂|机械手|机器人手臂|robot(ic)? arm|manipulator/i.test(
    [s.baseline.requirement.text,s.baseline.inputs.use?.value,...(s.baseline.frozen?.functions??[])].join(' '));
  return arm ? [...geometry,...armGeometry] : geometry;
}

// 只把真人回执中的具体值作为输入，证据分类、选型档位和模型概括都不能代填。
export function inputIssue([key,,,units],row) {
  const value=typeof row?.value==='number' ? row.value+' '+row.unit : row?.value?.trim?.();
  if (!row?.source?.messageId || !row.source.questionId || !value || value.length>2000 ||
      /未知|待定|待补|待查|待核|待测|待提供|不清楚|不知道|暂[无缺]|占位|随便|补证|缺关键|缺安装基准|无资料|没有数据|已足够|先登记|^(?:TBD|N\/A|无|略|没有|按默认|同上|已确认|不确定|未提供|跳过|(?:目前|现在)?(?:无|没有)(?:参数|图纸|实测|资料|数据|依据|尺寸)[。！]?)$/i.test(value))
    return '需要具体资料';
  if (units) {
    const sign=['cad_offsets','cad_limits'].includes(key)?'[+-]?':'';
    const pattern=new RegExp('(?:^|[^0-9.+-])'+sign+'(\\d+(?:\\.\\d+)?)\\s*('+units+')(?![a-z0-9/])','gi');
    const zero=['load','cad_offsets','cad_limits'].includes(key);
    if (![...value.matchAll(pattern)].some(m=>Number.isFinite(+m[1]) && (zero || +m[1]>0)))
      return '请填写有效数值和单位';
  } else if (value.length<2 || (key!=='cad_material' && /^[\d.]+$/.test(value))) return '请说明具体内容';
  if (key==='space'&&/^[\d\s.,×x*~\-≤]+(?:mm|cm|m|毫米|厘米|米|度|°)$/i.test(value))return '需补充安装位置或对接条件';
  if (key==='cad_reach'&&!/半径|直径|边长|行程|轴距|距离|radius|diameter|stroke/i.test(value))return '需说明范围含义';
  if (key==='cad_source'&&!/(?:图号|图纸|实测|记录|编号|drawing|record)\s*[:：# ]*[\w-]+|[A-Z]+[-_ ]*\d|设计目标|设计依据|确认目标|目标值|设计要求|设计输入/i.test(value))return '需明确来源或设计目标';
  if (key==='cad_fit'&&!/\d|无配合|不涉及|不适用/.test(value))return '需配合代号、数值或不涉及原因';
}
export const missingInputs=(values,fields=INPUT_FIELDS)=>fields.filter(f=>inputIssue(f,values[f[0]]));

// ══ 【2026-12-21 · BUG-008 修复】参数采集题恢复为选择题（每题 2–4 个选项，最多 4 个）══════════
// 现场：task 20261221_113838_F9990C1E。codex 把 INPUT_FIELDS / cadFields 的必填参数追问接入主流程后，
//   inputQuestion() 生成的 items 只有 question 文字、没有 options，主对话只能把「用途与工件 / 工作载荷 /
//   尺寸与安装 / 验收要求」等题以填空题弹给真人（真人取消作答）。
// 处理：每个已知参数题都带 2–4 个具体、可直接采用的候选答案（推荐项放首位）；选项只是快捷候选，
//   真人仍可在宿主弹窗的「自定义」栏填写实际数值、单位与依据（≤4 个选项不会挤掉自定义填空区）。
//   所有选项文案都必须能通过 inputIssue() 的校验，否则真人点选后会被当成无效答案而重复追问。
//   宿主 ask_user_question 的 options 项格式为 {label,description}，与旧版 inputQuestions() 保持一致。
export const PARAMETER_OPTIONS = {
  use: [
    '抓取并搬运工件',
    '按预设轨迹做空运行展示',
    '定位、装配或夹持辅助',
    '教学演示或功能验证',
  ],
  load: [
    '空载 0 N（仅自重，末端无工具）',
    '轻载 5 N（工件及末端工具）',
    '中载 20 N（工件及末端工具）',
    '重载 100 N（含动载余量）',
  ],
  space: [
    '桌面固定安装，工作范围 300 mm',
    '桌面固定安装，工作范围 500 mm',
    '落地基座安装，工作范围 800 mm',
    '落地基座安装，工作范围 1200 mm',
  ],
  acceptance: [
    '重复定位误差 ≤ 1 mm',
    '重复定位误差 ≤ 0.1 mm',
    '末端定位误差 ≤ 5 mm（空载演示）',
    '连续空运行 30 min 无故障',
  ],
  cad_dimensions: [
    '按图纸：长 120 mm × 宽 80 mm × 高 60 mm',
    '按实测：长 150 mm × 宽 100 mm × 高 80 mm',
    '按设计目标：长 200 mm × 宽 150 mm × 高 100 mm',
    '按设计目标：长 250 mm × 宽 200 mm × 高 150 mm',
  ],
  cad_datum: [
    '底面中心为原点，Z 轴向上',
    '底面四角螺孔定位，中心为原点',
    '底座安装面为基准，前端轴线为 X 轴',
    '按图纸标注的基准面与轴线',
  ],
  cad_fit: [
    '轴承位 H7/g6，其余间隙配合 0.05 mm',
    '销孔 H7/m6，螺栓孔间隙 0.2 mm',
    '无配合要求，按一般公差加工',
    '不涉及配合，单件打印即可',
  ],
  cad_material: [
    '6061 铝合金，阳极氧化',
    '45 钢，调质处理',
    '304 不锈钢，拉丝',
    'PLA/PETG 3D 打印',
  ],
  cad_source: [
    '图纸 F-01 R2，关键尺寸按图',
    '实测记录 M-01，关键尺寸按实测',
    '设计目标：本次新设计的确认尺寸',
    '设计依据：按已确认的载荷与行程计算',
  ],
  cad_reach: [
    '工作半径 300 mm（基座轴线到末端）',
    '工作半径 500 mm（基座轴线到末端）',
    '工作半径 800 mm（基座轴线到末端）',
    '工作直径 600 mm（基座轴线到末端）',
  ],
  cad_links: [
    '大臂 L1 150 mm，小臂 L2 150 mm',
    '大臂 L1 200 mm，小臂 L2 200 mm',
    '大臂 L1 250 mm，小臂 L2 250 mm',
    '大臂 L1 180 mm，小臂 L2 220 mm',
  ],
  cad_offsets: [
    'J1 0 mm，J2 0 mm，J3 0 mm（同轴）',
    'J1 0 mm，J2 20 mm，J3 20 mm',
    'J1 0 mm，J2 30 mm，J3 30 mm',
    'J1 0 mm，J2 40 mm，J3 25 mm',
  ],
  cad_limits: [
    '零位 0°，J1 ±90°，J2 ±45°，J3 ±45°',
    '零位 0°，J1 ±180°，J2 ±90°，J3 ±90°',
    '零位 0°，J1 ±60°，J2 ±30°，J3 ±30°',
    '零位 0°，各关节限位 ±45°',
  ],
};
// 设计岗在 CAD 交接时临时提出的补充资料题（key 为 cad_supplement_N，无固定单位校验）：
// 同样给出 2–4 个具体选项；选项表达补充方式，真实数值/图号/实测记录由真人在「自定义」栏填写。
export const SUPPLEMENT_OPTIONS = [
  '按正式图纸补齐缺项（请在自定义栏填写图号、版次与数值）',
  '按实测记录补齐缺项（请在自定义栏填写记录编号与实测值）',
  '按设计确认值补齐缺项（请在自定义栏填写数值、单位与用途）',
  '按缺项说明补齐资料（请在自定义栏逐项填写）',
];
export function parameterOptions(key) {
  return PARAMETER_OPTIONS[key] ?? SUPPLEMENT_OPTIONS;
}
export function inputQuestion(s,fields,stage,issues={}) {
  const id='eng_'+randomUUID().replaceAll('-','');
  return {kind:'input',designIntake:true,stage,step:stage==='baseline'?'1.1':s.active?.identity.stepId??'2.'+(s.cards.length+1),
    instruction:'主对话将 items（含 options）原样交给 ask_user_question，不要改写题面或选项、不要省略 options。仅用宿主答复消息 ID 调用 capture。选项只是快捷候选；选项不合适时由真人在宿主「自定义」栏填写具体数值、单位与依据。',
    items:fields.map(([key,header,question])=>({key,id:id+'_'+key,header,
      question:(issues[key]?issues[key]+'。':'')+question,
      options:parameterOptions(key).map(label=>({label,description:label}))}))};
}

const token = value => typeof value==='string' && /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u.test(value) && value!=='ground';
const vector = value => Array.isArray(value) && value.length===3 && value.every(Number.isFinite);
const dimensionUnits = ['mm','deg'];
export function checkCadSpec(spec) {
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
