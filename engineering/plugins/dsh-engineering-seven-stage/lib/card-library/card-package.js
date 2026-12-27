// card-package.js — 弹窗下载的专家卡包定位与逐卡 Markdown 解析（只读）
// ============================================================================
// 【2026-12-19 · 专家卡唯一数据源】
// 工程模式首次启动弹窗第 2 步把 npm 包 dsh-sw-and-cad-card 下载并解压到：
//     <dsh-engineering-ui 插件根>/dsh-sw-and-cad-card/
//       ├─ 数据与核对/全卡.jsonl、关系.jsonl、复核线索.json、验证报告.json、标准与企标.jsonl
//       ├─ 逐卡/<层级>/第N卷/<卡号>.md
//       └─ 01_七卷专家卡分类总表.xlsx
// 这里只认这一份下载的卡包（package.json.name === 'dsh-sw-and-cad-card'），
// 不读桌面、不读 Z:/可、不回退到七阶段包内自带的 lib/card-library/data 副本。
// 没下载 → resolveCardPackageDir() 返回 null，调用方显示空白/未下载状态。
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CARD_PACKAGE_NAME = 'dsh-sw-and-cad-card';
export const CARD_INDEX_DIRNAME = '数据与核对';
export const CARD_MARKDOWN_DIRNAME = '逐卡';

let packageDir;
function isCardPackage(dir) {
  if (!dir) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''));
    return !!(pkg && pkg.name === CARD_PACKAGE_NAME);
  } catch (e) { return false; }
}

/**
 * 定位弹窗下载的专家卡包目录。从本模块位置向上回溯，依次检查每个祖先目录下：
 *   <dir>/dsh-sw-and-cad-card、<dir>/dsh-engineering-ui/dsh-sw-and-cad-card、
 *   <dir>/plugins/dsh-engineering-ui/dsh-sw-and-cad-card，以及 <dir>/plugins/<任意插件>/dsh-sw-and-cad-card。
 * 兼容 npm 包布局（…/dsh-sw-and-cad/engineering/plugins/…）与旧式独立安装布局。
 * @returns {string|null} 卡包目录绝对路径；未下载返回 null。
 */
