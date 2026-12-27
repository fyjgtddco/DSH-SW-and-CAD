/**
 * sw-monitor.js — 外部监控器（DSH-SW-Monitor）的宿主桥
 * ==========================================================================
 * 这个文件只做一件事：把"外部监控器的 HTTP 契约"翻译成 DSH 侧可以安全使用的
 * 几个原语。它【不】判断零件状态、【不】判定房间能否收尾、【不】维护队列 ——
 * 那些全部归监控器。宿主侧出现第二份判定就是双权威，而双权威是这套改造
 * 要根治的第一个问题。
 *
 * ── 为什么必须经过宿主，而不让 Python/模型直接连监控器 ────────────────────
 * 教程 §3.1：「许可信息要由宿主与真实会话、实际工具调用和 worker 绑定……
 *   禁止使用代理可自行填写的 room、lease 字符串来模拟该身份。」
 * 于是：
 *   · host.token 只在本模块的进程内存里，从不落磁盘、不进任何提示词/命令行；
 *   · epoch 由宿主生成并独占，模型拿不到也改不了；
 *   · Python 侧只能调本机宿主路由（/dsh-engineering-ui/sw-monitor-op），
 *     由宿主补 epoch / token 后再转发 —— 模型即使伪造 room 字符串，也拿不到
 *     别的会话的票（票作用域在监控器里按 epoch+task+room+session 绑定）。
 *
 * ── 与旧锁实现的关系 ──────────────────────────────────────────────────────
 * 旧实现（mode_state.sw_lock + sw-request/sw-wait/sw-release）在监控器接管
 * 期间【必须完全停用】。本模块不提供"回退到旧锁"的开关：回退只能通过
 * 删除 <状态目录>/sw_monitor.json 并显式停掉监控器宿主来完成，属于运维动作，
 * 不是运行时可选项（教程 §6「禁止双轨同时放行」）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { portState } from './run-log/child-monitor.mjs';
import { isDirectWorkflow, isSuppliedDesign, matchesSuppliedPlan, readSessionWorkflow } from './run-log/workflow-execution.mjs';

/** 监控器配置文件名（放在工程状态目录里，与 mode_state.json 同级）。 */
export const CONFIG_NAME = 'sw_monitor.json';

/** 宿主桥对模型暴露的操作白名单。白名单之外一律拒绝（不转发、不猜测）。 */
const OPS = new Set([
  // 注意：这里列的是【监控器】的操作名，不是我们自己的封装名。
  // 早期版本写的是 'acquire'，而 monitor.py 只认 request/claim ——
  // 接入后会一路 404/UNKNOWN_OPERATION，表现为"永远拿不到许可"。
  'request', 'claim', 'cancel', 'release',
  'begin', 'end',
  'part-start', 'part-saved', 'part-failed',
  'board', 'wait-rooms', 'wait-lock',
  'review-part', 'review-room', 'close-room', 'verify-task',
  'reopen-room', 'room-failed', 'plan',
  'status', 'attach', 'recover', 'page-status', 'audit',
  // 【诊断日志】只读。monitor.py 的 call() 对 'diagnostics' 走独立分支
  //   （_read_diagnostics），不经过 _call 的业务分支，也不改任何状态。
  //   ⚠️ 故意【不】放进 NEEDS_TASK：宿主自己有 task 时才带 task，
  //   未绑定任务时退化为"全局事件"（监控器约定 task 缺省 = 只返回全局记录），
  //   这样"监控器起来了但任务还没 select"也能看出日志，而不是一片空白。
  'diagnostics',
]);

/** 需要 task 作用域的操作（监控器按 task 隔离房间与票据）。 */
const NEEDS_TASK = new Set([
  'request', 'claim', 'cancel', 'release', 'begin', 'end',
  'part-start', 'part-saved', 'part-failed',
  'board', 'wait-rooms', 'wait-lock', 'plan',
  'review-part', 'review-room', 'close-room', 'verify-task',
  'reopen-room', 'room-failed', 'audit',
]);

/** 需要长时间阻塞的操作（HTTP 等待窗给足，其余给短窗）。 */
const LONG_OPS = new Set(['acquire', 'wait-rooms']);

