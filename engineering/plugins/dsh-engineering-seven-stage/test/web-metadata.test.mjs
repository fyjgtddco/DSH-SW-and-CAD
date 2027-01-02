import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWebResearch,webReceiptView} from '../lib/card-library/web-research.js';
import {resolveCardPackageDir} from '../lib/card-library/card-package.js';
import {publicTerms} from '../lib/card-library/standards.js';

const listing='https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=ABC';
const pdf='https://openstd.samr.gov.cn/documents/rolling.pdf';
const metadata='标准号：GB/T 0000 中文标准名称：滚动轴承 英文标准名称：Rolling bearings 标准状态：现行 在线预览 下载标准 实施信息反馈 中国标准分类号（CCS）  发布日期';
const clause='滚动轴承 检验方法 第 4 条 试验前应确认试验条件。';

test('旧的题录只在读取时降级，保留定位和真正的原文',()=>{
  const entry={url:listing,kind:'标准机构',retrieved:true,excerpt:metadata};
  const old={sources:[entry],retrievedCount:1};
  const view=webReceiptView(old);
  assert.equal(view.evidenceGap.reason,'METADATA_ONLY');
  assert.equal(view.retrievedCount,0);
  assert.equal(view.sources[0].retrieved,false);
  assert.equal(view.sources[0].url,listing);
  assert.equal(view.sources[0].excerpt,undefined);
  assert.equal(webReceiptView(view),view);
  assert.equal(old.sources[0].retrieved,true);
  assert.equal(old.sources[0].excerpt,metadata);
  const real={...entry,url:pdf,excerpt:'标准号：GB/T 0000 中文标准名称：滚动轴承 '+clause};
  const mixed=webReceiptView({sources:[entry,real],retrievedCount:2});
  assert.equal(mixed.retrievedCount,1);
  assert.equal(mixed.evidenceGap,undefined);
  assert.equal(mixed.sources[1],real);
  assert.equal(webReceiptView(undefined),undefined);
});

function offline(t,web){
  const parent={id:'planner',session:{id:'planner',parent:'root'}};
  const agents=new Map([['planner',parent]]);
  const helper=createWebResearch({agents,web,subagents:{
    async startActivation({childId,prompt}){
      const agent={id:childId,session:{id:childId,parent:'planner'}};
      agents.set(childId,agent);
      return {childId,result:helper.preStep({agent,messages:[{source:{kind:'agent-message',senderSessionId:'planner'},content:prompt}]})};
    }
  }},a=>({id:a.id,parent:a.session.parent}));
  t.after(()=>helper.dispose());
  return (terms=['滚动轴承'],options,webReceipt)=>helper.run({root:'root',workers:{planner:'planner'},cardPlan:{},baselineVersion:'1',webReceipt},{agent:parent},terms,options);
}

test('多主题候选拒绝记录满了也须保留正文请求失败原因',{skip:!resolveCardPackageDir()},async t=>{
  const run=offline(t,{
    search:async()=>({sources:[{url:pdf,title:'滚动轴承'},...Array(9).fill({url:'https://example.org/not-technical',title:'无关'})]}),
    fetch:async({url})=>({statusCode:503,url})
  });
  const r=await run(['滚动轴承','低温','电池'],{focused:true});
  assert.equal(r.resultCount,30);
  assert.equal(r.evidenceGap.reason,'FETCH_FAILED');
  assert.deepEqual(r.evidenceGap.httpStatuses,[503]);
  assert.ok(r.rejected.length<=20);
});

test('短语须完整由公开词构成，检索只发送本次确认的专业词',{skip:!resolveCardPackageDir()},async t=>{
  const phrases=['液压泵噪声','防爆电机','滚动轴承疲劳寿命','绝缘电阻','防结冰','动力蓄电池'];
  const denied=['客户 X903836 的低温密封设备','滚动轴承 200kg','绝缘电阻 https://example.org','XX项目专用密封件','甲方名称','滚动轴承，电池','客户'];
  const allowed=publicTerms({},phrases.concat(denied));
  for(const word of phrases)assert.ok(allowed.has(word),word);
  for(const word of denied)assert.ok(!allowed.has(word),word);
  assert.equal(publicTerms({}).has('液压泵噪声'),false);
  const seen=[];
  const run=offline(t,{search:async({query})=>{seen.push(query);return {sources:[]};}});
  await run([phrases[0],...denied]);
  assert.equal(seen.length,1);
  assert.match(seen[0],/液压泵噪声/);
  assert.doesNotMatch(seen[0],/客户|X903836|example.org|200kg|甲方|XX项目/);
});

