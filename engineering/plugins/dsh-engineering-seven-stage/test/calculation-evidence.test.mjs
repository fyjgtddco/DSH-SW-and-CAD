import test from 'node:test';
import assert from 'node:assert/strict';
import {assessmentIssues,checkRecalculations,contextRepairTargets,contextReview,dependencyEvidence,numericEvidence} from '../lib/calculation-evidence.js';
import {problem} from '../lib/project-plan.js';

const measure=(value,unit='MPa')=>({value,unit});
const draft=parameters=>({parameters,checks:[{id:'limit',evidence:'工况核验',passed:true}]});
const check=(criterion,comparison)=>({id:'limit',criterion,...(comparison?{comparison}:{})});
const card={id:'tank',role:'design',method:'pressure=force/area',problem:'容器压力核对',inputs:[],
  dependencies:[{cardId:'rating',field:'allowed',unit:'kPa'}],
  outputs:[{key:'pressure',unit:'MPa'}],checks:[check('pressure ≤ rating.allowed')]};
const pressure=draft({pressure:measure(1.2)});

test('逐字段排除减数、借用单位、互换值、否定标题及无量纲误匹配，支持数学负号与公式',()=>{
  const data={left:measure(-7,'N·m'),right:measure(7,'N·m'),ratio:measure(0.98,'1')};
  const verify=log=>numericEvidence(log,Object.entries(data).map(([key,r])=>({key,unit:r.unit})),data,'motor').map(x=>x.field);
  assert.deepEqual(verify('left=3−10=−7 N*m；right=7 N·m；ratio=0.98'),[]);
  assert.deepEqual(verify('left=9-7=2 N·m；right=7 N·mm；ratio=0.47'),Object.keys(data));
  assert.deepEqual(verify('left=7 N·m；right=−7 N·m；ratio=0.98 1'),['left','right']);
  assert.deepEqual(verify('关于 −7 N·m 的来源核查。应取 2 N·m。right=7 N·m；ratio=0.98'),['left']);
  assert.deepEqual(verify('other.left=−7 N·m；right=7 N·m；ratio=0.98'),['left']);
});

test('数字相邻的成对括号仅标注单位，允许等价写法且保留原始声明',()=>{
  for(const [unit,notation] of [['(°)','°'],['（°）','deg'],['deg','°'],['[MPa]','MPa'],
    ['N·m','N*m'],['kg/m³','kg/m^3'],['mm²','mm^2'],['（μm）','μm'],['℃','℃'],['%','%']]){
    const outputs=[{key:'reading',unit}], values={reading:measure(7,unit)};
    for(const token of [notation,'('+notation+')',' （ '+notation+' ）','['+notation+']',' ［'+notation+'］','【'+notation+'】']){
      const log='f.reading=2+5=7'+token+'（初选）。sensor.reading=7 '+notation+'。下限 −7，上限 +7。';
      assert.deepEqual(numericEvidence(log,outputs,values,'sensor'),[],log);
    }
    assert.equal(outputs[0].unit,unit);
    assert.equal(values.reading.unit,unit);
  }
});

test('严格区分缺项、无单位、异单位、错误符号和同键冲突，拒绝非最终表达式与其他来源',()=>{
  const verify=log=>numericEvidence(log,[{key:'tilt',unit:'(°)'}],{tilt:measure(7,'(°)')},'sensor');
  for(const [text,reason] of [['other.tilt=7(°)','missing'],['tilt=7\n单位均为(°)','unit_missing'],
    ['tilt=7 (rad)','unit_mismatch'],['tilt=7（°C）','unit_mismatch'],['tilt=−7 (°)','value_mismatch'],
    ['tilt=7°；f.tilt=8(°)','contradiction'],['tilt=7°；sensor.tilt=7 [rad]','contradiction']]){
    const [e]=verify(text);
    assert.equal(e.reason,reason,text);
    assert.equal(e.unit,'(°)');
    assert.equal(e.named,!text.startsWith('other.'));
  }
  assert.deepEqual(verify('tilt=7°；f.tilt=8(°)')[0].actual,[[7,'°'],[8,'°']]);
  for(const text of ['7 (°)/s','7（°） + 2','7 (°) − 2','7【°】×2','7[°] / 3','7(°）','7 (参考值)','7（即 7°）','7（°）^2']){
    assert.equal(verify('f.tilt='+text).length,1,text);
  }
  assert.deepEqual(verify('f.tilt=3 (°) + 4 (°)=7 (°)'),[]);
  assert.deepEqual(verify('f.tilt=14(°)/2=7 (°)'),[]);
  assert.deepEqual(verify('tilt=7°；f.tilt=7（deg）；sensor.tilt=7(°)'),[]);
});

