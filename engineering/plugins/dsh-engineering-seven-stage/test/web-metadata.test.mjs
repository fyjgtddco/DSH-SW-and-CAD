import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWebResearch,webReceiptView} from '../lib/card-library/web-research.js';
import {resolveCardPackageDir} from '../lib/card-library/card-package.js';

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

test('检索按最终页面区分题录和正文，摘要命中不能将题录升为正文',{skip:!resolveCardPackageDir()},async t=>{
  const parent={id:'planner',session:{id:'planner',parent:'root'}};
  const agents=new Map([['planner',parent]]);
  const web={
    search:async()=>({sources:[{url:'https://openstd.samr.gov.cn/link/1',title:'ICS 21',snippet:'滚动轴承'}]}),
    fetch:async()=>({statusCode:200,url:listing,body:{content:'<html><p>'+metadata+'</p></html>'}})
  };
  const helper=createWebResearch({agents,web,subagents:{
    async startActivation({childId,prompt}){
      const agent={id:childId,session:{id:childId,parent:'planner'}};
      agents.set(childId,agent);
      return {childId,result:helper.preStep({agent,messages:[{source:{kind:'agent-message',senderSessionId:'planner'},content:prompt}]})};
    }
  }},a=>({id:a.id,parent:a.session.parent}));
  t.after(()=>helper.dispose());
  const run=()=>helper.run({root:'root',workers:{planner:'planner'},cardPlan:{}},{agent:parent},['滚动轴承']);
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
