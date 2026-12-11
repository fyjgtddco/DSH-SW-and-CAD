import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { installExpertCards } from './expert-cards.js';

export const name = 'dsh-engineering-seven-stage';
export const inject = ['tools','agents','subagents'];

// ══ 【2026-12-10 · 七阶段下线】═══════════════════════════════════════════════
// 现场：门禁走到第 3 步（provide_context 之后）同时返回两条分析路径 ——
//   「先 subagent_fork 总计子代理 + attach/launch 跑 63 小步」和
//   「engineering_analysis_step start 走专家卡」。
// 用户口径：删掉七阶段的所有代码，只保留专家卡。
//
// 本文件现在是【专家卡专用宿主】：
//   · 只注册一个工具 engineering_analysis_step（见 expert-cards.js）；
//   · 不再有 flow.js 状态机、steps.json 模板、attach/launch/bind 握手、
//     SEVEN_STAGE_TOOL_GATE 与 63 小步的任何概念；
//   · 包名与 preset 行保持 dsh-engineering-seven-stage（部署路径不变），
//     但对外语义只剩「专家卡分析」。
//
// 保留的三样东西，都不是七阶段代码：
//   ① 状态目录解析（<workflow 目录>/seven_stage）—— 专家卡侧车
//      <taskId>.expert.json 就落在那里，Python 读闸与 UI 面板按同一口径找它；
//   ② workflow_state 读取（task_id / analysis_engine / 真实根会话）；
//   ③ agent/created 钩子 —— 专家卡执行子代理在首次模型请求前 enroll+activate。
// ══════════════════════════════════════════════════════════════════════════

const instances = new Set();
const actorOf = agent => {
  const id = agent?.session?.id;
  if (!id) return null;
  const h = agent.session.header ?? {};
  const parent = h.parentSession ?? agent.parentSession ?? agent.parentId ?? null;
  if (!parent && Number(agent.delegationDepth ?? h.delegationDepth ?? 0) > 0) return null;
  return { id:String(id), parent:parent ? String(parent) : null };
};

const check = (yes, code) => { if(!yes) throw Error(code); };

// ══ 真人原话采集（capture 的唯一来源）═════════════════════════════════════
// 只收两种形状，别的一概不认：
//   ① role:'user' + source.kind:'user' —— 真人直接输入的纯文本；
//   ② ask_user_question 的结构化答案 —— role:'tool'，content 是一段
//      {answers:[{id,selected[],custom?}]}。
// 为什么不放宽到"任意 tool result"：那样模型自己写的工具输出也会被当成
//   真人原话，而 capture 的全部意义就是"只认宿主给的事实"。
const ASK_MAX_ITEMS = 64;
const askAnswer = m => {
  if (m?.role !== 'tool') return null;
  if (m?.source?.kind !== 'tool') return null;
  const raw = (m.content ?? []).filter(x => x && x.type === 'text')
    .map(x => x.text ?? '').join('').trim();
  if (!raw || raw.length > 60_000) return null;
  let json;
  try { json = JSON.parse(raw); } catch { return null; }
  const answers = json?.answers;
  if (!Array.isArray(answers) || !answers.length || answers.length > ASK_MAX_ITEMS) return null;
  if (!answers.every(a => a && typeof a === 'object'
      && typeof a.id === 'string' && a.id.trim()
      && Array.isArray(a.selected) && a.selected.every(s => typeof s === 'string')
      && (a.custom === undefined || typeof a.custom === 'string'))) return null;
  const text = answers.map(a => {
    const pick = (a.selected ?? []).map(s => String(s).trim()).filter(Boolean).join('、');
    const custom = String(a.custom ?? '').trim();
    const body = pick && custom ? pick + ' / ' + custom : (pick || custom);
    return '[' + a.id.trim() + '] ' + (body || '（用户跳过该题）');
  }).join('\n');
  return {text, ids: answers.map(a => a.id.trim())};
};
const directUser = agent => {
  const out = [];
  for (const m of (agent.session.deriveMessages?.() ?? [])) {
    if (m.role === 'user' && m.source?.kind === 'user' && m.id) {
      const text = (m.content ?? []).filter(x => x && x.type === 'text')
        .map(x => x.text ?? '').join('\n');
      if (text.trim()) out.push({id: String(m.id), text, source: 'user'});
      continue;
    }
    const asked = askAnswer(m);
    if (asked) {
      out.push({id: String(m.id ?? m.toolCallId ?? ('ask-' + out.length)),
        text: asked.text, source: 'user-question', questionIds: asked.ids,
        toolCallId: m.toolCallId ? String(m.toolCallId) : undefined});
    }
  }
  return out;
};

