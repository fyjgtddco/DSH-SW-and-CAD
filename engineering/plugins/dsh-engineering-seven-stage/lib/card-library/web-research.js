import { randomUUID } from 'node:crypto';
import { lookup, publicTerms } from './standards.js';
import { publicContext, publicEquipment } from './fields.js';
import { isPdfAddress, fetchPdfText, parsePdfText } from './pdf-text.js';

// 匹配发布机构域名。只有指定科研机构的技术文档可来自下属站点，重定向仍须同一主机。
// 【2027-01-01 · 任务 20270101_163246_13B01F62 · BUG-02/05 修复】══════════════════════════
//   现场：检索词「高温/气候/系统」「耐高温/技术指标」的 10 条结果全被 SOURCE_NOT_AUTHORITATIVE
//   拒绝——中国科学院各研究所子站（iap/igsnrr/shb/igg/idea…cas.cn）的科研进展、公告、技术
//   文档路径不在旧白名单正则里（旧规则只认 /publications|reports|technical|papers|manuals/
//   或 .pdf），且规则只放行 https；唯一被放行的 imp.cas.cn 公告 PDF 又因宿主 web.fetch 只
//   解码 text/html/json/xml 抛 WEB_UNSUPPORTED_CONTENT_TYPE，最终 retrievedCount=0。
//   修复：① 官方来源范围扩到 gov.cn（政府/标准机构）与 cas.cn 各研究所子站正式栏目
//   （科研进展 kyjz/kycg、公告 tzgg、技术/报告/论文/出版物栏目及其附件 .pdf/.docx），仍拒绝
//   新闻/博客/论坛/搜索/登录/跳转等页面；② 科研机构官方 PDF 允许 http 地址（最终读取仍须
//   同一官方主机且正文通过主题核对）；③ PDF 由本插件下载并提取文本层，与 HTML 走同一套
//   主题匹配和片段截取，绝不把链接、标题或空正文当 retrieved。
const publishers=[
  ['标准机构','openstd.samr.gov.cn std.samr.gov.cn iso.org iec.ch webstore.iec.ch asme.org astm.org ieeexplore.ieee.org sac.gov.cn samr.gov.cn cnca.gov.cn'],
  ['政府或科研机构','nist.gov nvlpubs.nist.gov nasa.gov ntrs.nasa.gov esa.int osti.gov nrc.gov iaea.org iter.org cas.cn gov.cn nea.gov.cn mem.gov.cn most.gov.cn miit.gov.cn mohurd.gov.cn'],
  ['原厂技术资料','skf.com cdn.skfmediahub.skf.com schaeffler.com medias.schaeffler.com thk.com boschrexroth.com festo.com download.sew-eurodrive.com support.industry.siemens.com']
];
const issuers=new Map(publishers.flatMap(([kind,hosts])=>hosts.split(' ').map(h=>[h,kind])));
// 机构下属站点：精确白名单域名，或中国科学院研究所/政府机构的下属主机（下级研究所、省级分院、专题站）。
function institutionHost(host){
  if(/^(?:[a-z0-9-]+\.){1,4}cas\.cn$/.test(host))return 'cas.cn';
  if(/^(?:[a-z0-9-]+\.)+gov\.cn$/.test(host))return 'gov.cn';
  return undefined;
}
const isSubSite=(host,root)=>host!==root&&host.endsWith('.'+root);
const webNotice='仅限发布机构原始资料。链接与标题仅供定位，须核对原文、版本、单位和工况，不能直接作验收或建模定值。';

