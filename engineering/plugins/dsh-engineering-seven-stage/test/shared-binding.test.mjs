import test from 'node:test';
import assert from 'node:assert/strict';
import {bindParameters} from '../lib/card-library/routing.js';
import {assessmentIssues,dependencyEvidence} from '../lib/calculation-evidence.js';
import {bindingIssues} from '../lib/cad-contract.js';

function fixture(){
  const context={part:'seat',condition:'冷态装配',datum:'定位面',direction:'+X'};
  const parts=[
    {id:'seat',dimensions:{width:'fit.width',height:'fit.width'}},
    {id:'seal',dimensions:{outer:'fit.width'}},
    {id:'sleeve',dimensions:{outer:'other.width'}}
  ];
  const card={id:'fit',expertCard:{sha256:'card'},outputs:[{key:'width',unit:'mm',context}],
    checks:[{id:'fitCheck',criterion:'核对装配间隙',comparison:{actual:'width',operator:'<=',limit:60,...context}}]};
  const state={cards:[card],route:{parameters:{model:{parts}}},results:{}};
  const binding={...context,part:'seal/seat',location:'定位台阶',meaning:'装配宽度',derivation:'按接口配合公差选定'};
  const parameters={width:{value:55,unit:'mm'}};
  function sign(){
    const data={parameters,bindings:{width:binding}};
    const boundParameters=bindParameters(card,{identity:{cardId:'fit'}},{},data,parts);
    return {...data,boundParameters};
  }
  return {card,state,binding,parameters,parts,sign,context};
}

test('共享尺寸保留全部 CAD 归属，判据和下游只继承已审核的单件对象',()=>{
  const {card,state,sign,context,binding}=fixture();
  binding.scopePart='seal';
  const snapshot=structuredClone(binding);
  const data=state.results.fit=sign();
  assert.equal(data.boundParameters.width.part,'seal/seat');
  assert.equal(data.boundParameters.width.scopePart,'seat');
  assert.deepEqual(binding,snapshot);
  assert.deepEqual(bindingIssues(state),[]);
  assert.deepEqual(assessmentIssues(state,card,data),[]);
  assert.equal(dependencyEvidence(data,'width',card).part,'seat');
  const consumer={id:'gauge',dependencies:[{cardId:'fit',field:'width',unit:'mm'}],
    checks:[{id:'check',criterion:'按定位面检查',
      comparison:{actual:'fit.width',operator:'<=',limit:60,...context}}]};
  const run=()=>assessmentIssues(state,consumer,{parameters:{}});
  assert.deepEqual(run(),[]);
  consumer.checks[0].comparison.part='seal';
  const [issue]=run();
  assert.equal(issue.status,'unverified');
  assert.equal(issue.bindingMismatch,undefined);
  delete data.boundParameters.width.scopePart;
  assert.equal(dependencyEvidence(data,'width',card).part,'seal/seat');
  assert.equal(run()[0].status,'unverified');
});

test('真实使用方按完整题号和字段去重，缺件、额外零件、装配冒充及单位不符均拒绝',()=>{
  const {binding,card,parts,parameters,sign}=fixture();
  for(const part of ['seat','seat/seal/sleeve','assembly','seat/ghost','seat/seat']){
    binding.part=part;
    assert.throws(sign,/CARD_BINDING_PART_/);
  }
  binding.part='seat/seal';
  binding.unit='cm';
  assert.throws(sign,e=>e.errors[0].missingPath==='bindings.width.unit');
  delete binding.unit;
  parameters.width.unit='cm';
  assert.throws(sign,/CARD_BINDING_UNIT_MISMATCH/);
  parameters.width.unit='mm';
  card.outputs[0].unit='N';
  assert.throws(sign,/CARD_BINDING_UNIT_MISMATCH/);
  card.outputs[0].unit='mm';
  parts[1].dimensions.outer='fit.widthExtra';
  assert.equal(sign().boundParameters.width.scopePart,undefined);
});

test('更改已签发的值、单位或审核对象后不能按历史投影通过下游检查',()=>{
  const {card,sign}=fixture();
  for(const edit of [
    (data)=>data.parameters.width.value++,
    (data)=>data.parameters.width.unit='cm',
    (data,provider)=>provider.outputs[0].context.part='seal'
  ]){
    const data=structuredClone(sign()),provider=structuredClone(card);
    edit(data,provider);
    assert.equal(dependencyEvidence(data,'width',provider).status,'unverified');
  }
});

test('本题工况、基准、方向逐项定位，次生比较错误可同补，超限及判据矛盾不能混入',()=>{
  const {card,state,binding,sign}=fixture();
  Object.assign(binding,{condition:'热态装配',datum:'底面'});
  delete binding.direction;
  const run=()=>assessmentIssues(state,card,sign());
  const mismatch={key:'width',keys:['condition','datum','direction'],
    expected:{condition:'冷态装配',datum:'定位面',direction:'+X'},
    actual:{condition:'热态装配',datum:'底面',direction:null}};
  const [main,secondary]=run();
  assert.deepEqual(main.bindingMismatch,mismatch);
  assert.deepEqual(secondary.bindingMismatch,{...mismatch,secondary:true});
  card.checks[0].comparison.limit=40;
  assert.ok(run().some(i=>i.status==='failed'&&!i.bindingMismatch));
  card.checks[0].comparison.limit=60;
  card.checks[0].comparison.condition='回火';
  assert.ok(run().some(i=>!i.bindingMismatch));
});

test('不得从使用方反推已审对象，无法按模型归属修复的 part 走来源复核',()=>{
  const {card,state,sign,context,binding}=fixture();
  context.part='sleeve';
  binding.scopePart='sleeve';
  const data=sign();
  assert.equal(data.boundParameters.width.scopePart,undefined);
  const [issue]=assessmentIssues(state,card,data);
  assert.equal(issue.status,'unverified');
  assert.equal(issue.bindingMismatch,undefined);
  delete card.outputs[0].context;
  assert.equal(sign().boundParameters.width.scopePart,'seat');
  card.checks=[];
  assert.equal(sign().boundParameters.width.scopePart,undefined);
});
