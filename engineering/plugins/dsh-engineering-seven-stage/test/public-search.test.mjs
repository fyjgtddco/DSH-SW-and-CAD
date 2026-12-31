import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCardPackageDir } from '../lib/card-library/card-package.js';
import { decide,scopeDetails } from '../lib/card-library/catalog.js';
import { modelSearchTerms,refineScope } from '../lib/card-library/fields.js';
import { publicTerms } from '../lib/card-library/standards.js';

// 没安装卡库时仍能测提问条件。有卡库时走真实的分批、回执复用及关键词分组。
function prompts(text,inputs={}){
  if(resolveCardPackageDir())return interview(text,inputs);
  const questions=[];
  refineScope(text,inputs,(key,question,options)=>{
    if(!inputs[key]?.source?.messageId&&!questions.some(q=>q.key===key))questions.push({key,question,options});
  });
  return questions;
}
test('人货运输先明确组合和载重口径，已答或单一任务不重复问',()=>{
  const ask=(text,inputs)=>prompts(text,inputs).map(q=>q.key).filter(k=>['scopeDuty','scopeLoad'].includes(k));
  const task='设计救援船，可载人和运送物资，载重 300 公斤';
  assert.deepEqual(ask(task),['scopeDuty','scopeLoad']);
  assert.deepEqual(ask('设计缆车，客货分开运送，总载重600kg'),[]);
  assert.deepEqual(ask('设计运货小车，禁止载人，载重80kg'),[]);
  assert.deepEqual(ask(task,{scopeDuty:{value:'分次运送',unit:'text',source:{messageId:'q'}}}),['scopeLoad']);
});

function interview(text,inputs={}) {
  const baseline={requirement:{text},inputs:{...inputs},expandCards:true,modelScope:true};
  const asked=[];
  for(let batch=0;batch<6;batch++){
    const {questions}=scopeDetails(baseline);
    if(!questions.length)return asked;
    assert.ok(questions.length<=3);
    for(const q of questions){
      assert.ok(!asked.some(prev=>prev.key===q.key),q.key);
      asked.push(q);
      baseline.inputs[q.key]={unit:'text',value:q.options[0],source:{messageId:'answer-'+q.key}};
    }
  }
  assert.fail('访谈未收敛');
}

const outdoorKeys=(...args)=>prompts(...args).map(q=>q.key).filter(k=>['scopeWeather','scopeIcing','scopeRange','scopeReserve'].includes(k));
test('1.1 运输任务先问未定的降水、结冰、里程和余量口径，跨批保留已答项',{skip:!resolveCardPackageDir()},()=>{
  const text='帮我建造一个专门用来在灾区救援的无人机\n可以在下雨天，下雪天使用\n可以搭载物质运送，和可以载人大概在200kg的范围之内飞行超过5km\n电池要大容量';
  const questions=interview(text);
  assert.deepEqual(questions.map(q=>q.key),['scopeDuty','scopeLoad','scopeWeather','scopeIcing','scopeRange','scopeReserve']);
  for(const q of questions.slice(2)){
    assert.ok(q.options.length>=2&&q.options.length<=4);
    assert.doesNotMatch(q.question+q.options.join(''),/\d|%/);
  }
  assert.deepEqual(interview('独立设计救援船，雨雪天作业，航程十海里').map(q=>q.key),['scopeWeather','scopeIcing','scopeRange','scopeReserve']);
});

test('1.1 按任务区分雨雪、续航时长和行驶里程',()=>{
  assert.deepEqual(outdoorKeys('全新设计户外巡检机器人，降雨降雪可用，续航4小时'),['scopeWeather','scopeIcing','scopeReserve']);
  assert.deepEqual(outdoorKeys('独立设计野外监测站，雨雪天工作'),['scopeWeather','scopeIcing']);
  assert.deepEqual(outdoorKeys('小车能在雨中行驶，续航20公里，已含安全余量'),['scopeWeather','scopeRange']);
  assert.deepEqual(outdoorKeys('小车续航20公里，单程，载重余量20kg'),['scopeReserve']);
  assert.deepEqual(outdoorKeys('无人艇，航程20海里，禁止在雨雪天使用'),['scopeRange','scopeReserve']);
});

