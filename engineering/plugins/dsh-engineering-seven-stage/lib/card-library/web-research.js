import { randomUUID } from 'node:crypto';
import { lookup, publicTerms } from './standards.js';
import { publicContext } from './fields.js';

// Match exact publishing hosts, never a substring of a URL or a search
// provider's claim that a result is official.
const publishers=[
  ['标准机构','openstd.samr.gov.cn std.samr.gov.cn iso.org iec.ch webstore.iec.ch asme.org astm.org ieeexplore.ieee.org'],
  ['政府或科研机构','nist.gov nvlpubs.nist.gov nasa.gov ntrs.nasa.gov esa.int osti.gov nrc.gov iaea.org iter.org cas.cn'],
  ['原厂技术资料','skf.com cdn.skfmediahub.skf.com schaeffler.com medias.schaeffler.com thk.com boschrexroth.com festo.com download.sew-eurodrive.com support.industry.siemens.com']
];
const issuers=new Map(publishers.flatMap(([kind,hosts])=>hosts.split(' ').map(h=>[h,kind])));
const webNotice='仅限发布机构原始资料。链接与标题仅供定位，须核对原文、版本、单位和工况，不能直接作验收或建模定值。';

function officialAddress(value,title){
  if(typeof value!=='string'||value.length>1500||!URL.canParse(value))return;
  const url=new URL(value),host=url.hostname.replace(/^www\./,''),kind=issuers.get(host);
  if(!kind||url.protocol!=='https:'||url.username||url.password||url.port||url.pathname==='/')return;
  let path;
  try{path=decodeURIComponent(url.pathname+url.search);}catch{return;}
  if(/(?:^|[/?&=._-])(?:forums?|blogs?|community|posts?|comments?|discuss(?:ions?)?|news|press|search|redirect|login|out|proxy|url|target|returnurl)(?:[/?&=._-]|$)|https?:|\/\/|%[0-9a-f]{2}/i.test(path))return;
  if(!title||/论坛|转载|博客|新闻|问答|community|forum|blog/i.test(title))return;
  if(kind==='原厂技术资料'&&!/\.pdf(?:$|\?| )|manual|datasheet|catalog|technical|download|products?|手册|规格|技术|样本|产品/i.test(path+' '+title))return;
  // ══ 【2026-12-30 · 机械臂任务 20261230_111556_F64700AA · BUG-002 修复】═══════════════════════
  //   现场：ieeexplore.ieee.org/document/<id>/keywords 与 /citations 这类索引/引文片段页被当成
  //   "官方来源待核"的 sources（retrieved=false），占据前三条核验名额，真正的官方 PDF 反被
  //   BEYOND_TOP3 挤掉，最终 retrievedCount=0、evidenceGap=仅有定位信息。
  //   处理：IEEE 只接受论文原文（/ielx*/…pdf 或 /document/<id> 且非索引子页），
  //         /keywords、/citations 等索引/引文子页不算原文，直接拒绝。
  if(host==='ieeexplore.ieee.org'){
    if(/\/(?:keywords|citations|references|similar|authors|metrics|figures|media|videos)(?:\/|$|\?)/i.test(url.pathname))return;
    if(/\/ielx[^/]*\/.*\.pdf$/i.test(url.pathname)||/^\/document\/\d+(?:\/?$)/i.test(url.pathname))return {title,url:url.href,host,kind};
    return;
  }
  url.hash='';
  return {title,url:url.href,host,kind};
}

function officialRecord(source,terms,reject){
  const title=typeof source?.title==='string'?source.title.replace(/\s+/gu,' ').trim().slice(0,160):'';
  const address=officialAddress(source?.url,title);
  if(!address)return reject(source,'非官方地址或页面类型不合规');
  const description=[title,source.snippet,source.summary].filter(t=>typeof t==='string').join(' ').normalize('NFKC').toLowerCase();
  const matched=terms.filter(t=>[t,ENGLISH_TERMS[t]].some(word=>word&&description.includes(word.toLowerCase())));
  if(!matched.length||terms.some(t=>!publicContext.has(t))&&matched.every(t=>publicContext.has(t)))return reject(source,'未匹配专业词');
  // 搜索摘要只决定候选资格，不能让无关标题占用已命中主题的位置。
  const titleMatch=matched.some(t=>[t,ENGLISH_TERMS[t]].some(w=>w&&title.normalize('NFKC').toLowerCase().includes(w.toLowerCase())));
  return {...address,matched,titleMatch,retrieved:false};
}

