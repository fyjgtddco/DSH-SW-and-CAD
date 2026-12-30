import assert from 'node:assert/strict';
import test from 'node:test';
import { optimizeCardSelection } from '../lib/analysis-optimizer.js';
import { cardInputGuide,planEngineeringCoverage,syncRequirementCoverage } from '../lib/card-library/engineering-coverage.js';
import {problem} from '../lib/project-plan.js';
import {applyRequirementPatch,routePayload} from '../lib/route-revision.js';

const confirmed = value => ({ value, unit: 'text', source: { messageId: 'user-answer' } });
const row = (id, title = id) => ({ id, title, layer: '按需设计', keywords: ['多少', '不在', '几项', '哪几个', '强度'] });
const approved = id => ({ ...row(id), why: '由本项目规则选定', exclusionCheck: '已核对适用范围', sha256: 'a'.repeat(64) });
const db = {
  cards: new Map(['V5-C01-006', 'V5-C01-008', 'V5-C01-014', 'V5-C01-015', 'V5-C01-019', 'V5-C01-021',
    'V5-C01-001', 'V7-J02-R3-01-008', 'V5-C01-003', 'V5-C04-005', 'V3-O06-001', 'D03-012',
    'V1-A05-005', 'V3-L02-006', 'A06-004', 'D01-01', 'D03-04', 'D05-C05'].map(id => [id, row(id)])),
  paused: new Set(), unresolved: new Set(), cycles: new Set()
};
const assess = (baseline, plan = {}, database = db, inspect = () => true) =>
  planEngineeringCoverage(baseline, { selected: [], ...plan }, database, inspect);

test('only declared goals with explicit coverage count, never keyword/title overlap', () => {
  const candidate = { id: 'a', keywords: ['几项', '强度'], title: '强度', coverage: ['其他'] };
  const result = optimizeCardSelection({ goals: ['强度'], requiredIds: ['a'], candidates: [candidate] });
  assert.deepEqual(result.covered, []);
  assert.deepEqual(result.uncovered, ['强度']);
  assert.equal(result.complete, false);
  assert.equal(optimizeCardSelection({ candidates: [candidate] }).complete, false);
  assert.equal(optimizeCardSelection({ goals: [], requiredIds: ['a'], candidates: [candidate] }).complete, false);
});

test('a blocked requirement or prerequisite cannot produce a complete selection', () => {
  const x = { id: 'x', coverage: ['load'] };
  const y = { id: 'y', prerequisites: ['x'], coverage: ['strength'] };
  const input = { candidates: [x, y], goals: ['strength'] };
  assert.deepEqual(optimizeCardSelection(input).selected, ['x', 'y']);
  for (const options of [{ maxCards: 1 }, { excludedIds: ['x'] }, { budget: 1 },
    { candidates: [y] }, { candidates: [{ ...x, prerequisites: ['y'] }, y] },
    { candidates: [{ ...x, conflicts: ['y'] }, y] }]) {
    const result = optimizeCardSelection({ ...input, ...options, requiredIds: ['y'] });
    assert.equal(result.complete, false);
    assert.deepEqual(result.selected, []);
  }
  assert.equal(optimizeCardSelection({ ...input, requiredIds: ['missing'] }).complete, false);
});

