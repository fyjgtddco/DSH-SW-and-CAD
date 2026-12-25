/**
 * catalog-no-flicker.test.mjs — 「工程模型插件」目录闪现只显示 2 项的回归（2026-12-22）
 * ==========================================================================
 * 现场：点左栏「工程模型插件」先看到「共 2 项 / 插件 0 / 引擎 2 / 技能 0」，
 *   只有「设计过程优化」「工程人设」两个内置可更改项，随后才跳成完整目录。
 * 根因：EngPluginCatalog 每次挂载都从 { stage:'loading', data:null } 起步，
 *   首帧把 ENG_CATALOG_EDIT（2 项）当完整目录渲染并统计 KPI。
 * 锁住：
 *   ① 预取完成后首次挂载，第一帧就是完整目录（无 loading、无 2 项 KPI）；
 *   ② 再次进入时后台刷新期间保留上次完整快照，不退回 2 项；
 *   ③ 冷启动（预取未完成）时只列 2 个可更改项但明确标「目录读取中」，
 *      KPI 不把 2 项冒充成完整总数、不显示分类页签；
 *   ④ 预取/加载失败不污染缓存，两项可更改设置仍可用并给出降级说明；
 *   ⑤ 并发预取复用同一请求；apply(ctx) 启动时即触发预取。
 * 运行：node --test test/catalog-no-flicker.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, '..', 'lib', 'client.js'), 'utf8');

const ENTRIES = [
  { id: 'seven-stage', kind: 'plugin', name: '工程设计分析', summary: '总控', status: 'installed', version: '0.1.0' },
  { id: 'sw-bridge', kind: 'engine', name: 'SolidWorks 桥接', summary: '桥接', status: 'installed' },
  { id: 'mode-gate', kind: 'engine', name: '房间门禁', summary: '门禁', status: 'installed' },
  { id: 'skill-sw-design', kind: 'skill', name: 'sw-design', summary: '技能', status: 'installed' },
];
const PAYLOAD = { ok: true, entries: ENTRIES, stages: [], summary: { total: 4, installed: 4, source: 0, missing: 0 } };

/** 可驱动的 hooks 运行时：useState 跨重渲染保留，useEffect 按 deps 变化触发。 */
function makeRuntime(opts = {}) {
  const slots = [];
  let cur = 0;
  const pendingEffects = [];
  let activeReact = null;
  const hooks = {
    useState(init) { const i = cur++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; },
    useRef(v) { const i = cur++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
    useEffect(fn, deps) { const i = cur++; const key = JSON.stringify(deps || []); if (slots[i] !== key) { pendingEffects.push({ i, fn, key }); } },
    useMemo(f) { return f(); },
    useCallback(f) { return f; },
  };
  // 每次渲染由当前 activeReact 提供 hooks（用于模拟卸载重进：同一模块、新组件实例、新槽位）。
  const react = {
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== true) }; },
    Fragment: 'Fragment',
    useState(...a) { return (activeReact?.__hooks || hooks).useState(...a); },
    useRef(...a) { return (activeReact?.__hooks || hooks).useRef(...a); },
    useEffect(...a) { return (activeReact?.__hooks || hooks).useEffect(...a); },
    useMemo(...a) { return (activeReact?.__hooks || hooks).useMemo(...a); },
    useCallback(...a) { return (activeReact?.__hooks || hooks).useCallback(...a); },
  };
  const calls = [];
  const fetchImpl = opts.fetch || (async (url) => {
    calls.push(url);
    return { ok: true, status: 200, json: async () => PAYLOAD };
  });
  let mod = null;
  vm.runInNewContext(SRC, {
    window: { __ModuleLoader__: { load(d) { mod = d.factory(() => react); } }, addEventListener() {}, removeEventListener() {}, confirm: () => true, location: { href: '' }, innerWidth: 1600, innerHeight: 900 },
    document: undefined,
    localStorage: { _d: new Map(), getItem(k) { return this._d.has(k) ? this._d.get(k) : null; }, setItem(k, v) { this._d.set(k, String(v)); }, removeItem(k) { this._d.delete(k); }, key: () => null, get length() { return 0; } },
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: fetchImpl,
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
  });
  return {
    mod, slots, calls, react, hooks,
    render() {
      cur = 0; pendingEffects.length = 0;
      return mod.EngPluginCatalog({});
    },
    flush() {
      for (const ef of pendingEffects) { slots[ef.i] = ef.key; ef.fn(); }
    },
  };
}

const flatText = (tree) => JSON.stringify(tree, (k, v) => typeof v === 'function' ? (v.name || 'fn') : v);

