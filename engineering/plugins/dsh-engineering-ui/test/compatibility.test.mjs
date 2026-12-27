/**
 * dsh-engineering-ui Host 插件 · 兼容性与契约回归测试。
 *
 * ── 【P1-7 修复】本文件此前完全失效，原因有三 ──────────────────────────
 *  1. 依赖 createRequire 解析 @deepseek-ai/* 到【安装体】。0.2.0 把这些包
 *     打进 app.asar，磁盘上 require.resolve 必然 MODULE_NOT_FOUND ——
 *     测试根本跑不起来（Cannot find module '@deepseek-ai/dsh-llm'）。
 *  2. 断言 h.routes.size === 9，而插件实际注册 13 条路由（多了 4 条
 *     /defense/*）。断言与实际长期不符。
 *  3. 用 sessionPersistence.inspect() —— 该 API 在 0.2.0 已被移除
 *     （改为 open/read/close），且断言 source.plugin 字段，与
 *     repeat-output.test.mjs 的"不得存在 plugin 字段"断言直接矛盾。
 *
 * 现改为【自包含】：把两个外部依赖替换为内联 shim（与
 * repeat-output.test.mjs 同一套做法），因此无需 DSH 安装体即可运行。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const SHIM_LLM = `
export function createUserMessage(input) {
  return { role: 'user', content: input.content, source: input.source };
}
`;

const SHIM_REGISTRY = `
export function resolveSessionPreset({ header, events }) {
  const evs = Array.isArray(events) ? events : [];
  for (let i = evs.length - 1; i >= 0; i--) {
    const ev = evs[i];
    if (ev && ev.type === 'agent-preset/selected' && ev.data && ev.data.agentPreset) {
      return String(ev.data.agentPreset);
    }
  }
  return (header && header.agentPreset) ?? null;
}
export const agentPresetProjectionDefinition = {
  init: (header) => (header && header.agentPreset) ?? null,
  apply: (state, event) => {
    if (event && event.type === 'agent-preset/selected' && event.data && event.data.agentPreset) {
      return String(event.data.agentPreset);
    }
    return state;
  },
};
`;

const LLM_URL = 'data:text/javascript;base64,' + Buffer.from(SHIM_LLM).toString('base64');
const REG_URL = 'data:text/javascript;base64,' + Buffer.from(SHIM_REGISTRY).toString('base64');
const source = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
const signSource = readFileSync(new URL('../lib/defense-sign.js', import.meta.url), 'utf8');
const SIGN_URL = 'data:text/javascript;base64,' + Buffer.from(signSource).toString('base64');
// 【卡死修复】job-wait-guard.js 也必须内联（data: URL 加载无法解析相对路径）
const guardSource = readFileSync(new URL('../lib/job-wait-guard.js', import.meta.url), 'utf8');
const GUARD_URL = 'data:text/javascript;base64,' + Buffer.from(guardSource).toString('base64');
// 【Webots 接入】webots.js 同样是相对 import，data: URL 解析不了 → 一并内联。
const webotsSource = readFileSync(new URL('../lib/webots.js', import.meta.url), 'utf8');
const WEBOTS_URL = 'data:text/javascript;base64,' + Buffer.from(webotsSource).toString('base64');
// 【内存守卫】mem-guard.js 同样是相对 import，一并内联。
const memGuardSource = readFileSync(new URL('../lib/mem-guard.js', import.meta.url), 'utf8');
const MEMGUARD_URL = 'data:text/javascript;base64,' + Buffer.from(memGuardSource).toString('base64');
// 【A4】model-errors.js 同样是相对 import，必须一并内联（否则 data: URL 无法解析）
const modelErrorsSource = readFileSync(new URL('../lib/model-errors.js', import.meta.url), 'utf8');
const MODEL_ERRORS_URL = 'data:text/javascript;base64,' + Buffer.from(modelErrorsSource).toString('base64');
// 【BUG-A1/A11 修复】turn-guard.js（守卫的可判定事实层）同样是相对 import，
//   必须一并内联 —— 否则是【加载失败】而不是断言失败，整个测试文件直接挂掉。
const turnGuardSource = readFileSync(new URL('../lib/turn-guard.js', import.meta.url), 'utf8');
const TURNGUARD_URL = 'data:text/javascript;base64,' + Buffer.from(turnGuardSource).toString('base64');

/**
 * 【通用兜底】lib/ 下新增模块时，测试的显式替换链会漏一行 →
 *   data: URL 无法解析相对路径 → 整组用例 ERR_UNSUPPORTED_RESOLVE_REQUEST。
 *   实测已连续踩到 model-errors.js（A4）与 turn-guard.js 两次，
 *   每次都要改三个测试文件 —— 这种"新增文件就破测试"的结构不可持续。
 * 这里统一扫一遍：凡源码里 'from ./xxx.js' 且 lib/xxx.js 存在，一律内联
 *   （递归处理模块间互相 import）；显式替换过的会因为已是 data: URL 而跳过。
 */
