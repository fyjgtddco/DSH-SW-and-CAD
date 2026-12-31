import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {install} from '../lib/index.js';

// 沿用 frontload-flow 的隔离宿主，通过实际工具提交、归档和结束步骤。
function fixture(t,{limit=55,condition='冷态压装'}={}){
  const stateDir=mkdtempSync(join(tmpdir(),'dsh-binding-retry-'));
  const workflowFile=join(stateDir,'workflow.json'),file=join(stateDir,'job.expert.json');
  const identity={taskId:'job',cardId:'valve',stepId:'3.2',baselineVersion:'7'};
  const read=()=>JSON.parse(readFileSync(file,'utf8'));
  const agents=new Map();
  for(const [id,parentSession] of [['root'],['planner','root'],['design','planner'],['math','planner']])
    agents.set(id,{session:{id,header:{id,parentSession},snapshotEvents:()=>[],deriveMessages:()=>[]},
      status:'running',steer(){},followup(){}});
  let tool;
  const dispose=install({agents,on(){},tools:{register:v=>{tool=v;}},
    engineeringStepMemory:{isActive:()=>false,close:async()=>{},activate(){},enroll(){}},
    subagents:{startActivation:assert.fail,prompt:assert.fail,listDescendants:async()=>[]}},
    {stateDir,workflowFile},x=>x);
  t.after(()=>{dispose?.();rmSync(stateDir,{recursive:true,force:true});});
  const send=async(data,worker='design')=>JSON.parse((await tool.execute(
    {...identity,action:'submit',dataJson:JSON.stringify(data)},{agent:agents.get(worker)})).text);
  const parts=[{id:'seat',dimensions:{outer:'valve.diameter',height:'valve.height'}},
    {id:'body',dimensions:{bore:'valve.diameter'}},{id:'stem',dimensions:{length:'valve.stroke'}}];
  const outputs=[
    {key:'diameter',unit:'mm',context:{part:'seat',condition:'冷态压装',datum:'外圆基准'}},
    {key:'stroke',unit:'mm',context:{part:'stem',condition:'全开',datum:'行程起点'}},
    {key:'height',unit:'mm',context:{part:'seat',condition:'冷态压装',datum:'底端面'}}
  ];
  const card={id:'valve',role:'design',expertCard:{sha256:'card'},problem:'校核阀座和行程',
    method:'按阀体安装空间核验配合和行程',inputs:[],outputs,dependencies:[],
    checks:[{id:'fit',criterion:'核对压装外径',comparison:{actual:'diameter',operator:'<=',limit,
      ...outputs[0].context,condition}}]};
  const parameters={diameter:{value:50,unit:'mm'},stroke:{value:16,unit:'mm'},height:{value:22,unit:'mm'}};
  const bindings=Object.fromEntries(outputs.map(({key,context})=>[key,{...context,location:'阀体安装位置',
    meaning:'装配尺寸 '+key,derivation:'根据设备布置确定 '+key}]));
  bindings.diameter.part='seat/body';
  const data={parameters,bindings,checks:[{id:'fit',passed:true,evidence:'核对配合外径'}],
    calculations:'阀座外圆和高度与行程分别核对。',basis:['阀座与阀体配合图'],unresolved:[],
    recommendation:'按已审核尺寸加工阀座与阀体接口'};
  const wrong=structuredClone(data);
  wrong.bindings.diameter.condition='冷装';
  wrong.bindings.stroke.condition='完全打开';
  writeFileSync(workflowFile,JSON.stringify({task_id:'job',seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
  writeFileSync(file,JSON.stringify({schema:'dsh-expert-cards@1',analysisKind:'project',routingVersion:2,
    taskId:'job',root:'root',baselineVersion:'7',flowVersion:3,fourRoles:true,scopeFirst:true,nestedWorkers:true,
    phase:'solving',cards:[card],workers:{planner:'planner',design:'design',math:'math'},
    results:{},history:[],supportReturnCounts:{valve:2,pipe:1},baseline:{inputs:{},frozen:{},requirement:{text:'阀座校核'}},
    route:{parameters:{problems:[card],model:{parts}}},executionPlan:{baselineVersion:'7'},
    mathResults:{valve:{parameters:{target:'valve',values:parameters}}},
    active:{identity,worker:'design',role:'design',packet:{outputs,math:{values:parameters}},dependencies:[]},
    rounds:{identity,role:'design',used:0,limit:3}}));
  async function draft(){
    const response=await send(wrong);
    assert.equal(response.error,'PROJECT_BINDING_CONTEXT_MISMATCH',JSON.stringify(response));
    assert.ok(response.draftId);
    assert.equal(read().history.length,0);
    assert.equal(read().results.valve,undefined);
    return response;
  }
  return {send,read,draft,data,wrong};
}

test('两处本题工况按输出键局部补交，保留共享归属、其余绑定和原始计算结果',async t=>{
  const {draft,send,read,data}=fixture(t);
  const before=read();
  const {draftId,repairFields,rejections}=await draft();
  assert.deepEqual(repairFields,{draftId,bindings:{diameter:{condition:'冷态压装'},stroke:{condition:'全开'}}});
  assert.deepEqual(rejections.map(r=>r.actual),[{condition:'冷装'},{condition:'完全打开'}]);
  assert.equal((await send(repairFields)).phase,'closing');
  const after=read(),result=after.results.valve;
  assert.deepEqual(after.supportReturnCounts,{pipe:1});
  assert.equal(after.supportReturnBaseline.valve,'7');
  assert.equal(after.history.length,1);
  assert.equal(after.baselineVersion,before.baselineVersion);
  assert.deepEqual(after.mathResults,before.mathResults);
  assert.deepEqual(result.parameters,data.parameters);
  assert.deepEqual(result.checks,data.checks);
  assert.deepEqual(result.basis,data.basis);
  assert.equal(result.recommendation,data.recommendation);
  for(const [key,{derivation,...fields}] of Object.entries(data.bindings)){
    const bound=result.boundParameters[key];
    for(const [field,value] of Object.entries(fields))assert.equal(bound[field],value,key+'.'+field);
    assert.equal(bound.source,derivation);
    assert.equal(bound.receipt.sha256,result.receipt.calculations.sha256);
  }
  assert.equal(result.boundParameters.diameter.scopePart,'seat');
  assert.deepEqual(JSON.parse(readFileSync(result.receipt.result.path,'utf8')).boundParameters,result.boundParameters);
  assert.equal(JSON.parse(readFileSync(result.receipt.calculations.path,'utf8')).calculations,data.calculations);
});

test('跨岗和已经被新草稿替代的旧票都不能补交，不消耗当前有效票',async t=>{
  const {send,read,draft,data}=fixture(t);
  const previous=await send({...data,basis:[]});
  assert.equal(previous.error,'EXPERT_EVIDENCE_OR_UNRESOLVED');
  assert.ok(previous.draftId);
  const {draftId,repairFields}=await draft();
  assert.notEqual(draftId,previous.draftId);
  assert.equal((await send(repairFields,'math')).error,'EXPERT_STEP_IDENTITY_MISMATCH');
  assert.equal((await send({...repairFields,draftId:previous.draftId})).error,'STEP_DRAFT_STALE');
  assert.equal(read().active.submissionDraft.id,draftId);
  assert.equal(read().history.length,0);
  assert.equal((await send(repairFields)).phase,'closing');
});

test('同一次局部补交仍有差异时只归档支援请求，不签发、不开第二张补交票',async t=>{
  const {send,read,draft}=fixture(t);
  const {draftId}=await draft();
  const res=await send({draftId,bindings:{diameter:{condition:'冷态压装'}}});
  assert.equal(res.acceptedAs,'support');
  assert.equal(res.passed,false);
  assert.equal(res.draftId,undefined);
  assert.deepEqual(res.assessment.map(i=>i.fields),[['stroke']]);
  const after=read();
  assert.equal(after.results.valve,undefined);
  assert.equal(after.history.length,1);
  assert.equal(after.history[0].kind,'support');
  assert.deepEqual(after.supportReturnCounts,{valve:2,pipe:1});
  assert.equal(after.supportReturnBaseline?.valve,undefined);
  assert.equal(after.deferredSupport[0].target,'valve');
});

test('补交后仍核对参数、归属和证据，不接受未知输出或修改计算值',async t=>{
  for(const [patch,code] of [
    [{parameters:{diameter:{value:52,unit:'mm'}}},'STEP_DRAFT_FIELDS'],
    [{bindings:{unknown:{condition:'冷态压装'}}},'STEP_DRAFT_FIELDS'],
    [{bindings:{diameter:{condition:'冷态压装',part:'seat'}}},'CARD_BINDING_PART_MISMATCH'],
    [{bindings:{stroke:{condition:'全开',derivation:'待核数据'}}},'CARD_DESIGN_DERIVATION_REQUIRED']
  ]){
    const {draft,send,read}=fixture(t);
    const {repairFields}=await draft();
    const res=await send({...repairFields,...patch});
    assert.equal(res.error?.split(':')[0],code,JSON.stringify(res));
    assert.equal(read().results.valve,undefined);
    assert.equal(read().history.length,0);
  }
});

test('判据与已审工况冲突或实算超限，不得降为补文案',async t=>{
  for(const options of [{condition:'热态运行'},{limit:40}]){
    const {send,read,wrong}=fixture(t,options);
    const res=await send(wrong);
    assert.equal(res.acceptedAs,'support');
    assert.equal(res.passed,false);
    assert.equal(res.draftId,undefined);
    assert.equal(read().results.valve,undefined);
    assert.equal(read().history[0].kind,'support');
  }
});

test('单独的代入式错误在本步修正，不撤销已核输入或重排',async t=>{
  const {send,read,data}=fixture(t);
  const retry=await send({...data,calculations:'阀座外径 = 30 + 18 = 50 mm'});
  assert.equal(retry.error,'PROJECT_ARITHMETIC_MISMATCH');
  assert.deepEqual(retry.repairFields,{draftId:retry.draftId,calculations:null});
  assert.equal(read().history.length,0);
  assert.equal((await send({draftId:retry.draftId,calculations:'阀座外径 = 30 + 20 = 50 mm'})).phase,'closing');
  assert.equal(read().results.valve.parameters.diameter.value,50);
  assert.equal(read().baselineVersion,'7');
});

test('误改原计算值不能取得补交票，补交时混入错误算式也不能归档为完成',async t=>{
  const {send,read,wrong,draft}=fixture(t);
  const parameters={...wrong.parameters,diameter:{value:52,unit:'mm'}};
  const rejected=await send({...wrong,parameters});
  assert.equal(rejected.error,'MATH_VALUE_MISMATCH: diameter');
  assert.equal(rejected.draftId,undefined);
  assert.equal(read().active.submissionDraft,undefined);
  const {repairFields}=await draft();
  const res=await send({...repairFields,calculations:'阀座外径 = 30 + 18 = 50 mm'});
  assert.equal(res.acceptedAs,'support');
  assert.equal(res.passed,false);
  assert.ok(res.assessment.some(i=>i.checkId==='calculations'&&!i.bindingMismatch));
  assert.equal(read().results.valve,undefined);
  assert.equal(read().history[0].kind,'support');
});
