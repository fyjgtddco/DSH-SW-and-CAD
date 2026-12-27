import assert from 'node:assert/strict';
const {resolveCardPackageDir,readCardMarkdown}=await import('../lib/card-library/card-package.js');
if (!resolveCardPackageDir()) { console.log('SKIP catalog-selection: expert card package is not installed'); process.exit(0); }
const {catalog,decide,scopePlan,fullCard}=await import('../lib/card-library/catalog.js');
const {cardInputGuide}=await import('../lib/card-library/engineering-coverage.js');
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
import {recallForDisplay,recall,canInspect} from '../lib/card-library/catalog.js';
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
// Mixed searches must not let a large family monopolise the first page.
const suites=[['弹簧','带传动','链传动','制动器'],['液压缸','溢流阀','液压泵','蓄能器'],
  ['密封圈','液压缸','滚动轴承','滚珠丝杠'],['螺栓组','平键','花键','联轴器'],
  ['工作空间','减速器选型','行程开关','刚度','正运动学']];
const need=(terms,limit=8)=>recall(terms,limit,true).find(g=>g.layer==='按需设计').examples;
for(const terms of suites){
  const page=need(terms),all=need(terms,Infinity);
  assert.deepEqual(page,all.slice(0,8));
  assert.equal(new Set(all.map(c=>c.id)).size,all.length);
  for(const term of terms)assert.ok(page.some(c=>canInspect(c.id)&&c.title.includes(term)),term);
}
assert.equal(need(['液压泵','V5-C01-010'])[0].id,'V5-C01-010');
assert.equal(need(['Ｄ－Ｈ参数'])[0].id,'V5-C01-010');
const mix=suites[0],queryPlan={expanded:true,selected:[],excluded:[],pending:[],alternatives:[]};
const lookup=(page=1,terms=mix)=>browseCards(queryPlan,'search_cards',{terms,page},active)
  .groups.find(g=>g.layer==='按需设计').cards;
