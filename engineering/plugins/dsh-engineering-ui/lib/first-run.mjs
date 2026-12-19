// first-run.mjs — 工程模式「首次启动弹窗」后端（环境修复提示词 + 专家卡下载）
// ============================================================================
// 两页弹窗的数据面：
//   第一页 工程环境检查：前端直接复用既有 GET /env-check 与 /env-prompt；
//   第二页 下载专家卡：本模块提供 GET/POST /first-run。
//
// 专家卡（npm 包 dsh-sw-and-cad-card，镜像 https://registry.npmmirror.com）
// 直接安装到【工程模式插件自己的目录下面】：
//     <插件包根>/dsh-sw-and-cad-card/
// 这样删除 dsh-sw-and-cad / dsh-engineering-ui 插件（pnpm remove 会移除整个
// 插件目录）时，专家卡目录随插件目录一起被删掉，无需另写清理钩子。
//
// 首次流程的完成状态落在当前 profile 的 .engineering-first-run.json：
// 只有第二页专家卡安装成功、前端调用 action=complete 后才写入 completedAt。
// 未完成前弹窗每次进入工程模式都会再次出现，且不提供关闭入口。
//
// 所有耗时动作都走异步（execFile / fetch / fs.promises），不得同步阻塞宿主。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

export const CARD_PACKAGE = 'dsh-sw-and-cad-card';
export const CARD_REGISTRY = 'https://registry.npmmirror.com';
export const FIRST_RUN_STATE_FILE = '.engineering-first-run.json';
export const CARD_DIR_NAME = 'dsh-sw-and-cad-card';

/**
 * 本模块所在 lib/ 目录的绝对路径。
 * ⚠️ 这里刻意使用 import.meta.url：index.js 是 ESM，__dirname 不存在（实测
 *    HERE_LIB_DIR 为 null → packageRoot 为空 → 弹窗报「无法定位工程模式插件目录」）。
 *    first-run.mjs 只由宿主 ESM 动态 import 加载，不进 node:vm 沙箱，
 *    因此 import.meta 在这里是安全的。兜底仍兼容 CJS 风格的 __dirname。
 */
export function resolveLibDir() {
  try {
    const u = import.meta.url;
    if (u) return path.dirname(fileURLToPath(u));
  } catch (e) {}
  try {
    if (typeof __dirname === 'string' && __dirname) return __dirname;
  } catch (e) {}
  return null;
}

/** 本插件包根：lib/ 的上一级（即 .../node_modules/dsh-engineering-ui）。 */
export function resolvePackageRoot() {
  const lib = resolveLibDir();
  return lib ? path.resolve(lib, '..') : null;
}

const gunzipAsync = promisify(zlib.gunzip);

function runFile(file, args, options) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    try {
      execFile(file, args, Object.assign({ encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, options || {}),
        (error, stdout, stderr) => done({
          ok: !error, error, stdout: String(stdout || ''), stderr: String(stderr || ''),
        }));
    } catch (e) {
      done({ ok: false, error: e, stdout: '', stderr: String((e && e.message) || e) });
    }
  });
}

function isFile(p) {
  try { return fs.existsSync(p); } catch (e) { return false; }
}