function stateRecord(dir, file) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\uFEFF/, '')); }
  catch { return null; }
}

// 已有方案由 select 登记监控器计划。子代理只能使用本轮分给自己的唯一活动房间。
function assignedRoom(dir, wf, session, requestedRoom) {
  const mode = stateRecord(dir, 'mode_state.json');
  const rooms = Object.keys(mode?.rooms || {}).filter(name =>
    mode.rooms[name]?.active === true && mode.rooms[name].task_id === wf.task_id &&
    mode.subagents?.[name]?.id === session);
  if (!session || !wf.seven_stage_root_session_id || session === wf.seven_stage_root_session_id ||
      wf.step !== 'user_selected' || wf.monitor_plan?.ok !== true || !wf.task_id ||
      mode?.mode !== '3' || mode.requires_subagent !== true || mode.task_id !== wf.task_id ||
      rooms.length !== 1 || (requestedRoom !== undefined && requestedRoom !== rooms[0])) {
    throw Object.assign(Error('SUBAGENT_BINDING_REQUIRED: 请核对本任务的 select、room-start 和 subagent-assign。'),
      { code: 'SUBAGENT_BINDING_REQUIRED' });
  }
  return rooms[0];
}

/**
 * 读取接入配置。缺失 / 损坏 → null（= 未接入，调用方据此走"未接管"分支）。
 * @param {string} stateDir 工程状态目录
 */
export function readConfig(stateDir) {
  try {
    const file = path.join(stateDir, CONFIG_NAME);
    if (!fs.existsSync(file)) return null;
    // 【2026-12-24 · BUG-003 修复】PowerShell 5.1 的 Set-Content -Encoding UTF8 会写入 BOM（EF BB BF）。
    //   Python 侧用 utf-8-sig 能正常读，Node 侧 JSON.parse 遇到首字符 \uFEFF 直接 SyntaxError，
    //   导致宿主桥认为 sw_monitor.json 不存在（enabled:false），而 Python 侧认为 enabled:true →
    //   两侧对同一文件得出相反结论。这里剥掉 BOM 再解析，保证跨语言写入的配置都能被 Node 读取。
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || raw.enabled !== true) return null;
    if (!raw.url || typeof raw.url !== 'string') return null;
    if (!Object.hasOwn(raw, 'tokenFile')) raw.tokenFile = path.join('sw_monitor_data', 'host.token');
    if (typeof raw.tokenFile !== 'string' || !raw.tokenFile.trim()) return null;
    raw.tokenFile = path.resolve(stateDir, raw.tokenFile);
    return raw;
  } catch (e) {
    return null;
  }
}

/**
 * 连接管理。一个 DSH 进程只持有一条监控器连接（一个 epoch）。
 *
 * 为什么连接要懒建立并缓存：epoch 一旦变化，监控器会把旧 epoch 的所有
 * 未领取票作废（教程 §6「换 epoch 时旧等待票作废」）。如果每次调用都新建
 * 连接，排队中的房间会不停被作废 —— 那不是"更安全"，那是永远排不上队。
 */
export class MonitorBridge {
  /**
   * @param {object} opts
   * @param {() => string|null} opts.stateDir 返回工程状态目录（= tools 目录）
   * @param {(msg: string) => void} [opts.warn] 告警出口
   */
  constructor({ stateDir, warn } = {}) {
    this.stateDirFn = typeof stateDir === 'function' ? stateDir : () => stateDir;
    this.warn = typeof warn === 'function' ? warn : () => {};
    this.host = null;
    this.key = '';
    this.attached = false;
    this.lastError = '';
    this.startedAt = 0;
    this.adapter = null;
    /** room -> 当前票据（宿主私有）。Python 侧看不到 ticket，归还时由宿主补上。 */
    this.tickets = new Map();
  }

