// BUG-003 后续回归（2026-12-23）：modelPlan 的 modelChecks.criterion 不得被裸禁词误伤，
// 且失败必须带 hint 精确指出出错条目/字段/改法，避免总控在 route 步骤盲改死循环。
import assert from 'node:assert/strict';
import test from 'node:test';
import { modelPlan } from '../lib/cad-contract.js';

const tasks = [
  { id: 'shaft', role: 'design', outputs: [{ key: 'd', unit: 'mm' }, { key: 'l', unit: 'mm' }], dependencies: [], expertCard: {} },
  { id: 'decision', role: 'design', outputs: [{ key: 'rule', unit: 'text' }], dependencies: [], expertCard: {} },
];
const parts = [{ id: 'pin', shape: 'cylinder', to: 'ground', datum: '底面中心', dimensions: { 直径: 'shaft.d', 长度: 'shaft.l' } }];
const goodCheck = { part: 'pin', basis: 'decision.rule', criterion: '核实安装配合间隙' };

test('预检同时报告不合格基准和未接入题，任一缺口未修仍拦截',()=>{
  const unlocated=[{...parts[0],datum:'轴心'}];
  assert.throws(()=>modelPlan(unlocated,[],tasks,false),e=>{
    assert.match(e.message,/定位基准缺失/);
    assert.deepEqual(e.errors.map(v=>v.missingPath),['parameters.modelParts[0]','parameters.modelChecks']);
    assert.match(e.errors[1].error,/没有接入尺寸或校核的题 decision$/);
    return true;
  });
  assert.throws(()=>modelPlan(unlocated,[goodCheck],tasks,false),/定位基准缺失/);
  assert.throws(()=>modelPlan(parts,[],tasks,false),/没有接入尺寸或校核的题 decision$/);
  assert.deepEqual(modelPlan(parts,[goodCheck],tasks,false),{parts,checks:[goodCheck]});
});

test('坏引用和格式错误同时定位，缺失字段不引发额外悬空误报',()=>{
  const wrong=[{...parts[0],to:'pin'}];
  assert.throws(()=>modelPlan(wrong,[{...goodCheck,basis:'ghost.rule',criterion:'待定'}],tasks,false),e=>{
    assert.match(e.message,/装配参照缺失或循环/);
    assert.deepEqual(e.errors.map(v=>v.missingPath),['parameters.modelParts[0].to',
      'parameters.modelChecks[0].criterion','parameters.modelChecks[0].basis']);
    assert.ok(e.errors[2].allowedValues.includes('decision.rule'));
    return true;
  });
  assert.throws(()=>modelPlan([null],[null],tasks,false),/PROJECT_MODEL_PLAN_INVALID/);
});

test('BUG-003 后续：criterion 的否定句/规则声明不被占位禁词误伤', () => {
  // 现场原文：V5-A05-036 的「缺证不采购不填占位」与 geometryAssumptions2 的「占位禁止验收：…」
  const checks = [
    { part: 'assembly', basis: 'decision.rule', criterion: '接口需求验收：机械负载、驱动器电流、电机工作区三列分列，缺证不采购不填占位' },
    { part: 'assembly', basis: 'decision.rule', criterion: '占位禁止验收：未核型号规格不进入 model.parts' },
    { part: 'assembly', basis: 'decision.rule', criterion: '精度概念验收：准确度、精密度、精确度分列，未虚构 ±X mm 指标' },
    { part: 'assembly', basis: 'decision.rule', criterion: '占位禁止验收：禁止把未知型号写成实测值' },
  ];
  const model = modelPlan(parts, checks, tasks, false);
  assert.equal(model.checks.length, 4);
});

test('BUG-003 后续：真正的占位判据仍被拒绝，且 hint 精确指出条目、字段与原因', () => {
  const bad = { part: 'assembly', basis: 'decision.rule', criterion: '精度指标待定' };
  assert.throws(() => modelPlan(parts, [bad], tasks, false), (e) => {
    assert.match(e.message, /^PROJECT_MODEL_PLAN_INVALID: 校核缺少对象或判据/);
    assert.match(e.hint, /modelChecks\[0\]/);
    assert.match(e.hint, /criterion 含不确定措辞（待定）/);
    return true;
  });
  // 纯占位标签、过短判据同样拒绝
  for (const criterion of ['TBD', '占位', '略', '']) {
    assert.throws(() => modelPlan(parts, [{ ...goodCheck, criterion }], tasks, false), (e) => {
      assert.match(e.message, /^PROJECT_MODEL_PLAN_INVALID: 校核缺少对象或判据/);
      assert.match(e.hint, /modelChecks\[0\]/);
      return true;
    });
  }
});

test('BUG-003 后续：part 不是 assembly 也不是已声明零件时，hint 列出已声明 id', () => {
  const bad = { part: 'basePlate', basis: 'decision.rule', criterion: '核实安装配合间隙' };
  assert.throws(() => modelPlan(parts, [bad], tasks, false), (e) => {
    assert.match(e.hint, /part="basePlate"/);
    assert.match(e.hint, /已声明：pin/);
    return true;
  });
});

test('BUG-003 后续：basis 未声明、尺寸/校核引用错误都带 hint', () => {
  const badBasis = { ...goodCheck, basis: 'ghost.field' };
  assert.throws(() => modelPlan(parts, [badBasis], tasks, false), (e) => {
    assert.match(e.message, /^PROJECT_MODEL_PLAN_INVALID: 缺少已声明的校核输出 ghost\.field/);
    assert.match(e.hint, /可用输出：/);
    return true;
  });
  const badDim = [{ ...parts[0], dimensions: { 直径: 'ghost.d', 长度: 'ghost.l' } }];
  assert.throws(() => modelPlan(badDim, [], tasks, false), (e) => {
    assert.match(e.message, /缺少已声明的毫米尺寸 ghost\.d/);
    assert.match(e.hint, /可用输出：/);
    return true;
  });
  // 缺少整机装配参照
  assert.throws(() => modelPlan([parts[0], { ...parts[0], id: 'pin2' }], [], tasks, true), (e) => {
    assert.match(e.message, /缺少零件间装配参照/);
    assert.match(e.hint, /to 应指向另一零件/);
    return true;
  });
});