test('英文复合词检索只返回同时匹配主题和条件的正文，保留待核标志',{skip:!resolveCardPackageDir()},async t=>{
  const run=offline(t,{
    search:async()=>({sources:[{url:pdf,title:'Low-temperature batteries'},{url:pdf+'?id=2',title:'低温电池'}]}),
    fetch:async({url})=>({url,statusCode:200,body:{content:url===pdf?'Low-temperature batteries in service':'battery only'}})
  });
  const r=await run(['低温电池']);
  assert.equal(r.retrievedCount,1);
  assert.equal(r.sources.find(s=>s.retrieved).url,pdf);
  assert.equal(r.referenceOnly,true);
});

test('机构技术子站允许读原文，近似域名、新闻、跨站跳转及偏题正文不取信',{skip:!resolveCardPackageDir()},async t=>{
  const url='https://lab.cas.cn/publications/pump-test.html',fetched=[];
  const run=offline(t,{
    search:async()=>({sources:[
      {url:url.replace('cas.cn','cas.cn.example.org'),title:'离心泵'},
      {url:url.replace('lab.cas.cn','fakecas.cn'),title:'离心泵'},
      {url:url.replace('publications','news'),title:'离心泵'},
      {url,title:'Centrifugal pump test report'},
      {url:url+'?id=2',title:'离心泵曲线'},
      {url:url+'?id=3',title:'离心泵特性表'}
    ]}),
    fetch:async({url:u})=>{fetched.push(u);return {statusCode:200,url:u.endsWith('2')?pdf:u,
      body:{content:u.endsWith('3')?'其它资料':'Centrifugal pump test method, table 2'}};}
  });
  const r=await run(['离心泵']);
  assert.deepEqual(fetched.sort(),[url,url+'?id=2',url+'?id=3']);
  assert.equal(r.retrievedCount,1);
  assert.equal(r.sources.find(x=>x.retrieved).url,url);
  assert.equal(r.referenceOnly,true);
});

test('同题有网页时优先可读技术页，PDF 不支持与 HTTP 错误分开',{skip:!resolveCardPackageDir()},async t=>{
  const doc='https://www.nist.gov/publications/bearings',fetched=[];
  const run=offline(t,{
    search:async()=>({sources:[...[1,2,3].map(i=>({url:pdf+'?id='+i,title:'滚动轴承'})),{url:doc,title:'滚动轴承'}]}),
    fetch:async({url})=>{
      fetched.push(url);
      if(url!==doc)throw Object.assign(Error('private details'),{code:'WEB_UNSUPPORTED_CONTENT_TYPE'});
      return {url,statusCode:200,body:{content:clause}};
    }
  });
  const r=await run();
  assert.equal(fetched.length,3);
  assert.equal(r.retrievedCount,1);
  assert.equal(r.rejected.filter(x=>x.fetchError==='WEB_UNSUPPORTED_CONTENT_TYPE').length,2);
  assert.doesNotMatch(JSON.stringify(r),/private details/);
});

