import {catalog} from './catalog.js';
import {publicEquipment} from './fields.js';

// 外发只允许公开专业词，禁止项目原文、客户名、模型提供的网址和重定向。
const site='https://openstd.samr.gov.cn/bzgk/std/';
// ══ 【2026-12-26 · 死锁#1 修复】标准检索适配站点对带关键词查询返回空正文 ═══════════════
//   现场（任务 20261226_134141_6399BB3E）：openstd 的 std_list 带 p.p2=关键词 时返回 HTTP 200
//   但正文 0 字节；本站只有 p.p2 为空（不带关键词）时返回完整“现行”标准列表（pageSize 可到 5137，
//   约 6–7 MB），POST 同样为空。关键词检索是站点侧不可用，旧实现把“0 字节”统一记成“页面格式未识别”，
//   门禁 DESIGN_STANDARD_SEARCH_REQUIRED 于是永远无法满足 → 2.4 Design 三轮耗尽 → returned 死锁。
//   修复：改为抓取【无关键词】的全量“现行”列表（单页 + 内存短缓存），在本地按题录“标准号或名称”
//   包含关键词过滤，取最多 5 条；真实 HTTP/网络故障仍如实记为“检索失败”，不再静默。
const FULL_PAGE_SIZE=5137;        // 站点接受 pageSize=5137，一次返回全部现行标准（约 7MB / 15s）
const FULL_MAX_PAGES=1;           // 一次全量；若将来总数超过 5137 再按需翻页
const FULL_CACHE_TTL_MS=30*60*1000; // 全量列表缓存 30 分钟
const FULL_TIMEOUT_MS=45_000;
let pendingList=null;
let fullCache=null; // {at, records:[{number,title,status,effective,hcno}], pages}

let catalogTerms;
const privateTerm=/客户|甲方|乙方|项目|公司|专用|内部|保密/;
export function publicTerms(plan,requested=[]) {
  if(!catalogTerms){
    const keywords=new Set([...publicEquipment,'机械安全','机械制图','尺寸公差','滚动轴承','齿轮','机器人','工业机器人','工业机器人 安全','极限与配合','深沟球轴承','防结冰']);
    for(const c of catalog().cards.values())for(const word of c.keywords)
      if(!privateTerm.test(word)&&/^(?:[\p{Script=Han}]{2,12}|[A-Z]{2,10})$/u.test(word))keywords.add(word);
    catalogTerms=keywords;
  }
  const words=new Set(catalogTerms);
  for(const f of plan?.specialtyChecks??[]) for(const word of [f.subject,...f.terms])
    if(!privateTerm.test(word)&&/^[\p{Script=Han}A-Za-z]{2,16}$/u.test(word))words.add(word);
  // 只组合原公共词库中的词，不能把临时项目词、未识别片段或前一次组合递归加入公共词库。
  for(const t of Array.isArray(requested)?requested.slice(0,12):[]){
    if(typeof t==='string'&&!words.has(t)&&/^[\p{Script=Han}]{4,16}$/u.test(t)&&
       !privateTerm.test(t)&&composed(t,3))words.add(t);
  }
  return words;
}

function composed(term,remaining){
  if(catalogTerms.has(term))return true;
  if(remaining>1)for(let i=term.length-2;i>=2;i--)
    if(catalogTerms.has(term.slice(0,i))&&composed(term.slice(i),remaining-1))return true;
  return false;
}

function parseRows(html, receipt) {
  let rows=0;
  for(const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)){
    const id=row.match(/showInfo\('([A-F0-9]{32})'\)/i)?.[1];
    if(!id)continue;
    const cells=Array.from(row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi),
      m=>m[1].replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim());
    if(!cells[1]||!cells[4]||!cells[6])continue;
    rows++;
    if(cells[6]!=='现行')continue;
    receipt.push({number:cells[1],title:cells[4],status:cells[6],effective:cells[8],hcno:id});
  }
  return rows;
}

async function fetchListPage(page, pageSize, receipt) {
  const query=new URL('std_list',site);
  // 注意：不带 p.p2（关键词）；带关键词时站点返回 200 + 0 字节。
  query.search=new URLSearchParams({'p.p1':'0','p.p5':'PUBLISHED','p.p90':'circulation_date','p.p91':'desc',
    page:String(page),pageSize:String(pageSize)});
  const res=await fetch(query,{redirect:'error',signal:AbortSignal.timeout(FULL_TIMEOUT_MS)});
  if(!res.ok)throw Error('HTTP '+res.status);
  const html=await res.text();
  if(!html.trim())throw Error('EMPTY_RESPONSE: 无关键词列表也返回 0 字节');
  const rows=parseRows(html, receipt);
  if(!rows&&!/共\s*0\s*条|暂无数据|没有找到符合/.test(html))throw Error('页面格式未识别');
  return {rows,html};
}

async function fetchList() {
  const records=[];
  let pages=0;
  for(let page=1;page<=FULL_MAX_PAGES;page++){
    const {rows}=await fetchListPage(page,FULL_PAGE_SIZE,records);
    pages++;
    if(rows<FULL_PAGE_SIZE)break;
  }
  return {at:Date.now(),records,pages};
}

// 官方列表不带专业词。并发查询共用同一个下载，失败不写缓存。
async function loadFullList() {
  if(fullCache && Date.now()-fullCache.at<FULL_CACHE_TTL_MS)return fullCache;
  const pending=pendingList??=fetchList();
  try{
    const result=await pending;
    if(pending===pendingList&&result.records.length>=100)fullCache=result;
    return result;
  }finally{
    if(pending===pendingList)pendingList=null;
  }
}

export function resetStandardsCache(){ fullCache=null; pendingList=null; }

export async function lookup(term) {
  const receipt={term,source:'openstd-full-list',referenceOnly:true,records:[],at:new Date().toISOString(),
    url:new URL('std_list',site).href};
  try{
    const list=await loadFullList();
    const key=String(term??'').trim();
    const words=key.split(/\s+/);
    const hits=list.records.filter(r=>words.every(w=>r.number.includes(w)||r.title.includes(w)));
    receipt.records=hits.slice(0,5).map(({hcno,...r})=>({...r,url:site+'newGbInfo?hcno='+hcno}));
    receipt.scanned=list.records.length;
    receipt.status=receipt.records.length?'题录待核':'本页未匹配';
    if(!receipt.records.length) receipt.note=`已扫描 ${list.records.length} 条现行标准题录（${list.pages} 页），标题/标准号均未包含该关键词；可换更通用的专业词重试。`;
  }catch(e){
    receipt.status='检索失败';
    receipt.error=e.cause?.code||e.message;
  }
  return receipt;
}
