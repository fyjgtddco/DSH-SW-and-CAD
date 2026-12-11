const clean = value => typeof value === 'string' && Boolean(value.trim());
const key = value => clean(value) && /^[a-zA-Z][\w-]{0,63}$/.test(value) &&
  !['constructor', 'prototype', '__proto__'].includes(value);
const need = (ok, code) => { if (!ok) throw Error(code); };
const scales = [
  {mm:1, cm:10, m:1000, in:25.4},
  {N:1, kN:1000},
  {Pa:1, kPa:1000, MPa:1e6, GPa:1e9},
  {'N·mm':1, 'N·m':1000, 'N*mm':1, 'N*m':1000},
  {g:1, kg:1000},
];

export const researchReasons = ['reference-gap', 'standard-conflict', 'vendor-spec'];
export const comparisonReasons = ['coupled-parameters', 'not-converging'];
export const reviewAreas = ['function', 'mechanism', 'variation', 'interchangeability'];

export function field(spec, input = false) {
  need(key(spec?.key) && clean(spec.unit) && (!input || clean(spec.question)) &&
    (spec.min === undefined || Number.isFinite(spec.min)) &&
    (spec.max === undefined || Number.isFinite(spec.max)) &&
    (spec.min === undefined || spec.max === undefined || spec.min <= spec.max) &&
    (spec.unit !== 'text' || (spec.min === undefined && spec.max === undefined)),
  'PROJECT_FIELD_INVALID: ' + spec?.key);
  const {key: name, unit, min, max, question} = spec;
  return {key:name, unit, min, max, ...(input ? {question, required:true} : {})};
}

export function measured(value, unit, spec) {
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
  if (spec.unit === 'text') return measured(answer, 'text', spec);
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(.*)$/i.exec(answer.trim());
  need(match, 'PROJECT_NUMBER_REQUIRED: ' + spec.key);
  return measured(Number(match[1]), match[2] || (spec.unit === '1' ? '1' : ''), spec);
}

function distinct(values) {
  return new Set(values).size === values.length;
}

export function problem(spec) {
  need(key(spec?.id) && !['baseline','dsh-cad-handoff','final-review'].includes(spec.id) &&
    clean(spec.problem) && clean(spec.method) && Array.isArray(spec.inputs) &&
    Array.isArray(spec.outputs) && spec.outputs.length && Array.isArray(spec.dependencies) &&
    Array.isArray(spec.checks) && spec.checks.length, 'PROJECT_PROBLEM_INVALID: ' + spec?.id);
  const inputs = spec.inputs.map(x => field(x, true)), outputs = spec.outputs.map(x => field(x));
  need(distinct(inputs.map(x => x.key)) && distinct(outputs.map(x => x.key)) &&
    !outputs.some(x => x.key === 'cadSpec'), 'PROJECT_PROBLEM_FIELDS: ' + spec.id);
  const dependencies = spec.dependencies.map(d => {
    need(key(d?.cardId) && key(d.field) && clean(d.unit), 'PROJECT_DEPENDENCY_INVALID: ' + spec.id);
    return {cardId:d.cardId, field:d.field, unit:d.unit};
  });
  const checks = spec.checks.map(check => {
    need(key(check?.id) && clean(check.criterion), 'PROJECT_CHECK_INVALID: ' + spec.id);
    return {id:check.id, criterion:check.criterion};
  });
  need(distinct(dependencies.map(d => d.cardId + '.' + d.field)) &&
    distinct(checks.map(x => x.id)), 'PROJECT_DUPLICATE_CHECK_OR_DEPENDENCY: ' + spec.id);
  return {id:spec.id, problem:spec.problem, method:spec.method, inputs, outputs, dependencies, checks,
    role:'design', source:'经人工确认的本项目需求'};
}

export function baselinePlan(parameters, confirmed) {
  const {functions, boundaries, operatingConditions, acceptance, depth, problems} = parameters ?? {};
  const lists = [functions, boundaries, operatingConditions, acceptance];
  need(lists.every(xs => Array.isArray(xs) && xs.length && xs.every(clean)) &&
    clean(depth) && Array.isArray(problems) && problems.length && problems.length <= 40,
  'PROJECT_BASELINE_INCOMPLETE');
  const plan = problems.map(problem);
  const index = new Map(plan.map(p => [p.id, p]));
  const inputUnits = new Map(Object.entries(confirmed).map(([name, row]) => [name, row.unit]));
  for (const p of plan) {
    for (const f of p.inputs) {
      need(!inputUnits.has(f.key) || inputUnits.get(f.key) === f.unit, 'PROJECT_INPUT_UNIT_CONFLICT: ' + f.key);
      if (Object.hasOwn(confirmed, f.key)) measured(confirmed[f.key].value, confirmed[f.key].unit, f);
      inputUnits.set(f.key, f.unit);
    }
    for (const d of p.dependencies) {
      need(index.get(d.cardId)?.outputs.some(out => out.key === d.field && out.unit === d.unit),
        'PROJECT_DEPENDENCY_INVALID: ' + p.id + ' / ' + d.cardId + '.' + d.field);
    }
  }
  return {functions, boundaries, operatingConditions, acceptance, depth, plan};
}