test('人数须显式给出单位，长度因子支持简写幂但不能换量纲、倍率或变量名',()=>{
  const verify=(unit,token)=>numericEvidence('crew=1'+token,[{key:'crew',unit}],{crew:measure(1,unit)},'lift');
  for(const [unit,token] of [['人','人'],['人',' 人'],['m2','m²'],['mm³',' mm3'],['kg/m²',' kg/m2'],['m3/h',' m^3/h']])
    assert.deepEqual(verify(unit,token),[],token);
  for(const [unit,token] of [['人',''],['人','个'],['m2','mm²'],['m2','m³'],['kg/m2','kg/mm²'],['rpm2','rpm²']])
    assert.equal(verify(unit,token).length,1,token);
});

test('操作数不算赋值，式内注释不断开算式，分句后的其他尺寸不能充当结果',()=>{
  const verify=(text,unit='kg',n=2)=>numericEvidence(text,[{key:'x',unit}],{x:measure(n,unit)},'lift');
  for(const operand of ['x','f.x','lift.x']) {
    assert.deepEqual(verify('x=2 kg；total=a + '+operand+' = 8 kg'),[]);
    assert.equal(verify('total=a + '+operand+' = 2 kg')[0]?.reason,'missing');
  }
  assert.deepEqual(verify('x=100 Wh×0.8（效率）×0.5（可用系数）=40 Wh','Wh',40),[]);
  assert.deepEqual(verify('x=max(5, 8)×0.25=2 kg'),[]);
  assert.deepEqual(verify('x=0.8（折减）× 0.5=0.4','1',0.4),[]);
  assert.equal(verify('x=0.8（折减）× 0.5','1',0.8).length,1);
  assert.equal(verify('x=（未知）+2 kg').length,1);
  assert.equal(verify('x=(b^4−(b−2t)^4)/(6b)，其中 b=100 mm，t=6 mm，内宽 b−2t=88 mm','mm',88)[0]?.reason,'missing');
  assert.equal(verify('x=a/b；other.x=2 kg')[0]?.reason,'missing');
});

test('相同数值不能跨字段或从其他对象借用，已命名字段仍需分别给出单位',()=>{
  const outputs=['a','b'].map(key=>({key,unit:'mm'})), values={a:measure(6,'mm'),b:measure(6,'mm')};
  const verify=text=>numericEvidence(text,outputs,values,'plate').map(e=>[e.field,e.reason]);
  assert.deepEqual(verify('f.a=6（mm），plate.b=6 (mm)'),[]);
  assert.deepEqual(verify('f.a=6（mm），other.b=6 (mm)，a=6 mm'),[['b','missing']]);
  assert.deepEqual(verify('f.a=6，b=6（mm）'),[['a','unit_missing']]);
  assert.deepEqual(verify('other.a≈6（mm），other.b≈6（mm）'),[['a','missing'],['b','missing']]);
});

test('带括号的固定限值仍按原始量纲换算，独立检查不能用同键正确值掩盖冲突',()=>{
  const plan={...card,dependencies:[],outputs:[{key:'pressure',unit:'(MPa)'}]};
  const data=draft({pressure:measure(1.2,'(MPa)')});
  plan.checks=[check('pressure ≤ 1100（kPa）')];
  assert.equal(assessmentIssues({},plan,data)[0]?.status,'failed');
  plan.checks=[check('pressure ≤ 1300 (kPa)')];
  assert.deepEqual(assessmentIssues({},plan,data),[]);
  data.checks[0].evidence='pressure=1.2 MPa；tank.pressure=1.2 (kPa)';
  assert.equal(assessmentIssues({},plan,data)[0]?.status,'unverified');
});

