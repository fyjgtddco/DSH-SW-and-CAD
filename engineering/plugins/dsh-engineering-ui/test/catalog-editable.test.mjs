// 工程模式专属插件页的分类、编辑器和中英文导航回归。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, '..', 'lib', 'client.js'), 'utf8');

// ── 极小 React 替身：与 subagent-panel.test.mjs 同款，可记录 hooks 与节点树 ──
function makeRuntime(opts = {}) {
  const stateSlots = [];
  let cursor = 0, rendered;
  const react = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== true) };
    },
    Fragment: 'Fragment',
    useState(init) {
      const i = cursor++;
      if (stateSlots.length <= i) stateSlots[i] = typeof init === 'function' ? init() : init;
      return [stateSlots[i], (v) => { stateSlots[i] = typeof v === 'function' ? v(stateSlots[i]) : v; }];
    },
    useRef(v) { const i = cursor++; if (stateSlots.length <= i) stateSlots[i] = { current: v }; return stateSlots[i]; },
    useEffect: opts.useEffect || (() => {}),
    useMemo(f) { return f(); },
  };
  let mod = null;
  vm.runInNewContext(SRC, {
    window: { __ModuleLoader__: { load(d) { mod = d.factory(() => react); } }, addEventListener() {}, removeEventListener() {}, confirm: () => true, location: { href: '' }, innerWidth: 1600, innerHeight: 900 },
    document: undefined,
    localStorage: { getItem: key => key === 'dsh-engineering-ui/language/v1' ? opts.lang : null },
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: opts.fetch || (async () => ({ ok: true, json: async () => ({ ok: true, entries: [] }) })),
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
  });

  return {
    mod,
    render(Component = mod.EngPluginCatalog, props = {}) {
      if (rendered !== Component) stateSlots.length = 0;
      rendered = Component;
      cursor = 0;
      const nodes = [];
      function walk(node) {
        if (!node || !node.props) return;
        nodes.push(node);
        node.children.forEach(walk);
      }
      walk(Component(props));
      return {
        switches: nodes.filter(n => n.type === mod.EngSwitch).map(n => mod.EngSwitch(n.props)),
        tabs: nodes.filter(n => n.props['data-filter']),
        rows: nodes.filter(n => n.props['data-id']),
        editor: nodes.find(n => n.type === mod.EngCatalogEditableDetail),
        detail: nodes.find(n => n.type === mod.EngCatalogDetail),
        cards: nodes.find(n => n.type === mod.EngExpertCards),
        find: name => nodes.find(n => n.props.className === name),
        click: id => nodes.find(n => (n.props['data-filter'] || n.props['data-id']) === id).props.onClick(),
        search: value => nodes.find(n => n.props.type === 'search').props.onChange({ target: { value } }),
      };
    },
  };
}

test('可更改的只有两个竖排入口，工程人设归入设计过程优化，两个分类共用流程安排设计', () => {
  const { mod } = makeRuntime();
  assert.deepEqual(Array.from(mod.ENG_CATALOG_EDIT, e => e.name), ['流程安排设计', '设计过程优化']);
  assert.ok(mod.ENG_CATALOG_EDIT.every(e => e.editable && e.kind === 'editable'));
  assert.ok(mod.EngCatalogEditableTag({}).children.includes('可更改'));
  for (const [key, panels] of Object.entries({
    process: ['EngModelChainPanel', 'EngMemGuardPanel', 'EngPersonaEditor'],
    workflow: ['流程安排设计', 'EngSimulationSettings'],
  })) {
    const entry = mod.ENG_CATALOG_EDIT.find(e => e.key === key);
    const tree = mod.EngCatalogEditableDetail({ entry });
    const text = JSON.stringify(tree, (_, v) => typeof v === 'function' ? v.name : v);
    for (const panel of panels) assert.ok(text.includes(panel), panel);
    if (key === 'workflow') assert.equal(tree.props['data-entry'], 'edit-workflow');
    if (key === 'process') assert.ok(text.includes('EngCatalogEditableTag'));
    if (key === 'process') assert.ok(text.includes('模型自动接管') && text.includes('内存与并发'));
  }
  assert.ok(SRC.includes("'/dsh-engineering-ui/persona'"));
});