test('前三均为 PDF 时保留同题技术网页机会，明确格式失败后的分词重试优先查网页',{skip:!resolveCardPackageDir()},async t=>{
  const doc='https://www.nist.gov/publications/test',fetched=[];
  const run=offline(t,{
    search:async()=>({sources:[...[1,2,3].map(i=>({url:pdf+'?id='+i,title:'滚动轴承'})),
      {url:doc,title:'Technical report',snippet:'滚动轴承'}]}),
    fetch:async({url})=>{
      fetched.push(url);
      if(url!==doc)throw Object.assign(Error(),{code:'WEB_UNSUPPORTED_CONTENT_TYPE'});
      return {url,statusCode:200,body:{content:'正文未提及检索主题'}};
    }
  });
  const first=await run();
  assert.equal(fetched.length,3);
  assert.ok(fetched.includes(doc));
  assert.equal(first.retrievedCount,0);
  assert.doesNotMatch(first.queries[0],/-filetype:pdf/);
  const previous={...first,messageId:'approved',baselineVersion:'0'};
  const focus=['性能与适用工况'];
  const retry=await run(undefined,{focused:true,focus},previous);
  assert.match(retry.queries[0],/-filetype:pdf/);
  assert.deepEqual(fetched.slice(3),[doc]);
  assert.equal(retry.retrievedCount,0);
  assert.ok(retry.rejected.some(r=>r.url===pdf));
  const fresh=await run(['电池'],{focused:true,focus},previous);
  assert.doesNotMatch(fresh.queries[0],/-filetype:pdf/);
  assert.doesNotMatch((await run(undefined,{focused:true},previous)).queries[0],/-filetype:pdf/);
});

test('检索按最终页面区分题录和正文，摘要命中不能将题录升为正文',{skip:!resolveCardPackageDir()},async t=>{
  const web={
    search:async()=>({sources:[{url:'https://openstd.samr.gov.cn/link/1',title:'ICS 21',snippet:'滚动轴承'}]}),
    fetch:async()=>({statusCode:200,url:listing,body:{content:'<html><p>'+metadata+'</p></html>'}})
  };
  const run=offline(t,web);
  const result=await run();
  assert.equal(result.retrievedCount,0);
  assert.equal(result.evidenceGap.reason,'METADATA_ONLY');
  assert.match(result.evidenceGap.note,/题录/);
  assert.equal(result.sources.length,1);
  assert.equal(result.sources[0].url,listing);
  assert.equal(result.sources[0].fetchStatus,'METADATA_ONLY');
  assert.equal(result.sources[0].excerpt,undefined);
  web.fetch=async()=>({statusCode:200,url:pdf,body:{content:clause}});
  const real=await run();
  assert.equal(real.retrievedCount,1);
  assert.equal(real.sources[0].excerpt,clause);
  assert.equal(real.evidenceGap,undefined);
});

test('不同主题按各自标题覆盖，目录和摘要不能挤掉轴承正文',{skip:!resolveCardPackageDir()},async t=>{
  const fetched=[];
  const run=offline(t,{
    search:async()=>({sources:[
      ...[1,2,3].map(i=>({url:listing+i,title:'低温电池检验'})),
      ...[1,2,3].map(i=>({url:pdf+i,title:'Battery',snippet:i===1?'Rolling bearing':'Low temperature'})),
      {url:pdf,title:'Rolling bearing'}
    ]}),
    fetch:async({url})=>{
      fetched.push(url);
      return {statusCode:200,url,body:{content:url===pdf?clause:'无关正文'}};
    }
  });
  const r=await run(['滚动轴承','低温','电池']);
  assert.equal(fetched.length,3);
  assert.ok(fetched.includes(pdf)&&fetched.every(url=>!url.startsWith(listing)));
  assert.deepEqual(r.sources.filter(p=>p.retrieved).map(p=>p.matched),[['滚动轴承']]);
});

test('同一文章的多个锚点只取一页，标题和正文均识别连字符、复数',{skip:!resolveCardPackageDir()},async t=>{
  const article='https://ieeexplore.ieee.org/document/123',fetched=[];
  const run=offline(t,{
    search:async()=>({sources:[...[1,2,3].map(i=>({url:article+'#'+i,title:'Battery'})),
      {url:pdf,title:'Low-temperature batteries'}]}),
    fetch:async({url})=>{
      fetched.push(url);
      return {statusCode:200,url,body:{content:url===pdf?'Low-temperature batteries performance test':'无关正文'}};
    }
  });
  const r=await run(['低温','电池']);
  assert.deepEqual(fetched.sort(),[article,pdf].sort());
  assert.equal(r.rejected.filter(x=>x.code==='DUPLICATE').length,2);
  assert.deepEqual(r.sources.find(x=>x.retrieved)?.matched,['低温','电池']);
});
