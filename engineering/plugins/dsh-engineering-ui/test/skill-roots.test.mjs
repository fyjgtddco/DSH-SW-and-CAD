/**
 * skill-roots.test.mjs — 工程预设必须显式挂上包内 engineering/skills。
 *
 * 故障现场（2026-12-19 清理重装之后）：
 *   · 桌面端从 npm 安装了 dsh-sw-and-cad@0.4.6（包内带 engineering/skills）；
 *   · ~/.dsh/skills 被清理为空（0 个条目）；
 *   · 工程预设的 skill-filesystem 行没有 customSkillDirs，只扫默认根目录
 *     （项目 .dsh/skills、~/.dsh/skills、~/.agents/skills），找不到包内技能；
 *   · 结果会话技能目录里只剩 DSH 全局技能，mode-selection / sw-design 等
 *     8 个工程技能全部消失。
 *
 * 修复：与官方 standard preset 一样，在预设的 skill-filesystem 行上用
 * customSkillDirs + !!js 从 baseUrl 解析已安装的 dsh-sw-and-cad 包，指向
 * <包根>/engineering/skills。
 *
 * ⚠️ 第一次修复踩过的坑（2026-12-20，导致工程预设整行校验失败、工程模式消失）：
 *   表达式写成了返回 [path]；但它在 YAML 里已经是 customSkillDirs 列表中的一项，
 *   求值后变成 [[path]] 嵌套数组，而宿主 schema 是 z.array(z.string()) →
 *   ValidationError "$.customSkillDirs[0] expected string but got ..." →
 *   skill-filesystem 无法激活 → 整个工程预设挂载失败。
 *   所以每项必须求值为【单个字符串】，且降级分支不能返回空串（resolve('') 会变成 cwd）。
 *
 * 本测试守住：
 *   ① 预设里 skill-filesystem 行带 customSkillDirs 且是 !!js 表达式；
 *   ② 表达式求值是单个字符串（不是数组/嵌套数组），符合 string[] 契约；
 *   ③ 无法解析包时降级为一个不存在的占位目录（不抛错、不指向 cwd）；
 *   ④ 在能解析到已安装包时返回 <包根>/engineering/skills（装了包才跑，未装跳过）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const yaml = require('../../../../third-party-patched/dshmarket/node_modules/js-yaml');
const expression = new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: (value) => ({ __jsExpr: value }) });
const schema = yaml.DEFAULT_SCHEMA.extend([expression]);
const presetUrl = new URL('../preset-engineering.patch.yml', import.meta.url);

function skillFilesystemRow() {
  const parsed = yaml.load(fs.readFileSync(presetUrl, 'utf8'), { schema });
  const preset = parsed[0].insert.find((x) => x.id === 'preset-engineering');
  assert.ok(preset, '必须声明 preset-engineering');
  const row = preset.config.plugins.find((x) => x.id === 'skill-filesystem');
  assert.ok(row, '必须声明 skill-filesystem 行');
  return row;
}

/** 按 DSH loader 的方式（new Function + with(ctx)）求值 !!js 表达式。 */
function evaluate(expr, baseUrl) {
  const fn = new Function('ctx', 'expr', 'with (ctx) { return eval(expr) }');
  return fn({ baseUrl }, expr);
}

test('工程预设的 skill-filesystem 必须用 customSkillDirs 挂上包内技能根', () => {
  const row = skillFilesystemRow();
  assert.equal(row.name, '@deepseek-ai/dsh-skill-filesystem');
  const dirs = row.config?.customSkillDirs;
  assert.ok(Array.isArray(dirs) && dirs.length === 1, '必须恰好声明一个自定义技能根');
  assert.equal(typeof dirs[0].__jsExpr, 'string', '自定义技能根必须是 !!js 表达式（不能写死本机绝对路径）');
  assert.match(dirs[0].__jsExpr, /dsh-sw-and-cad\/package\.json/, '必须从已安装的 dsh-sw-and-cad 包定位');
  assert.match(dirs[0].__jsExpr, /engineering['"],\s*['"]skills/, '必须指向包内 engineering/skills');
  assert.doesNotMatch(dirs[0].__jsExpr, /[A-Za-z]:[\\/]|Users[\\/]j1877/, '不得写死任何本机绝对路径');
});

test('表达式求值后每一项必须是单个字符串（返回数组会变成嵌套数组、导致预设校验失败）', (t) => {
  const expr = skillFilesystemRow().config.customSkillDirs[0].__jsExpr;
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const profileDir = path.join(dshHome, 'profiles', 'desktop');
  const pkgJson = path.join(profileDir, 'node_modules', 'dsh-sw-and-cad', 'package.json');
  // 真实解析成功路径
  if (fs.existsSync(pkgJson)) {
    const value = evaluate(expr, pathToFileURL(path.join(profileDir, 'cordis.yml')).href);
    assert.equal(typeof value, 'string', '!!js 必须返回字符串，而不是数组（否则 string[] 校验失败）');
    assert.equal(Array.isArray(value), false);
    assert.ok(fs.existsSync(path.join(value, 'mode-selection', 'SKILL.md')));
  }
  // 降级路径：不抛错、是字符串、是明确不存在的目录（不能是空串 → cwd）
  for (const bad of [undefined, '', 'not-a-url']) {
    let value;
    assert.doesNotThrow(() => { value = evaluate(expr, bad); }, 'baseUrl=' + String(bad) + ' 时不得抛错');
    assert.equal(typeof value, 'string', '降级时也必须返回字符串');
    assert.notEqual(value, '', '降级不得返回空串（resolve("") 会变成 cwd）');
    assert.equal(fs.existsSync(value), false, '降级占位目录必须不存在');
  }
});

test('在能解析到已安装包时返回 <包根>/engineering/skills', (t) => {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const profileDir = path.join(dshHome, 'profiles', 'desktop');
  const pkgJson = path.join(profileDir, 'node_modules', 'dsh-sw-and-cad', 'package.json');
  if (!fs.existsSync(pkgJson)) {
    t.skip('当前环境未安装 dsh-sw-and-cad，跳过真实解析断言');
    return;
  }
  const expr = skillFilesystemRow().config.customSkillDirs[0].__jsExpr;
  const value = evaluate(expr, pathToFileURL(path.join(profileDir, 'cordis.yml')).href);
  const expected = path.join(path.dirname(pkgJson), 'engineering', 'skills');
  assert.equal(path.resolve(value), path.resolve(expected));
  const names = fs.readdirSync(value).filter((n) => fs.existsSync(path.join(value, n, 'SKILL.md')));
  for (const must of ['mode-selection', 'sw-design', 'cad-workflow', 'solidworks-bridge', 'sw-to-cad', 'physics-in-loop', 'assembly-orchestration', 'webots-simulation']) {
    assert.ok(names.includes(must), '包内技能目录缺少 ' + must);
  }
});
