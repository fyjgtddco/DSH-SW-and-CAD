import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';

const [sourceArg,destinationArg]=process.argv.slice(2);
assert(sourceArg && destinationArg,'node import-handbook.mjs <source-volumes> <output-directory>');
const source=resolve(sourceArg);
const destination=resolve(destinationArg);
const outside=relative(source,destination);
assert(isAbsolute(outside) || outside==='..' || outside.startsWith('..'+sep),'Use a separate output directory');
const read=file=>readFileSync(file,'utf8').replace(/^\uFEFF/,'');
const lines=file=>read(file).split(/\r?\n/);
const pathOf=file=>relative(source,file).replaceAll('\\','/');
function* files(dir) {
  for (const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) yield* files(join(dir,entry.name));
    else if (entry.isFile()) yield join(dir,entry.name);
  }
}
const records=new Map();
const problems=[];
function add(id,volume,file,line,data) {
  if (!id) return;
  const key=id.startsWith('V'+volume+'-')?id:'V'+volume+'-'+id;
  const item=records.get(key)??{id:key,volume,references:[]};
  if (!records.has(key)) records.set(key,item);
  item.references.push({file:pathOf(file),line,...data});
}
function indexJsonl(file,volume) {
  lines(file).forEach((line,i)=>{
    if (!line.trim()) return;
    let parsed;
    try { parsed=JSON.parse(line); } catch {
      problems.push({file:pathOf(file),line:i+1,reason:'invalid-jsonl'});
      return;
    }
    const row=parsed.original_record??parsed;
    add(row.id??row.card_id,volume,file,i+1,{title:row.title??row.object??row.trigger,step:row.main_step??row.stage,
      pages:row.source_pages??row.source,revision:row.revision,reportedStatus:row.evidence_status??row.review_status});
  });
}
for (let volume=1;volume<=7;volume++) {
  for (const file of files(join(source,String(volume)))) {
    if (volume<=4 && /[/\\](index|索引)\.jsonl$/i.test(file) && !/复核岗/.test(file)) indexJsonl(file,volume);
    if (volume<5 || !file.endsWith('.md')) continue;
    const rel=pathOf(file);
    if (volume===5 && !/各岗原始产物\/[^/]+\/cards[^/]*\.md$/.test(rel)) continue;
    if (volume===6 && !/^6\/[A-K]\d{2}\.md$/.test(rel)) continue;
    if (volume===7 && !/^7\/01_正文阅读岗_39份\/[^/]+\.md$/.test(rel)) continue;
    lines(file).forEach((line,i)=>{
      const hit=/^#{1,6}\s+(?:卡(?:片)?\s*)?[*`]*(V[5-7]-[A-Z]\d{2}[A-Z]?-\d+[a-z]?|[A-K]\d{2}-[A-Z]{0,3}\d+[a-z]?)(?=\b|[　｜：])/i.exec(line);
      if (hit) add(hit[1],volume,file,i+1,{title:line.slice(hit[0].length).trim()});
    });
  }
}