test('frozen scope exposes gaps in the initial eight cards without inflating the official set', () => {
  const selected = [...db.cards.keys()].slice(0, 8).map(approved);
  const baseline = {
    requirement: { text: '建造一台机械臂，测试问题另记。' },
    inputs: { scopeDuty: confirmed('有冲击载荷或突变'), scopePurpose: confirmed('带工具完成工艺作业') },
    functions: ['工作空间覆盖单个生产工位'], acceptance: ['驱动与结构能承受冲击载荷'],
    depth: '本体构型与自由度、传动与驱动选型、定位与承载结构、冲击载荷下的强度与寿命校核、工具接口。不含视觉和上位控制软件开发。'
  };
  const before = structuredClone({ baseline, selected });
  const result = assess(baseline, { selected });
  const goal = id => result.requirements.find(r => r.id === id);
  assert.deepEqual({ baseline, selected }, before);
  assert.deepEqual(result.selected, selected.map(c => c.id));
  assert.equal(result.complete, false);
  assert.equal(goal('impact').source, 'inputs.scopeDuty');
  assert.match(goal('impact').evidence, /冲击/);
  for (const id of ['impact', 'strength', 'life', 'drive', 'toolInterface']) {
    assert.ok(result.uncovered.includes(goal(id).goal), id);
    assert.ok(goal(id).suggestedChecks.length, id);
  }
  assert.deepEqual(goal('reach').matchedIds, ['V5-C01-008']);
  assert.deepEqual(goal('freedom').matchedIds, ['V5-C01-006']);
  assert.doesNotMatch(result.covered.join(' '), /多少|几项|哪几个|不在/);
  assert.ok(result.optionalRecommendations.length > 0 && result.optionalRecommendations.length <= 4);
  assert.ok(result.optionalRecommendations.every(id => !result.selected.includes(id)));
});

test('legacy depth, generic profile keywords and unauthenticated suggestions do not set requirements', () => {
  const result = assess({ requirement: { text: '单个工位，平面移动' }, depth: 'full',
    profile: [{ key: 'keywords', value: '精度、制动、疲劳、冲击', state: '是' }],
    inputs: { scopeDuty: confirmed('有冲击载荷或突变'), scopeAccuracy: confirmed('一般定位，允许明显偏差'),
      guessed: { value: '失电必须保持' } } }, { requiredChecks: ['scopeAccuracy'] });
  assert.equal(result.requirements.filter(r => r.id === 'accuracy').length, 1);
  assert.ok(result.requirements.some(r => r.id === 'impact'));
  assert.ok(!result.requirements.some(r => ['hold', 'life', 'toolInterface'].includes(r.id)));
});

test('non-robot applications, negative and contradictory scope do not inherit unrelated methods', () => {
  const result = assess({ requirement: { text: '传动轴静强度校核，无冲击载荷，不考虑疲劳、振动和温度监测。' },
    acceptance: ['无需定位精度，不含工具接口'], depth: 'lite' });
  assert.deepEqual(result.requirements.map(r => r.id), ['strength']);
  assert.ok(result.optionalRecommendations.includes('V3-L02-006'));
  assert.ok(!result.optionalRecommendations.some(id => id.startsWith('V5-C')));
  const hold = assess({ requirement: { text: '升降台失电必须保持位置' } });
  assert.deepEqual(hold.requirements.map(r => r.id), ['hold']);
  assert.ok(hold.optionalRecommendations.includes('V3-O06-001'));
  const noImpact = assess({ inputs: { scopeDuty: confirmed('无冲击，连续稳定运转') }, depth: '考虑冲击载荷' });
  assert.equal(noImpact.requirements.some(r => r.id === 'impact'), false);
});

test('excluded, blocked and unreadable cards cannot certify coverage or become suggestions', () => {
  const data = { requirement: { text: '机械臂定位精度' } };
  const result = assess(data, { excluded: [{ id: 'D03-012' }], pending: [{ id: 'V5-C01-003' }] });
  assert.deepEqual(result.optionalRecommendations, []);
  assert.equal(result.complete, false);
  for (const key of ['cycles', 'unresolved', 'paused']) {
    const blocked = assess(data, { selected: [approved('V5-C01-003')] },
      { ...db, [key]: new Set(['V5-C01-003']) }, id => id !== 'D03-012');
    assert.deepEqual(blocked.covered, []);
    assert.deepEqual(blocked.optionalRecommendations, []);
  }
  assert.equal(assess(data, { selected: [row('V5-C01-003')] }).complete, false);
});