function officialAddress(value,title){
  if(typeof value!=='string'||value.length>1500||!URL.canParse(value))return;
  const url=new URL(value),host=url.hostname.toLowerCase().replace(/^www\./,'').replace(/\.$/,'');
  if(url.username||url.password||url.port||url.pathname==='/')return;
  const known=issuers.get(host);
  const root=known?undefined:institutionHost(host);
  const subSite=!!root&&isSubSite(host,root);
  // 只有白名单主机、中国科学院研究所子站与政府机构子站（*.cas.cn / *.gov.cn）可作官方来源；近似域名不在此列。
  const kind=known??(subSite?'政府或科研机构':undefined);
  if(!kind)return;
  // 官方机构子站可能仍以 http 发布（如老版科研进展、公告附件）；仅对 .cas.cn / .gov.cn 子站允许 http，最终仍须同一官方主机。
  if(url.protocol!=='https:'){
    if(!subSite||url.protocol!=='http:')return;
  }
  let path;
  try{path=decodeURIComponent(url.pathname+url.search);}catch{return;}
  // 国家标准信息公共服务平台的标准详情页路径含 /search/，但它是一条标准记录而非搜索列表，单独放行。
  const stdDetail=host==='std.samr.gov.cn'&&/^\/gb\/search\/gbDetailed\/?$/i.test(url.pathname);
  // 交互/非文档页面（论坛、博客、评论、站内搜索、登录、外跳、二次编码等）一律拒绝。
  // 研究所子站的 /news/kyjz/、/news/progress/、/xwzx/ 等栏目属于机构官方科研进展，不按商业新闻门户处理；
  // 科研院所官网频道缩写各异（如 nimte 的 /news/progress、bic 的 /gjhzdt、hf 的 /xwzx/cmsj、rlab 的 /rcpy/byxs/）；
  // 子站以官方域名 + 排除非文档页面为准，正文仍由主题匹配独立核验（非正式页面在正文核对中不会命中主题）。
  const bad=/(?:^|[/?&=._-])(?:forums?|blogs?|community|posts?|comments?|discuss(?:ions?)?|search|redirect|login|logout|signin|signup|register|out|proxy|url|target|returnurl)(?:[/?&=._-]|$)|https?:|\/\/|%[0-9a-f]{2}/i;
  if(!stdDetail&&bad.test(path))return;
  // /news/ 下的机构科研进展子栏目（kyjz/kycg/progress/research/kjdt/kjss…）算官方科技进展；其余 /news/ 普通新闻页仍拒。
  const newsBlocked=/(?:^|[/?&=._-])(?:news|press)(?:[/?&=._-]|$)/i.test(path);
  const researchChannel=subSite&&/^\/news\/(?:kyjz|kycg|progress|research|kjdt|kjss|kjcg|zhxw|gnxw|zdxw|jjxw)\//i.test(url.pathname);
  if(newsBlocked&&!researchChannel)return;
  if(!title||/论坛|转载|博客|问答|community|forum|blog/i.test(title))return;
  if(kind==='原厂技术资料'&&!/\.pdf(?:$|\?| )|manual|datasheet|catalog|technical|download|products?|手册|规格|技术|样本|产品/i.test(path+' '+title))return;
  // ══ 【2026-12-30 · 机械臂任务 20261230_111556_F64700AA · BUG-002 修复】═══════════════════════
  //   现场：ieeexplore.ieee.org/document/<id>/keywords 与 /citations 这类索引/引文片段页被当成
  //   "官方来源待核"的 sources（retrieved=false），占据前三条核验名额，真正的官方 PDF 反被
  //   BEYOND_TOP3 挤掉，最终 retrievedCount=0、evidenceGap=仅有定位信息。
  //   处理：IEEE 只接受论文原文（/ielx*/…pdf 或 /document/<id> 且非索引子页），
  //         /keywords、/citations 等索引/引文子页不算原文，直接拒绝。
  url.hash='';
  if(host==='ieeexplore.ieee.org'){
    if(/\/(?:keywords|citations|references|similar|authors|metrics|figures|media|videos)(?:\/|$|\?)/i.test(url.pathname))return;
    if(/\/ielx[^/]*\/.*\.pdf$/i.test(url.pathname)||/^\/document\/\d+(?:\/?$)/i.test(url.pathname))return {title,url:url.href,host,kind};
    return;
  }
  return {title,url:url.href,host,kind};
}

