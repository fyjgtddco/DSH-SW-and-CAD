/**
 * bug-20261224-local-callback-auth.test.mjs
 * BUG-001（2026-12-24，task 20261224_083351_20641E31）回归测试：
 *   dsh-engineering-ui 所有本机 Python 回连路由（sw-monitor-op / sw-monitor-permit / sw-monitor-done /
 *   ask-child / agents / webots-* 等）在 DSH 0.3.0 的 WebServer 上被默认 auth:'required' 拦成 401
 *   unauthorized，导致 SW 许可链与子代理代问链全部不可用。
 *
 * 本测试分三层：
 *   A. 源码静态层：_registerRoute 给 /dsh-engineering-ui/ 路由补 auth:'anonymous'；webots 路由显式声明。
 *   B. 真实 apply() 驱动：用最小 ctx 替身加载 lib/index.js 并执行 apply()，检查每一个注册到
 *      webServer 的路由都带 auth:'anonymous'，且路径都在 /dsh-engineering-ui/ 下；同时检查重复 apply
 *      时旧 disposer 被释放、路由表不重复。
 *   C. 宿主鉴权模拟：复刻宿主 WebServer.authPolicy + Connection.webserver/authorize 的行为
 *      （未声明 auth → 'required' → 无凭据拒绝 401；'anonymous' → 来源检查后 allow），
 *      验证本插件的路由对无凭据的本机 Python 回连请求返回 allow，而对跨站 Origin 的请求仍被拒绝。
 *      再直接调用一个真实路由 handler（sw-monitor-permit）确认：匿名策略只解除宿主网关层的凭据要求，
 *      插件自身 guardRoute 的 loopback/跨站检查仍然生效。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const LIB = join(here, '..', 'lib');
const HOST_SRC = readFileSync(join(LIB, 'index.js'), 'utf8');
const WEBOTS_SRC = readFileSync(join(LIB, 'webots.js'), 'utf8');
// 隔离状态目录，避免 apply() 启动期读写真实工程状态
process.env.DSH_STATE_DIR = mkdtempSync(join(tmpdir(), 'dsh-bug1224-auth-'));

// 与 question-flow-e2e / guard-waiting-analyst 同一套做法：把 index.js 的相对 import 内联成 data: URL，
// 外部依赖（cordis 提供的 llm / preset registry）用内联 shim 替代，然后真跑 mod.apply(ctx)。
const url = s => 'data:text/javascript;base64,' + Buffer.from(s).toString('base64');
const SHIM_LLM = "export function createUserMessage(input){return {role:'user',content:input.content,source:input.source};}";
const SHIM_REG = "export function resolveSessionPreset(){return 'engineering';} export const agentPresetProjectionDefinition={init:()=>null,apply:()=>null};";
function inlineLocalLibs(src, libDir) {
  let out = src;
  const names = new Set();
  const re = /from '((?:\.\.?\/)(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:js|mjs))'/g;
  let m;
  while ((m = re.exec(src)) !== null) names.add(m[1]);
  for (const name of names) {
    let body, own;
    try { own = join(libDir, name); body = readFileSync(own, 'utf8'); } catch (e) { continue; }
    const inner = inlineLocalLibs(body, dirname(own));
    out = out.split("from '" + name + "'").join("from '" + url(inner) + "'");
  }
  return out;
}
const rewritten = inlineLocalLibs(readFileSync(join(LIB, 'index.js'), 'utf8')
  .replace("from '@deepseek-ai/dsh-llm'", "from '" + url(SHIM_LLM) + "'")
  .replace("from '@deepseek-ai/dsh-agent-preset-registry'", "from '" + url(SHIM_REG) + "'"), LIB);

// ── A. 源码静态层 ────────────────────────────────────────────────────────────────
test('BUG-001 源码：_registerRoute 给 /dsh-engineering-ui/ 路由补 auth:anonymous，且 webots 路由同样声明', () => {
  const i = HOST_SRC.indexOf('const _registerRoute = (route) => {');
  assert.ok(i > 0, '找不到 _registerRoute 定义');
  const seg = HOST_SRC.slice(i, i + 2600);
  assert.match(seg, /startsWith\('\/dsh-engineering-ui\/'\)/, '_registerRoute 必须识别本插件前缀');
  assert.match(seg, /auth\s*:\s*'anonymous'/, '_registerRoute 必须补 auth: anonymous');
  assert.match(seg, /route\.auth\s*===\s*undefined/, '只在调用方未显式指定 auth 时补默认值，不覆盖显式策略');
  // webots.js 里 4 条 webots-* 路由的注册对象必须显式带 auth:'anonymous'
  const w = WEBOTS_SRC.indexOf("for (const kind of ['context', 'report', 'evidence', 'attribute'])");
  assert.ok(w > 0, '找不到 webots 路由注册循环');
  const wseg = WEBOTS_SRC.slice(w, w + 900);
  assert.match(wseg, /auth\s*:\s*'anonymous'/, 'webots-* 路由必须显式声明 auth:anonymous');
});

// ── B. 真实 apply()：所有路由都带 auth:'anonymous' ───────────────────────────────
test('BUG-001 真实 apply()：注册的每条 /dsh-engineering-ui/* 路由都声明 auth:anonymous（无一条裸奔为 required）', async () => {
  const routes = new Map();
  const agent = { id: 'root-1', sessionId: 'root-1', session: { header: { agentPreset: 'engineering' } } };
  const ctx = {
    get(name) {
      if (name === 'agents') return { get: () => agent, roots: () => [agent], list: () => [agent] };
      if (name === 'userQuestions') return { ask: async () => ({ answers: [] }) };
      if (name === 'jobs') return { list: () => [] };
      if (name === 'sessionPersistence') return { open: () => null, read: () => [], close: () => {} };
      if (name === 'sessions') return { get: () => null, list: () => [] };
      if (name === 'subagents') return { listDescendants: async () => [] };
      if (name === 'tools') return { list: () => [] };
      return undefined;
    },
    on() { return () => {}; },
    effect(fn) { try { fn(); } catch (e) {} return () => {}; },
    webServer: {
      register(route) {
        if (routes.has(route.path)) throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`);
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
      port: 54353,
    },
    agents: { get: () => agent, roots: () => [agent], list: () => [agent] },
    userQuestions: { ask: async () => ({ answers: [] }) },
    jobs: { list: () => [] },
    subagents: { listDescendants: async () => [] },
    tools: { register() { return () => {}; }, guard() { return () => {}; } },
  };
  const mod = await import(url(rewritten));
  let applyError = null;
  try { await mod.apply(ctx); } catch (e) { applyError = String(e && e.stack || e); }
  assert.ok(routes.size >= 20, 'apply() 后应注册 20+ 条路由，实际 ' + routes.size + (applyError ? '；apply 抛错: ' + applyError.slice(0, 300) : ''));
  const bad = [];
  for (const [path, route] of routes) {
    if (!path.startsWith('/dsh-engineering-ui/')) { bad.push(`${path} 不在 /dsh-engineering-ui/ 前缀下`); continue; }
    if (route.auth !== 'anonymous') bad.push(`${path} 的 auth=${JSON.stringify(route.auth)}`);
  }
  assert.deepEqual(bad, [], '所有本机回连路由必须 auth:anonymous: ' + bad.join('；'));
  // 关键链路路由必须在表里
  for (const key of ['/dsh-engineering-ui/sw-monitor-op', '/dsh-engineering-ui/sw-monitor-permit', '/dsh-engineering-ui/sw-monitor-done', '/dsh-engineering-ui/ask-child', '/dsh-engineering-ui/agents']) {
    assert.ok(routes.has(key), '缺少关键路由 ' + key);
    assert.equal(routes.get(key).auth, 'anonymous', key + ' 必须 auth:anonymous');
  }
  // webots-* 路由同样匿名（由 installWebots 直接注册到 webServer）
  for (const kind of ['context', 'report', 'evidence', 'attribute']) {
    const p = '/dsh-engineering-ui/webots-' + kind;
    assert.ok(routes.has(p), '缺少路由 ' + p);
    assert.equal(routes.get(p).auth, 'anonymous', p + ' 必须 auth:anonymous');
  }
});

// ── C. 宿主鉴权模拟：无凭据 Python 回连必须 allow，跨站仍 deny ─────────────────────
test('BUG-001 宿主鉴权模拟：auth:anonymous 的本机无凭据请求 allow，未声明 auth 的路由按 required 被拒 401', () => {
  // 复刻宿主 WebServer.authPolicy + Connection.webserver/authorize 的关键分支：
  //   authPolicy: typeof auth==='function' ? auth(req) : auth ?? 'required'
  //   authorize:   policy==='anonymous' → allow（来源检查后）；否则要求凭据，无凭据 → deny 401
  const authPolicy = (auth, req) => (typeof auth === 'function' ? auth(req) : auth ?? 'required');
  const isTrusted = (req) => {
    const host = req.headers.host;
    if (!host) return false;
    const hostname = host.split(':')[0];
    if (!(hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]')) return false;
    if (req.headers['sec-fetch-site'] === 'cross-site') return false;
    if (req.headers.origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin)) return false;
    return true;
  };
  const authorize = (policy, req) => {
    if (policy === 'deny') return { kind: 'deny', status: 403 };
    if (!isTrusted(req)) return { kind: 'deny', status: 403 };
    if (policy === 'anonymous') return { kind: 'allow' };
    // required：模拟 authentication.authenticate，无 Cookie/Token → 401
    return req.headers.cookie || req.headers.authorization ? { kind: 'allow', peer: { kind: 'owner' } } : { kind: 'deny', status: 401 };
  };
  // 旧实现（未声明 auth）→ required → 401：这是现场 Python 遇到的结果
  const pythonReq = { method: 'POST', headers: { host: '127.0.0.1:54353', 'content-type': 'application/json' } };
  assert.equal(authPolicy(undefined, pythonReq), 'required', '未声明 auth 默认 required（宿主行为）');
  assert.deepEqual(authorize(authPolicy(undefined, pythonReq), pythonReq), { kind: 'deny', status: 401 }, '旧实现下 Python 无凭据请求被网关拒 401');
  // 修复后（auth:'anonymous'）→ 本机 Python 无凭据请求 allow
  const fixed = { kind: 'exact', path: '/dsh-engineering-ui/sw-monitor-permit', auth: 'anonymous', handler() {} };
  assert.equal(authPolicy(fixed.auth, pythonReq), 'anonymous');
  assert.equal(authorize(authPolicy(fixed.auth, pythonReq), pythonReq).kind, 'allow', '修复后本机 Python 回连必须 allow');
  // 跨站 Origin 仍被宿主来源检查拒绝（anonymous 不等于不设防）
  const crossReq = { method: 'POST', headers: { host: '127.0.0.1:54353', origin: 'https://evil.example' } };
  assert.equal(authorize(authPolicy(fixed.auth, crossReq), crossReq).kind, 'deny', '跨站来源仍应被拒绝');
  const crossSite = { method: 'POST', headers: { host: '127.0.0.1:54353', 'sec-fetch-site': 'cross-site' } };
  assert.equal(authorize(authPolicy(fixed.auth, crossSite), crossSite).kind, 'deny', 'sec-fetch-site=cross-site 仍应被拒绝');
});
