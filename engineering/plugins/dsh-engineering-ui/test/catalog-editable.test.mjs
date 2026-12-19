/**
 * catalog-editable.test.mjs — 「设计过程优化」「工程人设」平移到「工程模型插件」页的回归
 * ==========================================================================
 * 用户要求（2026-12-19）：
 *   「将图一中的『设计过程优化』和『工程人设』移到图二的『引擎与工具链』的最上面，
 *     并且在文字后面加上一个『可更改』的蓝标。设置页面也就都去掉即可。
 *     就是将显示内容整体平移到『工程模式插件』这里去」
 * 锁住：
 *   ① 目录左栏顺序：两项可更改设置排在「引擎与工具链」最上面（先于 SolidWorks 桥接）；
 *   ② 名字后面有蓝色「可更改」标（.eng-cat-edit-tag），右栏标题同样带标；
 *   ③ 默认 / 点击后，右栏直接渲染原设置面板：模型自动接管、内存与并发、工程人设编辑器；
 *   ④ 设置页 EngineeringSettingsSection 不再包含「设计过程优化」「工程人设」；
 *   ⑤ 目录端点未就绪 / 失败时，两项可更改设置仍可用，只读目录给出降级说明。
 * 运行：node --test test/catalog-editable.test.mjs
 */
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
  let cursor = 0;
  const effects = [];
  function resetHooks() { cursor = 0; stateSlots.length = 0; effects.length = 0; }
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
    useEffect(fn, deps) { const i = cursor++; effects.push({ fn, deps }); },
    useMemo(f) { return f(); },
  };
  let mod = null;
  vm.runInNewContext(SRC, {
    window: { __ModuleLoader__: { load(d) { mod = d.factory(() => react); } }, addEventListener() {}, removeEventListener() {}, confirm: () => true, location: { href: '' }, innerWidth: 1600, innerHeight: 900 },
    document: undefined,
    localStorage: { _d: new Map(), getItem(k) { return this._d.has(k) ? this._d.get(k) : null; }, setItem(k, v) { this._d.set(k, String(v)); }, removeItem(k) { this._d.delete(k); }, key: () => null, get length() { return 0; } },
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: opts.fetch || (async () => ({ ok: true, json: async () => ({ ok: true, entries: [] }) })),
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
  });
  return { mod, react, stateSlots, resetHooks, effects };
}

// 递归展开函数组件（模拟 React 渲染），并记录文本、class、data-* 属性。
function renderDeep(node, out) {
  if (node === null || node === undefined || node === false) return out;
  if (typeof node === 'string' || typeof node === 'number') { out.text += String(node) + ' '; return out; }
  if (Array.isArray(node)) { node.forEach(n => renderDeep(n, out)); return out; }
  if (typeof node !== 'object') return out;
  const p = node.props || {};
  if (typeof p.className === 'string') { out.classes.push(p.className); out.text += p.className + ' '; }
  if (p['data-id'] !== undefined) out.ids.push(String(p['data-id']));
  if (p['data-editable'] === 'true') out.editableIds.push(String(p['data-id']));
  if (typeof p['aria-label'] === 'string') out.text += p['aria-label'] + ' ';
  if (typeof p['aria-pressed'] === 'string') out.pressed.push(p['aria-pressed']);
  out.nodes.push(node);
  if (typeof node.type === 'function') {
    let rendered = null;
    try { rendered = node.type(Object.assign({}, p, { children: node.children })); } catch (e) { rendered = null; out.errors.push(String(e && e.message || e)); }
    // hooks 是跨组件调用共享的游标；为了不把父组件槽位打乱，用 reset 会丢状态。
    // 这里只展开纯展示/无状态组件，有状态组件在下面单独驱动。
    if (node.type === reactlessComponent) { /* noop */ }
    renderDeep(rendered, out);
    return out;
  }
  renderDeep(node.children, out);
  return out;
}
const reactlessComponent = null;

