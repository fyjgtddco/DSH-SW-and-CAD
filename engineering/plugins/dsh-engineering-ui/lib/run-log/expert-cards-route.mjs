/**
 * expert-cards-route.mjs — /dsh-engineering-ui/expert-cards（专家卡子目录；宿主侧）
 * ==========================================================================
 * 归属（2026-12-17 用户口径）：
 *   「卡片归纳为『工程设计分析』插件的目录下，不用新开一个内容库；在右边能看到
 *    卡片，文字可以改，也能归档、恢复；按七卷分类总表检索和分类。」
 *
 * 数据分层（【2026-12-19 · 唯一数据源：首次启动弹窗第 2 步下载的专家卡包 dsh-sw-and-cad-card】）：
 *   只读 <dsh-engineering-ui 插件根>/dsh-sw-and-cad-card/：
 *     数据与核对/全卡.jsonl、关系.jsonl、复核线索.json、验证报告.json、标准与企标.jsonl ← 只读，不写一个字节
 *     逐卡/<层级>/第N卷/<卡号>.md（单卡 Markdown，正文与分类摘要）                  ← 只读
 *     01_七卷专家卡分类总表.xlsx
 *   用户草稿层 <DSH_CARD_STORE_DIR>/cards/<id>.json 或 ~/.dsh/engineering-ui/expert-cards ← 本插件自己的数据目录
 *   不再读桌面「机械设计专家卡_7781张_*」、不再读 Z:/可、不回退到七阶段包内自带 data/；
 *   未下载时列表返回空白态 installed:false（0 张），单卡/写入返回 EXPERT_CARDS_NOT_INSTALLED。
 *     { id, text, title?, updatedAt, archivedAt?, original? }
 *     · 保存：写 text（可含标题等修改），保留 original 摘要供「还原原文」
 *     · 归档：只标记 archivedAt，不删文字；归档后默认列表不显示，可切到「已归档」查看
 *     · 恢复：清掉 archivedAt；「还原原文」清掉草稿回到索引原文
 *
 * 分类口径：按《01_七卷专家卡分类总表.xlsx》的「全卡分类」表（与全卡.jsonl 同源同值）：
 *   主层级 layer / 卷 vol / 领域 domain / 主题 topic / 任务性质 kind / 约束建议 force /
 *   检索关键词 keywords / 使用提示 use / 待核 flags / 依赖核对 depstate。
 *   宿主启动时按需加载 xlsx 的筛选分类（Node 无 xlsx 依赖时用内置轻量解析；
 *   失败则退回 jsonl 同名字段并在 meta.catalogSource 注明来源，绝不假装成功）。
 *
 * 接口（同一路径，按 method + action 区分）：
 *   GET  ?action=list&q=&vol=&layer=&domain=&kind=&force=&use=&sort=&status=active|archived|all&offset=&limit=&focus=
 *   GET  ?action=source&id=            → 单卡原文 + 是否有草稿 + 状态
 *   POST action=save   { id, text, title?, baseUpdatedAt? }  → 保存草稿（乐观并发：版本冲突返回 VERSION_CONFLICT）
 *   POST action=archive { id }                              → 归档（幂等）
 *   POST action=restore { id }                              → 恢复
 *   POST action=reset  { id }                               → 还原为索引原文（删除草稿）
 *   旧参数 view=list/card/source 仍兼容 GET（view=source 等价 action=source；view=list 等价 action=list）。
 *   POST 必须是 JSON、同源（由宿主 guardRoute 检查来源），单次 body 上限 2MB，文字上限 200,000 字符。
 *
 * 只返回检索所需的摘要字段（不分发 15MB 索引全文）；浏览器只保留当前页 + 当前卡。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { resolveDownloadedCardDir } from '../first-run.mjs';

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 30;
const MAX_QUERY_TERMS = 8;
const MAX_QUERY_LEN = 160;
const MAX_TEXT_CHARS = 200_000;
const MAX_TITLE_CHARS = 300;
const MAX_BODY_BYTES = 2_000_000;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const INDEX_FILE = '全卡.jsonl';
const RELATIONS_FILE = '关系.jsonl';
// ══ 【2026-12-19 · 专家卡唯一数据源】══════════════════════════════════════
// 只读「首次启动弹窗第 2 步下载」到插件目录的专家卡包：
//     <dsh-engineering-ui 插件根>/dsh-sw-and-cad-card/
//       ├─ 数据与核对/全卡.jsonl、关系.jsonl、复核线索.json、验证报告.json、标准与企标.jsonl
//       ├─ 逐卡/<层级>/第N卷/<卡号>.md（单卡 Markdown 正文）
//       └─ 01_七卷专家卡分类总表.xlsx
// 不再读桌面「机械设计专家卡_7781张_*」、不再读原文 Z:/可、不再回退到七阶段包内自带的
// lib/card-library/data 副本，也不再接受 DSH_CARD_INDEX_DIR / DSH_CARD_SOURCE_DIR 覆盖。
// 没下载（或下载不完整）→ 返回空数据，由前端显示空白/未下载状态。
const WORKBOOK_FILE = '01_七卷专家卡分类总表.xlsx';
const EXCERPT_MAX_LINES = 400;
const EXCERPT_MAX_CHARS = 48000;

/** 弹窗下载的专家卡包目录；未下载返回 null。 */
function downloadedCardDir() {
  try {
    const d = resolveDownloadedCardDir();
    return d && fs.existsSync(d) ? d : null;
  } catch (e) { return null; }
}

/** 缺省索引目录：只认弹窗下载的专家卡包内「数据与核对」。 */
export function defaultExpertCardIndexDir() {
  const cardDir = downloadedCardDir();
  if (!cardDir) return '';
  const dir = path.join(cardDir, '数据与核对');
  return fs.existsSync(path.join(dir, INDEX_FILE)) ? dir : '';
}

/** 缺省原文根：只认弹窗下载的专家卡包内「逐卡」。 */
export function defaultExpertCardSourceRoot() {
  const cardDir = downloadedCardDir();
  if (!cardDir) return '';
  const dir = path.join(cardDir, '逐卡');
  return fs.existsSync(dir) ? dir : '';
}

/** 缺省草稿层目录（用户可写；与只读索引分离）。 */
export function defaultExpertCardStoreDir() {
  const env = String(process.env.DSH_CARD_STORE_DIR || '').trim();
  if (env) return env;
  const home = process.env.USERPROFILE || process.env.HOME || (() => { try { return os.homedir(); } catch (e) { return ''; } })();
  return home ? path.join(home, '.dsh', 'engineering-ui', 'expert-cards') : '';
}