test('压力限值按原单位、来源和工况核对，待证或错用其他容器不能签发',()=>{
  const ref={actual:'pressure',operator:'<=',limit:'rating.allowed',part:'vessel',condition:'热态',direction:'向外'};
  const plan=problem({...card,checks:[check('工作压力不超过额定值',ref)]});
  const rating={parameters:{allowed:measure(1300,'kPa')},boundParameters:{allowed:{part:'vessel',condition:'热态',direction:'向外'}}};
  const s={results:{rating}}, run=()=>assessmentIssues(s,plan,pressure);
  assert.deepEqual(run(),[]);
  rating.parameters.runNote=measure('热态向外，allowed 对应壳体内压','text');
  assert.match(dependencyEvidence(rating,'allowed').annotation.excerpt,/热态向外/);
  delete rating.boundParameters;
  assert.equal(run()[0].status,'unverified');
  s.cards=[{id:'rating',checks:[check('额定条件',{...ref,actual:'allowed',limit:1500})]}];
  assert.deepEqual(run(),[]);
  rating.boundParameters={allowed:{part:'vessel',condition:'热态',direction:'向外'}};
  rating.parameters.allowed.value=1100;
  assert.equal(run()[0].status,'failed');
  rating.parameters.allowed.value=1300;
  for(const key of ['part','condition','direction']){
    rating.boundParameters.allowed[key]='不相符';
    assert.equal(run()[0].status,'unverified');
    delete rating.boundParameters.allowed[key];
    assert.equal(run()[0].status,'unverified');
    rating.boundParameters.allowed[key]=ref[key];
  }
  rating.parameters.ratingSourceBasis=measure('仅为设计占位，待实测','text');
  assert.equal(dependencyEvidence(rating,'allowed').status,'unverified');
  assert.equal(run()[0].status,'unverified');
  assert.throws(()=>problem({...card,checks:[check('同源',{...ref,limit:'pressure'})]}),/PROJECT_CHECK_INVALID/);
  assert.throws(()=>problem({...card,checks:[check('伪造',{...ref,limit:'other.invalid'})]}),/PROJECT_CHECK_INVALID/);
  for(const criterion of ['pressure ≤ 1100 kPa','pressure 不超过 rating 的上限']){
    const testCard={...card,checks:[check(criterion)]};
    assert.ok(assessmentIssues(s,testCard,pressure).length);
  }
});

test('普通供数题通过已审输出声明工况，缺证只退真实供数方，不能采信消费题或未审核的上下文',()=>{
  const context={part:'shell',condition:'高温',datum:'内表面',direction:'向外'};
  const provider={...card,id:'rating',role:'math',rule:'sum',outputs:[{key:'allowed',unit:'kPa'}],
    dependencies:['a','b'].map(cardId=>({cardId,field:'value',unit:'kPa'})),checks:[check('独立压力分量求和')]};
  const consumer=problem({...card,checks:[check('额定压力',{actual:'pressure',operator:'<=',limit:'rating.allowed',...context})]});
  const r={parameters:{allowed:{...measure(1300,'kPa'),context}}};
  const s={cards:[provider,consumer],results:{rating:r}};
  const run=()=>assessmentIssues(s,consumer,pressure);
  const request={target:'tank',assessment:run()};
  assert.match(request.assessment[0].reason,/rating.allowed.*direction.*null/u);
  assert.equal(contextReview(s.cards).contextGaps[0].field,'rating.allowed');
  assert.deepEqual(contextRepairTargets(s,[request]),['tank','rating']);
  assert.deepEqual(contextRepairTargets(s,[{target:'tank',reason:'撤回 rating'}]),['tank']);
  for(const invalid of [{}, {...context,part:'待定'}, {...context,role:'review'}]){
    provider.outputs[0].context=invalid;
    assert.throws(()=>problem(provider),/PROJECT_FIELD_INVALID/);
  }
  provider.outputs[0].context=context;
  s.cards[0]=problem(provider);
  assert.deepEqual(contextReview(s.cards),{});
  assert.equal(dependencyEvidence(r,'allowed',s.cards[0]).datum,context.datum);
  assert.deepEqual(run(),[]);
  for(const k of Object.keys(context)){
    s.cards[0].outputs[0].context[k]='其他';
    assert.equal(run()[0].status,'unverified');
    s.cards[0].outputs[0].context[k]=context[k];
  }
  r.parameters.allowed.value=1000;
  assert.equal(run()[0].status,'failed');
  assert.deepEqual(contextRepairTargets(s,[request]),['tank']);
});

