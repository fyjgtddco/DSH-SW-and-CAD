/**
 * compaction-wiring.test.mjs — 压缩历史「真的接上了」的回归
 *
 * 2026-11-08 用户要求：「压缩历史去对接 dsh-engineering-compaction，
 *   记得是在工程模式里面触发的」。
 *
 * 三件事一起钉死，缺一个面板就永远是空的：
 *   ① preset 的 compaction 子项必须引用本插件（不是 compaction-basic）；
 *   ② 引擎必须落"已加载"标记，UI 才能区分"引擎没起来"和"还没到阈值"；
 *   ③ 宿主 /compaction-history 必须把该标记透出来，且账本目录与引擎一致。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ── 【布局兼容】测试既要在仓库（engineering/plugins/...）跑，也会在
//    profile 的 node_modules 副本里跑（那里没有仓库根）。找不到仓库根时
//    不是功能坏了，而是"本副本没有对照源" —— 明确 skip，而不是报失败
//    （实测：装在 profile 下时 REPO 会算成 ~/.dsh/profiles，读文件直接 ENOENT）。
function findRepo(start) {
  let cur = start;
  for (let i = 0; i < 8; i += 1) {
    const p = path.join(cur, 'engineering', 'plugins', 'dsh-engineering-ui', 'preset-engineering.patch.yml');
    if (fs.existsSync(p)) return { repo: cur, preset: p };
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}
const FOUND = findRepo(path.resolve(HERE, '..', '..', '..', '..'));
const REPO = FOUND ? FOUND.repo : path.resolve(HERE, '..', '..', '..', '..');
const ENGINE_SRC = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');
const HISTORY_SRC = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'history.js'), 'utf8');
const PRESET = FOUND ? fs.readFileSync(FOUND.preset, 'utf8') : '';
const HOST = FOUND && fs.existsSync(path.join(REPO, 'engineering', 'plugins', 'dsh-engineering-ui', 'lib', 'index.js'))
  ? fs.readFileSync(path.join(REPO, 'engineering', 'plugins', 'dsh-engineering-ui', 'lib', 'index.js'), 'utf8') : '';
const CLIENT = FOUND && fs.existsSync(path.join(REPO, 'engineering', 'plugins', 'dsh-engineering-ui', 'lib', 'client.js'))
  ? fs.readFileSync(path.join(REPO, 'engineering', 'plugins', 'dsh-engineering-ui', 'lib', 'client.js'), 'utf8') : '';
const MISSING_REPO = !FOUND;
function repoTest(name, fn) {
  test(name, { skip: MISSING_REPO ? '本副本没有仓库对照源（装在 profile node_modules 下）' : false }, fn);
}

repoTest('① preset 的 compaction 组只引用官方 compaction-basic（2026-12-22 受约束压缩器已删除）', () => {
  // 2026-12-22：用户要求删除「受约束记忆压缩」；官方 compaction-basic 接回工程 preset，
  //   上一代 dsh-engineering-compaction 源码仍保留作历史对照但同样不被引用。
  assert.ok(!PRESET.includes("name: 'dsh-engineering-compaction'"), '本包不再被 preset 引用');
  assert.ok(!PRESET.includes("name: 'dsh-engineering-memory-guarded'"), '受约束压缩器已删除');
  assert.ok(PRESET.includes("name: '@deepseek-ai/dsh-compaction-basic'"), 'compaction 组应引用官方 compaction-basic');
  assert.equal((PRESET.match(/name: '@deepseek-ai\/dsh-compaction-basic'/g) || []).length, 1, '同一 compaction 组只能挂一个压缩服务');
});

test('② 引擎构造时落"已加载"标记，且失败不影响构造', () => {
  assert.ok(ENGINE_SRC.includes('function markEngineLoaded('), '必须有标记函数');
  assert.ok(ENGINE_SRC.includes('markEngineLoaded(PARSENT_MODE)'), '构造时必须调用');
  const i = ENGINE_SRC.indexOf('markEngineLoaded(PARSENT_MODE)');
  const around = ENGINE_SRC.slice(Math.max(0, i - 400), i + 120);
  assert.ok(around.includes('try'), '标记写入必须 try/catch（诊断信息不能拖垮预设）');
});

test('② 标记文件与账本落在同一个状态目录', () => {
  assert.ok(ENGINE_SRC.includes('compaction_engine.json'), '标记文件名固定');
  assert.ok(ENGINE_SRC.includes('resolveStateDir()'), '必须用 history.js 的同一解析');
  assert.ok(HISTORY_SRC.includes("process.env.DSH_STATE_DIR"), '状态目录优先级与 Python _store 一致');
});