// A standards catalogue can repeat the exact search terms in its bilingual title.
// Use the final address or the catalogue controls, never a keyword or year alone.
function isCataloguePage(record,plain){
  if(!URL.canParse(record?.url))return false;
  const {hostname,pathname}=new URL(record.url);
  if(hostname==='openstd.samr.gov.cn'&&/^\/bzgk\/std\/newGbInfo\/?$/i.test(pathname))return true;
  return record.kind==='标准机构'&&!/\.pdf$/i.test(pathname)&&/标准号\s*:/u.test(plain)&&
    /标准名称\s*:/u.test(plain)&&/标准状态\s*:/u.test(plain)&&/在线预览\s*下载标准/u.test(plain);
}

function catalogueLead({excerpt,...source}){
  return {...source,retrieved:false,fetchStatus:'METADATA_ONLY',catalogueText:excerpt};
}
const catalogueGap={available:false,reason:'METADATA_ONLY',note:'仅取得标准题录，未取得条文正文。题录可用于定位，不能代替验收依据。'};

// Reinterpret earlier receipts for display and retry without altering their audit record.
export function webReceiptView(receipt){
  if(!Array.isArray(receipt?.sources))return receipt;
  const sources=receipt.sources.map(r=>r?.retrieved&&isCataloguePage(r,String(r.excerpt??'').normalize('NFKC'))?catalogueLead(r):r);
  if(sources.every((r,i)=>r===receipt.sources[i]))return receipt;
  const retrievedCount=sources.filter(r=>r?.retrieved===true).length;
  return {...receipt,sources,retrievedCount,...(!retrievedCount?{status:'仅取得题录',evidenceGap:{...catalogueGap}}:{})};
}

// Keep provider summaries out of evidence. Check the final address again
// after retrieval, and extract a short passage only from that document.
async function verifyPage(web,record,signal,reject){
  try{
    const page=await web.fetch({url:record.url},signal);
    // ② 抓取失败与来源不合格分开：附 HTTP 状态码（FETCH_FAILED），不混入 SOURCE_NOT_AUTHORITATIVE。
    if(!(page.statusCode>=200&&page.statusCode<300))return reject(record,'原文请求未成功',{httpStatus:Number.isFinite(page.statusCode)?page.statusCode:null});
    const address=officialAddress(page.url,record.title);
    if(!address||address.host!==record.host)return reject(record,'最终地址非同一官方站点或页面不合规');
    const final={...record,...address};
    const text=page.body?.content;
    if(typeof text!=='string'||!text.trim())return {...final,fetchStatus:'EMPTY_BODY'};
    const plain=text.slice(0,400000).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
      .replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().normalize('NFKC');
    const normalized=plain.toLowerCase();
    const locate=t=>[t,ENGLISH_TERMS[t]].filter(Boolean).map(w=>normalized.indexOf(w.toLowerCase())).find(i=>i>=0);
    const matched=record.matched.filter(t=>locate(t)!=null);
    const topic=matched.find(t=>!publicContext.has(t))??(record.matched.every(t=>publicContext.has(t))?matched[0]:undefined);
    if(!topic)return {...final,fetchStatus:plain?'BODY_TOPIC_MISMATCH':'EMPTY_BODY'};
    const pos=locate(topic);
    const result={...final,matched,retrieved:true,excerpt:plain.slice(Math.max(0,pos-48),pos+210)};
    return isCataloguePage(final,plain)?catalogueLead(result):result;
  }catch(err){return reject(record,'原文获取失败',{httpStatus:Number.isFinite(err?.statusCode)?err.statusCode:Number.isFinite(err?.status)?err.status:null});}
}