test('1.1 已有工况或旧键回执只补缺口，排除工况和非行驶距离不触发',()=>{
  const task='独立设计野外小车，雨雪天可用，续航里程20公里';
  assert.deepEqual(outdoorKeys(task+'，按中雨、中雪、低温无结冰、往返总里程，预留电量'),[]);
  const old=value=>({unit:'text',value,source:{messageId:'old'}});
  assert.deepEqual(outdoorKeys(task,{scopeSite:old('大雨、大雪，覆盖结冰'),scopeMotion:old('单程，余量另计')}),[]);
  assert.deepEqual(outdoorKeys(task,{scopeSite:old('单个生产工位'),scopeRange:old('单程')}),['scopeWeather','scopeIcing','scopeReserve']);
  assert.deepEqual(outdoorKeys(task,{scopeSite:{unit:'text',value:'中雨、中雪、允许结冰，单程且预留电量'}}),['scopeWeather','scopeIcing','scopeRange','scopeReserve']);
  const partial=prompts(task+'，只需小雨，环境温度−8℃至8℃，已含返程和电量余量');
  assert.deepEqual(partial.map(q=>q.key),['scopeWeather','scopeIcing']);
  assert.doesNotMatch(partial[0].question,/雨/);
  assert.doesNotMatch(partial[1].question,/低温/);
  for(const text of ['独立设计雨雪天停用的巡检车，通信范围10km','全新设计无人艇，不要求雨雪作业，无续航限制',
    '全新设计飞行器，不要求下雨和下雪时使用','独立设计室内跑步机，模拟雨雪场景',
    '独立设计露营冰箱，防雨，连续使用6小时','全新设计雨天可用的野外净水机，每天处理2吨','车辆在干燥环境行驶20km/h',
    '独立设计输送机，输送距离3公里，雨雪禁止运行','仅校核雨雪天行驶10km的巡检车'])
    assert.deepEqual(outdoorKeys(text),[],text);
});

test('自动建议只用公开对象和明确的工况，保留不同领域的名称', () => {
  const suggest = text => modelSearchTerms(text, [], []);
  assert.deepEqual(suggest('无人机下雨天和下雪天飞行，载人，电池要大容量'), ['无人机','雨雪','电池']);
  assert.deepEqual(suggest('降雪环境下运行的输送机'), ['输送机','降雪']);
  assert.deepEqual(suggest('雨雪天巡检机器人'), ['巡检机器人','雨雪']);
  assert.deepEqual(suggest('客户 X903836 的低温锂电池'), ['锂电池','低温']);
  assert.deepEqual(suggest('高温，客户 X903836'), []);
});

test('索引里的普通词不能充当检索主题，任务原文和排除工况不进入请求', {skip: !resolveCardPackageDir()}, () => {
  function proposed(text) {
    const plan = decide({requirement:{text},inputs:{},profile:[],expandCards:true,scopeFirst:true,modelScope:true});
    const web = plan.selectionOptimization.webSearch;
    if (!web) return [];
    assert.deepEqual(web.data, {web:true,webTerms:web.terms});
    const allowed = publicTerms(plan);
    assert.ok(web.terms.every(t=>allowed.has(t)));
    return web.terms;
  }
  assert.deepEqual(proposed('专门建造一个无人机，下雨天，下雪天使用，可搭载物质运送和载人，电池要大容量，客户 X903836'), ['无人机','雨雪','电池']);
  assert.deepEqual(proposed('专门运送物质的大容量设备'), []);
  assert.deepEqual(proposed('滚动轴承，无需高温'), ['滚动轴承']);
});