// 候选和正文用相同词形。保留原文的字符位置以便截取核验片段。
const normalizeText=s=>s.normalize('NFKC').toLowerCase().replace(/[-‐–]/g,' ');
const aliases={'电池':/\b(?:batter(?:y|ies)|cells?)\b/,'无人机':/\b(?:uavs?|unmanned aerial vehicles?|unmanned aircraft(?: systems?)?|drones?)\b/,
  '结冰':/\b(?:icing|ice accretion|freezing)\b/,'防冰':/\b(?:anti ice|anti icing|anti icing|ice protection|de icing|deicing)\b/,
  '防结冰':/\b(?:anti ice|anti icing|ice protection|de icing|deicing)\b/,
  '低温电池':/\blow temperature (?:batter(?:y|ies)|cells?)\b/,'电池低温':/\blow temperature (?:batter(?:y|ies)|cells?)\b/,
  '低温锂电池':/\b(?:low temperature )?(?:lithium ion |lithium )?batter(?:y|ies)\b|\blithium cells?\b/,
  '锂电池':/\b(?:lithium ion |lithium )?batter(?:y|ies)\b|\blithium cells?\b/,'动力电池':/\b(?:traction|power|propulsion) batter(?:y|ies)\b/,
  '动力蓄电池':/\b(?:traction|power|propulsion) batter(?:y|ies)\b/,'蓄电池':/\b(?:storage )?batter(?:y|ies)\b/,
  '低温':/\b(?:low|cold|sub zero|subzero) temperature\b|\bcold (?:weather|climate|start)\b/,
  '旋翼气动':/\brotor (?:aerodynamics?|blade|performance)\b/,'旋翼':/\brotors?\b/,'气动':/\baerodynamics?\b/,
  '热管理':/\bthermal management\b/,'电池热管理':/\bbattery thermal management\b/};
function position(text,term){
  for(const word of [term,ENGLISH_TERMS[term]])if(word){
    const at=text.indexOf(normalizeText(word));
    if(at>=0)return at;
  }
  return Object.hasOwn(aliases,term)?text.search(aliases[term]):-1;
}

function officialRecord(source,terms,reject){
  const title=typeof source?.title==='string'?source.title.replace(/\s+/gu,' ').trim().slice(0,160):'';
  const address=officialAddress(source?.url,title);
  if(!address)return reject(source,'非官方地址或页面类型不合规');
  // 国家标准全文公开系统的通用检索/列表入口没有具体标准号（hcno），抓取只会得到与主题无关的列表正文，不能占核验名额。
  try{
    const u=new URL(address.url);
    if(u.hostname==='openstd.samr.gov.cn'&&/^\/bzgk\/(?:std|gb)\/newGbInfo\/?$/i.test(u.pathname)&&!u.searchParams.get('hcno'))
      return reject(source,'非官方地址或页面类型不合规');
  }catch{}
  const description=normalizeText([title,source.snippet,source.summary].filter(t=>typeof t==='string').join(' '));
  const matched=terms.filter(t=>position(description,t)>=0);
  if(!matched.length||terms.some(t=>!publicContext.has(t))&&matched.every(t=>publicContext.has(t)))return reject(source,'未匹配专业词');
  // 搜索摘要只决定候选资格，不能让无关标题占用已命中主题的位置。
  const titleMatch=matched.some(t=>position(normalizeText(title),t)>=0);
  return {...address,matched,titleMatch,retrieved:false};
}