function defaultQueryOf(req) {
  try {
    return new URL(String((req && req.url) || '/'), 'http://127.0.0.1').searchParams;
  } catch (e) {
    return new URLSearchParams('');
  }
}

function readJsonlFile(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try { out.push(JSON.parse(line)); } catch (e) {
      throw new Error('专家卡索引不是合法 JSONL：' + path.basename(file) + ' 第 ' + (i + 1) + ' 行');
    }
  }
  return out;
}

/* ───────────────────────── 轻量 XLSX 分类读取（无第三方依赖） ───────────────────────── */

/** 解析 ZIP 中央目录，返回 { 文件名: Buffer }。仅用于读取本机总表。 */
function unzipEntries(buf) {
  const out = new Map();
  // 找 End of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('xlsx: 不是合法 ZIP（找不到中央目录）');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('xlsx: 中央目录损坏');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const lp = localOff;
    if (buf.readUInt32LE(lp) !== 0x04034b50) throw new Error('xlsx: 本地文件头损坏');
    const lNameLen = buf.readUInt16LE(lp + 26);
    const lExtraLen = buf.readUInt16LE(lp + 28);
    const dataStart = lp + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    if (method === 0) out.set(name, comp);
    else if (method === 8) out.set(name, inflateRawSync(comp));
    else throw new Error('xlsx: 不支持的压缩方式 ' + method);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function xmlDecode(s) {
  return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');
}

/** 读取 xlsx「全卡分类」表 → Map<卡号, {layer,vol,domain,topic,kind,force,keywords,use,flags,depstate}>。 */
export function loadWorkbookClassification(file) {
  const buf = fs.readFileSync(file);
  const zip = unzipEntries(buf);
  const sharedBuf = zip.get('xl/sharedStrings.xml');
  const shared = [];
  if (sharedBuf) {
    const sx = sharedBuf.toString('utf8');
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(sx))) {
      const parts = [];
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tRe.exec(m[1]))) parts.push(xmlDecode(tm[1]));
      shared.push(parts.join(''));
    }
  }
  // workbook.xml + rels → 找到「全卡分类」对应的 sheet 文件
  const wbXml = zip.get('xl/workbook.xml').toString('utf8');
  const relsXml = zip.get('xl/_rels/workbook.xml.rels').toString('utf8');
  const relMap = new Map();
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  let rm;
  while ((rm = relRe.exec(relsXml))) {
    const id = /\bId="([^"]+)"/.exec(rm[1]); const target = /\bTarget="([^"]+)"/.exec(rm[1]);
    if (id && target) relMap.set(id[1], target[1].replace(/^\//, '').replace(/^xl\//, ''));
  }
  let sheetPath = null;
  const shRe = /<sheet\b([^>]*?)\/?>/g;
  let sm;
  while ((sm = shRe.exec(wbXml))) {
    const nm = /\bname="([^"]+)"/.exec(sm[1]); const rid = /\br:id="([^"]+)"/.exec(sm[1]);
    if (nm && xmlDecode(nm[1]) === '全卡分类' && rid) { const t = relMap.get(rid[1]); if (t) sheetPath = 'xl/' + t; }
  }
  if (!sheetPath || !zip.has(sheetPath)) throw new Error('xlsx: 找不到「全卡分类」工作表');
  const sx = zip.get(sheetPath).toString('utf8');
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowM;
  const colIndex = (ref) => { const m = /^([A-Z]+)/.exec(ref); let n = 0; for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  while ((rowM = rowRe.exec(sx))) {
    const cells = [];
    const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cRe.exec(rowM[1]))) {
      const attrs = cm[1];
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs);
      const type = /\bt="([^"]+)"/.exec(attrs);
      const inner = cm[2] || '';
      let val = '';
      if (type && type[1] === 'inlineStr') {
        const parts = []; const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g; let tm;
        while ((tm = tRe.exec(inner))) parts.push(xmlDecode(tm[1])); val = parts.join('');
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        if (v) {
          val = xmlDecode(v[1]);
          if (type && type[1] === 's') val = shared[Number(val)] ?? '';
        }
      }
      if (ref) cells[colIndex(ref[1])] = val;
    }
    rows.push(cells);
  }
  if (!rows.length) throw new Error('xlsx: 全卡分类表为空');
  const header = rows[0].map((x) => String(x || '').trim());
  const col = (name) => header.indexOf(name);
  const need = ['原卡号', '主层级', '卷', '领域', '主题', '任务性质', '约束建议', '检索关键词', '使用提示', '待核事项', '依赖核对'];
  for (const k of need) if (col(k) < 0) throw new Error('xlsx: 缺少列 ' + k);
  const map = new Map();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || !r[col('原卡号')]) continue;
    const id = String(r[col('原卡号')]).trim();
    const split = (s) => String(s || '').replace(/；/g, ';').split(';').map((x) => x.trim()).filter(Boolean);
    map.set(id, {
      layer: String(r[col('主层级')] || '').trim(),
      vol: String(r[col('卷')] || '').trim(),
      domain: String(r[col('领域')] || '').trim(),
      topic: String(r[col('主题')] || '').trim(),
      kind: String(r[col('任务性质')] || '').trim(),
      force: String(r[col('约束建议')] || '').trim(),
      keywords: split(r[col('检索关键词')]),
      use: String(r[col('使用提示')] || '').trim(),
      flags: split(r[col('待核事项')]),
      depstate: String(r[col('依赖核对')] || '').trim(),
    });
  }
  return map;
}

/* ───────────────────────── 索引与检索 ───────────────────────── */

/** 搜索用串：卡号、标题、触发/排除、关键词、领域、主题等（小写）。 */
function buildHaystack(c) {
  const parts = [
    c.id, c.title, c.original_title, c.trigger, c.exclude, c.inputs, c.outputs,
    c.prereq, c.next, c.invalidate, c.domain, c.topic, c.group, c.post,
    c.kind, c.layer, c.status, c.use, c.reason, c.basis, c.force, c.depstate,
  ];
  if (Array.isArray(c.keywords)) parts.push(c.keywords.join(' '));
  if (Array.isArray(c.flags)) parts.push(c.flags.join(' '));
  if (Array.isArray(c.roles)) parts.push(c.roles.join(' '));
  return parts.filter((x) => x !== null && x !== undefined && x !== '').join('\n').toLowerCase();
}

