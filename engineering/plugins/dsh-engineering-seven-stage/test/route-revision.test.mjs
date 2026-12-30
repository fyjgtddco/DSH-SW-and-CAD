import assert from 'node:assert/strict';
import test from 'node:test';
import {applyRevision, downstream, revisionScope, routePayload, reviewedRepairIds, auditSlice} from '../lib/route-revision.js';

test('路线兼容明确提供但错放一层的证据，禁止歧义和自动编造',()=>{
  const evidence={calculations:'按载荷推导',basis:['工况表'],checks:['检查'],unresolved:[]};
  const problems=[{id:'shaft',checks:['独立验收']}];
  assert.deepEqual(routePayload({parameters:{problems,...evidence}}),{parameters:{problems},...evidence});
  assert.throws(()=>routePayload({basis:['a'],parameters:{basis:['b']}}),/ROUTE_PATCH_INVALID/);
  assert.equal(routePayload({parameters:{calculations:null}}).calculations,null);
  assert.ok(!Object.hasOwn(routePayload({parameters:{problems}}),'basis'));
});
import {measured,routePlan,verifyResult} from '../lib/project-plan.js';

const problem=(id,inputs=[])=>({id,role:'design',problem:id,method:'核对设计值',inputs:[],
  outputs:[{key:'force',unit:'N'}],checks:[{id:'check',criterion:'核对力'}],
  dependencies:inputs.map(cardId=>({cardId,field:'force',unit:'N'}))});
const cards=[problem('load'),problem('material'),problem('strength',['load','material']),problem('other')];
const results={load:{},strength:{},other:{}};

test('已登记的共用清单和下游用途不会反向造环，同句后真的读数仍要求登记',()=>{
  const list=problem('element_scope'),left=problem('B07-011',[list.id]),right=problem('B07-014',[list.id]);
  list.problem='建立要素清单，使 B07-011 的 elementToleranceTable 与 B07-014 的 appliedScopeItems 引用同一清单与同一配合带。';
  left.outputs[0].key='elementToleranceTable';right.outputs[0].key='appliedScopeItems';
  right.method='核对输出，与 B07-011 共用同一清单。';
  assert.equal(routePlan([list,left,right],{}).length,3);
  right.method+='再读取 B07-011.elementToleranceTable 作对照。';
  assert.throws(()=>routePlan([list,left,right],{}),/PROJECT_DEPENDENCY_UNDECLARED/);
  right.method='与 B07-011 共用同一清单。';
  right.dependencies=[];
  assert.throws(()=>routePlan([list,left,right],{}),/PROJECT_DEPENDENCY_UNDECLARED/);
});

test('顶层增量也进入 parameters，重复路径和无效字段必须明确报错',()=>{
  const x=routePayload({draftId:'abc',problems:[{id:'material',method:'修订'}],modelChecks:[1],basis:['a']});
  assert.deepEqual(x.parameters.problems,[{id:'material',method:'修订'}]);
  assert.deepEqual(x.parameters.modelChecks,[1]);assert.deepEqual(x.basis,['a']);
  assert.throws(()=>routePayload({parameters:{problems:[]},problems:[{id:'a'}]}),/ROUTE_PATCH_INVALID/);
  assert.throws(()=>routePayload({draftId:'a',problemChanges:[{}]}),/ROUTE_PATCH_INVALID/);
});
test('本地修正只接受缺口、关联上下游和接入目标的新增前置',()=>{
  const key=problem('grade');const next=structuredClone(cards);
  next[1].dependencies=[{cardId:key.id,field:'force',unit:'N'}];
  next.push(key);
  const delta=revisionScope(cards,next,['material']);
  assert.deepEqual(new Set(delta.affected),new Set(['material','strength','grade']));
  assert.throws(()=>revisionScope(cards,[...next,problem('unrelated')],['material']),/ROUTE_REPAIR_SCOPE/);
  next[3].method='随意改写不相关的题';
  assert.throws(()=>revisionScope(cards,next,['material']),/ROUTE_REPAIR_SCOPE/);
  next[3].dependencies.push({cardId:'material',field:'force',unit:'N'});
  assert.throws(()=>revisionScope(cards,next,['material']),/ROUTE_REPAIR_SCOPE/);
  assert.deepEqual([...downstream(cards,['material'])],['material','strength']);
});

