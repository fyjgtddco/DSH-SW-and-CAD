// 企业版是独立的工作副本。卡号、触发条件、依赖、物理关系、原文证据不从导入文件读取。
import fs from 'node:fs';
import {canInspect} from './catalog.js';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {resolveCardPackageDir} from './card-package.js';
const sha=b=>createHash('sha256').update(b).digest('hex');
const storeDefault=()=>process.env.DSH_CARD_STORE_DIR||join(homedir(),'.dsh','engineering-ui','expert-cards');
let rows;
let rulesSource=null;
const boundaries=JSON.parse(fs.readFileSync(new URL('原卡边界.json',import.meta.url),'utf8'));
// ══ 【2026-12-19 · 企标分类唯一数据源：弹窗下载的专家卡包】══════════════════════════
// 只认首次启动弹窗第 2 步下载到插件目录的 dsh-sw-and-cad-card/数据与核对/标准与企标.jsonl，
// 并校验锁定哈希；不再读桌面「机械设计专家卡_7781张_*」、不再回退到本包 lib/card-library/data，
// 也不再接受 DSH_CARD_STANDARD_DIR 覆盖。未下载 → standards() 抛错，图鉴显示未下载/空白。
const STANDARD_SOURCES = [
  { file:'标准与企标.jsonl', sha:'db96e995eb64eb558b2450b68ddb457746fb6dd56cb1599f00e93f2572539d68' }
];
function standards() {
  const cardDir=resolveCardPackageDir();
  const dir=cardDir?join(cardDir,'数据与核对'):null;
  if(rows && rulesSource===dir)return rows;
  rows=undefined; rules=undefined; rulesSource=dir;
  if(!dir) throw Error('企标分类数据不可用：尚未下载专家卡。请在工程模式首次启动弹窗第 2 步下载专家卡包 dsh-sw-and-cad-card。');
  const tried=[];
  for(const {file,sha:pin} of STANDARD_SOURCES){
    const path=join(dir,file);
    try{
      const raw=fs.readFileSync(path);
      if(sha(raw)!==pin){ tried.push(path+' (版本不符)'); continue; }
      rows=new Map(raw.toString('utf8').trim().split(/\r?\n/).map(l=>{const row=JSON.parse(l);return [row.id,row];}));
      return rows;
    }catch(e){ tried.push(path+' ('+(e.code||e.message)+')'); }
  }
  throw Error('企标分类数据不可用：已查找 '+tried.join('；')+'。请确认专家卡包 dsh-sw-and-cad-card 的「数据与核对/标准与企标.jsonl」完整（可在首次启动弹窗第 2 步重新下载）。');
}
function standard(id) {
  const row=standards().get(id);
  if(!row) throw Error('此卡缺少企标分类。');
  return row;
}
function file(id,store){
  if(!store||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(id)) throw Error('企业卡目录或卡号无效。');
  return join(store,'enterprise',id+'.json');
}
function current(id,store){
  try{
    const bytes=fs.readFileSync(file(id,store));
    const data=JSON.parse(bytes);
    if(data.id!==id)throw Error('企业卡记录与当前卡号不符。');
    return {...data,revision:sha(bytes)};
  }catch(e){if(e.code==='ENOENT')return {id,revision:null,card:null};throw e;}
}
function rule(row){
  const {decision,candidate,retain,review,source_status,flags,explicit_codes}=row;
  const lock=['保持原依据','暂停或仅参考'].includes(decision)?'本卡'+decision+'，不允许替换。':
    (review==='先补证或排疑'||flags.length||source_status!=='检索候选，使用前查原卡')?'此卡须先核清来源与待核项，暂不可替换。':'';
  return {decision,candidate,retain,lock,codes:explicit_codes.map(c=>c.code),
    routed:(Object.hasOwn(boundaries,row.id)||canInspect(row.id))&&row.id!=='A01-C11'};
}
let rules;
export function enterpriseRules(){
  // 列表只读一次分类表，避免逐张读写工作副本。
  return rules??=new Map(Array.from(standards(),([id,row])=>[id,rule(row)]));
}
export function enterpriseInfo(id,store=storeDefault()){
  const {review,source_status,flags,sources,enterprise_context,direct_consumers}=standard(id);
  const saved=current(id,store);
  return {...saved,...enterpriseRules().get(id),review,source_status,flags,sources,enterprise_context,consumers:direct_consumers,
    expired:!!saved.card&&saved.card.until<today()};
}
function today(){
  const d=new Date();
  return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
}
function validate(id,card){
  const row=standard(id);
  const fields=['id','text','title','doc','version','clause','scope','evidence','until','change','field','issuer'];
  if(!card||card.id!==id||card.field!==row.candidate||Object.keys(card).some(k=>!fields.includes(k)))
    throw Error('卡号或可改项不匹配，或导入了额外字段。请使用当前卡模板。');
  if(fields.some(k=>typeof card[k]!=='string'||!card[k].trim()||card[k].includes('\0')||
    card[k].length>(k==='text'?48000:k==='change'?1500:300))) throw Error('请补齐企业卡正文、变更值、企业文件信息和审批凭据。正文最多 48,000 字。');
  if(card.issuer!=='本企业') throw Error('采购标准或手册引用厂标不能直接作为自有企标。');
  if(!/^\d{4}-\d\d-\d\d$/.test(card.until)||!Number.isFinite(Date.parse(card.until))||
     new Date(card.until).toISOString().slice(0,10)!==card.until||card.until<today())throw Error('有效期不明或已过期，请核对版本。');
  if(/^(?:无|无效|未知|暂无|待核|待定|未审批|未批准|不明|待补|N\/A|[-—]+)$/i.test(card.evidence.trim())||
     /模拟|测试|示例|未批准|待审批|\b(?:TEST|MOCK|SIMULATED)\b/i.test([card.doc,card.version,card.evidence].join(' ')))
    throw Error('请提供实际企业文件及审批记录，不能使用模拟或待核凭据。');
  if(id==='V2-H01-003') {
    const values=card.change.trim().split(/[,，、\s]+/).map(Number);
    if(new Set(values).size!==values.length || !values.every(n=>[1,1.25,1.5,2,2.5,3,4,5,6,8,10,12,16,20,25,32,40,50].includes(n)))
      throw Error('此卡只接受原表第Ⅰ系列的模数优先序，单位 mm，数字用逗号分隔，不能重复。');
  }
  if(id==='V2-H01-002' && !(/图样|图号|图纸/.test(card.change)&&/刀具|滚刀|插刀/.test(card.change)))
    throw Error('请在变更值中同时注明配对图样与刀具。');
}
export function previewEnterprise(id,store,card,archived){
  const info=enterpriseInfo(id,store);
  checkCard(info,card,archived);
  return {baseRevision:info.revision,previous:info.card&&{doc:info.card.doc,version:info.card.version,
    change:info.card.change},unchanged:isDeepStrictEqual(info.card,card)};
}
function checkCard(info,card,archived){
  if(archived||info.lock)throw Error(info.lock||'请先恢复已归档的卡。');
  validate(info.id,card);
}
export function changeEnterprise(id,store,body,archived){
  const info=enterpriseInfo(id,store);
  if(body.baseRevision!==info.revision)throw Error('企业卡版本已变化，请刷新后重新对照。');
  const revert=body.action==='enterprise-reset';
  if(!revert){
    checkCard(info,body.card,archived);
    if(body.confirmed!==true)throw Error('请确认已核查适用要求、合同和变更范围。');
    if(isDeepStrictEqual(info.card,body.card))return {ok:true,id,unchanged:true};
  }else if(!info.card)throw Error('没有可撤销的企业卡。');
  const dest=file(id,store),tmp=dest+'.'+randomUUID()+'.tmp';
  fs.mkdirSync(join(store,'enterprise'),{recursive:true});
  const data={id,updatedAt:new Date().toISOString(),changeId:randomUUID(),card:revert?null:body.card};
  try{
    fs.writeFileSync(tmp,JSON.stringify(data),{flag:'wx',flush:true});
    if(current(id,store).revision!==info.revision)throw Error('企业卡版本冲突。');
    if(info.revision){
      const history=join(store,'enterprise','history');
      fs.mkdirSync(history,{recursive:true});
      fs.copyFileSync(dest,join(history,id+'.'+info.revision+'.json'));
    }
    fs.renameSync(tmp,dest);
  }finally{fs.rmSync(tmp,{force:true});}
  return {ok:true,id,action:body.action};
}
export function workingCard(id,store=storeDefault(),check=true){
  const data=current(id,store);
  if(!data.card||!check)return data;
  const info=enterpriseInfo(id,store);
  if(info.lock) throw Error(info.lock);
  validate(id,data.card);
  return {...data,retain:info.retain,decision:info.decision};
}