// ══ 【2026-12-28 · 机械臂任务 20261228_101629_FC2A6126 · BUG-06 修复】══════════════════════
//   现场：查询串是中文术语，而白名单全是英文站点 → 描述里不可能出现中文专业词，10 条结果全被
//   "未匹配专业词"拒绝；Festo/Siemens 等最对口的官方手册因抓取失败被归进同一 rejected 列表，
//   与"来源不合格"混为一谈；sourceCount=0 仍 finished:true 静默继续，没有把"依据缺口"上报。
//   修复：① 单条中英双语查询（仍只发公开专业词，不增加检索次数以兼容既有回执形状）：
//        保留中文原词不丢，同时附英文工程术语（ENGLISH_TERMS 映射 + 通用工程词），
//        并让"专业词匹配"同时接受中文原词与英文术语，英文白名单站点页面因此可命中；
//        ② 拒绝原因结构化分类：FETCH_FAILED（网络/反爬/HTTP 非2xx，可重试、记录 HTTP 状态码）、
//        SOURCE_NOT_AUTHORITATIVE（非官方/页面类型不合规）、TERM_NOT_MATCHED（未匹配专业词）、
//        DUPLICATE、BEYOND_TOP3；evidenceGap.fetchFailed 单独计数，不再混入"来源不合格"；
//        ③ sourceCount=0 时 finished 仍为 true 但显式置 evidenceGap:{available:false,reason,fetchFailed,httpStatuses}，
//        由上层决定重试或上报"证据不可得"，不再静默。
const ENGLISH_TERMS={
  '无人机':'drone','飞行器':'aircraft','雨雪':'precipitation','低温':'low temperature','电池':'battery',
  '锂电池':'lithium battery','防水':'waterproof','密封':'sealing','防护等级':'ingress protection',
  '机械臂':'robotic arm','机器人':'robot','平面':'planar','移动':'mobile','机械设计':'mechanical design',
  '结构':'structure','接口':'interface','尺寸':'dimension','技术手册':'technical manual','手册':'manual',
  '滚动轴承':'rolling bearing','高温':'high temperature','尺寸公差':'dimensional tolerance','公差配合':'tolerance fit',
  '几何公差':'geometric tolerance','齿轮':'gear','减速器':'gearbox','联轴器':'coupling','螺栓':'bolt',
  '机械安全':'machinery safety','机械制图':'technical drawing','选型':'selection','样本':'catalog',
  '额定转矩':'rated torque','额定动载荷':'dynamic load rating','额定静载荷':'static load rating',
  '刚度':'stiffness','载荷':'load','运动学':'kinematics','驱动':'drive','伺服电机':'servo motor',
  '轴承':'bearing','行星减速器':'planetary gearbox','背隙':'backlash','精度':'accuracy',
};
const englishTerms=terms=>{
  const out=[];
  for(const t of terms){const e=ENGLISH_TERMS[t];if(e)out.push(e);}
  // 未收录的中文专业词：查询里已保留原词，这里只补通用英文工程检索词，避免英文站点必然失配。
  return out.length?out:['mechanical engineering manual'];
};
const rejectCode=reason=>reason==='原文请求未成功'||reason==='原文获取失败'?'FETCH_FAILED'
  :reason==='未匹配专业词'?'TERM_NOT_MATCHED':reason==='重复来源'?'DUPLICATE'
  :reason==='超出前三条核验范围'?'BEYOND_TOP3':'SOURCE_NOT_AUTHORITATIVE';
