import test from 'node:test';
import assert from 'node:assert/strict';
import {excludedEvidence,routeConsistencyGaps,projectionNotes} from '../lib/route-consistency.js';

const check=method=>routeConsistencyGaps([{id:'roller',method}]);

test('仅提示可直接复算的角度投影，保留舍入、复合式和无角度单位的原判据',()=>{
  const notes=projectionNotes([{id:'ramp',checks:[{id:'rise',criterion:
    '高度=3×40×sin(30°)≈59mm，分力=20·cos(60°)=11N；sin(45°)≈0.71，sin(30)=1，1+sin(30°)=1.5，sin(30°)=4/8'}]}]);
  assert.deepEqual(notes.map(n=>[n.id,n.check]),[['ramp','rise'],['ramp','rise']]);
  assert.match(notes[0].hint,/60mm/);
  assert.match(notes[1].hint,/10N/);
});

test('首轮同时核对减法方向和操作数系数，按输入、依赖的实际顺序提示',()=>{
  const fit={id:'fit',role:'math',rule:'difference',inputs:[{key:'width',unit:'mm'}],
    dependencies:[{cardId:'rail',field:'thickness',unit:'mm'}],outputs:[{key:'gap',unit:'mm'}]};
  const head={id:'head',role:'math',rule:'compare',outputs:[{key:'margin',unit:'m'}],
    dependencies:['demand','pump-A'].map(cardId=>({cardId,field:'lift',unit:'m'}))};
  const errors=routeConsistencyGaps([{...fit,method:'B−A：width − 2×thickness，算两侧导轨净间隙'},
    {...head,method:'margin = demand.lift － pump-A.lift'}]);
  assert.deepEqual(errors.map(e=>e.problemId),['fit','head']);
  assert.match(errors[0].hint,/A−B.*width.*rail\.thickness.*系数/);
  assert.match(errors[1].hint,/B−A.*pump-A\.lift.*demand\.lift/);
  for(const method of ['B−A','gap=rail.thickness-width','A−B：width-3*rail.thickness']){
    assert.equal(routeConsistencyGaps([{...fit,method}]).length,1,method);
  }
  for(const method of ['A−B：width − rail.thickness，旧式 width − 2×thickness 已撤回',
    '旧稿 B−A，改用 A−B','A−B 或 B−A 待核','间隙应大于 −2 mm','gap=width-thickness+offset']){
    assert.deepEqual(routeConsistencyGaps([{...fit,method}]),[],method);
  }
  assert.deepEqual(routeConsistencyGaps([
    {...head,method:'B−A：pump-A.lift - demand.lift'},
    {...head,id:'ambiguous',method:'lift − lift'},
    {...fit,id:'converted',inputs:[{key:'width',unit:'m'}],method:'1000*width - thickness'},
    {...fit,id:'custom',role:'design',method:'B−A：width − 2×thickness'}
  ]),[]);
});

test('降深按签发的检查号和字段分别定位，同题简写不扩散到其他题或比较数值',()=>{
  const cards=[
    {id:'fan-A',outputs:[{key:'power-in',unit:'W'},{key:'noise',unit:'dB'},{key:'note',unit:'text'}],
      checks:[{id:'c-run-1',comparison:{actual:'power-in'}},{id:'c-run-2'},{id:'c-run'}]},
    {id:'fan-B',outputs:[{key:'noise',unit:'dB'},{key:'efficiency',unit:'1'}],checks:[{id:'c-run-2'}]}
  ];
  const prior={excludedOutputs:['pump.rate'],excludedChecks:['pump.test']};
  const s={cards,baseline:{depthDecision:prior}};
  const gaps=['【验收缺证】fan-A.c-run-1/c-run-2、fan-B.noise：工况仍缺实测数据，fan-A.power-in 为输入',
    '【验收缺证】fan-A.note／efficiency、fan-A.c-run-10：不得猜测其他题字段',
    '【验收缺证】noise、c-run-2、missing.power-in：引用不完整或歧义',
    '【验收缺证】fan-A.c-run-1：同一检查重复出现'];
  assert.deepEqual(excludedEvidence(s,gaps),{excludedOutputs:['pump.rate','fan-B.noise'],
    excludedChecks:['pump.test','fan-A.c-run-1','fan-A.c-run-2']});
  assert.deepEqual(excludedEvidence({cards},['【验收缺证】fan-A.power-in／noise、fan-B.c-run-2：缺乏报告']),
    {excludedOutputs:['fan-A.power-in','fan-A.noise'],excludedChecks:['fan-B.c-run-2']});
  assert.deepEqual(prior,{excludedOutputs:['pump.rate'],excludedChecks:['pump.test']});
});