function inlineLocalLibs(src, libDirUrl) {
  let out = src;
  const names = new Set();
  // 【子目录 import】原来只认 './x.js'，遇到 './run-log/y.mjs' 会整份漏掉 →
  //   data: URL 无法解析相对路径 → 整个测试文件 ERR_UNSUPPORTED_RESOLVE_REQUEST。
  //   现在允许子目录与 .mjs：目录层用 [A-Za-z0-9_.-] 逐个段匹配（. 已包含在段内）。
  const re = /from '((?:\.\.?\/)(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:js|mjs))'/g;
  let m;
  while ((m = re.exec(src)) !== null) names.add(m[1]);
  for (const name of names) {
    let body, own;
    try {
      own = new URL(name, libDirUrl);
      body = readFileSync(own, 'utf8');
    } catch (e) {
      continue;   // 不是当前目录下的模块 → 交给显式替换链
    }
    // 递归基准必须是【该模块自己的目录】：lib/run-log/x.mjs 里的 './y.mjs' 或 '../z.mjs'
    //   指的是相对 lib/run-log/ 的路径，不是相对 lib/。
    const inner = inlineLocalLibs(body, new URL('.', own));
    const url = 'data:text/javascript;base64,' + Buffer.from(inner).toString('base64');
    out = out.split("from '" + name + "'").join("from '" + url + "'");
  }
  return out;
}

const rewritten = inlineLocalLibs(source, new URL('../lib/', import.meta.url))
  .replace("from '@deepseek-ai/dsh-llm'", "from '" + LLM_URL + "'")
  .replace("from '@deepseek-ai/dsh-agent-preset-registry'", "from '" + REG_URL + "'")
  .replace("from './defense-sign.js'", "from '" + SIGN_URL + "'")
  .replace("from './job-wait-guard.js'", "from '" + GUARD_URL + "'")
  .replace("from './webots.js'", "from '" + WEBOTS_URL + "'")
  .replace("from './mem-guard.js'", "from '" + MEMGUARD_URL + "'")
  .replace("from './model-errors.js'", "from '" + MODEL_ERRORS_URL + "'")
  .replace("from './turn-guard.js'", "from '" + TURNGUARD_URL + "'");
assert.ok(rewritten.includes('data:text/javascript'), '依赖 shim 必须替换成功');

const { apply } = await import('data:text/javascript;base64,' + Buffer.from(rewritten).toString('base64'));

/**
 * 构造一个可控的插件宿主上下文。
 *
 * sessionPersistence 用 0.2.0 合同：open(id,'read') → { header, read(), close() }，
 * 并保留 stat() 供 parentOf() 回落使用（inspect() 已移除）。
 */
function harness(handles = {}) {
  const routes = new Map(), asks = [];
  // ── 【测试脚手架修复】同一钩子名可以被注册多次（完全合法）──────────────
  // 原实现 hooks 是 Map<name, fn>：第二个同名注册直接【覆盖】第一个。
  // 本插件确实注册了两个 'agent/turn-stopping'：
  //   ① 收尾守卫（先注册）  ② 平台子代理存活登记（后注册）
  // 于是 Map 里只剩②，测试拿到的根本不是守卫，'未达终态必须 steer' 恒失败。
  // 生产环境按注册顺序依次调用【全部】钩子，所以脚手架也必须保留列表。
  // hooks 仍保持 Map 语义（size/has/get 均按"钩子名"计），额外提供
  // hooks.all(name) 取该名字下的全部处理函数。
  const hooks = new Map();          // name -> [fn, ...]
  const root = { id: 'root' };
  const ctx = {
    // 【Webots 接入】index.js 已声明 inject=['...','tools'] 并调用 ctx.tools.guard。
    //   这里有守卫的话，mcp__webots__* 的归属校验才会生效；测试不需要它生效。
    tools: { guard() { return () => {}; } },
    on(name, fn) {
      const list = hooks.get(name) || [];
      list.push(fn);
      hooks.set(name, list);
      return () => {
        const cur = hooks.get(name) || [];
        const i = cur.indexOf(fn);
        if (i >= 0) cur.splice(i, 1);
        if (!cur.length) hooks.delete(name);
      };
    },
    webServer: { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path); } },
    sessionPersistence: {
      async open(id) {
        const h = handles[id];
        if (!h) throw new Error('no such session');
        return {
          header: h.header || {},
          inheritedEventCount: h.inheritedEventCount || 0,
          async read() { return { events: h.events || [] }; },
          async close() {},
        };
      },
      async stat(id) {
        const h = handles[id];
        if (!h) return null;
        return { header: h.header || {} };
      },
    },
    sessions: {},
    agents: { get(id) { return id === root.id ? root : undefined; }, roots() { return [root]; } },
    subagents: { async listDescendants() { return [{ id: 'child', label: 'child' }]; } },
    userQuestions: { ask(request) { return new Promise((resolve, reject) => asks.push({ request, resolve, reject })); } },
  };
  const dispose = apply(ctx);
  async function request(route, payload, method = payload ? 'POST' : 'GET', headers = {}) {
    const req = Readable.from(payload ? [JSON.stringify(payload)] : []);
    req.url = '/dsh-engineering-ui' + route;
    req.method = method;
    req.headers = headers;
    let body;
    const res = { statusCode: 200, setHeader() {}, end(text) { body = JSON.parse(text); } };
    await routes.get(req.url.split('?')[0])(req, res);
    return { status: res.statusCode, ...body };
  }
  hooks.all = (name) => hooks.get(name) || [];
  return { ctx, root, routes, hooks, asks, dispose, request };
}