test('specialty topics and unanswered branches remain visible even with a relevant initial match', () => {
  const data = { requirement: { text: '末端工作空间' } };
  const selected = [approved('V5-C01-008')];
  assert.equal(assess(data, { selected }).complete, true);
  for (const extra of [{ questions: [{ key: 'scopeMotion' }] }, { pending: [{ id: 'pending' }] },
    { alternatives: [{ id: 'branch' }] }, { requiredReview: ['D05-C05'] },
    { specialtySearchRequired: true }, { reviewTopics: ['装配接口需复核'] },
    { specialtyChecks: [{ subject: '水下', terms: ['承压'], topic: '承压边界' }] }]) {
    assert.equal(assess(data, { selected, ...extra }).complete, false);
  }
  assert.equal(assess({ requirement: { text: '普通零件' } }, { selected }).complete, false);
});

test('review hints are bounded, exclude unsuitable methods and prefer one card shared by two gaps', () => {
  const item = { ...row('D05-C05'), trigger: '重复冲击'.repeat(40), exclude: '单次事故冲击'.repeat(30) };
  const cards = new Map(db.cards).set(item.id, item);
  const result = assess({ requirement: { text: '液压机械臂，液压驱动选型，重复冲击下疲劳寿命校核' } }, {}, { ...db, cards });
  assert.equal(result.optionalRecommendations[0], item.id);
  assert.equal(result.optionalRecommendations.includes('V5-C04-005'), false);
  assert.equal(result.readingHints[0].trigger.length, 80);
  assert.equal(result.readingHints[0].exclude.length, 80);
  assert.equal(result.covered.length, 0);
  assert.deepEqual(result.selected, []);
  const referenceOnly = new Map(db.cards).set(item.id, { ...item, use: '仅参考' });
  const single = assess({ requirement: { text: '重复冲击' } }, {}, { ...db, cards: referenceOnly });
  assert.ok(!single.optionalRecommendations.includes(item.id));
  const limited = assess({ requirement: { text: '单次冲击' } });
  assert.ok(!limited.optionalRecommendations.includes(item.id));
});

test('specific acceptance criteria survive long requirements and remain distinct from load classification', () => {
  const result = assess({
    requirement: { text: '装配边界'.repeat(80) + '温度监测与磨损寿命' },
    inputs: { scopeContact: confirmed('仅边缘接触') }
  }, { requiredChecks: ['scopeContact'] });
  assert.deepEqual(result.requirements.map(r => r.id), ['wear', 'thermal', 'contact']);
  assert.match(result.requirements[1].evidence, /温度监测/);
  const generic = assess({ requirement: { text: '反复启停' } },
    { selected: [{ ...approved('V7-J02-R3-01-008'), layer: '基础原则' }] });
  assert.equal(generic.complete, false);
});

test('输入表按列名提取字段、量纲与来源，局部编号只认同组明确卡号',()=>{
  const text=['| 输入 | 符号 | 单位 | 来源 |','|---|---|---|---|',
    '| 力矩 | T | N·mm | 002 卡输出 |','| 材料 | A | — | 表 5.3-007 |',
    '| 初值 | x | mm | 003 卡式(12.4) |','| 转速 | n | r/min | A03-001 |',
    '','其他正文 009 卡输出'].join('\n');
  const guide=cardInputGuide({id:'V7-A10-017'},text);
  assert.deepEqual(guide.references,['V7-A10-002','A03-001']);
  assert.match(guide.inputs,/力矩.*N·mm/);
  assert.match(guide.inputs,/转速.*r\/min/);
  assert.doesNotMatch(guide.inputs,/其他正文/);
  assert.match(cardInputGuide({id:'ABC-100'},'输入字段 | 来源/回执 | 单位、基准、范围/工况：\n工作压力、介质温度\n执行办法').inputs,/介质温度/);
  assert.match(cardInputGuide({id:'B-1',inputs:'载荷与转速'},'一般说明').inputs,/载荷与转速/);
  assert.equal(cardInputGuide({id:'B-1',inputs:'来源/回执 | 单位、基准、范围/工况'},''),undefined);
});

