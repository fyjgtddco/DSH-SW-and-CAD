/**
 * turn-guard.js — 【BUG-A1 / A11 / A14 / B1 修复】收尾守卫的"可判定事实"层
 * ==========================================================================
 * 为什么单独一个文件：`lib/index.js` 曾被并行改动【整份覆盖】过两次
 *   （2026-11-07 现场：另一路 agent 用整份 write 重排代码块，本文件的改动连同
 *   语法一起被抹掉）。把"可判定的纯逻辑"放进来，只让 index.js 保留【一条 import
 *   + 几处一行调用】，冲突面从"几百行"降到"一行"，即便被覆盖也能在 30 秒内补回。
 *
 * 本模块只做判定，不做副作用（不 steer、不写盘、不起进程）：
 *   · A1  [WAITING] 终态的客观证据（不是"模型说在等"就信）
 *   · A11 总计子代理（analyst）身份判定，用于选对守卫文案
 *   · B1  未 settle 后台 job 的提示文案
 *
 * 任何读取失败一律返回"没有证据"/null，让调用方走【保守】分支：
 *   守卫宁可多拦一次，也不能被一句 [WAITING] 骗过去。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 「在等」的证据窗口：房间近 5 分钟内必须有过心跳/报告变化才算还没死。 */
export const WAIT_EVIDENCE_WINDOW_MS = 5 * 60 * 1000;

// ══════════════════════════════════════════════════════════════════════════
//  A11 · 总计子代理（analyst）身份 —— 守卫必须先判角色再选文案
// ══════════════════════════════════════════════════════════════════════════
// 现场（2026-11-07 会话 · 总计子代理 `d921be74`）：
//   `:497`/`:517` 守卫对它说"你是【建模/专项子代理】…请调 sw_bridge/room-report"，
//   而它已经完成 10/10 阶段、任务书明写"禁调 sw_bridge" → 空转 5 步、53 秒后才收工。
// 根因：守卫只有"主对话/子代理"两套文案，analyst 被算进了建模小屋。
// 身份来源（唯一权威）：mode2_flow.py analyst-bind 写进 mode2_plan.json 的
//   `plan.analyst.session_id`（见 mode2_flow.py:1263-1334）。
// 诊断位置：mode2_plan.json 与 mode_state 同目录层级 —— 优先 workflow_state.work_dir，
//   其次 toolsDir 本身、toolsDir/load_cases（mode2_flow._plan_dir 的默认落点）。
// 取不到 → 返回 {sessionId:null}，调用方【保守回退】建模小屋文案（宁可发错，
//   也不能因为读不到状态就不再拦）。

/** mode2_plan.json 的候选路径（按权威性排序，去重）。 */
export function hasStandaloneMarker(text, marker) {
  if (!text || !marker) return false;
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim() === marker) return true;
  }
  return false;
}

