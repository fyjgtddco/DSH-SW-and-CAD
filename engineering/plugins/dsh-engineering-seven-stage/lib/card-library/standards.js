import {catalog} from './catalog.js';

// 外发只允许公开专业词，禁止项目原文、客户名、模型提供的网址和重定向。
const site='https://openstd.samr.gov.cn/bzgk/std/';
export function publicTerms(plan) {
  const words=new Set(['机械安全','机械制图','尺寸公差','滚动轴承','齿轮','机器人']);
  for(const c of catalog().cards.values()) for(const word of c.keywords)
    if(/^[\p{Script=Han}]{2,12}$/u.test(word))words.add(word);
  for(const f of plan.specialtyChecks??[]) for(const word of [f.subject,...f.terms])
    if(/^[\p{Script=Han}A-Za-z]{2,16}$/u.test(word))words.add(word);
  return words;
}

export async function lookup(term) {
  const query=new URL('std_list',site);
  query.search=new URLSearchParams({'p.p1':'0','p.p2':term,'p.p5':'PUBLISHED','p.p90':'circulation_date','p.p91':'desc'});
  const receipt={term,url:query.href,at:new Date().toISOString(),referenceOnly:true,records:[]};
  try {
    const res=await fetch(query,{redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!res.ok)throw Error('HTTP '+res.status);
    const html=await res.text();
    let parsed=false;
    for(const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)){
      const id=row.match(/showInfo\('([A-F0-9]{32})'\)/i)?.[1];
      if(!id)continue;
      const cells=Array.from(row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi),
        m=>m[1].replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim());
      if(!cells[1]||!cells[4]||!cells[6])continue;
      parsed=true;
      if(cells[6]!=='现行'||!cells[4].includes(term))continue;
      receipt.records.push({number:cells[1],title:cells[4],status:cells[6],effective:cells[8],url:site+'newGbInfo?hcno='+id});
      if(receipt.records.length===5)break;
    }
    if(!parsed&&!/共\s*0\s*条|暂无数据|没有找到符合/.test(html))throw Error('页面格式未识别');
    receipt.status=receipt.records.length?'题录待核':'本页未匹配';
  }catch(e){
    receipt.status='检索失败';
    receipt.error=e.cause?.code||e.message;
  }
  return receipt;
}