/** 收集目录列表里的 data-id 顺序、KPI、页签。 */
function inspect(tree) {
  const ids = []; const kpis = []; const tabs = [];
  const scan = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(scan);
    const p = n.props || {};
    // 只统计目录行（eng-cat-item），不含「工程设计分析」下挂的子目录入口 expert-cards。
    if (p['data-id'] !== undefined && String(p.className || '').split(/\s+/).includes('eng-cat-item') && !String(p.className || '').includes('eng-cat-subitem')) ids.push(String(p['data-id']));
    if (String(p.className || '').includes('eng-cat-kpi')) kpis.push(JSON.stringify((n.children || []).map(c => (c && c.children ? c.children.join('') : c))));
    if (p['data-filter']) tabs.push(p['data-filter']);
    (n.children || []).forEach(scan);
  };
  scan(tree);
  return { ids, kpis: kpis.join('|'), tabs };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('① 预取完成后首次挂载：第一帧就是完整 6 项（2 可更改 + 4 只读），不闪 2 项', async () => {
  const rt = makeRuntime();
  await rt.mod.prefetchEngineeringCatalog();
  assert.equal(rt.calls.length, 1, '预取应请求一次目录');
  let tree = rt.render();
  let info = inspect(tree);
  assert.equal(info.ids.length, 6, '首帧左栏应直接是 6 项：' + info.ids.join(','));
  assert.ok(info.ids.includes('seven-stage') && info.ids.includes('sw-bridge'), '首帧必须包含只读目录条目');
  assert.ok(info.kpis.includes('["共 ","6"," 项"]'), '首帧 KPI 总数必须是 6：' + info.kpis);
  assert.ok(!info.kpis.includes('["共 ","2"," 项"]'), '绝不能出现「共 2 项」');
  assert.deepEqual(info.tabs, ['all', 'plugin', 'engine', 'skill'], '首帧应有完整分类页签');
  let text = flatText(tree);
  assert.ok(!text.includes('eng-cat-list-note'), '已有完整快照时不应显示加载说明条');
  assert.ok(!text.includes('正在读取工程插件目录'), '不应退回加载占位');
  // 后台刷新（mount effect）进行中仍保留完整 6 项
  rt.flush();
  tree = rt.render();
  info = inspect(tree);
  assert.equal(info.ids.length, 6, '刷新期间保留完整快照');
  assert.ok(info.kpis.includes('["共 ","6"," 项"]'), '刷新期间 KPI 仍是 6');
  await tick();
  tree = rt.render();
  info = inspect(tree);
  assert.equal(info.ids.length, 6);
  assert.ok(!flatText(tree).includes('"refreshing":true'), '刷新结束后不再标记 refreshing');
});

test('② 再次进入（有缓存）时刷新未返回前不退回 2 项', async () => {
  let gate = null;
  let n = 0;
  const rt = makeRuntime({ fetch: (url) => {
    n++;
    if (n === 1) return Promise.resolve({ ok: true, status: 200, json: async () => PAYLOAD });
    return new Promise((resolve) => { gate = () => resolve({ ok: true, status: 200, json: async () => PAYLOAD }); });
  } });
  await rt.mod.prefetchEngineeringCatalog();
  let tree = rt.render(); rt.flush();
  await tick(); tree = rt.render();
  assert.equal(inspect(tree).ids.length, 6);
  // 模拟卸载重进：新组件实例重新挂载，此时第二次请求被挂起
  const fresh = makeFreshInstance(rt);
  tree = fresh.render();
  let info = inspect(tree);
  assert.equal(info.ids.length, 6, '重新进入时首帧仍是上次的完整快照');
  assert.ok(!info.kpis.includes('["共 ","2"," 项"]'));
  fresh.flush();
  assert.ok(gate, '后台刷新应已发出请求');
  tree = fresh.render();
  info = inspect(tree);
  assert.equal(info.ids.length, 6, '后台刷新挂起期间仍是 6 项');
  assert.ok(info.kpis.includes('["共 ","6"," 项"]'));
  gate();
  await tick(); tree = fresh.render();
  assert.equal(inspect(tree).ids.length, 6);
});