test('① 目录左栏：「可更改」的两项排在引擎与工具链最上面，名字后有蓝标', () => {
  const { mod } = makeRuntime();
  assert.equal(typeof mod.EngPluginCatalog, 'function');
  assert.ok(Array.isArray(mod.ENG_CATALOG_EDIT) && mod.ENG_CATALOG_EDIT.length === 2);
  // vm 里造的数组与本 realm 原型不同，deepStrictEqual 会因原型判不等；先转成本地数组。
  assert.deepEqual(Array.from(mod.ENG_CATALOG_EDIT.map(e => e.name)), ['设计过程优化', '工程人设']);
  assert.ok(mod.ENG_CATALOG_EDIT.every(e => e.editable === true && e.kind === 'engine'));
  // 静态检查：条目构建时 ENG_CATALOG_EDIT 拼在服务端只读目录前面
  assert.ok(SRC.includes('var entries = ENG_CATALOG_EDIT.concat(serverEntries);'), '可更改项必须先于只读目录');
  // 蓝标样式：蓝色系（--cat-accent-*）且文字是「可更改」
  assert.ok(SRC.includes('.eng-cat-edit-tag{align-items:center;background:var(--cat-accent-soft)'), '蓝标必须用主题蓝色令牌');
  assert.ok(mod.EngCatalogEditableTag({}).children.includes('可更改'));
  assert.ok(String(mod.EngCatalogEditableTag({}).props.className).includes('eng-cat-edit-tag'));
  // 列表行里：名字 span 后面紧跟 EngCatalogEditableTag（仅 editable 行）
  const start = SRC.indexOf('rows.forEach(function (row) {');
  const block = SRC.slice(start, start + 2600);
  assert.ok(block.includes('eng-cat-name-wrap'), '可编辑行必须有名字+蓝标的包裹层');
  assert.ok(block.indexOf("h('span', { className: 'eng-cat-name' }") < block.indexOf('h(EngCatalogEditableTag, {})'), '蓝标必须跟在名字后面');
  assert.ok(block.includes("'data-editable': editable ? 'true' : undefined"));
});

test('② 设置页已去掉「设计过程优化」「工程人设」；组件定义仍保留给目录页复用', () => {
  assert.ok(!SRC.includes("h(EngGroup, { title: '设计过程优化' }"), '设置页不得再渲染设计过程优化');
  assert.ok(!SRC.includes("h(EngGroup, { title: '工程人设' }"), '设置页不得再渲染工程人设');
  assert.ok(SRC.includes("h(EngGroup, { title: '美化工程模式' }"), '设置页其余栏目应保留');
  // 两个面板仍存在，并被目录右栏挂载
  assert.ok(SRC.includes('function EngModelChainPanel(props)'));
  assert.ok(SRC.includes('function EngMemGuardPanel(props)'));
  assert.ok(SRC.includes('function EngPersonaEditor()'));
  const detail = SRC.slice(SRC.indexOf('function EngCatalogEditableDetail(props)'), SRC.indexOf('function EngCatalogDetail(props)'));
  assert.ok(detail.includes('EngPersonaEditor'), '工程人设右栏必须挂原编辑器');
  assert.ok(detail.includes('EngModelChainPanel, { embedded: true }'), '设计过程优化右栏必须挂模型自动接管面板');
  assert.ok(detail.includes('EngMemGuardPanel, { embedded: true }'), '设计过程优化右栏必须挂内存与并发面板');
  assert.ok(SRC.includes('h(EngCatalogEditableDetail, { key:'), '目录右栏必须按当前条目切到可编辑详情');
});

test('③ 目录右栏：直接渲染原设置面板（模型自动接管 / 内存与并发 / 工程人设）', () => {
  const { mod } = makeRuntime();
  // 设计过程优化：默认展开两个面板 → 出现模型自动接管与内存并发的真实设置内容
  const out1 = { text: '', classes: [], ids: [], editableIds: [], pressed: [], nodes: [], errors: [] };
  try { out1.nodes.push(mod.EngCatalogEditableDetail({ entry: mod.ENG_CATALOG_EDIT[0] })); } catch (e) { out1.errors.push(String(e && e.stack || e)); }
  assert.deepEqual(out1.errors, [], '渲染不得抛错');
  // 真实 React 才会展开函数组件；这里手工校验组件返回树里挂着对的两个面板
  const stack = out1.nodes[0];
  const text = JSON.stringify(stack, (k, v) => typeof v === 'function' ? (v.name || 'fn') : v);
  assert.ok(text.includes('EngModelChainPanel'), '应挂载模型自动接管面板');
  assert.ok(text.includes('EngMemGuardPanel'), '应挂载内存与并发面板');
  assert.ok(text.includes('EngCatalogEditableTag') || text.includes('可更改'), '右栏标题后必须有可更改标签');
  assert.ok(text.includes('模型自动接管') && text.includes('内存与并发'), '两个可折叠小节名必须显示');
  // 工程人设：右栏挂 EngPersonaEditor
  const out2 = { nodes: [], errors: [] };
  try { out2.nodes.push(mod.EngCatalogEditableDetail({ entry: mod.ENG_CATALOG_EDIT[1] })); } catch (e) { out2.errors.push(String(e && e.stack || e)); }
  assert.deepEqual(out2.errors, []);
  const text2 = JSON.stringify(out2.nodes[0], (k, v) => typeof v === 'function' ? (v.name || 'fn') : v);
  assert.ok(text2.includes('EngPersonaEditor'), '工程人设应挂原编辑器');
  assert.ok(text2.includes('EngCatalogEditableTag') || text2.includes('可更改'), '右栏标题后必须有可更改标签');
  assert.ok(SRC.includes("'/dsh-engineering-ui/persona'"), '工程人设仍走原 /persona 端点，读写行为不变');
});