  /**
   * 懒加载 host-adapter.mjs。
   *
   * 为什么用动态 import 而不是静态 import：
   *   插件有两个部署位置 —— 源码 engineering/plugins/dsh-engineering-ui/lib/，
   *   以及安装副本 <profile>/node_modules/dsh-engineering-ui/lib/。
   *   后者与 tools/ 之间不存在稳定的相对路径（tools 在 .agent-presets 下）。
   *   唯一两边都成立的事实是「监控器内核跟着 tools 一起部署」——
   *   所以按运行时解析到的 tools 目录加载，而不是写死相对路径。
   */
  async loadAdapter() {
    if (this.adapter) return this.adapter;
    const dir = this.stateDirFn();
    if (!dir) throw new Error('未定位到 tools 目录，无法加载监控器适配器');
    const file = path.join(dir, 'sw_monitor', 'host-adapter.mjs');
    if (!fs.existsSync(file)) {
      throw new Error('找不到监控器适配器：' + file
        + '（sw_monitor/ 未随 tools 一起部署）');
    }
    const mod = await import(pathToFileURL(file).href);
    if (typeof mod.createMonitorHost !== 'function') {
      throw new Error('监控器适配器缺少 createMonitorHost 导出：' + file);
    }
    this.adapter = mod.createMonitorHost;
    return this.adapter;
  }

  /** 当前配置（每次现读 —— 接入/断开会话级生效，不需要重启 DSH）。 */
  config() {
    try {
      return readConfig(this.stateDirFn());
    } catch (e) {
      return null;
    }
  }

  enabled() {
    return !!this.config();
  }

  /**
   * 建立（或复用）连接。drained 表示"旧命令树 / COM 调用 / SW 文档操作已清空"，
   * 首次接管必须为 true（教程「首次接管前：先停旧队列入口」）。
   */
  async connect() {
    const cfg = this.config();
    if (!cfg) {
      this.lastError = '未接入监控器（缺少 ' + CONFIG_NAME + '）';
      return null;
    }
    const key = cfg.url + '|' + cfg.tokenFile;
    if (this.host && this.key === key) return this.host;
    try {
      const createMonitorHost = await this.loadAdapter();
      this.host = await createMonitorHost({ url: cfg.url, tokenFile: cfg.tokenFile });
      this.key = key;
      this.attached = false;
      this.lastError = '';
      this.startedAt = Date.now();
    } catch (e) {
      this.host = null;
      this.lastError = String((e && e.message) || e);
      throw e;
    }
    return this.host;
  }

  /** 首次接管：attach 且要求 drained。返回监控器状态（ready / quarantined）。 */
  async attach({ drained = false, recover = false, reason = '', dirty_pages, observed_rev } = {}) {
    const host = await this.connect();
    if (!host) return { state: 'unattached', error: this.lastError };
    const payload = { drained: !!drained };
    if (recover) {
      payload.reason = String(reason || '').trim();
      payload.dirty_pages = dirty_pages;
      payload.observed_rev = observed_rev;
      if (payload.reason.length < 5) {
        throw new Error('恢复必须写明原因（至少 5 个字符），这条要求是监控器侧的硬约束');
      }
    }
    const out = await host.rpc(recover ? 'recover' : 'attach', payload);
    this.attached = out.state === 'ready';
    if (out.state !== 'ready') {
      this.warn('监控器处于隔离状态（' + out.state + '），需要人工确认排空后 recover');
    }
    return out;
  }

  /** 后台心跳：失联时监控器会自动冻结已领取票（教程 §6 故障恢复 1）。 */
  startHeartbeat() {
    if (!this.host) return;
    this.host.startHeartbeat((msg) => this.warn('监控器心跳异常：' + msg));
  }

  stopHeartbeat() {
    try { if (this.host) this.host.stopHeartbeat(); } catch (e) {}
  }