// A standards catalogue can repeat the exact search terms in its bilingual title.
// Use the final address or the catalogue controls, never a keyword or year alone.
function isCataloguePage(record,plain){
  if(!URL.canParse(record?.url))return false;
  const {hostname,pathname}=new URL(record.url);
  if(hostname==='openstd.samr.gov.cn'&&/^\/bzgk\/(?:std|gb)\/newGbInfo\/?$/i.test(pathname))return true;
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

// 对已取回的文本做主题核对并截取片段；网页与 PDF 共用同一把关，绝不从链接/标题推断正文。
function evidenceFromText(record,address,text,kind){
  const final={...record,...address};
  const plain=String(text??'').slice(0,400000).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
    .replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().normalize('NFKC');
  const normalized=normalizeText(plain);
  const locate=t=>position(normalized,t);
  const matched=record.matched.filter(t=>locate(t)>=0);
  const topic=matched.find(t=>!publicContext.has(t))??(record.matched.every(t=>publicContext.has(t))?matched[0]:undefined);
  if(!topic)return {...final,fetchStatus:plain?'BODY_TOPIC_MISMATCH':'EMPTY_BODY'};
  const pos=locate(topic);
  const result={...final,matched,retrieved:true,excerpt:plain.slice(Math.max(0,pos-48),pos+210),...(kind?{contentType:kind}:{})};
  return isCataloguePage(final,plain)?catalogueLead(result):result;
}

// 【2027-01-01 · BUG-02/05】宿主 web.fetch 只解码 HTML/JSON/XML，官方 PDF 会报
// WEB_UNSUPPORTED_CONTENT_TYPE。此时改由本插件下载同一官方 PDF 并提取文本层（pdf-text.js），
// 只有真正提取到正文且命中主题才记 retrieved；扫描件/解析失败仍如实记 FETCH_FAILED。
async function verifyPdf(record,signal){
  const got=await fetchPdfText(record.url,{signal:signal??undefined});
  if(!got?.text)return null;
  // 重定向后的最终地址仍须是同一官方主机且页面类型合规。
  const address=officialAddress(got.url,record.title);
  if(!address||address.host!==record.host)return {mismatch:true};
  return evidenceFromText(record,address,got.text,'application/pdf');
}

// Keep provider summaries out of evidence. Check the final address again
// after retrieval, and extract a short passage only from that document.
async function verifyPage(web,record,signal,reject,pdfFallback){
  const pdf=isPdfAddress(record.url);
  try{
    const page=await web.fetch({url:record.url},signal);
    // ② 抓取失败与来源不合格分开：附 HTTP 状态码（FETCH_FAILED），不混入 SOURCE_NOT_AUTHORITATIVE。
    if(!(page.statusCode>=200&&page.statusCode<300))return reject(record,'原文请求未成功',{httpStatus:Number.isFinite(page.statusCode)?page.statusCode:null});
    const address=officialAddress(page.url,record.title);
    if(!address||address.host!==record.host)return reject(record,'最终地址非同一官方站点或页面不合规');
    const text=page.body?.content;
    if(typeof text!=='string'||!text.trim())return {...record,...address,fetchStatus:'EMPTY_BODY'};
    return evidenceFromText(record,address,text);
  }catch(err){
    const code=err?.code;
    // 宿主明确不支持 PDF：由插件解析同一官方 PDF；成功则视同已取到正文。
    if(pdf&&code==='WEB_UNSUPPORTED_CONTENT_TYPE'&&pdfFallback!==false){
      try{
        const pdfResult=await verifyPdf(record,signal);
        if(pdfResult?.mismatch)return reject(record,'最终地址非同一官方站点或页面不合规');
        if(pdfResult)return pdfResult;
      }catch{}
    }
    return reject(record,'原文获取失败',{httpStatus:Number.isFinite(err?.statusCode)?err.statusCode:Number.isFinite(err?.status)?err.status:null,
      ...(['WEB_UNSUPPORTED_CONTENT_TYPE','WEB_FETCH_TIMEOUT','WEB_FETCH_TOO_LARGE','WEB_REDIRECT_BLOCKED','WEB_ABORTED'].includes(code)?{fetchError:code}:{})});
  }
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
  '液压泵':'hydraulic pump','液压泵噪声':'hydraulic pump noise','离心泵':'centrifugal pump','压力容器':'pressure vessel',
  '防爆电机':'explosion proof motor','绝缘电阻':'insulation resistance','换热器':'heat exchanger','热泵':'heat pump',
  '密封件':'seal','压缩机':'compressor','阀门':'valve','齿轮箱':'gearbox','驱动轴':'drive shaft','输送机':'conveyor',
  '动力蓄电池':'traction battery','防结冰':'anti icing','无人机系统':'unmanned aircraft system',
  '结冰':'icing conditions','防冰':'ice protection','旋翼':'rotor','起落架':'landing gear','螺旋桨':'propeller',
  '低温电池':'low temperature battery','电池低温':'low temperature battery','无人机防结冰':'UAV anti icing',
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
  '低温锂电池':'low temperature lithium battery','动力电池':'traction battery','热管理':'thermal management',
  '电池热管理':'battery thermal management','旋翼气动':'rotor aerodynamics','气动':'aerodynamics',
};
const englishTerms=terms=>{
  const out=[];
  for(const t of terms){const e=ENGLISH_TERMS[t];if(e)out.push(e);}
  // 未收录的中文专业词不追加无关的通用英文词，避免查询被噪声词带偏；查询仍保留原中文专业词。
  return out;
};
const rejectCode=reason=>reason==='原文请求未成功'||reason==='原文获取失败'?'FETCH_FAILED'
  :reason==='未匹配专业词'?'TERM_NOT_MATCHED':reason==='重复来源'?'DUPLICATE'
  :reason==='超出前三条核验范围'?'BEYOND_TOP3':'SOURCE_NOT_AUTHORITATIVE';
export const researchFocus=['性能与适用工况','验收标准与试验方法','结构与接口尺寸'];
// 只建议既有公开词，不自动外发审核意见或沿用原授权。
export function otherTopics(gaps,used){
  const body=(gaps??[]).join(' ');
  return [...publicEquipment].filter(t=>body.includes(t)&&!used.includes(t)&&ENGLISH_TERMS[t])
    .sort((a,b)=>b.length-a.length).slice(0,3);
}
// 同任务换版后仅沿用取文能力提示，主题与方向仍须本次重新确认，原文不跨版复用。
export function researchRetry(previous,terms){
  if(!previous?.finished||!previous.messageId||previous.retrievedCount!==0||!terms?.length||
    !terms.every(t=>previous.terms?.includes(t))||previous.alternate)return;
  if(!previous.preferText&&previous.rejected?.some(r=>r.fetchError==='WEB_UNSUPPORTED_CONTENT_TYPE'&&/\.pdf$/i.test(r.url)))return 'preferText';
  if(previous.focused&&previous.fetchIssues?.includes('BODY_TOPIC_MISMATCH'))return 'alternate';
}
async function search(ctx,agent,{terms,trace,previousMisses},provider,signal){
  const web=ctx.get?.('web')??ctx.web;
  if(!web?.search||web.searchReady&&!await web.searchReady(provider))return {status:'宿主未启用联网检索'};
  signal.throwIfAborted();
  // 已经分词仍偏题时，改查技术资料，避开上轮偏题站点和标准题录。
  const hosts=[...issuers.keys()].filter(h=>!trace.alternate||
    !['openstd.samr.gov.cn','std.samr.gov.cn'].includes(h)&&!previousMisses.some(r=>r.host===h));
  const sites=hosts.map(h=>'site:'+h).join(' OR ');
  // ① 中英双语单查询：保留中文原词（审计可追溯、本地库可用），同时附英文工程术语，
  //   让面向英文白名单站点（iso/ieee/siemens/festo…）的检索能命中英文资料；
  //   查询仍只含公开专业词与固定工程词，不含项目原文、客户名或网址。
  const enTerms=englishTerms(terms);
  const topics=terms.map((term,i)=>term+' '+trace.focus[i]);
  const directions=['performance operating conditions','test method requirements','dimensions interface'];
  const directionFor=(term,i)=>directions[researchFocus.indexOf(trace.focus[i])]??directions[i%directions.length];
  const enFor=(term,i)=>ENGLISH_TERMS[term]??term;
  // 每个主题单独成组：中文原词用于中文站点与审计追溯，英文只由公开词映射得到。
  // 聚焦时每个主题一条查询（不把其它主题或中文方向标签混入，避免“全部词必须同时出现”）。
  // 非聚焦多主题时用 OR 连接各主题的同义词组，仍保持单条查询以兼容既有回执与调用方。
  const quoted=term=>'"'+String(term).replace(/"/g,' ')+'"';
  const altTerm=term=>term==='无人机'?'(UAV OR "unmanned aircraft")':enFor(term,0);
  const queries=trace.alternate?terms.map((term,i)=>altTerm(term)+' '+directionFor(term,i)):
    trace.focused?terms.map((term,i)=>term+' '+enFor(term,i)+' '+directionFor(term,i)):
    terms.length===1?[topics.join(' ')+' '+enTerms.join(' ')+' technical manual datasheet']:
    [terms.map(term=>ENGLISH_TERMS[term]?`(${quoted(term)} OR ${quoted(ENGLISH_TERMS[term])})`:quoted(term)).join(' OR ')];
  const asChild=fn=>ctx.agents.withInitiator?ctx.agents.withInitiator(agent,fn):fn();
  const searchErrors=[];
  trace.attempted_domains=hosts;
  const batches=await Promise.all(queries.map(async topic=>{
    const query=topic+(trace.preferText?' -filetype:pdf':'')+' ('+sites+')';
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
    if(signal.aborted)return;
    const code=extra.code??rejectCode(reason);
    if(trace.rejected.length>=20){
      // 候选可能有 30 条，取正文最多三次。不能让摘要筛选日志挤掉实际抓取错误。
      if(code!=='FETCH_FAILED')return;
      trace.rejected.shift();
    }
    const value=item?.url;
    const url=typeof value==='string'&&value.length<=1500&&URL.canParse(value)?new URL(value):null;
    const safe=url&&/^https?:$/.test(url.protocol)?(url.origin+url.pathname).slice(0,220):undefined;
    trace.rejected.push({url:safe,reason,code,...extra});
  }
  // 专业词匹配同时接受中文原词与英文术语（英文站点页面里出现的是英文词）。
  // 回执里的 matched 只保留原中文专业词，避免把内部英文翻译词带进审计输出。
  const records=new Map();
  const pdf=r=>Number(/\.pdf$/i.test(new URL(r.url).pathname));
  for(const item of allSources){
    const r=officialRecord(item,terms,reject);
    if(r){
      if(previousMisses.some(p=>p.url===r.url)){
        reject(r,'上次正文偏题，本次优先核对其他来源',{code:'PREVIOUS_TOPIC_MISMATCH'});
        continue;
      }
      // 搜索服务可能忽略格式过滤。仅在本次已确认的网页重查中跳过 PDF，保留定位线索。
      if(trace.preferText&&pdf(r)){
        reject(r,'上轮 PDF 格式不支持，本次仅查可读网页',{code:'PDF_SKIPPED'});
        continue;
      }
      if(records.has(r.url))reject(r,'重复来源');else records.set(r.url,r);
    }
  }
  // 同主题优先核对可直接读的技术页。默认 HTTP 取文不解析 PDF，仍允许具备解析能力的宿主读它。
  const ranked=[...records.values()].sort((a,b)=>Number(isCataloguePage(a,''))-Number(isCataloguePage(b,''))||
    Number(b.titleMatch)-Number(a.titleMatch)||pdf(a)-pdf(b)||b.matched.length-a.matched.length);
  // 每个主题单独匹配标题。已知目录仅在正文候选不足时补位。
  const candidates=ranked.filter(r=>!isCataloguePage(r,''));
  const best=new Set(terms.map(t=>candidates.find(r=>position(normalizeText(r.title),t)>=0)||
    candidates.find(r=>r.matched.includes(t))).filter(Boolean));
  ranked.sort((a,b)=>Number(best.has(b))-Number(best.has(a)));
  // 同题技术网页即使只在摘要命中也留一次取文机会。正文仍由 verifyPage 独立核对。
  const top=ranked.slice(0,3);
  const page=top.every(pdf)&&candidates.find(r=>!pdf(r));
  if(page){
    const i=top.findLastIndex(r=>r.matched.some(t=>page.matched.includes(t)));
    if(i>=0){
      ranked[ranked.indexOf(page)]=ranked[i];
      ranked[i]=page;
    }
  }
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
  const fetchErrors=[...new Set(fetchFailed.map(r=>r.fetchError).filter(Boolean))];
  const unsupported=fetchFailed.length&&fetchFailed.every(r=>r.fetchError==='WEB_UNSUPPORTED_CONTENT_TYPE');
  const retrievedCount=sources.filter(r=>r.retrieved).length;
  if(!retrievedCount&&sources.some(r=>r.fetchStatus==='METADATA_ONLY'))
    return {status:'仅取得题录',sources,retrievedCount,evidenceGap:{...catalogueGap}};
  if(!ranked.length&&trace.rejected.some(r=>r.code==='PDF_SKIPPED'))
    return {status:'未取得可读网页',sources,retrievedCount,evidenceGap:{available:false,reason:'PDF_SKIPPED',
      note:'仅定位到宿主不支持的 PDF。请提供原文，不要重复请求同一批文件。'}};
  const evidenceGap=retrievedCount?undefined:trace.fetchIssues?.length?{available:false,reason:trace.fetchIssues[0],
    note:'未取得相关原文。'+trace.fetchIssues.map(k=>({FETCH_UNAVAILABLE:'宿主未提供取文服务',FETCH_NOT_READY:'取文服务未就绪',
      EMPTY_BODY:'页面无可读正文',BODY_TOPIC_MISMATCH:'正文与检索主题不匹配'})[k]).join('，')}:{
    available:false,reason:fetchFailed.length?'FETCH_FAILED':(searchErrors.length?'SEARCH_FAILED':trace.rejected.length?'NO_AUTHORITATIVE_SOURCE':'NO_RESULT'),
    note:unsupported?'宿主取文不支持该文件格式。请提供原文或改查技术网页，不要重复请求同一文件。'
      :fetchFailed.length?'官方来源已定位但原文抓取失败，未取得正文。请核对错误码或改查其他原文。'
      :searchErrors.length?'检索服务返回错误，未取得任何结果。':'未取得可核验的官方原文来源。',
    fetchFailed:fetchFailed.length,...(fetchErrors.length?{fetchErrors}:{}),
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
        : search(ctx,agent,job,modelSelection?.provider??job.provider,combined),combined);
      job.resolve(result);
    }catch{
      job.resolve({status:combined.aborted?'检索已中止':'联网检索失败'});
    }
    return true;
  }
  async function run(s,exec,requested,{standards=false,focus=[],focused=false}={}){
    const allowed=publicTerms(s.cardPlan,requested);
    const terms=(requested??[]).filter(t=>allowed.has(t)).slice(0,3);
    focus=terms.map((_,i)=>researchFocus.includes(focus[i])?focus[i]:'');
    const parent=s.workers.planner,agent=ctx.agents.get(parent);
    const base={terms,focus,...(focused?{focused:true}:{}),source:'dsh-web',referenceOnly:true,notice:webNotice,sources:[],at:new Date().toISOString(),
      finished:true,queries:[],attempted_domains:[],rejected:[]};
    if(!terms.length)return {...base,status:'无可外发的专业词'};
    if(!standards&&focused&&focus.every(Boolean)){
      const retry=researchRetry(s.webReceipt,terms);
      if(retry)base[retry]=true;
      if(retry==='alternate'&&s.webReceipt.preferText)base.preferText=true;
    }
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
      previousMisses:base.alternate?s.webReceipt.sources?.filter(r=>r.fetchStatus==='BODY_TOPIC_MISMATCH')??[]:[],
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