test('设置页不重复显示设计过程优化和工程人设', () => {
  assert.ok(!SRC.includes("h(EngGroup, { title: '设计过程优化' }"));
  assert.ok(!SRC.includes("h(EngGroup, { title: '工程人设' }"));
  assert.ok(SRC.includes("h(EngGroup, { title: '美化工程模式' }"));
});

for (const lang of ['zh', 'en']) {
  test('切换分类、搜索、清空与打开编辑器 · ' + lang, async () => {
    const entries = [
      { id: 'seven-stage', kind: 'plugin', name: '工程设计分析' },
      { id: 'sw-bridge', kind: 'engine', name: 'SolidWorks 桥接' },
      { id: 'mode-gate', kind: 'engine', name: '房间门禁' },
      { id: 'skill-sw-design', kind: 'skill', name: 'sw-design' },
    ];
    const { mod, render } = makeRuntime({ lang, fetch: async () => ({
      ok: true, json: async () => ({ ok: true, entries, summary: { installed: 4 } }),
    }) });
    await mod.prefetchEngineeringCatalog();
    const ids = () => render().rows.map(row => row.props['data-id']);
    const page = render();
    const title = lang === 'zh' ? '工程模式专属插件页' : 'Engineering Mode Plugins';
    assert.equal(page.find('eng-cat-hd-t').children[0], title);
    assert.equal(JSON.parse(readFileSync(join(HERE, '..', 'locale', lang + '.json'))).settings.catalogNav, title);
    assert.deepEqual(page.tabs.map(tab => tab.children[0]), lang === 'zh'
      ? ['可更改的', '专属插件', '引擎与工具链', '工程技能']
      : ['Editable', 'Dedicated plugins', 'Engines & tools', 'Engineering skills']);
    assert.deepEqual(page.tabs.map(t => t.children[1].children[0]), ['2', '1', '3', '1']);
    assert.equal(page.tabs[0].props['aria-pressed'], 'true');
    assert.deepEqual(ids(), ['edit-workflow', 'edit-process']);
    assert.equal(render().editor.props.entry.id, 'edit-workflow');
    assert.ok(render().find('eng-cat-main'));
    assert.equal(render().find('eng-cat-list').children[0].props.className, 'eng-cat-grp');
    assert.deepEqual(page.find('eng-cat-list').children.slice(1), page.rows);
    assert.ok(render().rows.every(n => n.props['data-editable'] === 'true'));
    for (const id of ['edit-process', 'edit-workflow']) {
      render().click(id);
      assert.equal(render().editor.props.entry.id, id);
    }
    render().search(lang === 'zh' ? '仿真' : 'simulation');
    assert.deepEqual(ids(), ['edit-workflow']);
    render().search(lang === 'zh' ? '人设' : 'persona');
    assert.deepEqual(ids(), ['edit-process']);
    render().search('zzzzzz');
    assert.deepEqual(ids(), []);
    render().find('eng-cat-linkbtn').props.onClick();
    assert.equal(render().editor.props.entry.id, 'edit-workflow');
    render().search(lang === 'zh' ? '可更改' : 'editable');
    assert.deepEqual(ids(), ['edit-workflow', 'edit-process']);
    render().click('engine');
    assert.deepEqual(ids(), ['edit-workflow', 'sw-bridge', 'mode-gate']);
    assert.equal(render().editor.props.entry, mod.ENG_CATALOG_EDIT.find(e => e.key === 'workflow'));
    render().search(lang === 'zh' ? '流程安排设计' : 'workflow design');
    assert.deepEqual(ids(), ['edit-workflow']);
    render().search('');
    assert.equal(render().find('eng-cat-search-in').props.value, '');
    render().click('mode-gate');
    assert.equal(render().detail.props.entry.id, 'mode-gate');
    render().click('skill');
    assert.deepEqual(ids(), ['skill-sw-design']);
    render().click('plugin');
    assert.deepEqual(ids(), ['seven-stage', 'seven-stage/expert-cards']);
    assert.equal(render().detail.props.entry.id, 'seven-stage');
    render().find('eng-cat-subdir-card').props.onClick();
    assert.equal(render().cards.props.active, true);
    render().click('seven-stage');
    assert.equal(render().detail.props.entry.id, 'seven-stage');
    render().click('seven-stage/expert-cards');
    assert.equal(render().cards.props.active, true);
    render().click('editable');
    assert.equal(render().editor.props.entry.id, 'edit-workflow');
  });
}

