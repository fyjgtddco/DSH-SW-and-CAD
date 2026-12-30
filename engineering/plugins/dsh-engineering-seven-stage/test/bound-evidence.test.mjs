import test from 'node:test';
import assert from 'node:assert/strict';
import {boundEvidenceIssues} from '../lib/bound-evidence.js';

function pump(source='全程实测流量上界32 L/min < 40 L/min'){
  const context={part:'pumpA',condition:'满载',datum:'出口'};
  const field={key:'maxFlow',unit:'L/min',context};
  const card={id:'bench',method:'求可达流量范围',outputs:[field],
    inputs:[{key:'flowInit',source:'2.1 设计初值',value:40,unit:'L/min'}],
    checks:[{id:'supply',criterion:'maxFlow 须为可达最大流量'}]};
  const data={parameters:{maxFlow:{value:40,unit:'L/min'}},
    boundParameters:{maxFlow:{...context,meaning:'可达最大流量',source:'据 flowInit=40 L/min，'+source}},
    checks:[{id:'supply',passed:true,evidence:'核验出口能力'}]};
  return {card,data};
}

test('同一来源中校核上界低于签发的最大能力，明确指出输出、已引用的初值和实际检查号',()=>{
  const {card,data}=pump();
  const [issue]=boundEvidenceIssues(card,data);
  assert.equal(issue.checkId,'supply');
  assert.deepEqual(issue.fields,['maxFlow','flowInit']);
  assert.match(issue.reason,/32 L\/min.*40 L\/min/);
  assert.equal(issue.requiresProof,true);
  card.checks=[];
  assert.deepEqual(boundEvidenceIssues(card,data),[]);
  card.checks=[{id:'noise',criterion:'另一台泵的噪声'}];
  assert.deepEqual(boundEvidenceIssues(card,data),[]);
  card.checks[0].criterion='other.maxFlow 不得与本题混用';
  assert.deepEqual(boundEvidenceIssues(card,data),[]);
});

test('逐字段确认可达下界，设计和计算阶段都能识别异单位、负数和括号单位',()=>{
  const card={id:'regulator',method:'按工作约束求可达压力范围',outputs:[
    {key:'outMin',unit:'(kPa)',context:{part:'outlet',condition:'输出内边界'}},
    {key:'outMax',unit:'(kPa)',context:{part:'outlet',condition:'输出外边界'}}],
    checks:[{id:'window',criterion:'校核工作边界'}]};
  const values={outMin:{value:12,unit:'(kPa)'},outMax:{value:40,unit:'(kPa)'}};
  const phrase='得下界约0.02 (MPa) > 12 kPa';
  const derivation='outMax=40 kPa。实算上界为40 kPa。\n2) f.outMin = 12 (kPa)（初值）。校核前提：满载，'+phrase+'，宣称相容。';
  const checks=[{id:'window',passed:true,evidence:'按约束校核下界≈0.02 MPa>12 kPa，结论通过'}];
  const math={parameters:{target:'regulator',values,derivation},checks};
  const design={parameters:values,checks,boundParameters:{outMin:{meaning:'可达最小压力与初选压力',source:phrase}}};
  for(const data of [math,design]){
    const issues=boundEvidenceIssues(card,data);
    assert.deepEqual(issues.map(e=>[e.checkId,e.fields]),[['window',['outMin']]]);
  }
  values.outMin.value=-12;
  design.boundParameters.outMin.source='受约束压力下界 −0.01 MPa ＞ −12 kPa';
  checks[0].evidence=design.boundParameters.outMin.source;
  assert.equal(boundEvidenceIssues(card,design).length,1);
});

test('不把另一工况、独立对象、不可比单位、操作数或合理区间判为能力矛盾',()=>{
  for(const source of ['其他支路上界32 L/min < 40 L/min','pumpB实测流量上界32 L/min < 40 L/min',
    '空载实测流量上界32 L/min < 40 L/min','理论上界32 L/min < 40 L/min',
    '解除约束后，得上界32 L/min < 40 L/min','上界32 kPa < 40 L/min','上界32 < 40 L/min',
    '上界42 L/min > 40 L/min','下界32 L/min < 40 L/min','上界32 L/min < 35 L/min',
    '上界32 L/min < 40 L/min × 2','上界32 L/min，目标40 L/min']){
    const {card,data}=pump(source);
    assert.deepEqual(boundEvidenceIssues(card,data),[],source);
  }
  for(const meaning of ['设计初值','流量上限要求','无约束理论最大可达流量','仅作预选，不作为实测最大流量']){
    const {card,data}=pump();
    data.boundParameters.maxFlow.meaning=meaning;
    assert.deepEqual(boundEvidenceIssues(card,data),[],meaning);
  }
});

test('不按全文相同数字绑定，不把明确属于另一字段的检查作为本字段的退回依据',()=>{
  const {card,data}=pump();
  card.outputs.push({key:'maxOther',unit:'L/min',context:{part:'pumpB',condition:'满载'}});
  data.parameters.maxOther={...data.parameters.maxFlow};
  card.checks[0].comparison={actual:'maxOther',part:'pumpB',condition:'满载'};
  assert.deepEqual(boundEvidenceIssues(card,data),[]);
  delete card.checks[0].comparison;
  delete data.boundParameters;
  data.checks[0].evidence='实测上界32 L/min < 40 L/min';
  data.calculations='other.maxFlow=40 L/min，得上界32 L/min < 40 L/min';
  assert.deepEqual(boundEvidenceIssues(card,data),[]);
});

test('显式比较只采纳同一对象、方向及工况的检查证据，已报告失败时沿用原失败',()=>{
  const {card,data}=pump('按初选值');
  const comparison={actual:'maxFlow',operator:'>=',limit:25,part:'pumpA',condition:'满载',datum:'出口'};
  card.checks[0].comparison=comparison;
  data.checks[0].evidence='受限流量上界32 L/min < 40 L/min';
  assert.equal(boundEvidenceIssues(card,data).length,1);
  data.boundParameters.maxFlow.direction='正向';
  for(const k of ['part','condition','datum','direction']){
    card.checks[0].comparison={...comparison,[k]:'不同'};
    assert.deepEqual(boundEvidenceIssues(card,data),[]);
  }
  card.checks[0].comparison=comparison;
  data.checks[0].passed=false;
  assert.deepEqual(boundEvidenceIssues(card,data),[]);
});
