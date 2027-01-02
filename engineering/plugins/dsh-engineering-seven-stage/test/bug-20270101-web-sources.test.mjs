import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {resolveCardPackageDir} from '../lib/card-library/card-package.js';

// 卡包只随桌面安装版下载到 ~/.dsh；源码树里 resolveCardPackageDir() 可能为空，这里直接找安装版位置。
function installedCardPackage() {
  const fromTree = resolveCardPackageDir();
  if (fromTree) return fromTree;
  const home = os.homedir();
  for (const profile of ['desktop', 'web']) {
    const dir = path.join(home, '.dsh', 'profiles', profile, 'node_modules', 'dsh-sw-and-cad', 'engineering', 'plugins', 'dsh-engineering-ui', 'dsh-sw-and-cad-card');
    try {
      if (fs.existsSync(path.join(dir, 'package.json')) && JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name === 'dsh-sw-and-cad-card') return dir;
    } catch {}
  }
  return null;
}
const cardPackage = installedCardPackage();
const skipNoPackage = cardPackage ? false : '未找到已下载的专家卡包';

// 在内存里拼一张最小单页 PDF（ASCII 文本层），测试不依赖外网。
function minimalPdf(text) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// 源码树通常没有下载卡包（安装在 ~/.dsh）；这里用安装版卡包做只读资料，把插件复制到临时目录，
// 让 resolveCardPackageDir 沿祖先目录找到卡包，不改动仓库或桌面安装。
function tempPlugin(t) {
  const real = cardPackage;
  if (!real) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bug020506-'));
  const ui = path.join(tmp, 'node_modules', 'dsh-sw-and-cad', 'engineering', 'plugins', 'dsh-engineering-ui');
  fs.mkdirSync(ui, {recursive: true});
  fs.symlinkSync(real, path.join(ui, 'dsh-sw-and-cad-card'), 'junction');
  const plug = path.join(ui, '..', 'dsh-engineering-seven-stage');
  fs.mkdirSync(path.join(plug, 'lib'), {recursive: true});
  const src = path.resolve(import.meta.dirname, '../lib');
  fs.cpSync(src, path.join(plug, 'lib'), {recursive: true, filter: s => !s.endsWith(path.join('card-library', 'data'))});
  try { fs.symlinkSync(path.join(src, 'card-library', 'data'), path.join(plug, 'lib', 'card-library', 'data'), 'junction'); } catch {}
  t.after(() => fs.rmSync(tmp, {recursive: true, force: true}));
  return path.join(plug, 'lib');
}

function harness(t, libDir, web) {
  return import('file:///' + path.join(libDir, 'card-library', 'web-research.js').replace(/\\/g, '/')).then(mod => {
    const parent = {id: 'planner', session: {id: 'planner', parent: 'root'}};
    const agents = new Map([['planner', parent]]);
    const helper = mod.createWebResearch({agents, web, subagents: {
      async startActivation({childId, prompt}) {
        const agent = {id: childId, session: {id: childId, parent: 'planner'}};
        agents.set(childId, agent);
        return {childId, result: helper.preStep({agent, messages: [{source: {kind: 'agent-message', senderSessionId: 'planner'}, content: prompt}]})};
      },
    }}, a => ({id: a.id, parent: a.session.parent}));
    t.after(() => helper.dispose());
    return (terms, options = {}) => helper.run({root: 'root', workers: {planner: 'planner'}, cardPlan: {}, baselineVersion: '1', webReceipt: {}}, {agent: parent}, terms, options);
  });
}

const listing = 'https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=ABC';

for (const [name, url, title] of [
  ['中科院研究所子站正式栏目 http/https', 'https://iap.cas.cn/gb/xwdt/kyjz/202211/t20221104_6544628.html', '高温'],
  ['中科院子站 http 正式栏目', 'http://iap.cas.cn/gb/xwdt/kyjz/202207/t20220722_6492634.html', '高温'],
  ['中科院子站 /news/kyjz 科研进展', 'https://igsnrr.cas.cn/news/kyjz/202604/t20260416_8186603.html', '高温'],
  ['中科院研究所附件 PDF', 'http://igg.cas.cn/xwzx/kyjz/201311/W020131104426009592077.pdf', '高温'],
]) test('BUG-02/05 来源白名单：' + name, {skip: skipNoPackage}, async t => {
  const libDir = tempPlugin(t);
  const fetched = [];
  const run = await harness(t, libDir, {
    search: async () => ({sources: [{url, title}]}),
    fetch: async ({url: u}) => { fetched.push(u); return {url: u, statusCode: 200, body: {content: '高温环境下的试验方法'}}; },
  });
  const r = await run(['高温']);
  assert.ok(fetched.includes(url), '合法官方子站应进入取文');
  assert.equal(r.retrievedCount, 1);
  assert.equal(r.sources[0].retrieved, true);
  assert.equal(r.sources[0].excerpt, '高温环境下的试验方法');
});

