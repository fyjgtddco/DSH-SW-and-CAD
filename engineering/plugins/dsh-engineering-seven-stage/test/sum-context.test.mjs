import assert from 'node:assert/strict';
import test from 'node:test';
import {dispatchInputGaps,problem,routePlan,verifyResult} from '../lib/project-plan.js';

const basis={id:'basis',role:'design',problem:'任务里程口径',method:'核对往返和储备',inputs:[],dependencies:[],
  outputs:[{key:'range',unit:'text'},{key:'allowance',unit:'m'},{key:'reserve',unit:'text'}],
  checks:[{id:'scope',criterion:'覆盖应急储备'}]};
const range={id:'missionRangeTotal',role:'math',rule:'sum',problem:'合计里程',method:'按往返和应急里程求和',
  inputs:[{key:'roundTrip',value:5,unit:'km'}],
  dependencies:basis.outputs.map(({key,unit})=>({cardId:basis.id,field:key,unit})),
  outputs:[{key:'total',unit:'km'}],checks:[{id:'totalCheck',criterion:'复核合计'}]};

test('2.1 求和保留文本前置，3.x 只对已声明的数值逐项换算复核',()=>{
  const [task]=routePlan([range,basis],{},new Set(['missionRangeTotal.total']));
  assert.deepEqual(task.dependencies,range.dependencies);
  assert.deepEqual(dispatchInputGaps([task,basis],{},{focus:[task.id]}),[]);
  const deps=[{unit:'text',value:'往返合计'},{unit:'m',value:1000},{unit:'text',value:'另留储备'}];
  const check=(dependencies,value)=>verifyResult(task,{packet:{inputs:{roundTrip:range.inputs[0]}},dependencies},
    {parameters:{total:{value}},basis:[]});
  check([...deps,{unit:'km',value:9}],6);
  assert.throws(()=>check(deps,5),/PROJECT_CALCULATION_MISMATCH/);
  assert.throws(()=>check(deps.slice(0,-1),6),/PROJECT_CALCULATION_RULE_REQUIRED/);
  assert.throws(()=>check([deps[0],deps[2],deps[2]],5),/PROJECT_UNIT_MISMATCH/);
  assert.throws(()=>check([deps[1],deps[1],deps[2]],6),/PROJECT_CALCULATION_RULE_REQUIRED/);
  assert.throws(()=>routePlan([range,{...basis,outputs:basis.outputs.slice(1)}],{}),/PROJECT_DEPENDENCY_INVALID/);
});

test('文本依据不能凑操作数，明确占位的数值不能当作设计初值',()=>{
  const context=range.dependencies.filter(d=>d.unit==='text');
  const sum={...range,dependencies:context};
  assert.throws(()=>problem(sum),e=>e.message==='PROJECT_CALCULATION_RULE_REQUIRED'&&
    /操作数 1 个/.test(e.hint)&&/文本.*不参与/.test(e.hint));
  const extra={key:'reserve',unit:'km',value:1};
  const valid={...sum,inputs:[...sum.inputs,extra]};
  assert.equal(problem(valid).rule,'sum');
  assert.throws(()=>problem({...valid,inputs:[...valid.inputs,{key:'memo',unit:'text',value:'说明'}]}),/PROJECT_CALCULATION_RULE_REQUIRED/);
  assert.throws(()=>problem({...valid,inputs:[...valid.inputs,{key:'mass',unit:'kg',value:3}]}),/PROJECT_UNIT_MISMATCH/);
  const bad={...sum,inputs:[...sum.inputs,{...extra,value:0,question:'取0作为单独核定前的待定占位输入'}]};
  assert.throws(()=>problem(bad),/PROJECT_INPUT_SOURCE_INVALID/);
  assert.ok(dispatchInputGaps([bad,basis]).some(g=>g.code==='PROJECT_INPUT_SOURCE_INVALID'));
  assert.doesNotThrow(()=>problem({...sum,inputs:[...sum.inputs,{...extra,value:0,question:'该工况没有额外里程'}]}));
});
