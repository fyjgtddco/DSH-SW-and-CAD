import test from 'node:test';
import assert from 'node:assert/strict';
import {problem,routePlan,verifyResult} from '../lib/project-plan.js';
import {reviewedRepairIds,revisionScope} from '../lib/route-revision.js';
import {bindParameters,derivationViolations} from '../lib/card-library/routing.js';

const ref=(cardId,field='length',unit='mm')=>({cardId,field,unit});
const task=(id,dependencies=[])=>({id,role:'design',problem:'核对设计',method:'查验输出',
  inputs:[],outputs:[{key:'length',unit:'mm'}],checks:[{id:'check',criterion:'符合工况'}],dependencies});

test('异名比较要求显式差值、同量同单位，保留真实字段，按 B−A 复算',()=>{
  for(const [a,b,unit] of [
    ['requiredReachMM','maxReach','mm'],
    ['requiredTorqueTotal','ratedTorque','N·m'],
    ['maxWorkingStressMPa','allowableStressMPa','MPa'],
  ]){
    const same=unit==='MPa';
    const dependencies=[ref('demand',a,unit),ref(same?'demand':'capacity',b,unit)];
    const spec={...task('margin',dependencies),role:'math',rule:'compare',compareAs:'difference',
      outputs:[{key:'margin',unit}]};
    const jobs=[{...task('demand'),outputs:[{key:a,unit},...(same?[{key:b,unit}]:[])]},
      ...(same?[]:[{...task('capacity'),outputs:[{key:b,unit}]}]),spec,task('consumer',[ref('margin','margin',unit)])];
    const selected=routePlan(jobs,{}).find(t=>t.id==='margin');
    assert.deepEqual(selected.dependencies,dependencies);
    assert.equal(selected.compareAs,'difference');
    const check=value=>verifyResult(selected,{dependencies:[{value:30,unit},{value:45,unit}]},{parameters:{margin:{value,unit}}});
    check(15);
    assert.throws(()=>check(-15),/PROJECT_CALCULATION_MISMATCH/);
    for(const change of [{compareAs:undefined},{compareAs:'ratio'},
      {dependencies:[dependencies[0],ref('other','requiredMass',unit)]},
      {dependencies:[dependencies[0],ref('other',b,'kg')]},
      {dependencies:[ref('one','ratedAxis1Torque',unit),ref('two','requiredAxis2Torque',unit)]}])
      assert.throws(()=>problem({...spec,...change}),/PROJECT_COMPARABLE_RESULTS_REQUIRED/);
  }
});

test('比较格式错误不把它引用过的计算误报为孤立，算术题按题号一并列出',()=>{
  const calc={...task('sum',[ref('source')]),role:'math',rule:'convert'};
  const bad={...task('margin',[ref('sum'),ref('limit','targetLength')]),role:'math',rule:'compare'};
  const limit={...task('limit'),outputs:[{key:'targetLength',unit:'mm'}]};
  const missing=id=>({...task(id),role:'math'});
  assert.throws(()=>routePlan([task('source'),calc,limit,bad,missing('calcA'),missing('calcB')],{}),e=>{
    assert.deepEqual(e.errors.map(r=>r.problemId),['margin','calcA','calcB']);
    assert.doesNotMatch(e.hint,/未消费输出/);
    return true;
  });
});

test('几何缺失只推荐有真实输出且不成环的来源，包括尚未补齐的必选边',()=>{
  const workspace={...task('V5-C01-008',[ref('linkGeometry','toolOffset')]),outputs:[{key:'envelopeRadius',unit:'mm'}]};
  const rows=[workspace,task('upstream'),task('downstream',[ref(workspace.id,'envelopeRadius')]),task('finalLink')];
  assert.throws(()=>routePlan(rows,{},new Set(),40,[{owner:'finalLink',target:workspace.id}]),e=>{
    assert.deepEqual(e.errors.map(r=>r.error.split(':')[0]),['PROJECT_DEPENDENCY_INVALID','PROJECT_WORKSPACE_GEOMETRY_REQUIRED']);
    for(const issue of e.errors)assert.deepEqual(issue.allowedValues,['upstream.length:mm']);
    return true;
  });
  assert.throws(()=>routePlan([workspace],{}),e=>e.errors.every(x=>!x.allowedValues.length));
  const upstream=task('linkGeometry');
  upstream.outputs=[{key:'toolOffset',unit:'mm'}];
  assert.doesNotThrow(()=>routePlan([workspace,upstream],{}));
});

