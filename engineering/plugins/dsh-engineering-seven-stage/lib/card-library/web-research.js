import { randomUUID } from 'node:crypto';
import { publicTerms } from './standards.js';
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
  url.hash='';
  return {title,url:url.href,host,kind};
}

function officialRecord(source,terms,reject){
  const title=typeof source?.title==='string'?source.title.replace(/\s+/gu,' ').trim().slice(0,160):'';
  const address=officialAddress(source?.url,title);
  if(!address)return reject(source,'非官方地址或页面类型不合规');
  const description=[title,source.snippet,source.summary].filter(t=>typeof t==='string').join(' ').normalize('NFKC').toLowerCase();
  const matched=terms.filter(t=>description.includes(t.toLowerCase()));
  if(!matched.length||terms.some(t=>!publicContext.has(t))&&matched.every(t=>publicContext.has(t)))return reject(source,'未匹配专业词');
  return {...address,matched,retrieved:false};
}

// Keep provider summaries out of evidence. Check the final address again
// after retrieval, and extract a short passage only from that document.
async function verifyPage(web,record,signal,reject){
  try{
    const page=await web.fetch({url:record.url},signal);
    if(!(page.statusCode>=200&&page.statusCode<300))return reject(record,'原文请求未成功');
    const address=officialAddress(page.url,record.title);
    if(!address||address.host!==record.host)return reject(record,'最终地址非同一官方站点或页面不合规');
    const final={...record,...address};
    const text=page.body?.content;
    if(typeof text!=='string'||!text.trim())return final;
    const plain=text.slice(0,400000).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
      .replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
    const normalized=plain.toLowerCase();
    const topics=record.matched.filter(t=>!publicContext.has(t));
    const pos=(topics.length?topics:record.matched).map(t=>normalized.indexOf(t.toLowerCase())).find(i=>i>=0);
    if(pos==null)return final;
    return {...final,retrieved:true,excerpt:plain.slice(Math.max(0,pos-28),pos+90)};
  }catch{return reject(record,'原文获取失败');}
}

async function search(ctx,agent,terms,provider,signal,trace){
  const web=ctx.get?.('web')??ctx.web;
  if(!web?.search||web.searchReady&&!await web.searchReady(provider))return {status:'宿主未启用联网检索'};
  signal.throwIfAborted();
  const sites=[...issuers.keys()].map(h=>'site:'+h).join(' OR ');
  const query=terms.join(' ')+' 机械设计 结构 接口 尺寸 技术手册 ('+sites+')';
  const asChild=fn=>ctx.agents.withInitiator?ctx.agents.withInitiator(agent,fn):fn();
  const result=await asChild(()=>{
    signal.throwIfAborted();
    trace.queries.push(query);
    trace.attempted_domains=[...issuers.keys()]; // 检索域过滤器，并非逐站访问记录。
    return web.search({query,maxResults:10,...(provider?{llmProvider:provider}:{})},signal);
  });
  trace.resultCount=result?.sources?.length??0;
  // 只保留去凭据、查询参数和锚点的定位信息，绝不回显摘要、异常原文或无效地址。
  function reject(item,reason){
    if(trace.rejected.length>=10||signal.aborted)return;
    const value=item?.url;
    const url=typeof value==='string'&&value.length<=1500&&URL.canParse(value)?new URL(value):null;
    const safe=url&&/^https?:$/.test(url.protocol)?(url.origin+url.pathname).slice(0,220):undefined;
    trace.rejected.push({url:safe,reason});
  }
  const records=new Map();
  for(const item of result?.sources??[]){
    const r=officialRecord(item,terms,reject);
    if(r&&records.has(r.url))reject(r,'重复来源');
    else if(r)records.set(r.url,r);
  }
  const ranked=[...records.values()].sort((a,b)=>b.matched.length-a.matched.length);
  for(const r of ranked.slice(3))reject(r,'超出前三条核验范围');
  let sources=ranked.slice(0,3);
  if(sources.length&&web.fetch&&(!web.fetchReady||await web.fetchReady(provider))){
    const pages=await Promise.all(sources.map(r=>asChild(()=>verifyPage(web,r,signal,reject))));
    sources=[...new Map(pages.filter(Boolean).map(r=>[r.url,r])).values()];
  }
  return {status:sources.length?'官方来源待核':'未找到合格的官方来源',sources};
}

// The local spawn creates a real DSH child session and catalog entry. Its
// pre-step performs the one bounded search and consumes the message before
// any model turn. It never obtains the project packet or submission tools.
export function createWebResearch(ctx,actorOf){
  const sessions=new Set(),pending=new Map();
  function restore(id){if(id)sessions.add(id);}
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
    const combined=signal?AbortSignal.any([job.signal,signal]):job.signal;
    try{
      combined.throwIfAborted();
      // 宿主已把指令记录在 inbox。pre-step 时尚无 system/message，
      // 此处手写 user/message 会抢占 V4 必须保留的首条系统消息位置。
      const result=await bounded(search(ctx,agent,job.terms,modelSelection?.provider??job.provider,combined,job.trace),combined);
      job.resolve(result);
    }catch{
      job.resolve({status:combined.aborted?'检索已中止':'联网检索失败'});
    }
    return true;
  }
  async function run(s,exec){
    const allowed=publicTerms(s.cardPlan);
    const terms=s.cardPlan.selectionOptimization.webSearch.terms.filter(t=>allowed.has(t)).slice(0,3);
    const parent=s.workers.planner,agent=ctx.agents.get(parent);
    const base={terms,source:'dsh-web',referenceOnly:true,notice:webNotice,sources:[],at:new Date().toISOString(),
      finished:true,queries:[],attempted_domains:[],rejected:[]};
    if(!terms.length)return {...base,status:'无可外发的专业词'};
    if(!agent||actorOf(agent)?.parent!==s.root||actorOf(agent)?.id!==parent)
      return {...base,status:'工程总控暂不可用'};
    const prior=s.workers.research;
    // 旧版检索会话可能已有不可重放的首条消息。保留归档，另起干净会话。
    const resume=!!prior&&s.workerSessions?.[prior]?.parentSession===parent&&s.workerSessions[prior].researchProtocol===2;
    const id=resume?prior:randomUUID(),requestId=randomUUID();
    const prompt='联网检索。仅查标准发布机构、政府科研机构或原厂技术资料，返回原始来源。公开词为 '+terms.join('、')+'。';
    const abort=new AbortController(),deadline=AbortSignal.timeout(12_000);
    const signal=AbortSignal.any([abort.signal,deadline,...(exec.signal?[exec.signal]:[])]);
    const job={...Promise.withResolvers(),requestId,parent,terms,signal,abort,prompt,resume,trace:base,
      provider:exec.agent?.session?.requestContext?.()?.provider};
    sessions.add(id);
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
  return {restore,preStep,run,dispose};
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