/** 找 npm-cli.js：宿主可能是 Electron 可执行文件，不能假定 execPath 是 node。 */
export function findNpmCli() {
  const cands = [];
  try {
    const envp = process.env.npm_execpath;
    if (envp && /npm-cli\.js$/i.test(envp)) cands.push(envp);
  } catch (e) {}
  const execDir = path.dirname(process.execPath || '');
  cands.push(path.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  cands.push(path.join(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  cands.push(path.join(execDir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  cands.push('C:/Program Files/nodejs/node_modules/npm/bin/npm-cli.js');
  cands.push('C:/Program Files (x86)/nodejs/node_modules/npm/bin/npm-cli.js');
  cands.push('/usr/local/lib/node_modules/npm/bin/npm-cli.js');
  cands.push('/usr/lib/node_modules/npm/bin/npm-cli.js');
  return cands.find(isFile) || null;
}

/** 找可执行 node（优先当前进程，其次常见安装位置）。 */
export function findNodeExe() {
  const cands = [];
  const base = path.basename(process.execPath || '').toLowerCase();
  if (base === 'node' || base === 'node.exe') cands.push(process.execPath);
  cands.push('C:/Program Files/nodejs/node.exe');
  cands.push('C:/Program Files (x86)/nodejs/node.exe');
  cands.push('/usr/local/bin/node');
  cands.push('/usr/bin/node');
  return cands.find(isFile) || null;
}

/** 专家卡目标目录：插件包根下的 dsh-sw-and-cad-card。 */
export function cardDirOf(packageRoot) {
  if (!packageRoot) return null;
  return path.join(packageRoot, CARD_DIR_NAME);
}

/** 读已安装的专家卡版本（未安装返回 null）。 */
export function readInstalledCard(packageRoot) {
  const dir = cardDirOf(packageRoot);
  if (!dir) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''));
    if (!pkg || pkg.name !== CARD_PACKAGE) return null;
    return { dir, version: String(pkg.version || ''), name: CARD_PACKAGE };
  } catch (e) { return null; }
}

export function stateFileOf(profileDir) {
  return profileDir ? path.join(profileDir, FIRST_RUN_STATE_FILE) : null;
}

export function readFirstRunState(profileDir) {
  const file = stateFileOf(profileDir);
  if (!file) return {};
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const j = JSON.parse(raw);
    return j && typeof j === 'object' ? j : {};
  } catch (e) { return {}; }
}

export function writeFirstRunState(profileDir, state) {
  const file = stateFileOf(profileDir);
  if (!file) return false;
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return true;
}

/** 解析 tar（已解压的 buffer），把 package/ 下内容异步写到 destDir。 */
async function extractTarTo(tar, destDir) {
  const fsp = fs.promises;
  await fsp.mkdir(destDir, { recursive: true });
  let offset = 0;
  let pending = [];
  const flush = async () => { if (pending.length) { await Promise.all(pending); pending = []; } };
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) { if (header[i] !== 0) { allZero = false; break; } }
    if (allZero) break;
    let name = header.subarray(0, 100).toString('utf8').replace(/\0[\s\S]*$/, '');
    const sizeStr = header.subarray(124, 136).toString('ascii').replace(/\0[\s\S]*$/, '').trim();
    const size = parseInt(sizeStr, 8) || 0;
    const typeByte = header[156] || 48;
    const type = String.fromCharCode(typeByte);
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0[\s\S]*$/, '');
    if (prefix) name = prefix + '/' + name;
    const dataStart = offset + 512;
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (!name) continue;
    let rel = name.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^package\//, '').replace(/\/+$/, '');
    if (!rel) continue;
    const segs = rel.split('/');
    if (segs.some((s) => s === '..' || s === '' || s === '.')) continue;
    if (/^[A-Za-z]:/.test(rel) || rel.startsWith('/')) continue;
    const target = path.join(destDir, ...segs);
    if (type === '5') {
      await fsp.mkdir(target, { recursive: true });
      continue;
    }
    if (type === '0' || type === '\0') {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const slice = tar.subarray(dataStart, dataStart + size);
      pending.push(fsp.writeFile(target, slice));
      if (pending.length >= 64) await flush();
    }
  }
  await flush();
}

/** 解压 .tgz 到 destDir（只接受 package/ 前缀，阻止路径穿越）。 */
export async function extractCardTgz(tgzPath, destDir) {
  const gz = await fs.promises.readFile(tgzPath);
  const tar = await gunzipAsync(gz, { maxOutputLength: 1024 * 1024 * 1024 });
  await extractTarTo(tar, destDir);
}

async function fetchToFile(url, destPath, timeoutMs) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs || 600000), redirect: 'follow' });
  } catch (e) {
    const cause = (e && e.cause && (e.cause.code || e.cause.message)) || '';
    throw new Error('下载 ' + url + ' 失败：' + String((e && e.message) || e) + (cause ? '（' + cause + '）' : '') + '；请检查网络/代理是否能访问 registry.npmmirror.com');
  }
  if (!res.ok) throw new Error('下载 ' + url + ' 失败：HTTP ' + res.status + ' ' + res.statusText);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.promises.writeFile(destPath, buf);
  return buf.length;
}