// 只认"对真实宿主提问工具、且挂在本工单上的答复"。
function engineeringAnswers(agent, record, question) {
  const messages = agent.session.deriveMessages?.() ?? [];
  const toolResult = messages.find(m=>m.id===record.id && m.role==='tool' && m.isError!==true);
  const callId = toolResult?.toolCallId;
  const call = callId && messages.flatMap(m=>m.role==='assistant' ? (m.content ?? []) : [])
    .find(b=>b.type==='tool-call' && b.id===callId && b.name==='ask_user_question');
  if (!call || toolResult.source?.callId!==callId) return {};
  let request, response;
  try {
    request=typeof call.arguments==='string' ? JSON.parse(call.arguments) : call.arguments;
    response=JSON.parse(toolResult.content.filter(b=>b.type==='text').map(b=>b.text).join(''));
  } catch { return {}; }
  const asked = new Map((Array.isArray(request?.questions) ? request.questions : []).map(x=>[x.id,x]));
  const answers = Array.isArray(response?.answers) ? response.answers : [];
  return Object.fromEntries(question.items.filter(q=>asked.get(q.id)?.question===q.question).flatMap(q=>{
    const answer=answers.find(a=>a.id===q.id);
    if (typeof answer?.custom==='string' && answer.custom.trim()) return [[q.key,answer.custom.trim()]];
    const options=asked.get(q.id).options ?? [];
    if (!question.designIntake && answer?.selected?.length && Array.isArray(options) &&
      answer.selected.every(label=>options.some(option=>option.label===label)))
      return [[q.key,answer.selected.join('、')]];
    return [];
  }));
}

/** 该会话是否正被专家卡分析接管（UI 旧守卫据此让路）。 */
export function activeExpertCards(agent) {
  const a = actorOf(agent);
  return a ? [...instances].map(f=>f.belongs(a.id)).find(Boolean) ?? null : null;
}
/** 兼容旧调用名：外部若仍按七阶段名字探测，行为等价于 activeExpertCards。 */
export const activeSevenStage = activeExpertCards;

export async function apply(ctx, config = {}) {
  const {createUserMessage}=await import('@deepseek-ai/dsh-llm');
  return install(ctx, config, createUserMessage);
}

/**
 * 解析 workflowFile —— **零配置也要能挂载成功**。
 *
 * 背景（2026-11-18 事故）：原来这里只认显式配置，没配就抛
 * SET_ABSOLUTE_SEVEN_STAGE_PATHS，把整个 engineering preset 拖垮，
 * 表现为 webserver: duplicate exact route "/dsh-engineering-ui/agents"。
 *
 * 候选顺序（第一个【绝对路径】胜出，不按"文件是否存在"重排）：
 *   ① config.workflowFile / DSH_SEVEN_STAGE_WORKFLOW_FILE（部署方显式指定）
 *   ② DSH_STATE_DIR/workflow_state.json（宿主注入的权威状态目录）
 *   ③ <DSH_HOME>/.agent-presets/engineering/tools/workflow_state.json
 *      —— 与 Python 侧 _store.state_dir() 的默认落点完全一致
 *   ④ <USERPROFILE>/.dsh/... 同上（DSH_HOME 没注入时的兜底）
 */
