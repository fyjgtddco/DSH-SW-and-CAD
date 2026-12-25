/**
 * ui-wiring.test.mjs — UI 接线的一致性回归（静态扫描，不启宿主）
 *
 * 目的：把「用户这次要的三件事」变成可重复执行的断言，防止以后改 UI 时
 * 悄悄退回去：
 *   ① 零件表从右侧详情区搬到左列下半区；
 *   ② 左列下半区同时有零件表与压缩历史；
 *   ③ 压缩历史受设置页开关控制，且有可滚动容器。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_LIB = path.resolve(HERE, '..', '..', 'dsh-engineering-ui', 'lib');
const CLIENT = path.join(UI_LIB, 'client.js');
const SERVER = path.join(UI_LIB, 'index.js');

const client = fs.readFileSync(CLIENT, 'utf8');
const server = fs.readFileSync(SERVER, 'utf8');

test('左列下半区容器 eng-lower 只挂零件表（压缩历史已搬到右列）', () => {
  // ── 【布局 v12 更新】此断言原写于"左列下半区同时放零件表 + 压缩历史"那版。
  //   现行设计（client.js 注释原文）："压缩历史移到右边那个绿色的框 →
  //   已搬到右列详情区（.eng-dtabs）"，并明写
  //   「这里【只】放零件表；压缩历史在右列，绝不能再挂回来，
  //     否则同一个组件会出现两份（左窄+右宽），用户看到的还是"乱"」。
  //   所以"eng-lower 里必须有 EngCompactPanel"这条断言与现行设计直接矛盾，
  //   保留它只会逼着人把两份面板挂回去。改为断言正确的形态。
  const i = client.indexOf("className: 'eng-lower'");
  assert.ok(i > 0, '缺少 eng-lower 容器');
  const seg = client.slice(i, i + 400);
  assert.ok(seg.includes('EngPartsBoard'), 'eng-lower 里应挂零件表');
  assert.ok(!seg.includes('EngCompactPanel'),
    'eng-lower 里不该再挂压缩历史（v12 已搬到右列，挂回来会出现两份）');
  // 2026-12-22：压缩历史已随受约束压缩器一并删除，右列只保留实时流程正文
  assert.ok(!/function\s+EngCompactPage\b/.test(client) && !/exports\.EngCompact(Page|Panel)\b/.test(client), '压缩历史面板已删除');
});

test('零件表已从右侧详情区移除（不再出现在 eng-detail 内）', () => {
  // 详情区以 eng-detail 开始、以 eng-log 结束
  const a = client.indexOf("h('div', { className: 'eng-detail' }");
  assert.ok(a > 0, '找不到 eng-detail');
  const b = client.indexOf("className: 'eng-log'", a);
  assert.ok(b > a, '找不到 eng-log');
  const detail = client.slice(a, b);
  assert.ok(!detail.includes('EngPartsBoard'), '零件表不该再渲染在详情区');
});

test('子代理列表改为可滚动且不挤走下半区', () => {
  // v12：子代理列表与零件表各自 flex:1 1 50%（各占左列一半）
  assert.ok(/\.eng-tree-list\{[^}]*flex:1 1 50%/.test(client), '列表应吃掉应得的高度');
  assert.ok(/\.eng-tree-list\{[^}]*overflow-y:auto/.test(client), '列表应可滚动');
});

test('preset 只引用官方 compaction-basic；本包与受约束压缩器都不再被引用', () => {
  // 2026-12-22：用户要求删除「受约束记忆压缩」；官方 compaction-basic 接回工程 preset，
  //   上一代本包源码保留作历史对照但同样不被引用（同一上下文只能有一个 ctx.compaction）。
  const p = path.resolve(HERE, '..', '..', 'dsh-engineering-ui', 'preset-engineering.patch.yml');
  const y = fs.readFileSync(p, 'utf8');
  assert.ok(!y.includes("name: 'dsh-engineering-compaction'"), '本包不再被 preset 引用');
  assert.ok(!y.includes("name: 'dsh-engineering-memory-guarded'"), '受约束压缩器已删除');
  assert.equal((y.match(/name: '@deepseek-ai\/dsh-compaction-basic'/g) || []).length, 1, '只挂一个官方压缩器');
  // 只出现在 preset，不得【插入】到宿主层组合里。
  const host = fs.readFileSync(path.resolve(HERE, '..', 'cordis.patch.yml'), 'utf8');
  const effective = host.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n').trim();
  assert.equal(effective, '- insert: []',
    '本包的 cordis.patch.yml 必须保持空插入，否则会和 preset 实例重复注册 ctx.compaction');
});