test('负差值只按原判据判定，不把完成核验视为通过，额外初值和改说明不解除失败',()=>{
  const data=draft({gap:measure(-2,'kg/h')});
  const row={...card,id:'conveyor',method:'gap=nominal-load',inputs:[{key:'load',...measure(12,'kg/h')}],
    dependencies:[],outputs:[{key:'gap',unit:'kg/h'}],checks:[check('只求差值')]};
  assert.deepEqual(assessmentIssues({},row,data),[]);
  row.checks=[check('gap ≥ 0')];
  const issues=assessmentIssues({},row,data);
  assert.equal(issues[0].status,'failed');
  const s={active:{worker:'reviewer'},priorAssessment:{conveyor:issues},cards:[row],
    route:{worker:'planner',parameters:{reviewScope:{sourceIssues:issues}},receipt:{result:{sha256:'route'}}}};
  data.parameters.gap.value=1;
  row.inputs.push({key:'other',...measure(5,'mm')});
  data.checks[0].evidence='已完成对照';
  assert.match(assessmentIssues(s,row,data)[0].reason,/输入未变/);
  const entry={target:row.id,checkId:'limit',fingerprint:issues[0].fingerprint,formula:'gap=nominal-load',evidence:'load 的峰值应取两通道之和'};
  assert.throws(()=>checkRecalculations(s,[entry]),/DESIGN_RECALCULATION_INVALID/);
  row.method=entry.formula='gap=2*nominal-load';
  s.active.worker='planner';
  assert.throws(()=>checkRecalculations(s,[entry]),/DESIGN_RECALCULATION_INVALID/);
  s.active.worker='reviewer';
  assert.throws(()=>checkRecalculations(s,[{...entry,fingerprint:'stale'}]),/DESIGN_RECALCULATION_INVALID/);
  const recalculations=checkRecalculations(s,[entry]);
  s.designAudit={parameters:{verdict:'pass',route:'route',recalculations}};
  assert.deepEqual(assessmentIssues(s,row,data),[]);
  data.parameters.gap.value=-1;
  assert.equal(assessmentIssues(s,row,data)[0].status,'failed');
  delete s.designAudit;
  row.inputs[0].value=10;
  data.parameters.gap.value=1;
  assert.deepEqual(assessmentIssues(s,row,data),[]);
  s.mathResults={conveyor:{checks:[{id:'limit',passed:false,evidence:'实际超限'}]}};
  assert.equal(assessmentIssues(s,row,data)[0].status,'failed');
});

test('换用重新签发的能力来源后可重算差值，未签、未审或仍低于硬限均不得解锁',()=>{
  const row={id:'margin',role:'math',rule:'difference',method:'A−B',
    dependencies:[{cardId:'supply',field:'rate'},{cardId:'load',field:'rate'}],outputs:[{key:'gap',unit:'kg/h'}],
    checks:[check('能力裕量不得为负',{actual:'gap',operator:'>=',limit:0})]};
  const source=(id,key,value)=>({identity:{cardId:id,taskId:'plant',baselineVersion:'2'},
    parameters:{[key]:measure(value,'kg/h')},receipt:{result:{sha256:'signed'}}});
  const s={results:{supply:source('supply','rate',5),load:source('load','rate',8)},taskId:'plant'};
  const data=draft({gap:measure(-3,'kg/h')});
  const failure=assessmentIssues(s,row,data);
  assert.equal(failure[0].status,'failed');
  s.priorAssessment={margin:failure};
  s.route={worker:'planner',receipt:{result:{sha256:'route'}},parameters:{reviewScope:{sourceIssues:failure}}};
  row.dependencies[0].field='combined';
  data.parameters.gap.value=2;
  assert.ok(assessmentIssues(s,row,data).length);
  s.results.supply=source('supply','combined',10);
  assert.ok(assessmentIssues(s,row,data).length);
  s.designAudit={worker:'auditor',parameters:{verdict:'pass',route:'route'}};
  assert.deepEqual(assessmentIssues(s,row,data),[]);
  data.parameters.gap.value=-3;
  assert.equal(assessmentIssues(s,row,data)[0].status,'failed');
});

