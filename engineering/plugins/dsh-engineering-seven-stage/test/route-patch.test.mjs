import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {install} from '../lib/index.js';
import {dispatchInputGaps,measured,problem,routePlan,verifyResult} from '../lib/project-plan.js';
import {patchModelChecks,routePayload} from '../lib/route-revision.js';
import {refineScope,scopeText} from '../lib/card-library/fields.js';
import {scopeFacts} from '../lib/card-library/engineering-coverage.js';
import {resolveCardPackageDir} from '../lib/card-library/card-package.js';

const checks=[
  {scopeKey:'fit',part:'shaft',basis:'stock.diameter',criterion:'校核实测外径'},
  {scopeKey:'fit',part:'bore',basis:'housing.inner',criterion:'校核实测孔径'},
  {scopeKey:'flow',part:'assembly',basis:'rate.flow',criterion:'复核实测流量'}
];

test('混合嵌套与带点的路线字段不能漏掉部件，也不能替用户选冲突版本',()=>{
  const problems=[{id:'stock'}],modelParts=[{id:'shaft'},{id:'bore'}];
  const patch={draftId:'d',parameters:{problems},'parameters.modelParts':modelParts,
    'parameters.replaceModelChecks':true,modelChecks:checks};
  assert.deepEqual(routePayload(patch),{draftId:'d',parameters:{problems,modelParts,modelChecks:checks,replaceModelChecks:true}});
  for(const extra of [{modelParts},{parameters:{problems,modelParts}},{'parameters.modelPart':[]},
    {'parameters.modelParts.0':{}},{'parameters.__proto__':{}},{parameters:{problems,'parameters.modelParts':modelParts}}])
    assert.throws(()=>routePayload({...patch,...extra}),/ROUTE_PATCH_INVALID/);
});

test('校核表按唯一标识增补，拒绝歧义、重复定位、隐式删除及无表替换',()=>{
  const before=structuredClone(checks);
  const edit={scopeKey:'fit',criterion:'取内孔实测值'};
  assert.throws(()=>patchModelChecks(checks,[edit]),/ROUTE_PATCH_INVALID/);
  assert.throws(()=>patchModelChecks(checks,[{...edit,part:'ghost',basis:'stock.diameter'}]),/ROUTE_PATCH_INVALID/);
  assert.throws(()=>patchModelChecks(checks,[checks[1],checks[1]]),/ROUTE_PATCH_INVALID/);
  assert.throws(()=>patchModelChecks(checks,[{scopeKey:'flow',delete:true}]),/ROUTE_PATCH_INVALID/);
  assert.throws(()=>routePayload({draftId:'d',replaceModelChecks:true}),/ROUTE_PATCH_INVALID/);
  assert.deepEqual(patchModelChecks(checks,[]),before);
  const added={part:'assembly',basis:'sizing.volume',criterion:'复核最大容量'};
  const rows=patchModelChecks(checks,[{...checks[1],...edit},{scopeKey:'flow',criterion:'核对单位'},added]);
  assert.deepEqual(rows,[checks[0],{...checks[1],...edit},{...checks[2],criterion:'核对单位'},added]);
  assert.deepEqual(checks,before);
  assert.deepEqual(patchModelChecks([added],[{...added,scopeKey:'capacity',criterion:'修正容量核对'}]),
    [{...added,scopeKey:'capacity',criterion:'修正容量核对'}]);
});

test('选项举例不触发搬运和抓取分支，保留原始回执和实际工况',()=>{
  const value='自动化工具（例如搬运、抓取）';
  const inputs={activity:{value,unit:'text',source:{messageId:'m'}}};
  const ask=raw=>{
    const keys=[];
    refineScope(raw,inputs,k=>keys.push(k));
    return keys;
  };
  assert.ok(!ask('设计工装').includes('scopeContact'));
  assert.ok(ask('设计抓取工装').includes('scopeContact'));
  assert.equal(inputs.activity.value,value);
  assert.equal(scopeText('循环负荷（每小时两次）'),'循环负荷（每小时两次）');
  assert.equal(scopeText('试验（如有冲击须重算）'),'试验（如有冲击须重算）');
  assert.ok(scopeFacts({inputs,operatingConditions:[value]}).every(row=>!row.text.includes('抓取')));
});