const first=lookup(),next=lookup(2);
assert.ok(next.length&&next.every(c=>!first.some(x=>x.id===c.id)));
queryPlan.excluded=[first[0]];queryPlan.pending=[first[1]];queryPlan.alternatives=[first[2]];
queryPlan.negativeTerms=['制动器'];
const filtered=lookup();
assert.ok(filtered.every(c=>!first.slice(0,3).some(b=>b.id===c.id)&&!c.title.includes('制动器')));
const exact=lookup(1,[first[0].id])[0];
assert.equal(exact.id,first[0].id);assert.equal(exact.readable,false);
for(const [term,pair] of [['过盈配合',/过盈.*配合/],['螺栓预紧',/螺栓.*预紧/],['齿轮润滑',/齿轮.*润滑/]]){
  const found=lookup(1,[term]);
  assert.ok(found.some(c=>c.readable&&pair.test(c.title)),term);
}
assert.ok(lookup(1,['过盈配合']).some(c=>/分段/.test(c.reason)));
assert.ok(!lookup(1,['过盈配合']).some(c=>!c.readable));
const fluid=decide(input('液压缸、溢流阀、蓄能器及密封圈选型'));
const candidates=fluid.selectionOptimization.readingHints;
assert.ok(candidates.length>0&&candidates.length<=4);
const topics=candidates.flatMap(c=>c.for);
for(const term of ['液压缸','溢流阀','蓄能器','密封圈'])assert.ok(topics.includes(term),term);
assert.ok(candidates.every(c=>!fluid.selected.some(r=>r.id===c.id)));
assert.equal(fluid.selectionOptimization.complete,false);
assert.match(candidates.find(c=>c.for.includes('溢流阀')).title,/分类|原则|总则/);
const hintsFor=text=>decide(input(text)).selectionOptimization.readingHints.map(c=>c.title).join(' ');
assert.match(hintsFor('溢流阀故障诊断'),/故障/);
assert.match(hintsFor('带传动、链传动和制动器选型，校核弹簧'),/选择弹簧类型/);
assert.doesNotMatch(hintsFor('立式液压升降台，禁止采用气缸'),/升降法|气缸|蜗杆/);
assert.doesNotMatch(hintsFor('滚动轴承和齿轮箱，检查油封和润滑'),/风电/);
assert.doesNotMatch(hintsFor('传动轴静强度校核，无冲击载荷，不考虑疲劳'),/冲击气缸|疲劳/);
assert.doesNotMatch(hintsFor('汽轮机联轴器选型'),/汽轮机油/);
const without=decide(input('液压缸和密封圈选型，不使用蓄能器和溢流阀'));
assert.ok(!without.selectionOptimization.readingHints.some(c=>/蓄能器|溢流阀/.test(c.title)));
const motion=decide(input('机械臂空载轨迹演示，空间定位并改变工具姿态'));
assert.ok(motion.inputGuide['V5-C01-011'].inputs.includes('各轴行程'));
assert.ok(!motion.inputGuide['V5-C01-013'].references.includes('V5-C01-012'),'公式编号不是输入卡');
assert.ok(!motion.selectionOptimization.topics?.some(t=>['单个','轨迹'].includes(t.goal)));
assert.ok(motion.selectionOptimization.readingHints.some(c=>c.id==='V5-C01-010'));
assert.ok(!motion.selected.some(c=>c.id==='V5-C01-010'));
// Exercise both the warm excerpt cache and a modified in-memory copy of
// the exact same card, without writing to the installed package.
const joint='V5-C01-011';
const original=structuredClone(motion.inputGuide[joint]);
motion.inputGuide[joint].inputs='另一个任务';
motion.inputGuide[joint].references?.push('OTHER-999');
assert.deepEqual(decide(input('机械臂空载轨迹演示，空间定位并改变工具姿态')).inputGuide[joint],original);
const md=readCardMarkdown(joint,catalog().cards.get(joint));
assert.ok(md.size>0&&md.lines.length>1);
assert.throws(()=>fullCard(joint,true,()=>({raw:md.raw.replaceAll(joint,joint+' changed')})),/CARD_BODY_VERSION_CHANGED/);
assert.ok(fullCard(joint,true).body.includes(joint));
assert.ok(!decide(input('并联机械臂空载轨迹演示')).selectionOptimization.readingHints.some(c=>c.id==='V5-C01-010'));
const questionsOf=text=>scopePlan(detailed(text)).questions.map(q=>q.question).join(' ');
assert.doesNotMatch(questionsOf('船用冷库风机'),/推进系统/);
assert.match(questionsOf('船用推进器'),/推进系统/);
assert.doesNotMatch(questionsOf('轨道车辆车门'),/走行部|轮对/);
const mesh=decide(detailed('一对圆柱齿轮对啮合间隙'));
assert.ok(!mesh.specialtyChecks?.some(f=>f.subject==='轮对'));
assert.ok(!mesh.selectionOptimization.webSearch?.terms.includes('轮对'));
assert.ok(!mesh.selected.some(c=>c.id==='V7-J02-R3-01-008'));
assert.doesNotMatch(questionsOf('车轮对中'),/走行部/);
assert.match(questionsOf('列车轮对'),/走行部/);
assert.match(questionsOf('数控铣床刀盘'),/整机布局|哪些部分/);
assert.doesNotMatch(questionsOf('铣刀盘'),/哪些作业机构/);
assert.match(questionsOf('盾构刀盘'),/哪些作业机构/);
assert.doesNotMatch(questionsOf('矿山通风设备'),/截割|出料/);
for(const task of ['风电塔架巡检机器人','采煤机远程维修设备','汽轮机叶片检修装置']){
  assert.match(questionsOf(task),/被维护设备/);
  assert.doesNotMatch(questionsOf(task),/作业机构|发电机|转子/);
}
assert.doesNotMatch(hintsFor('水下自主巡检机器人'),/室内|医院|插秧/);
assert.doesNotMatch(hintsFor('深海观测机器人'),/管道检测|管道清洗/);
assert.match(hintsFor('深海观测机器人'),/水下机器人/);
assert.doesNotMatch(hintsFor('流体管路安装'),/符号/);
assert.match(hintsFor('流体管路图形符号判读'),/符号/);
assert.doesNotMatch(questionsOf('多足搬运机器人'),/上身|站立平衡/);
assert.match(questionsOf('多足搬运机器人'),/步态|足端/);
assert.match(hintsFor('多足行走机器人'),/移动功能/);
const assemblies=decide(detailed('清洗滚筒与皮带传动系统'));
assert.ok(assemblies.selected.some(c=>c.id==='V5-A04-001'));
for(const item of ['清洗滚筒','皮带传动系统'])assert.ok(assemblies.selectionOptimization.uncovered.includes(item+'的建模依据'));
assert.match(hintsFor('医院配送服务机器人'),/医院/);
assert.doesNotMatch(hintsFor('高速旋转轴'),/外协/);
assert.doesNotMatch(hintsFor('独立动力源选型'),/符号词典/);
assert.doesNotMatch(hintsFor('齿轮箱状态维护方案'),/磨损补偿和维护调整/);
assert.match(hintsFor('起重机构的工作循环评估'),/机构工作级别/);
assert.doesNotMatch(hintsFor('起重机构的工作循环评估'),/整机工作级别/);
assert.match(hintsFor('假肢驱动单元'),/假肢.*驱动/);
assert.match(questionsOf('轻量假肢驱动机构'),/上肢|下肢/);
assert.doesNotMatch(hintsFor('下肢假肢驱动单元'),/假肢臂|上肢/);
assert.doesNotMatch(decide(detailed('小型自主作业机械臂')).recall[1].examples[0].title,/医院|军用/);
assert.doesNotMatch(hintsFor('室外辅助机器人'),/康复/);
assert.ok(need(['医院服务机器人']).some(c=>c.title.includes('医院服务机器人')));
const webTerms=text=>decide(detailed(text)).selectionOptimization.webSearch?.terms??[];
for(const [task,object,condition] of [
  ['高压气体管路与法兰维护设备','管路','高压'],
  ['多足越障检测机器人与平台','机器人','多足'],
  ['深海测量设备与管道连接','管道连接','深海'],
  ['液压站远程维护系统','液压站','远程维护'],
  ['多工位凸轮分度装置与包装机','凸轮','分度']
]){
  const terms=webTerms(task);
  assert.ok(terms.includes(object)&&terms.includes(condition),task+' => '+terms.join('/'));
  assert.ok(terms.length<=3);
}
assert.ok(!webTerms('管路和阀门，无需高温').includes('高温'));
for(const [text,fragment] of [['运输机器人夹具','运输机'],['包装机械手','包装机'],['流体管路接头','流体管']]){
  const opt=decide(detailed(text)).selectionOptimization;
  assert.ok(!opt.webSearch?.terms.includes(fragment),fragment);
  assert.ok(!opt.readingHints.some(c=>c.for.some(t=>t===fragment)),fragment);
}
assert.ok(need(['带式运输机与运输机器人']).some(c=>c.title.includes('带式运输机')));
assert.ok(need(['带式运输机']).some(c=>c.title.includes('拉紧装置')));
assert.doesNotMatch(questionsOf('洁净室检测设备'),/搬运|接触工件/);
assert.doesNotMatch(questionsOf('空间站检修机械手'),/工位|桌面/);
for(const term of ['齿轮系统','叶轮系统'])assert.ok(!need([term],Infinity).some(c=>c.matches.includes('轮系')));
assert.ok(need(['轮系']).some(c=>c.matches.includes('轮系')));
const periodic=decide(detailed('高速凸轮分度工作台'));
assert.ok(periodic.selectionOptimization.readingHints.some(h=>/凸轮/.test(h.title)&&/分度角/.test(h.inputs)&&/凸轮轮廓/.test(h.outputs)));
assert.ok(!periodic.selectionOptimization.readingHints.some(h=>/弧焊|位置控制系统/.test(h.title)));
assert.ok(!periodic.selectionOptimization.readingHints.some(h=>/不宜用于高速/.test(catalog().cards.get(h.id).exclude)));
assert.ok(!periodic.selected.some(c=>periodic.selectionOptimization.optionalRecommendations.includes(c.id)));
assert.ok(periodic.selectionOptimization.webSearch?.terms?.length);
assert.deepEqual(periodic.selectionOptimization,decide(detailed('高速凸轮分度工作台'),Infinity).selectionOptimization);
const io=id=>cardInputGuide(catalog().cards.get(id),fullCard(id,true).body);
assert.match(io('V4-V18-014').inputs,/压力等级.*螺纹制式.*密封方式/);
assert.match(io('V4-V18-014').outputs,/加工要求.*过渡方案/);
assert.doesNotMatch(io('V4-V18-014').outputs,/判据及原始依据|失败或缺参/);
assert.match(io('V5-C08-014').inputs,/楼层平面与电梯位置/);
assert.match(io('V5-C08-014').outputs,/导航传感器布置/);
assert.match(io('V3-Q04-009').inputs,/前序张力谱/);
assert.match(io('V3-Q04-009').outputs,/移动全包络/);
assert.match(io('V7-K51-R3-29-002').outputs,/能力匹配候选清单/);
assert.equal(io('V2-J04-021').inputs,undefined);
assert.equal(io('V5-A06-012').outputs,undefined);
assert.match(io('V5-C01-006').outputs,/类型.*n.*m.*驱动数.*欠驱动度/);
assert.match(io('V5-A02-003').inputs,/输出点清单.*各输出允许延迟/);
assert.match(io('V5-A02-007').inputs,/执行器输入阻抗.*执行器信号制.*更新率/);
assert.match(io('V4-V13-016').inputs,/01 型号.*表21\.8-196 a\)/);
assert.match(io('V4-V06-002').inputs,/排量档.*压力.*转速/);
assert.match(io('V2-F01-002').inputs,/原动机种类.*额定功率/);
assert.doesNotMatch(io('V2-F01-002').inputs,/requires|---/);
assert.match(io('V2-H09-001').outputs,/^选定蜗杆型式代号/);
assert.doesNotMatch(io('V2-H09-001').outputs,/供谁用|---/);
assert.match(io('V7-E02-R3-01-001').outputs,/^输出是一张逐连接检查表/);
assert.match(io('V7-H02-R3-02-001').outputs,/^现状接口清单/);
assert.match(io('V7-H02-R3-01-002').inputs,/^FF H1/);
assert.match(io('V3-T02-006').outputs,/^油品类别候选/);
assert.equal(io('V5-A01-008').inputs,'电源制式/电压/信号类型/量程');
assert.match(io('V5-D01-001').inputs,/控制介质.*数控装置.*伺服.*检测装置/);
assert.match(io('F03-01').inputs,/如输出扭矩.*环境与工况/);
assert.match(io('F03-01').outputs,/^系统任务书摘要/);
console.log('catalog selection OK');
