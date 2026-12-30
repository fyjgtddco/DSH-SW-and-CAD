import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCardPackageDir } from '../lib/card-library/card-package.js';
import { decide, selectedInputGuide } from '../lib/card-library/catalog.js';
import { planEngineeringCoverage } from '../lib/card-library/engineering-coverage.js';
import { browseCards, candidateGaps } from '../lib/card-library/routing.js';

test('同一工况的备选方法和上游来源不被首个四卡批次截断，也不计入已覆盖',()=>{
  const ids=['V1-A05-005','V3-L02-006','D01-01','D05-C05','V7-J02-R3-01-008','source'];
  const db={cards:new Map(ids.map(id=>[id,{title:id}])),paused:new Set(),unresolved:new Set(),cycles:new Set()};
  const plan={expanded:true,selected:[],inputGuide:{shaft:{references:['source']}}};
  const opt=planEngineeringCoverage({requirement:{text:'传动轴重复冲击、静强度和疲劳寿命校核'},modelScope:true},plan,db,()=>true);
  assert.equal(opt.readingHints[0].id,'D05-C05');
  assert.deepEqual(new Set(opt.dispositionIds),new Set(ids));
  assert.deepEqual(opt.selected,[]);
  assert.deepEqual(opt.covered,[]);
  assert.equal(candidateGaps({...plan,selectionOptimization:opt},{},[],{}).length,ids.length);
  assert.deepEqual(candidateGaps(plan,{},[],{}),[]); // 旧版草稿
});

test('液压泵站按工况预读建模、接口候选，同类卡共用处置理由，逐卡核验阅读版本',
  {skip:!resolveCardPackageDir()&&'需已下载的专家卡包'},()=>{
  const baseline={requirement:{text:'液压泵站总成三维建模，法兰用螺栓连接，校核强度、重复冲击、疲劳寿命，含轴承配合和几何公差'},
    inputs:{},scopeFirst:true,expandCards:true,modelScope:true,profile:[]};
  const plan=decide(baseline),{readBatches,dispositionIds,readingHints,requirements}=plan.selectionOptimization;
  const frozen=decide({...baseline,requirement:{text:'泵站，不采用溢流阀'},depth:'液压缸、蓄能器和溢流阀选型'});
  const goals=frozen.selectionOptimization.readingHints.flatMap(h=>h.for);
  assert.ok(goals.includes('液压缸')&&goals.includes('蓄能器')&&!goals.includes('溢流阀'));
  assert.doesNotMatch(readingHints.map(h=>h.title).join(),/TND\d/);
  assert.ok(readBatches.length>1&&readBatches.every(batch=>batch.length>0&&batch.length<=4));
  const ids=readBatches.flat();
  assert.equal(new Set(ids).size,ids.length);
  assert.ok(ids.every(id=>!plan.selected.some(c=>c.id===id)));
  assert.ok(requirements.flatMap(r=>r.candidateIds).every(id=>dispositionIds.includes(id)));
  assert.match(readingHints.map(h=>h.title).join(),/装配参考系/);
  const fasteners=readingHints.filter(h=>/螺栓|紧固件/.test(h.title)&&dispositionIds.includes(h.id)).map(h=>h.id);
  assert.ok(fasteners.length>=2);
  const active={identity:{cardId:'route'},role:'planner'};
  const tasks=[{id:'verify'},...dispositionIds.filter(id=>!fasteners.includes(id)).map(id=>({id}))];
  const entry={ids:fasteners,decision:'equivalent',scope:'法兰用螺栓连接',problemId:'verify',
    reason:'按法兰专用标准复核紧固件受力、预紧和防松'};
  const check=patch=>candidateGaps(plan,{candidateReviews:[{...entry,...patch}]},tasks,active,baseline);
  assert.equal(check().filter(g=>g.code==='CARD_READ_REQUIRED').length,fasteners.length);
  for(const batch of readBatches)browseCards(plan,'read_cards',{ids:batch},active);
  assert.deepEqual(check(),[]);
  assert.ok(check({scope:'未确认条件'}).length);
  assert.ok(check({decision:'exclude',reason:'螺栓型式待定后排除'}).length);
  assert.ok(check({decision:'gap',problemId:'ghost'}).length);
  assert.ok(check({ids:[fasteners[0],...fasteners]}).length);
  const id=fasteners[0],chosen=[{id,sha256:active.cardReads[id]}];
  const before=structuredClone(plan.inputGuide);
  assert.ok(selectedInputGuide(plan,chosen)[id].inputs);
  assert.deepEqual(plan.inputGuide,before);
  active.cardReads[id]='changed';
  assert.equal(check()[0].code,'CARD_RECEIPT_STALE');
  assert.throws(()=>selectedInputGuide(plan,[{id,sha256:'changed'}]),/CARD_RECEIPT_STALE/);
  const excluded=decide({...baseline,requirement:{text:'液压泵站总成，法兰防松，不使用螺栓，禁止紧固件，不做建模，仅仿真'}});
  assert.doesNotMatch(excluded.selectionOptimization.readingHints.map(h=>h.title).join(),/螺栓|紧固件|装配参考系|公差带/);
});