test('④ 目录端点未就绪时两项可更改设置仍可用（不再整页 loading / 空表）', () => {
  // 旧行为：S.stage !== 'ready' 时 body 整块换成加载/失败/空态，左栏什么都不显示。
  // 新行为：主区恒渲染，只读目录状态改为列表下方的 .eng-cat-list-note 说明。
  const fn = SRC.slice(SRC.indexOf('function EngPluginCatalog(props)'), SRC.indexOf('function EngExpertCards'));
  assert.ok(fn.includes('var entries = ENG_CATALOG_EDIT.concat(serverEntries);'));
  assert.ok(fn.includes("var body = h('div', { className: 'eng-cat-main' }"), '主区必须无条件渲染');
  assert.ok(fn.includes('eng-cat-list-note'), '只读目录未就绪时要有降级说明条');
  assert.ok(fn.includes("h(EngCatalogEditableDetail, { key: 'edit-' + String(current.id), entry: current })"));
  // 总数 / 已安装要把可更改项算进去
  assert.ok(fn.includes('var totalCount = entries.length;'));
  assert.ok(fn.includes('var installedCount = (Number(sum.installed) || 0) + ENG_CATALOG_EDIT.length;'));
});

test('⑤ 走一遍完整目录页（载入 → ready）：左栏顺序、蓝标、右栏默认详情', async () => {
  // 用一个可驱动 hooks 的最小运行时跑 EngPluginCatalog：先渲染 loading，再执行 effect 里的 fetch 并回到 ready。
  const entries = [
    { id: 'seven-stage', kind: 'plugin', name: '工程设计分析', summary: '总控', status: 'installed', version: '0.1.0' },
    { id: 'sw-bridge', kind: 'engine', name: 'SolidWorks 桥接', summary: '桥接', status: 'installed' },
    { id: 'mode-gate', kind: 'engine', name: '房间门禁', summary: '门禁', status: 'installed' },
    { id: 'skill-sw-design', kind: 'skill', name: 'sw-design', summary: '技能', status: 'installed' },
  ];
  const payload = { ok: true, entries, stages: [], summary: { total: 4, installed: 4, source: 0, missing: 0 } };
  // 手写极简 hooks 运行时：useState 跨重新渲染保留状态。
  const slots = []; let cur = 0; const pendingEffects = [];
  const react = {
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== true) }; },
    Fragment: 'Fragment',
    useState(init) { const i = cur++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; },
    useRef(v) { const i = cur++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
    useEffect(fn, deps) { const i = cur++; const key = JSON.stringify(deps || []); if (slots[i] !== key) { pendingEffects.push({ i, fn, key }); } },
    useMemo(f) { return f(); },
  };
  let mod = null;
  vm.runInNewContext(SRC, {
    window: { __ModuleLoader__: { load(d) { mod = d.factory(() => react); } }, addEventListener() {}, removeEventListener() {}, confirm: () => true, location: { href: '' }, innerWidth: 1600, innerHeight: 900 },
    document: undefined,
    localStorage: { _d: new Map(), getItem(k) { return this._d.has(k) ? this._d.get(k) : null; }, setItem(k, v) { this._d.set(k, String(v)); }, removeItem(k) { this._d.delete(k); }, key: () => null, get length() { return 0; } },
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async () => ({ ok: true, json: async () => payload }),
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
  });
  const run = () => { cur = 0; pendingEffects.length = 0; const tree = mod.EngPluginCatalog({}); return tree; };
  const expand = (tree) => {
    // 只展开无状态展示组件，保留 EngCatalogEditableDetail / EngModelChainPanel 等有状态组件为占位；
    // 对它们的调用只做语法级 name 记录（真正渲染另有专测）。
    const walk = (n) => {
      if (n === null || n === undefined || Array.isArray(n)) return n;
      if (typeof n !== 'object') return n;
      if (typeof n.type === 'function') {
        const nm = n.type.name || '';
        if (nm === 'EngCatalogEditableDetail' || nm === 'EngModelChainPanel' || nm === 'EngMemGuardPanel' || nm === 'EngPersonaEditor') {
          n.__pending = nm;
        } else if (nm === 'EngCatalogEditableTag' || nm === 'EngCatalogIcon' || nm === 'EngCatalogGlyph') {
          cur = 0; // 无状态
          return walk(n.type(Object.assign({}, n.props, { children: n.children })));
        }
      }
      if (Array.isArray(n.children)) n.children = n.children.map(walk);
      return n;
    };
    return walk(tree);
  };
  let tree = expand(run());
  // 首次 loading：左栏已经有 2 个可更改项 + 降级说明，不是整页 loading 状态
  let flat = JSON.stringify(tree, (k, v) => typeof v === 'function' ? (v.name || 'fn') : v);
  assert.ok(flat.includes('可更改'), 'loading 时也可看见可更改项');
  assert.ok(flat.includes('eng-cat-list-note'), 'loading 应给出只读目录加载说明');
  assert.ok(!flat.includes("eng-cat-state eng-cat-state-loading"), '不再用整页 loading 盖掉可更改项');
  // 执行 fetch effect，等 promise 落定后重新渲染
  assert.ok(pendingEffects.length >= 1, '应有目录拉取 effect');
  for (const ef of pendingEffects) { slots[ef.i] = ef.key; ef.fn(); }
  await new Promise(r => setTimeout(r, 20));
  slots[0] = { stage: 'ready', data: payload, err: '', code: '' }; // 等价的 setState 结果
  tree = expand(run());
  // 收集左栏（eng-cat-list）里的 data-id 顺序
  const findList = (n, out = []) => { if (!n || typeof n !== 'object') return out; if (Array.isArray(n)) { n.forEach(x => findList(x, out)); return out; } if (String(n.props && n.props.className || '').includes('eng-cat-list ') || n.props && n.props.className === 'eng-cat-list') out.push(n); (n.children || []).forEach(c => findList(c, out)); return out; };
  const lists = findList(tree);
  assert.equal(lists.length, 1, '应恰好一个目录列表');
  const ids = []; const tags = []; const names = [];
  const scan = (n) => { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(scan); if (n.props && n.props['data-id'] !== undefined) ids.push(String(n.props['data-id'])); if (n.props && String(n.props.className || '').includes('eng-cat-edit-tag')) tags.push(n); if (n.props && n.props.className === 'eng-cat-name') names.push(n.children.join('')); (n.children || []).forEach(scan); };
  scan(lists[0]);
  // 分组顺序：运行时插件 → 引擎与工具链 → 工程技能；可更改两项必须紧跟在
  // 「引擎与工具链」分组标题之后（即该分组最上面），再是原有引擎条目。
  const engineAt = ids.indexOf('sw-bridge');
  assert.equal(ids[engineAt - 2], 'edit-process', '设计过程优化必须是引擎与工具链分组第一行');
  assert.equal(ids[engineAt - 1], 'edit-persona', '工程人设必须是引擎与工具链分组第二行');
  assert.ok(ids.indexOf('seven-stage') < engineAt - 2, '运行时插件分组仍排在引擎分组之前（分组标题不变）');
  assert.ok(ids.indexOf('skill-sw-design') > engineAt, '工程技能分组仍在引擎分组之后');
  // 两个可更改行都在「引擎与工具链」分组标题之后：检查分组标题的文本与它后面的第一行
  const grpIndex = []; const scanGrp = (n) => { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(scanGrp); if (n.props && String(n.props.className || '').split(/\s+/).includes('eng-cat-grp')) grpIndex.push(n); (n.children || []).forEach(scanGrp); }; scanGrp(lists[0]);
  assert.equal(grpIndex.length, 3, '应有三个分组标题');
  assert.ok(JSON.stringify(grpIndex[1]).includes('引擎与工具链'), '第二组标题必须是「引擎与工具链」');
  assert.equal(ids[engineAt - 2], 'edit-process');
  assert.equal(tags.length, 2, '左栏恰好两个蓝色「可更改」标');
  assert.ok(tags.every(t => t.children.join('') === '可更改'));
  // 两个蓝标紧跟名字：names 中应含 '设计过程优化'、'工程人设' 且对应 editable 行
  assert.ok(names.includes('设计过程优化') && names.includes('工程人设'));
  // 默认选中仍落在第一个显示行（工程设计分析），右栏不应误选为可更改项
  const detailOf = (t) => { const detail = []; const walkDetail = (n) => { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(walkDetail); if (n.__pending === 'EngCatalogEditableDetail') detail.push(n); (n.children || []).forEach(walkDetail); }; walkDetail(t); return detail; };
  assert.equal(detailOf(tree).length, 0, '默认右栏仍为只读目录详情');
  // 点左侧「设计过程优化」→ picked 置为该 id，右栏应渲染 EngCatalogEditableDetail
  slots[1] = 'edit-process';
  tree = expand(run());
  const detail = detailOf(tree);
  assert.equal(detail.length, 1, '选中设计过程优化后右栏应渲染 EngCatalogEditableDetail');
  assert.equal(detail[0].props.entry.id, 'edit-process');
  // 点「工程人设」→ 右栏换成工程人设编辑器
  slots[1] = 'edit-persona';
  tree = expand(run());
  const detailPersona = detailOf(tree);
  assert.equal(detailPersona.length, 1);
  assert.equal(detailPersona[0].props.entry.id, 'edit-persona');
  slots[1] = '';
  // 头部 KPI：共 6 项（4 目录 + 2 可更改），已安装 6，可更改 2；tab 数为全部 6 / 引擎 4
  const kpis = []; const tabs = [];
  const scan2 = (n) => { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(scan2); if (n.props && String(n.props.className || '').includes('eng-cat-kpi')) kpis.push(JSON.stringify(n.children.map(c => (c && c.children ? c.children.join('') : c)))); if (n.props && n.props['data-filter']) tabs.push(n); (n.children || []).forEach(scan2); }; scan2(tree);
  const kpiText = kpis.join('|');
  assert.ok(kpiText.includes('["共 ","6"," 项"]'), '总数应为 6（含两项可更改）：' + kpiText);
  assert.ok(kpiText.includes('["","已安装 ","6"]'), '已安装应含两项可更改：' + kpiText);
  assert.ok(kpiText.includes('["可更改 ","2"]'), '应显示可更改 2 项：' + kpiText);
  const tabNums = Object.fromEntries(tabs.map(t => [t.props['data-filter'], t.children[1].children.join('')]));
  assert.deepEqual(tabNums, { all: '6', plugin: '1', engine: '4', skill: '1' });
  // 搜索「人设」只剩工程人设；搜索「可更改」两项都出现
  // 槽位顺序（按组件里 hook 调用顺序）：st(0) / pickSt(1) / selSt→picked(2) / selSt→reloadSeq(3) 不对，
  // 这里按实测：useState 依次占用 st、picked、reloadSeq、filter、query、copiedKey，
  // 两个 selSt 共用同一个槽的返回数组；直接覆写当前 query 所在的 qSt 槽即可。
  const qIndex = slots.findIndex(v => v === ''); // 占位：下面明确用定位后的槽
  // 通过试设查询词定位：query 是第 5 个 useState（下标 4）。
  slots[3] = 'all';   // filter 复位
  slots[4] = '人设'; // query
  tree = expand(run());
  const lists2 = findList(tree); const ids2 = [];
  const scan3 = (n) => { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(scan3); if (n.props && n.props['data-id'] !== undefined) ids2.push(String(n.props['data-id'])); (n.children || []).forEach(scan3); };
  scan3(lists2[0]);
  assert.deepEqual(ids2, ['edit-persona'], '搜索「人设」应命中可更改项「工程人设」');
  slots[4] = '可更改';
  tree = expand(run());
  const lists3 = findList(tree); const ids3 = [];
  const scan4 = (n) => { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(scan4); if (n.props && n.props['data-id'] !== undefined) ids3.push(String(n.props['data-id'])); (n.children || []).forEach(scan4); };
  scan4(lists3[0]);
  assert.deepEqual(ids3, ['edit-process', 'edit-persona'], '搜索「可更改」命中两项可更改设置');
});