test('总体尺寸推算首轮区分文字工况、独立初选值和待求输出，拒绝重名与未核值',()=>{
  const confirmed={mode:{unit:'text',value:'两种转运模式'}};
  const row={id:'box',problem:'推算包装箱尺寸',method:'按内部长度和板厚推算外形，再做干涉校核。',
    outputs:[{key:'outerLength',unit:'mm',value:170}],dependencies:[]};
  const mode={key:'mode',unit:'text'};
  const gaps=inputs=>dispatchInputGaps([{...row,inputs}],confirmed);
  for(const inputs of [[],[mode]]){
    const [gap]=gaps(inputs);
    assert.equal(gap.code,'PROJECT_MATH_INPUTS_REQUIRED');
    assert.match(gap.hint,/outerLength.*mm/);
    assert.match(gap.hint,/outputs.*value/);
    assert.match(gap.hint,/key,unit,value,question/);
    if(inputs.length)assert.match(gap.hint,/mode.*text/);
  }
  const size={key:'innerLength',unit:'mm',value:150,question:'由已选容器包络与间隙确定的箱内初选长度'};
  assert.deepEqual(gaps([mode,size]),[]);
  assert.equal(gaps([{...size,key:'outerLength'}])[0].code,'PROJECT_INPUT_SOURCE_INVALID');
  assert.equal(gaps([{...size,question:'未核实的估计'}])[0].code,'PROJECT_INPUT_SOURCE_INVALID');
  const [gap]=dispatchInputGaps([{...row,method:'height=volume/area，校核包装箱外形',
    inputs:[{key:'volume',unit:'mm³',value:5600},{key:'area',unit:'mm²',value:70}],
    outputs:[{key:'height',unit:'mm'},{key:'outerHeight',unit:'mm'}]}]);
  assert.match(gap.hint,/待求 outerHeight/);
});

test('尺度换算从派工、算术题生成到交稿复核使用同一倍率，不接受只改单位',()=>{
  const source={id:'track',outputs:[{key:'routeLength',unit:'km'}]};
  const row={id:'standardLength',problem:'里程换算',method:'换算为米',role:'math',rule:'convert',
    inputs:[],dependencies:[{cardId:'track',field:'routeLength',unit:'km'}],
    outputs:[{key:'travel',unit:'m'}],checks:[{id:'length',criterion:'复核里程单位'}]};
  assert.deepEqual(dispatchInputGaps([source,row],{},{focus:[row]}),[]);
  const plan=problem(row);
  const verify=value=>verifyResult(plan,{dependencies:[{unit:'km',value:1.25}]},{parameters:{travel:{value}},basis:[]});
  assert.doesNotThrow(()=>verify(1250));
  assert.throws(()=>verify(1.25),/PROJECT_CALCULATION_MISMATCH/);
  assert.equal(measured(750,'m',{unit:'公里'}),0.75);
  assert.equal(measured(1,'kWh',{unit:'kJ'}),3600);
  assert.equal(measured(250,'Wh/kg',{unit:'kWh/kg'}),0.25);
  assert.throws(()=>measured(1,'kW',{unit:'kWh'}),/PROJECT_UNIT_MISMATCH/);
});

