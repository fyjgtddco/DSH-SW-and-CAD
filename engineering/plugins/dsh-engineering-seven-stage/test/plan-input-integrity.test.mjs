import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchInputGaps, routePlan} from '../lib/project-plan.js';

const plan=(id,key,unit)=>({id,problem:'计算'+id,method:'按工艺条件推算',inputs:[],dependencies:[],
  outputs:[{key,unit}],checks:[{id:'verify',criterion:'按实物工况复算'}]});

test('输入来源错误不遮蔽算术元数，保留首错，每个规则只报一次',()=>{
  const source=plan('feed','rate','kg/h');
  for(const [rule,n] of [['convert',2],['difference',3],['sum',1]]){
    const row={...plan('dose','total','kg/h'),role:'math',rule,
      inputs:[{key:'base',value:2,unit:'kg/h',source:'外部待核'}],
      dependencies:n>1?[{cardId:'feed',field:'rate',unit:'kg/h'}]:[]};
    if(n===3)row.inputs.push({key:'trim',unit:'kg/h',value:1});
    const before=structuredClone(row);
    const check=()=>routePlan([source,row],{});
    assert.throws(check,e=>{
      assert.match(e.message,/^PROJECT_INPUT_SOURCE_INVALID/);
      const rules=e.errors.filter(x=>x.error==='PROJECT_CALCULATION_RULE_REQUIRED');
      assert.equal(rules.length,1);
      assert.equal(rules[0].problemId,'dose');
      assert.match(rules[0].missingPath,/\.rule$/);
      assert.match(rules[0].hint,new RegExp('操作数 '+n+' 个'));
      assert.doesNotMatch(e.hint,/2 道题校验不合格/);
      return true;
    });
    assert.deepEqual(row,before);
    row.inputs[0].source='design';
    assert.throws(check,e=>e.errors.filter(x=>x.error==='PROJECT_CALCULATION_RULE_REQUIRED').length===1);
  }
});

test('已声明公式所需的上游量不能用同单位布置初值代替，保留局部变量及明确绑定',()=>{
  const upstream=plan('hopper','batchMass','kg');
  const tank={...plan('tank','volume','m³'),method:'volume=batchMass/density；布置初值另作对照',
    inputs:[{key:'layout',unit:'m³',value:5},{key:'density',unit:'kg/m³',value:800}]};
  const gaps=()=>dispatchInputGaps([upstream,tank],{},{focus:['tank']});
  for(const name of ['batchMass','hopper.batchMass']){
    tank.method='volume='+name+'/density；布置初值另作对照';
    const [gap]=gaps();
    assert.equal(gap?.code,'PROJECT_MATH_INPUTS_REQUIRED');
    assert.match(gap.hint,/batchMass/);
    tank.dependencies=[{cardId:'hopper',field:'batchMass',unit:'kg'}];
    assert.deepEqual(gaps(),[]);
    tank.dependencies=[];
  }
  tank.method='batchMass=layout*density；volume=batchMass/density';
  assert.deepEqual(gaps(),[]);
  tank.method='按工况计算';
  tank.outputs[0].context={part:'tank',condition:'排空前',datum:'batchMass/density'};
  assert.equal(gaps()[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
  delete tank.outputs[0].context;
  tank.method='m=hopper.batchMass；volume=m/density';
  assert.equal(gaps()[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
  tank.dependencies=[{cardId:'hopper',field:'batchMass',unit:'kg'}];
  assert.deepEqual(gaps(),[]);
  tank.inputs.shift();
  assert.deepEqual(gaps(),[]);
});

test('同一道题中的中间输出无需反向依赖本题',()=>{
  const row={...plan('housing','height','mm'),method:'height=offset + wall',
    inputs:[{key:'offset',unit:'mm',value:30},{key:'wallInit',unit:'mm',value:4}]};
  row.outputs.push({key:'wall',unit:'mm'});
  assert.deepEqual(dispatchInputGaps([row]),[]);
});

test('内置量纲可判定的错误不能用同单位参考值掩盖',()=>{
  const row={...plan('heater','energy','kWh'),method:'energy=power/duration',
    inputs:[{key:'prior',unit:'Wh',value:1400},{key:'power',unit:'kW',value:1.5},
      {key:'duration',unit:'h',value:1}]};
  assert.equal(dispatchInputGaps([row])[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
  row.method='energy=power*duration';
  assert.deepEqual(dispatchInputGaps([row]),[]);
});

test('圆管分流的数量是无量纲因子，不能用长度或文本代替',()=>{
  const row={...plan('manifold','diameter','mm'),method:'diameter=sqrt(4 × area / channels / π)',
    inputs:[{key:'spacing',unit:'mm',value:150},{key:'area',unit:'mm²',value:2400},
      {key:'channels',unit:'根',value:4}]};
  assert.deepEqual(dispatchInputGaps([row]),[]);
  for(const [unit,value] of [['mm',4],['text','4']]){
    row.inputs[2]={key:'channels',unit,value};
    assert.equal(dispatchInputGaps([row])[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
  }
});
