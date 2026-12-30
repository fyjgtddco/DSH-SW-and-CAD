import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchInputGaps, numeric, problem, routePlan} from '../lib/project-plan.js';

const task=(id,outputs,extra={})=>({id,role:'design',problem:'计算'+id,method:'按已知条件推导',inputs:[],
  outputs:Object.entries(outputs).map(([key,unit])=>({key,unit})),dependencies:[],
  checks:[{id:'check',criterion:'复算并核对量纲'}],...extra});

test('转台角加速度可由角位移或角速度与时间推导，改名的同单位初值不能充当结果',()=>{
  const input=(key,unit)=>({key,unit,value:2,question:'试算初值'});
  const time=input('rampTime','ms');
  const row=task('turntable',{acceleration:'rad/s²'},{inputs:[input('step','deg'),time]});
  assert.deepEqual(dispatchInputGaps([row]),[]);
  row.inputs=[input('rate','rad/s'),time];
  assert.deepEqual(dispatchInputGaps([row]),[]);
  row.inputs=[input('travel','mm'),time,input('guess','rad/s^2')];
  row.method='acceleration=travel/rampTime';
  const [gap]=dispatchInputGaps([row]);
  assert.match(gap.hint,/acceleration.*角/);
  assert.ok(gap.fields.includes('dependencies'));
  assert.deepEqual(dispatchInputGaps([row],{guess:{unit:'rad/s²',value:2}}),[]);
});

test('刚度需要载荷与真实位移，或弹性模量、截面和跨距，不能把许用值或外形尺寸当位移',()=>{
  const source=task('rig',{force:'kN',deflection:'mm',width:'mm',allowableDeflection:'mm',span:'mm',modulus:'GPa',inertia:'mm⁴'});
  const row=task('support',{stiffness:'N/mm'});
  const check=(...keys)=>{
    row.dependencies=source.outputs.filter(o=>keys.includes(o.key)).map(o=>({cardId:source.id,field:o.key,unit:o.unit}));
    return dispatchInputGaps([source,row],{},{focus:[row]});
  };
  assert.deepEqual(check('force','deflection'),[]);
  assert.deepEqual(check('modulus','span','inertia'),[]);
  assert.match(check('force','width','allowableDeflection')[0].hint,/stiffness.*位移/);
  assert.match(check('modulus','inertia')[0].hint,/跨距/);
});

test('液压压机的 Math 预派一次定位工况、力及精度缺口，补卡、计数和算例同样检查',()=>{
  const meta=task('config',{stations:'个',modes:'—',datum:'text'});
  const dependencies=meta.outputs.map(o=>({cardId:meta.id,field:o.key,unit:o.unit}));
  const motion=task('feed',{travel:'mm',period:'s',mode:'text'},{method:'手册示例为 5 s，不作为工况'});
  const clamp=task('clamp',{thrust:'N'},{cardReview:{},dependencies});
  const budget=task('position',{positionBudget:'mm'},{problem:'分配定位精度预算',dependencies});
  assert.deepEqual(numeric(motion),motion.outputs.slice(0,2));
  assert.deepEqual(numeric({...motion,id:'dsh-cad-handoff'}),[]);
  assert.equal(dispatchInputGaps([meta,{...clamp,role:'math',rule:'convert',dependencies:dependencies.slice(0,1)}])[0].code,
    'PROJECT_MATH_INPUTS_REQUIRED');
  const rows=[meta,motion,clamp,budget];
  const errors=dispatchInputGaps(rows);
  assert.deepEqual(errors.map(g=>g.problemId),['feed','clamp','position']);
  assert.ok(errors.every(g=>g.code==='PROJECT_MATH_INPUTS_REQUIRED'&&g.missingPath.includes(g.problemId)));
  assert.match(errors[0].hint,/行程.*节拍/);
  motion.inputs=[{key:'toolPitch',unit:'cm',value:12}];
  assert.match(dispatchInputGaps(rows)[0].hint,/时间/);
  motion.inputs.push({key:'dwell',unit:'ms',value:500});
  clamp.inputs=[{key:'pressure',unit:'MPa',value:2},{key:'area',unit:'mm²',value:500}];
  budget.dependencies=[...dependencies,{cardId:motion.id,field:'travel',unit:'mm'}];
  assert.deepEqual(dispatchInputGaps(rows).map(x=>x.problemId),['position']); // 行程不能冒充总指标
  budget.inputs=[{key:'tolerance',unit:'mm'}];
  const confirmed={tolerance:{value:50,unit:'μm',source:{messageId:'test'}}};
  const plan=routePlan(rows,confirmed);
  assert.equal(plan[3].inputs[0].source,'confirmed');
  assert.deepEqual(dispatchInputGaps(plan,confirmed),[]);
  budget.dependencies.at(-1).unit='kg';
  assert.equal(dispatchInputGaps(rows,confirmed,{focus:[budget]})[0].code,'PROJECT_DEPENDENCY_INVALID');
});

