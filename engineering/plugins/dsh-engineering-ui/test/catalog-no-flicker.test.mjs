// 目录缓存、冷启动、失败重试与本地编辑入口的可用性。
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
  const hooks = {
    useState(init) { const i = cur++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; },
    useRef(v) { const i = cur++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
    useEffect(fn, deps) { const i = cur++; const key = JSON.stringify(deps || []); if (slots[i] !== key) { pendingEffects.push({ i, fn, key }); } },
    useMemo(f) { return f(); },
    useCallback(f) { return f; },
  };
  const react = {
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== true) }; },
    Fragment: 'Fragment',
    ...hooks,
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
    mod, calls,
    remount() { slots.length = 0; },
    render() {
      cur = 0; pendingEffects.length = 0;
      return mod.EngPluginCatalog({});
    },
    flush() {
      for (const ef of pendingEffects) { slots[ef.i] = ef.key; ef.fn(); }
    },
  };
}


function inspect(tree) {
  const nodes = [];
  function scan(n) {
    if (!n?.props) return;
    nodes.push(n);
    n.children.forEach(scan);
  }
  scan(tree);
  const byClass = name => nodes.find(n => n.props.className === name);
  return {
    ids: nodes.filter(n => n.props['data-id']).map(n => n.props['data-id']),
    counts: nodes.filter(n => n.props['data-filter']).map(n => n.children[1].children[0]),
    kpi: name => byClass('eng-cat-kpi ' + name)?.children.find(n => n.type === 'b')?.children[0],
    open: category => nodes.find(n => n.props['data-filter'] === category).props.onClick(),
    refresh: byClass('eng-cat-refresh').props,
    text: JSON.stringify(tree),
  };
}

function assertSnapshot(info) {
  assert.deepEqual(info.ids, ['edit-workflow', 'edit-process']);
  assert.deepEqual(info.counts, ['2', '1', '3', '1']);
  assert.equal(info.kpi('total'), '6');
  assert.equal(info.kpi('installed'), '4');
  assert.equal(info.kpi('editable'), '2');
  assert.doesNotMatch(info.text, /正在读取工程插件目录/);
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const success = { ok: true, status: 200, json: async () => PAYLOAD };

test('预取完成后第一帧直接显示完整计数，刷新保留快照', async () => {
  const rt = makeRuntime();
  await rt.mod.prefetchEngineeringCatalog();
  assert.equal(rt.calls.length, 1);
  assertSnapshot(inspect(rt.render()));
  rt.flush();
  assertSnapshot(inspect(rt.render()));
  await tick();
  const ready = inspect(rt.render());
  assertSnapshot(ready);
  assert.equal(ready.refresh.disabled, false);
});

test('重新进入时，后台刷新未返回也保留上次的完整快照', async () => {
  let release;
  let calls = 0;
  const rt = makeRuntime({ fetch: () => ++calls === 1 ? Promise.resolve(success)
    : new Promise(resolve => { release = resolve; }) });
  rt.render(); rt.flush();
  await tick();
  assertSnapshot(inspect(rt.render()));
  rt.remount();
  assertSnapshot(inspect(rt.render()));
  rt.flush();
  assert.equal(calls, 2);
  assertSnapshot(inspect(rt.render()));
  release(success);
  await tick();
  assertSnapshot(inspect(rt.render()));
});

test('冷启动不把编辑入口当作完整目录，目录返回时保留当前编辑器', async () => {
  let release;
  const rt = makeRuntime({ fetch: () => new Promise(resolve => { release = resolve; }) });
  const cold = inspect(rt.render());
  assert.deepEqual(cold.counts, ['2', '—', '—', '—']);
  assert.equal(cold.kpi('total'), undefined);
  assert.match(cold.text, /目录读取中/);
  rt.flush();
  cold.open('engine');
  assert.deepEqual(inspect(rt.render()).ids, ['edit-workflow']);
  inspect(rt.render()).open('editable');
  const edits = ['edit-workflow', 'edit-process'];
  assert.deepEqual(inspect(rt.render()).ids, edits);
  release(success);
  await tick();
  const ready = inspect(rt.render());
  assert.deepEqual(ready.ids, edits);
  assertSnapshot(ready);
  ready.open('plugin');
  assert.deepEqual(inspect(rt.render()).ids, ['seven-stage', 'seven-stage/expert-cards']);
});

test('失败后编辑入口仍然可用，刷新可重试', async () => {
  let fail = true;
  const rt = makeRuntime({ fetch: async () => fail ? { ok: false, status: 500 } : success });
  await assert.rejects(() => rt.mod.prefetchEngineeringCatalog(), /HTTP 500/);
  rt.render(); rt.flush();
  await tick();
  const failure = inspect(rt.render());
  assert.equal(failure.kpi('total'), undefined);
  failure.open('plugin');
  assert.match(inspect(rt.render()).text, /工程插件目录读取失败/);
  assert.doesNotMatch(failure.text, /目录读取中|目录是空的/);
  inspect(rt.render()).open('editable');
  const edits = inspect(rt.render());
  assert.deepEqual(edits.ids, ['edit-workflow', 'edit-process']);
  fail = false;
  edits.refresh.onClick();
  rt.render(); rt.flush();
  await tick();
  assertSnapshot(inspect(rt.render()));
});

test('空目录与读取失败有明确区别', async () => {
  const rt = makeRuntime({ fetch: async () => ({ ok: true, json: async () => ({ ok: true, entries: [] }) }) });
  rt.render(); rt.flush();
  await tick();
  inspect(rt.render()).open('plugin');
  const empty = inspect(rt.render());
  assert.match(empty.text, /目录是空的/);
  assert.doesNotMatch(empty.text, /目录读取中|目录读取失败/);
  empty.open('editable');
  assert.deepEqual(inspect(rt.render()).ids, ['edit-workflow', 'edit-process']);
});

test('并发预取复用同一请求；apply(ctx) 启动时即触发预取', async () => {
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
  const registered = [];
  const fakeCtx = {
    slots: { inject(name, fn) { fn(); }, register(slot) { registered.push(slot); return () => {}; } },
    on() { return () => {}; }, get() { return undefined; }, effect() { return () => {}; },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
  rt.mod.apply(fakeCtx);
  const panel = registered.find(s => s.name === 'sidebar.panellist' && s.id === 'engineering-plugins');
  assert.equal(panel.label(), '工程模式专属插件页');
  assert.ok(registered.some(s => s.name === 'main' && s.key === panel.id));
  assert.equal(calls, 2, 'apply 应启动一次新预取');
  release();
});