export function resolveCardPackageDir() {
  // Cache only a successful location. Recheck the manifest after a package change.
  if(packageDir&&isCardPackage(packageDir))return packageDir;
  let dir;
  try { dir = path.dirname(fileURLToPath(import.meta.url)); } catch (e) { return null; }
  for (let i = 0; i < 10 && dir; i++) {
    const direct = [
      path.join(dir, CARD_PACKAGE_NAME),
      path.join(dir, 'dsh-engineering-ui', CARD_PACKAGE_NAME),
      path.join(dir, 'plugins', 'dsh-engineering-ui', CARD_PACKAGE_NAME),
      // 桌面 profile 的独立分析插件和组合包共享同一次弹窗下载。
      ...(path.basename(dir)==='node_modules'
        ? [path.join(dir,'dsh-sw-and-cad','engineering','plugins','dsh-engineering-ui',CARD_PACKAGE_NAME)] : []),
    ];
    for (const cand of direct) if (isCardPackage(cand)) return packageDir=cand;
    try {
      const plugins = path.join(dir, 'plugins');
      for (const ent of fs.readdirSync(plugins, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const cand = path.join(plugins, ent.name, CARD_PACKAGE_NAME);
        if (isCardPackage(cand)) return packageDir=cand;
      }
    } catch (e) { /* 没有 plugins 目录 */ }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** 下载卡包内的索引目录（数据与核对）；未下载或缺少全卡.jsonl 返回 null。 */
export function resolveCardIndexDir() {
  const pkg = resolveCardPackageDir();
  if (!pkg) return null;
  const dir = path.join(pkg, CARD_INDEX_DIRNAME);
  try { if (fs.existsSync(path.join(dir, '全卡.jsonl'))) return dir; } catch (e) {}
  return null;
}

/** 下载卡包内的逐卡目录；未下载返回 null。 */
export function resolveCardMarkdownDir() {
  const pkg = resolveCardPackageDir();
  if (!pkg) return null;
  const dir = path.join(pkg, CARD_MARKDOWN_DIRNAME);
  try { if (fs.existsSync(dir)) return dir; } catch (e) {}
  return null;
}

let mdMapCache = null; // { root, map: Map<id, absPath> }

/** 在下载卡包的「逐卡」目录内按卡号查 Markdown 文件绝对路径；未找到返回 null。 */
export function findCardMarkdown(id) {
  const root = resolveCardMarkdownDir();
  if (!root || !id) return null;
  if (!mdMapCache || mdMapCache.root !== root) {
    const map = new Map();
    const stack = [root];
    while (stack.length) {
      const cur = stack.pop();
      let entries = [];
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { continue; }
      for (const ent of entries) {
        const abs = path.join(cur, ent.name);
        if (ent.isDirectory()) { stack.push(abs); continue; }
        if (!ent.isFile()) continue;
        if (!/\.md$/i.test(ent.name) || ent.name === '先读我.md') continue;
        const cid = ent.name.slice(0, -3);
        if (!map.has(cid)) map.set(cid, abs);
      }
    }
    mdMapCache = { root, map };
  }
  return mdMapCache.map.get(String(id)) || null;
}

/** A synchronous selection shares one manifest lookup, never cached file contents. */
export function cardReader() {
  const root=resolveCardMarkdownDir();
  return (id,card,metadata=false)=>{
    if(!root)return null;
    const direct=card&&card.id===id&&/^[A-Za-z0-9-]+$/.test(id)&&['基础原则','按需设计'].includes(card.layer)&&
      Number.isSafeInteger(card.vol)&&path.join(root,card.layer,'第'+card.vol+'卷',id+'.md');
    let abs=direct,raw;
    if(abs)try{raw=fs.readFileSync(abs,'utf8');}
    catch(error){if(error.code!=='ENOENT')throw error;}
    if(raw===undefined){
      // Older packages do not use layer/volume directories.
      abs=findCardMarkdown(id);
      if(!abs)return null;
      raw=fs.readFileSync(abs,'utf8');
    }
    raw=raw.replace(/^\uFEFF/,'');
    if(!metadata)return {raw};
    const st=fs.statSync(abs);
    return {abs,relPath:path.relative(root,abs).replace(/\\/g,'/'),raw,lines:raw.split(/\r?\n/),mtimeMs:st.mtimeMs,size:st.size};
  };
}

/** 读取一张卡的逐卡 Markdown。未找到返回 null；读失败抛错。 */
export function readCardMarkdown(id,card) {
  return cardReader()(id,card,true);
}

/**
 * 从逐卡 Markdown 中解析「原卡正文」与各原始行号对应的修订/补订行。
 * 逐卡 md 结构：
 *   ## 原卡正文
 *   （可选）### 源片段 1 → 位置 `Z:/可/...#L37–50` → 正文若干行
 *   （可选）### 源片段 2（单行补订）→ 位置 `...#L300` → 修订行
 *   （可选）## 同卡的独立修订原文 → ### 修订 …（多行）
 * @returns {{hasBody:boolean, bodyLines:string[], byOriginalLine:Map<number,string>}}
 */
export function parseCardMarkdown(raw) {
  const lines = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').split(/\r?\n/);
  const b = lines.findIndex((l) => /^## 原卡正文\s*$/.test(l));
  if (b < 0) return { hasBody: false, bodyLines: [], byOriginalLine: new Map() };
  const after = lines.slice(b + 1);
  // 各「位置 `...#L行号`」后第一个非空行：既用于修订行，也用于定位正文首行。
  const byOriginalLine = new Map();
  for (let i = 0; i < after.length; i++) {
    const m = /^位置\s+`[^`]*#L(\d+)(?:\s*[–—-]\s*\d+)?`\s*$/.exec(after[i].trim());
    if (!m) continue;
    let j = i + 1;
    while (j < after.length && after[j].trim() === '') j++;
    if (j < after.length) byOriginalLine.set(Number(m[1]), after[j]);
  }
  const isEnd = (l) => /^###\s+源片段\b/.test(l) || /^##\s+同卡的独立修订原文\s*$/.test(l) || /^---\s*$/.test(l);
  const firstNonEmpty = (() => { for (let i = 0; i < after.length; i++) if (after[i].trim() !== '') return i; return -1; })();
  if (firstNonEmpty < 0) return { hasBody: false, bodyLines: [], byOriginalLine };
  let start = -1;
  if (/^###\s+源片段\s*1\b/.test(after[firstNonEmpty])) {
    // 源片段 1：正文在「位置 `...#Lxx`」行之后
    for (let i = firstNonEmpty + 1; i < after.length; i++) {
      if (/^位置\s+`/.test(after[i].trim())) {
        let j = i + 1;
        while (j < after.length && after[j].trim() === '') j++;
        start = j;
        break;
      }
    }
    if (start < 0) start = firstNonEmpty + 1;
  } else {
    start = firstNonEmpty;
  }
  let end = after.length;
  for (let i = start; i < after.length; i++) {
    if (isEnd(after[i])) { end = i; break; }
  }
  const bodyLines = after.slice(start, end);
  while (bodyLines.length && bodyLines[bodyLines.length - 1].trim() === '') bodyLines.pop();
  return { hasBody: bodyLines.length > 0, bodyLines, byOriginalLine };
}