test('同题同名的输出和检查须明确区分，旧档只接收有唯一来源的待核数值',()=>{
  const s={cards:[
    {id:'pump',outputs:[{key:'flow',unit:'L/s'},{key:'head',unit:'m'},{key:'life',unit:'h'}],checks:[{id:'flow'}]},
    {id:'tank',outputs:[{key:'head',unit:'m'},{key:'volume',unit:'L'}]}
  ]};
  assert.deepEqual(excludedEvidence(s,['【验收缺证】pump.flow：缺报告','head、life 仍为待核冻结值，volume 是设计值']),
    {excludedOutputs:['pump.life'],excludedChecks:[]});
  assert.deepEqual(excludedEvidence(s,['【验收缺证】pump.checks.flow、pump.outputs.head：缺报告']),
    {excludedOutputs:['pump.head'],excludedChecks:['pump.flow']});
});

test('仅阻止用已排除的检查继续放行，保留待核说明、其他题及独立设计计算',()=>{
  const scope={excludedChecks:['drive.t-test']};
  const row={id:'drive',outputs:[{key:'torque',unit:'N·m'}]};
  const testCheck=(criterion,extra={},decision=scope)=>routeConsistencyGaps([
    {...row,checks:[{id:'t-test',criterion,...extra},{id:'geometry',criterion:'独立校核通过'}]},
    {id:'other',checks:[{id:'t-test',criterion:'验收通过'}]}],undefined,decision);
  for(const text of ['温升验收通过','样本待核但指标已达标','温升应≤40℃','判据待核，允许放行',
    '已通过验收','按估值作为验收依据','符合验收要求','温升验收值为40℃','设计验收必须≤40℃，报告待核，不作放行',
    '不列数值验收判据或放行结论但已放行','不出具放行结论，实测合格','不列试验数据，允许放行',
    '温升不得超过40℃才可放行','温升不小于40℃的判据仅作待核说明，不列放行结论']){
    const [error]=testCheck(text);
    assert.ok(error,text);
    assert.equal(error.problemId,'drive');
    assert.deepEqual(error.fields,['checks']);
    assert.match(error.hint,/drive\.t-test/);
  }
  assert.equal(testCheck('实测待核',{comparison:{actual:'torque',operator:'>=',limit:8}}).length,1);
  for(const text of ['温升待实测，暂不作性能放行','报告待查，不代表达标','安装位置另按图纸复核',
    '预估 20N≥10N 初值成立，强度待核，不作验收','温升限值待按报告核定，未签发验收结论',
    '待核，暂不作为验收放行依据','放行依据待补，是否达标须复核','不得以冻结值作为直接达标与放行依据',
    '本项仅作待核登记，不列数值验收判据或放行结论。','泵站振动待核，未出具放行结论',
    '制冷机温升报告待核，不列出定量验收标准及放行依据','设计冷却流量20L≥10L；温升未测，不作性能放行'])
    assert.deepEqual(testCheck(text),[]);
  assert.equal(testCheck('温升验收通过',{},{scope:['【验收缺证】drive.t-test：待实测'],excludedOutputs:[]}).length,1);
  assert.equal(testCheck('仅作记录，旧值待核；初值 10N≥20N').length,1);
});