/** 把 locations 的 "path#L123" 拆成 { relPath, line, isIndex, fileName }。 */
function parseCardLocations(card) {
  const raw = Array.isArray(card && card.locations) ? card.locations : [];
  const out = [];
  for (const entry of raw) {
    const str = String(entry == null ? '' : entry);
    let rel = str;
    let line = 1;
    const hash = str.lastIndexOf('#L');
    if (hash >= 0) {
      const tail = str.slice(hash + 2);
      if (/^\d+$/.test(tail)) { rel = str.slice(0, hash); line = Math.max(1, parseInt(tail, 10) || 1); }
    }
    const relPath = rel.replace(/\\/g, '/');
    out.push({
      relPath,
      line,
      fileName: relPath.split('/').pop() || relPath,
      isIndex: /(^|\/)(index|索引)\.jsonl?$/i.test(relPath),
    });
  }
  return out;
}

let cachedIndex = null;

/** 进程内只读缓存：全卡索引 mtime/size 变化即重载；xlsx 分类按 mtime 缓存；关系表按 mtime 缓存。 */
export function loadExpertCardIndex(indexDir) {
  if (!indexDir) throw new Error('专家卡索引目录未配置');
  const cardsFile = path.join(indexDir, INDEX_FILE);
  const relFile = path.join(indexDir, RELATIONS_FILE);
  const wbFile = path.join(indexDir, '..', WORKBOOK_FILE);
  const st = fs.statSync(cardsFile);
  let relKey = '';
  try { const rs = fs.statSync(relFile); relKey = rs.mtimeMs + ':' + rs.size; } catch (e) { relKey = ''; }
  let wbKey = '';
  try { const ws = fs.statSync(wbFile); wbKey = ws.mtimeMs + ':' + ws.size; } catch (e) { wbKey = ''; }
  const key = [path.resolve(indexDir), st.mtimeMs, st.size, relKey, wbKey].join('|');
  if (cachedIndex && cachedIndex.key === key) return cachedIndex;
  const rows = readJsonlFile(cardsFile);
  const cards = new Map();
  const order = [];
  const hay = new Map();
  const facets = { vols: new Map(), layers: new Map(), domains: new Map(), kinds: new Map(), forces: new Map(), uses: new Map() };
  const bump = (m, v) => { if (v === null || v === undefined || v === '') return; m.set(String(v), (m.get(String(v)) || 0) + 1); };
  // 分类总表（xlsx「全卡分类」）：按用户口径以此表为检索分类口径；与 jsonl 同名字段同值。
  // 若本机没有 xlsx 或解析失败，退回 jsonl 的等价字段并注明 catalogSource，不假装已用表。
  let classification = null;
  let catalogSource = 'jsonl';
  let catalogError = '';
  try {
    const wb = loadWorkbookClassification(wbFile);
    if (wb.size === rows.length) { classification = wb; catalogSource = 'xlsx'; }
    else catalogError = 'xlsx 行数（' + wb.size + '）与索引（' + rows.length + '）不一致，已回退 jsonl 字段';
  } catch (e) { catalogError = String((e && e.message) || e); }
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) continue;
    if (classification) {
      const w = classification.get(row.id);
      if (w) {
        row.layer = w.layer || row.layer; row.vol = /^\d+$/.test(w.vol) ? Number(w.vol) : row.vol;
        row.domain = w.domain || row.domain; row.topic = w.topic || row.topic; row.kind = w.kind || row.kind;
        row.force = w.force || row.force; row.keywords = w.keywords.length ? w.keywords : row.keywords;
        row.use = w.use || row.use; row.flags = w.flags; row.depstate = w.depstate || row.depstate;
      }
    }
    cards.set(row.id, row);
    order.push(row.id);
    hay.set(row.id, buildHaystack(row));
    bump(facets.vols, row.vol); bump(facets.layers, row.layer); bump(facets.domains, row.domain);
    bump(facets.kinds, row.kind); bump(facets.forces, row.force); bump(facets.uses, row.use);
  }
  // 复核线索（前置循环组、未解析编号）用于流程召回理由；缺失则不影响检索。
  let cycles = new Set(); let unresolved = new Set();
  try {
    const audit = JSON.parse(fs.readFileSync(path.join(indexDir, '复核线索.json'), 'utf8'));
    cycles = new Set((audit.前置循环 || []).flat());
    unresolved = new Set((audit.编号未对齐 || []).map((r) => r[0]));
  } catch (e) { /* 复核线索缺失时理由降级为待核 */ }
  // 关系表（按 owner 归组）：只用于单卡详情的关联关系与计数，不在列表接口下发。
  let relations = [];
  try { if (relKey) relations = readJsonlFile(relFile); } catch (e) { relations = []; }
  const outMap = new Map(); const inMap = new Map();
  for (const r of relations) {
    if (!r || !r.owner || !r.target) continue;
    if (!outMap.has(r.owner)) outMap.set(r.owner, []);
    outMap.get(r.owner).push(r);
    if (!inMap.has(r.target)) inMap.set(r.target, []);
    inMap.get(r.target).push(r);
  }
  const sortFacet = (m, numeric) => Array.from(m.entries()).map(([value, count]) => ({ value, count }))
    .sort((a, b) => numeric ? Number(a.value) - Number(b.value) : b.count - a.count || String(a.value).localeCompare(String(b.value), 'zh-CN'));
  cachedIndex = {
    key, indexDir, cards, order, hay, relations, outMap, inMap, indexMtime: st.mtimeMs,
    catalogSource, catalogError, cycles, unresolved,
    facets: {
      vols: sortFacet(facets.vols, true), layers: sortFacet(facets.layers, false), domains: sortFacet(facets.domains, false),
      kinds: sortFacet(facets.kinds, false), forces: sortFacet(facets.forces, false), uses: sortFacet(facets.uses, false),
    },
  };
  return cachedIndex;
}

/** 原文相对路径限制在原文根内；越界 / 空路径返回 null。 */
function resolveInsideRoot(root, relPath) {
  if (!root || !relPath) return null;
  try {
    const rootAbs = path.resolve(root);
    const abs = path.resolve(rootAbs, relPath);
    if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
    return abs;
  } catch (e) { return null; }
}

function makeStatCache(sourceRoot) {
  const cache = new Map();
  return function statOf(relPath) {
    if (cache.has(relPath)) return cache.get(relPath);
    let out = { exists: false, mtimeMs: null, size: null };
    try {
      const abs = resolveInsideRoot(sourceRoot, relPath);
      if (abs) {
        const st = fs.statSync(abs);
        if (st.isFile()) out = { exists: true, mtimeMs: st.mtimeMs, size: st.size };
      }
    } catch (e) { /* 不可访问 → exists:false */ }
    cache.set(relPath, out);
    return out;
  };
}

/** 卡片修改时间：优先原文正文文件的 mtime；索引文件不算原文修改。
 *  【2026-12-19】弹窗下载的专家卡包：正文在 <逐卡>/<层级>/第N卷/<卡号>.md，
 *  index 里的 locations 仍指向原始资料 Z:/可 的相对路径（不用于读取）。
 *  这里优先找下载包内的逐卡 Markdown；找不到再按旧逻辑检查 sourceRoot 下的 locations。 */