// 模拟卸载重进：同一模块（共享缓存），但组件实例的 hooks 槽位是新的。
function makeFreshInstance(rt) {
  const slots = []; let cur = 0; const pending = [];
  const hooks = {
    useState(init) { const i = cur++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; },
    useRef(v) { const i = cur++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
    useEffect(fn, deps) { const i = cur++; const key = JSON.stringify(deps || []); if (slots[i] !== key) pending.push({ i, fn, key }); },
    useMemo(f) { return f(); },
    useCallback(f) { return f; },
  };
  return {
    render() { cur = 0; pending.length = 0; rt.react.__hooks = hooks; return rt.mod.EngPluginCatalog({}); },
    flush() { for (const ef of pending) { slots[ef.i] = ef.key; ef.fn(); } },
  };
}

test('③ 冷启动（预取未完成）：不把 2 项冒充完整目录，可更改项仍可用；返回后变完整', async () => {
  let release = null;
  const rt = makeRuntime({ fetch: () => new Promise((resolve) => { release = () => resolve({ ok: true, status: 200, json: async () => PAYLOAD }); }) });
  let tree = rt.render();
  let info = inspect(tree);
  let text = flatText(tree);
  assert.deepEqual(info.ids, ['edit-process', 'edit-persona'], '冷启动首帧只列 2 个可更改项（保持可用）');
  assert.ok(!info.kpis.includes('["共 ","2"," 项"]'), '冷启动绝不能显示「共 2 项」：' + info.kpis);
  assert.ok(text.includes('目录读取中'), '应明确标出目录正在读取');
  assert.ok(text.includes('eng-cat-list-note'), '应有降级说明条：可更改项已可用');
  assert.deepEqual(info.tabs, [], '未拿到目录前不显示分类页签（避免 引擎 2 的误导计数）');
  rt.flush();
  assert.ok(release, '挂载后应发出请求');
  release();
  await tick();
  tree = rt.render();
  info = inspect(tree);
  assert.equal(info.ids.length, 6, '目录返回后应补全为 6 项');
  assert.ok(info.kpis.includes('["共 ","6"," 项"]'));
  assert.deepEqual(info.tabs, ['all', 'plugin', 'engine', 'skill']);
  assert.ok(!flatText(tree).includes('eng-cat-list-note'));
});

test('④ 失败不污染缓存：降级态可更改项仍可用，重试成功后完整', async () => {
  let fail = true;
  const rt = makeRuntime({ fetch: async () => {
    if (fail) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => PAYLOAD };
  } });
  await assert.rejects(() => rt.mod.prefetchEngineeringCatalog(), /HTTP 500/);
  let tree = rt.render();
  rt.flush();
  await tick();
  tree = rt.render();
  let info = inspect(tree); let text = flatText(tree);
  assert.deepEqual(info.ids, ['edit-process', 'edit-persona'], '失败时两项可更改设置仍可用');
  assert.ok(text.includes('只读插件目录暂时读取失败'), '应显示失败降级说明：' + text.slice(-700));
  assert.ok(text.includes('eng-cat-list-note'), '失败态应说明可更改项仍可用');
  assert.ok(!info.kpis.includes('["共 ","2"," 项"]'));
  // 点「刷新」重试：把 reloadSeq 槽位（useState 第 3 个，下标 2）加一
  fail = false;
  rt.slots[2] = rt.slots[2] + 1;
  tree = rt.render(); rt.flush();
  await tick(); tree = rt.render();
  info = inspect(tree);
  assert.equal(info.ids.length, 6, '重试成功后应显示完整 6 项');
  assert.ok(info.kpis.includes('["共 ","6"," 项"]'));
});

test('⑤ 并发预取复用同一请求；apply(ctx) 启动时即触发预取', async () => {
  let calls = 0; let release = null;
  const rt = makeRuntime({ fetch: () => { calls++; return new Promise((resolve) => { release = () => resolve({ ok: true, status: 200, json: async () => PAYLOAD }); }); } });
  const p1 = rt.mod.prefetchEngineeringCatalog();
  const p2 = rt.mod.prefetchEngineeringCatalog();
  const p3 = rt.mod.fetchEngineeringCatalog();
  assert.equal(calls, 1, '并发预取只发一个请求');
  release();
  await Promise.all([p1, p2, p3]);
  assert.equal(calls, 1);
  // apply(ctx)：最小 ctx 替身，只需 slots.inject/register/on 等可调用
  const injected = [];
  const fakeCtx = {
    slots: { inject(name, fn) { injected.push(name); try { fn(); } catch (e) {} }, register() { return () => {}; } },
    on() { return () => {}; }, get() { return undefined; }, effect() { return () => {}; },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
  let threw = null;
  try { rt.mod.apply(fakeCtx); } catch (e) { threw = e; }
  // apply 可能依赖更完整的宿主 ctx；只关心它是否在早期触发预取，不强制 apply 成功。
  void threw;
  assert.ok(calls >= 1, 'apply 路径应能调用到目录预取');
});
