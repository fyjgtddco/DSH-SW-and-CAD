import test from 'node:test';
import assert from 'node:assert/strict';
import { bindParameters } from '../lib/card-library/routing.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bindingIssues, checkHandoff, compileDrafts, readyParts } from '../lib/cad-contract.js';
import { drafts, retainDrafts } from '../lib/route-revision.js';

const parts=['impeller','casing'].map((id,i)=>({id,datum:'中心轴线',to:i?'impeller':'ground',dimensions:{diameter:'pump.'+id}}));
const task={id:'pump',outputs:parts.map(p=>({key:p.id,unit:'mm'})),expertCard:{sha256:'card'}};
const identity={cardId:task.id,stepId:'3.2',baselineVersion:'2'};
const parameters={impeller:{value:90,unit:'mm'},casing:{value:120,unit:'mm'}};
const row=part=>({part,location:'轴心',meaning:'直径',datum:'中心轴线',condition:'额定流量',derivation:'由额定流量和流道面积反推'});
const bind=(impeller,casing)=>bindParameters(task,{identity},{},{parameters,bindings:{impeller,casing}},parts);

test('首次绑定同时拦别名、未知复合段、错用已知零件和缺证；合法装配仍接受',()=>{
  assert.throws(()=>bind(row('wheel'),row('casing/ghost')),e=>{
    assert.deepEqual(e.errors.map(x=>x.missingPath),['bindings.impeller.part','bindings.casing.part']);
    assert.deepEqual(e.allowedValues,['impeller','casing']);
    return true;
  });
  assert.throws(()=>bind(row('casing'),{...row('casing'),derivation:'',evidenceKey:'plan',source:'file',sourceVersion:'v1'}),e=>{
    assert.match(e.errors[0].error,/CARD_INDEPENDENT_EVIDENCE_REQUIRED/);
    assert.deepEqual(e.errors[1].targets,['impeller']);
    return true;
  });
  assert.equal(bind(row('impeller/casing'),row('assembly')).impeller.value,90);
  assert.equal(bind({...row('impeller'),direction:'+Z'},row('casing')).impeller.direction,'+Z');
  assert.throws(()=>bind({...row('impeller'),direction:' '},row('casing')),e=>e.hint.includes('direction'));
  assert.throws(()=>bindParameters(task,{identity},{},{parameters,bindings:{impeller:row('impeller'),casing:row('assembly')}},[]),
    /CARD_BINDING_PART_UNKNOWN/);
  assert.equal(bindingIssues({simulationOnly:true,results:{pump:{identity,boundParameters:{impeller:row('impeller')}}}}).length,1);
});

test('回查原档时并报所有独立分组问题及孤立的循环路径，修复后由同一门禁复验',()=>{
  const result={identity,receipt:{result:{path:'old.result.json',sha256:'digest'}},
    boundParameters:{impeller:row('wheel'),casing:row('shell')}};
  const state={route:{parameters:{model:{parts}}},results:{pump:result}};
  const cad={parts:parts.map(({id})=>({id,geometry:'回转体',materialOrModel:'铸铁件',
    dimensions:[{name:'diameter',basis:'pump.'+id,...parameters[id]}]})),
    placement:parts.map(({id,datum,to})=>({part:id,to,datum,position_mm:[0,0,0],rotation_deg:[0,0,0]}))};
  const group=(name,parts,depends_on=[])=>({name,parts,depends_on,type:'structural',why:'泵体总装'});
  const rooms=[group('转子',['impeller'],['外壳','pump.casing']),group('外壳',['impeller'],['转子','外壳'])];
  const original=structuredClone(state);
  assert.throws(()=>checkHandoff(state,cad,rooms),e=>{
    const errors=e.errors;
    assert.deepEqual(errors.slice(0,2).map(r=>[r.cardId,r.key,r.stepId,r.baselineVersion,r.recordId,r.sha256]),[
      ['pump','impeller','3.2','2','old','digest'],['pump','casing','3.2','2','old','digest']]);
    assert.deepEqual(errors.filter(r=>r.missingPath.includes('depends_on')).map(r=>r.received),
      ['pump.casing','外壳',['转子','外壳','转子']]);
    assert.deepEqual(errors.filter(r=>r.error==='EXPERT_ROOM_PARTS_MISMATCH').map(r=>r.received),['impeller','casing']);
    return true;
  });
  assert.deepEqual(state,original);
  const corrected={...state,results:{pump:{identity,boundParameters:bind(row('impeller'),row('casing'))}}};
  assert.deepEqual(bindingIssues(corrected),[]);
  assert.throws(()=>checkHandoff(corrected,cad,[null]),/EXPERT_ROOMS_INVALID/);
  assert.throws(()=>checkHandoff(corrected,cad,[group('转子',['impeller']),group('转子',['casing'])]),/EXPERT_ROOMS_INVALID/);
  assert.doesNotThrow(()=>checkHandoff(corrected,cad,[group('转子',['impeller']),group('外壳',['casing'],['转子'])]));
});