  directPartTool(ctx, isEngineeringScope, runControl) {
    const operations = ['sketch', 'circle', 'rectangle', 'line', 'end_sketch', 'extrude', 'cut', 'gear', 'helix_gear'];
    const validName = s => typeof s === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} _().-]{0,99}$/u.test(s)
      && !/(?:[. ]|\.sldprt)$/i.test(s) && !/^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(s);
    return {
      name: 'engineering_direct_part',
      description: '模式 1 主会话或模式 3 已绑定的建模子代理创建一个 SolidWorks 零件。模式 3 主会话先用 plan-direct 分工并执行 select，子代理只提交本房间的零件。'
        + '只接受监控器白名单工序，长度用 mm。用 job_output 核实 state=saved 再建下一件。不能生成装配体或工程图。',
      parameters: { type: 'object', additionalProperties: false, required: ['taskId', 'part', 'material', 'steps'],
        properties: {
          taskId: { type: 'string', description: '本次 init 返回的 task_id' },
          part: { type: 'string', description: '零件名，不含路径和扩展名，保存至 parts/<零件名>.SLDPRT' },
          parts: { type: 'array', items: { type: 'string' }, description: '主会话多件时每次传同一份完整零件名列表，包含 part。房间子代理可省略此字段。' },
          material: { type: 'string', description: '指定材料牌号' },
          steps: { type: 'array', minItems: 1, maxItems: 500,
            description: 'sketch ["Front Plane"、"Top Plane" 或 "Right Plane" 中一个]，circle [x,y,r]，rectangle [cx,cy,w,h]，line [x1,y1,x2,y2]，end_sketch []，extrude/cut [深度]，gear [模数,齿数,厚度,孔径]，helix_gear [模数,齿数,厚度,螺旋角,压力角,孔径]。',
            items: { type: 'object', additionalProperties: false, required: ['op', 'args'],
              properties: { op: { type: 'string', enum: operations }, args: { type: 'array', items: { type: ['number', 'string'] } } } } },
        } },
      output: { schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        render: (_, result) => [{ type: 'text', text: result.text }] },
      isConcurrencySafe: () => false,
      execute: async ({ taskId, part, parts = [part], material, steps }, exec) => {
        try {
          const { agent, signal, callId, rootCallId } = exec;
          const { id: session, header = {} } = agent?.session ?? {};
          const parent = header.parentSession || agent?.parentSession || agent?.parentId;
          const child = parent || header.origin === 'subagent' || Number(agent?.delegationDepth ?? header.delegationDepth ?? 0) !== 0;
          if (!session || !await isEngineeringScope(agent)) {
            throw Error('ROOT_SESSION_REQUIRED');
          }
          const dir = this.stateDirFn();
          if (!dir) throw Error('DIRECT_TASK_REQUIRED');
          const current = () => {
            if (signal?.aborted || runControl.isSafeStopping(agent) || fs.existsSync(path.join(dir, 'STOP_ALL'))
                || /^(1|true|yes|on|stop|stopped|kill|halt)$/i.test(process.env.DSH_KILL_SWITCH?.trim())) throw Error('TASK_STOPPED');
            const wf = readSessionWorkflow(path.join(dir, 'workflow_state.json'), parent || session);
            if (isSuppliedDesign(wf)) {
              if (!parent || session === wf.seven_stage_root_session_id) throw Error('SUBAGENT_REQUIRED: 已有方案须由主会话用 plan-direct 登记分工，再由绑定的房间子代理建模。');
              if (wf.task_id !== taskId || !path.isAbsolute(wf.work_dir || '')) throw Error('DIRECT_TASK_REQUIRED');
              const room = assignedRoom(dir, wf, session);
              const plan = stateRecord(wf.work_dir, 'mode2_plan.json')?.subagent_plan;
              if (!matchesSuppliedPlan(wf, plan)) throw Error('DIRECT_PLAN_MISMATCH');
              const spec = plan.rooms.find(item => item?.name === room);
              if (!['structural', 'transmission', 'housing', 'support', 'spring', 'thermal', 'corrosion'].includes(spec?.type) ||
                  !Array.isArray(spec.parts) || !spec.parts.includes(part) || !Array.isArray(parts) ||
                  !parts.every(name => spec.parts.includes(name))) throw Error('PART_NOT_ASSIGNED');
              return { root: wf.work_dir, room };
            }
            if (child) throw Error('ROOT_SESSION_REQUIRED');
            if (!isDirectWorkflow(wf) || wf.step !== 'direct_modeling' || wf.task_id !== taskId
                || !path.isAbsolute(wf.work_dir || '')) throw Error('DIRECT_TASK_REQUIRED');
            return { root: wf.work_dir, room: '主会话建模' };
          };
          const { root, room } = current();
          if (!Array.isArray(parts) || parts.length > 200 || !parts.includes(part) || !parts.every(validName)
              || new Set(parts.map(p => p.toLowerCase())).size !== parts.length) throw Error('INVALID_PARTS');
          if (typeof material !== 'string' || !material.trim() || material.length > 180) throw Error('INVALID_MATERIAL');
          if (!Array.isArray(steps) || !steps.length || steps.length > 500
              || !steps.every(s => operations.includes(s?.op) && Array.isArray(s.args))) throw Error('COM_STEPS_INVALID');
          const jobs = ctx.get('jobs');
          if (!jobs?.start) throw Error('JOBS_UNAVAILABLE');
          if (!child) await this.call('plan', { task: taskId, root, rooms: [{ name: room, type: 'model', parts }] }, signal);
          const board = await this.call('board', { task: taskId }, signal);
          const row = board.parts.find(p => p.room === room && p.name === part);
          const latest = current();
          if (board.task !== taskId || latest.root !== root || latest.room !== room || !row) throw Error('TASK_CHANGED');
          if (!['not_started', 'failed', 'rebuilding'].includes(row.state)) throw Error('PART_NOT_READY: ' + row.state);
          const file = 'parts/' + part + '.SLDPRT';
          if (fs.existsSync(path.join(root, file))) throw Error('OUTPUT_ALREADY_EXISTS');
          // 适配器返回 JSON 字符串，DSH 的 jobs 服务需要 JobOutcome。
          const job_id = this.host.startComBuildJob({
            start: spec => jobs.start({ ...spec, toolCall: { callId, rootCallId }, run: handle => {
              const hooks = spec.run(handle);
              return { cancel: hooks.cancel, done: hooks.done.then(result => {
                const { ok, state } = JSON.parse(result);
                return { status: ok && state === 'saved' ? 'completed' : state === 'cancelled' ? 'killed' : 'failed', result };
              }) };
            } }),
          }, { owner: agent.id || session, task: taskId, room, session,
            recipe: { part, gen: row.generation, file, material: material.trim(), steps } });
          return { text: JSON.stringify({ ok: true, job_id, part, nextAction: 'job_output' }) };
        } catch (error) {
          return { text: JSON.stringify({ ok: false, error: error.message }) };
        }
      },
    };
  }

  /**
   * 转发一次操作。
   * status 是本地合成的（不打扰监控器），其余全部原样转发。
   */
  async call(op, payload = {}, signal) {
    if (!OPS.has(op)) throw new Error('UNKNOWN_MONITOR_OP: ' + op);
    if (op === 'status') return this.status();
    if (op === 'attach' || op === 'recover') {
      // ⚠️ reason / dirty_pages / observed_rev 必须原样透传。
      //   2026-11-16 现场：recover 一直返回"恢复必须写明原因（至少 5 个字符）"，
      //   而调用方明明写了 --reason。排查发现是这一层把 reason 丢成了 undefined，
      //   attach() 的默认值 '' 于是触发长度校验。统一 String() 兜底，杜绝
      //   undefined / null 穿到监控器侧。
      const out = await this.attach({
        drained: payload.drained === true,
        recover: op === 'recover',
        reason: payload.reason == null ? '' : String(payload.reason),
        dirty_pages: payload.dirty_pages,
        observed_rev: payload.observed_rev,
      });
      if (this.attached) this.startHeartbeat();
      return out;
    }
    const host = await this.connect();
    if (!host) {
      const e = new Error('MONITOR_UNAVAILABLE: ' + (this.lastError || '未接入监控器'));
      e.code = 'MONITOR_UNAVAILABLE';
      throw e;
    }
    if (!this.attached && op !== 'page-status') {
      // 接管前必须先 attach(drained)。这里不做"自动 drained"的默认放行：
      // 没确认排空就 attach，等于让监控器在旧命令还在跑的时候放心发锁。
      const e = new Error('MONITOR_NOT_ATTACHED: 监控器尚未 attach(drained)');
      e.code = 'MONITOR_NOT_ATTACHED';
      throw e;
    }
    // 监控器按 task 隔离：除心跳/接管类操作外都必须带 task。
    //   task 由宿主从 workflow_state.json 读，模型无法伪造（也看不到）。
    let body = payload;
    // release / 收尾类操作：补上宿主保存的票（模型拿不到也不需要拿到）。
    if ((op === 'release' || op === 'cancel' || op === 'begin' || op === 'end' ||
         op === 'part-start' || op === 'part-saved' || op === 'part-failed') &&
        !body.ticket && body.room) {
      const t = this.tickets.get(String(body.room));
      if (t) body = Object.assign({}, body, { ticket: t });
    }
    if (NEEDS_TASK.has(op) && !body.task) {
      const task = this.currentTask();
      if (!task) {
        const e = new Error('TASK_UNKNOWN: 宿主读不到本任务的 task_id（workflow_state.json 缺失或未 select）');
        e.code = 'TASK_UNKNOWN';
        throw e;
      }
      body = Object.assign({}, body, { task });
    }
    if (op === 'audit' || op === 'page-status') {
      const current = this.currentTask();
      if (op === 'audit' && (!current || body.task !== current) ||
          op === 'page-status' && body.task && body.task !== current) {
        throw new Error('PAGE_TASK_SCOPE_MISMATCH');
      }
    }
    const out = await host.rpc(op, body, signal);
    if (op === 'release' && body.room) this.tickets.delete(String(body.room));
    return out;
  }

  /**
   * 读当前任务的 task_id。权威来源是 workflow_state.json（与门禁同一个文件），
   * 也就是教程第 2 步说的"本轮 task_id"。
   */
  currentTask() {
    try {
      const dir = this.stateDirFn();
      if (!dir) return null;
      const file = path.join(dir, 'workflow_state.json');
      if (!fs.existsSync(file)) return null;
      const st = JSON.parse(fs.readFileSync(file, 'utf8'));
      const tid = st && st.task_id;
      return tid ? String(tid) : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * 「申请 SW 使用权」的高层封装：request → （队首则 claim）。
   *
   * 为什么封装：监控器把它拆成两步（request 建票 / claim 领租约），
   * 因为 claim 必须由宿主决定"现在真的要用 SW 了才领"。但上层
   * （Python 的 permit 端点）只关心"能不能动"。这里把两步合成一次调用，
   * 队列/票据语义仍然完全由监控器持有。
   *
   * 返回 { state: 'reserved'|'queued', ticket, lease?, position? }
   */
  async acquire({ room, session, wait_s = 0 } = {}) {
    const dir = this.stateDirFn();
    const wf = stateRecord(dir, 'workflow_state.json');
    const supplied = isSuppliedDesign(wf);
    if (supplied) assignedRoom(dir, wf, session, room);
    const ticket = 'tk-' + randomUUID();
    const scope = { room, session: session || '', ticket, ...(supplied ? { task: wf.task_id } : {}) };
    let got = await this.call('request', {
      ...scope,
      timeout: Math.max(0, Math.min(Number(wait_s) || 0, 25)),
    });
    // 队首会立刻被预留；否则在队列里等。wait_s>0 时让监控器自己阻塞到
    // 有结论（最多 25 秒，适配器会自动续窗）。
    if (got.state === 'reserved' || got.state === 'claimed') {
      const claimed = await this.call('claim', scope);
      if (room) this.tickets.set(String(room), ticket);
      return { ticket, ...got, ...claimed, ...(supplied ? { binding: { ...scope, lease: claimed.lease } } : {}) };
    }
    if (room) this.tickets.set(String(room), ticket);
    return Object.assign({ ticket }, got);
  }

  /**
   * 本地状态摘要：给 mode_gate status / 设置页 / 看板降级用。
   * 绝不因为监控器不可达而抛错 —— 它本来就是用来看"为什么不可达"的。
   */
  async status() {
    const cfg = this.config() || {};
    const out = {
      ok: true,
      enabled: this.enabled(),
      attached: this.attached,
      url: cfg.url || null,
      epoch: (this.host && this.host.epoch) || null,
      connectedAt: this.startedAt || null,
      lastError: this.lastError || null,
    };
    if (!out.enabled) {
      out.hint = '未接入：缺少 ' + path.join(String(this.stateDirFn() || ''), CONFIG_NAME);
      return out;
    }
    try {
      const board = await this.call('board', {});
      out.pulse_alive = board.pulse_alive;
      out.quarantined = board.quarantined;
      out.task = board.task;
      out.revision = board.revision;
      out.summary = board.summary;
      out.sw = board.sw;
    } catch (e) {
      out.pulse_alive = false;
      out.error = String((e && e.message) || e);
      out.code = (e && e.code) || null;
      try {
        const url = new URL(cfg.url);
        if (url.protocol === 'http:' && url.hostname === '127.0.0.1') {
          const state = await portState(Number(url.port || 80));
          out.serviceDown = state === 'closed' || state === 'timeout';
          if (out.serviceDown) {
            out.detail = { code: out.code, error: out.error };
            out.code = 'MONITOR_SERVICE_DOWN';
            out.error = out.serviceHint = '监控器未启动或端口不可达。执行 python mode_gate.py sw-monitor start，'
              + '确认旧命令和 COM 操作排空后再执行 python mode_gate.py sw-monitor attach --drained。';
          }
        }
      } catch { /* 配置不合法时保留原始错误。 */ }
    }
    return out;
  }

  /**
   * 读取监控器诊断日志（POST /v1/diagnostics）。
   *
   * 降级码一览（本方法只会返回其中之一，从不抛错）。每一个都对应"面板该显示
   * 什么"，绝不与"没有日志"混为一谈：
   *   MONITOR_NOT_ENABLED        没有 sw_monitor.json（没接入监控器）
   *   MONITOR_UNAVAILABLE        配置在但连不上（监控器没启动 / 端口不通）
   *   MONITOR_NOT_ATTACHED       连上了但本地还没 attach(drained)
   *   DIAGNOSTICS_UNSUPPORTED    监控器是旧程序（没有 /v1/diagnostics）
   *   DIAGNOSTICS_CURSOR_INVALID 游标越界（恢复旧备份后常见 → 移回 0）
   *   DIAGNOSTICS_UNAVAILABLE    监控器读不到诊断表（数据库错误）
   *   TASK_UNKNOWN               监控器不认识宿主绑定的 task
   *   HOST_EPOCH                 epoch 变了（监控器重启）→ 需重新 attach
   * 宿主路由另有两码：MONITOR_BRIDGE_DOWN（桥没装配）、TASK_CHANGED（任务已切换）。
   *
   * 与 call() 的区别：call() 遇到不可达 / 未接管会【抛错】，让门禁立刻失败；
   * 这里反过来 —— 诊断日志本来就是用来看"为什么不通"的，所以把一切异常折叠成
   * 结构化降级 { ok:false, code, error, hint }，绝不抛。调用方（宿主路由 / 面板）
   * 据此显式显示"不可用 + 原因"，而不是"日志是空的"。
   *
   * @param {object} [opts]
   * @param {number} [opts.since_seq=0] 上一页的 next_since_seq
   * @param {number} [opts.limit=100]    1–500（监控器侧硬校验）
   * @param {string|null} [opts.task]    宿主绑定的任务；null = 只取全局事件
   */
  async readDiagnostics({ since_seq = 0, limit = 100, task = null } = {}) {
    const base = {
      ok: false,
      code: '',
      error: '',
      hint: '',
      scope: task ? 'task' : 'global',
      task: task || null,
      attached: this.attached,
      since_seq,
      limit,
      events: [],
      latest_seq: null,
      next_since_seq: since_seq,
      has_more: false,
      incomplete: false,
      observed_at: new Date().toISOString(),
    };
    if (!this.enabled()) {
      return Object.assign(base, {
        code: 'MONITOR_NOT_ENABLED',
        error: '未接入监控器（缺少 ' + CONFIG_NAME + '）',
        hint: '启动 DSH-SW-Monitor 后执行 python mode_gate.py sw-monitor attach --drained',
      });
    }
    try {
      await this.connect();
    } catch (e) {
      return Object.assign(base, {
        code: 'MONITOR_UNAVAILABLE',
        error: String((e && e.message) || e),
        hint: '监控器进程未启动或端口不通；诊断日志不可用，不代表没有日志',
      });
    }
    // 全局记录可在接管前读取；任务日志仍由监控器校验宿主 epoch。
    const payload = { since_seq, limit };
    if (task && this.attached) payload.task = task;
    try {
      const out = await this.host.rpc('diagnostics', payload, AbortSignal.timeout(2500));
      return Object.assign(base, {
        ok: true,
        events: Array.isArray(out && out.events) ? out.events : [],
        latest_seq: Number.isSafeInteger(out && out.latest_seq) ? out.latest_seq : null,
        next_since_seq: Number.isSafeInteger(out && out.next_since_seq)
          ? out.next_since_seq : since_seq,
        has_more: !!(out && out.has_more === true),
        incomplete: !!(out && out.incomplete === true),
        scope: payload.task ? 'task' : 'global',
        observed_at: new Date().toISOString(),
      });
    } catch (e) {
      const raw = String((e && (e.code || e.message)) || e);
      // 传输层失败（TransportError）没有 code，只有 message；业务拒绝则一定带 code
      //   （host-adapter.mjs 会把 result.error 挂到 error.code 上）。两者必须区分：
      //   "连不上"和"监控器说不行"是完全不同的处置方式。
      const rawCode = (e && e.code) || (/^[A-Z][A-Z0-9_]{2,}$/.test(raw) ? raw : '');
      let code = rawCode || 'MONITOR_UNAVAILABLE';
      let hint = '';
      if (!rawCode || code === 'MONITOR_UNREACHABLE') {
        code = 'MONITOR_UNAVAILABLE';
        hint = '监控器连接失败（进程已退出或端口不通）；这不是"没有日志"';
      } else if (code === 'UNKNOWN_OPERATION' || code === 'INVALID_ROUTE') {
        // 旧版监控器没有 /v1/diagnostics —— 迁移期间必然遇到。
        code = 'DIAGNOSTICS_UNSUPPORTED';
        hint = '监控器是旧版本（无 monitor_diagnostics 表）；升级后重启即开始记录';
      } else if (code === 'HOST_EPOCH') {
        this.attached = false;
        hint = '监控器已重启或换了宿主 epoch，需重新 attach(drained)';
      } else if (code === 'DIAGNOSTICS_CURSOR_INVALID') {
        hint = '游标超出范围（恢复旧备份后常见）；把 since_seq 移回 0 重新读取';
      } else if (code === 'DIAGNOSTICS_UNAVAILABLE') {
        hint = '监控器读不到诊断表（数据库错误）';
      } else if (!/^DIAGNOSTICS_/.test(code)) {
        hint = '监控器拒绝了这次读取（见 error）';
      }
      return Object.assign(base, {
        code,
        error: String((e && e.message) || e),
        hint,
        attached: this.attached,
      });
    }
  }

  /**
   * 挂一个"等待 SW 使用权"的 DSH 后台 job（图一的替换点）。
   * 返回 job id；job 正常结束（队首预留 / 失败 / 取消）。
   */
  startWaitLockJob(ctx, jobs, scope, owner) {
    if (!this.host) throw new Error('MONITOR_UNAVAILABLE');
    return this.host.startWaitJob(jobs, { owner, kind: 'wait-lock', payload: scope });
  }

  /**
   * 挂一个"等房间收尾"的 DSH 后台 job（主对话不再被 wait-rooms 卡住回合）。
   */
  startWaitRoomsJob(jobs, payload, owner) {
    if (!this.host) throw new Error('MONITOR_UNAVAILABLE');
    return this.host.startWaitJob(jobs, { owner, kind: 'wait-rooms', payload });
  }
}

/**
 * 生成一次命令 ID。宿主侧生成可以保证"未确认 begin 成功就不启动子进程"
 * （教程 §3.3：收到 begin 的回复不确定时，严禁启动命令）。
 */
export function newCommandId() {
  return randomUUID();
}
