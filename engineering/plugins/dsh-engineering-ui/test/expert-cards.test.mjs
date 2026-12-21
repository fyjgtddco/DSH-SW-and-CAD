/** expert-cards.test.mjs — 专家卡子目录（工程设计分析下）回归 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync, existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createExpertCardsHandler } from '../lib/run-log/expert-cards-route.mjs';

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-expert-cards-'));
  const idx = path.join(root, 'idx');
  const src = path.join(root, 'src');
  const store = path.join(root, 'store');
  mkdirSync(idx, { recursive: true });
  mkdirSync(path.join(src, 'v1'), { recursive: true });
  writeFileSync(path.join(src, 'v1', 'cards.md'), [
    '# 卷一样例', '', '## C-01 第一张卡', '', '| 字段 | 内容 |', '|---|---|', '| 触发 | 齿轮 变位 齿轮副 计算 |', '', '## C-02 第二张卡', '', '第二张正文 alpha', '',
  ].join('\n'));
  writeFileSync(path.join(src, 'v1', 'index.jsonl'), '{"id":"C-01"}\n{"id":"C-02"}\n');
  const cards = [
    { id: 'C-01', vol: 1, title: '第一张卡：齿轮', layer: '按需设计', domain: '齿轮传动', kind: '计算与分析', force: '计算或查表', use: '检索候选，使用前查原卡', topic: '圆柱齿轮', trigger: '齿轮 变位', exclude: '内啮合', keywords: ['齿轮', '变位', '齿轮副'], locations: ['v1/cards.md#L3', 'v1/index.jsonl#L1'] },
    { id: 'C-02', vol: 1, title: '第二张卡', layer: '基础原则', domain: '轴系', kind: '基础规范', force: '推荐方法', use: '仅参考', topic: '轴系', trigger: '轴', exclude: '', keywords: ['轴'], locations: ['v1/cards.md#L9'] },
    { id: 'C-03', vol: 2, title: '缺失源文件', layer: '按需设计', domain: '其他', kind: '案例参考', force: '推荐方法', use: '检索候选，使用前查原卡', topic: '其他', trigger: '', exclude: '', keywords: [], locations: ['gone.md#L1'] },
    { id: 'C-04', vol: 2, title: '路径逃逸', layer: '按需设计', domain: '其他', kind: '案例参考', force: '推荐方法', use: '检索候选，使用前查原卡', topic: '其他', trigger: '', exclude: '', keywords: [], locations: ['../secret.txt#L1'] },
  ];
  writeFileSync(path.join(idx, '全卡.jsonl'), cards.map((c) => JSON.stringify(c)).join('\n') + '\n');
  writeFileSync(path.join(idx, '关系.jsonl'), [
    { owner: 'C-01', target: 'C-02', type: '前置字段', field: 'prereq', evidence: '见第二张' },
    { owner: 'C-02', target: 'C-01', type: '下游候选', field: 'next', evidence: '交给齿轮' },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const t1 = new Date('2026-12-01T04:05:06Z');
  const t2 = new Date('2026-12-05T08:09:10Z');
  utimesSync(path.join(src, 'v1', 'cards.md'), t1, t1);
  utimesSync(path.join(src, 'v1', 'index.jsonl'), t2, t2);
  return { root, idx, src, store, t1, t2 };
}

const sendOf = () => {
  const out = {};
  const send = (res, status, body) => { h.out.status = status; h.out.body = body; };
  return { out, send };
};

/** 调一次 handler；GET 传 url，POST 传 body 对象（或原始字符串）。 */
async function call(h, method, urlOrBody) {
  // h 由 withRecorder 返回 { handler, out }
  const out = h.out;
  const res = { setHeader() {} };
  if (method === 'GET') { await h.handler({ method: 'GET', url: urlOrBody }, res); return out; }
  let dataFn, endFn;
  const req = { method, on(ev, fn) { if (ev === 'data') dataFn = fn; else if (ev === 'end') endFn = fn; } };
  const p = h.handler(req, res);
  dataFn(Buffer.from(typeof urlOrBody === 'string' ? urlOrBody : JSON.stringify(urlOrBody)));
  endFn();
  await p;
  return out;
}