test('同批单件输入或来源变化只撤该件，旧批次保持原貌，登记门禁拒绝过期子集',()=>{
  const model={parts:['valve','float'].map(id=>({id,shape:'sphere',to:'ground',datum:'球心基准',dimensions:{D:id+'.od'}}))};
  const results=Object.fromEntries(model.parts.map(({id},i)=>[id,{identity:{taskId:'job',cardId:id,baselineVersion:'1'},
    parameters:{od:{unit:'mm',value:12+i}},receipt:{result:{sha256:id+'-v1'}}}]));
  const inputs=readyParts(model,results);
  const scripts=compileDrafts(inputs,inputs.map(p=>({part:p.id,op:p.shape,dimensions:['D'],plane:'Front Plane',note:'按球心基准绘制'})));
  const batch={identity:{taskId:'job',cardId:'dsh-coding',baselineVersion:'1'},parameters:{sources:Object.keys(results),scripts,
    partInputs:inputs,sourceResults:{valve:'valve-v1',float:'float-v1'}}};
  const s={taskId:'job',baselineVersion:'2',results,route:{parameters:{model}},coding:[batch]};
  const initial=structuredClone(s);
  retainDrafts(s,model);
  assert.deepEqual(Object.keys(drafts(s)),['valve','float']);
  assert.deepEqual(s.coding,initial.coding);
  for(const alter of [
    t=>t.results.valve.receipt.result.sha256='valve-v2',
    t=>delete t.results.valve,
    t=>t.results.valve.parameters.od.value++,
    t=>t.route.parameters.model.parts[0].datum='新球心基准',
    t=>t.coding[0].parameters.scripts[0].program[0][4]++
  ]){
    const t=structuredClone(initial);
    alter(t);
    retainDrafts(t,t.route.parameters.model);
    assert.deepEqual(Object.keys(drafts(t)),['float']);
  }
  model.parts[0].datum='新球心基准';
  retainDrafts(s,model);
  assert.deepEqual(readyParts(model,results,drafts(s)).map(p=>p.id),['valve']);
  assert.deepEqual(batch,initial.coding[0]);
  const gate=spawnSync('python',['-B','-c',`
import sys,json
sys.path.insert(0,sys.argv[1])
from expert_stage_gate import _delivery_scripts as select
s=json.load(sys.stdin)
cad={"cadSpec":{"parts":[{"id":p["id"],"dimensions":[{"name":"D","basis":p["id"]+".od","unit":"mm","value":p["dimensions"][0]["mm"]}]} for p in s["coding"][0]["parameters"]["partInputs"]]}}
assert [d["part"] for d in select(s,cad,set())]==["float"]
assert select(s,cad,{"float"}) is None
s["coding"][0]["retainedParts"]=["valve","float"]
assert select(s,cad,set()) is None
s["coding"][0]["retainedParts"]=["float"]
s["results"]["float"]["receipt"]["result"]["sha256"]="new"
assert select(s,cad,set()) is None
`,fileURLToPath(new URL('../../../tools/',import.meta.url))],{encoding:'utf8',input:JSON.stringify(s),env:{...process.env,PYTHONUTF8:'1'}});
  assert.equal(gate.status,0,gate.stderr);
});