test('机械臂局部返修接受审核点名的待解上游与下游新增前置，交接汇总不能放宽边界',()=>{
  const before=[problem('dhGeometry'),problem('ik',['dhGeometry']),problem('hardStop',['ik']),
    problem('frame'),problem('dsh-cad-handoff',['dhGeometry','ik','hardStop','frame'])];
  const req={target:'ik',designFeedback:{gaps:['dhGeometry 缺依据，hardStop 请补校核，frameSize 见资料']}};
  const after=structuredClone(before);
  after[0].method='引用已读构型卡';after[2].dependencies.push({cardId:'switch',field:'force',unit:'N'});
  after.push(problem('switch',['limit']),problem('limit'));
  const named=reviewedRepairIds(before,req,{});
  assert.deepEqual(named,['dhGeometry','hardStop']);
  assert.deepEqual(reviewedRepairIds(before,req,{dhGeometry:{}}),['hardStop']);
  assert.throws(()=>revisionScope(before,after,['ik']),/ROUTE_REPAIR_SCOPE/);
  const rev=revisionScope(before,after,['ik'],named);
  assert.deepEqual(rev.changed,['dhGeometry','hardStop','switch','limit']);
  assert.throws(()=>revisionScope(before,after.filter(c=>c.id!=='ik'),['ik'],named),/ROUTE_REPAIR_SCOPE/);
  after.push(problem('unrelated'));
  after[4].dependencies.push({cardId:'unrelated',field:'force',unit:'N'});
  assert.throws(()=>revisionScope(before,after,['ik'],named),e=>e.message==='ROUTE_REPAIR_SCOPE'&&e.hint.includes('unrelated'));
});
test('单独归档的计算在同题设计尚未完成时保留；条件、单位或上游变化时连带失效',()=>{
  const math={identity:{cardId:'dsh-math',taskId:'job'},parameters:{target:'load',values:{force:{unit:'N',value:42}}}};
  const state={taskId:'job',cards,results:{other:{},strength:{}},mathResults:{load:math},coding:[{parameters:{sources:['strength']}}]};
  const update=structuredClone(cards);update[1].outputs[0].max=12;
  const rev=revisionScope(cards,update);
  applyRevision(state,update,rev);
  assert.deepEqual(state.mathResults,{load:math});assert.deepEqual(state.results,{other:{}});assert.deepEqual(state.coding,[]);
  const newer=structuredClone(update);newer[0].outputs[0].unit='kN';
  applyRevision(state,newer,revisionScope(update,newer));
  assert.deepEqual(state.mathResults,{});
});
test('卡版本更新不能沿用旧结论，调整顺序不重算',()=>{
  const original=structuredClone(cards);
  original[0].expertCard={sha256:'v1'};
  const next=structuredClone(original).reverse();
  assert.deepEqual(revisionScope(original,next).affected,[]);
  next.find(c=>c.id==='load').expertCard.sha256='v2';
  const state={results:{...results},cards:original};
  applyRevision(state,next,revisionScope(original,next));
  assert.deepEqual(state.results,{other:{}});
});