function withRecorder(opts) {
  const out = {};
  const send = (res, status, body) => { out.status = status; out.body = body; };
  const handler = createExpertCardsHandler({ ...opts, send });
  return { out, handler };
}

test('list：分页 / 卷别 / 层级 / 领域 / 性质 / 约束筛选，不返回全文与关系', async () => {
  const f = fixture();
  try {
    const h = withRecorder({ indexDir: () => f.idx, sourceRoot: () => f.src, storeDir: () => f.store });
    await call(h, 'GET', '/?action=list&limit=2&offset=0');
    assert.equal(h.out.status, 200);
    assert.equal(h.out.body.ok, true);
    assert.equal(h.out.body.total, 4);
    assert.equal(h.out.body.items.length, 2);
    assert.deepEqual(h.out.body.facets.vols.map((v) => [String(v.value), v.count]), [['1', 2], ['2', 2]]);
    assert.deepEqual(h.out.body.facets.layers.map((v) => v.value).sort(), ['按需设计', '基础原则'].sort());
    assert.equal(h.out.body.meta.catalogSource, 'jsonl', '无 xlsx 时如实标注回退 jsonl');
    // 修改时间取原文正文 cards.md 的 mtime（不是 index.jsonl）
    assert.equal(Math.round(h.out.body.items[0].mtime), Math.round(f.t1.getTime()));
    assert.equal(h.out.body.items[0].text, undefined, '列表不下发全文');
    assert.equal(h.out.body.items[0].relations, undefined, '列表不下发关系');
    await call(h, 'GET', '/?action=list&layer=' + encodeURIComponent('基础原则'));
    assert.deepEqual(h.out.body.items.map((x) => x.id), ['C-02']);
    await call(h, 'GET', '/?action=list&vol=2');
    assert.deepEqual(h.out.body.items.map((x) => x.id), ['C-03', 'C-04']);
    await call(h, 'GET', '/?action=list&kind=' + encodeURIComponent('案例参考') + '&domain=' + encodeURIComponent('其他'));
    assert.deepEqual(h.out.body.items.map((x) => x.id), ['C-03', 'C-04']);
    await call(h, 'GET', '/?action=list&force=' + encodeURIComponent('计算或查表'));
    assert.deepEqual(h.out.body.items.map((x) => x.id), ['C-01']);
    await call(h, 'GET', '/?action=list&limit=999');
    assert.equal(h.out.body.items.length, 4, 'limit 上限被钳制');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('list：关键词召回（卡号精确100 / 关键词4 / 标题2）排序，全文命中兜底', async () => {
  const f = fixture();
  try {
    const h = withRecorder({ indexDir: () => f.idx, sourceRoot: () => f.src, storeDir: () => f.store });
    await call(h, 'GET', '/?action=list&q=' + encodeURIComponent('C-02'));
    assert.equal(h.out.body.items[0].id, 'C-02');
    assert.equal(h.out.body.items[0].recall.score, 100);
    await call(h, 'GET', '/?action=list&q=' + encodeURIComponent('变位 齿轮'));
    assert.equal(h.out.body.items[0].id, 'C-01');
    assert.equal(h.out.body.items[0].recall.score, 8, '关键词 变位 + 标题 齿轮');
    assert.equal(h.out.body.meta.recallCount, 1);
    // 仅正文/触发词命中（不在关键词也不在标题）→ 全文兜底仍能搜到，但无 recall 分数
    await call(h, 'GET', '/?action=list&q=' + encodeURIComponent('内啮合'));
    assert.deepEqual(h.out.body.items.map((x) => x.id), ['C-01']);
    assert.equal(h.out.body.items[0].recall, null);
    // sort=index 保持索引顺序
    await call(h, 'GET', '/?action=list&q=' + encodeURIComponent('齿轮') + '&sort=index');
    assert.equal(h.out.body.meta.sort, 'index');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('source：直接返回原文摘录，到下一张卡标题为止；索引副本可显式指定', async () => {
  const f = fixture();
  try {
    const h = withRecorder({ indexDir: f.idx, sourceRoot: f.src, storeDir: f.store });
    await call(h, 'GET', '/?action=source&id=C-01');
    assert.equal(h.out.body.ok, true);
    assert.equal(h.out.body.format, 'markdown');
    assert.equal(h.out.body.source.fileName, 'cards.md');
    assert.equal(h.out.body.startLine, 3);
    assert.equal(h.out.body.endLine, 7);
    assert.ok(h.out.body.text.includes('齿轮 变位'));
    assert.ok(!h.out.body.text.includes('第二张正文'), '不能读到下一张卡的正文');
    assert.equal(Math.round(h.out.body.source.mtimeMs), Math.round(f.t1.getTime()));
    assert.equal(h.out.body.draft, null);
    await call(h, 'GET', '/?action=source&id=C-01&loc=1');
    assert.equal(h.out.body.format, 'json');
    assert.ok(h.out.body.text.includes('"id": "C-01"'));
    // 旧 view=source 参数兼容
    await call(h, 'GET', '/?view=source&id=C-01');
    assert.equal(h.out.body.format, 'markdown');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('source：源文件缺失 / 路径逃逸 / 未知卡号 / 非法卡号都如实失败', async () => {
  const f = fixture();
  try {
    const h = withRecorder({ indexDir: () => f.idx, sourceRoot: () => f.src, storeDir: () => f.store });
    for (const [url, code] of [
      ['/?action=source&id=C-03', 'SOURCE_FILE_UNAVAILABLE'],
      ['/?action=source&id=C-04', 'SOURCE_PATH_DENIED'],
      ['/?action=source&id=NOPE', 'CARD_NOT_FOUND'],
      ['/?action=source&id=' + encodeURIComponent('../../x'), 'INVALID_CARD_ID'],
    ]) {
      await call(h, 'GET', url);
      assert.equal(h.out.status, 200);
      assert.equal(h.out.body.ok, false, url);
      assert.equal(h.out.body.code, code, url);
    }
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('草稿：保存文字与标题、版本冲突保护、归档/恢复/还原原文，且原始索引与原文一个字节都不动', async () => {
  const f = fixture();
  try {
    const h = withRecorder({ indexDir: () => f.idx, sourceRoot: () => f.src, storeDir: () => f.store });
    const idxFile = path.join(f.idx, '全卡.jsonl');
    const srcFile = path.join(f.src, 'v1', 'cards.md');
    const idxBefore = readFileSync(idxFile, 'utf8');
    const srcBefore = readFileSync(srcFile, 'utf8');
    const srcMtimeBefore = statSync(srcFile).mtimeMs;

    await call(h, 'GET', '/?action=source&id=C-01');
    const original = h.out.body.text;

    // 保存：带 baseUpdatedAt=null（当前无草稿）
    let r = await call(h, 'POST', { action: 'save', id: 'C-01', text: original + '\n\n（我的批注）', title: '我改过的标题', baseUpdatedAt: null });
    assert.equal(h.out.status, 200);
    assert.equal(h.out.body.ok, true);
    assert.ok(h.out.body.updatedAt);
    const updatedAt = h.out.body.updatedAt;

    // 过期版本（再传 baseUpdatedAt=null）必须冲突，不能覆盖
    await call(h, 'POST', { action: 'save', id: 'C-01', text: '偷偷覆盖', baseUpdatedAt: null });
    assert.equal(h.out.body.ok, false);
    assert.equal(h.out.body.code, 'VERSION_CONFLICT');

    // 读回：草稿文字与标题
    await call(h, 'GET', '/?action=source&id=C-01');
    assert.equal(h.out.body.format, 'draft');
    assert.ok(h.out.body.text.includes('（我的批注）'));
    assert.equal(h.out.body.title, '我改过的标题');
    assert.equal(h.out.body.draft.hasText, true);
    assert.equal(h.out.body.draft.updatedAt, updatedAt);
    assert.equal(h.out.body.source.line, 3, '草稿保留原始位置线索');

    // 列表：已改标记与草稿标题；原文 mtime 不被改写
    await call(h, 'GET', '/?action=list&limit=5');
    const row = h.out.body.items.find((x) => x.id === 'C-01');
    assert.equal(row.edited, true);
    assert.equal(row.title, '我改过的标题');
    assert.equal(row.updatedAt, updatedAt);
    assert.equal(Math.round(row.mtime), Math.round(f.t1.getTime()));

    // 正确版本可再次保存
    await call(h, 'POST', { action: 'save', id: 'C-01', text: original + '\n\n（第二版）', baseUpdatedAt: updatedAt });
    assert.equal(h.out.body.ok, true);

    // 归档：默认列表消失，已归档里可见且仍带已改文字；归档不丢草稿
    await call(h, 'POST', { action: 'archive', id: 'C-01' });
    assert.equal(h.out.body.ok, true);
    assert.ok(h.out.body.archivedAt);
    await call(h, 'GET', '/?action=list&limit=10');
    assert.equal(h.out.body.total, 3);
    assert.equal(h.out.body.meta.archived, 1);
    await call(h, 'GET', '/?action=list&status=archived');
    assert.deepEqual(h.out.body.items.map((x) => x.id), ['C-01']);
    assert.equal(h.out.body.items[0].archived, true);
    assert.equal(h.out.body.items[0].edited, true);
    await call(h, 'GET', '/?action=source&id=C-01');
    assert.ok(h.out.body.text.includes('（第二版）'), '归档后草稿文字仍在');

    // 恢复：回到在库列表，修改仍在
    await call(h, 'POST', { action: 'restore', id: 'C-01' });
    assert.equal(h.out.body.ok, true);
    assert.equal(h.out.body.archivedAt, null);
    await call(h, 'GET', '/?action=list&status=archived');
    assert.equal(h.out.body.total, 0);
    await call(h, 'GET', '/?action=source&id=C-01');
    assert.equal(h.out.body.draft.archivedAt, null);
    assert.ok(h.out.body.text.includes('（第二版）'));

    // 还原原文：删除草稿，回到索引原文
    await call(h, 'POST', { action: 'reset', id: 'C-01' });
    assert.equal(h.out.body.ok, true);
    assert.equal(h.out.body.draft, null);
    await call(h, 'GET', '/?action=source&id=C-01');
    assert.equal(h.out.body.format, 'markdown');
    assert.equal(h.out.body.text, original);
    assert.equal(h.out.body.title, '第一张卡：齿轮');
    assert.equal(h.out.body.draft, null);

    // 没有修改的卡也能归档/恢复：不复制原文正文进草稿
    await call(h, 'POST', { action: 'archive', id: 'C-02' });
    assert.equal(h.out.body.ok, true);
    const draftFile = path.join(f.store, 'cards', 'C-02.json');
    assert.ok(existsSync(draftFile));
    const saved = JSON.parse(readFileSync(draftFile, 'utf8'));
    assert.equal(saved.text, undefined, '仅归档不应复制原文正文');
    assert.ok(saved.archivedAt);
    await call(h, 'GET', '/?action=source&id=C-02');
    assert.equal(h.out.body.format, 'markdown', '仅归档的卡仍展示索引原文');
    await call(h, 'POST', { action: 'restore', id: 'C-02' });
    assert.equal(h.out.body.ok, true);
    assert.equal(existsSync(draftFile), false, '恢复后清理仅归档草稿');

    // 原始数据未被改动
    assert.equal(readFileSync(idxFile, 'utf8'), idxBefore);
    assert.equal(readFileSync(srcFile, 'utf8'), srcBefore);
    assert.equal(statSync(srcFile).mtimeMs, srcMtimeBefore);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('草稿：非法输入如实拒绝（坏 JSON / 非法卡号 / 未知卡 / 非字符串 / 超长 / 未知操作）', async () => {
  const f = fixture();
  try {
    const h = withRecorder({ indexDir: () => f.idx, sourceRoot: () => f.src, storeDir: () => f.store });
    let r = await call(h, 'POST', '{not json');
    assert.equal(h.out.status, 400);
    assert.equal(h.out.body.code, 'BAD_REQUEST');
    await call(h, 'POST', { action: 'save', id: '../../x', text: 'a' });
    assert.equal(h.out.body.code, 'INVALID_CARD_ID');
    await call(h, 'POST', { action: 'save', id: 'NOPE', text: 'a' });
    assert.equal(h.out.body.code, 'CARD_NOT_FOUND');
    await call(h, 'POST', { action: 'save', id: 'C-01', text: 123 });
    assert.equal(h.out.body.code, 'TEXT_REQUIRED');
    await call(h, 'POST', { action: 'save', id: 'C-01', text: 'x'.repeat(200001) });
    assert.equal(h.out.body.code, 'TEXT_TOO_LONG');
    await call(h, 'POST', { action: 'zap', id: 'C-01' });
    assert.equal(h.out.body.code, 'UNKNOWN_ACTION');
    await call(h, 'POST', { action: 'reset', id: 'C-01' });
    assert.equal(h.out.body.ok, true, '没有草稿时 reset 幂等');
    assert.equal(existsSync(f.store) && existsSync(path.join(f.store, 'cards')), false, '被拒绝的操作不创建草稿目录');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('降级：非 GET/POST → 405；索引缺失 → 未下载空白态（不伪造卡片）；旧 view=card 仍兼容', async () => {
  const f = fixture();
  try {
    const bad = withRecorder({ indexDir: () => path.join(f.root, 'missing'), sourceRoot: () => f.src, storeDir: () => f.store });
    await bad.handler({ method: 'PUT', url: '/' }, { setHeader() {} });
    assert.equal(bad.out.status, 405);
    assert.equal(bad.out.body.ok, false);
    // 【2026-12-19】专家卡只认弹窗下载的卡包；索引目录不存在 = 未下载 → 列表返回空白态（installed:false、0 张），
    //   单卡/写入操作如实返回 EXPERT_CARDS_NOT_INSTALLED，不伪造卡片、不去别处找数据。
    await bad.handler({ method: 'GET', url: '/?action=list' }, { setHeader() {} });
    assert.equal(bad.out.status, 200);
    assert.equal(bad.out.body.ok, true);
    assert.equal(bad.out.body.installed, false);
    assert.equal(bad.out.body.total, 0);
    assert.deepEqual(bad.out.body.items, []);
    await bad.handler({ method: 'GET', url: '/?action=source&id=C-01' }, { setHeader() {} });
    assert.equal(bad.out.body.ok, false);
    assert.equal(bad.out.body.installed, false);
    assert.equal(bad.out.body.code, 'EXPERT_CARDS_NOT_INSTALLED');
    await call(bad, 'POST', { action: 'archive', id: 'C-01' });
    assert.equal(bad.out.body.ok, false);
    assert.equal(bad.out.body.code, 'EXPERT_CARDS_NOT_INSTALLED');

    const h = withRecorder({ indexDir: () => f.idx, sourceRoot: () => f.src, storeDir: () => f.store });
    await call(h, 'GET', '/?view=card&id=C-01');
    assert.equal(h.out.body.ok, true);
    assert.equal(h.out.body.relations.out.length, 1);
    assert.equal(h.out.body.relations.in.length, 1);
    assert.equal(h.out.body.relations.out[0].title, '第二张卡');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('真实索引与总表（若本机存在）：7781 张、分类来自 xlsx、召回口径与工作流一致、不写原始数据', async () => {
  const os = await import('node:os');
  // 【2026-12-19】唯一数据源：弹窗下载到插件目录的专家卡包 dsh-sw-and-cad-card/数据与核对。
  //   源码树未下载（或仅安装副本已下载）时，尝试定位已安装副本里的卡包；都没有则跳过。
  const { fileURLToPath } = await import('node:url');
  const candidates = [
    fileURLToPath(new URL('../dsh-sw-and-cad-card/数据与核对', import.meta.url)),
    fileURLToPath(new URL('../node_modules/dsh-sw-and-cad-card/数据与核对', import.meta.url)),
    path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-sw-and-cad', 'engineering', 'plugins', 'dsh-engineering-ui', 'dsh-sw-and-cad-card', '数据与核对'),
  ].filter(Boolean);
  const realIdx = candidates.find((d) => existsSync(path.join(d, '全卡.jsonl')));
  if (!realIdx) return;
  const store = mkdtempSync(path.join(tmpdir(), 'dsh-expert-real-'));
  try {
    const h = withRecorder({ indexDir: realIdx, sourceRoot: path.join(realIdx, '..', '逐卡'), storeDir: store });
    const t0 = Date.now();
    await call(h, 'GET', '/?action=list&limit=30');
    assert.equal(h.out.body.ok, true);
    assert.equal(h.out.body.items.length, 30);
    const realCount = readFileSync(path.join(realIdx, '全卡.jsonl'), 'utf8').trim().split(/\r?\n/).length;
    assert.equal(h.out.body.total, realCount);
    assert.equal(realCount, 7781);
    assert.ok(Date.now() - t0 < 8000, '首次列表请求应快速返回');
    assert.equal(h.out.body.meta.catalogSource, 'xlsx', '分类应来自七卷分类总表 xlsx');
    assert.deepEqual(h.out.body.facets.vols.map((v) => [String(v.value), v.count]), [['1', 1720], ['2', 941], ['3', 815], ['4', 1506], ['5', 1556], ['6', 421], ['7', 822]]);
    assert.deepEqual(h.out.body.facets.layers.map((v) => [v.value, v.count]).sort(), [['按需设计', 5560], ['基础原则', 2221]].sort());
    assert.equal(h.out.body.facets.kinds.length, 12);
    assert.equal(h.out.body.facets.domains.length, 54);
    assert.equal(h.out.body.facets.forces.length, 5);
    // 重新分类版 19097 条关系，旧版 19095 条。
    assert.ok([19095, 19097].includes(h.out.body.meta.relations), '关系条数应为已知版本之一: ' + h.out.body.meta.relations);

    // 工作流 recall() 口径：与 dsh-engineering-seven-stage/lib/card-library/catalog.js 同分同样例
    await call(h, 'GET', '/?action=list&limit=3&q=' + encodeURIComponent('齿轮怎么放'));
    assert.equal(h.out.body.items[0].id, 'V3-L01-003');
    assert.equal(h.out.body.items[0].recall.score, 4);
    await call(h, 'GET', '/?action=list&limit=5&q=' + encodeURIComponent('外啮合'));
    assert.ok(h.out.body.items.some((x) => x.id === 'V2-H01-004' && x.recall && x.recall.score === 4));
    await call(h, 'GET', '/?action=list&limit=2&q=' + encodeURIComponent('V2-H01-004'));
    assert.equal(h.out.body.items[0].id, 'V2-H01-004');
    assert.equal(h.out.body.items[0].recall.score, 100);
    await call(h, 'GET', '/?action=list&limit=1&q=' + encodeURIComponent('硬度换算'));
    assert.equal(h.out.body.items[0].id, 'A01-C11');
    assert.equal(h.out.body.items[0].recall.reason, '仅参考，不能验收');
    // 分类筛选：按需设计 + 2卷 + 计算与分析
    await call(h, 'GET', '/?action=list&limit=3&vol=2&layer=' + encodeURIComponent('按需设计') + '&kind=' + encodeURIComponent('计算与分析'));
    assert.ok(h.out.body.total > 0 && h.out.body.total < 941);

    // 原文摘录
    await call(h, 'GET', '/?action=source&id=V2-H01-004');
    if (h.out.body.ok) {
      assert.ok(h.out.body.text.includes('V2-H01-004'));
      assert.ok(h.out.body.source.fileName.length > 0);
      assert.equal(typeof h.out.body.source.mtimeMs, 'number');
    } else {
      assert.ok(['SOURCE_FILE_UNAVAILABLE', 'SOURCE_PATH_DENIED'].includes(h.out.body.code), '原文不可读时必须给出真实原因');
    }
    // 路由源码静态约束：不向原始索引/原文路径写入（写入只发生在 store 草稿路径）
    const srcCode = readFileSync(new URL('../lib/run-log/expert-cards-route.mjs', import.meta.url), 'utf8');
    assert.ok(!/writeDraft\([^)]*idx|writeFileSync\((cardsFile|relFile|wbFile|abs)/.test(srcCode), '不得写原始索引或原文');
    assert.ok(srcCode.includes('writeDraft(store'), '草稿只写 store 目录');
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('企业可改清单与批量替换，使用临时工作副本', async t => {
  const store=mkdtempSync(path.join(tmpdir(),'dsh-company-batch-'));
  try {
    const h=withRecorder({storeDir:store});
    const get=async q=>(await call(h,'GET','/?action=list&layer=enterprise&'+q)).body;
    const post=async (items,apply=false,confirmed=apply)=>(await call(h,'POST',{
      action:apply?'enterprise-batch':'enterprise-preview',items,confirmed
    })).body;
    const list=await get('limit=1');
    // 【2026-12-19】专家卡只读弹窗下载的卡包：本机未下载（或数据不完整）时跳过企业卡用例。
    if(list.installed===false||list.code==='EXPERT_CARDS_MISSING'||list.meta?.standardError?.includes('ENOENT')||list.meta?.standardError?.includes('尚未下载')||list.meta?.standardError?.includes('数据不可用'))return t.skip('缺少弹窗下载的专家卡包');
    assert.equal(list.total,2595);
    assert.equal(list.items.length,1);
    assert.ok(list.items[0].standard.candidate);
    const template=await get('scope='+encodeURIComponent('可对标替换')+'&template=1&limit=1');
    assert.equal(template.cards.length,393);
    assert.ok(template.cards.every(c=>c.decision==='可对标替换'&&c.field&&c.retain));
    const id='A01-C02', card={id,title:'单位显示',text:'标注使用 mm',change:'尺寸用 mm',issuer:'本企业',
      field:(await get('q='+id)).items.find(c=>c.id===id).standard.candidate,
      doc:'FIXTURE-A',version:'R1',scope:'图纸',clause:'1',until:'2099-12-31',evidence:'FIXTURE-01'};
    const item={card,baseRevision:null};
    assert.ok((await post([item,item],true)).results.every(r=>!r.ok));
    assert.equal((await post([item],true,false)).ok,false);
    assert.equal((await post([item])).results[0].ok,true);
    assert.equal((await post([{card:{...card,until:'2000-01-01'}}])).results[0].ok,false);
    assert.ok(!existsSync(path.join(store,'enterprise',id+'.json')));
    const result=await post([item,{card:{...card,id:'V2-H01-004'},baseRevision:null}],true);
    assert.deepEqual(result.results.map(r=>r.ok),[true,false]);
    assert.match((await post([item],true)).results[0].error,/版本/);
    const preview=(await post([item])).results[0];
    assert.equal(preview.unchanged,true);
    assert.equal((await call(h,'POST',{action:'archive',id})).body.code,'ENTERPRISE_CARD_ACTIVE');
    assert.ok((await call(h,'POST',{action:'enterprise-reset',id,baseRevision:preview.baseRevision})).body.ok);
    const reset=(await post([item])).results[0];
    assert.ok((await call(h,'POST',{action:'archive',id})).body.ok);
    assert.equal((await get('')).total,2594);
    assert.match((await post([{card,baseRevision:reset.baseRevision}],true)).results[0].error,/归档/);
  } finally { rmSync(store,{recursive:true,force:true}); }
});