/** 读 JSON（失败/null 一律返回 null，绝不抛）。 */
export function readJsonSafe(p) {
  try {
    if (!p || !fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return null;
  }
}

export function planPathCandidates(toolsDir, workflowState) {
  const out = [];
  const push = (p) => { try { if (p && out.indexOf(p) < 0) out.push(p); } catch (e) {} };
  try {
    const wd = workflowState && workflowState.work_dir;
    if (wd) push(path.join(String(wd), 'mode2_plan.json'));
    if (toolsDir) {
      push(path.join(String(toolsDir), 'mode2_plan.json'));
      push(path.join(String(toolsDir), 'load_cases', 'mode2_plan.json'));
    }
  } catch (e) {}
  return out;
}

/**
 * 读 analyst 的 sessionId。
 * @returns {{sessionId:string|null, source:string, planPath:string|null, taskId:string|null}}
 */
export function readAnalystSessionId(toolsDir, workflowState) {
  for (const p of planPathCandidates(toolsDir, workflowState)) {
    const plan = readJsonSafe(p);
    if (!plan) continue;
    const a = plan.analyst;
    if (!a || typeof a !== 'object') continue;
    const sid = String(a.session_id || a.sessionId || '').trim();
    if (!sid) continue;
    return {
      sessionId: sid,
      source: 'mode2_plan.analyst.session_id',
      planPath: p,
      taskId: plan.task_id ? String(plan.task_id) : null,
    };
  }
  return { sessionId: null, source: 'unavailable', planPath: null, taskId: null };
}

/**
 * 该 agent 是不是总计子代理。
 * 判据：它的 sessionId / 父会话 id 与 mode2_plan.analyst.session_id 相等。
 * 只做【正向】判定：拿不到身份一律 false（回退建模小屋文案）。
 */
export function isAnalystAgent(agent, toolsDir, workflowState) {
  try {
    const info = readAnalystSessionId(toolsDir, workflowState);
    if (!info.sessionId) return { isAnalyst: false, info };
    const ids = [];
    if (agent && agent.id) ids.push(String(agent.id));
    if (agent && agent.sessionId) ids.push(String(agent.sessionId));
    if (agent && agent.session && agent.session.id) ids.push(String(agent.session.id));
    return { isAnalyst: ids.indexOf(info.sessionId) >= 0, info };
  } catch (e) {
    return { isAnalyst: false, info: { sessionId: null, source: 'error' } };
  }
}

// ══════════════════════════════════════════════════════════════════════════
//  A1 · 「在等」必须是代码可判的事实，不是模型说了算
// ══════════════════════════════════════════════════════════════════════════
// 用户要求原文：「判据必须是代码可判的，不是模型说什么就信什么」。
// 因此正文单独一行 [WAITING] 只是【必要条件】，还须命中至少一条客观证据：
//
//   ① 仍有 active 房间，且【近 5 分钟内心跳/报告有变化】
//      —— 为什么要求"有变化"：active 但半小时没动静的房间不是"在等"，是"卡住了"，
//         那种情况守卫必须继续催处置，绝不能被 [WAITING] 放过去。
//   ② 有未答的提问卡（人没答 → 模型除了等没有别的选择）
//   ③ workflow_state 挂了 pending / awaiting 标记（门禁侧的显式等待）
//   ④ 该会话仍有未 settle 的后台 job（b55576ac 那次"日志 0 字节但还在建"）
//
// 四条都拿不到 → waiting:false，守卫照旧 steer。

/** 只认【本轮任务】的房间（与 index.js detectTaskFinished 同一口径）。 */
export function activeRoomNamesOf(modeState, workflowState) {
  try {
    const rooms = (modeState && modeState.rooms) || {};
    const wfTid = (workflowState && workflowState.task_id) ? String(workflowState.task_id) : '';
    return Object.keys(rooms).filter((n) => {
      const rec = rooms[n] || {};
      if (!rec.active) return false;
      const rt = rec.task_id;
      if (!rt || !wfTid) return true;         // 无从判断 → 保守按本轮
      return String(rt) === wfTid;
    });
  } catch (e) {
    return [];
  }
}

/**
 * 房间"还在动"的证据：心跳文件或报告文件的 mtime 落在窗口内。
 * 文件名约定来自 mode_gate.py：heartbeats/<房间>.heartbeat、reports/<房间>.report.json
 * @returns {string[]} 形如 ["结构件:车架结构间.heartbeat", ...]
 */
export function roomActivityEvidence(toolsDir, roomNames, nowMs, windowMs) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const win = Number.isFinite(Number(windowMs)) ? Number(windowMs) : WAIT_EVIDENCE_WINDOW_MS;
  const seen = [];
  if (!toolsDir) return seen;
  for (const room of (Array.isArray(roomNames) ? roomNames : [])) {
    const name = String(room || '').trim();
    if (!name) continue;
    // 与 mode_gate._safe_room_name 对齐：保留中英文数字与 空格_-.
    const safe = name.replace(/[^\w\u4e00-\u9fa5 .:\-]/g, '').trim();
    if (!safe) continue;
    const cands = [
      path.join(String(toolsDir), 'heartbeats', safe + '.heartbeat'),
      path.join(String(toolsDir), 'reports', safe + '.report.json'),
    ];
    for (const p of cands) {
      try {
        if (!fs.existsSync(p)) continue;
        const st = fs.statSync(p);
        if ((now - st.mtimeMs) <= win) {
          seen.push(name + ':' + path.basename(p));
          break;
        }
      } catch (e) {}
    }
  }
  return seen;
}

/**
 * 汇总"在等"的客观证据。
 *
 * @param {object} o
 * @param {string} [o.toolsDir]        工程模式状态目录
 * @param {object} [o.modeState]       mode_state.json 内容
 * @param {object} [o.workflowState]   workflow_state.json 内容
 * @param {object} [o.analysisState]   当前根会话的专家卡任务状态
 * @param {number} [o.openQuestions]   未答提问卡数量
 * @param {number} [o.unsettledJobs]   未 settle 后台 job 数量
 * @param {number} [o.nowMs]           注入时钟（测试用）
 * @param {number} [o.windowMs]        证据窗口（测试用）
 * @returns {{waiting:boolean, evidence:string[]}}
 */
