import {fieldNeeds,refineScope,scopeText,spaceEnvironment,modelSearchTerms,wheelRail,wholeTerm,serviceTool,MATERIAL_OPTIONS} from './fields.js';
import {cardEligibility,cardInputGuide,planEngineeringCoverage,scopeFacts} from './engineering-coverage.js';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveCardIndexDir, cardReader, parseCardMarkdown } from './card-package.js';

const json = name => JSON.parse(readFileSync(new URL(name,import.meta.url),'utf8'));
export const prompts = json('角色提示词.json');
const pins = json('原卡边界.json');
// 单段正文的机械校验清单只授权审读，不能自动签发或替代验收。
const bodies = json('逐卡正文校验.json');
// ══ 【2026-12-23 · BUG-002 修复】专家卡「可读」判定必须同时认「原卡边界核定」的 21 张卡 ══
//   现场（task 20261223_174157_2462AEBA）：search_cards 显示 V5-C01-010、V5-C01-014 为 readable=false；
//   read_cards 读取已选卡 V5-C01-015 返回 CARD_REVIEW_UNAVAILABLE，总控与 Design 无法复核原卡正文，
//   审核记录只能标「待核卡面说明（非阻断项）」靠间接证据通过。
//   根因：canInspect 只查 逐卡正文校验.json（重新分类版里 6090 张通过单段机械校验的正文）；
//   而 V5-C01-010/014/015 等 21 张是原卡边界.json 逐张锁定起止行、修订行与 sha256 的已核定卡，
//   fullCard() 对它们本就能按 pin 读出完整正文（已实测 4 张全部可读且哈希吻合），
//   但 search_cards 的 readable 字段与 read_cards 的准入都只认 canInspect → 被判不可读、被拒。
//   修复：canInspect = 在正文校验清单里 或 在原卡边界核定清单里（且该卡不是暂停卡）。
//   注意：仍须以 catalog() 加载成功为前提（未下载卡包时 catalog() 抛 CARD_INDEX_NOT_FOUND），
//   这里保持纯函数判定，不提前触发加载；暂停卡由调用方/ fullCard 拦截。
export const canInspect=id=>Object.hasOwn(bodies,id) || Object.hasOwn(pins,id);
export const cardVersion=id=>pins[id]?.sha256??bodies[id]?.[1];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// ══ 【2026-12-19 · 专家卡唯一数据源：弹窗下载的专家卡包】══════════════════════════════
// 只认工程模式首次启动弹窗第 2 步下载并解压到插件目录的 dsh-sw-and-cad-card：
//   <卡包>/数据与核对/{全卡.jsonl,关系.jsonl,复核线索.json,验证报告.json}
//   <卡包>/逐卡/<层级>/第N卷/<卡号>.md（单卡 Markdown，含原卡正文与修订行）
// 不再读桌面「机械设计专家卡_7781张_*」、不再读原文 Z:/可、不再回退到本包 lib/card-library/data，
// 也不再接受 DSH_CARD_INDEX_DIR / DSH_CARD_SOURCE_DIR 覆盖。未下载 → catalog()/fullCard() 抛错，
// 图鉴路由则返回空白态（installed:false）。
// 索引仍逐个校验哈希与统计（7781 张等）后才启用；逐卡正文仍校验 pin.sha256。
const INDEX_FILES = ['全卡.jsonl','关系.jsonl','复核线索.json','验证报告.json'];
const INDEX_SETS = {
  // 重新分类版（ChatGPT 恢复，桌面「机械设计专家卡_7781张_重新分类\数据与核对」）
  reclassified: {
    dirs: ['机械设计专家卡_7781张_重新分类'],
    hashes: {
      '全卡.jsonl':'3175E2CD4F4BE121C1A6960C0B667791F452941E5CFCA6B6E0B6CB51D0DD4E31',
      '关系.jsonl':'652B81F0E96AF661A62B52D67E016F5A6740A4F8131F3CB83ED79B5FA23EB4FB',
      '复核线索.json':'6B3A803FA0E1237F2C6E1068935CD382268DFFC9118809F6DBF7141A37BAB3D0',
      '验证报告.json':'1B9F9DAC24133B5ADB40DE5A6724ABC4113775509D75E503B94D9001AA66C205'
    },
    expect: { cards:7781, base:2221, need:5560, relations:19097, prerequisites:5017, paused:99, cycles:28, unresolved:255 }
  },
  // 旧分类版（作者原桌面目录，仍保留作兼容）
  legacy: {
    dirs: ['机械设计专家卡_7781张_分类与依赖'],
    hashes: {
      '全卡.jsonl':'D766AC7F80D424078E1E2EAFDA5A789D1AE7C40625F0F5F42D8EE19F0BEE92BC',
      '关系.jsonl':'4DCC676987F7F50D98C832F0031F5B981863A2832807FE52E170A3AD1CB2F191',
      '复核线索.json':'6B3A803FA0E1237F2C6E1068935CD382268DFFC9118809F6DBF7141A37BAB3D0',
      '验证报告.json':'3DEF44A306C423F9B73CEAD2D0152684A33BD3E541FF45AEBEA3342665AD9E70'
    },
    expect: { cards:7781, base:2221, need:5560, relations:19095, prerequisites:5015, paused:73, cycles:28, unresolved:255 }
  }
};
const layers = ['基础原则','按需设计'];
const prerequisites = new Set(['前置字段','条件前置']);
// 【2026-12-22 · BUG-002 修复】第三参数 hint 原样随错误抛出：routing.js 等调用方的修正提示
//   此前被这里静默丢弃，worker 只能看到裸错误码（如 CARD_DESIGN_DERIVATION_REQUIRED）反复盲猜。
//   error 文案保持原样以兼容既有断言；hint 由工具回执/状态 lastReject 单独回传。
export function requireCard(ok,code,hint) {
  if (!ok) { const error=Error(code); if (hint) error.hint=hint; throw error; }
}

/** 列出候选索引目录（导出供测试）。只认弹窗下载的专家卡包内「数据与核对」。 */
export function cardIndexCandidates() {
  const dir = resolveCardIndexDir();
  return dir ? [dir] : [];
}

let cached;
export function catalog() {
  if (cached) return cached;
  const tried = [];
  for (const folder of cardIndexCandidates()) {
    if (!INDEX_FILES.every(f=>existsSync(join(folder,f)))) { tried.push(folder+' (缺少索引文件)'); continue; }
    let picked=null, loaded=null;
    for (const [name,set] of Object.entries(INDEX_SETS)) {
      try {
        const data={};
        for (const f of INDEX_FILES) {
          const bytes=readFileSync(join(folder,f));
          if (sha(bytes).toUpperCase()!==set.hashes[f]) throw Error('hash');
          const text=bytes.toString('utf8').replace(/^\uFEFF/,'');
          data[f]=f.endsWith('.jsonl') ? text.trim().split(/\r?\n/).map(line=>JSON.parse(line)) : JSON.parse(text);
        }
        picked=name; loaded=data; break;
      } catch (e) { tried.push(folder+' ['+name+': '+(e.code||e.message)+']'); }
    }
    if (!loaded) continue;
    const set=INDEX_SETS[picked];
    const rows=loaded['全卡.jsonl'], relations=loaded['关系.jsonl'], audit=loaded['复核线索.json'], report=loaded['验证报告.json'];
    const cards=new Map(rows.map(c=>[c.id,c]));
    const paused=new Set(rows.filter(c=>typeof c.use==='string' && c.use.startsWith('暂停')).map(c=>c.id));
    const unresolved=new Set(audit.编号未对齐.map(row=>row[0]));
    const cycles=new Set(audit.前置循环.flat());
    const edges=new Map();
    for (const r of relations) {
      if (!edges.has(r.owner)) edges.set(r.owner,[]);
      edges.get(r.owner).push(r);
    }
    const stats={cards:cards.size, ...Object.fromEntries(layers.map(layer=>[layer,rows.filter(c=>c.layer===layer).length])),
      relations:relations.length, prerequisites:relations.filter(r=>prerequisites.has(r.type)).length,
      paused:paused.size,cycles:audit.前置循环.length,unresolved:audit.编号未对齐.length};
    const exp=set.expect;
    requireCard(stats.cards===exp.cards && stats['基础原则']===exp.base && stats['按需设计']===exp.need &&
      stats.relations===exp.relations && stats.prerequisites===exp.prerequisites &&
      stats.paused===exp.paused && stats.cycles===exp.cycles && stats.unresolved===exp.unresolved &&
      report.Excel回读.全卡分类===cards.size && report.来源均有对应编号的关系===relations.length,
      'CARD_CATALOG_MISMATCH');
    cached={cards,stats,paused,cycles,unresolved,edges,audit,folder,format:picked};
    return cached;
  }
  throw Error('CARD_INDEX_NOT_FOUND: 找不到可用的专家卡索引（全卡.jsonl/关系.jsonl/复核线索.json/验证报告.json）。已查找：'+(tried.join('；')||'（无）')+'。专家卡只读取首次启动弹窗第 2 步下载到插件目录的专家卡包 dsh-sw-and-cad-card；尚未下载或下载不完整时请重新打开弹窗下载。');
}
// 只有逐段定位且内容版本吻合的正文可以进入工作包。索引、勘误和相邻段落绝不拼接。
export function fullCard(id,expanded=false,read=cardReader()) {
  const db=catalog(), row=db.cards.get(id);
  const digest=expanded && db.format==='reclassified' && canInspect(id) && bodies[id];
  const pin=pins[id] || (digest && {location:row?.locations.find(l=>l.includes('.md#L')&&!l.includes('速览')),
    end:digest[0],sha256:digest[1],revisionLines:[]});
  requireCard(row && !db.paused.has(id),'CARD_PAUSED_OR_UNKNOWN: '+id);
  requireCard(pin && row.locations.includes(pin.location),'CARD_BODY_UNREVIEWED: '+id);
  // 【2026-12-19】正文只从下载卡包的「逐卡/<层级>/第N卷/<卡号>.md」解析（不再读 Z:/可）。
  const md=read(id,row);
  requireCard(md,'CARD_BODY_NOT_IN_PACKAGE: '+id+'（专家卡包内缺少这张卡的逐卡 Markdown，请重新下载专家卡）');
  const parsed=parseCardMarkdown(md.raw);
  requireCard(parsed.hasBody && parsed.bodyLines.length>0,'CARD_BODY_NOT_IN_PACKAGE: '+id+'（逐卡 Markdown 没有原卡正文段）');
  const body=parsed.bodyLines;
  const revisions=pin.revisionLines.map(n=>parsed.byOriginalLine.get(n));
  requireCard(body[0]?.includes(id) && revisions.every(line=>typeof line==='string' && line.includes(id)),
    'CARD_BODY_VERSION_CHANGED: '+id+'（逐卡正文/修订行与锁定边界不一致）');
  requireCard(sha([...body,...revisions].join('\n'))===pin.sha256,'CARD_BODY_VERSION_CHANGED: '+id);
  return {id,layer:row.layer,title:row.title,location:pin.location,end:pin.end,sha256:pin.sha256,
    revisionLines:pin.revisionLines,revisions,body:body.join('\n'),status:row.status,
    evidence:'资料待独立复核，仅供设计推理，不得作为验收凭据'};
}