test('局部复审只看修改题、相邻接口和相关建模引用，CAD 汇总和远端题不反向扩大复审',()=>{
  const problems=[...cards,problem('end',['strength']),problem('dsh-cad-handoff',['end','other','strength'])];
  const model={parts:[{id:'shaft',dimensions:{d:'material.force'}},{id:'base',dimensions:{d:'other.force'}}],
    checks:[{basis:'strength.force',part:'shaft'},{basis:'other.force',part:'base'}]};
  const plan={problems,model,selected:problems.map(c=>({id:c.id})),lookupChecks:[{cardId:'material'},{cardId:'end'}]};
  assert.equal(auditSlice(plan).problems,problems);
  plan.reviewScope={mode:'delta',targets:['material'],changed:['material','dsh-cad-handoff'],affected:['material','strength','end','dsh-cad-handoff']};
  const audit=auditSlice(plan);
  assert.deepEqual(audit.problems.map(c=>c.id),['material','strength']);
  assert.ok(audit.problems[1].interfaceOnly);
  // 【2026-12-28 · 机械臂任务 20261228_101629_FC2A6126 · BUG-16】接口题必须携带完整依赖：
  //   旧断言要求把 strength 的依赖裁成只剩指向核心题的 material，正是审核把"视图裁剪"误判成
  //   "依赖缺失"的根因（现场 m-flangeCapacity 14 条依赖被裁成 3 条）。保留题仍需标记 interfaceOnly。
  assert.deepEqual(audit.problems[1].dependencies.map(d=>d.cardId),['load','material']);
  assert.deepEqual(audit.interfaces.find(c=>c.id==='end'),{id:'end'});
  const loadInterface=audit.interfaces.find(c=>c.id==='load');
  assert.deepEqual(loadInterface.outputs,['force:N']);
  assert.equal(loadInterface.interfaceOnly,true);
  assert.equal(loadInterface.problem,problems.find(c=>c.id==='load').problem,'接口题保留完整题面，不再输出只有 id 的空壳');
  assert.deepEqual(audit.model.parts.map(p=>p.id),['shaft']);
  assert.deepEqual(audit.model.checks.map(c=>c.part),['shaft']);
  assert.deepEqual(audit.lookupChecks,[{cardId:'material'}]);
  assert.ok(!audit.selected.some(c=>c.id==='other'));
  plan.reviewScope.modelChanged=true;
  assert.deepEqual(auditSlice(plan).model,model);
});

test('机械臂的下游用途与真实反向读取分开处理，后者禁止建议补成环',()=>{
  const source=problem('V5-H04-003'),stop=problem('hardStop',[source.id]);
  source.method='核算电寿命，输出是否加中间继电器的结论，作为hardStop开关选型的电气依据。故不引用hardStop任何输出。';
  assert.equal(routePlan([source,stop],{}).length,2);
  source.method='输出结论，供 hardStop 的限位设计使用。';
  assert.equal(routePlan([source,stop],{}).length,2);
  source.method+='再读取 hardStop.force 作载荷。';
  assert.throws(()=>routePlan([source,stop],{}),e=>e.message.startsWith('PROJECT_DEPENDENCY_UNDECLARED')&&
    e.errors[0].fix.includes('成环')&&!e.errors[0].patch);
  source.method='核算电寿命，另由 hardStop 核算挡块挤压。';
  assert.equal(routePlan([source,stop],{}).length,2);
  stop.dependencies=[];
  source.method='采用 hardStop 的输出。';
  assert.throws(()=>routePlan([source,stop],{}),e=>e.errors[0].patch.dependencies[0].cardId==='hardStop');
});

test('同批题面错误、两个独立依赖环、非法依赖和自环一次定位，不报下游为环成员',()=>{
  const bad={...problem('a',['b']),method:''},invalid=problem('consumer',['badKey']);
  const rows=[bad,problem('b',['a']),problem('c',['d']),problem('d',['c']),problem('self',['self']),invalid,problem('end',['a'])];
  assert.throws(()=>routePlan(rows,{}),e=>{
    assert.match(e.message,/PROJECT_PROBLEM_INVALID/);
    assert.ok(e.errors.some(x=>x.error.includes('PROJECT_DEPENDENCY_INVALID: consumer')));
    const cycle=e.errors.find(x=>x.error==='PROJECT_DEPENDENCY_CYCLE');
    assert.match(cycle?.hint,/a → b → a|b → a → b/);
    assert.match(cycle.hint,/c → d → c|d → c → d/);
    assert.match(cycle.hint,/self → self/);assert.doesNotMatch(cycle.hint,/end/);
    return true;
  });
});

test('减速器回差按角分、角秒和度换算，量纲不符时指出实际字段',()=>{
  const task={role:'math',rule:'convert',inputs:[],outputs:[{key:'backlashDeg',unit:'°'}]};
  const verify=(value,unit)=>verifyResult(task,{dependencies:[{value,unit}]},
    {basis:[],parameters:{backlashDeg:{value:0.05,unit:'°'}}});
  verify(3,'′');verify(180,'″');
  assert.equal(measured(1,'°',{key:'arcmin',unit:'′'}),60);
  assert.throws(()=>verify(3,'mm'),/PROJECT_UNIT_MISMATCH: backlashDeg/);
  assert.throws(()=>verify(3,'°'),/PROJECT_CALCULATION_MISMATCH/);
});