test('真人已确认全新接口时，分析文字中的安装孔位不产生沿用旧接口要求',()=>{
  const result=assess({inputs:{scopeInterface:confirmed('全新设计，接口可自定')},boundaries:['安装孔位和安装面可自定，无需沿用现有安装孔位']});
  assert.ok(!result.requirements.some(r=>r.id==='interface'));
  assert.ok(assess({inputs:{scopeInterface:confirmed('沿用现有安装孔位')}}).requirements.some(r=>r.id==='interface'));
});

test('输入输出从原卡表头下读取，保留特征和上游，不把列名当参数',()=>{
  const card={id:'V8-Y02-006',inputs:'来源/回执 | 单位、基准、范围/工况',outputs:'工作状态/公差 | SW 特征、I/O 或检验用途 | 接收方'};
  const guide=cardInputGuide(card,[
    '- **输入字段 | 来源/回执 | 单位、基准、范围/工况**',
    '  跨距｜004 卡输出｜mm','  载荷｜用户｜N',
    '- **操作顺序 | 模型与适用域 | 式、表、图或判断依据 | 输出与回算**',
    '- **输出字段 | 工作状态/公差 | SW 特征、I/O 或检验用途 | 接收方**',
    '  轴径和肩距｜装配态｜SW：台阶与轴肩｜装配岗','- **通过证据 | 失败/缺项 | 恢复点**'
  ].join('\n'));
  assert.deepEqual(guide.references,['V8-Y02-004']);
  assert.match(guide.inputs,/跨距 mm.*载荷 N/);
  assert.match(guide.outputs,/轴径和肩距.*台阶与轴肩/);
  assert.doesNotMatch(guide.outputs,/通过证据|接收方/);
  assert.equal(cardInputGuide(card,'无可核对的表格'),undefined);
});
test('专项检索有明确待核分支，未知设备不被当成覆盖完成',()=>{
  const result=assess({requirement:{text:'张紧单元与导带机构'}},{specialtySearchRequired:true});
  assert.ok(result.uncovered.some(s=>s.includes('张紧单元')));
  assert.ok(result.uncovered.some(s=>s.includes('导带机构')));
  assert.equal(result.complete,false);
  assert.ok(assess({requirement:{text:'新设备'}},{specialtySearchRequired:true}).uncovered.length);
});

test('同行标题、项目符号与输出表分开读取，判据不当作接口',()=>{
  const card={id:'ABC-001'};
  const one=cardInputGuide(card,[
    '- **输入字段 | 单位、基准 | 范围 | 来源**：轮距与行程，mm，测绘',
    '- **输出字段 | 工作状态/公差 | SW 特征、I/O 或检验用途 | 接收方**：安装接口与包络',
    '- **判据及原始依据 / 失败处理**：返回核查'
  ].join('\n'));
  assert.deepEqual(one,{inputs:'轮距与行程，mm，测绘',outputs:'安装接口与包络'});
  const rows=cardInputGuide(card,[
    '**输入字段 | 来源/回执 | 单位、基准、范围/工况**',
    '- 行程 | 002 卡输出 | mm','- 工作载荷 | 实测 | N',
    '**操作顺序 | 取数 | 回算**',
    '**输出字段 | 单位 | 接收方 | 用途**：',
    '| 字段 | 单位 | 接收方 | 用途 |','|---|---|---|---|','| 安装孔径 | mm | 结构 | 配钻 |',
    '- **判据及原始依据 / 失败处理**','回到输入核对'
  ].join('\n'));
  assert.deepEqual(rows.references,['ABC-002']);
  assert.match(rows.inputs,/行程 mm.*载荷 N/);
  assert.equal(rows.outputs,'安装孔径 配钻');
  assert.equal(cardInputGuide(card,'输出：字段 | 数值或状态 | 单位与基准 | 接收岗位 | SW 特征或检验用途：支承面尺寸').outputs,'支承面尺寸');
  assert.equal(cardInputGuide(card,'**输出：候选、数字、模型接口、试验要求或验收结论**\n待实测的中心距').outputs,'待实测的中心距');
  assert.equal(cardInputGuide(card,'**输入**：转速与力矩\n**通过证据 | 失败/缺项**\n校核合格').outputs,undefined);
});