function sourceMtimeOf(card, statOf, sourceRoot) {
  try {
    const md = findCardMarkdown(sourceRoot, card && card.id);
    if (md) { const st = fs.statSync(md); return st.mtimeMs; }
  } catch (e) { /* 继续旧逻辑 */ }
  let content = null;
  let any = null;
  for (const loc of parseCardLocations(card)) {
    const s = statOf(loc.relPath);
    if (!s.exists) continue;
    if (any === null || s.mtimeMs > any) any = s.mtimeMs;
    if (!loc.isIndex && (content === null || s.mtimeMs > content)) content = s.mtimeMs;
  }
  return content !== null ? content : any;
}

/* ───────────────── 下载专家卡包：逐卡 Markdown 定位（只读） ───────────────── */
let cardMdMapCache = null; // { root, map: Map<id, absPath> }
function findCardMarkdown(sourceRoot, id) {
  if (!sourceRoot || !id) return null;
  const root = path.resolve(sourceRoot);
  if (!cardMdMapCache || cardMdMapCache.root !== root) {
    const map = new Map();
    try {
      const stack = [root];
      while (stack.length) {
        const dir = stack.pop();
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
        for (const ent of entries) {
          const abs = path.join(dir, ent.name);
          if (ent.isDirectory()) { stack.push(abs); continue; }
          if (!ent.isFile()) continue;
          if (!/\.md$/i.test(ent.name) || ent.name === '先读我.md') continue;
          const cid = ent.name.slice(0, -3);
          if (!map.has(cid)) map.set(cid, abs);
        }
      }
    } catch (e) { /* 目录不可读 → 空 map */ }
    cardMdMapCache = { root, map };
  }
  return cardMdMapCache.map.get(String(id)) || null;
}

function clampInt(raw, min, max, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function cleanText(raw) {
  return String(raw == null ? '' : raw).replace(/\u0000/g, '').trim();
}

/** 标题行若以另一张卡的卡号开头，则原文摘录到此为止。 */
function headingStartsOtherCard(headingText, cardId) {
  const m = /^([A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+)/.exec(String(headingText || '').trim());
  return !!(m && m[1] !== cardId);
}

/** 读取一张卡从一个原文位置开始的摘录（Markdown 到下一张卡标题为止；JSONL 只取该行）。 */
function excerptFor(card, loc, abs) {
  const raw = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
  const st = fs.statSync(abs);
  const ext = path.extname(abs).toLowerCase();
  const lines = raw.split(/\r?\n/);
  const startLine = Math.max(1, Math.min(loc.line, Math.max(1, lines.length)));
  if (ext === '.jsonl' || ext === '.json') {
    const rawLine = lines[startLine - 1] || '';
    let text = rawLine;
    let format = 'text';
    try {
      const parsed = JSON.parse(rawLine);
      if (parsed && typeof parsed === 'object') { text = JSON.stringify(parsed, null, 2); format = 'json'; }
    } catch (e) { /* 原样返回该行 */ }
    return { format, text, startLine, endLine: startLine, totalLines: lines.length, truncated: false, mtimeMs: st.mtimeMs, size: st.size };
  }
  const out = [];
  let chars = 0;
  let truncated = false;
  for (let i = startLine - 1; i < lines.length; i++) {
    const line = lines[i];
    if (i > startLine - 1) {
      const hm = /^#{1,6}\s+(.*)$/.exec(line);
      if (hm && headingStartsOtherCard(hm[1], card.id)) break;
    }
    if (out.length >= EXCERPT_MAX_LINES || chars + line.length + 1 > EXCERPT_MAX_CHARS) { truncated = true; break; }
    out.push(line);
    chars += line.length + 1;
  }
  // 去掉摘录末尾的空行（通常是下一张卡标题前的空行），行号范围与之保持一致。
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return {
    format: 'markdown',
    text: out.join('\n').replace(/\s+$/, ''),
    startLine,
    endLine: startLine + Math.max(0, out.length - 1),
    totalLines: lines.length,
    truncated,
    mtimeMs: st.mtimeMs,
    size: st.size,
  };
}

/**
 * 流程召回：沿用 dsh-engineering-seven-stage/lib/card-library/catalog.js 的 recall() 口径——
 *   把输入按空白/中文标点拆成词（长度≥2），只匹配卡号精确、标题包含、关键词精确；
 *   计分：卡号=100、关键词=4、标题=2；命中越多分越高。返回 Map<id,{score,matches,reason}>。
 * 说明：这是工作流「召回候选」口径，不代表签发/放行；正文全文命中由列表检索另行兜底。
 */
function recallScores(idx, rawQuery) {
  const words = [...new Set(String(rawQuery || '').split(/[\s，、。？！,;；]+/).filter((w) => w.length >= 2))];
  const out = new Map();
  if (!words.length) return out;
  for (const id of idx.order) {
    const card = idx.cards.get(id);
    const kws = Array.isArray(card.keywords) ? card.keywords : [];
    const title = String(card.title || '');
    const lowerId = card.id.toLowerCase();
    const matches = words.filter((w) => { const lw = w.toLowerCase(); return lowerId === lw || title.includes(w) || kws.includes(w); });
    if (!matches.length) continue;
    const score = matches.reduce((s, w) => s + (lowerId === w.toLowerCase() ? 100 : kws.includes(w) ? 4 : 2), 0);
    const reason = String(card.use || '').startsWith('暂停') ? '暂停，禁止单独触发'
      : card.use === '仅参考' ? '仅参考，不能验收'
      : idx.cycles.has(id) ? '前置循环，待定迭代边界'
      : idx.unresolved.has(id) ? '引用未对齐，待核'
      : '候选，须核工况与原文';
    out.set(id, { score, matches, reason });
  }
  return out;
}

/* ───────────────────────── 草稿层（可写，独立于只读索引） ───────────────────────── */

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function draftFile(storeDir, id) {
  return path.join(storeDir, 'cards', id + '.json');
}

function readDraft(storeDir, id) {
  if (!storeDir) return null;
  try {
    const raw = fs.readFileSync(draftFile(storeDir, id), 'utf8');
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object' || d.id !== id) return null;
    return d;
  } catch (e) { return null; }
}

/** 原子写：临时文件 + rename，避免半截 JSON。 */
function writeDraft(storeDir, id, data) {
  ensureDir(path.join(storeDir, 'cards'));
  const file = draftFile(storeDir, id);
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return data;
}

function removeDraft(storeDir, id) {
  try { fs.unlinkSync(draftFile(storeDir, id)); return true; } catch (e) { if (e.code === 'ENOENT') return true; return false; }
}

/** 读所有草稿的轻量摘要（id → {updatedAt, archivedAt, title, edited}），用于列表状态标记。
 *  缓存签名 = 每个草稿文件的 name:mtimeMs:size（覆盖已有文件时目录 mtime 不变，必须看文件本身）。 */
let draftListCache = null;
function listDraftSummaries(storeDir) {
  if (!storeDir) return new Map();
  const dir = path.join(storeDir, 'cards');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch (e) { return new Map(); }
  const stats = [];
  for (const name of names) {
    try { const st = fs.statSync(path.join(dir, name)); stats.push(name + ':' + st.mtimeMs + ':' + st.size); } catch (e) { /* 文件刚被删除 */ }
  }
  const sig = stats.join('|');
  if (draftListCache && draftListCache.dir === dir && draftListCache.sig === sig) return draftListCache.map;
  const map = new Map();
  for (const name of names) {
    const id = name.slice(0, -5);
    const d = readDraft(storeDir, id);
    if (d) map.set(id, { updatedAt: d.updatedAt || null, archivedAt: d.archivedAt || null, title: d.title || null, edited: typeof d.text === 'string' });
  }
  draftListCache = { dir, sig, map };
  return map;
}

/** 读取 POST JSON body（带大小上限）。 */
function readJsonBody(req) {
  return new Promise((resolve) => {
    if (!req || typeof req.on !== 'function') return resolve({ ok: false, error: '缺少请求体' });
    let size = 0; const chunks = [];
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { finish({ ok: false, error: '请求体过大（上限 2MB）' }); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const obj = JSON.parse(text || '{}');
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return finish({ ok: false, error: '请求体必须是 JSON 对象' });
        finish({ ok: true, body: obj });
      } catch (e) { finish({ ok: false, error: '请求体不是合法 JSON' }); }
    });
    req.on('error', () => finish({ ok: false, error: '请求体读取失败' }));
  });
}

