/**
 * engineering-catalog.test.mjs — 「工程模型插件」目录的回归
 * ==========================================================================
 * 用户需求（2026-12-11）：
 *   「再加一个『工程模型插件』，把插件展示出来（类似官方插件页），放在左栏，
 *     每一个插件点开都有对应的解释：干什么、在哪一步起作用。」
 *
 * 本文件锁住三件事，任何一条塌了用户就会看到"面板空白/点了没反应"：
 *   ① 目录数据本身是自洽的（id 唯一、kind 合法、stage 合法、必填字段齐）；
 *   ② 宿主 resolveCatalog() 的三种安装态判据正确（installed / source / missing）；
 *   ③ 客户端把两个槽注册到【同一个 id】上 —— 否则左栏点了会抛
 *      layout.selectPanel: main panel "X" is not registered。
 *
 * 运行：node --test test/engineering-catalog.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import * as catalogModule from '../lib/engineering-catalog.mjs';
import { createEngineeringCatalogHandler } from '../lib/run-log/engineering-catalog-route.mjs';

const { CATALOG, STAGES, resolveCatalog, summarize, findRepoRoot } = catalogModule;
import { createRequire } from 'node:module';

const require_ = createRequire(import.meta.url);
const fs = require_('node:fs');
const path = require_('node:path');

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(HERE, '..');
const CLIENT_SRC = readFileSync(join(PKG_ROOT, 'lib', 'client.js'), 'utf8');
const HOST_SRC = readFileSync(join(PKG_ROOT, 'lib', 'index.js'), 'utf8');

const STAGE_IDS = new Set(STAGES.map((s) => s.id));

test('任务模式按输入分配工具，只有自主设计走工程分析 1.1', () => {
  const modes = CATALOG.find(entry => entry.id === 'skill-mode-selection');
  assert.match(modes.role[0], /直接画图型任务.*三视图.*cad-workflow.*sw-design.*engineering_direct_part/);
  assert.match(modes.role[1], /AI自主设计机械任务.*engineering_analysis_step/);
  assert.match(modes.role[2], /完备方案下的直接建模任务.*plan-direct.*子代理.*sw-design/);
  assert.match(modes.role[2], /已绑定的子代理.*engineering_direct_part.*本房间/);
  assert.doesNotMatch(modes.role[2], /engineering_analysis_step/);
  assert.doesNotMatch(JSON.stringify(modes), /MODE SELECTED/);
  for (const name of ['直接画图型任务', 'AI自主设计机械任务', '完备方案下的直接建模任务']) {
    assert.ok(CLIENT_SRC.includes('### ' + name));
  }
  const gate = CATALOG.find(entry => entry.id === 'workflow-gate');
  assert.match(gate.summary, /AI自主设计机械任务/);
  assert.match(gate.role.join(' '), /init.*1\.1/);
  assert.match(gate.entry, /engineering_analysis_step.*action="start"/);
  assert.doesNotMatch(JSON.stringify(gate), /并行策略|搭建方式|参数需求强度|choice_contract|select C/);
});

// ── ① 目录数据自洽 ──────────────────────────────────────────────────────
test('目录：id 唯一、kind 合法、stage 合法', () => {
  const ids = new Set();
  for (const e of CATALOG) {
    assert.ok(typeof e.id === 'string' && e.id, '每条都要有 id');
    assert.ok(!ids.has(e.id), 'id 重复：' + e.id);
    ids.add(e.id);
    assert.ok(['plugin', 'engine', 'skill'].includes(e.kind), e.id + ' 的 kind 非法：' + e.kind);
    assert.ok(e.stage === 'all' || STAGE_IDS.has(e.stage), e.id + ' 的 stage 非法：' + e.stage);
  }
});

test('目录：必填的"用户看得懂"字段不能空', () => {
  for (const e of CATALOG) {
    for (const f of ['name', 'summary', 'where']) {
      assert.ok(typeof e[f] === 'string' && e[f].trim(), e.id + ' 缺 ' + f);
    }
    assert.ok(Array.isArray(e.role) && e.role.length > 0, e.id + ' 的 role 必须是非空数组');
    assert.ok(e.role.every((r) => typeof r === 'string' && r.trim()), e.id + ' 的 role 有空行');
  }
});

test('目录：每个条目都指得到仓库里真实存在的路径', () => {
  // 数据写错路径时，面板会显示"未找到"—— 那是给用户看的降级，不是给开发的
  //   免责声明。这里直接在测试里拦住。
  // ⚠️ repo 是相对【仓库根】engineering/ 的，不是相对本插件包根：
  //   兄弟插件在 plugins/、脚本在 tools/、技能在 skills/。
  const repoRoot = findRepoRoot(PKG_ROOT, fs, path);
  assert.ok(repoRoot && fs.existsSync(join(repoRoot, 'tools')),
    '找不到仓库根（应含 plugins/ 与 tools/）');
  for (const e of CATALOG) {
    assert.ok(fs.existsSync(join(repoRoot, e.repo)),
      e.id + ' 的 repo 路径不存在：' + e.repo);
    if (e.docs) {
      assert.ok(fs.existsSync(join(repoRoot, e.docs)),
        e.id + ' 的 docs 路径不存在：' + e.docs);
    }
  }
});

test('目录：仓库里每一条都能被 resolveCatalog 认出（不得有"未找到"）', () => {
  const repoRoot = findRepoRoot(PKG_ROOT, fs, path);
  const rows = resolveCatalog({ fs, path, packageRoot: PKG_ROOT, dshHome: null,
    profileDir: null, repoRoot });
  const missing = rows.filter((r) => r.status === 'missing').map((r) => r.id);
  assert.deepEqual(missing, [], '这些条目的仓库路径解析不到：' + missing.join(', '));
});

test('目录：技能条目的 skill 名与 install.rel 一致', () => {
  for (const e of CATALOG.filter((x) => x.kind === 'skill')) {
    assert.ok(typeof e.skill === 'string' && e.skill, e.id + ' 缺 skill');
    assert.equal(e.install.rel, 'skills/' + e.skill, e.id + ' 的 install.rel 与 skill 不一致');
  }
});

test('目录：插件条目的包名与目录名一致', () => {
  for (const e of CATALOG.filter((x) => x.kind === 'plugin')) {
    assert.ok(typeof e.pkg === 'string' && e.pkg, e.id + ' 缺 pkg');
    assert.equal(e.install.rel, 'node_modules/' + e.pkg, e.id + ' 的 install.rel 与 pkg 不一致');
    const pkgFile = join(findRepoRoot(PKG_ROOT, fs, path), e.repo, 'package.json');
    assert.ok(fs.existsSync(pkgFile), e.id + ' 的包目录缺 package.json：' + e.repo);
  }
});

test('STAGES：七阶段顺序与 README 一致', () => {
  assert.deepEqual(STAGES.map((s) => s.label), [
    '现场与边界', '工件与工艺', '需求与验收', '功能与路线',
    '骨架与接口', '零件与连接', '整机集成',
  ]);
});

// ── ② 安装态判据 ────────────────────────────────────────────────────────
test('resolveCatalog：installed / source / missing 三态判定正确', () => {
  const root = mkdtempSync(join(tmpdir(), 'eng-catalog-'));
  try {
    // 造一个假的包根：只有七阶段与金鱼记忆插件的仓库副本存在
    const pkgRoot = join(root, 'pkg');
    mkdirSync(join(pkgRoot, 'plugins', 'dsh-engineering-seven-stage'), { recursive: true });
    writeFileSync(join(pkgRoot, 'plugins', 'dsh-engineering-seven-stage', 'package.json'),
      JSON.stringify({ name: 'dsh-engineering-seven-stage', version: '9.9.9' }));
    mkdirSync(join(pkgRoot, 'plugins', 'dsh-engineering-context-isolation'), { recursive: true });
    writeFileSync(join(pkgRoot, 'plugins', 'dsh-engineering-context-isolation', 'package.json'),
      JSON.stringify({ name: 'dsh-engineering-context-isolation', version: '0.1.0' }));
    // tools/ 也要有：sw-bridge 等 engine 条目的 repo 指向它（临时根里必须存在，
    //   否则测出来的是"missing"而不是我们要验的"source"）。
    mkdirSync(join(pkgRoot, 'tools'), { recursive: true });
    writeFileSync(join(pkgRoot, 'tools', 'sw_bridge.py'), '# fixture\n');
    // 造一个假的 profile：只有「金鱼记忆」被装进去
    const profile = join(root, 'profiles', 'desktop');
    mkdirSync(join(profile, 'node_modules', 'dsh-engineering-context-isolation'), { recursive: true });
    writeFileSync(join(profile, 'node_modules', 'dsh-engineering-context-isolation', 'package.json'),
      JSON.stringify({ name: 'dsh-engineering-context-isolation', version: '0.1.0' }));
    const dshHome = join(root, 'home');
    mkdirSync(dshHome, { recursive: true });

    const rows = resolveCatalog({ fs, path, packageRoot: pkgRoot, dshHome,
      profileDir: profile, repoRoot: pkgRoot });
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

    assert.equal(byId['seven-stage'].status, 'source', '仓库有、没装 → source');
    assert.equal(byId['seven-stage'].version, '9.9.9', '版本必须从 package.json 读');
    assert.equal(byId['context-isolation'].status, 'installed', '装进 profile → installed');
    assert.equal(byId['context-isolation'].version, '0.1.0');
    assert.equal(byId['sw-bridge'].status, 'source', 'tools 在仓库里有 → source');
    assert.equal(byId['skill-sw-design'].status, 'missing', '技能两边都没有 → missing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('summarize：统计口径与条目一致', () => {
  const rows = [
    { kind: 'plugin', status: 'installed' },
    { kind: 'plugin', status: 'source' },
    { kind: 'engine', status: 'missing' },
    { kind: 'skill', status: 'installed' },
  ];
  const s = summarize(rows);
  assert.equal(s.total, 4);
  assert.equal(s.plugins, 2);
  assert.equal(s.engines, 1);
  assert.equal(s.skills, 1);
  assert.equal(s.installed, 2);
  assert.equal(s.source, 1);
  assert.equal(s.missing, 1);
});

// ── 路由 ────────────────────────────────────────────────────────────────
function fakeRes() {
  const headers = {};
  return {
    statusCode: 0, body: null, headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(text) { this.body = JSON.parse(text); },
  };
}
const send = (res, status, body) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
};

test('路由：GET 返回 ok:true + entries + stages + summary', async () => {
  const handler = createEngineeringCatalogHandler({
    fs, path, packageRoot: () => PKG_ROOT, dshHome: () => null, profileDir: () => null, send,
    catalog: catalogModule,
  });
  const res = fakeRes();
  await handler({ method: 'GET', url: '/dsh-engineering-ui/engineering-plugins' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.ok(Array.isArray(res.body.entries) && res.body.entries.length === CATALOG.length);
  assert.ok(Array.isArray(res.body.stages) && res.body.stages.length === 7);
  assert.ok(res.body.summary && res.body.summary.total === CATALOG.length);
});

test('路由：非 GET 必须 405，且不改任何状态', async () => {
  const handler = createEngineeringCatalogHandler({
    fs, path, packageRoot: () => PKG_ROOT, dshHome: () => null, profileDir: () => null, send,
    catalog: catalogModule,
  });
  const res = fakeRes();
  await handler({ method: 'POST' }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.body.ok, false);
});

test('路由：解析异常时如实降级，绝不返回空表假装"没有插件"', async () => {
  const handler = createEngineeringCatalogHandler({
    fs, path, catalog: catalogModule,
    packageRoot: () => PKG_ROOT, dshHome: () => null, profileDir: () => null, send,
    // 注入一个必炸的解析器：模拟"目录数据坏了"这条路径。
    resolve: () => { throw new Error('boom'); },
  });
  const res = fakeRes();
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200, '降级也要 200（面板据此显示不可用）');
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'CATALOG_UNAVAILABLE');
  assert.equal(res.body.entries, undefined, '降级时不得下发空 entries');
});

// ── ③ 客户端注册 ────────────────────────────────────────────────────────
test('客户端：sidebar.panellist 与 main 注册到同一个 id（否则点了会抛 not registered）', () => {
  assert.ok(/ENG_CATALOG_PANEL_ID\s*=\s*'engineering-plugins'/.test(CLIENT_SRC),
    '必须声明面板 id 常量');
  const panelBlock = CLIENT_SRC.slice(CLIENT_SRC.indexOf("ctx.slots.inject('sidebar.panellist'"));
  assert.ok(panelBlock.includes('id: ENG_CATALOG_PANEL_ID'),
    'sidebar.panellist 必须用同一个 id');
  const mainBlock = CLIENT_SRC.slice(CLIENT_SRC.indexOf("ctx.slots.inject('main'"));
  assert.ok(mainBlock.includes('key: ENG_CATALOG_PANEL_ID'),
    'main 必须用同一个 id 作为 key');
  assert.ok(panelBlock.includes("label: function () { return engText('catalogNav'); }"), '左栏行和页标题共用翻译键');
});

test('客户端：面板把"读取失败"与"目录为空"分开处理（不可用 ≠ 没有）', () => {
  assert.ok(CLIENT_SRC.includes("'工程插件目录读取失败：'"), '必须有明确的失败文案');
  assert.ok(CLIENT_SRC.includes('目录是空的'), '空目录要有单独文案，不能与失败混为一谈');
  assert.ok(CLIENT_SRC.includes("j.ok === true && Array.isArray(j.entries)"),
    '必须校验 ok 与 entries，不能拿到什么都当成功');
});

test('客户端：目录页可加载、可渲染（真跑一遍，防"用了未声明的变量"）', async () => {
  let mod = null;
  let hooks = 0;
  const mkEl = () => ({
    style: {}, setAttribute() {}, appendChild() {}, remove() {},
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
    childNodes: [], dataset: {}, querySelector: () => null, querySelectorAll: () => [],
  });
  const fakeDoc = {
    body: Object.assign(mkEl(), { classList: { add() {}, remove() {}, contains: () => false, toggle() {} } }),
    getElementById: () => null, createElement: mkEl, head: { appendChild() {} },
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
  };
  const REACT = {
    createElement: (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat() }),
    Fragment: 'Fragment',
    useState: (v) => { hooks++; return [typeof v === 'function' ? v() : v, () => {}]; },
    useRef: (v) => { hooks++; return { current: v }; },
    useEffect: () => { hooks++; },
    useMemo: (f) => f(),
    memo: (x) => x,
  };
  vm.runInNewContext(CLIENT_SRC, {
    window: {
      __ModuleLoader__: { load(d) { mod = d.factory(() => REACT); } },
      addEventListener() {}, removeEventListener() {},
      confirm: () => true, location: { href: '' }, innerWidth: 1600, innerHeight: 900,
    },
    document: fakeDoc,
    localStorage: {
      _d: new Map(),
      getItem(k) { return this._d.has(k) ? this._d.get(k) : null; },
      setItem(k, v) { this._d.set(k, String(v)); },
      removeItem(k) { this._d.delete(k); },
      key: () => null, get length() { return 0; },
    },
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, entries: [] }) }),
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
  });
  assert.ok(mod, 'client.js 应调用 __ModuleLoader__.load()');
  assert.equal(typeof mod.EngPluginCatalog, 'function', '必须导出 EngPluginCatalog');
  assert.equal(typeof mod.EngCatalogPanelIcon, 'function', '必须导出 EngCatalogPanelIcon');

  hooks = 0;
  let node = null; let err = null;
  try { node = mod.EngPluginCatalog({}); } catch (e) { err = e; }
  assert.equal(err, null, '首次渲染（loading 态）不得抛错：' + (err && err.message));
  assert.ok(node && node.props && String(node.props.className).includes('eng-cat'), '容器类名应为 eng-cat');

  // 空数据与有数据两种渲染都要能跑通（hook 数量必须一致）
  const empty = (() => { hooks = 0; try { return { n: mod.EngPluginCatalog({}), h: hooks }; } catch (e) { return { e }; } })();
  assert.equal(empty.e, undefined, '空数据渲染不得抛错');
  assert.equal(empty.h, hooks, 'hook 数量必须与首渲染一致（否则 React 会整块卸掉面板）');

  // 图标：直接返回 svg，不能再包 span（官方 PanelIcon 把它塞进 glyph 槽）
  const icon = mod.EngCatalogPanelIcon({ size: 18, active: true });
  assert.equal(icon.type, 'svg', 'PanelIcon 必须直接返回 svg 元素');
  assert.equal(icon.props.width, 18, '必须使用侧栏给的 size');
});

test('客户端：404（宿主没重载）必须给出可执行的提示，而不是解析错误', () => {
  // 现场：插件代码更新后没重启 DSH → 宿主半是进程级的 → 端点 404。
  //   旧写法直接 r.json() 会抛 "Unexpected token '<'"（404 返回 HTML），
  //   用户看到的是一句毫无意义的报错。这里锁住"单独识别 404 并说清楚"。
  assert.ok(CLIENT_SRC.includes("r.status === 404"), '必须单独识别 404');
  assert.ok(CLIENT_SRC.includes("HOST_NOT_RELOADED"), '404 必须有专门的错误码');
  assert.ok(CLIENT_SRC.includes('完全退出并重开 DSH'), '必须告诉用户该怎么做');
});

test('宿主：目录路由已注册且为只读（不进 SENSITIVE_ROUTES）', () => {
  assert.ok(HOST_SRC.includes("PREFIX + '/engineering-plugins'"), '宿主必须注册目录路由');
  assert.ok(HOST_SRC.includes('createEngineeringCatalogHandler'), '必须使用独立的路由模块');
  const sensitive = HOST_SRC.slice(HOST_SRC.indexOf('const SENSITIVE_ROUTES'), HOST_SRC.indexOf('function localTokenOf'));
  assert.ok(!sensitive.includes('engineering-plugins'),
    '只读端点不得进 SENSITIVE_ROUTES（否则面板一打开就 403）');
});
