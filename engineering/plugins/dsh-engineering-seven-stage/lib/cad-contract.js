import { randomUUID } from 'node:crypto';

export const INPUT_FIELDS = [
  ['use','用途与工件','要完成什么动作？操作什么工件或对象？说明实际使用场景。',null],
  ['load','工作载荷','最不利工况下要承受什么载荷？请给总值、单位和作用条件。机械臂需计入工件和末端工具。','kg|g|kN|N|N[·⋅]m|Nm|kPa|MPa|Pa|千克|公斤|牛顿'],
  ['space','尺寸与安装','请给工作范围、行程或空间上限的数值和单位，并说明安装位置、基座或对接条件。','mm|cm|m|°|deg|毫米|厘米|米|度'],
  ['acceptance','验收要求','请给至少一个带数值和单位的验收指标，例如定位误差、节拍、速度或工作寿命，并说明验收条件。','mm/s|m/s|mm|µm|μm|um|ms|s|min|h|rpm|°C|℃|°|deg|%|MPa|dB|次/分|次/min|件/小时|件/分|小时|分钟|毫米|秒|次'],
];
const usable = v => typeof v==='string' && v.trim().length>=3 && v.length<=2000
  && !/未知|待定|留空|占位|随便|没有数据|不清楚|不知道|待填|^(?:TBD|N\/A|无|略)$/i.test(v.trim());
const quantity = (text, units) => [...text.matchAll(new RegExp(
  '(?:^|[^0-9.+-])(\\d+(?:\\.\\d+)?)\\s*('+units+')(?![a-z0-9/])','gi'
))].some(match => Number.isFinite(Number(match[1])) && Number(match[1])>0);
export const missingInputs = values => INPUT_FIELDS.filter(([key,,,units]) =>
  !usable(values?.[key]?.value) || !values[key].answerId || (units && !quantity(values[key].value,units)))
  .map(([key])=>key);

export function inputQuestion(s) {
  const id = 'eng_'+randomUUID().replaceAll('-','');
  return {id, revision:s.revision, step:'1.1', designIntake:true,
    question:'机械设计开工前需确认用途、载荷、安装空间和验收指标。',
    why:'这些输入决定结构尺寸、载荷路径和可验收条件。',
    unknownPath:'关键数据缺失时保持等待。只接受真人给出的具体目标值，实际测量与暂定值按原话保留。',
    items:INPUT_FIELDS.filter(([key])=>missingInputs(s.designInputs).includes(key)).map(([key,header,question])=>({
      key,id:id+'_'+key,header,question
    }))};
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