/** 去掉正文开头的标题行（"## V2-H01-004 标题"），得到纯正文；没有则原样返回。 */
function stripLeadingHeading(text) {
  return String(text || '').replace(/^\uFEFF/, '').replace(/^\s*#{1,6}\s+[^\n]*\n+/, '');
}

/**
 * @param {object} deps
 * @param {Function} deps.send (res, status, jsonBody) => void
 * @param {(req:any)=>URLSearchParams} [deps.queryOf]
 * @param {string|(()=>string)} [deps.indexDir]
 * @param {string|(()=>string)} [deps.sourceRoot]
 * @param {string|(()=>string)} [deps.storeDir]
 */
export function createExpertCardsHandler(deps = {}) {
  const { send, queryOf, indexDir, sourceRoot, storeDir } = deps;
  if (typeof send !== 'function') throw new TypeError('expert-cards: send 必须注入');
  const getQuery = typeof queryOf === 'function' ? queryOf : defaultQueryOf;
  const dirOf = () => (typeof indexDir === 'function' ? indexDir() : (indexDir || defaultExpertCardIndexDir()));
  const rootOf = () => (typeof sourceRoot === 'function' ? sourceRoot() : (sourceRoot || defaultExpertCardSourceRoot()));
  const storeOf = () => (typeof storeDir === 'function' ? storeDir() : (storeDir === undefined ? defaultExpertCardStoreDir() : storeDir));

  /** 合并草稿后的有效卡片（标题/正文可改；归档只影响状态）。 */
  function effective(card, draft) {
    const title = draft && typeof draft.title === 'string' && draft.title.trim() ? draft.title.trim() : String(card.title || card.id);
    return { id: card.id, title, vol: card.vol, layer: card.layer, domain: card.domain, kind: card.kind, force: card.force, use: card.use, topic: card.topic, draft };
  }

  /** 未下载专家卡包时的统一应答（空白态，不报错、不伪造卡片）。 */
  function notInstalledReply() {
    return {
      ok: true, view: 'list', installed: false, total: 0, offset: 0, limit: DEFAULT_LIMIT, items: [], facets: { vols: [], layers: [], domains: [], kinds: [], forces: [], uses: [] },
      meta: { cards: 0, indexMtime: null, relations: 0, archived: 0, active: 0, catalogSource: 'jsonl', catalogError: '',
        status: 'active', sort: 'index', recallCount: 0, eligible: 0, standardError: '', groups: {}, installed: false },
    };
  }

  const enterprise=()=>import('../../../dsh-engineering-seven-stage/lib/card-library/enterprise.js');
  async function handleGet(q, idx) {
    const view = String(q.get('action') || q.get('view') || 'list');
    const statOf = makeStatCache(rootOf());
    const store = storeOf();
    const drafts = listDraftSummaries(store);

    if (view === 'list' || view === 'enterprise-map') {
      let rules,standardError='';
      try { rules=(await enterprise()).enterpriseRules(); }
      catch(e) { standardError='企标分类不可用，请核对分类文件。'+e.message; }
      if(view==='enterprise-map'){
        if(!rules)return {ok:false,error:standardError};
        return {ok:true,items:idx.order.map(id=>{
          const r=rules.get(id);
          return {id,title:idx.cards.get(id).title,field:r?.candidate,decision:r?.decision,routed:r?.routed,
            lock:drafts.get(id)?.archivedAt?'已归档，请先恢复':r?r.lock:'缺少企标分类'};
        })};
      }
      const volRaw = cleanText(q.get('vol'));
      const vol = /^[0-9]+$/.test(volRaw) ? Number(volRaw) : null;
      const layer = cleanText(q.get('layer'));
      const company=layer==='enterprise';
      const scope=company?cleanText(q.get('scope')):'';
      const groups=new Map();
      const domain = cleanText(q.get('domain'));
      const kind = cleanText(q.get('kind'));
      const force = cleanText(q.get('force'));
      const use = cleanText(q.get('use'));
      const wantStatus = cleanText(q.get('status')) || 'active';
      const queryText = cleanText(q.get('q')).slice(0, MAX_QUERY_LEN).toLowerCase();
      const terms = queryText ? queryText.split(/\s+/).filter(Boolean).slice(0, MAX_QUERY_TERMS) : [];
      const offset = clampInt(q.get('offset'), 0, 100000000, 0);
      const limit = clampInt(q.get('limit'), 1, MAX_LIMIT, DEFAULT_LIMIT);
      const sort = cleanText(q.get('sort')) || (terms.length ? 'recall' : 'index');
      const recall = terms.length ? recallScores(idx, queryText) : new Map();
      const matched = [];
      for (const id of idx.order) {
        const c = idx.cards.get(id);
        const d = drafts.get(id);
        const archived = !!(d && d.archivedAt);
        const policy=rules?.get(id);
        const allowed=policy && !policy.lock && !archived;
        if(company && !allowed)continue;
        if (wantStatus === 'active' && archived) continue;
        if (wantStatus === 'archived' && !archived) continue;
        if (vol !== null && Number(c.vol) !== vol) continue;
        if (!company && layer && String(c.layer || '') !== layer) continue;
        if (domain && String(c.domain || '') !== domain) continue;
        if (kind && String(c.kind || '') !== kind) continue;
        if (force && String(c.force || '') !== force) continue;
        if (use && String(c.use || '') !== use) continue;
        if (terms.length) {
          let hay = idx.hay.get(id) || '';
          if(policy)hay+='\n'+[policy.decision,policy.candidate,...policy.codes].join(' ').toLowerCase();
          if (d && typeof d.title === 'string' && d.title.trim()) hay += '\n' + d.title.toLowerCase();
          let ok = true;
          for (const t of terms) if (hay.indexOf(t) < 0) { ok = false; break; }
          if (!ok) continue;
        }
        if(allowed)groups.set(policy.decision,(groups.get(policy.decision)||0)+1);
        if(scope && policy.decision!==scope)continue;
        matched.push(id);
      }
      // 排序：recall（流程召回相关度：分数降序，同分保持索引顺序）或 index（索引原顺序）。
      if (sort === 'recall' && recall.size) {
        matched.sort((a, b) => (recall.get(b)?.score || 0) - (recall.get(a)?.score || 0));
      }
      if(company && q.get('template')==='1'){
        if(!rules)return {ok:false,error:standardError};
        return {ok:true,cards:matched.map(id=>{
          const r=rules.get(id);
          return {id,title:idx.cards.get(id).title,field:r.candidate,decision:r.decision,
            retain:r.retain,codes:r.codes,change:'',text:''};
        })};
      }
      let recallCount = 0;
      for (const id of matched) if (recall.has(id)) recallCount++;
      const items = matched.slice(offset, offset + limit).map((id) => {
        const c = idx.cards.get(id);
        const d = drafts.get(id);
        const eff = effective(c, d);
        const rule=rules?.get(id);
        return {
          standard:rule && !rule.lock && !d?.archivedAt ?
            {decision:rule.decision,candidate:rule.candidate,codes:rule.codes,routed:rule.routed}:null,
          id: c.id, title: eff.title, vol: c.vol, layer: c.layer, domain: c.domain, kind: c.kind, force: c.force, use: c.use, topic: c.topic,
          mtime: sourceMtimeOf(c, statOf, rootOf()) || null,
          archived: !!(d && d.archivedAt), edited: !!(d && d.edited), updatedAt: d && d.updatedAt || null,
          draftTitle: d && d.title || null,
          recall: recall.has(id) ? { score: recall.get(id).score, matches: recall.get(id).matches, reason: recall.get(id).reason } : null,
        };
      });
      // 各分类计数（不分页；只统计当前 status 范围内，供筛选项显示数量）。
      const facets = { vols: [], layers: [], domains: [], kinds: [], forces: [], uses: [] };
      const counters = { vols: new Map(), layers: new Map(), domains: new Map(), kinds: new Map(), forces: new Map(), uses: new Map() };
      const bump = (m, v) => { if (v === null || v === undefined || v === '') return; m.set(String(v), (m.get(String(v)) || 0) + 1); };
      let totalAll = 0; let archivedCount = 0; let eligible=0;
      for (const id of idx.order) {
        const c = idx.cards.get(id); const d = drafts.get(id); const archived = !!(d && d.archivedAt);
        if (archived) archivedCount++;
        if(!archived && rules?.get(id)?.lock==='')eligible++;
        if (wantStatus === 'active' && archived) continue;
        if (wantStatus === 'archived' && !archived) continue;
        totalAll++;
        bump(counters.vols, c.vol); bump(counters.layers, c.layer); bump(counters.domains, c.domain);
        bump(counters.kinds, c.kind); bump(counters.forces, c.force); bump(counters.uses, c.use);
      }
      const sortFacet = (m, numeric) => Array.from(m.entries()).map(([value, count]) => ({ value, count }))
        .sort((a, b) => numeric ? Number(a.value) - Number(b.value) : b.count - a.count || String(a.value).localeCompare(String(b.value), 'zh-CN'));
      facets.vols = sortFacet(counters.vols, true); facets.layers = sortFacet(counters.layers, false); facets.domains = sortFacet(counters.domains, false);
      facets.kinds = sortFacet(counters.kinds, false); facets.forces = sortFacet(counters.forces, false); facets.uses = sortFacet(counters.uses, false);
      return {
        ok: true, view: 'list', installed: true, total: matched.length, offset, limit, items, facets,
        meta: {
          cards: idx.cards.size, indexMtime: idx.indexMtime, relations: idx.relations.length,
          archived: archivedCount, active: idx.cards.size - archivedCount,
          catalogSource: idx.catalogSource || 'jsonl', catalogError: idx.catalogError || '',
          status: wantStatus, sort, recallCount,eligible,standardError,groups:Object.fromEntries(groups),
        },
      };
    }

    if (view === 'source') {
      const id = cleanText(q.get('id'));
      if (!id || id.length > 64 || !ID_RE.test(id)) return { ok: false, code: 'INVALID_CARD_ID', error: '卡号格式不合法' };
      const card = idx.cards.get(id);
      if (!card) return { ok: false, code: 'CARD_NOT_FOUND', error: '索引中没有这张卡：' + id };
      const draft = readDraft(store, id);
      const eff = effective(card, draft);
      let sd;
      let srcMeta;
      if (draft && typeof draft.text === 'string') {
        // 用户改过的文字：直接展示草稿正文，不再读原文件（但保留原始位置信息）。
        sd = { format: 'draft', text: draft.text, startLine: null, endLine: null, totalLines: null, truncated: false, mtimeMs: draft.updatedAt ? Date.parse(draft.updatedAt) || null : null, size: Buffer.byteLength(draft.text, 'utf8') };
        const locs = parseCardLocations(card);
        srcMeta = { relPath: locs[0] ? locs[0].relPath : '', fileName: locs[0] ? locs[0].fileName : '', line: locs[0] ? locs[0].line : null, mtimeMs: sd.mtimeMs };
      } else {
        const locs = parseCardLocations(card);
        if (!locs.length) return { ok: false, code: 'SOURCE_LOCATIONS_EMPTY', error: '这张卡在索引里没有原文位置记录' };
        let locIndex = 0;
        if (q.get('loc') !== null && q.get('loc') !== '') locIndex = clampInt(q.get('loc'), 0, locs.length - 1, 0);
        else { const firstContent = locs.findIndex((l) => !l.isIndex); if (firstContent >= 0) locIndex = firstContent; }
        const loc = locs[locIndex];
        // 【2026-12-19】优先读弹窗下载的专家卡包内逐卡 Markdown（<逐卡>/<层级>/第N卷/<卡号>.md）。
        //   下载包里的逐卡文件就是该卡正文与分类摘要的只读副本；不再去 Z:/可 或桌面找原文。
        const mdAbs = findCardMarkdown(rootOf(), id);
        if (mdAbs) {
          try {
            const rawMd = fs.readFileSync(mdAbs, 'utf8').replace(/^\uFEFF/, '');
            const stMd = fs.statSync(mdAbs);
            const mdLines = rawMd.split(/\r?\n/);
            sd = { format: 'markdown', text: rawMd.replace(/\s+$/, ''), startLine: 1, endLine: mdLines.length, totalLines: mdLines.length, truncated: false, mtimeMs: stMd.mtimeMs, size: stMd.size };
            const rel = path.relative(path.resolve(rootOf()), mdAbs).replace(/\\/g, '/');
            srcMeta = { relPath: rel, fileName: path.basename(mdAbs), line: 1, mtimeMs: sd.mtimeMs, size: sd.size };
          } catch (e) {
            return { ok: false, code: 'SOURCE_FILE_UNAVAILABLE', error: '专家卡包内逐卡文件当前不可读取：' + String((e && e.code) || (e && e.message) || e) };
          }
        } else {
        const abs = resolveInsideRoot(rootOf(), loc.relPath);
        if (!abs) return { ok: false, code: 'SOURCE_PATH_DENIED', error: '原文位置不在允许的只读目录内' };
        try { sd = excerptFor(card, loc, abs); } catch (e) {
          return { ok: false, code: 'SOURCE_FILE_UNAVAILABLE', error: '原文文件当前不可读取：' + String((e && e.code) || (e && e.message) || e) };
        }
        srcMeta = { relPath: loc.relPath, fileName: loc.fileName, line: loc.line, mtimeMs: sd.mtimeMs, size: sd.size };
        }
      }
      let standard;
      try { standard=(await enterprise()).enterpriseInfo(id,store); }
      catch(e) { standard={lock:'无法核对企标分类，请检查分类文件。'+e.message}; }
      return {
        ok: true, view: 'source', standard, id: card.id, title: eff.title, originalTitle: String(card.title || card.id),
        source: srcMeta, format: sd.format, text: sd.text, startLine: sd.startLine, endLine: sd.endLine, totalLines: sd.totalLines, truncated: sd.truncated,
        draft: draft ? { updatedAt: draft.updatedAt || null, archivedAt: draft.archivedAt || null, title: draft.title || null, hasText: typeof draft.text === 'string' } : null,
        originalText: draft && typeof draft.text === 'string' ? undefined : undefined,
        meta: { layer: card.layer, vol: card.vol, domain: card.domain, kind: card.kind, force: card.force, use: card.use, topic: card.topic, depstate: card.depstate },
      };
    }

    if (view === 'card') {
      // 兼容旧调用：单卡完整字段 + 出入关系（带相邻卡标题）。
      const id = cleanText(q.get('id'));
      if (!id || id.length > 64 || !ID_RE.test(id)) return { ok: false, code: 'INVALID_CARD_ID', error: '卡号格式不合法' };
      const card = idx.cards.get(id);
      if (!card) return { ok: false, code: 'CARD_NOT_FOUND', error: '索引中没有这张卡：' + id };
      const locs = parseCardLocations(card).map((loc) => {
        const s = statOf(loc.relPath);
        return { ...loc, exists: s.exists, mtimeMs: s.mtimeMs, size: s.size };
      });
      const decorate = (r) => {
        const t = idx.cards.get(r.target) || idx.cards.get(r.owner);
        return { ...r, title: t ? String(t.title || t.id) : '（索引未收录该卡号）' };
      };
      return {
        ok: true, view: 'card', card, locations: locs, sourceMtime: sourceMtimeOf(card, statOf, rootOf()), indexMtime: idx.indexMtime,
        relations: { out: (idx.outMap.get(id) || []).map(decorate), in: (idx.inMap.get(id) || []).map(decorate) },
        meta: { cards: idx.cards.size, relations: idx.relations.length },
      };
    }

    return { ok: false, code: 'UNKNOWN_VIEW', error: '未知的视图参数：' + view };
  }

  async function handlePost(req, body) {
    if(body.action==='enterprise-preview'||body.action==='enterprise-batch'){
      const applying=body.action==='enterprise-batch';
      const items=body.items;
      if(!Array.isArray(items)||!items.length||items.length>100 || (applying&&body.confirmed!==true))
        return {ok:false,error:'每次传输 1 至 100 项，写入前须确认本批采用范围。'};
      const idx=loadExpertCardIndex(dirOf()), store=storeOf();
      if(!store)return {ok:false,error:'未配置用户草稿目录'};
      const api=await enterprise();
      const counts=new Map();
      for(const item of items){
        const id=item?.card?.id;
        if(typeof id==='string')counts.set(id,(counts.get(id)||0)+1);
      }
      const results=items.map(item=>{
        const id=item?.card?.id;
        if(typeof id!=='string'||!ID_RE.test(id)||!idx.cards.has(id))return {ok:false,error:'卡号未收录'};
        if(counts.get(id)>1)return {ok:false,id,error:'同批卡号重复，未采用'};
        try {
          const archived=readDraft(store,id)?.archivedAt;
          if(!applying)return {ok:true,id,...api.previewEnterprise(id,store,item.card,archived)};
          return api.changeEnterprise(id,store,{action:'enterprise-apply',baseRevision:item.baseRevision,
            card:item.card,confirmed:true},archived);
        }catch(e){return {ok:false,id,error:e.message};}
      });
      return {ok:true,results};
    }
    const id = cleanText(body.id);
    if (!id || id.length > 64 || !ID_RE.test(id)) return { ok: false, code: 'INVALID_CARD_ID', error: '卡号格式不合法' };
    const idx = loadExpertCardIndex(dirOf());
    const card = idx.cards.get(id);
    if (!card) return { ok: false, code: 'CARD_NOT_FOUND', error: '索引中没有这张卡：' + id };
    const store = storeOf();
    if (!store) return { ok: false, code: 'STORE_UNAVAILABLE', error: '未配置用户草稿目录（DSH_CARD_STORE_DIR）' };
    const action = String(body.action || '').toLowerCase();
    const prev = readDraft(store, id);
    if(action==='enterprise-apply'||action==='enterprise-reset'){
      try {return (await enterprise()).changeEnterprise(id,store,body,prev?.archivedAt);}
      catch(e){return {ok:false,code:'ENTERPRISE_CARD_REJECTED',error:e.message};}
    }
    if(action==='archive' && fs.existsSync(path.join(store,'enterprise',id+'.json')) &&
        (await enterprise()).enterpriseInfo(id,store).card)
      return {ok:false,code:'ENTERPRISE_CARD_ACTIVE',error:'请先撤销企业卡，再归档原卡。'};

    if (action === 'save') {
      if (typeof body.text !== 'string') return { ok: false, code: 'TEXT_REQUIRED', error: '要保存的文字必须是字符串' };
      const text = body.text.replace(/\r\n/g, '\n');
      if (text.length > MAX_TEXT_CHARS) return { ok: false, code: 'TEXT_TOO_LONG', error: '文字过长（上限 ' + MAX_TEXT_CHARS + ' 字符）' };
      let title = prev && typeof prev.title === 'string' ? prev.title : null;
      if (body.title !== undefined) {
        if (typeof body.title !== 'string') return { ok: false, code: 'TITLE_INVALID', error: '标题必须是字符串' };
        title = body.title.trim().slice(0, MAX_TITLE_CHARS) || null;
      }
      // 乐观并发：客户端带上次看到的 updatedAt，不一致就拒绝覆盖，避免两个窗口互相盖掉。
      if (body.baseUpdatedAt !== undefined && String(body.baseUpdatedAt == null ? '' : body.baseUpdatedAt) !== String(prev && prev.updatedAt || '')) {
        return { ok: false, code: 'VERSION_CONFLICT', error: '这张卡已被另一个窗口或上一次保存更新，请刷新后再改', current: prev ? { updatedAt: prev.updatedAt || null, archivedAt: prev.archivedAt || null, title: prev.title || null } : null };
      }
      const now = new Date().toISOString();
      const next = {
        id, title, text,
        originalTitle: String(card.title || card.id),
        originalLocation: card.locations && card.locations[0] || null,
        updatedAt: now,
        createdAt: prev && prev.createdAt || now,
        archivedAt: prev && prev.archivedAt || null,
      };
      writeDraft(store, id, next);
      return { ok: true, action: 'save', id, updatedAt: now, archivedAt: next.archivedAt, title: next.title, draft: { updatedAt: now, archivedAt: next.archivedAt, title: next.title, hasText: true } };
    }

    if (action === 'archive' || action === 'restore') {
      if (action === 'archive') {
        if (prev && prev.archivedAt) return { ok: true, action, id, archivedAt: prev.archivedAt, unchanged: true, draft: { updatedAt: prev.updatedAt || null, archivedAt: prev.archivedAt, title: prev.title || null, hasText: typeof prev.text === 'string' } };
        // 没有草稿的卡也可归档：生成一份「仅归档」草稿，不复制原文正文，仍显示索引原文。
        const now = new Date().toISOString();
        const next = prev ? { ...prev, archivedAt: now } : { id, title: null, originalTitle: String(card.title || card.id), updatedAt: null, createdAt: now, archivedAt: now };
        writeDraft(store, id, next);
        return { ok: true, action, id, archivedAt: now, draft: { updatedAt: next.updatedAt || null, archivedAt: now, title: next.title || null, hasText: typeof next.text === 'string' } };
      }
      if (!prev) return { ok: true, action, id, archivedAt: null, unchanged: true, draft: null };
      const now = new Date().toISOString();
      if (typeof prev.text === 'string') {
        const next = { ...prev, archivedAt: null };
        writeDraft(store, id, next);
        return { ok: true, action, id, archivedAt: null, draft: { updatedAt: next.updatedAt || null, archivedAt: null, title: next.title || null, hasText: true } };
      }
      removeDraft(store, id);
      return { ok: true, action, id, archivedAt: null, draft: null };
    }

    if (action === 'reset') {
      if (!prev) return { ok: true, action, id, draft: null, unchanged: true };
      if (!removeDraft(store, id)) return { ok: false, code: 'STORE_WRITE_FAILED', error: '无法删除草稿文件（请检查目录权限）' };
      return { ok: true, action, id, draft: null };
    }

    return { ok: false, code: 'UNKNOWN_ACTION', error: '未知操作：' + action };
  }

  return async function expertCardsHandler(req, res) {
    const method = String((req && req.method) || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'POST') {
      try { res.setHeader('allow', 'GET, POST'); } catch (e) {}
      return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'GET or POST only' });
    }
    try {
      res.setHeader('cache-control', 'no-store');
      res.setHeader('cross-origin-resource-policy', 'same-origin');
      res.setHeader('x-content-type-options', 'nosniff');
    } catch (e) { /* ignore */ }
    try {
      if (method === 'GET') {
        const q = getQuery(req);
        const view = String(q.get('action') || q.get('view') || 'list');
        const dir = dirOf();
        if (!dir || !fs.existsSync(path.join(dir, INDEX_FILE))) {
          // 专家卡包未下载（或下载不完整）：列表返回空白态；单卡/关系查询如实说未安装。
          if (view === 'list') return send(res, 200, notInstalledReply());
          if (view === 'enterprise-map') return send(res, 200, { ok: true, installed: false, items: [] });
          return send(res, 200, { ok: false, installed: false, code: 'EXPERT_CARDS_NOT_INSTALLED', error: '专家卡尚未下载。请打开工程模式首次启动弹窗第 2 步下载专家卡。' });
        }
        const idx = loadExpertCardIndex(dir);
        return send(res, 200, await handleGet(q, idx));
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) return send(res, 400, { ok: false, code: 'BAD_REQUEST', error: parsed.error });
      const dirP = dirOf();
      if (!dirP || !fs.existsSync(path.join(dirP, INDEX_FILE))) {
        return send(res, 200, { ok: false, installed: false, code: 'EXPERT_CARDS_NOT_INSTALLED', error: '专家卡尚未下载，无法执行该操作。请先完成首次启动弹窗第 2 步。' });
      }
      return send(res, 200, await handlePost(req, parsed.body));
    } catch (error) {
      const missing = !!(error && error.code === 'ENOENT');
      return send(res, 200, {
        ok: false,
        code: missing ? 'EXPERT_CARDS_MISSING' : 'EXPERT_CARDS_UNAVAILABLE',
        error: String((error && error.message) || error),
        hint: missing
          ? '专家卡包内没有找到索引（全卡.jsonl）。请在首次启动弹窗第 2 步重新下载专家卡。'
          : '专家卡索引读取失败，请检查专家卡包是否完整、格式是否正确。',
      });
    }
  };
}