test('换任务前可区分运行中的主会话、子会话和已停止会话，名单读取失败不能当作空闲', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-running-'));
  const old = process.env.DSH_STATE_DIR;
  process.env.DSH_STATE_DIR = dir;
  writeFileSync(path.join(dir, 'settings.py'), '');
  const h = harness();
  t.after(() => {
    h.dispose();
    if (old === undefined) delete process.env.DSH_STATE_DIR; else process.env.DSH_STATE_DIR = old;
    rmSync(dir, { recursive:true, force:true });
  });
  const read = () => JSON.parse(readFileSync(path.join(dir, 'platform_agents.json'), 'utf8'));
  const refresh = h.hooks.all('agent/status').at(-1);
  const child = {id:'child',status:'running',session:{id:'child-session'}};
  h.ctx.agents.list = () => [{id:'root',status:'running'}, child, {id:'idle',status:'idle'}];
  for (const expected of [['root','child','child-session'],['root'],undefined]) {
    refresh();
    await new Promise(resolve => setTimeout(resolve,350));
    assert.ok(read().pulse.atMs);
    assert.deepEqual(read().runningSessionIds,expected);
    if (child.status==='idle') delete h.ctx.agents.list;
    child.status='idle';
  }
});

test('/settings 隔离读写三种任务的仿真开关，拒绝非法更新', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-simulation-'));
  const oldDir = process.env.DSH_STATE_DIR;
  process.env.DSH_STATE_DIR = dir;
  t.after(() => {
    if (oldDir === undefined) delete process.env.DSH_STATE_DIR; else process.env.DSH_STATE_DIR = oldDir;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(path.join(dir, 'settings.py'), readFileSync(new URL('../../../tools/settings.py', import.meta.url)));
  const h = harness();
  t.after(() => h.dispose());
  const get = () => h.request('/settings');
  const set = value => h.request('/settings', { key: 'simulation_by_mode', value });
  assert.deepEqual((await get()).simulation_by_mode, { '1': false, '2': true, '3': true });
  for (const value of [null, [], {}, { '2': 'false' }, { '1': 1 }, { '3': 0 }, { '1': true, '4': false }]) {
    assert.equal((await set(value)).status, 400);
  }
  assert.deepEqual((await set({ '1': true })).simulation_by_mode, { '1': true, '2': true, '3': true });
  const expected = { '1': true, '2': false, '3': false };
  assert.deepEqual((await set({ '2': false, '3': false })).simulation_by_mode, expected);
  assert.deepEqual((await get()).simulation_by_mode, expected);
  await Promise.all([set({ '1': false }), set({ '2': true })]);
  assert.deepEqual((await get()).simulation_by_mode, { '1': false, '2': true, '3': false });
});

test('闲置主会话强停立即写入本任务标记，用户恢复后不补写', async t => {
  const dir=mkdtempSync(path.join(tmpdir(),'dsh-ui-stop-'));
  const workflow=path.join(dir,'workflow_state.json');
  const env=['DSH_STATE_DIR','DSH_SEVEN_STAGE_WORKFLOW_FILE','DSH_SEVEN_STAGE_STATE_DIR'];
  const old=env.map(key=>process.env[key]);
  t.after(()=>{
    env.forEach((key,i)=>{if(old[i]===undefined)delete process.env[key];else process.env[key]=old[i];});
    rmSync(dir,{recursive:true,force:true});
  });
  process.env.DSH_STATE_DIR=dir;
  process.env.DSH_SEVEN_STAGE_WORKFLOW_FILE=workflow;
  const h=harness();
  t.after(()=>h.dispose());
  t.mock.timers.enable({apis:['setTimeout']});
  h.root.session={header:{id:h.root.id,agentPreset:'engineering'},events:[]};
  h.root.status='idle';
  h.root.whenIdle=async()=>{};
  h.ctx.agents.list=()=>[h.root];
  const headers={'x-dsh-run-control':'1',host:'localhost:8080',origin:'http://localhost:8080'};
  for(const mode of ['1','3']){
    const taskId='direct-'+mode;
    const stateDir=path.join(dir,mode==='1'?'seven_stage':'custom');
    if(mode==='1')delete process.env.DSH_SEVEN_STAGE_STATE_DIR;
    else process.env.DSH_SEVEN_STAGE_STATE_DIR=stateDir;
    const mark=path.join(stateDir,taskId+'.stopped.json');
    const task={task_id:taskId,seven_stage_root_session_id:h.root.id,task_mode:mode,step:'direct_modeling'};
    writeFileSync(workflow,JSON.stringify(task));
    const cancelled=Promise.withResolvers();
    h.root.cancel=()=>cancelled.resolve();
    const response=h.request('/run-control',{action:'immediate',sessionId:h.root.id},'POST',headers);
    await Promise.race([cancelled.promise,response.then(r=>assert.fail(JSON.stringify(r)))]);
    const stop=JSON.parse(readFileSync(mark,'utf8'));
    assert.ok(stop.at>0);
    assert.deepEqual(stop,{root:h.root.id,taskId,reason:'user',workers:[],at:stop.at});
    rmSync(mark);
    t.mock.timers.tick(3000);
    assert.equal((await response).failed,0);
    assert.throws(()=>readFileSync(mark),{code:'ENOENT'});
    assert.deepEqual(JSON.parse(readFileSync(workflow,'utf8')),task);
  }
});

test('run-control confirmation is scoped to the waiting session and current DSH page', async () => {
  const h = harness();
  try {
    h.root.session = { header: { id: h.root.id, agentPreset: 'engineering' }, events: [] };
    assert.equal(h.hooks.has('user-questions/request'), false);
    assert.equal((await h.request('/run-control?sessionId=root')).pause, null);
    const headers = { 'x-dsh-run-control': '1', host: 'localhost:8080', origin: 'http://localhost:8080' };
    const { pause } = await h.request('/run-control', { action: 'open', sessionId: h.root.id }, 'POST', headers);
    assert.ok(pause?.id);
    const payload = { action: 'confirm', sessionId: h.root.id, id: pause.id };
    assert.equal((await h.request('/run-control', payload)).status, 403);
    assert.equal((await h.request('/run-control', payload, 'POST', { ...headers, origin: 'http://localhost:8081' })).status, 403);
    // 会话已切换 → 409（"状态变了，重读 status"），而不是 403（"你没资格"）。
    // 这条必须先于签名判定：对象都没了，谈签名没有意义。
    assert.equal((await h.request('/run-control', { ...payload, sessionId: 'other' }, 'POST', headers)).status, 409);
    // 【2026-11-30 签名放行】确认必须带有效签名（review 补丁引入的硬要求）：
    //   缺签名 → 400；签名非人名形状 → 400；带合法签名 → 200。
    assert.equal((await h.request('/run-control', payload, 'POST', headers)).status, 400,
      '缺少签名时不得放行');
    assert.equal((await h.request('/run-control', { ...payload, signature: '   ' }, 'POST', headers)).status, 400,
      '空白签名不得放行');
    assert.equal((await h.request('/run-control', { ...payload, signature: '张 工' }, 'POST', headers)).status, 200,
      '合法签名应确认成功');
    assert.equal((await h.request('/run-control?sessionId=root')).pause, null);
  } finally {
    h.dispose();
  }
});

test('全部 HTTP 路由与守卫钩子注册，且可完整卸载', () => {
  const h = harness();
  try {
    // 9 条基础/提问/通知路由
    //   + 5 条【三大防线】签名路由（sign / verify / verify-gate / info / judge）
    //   + 5 条【连接区】路由（conn-state / conn-probe
    //     / conn-probe-process-only / conn-launch / conn-diagnose）
    //     ※ 第 5 条是【10 分钟自动刷新】新增的纯进程端点：
    //       用户要求"只做检测就行"，它【绝不发 COM】，因此必须与
    //       conn-probe 分开（后者可能把 SW 拉起来）。
    //   + 1 条【工程人设】读写路由（/persona）
    //   + 1 条【第4项·SW 健康看护】ctx.jobs 版路由（/sw-guard-job）= 22
    // 注：/defense/verify-gate 是宿主侧"不消费 nonce"的只读验签入口
    //   （门禁 verify-gate 用），原先漏计，已补入清单。
    // ── 【工程环境检查（用户需求 3）】新增 3 条 → 22 + 3 = 25 ────────────
    //   /env-check  —— 跑一次 tools/env_check.py probe（只读，不装东西）
    //   /env-prompt —— 生成可发给新对话的修复提示词
    //   /settings   —— 本机设置（交付目录 / 各软件路径）读写
    // 判定逻辑全部在 Python 侧，JS 只做 HTTP 转接，保证"设置页看到的"
    //   与"Agent 跑出来的"是同一套结论。
    // ── 【模型自动接替】新增 2 条 → 25 + 2 = 27 ────────────────────────
    //   /model-catalog —— 收集各 provider 的可用模型目录（只读，给设置页用）
    //   /model-chain   —— 读写"备用模型链"配置（GET 读 / POST 存）
    // 旧断言写死 27 且清单里没有这两条 —— 代码早就是 29 条，
    //   于是这条断言长期失败，而它恰恰是"路由注册完整性"的唯一守门人。
    //   断言数量与清单必须同时维护：加路由时两处一起改。
    // ── 【Webots 接入】+4 → 【内存守卫】+1(mem-guard) → 【零件进度表】+1(parts-board) -1(划词详情已删) = 32 ──────────────────────────────
    //   /webots-context / -report / -evidence / -attribute（全部只读 GET）
    // ── 【2026-11-07 压缩历史】+1(compaction-history) = 33 ────────────────
    // ── 【外部监控器】+3 = 36 ────────────────────────────────────────────
    //   /sw-monitor-op      宿主桥：把 Python 的 board/verify/attach 转发给监控器
    //   /sw-monitor-permit  每条 SW 命令的一次性许可（排队→job id 在这里产生）
    //   /sw-monitor-done    命令收尾记账（end / release）
    // 这三条是"锁权威切换"的落点，少一条就等于回到了进程内锁。
    // ── 【2026-11-16 补齐】+1(page-table) = 37 ────────────────────────────
    //   /page-table 是【COM 门卫版】合入时新增的只读路由（记忆契约的页面表，
    //   由 lib/memory-contract.js 的 memoryPageRoute 注册）。当时漏改这条断言，
    //   导致 test:compatibility 长期红 —— 而它恰恰是"路由注册完整性"的唯一守门人，
    //   红了就没人看，等于这道门失效。
    // ── 【2026-11-26 运行日志面板】+3 = 40 ───────────────────────────────
    //   /run-log 是分析运行日志摘要（lib/run-log/run-log-route.mjs），
    //   /run-log/view.mjs 与 /run-log/view.css 是它的浏览器半静态资源
    //   （同源、同一个 guardRoute 守卫，固定在 apply 里注册两条）。
    // ── 【2026-11-26 诊断日志】+1(monitor-log) = 41 ──────────────────────
    //   /monitor-log 是外部监控器诊断日志的只读宿主转发（lib/run-log/
    //   monitor-log-route.mjs）。只读端点，不进 SENSITIVE_ROUTES。
    // ── 【2026-12-11 工程模型插件】+1(engineering-plugins) = 43 ───────────
    //   /engineering-plugins 是左栏「工程模型插件」目录的只读数据源
    //   （lib/engineering-catalog.mjs + lib/run-log/engineering-catalog-route.mjs）。
    //   只读端点，同样不进 SENSITIVE_ROUTES。
    // ── 【2026-12-17 专家卡图鉴】+1(expert-cards) = 44 ───────────────────
    //   /expert-cards 是「工程模型插件 → 专家卡图鉴」的只读数据源
    //   （lib/run-log/expert-cards-route.mjs，读桌面 7781 张专家卡索引与原文）。
    //   只读端点，同样不进 SENSITIVE_ROUTES。
    // ── 【2026-12-18 子代理面板控制】+1(subagent-control) = 45 ────────────
    //   /subagent-control 是右侧工程模式子代理面板的「停止当前子代理 / 直接发消息」控制口，
    //   与 /run-control 同级：POST + 同源 Origin + 自定义请求头校验。
    // 【2026-12-22】压缩历史（/compaction-history）与记忆契约页面表（/page-table）随受约束压缩器删除：46 - 2 = 44。
    assert.equal(h.routes.size, 44, '路由数量应为 44，包含首次启动弹窗端点');
    // ── 清单必须与 lib/index.js 的 ctx.webServer.register 一一对应 ──────
    // 漏写一条 → 路由存在但没被这条断言保护；多写一条 → 直接失败。
    for (const p of [
      '/dsh-engineering-ui/agents', '/dsh-engineering-ui/log',
      '/dsh-engineering-ui/parts-board',
      '/dsh-engineering-ui/ask', '/dsh-engineering-ui/ask-child',
      '/dsh-engineering-ui/pending-child', '/dsh-engineering-ui/result-child',
      '/dsh-engineering-ui/answer', '/dsh-engineering-ui/verify-subagent',
      '/dsh-engineering-ui/notify-room',
      '/dsh-engineering-ui/sw-guard-job',
      '/dsh-engineering-ui/sw-monitor-op',
      '/dsh-engineering-ui/sw-monitor-permit',
      '/dsh-engineering-ui/sw-monitor-done',
      '/dsh-engineering-ui/defense/sign', '/dsh-engineering-ui/defense/verify',
      '/dsh-engineering-ui/defense/verify-gate',
      '/dsh-engineering-ui/defense/info', '/dsh-engineering-ui/defense/judge',
      '/dsh-engineering-ui/conn-state', '/dsh-engineering-ui/conn-probe',
      '/dsh-engineering-ui/conn-probe-process-only',
      '/dsh-engineering-ui/conn-launch', '/dsh-engineering-ui/conn-diagnose',
      '/dsh-engineering-ui/first-run', '/dsh-engineering-ui/env-check', '/dsh-engineering-ui/env-prompt',
      '/dsh-engineering-ui/settings',
      '/dsh-engineering-ui/model-catalog', '/dsh-engineering-ui/model-chain',
      '/dsh-engineering-ui/persona',
      '/dsh-engineering-ui/mem-guard',
      '/dsh-engineering-ui/webots-context', '/dsh-engineering-ui/webots-report',
      '/dsh-engineering-ui/webots-evidence', '/dsh-engineering-ui/webots-attribute',
      // 【2026-11-26】分析运行日志摘要 + 浏览器半静态资源
      '/dsh-engineering-ui/run-log',
      '/dsh-engineering-ui/run-log/view.mjs',
      '/dsh-engineering-ui/run-log/view.css',
      // 【2026-11-26】外部监控器诊断日志（只读宿主转发）
      '/dsh-engineering-ui/monitor-log',
      '/dsh-engineering-ui/run-control',
      // 【2026-12-11】工程模型插件目录（只读）
      '/dsh-engineering-ui/engineering-plugins',
      // 【2026-12-17】专家卡图鉴（只读专家卡索引与原文摘录）
      '/dsh-engineering-ui/expert-cards',
      // 【2026-12-18】子代理面板控制（停止单个子代理 / 直接发消息）
      '/dsh-engineering-ui/subagent-control',
    ]) {
      assert.ok(h.routes.has(p), 'missing route ' + p);
    }
    // 反向校验：清单长度必须等于实际注册数，防止"数量对了但清单漏了"
    assert.equal(new Set([
      '/dsh-engineering-ui/agents', '/dsh-engineering-ui/log',
      '/dsh-engineering-ui/parts-board',
      '/dsh-engineering-ui/ask', '/dsh-engineering-ui/ask-child',
      '/dsh-engineering-ui/pending-child', '/dsh-engineering-ui/result-child',
      '/dsh-engineering-ui/answer', '/dsh-engineering-ui/verify-subagent',
      '/dsh-engineering-ui/notify-room', '/dsh-engineering-ui/sw-guard-job',
      '/dsh-engineering-ui/sw-monitor-op',
      '/dsh-engineering-ui/sw-monitor-permit',
      '/dsh-engineering-ui/sw-monitor-done',
      '/dsh-engineering-ui/defense/sign', '/dsh-engineering-ui/defense/verify',
      '/dsh-engineering-ui/defense/verify-gate',
      '/dsh-engineering-ui/defense/info', '/dsh-engineering-ui/defense/judge',
      '/dsh-engineering-ui/conn-state', '/dsh-engineering-ui/conn-probe',
      '/dsh-engineering-ui/conn-probe-process-only',
      '/dsh-engineering-ui/conn-launch', '/dsh-engineering-ui/conn-diagnose',
      '/dsh-engineering-ui/first-run', '/dsh-engineering-ui/env-check', '/dsh-engineering-ui/env-prompt',
      '/dsh-engineering-ui/settings',
      '/dsh-engineering-ui/model-catalog', '/dsh-engineering-ui/model-chain',
      '/dsh-engineering-ui/persona',
      '/dsh-engineering-ui/mem-guard',
      '/dsh-engineering-ui/webots-context', '/dsh-engineering-ui/webots-report',
      '/dsh-engineering-ui/webots-evidence', '/dsh-engineering-ui/webots-attribute',
      '/dsh-engineering-ui/run-log',
      '/dsh-engineering-ui/run-log/view.mjs',
      '/dsh-engineering-ui/run-log/view.css',
      '/dsh-engineering-ui/monitor-log',
      '/dsh-engineering-ui/run-control',
      '/dsh-engineering-ui/engineering-plugins',
      '/dsh-engineering-ui/expert-cards',
      '/dsh-engineering-ui/subagent-control',
    ]).size, h.routes.size, '路由清单与注册数必须一致（清单有重复或漏项）');
    assert.equal(h.hooks.has('agent/turn-stopping'), true);
  } finally { h.dispose(); }
  assert.equal(h.routes.size, 0, 'dispose 后路由必须清空');
  assert.equal(h.hooks.size, 0, 'dispose 后钩子必须清空');
});

test('收尾守卫：非终态时 steer，达到 finished 后放行，且 source 为 producer-owned', () => {
  const oldHome = process.env.DSH_HOME;
  const temp = mkdtempSync(path.join(tmpdir(), 'dsh-eng-compat-'));
  const tools = path.join(temp, '.agent-presets', 'engineering', 'tools');
  mkdirSync(tools, { recursive: true });
  writeFileSync(path.join(tools, 'workflow_state.json'), JSON.stringify({ step: 'design' }));
  writeFileSync(path.join(tools, 'mode_state.json'), JSON.stringify({ rooms: { part: { active: true } } }));
  process.env.DSH_HOME = temp;
  const h = harness();
  try {
    const steered = [];
    const agent = {
      id: 'guard-1',
      session: {
        header: { agentPreset: 'engineering' },
        snapshotEvents() { return [{ type: 'agent-preset/selected', data: { agentPreset: 'engineering' } }]; },
      },
      steer(message) { steered.push(message); },
    };
    // 真实运行时按注册顺序调用【全部】turn-stopping 钩子，这里保持一致
    const stop = () => {
      for (const fn of h.hooks.all('agent/turn-stopping')) {
        fn({ agent, signal: new AbortController().signal });
      }
    };
    stop();
    assert.equal(steered.length, 1, '未达代码级终态必须 steer 一次');
    // 【V4】steer 的消息 source 必须是生产者自有 kind，不得是通用 plugin
    assert.equal(steered[0].source.kind, 'plugin:dsh-engineering-ui');
    assert.equal(Object.hasOwn(steered[0].source, 'plugin'), false,
      '不得保留已退休的 plugin 字段（与 repeat-output.test.mjs 一致）');
    // 用户取消 → 放行
    for (const fn of h.hooks.all('agent/turn-stopping')) {
      fn({ agent, signal: AbortSignal.abort() });
    }
    assert.equal(steered.length, 1, 'aborted 信号必须放行');
    for (const task_mode of ['1', '3']) {
      writeFileSync(path.join(tools, 'workflow_state.json'), JSON.stringify({
        step: 'direct_modeling', task_mode, task_id: 'direct', seven_stage_root_session_id: agent.id,
      }));
      stop();
      assert.equal(steered.length, 1, '直接模式的主对话可停下来澄清缺失输入，不催建房间');
    }
    // 门禁进入终态 → 放行
    writeFileSync(path.join(tools, 'workflow_state.json'), JSON.stringify({ step: 'finished' }));
    stop();
    assert.equal(steered.length, 1, 'workflow step=finished 必须放行');
  } finally {
    h.dispose();
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    rmSync(temp, { recursive: true, force: true });
  }
});

test('日志端点走 0.2.0 的 open/read/close，过滤继承事件与高频 chunk', async () => {
  const h = harness({ child: {
    header: { parentSession: 'root', createdAt: 10 },
    inheritedEventCount: 2,
    events: [
      { seq: 0, type: 'assistant/message', data: {} },
      { seq: 1, type: 'tool/result', data: {} },
      { seq: 2, type: 'assistant/chunk', data: {} },
      { seq: 3, type: 'tool/call', data: { name: 'cad' } },
      { seq: 4, type: 'tool/result', data: { message: { content: [] } } },
    ],
  } });
  try {
    const log = await h.request('/log?sessionId=child');
    // 继承的 2 条被排除；assistant/chunk 属于 RAW_DROP
    assert.deepEqual(log.events.map(e => e.seq), [3, 4]);
    assert.equal(log.latestSeq, 4);
    assert.deepEqual((await h.request('/log?sessionId=child&since=3')).events.map(e => e.seq), [4]);
    assert.equal((await h.request('/log?sessionId=unknown')).status, 404);
    assert.equal((await h.request('/log?sessionId=../invalid')).status, 400);
  } finally { h.dispose(); }
});

const questions = [{ id: 'q1', question: 'Confirm part 10?', options: [{ label: 'Continue' }, { label: 'Revise' }] }];

test('子代理提问路由到父会话、可去重、答案以原生 tool_result 返回', async () => {
  const h = harness({ child: { header: { parentSession: 'root' }, events: [] } });
  try {
    const payload = { childSessionId: 'child', questions };
    const first = await h.request('/ask-child', payload);
    assert.equal(first.ok, true);
    assert.equal(first.rootSessionId, 'root', '提问必须挂到 root 会话（真人所在处）');
    assert.equal(h.asks[0].request.agent, h.root);
    // 同一题重复登记 → 复用同一张卡
    const second = await h.request('/ask-child', payload);
    assert.equal(second.pendingId, first.pendingId);
    assert.equal(h.asks.length, 1, '同题不得重复登记');
    assert.equal((await h.request('/pending-child?childSessionId=child')).pending.length, 1);
    const answers = [{ id: 'q1', selected: ['Continue'], custom: 'Use steel' }];
    h.asks[0].resolve({ answers });
    await new Promise(setImmediate);
    assert.deepEqual((await h.request('/result-child?pendingId=' + first.pendingId)).answers, answers);
    assert.equal((await h.request('/pending-child?rootSessionId=root')).pending.length, 0);
  } finally { h.dispose(); }
});

test('面板作答与主对话登记各自沿用既有协议', async () => {
  const h = harness();
  try {
    const first = await h.request('/ask-child', { childSessionId: 'child', rootSessionId: 'root', questions });
    const result = await h.request('/answer', { pendingId: first.pendingId, selected: [{ qid: 'q1', label: 'Revise' }], custom: '20 mm' });
    assert.equal(result.bound, 'child-tool-result');
    assert.deepEqual((await h.request('/result-child?pendingId=' + first.pendingId)).answers,
      [{ id: 'q1', selected: ['Revise'], custom: '20 mm' }]);
    // 重复提交必须被拒绝
    assert.equal((await h.request('/answer', { pendingId: first.pendingId })).ok, false);
    // 主对话提问
    const rootAsk = await h.request('/ask', { sessionId: 'root', questions });
    assert.equal(rootAsk.ok, true);
    h.asks[1].resolve({ answers: [{ id: 'q1', selected: ['Continue'] }] });
    await new Promise(setImmediate);
    assert.equal((await h.request('/ask', { sessionId: 'missing', questions })).ok, false);
  } finally { h.dispose(); }
});

test('client 半导出既有组件与渲染器（横幅已随问题2 移除）', () => {
  // 用最小 React shim 加载 client.js：只需要能求值出 exports，
  // 不依赖安装体的 react（那个在 app.asar 里，磁盘上取不到）。
  const shim = {
    createElement: () => null, Fragment: 'Fragment',
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useRef: (v) => ({ current: v }), useEffect: () => {}, useMemo: (f) => f(),
  };
  let client;
  const mod = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  // client.js 是浏览器侧的 __ModuleLoader__ 包装，用一个假 window 接住它
  const fn = new Function('window', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', mod);
  fn({ __ModuleLoader__: { load(def) { client = def.factory(() => shim); } } },
     console, setTimeout, clearTimeout, setInterval, clearInterval);
  for (const key of ['apply', 'SubagentConsole', 'EngineeringSettingsSection', 'AskCard', 'formatMessage', 'renderEvent', 'parseQuestions']) {
    assert.equal(typeof client[key], 'function', key);
  }
  assert.equal(client.SubagentDock, client.SubagentConsole);
  // 【问题2 修复】配套横幅已随 SW单行模式 一起删除
  assert.equal('EngineeringBanner' in client, false, 'EngineeringBanner must be removed');
  // 事件分类契约
  for (const [kind, type] of [['thinking', 'think'], ['message', 'text'], ['tool-call', 'tool'], ['tool-result', 'result'], ['error', 'error']]) {
    assert.equal(client.formatMessage({ kind, text: 'CAD result', tool: 'sw_bridge' }).t, type);
  }
  assert.equal(client.formatMessage({ kind: 'tool-call', tool: 'ask_user_question', args: JSON.stringify({ questions }) }).t, 'ask');
});