const qty=(key,unit,question)=>({key,unit,question});
const field=key=>({key,unit:'text'});
const check=(id,criterion,legacySteps)=>({id,criterion,legacySteps});
const cards=[];
function released({id,revision,appliesTo,problem,method,artifact,artifactText=id.replace(/^V[67]-/,''),proof,proofText,locator,author,reviewer,inputs,outputs,checks}) {
  assert(read(join(source,artifact)).includes(artifactText),id+' missing source card');
  assert(read(join(source,proof)).includes(proofText),id+' missing review record');
  const card={id,revision,appliesTo,role:'design',problem,method,
    source:locator+'。阅读卡 '+artifact+'。复核记录 '+proof+'（'+proofText+'）。',
    review:{status:'approved',author,reviewer,scope:'限本模板列明的方法或候选范围'},
    inputs,outputs,checks,dependencies:[]};
  cards.push(card);
  if (!records.has(id)) add(id,Number(id[1]),join(source,artifact),null,{title:problem,pages:locator});
}
const r01='3/岗位/R01/复核记录.jsonl';
released({
  id:'V3-L02-002',revision:'r1',appliesTo:['shaft','轴系','传动轴'],
  problem:'校核一般轴危险截面的当量弯矩与当前最小直径',
  method:'按两个平面求支反力，建立分段弯矩和扭矩图。用每段自己的扭矩以及有载荷循环依据的折合系数求当量弯矩。根据实心或空心截面及有出处的材料许用值求危险截面的直径，并在圆整后逐截面回算。联轴器附加力需用确认的型式和润滑，系数区间由实际依据选取。重要轴须另做精确疲劳、静强度及适用的刚度检查。本卡结论限近似强度校核。',
  artifact:'3/岗位/L02/行动卡.md',proof:r01,proofText:'R01-L02-002-r1',
  locator:'第6版第3卷，12-22～24，PDF 55～57，图12.3-2及表12.3-3～6',
  author:'L02',reviewer:'R01',
  inputs:[qty('shaft_load_case','text','提供载荷、作用点、方向、工况持续与反转情况。力用 N，位置用 mm，转矩用 N·mm'),
    qty('shaft_support_layout','text','提供轴承型式、支承位置、截面与孔槽以及联轴器布置（附图或量值来源）'),
    qty('shaft_material_basis','text','提供材料、许用弯曲应力及依据，或指出可查的已证资料和项目要求')],
  outputs:[qty('minimum_shaft_diameter','mm'),field('critical_section'),field('remaining_strength_checks')],
  checks:[check('load-path','所有工况、支承位置和载荷方向有出处，危险截面已比较。',['5.2','6.7']),
    check('diameter-recheck','圆整后按实心/空心、键槽等实际截面回算，适用范围及后续校核已记录。',['6.12'])]
});
released({
  id:'V3-U02-002',revision:'r1',appliesTo:['seal','O形圈','密封'],
  problem:'建立 O 形圈候选工况和轴孔配对接口',
  method:'先区分静止、往复、旋转以及真空，再核压力口径及两侧方向、温度循环、介质、速度和润滑。手册通用范围仅作候选识别，材料适配需有实际胶料证据。给定轴或孔、压侧、装配空间和待查沟槽/公差；单列泄漏和寿命验证。',
  artifact:'3/岗位/U02/行动卡.md',proof:r01,proofText:'R01-U02-002-r1',
  locator:'第6版第3卷，20-33～34，PDF 1530～1531，第3节与3.1开头',
  author:'U02',reviewer:'R01',
  inputs:[qty('seal_operating_conditions','text','提供介质、两侧压力及表压/绝压定义、温度循环、运动方式和速度'),
    qty('seal_gland_interface','text','提供轴孔、装入方向和安装空间，附泄漏验收条件')],
  outputs:[field('seal_candidate_scope'),field('mating_interface'),field('seal_validation_needed')],
  checks:[check('duty','使用动作、压力口径及配对件均已标注，材料／泄漏的未确认项列为后续验证。',['5.8','6.8'])]
});
released({
  id:'V3-T02-001',revision:'r1',appliesTo:['high-temperature-lubrication','高温润滑','链条润滑'],
  problem:'把手册所列高温链条油放入候选并建立供应商核对表',
  method:'按链条、轴承的实际测点工况和所需黏度比较候选系列。区分连续/间歇油温、黏度量测温度及供应商保证指标。书载典型值只支持资料初筛，密封兼容、批次与换油周期另查。',
  artifact:'3/岗位/T02/行动卡.md',proof:r01,proofText:'R01-T02-001-r1',
  locator:'第6版第3卷，19-74，PDF 1439，表19.2-85',
  author:'T02',reviewer:'R01',
  inputs:[qty('lubricant_service','text','提供接触处连续/峰值油温、载荷、速度、周期和所需黏度依据')],
  outputs:[field('lubricant_candidates'),field('supplier_verification')],
  checks:[check('candidate-only','候选比较注明测量条件，产品规格与实际配料验证列为后续依据。',['6.8','7.7'])]
});
released({
  id:'V3-T02-002',revision:'r2',appliesTo:['seal','O形圈','密封','high-temperature-lubrication','高温润滑','链条润滑'],
  problem:'检查油品变更会影响哪些密封材料和验证项',
  method:'按实际商品油、批次、胶料和工作状态对照材料相容性，登记油雾/浸泡、冷启动、热循环和动态状态。相容性提示只用于确定取证优先级；将实际配方组合的供应商确认、溶胀及功能测试留为后续验证。在油品或胶料变化时重开受影响接口。',
  artifact:'3/岗位/T02/行动卡.md',proof:r01,proofText:'R01-T02-002-r2-close',
  locator:'第6版第3卷，第19篇及第20篇交叉引用，以 r2 指定的 C1～C8 条件筛查为限',
  author:'T02',reviewer:'R01',
  inputs:[qty('oil_elastomer_pair','text','提供在用和候选油品的实际商品号、胶料、温度循环及接触状态')],
  outputs:[field('compatibility_evidence_plan'),field('affected_seal_interfaces')],
  checks:[check('change-scope','未把初筛当成实际配方组合批准，变更影响和待验证条件已列清。',['6.8','7.6'])]
});
released({
  id:'V6-Q2-R01',revision:'1.0',appliesTo:['lubrication-layout','润滑布置','gearbox','减速器'],
  problem:'核对传动箱的油面、供油口和工作姿态',
  method:'按实际轴系位置、速度、负载与工作姿态筛选油浴/飞溅、喷油或其他候选。逐姿态确认油面相对于轴承和旋转件的位置，检查供油路径、回油、密封与放油维修。没有真实项目几何和润滑校核时仅交候选布局。',
  artifact:'6/Q2.md',proof:'6/Q2.md',proofText:'卡 Q2-R01',
  locator:'第6版第6卷，36-84、36-89，PDF 616、621，表36.5-1/2和图36.5-2～4',
  author:'E04',reviewer:'Q2',
  inputs:[qty('oil_layout_duty','text','提供工作姿态、转动件与轴承位置、速度、负载及供油和维护空间')],
  outputs:[field('oil_level_and_port_layout'),field('lubrication_validation')],
  checks:[check('orientation','各姿态的供油、密封和维护可达性均交代，变更姿态须重新核对。',['5.6','6.8'])]
});
released({
  id:'V6-Q2-R03',revision:'1.0',appliesTo:['enclosure','外罩','隔声罩'],
  problem:'确定外罩开口、散热和检修时的空间条件',
  method:'登记热源、穿壁管线、检查孔、检修门、工具和人员路径。分别走查正常运行、观察和维修状态的散热与碰撞。声学指标按同工况试验安排；书载概略降噪和虚拟样机都保留原用途。',
  artifact:'6/Q2.md',proof:'6/Q2.md',proofText:'卡 Q2-R03',
  locator:'第6版第6卷，34-182、40-149，PDF 360、1133，表34.11-4及图40.7-75',
  author:'C08+I04',reviewer:'Q2',
  inputs:[qty('enclosure_operating_envelope','text','提供热源、管线位置、检修门和工具空间，以及实际验收指标')],
  outputs:[field('enclosure_interfaces'),field('service_access_checks')],
  checks:[check('actual-envelope','既登记罩体接口也登记散热、维修和操作验证，不承诺书例降噪量。',['5.6','7.3','7.8'])]
});
released({
  id:'V7-J02-function-chain',revision:'reviewed-scope-1',appliesTo:['mechanism','机构','方案设计'],
  problem:'将原始任务分解成整机动作和可比较的候选机构',
  method:'按整机目标画功能树并核对动作、输入和输出。只在项目有真实约束、权重来源和量纲时比较候选；保留备选方案排除理由。书中算例权重不用于项目。功能树交后续力、运动和干涉校核。',
  artifact:'7/01_正文阅读岗_39份/J02.md',artifactText:'## 页 55-41',proof:'7/02_独立复核岗_Q1_Q2/Q1.md',proofText:'J02 功能树/权重',
  locator:'第6版第7卷，55-26、55-41，p0836、p0849，图55.3-2/11及表55.3-22',
  author:'J02',reviewer:'Q1',
  inputs:[qty('mechanism_goal','text','提供待实现动作、输入和输出、节拍与实际边界')],
  outputs:[field('function_chain'),field('concept_verification_needed')],
  checks:[check('traceable-functions','每个功能能追到真实任务、输入和输出，候选的下一步验证可执行。',['4.1','4.2','4.4'])]
});
released({
  id:'V7-E02-32',revision:'reviewed-scope-1',appliesTo:['snap-fit','卡扣','卡扣连接'],
  problem:'确定卡扣装入面、释放孔及拆卸工具路径',
  method:'把梁结构和配合件共同展开，标出导入面、释放孔、根部和工具进入侧；按拆卸状态校核相邻卡扣、障碍和工具可达性。样件测试计划应独立于手册举例，按实际材料与工装对装拆力和寿命复验。',
  artifact:'7/01_正文阅读岗_39份/E02.md',proof:'7/02_独立复核岗_Q1_Q2/Q2.md',proofText:'E02-32',
  locator:'第6版第7卷，48-31，p0309，图48.3-53',
  author:'E02',reviewer:'Q2',
  inputs:[qty('snap_fit_geometry','text','提供卡扣两侧几何、材质、拆卸工具尺寸和可进入方向')],
  outputs:[field('snap_fit_release_interface'),field('snap_fit_trial_plan')],
  checks:[check('tool-path','工具可触及指定释放根部，配合端、装入方向和试装验证已登记。',['6.4','6.10'])]
});

const releasedIds=new Set(cards.map(c=>c.id));
const numbered=[...records.values()].sort((a,b)=>a.volume-b.volume||a.id.localeCompare(b.id));
const counts={};
for (const row of numbered) {
  row.use=releasedIds.has(row.id)?'released-scope':'reference';
  counts[row.volume]=(counts[row.volume]??0)+1;
}
mkdirSync(destination,{recursive:true});
writeFileSync(join(destination,'expert-cards.json'),JSON.stringify(cards,null,2)+'\n','utf8');
writeFileSync(join(destination,'handbook-index.jsonl'),numbered.map(row=>JSON.stringify(row)).join('\n')+'\n','utf8');
writeFileSync(join(destination,'handbook-manifest.json'),JSON.stringify({source,counts,total:numbered.length,
  released:[...releasedIds],issues:problems},null,2)+'\n','utf8');
console.log(JSON.stringify({counts,cards:cards.length,total:numbered.length,issues:problems.length}));