test('独立结构尺寸、跨量纲电功率公式及已核查表允许派发，题外键与未核数据不能代入',()=>{
  const sizing=task('box',{diameter:'mm'},{problem:'自主设计外形尺寸',method:'按安装空间初选'});
  const power=task('heater',{watts:'W'},{method:'watts=voltage*current',
    inputs:[{key:'voltage',unit:'V',value:24},{key:'current',unit:'A',value:'1.5'}]});
  const sheet=task('sheet',{resistivity:'Ω·m'},{method:'按已核材料牌号查表'});
  const plan=routePlan([sizing,power,sheet],{});
  assert.equal(plan[1].inputs[1].value,1.5);
  assert.equal(plan[1].inputs[1].source,'2.1 设计初值');
  assert.deepEqual(dispatchInputGaps(plan).map(g=>g.problemId),['sheet']);
  const lookup={cardId:'sheet',status:'ready',tables:[{columns:['grade','resistivity_Ω·m']}]};
  assert.deepEqual(dispatchInputGaps(plan,{},{lookupChecks:[lookup]}),[]);
  assert.equal(dispatchInputGaps([sheet],{},{lookupChecks:[{...lookup,tables:[{columns:['grade','density']}]}]})[0].problemId,'sheet');
  power.inputs.pop();
  assert.equal(dispatchInputGaps([power])[0].code,'PROJECT_MATH_INPUTS_REQUIRED');
  const f=power.inputs[0];
  for(const value of ['',false,[],Infinity,'待核'])assert.throws(
    ()=>problem({...power,inputs:[{...f,value}]}),/PROJECT_INPUT_VALUE_INVALID/);
  for(const change of [{source:'external'},{source:'confirmed'},{status:'pending'},{question:'供应商给定值待核'}])
    assert.throws(()=>problem({...power,inputs:[{...f,...change}]}),/PROJECT_INPUT_SOURCE_INVALID/);
  assert.throws(()=>problem({...power,inputs:[{...f,max:20}]}),/PROJECT_OUT_OF_RANGE/);
  assert.throws(()=>problem(power,{voltage:{value:12,unit:'V'}}),/PROJECT_INPUT_VALUE_CONFLICT/);
  assert.throws(()=>problem(power,{voltage:{value:24,unit:'s'}}),/PROJECT_UNIT_MISMATCH/);
  const copy={...power,inputs:[{key:'watts',unit:'W',value:30}]};
  assert.equal(dispatchInputGaps([copy])[0].code,'PROJECT_INPUT_SOURCE_INVALID');
  assert.match(dispatchInputGaps([task('spec',{data:'参数字典'})])[0].hint,/text/);
});

test('同题多种量纲和表列独立核对，供热功率不能由材料质量或题面数字代替',()=>{
  const sheet=task('sheet',{width:'mm',mass:'kg',strength:'MPa',heat:'W'},
    {inputs:[{key:'space',unit:'cm',value:1}],method:'从原表取数，示例功率为 10 W'});
  const [gap]=dispatchInputGaps([sheet]);
  assert.match(gap.hint,/kg.*MPa.*W/);
  const lookupChecks=[{cardId:'sheet',status:'ready',tables:[{columns:['grade','strength_MPa']}]}];
  sheet.inputs.push({key:'stock',unit:'kg',value:3});
  const [recheck]=dispatchInputGaps([sheet],{},{lookupChecks});
  assert.match(recheck.hint,/W/);
  assert.doesNotMatch(recheck.hint,/kg|MPa/);
  sheet.inputs.push({key:'duration',unit:'s',value:10},{key:'energy',unit:'J',value:100});
  assert.deepEqual(dispatchInputGaps([sheet],{},{lookupChecks}),[]);
  sheet.inputs.pop();
  sheet.inputs.push({key:'capacity',unit:'J/(kg·K)',value:400},{key:'rise',unit:'K',value:10});
  assert.deepEqual(dispatchInputGaps([sheet],{},{lookupChecks}),[]);
  const spindle=task('spindle',{moment:'N·m',speed:'m/s'},{
    inputs:[{key:'rotation',unit:'rpm',value:100},{key:'power',unit:'kW',value:1}]});
  assert.match(dispatchInputGaps([spindle])[0].hint,/m\/s/);
  spindle.inputs.push({key:'diameter',unit:'mm',value:20});
  spindle.method='speed=diameter×rotation×π/60000';
  assert.deepEqual(dispatchInputGaps([spindle]),[]);
});