function errorCauseOf(e) {
  if (!e) return '';
  const parts = [];
  if (e.code) parts.push(String(e.code));
  if (e.cause) {
    if (e.cause.code) parts.push(String(e.cause.code));
    if (e.cause.message) parts.push(String(e.cause.message));
  }
  return parts.join(' / ');
}

/**
 * 下载并解压专家卡到插件目录。
 * 优先 `npm pack dsh-sw-and-cad-card@latest --registry=https://registry.npmmirror.com`；
 * 若本机没有可用的 npm CLI，退回直接从同一镜像站下载 dist.tarball。
 * 失败时返回详细诊断（失败阶段、原因、每一步的日志、环境信息），便于用户/模型定位。
 * @returns {{ok:boolean, version?:string, dir?:string, error?:string, detail?:string, stage?:string, steps?:string[], diag?:object}}
 */
export async function installCard({ packageRoot, onPhase, log }) {
  const say = typeof log === 'function' ? log : () => {};
  const steps = [];
  const push = (s) => { const line = '[' + new Date().toISOString().slice(11, 19) + '] ' + s; steps.push(line); try { say(line); } catch (e) {} };
  const report = (phase, message) => { try { if (onPhase) onPhase(phase, message, steps.slice()); } catch (e) {} };
  const cardDir = cardDirOf(packageRoot);
  if (!cardDir) {
    return { ok: false, stage: 'resolve-root', error: '无法定位工程模式插件目录（packageRoot 为空）', detail: '未能解析插件包根目录，无法确定专家卡的安装位置。', steps };
  }
  const existing = readInstalledCard(packageRoot);
  if (existing && existing.version) return { ok: true, version: existing.version, dir: existing.dir, already: true, steps };

  const npmCli = findNpmCli();
  const nodeExe = findNodeExe();
  const diag = {
    package: CARD_PACKAGE,
    registry: CARD_REGISTRY,
    targetDir: cardDir,
    nodeExe: nodeExe || null,
    npmCli: npmCli || null,
    nodeVersion: process.version || null,
    platform: process.platform + ' ' + (process.arch || ''),
    startedAt: new Date().toISOString(),
  };
  push('目标目录：' + cardDir);
  push('Node：' + (nodeExe || '未找到') + '（' + (process.version || '?') + '）');
  push('npm-cli：' + (npmCli || '未找到'));

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-card-'));
  let tgzPath = null;
  let stage = 'downloading';
  try {
    report('downloading', '正在从镜像站 ' + CARD_REGISTRY + ' 下载 ' + CARD_PACKAGE + '…');
    let npmErr = '';
    if (npmCli && nodeExe) {
      push('执行：npm pack ' + CARD_PACKAGE + '@latest --registry=' + CARD_REGISTRY);
      const r = await runFile(nodeExe, [
        npmCli, 'pack', CARD_PACKAGE + '@latest',
        '--registry=' + CARD_REGISTRY,
        '--pack-destination', tmpRoot,
        '--no-audit', '--no-fund', '--loglevel=error',
      ], { timeout: 600000, cwd: tmpRoot });
      if (r.ok) {
        const names = fs.readdirSync(tmpRoot).filter((n) => /^dsh-sw-and-cad-card.*\.tgz$/i.test(n));
        if (names.length) { tgzPath = path.join(tmpRoot, names[0]); push('npm pack 成功：' + names[0]); }
        else { npmErr = 'npm pack 退出码 0，但没有生成 .tgz 文件'; push(npmErr); }
      } else {
        const raw = String(r.stderr || r.stdout || (r.error && r.error.message) || '').trim();
        npmErr = raw ? raw.slice(-800) : ('npm pack 失败' + (r.error && r.error.code ? '（' + r.error.code + '）' : ''));
        push('npm pack 失败：' + npmErr.replace(/\r?\n/g, ' | '));
        diag.npmError = npmErr;
      }
    } else {
      npmErr = '未找到可用的 node/npm CLI';
      push(npmErr + '，改用镜像站直链下载');
    }
    if (!tgzPath) {
      stage = 'fetch-meta';
      const metaUrl = 'https://registry.npmmirror.com/' + encodeURIComponent(CARD_PACKAGE) + '/latest';
      push('读取镜像站元数据：' + metaUrl);
      let metaRes;
      try {
        metaRes = await fetch(metaUrl, { signal: AbortSignal.timeout(60000) });
      } catch (e) {
        const cause = errorCauseOf(e);
        throw new Error('无法连接镜像站 ' + CARD_REGISTRY + '：' + String((e && e.message) || e) + (cause ? '（' + cause + '）' : ''));
      }
      if (!metaRes.ok) throw new Error('读取镜像站元数据失败：HTTP ' + metaRes.status + ' ' + metaRes.statusText + '（' + metaUrl + '）');
      const meta = await metaRes.json();
      const tb = meta && meta.dist && meta.dist.tarball;
      const size = meta && meta.dist && meta.dist.unpackedSize;
      if (!tb || !/^https:\/\/registry\.npmmirror\.com\//i.test(tb)) {
        throw new Error('镜像站未返回可用的下载地址' + (npmErr ? '（npm：' + npmErr + '）' : ''));
      }
      push('镜像站返回：' + CARD_PACKAGE + '@' + (meta.version || '?') + '，tarball=' + tb + (size ? '，解压后约 ' + (size / 1048576).toFixed(0) + ' MB' : ''));
      diag.tarball = tb;
      stage = 'downloading';
      tgzPath = path.join(tmpRoot, 'card.tgz');
      const n = await fetchToFile(tb, tgzPath, 600000);
      push('直链下载完成：' + (n / 1048576).toFixed(1) + ' MB');
    }
    stage = 'extracting';
    report('extracting', '下载完成，正在解压到工程模式插件目录…');
    const staging = path.join(path.dirname(cardDir), '.dsh-card-staging-' + process.pid + '-' + Date.now());
    try {
      push('解压到临时目录：' + staging);
      await extractCardTgz(tgzPath, staging);
      const pkgFile = path.join(staging, 'package.json');
      if (!isFile(pkgFile)) throw new Error('压缩包缺少 package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8').replace(/^\uFEFF/, ''));
      if (pkg.name !== CARD_PACKAGE) throw new Error('压缩包不是 ' + CARD_PACKAGE + '（实际：' + pkg.name + '）');
      try { if (fs.existsSync(cardDir)) fs.rmSync(cardDir, { recursive: true, force: true }); } catch (e) {}
      stage = 'installing';
      fs.renameSync(staging, cardDir);
      push('已安装到：' + cardDir + '（v' + pkg.version + '）');
      report('done', CARD_PACKAGE + ' 已安装（v' + pkg.version + '）');
      return { ok: true, version: String(pkg.version || ''), dir: cardDir, steps };
    } catch (e) {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch (e2) {}
      throw e;
    }
  } catch (e) {
    const msg = String((e && e.message) || e);
    const cause = errorCauseOf(e);
    const detail = msg + (cause && msg.indexOf(cause) < 0 ? '（' + cause + '）' : '');
    push('失败（阶段 ' + stage + '）：' + detail);
    report('error', detail);
    return { ok: false, stage, error: msg, detail, steps, diag };
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}
  }
}