function resolveWorkflowFile(config, nonEmpty) {
  const cands = [];
  cands.push(nonEmpty(config.workflowFile));
  cands.push(nonEmpty(process.env.DSH_SEVEN_STAGE_WORKFLOW_FILE));
  const home = nonEmpty(process.env.DSH_HOME)
    || (nonEmpty(process.env.USERPROFILE) ? join(process.env.USERPROFILE.trim(), '.dsh') : undefined)
    || (() => { try { return join(homedir(), '.dsh'); } catch { return undefined; } })();
  const stateRoot = nonEmpty(process.env.DSH_STATE_DIR);
  if (stateRoot) cands.push(join(stateRoot, 'workflow_state.json'));
  if (home) cands.push(join(home, '.agent-presets', 'engineering', 'tools', 'workflow_state.json'));
  const abs = cands.filter(v => typeof v === 'string' && isAbsolute(v));
  // ⚠️ 【不要】按"文件是否存在"重排候选。
  //   踩过的坑：显式注入的 DSH_STATE_DIR 指向一个还没 init 过的目录（首次运行），
  //   而 ~/.dsh/... 下恰好有上一次任务留下的 workflow_state.json ——
  //   一旦按存在性挑，就会挑到【别人那次任务】的状态文件，
  //   于是 Node 写 A 目录、Python 读 B 目录，凭证永远对不上。
  return abs.length ? abs[0] : undefined;
}

/**
 * 降级挂载：配置不全时【不抛异常、不注册任何钩子】，
 * 只登记一个"永远返回可操作错误"的工具。
 *
 * 为什么必须这么做：install() 抛异常会让整个 engineering preset 组合挂载失败，
 * 宿主重建组合时会把已经 apply 过的其它插件（dsh-engineering-ui）再 apply 一次，
 * 于是 "/dsh-engineering-ui/agents" 这类精确路由重复注册 → 工程模式直接打不开。
 * 一个可选的分析能力不该有这个连坐面。
 */
function installDisabled(ctx, msg, missing, stateDir, workflowFile) {
  const why = [];
  if (missing.includes('stateDir'))
    why.push('stateDir 未配置：请设置绝对路径 DSH_SEVEN_STAGE_STATE_DIR'
      + '（或 DSH_SEVEN_STAGE_WORKFLOW_FILE，会推出同级 seven_stage/）');
  if (missing.includes('workflowFile'))
    why.push('workflowFile 未配置：请设置绝对路径 DSH_SEVEN_STAGE_WORKFLOW_FILE'
      + '（指向当前 profile 的 workflow_state.json）');
  if (missing.includes('hostContract'))
    why.push('宿主契约不完整：本插件需要 tools / agents / subagents 注入'
      + '（tools.register、subagents.startActivation、subagents.prompt、agents.get）');
  const text = '工程分析插件【未启用】。' + why.join('；')
    + '。其余工程模式功能不受影响。';
  try { ctx.logger?.warn?.('[expert-cards] ' + text); } catch {}

  if (typeof ctx.tools?.register !== 'function') return;
  ctx.tools.register({
    name: 'engineering_analysis_step',
    description: '工程分析（当前未启用：' + (missing.join(', ') || '未配置') + '）。',
    parameters: { type: 'object', additionalProperties: false, required: ['taskId', 'action'],
      properties: {
        taskId: { type: 'string', description: '根任务的 workflow_state.task_id' },
        action: { type: 'string', description: '（当前未启用）' },
        dataJson: { type: 'string', description: '（当前未启用）' },
      } },
    output: { schema: { type: 'object', required: ['text'], additionalProperties: false,
      properties: { text: { type: 'string' } } },
      render: (_args, r) => [{ type: 'text', text: r.text }] },
    isConcurrencySafe: () => false,
    async execute() {
      return { text: JSON.stringify({
        ok: false, code: 'EXPERT_CARDS_NOT_CONFIGURED', error: text,
        missing, stateDir: stateDir ?? null, workflowFile: workflowFile ?? null,
        how: [
          '在启动 DSH 前设置（同一个进程、同一个 profile）：',
          '  $env:DSH_SEVEN_STAGE_WORKFLOW_FILE = "<绝对路径>\\workflow_state.json"',
          '  # 可选：$env:DSH_SEVEN_STAGE_STATE_DIR = "<绝对路径>"（不设则用同级 seven_stage/）',
          '然后【完全退出并重开 DSH】。',
        ],
      }) };
    },
  });
}