test('同名不能证明需求已满足，原档有实际判据才关联。重新编排清理失效题并保留适用的已选卡',()=>{
  const opt={requirements:[
    {id:'duty',goal:'动载荷与工作循环',matchedIds:['V7-J02-R3-01-008']},
    {id:'toolInterface',goal:'工具接口与末端载荷',source:'inputs.scopePurpose',matchedIds:[]}
  ],selectedCards:[{id:'V7-J02-R3-01-008',coverage:['动载荷与工作循环']}],uncovered:['工具接口与末端载荷'],complete:false};
  const duty={id:'V7-J02-R3-01-008',expertCard:{sha256:'a'.repeat(64)}};
  const item={id:'toolInterface',role:'design',outputs:[{key:'force',unit:'N'}],checks:[{criterion:'杠杆弯矩与最大夹紧力分别验算'}]};
  assert.deepEqual(syncRequirementCoverage(opt,[item,duty]).requirements[1].matchedIds,[]);
  item.checks[0].criterion='依据 confirmedInputs.scopePurpose 核对工具质量与作用点的载荷上限';
  const bound=syncRequirementCoverage(opt,[item,duty]);
  assert.deepEqual(bound.requirements.map(r=>r.matchedIds),[[duty.id],[item.id]]);
  assert.deepEqual(bound.uncovered,[]);
  assert.equal(bound.complete,false);
  const removed=syncRequirementCoverage(bound,[duty]);
  assert.deepEqual(removed.requirements.map(r=>r.matchedIds),[[duty.id],[]]);
  assert.deepEqual(removed.uncovered,opt.uncovered);
  for(const reissue of [[item],[item,{id:duty.id,role:'design'}]]){
    const next=syncRequirementCoverage(bound,reissue);
    assert.deepEqual(next.requirements[0].matchedIds,[]);
    assert.deepEqual(next.uncovered,['动载荷与工作循环']);
  }
  assert.deepEqual(opt.requirements[1].matchedIds,[]);
});

test('异名题多对多映射可局部更新，验收项或直接取数缺失、错挂、冲突、旧题号都被拒绝',()=>{
  const opt={requirements:[{id:'hot',goal:'热态压力',source:'inputs.temperature'},{id:'life',goal:'高温寿命',source:'inputs.cycles'}]};
  const tank={id:'tankLimit',role:'design',problem:'计算容器壁压',method:'按热态许用曲线核验',inputs:[],
    outputs:[{key:'pressure',unit:'MPa'}],checks:[{id:'test',criterion:'按 cycles 热载历程验算疲劳寿命'}],
    dependencies:[{cardId:'inlet',field:'flow',unit:'L/s'}]};
  const inlet={...tank,id:'inlet',dependencies:[],outputs:[{key:'flow',unit:'L/s'}],checks:[{id:'flow',criterion:'峰值流量与泵曲线核对'}]};
  const model={checks:[{scopeKey:'temperature',basis:'tankLimit.pressure'}]};
  const matrix=[{id:'hot',matchedIds:['tankLimit','inlet']},{id:'life',matchedIds:['tankLimit']}];
  const params={problems:[tank,inlet],requirements:matrix};
  applyRequirementPatch(params,[],opt);
  const problems=params.problems.map(t=>problem(t));
  assert.deepEqual(problems[0].requirementIds,['hot','life']);
  assert.deepEqual(syncRequirementCoverage(opt,problems,model).requirements.map(r=>r.matchedIds),matrix.map(r=>r.matchedIds));
  assert.throws(()=>syncRequirementCoverage(opt,problems),/PROJECT_REQUIREMENT_INVALID/);
  assert.throws(()=>syncRequirementCoverage(opt,[{...problems[0],dependencies:[]},problems[1]],model),/PROJECT_REQUIREMENT_INVALID/);
  assert.throws(()=>syncRequirementCoverage(opt,[{...problems[0],requirementIds:['old']}],model),/PROJECT_REQUIREMENT_INVALID/);
  for(const requirements of [[{id:'hot',matchedIds:['removed']}],[{id:'gone',matchedIds:[]}],[matrix[0],matrix[0]],[]]){
    assert.throws(()=>applyRequirementPatch({problems,requirements},[],opt),/ROUTE_PATCH_INVALID/);
  }
  assert.throws(()=>applyRequirementPatch({problems,requirements:matrix},[{id:'tankLimit',requirementIds:['life']}],opt),/ROUTE_PATCH_INVALID/);
  assert.throws(()=>problem({...tank,requirementIds:'life'}),/PROJECT_PROBLEM_FIELDS/);
  const {parameters}=routePayload({draftId:'next',requirements:[{id:'hot',matchedIds:['tankLimit']}]});
  parameters.problems=problems;
  applyRequirementPatch(parameters,[],opt);
  assert.deepEqual(parameters.problems.map(p=>p.requirementIds),[['hot','life'],[]]);
  assert.deepEqual(problems[1].requirementIds,['hot']);
});