/**
 * 创建 /first-run 控制器。
 * @param {{ profileDir: () => string|null, packageRoot: () => string|null, readBody: (req)=>Promise<string>, send: Function, log?: Function }} deps
 */
export function createFirstRunController(deps) {
  const { profileDir, readBody, send } = deps;
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  let job = { phase: 'idle', message: '', startedAt: null, finishedAt: null, version: null, error: null, detail: '', stage: '', steps: [], diag: null };
  let running = null;

  /**
   * 解析插件包根：优先用调用方传入的 packageRoot()，为空时退回本模块自身位置。
   * 双保险：宿主侧 HERE_LIB_DIR 在 ESM 下拿不到，不能让整条下载链跟着失效。
   */
  function resolveRoot() {
    let root = null;
    try { root = typeof deps.packageRoot === 'function' ? deps.packageRoot() : null; } catch (e) { root = null; }
    if (root) return root;
    return resolvePackageRoot();
  }

  function publicJob() {
    return { phase: job.phase, message: job.message, startedAt: job.startedAt, finishedAt: job.finishedAt, version: job.version, error: job.error,
      detail: job.detail || '', stage: job.stage || '', steps: Array.isArray(job.steps) ? job.steps : [], diag: job.diag || null };
  }

  function status() {
    let dir = null;
    try { dir = profileDir(); } catch (e) {}
    const state = readFirstRunState(dir);
    const root = resolveRoot();
    const installed = readInstalledCard(root);
    // 安装完成但状态里没记（比如手动装过）：以磁盘为准。
    return {
      ok: true,
      completed: !!state.completedAt,
      completedAt: state.completedAt || null,
      cardInstalled: !!installed,
      cardVersion: installed ? installed.version : null,
      cardDir: installed ? installed.dir : cardDirOf(root),
      job: publicJob(),
    };
  }

  function startInstall() {
    if (running) return running;
    const root = resolveRoot();
    job = { phase: 'downloading', message: '准备下载专家卡…', startedAt: Date.now(), finishedAt: null, version: null, error: null, detail: '', stage: '', steps: [], diag: null };
    running = (async () => {
      try {
        const r = await installCard({
          packageRoot: root,
          onPhase: (phase, message, steps) => { job.phase = phase; job.message = message || job.message; if (Array.isArray(steps)) job.steps = steps.slice(); },
          log: (m) => { try { log(m); } catch (e) {} },
        });
        if (Array.isArray(r.steps)) job.steps = r.steps;
        if (r.ok) {
          job.phase = 'done'; job.version = r.version || null; job.error = null; job.detail = ''; job.stage = '';
          job.message = r.already ? ('专家卡已安装（v' + r.version + '）') : ('专家卡安装完成（v' + r.version + '）');
        } else {
          job.phase = 'error'; job.error = r.error || '安装失败'; job.detail = r.detail || r.error || '安装失败';
          job.stage = r.stage || ''; job.diag = r.diag || null;
          job.message = '专家卡安装失败：' + job.error;
        }
      } catch (e) {
        job.phase = 'error'; job.error = String((e && e.message) || e); job.detail = job.error; job.message = '专家卡安装失败：' + job.error;
        job.steps = job.steps.concat(['[未捕获异常] ' + job.error]);
      } finally {
        job.finishedAt = Date.now();
        running = null;
      }
    })();
    return running;
  }

  async function handle(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET') {
      return send(res, 200, status());
    }
    if (method !== 'POST') return send(res, 405, { ok: false, error: 'GET or POST only' });
    let body = null;
    try {
      const raw = await readBody(req);
      body = raw ? JSON.parse(raw) : {};
    } catch (e) { body = null; }
    if (!body || typeof body !== 'object') return send(res, 400, { ok: false, error: '请求体不是有效 JSON' });
    const action = String(body.action || '').trim();
    if (action === 'install-card') {
      startInstall();
      return send(res, 200, Object.assign({ ok: true }, status()));
    }
    if (action === 'complete') {
      const st = status();
      if (!st.cardInstalled) return send(res, 409, { ok: false, error: '专家卡尚未安装完成，不能结束首次流程', completed: false, cardInstalled: false });
      const dir = profileDir();
      const cur = readFirstRunState(dir);
      const next = Object.assign({}, cur, {
        completedAt: cur.completedAt || Date.now(),
        cardVersion: st.cardVersion || cur.cardVersion || null,
        cardDir: st.cardDir || null,
      });
      try { writeFirstRunState(dir, next); } catch (e) {
        return send(res, 500, { ok: false, error: '写入首次流程状态失败：' + String((e && e.message) || e) });
      }
      return send(res, 200, Object.assign({ ok: true }, status()));
    }
    // 仅用于「本次会话临时关闭」：不写完成标记，下次进入/刷新仍会再次弹出。
    // 给下载失败或网络不可用时留一个出口，避免用户被弹窗困死；正常流程不走这里。
    // 只允许在安装任务未进行中时关闭（正在下载时需等其结束或失败）。
    if (action === 'dismiss') {
      if (running) return send(res, 409, { ok: false, error: '正在下载专家卡，请稍候', phase: job.phase });
      return send(res, 200, Object.assign({ ok: true, dismissed: true, note: '仅本次临时关闭，未标记完成；下次进入工程模式仍会再次弹出' }, status()));
    }
    return send(res, 400, { ok: false, error: '未知的 action：' + action });
  }

  return { handle, status, startInstall, publicJob };
}