test('带完整来源的 inputs 作为真实依赖进入拓扑和消费检查，普通同名输入不算引用',()=>{
  const source=task('source'),sum={...task('sum',[ref('source')]),role:'math',rule:'convert'};
  const use=task('use');
  use.inputs=[ref('sum')];
  assert.deepEqual(routePlan([source,sum,use],{})[2].dependencies,[ref('sum')]);
  use.inputs=[{key:'length',unit:'mm',question:'基线长度',options:['10 mm','20 mm']}];
  assert.throws(()=>routePlan([source,sum,use],{}),/PROJECT_UNUSED_RESULT/);
  use.inputs=[ref('sum','bogus')];
  assert.throws(()=>routePlan([source,sum,use],{}),/PROJECT_DEPENDENCY_INVALID/);
  use.inputs=[ref('sum')];
  source.inputs=[ref('use')];
  assert.throws(()=>routePlan([source,sum,use],{}),/PROJECT_DEPENDENCY_CYCLE/);
});

test('审核退回可继续修已准入的待解前置，不准越过范围或改写完成结果',()=>{
  const cards=[task('motorSampleSpec'),task('V5-B04-031',[ref('motorSampleSpec')]),
    task('motorSideLoadCalc',[ref('motorSampleSpec')]),task('V5-B04-018',[ref('motorSideLoadCalc')]),
    task('driveMatch',[ref('V5-B04-018'),ref('V5-B04-031')]),task('other'),task('finished')];
  const request={target:'V5-B04-018',designFeedback:{gaps:['motorSideLoadCalc 补足惯量依据']},
    priorRepairIds:['motorSampleSpec','V5-B04-031','finished']};
  const allowed=reviewedRepairIds(cards,request,{finished:{}});
  assert.deepEqual(allowed,['motorSampleSpec','V5-B04-031','motorSideLoadCalc']);
  const changed=structuredClone(cards);
  for(const row of changed.slice(0,2))row.method='核对转速基准';
  const scope=()=>revisionScope(cards,changed,[request.target],allowed);
  assert.deepEqual(scope().changed,['motorSampleSpec','V5-B04-031']);
  changed[5].method='越界变更';
  assert.throws(scope,e=>e.message==='ROUTE_REPAIR_SCOPE'&&e.hint.includes('other')&&e.hint.includes('不要删题'));
  assert.deepEqual(reviewedRepairIds(cards,{...request,designFeedback:null},{}),[]);
});

test('一轮列出所有推导命中及完整词表，否定和缺口说明不伪装为证据',()=>{
  const t={...task('D01-01'),outputs:['routeInputList','life'].map(key=>({key,unit:'text'}))};
  const row=derivation=>({part:'assembly',location:'关节',meaning:'寿命',condition:'带载',datum:'基座',derivation});
  assert.throws(()=>bindParameters(t,{}, {},{bindings:{routeInputList:row('待核'),life:row('采用算例')}}),e=>{
    assert.equal(e.message,'CARD_DESIGN_DERIVATION_REQUIRED: D01-01.routeInputList');
    assert.match(e.hint,/routeInputList.+待核.+life.+算例.+完整禁用词表.+TBD/);
    assert.match(e.hint,/support/);
    return true;
  });
  assert.deepEqual(derivationViolations('非实测，未采用假设、算例或测试数据'),[]);
});