test('输送能力取需求与可行能力的较大值、用同一载荷标定允许值均不构成独立证据',()=>{
  const card={id:'conveyor',dependencies:[{cardId:'spec',field:'requiredRate'}],checks:[check('能力覆盖需求')]};
  const rate=measure(20,'kg/h');
  const s={results:{spec:{parameters:{requiredRate:rate}}}};
  const data=draft({target:card.id,values:{capacity:rate},derivation:'capacity=max(requiredRate,calculated)=20 kg/h'});
  const prior=assessmentIssues(s,card,data);
  assert.equal(prior[0].status,'unverified');
  data.parameters.derivation='capacity=20 kg/h';
  assert.match(assessmentIssues({...s,priorAssessment:{conveyor:prior}},card,data)[0].reason,/输入未变/);
  assert.deepEqual(assessmentIssues(s,card,data),[]);
  card.checks=[check('允许值同源按 spec.requiredRate 标定')];
  data.checks[0].evidence='spec.requiredRate 作为上限';
  card.inputs=[{key:'initialLimit',question:'允许值初选',...rate}];
  assert.equal(assessmentIssues(s,card,data)[0].status,'unverified');
  data.checks[0].evidence='满足要求';
  assert.equal(assessmentIssues(s,card,data)[0].status,'unverified');
});

test('多行列矩阵不能用单个标量签发，拆为带下标的分量后正常核验',()=>{
  const plan={id:'thermal',method:'传热系数矩阵为 2×2，按行列列出分量',checks:[]};
  const single=draft({transferMatrix:measure(-1,'W/K')});
  assert.equal(assessmentIssues({},plan,single)[0].status,'unverified');
  const split=draft({k11:measure(3,'W/K'),k12:measure(-1,'W/K'),k21:measure(-1,'W/K'),k22:measure(3,'W/K')});
  assert.deepEqual(assessmentIssues({},plan,split),[]);
});

test('证据复核按归档字段、单位及明确的二元代入等式执行',()=>{
  const s={results:{rating:{parameters:{allowed:measure(1300,'kPa')}}}};
  const data=structuredClone(pressure);
  for(const claim of ['pressure=1.2 kPa','rating.allowed=1200 kPa','代入：800×1.5=1180 kPa']){
    data.checks[0].evidence=claim;
    assert.equal(assessmentIssues(s,card,data)[0].status,'unverified',claim);
  }
  data.checks[0].evidence='pressure=1.2 MPa，rating.allowed=1300 kPa';
  assert.deepEqual(assessmentIssues(s,card,data),[]);
});

test('二元代入按百分数和书写精度复算，不把长算式的一部分当成完整等式',()=>{
  const plan={...card,dependencies:[],checks:[check('独立核对')]};
  for(const line of ['覆盖，6/6=100%；8/8=100%。','1÷8=12.5（%）','1/30=33.3‰',
    'P=1.152×1.5=1.73 kW','m=1.73/334=0.00518 kg/s','P=−1.152*1.5=−1.73 (kW)',
    'P=1+2+3=6 kW','2+3=1+4','5−1=8/2']){
    const data=draft(pressure.parameters);
    data.calculations=line;
    data.checks[0].evidence=line;
    assert.deepEqual(assessmentIssues({},plan,data),[],line);
  }
  for(const line of ['6/6=1%','1÷8=12.4%','1/30=33.4‰','1/0=100%','1.152×1.5=1.72 kW',
    '1.152×1.5=1.730 kW','1.152×1.5=2 kW','2−4=2','2+3=5；5/2=4']){
    const data=draft(pressure.parameters);
    data.calculations=line;
    data.checks[0].evidence=line;
    const issues=assessmentIssues({},plan,data);
    assert.deepEqual(issues.map(i=>[i.checkId,i.arithmeticCorrection]),[['calculations',true],['limit',true]],line);
  }
  const data=draft({target:card.id,values:pressure.parameters,derivation:'800×1.5=1180 kPa'});
  assert.equal(assessmentIssues({},plan,data)[0].arithmeticCorrection,true);
  data.parameters.derivation='1.152×1.5=1.73 kW';
  plan.checks=[check('pressure ≤ 1.1999 MPa')];
  const [issue]=assessmentIssues({},plan,data);
  assert.equal(issue.status,'failed');
  assert.equal(issue.arithmeticCorrection,undefined);
});
