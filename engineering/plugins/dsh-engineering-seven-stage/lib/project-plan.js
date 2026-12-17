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

export const reviewAreas = ['function', 'performance', 'risk', 'interfaces'];
export const conditionGroups = ['functions','operatingConditions','boundaries','acceptance'];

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
  return measured(Number(match[1]), match[2] || (spec.unit === '1' ? '1' : ''), spec);
}

function distinct(values) {
  return new Set(values).size === values.length;
}

export function problem(spec) {
  need(key(spec?.id) && !['baseline','route','route-options','route-screen','dsh-cad-handoff','final-review'].includes(spec.id) &&
    clean(spec.problem) && clean(spec.method) && Array.isArray(spec.inputs) &&
    Array.isArray(spec.outputs) && spec.outputs.length && Array.isArray(spec.dependencies) &&
    Array.isArray(spec.checks) && spec.checks.length, 'PROJECT_PROBLEM_INVALID: ' + spec?.id);
  const inputs = spec.inputs.map(x => field(x, true)), outputs = spec.outputs.map(x => field(x));
  need(distinct(inputs.map(x => x.key)) && distinct(outputs.map(x => x.key)) &&
    !outputs.some(x => ['cadSpec','rooms','yes-no'].includes(x.key) || x.unit==='yes-no'), 'PROJECT_PROBLEM_FIELDS: ' + spec.id);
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
  const role = spec.role ?? 'design';
  need(['design','programmer','analyst'].includes(role), 'PROJECT_ROLE_INVALID');
  const task = {id:spec.id, problem:spec.problem, method:spec.method, inputs, outputs, dependencies, checks,
    role, source:'经人工确认的本项目需求'};
  if (role === 'programmer') {
    if (spec.rule==='spurDistance') {
      need(inputs.length===2 && inputs[0].key==='z1' && inputs[1].key==='z2' &&
        inputs.every(f=>f.unit==='1') && outputs.length===1 && outputs[0].unit==='mm' &&
        dependencies.length===1 && dependencies[0].cardId==='V2-H01-003' &&
        dependencies[0].field==='module' && dependencies[0].unit==='mm',
        'CARD_SPUR_OPERANDS_REQUIRED');
      return {...task,rule:spec.rule,source:'标准直齿中心距，须核对已选啮合路线与独立依据'};
    }
    need(['convert','sum','difference'].includes(spec.rule) && outputs.length === 1 &&
      inputs.length + dependencies.length === (spec.rule === 'convert' ? 1 : 2) &&
      [...inputs,...dependencies,...outputs].every(item=>!['text','yes-no'].includes(item.unit)),
      'PROJECT_CALCULATION_RULE_REQUIRED');
    task.rule = spec.rule;
    task.source = 'DSH arithmetic v1 / ' + spec.rule;
    for (const operand of [...inputs,...dependencies]) measured(1, operand.unit, {unit:outputs[0].unit});
  }
  if (role === 'analyst') {
    need(!inputs.length && [2,4].includes(dependencies.length) && outputs.length === 1 &&
      dependencies[0].field === dependencies[1].field &&
      dependencies[0].unit === dependencies[1].unit && dependencies[0].unit !== 'text' &&
      outputs[0].unit === dependencies[0].unit, 'PROJECT_COMPARABLE_RESULTS_REQUIRED');
    if (dependencies.length === 4) {
      const [first,second,left,right] = dependencies;
      need(left.field === right.field && left.unit === right.unit && left.unit !== 'text' &&
        first.cardId === left.cardId && second.cardId === right.cardId && first.field !== left.field,
        'PROJECT_SENSITIVITY_PAIR_REQUIRED');
    }
  }
  return task;
}

export function requirements(parameters) {
  need(parameters && !Object.hasOwn(parameters,'problems') && clean(parameters.depth) &&
    conditionGroups.every(group => Array.isArray(parameters[group]) && parameters[group].length &&
      parameters[group].every(clean)), 'PROJECT_BASELINE_INCOMPLETE');
  return Object.fromEntries([...conditionGroups,'depth'].map(name=>[name,parameters[name]]));
}

export function routePlan(problems, confirmed) {
  need(Array.isArray(problems) && problems.length && problems.length <= 40, 'PROJECT_ROUTE_REQUIRED');
  const plan = problems.map(problem);
  need(plan.some(task=>task.role === 'design'), 'PROJECT_DESIGN_REQUIRED');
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
  for (const task of plan.filter(item=>item.role !== 'design')) {
    need(plan.some(item=>item.dependencies.some(dep=>dep.cardId===task.id)), 'PROJECT_UNUSED_RESULT: '+task.id);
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
  const [first,second]=operands.slice(0,2).map(item=>measured(item.value,item.unit,{unit:output.unit}));
  let expected;
  if (task.role === 'analyst') {
    expected=second-first;
    if (operands.length === 4) {
      const change=operands[3].value-operands[2].value;
      need(Number.isFinite(change) && change !== 0 && Number.isFinite(expected/change),
        'PROJECT_SENSITIVITY_ZERO_CHANGE');
      data.sensitivity={value:expected/change,unit:output.unit+'/'+operands[2].unit};
    }
  } else {
    expected=task.rule==='convert' ? first : task.rule==='sum' ? first+second : first-second;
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