test('BUG-02/05 不降低标准：非官方、近似域名、子站非正式栏目、富文本/摘要仍拒收', {skip: skipNoPackage}, async t => {
  const libDir = tempPlugin(t);
  const fetched = [];
  const run = await harness(t, libDir, {
    search: async () => ({sources: [
      {url: 'http://www.iso.org/standard/notls', title: '高温'},
      {url: 'https://iap.cas.cn.evil.example/gb/xwdt/kyjz/a.html', title: '高温'},
      {url: 'https://fakecas.cn/gb/xwdt/kyjz/a.html', title: '高温'},
      {url: 'https://iap.cas.cn/search/hot.html', title: '高温'},
      {url: 'https://iap.cas.cn/gb/xwdt/login.html', title: '高温'},
      {url: 'https://iap.cas.cn/gb/xwdt/kyjz/real.html', title: '论坛转载'},
      {url: listing, title: '高温'},
    ]}),
    fetch: async ({url}) => { fetched.push(url); return {url, statusCode: 200, body: {content: '高温'}}; },
  });
  const r = await run(['高温']);
  assert.equal(fetched.filter(u => u !== listing).length, 0);
  assert.equal(r.retrievedCount, 0);
  assert.equal(r.sources.filter(s => s.retrieved).length, 0);
  assert.ok(r.rejected.some(x => x.code === 'SOURCE_NOT_AUTHORITATIVE'));
});

test('BUG-02/05 国标题录仍只降级为 METADATA_ONLY，不冒充原文', {skip: skipNoPackage}, async t => {
  const libDir = tempPlugin(t);
  const metadata = '标准号：GB/T 0000 中文标准名称：淡水水下搜救机器人通用技术条件 英文标准名称：General specification for under-freshwater search and rescue robots 标准状态：现行 在线预览 下载标准 实施信息反馈 中国标准分类号（CCS） 发布日期';
  const run = await harness(t, libDir, {
    search: async () => ({sources: [{url: 'https://openstd.samr.gov.cn/link/1', title: '机器人', snippet: '机器人 通用技术条件'}]}),
    fetch: async () => ({statusCode: 200, url: listing, body: {content: '<html>' + metadata + '</html>'}}),
  });
  const r = await run(['机器人']);
  assert.equal(r.retrievedCount, 0);
  assert.equal(r.evidenceGap.reason, 'METADATA_ONLY');
  assert.equal(r.sources[0].fetchStatus, 'METADATA_ONLY');
  assert.equal(r.sources[0].excerpt, undefined);
  assert.equal(r.sources[0].retrieved, false);
});

test('BUG-02/05 PDF 取文：宿主拒收 PDF 时由插件解析正文并核对主题；解析不到仍 FETCH_FAILED', {skip: skipNoPackage}, async t => {
  const libDir = tempPlugin(t);
  // 模拟宿主 web.fetch 对 application/pdf 抛 WEB_UNSUPPORTED_CONTENT_TYPE；插件走自己的 PDF 下载+解析。
  const pdf = 'https://imp.cas.cn/tzgg2017/202610/P020261095000000000001.pdf';
  const body = minimalPdf('High temperature test method for vacuum valve technical specification');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => u === pdf
    ? new Response(body, {status: 200, headers: {'content-type': 'application/pdf'}})
    : realFetch(u, init);
  t.after(() => { globalThis.fetch = realFetch; });
  const run = await harness(t, libDir, {
    search: async () => ({sources: [{url: pdf, title: '高温 技术指标'}]}),
    fetch: async () => { throw Object.assign(Error('unsupported'), {code: 'WEB_UNSUPPORTED_CONTENT_TYPE'}); },
  });
  const r = await run(['高温']);
  assert.equal(r.retrievedCount, 1);
  assert.equal(r.sources[0].retrieved, true);
  assert.equal(r.sources[0].contentType, 'application/pdf');
  assert.match(r.sources[0].excerpt, /High temperature test method/);
});

test('BUG-02/05 PDF 取文：解析失败、无文本层或正文偏题时不得伪造正文', {skip: skipNoPackage}, async t => {
  const libDir = tempPlugin(t);
  const broken = 'https://imp.cas.cn/empty.pdf';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async u => u === broken
    ? new Response(Buffer.from('%PDF-1.7\nnot a real pdf'), {status: 200, headers: {'content-type': 'application/pdf'}})
    : realFetch(u);
  t.after(() => { globalThis.fetch = realFetch; });
  let pdf = broken;
  const run = await harness(t, libDir, {
    search: async () => ({sources: [{url: pdf, title: '高温 技术指标'}]}),
    fetch: async () => { throw Object.assign(Error('unsupported'), {code: 'WEB_UNSUPPORTED_CONTENT_TYPE'}); },
  });
  const bad = await run(['高温']);
  assert.equal(bad.retrievedCount, 0);
  assert.equal(bad.sources.some(s => s.retrieved), false);
  assert.ok(bad.rejected.some(x => x.code === 'FETCH_FAILED' && x.fetchError === 'WEB_UNSUPPORTED_CONTENT_TYPE'));

  // 有正文但不含检索主题 → 不得记 retrieved，也不得截出片段。
  pdf = 'https://imp.cas.cn/unrelated.pdf';
  globalThis.fetch = async u => u === pdf
    ? new Response(minimalPdf('Unrelated purchasing notice about office furniture'), {status: 200, headers: {'content-type': 'application/pdf'}})
    : realFetch(u);
  const offTopic = await run(['高温']);
  assert.equal(offTopic.retrievedCount, 0);
  assert.equal(offTopic.sources.some(s => s.retrieved), false);
  assert.equal(offTopic.evidenceGap?.reason, 'BODY_TOPIC_MISMATCH');
});