export function collectWaitingEvidence(o) {
  const opts = o || {};
  const evidence = [];
  try {
    const active = activeRoomNamesOf(opts.modeState, opts.workflowState);
    if (active.length) {
      const live = roomActivityEvidence(opts.toolsDir, active, opts.nowMs, opts.windowMs);
      if (live.length) {
        const mins = Math.round((Number.isFinite(Number(opts.windowMs))
          ? Number(opts.windowMs) : WAIT_EVIDENCE_WINDOW_MS) / 60000);
        evidence.push('active 房间 ' + active.length + ' 个，近 ' + mins
          + ' 分钟内有心跳/报告变化：' + live.slice(0, 4).join(','));
      }
    }
  } catch (e) {}

  try {
    const wf = opts.workflowState;
    if (wf?.analysis_entry === 'direct') {
      // 新任务沿用 context_asked 交接标识。只有本任务的实际提问能证明分析在等人。
      const state = opts.analysisState;
      if (state?.schema === 'dsh-expert-cards@1' && state.phase !== 'approved' &&
          state.taskId && state.taskId === wf.task_id && state.root && state.root === wf.seven_stage_root_session_id &&
          Array.isArray(state.question?.items) && state.question.items.length > 0) {
        evidence.push('工程分析有 ' + state.question.items.length + ' 个待答问题');
      }
    } else if (wf) {
      const pend = wf.pending || wf.pending_actions || wf.pending_stage;
      if (pend && (!Array.isArray(pend) || pend.length)) {
        evidence.push('workflow_state 有 pending 标记：'
          + (Array.isArray(pend) ? pend.length + ' 项' : String(pend).slice(0, 60)));
      }
      const awaiting = wf.awaiting || wf.waiting_for;
      if (awaiting) evidence.push('workflow_state awaiting=' + String(awaiting).slice(0, 60));
      // 历史任务仍按当时的门禁步骤判断等待状态。
      const WAIT_STEPS = ['depth_asked', 'context_asked', 'questions_asked', 'awaiting_answer'];
      const step = wf.step === undefined || wf.step === null ? '' : String(wf.step);
      if (WAIT_STEPS.indexOf(step) >= 0) {
        evidence.push('workflow_state step=' + step + '（门禁在等用户作答）');
      }
    }
  } catch (e) {}

  try {
    const n = Number(opts.unsettledJobs);
    if (Number.isFinite(n) && n > 0) evidence.push('该会话仍有 ' + n + ' 个后台 job 未 settle');
  } catch (e) {}

  try {
    const q = Number(opts.openQuestions);
    if (Number.isFinite(q) && q > 0) evidence.push('有 ' + q + ' 张未答的提问卡（等用户作答）');
  } catch (e) {}

  return { waiting: evidence.length > 0, evidence };
}

// ══════════════════════════════════════════════════════════════════════════
//  B1 · 未 settle 后台 job 的可读提示
// ══════════════════════════════════════════════════════════════════════════
/**
 * 把 pending 列表拍成一行人话：`有 2 个后台 job 未完成：run6.log 建模、pwsh-…`。
 * 名字缺失时退到 job id；id 也缺失时退到序号（绝不输出 undefined）。
 */
export function describePendingJobs(pending) {
  const list = Array.isArray(pending) ? pending.filter(Boolean) : [];
  if (!list.length) return '';
  const names = list.map((j, i) => {
    const label = j && (j.label || j.name);
    if (label) return String(label);
    const id = j && (j.id || j.jobId);
    if (id) return String(id);
    return '#' + (i + 1);
  });
  return '有 ' + list.length + ' 个后台 job 未完成：' + names.slice(0, 6).join('、')
    + (names.length > 6 ? ' 等' : '');
}
// ══════════════════════════════════════════════════════════════════════════
//  D · 专家卡接管的会话判定（旧收尾守卫据此让位）
// ══════════════════════════════════════════════════════════════════════════
// 【2026-12-18 修复】现场：工程分析 worker（基线 1.1/planner）在 request 等待真人作答期间
//   仍被旧收尾守卫当成「建模/专项子代理」反复 steer「你还没调工具，继续干活」，
//   这些消息经 subagents.prompt 进入模型上下文，与步骤记忆的隔离投影互相冲突，
//   最终模型只反复复述旧题并以 EMPTY_RESPONSE 失败。
//   根因：状态目录里的专家卡侧车文件名为 <taskId>.expert.json，而旧判定的文件名
//   正则只认 <taskId>.json → 专家卡接管判断永远为 false → 守卫从不让位。
//   这里把「文件名 + 成员命中」抽成纯函数（不读盘、不写盘）以便单测。
/** 专家卡侧车文件名：<taskId>.expert.json 或历史 <taskId>.json；禁止路径分隔符。 */
export function isExpertStateFilename(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,150}\.json$/.test(name);
}
/**
 * 会话 sid 是否正被某个未终结（phase !== approved）的专家卡任务接管。
 * 参数是已经解析好的任务状态对象数组（调用方负责读盘容错）。
 */
export function expertCardsOwnSession(states, sid) {
  const id = String(sid || '');
  if (!id) return false;
  for (const st of Array.isArray(states) ? states : []) {
    if (!st || typeof st !== 'object' || Array.isArray(st)) continue;
    if (st.schema !== 'dsh-expert-cards@1') continue;
    // 人工批准 = 分析已终结 → 插件不再管这批会话
    if (st.phase === 'approved') continue;
    if (String(st.root || '') === id) return true;
    // 接替后旧岗位已移出 workers，收到停止回执时仍属分析会话。
    if (st.workerSessions?.[id]?.id === id) return true;
    if (st.active && String(st.active.worker || '') === id) return true;
    if (Object.values(st.parallel?.tasks ?? {}).some(task =>
        task?.worker === id && ['running', 'closing', 'staged'].includes(task.status))) return true;
    const workers = st.workers && typeof st.workers === 'object' ? Object.values(st.workers) : [];
    if (workers.some(v => String(v) === id)) return true;
  }
  return false;
}