test('按确认的范围排除未验证指标，不能换成文本后继续作验收，其他来源的同名量不受影响',()=>{
  const scope={excludedOutputs:['fan.noise']};
  const rows=['fan','compressor'].map(id=>({id,outputs:[{key:'noise',unit:'dB'}]}));
  const model={checks:[{basis:'fan.noise',criterion:'工作噪声'}]};
  assert.deepEqual(routeConsistencyGaps(rows,model,scope).map(e=>e.fields[0]),['outputs','modelChecks']);
  rows[0].outputs[0].unit='text';
  assert.equal(routeConsistencyGaps(rows,model,scope).length,1);
  assert.deepEqual(routeConsistencyGaps(rows,{checks:[{basis:'compressor.noise'}]},scope),[]);
});

test('预检按同一对象核对分布圆，分别列出各孔组，不借无关零件的外径',()=>{
  const source={id:'pump',outputs:[{key:'inletDiameterMM',unit:'mm'},{key:'outletSpec',unit:'mm'}],inputs:[
    {key:'inletDiaInitMM',unit:'mm',value:100,question:'入口法兰连接外径初选'},
    {key:'outletDiaInitMM',unit:'mm',value:80,question:'出口法兰外径初选'}
  ]};
  const row={id:'fastener',method:'入口法兰沿直径 100 mm 分布圆均布 8 个螺栓；出口法兰固定沿直径 90 mm 分布圆均布 4 个螺栓。',
    dependencies:source.outputs.map(f=>({cardId:'pump',field:f.key,unit:f.unit}))};
  const errors=routeConsistencyGaps([row,source]);
  assert.equal(errors.length,2);
  assert.ok(errors.every(e=>e.problemId==='fastener'&&e.fields.includes('method')&&e.hint.includes('外径')));
  assert.equal(routeConsistencyGaps([source,{...row,dependencies:row.dependencies.slice(0,1)}]).length,1);
  assert.deepEqual(routeConsistencyGaps([source,{...row,method:'出口法兰沿直径 70 mm 分布圆均布；其他法兰沿直径 100 mm 分布圆均布'}]),[]);
  assert.equal(routeConsistencyGaps([source,{...row,method:'入口法兰 8 孔分布圆 φ100 mm'}]).length,1);
});

test('滚筒圆环面积与横向惯量分别复核，识别直径和半径公式',()=>{
  const tube='均质空心圆筒外径 D、内径 d，横向绕质心惯量 ';
  const bad=check(tube+'I=m[3(D²+d²)+L²]/12；A=π/4(40²−20²)=1000 mm²。');
  assert.equal(bad.length,2);
  assert.match(bad.map(e=>e.hint).join(' '),/942\.48/);
  assert.deepEqual(check(tube+'I=m[3(D²+d²)+4L²]/48；A=π/4(40^2-20^2)=942.48 mm²。'),[]);
  assert.deepEqual(check('空心圆筒半径 R、r，横向绕质心惯量 I=m[3(R²+r²)+L²]/12'),[]);
  assert.deepEqual(check('旧式错误 A=π/4(40²−20²)=1000 mm²。不得采用。'),[]);
  const tubeRow={id:'pipe',method:'管长 L2=1000 mm；A2=π/4(40²−20²)=942.48 mm²→管质量 8.00 kg',
    inputs:[{key:'rho',unit:'kg/m³',value:7800}]};
  assert.match(routeConsistencyGaps([tubeRow])[0].hint,/7\.35 kg/);
  assert.deepEqual(routeConsistencyGaps([{...tubeRow,method:tubeRow.method.replace('8.00','7.35')}]),[]);
  assert.deepEqual(routeConsistencyGaps([{...tubeRow,method:tubeRow.method.replace('L2','L3')}]),[]);
});

test('比较同单位显式数值，避免误取算式末项、不等式例外或未换算量',()=>{
  const gaps=routeConsistencyGaps([{id:'pitch',checks:[{criterion:'最大间距 l≈167~200 mm<10d=160 mm'}]}]);
  assert.equal(gaps.length,1);
  assert.deepEqual(gaps[0].fields,['checks']);
  assert.equal(check('行程 6 mm ≥ 8 mm').length,1);
  assert.deepEqual(check('最大间距 133.3 mm < 10d=160 mm。行程 20 mm < 5 cm。余量 100 - 80 mm < 30 mm。'),[]);
  assert.deepEqual(check('未满足 l < 10d；原稿 167 mm<160 mm 错误。'),[]);
});