test('仿真逐项保存，刷新回读，失败时保持上次确认值并允许重试', async () => {
  let stored = { 1: false, 2: true, 3: true };
  const writes = [];
  let fail = false;
  async function fetch(url, options) {
    assert.equal(url, '/dsh-engineering-ui/settings');
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      writes.push(body);
      if (fail) return { ok: true, json: async () => ({ ok: false }) };
      stored = { ...stored, ...body.value };
    }
    return { ok: true, json: async () => ({ ok: true, simulation_by_mode: { ...stored } }) };
  }
  const settle = () => new Promise(resolve => setImmediate(resolve));
  function mount() {
    let load;
    const { mod, render } = makeRuntime({ fetch, useEffect: fn => { load = fn; } });
    const entry = mod.ENG_CATALOG_EDIT.find(e => e.key === 'workflow');
    const panel = mod.EngCatalogEditableDetail({ entry }).children[1];
    const page = () => render(panel.type, panel.props);
    assert.equal(page().switches.length, 0);
    load();
    return page;
  }
  let page = mount();
  const flags = () => page().switches.map(sw => sw.props['aria-checked'] === 'true');
  await settle();
  assert.deepEqual(flags(), [false, true, true]);
  assert.equal(writes.length, 0);
  for (let i = 0; i < 3; i++) {
    page().switches[i].props.onClick();
    assert.deepEqual(page().switches.map(sw => sw.props.disabled), [0, 1, 2].map(j => i === j));
    await settle();
    assert.deepEqual(writes[i], { key: 'simulation_by_mode', value: { [i + 1]: i === 0 } });
    assert.deepEqual(flags(), [true, i < 1, i < 2]);
    assert.ok(page().find('eng-sim-state saved'));
  }
  page = mount();
  await settle();
  assert.deepEqual(flags(), [true, false, false]);
  fail = true;
  page().switches[0].props.onClick();
  await settle();
  assert.deepEqual(flags(), [true, false, false]);
  assert.match(page().find('eng-sim-error').children[0], /保存失败/);
  fail = false;
  page().switches[0].props.onClick();
  page().switches[2].props.onClick();
  await settle();
  assert.deepEqual(flags(), [false, false, true]);
  assert.equal(page().find('eng-sim-error'), undefined);
});

test('设置切换语言立即更新连接快照，不重新连接或启动软件', async t => {
  let effect, reads = 0;
  const { mod, render } = makeRuntime({
    lang: 'zh', useEffect(fn) { effect = fn; },
    fetch: async url => {
      reads++;
      assert.equal(url, '/dsh-engineering-ui/conn-state');
      return { json: async () => ({ sw: { connected: true, pid: 123 }, stale: true }) };
    },
  });
  const select = render(mod.EngineeringSettingsSection).find('eng-language-select');
  const hint = () => render(mod.EngConnRow, { target: 'sw' }).find('eng-row-hint')?.children[0];
  hint();
  t.after(effect());
  await new Promise(resolve => setImmediate(resolve));
  assert.match(hint(), /已连接.+123.+过期/);
  select.props.onChange({ target: { value: 'en' } });
  assert.equal(hint(), 'Connected PID 123 (status may be stale)');
  select.props.onChange({ target: { value: 'zh' } });
  assert.match(hint(), /已连接.+123.+过期/);
  assert.equal(reads, 1);
});