// 先找完整术语，再按标题和关键词命中度排序；保留完整卡号精确检索。
const generic=/^(?:大型|小型|高速|低速|精密|高精度|自动|连续|液体|中心|生产|断面|工件|平台|主机|全套|整套|整机|机械|设计|任务|工况|要求|条件|选择|方案|设备|系统|工作|使用|需要|确认|功能|过程|问题|计算|用于|工具|是否|进行|结构|可以|标准|对象|不能|一种|项目|其他|方法|已有|没有|根据|以及|本次|产品|不同|给出|采用|判断|相关|必须|确定|模型|参数|中文|输出|测试|范围|实际|说明|现场|未知|一个|所有|同时|下来|修好|所以|文字|完成|改变|区域|局部|工艺|作业|参数|通用|情况|中文|交流|机器|运动|执行|自由|帮我|演示|md)$/;
let dictionary;
const searchTopics=new Set();
const termsByInitial=new Map();
// A qualifier can refine a component match, but cannot identify that
// component on its own. Explicit short searches still work.
const qualifier=/^(?:子系统|分系统|综合|自动化|智能化|超临界|化学|工业|工程|工艺|机械式|生产线|成套|大型|超大型|机组|装置|机构|部件|构件|系统|单元|关键|多级|功能|加工|装备|精密|超精密|高压|低压|低温|高温|高速|超高速|高速精密|航空|船舶|船用|海上|海底|深海|空间|矿山|电力|铁路|港口|施工|车间)$/;
const operatingCondition=/^(?:高压|低压|高温|低温)$/;
function conditionFilter(source){
  const words=['高速','低速','高温','低温','高压','低压','重载','轻载','冲击载荷','频繁启停'].filter(t=>source.includes(t));
  const conflict=words.length&&new RegExp('(?:不宜用于|不适用于|不得用于|不推荐用于)(?:'+words.join('|')+')');
  const outdoor=/室外|户外|野外|水下|深海|海底|月面|深空|高空/.test(source)&&!/室内|楼宇|医院/.test(source);
  const mechanism=/起重机构|起升机构|卷扬机构|单一机构|单个机构/.test(source)&&!source.includes('整机');
  const upper=/上肢|肘关节|假肢臂/.test(source),lower=/下肢|踝关节|膝关节/.test(source);
  return card=>!!(conflict&&conflict.test(card.exclude)||outdoor&&/楼宇|室内|医院/.test(card.title)
    ||mechanism&&/整机工作级别/.test(card.title)
    ||upper!==lower&&(upper?/下肢|踝关节|膝关节/:/上肢|肘关节|假肢臂/).test(card.title));
}
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const weakCue=/^(?:自主|辅助|维护|维修|检修|保养|巡检|清洗|抢修|修复|状态|自动|智能|智能化|移动式|远程|模块|活动|作业|需要|操作|等级|级别|系列|移动|装置)$/;
function triggerEvidence(card,term){
  if(weakCue.test(term)||qualifier.test(term)||!card.trigger?.includes(term))return false;
  // Lists of examples in the trigger do not define the card's scope.
  return card.trigger.split(/[。；]/).some(line=>line.includes(term)&&!/^(?:例如|比如|如(?!果)|举例|示例)/.test(line.trim()));
}
const searchKey=s=>s.normalize('NFKC').toLowerCase().replace(/[\s·‐‑–—-]+/g,'');
const titles=new Map(),initials=new Array(65536),postings=new Map();
function indexInitial(code,card){
  const group=initials[code]??=[];
  if(group[group.length-1]!==card)group.push(card);
}
// Index possible starts of substring matches. Keep catalog order for ties.
function indexCard(card){
  const title=searchKey(card.title);
  titles.set(card.id,title);
  for(let i=0;i<title.length;i++)indexInitial(title.charCodeAt(i),card);
  const trigger=card.trigger??'';
  for(let i=0;i<trigger.length;i++)indexInitial(trigger.charCodeAt(i),card);
  for(const word of card.keywords)indexInitial(word.charCodeAt(0),card);
  indexInitial(card.id.charCodeAt(0),card);
}
function splitTitleMatch(title,key){
  if(key.length<4||key.length>16||!title.includes(key.slice(0,2)))return false;
  for(let n=2;n<=key.length-2;n++){
    const left=key.slice(0,n),right=key.slice(n),start=title.indexOf(left);
    if(start<0||generic.test(left)||generic.test(right))continue;
    const end=title.indexOf(right,start+n);
    if(end>=0&&end-start-n<=16)return true;
  }
  return false;
}
// Cache only matches in the immutable catalog. The project filter, evidence
// checks, scores and result ordering are always recomputed for the caller.
function termMatches(db,word,expanded){
  const cacheKey=(expanded?'expanded:':'literal:')+word;
  if(postings.has(cacheKey))return postings.get(cacheKey);
  const key=expanded?searchKey(word):word;
  const rows=[];
  // Raw IDs and keywords may start differently after normalization.
  const candidates=expanded&&word[0]===key[0]?initials[key.charCodeAt(0)]??[]:db.cards.values();
  for(const card of candidates){
    const title=expanded?titles.get(card.id):card.title;
    const weight=word===card.id?10000:
      !expanded&&card.keywords.includes(word)?4:
      key.length>=2&&title.includes(key)?(expanded?5:2):
      expanded&&splitTitleMatch(title,key)?3:
      expanded&&card.keywords.includes(word)?2:
      expanded&&word.length>=3&&card.trigger?.includes(word)?1:0;
    if(weight)rows.push([card,weight]);
  }
  if(postings.size>=384)postings.delete(postings.keys().next().value);
  postings.set(cacheKey,rows);
  return rows;
}
function expandTerms(terms,db){
  if(!dictionary){
    dictionary=new Set();
    for(const c of db.cards.values()){
      indexCard(c);
      // 索引词也含普通修饰语。自动推荐只取同时出现在卡名和适用条件里的公开关键词。
      for(const word of c.keywords)if(c.title.includes(word)&&triggerEvidence(c,word))searchTopics.add(word);
      for(const word of [...c.keywords,c.topic,c.domain]){
        if(typeof word!=='string'||word.length<2||word.length>24||generic.test(word)||dictionary.has(word))continue;
        dictionary.add(word);
        if(!termsByInitial.has(word[0]))termsByInitial.set(word[0],[]);
        termsByInitial.get(word[0]).push(word);
      }
    }
  }
  const corpus=terms.join(' ').slice(0,12000);
  const found=new Set(corpus.match(/[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+/g)?.map(x=>x.toUpperCase())??[]);
  const boundaries=new Set([corpus.length]);
  for(const {index,segment,isWordLike} of segmenter.segment(corpus)){
    boundaries.add(index);
    if(isWordLike && segment.length>=2 && !generic.test(segment) && !/^\d+$/.test(segment))found.add(segment);
  }
  // A dictionary substring may run from the end of one noun into
  // the next (齿轮 + 系统). Accept whole tokens and full compounds.
  for(const char of new Set(corpus))for(const word of termsByInitial.get(char)??[]){
    if(found.has(word)||/^[A-Za-z]+$/.test(word)&&!terms.includes(word))continue;
    for(let i=corpus.indexOf(word);i>=0;i=corpus.indexOf(word,i+1)){
      const end=i+word.length;
      if(word.endsWith('系')&&corpus[end]==='统')continue;
      // Segmenters may cut technical nouns (e.g. 密封/圈选/型).
      if(word.length===2&&(!boundaries.has(i)||!boundaries.has(end)))continue;
      found.add(word);
      break;
    }
  }
  for(const term of terms) if(typeof term==='string' && term.length>=2 && term.length<=20 && !generic.test(term))found.add(term.trim());
  const sorted=[...found].filter(x=>x.length>=2&&wholeTerm(corpus,x)&&(!qualifier.test(x)||operatingCondition.test(x)||terms.includes(x))).sort((a,b)=>b.length-a.length);
  return sorted.filter(x=>x.length>2 || !sorted.some(y=>y.length>2 && dictionary.has(y) && y.includes(x))).slice(0,64);
}

export function recall(terms,limit=8,expanded=false,hints=[],plan) {
  const db=catalog();
  if(expanded)terms=terms.map(t=>String(t).normalize('NFKC').trim());
  const words=expanded ? expandTerms(terms,db) : [...new Set(terms.flatMap(x=>String(x).split(/[，、。？！ ,;；\n]+/)).filter(w=>w.length>=2))];
  const source=expanded ? terms.join(' ') : '';
  const conditionConflict=conditionFilter(source);
  const conflicts=[
    [/隧道|掘进|盾构|\bTBM\b/i,/隧道式|隧道效应|隧道电流|隧道结/],
    [/风电|风力发电/,/汽轮|燃气轮|水轮|柴油/],
    [/水轮机|水轮发电|水力发电/,/风电|风力发电|汽轮|燃气轮|柴油/],
    [/泵组|涡轮泵|离心泵/,/变矩器|偶合器|双涡轮|分流式|外分流|内分流/],
    [/连铸|连续铸/,/铸钢件|铸钢.*选材|选材.*铸钢|铸钢.*回火|铸钢.*正火/],
    [/人形|仿人|足式|医疗|手术/,/喷砂|压铸|弧焊|冲压|喷涂|采摘|挤奶|插秧|剪羊毛/],
    [/水下|潜水器|潜艇|海底|深海/,/插秧|挤奶|采摘|楼宇|室内|地面行驶/],
    [/减速器|减速系统|减速箱|多级变速/,/无级变速器/],
    [/掘进|采煤|挖掘机|矿山/,/挖掘机器人|机器人化/],
    [/晶圆|半导体/,/耐火砖|冲压机|喷涂/],
    [/涡扇|航空发动机/,/雷达罩|柴油|汽油机/],
    [/轨道交通|动车组|转向架/,/工具钢|转向器|汽车转向/],
    [/加工中心|数控机床|车床/,/非圆齿轮|切屑卡刀/]
  ].filter(([when,other])=>when.test(source)&&!other.test(source)).map(([,other])=>other);
  const primary=new Set(expanded?words.filter(t=>!weakCue.test(t)||terms.includes(t)):words);
  const offTopic=expanded?specificUses.filter(re=>!re.test(source)):[];
  const subjectsInUse=expanded&&hints.length?fieldNeeds(source).map(f=>f.subject).filter(t=>!weakCue.test(t)):[];
  for(const w of hints)if(!words.includes(w))words.push(w);
  const eligible=cardEligibility(plan??{},db,canInspect);
  const hits=new Map(),scored=[];
  for(const word of words)for(const [card,weight] of termMatches(db,word,expanded)){
    if(weight===1&&!primary.has(word))continue;
    if(!hits.has(card))hits.set(card,{score:0,matches:[]});
    const hit=hits.get(card);
    if(weight===3)(hit.split??=[]).push(searchKey(word));
    hit.matches.push(word);
    hit.score+=weight===10000?(expanded?10000:100):
      expanded?Math.min(word.length,10)*(primary.has(word)?3:1)*weight:weight;
  }
  for (const [card,hit] of hits) {
    const {matches}=hit;
    let {score}=hit;
    if(expanded && !matches.includes(card.id)){
      if(plan&&!eligible(card.id)||conditionConflict(card))continue;
      // Application and object are separate evidence. Short environment
      // words may confirm a trigger, but never start a trigger-only search.
      if(subjectsInUse.length&&matches.some(w=>primary.has(w)&&!weakCue.test(w)&&card.keywords.includes(w))){
        const scene=subjectsInUse.find(t=>!matches.includes(t)&&triggerEvidence(card,t)&&
          matches.some(w=>primary.has(w)&&card.keywords.includes(w)&&!w.includes(t)&&!t.includes(w)));
        if(scene){matches.push(scene);score+=20*scene.length;}
      }
      // Expansion can corroborate the query. A lone broad synonym is
      // insufficient evidence to rank a different application highly.
      if(hints.length&&matches.every(t=>!primary.has(t))){
        if(matches.length===1&&(matches[0].length<=2||!card.title.includes(matches[0])))continue;
        score*=0.4;
      }
      if(matches.length===1&&matches[0].length===2&&!terms.includes(matches[0])){
        const word=matches[0];
        if(!card.topic?.includes(word)&&!card.domain?.includes(word)&&!card.title.startsWith(word)&&
          !(card.keywords.includes(word)&&card.trigger?.includes(word)))continue;
      }
      if(matches.every(t=>qualifier.test(t)&&!terms.includes(t)))continue;
      if(conflicts.some(p=>p.test(card.title)))continue;
      if(card.topic==='信号处理'&&!/信号|算法|频谱|波形|时频|诊断|滤波|傅里叶|小波|EMD|HHT/i.test(source)&&
        matches.length===1&&!terms.includes(matches[0]))continue;
      if(/掘进|盾构|隧道/.test(source)&&matches.every(w=>w==='隧道'))continue;
      if(/连续铸/.test(source)&&matches.every(w=>w==='铸钢'))continue;
      // 单个泛词或词内片段不足以把另一种设备当专业候选。
      if(matches.every(w=>/^(航天|航空|海上|矿山|推进|转向|液体|中心|联动|断面|回转|测量|动力|识别|控制|压力|稳定性|温度|振动)$/.test(w)) && !terms.some(t=>matches.includes(t)))continue;
      if(db.paused.has(card.id) || card.use==='仅参考' || db.unresolved.has(card.id) || db.cycles.has(card.id)) score*=0.12;
      else if(!canInspect(card.id)&&!Object.hasOwn(pins,card.id))score*=0.5;
      if(offTopic.some(re=>re.test(card.title)))score*=0.25;
      else if(/历史归档/.test(card.title))score*=0.4;
      if(hints.length && matches.length===1 && !card.title.includes(matches[0]))score*=0.5;
    }
    const reason=db.paused.has(card.id) ? '暂停，禁止单独触发' :
      card.use==='仅参考' ? '仅参考，不能验收' : db.cycles.has(card.id) ? '前置循环，待定迭代边界' :
      db.unresolved.has(card.id) ? '引用未对齐，待核' :
      Object.hasOwn(pins,card.id) ? '候选，须核工况与原文' :
      expanded && canInspect(card.id) && db.format==='reclassified' ? '可审读，须核适用、排除和前置' : '待核原文边界与适用规则';
    scored.push({id:card.id,title:card.title,layer:card.layer,matches,score,
      ...(hit.split?{split:hit.split}:{}),reason:hit.split?'标题分段命中，'+reason:reason});
  }
  scored.sort((a,b)=>b.score-a.score);
  // Cover distinct explicit search subjects before filling remaining places
  // by score. Rank before slicing so page two never repeats page one.
  const subjects=expanded?[...new Set(terms.flatMap(t=>t.split(/[，、,；;。]/))
    .filter(t=>t.length>=2&&t.length<=24&&!generic.test(t)).map(searchKey))]:[];
  return layers.map(layer=>{
    const items=scored.filter(row=>row.layer===layer);
    if(!subjects.length)return {layer,count:items.length,examples:items.slice(0,limit)};
    const first=new Set(items.filter(c=>c.matches.includes(c.id)));
    for(const subject of subjects){
      if(subject.length<2||[...first].some(c=>titles.get(c.id).includes(subject)))continue;
      const best=items.find(c=>titles.get(c.id).includes(subject)&&eligible(c.id))??
        items.find(c=>c.split?.includes(subject)&&eligible(c.id));
      if(best)first.add(best);
    }
    return {layer,count:items.length,examples:[...first,...items.filter(c=>!first.has(c))].slice(0,limit)};
  });
}

export const geometry=['V2-H01-001','V2-H01-002','V2-H01-003','V2-H01-004','V2-H01-005'];
export const connections={'平键':'V2-E05-001','花键':'V2-E05-005','过盈':'V2-E06-010','胀紧套':'V2-E07-001'};
export const selectionFields={
  axialSlide:'工作时轮毂是否需要沿轴滑动？只在装拆时移动请选否。',
  allowKey:'本项目是否允许采用平键传扭？',
  removable:'是否要求连接可拆卸并复装？',
  noKeyway:'是否要求结合面无键槽、无花键齿形？',
  frequentRemoval:'是否需要经常拆装？',
  hydraulic:'现场是否有液压装拆条件？',
  clearance:'现场是否具备胀紧套装拆净空并能达到配合表面要求？',
  internal:'该齿轮副是否采用内啮合？',
  shifted:'该齿轮副是否变位？',
  standardCenter:'是否按标准中心距安装？',
  standardGear:'是否为非汽车用标准渐开线圆柱齿轮，且需自行确定齿廓、圆整模数？'
};

export function baselineProfile(p,baseline,version) {
  const sources=new Set(['真人确认','可查资料','计算结果','模型假设']);
  const raw=p.profile;
  const rows=raw ?? [
    ['object',baseline.requirement.text],['function',p.functions.join('、')],['action',p.functions.join('、')],
    ['conditions',p.operatingConditions.join('、')],['limits',p.boundaries.join('、')],
    ['acceptance',p.acceptance.join('、')],['keywords',p.functions.join('、')]
  ].map(([key,value])=>({key,value,state:'未知',origin:'模型假设',evidence:'旧格式基线归纳，须真人确认'}));
  requireCard(Array.isArray(rows) && rows.length<=48 &&
    ['object','function','action','conditions','limits','acceptance','keywords'].every(key=>rows.some(r=>r?.key===key)),
    'CARD_PROFILE_FIELDS_REQUIRED');
  // ══ 【2026-12-18 · BUG-004 修复】origin=真人确认 的判定不能再让 worker 猜校验规则 ══════
  // 现场（20:33 机械臂任务，worker 3a24bfc8）：1.1 的 profile 按设计本就是把多条已确认输入归纳成
  //   function/action/conditions/limits/acceptance/keywords 等条目，worker 把这些归纳条目标成
  //   origin=真人确认 后提交，被这里的“value 必须逐字出现在原文或等于某条已确认输入”整批拒绝
  //   （CARD_BASELINE_SOURCE_REQUIRED: function → conditions → limits），12 次重试全部失败，
  //   又没有可用的升级通道，直到用户手动中断。任务包 profileFormat 从未说明该逐字规则。
  // 现在：origin 由插件按真人来源判定，不再信任模型自报，也不再拒绝合法归纳——
  //   · value 逐字出现在原始需求原文，或与某条已确认输入完全相同 → 保留 真人确认；
  //   · 其余自报 真人确认 的归纳/拼接/转述 → 保守降为 模型假设（decide() 不会把它当成真人事实），
  //     提交照常通过，不再出现无法猜中的错误码。
  //   · 其它三种 origin 原样保留；基本形状校验不变。
  const requirement=typeof baseline?.requirement?.text==='string' ? baseline.requirement.text : '';
  const confirmed=Object.values(baseline?.inputs ?? {}).filter(f=>f?.source?.messageId && typeof f.value==='string' && f.value.trim()).map(f=>f.value);
  const literal=value=>requirement.includes(value) || confirmed.includes(value);
  return rows.map(({key,value,state,origin,evidence})=>{
    requireCard([key,value,evidence].every(t=>typeof t==='string' && t.trim() && t.length<=4000)
      && ['是','否','未知'].includes(state) && sources.has(origin),'CARD_PROFILE_INVALID: '+key);
    const verified=origin==='真人确认' && !literal(value) ? '模型假设' : origin;
    return {key,value,state,origin:verified,evidence,version};
  });
}

// 领域词只扩展检索。设计决定只读取原需求与已确认输入，不能把联想词当作工况。
const domains=[
  [/减速|增速|变速|传动|传扭/,'减速器 机械传动 传动比 轴系 转矩','传动装置要完成哪一段工作？',['整机动力传递','已有传动改型','仅选购现成部件']],
  [/热泵|温控|制冷|空调|冷却|加热|散热|换热/,'换热 传热 制冷 温度控制 热负荷 热源 散热','温度调节的对象是什么？',['房间或厂房空气','设备或工艺介质','移动设备舱内环境']],
  [/物流|分拣|分选|输送|搬运|分流|包装|码垛|上下料|废料|回收线/,'物料流 输送 搬运 识别 分流 节拍','现场要处理哪一段物料流？',['从入料到出料整线','单个工位机构','仅改既有产线接口']],
  [/车辆|汽车|行驶|移动平台|底盘/,'车辆 车轮 转向 行驶 制动 驱动','主要在哪种环境运行？',['道路行驶','厂内物流','非道路作业']],
  [/新能源|电动|混合动力|储能/,'电动机 储能 能量流 动力电池 电机驱动'],
  [/机床|精密加工|切削|加工中心|磨削/,'主轴 进给 导轨 机床 定位误差 精度设计','主要加工任务是哪类？',['车削或回转加工','铣削或多轴加工','磨削或精整']],
  [/液压|油缸|液力/,'液压系统 液压缸 油路 压力损失 液压泵'],
  [/气动|气缸|真空吸/,'气动回路 气缸 真空吸盘 气源'],
  [/泵|风机|压缩机|管路/,'流量 压力 管路 密封 振动'],
  [/升降|吊装|起重|提升/,'起升 制动 钢丝绳 卷筒 稳定性'],
  [/夹持|抓取|装夹|夹紧/,'夹紧力 末端执行器 定位 夹具'],
  [/跟踪|检测|传感|控制|视觉|闭环/,'检测 反馈 传感器 控制系统 信息流'],
  [/精密|精度|公差/,'精度设计 公差分配 误差源 定位精度'],
  [/搅拌|混合机|搅拌釜|破碎/,'搅拌 轴系 联轴器 密封 载荷'],
  [/焊接|焊缝|焊装/,'焊接 接头 焊缝 变形'],
  [/分度|间歇|转位|节拍/,'分度机构 间歇运动 工作循环图']
];
function positiveFacts(text){
  return text.replace(/(?:不(?:要|用|需要|采用|涉及|考虑|使用|含|做|允许)|禁止|禁用|无需|排除|取消|非(?!标|接触)|尚未确定|是否(?:使用|采用)?|待定)[^，。；、,\n]{1,50}/g,' ');
}
// 已存的旧方案可能把普通索引词当成了联网方向。只用原始需求与真人输入重新提议。
export function researchSuggestions(baseline,plan){
  const confirmed=Object.values(baseline.inputs??{}).filter(r=>r.source?.messageId&&r.unit==='text');
  const facts=positiveFacts([baseline.requirement?.text,...confirmed.map(r=>scopeText(r.value))].join('，'));
  return modelSearchTerms(facts,[],plan?.specialtyChecks??[]);
}
function scopeTerms(text){
  return [...domains.filter(([pattern])=>pattern.test(text)).flatMap(([,words])=>words.split(' ')),
    ...fieldNeeds(text).flatMap(f=>f.terms)];
}

// 每个已确认问题独立提取检索词，词只用于发现候选，不能替代适用性证据。
function answerGroups(inputs){
  return Object.entries(inputs).filter(([key,v])=>key.startsWith('scope')&&key!=='scopeInterfaceData'&&key!=='scopeMaterials'&&v.source?.messageId&&v.unit==='text')
    .map(([key,v])=>{
      const answer=positiveFacts(scopeText(v.value));
      const keywords=expandTerms([answer],catalog());
      const more=[
        [/沿用现有安装面|安装孔/,'安装基准 配合 定位'],
        [/输入输出轴/,'轴伸 轴系 配合'],
        [/频繁换向|反复启停/,'动载荷 运动传递链'],
        [/失电必须保持/,'保持转矩 制动'],
        [/接触边缘|边缘接触|背面接触/,'夹持 接触面'],
        [/磨损寿命/,'磨损率 适用域'],
        [/精度/,'误差源 测量基准'],
        [/温度监测|测温/,'温度传感器'],
        [/滚珠丝杠/,'导程 预紧']
      ];
      for(const [pattern,words] of more)if(pattern.test(answer))keywords.push(...words.split(' '));
      return {key,question:v.question,answer:v.value,keywords:[...new Set(keywords)].slice(0,10)};
    });
}

export function scopeDetails(baseline) {
  const raw=baseline.requirement.text, inputs=baseline.inputs;
  const arm=/机械臂|机械手|机器人手臂|robot(ic)? arm|manipulator/i.test([raw,inputs.scopePurpose?.value].join(' '))
    && !/单轴模组|不(?:用|涉及|设计)机械臂/.test(raw);
  const fields=baseline.expandCards?fieldNeeds(positiveFacts(raw)):[];
  const spaceArm=arm&&fields.find(f=>spaceEnvironment.test(f.subject));
  const field=spaceArm||fields[0];
  const questions=[];
  const add=(key,question,options,group='functions')=>{
    if (!inputs[key]?.source?.messageId && !questions.some(q=>q.key===key)) questions.push({key,question,unit:'text',group,options});
  };
  // 流程前先问资料情况（三选一原文）。用户未答时只问这一题，不提前抛出其它范围题。
  // 旧任务补录缺失工况（skipMaterialsQuestion）不强制补答资料题，避免阻塞工况修复。
  if(baseline.scopeFirst&&baseline.modelScope&&!baseline.skipMaterialsQuestion){
    add('scopeMaterials','您是否有相关的材料',MATERIAL_OPTIONS,'materials');
    if(questions.some(q=>q.key==='scopeMaterials'))return {arm,questions,groups:baseline.modelScope?answerGroups(inputs):[],terms:[raw]};
  }
  if (arm) {
    if(spaceArm && !/抓取|搬运|采样|展开|对接|检修/.test(raw))
      add('scopePurpose','机械臂主要完成什么任务？',['采样与抓取','展开与对接','观测或检修']);
    else if (!spaceArm && !/空载|空运行|抓取|搬运|焊接|喷涂|码垛|上下料|装配作业/.test(raw) && !inputs.primaryFunction)
      add('scopePurpose','机械臂主要完成哪类工作？这决定是否需要夹具、工具和带载分析。',['空载轨迹演示','抓取搬运工件','带工具完成工艺作业']);
    if(spaceArm && !/在轨|空间站|表面作业|地面模拟/.test(raw))add('scopeSite',field.question,field.options);
    else if (!spaceArm && !/桌面|台式|工作台|工位|作业半径|工作范围|工作空间|跨区域/.test(raw) && !inputs.workspace_scale)
      add('scopeSite','需要覆盖什么范围？这决定工作空间和布置约束。',['桌面局部区域','单个生产工位','跨工位作业']);
    if (!/平面|空间轨迹|姿态|三维|垂直升降/.test(raw))
      add('scopeMotion','末端需要怎样运动？这会影响自由度和构型选择。',['平面内移动','空间定位，工具方向固定','空间定位并改变工具姿态']);
  }
  const terms=[raw,...Object.values(inputs).filter(r=>r.source?.messageId&&r.group!=='materials').map(r=>scopeText(r.value))];
  if(baseline.expandCards){
    const explicit=positiveFacts(terms.join('，'));
    if(!arm && /液压缸|液压油缸/.test(explicit) && /同步/.test(explicit) && !/同步速度|速度同步|同步位移|位移同步|位置同步|行程同步/.test(explicit))
      add('scopeMotion','多缸同步主要要保证什么？这决定同步回路的筛选条件。',['速度同步','位移同步','双向位移同步','速度和位置同步']);
    if(/倾斜|上运/.test(explicit) && /逆转|倒转|逆止/.test(explicit) && !/不允许回退|禁止回退|允许少量回退|允许短时回退/.test(terms.join('，')))
      add('scopeConstraints','停电或停车时物料是否允许短时回退？这会影响逆止和制动方案。',['不允许回退','允许少量回退','按既有制动规范']);
    if(baseline.modelScope && /仿真|模拟程序/.test(raw) && !/仅仿真|只做仿真|纯仿真|无需建模|不需要建模/.test(raw))
      add('scopeDelivery','仿真之外需要交付实体建模规格吗？',['需要实体建模和仿真','仅仿真，无需建模']);
    if(!arm && !Object.values(inputs).some(r=>r.source?.messageId&&r.group!=='materials') && (raw.trim().length<=16||serviceTool.test(explicit)) &&
       !/仅|只做|已有|仿真|计算|校核|选型|齿轮|轴毂|怎么|如何|[0-9]|主从式|被动持镜|非接触搬运|行走与操作|完整液压系统|整机布局|固定支承|接触式测量/.test(raw)){
      if(field)add('scopePurpose',field.question,field.options);
      else {
        const domain=domains.find(([pattern,,q])=>q&&pattern.test(explicit));
        add('scopePurpose',domain?.[2]??'这次设计要覆盖哪一部分？',domain?.[3]??['新整机','单个机构','既有产线局部改造']);
      }
    }
  }
  if(baseline.modelScope && !questions.length){
    // refineScope 只接收需求与工况回答，不把「是否有资料」误当技术范围；先剔除资料题标记。
    const known=Object.fromEntries(Object.entries(inputs).filter(([k])=>k!=='scopeMaterials'));
    refineScope(raw,known,add);
    questions.splice(3);
  }
  const groups=baseline.modelScope ? answerGroups(inputs) : [];
  return {arm,questions,groups,terms};
}

function scopeRecall({arm,terms,groups},expanded,limit){
  if(expanded)return recall(terms.map(t=>positiveFacts(String(t))),limit,true,
    [...groups.flatMap(g=>g.keywords),...scopeTerms(positiveFacts(terms.join('，'))),...(arm?['机器人','工作空间','自由度','关节','本体结构','机器人运动学','关节驱动','关节力矩','末端执行器']:[])],{});
  return recall(arm?[...terms,'机器人','工作空间','自由度','关节','本体结构']:terms,limit);
}

export function scopePlan(baseline,limit=8) {
  const scope=scopeDetails(baseline);
  return {arm:scope.arm,questions:scope.questions,...(baseline.expandCards?{groups:scope.groups}:{}),
    recall:scopeRecall(scope,baseline.expandCards,limit)};
}

function recallContext(baseline,limit=8) {
  const raw=baseline.requirement.text;
  const scope=baseline.scopeFirst && scopeDetails(baseline);
  const text=[raw,...Object.values(baseline.inputs).filter(r=>r.source?.messageId && r.unit==='text').map(r=>scopeText(r.value)),
    ...baseline.profile.filter(r=>r.state==='是' && r.key!=='keywords' &&
    r.origin!=='模型假设').map(r=>scopeText(r.value))].join(' ');
  const gear=/齿轮|齿圈|齿条|啮合/.test(text) && !/(?:不用|禁用|不采用|无需|不涉及)齿轮/.test(raw);
  const hub=/轴毂连接|轮毂.{0,10}传扭|周向连接|轴与毂|轴与轮毂/.test(text) &&
    !/(?:不用|禁用|不采用|无需|不涉及)轴毂连接|仅传递轴向力|不传递转矩/.test(raw);
  const layout=gear && (/齿轮怎么放|齿轮位置|支点布置|轴上布置|齿轮布置/.test(text) || hub);
  const shape=gear && /齿轮副|几何|模数|啮合|齿数|中心距/.test(text);
  const terms=[...baseline.profile.filter(r=>r.key==='keywords').map(r=>r.value),text,
    ...(layout?['齿轮怎么放','支点']:[]),...(hub?['轴毂连接','轮毂','传扭','花键','键连接','胀紧套']:[]),
    ...(shape?['圆柱齿轮','齿轮副','模数','齿廓','几何','承载能力']:[])];
  if(baseline.expandCards) terms.push(...(baseline.functions??[]),...(baseline.operatingConditions??[]),...(baseline.boundaries??[]));
  const hints=baseline.expandCards&&!scope?.arm?[...(scope?.groups??[]).flatMap(g=>g.keywords),...scopeTerms(positiveFacts(text))]:[];
  return {raw,scope,text,hub,layout,shape,recall:scope?.arm ? scopeRecall(scope,baseline.expandCards,limit) :
    baseline.expandCards ? recall(terms.map(t=>positiveFacts(scopeText(String(t)))),limit,true,hints,{}) : recall(terms,limit)};
}

// 详情按需复算。模型仍只收到每层的前 8 张示例，不扩大任务包。
export function recallForDisplay(baseline) {
  return recallContext(baseline,Infinity).recall;
}

// Distinguish design work from maintenance, examples and drafting. Users
// can still retrieve those references by searching explicitly.
const specificUses=[/故障|检修|维修|诊断|失效分布|状态监测|状态维护|视情维护|预测性维护/,/实例|算例|案例|示例|[一二两三四五六七八九十\d]例/,
  /画法|制图|标注|符号|读图|识图/,/外协|外包|委外|供方|供应商|服务能力/,/订货|型号表|外形尺寸/,
  /样块|样板/,/弧焊|点焊|焊接/,/控制系统|闭环|反馈控制|伺服控制/,
  /军用|军工|军事/,/家用|娱乐机器人/,/医院|楼宇|室内/,/喷砂|插秧|挤奶|采摘/];
function reviewFit(c,text,conditionConflict){
  if(conditionConflict(c)||specificUses.some(re=>re.test(c.title)&&!re.test(text)))return false;
  const model=c.title.match(/^[A-Z]+\d[A-Z0-9-]+(?=\s*(?:型|系列|\/))/)?.[0];
  if(model&&!text.includes(model))return false;
  const fixed=c.trigger?.match(/^(?:已定用|已选定|已确定采用|已指定|已选用)([\p{Script=Han}A-Za-z]{2,12})/u);
  return !fixed||text.includes(fixed[1]);
}
function reviewRank(c,term,text){
  const subject=c.topic===term||c.domain===term;
  if(term.length<3&&!subject)return -1;
  const key=searchKey(term),title=titles.get(c.id);
  const intent=specificUses.some(re=>re.test(text)&&re.test(c.title))||
    /选型|选择|选用/.test(text)&&/选择|选用|选型|总则|适用|筛选/.test(c.title)||
    /计算|校核|验算/.test(text)&&/计算|校核|验算|判据/.test(c.title);
  const front=title.startsWith(key),family=subject||c.topic?.includes(term)||c.domain?.includes(term);
  if(!family&&(!title.split(/[(:【]/)[0].includes(key)||!c.keywords.includes(term)||!front&&!intent))return -1;
  return (subject?8:family?3:0)+(intent?4:0)+(front?2:0)+(c.layer==='按需设计'?1:0)+
    (/选择|选用|选型|总则|分类|流程|筛选|适用|判据/.test(c.title)?2:0)-
    (/系列|[A-Z0-9]{2,}\s*型/.test(c.title)?4:0);
}

// Prefer a shared introductory method over an arbitrary product series.
// Check at most two explicit upstream hops. Conditional links do not count.
function commonMethod(rows,db,eligible){
  const counts=new Map();
  for(const row of rows){
    const seen=new Set();
    function visit(card,depth){
      if(!depth)return;
      for(const id of card.up??[]){
        const parent=db.cards.get(id);
        if(!eligible(id)||parent.topic!==row.topic||parent.post!==row.post||seen.has(id))continue;
        seen.add(id);
        if(/选择总则|选用原则|选型流程|选型总|选型入口|选型主流程|分类与选择|选用边界/.test(parent.title))
          counts.set(id,(counts.get(id)??0)+1);
        visit(parent,depth-1);
      }
    }
    visit(row,2);
  }
  return [...counts].filter(([,n])=>n>=2).sort((a,b)=>b[1]-a[1])[0]?.[0];
}

// Reuse title matches from the project query, independent of the display
// page. A narrow component must still be discoverable behind a broad one.
function reviewTopics(text,plan,db,terms,extra){
  const allowed=cardEligibility(plan,db,canInspect),conflict=conditionFilter(text);
  const eligible=id=>allowed(id)&&reviewFit(db.cards.get(id),text,conflict);
  const known=new Set(plan.selected.map(c=>c.id));
  const topics=[];
  // Two independent clues can identify an application even when neither
  // short word names a catalog family. They warrant a read, never approval.
  const pairs=new Map();
  const fieldTerms=new Set((plan.specialtyChecks??[]).flatMap(f=>f.terms));
  const methods=new Set((plan.specialtyChecks??[]).map(f=>f.terms[0]).filter(t=>t?.length>=3&&text.includes(t.slice(0,2))));
  const subjects=new Set((plan.specialtyChecks??[]).map(f=>f.subject).filter(t=>!weakCue.test(t)));
  const functions=text.match(/驱动|装配|支承|传动|安装|定位|转向|导向|夹持|锁止|展开|供料|密封|散热/g)??[];
  for(const group of plan.recall)for(const {id,matches} of group.examples.slice(0,8)){
    const card=db.cards.get(id),title=titles.get(id);
    if(known.has(id)||!eligible(id))continue;
    if(methods.has(card.topic)&&title.includes(card.topic)&&/判定|选择总则|选用原则|分类/.test(title)){
      if(!pairs.has(card.topic))pairs.set(card.topic,[id]);
      continue;
    }
    const direct=matches.filter(t=>!weakCue.test(t)&&terms.includes(t)&&title.includes(searchKey(t)));
    // A mechanism and the complete machine have different design inputs.
    const mechanism=matches.find(t=>t.endsWith('机')&&fieldTerms.has(t)&&text.includes(t+'构')&&title.includes(t+'机构'));
    const application=matches.find(t=>subjects.has(t)&&triggerEvidence(card,t));
    const anchor=direct.find(t=>card.keywords.includes(t)||card.topic===t||card.domain===t)??
      mechanism??matches.find(t=>/^[A-Z]{2,10}$/.test(t)&&text.includes(t)&&card.keywords.includes(t)&&card.trigger?.includes(t))??
      (application&&matches.find(t=>t.length>=3&&terms.includes(t)&&card.keywords.includes(t)&&!t.includes(application)));
    if(!anchor)continue;
    const partner=direct.find(t=>!t.includes(anchor)&&!anchor.includes(t))??
      (mechanism&&'机构')??
      (application&&application!==anchor&&!anchor.includes(application)&&!application.includes(anchor)?application:undefined)??
      (anchor.length===2&&title.startsWith(searchKey(anchor))?functions.find(t=>!anchor.includes(t)&&title.includes(t)):undefined)??
      matches.find(t=>operatingCondition.test(t)&&text.includes(t)&&title.includes(t))??
      matches.find(t=>fieldTerms.has(t)&&!qualifier.test(t)&&!generic.test(t)&&card.keywords.includes(t)&&
        title.includes(t+anchor));
    if(!partner)continue;
    // Two short words in a title are not evidence of a specific operating condition.
    if(anchor.length<=2&&partner.length<=2&&card.trigger&&
       !(text.split(/[，。；,;\n]/).some(t=>t.includes(anchor)&&t.includes(partner))&&
         matches.some(t=>text.includes(t)&&triggerEvidence(card,t))))continue;
    const goal=[anchor,partner].sort().join(' / ');
    if(!pairs.has(goal))pairs.set(goal,[]);
    const ids=pairs.get(goal);
    if(ids.length<2)ids.push(id);
  }
  for(const [goal,candidateIds] of pairs)topics.push({goal,candidateIds,priority:1});
  for(const term of [...terms,...extra]){
    if(topics.length>=10)break;
    if(weakCue.test(term)||terms.some(t=>t!==term&&t.includes(term))||specificUses.some(re=>re.test(term)))continue;
    const rows=termMatches(db,term,true).filter(([c,weight])=>weight===5&&eligible(c.id)).map(([c])=>c);
    if(!rows.length||rows.some(c=>known.has(c.id)))continue;
    const ranked=rows.map(c=>({id:c.id,score:reviewRank(c,term,text)}))
      .filter(c=>c.score>=0).sort((a,b)=>b.score-a.score);
    const entry=rows.length>=2&&term.length>=3&&!specificUses.some(re=>re.test(text))&&commonMethod(rows,db,eligible);
    const ids=ranked.map(c=>c.id);
    if(entry&&!known.has(entry)&&!ids.includes(entry))ids.unshift(entry);
    if(ids.length)topics.push({goal:term,candidateIds:ids.slice(0,2),priority:0});
  }
  return topics;
}

// Delivery checks can follow from the frozen acceptance criteria or from an
// interface in the selected cards. An inferred connection is still conditional.
function deliveryTopics(baseline,plan,db,facts){
  const scope=facts.filter(f=>!f.negative).map(f=>f.text).join('，');
  const excluded=re=>facts.some(f=>f.negative&&re.test(f.text));
  const interfaces=Object.values(plan.inputGuide??{}).map(g=>[g.inputs,g.outputs].join(' ')).join(' ');
  const known=new Set(plan.selected.map(c=>c.id)),eligible=cardEligibility(plan,db,canInspect);
  const topics=[],conflict=conditionFilter(scope);
  function suggest(goal,term,context,direct=false){
    const rows=termMatches(db,term,true).filter(([c,weight])=>weight===5&&context.test(c.title)&&
      eligible(c.id)&&reviewFit(c,scope,conflict));
    // Prefer an actual upstream source to a different method on the same topic.
    const match=rows.find(([c])=>topics.some(t=>db.cards.get(t.candidateIds[0]).up.includes(c.id)))??rows[0];
    if(match&&!known.has(match[0].id))topics.push({goal,candidateIds:[match[0].id],priority:direct?2:0,direct});
  }
  const model=/建模|出图|工程图|装配图|二维|三维|CAD|SolidWorks/i;
  const assembly=plan.assemblyRequired||/整机|总成|装配体|装配图/.test(scope);
  if(!excluded(model)&&!/(?:仅|只|纯)(?:做)?仿真/.test(scope)&&(model.test(scope)||baseline.modelScope&&assembly)){
    if(assembly)suggest('装配基准与坐标变换','装配',/参考系|绝对坐标/,true);
    if(!excluded(/公差|配合/)){
      if(/孔轴|轴孔|公差带|配合代号|轴承配合/.test(scope)||assembly&&/配合|轴承/.test(interfaces)){
        suggest('自选配合时核对优先等级','公差带',/优先/,/公差带/.test(scope));
        suggest('自选配合时先核限定范围','公差带',/限定/,/公差带/.test(scope));
      }
      if(/转轴|轴系|轴承|回转|关节/.test(scope+' '+interfaces))
        suggest('回转件基准与几何公差','几何公差',/基准|转速/);
      if(/公差|重复定位|定位精度|精密/.test(scope))
        suggest('同一要素多项公差的自洽性','公差',/关系校核/,/形位公差|几何公差/.test(scope));
    }
  }
  const fastener=/螺栓|螺纹连接|紧固件/,bolted=fastener.test(scope);
  if(!excluded(fastener)&&(bolted||/法兰|安装孔|工具接口|可拆连接/.test(scope)&&/防松|松脱|连接可靠|连接强度|预紧/.test(scope))){
    suggest('采用螺栓时核对预紧控制','螺栓',/控制.*预紧/,bolted);
    suggest('紧固件抗拉能力依据','紧固件',/应力截面/,bolted);
    if(!/纯横向|无轴向/.test(scope))suggest('受轴向工作载荷时核对剩余夹紧力','螺栓',/轴向.*预紧/,bolted&&/轴向/.test(scope));
    if(/防松|松脱|振动|冲击/.test(scope))suggest('变载下防松措施','防松',/螺纹/,bolted);
  }
  return topics;
}

// Reuse only excerpts of the same verified body. Each plan filters its
// own references and each read still has to pass fullCard's digest check.
const guides=new Map();
function verifiedGuide(card,source){
  if(!guides.has(source.sha256))guides.set(source.sha256,cardInputGuide(card,source.body));
  const guide=guides.get(source.sha256);
  return guide&&{...guide,...(guide.references?{references:[...guide.references]}:{})};
}

// Called after binding. A rejected trial must not modify the frozen plan.
export function selectedInputGuide(plan,chosen=[]){
  const guide={},cards=new Map([...plan.selected,...chosen].map(c=>[c.id,c.sha256]));
  let read,eligible;
  for(const [id,sha256] of cards){
    if(!canInspect(id)||!sha256){
      if(plan.inputGuide?.[id])guide[id]=plan.inputGuide[id];
      continue;
    }
    read??=cardReader();
    eligible??=cardEligibility(plan,catalog(),canInspect);
    const source=fullCard(id,true,read);
    requireCard(source.sha256===sha256,'CARD_RECEIPT_STALE: '+id);
    const item=verifiedGuide(catalog().cards.get(id),source);
    if(item?.references)item.references=item.references.filter(eligible);
    if(item)guide[id]=item;
  }
  return guide;
}

export function decide(baseline,limit=8) {
  const db=catalog();
  const read=cardReader();
  const {raw,scope,text,hub,layout,shape,recall}=recallContext(baseline,limit);
  const plan={recall,selected:[],excluded:[],pending:[],alternatives:[],questions:[],relations:[]};
  const expand=baseline.expandCards && db.format==='reclassified';
  const facts=[raw,...Object.values(baseline.inputs).filter(r=>r.source?.messageId && r.unit==='text').map(r=>scopeText(r.value))].join('，');
  const positive=positiveFacts(facts);
  if(expand) {
    plan.expanded=true;
    plan.requiredReview=[];
    plan.negativeTerms=[...new Set([...facts.matchAll(/(?:不用|不使用|禁止|禁用|不采用|不需要|不要|排除|无需)(?:使用|采用)?([一-龥A-Za-z0-9、-]{2,48})/g)]
      .flatMap(m=>[m[1],...m[1].split(/和|或|以及|、|与/)]).filter(t=>t.length>=2))];
  }
  const excluded=(id,why)=>plan.excluded.push({id,why});
  const pending=(id,why)=>plan.pending.push({id,why});
  const selected=(id,why)=>{
    const card=db.cards.get(id);
    requireCard(!db.paused.has(id) && !db.cycles.has(id) && !db.unresolved.has(id) &&
      card?.use!=='仅参考','CARD_SELECTION_REVIEW_REQUIRED: '+id);
    const source=fullCard(id,expand,read);
    if(expand){
      const guide=verifiedGuide(card,source);
      if(guide)(plan.inputGuide??={})[id]=guide;
    }
    plan.selected.push({id,title:card.title,why,layer:card.layer,sha256:source.sha256,location:source.location,
      exclusionCheck:card.exclude.startsWith('未拆出') ? '核对整卡正文，无独立排除栏' : card.exclude});
  };
  const parallel=expand && /并联(?:式|型)?(?:机械臂|机械手|机器人)|Delta机器人/i.test(positive) && !/串联|对比|比较/.test(positive);
  if(parallel){
    if(scope?.arm)plan.questions.push(...scope.questions);
    selected('V5-C02-001','按并联支链和动平台检查机构类型，禁止直接套用串联臂路线。');
    selected('V5-C02-003','按支链登记各运动副，约束分析使用明确的关节序列。');
    selected('V5-C02-004','由支链及约束核对自由度，过约束时另补判据。');
    if(/轨迹|高速|加速度|速度控制|运动学/.test(positive)){
      selected('V5-C02-012','按支链几何关系建立逆解，共用驱动变量必须联立。');
      selected('V5-C02-014','在目标工作区排查奇异位形及约束奇异。');
      selected('V5-C02-019','按速度和加速度工况核驱动映射，冗余驱动不得强行求逆。');
    }
    for(const [i,c] of plan.selected.entries())if(i)
      plan.relations.push({owner:c.id,target:plan.selected[i-1].id,mode:'全选：先核支链与运动映射'});
  } else if (scope?.arm) {
    const purpose=baseline.inputs.scopePurpose?.value||baseline.inputs.primaryFunction?.value||raw;
    const motion=baseline.inputs.scopeMotion?.value||raw;
    plan.questions.push(...scope.questions);
    const add=(suffix,why,previous=[])=>{
      const owner='V5-C01-'+suffix;
      selected(owner,why);
      for(const ref of previous)plan.relations.push({owner,target:'V5-C01-'+ref,mode:'全选：本项目计算依赖'});
    };
    add('021','确定本体、控制、末端与外围设备接口。');
    add('001','定义基座、工件和工具坐标系。',['021']);
    add('006','从作业所需位置和姿态求自由度，不预设轴数。',['001']);
    add('008','按作用点、姿态、载荷和作业范围推导有效工作空间。',['006']);
    const serial=/串联|关节型/.test(positive) && !/并联|非串联/.test(raw);
    const tracking=expand && /改变工具姿态|轨迹|轨道跟踪|逆解|逆运动学|连续焊|涂胶/.test(positive);
    const drive=!/空载|空运行/.test(purpose) || /带载|搬运|抓取|焊接|工艺作业/.test(purpose) || /改变工具姿态|动态校核/.test(motion);
    if(expand && /多自由度|高自由度|冗余|灵巧性/.test(positive))add('020','多自由度操作需核对任务维数与灵巧性，避免用方阵公式代替冗余分析。',['006']);
    if(expand && /重复定位|位姿精度|定位精度|末端精度|公差分配/.test(positive)){
      add('003','区分工艺所需的位姿准确度和重复性，确定验收口径。',['001']);
      if(/公差分配|误差预算|±\s*\d/.test(positive)) add('018','按明确的末端精度目标做连杆与关节公差分配。',['003','006']);
    }
    if(expand && serial) add('007','确定串联坐标形式和轴系布置。',['006']);
    if(expand ? serial : /串联|关节型/.test(raw) && !/并联|非串联/.test(raw))
      add('010','按已确定的串联链推导连杆参数并核验正运动学。',['006','008']);
    if(expand && serial) plan.relations.push({owner:'V5-C01-010',target:'V5-C01-007',mode:'全选：按选定的构型建模'});
    if(expand && /手眼标定|视觉定位|相机标定|工件坐标系标定/.test(positive))
      add('012','将传感器或工件测点映射到基座坐标系。',['001']);
    if(tracking){
      add('023','从点位或连续轨迹的要求核对控制接口。',['021','006']);
      add('011','给定位姿和轨迹需要可达性、轴限与选解校核。先补齐构型、杆长及正解。',['008','023',...(serial?['010']:[])]);
      if(/改变工具姿态|速度控制|奇异|连续轨迹/.test(positive))
        add('013','核对速度映射、奇异位形和轴速限制。',['011']);
    }
    if(drive){
      if(expand && !/已有完整动力学|只做动力学/.test(positive))add('019','缺完整动力学模型时先预估驱动规格。单独核对重力项，禁止用初估替代动力学校核。',['008']);
      add('014','按轨迹与惯量计算关节力矩。先安排质量、质心、杆长和关节轨迹计算题。',
        ['008',...['011','013','019'].filter(n=>plan.selected.some(c=>c.id==='V5-C01-'+n))]);
    }
    add('015','按运动与受力条件设计腰臂腕及执行器，输出实际设计尺寸与选型。',
      ['008',...['010','014'].filter(n=>plan.selected.some(c=>c.id==='V5-C01-'+n))]);
  } else if (scope && !hub && !shape && !layout && !/纯仿真|仅仿真|仅.*程序|只.*仿真/.test(raw)) {
    if(expand && /既有产线|接口协议已定|已有整机接口|仅更换|只更换|仅校核/.test(positive))
      excluded('B01-K1','既有系统边界保持不变，只处理局部设计。');
    else {
      const concept=expand && !/仿制|复制|单个机构|单个零件|单件建模|仅安装|仅承载|仅基础|仅工装|仅外围|仅输送|仅舱内|仅船体|仅选购|仅设计|只设计|仅做|只做|只需|选型|校核|仅改|只改/.test(positive);
      if(concept){
        if(!/合同|标准|指标已定|[≤≥±<>\d]/.test(facts)&& !baseline.acceptance?.length)
          selected('A01-06','当前没有可测指标，先梳理可评价的需求，不代填数值。');
        selected('B03-SK01','从任务原文提取整机总功能，避免提前限定实现路线。');
      }
      selected('B01-K1','界定机械系统边界和接口。既有边界只复核，后续另派设计与计算题。');
      if(concept){
        const owner='V7-J01-R3-02-003';
        selected(owner,'按总功能与系统边界拆分主辅功能，列出物料、能量和信号接口。');
        for(const target of ['B03-SK01','B01-K1'])plan.relations.push({owner,target,mode:'全选：总功能及接口边界'});
      }
    }
    if(expand)plan.conceptCards=plan.selected.map(c=>c.id);
  }
  if(expand){
    // 只对有明确工程条件且已查过适用/排除的决定直接派题。其他领域由总控按正文选入。
    const needs=(owner,...targets)=>{
      for(const target of targets)plan.relations.push({owner,target,mode:'全选：按适用工况先完成上游决定'});
    };
    const fields=fieldNeeds(baseline.modelScope?positive:positiveFacts(raw));
    const assembly= !hub && !shape && !layout && !/仅校核|只更换|仅更换|仅选购|仅采购|只做|仅做|仅安装|仅外|仅基础|仅承载平台|仅船体|仅工装|单一零件|仅仿真|纯仿真/.test(positive);
    const marine=/海上|海洋|海水|海工|深海|水下|船舶|潜水器|船用/.test(positive);
    const precision=/高精度|精密|精度设计|定位精度|重复定位|误差预算/.test(positive);
    const rotor=/转子|涡扇|涡轮泵|燃气轮机|汽轮机|透平|风力发电|风力机|全回转|旋转支承|主轴单元/.test(positive);
    const robot=/机器人/.test(positive)&&!parallel&&!scope?.arm;
    if(assembly && /坐标测量|三坐标|位移测量|位置传感|位置检测|位移反馈/.test(positive) && !/已有测量头|传感器已定/.test(facts))
      selected('V5-A03-003','依据坐标行程、线性和分辨力核对位置感知方案，另核整机误差链。');
    if(assembly && /油温监测|温度监测|温度闭环|测温|温度传感/.test(positive) && !/传感器已定/.test(facts))
      selected('V5-A03-008','按测温对象与环境核对接触和非接触测量边界。');
    if(assembly && /磨损寿命|磨损剩余寿命/.test(positive))
      selected('E02-C04','先查磨损数据与寿命预测方法的适用边界。');
    if(assembly){
      if(marine && !/完全干燥|仅舱内|无凝露/.test(facts))
        selected('D03-007','检查接触腐蚀介质的外表面、积液区和隔离边界，仅适用于暴露部位。');
      if(/可靠性分析|失效模式|FMECA|故障树|安全关键|载人|航空|直升机|深空|航天|火箭|手术|轨道交通|动车组|转向架/i.test(positive)){
        selected('F03-01','先定义系统任务、成功条件与失效事件，不从行业名称推定可靠度。');
        selected('F03-07','对任务失效场景做定性薄弱环节检查，定量结论另取证。');
        needs('F03-07','F03-01');
      }
      if(wheelRail.test(positive)||/动载荷|载荷谱|冲击载荷|重载|疲劳寿命|反复启停|频繁换向|起重|起吊|吊运|掘进|盾构|采煤|挖掘|截割|风力发电|风力机|直升机|旋翼|挥舞|海上|推进器|足式|双足|人形/.test(positive))
        selected('V7-J02-R3-01-008','先辨识载荷随时间的变化及取证途径，再派发强度、疲劳或驱动题。');
      if(/反复启停|频繁换向|起重|吊运|挖掘|截割|掘进|采煤|回转推进|转向驱动|自动搬运|多轴调姿|平面定位|行走与操作|运动传递链/.test(positive))
        selected('V7-J02-R3-01-005','核对运动链、起停、换向和过载保护接口，不能直接决定传动参数。');
      if(/起重机整机|整机吊运|设计起重机|起重机设计/.test(positive))
        selected('V3-Q01-001','按整机吊运工况划分级别，单一机构另取独立运转谱。');
      if(/载人|主从式操作|操纵机构|人工操控|遥控操作/.test(positive))
        selected('V7-J02-R3-01-006','分别规定操纵指令、执行动作与异常反馈责任。');
      if((rotor || precision && /车床|磨床|旋转轴/.test(positive)) && !/支承已定|仅壳体|无转轴/.test(facts))
        selected('V5-A04-025','筛查回转件的支承方式与载荷、精度、环境约束，不预设轴承结构。');
      if(/液压挖掘|液压系统初选|完整液压系统|新液压站/.test(positive)&& !/既有系统|油种已定|单一执行机构/.test(positive))
        selected('V3-T02-006','按环境、泵材料和密封相容性审查液压介质，未知条件不得据此放行。');
      if(/风力发电机|风电发电机/.test(positive)&&!/仅基础|仅偏航|仅传动|油润滑|无轴承/.test(facts)){
        if(/轴承脂|脂润滑/.test(positive))selected('V3-T02-023','只针对已确认采用润滑脂的风电发电机轴承，不与齿轮箱或偏航润滑混用。');
        else plan.reviewTopics=['发电机轴承润滑方式未定，不能默认脂润滑'];
      }
      if(/精密工件台|精密平台|直线导向|精密滑台|位移台|数控机床|加工中心|平面定位/.test(positive)&& !/固定支承|无导轨|纯回转|主轴单元/.test(facts))
        selected('V5-A04-013','先区分导向支承方式，核对摩擦、上抬力和倾覆力矩，不默认滚动导轨。');
      if(robot){
        selected('V5-C01-021','分离本体、驱动控制和外围接口，不默认是串联工业臂。');
        selected('V5-C01-022','核查机器人整机要求与各设计阶段的输入缺口。');
        needs('V5-C01-022','V5-C01-021');
        if(/主从式操作|主从式手术|主从手术/.test(positive)&&/手术|腔镜/.test(positive)&&!/被动持镜/.test(facts)){
          selected('V5-C08-010','只核主从操作与反馈信息边界，不推定具有力反馈。');
          needs('V5-C08-010','V5-C01-021');
        }
        if(/人形|仿人|高自由度|多自由度|足式|双足/.test(positive)){
          selected('V5-C01-006','按实际作业和支承约束分解自由度，不能从外形推定轴数。');
          needs('V5-C01-006','V5-C01-021');
        }
      }
    }
    if(assembly && !/主轴单元|手动仿形|纯手动|纯机械仿形/.test(positive) && /数控机床|加工中心|数控加工|数控系统/.test(positive)){
      selected('V5-D01-001','核对数控装置、伺服、检测及被控对象边界。');
      if(!/主轴单元|现有布局/.test(facts)){
        selected('V7-J02-R3-20-007','核对进给自由度的分配及热振隔离，保留其他可行布局。');
        needs('V7-J02-R3-20-007','V5-D01-001');
      }
      if(/联动|曲面加工|刀轴姿态/.test(positive)){
        selected('V5-D01-003','核对曲面与刀轴姿态要求，验证联动轴数是否覆盖加工任务。');
        needs('V5-D01-003','V5-D01-001');
      }
    }
    if(assembly && (rotor || precision && /车床|磨床/.test(positive) || /主轴|轴系设计/.test(positive)&&/热误差|热变形|刚度|旋转精度|抗振/.test(positive)))
      selected('V5-A04-031','核查轴系旋转精度、刚度、抗振和热变形。');
    if(/升降|起升|提升|起重|吊装/.test(positive)&&/卷筒|钢丝绳提升|绳索提升/.test(positive)&&!/水平牵引|水平轴无位能/.test(positive)){
      selected('V5-B04-001','先辨识运动轴的重力、惯性及阻力项。');
      selected('V5-B04-006','提升与下放分别折算到驱动轴，禁止用单向力矩替代。');
      needs('V5-B04-006','V5-B04-001');
    }
    if(/失电必须保持|制动|停车保持|防逆转|防倒转|连续下放|断电持载/.test(positive)&& !/无制动需求|无制动功能/.test(facts))
      selected('V3-O06-001','区分停止、断电保持与滑摩工况，不把保持转矩当作动态制动能力。');
    if(/防坠|防碰撞|挤压危险|防护装置|安全距离/.test(positive))
      selected('K03-C10','初核人员危险区、隔离防护和信号，不能替代专用防坠或制动校核。');
    if(/行星齿轮|行星传动|行星轮系/.test(positive)&& !/拓扑已定|拓扑已核|仅复算|仅查|仅校核|摆线针轮/.test(positive)){
      selected('V2-I01-001','识别周转轮系基本构件、自由度及啮合关系。');
      if(!/型号已定|型号锁定|指定型号|已选型号|已指定|标准件采购/.test(positive)){
        selected('V2-I01-003','比较行星传动型式的适用范围，不凭设备名指定齿轮构型。');
        needs('V2-I01-003','V2-I01-001');
      }
    }
    if(/周期性|周期运动|工作循环图/.test(positive) && /送料|上料|工序清单|工序表/.test(positive) && !/无周期|起重|建筑机械/.test(facts))
      selected('B02-05','由周期工序清单区分动作与分段，先建立工作循环图各行。');
    if(/负载力矩|力矩变化|周期性转矩/.test(positive)&&/反复|周期性|频繁往复/.test(positive)&& !/单次|无重复周期/.test(facts))
      selected('V5-B04-007','对重复周期负载按力矩均方根核发热。');
    if(/滚动轴承/.test(positive)&&/额定寿命|寿命计算|寿命校核/.test(positive)&& !/摆动轴承|关节轴承/.test(positive))
      selected('V3-N03-007','按转动工况与当量动载荷计算基本额定寿命，先核轴承类型。');
    if(!scope?.arm && precision && !/无精度要求/.test(facts))
      selected('D03-012','精度目标涉及误差源与测量基准，核对阿贝偏差，不能直接推定公差。');
    if(assembly && /减速[机器箱]|增速[机器箱]|变速[机器箱]|(?:传动|减速|变速|增速)系统|动力传递|传动机构|机械传动|运动转换/.test(positive) && !/仅选购|传动型式已定|液力减速/.test(positive))
      selected('V5-A04-001','按输入输出运动与转矩要求区分运动变换和动力变换，不预选传动型式。');
    const transfer=baseline.inputs.scopeObject;
    const handoff=transfer?.source?.messageId&&transfer.unit==='text'&&/交接|输送/.test(positiveFacts(scopeText(transfer.value)));
    if((!hub && !layout && !shape || /整线|物料流|整机设计/.test(positive)) &&
       (handoff||/分拣|分选|输送|搬运|包装|入料|出料|上下料|码垛|送料|卷绕|废料回收|回收生产线|回收线|连铸|连续铸|整机含出料/.test(positive)) &&
       !/仅选购|仅校核|仅更换|只更换|只做|仅做|单个机构/.test(positive))
      selected('V7-J02-R3-01-003','跟踪物料从入口到出口的去向与工位接口，不预设输送结构。');
    if(!/仅承载平台|仅基础|仅外围|仅安装|仅船体|仅后段输送|仅输送配套/.test(positive) && /能耗|能效|发热评审|驱动选型|更换驱动|新能源|混合动力|制冷|空调|热泵|换热|热管理|风力发电|涡轮泵|航空发动机|涡扇|推进器|液压挖掘|采煤|掘进|连续铸|连铸/.test(positive) && !/仅选购|仅更换外壳/.test(positive))
      selected('V7-J02-R3-01-007','核对输入、有效输出、储能与损耗路径，效率和热负荷须另算。');
    if(/闭环|反馈控制|伺服控制|温度控制|速度控制/.test(positive))
      selected('V5-B01-001','划分控制对象、扰动及反馈端口，另核饱和边界。');
    if(/传感器|视觉检测|在线检测|闭环|测量反馈|坐标测量|三坐标|精密测量|自动搬运|扫码识别|上游指令/.test(positive))
      selected('V7-J02-R3-20-002','核对检测、传输和反馈责任，不推定传感器型号。');
    if(/弹簧/.test(positive) && /选材|材料选择|选择牌号|牌号选择|选牌号/.test(positive) && !/指定牌号|材料已定/.test(positive))
      selected('C03-024','按工作温度、截面、载荷性质筛选弹簧材料，已有牌号不得擅改。');
    if(/凸轮/.test(positive) && /轮廓|压力角|曲率/.test(positive) && !/仅.*定性|不做.*轮廓/.test(facts))
      selected('V2-K04-001','轮廓或压力角计算前统一凸轮几何基准。');
    if(plan.selected.some(c=>c.id==='V2-K04-001') && /轮廓设计|压力角设计|设计.*凸轮|新凸轮/.test(positive)
      && !/复算|构型已定|已有凸轮|既有凸轮|单向推压|局部改型/.test(facts)){
      selected('V2-K04-002','在推导运动规律前确定平面或空间构型。');
      selected('V2-K04-003','按接触与回程条件确定封闭方式。');
      selected('V2-K04-004','按工艺动作及封闭方式建立运动分配图。');
      needs('V2-K04-002','V2-K04-001');
      needs('V2-K04-003','V2-K04-002');
      needs('V2-K04-004','V2-K04-001','V2-K04-002','V2-K04-003');
    }
    if(/滚珠丝[杠杆]|滚珠螺旋/.test(positive)){
      if(baseline.modelScope && /已有滚珠丝[杠杆]|沿用滚珠丝[杠杆]/.test(positive)){
        excluded('V5-A04-006','已指定沿用丝杠，不重新选滚道及循环形式。');
        selected('V5-A04-009','核对现有丝杠的直径、导程、长度、精度与接口，不能自行改写已有规格。');
        if(/自锁/.test(positive))plan.reviewTopics=['复用丝杠与自锁要求须核对，禁止假定不会回驱'];
      }else if(/(?:要求|须|需要|必须|依靠).{0,6}自锁|低成本优先|简单加工/.test(positive))
        excluded('V5-A04-006','自锁或低成本、简单加工要求与滚珠螺旋选用条件冲突。');
      else if(/直线|进给|滑台|回转.{0,5}直移/.test(positive) && /精度|高效|平稳|消隙|低磨损/.test(positive))
        selected('V5-A04-006','滚珠丝杠直线进给须选择滚道与循环方式，核对防回驱要求。');
    }
    if(baseline.modelScope && plan.selected.some(c=>c.id==='V5-A04-006') && !/仅.*选型|只.*选型|仅.*复核/.test(positive)){
      selected('V5-A04-009','核对丝杠直径、导程、长度和精度等级，必要时另算稳定与临界转速。');
      needs('V5-A04-009','V5-A04-006');
      if(/消隙|预紧|反向间隙/.test(positive)){
        selected('V5-A04-007','按间隙要求复核预紧方式及力，须有独立依据。');
        needs('V5-A04-007','V5-A04-009');
      }
    }
    if(baseline.modelScope && /非接触搬运|只能接触边缘|仅边缘接触/.test(facts))
      excluded('V4-W12-006','接触限制排除默认面接触真空吸盘，需核对取放界面。');
    if(/链传动/.test(positive) && /平行轴|两轴平行/.test(positive) && !/不平行|非平行轴|低噪声|高速平稳/.test(facts))
      selected('V5-A04-011','平行轴链传动的链型、齿数与工况适用性检查。');
    if(!/非接触搬运|只能接触边缘|仅边缘接触/.test(facts) && /真空吸盘|真空发生器/.test(positive) && /多孔/.test(positive) && /搬运|抓取|吸持/.test(positive) && !/机械夹持|非多孔|仅选元件/.test(facts)){
      selected('V4-W12-001','先确定吸附、搬运、释放的气动回路和计算边界。');
      selected('V4-W12-006','多孔工件用真空吸附搬运，核对真空发生器选型及释放判据。');
      plan.relations.push({owner:'V4-W12-006',target:'V4-W12-001',mode:'全选：原卡明确要求气动回路前置'});
    }
    if(/液压缸|液压油缸/.test(positive)&&/同步/.test(positive)){
      if(/双向位移同步/.test(positive))
        selected('V4-V03-024','双向位移同步核对容积同步条件，不能替代精度校核。');
      else if(/速度同步/.test(positive))
        selected('V4-V03-023','按多缸速度同步核对流量同步方案，检查压力及闭环要求。');
      else if(/双缸|双液压缸/.test(positive)&&/位移同步|位置同步/.test(positive)&&/机械同步/.test(positive))
        selected('V4-V03-022','双缸已指明机械同步时核对机械联动。');
    }
    if(/液压缸/.test(positive) && /安装方式|铰接安装|耳轴安装|法兰安装/.test(positive))
      selected('V4-V08-004','按液压缸受力、支承及安装空间确定安装方式。');
    if(/输送带|带式输送|带式运输/.test(positive)){
      if(/钢丝绳芯/.test(positive) && !/织物芯/.test(positive))selected('V3-Q04-001','钢丝绳芯输送带需核实规格与交货验收边界。');
      if(/织物芯/.test(positive) && !/钢丝绳芯/.test(positive))selected('V3-Q04-002','织物芯输送带需核实规格与交货验收边界。');
      if(!hub && !shape && !layout && /带式输送机|带式运输机/.test(positive)&& !/仅更换|只更换|仅选|只选|只做|仅做|仅校核|仅验收|局部改造|仅改|单个机构/.test(facts)){
        selected('V3-Q04-003','整机带路需要配套滚筒，先取得带宽、带结构和包角再核算。');
        const belt=plan.selected.find(c=>['V3-Q04-001','V3-Q04-002'].includes(c.id));
        if(belt)needs('V3-Q04-003',belt.id);
        if(!/无托辊|滑床|气垫|悬挂式/.test(facts)&&/托辊|槽形/.test(positive))
          selected('V3-Q04-007','按承载、缓冲和过渡段核对托辊布置。');
        selected('V3-Q04-009','核对最低带张力与工作伸长，按带路确定拉紧需求。');
      }
    }
    if(baseline.modelScope){
      const ids=new Set(plan.selected.map(c=>c.id));
      const link=(owner,target)=>{
        if(ids.has(owner)&&ids.has(target))needs(owner,target);
      };
      // 工位交接点决定可达空间，导向和主轴方案应消费精度与布局要求。
      link('V5-C01-008','V7-J02-R3-01-003');
      link('V5-C02-012','V7-J02-R3-01-003');
      link('V5-A04-006','D03-012');
      if(!ids.has('V5-A04-006'))link('V5-A04-009','D03-012');
      link('V5-A04-013','D03-012');
      link('V5-A04-013','V7-J02-R3-20-007');
      link('V5-A04-031','D03-012');
      link('V5-A03-003','D03-012');
      link('V5-A03-003','V7-J02-R3-20-002');
      link('V5-A03-008','V5-B01-001');
      link('V5-A04-001','V7-J02-R3-01-008');
      link('V3-O06-001','V7-J02-R3-01-008');
      const topics=[];
      if(/上游指令|扫码识别|视觉检测识别/.test(facts))topics.push('识别、到位与分流动作的时序及异常处置');
      if(/托盘|料盒/.test(facts))topics.push('载具定位、交接基准与运动净空');
      if(/已有滚珠丝杠|已有直线电机/.test(facts))topics.push('已有进给件的行程、安装界面与供方证据');
      if(/沿用现有|沿用既有/.test(facts))topics.push('原有接口的配合、安装基准与干涉需引用核实资料');
      if(/非接触搬运|只能接触边缘|仅边缘接触|不能夹压/.test(facts))topics.push('按接触限制核查末端机构，禁止擅自采用面接触吸持或夹压');
      if(/失电必须保持/.test(facts))topics.push('失电状态的保持能力与载荷路径');
      if(/轮廓精度|绝对定位|测量精度/.test(facts))topics.push('精度验收口径与误差传递链');
      plan.reviewTopics=[...(plan.reviewTopics??[]),...topics];
    }
    plan.reviewTopics=[...(plan.reviewTopics??[]),...fields.map(f=>f.topic)];
    plan.specialtyChecks=fields.map(({subject,terms,topic})=>({subject,terms,topic}));
    for(const [pattern,topic] of [
      [/制冷|空调|热泵/,'热负荷、换热及制冷回路，不能由能量流卡代算'],
      [/防坠|断电制动/,'失电与防坠的独立载荷路径、停止和保持校核'],
      [/逆转|逆止|倒转/,'按回退限制核对逆止装置，不能默认带式停止器'],
      [/轴承.*寿命/,'核对轴承类别、载荷谱及润滑边界'],
      [/张力|卷绕/,'张力、卷径变化与驱动匹配'],
      [/同步.*缸|缸.*同步/,'核对同步目标与回路适用范围'],
      [/行驶|车辆|汽车/,'按用途核对行驶、制动和动力系统，不能直接套用移动机器人'],
      [/并联机械|并联机器/,'按关节限制与干涉复核并联工作空间'],
      [/分拣|分选/,'按物料、节拍和去向选择识别及分流机构'],
      [/减速器|减速机|增速箱/,'依据速比范围、安装和负载核对传动路线及支承'],
      [/精度|精密/,'按精度目标复核误差预算与测量基准']
    ])if(pattern.test(positive))plan.reviewTopics.push(topic);
    plan.specialtySearchRequired=fields.length>0 || !!plan.conceptCards && plan.selected.every(c=>plan.conceptCards.includes(c.id) || c.layer==='基础原则');
  }
  const fact=key=>{
    const row=baseline.inputs[key];
    if (row?.source?.messageId && row.unit==='yes-no' && ['是','否'].includes(row.value)) return row.value;
    // 否定优先。仅复用真人原文中可无歧义解析的表述，模型填入的 state 不能代答。
    const literal={
      axialSlide:[/工作时需要轴向滑动|运行时需要轴向滑动/,/无需轴向滑动|不需要轴向滑动|工作时不滑动|运行时不滑动/],
      allowKey:[/(?<!不)允许采用平键/,/不用平键|禁止平键|禁用平键|不允许采用平键/],
      internal:[/(?<!非|不用|不是|不采用|禁止)内啮合/,/(?<!非|不用|不是|不采用|禁止)外啮合/],
      shifted:[/(?<!不)采用变位/,/不变位|无变位|不采用变位/],
      standardCenter:[/(?<!不)(?:按|采用)标准中心距/,/非标准中心距|不按标准中心距|不采用标准中心距/],
      removable:[/必须可拆|(?<!不)需要可拆|(?<!不)可拆复装/,/不可拆/],
      noKeyway:[/禁止键槽和花键|无槽光轴|不允许开槽|禁止开槽/,/(?<!不)允许开槽/],
      frequentRemoval:[/(?<!不)需要(?:经常|频繁)拆装/,/不常拆装|不经常拆装|不需要(?:经常|频繁)拆装/],
      hydraulic:[/(?<!不)具备液压装拆/,/无液压装拆|不具备液压装拆/],clearance:[/装拆净空和表面条件均满足/,/无装拆净空/]
    }[key];
    if (!literal) return '未知';
    const hits=literal.map(r=>r.test(baseline.requirement.text));
    return hits[0]===hits[1] ? '未知' : hits[0]?'是':'否';
  };
  const missing=keys=>{
    const list=keys.filter(k=>fact(k)==='未知');
    for (const key of list) if (!plan.questions.some(q=>q.key===key))
      plan.questions.push({key,question:selectionFields[key],unit:'yes-no',required:true});
    return list.length>0;
  };
  if (layout) selected('V3-L01-003','核对齿轮、支点与转矩流。图例不证明轴承寿命。');
  if (hub) {
    const banned=/(?:不用|禁用|禁止|不采用|不允许|不要|不得|不使用)(?:使用|采用)?平键/.test(raw.replace(/\s+/g,''));
    if (banned && fact('allowKey')==='是') pending('V3-L01-006','平键禁用条件与新答复冲突，须修订基线');
    const options=[];
    function branch(name,blocked,needs) {
      const id=connections[name];
      if (blocked) { excluded(id,blocked); return; }
      if (missing(needs)) {pending(id,'本分支仍缺 '+needs.filter(k=>fact(k)==='未知').join('、'));return;}
      const card=fullCard(id,false,read);
      options.push({id,name,trigger:db.cards.get(id).trigger,exclude:db.cards.get(id).exclude,sha256:card.sha256});
    }
    const slide=fact('axialSlide'), clean=fact('noKeyway'), detachable=fact('removable');
    branch('平键',banned || fact('allowKey')==='否' ? '明确不用平键，本样例不派平键选型' :
      clean==='是'||detachable==='否' ? '要求无槽或不可拆' : '',['allowKey','axialSlide','noKeyway','removable']);
    branch('花键',clean==='是'||detachable==='否' ? '禁止花键齿形或指定不可拆' : '',
      ['axialSlide','noKeyway','removable']);
    const pressExcluded=slide==='是' ? '运行中滑动与固定过盈冲突' :
      fact('frequentRemoval')==='是' && fact('hydraulic')==='否' ? '经常拆装且没有液压装拆条件' : '';
    branch('过盈',pressExcluded,['axialSlide','frequentRemoval',...(fact('frequentRemoval')==='是'?['hydraulic']:[])]);
    branch('胀紧套',slide==='是' || detachable==='否' || fact('clearance')==='否'
      ? '滑动、不可拆或装拆界面不满足' : '',['axialSlide','removable','clearance']);
    if (plan.pending.length) pending('V3-L01-006','传扭与轴向自由度需要补证，已知分支保留为候选');
    else if (options.length) {
      selected('V3-L01-006','传扭和轴向自由度分开核对，先确认工作时滑动需求。');
      if (options.length===1) selected(options[0].id,'已核四条候选中只有此路线适用，直接深化，仍须校核承载与装拆');
      else plan.alternatives=options;
    }
    else if (!plan.questions.length) pending('V3-L01-006','现有分支无可用路线，请提出新的结构路线');
    plan.relations.push({owner:'V3-L01-006',mode:'工况分支，非硬前置',
      suggestions:db.audit.设计分支.filter(r=>r[0]==='V3-L01-006')});
    const optional=db.edges.get('V2-E05-005').find(r=>r.type==='前置字段' && r.target==='V2-E05-002');
    requireCard(optional?.evidence.includes('建议先有'),'CARD_EDGE_NEEDS_REVIEW');
    plan.relations.push({...optional,mode:'建议。新设计可直接比较花键，不强制先判单键失败'});
  }
  if (shape) {
    plan.straight=/直齿/.test(baseline.requirement.text) && !/斜齿|非直齿|不是直齿/.test(baseline.requirement.text) ? '是' : '未知';
    const internal=fact('internal');
    if (missing(['internal','shifted','standardCenter','standardGear'])) pending('gear','只暂停几何路线，待确认啮合与加工条件');
    else if (fact('shifted')==='是'||fact('standardCenter')==='否'||fact('standardGear')==='否') {
      excluded('V2-H01-004','变位、非标中心距或超出自制标准齿轮范围');
      excluded('V2-H01-005','标准内啮合前提不齐');
      pending('gear',internal==='是' ? '核对内啮合变位、干涉或供应商资料' : '核对变位类型、中心距或供应商资料');
    } else {
      selected(geometry[0],'建立齿轮副符号、型式和转向基线');
      selected(geometry[1],'自制齿轮须确定齿条齿廓系数');
      selected(geometry[2],'需从结构或强度初算值圆整标准模数');
      const chosen=internal==='是'?geometry[4]:geometry[3];
      selected(chosen,internal==='是'?'标准内啮合，另核内齿圈与干涉':'标准外啮合、无变位、标准中心距');
      excluded(internal==='是'?geometry[3]:geometry[4],'内外啮合路线互斥');
      for (const id of [geometry[1],geometry[2],chosen]) {
        const edges=db.edges.get(id).filter(r=>prerequisites.has(r.type));
        requireCard(edges.length===(id===chosen?2:1) && edges.every(r=>plan.selected.some(c=>c.id===r.target)),
          'CARD_PREREQUISITE_UNRESOLVED: '+id);
        for(const edge of edges) plan.relations.push({...edge,mode:'全选，target 先于 owner'});
      }
      selected('V2-H01-017','几何、干涉和承载分别取证，卡内齿顶间隙表述待核');
      plan.relations.push({owner:'V2-H01-017',target:chosen,mode:'仅取本路线几何，干涉与承载需独立证据',
        evidence:db.cards.get('V2-H01-017').prereq});
    }
  }
  if (/硬度|A01-C11/i.test(text)) excluded('A01-C11','仅允许参考换算，仲裁和验收必须有对应实测证据');
  for(const id of text.match(/[A-Z][A-Z0-9]*-[A-Z0-9]+(?:-[A-Z0-9]+)*/g) ?? []) {
    if(db.paused.has(id)) excluded(id,'暂停或已并入其他编号，禁止单独触发');
    else if(db.cards.has(id) && !plan.selected.some(c=>c.id===id) && !plan.excluded.some(c=>c.id===id)
      && !plan.alternatives.some(c=>c.id===id) && !plan.pending.some(c=>c.id===id)) {
      if(expand && canInspect(id) && positive.includes(id)){
        if(!plan.requiredReview.includes(id))plan.requiredReview.push(id);
      } else if(!expand || positive.includes(id))pending(id,'只有编号或未核实的适用规则，待查正文');
    }
  }
  if(expand){
    if(baseline.modelScope){
      plan.assemblyRequired=!!(scope?.arm || /整机|总成|机构|装配体|生产线|机械手|机器人|减速[机器箱]|输送机|工作站|机床|车床|发动机|加工中心|风电机组|发电机组|搬运系统|成套设备|挖掘机|采煤机|掘进机|测量机|装盒机|空调机|车辆|整车|分拣|转向架|推进器/.test(positive))
        && !/单个零件|单件建模|仅.*(?:外壳|零件|支架|平台|底座)|只做.*零件/.test(positive);
      const upstream=new Set(plan.relations.filter(r=>r.mode?.startsWith('全选')).map(r=>r.target));
      plan.keywordGroups=scope?.groups??[];
      plan.requiredChecks=plan.keywordGroups.filter(g=>(
        ['scopeAccuracy','scopeWear','scopeThermal','scopeSignal'].includes(g.key) && !/仅验功能|热区外/.test(g.answer) ||
        /沿用现有|沿用既有|失电必须保持|只能接触边缘|仅边缘接触|非接触搬运|不能夹压|已有滚珠丝杠|已有直线电机/.test(g.answer)
      )).map(g=>g.key);
      plan.selectionAudit={
        相关性:plan.selected.map(c=>({id:c.id,reason:c.why})),
        完整性:{待核:plan.reviewTopics,需绑定验收项:plan.requiredChecks,条件缺口:plan.pending,装配体:plan.assemblyRequired},
        必要性:{待关联尺寸或校核:plan.selected.filter(c=>!upstream.has(c.id)).map(c=>c.id),排除:plan.excluded},
        专业性:plan.specialtyChecks,组合合理性:plan.relations.filter(r=>upstream.has(r.target))
      };
    }
    // Keep original input text, but don't ask for inaccessible or excluded sources.
    if(plan.inputGuide){
      const eligible=cardEligibility(plan,db,canInspect);
      for(const guide of Object.values(plan.inputGuide)){
        if(guide.references)guide.references=guide.references.filter(eligible);
      }
    }
    const terms=expandTerms([positive],db).filter(t=>dictionary.has(t)&&t.length<=16&&!qualifier.test(t)&&
      !/^(?:校核|分析|选型|检查|安装|适用|工作|要求|一台|建造|测试|正常|范围|调整|调节|工位|位置|必要|转动|空载|选定|确定|合理|设计|考虑|包含|负责|整体|必须|生产|主要|控制|驱动|性能|安全|用途|精度|传动)$/.test(t));
    // Frozen component names can guide local reading. Do not use them to
    // infer a combination from two weak cues or to expand a public query.
    const clauses=scopeFacts(baseline);
    const frozen=clauses.filter(f=>!f.direct&&!f.negative).map(f=>f.text);
    const extra=frozen.length?expandTerms(frozen,db).filter(t=>dictionary.has(t)&&t.length>=3&&!qualifier.test(t)
      &&!terms.includes(t)&&!clauses.some(f=>f.direct&&f.negative&&f.text.includes(t))):[];
    const topics=[...deliveryTopics(baseline,plan,db,clauses),...reviewTopics(positive,plan,db,terms,extra)];
    plan.selectionOptimization=planEngineeringCoverage(baseline,plan,db,canInspect,topics);
    // Verified I/O previews are not worker read receipts.
    const opt=plan.selectionOptimization;
    for(const hint of opt.readingHints){
      try{
        const guide=verifiedGuide(db.cards.get(hint.id),fullCard(hint.id,true,read));
        if(guide?.inputs)hint.inputs=guide.inputs.slice(0,120);
        if(guide?.outputs)hint.outputs=guide.outputs;
        if(guide?.references?.length)hint.sources=guide.references.filter(cardEligibility(plan,db,canInspect));
      }catch(error){
        (opt.unavailable??=[]).push({id:hint.id,error:error.message});
      }
    }
    if(opt.unavailable){
      opt.readingHints=opt.readingHints.filter(h=>!opt.unavailable.some(r=>r.id===h.id));
      opt.optionalRecommendations=opt.readingHints.slice(0,4).map(h=>h.id);
      if(opt.dispositionIds)opt.dispositionIds=opt.dispositionIds.filter(id=>!opt.unavailable.some(r=>r.id===id));
    }
    // 候选卡的直接输入来源优先于泛词命中。只给阅读线索，不增加必选或沿引用递归扩读。
    const required=new Set(opt.dispositionIds);
    const known=new Set([...plan.selected,...opt.readingHints].map(c=>c.id));
    const conflict=conditionFilter(positive),sources=[];
    for(const hint of opt.readingHints)if(required.has(hint.id))for(const id of hint.sources??[]){
      const card=db.cards.get(id);
      if(known.has(id)||!reviewFit(card,positive,conflict))continue;
      known.add(id);
      sources.push({id,title:card.title,layer:card.layer,for:[hint.id+' 的输入来源'],
        trigger:card.trigger?.slice(0,80),exclude:card.exclude?.slice(0,80)});
    }
    opt.readingHints.splice(required.size,0,...sources);
    opt.readBatches=[];
    for(let i=0;i<opt.readingHints.length;i+=4)opt.readBatches.push(opt.readingHints.slice(i,i+4).map(h=>h.id));
    const special=plan.selected.filter(c=>c.layer==='按需设计');
    const gaps=plan.selectionOptimization.uncovered.length;
    if(!opt.complete){
      const keys=modelSearchTerms(positive,terms.filter(t=>searchTopics.has(t)),plan.specialtyChecks??[]);
      if(keys.length)opt.webSearch={terms:keys,action:'prepare',data:{web:true,webTerms:keys},referenceOnly:true};
    }
    plan.coverage={status:!special.length?'尚无按需设计卡':plan.specialtySearchRequired?'仅部分覆盖，须专项复核':
      gaps?'初选存在未匹配的工程要求':'初选待复核',
      needsReview:!plan.selectionOptimization.complete||!special.length,designCards:special.length};
  }
  return plan;
}