test('能耗和比功率推导只认当前输出绑定的实际操作数与运算方向',()=>{
  const source={id:'equipment',outputs:[{key:'power',unit:'kW'},{key:'period',unit:'s'},
    {key:'margin',unit:'1'},{key:'specificPower',unit:'kW/kg'},{key:'specificEnergy',unit:'Wh/kg'},
    {key:'mass',unit:'kg'},{key:'required',unit:'kWh'}]};
  const gaps=(names,unit,datum,extra=[],method='按工况推算')=>{
    const row={id:'sizing',method,dependencies:source.outputs.filter(f=>names.includes(f.key))
      .map(f=>({cardId:source.id,field:f.key,unit:f.unit})),
      outputs:[{key:'result',unit,context:{part:'station',condition:'连续运行',datum}},...extra]};
    return dispatchInputGaps([source,row],{},{focus:[row]});
  };
  const work=['power','period'];
  assert.deepEqual(gaps(work,'kWh','power×period/3600'),[]);
  assert.deepEqual(gaps(work,'Wh',undefined,[],'E=period*power/3.6'),[]);
  assert.equal(gaps(work,'Wh',undefined,[],'result=power/period')[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
  assert.equal(gaps([...work,'mass'],'Wh',undefined,[],'result=power*period*mass')[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
  const adjusted='result=power*period*margin';
  assert.equal(gaps(work,'Wh',undefined,[],adjusted)[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
  assert.deepEqual(gaps([...work,'margin'],'Wh',undefined,[],adjusted),[]);
  assert.deepEqual(gaps(['power','margin','specificPower'],'kg','power×margin/specificPower'),[]);
  assert.deepEqual(gaps(['required','specificEnergy'],'kg','required×1000/specificEnergy'),[]);
  assert.deepEqual(gaps(['mass','specificEnergy'],'kWh','mass×specificEnergy/1000'),[]);
  for(const bad of ['按设备功率和时间估算','power/period','power×other.period','power×period×missing','power×period/0'])
    assert.equal(gaps(work,'kWh',bad)[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED',bad);
  assert.equal(gaps(work,'kWh','power×period',[{key:'second',unit:'Wh'}])[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
  assert.equal(gaps(['power','specificPower'],'kg','specificPower/power')[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
  assert.equal(gaps(['required','specificPower'],'kg','required/specificPower')[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
});

test('受力面积推直径要沿用力与压强的商，分母、开方对象及单位不能混用',()=>{
  const gaps=(method,datum='sqrt(4×A_total/(2×π))×1000',pressure='N/m²')=>{
    const row={id:'ram',problem:'计算压头直径',method,
      inputs:[{key:'loadN',unit:'N',value:320},{key:'pressureNm2',unit:pressure,value:2000}],
      outputs:[{key:'diameter',unit:'mm',context:{part:'pad',condition:'额定压力',datum}}]};
    return dispatchInputGaps([row]);
  };
  const method='A_total=F/pressure；分摊后 A_i=A_total/2；D=sqrt(4A_i/π)换算mm';
  assert.deepEqual(gaps(method),[]);
  assert.deepEqual(gaps(method,undefined,'N/m2'),[]);
  for(const bad of [gaps('面积仅作参考'),gaps('A_total=pressure/F'),gaps('A_total=F/other'),
    gaps(method,'sqrt(A_total/0)'),gaps(method,'sqrt(A_total/missing)'),
    gaps('A_total=F/pressure','sqrt(other)'),gaps('A_total=F/pressure','sqrt(1/A_total)'),gaps(method,undefined,'N/m')])
    assert.equal(bad[0]?.code,'PROJECT_MATH_INPUTS_REQUIRED');
});

test('管流公式的变量应对应独立来源。说明结果去向不增加反向依赖，真实反向取数仍拒绝',()=>{
  const channel={id:'channel',problem:'估算流速',method:'结果传入 rate。',inputs:[],dependencies:[],
    checks:[{id:'dim',criterion:'校核单位'}],outputs:[{key:'speed',unit:'m/s'},{key:'diameter',unit:'m'}]};
  const flow={...channel,id:'rate',method:'v=channel.speed、d=channel.diameter，flow=π*d²*v/4',
    dependencies:channel.outputs.map(f=>({cardId:channel.id,field:f.key,unit:f.unit})),outputs:[{key:'flow',unit:'m³/s'}]};
  const gaps=method=>dispatchInputGaps([channel,{...flow,method}],{},{focus:[flow]});
  assert.deepEqual(gaps(flow.method),[]);
  for(const method of ['v=channel.speed、d=channel.speed，flow=v*d','v=other.speed、d=channel.diameter，flow=v*d',
    'v=channel.speed、d=channel.diameter，result=v*d','v=channel.speed、d=channel.diameter，flow=V*d'])
    assert.equal(gaps(method)[0].code,'PROJECT_MATH_INPUTS_REQUIRED');
  assert.doesNotThrow(()=>routePlan([channel,flow],{}));
  assert.doesNotThrow(()=>routePlan([{...channel,method:'输出流速，作为 rate 的唯一流速来源。不得作为验收依据，rate 单独计算。'},flow],{}));
  assert.throws(()=>routePlan([{...channel,method:'结果传入 rate，再读取 rate.flow。'},flow],{}),/PROJECT_DEPENDENCY_UNDECLARED/);
});

test('2.1 重键必须明确重填，预检按版本定向读取、合并、显式整表替换，不写入历史',
  {skip:!resolveCardPackageDir()&&'需要桌面卡包'},async t=>{
  const stateDir=mkdtempSync(join(tmpdir(),'route-patch-')),workflowFile=join(stateDir,'wf.json'),path=join(stateDir,'test.expert.json');
  const identity={taskId:'test',baselineVersion:'1',cardId:'route',stepId:'2.1'},worker='planner',root='root';
  const agent={session:{id:worker,header:{parentSession:root}}};
  let tool;
  const dispose=install({agents:new Map([[worker,agent]]),on(){},tools:{register:v=>{tool=v;}},
    subagents:{prompt:assert.fail,startActivation:assert.fail}},{stateDir,workflowFile},x=>x);
  t.after(()=>{dispose();rmSync(stateDir,{recursive:true,force:true});});
  writeFileSync(workflowFile,JSON.stringify({task_id:'test',seven_stage_root_session_id:root,analysis_engine:'seven_v03'}));
  const cardPlan={selected:[],alternatives:[],pending:[],excluded:[],relations:[],questions:[]};
  const before=JSON.stringify({schema:'dsh-expert-cards@1',flowVersion:3,routingVersion:2,analysisKind:'project',taskId:'test',root,baselineVersion:'1',
    cards:[],workers:{planner:worker},startupApproval:{planner:worker},results:{},phase:'solving',cardPlan,
    baseline:{requirement:{text:'校核容器'},inputs:{}},active:{identity,worker,role:'planner',packet:{cardPlan},dependencies:[]},
    rounds:{identity,role:'planner',used:0,limit:3,formatScoped:true}});
  writeFileSync(path,before);
  const call=async(action,data)=>JSON.parse((await tool.execute({...identity,action,data},{agent})).text);
  const pre=data=>call('validate_route',data);
  const row={id:'tank',problem:'容器装配',method:'核对支承基准',inputs:[],dependencies:[],
    checks:[{id:'datum',criterion:'核对基准'}],outputs:[{key:'description',unit:'text'}]};
  const raw=JSON.stringify({parameters:{problems:[row],modelChecks:checks},basis:['确认范围'],calculations:'核对方案',unresolved:[],checks:[]});
  const dup=raw.replace('"unit":"text"','"unit":"","un\\u0069t":"text"');
  const first=await pre(dup+'}');
  assert.equal(first.error,'EXPERT_DATA_OBJECT_INVALID');
  assert.equal(first.errors[0].missingPath,'parameters.problems[0].outputs[0].unit');
  assert.deepEqual(first.repairFields.tank,['outputs']);
  assert.ok(first.previewId);
  const bad=await pre({previewId:first.previewId});
  assert.match(bad.error,/PROJECT_FIELD_INVALID/);
  const fixed=await pre({previewId:bad.previewId,problems:[{id:row.id,outputs:row.outputs}],modelChecks:[{scopeKey:'flow',criterion:'复核流量偏差'}]});
  assert.ok(fixed.valid,JSON.stringify(fixed));
  const snapshot=await call('read',{previewId:fixed.previewId,ids:[],fields:['modelChecks']});
  assert.deepEqual(snapshot.modelChecks,[checks[0],checks[1],{...checks[2],criterion:'复核流量偏差'}]);
  const read=previewId=>call('read',{previewId,modelChecks:['flow']});
  assert.deepEqual((await read(fixed.previewId)).modelChecks,[snapshot.modelChecks[2]]);
  assert.equal((await read(bad.previewId)).error,'ROUTE_DRAFT_STALE');
  const replaced=await pre({previewId:fixed.previewId,modelChecks:[checks[0]],replaceModelChecks:true});
  assert.ok(replaced.valid);
  assert.deepEqual((await call('read',{previewId:replaced.previewId,modelChecks:true})).modelChecks,[checks[0]]);
  assert.equal(readFileSync(path,'utf8'),before);
  assert.equal((await call('submit',dup)).error,'EXPERT_DATA_OBJECT_INVALID');
  assert.equal(JSON.parse(readFileSync(path)).route,undefined);
});
