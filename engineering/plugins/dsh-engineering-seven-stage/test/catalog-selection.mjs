import assert from 'node:assert/strict';
const {resolveCardPackageDir}=await import('../lib/card-library/card-package.js');
if (!resolveCardPackageDir()) { console.log('SKIP catalog-selection: expert card package is not installed'); process.exit(0); }
const {catalog,decide,scopePlan,fullCard}=await import('../lib/card-library/catalog.js');
const input=text=>({requirement:{text},inputs:{},profile:[],expandCards:true,scopeFirst:true});
const select=text=>{
  const plan=decide(input(text));
  const ids=new Set(plan.selected.map(c=>c.id));
  assert.equal(ids.size,plan.selected.length);
  for(const c of plan.selected){
    assert(!catalog().paused.has(c.id));
    assert.equal(fullCard(c.id,true).sha256,c.sha256);
    for(const id of catalog().cards.get(c.id).up)assert(ids.has(id),c.id+' <- '+id);
  }
  for(const {owner,target} of plan.relations)assert(ids.has(owner)&&ids.has(target));
  return ids;
};
assert(select('非标新型烘干装置').has('V7-J01-R3-02-003'));
assert(select('弹簧选牌号').has('C03-024'));
assert(select('精密定位滑台，闭环控制').has('D03-012'));
assert(!select('滑台，不需要闭环控制').has('V5-B01-001'));
assert(!select('并联机械臂').has('V5-C01-010'));
assert(select('多孔纸张真空吸盘搬运').has('V4-W12-006'));
assert(!select('输送机齿轮怎么放').has('V7-J02-R3-01-003'));
assert(!select('滚珠丝杠高效率进给，需要自锁').has('V5-A04-006'));
assert.equal(scopePlan(input('新型装配台')).questions.length,1);
assert.equal(scopePlan({...input('新型装配台'),inputs:{scopePurpose:{value:'单个机构',source:{messageId:'q'}}}}).questions.length,0);
assert(select('提升装置采用卷筒，断电制动').has('V5-B04-006'));
assert(!select('卷筒水平牵引').has('V5-B04-006'));
assert(select('行星轮系传动设计').has('V2-I01-003'));
assert(!select('型号已定的行星传动').has('V2-I01-003'));
assert(select('高速凸轮轮廓设计').has('V2-K04-004'));
assert(!select('既有凸轮轮廓设计复算').has('V2-K04-004'));
assert(select('高速并联机器人').has('V5-C02-019'));
assert(select('带式运输机设计，织物芯').has('V3-Q04-009'));
assert(!select('仅更换带式运输机织物芯输送带').has('V3-Q04-009'));
assert(scopePlan(input('多液压缸同步机构')).questions.some(q=>q.key==='scopeMotion'));
assert(!scopePlan(input('上运输送机防逆转，不允许回退')).questions.some(q=>q.key==='scopeConstraints'));
assert(!select('冻干装置，不用气缸和真空吸盘，多孔工件搬运').has('V4-W12-006'));
assert(decide(input('新型搅拌机')).specialtySearchRequired);
import {bindPlan,browseCards} from '../lib/card-library/routing.js';
import {recallForDisplay} from '../lib/card-library/catalog.js';
const sample=input('海上吊装设施');
const plan=decide(sample), active={identity:{cardId:'route'},role:'planner'};
const problems=plan.selected.map(({id})=>({id,role:'design',dependencies:plan.relations.filter(r=>r.owner===id).map(r=>({cardId:r.target}))}));
const submit={problems,noMatchReason:'特殊工况超出当前资料的适用范围，须另行核证'};
const submitPlan=()=>bindPlan(plan,null,submit,problems,active,sample,[]);
assert.throws(submitPlan,/CARD_FIELD_SEARCH_REQUIRED/);
browseCards(plan,'search_cards',{terms:plan.specialtyChecks.map(f=>f.subject)},active);
assert.throws(submitPlan,/CARD_FIELD_REVIEW_REQUIRED/);
submit.specialtyReviews=plan.specialtyChecks.map(({subject},i)=>({subject,problemId:'special'+i,reason:'根据现场指定资料另行核对载荷边界与试验记录'}));
for(const entry of submit.specialtyReviews)problems.push({id:entry.problemId,role:'design',problem:entry.subject+'工况适用边界复核',dependencies:[]});
assert.equal(submitPlan().length,plan.selected.length);
assert(!select('被动持镜的手术机器人').has('V5-C08-010'));
assert(select('主从式手术机器人').has('V5-C08-010'));
assert(!select('人形机器人').has('V5-C01-015'));
assert(!select('煤矿液压挖掘机').has('V5-A06-028'));
assert(!select('海上风电装置').has('V3-T02-022'));
assert(!scopePlan(input('在轨维护机械臂')).questions.some(q=>q.options.join('').includes('桌面')));
for(const [text,bad] of [['盾构隧道机械',/隧道式/],['风电发电机组',/汽轮/],['轨道交通高速走行部',/高速工具钢/]]){
  for(const layer of recallForDisplay(input(text)))assert(!layer.examples.some(c=>bad.test(c.title)));
}
import {modelPlan,checkModel,selectionCriteria} from '../lib/cad-contract.js';
const detailed=text=>({...input(text),modelScope:true});
const b=detailed('精密滑台');
const answer=(key,value)=>{b.inputs[key]={value,unit:'text',source:{messageId:'simulation'}}};
answer('scopePurpose','单个机构');
answer('scopeInterface','沿用现有安装面和孔位');
answer('scopeAccuracy','重复定位精度');
assert(scopePlan(b).questions.some(q=>q.key==='scopeFeed'));
answer('scopeFeed','已有滚珠丝杠直线进给');
const result=decide(b);
assert.deepEqual(Object.keys(result.selectionAudit),selectionCriteria);
assert(result.selected.some(c=>c.id==='V5-A04-009'));
assert(result.excluded.some(c=>c.id==='V5-A04-006'));
assert(result.requiredChecks.includes('scopeInterface'));
assert(result.keywordGroups.find(g=>g.key==='scopeFeed').keywords.includes('导程'));
assert(!scopePlan(b).questions.some(q=>Object.hasOwn(b.inputs,q.key)));
const independent=decide(detailed('高精度滑台，无需滚珠丝杠'));
assert(!independent.selected.some(c=>c.id==='V5-A04-009'));
const fixture=[{id:'pin',shape:'cylinder',to:'ground',datum:'底面中心',dimensions:{直径:'shaft.d',长度:'shaft.l'}}];
const tasks=[{id:'shaft',outputs:[{key:'d',unit:'mm'},{key:'l',unit:'mm'}],dependencies:[],role:'design',expertCard:{}}];
const checks=[{part:'pin',basis:'shaft.d',criterion:'核实安装配合',scopeKey:'scopeInterface'}];
assert.throws(()=>modelPlan(fixture,[],tasks,false,[],['scopeInterface']),/scopeInterface/);
assert.throws(()=>modelPlan(fixture,[],tasks,true),/整机或机构/);
assert.throws(()=>modelPlan([{...fixture[0],to:'pin'}],[],tasks,false),/循环/);
assert.throws(()=>modelPlan([{...fixture[0],dimensions:{直径:'shaft.d',长度:'shaft.d'}}],[],tasks,false),/尺寸不足/);
const model=modelPlan(fixture,checks,tasks,false,[],['scopeInterface']);
const spec={parts:[{id:'pin',dimensions:[{name:'直径',basis:'shaft.d',unit:'mm'},{name:'长度',basis:'shaft.l',unit:'mm'}]}],
  placement:[{part:'pin',to:'ground',datum:'底面中心'}]};
assert.throws(()=>checkModel(spec,model,{shaft:{boundParameters:{d:{part:'wrong'}}}}),/不能用作/);

for(const [text,key,id] of [['房间空调设备','scopeThermal','V5-A03-008'],['分拣工位','scopeSignal','V5-A03-003'],['车辆总体设计','scopeSubsystem','V3-O06-001']]){
  const s=detailed(text);
  s.inputs.scopePurpose={unit:'text',value:'整机设计',source:{messageId:'sim'}};
  const q=scopePlan(s).questions.find(x=>x.key===key);
  assert(q,text);
  s.inputs[key]={unit:'text',value:q.options[0],source:{messageId:'sim2'}};
  assert(decide(s).selected.some(c=>c.id===id),text);
}
console.log('catalog selection OK');