test('预检同时列出失效需求、错挂与伪供数，按实际字段核对直接使用方，不沿整条链放行',()=>{
  const opt={requirements:[
    {id:'hot',goal:'容器热态限值',source:'inputs.scopeHeat',suggestedChecks:['核对热态压差与壳体承压']},
    {id:'cycle',goal:'周期寿命',source:'inputs.scopeLife',matchedIds:['verified']}
  ]};
  const task=(id,key,criterion,dependencies=[])=>({id,outputs:[{key,unit:'MPa'}],checks:[{criterion}],dependencies,requirementIds:['hot']});
  const pump=task('inlet','pressure','需求 hot 核对热态压差与壳体承压，pressure 不超过允许上限');
  const line=task('pipe','drop','需求 hot 核对 drop 和热态压力裕度',[{cardId:'inlet',field:'pressure',unit:'MPa'}]);
  const wrong=task('gauge','scale','需求 hot 核对 scale 量程',[{cardId:'inlet',field:'unknown',unit:'MPa'}]);
  const further=task('outlet','loss','需求 hot 核对 loss',[{cardId:'pipe',field:'drop',unit:'MPa'}]);
  const model={checks:[pump,line,wrong,further].map(t=>({basis:t.id+'.'+t.outputs[0].key,criterion:'核对热态边界'}))};
  const legacy={...wrong,id:'verified',requirementIds:['cycle']};
  const evaluate=rows=>syncRequirementCoverage(opt,[...rows,legacy],model,{reviewedIds:['verified']});
  assert.deepEqual(evaluate([line,pump]).requirements.map(r=>r.matchedIds),[['inlet','pipe'],['verified']]);
  assert.throws(()=>evaluate([wrong,line,pump,further,{...wrong,id:'bad',requirementIds:['deleted']}]),e=>{
    assert.deepEqual(e.errors.map(x=>x.problemId).sort(),['bad','gauge','outlet']);
    assert.ok(e.errors.every(x=>x.fields.includes('requirementIds')&&x.missingPath.includes(x.problemId)));
    assert.match(e.errors.find(x=>x.problemId==='gauge').hint,/gauge\.scale.*scopeHeat/);
    return true;
  });
  for(const criterion of ['需求 hot','需求 hot，仅登记 pressure','核对热态压差与壳体承压 pressure']){
    assert.throws(()=>evaluate([{...pump,checks:[{criterion}]}]),/PROJECT_REQUIREMENT_INVALID/);
  }
  assert.throws(()=>evaluate([{...line,outputs:[{key:'different'}]},pump]),/PROJECT_REQUIREMENT_INVALID/);
  assert.throws(()=>evaluate([{...line,dependencies:[]},pump]),/PROJECT_REQUIREMENT_INVALID/);
  assert.throws(()=>evaluate([{...line,dependencies:[{...line.dependencies[0],unit:'mm'}]},pump]),/PROJECT_REQUIREMENT_INVALID/);
});