export const researchFocus=['性能与适用工况','验收标准与试验方法','结构与接口尺寸'];
async function search(ctx,agent,terms,provider,signal,trace){
  const web=ctx.get?.('web')??ctx.web;
  if(!web?.search||web.searchReady&&!await web.searchReady(provider))return {status:'宿主未启用联网检索'};
  signal.throwIfAborted();
  const sites=[...issuers.keys()].map(h=>'site:'+h).join(' OR ');
  // ① 中英双语单查询：保留中文原词（审计可追溯、本地库可用），同时附英文工程术语，
  //   让面向英文白名单站点（iso/ieee/siemens/festo…）的检索能命中英文资料；
  //   查询仍只含公开专业词与固定工程词，不含项目原文、客户名或网址。
  const enTerms=englishTerms(terms);
  const topics=terms.map((term,i)=>term+' '+trace.focus[i]);
  const queries=trace.focused?topics.map((topic,i)=>topic+' '+englishTerms([terms[i]]).join(' ')):
    [topics.join(' ')+' '+enTerms.join(' ')+' technical manual datasheet'];
  const asChild=fn=>ctx.agents.withInitiator?ctx.agents.withInitiator(agent,fn):fn();
  const searchErrors=[];
  trace.attempted_domains=[...issuers.keys()];
  const batches=await Promise.all(queries.map(async topic=>{
    const query=topic+' ('+sites+')';
    try{
      signal.throwIfAborted();
      trace.queries.push(query);
      const result=await asChild(()=>web.search({query,maxResults:10,...(provider?{llmProvider:provider}:{})},signal));
      if(result?.error)searchErrors.push('SEARCH_FAILED');
      return Array.isArray(result?.sources)?result.sources.slice(0,10):[];
    }catch{searchErrors.push('SEARCH_FAILED');return [];}
  }));
  const allSources=batches.flat();
  trace.resultCount=allSources.length;
  if(searchErrors.length)trace.searchErrors=searchErrors;
  // 只保留去凭据、查询参数和锚点的定位信息，绝不回显摘要、异常原文或无效地址。
  // 拒绝原因带结构化 code（FETCH_FAILED 与 SOURCE_NOT_AUTHORITATIVE 分开），抓取失败附 HTTP 状态码。
  function reject(item,reason,extra={}){
    if(trace.rejected.length>=20||signal.aborted)return;
    const value=item?.url;
    const url=typeof value==='string'&&value.length<=1500&&URL.canParse(value)?new URL(value):null;
    const safe=url&&/^https?:$/.test(url.protocol)?(url.origin+url.pathname).slice(0,220):undefined;
    trace.rejected.push({url:safe,reason,code:rejectCode(reason),...extra});
  }
  // 专业词匹配同时接受中文原词与英文术语（英文站点页面里出现的是英文词）。
  // 回执里的 matched 只保留原中文专业词，避免把内部英文翻译词带进审计输出。
  const records=new Map();
  for(const item of allSources){
    const r=officialRecord(item,terms,reject);
    if(r){
      if(records.has(r.url))reject(r,'重复来源');else records.set(r.url,r);
    }
  }
  // BUG-002：原文型来源（PDF / IEEE 论文原文 / 标准详情页）优先于索引、列表或摘要页，
  // 同一命中数时先核验能拿到原文的来源，避免可用原文被前三条名额挤成 BEYOND_TOP3。
  const originalDoc=r=>/\.pdf(?:$|\?| )/i.test(r.url)||/\/ielx[^/]*\/.*\.pdf$/i.test(new URL(r.url).pathname)||
    /^\/document\/\d+\/?$/i.test(new URL(r.url).pathname)||/\/standard\/\d+/i.test(r.url)?1:0;
  const ranked=[...records.values()].sort((a,b)=>Number(b.titleMatch)-Number(a.titleMatch)||
    b.matched.length-a.matched.length||originalDoc(b)-originalDoc(a));
  // 同一批优先覆盖不同主题，避免前三条全来自同一个词。
  const best=new Set(terms.map(t=>ranked.find(r=>r.titleMatch&&r.matched.includes(t))).filter(Boolean));
  ranked.sort((a,b)=>Number(best.has(b))-Number(best.has(a)));
  for(const r of ranked.slice(3))reject(r,'超出前三条核验范围');
  let sources=ranked.slice(0,3);
  if(sources.length){
    let unavailable;
    try{
      if(!web.fetch)unavailable='FETCH_UNAVAILABLE';
      else if(web.fetchReady&&!await web.fetchReady(provider))unavailable='FETCH_NOT_READY';
    }catch{unavailable='FETCH_NOT_READY';}
    const pages=unavailable?sources.map(r=>({...r,fetchStatus:unavailable})):
      await Promise.all(sources.map(r=>asChild(()=>verifyPage(web,r,signal,reject))));
    const usable=[];
    for(const page of pages)if(page){
      if(!page.retrieved&&!page.titleMatch&&page.fetchStatus!=='METADATA_ONLY')reject(page,'仅检索摘要匹配，未取得对应原文',{code:page.fetchStatus});
      else usable.push(page);
    }
    sources=[...new Map(usable.map(r=>[r.url,r])).values()];
    if(!pages.some(r=>r?.retrieved)){
      const reasons=[...new Set(pages.map(r=>r?.fetchStatus).filter(Boolean))];
      if(reasons.length)trace.fetchIssues=reasons;
    }
  }
  const fetchFailed=trace.rejected.filter(r=>r.code==='FETCH_FAILED');
  const retrievedCount=sources.filter(r=>r.retrieved).length;
  if(!retrievedCount&&sources.some(r=>r.fetchStatus==='METADATA_ONLY'))
    return {status:'仅取得题录',sources,retrievedCount,evidenceGap:{...catalogueGap}};
  const evidenceGap=retrievedCount?undefined:trace.fetchIssues?.length?{available:false,reason:trace.fetchIssues[0],
    note:'未取得相关原文。'+trace.fetchIssues.map(k=>({FETCH_UNAVAILABLE:'宿主未提供取文服务',FETCH_NOT_READY:'取文服务未就绪',
      EMPTY_BODY:'页面无可读正文',BODY_TOPIC_MISMATCH:'正文与检索主题不匹配'})[k]).join('，')}:{
    available:false,reason:fetchFailed.length?'FETCH_FAILED':(searchErrors.length?'SEARCH_FAILED':trace.rejected.length?'NO_AUTHORITATIVE_SOURCE':'NO_RESULT'),
    note:fetchFailed.length?'官方来源已定位但原文抓取失败（网络/反爬/HTTP 非2xx），可重试或改用题录线索；不可当作来源不合格。'
      :searchErrors.length?'检索服务返回错误，未取得任何结果。':'未取得可核验的官方原文来源。',
    fetchFailed:fetchFailed.length,
    ...(fetchFailed.length?{httpStatuses:fetchFailed.map(r=>r.httpStatus??null)}:{}),
  };
  return {status:sources.length?'官方来源待核':'未找到合格的官方来源',sources,retrievedCount,
    ...(evidenceGap?{evidenceGap}:{})};
}