test('算术规则错误同时检查本题的缺失上游、单位和下游引用，不会签发诊断用的副本',()=>{
  const source=task('source',{rated:'kW'});
  const calc=task('result',{power:'kW'},{role:'math',rule:'invalid',dependencies:[
    {cardId:'source',field:'rated',unit:'W'},{cardId:'missing',field:'raw',unit:'kW'}]});
  const consumer=task('consumer',{result:'text'},{dependencies:[{cardId:'result',field:'badName',unit:'kW'}]});
  assert.throws(()=>routePlan([source,calc,consumer],{}),e=>{
    assert.equal(e.message,'PROJECT_CALCULATION_RULE_REQUIRED');
    assert.deepEqual(e.errors.filter(x=>x.error.startsWith('PROJECT_DEPENDENCY_INVALID')).map(x=>x.problemId),
      ['result','result','consumer']);
    assert.equal(calc.role,'math');
    return true;
  });
});

test('待实测且与待求量重名时一次定位两因，改名或只在 method 代入仍缺来源',()=>{
  const confirmed={mode:{value:'连续',unit:'text'}};
  const row=task('pump',{flow:'L/min'},{inputs:[
    {key:'mode',unit:'text'},
    {key:'flow',unit:'L/min',value:15,question:'额定工况下的流量估算，待实测核定'}
  ]});
  const before=structuredClone(row);
  const [gap]=dispatchInputGaps([row],confirmed);
  assert.equal(gap.missingPath,'parameters.problems[id=pump].inputs[1]');
  assert.match(gap.hint,/flow.*question.*待实测/);
  assert.match(gap.hint,/待求输出.*flow_init.*独立依据/);
  assert.match(gap.hint,/改名.*删.*method/);
  assert.throws(()=>routePlan([row],confirmed),err=>{
    assert.equal(err.missingPath,gap.missingPath);
    assert.equal(err.errors[0].hint,gap.hint);
    return true;
  });
  assert.deepEqual(row,before);
  row.inputs[1].key='flow_init';
  const [again]=dispatchInputGaps([row],confirmed);
  assert.equal(again.code,'PROJECT_INPUT_SOURCE_INVALID');
  assert.match(again.hint,/question.*待实测/);
  assert.doesNotMatch(again.hint,/重名/);
  row.inputs.pop();
  row.method='取流量初值 15 L/min';
  assert.equal(dispatchInputGaps([row],confirmed)[0].code,'PROJECT_MATH_INPUTS_REQUIRED');
});

test('独立初值提示避开已确认键和本题占用名，保留真人回执，逐项说明未核来源',()=>{
  const confirmed={span:{value:70,unit:'mm'},width_init:{value:55,unit:'mm'}};
  const row=task('fixture',{span:'mm',width:'mm',width_init2:'mm'},{inputs:[
    {key:'span',unit:'mm'}, {key:'width',unit:'mm',value:60,question:'按在用夹具开口尺寸取值'},
    {key:'width_init3',unit:'mm',value:40,status:'pending'},
    {key:'height',unit:'mm',value:20,evidenceStatus:'待核'},
    {key:'pitch',unit:'mm',value:10,source:'external'}
  ]});
  const gaps=dispatchInputGaps([row],confirmed);
  assert.deepEqual(gaps.map(e=>e.missingPath.split('.').at(-1)),['inputs[1]','inputs[2]','inputs[3]','inputs[4]']);
  assert.match(gaps[0].hint,/width.*待求输出.*width_init4.*独立依据/);
  assert.match(gaps[1].hint,/status.*pending/);
  assert.match(gaps[2].hint,/evidenceStatus.*待核/);
  assert.match(gaps[3].hint,/source.*external/);
  row.inputs=[row.inputs[0],{...row.inputs[1],key:'width_init4'}];
  const [plan]=routePlan([row],confirmed);
  assert.equal(plan.inputs[0].source,'confirmed');
  assert.deepEqual(dispatchInputGaps([plan],confirmed),[]);
});