/** 供回归测试断言 Node 与 Python 解析出的路径逐字相等（不要在生产逻辑里依赖它）。 */
export function resolvePaths(config = {}) {
  const nonEmpty = v => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const workflowFile = resolveWorkflowFile(config, nonEmpty);
  const stateDir = nonEmpty(config.stateDir)
    ?? nonEmpty(process.env.DSH_SEVEN_STAGE_STATE_DIR)
    ?? (typeof workflowFile === 'string' && isAbsolute(workflowFile)
        ? join(dirname(workflowFile), 'seven_stage') : undefined);
  return { workflowFile, stateDir,
    workflowFileExists: !!(workflowFile && existsSync(workflowFile)) };
}

export function install(ctx, config, createUserMessage) {
  const msg = text => createUserMessage({
    content:[{type:'text',text}], source:{kind:'plugin:dsh-engineering-seven-stage'}
  });
  // ⚠️ 这里必须用 || 而不是 ??：preset 里空值会以【空串】传进来，
  //   ?? 只挡 null/undefined，空串会穿过去变成"看起来配了、其实没配"。
  const nonEmpty = v => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const workflowFile = resolveWorkflowFile(config, nonEmpty);
  // 状态目录的来源顺序必须与 Python 侧 expert_stage_gate.state_dir_for() 逐字一致，
  // 否则会出现"插件写了、门禁读不到"的错配（本仓库反复踩过的坑）：
  //   ① 显式配置（config.stateDir 或 DSH_SEVEN_STAGE_STATE_DIR）
  //   ② dirname(workflowFile)/seven_stage
  // 任务隔离靠文件名 <task_id>.expert.json（task_id 全局唯一）。
  const stateDir = nonEmpty(config.stateDir)
    ?? nonEmpty(process.env.DSH_SEVEN_STAGE_STATE_DIR)
    ?? (typeof workflowFile==='string' && isAbsolute(workflowFile)
        ? join(dirname(workflowFile), 'seven_stage') : undefined);

  // ══ 【2026-11-18 事故修复】装不上时【绝不能抛异常】══════════════════════
  // 现场：DSH 报
  //     webserver: duplicate exact route "/dsh-engineering-ui/agents"
  // 根因不是工程 UI 插件本身，而是【本行】：
  //   环境变量没配 → install() 抛 SET_ABSOLUTE_SEVEN_STAGE_PATHS →
  //     整个 preset 组合挂载失败 → 宿主重建组合 →
  //     已经 apply 过的 dsh-engineering-ui 被【第二次】apply →
  //     ctx.webServer.register(PREFIX + '/agents') 撞上精确路由重名。
  const missing = [];
  if (typeof stateDir !== 'string' || !isAbsolute(stateDir)) missing.push('stateDir');
  if (typeof workflowFile !== 'string' || !isAbsolute(workflowFile)) missing.push('workflowFile');
  if (typeof ctx.tools?.register !== 'function'
      || typeof ctx.subagents?.startActivation !== 'function'
      || typeof ctx.subagents?.prompt !== 'function'
      || typeof ctx.agents?.get !== 'function') missing.push('hostContract');

  if (missing.length) return installDisabled(ctx, msg, missing, stateDir, workflowFile);

  function currentWorkflow(task) {
    const wf = JSON.parse(readFileSync(workflowFile,'utf8').replace(/^\uFEFF/,''));
    check(wf.task_id===task,'WRONG_DSH_WORKFLOW_TASK');
    // 引擎标识保留 seven_v03 这个历史串：它是 workflow_state 里的【版本标记】，
    // 不是"七阶段引擎还在"的证据。改成新串会让所有已 init 的任务当场失效，
    // 而分析路径早已只剩专家卡（见 index.js 顶部说明）。
    check(wf.analysis_engine==='seven_v03' && wf.seven_stage_root_session_id,
      'WORKFLOW_EXPERT_CARDS_NOT_CONFIGURED');
    return wf;
  }

  const experts=installExpertCards(ctx,{stateDir,currentWorkflow,actorOf,
    userMessages:directUser,answersOf:engineeringAnswers,message:msg});
  instances.add(experts);
  ctx.on('agent/turn-stopping', ({agent}) => experts.afterTurn(agent));
  ctx.on('dispose', () => { instances.delete(experts); });
  return experts.dispose;
}