// The local spawn creates a real DSH child session and catalog entry. Its
// pre-step performs the one bounded search and consumes the message before
// any model turn. It never obtains the project packet or submission tools.
export function createWebResearch(ctx,actorOf){
  const sessions=new Map(),pending=new Map();
  function restore(id,parent){if(id)sessions.set(id,parent);}
  // 宿主把 pre-step 的 reject 通知为 refusal。只消费本插件已确认归属的检索子级给其直属总控的结算。
  function isSettlement(parent,source){
    return !!parent&&source?.kind==='subagent-settled'&&source.form==='notice'&&source.stopReason==='refusal'&&
      sessions.get(source.senderSessionId)===parent;
  }
  async function preStep({agent,messages,signal,modelSelection}){
    const id=agent.session.id;
    if(!sessions.has(id))return false;
    const job=pending.get(id);
    if(!job||job.started)return true;
    const message=messages?.find(m=>m.content?.some(c=>c.type==='text'&&c.text===job.prompt)&&
      (job.resume?m.source?.kind==='user'&&m.source.rpcId===job.requestId:
        m.source?.kind==='agent-message'&&m.source.senderSessionId===job.parent));
    job.started=true;
    const header=agent.session.header;
    if(!message||ctx.agents.get(id)!==agent||actorOf(agent)?.parent!==job.parent||header?.isSeeded||header?.inheritedEventCount>0){
      job.resolve({status:'检索会话身份不匹配'});
      return true;
    }
    job.verified=true;
    sessions.set(id,job.parent);
    const combined=signal?AbortSignal.any([job.signal,signal]):job.signal;
    try{
      combined.throwIfAborted();
      // 宿主已把指令记录在 inbox。pre-step 时尚无 system/message，
      // 此处手写 user/message 会抢占 V4 必须保留的首条系统消息位置。
      const result=await bounded(job.standards
        ? Promise.all(job.terms.map(lookup)).then(standards=>({standards,status:'标准题录查询结束'}))
        : search(ctx,agent,job.terms,modelSelection?.provider??job.provider,combined,job.trace),combined);
      job.resolve(result);
    }catch{
      job.resolve({status:combined.aborted?'检索已中止':'联网检索失败'});
    }
    return true;
  }
  async function run(s,exec,requested,{standards=false,focus=[],focused=false}={}){
    const allowed=publicTerms(s.cardPlan);
    const terms=(requested??[]).filter(t=>allowed.has(t)).slice(0,3);
    focus=terms.map((_,i)=>researchFocus.includes(focus[i])?focus[i]:'');
    const parent=s.workers.planner,agent=ctx.agents.get(parent);
    const base={terms,focus,...(focused?{focused:true}:{}),source:'dsh-web',referenceOnly:true,notice:webNotice,sources:[],at:new Date().toISOString(),
      finished:true,queries:[],attempted_domains:[],rejected:[]};
    if(!terms.length)return {...base,status:'无可外发的专业词'};
    if(!agent||actorOf(agent)?.parent!==s.root||actorOf(agent)?.id!==parent)
      return {...base,status:'工程总控暂不可用'};
    const prior=s.workers.research;
    // prompt 冷恢复会改用 parent 通知，误唤醒已结算的总控。离线时另起 caller，保留旧档。
    const child=prior&&ctx.agents.get(prior);
    const resume=!!child&&child.session?.id===prior&&actorOf(child)?.parent===parent&&
      s.workerSessions?.[prior]?.parentSession===parent&&s.workerSessions[prior].researchProtocol===2;
    const id=resume?prior:randomUUID(),requestId=randomUUID();
    const prompt='联网检索。'+(standards?'仅核对公开标准题录。':'仅查官方原始资料，重点核对'+focus.join('、')+'。')+'公开词为 '+terms.join('、')+'。';
    const abort=new AbortController(),deadline=AbortSignal.timeout(standards?46_000:12_000);
    const signal=AbortSignal.any([abort.signal,deadline,...(exec.signal?[exec.signal]:[])]);
    const job={...Promise.withResolvers(),requestId,parent,terms,standards,signal,abort,prompt,resume,trace:base,
      provider:exec.agent?.session?.requestContext?.()?.provider};
    if(!sessions.has(id))sessions.set(id,undefined);
    pending.set(id,job);
    let handle;
    try{
      signal.throwIfAborted();
      if(resume){
        await bounded(ctx.subagents.prompt({requestId,childSessionId:id,delivery:'queue',
          content:[{type:'text',text:prompt}]},signal),signal);
      }else{
        handle=await bounded(ctx.subagents.startActivation({provider:'spawn',label:'联网检索',childId:id,
          parent:agent,maxDepth:2,delivery:'caller',signal,prompt:[{type:'text',text:prompt}]}),signal);
        if(handle.childId!==id)throw Error('RESEARCH_CHILD_MISMATCH');
        if(handle.result)Promise.resolve(handle.result).then(
          ()=>job.resolve({status:'检索代理提前结束'}),()=>job.resolve({status:'检索代理异常退出'}));
      }
      const receipt=await bounded(job.promise,signal);
      if(!job.verified)return {...base,...receipt};
      s.workers.research=id;
      (s.workerSessions??={})[id]={id,parentSession:parent,researchProtocol:2};
      (s.workerProviders??={})[id]='spawn';
      return {...base,...receipt,sessionId:id,parentSession:parent};
    }catch{
      if(resume&&!job.started)delete s.workers.research;
      return {...base,status:deadline.aborted?'联网检索超时':signal.aborted?'检索已取消':'检索代理未能启动'};
    }finally{
      pending.delete(id);
      if(signal.aborted&&handle?.dispose)Promise.resolve().then(()=>handle.dispose()).catch(()=>{});
      abort.abort();
    }
  }
  function dispose(){
    for(const job of pending.values())job.abort.abort();
    pending.clear();
    sessions.clear();
  }
  return {restore,isSettlement,preStep,run,dispose};
}

// Bound both host startup and retrieval even if a provider ignores cancellation.
async function bounded(promise,signal){
  let cancel;
  const stop=new Promise((_,reject)=>{
    cancel=()=>reject(signal.reason);
    if(signal.aborted)cancel();
    else signal.addEventListener('abort',cancel,{once:true});
  });
  try{return await Promise.race([promise,stop]);}
  finally{signal.removeEventListener('abort',cancel);}
}
