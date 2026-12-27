import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
const {resolveCardPackageDir}=await import('../lib/card-library/card-package.js');
if (!resolveCardPackageDir()) { console.log('SKIP card-routing: expert card package is not installed'); process.exit(0); }
const {catalog,decide,fullCard,recall,baselineProfile,connections}=await import('../lib/card-library/catalog.js');
const {bindParameters,bindPlan,proposals,examine,assertComplete,taskMaterial}=await import('../lib/card-library/routing.js');
const {measured,spurGeometry,verifyResult,routePlan}=await import('../lib/project-plan.js');

const sample=JSON.parse(readFileSync(new URL('./shaft-hub.json',import.meta.url),'utf8'));
assert.equal(sample.testOnly,true);
const db=catalog(), checks=[];
function passed(name) { checks.push(name); }
const fixture=(patch={})=>{
  const values={...sample.inputs,...patch};
  const inputs=Object.fromEntries(Object.entries(values).map(([key,value])=>[key,{value,unit:'yes-no',
    source:{messageId:'TEST-回执-'+key,questionId:'TEST-'+key},baselineVersion:'1'}]));
  const requirement={id:'TEST-原始需求',text:sample.requirement};
  const profile=Object.entries({object:'民用包装输送机',function:'传扭',action:'安装',
    conditions:sample.operatingConditions[0],limits:'不用平键',acceptance:sample.acceptance[0],
    keywords:'齿轮怎么放 轴毂连接 齿轮副 传扭 硬度换算'}).map(([key,value])=>({
      key,value,state:key==='limits'?'否':'是',origin:'模型假设',evidence:'离线模拟，非实测'}));
  return {requirement,inputs,profile:baselineProfile({...sample,profile},{requirement,inputs},'1')};
};
const has=(plan,id)=>plan.selected.some(c=>c.id===id);
assert.deepEqual(Object.values(db.stats),[7781,2221,5560,19097,5017,99,28,255]);
assert.equal(recall(['齿轮怎么放'])[1].examples[0].id,'V3-L01-003');
assert.ok(recall(['圆柱齿轮','模数']).every(layer=>layer.count>0));
for (const id of db.paused) assert.throws(()=>fullCard(id),/PAUSED/);
passed('全卡分层检索、73 张暂停、28 组循环与 255 条异常分列');
const layout=fullCard('V3-L01-003');
assert.equal(layout.end,50);
assert.equal(layout.revisions.length,1);
assert.doesNotMatch(layout.body,/## V3-L01-004|附录/);
assert.match(layout.revisions[0],/未见印号/);
assert.throws(()=>fullCard('V2-H01-006'),/BODY_UNREVIEWED/);
passed('整卡截取和单行勘正，未知边界拒绝派发');
const first=decide(fixture());
assert.deepEqual(first.questions.map(r=>r.key),['axialSlide']);
assert.ok(has(first,'V3-L01-003') && has(first,'V2-H01-004') && !has(first,'V3-L01-006'));
assert.throws(()=>assertComplete(first),/UNRESOLVED/);
passed('只问工作时是否滑动，布置与几何分支仍可继续');
const cases=sample.controlCases.map(c=>({name:c.name,input:c.input,plan:decide(fixture(c.input))}));
const [sliding,multi,clamp,press,internal,shifted]=cases.map(c=>c.plan);
const strict=fixture({axialSlide:'否'});
delete strict.inputs.noKeyway;
strict.requirement.text+='不允许开槽。';
assert.ok(has(decide(strict),connections.胀紧套));
assert.deepEqual(decide(fixture(sample.simulatedReply)),sliding);
for (const {plan} of cases) {
  assert.ok(!has(plan,connections.平键) && !plan.alternatives.some(c=>c.id===connections.平键));
  for (const id of ['A01-C11','V2-J06-005']) assert.ok(plan.excluded.some(c=>c.id===id));
}
assert.match(fullCard('A01-C11').body,/仲裁必须实测强度/);
assert.ok(has(sliding,connections.花键) && !sliding.alternatives.length);
assert.ok(has(clamp,connections.胀紧套) && has(press,connections.过盈));
assert.equal(multi.alternatives.length,2);
assertComplete(sliding);
passed('禁平键、滑动花键、无槽胀紧套、低拆装过盈；唯一分支直接采用');
passed('硬度换算只作参考，已合并卡号不执行');
const outer='V2-H01-004',inner='V2-H01-005';
assert.ok(has(internal,inner) && !has(internal,outer) && !has(shifted,outer) && !has(shifted,inner));
assert.throws(()=>assertComplete(shifted),/UNRESOLVED/);
assert.deepEqual(sliding.relations.filter(r=>r.owner===outer).map(r=>r.target).sort(),['V2-H01-002','V2-H01-003']);
assert.ok(sliding.relations.find(r=>r.owner===connections.花键).mode.startsWith('建议'));
passed('002 与 003 并列必需，标准内外分流，变位待核，单键失败只作建议');
const options=proposals(multi,[
  {id:connections.花键,structure:'齿侧传扭，另设轴肩与挡件',interfaces:'花键齿侧和定位端面'},
  {id:connections.胀紧套,structure:'光轴摩擦传扭，预留装拆空间',interfaces:'轴外径、毂孔、结合面'}
]);
const screen=examine(multi,{assessments:options.map(row=>({...row,verdict:'可行',
  omissions:'应补轴向力与危险截面',feasibility:'结构上可布置，强度和配合尚待证实'})),
  requests:[{kind:'补卡',target:'V3-L01-004',reason:'需另核轴向固定'}]});
const choice={id:connections.胀紧套,reason:'频繁拆装且有净空，保留光轴方案',
  dispositions:[{target:'V3-L01-004',reason:'原卡待核，先列轴向定位与装拆补证题'}]};
function draft(plan,option) {
  return [...plan.selected,...(option?[option]:[])].map(({id})=>({
    id,role:'design',problem:db.cards.get(id).title,method:'逐项对照指定对象、输入与失效边界',
    inputs:[],outputs:[{key:'decision',unit:'text'}],checks:[{id:'scope',criterion:'逐卡验证适用条件'}],
    dependencies:[...plan.relations.filter(r=>r.owner===id && r.target && !r.mode.startsWith('建议')).map(r=>r.target),
      ...(Object.values(connections).includes(id)?['V3-L01-006']:[])].map(cardId=>({cardId,field:'decision',unit:'text'}))
  }));
}
const jobs=routePlan(draft(multi,choice),{});
assert.throws(()=>bindPlan(multi,null,{choice},jobs),/NOT_SCREENED/);
assert.throws(()=>bindPlan(multi,screen,{choice:{...choice,id:connections.平键}},jobs),/NOT_SCREENED/);
bindPlan(multi,screen,{choice},jobs);
const bad=structuredClone(jobs);
bad.find(c=>c.id===outer).dependencies.pop();
assert.throws(()=>bindPlan(multi,screen,{choice},bad),/DEPENDENCY_MISSING/);
assert.throws(()=>bindPlan(multi,screen,{choice},[...jobs,{id:'V2-J06-005'}]),/NOT_AUTHORIZED/);
assert.throws(()=>bindPlan(multi,screen,{choice},[...jobs,{id:'v2-j06-005'}]),/NOT_AUTHORIZED/);
passed('总控组合、设计先审、总控定案、插件复核，排除未审路线和漏依赖');
const {z1,z2,mCalc}=sample.gear;
const seriesLine=fullCard('V2-H01-003').body.split('\n').find(line=>line.startsWith('- 第Ⅰ系列：'));
const series=seriesLine.split('：')[1].split(',').map(Number);
const m=series.find(v=>v>=mCalc);
assert.equal(m,2);
const ext=spurGeometry(z1,z2,m,'external'),int=spurGeometry(z1,z2,m,'internal');
assert.deepEqual([ext.d1,ext.d2,ext.center,int.center],[40,80,60,20]);
assert.throws(()=>spurGeometry(40,20,2,'internal'),/RANGE/);
assert.equal(measured(12,'N·m',{unit:'N·mm'}),12000);
assert.throws(()=>measured(2,'N',{unit:'mm'}),/UNIT_MISMATCH/);
const calcTask={id:'centerCalc',role:'programmer',rule:'spurDistance',geometrySource:outer,
  inputs:[{key:'z1'},{key:'z2'}],outputs:[{key:'center',unit:'mm'}]};
const packet={...taskMaterial(calcTask),inputs:{z1:{value:z1,unit:'1'},z2:{value:z2,unit:'1'}}};
const calc={packet,dependencies:[{name:'V2-H01-003.module',value:m,unit:'mm'}]};
const result={parameters:{center:{value:ext.center,unit:'mm'}},basis:['仅测试，原卡待核']};
verifyResult(calcTask,calc,result);
assert.throws(()=>verifyResult(calcTask,calc,{parameters:{center:{value:61}}}),/MISMATCH/);
passed('编程助手原表与公式、换算、量纲冲突、范围与错误结果复算');
const comparison={parameters:{delta:{value:15,unit:'mm'}}};
verifyResult({id:'delta',role:'analyst',inputs:[],outputs:[{key:'delta',unit:'mm'}]},
  {dependencies:[{value:60,unit:'mm'},{value:75,unit:'mm'},{value:2,unit:'mm'},{value:2.5,unit:'mm'}]},comparison);
assert.equal(comparison.sensitivity.value,30);
passed('可比模数变化，中心距差及敏感度复算');
const identity={taskId:sample.taskId,cardId:outer,stepId:'2.7',baselineVersion:sample.baselineVersion};
const parameter={part:'输入小齿轮与输出大齿轮',location:'两根轴的轴线之间',meaning:'标准安装中心距',
  datum:'以输入轴轴线为基准，沿两平行轴公法线测量',condition:'非变位外啮合直齿，标准中心距',
  source:'测试输入 TEST-G01；V2-H01-004 表 8.2-6，原卡 L201',sourceVersion:fullCard(outer).sha256,
  value:ext.center,unit:'mm',identity,status:'模拟计算草稿，禁止建模放行',evidenceKey:'drawing'};
const active={identity,packet:{inputs:{drawing:{}}},dependencies:[]};
const trial={inputs:{drawing:{unit:'text',source:{messageId:'TEST-回执'},value:parameter.source}}};
assert.throws(()=>bindParameters(calcTask,active,trial,{...result,bindings:{center:parameter}}),/INDEPENDENT_EVIDENCE/);
passed('模拟来源不能进入已审参数，缺独立依据阻断');
const output={testOnly:true,stats:db.stats,baseline:fixture(),first,
  cases:cases.map(({name,input,plan})=>({name,input,selected:plan.selected,excluded:plan.excluded,
    pending:plan.pending,alternatives:plan.alternatives.map(x=>x.id),questions:plan.questions})),
  multi:{options,screen,choice},dependencies:sliding.relations,
  calculations:{...calc,seriesLine,substitution:'Ⅰ系列 1.9 → 2 mm；d₁=20×2，d₂=40×2；a=(40+80)/2=60 mm，内啮合对照取差',
    ext,int,comparison:{fixed:'z₁=20，z₂=40，外啮合直齿',change:'m 从 2 到 2.5 mm',...comparison}},
  parameter,review:{verdict:'return',issues:[
    {problemId:'V3-L01-003',reason:'缺支点坐标、作用线、波动载荷谱及支反力重算'},
    {problemId:'V3-L01-006',reason:'缺轴向行程、扭矩峰值、轴毂尺寸和互换公差'},
    {problemId:'V2-H01-017',reason:'缺干涉、重合度、接触与弯曲强度证据，需核原表。'}]},
  release:{allowed:false,reason:'仅模拟，终审退回，无真人签核，无 SolidWorks 参数包'},checks};
if (process.argv.includes('--report')) {
  const out=new URL('../../回放结果/',import.meta.url);
  mkdirSync(out,{recursive:true});
  writeFileSync(new URL('选卡与参数.json',out),JSON.stringify(output,null,2));
  writeFileSync(new URL('需复核.json',out),JSON.stringify({前置循环:db.audit.前置循环,编号未对齐:db.audit.编号未对齐,
    暂停:[...db.paused].map(id=>({id,reason:db.cards.get(id).status}))},null,2));
}
console.log(checks.length+' 组通过，模拟草稿为 '+ext.center+' mm，放行='+output.release.allowed);
