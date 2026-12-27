// 与桌面新任务共用同一份索引和决策函数。无模型、无会话、无假设的用户回执。
import {writeFileSync} from 'node:fs';
import {catalog,decide,scopeDetails,canInspect} from '../lib/card-library/catalog.js';
import {cardEligibility} from '../lib/card-library/engineering-coverage.js';
const args=process.argv.slice(2);
const out=args[0]==='--out' ? args.splice(0,2)[1] : null;
if(!args.length || args.some(x=>!x.trim() || x.length>4000 || x.startsWith('--')))
  throw Error('用法 node tools/select-cards.mjs [--out 新文件.json] "设备或需求" ...');
const db=catalog();
if(db.format!=='reclassified')throw Error('请安装重新分类版专家卡包');
const results=args.map(text=>{
  const baseline={requirement:{text},inputs:{},profile:[],scopeFirst:true,expandCards:true,modelScope:true};
  const plan=decide(baseline,Infinity);
  const {recall,selected,excluded,pending,questions,relations,alternatives,requiredReview,reviewTopics,
    specialtySearchRequired,specialtyChecks,coverage,selectionAudit,keywordGroups,selectionOptimization,inputGuide}=plan;
  const eligible=cardEligibility(plan,db,canInspect);
  const missing=[...new Map([...scopeDetails(baseline).questions,...questions].map(q=>[q.key,q])).values()];
  const seen=new Set([...selected,...excluded,...pending,...alternatives].map(c=>c.id));
  const layers=recall.map(({layer,count,examples})=>{
    const candidates=examples.filter(c=>!seen.has(c.id)&&eligible(c.id));
    return {layer,selected:selected.filter(c=>c.layer===layer).length,hits:count,
      candidates:candidates.length,examples:candidates.slice(0,10).map(c=>({...c,readable:true}))};
  });
  return {text,coverage,selectionAudit,selectionOptimization,inputGuide,keywordGroups,specialtyChecks,layers,
    selected,relations,missing,reviewTopics,specialtySearchRequired,excluded,pending,alternatives,requiredReview};
});
const json=JSON.stringify({mode:'仅原文选卡，未回答补问。候选每层列前十，未通过设计或验收签核。',catalog:db.stats,results},null,2)+'\n';
if(out){
  writeFileSync(out,json,{flag:'wx'});
  for(const r of results)console.log(r.text,r.layers.map(l=>l.layer+' '+l.selected+' / 另候选 '+l.candidates).join('，'),r.selected.map(c=>c.id).join(' '),'待问',r.missing.length);
}else process.stdout.write(json);
