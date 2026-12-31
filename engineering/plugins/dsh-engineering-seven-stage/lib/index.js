import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installExpertCards } from './expert-cards.js';

export const name = 'dsh-engineering-seven-stage';
export const inject = ['tools','agents','subagents','engineeringContextIsolation'];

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
  return {text, answers, ids: answers.map(a => a.id.trim())};
};
const directUser = agent => {
  const out = [],forms=new Map(),pending=new Map();
  for (const m of (agent.session.deriveMessages?.() ?? [])) {
    if (m.role === 'user' && m.source?.kind === 'user' && m.id) {
      const text = (m.content ?? []).filter(x => x && x.type === 'text')
        .map(x => x.text ?? '').join('\n');
      if (text.trim()) out.push({id: String(m.id), text, source: 'user'});
      continue;
    }
    if(m.role==='assistant'){
      for(const call of m.content??[]){
        if(call?.type!=='tool-call'||call.name!=='ask_user_question'||!call.id)continue;
        let request;
        try { request=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments; }
        catch { continue; }
        if(!Array.isArray(request?.questions))continue;
        forms.set(call.id,request.questions);
        for(const q of request.questions)if(q?.id)pending.set(q.id,call.id);
      }
      continue;
    }
    const asked = !m.isError && askAnswer(m);
    if (asked) {
      const questions=m.id&&m.source.callId===m.toolCallId?forms.get(m.toolCallId):undefined;
      if(questions)for(const id of asked.ids)if(pending.get(id)===m.toolCallId)pending.delete(id);
      out.push({id: String(m.id ?? m.toolCallId ?? ('ask-' + out.length)),
        text: asked.text, source: 'user-question', questionIds: asked.ids, taskId: m.taskId ?? m.source.taskId,
        toolCallId:m.toolCallId,questions,answers:asked.answers});
    }
  }
  // 同号重问被中断时，不能把上一次答复当作本次回执。
  if(pending.size)for(const row of out)if(row.questionIds?.some(id=>pending.has(id)))row.superseded=true;
  return out;
};

// 保留完整题意，仅兼容空白、句末标点和题尾括号注解。题中数字、否定词等不能改。
function sameQuestion(expected, actual) {
  const compact=s=>String(s??'').replace(/\s+/gu,'').replace(/[?？!！.。]+$/u,'');
  const base=compact(expected), shown=compact(actual);
  return !!base && (base===shown || shown.startsWith(base) &&
    /^[?？!！.。]*[(（][^()（）]+[)）]$/u.test(shown.slice(base.length)));
}

// 只认对真实宿主提问工具、且挂在本工单上的答复。
function engineeringAnswers(record, question, errors) {
  const {questions:asked,answers}=record;
  if (!asked) {
    errors.push({field:'toolCallId',expected:'ask_user_question',actual:record.toolCallId});
    return {};
  }
  return Object.fromEntries(question.items.flatMap(q=>{
    const mismatch=(field,expected,actual)=>{
      errors.push({key:q.key,id:q.id,field,expected,actual});
      return [];
    };
    const rows=asked.filter(item=>item?.id===q.id);
    if(rows.length!==1)return mismatch('id',q.id,asked.map(item=>item?.id));
    const [shown]=rows;
    if(!sameQuestion(q.question,shown.question))return mismatch('question',q.question,shown.question);
    if (answers.filter(a=>a.id===q.id).length!==1) return mismatch('answers.id',q.id,answers.map(a=>a.id));
    const answer=answers.find(a=>a.id===q.id);
    const options=shown.options;
    const labels=q.options?.map(o=>o.label)??[];
    const actual=Array.isArray(options)?options.map(o=>o?.label):[];
    if(labels.length!==actual.length || labels.some((label,i)=>label!==actual[i]))
      return mismatch('options.label',labels,actual);
    const custom=answer?.custom?.trim() ?? '';
    if (q.options) {
      // 跳过或补充说明均不等于同意外发。自填内容只保留在宿主回执里。
      if(question.kind==='research'&&(custom||!answer.selected.length))return [[q.key,labels.at(-1)]];
      if (question.scope && custom && !answer?.selected?.length)
        return [[q.key,custom]];
      if (custom || answer?.selected?.length!==1 || !labels.includes(answer.selected[0]))
        return mismatch('selected',labels,answer);
      return [[q.key,answer.selected[0]]];
    }
    if (!answer?.selected?.length && custom) return [[q.key,custom]];
    return mismatch('custom','非空文本',answer);
  }));
}

/** 该会话是否正被工程分析接管（UI 旧守卫据此让路）。 */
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
 * 【BUG-001 修复】解析顺序与 Python 侧 `_store.state_dir()` / `_root.py` 对齐：
 *   ① config.workflowFile / DSH_SEVEN_STAGE_WORKFLOW_FILE（部署方显式指定，即使文件不存在也认它）
 *   ② DSH_STATE_DIR/workflow_state.json（显式注入的权威状态目录，即使目录未 init）
 *   ③ 安装副本 tools 目录【实际存在时】：
 *        <DSH_HOME>/.agent-presets/engineering/tools、<DSH_HOME>/engineering/tools、
 *        <USERPROFILE>/.dsh/... 同上（与 _store._installed_tools_dir() 一致）
 *   ④ DSH_ENGINEERING_ROOT 推导的 tools/workflow_state.json
 *   ⑤ 安装副本 tools 不存在时，按 _root.py 的方式探测工程根：
 *        a) 本插件随包分发的 tools（从模块位置向上找含 mode_gate.py+workflow_gate.py 的 tools/）
 *        b) 从 process.cwd() 向上找 <dir>/engineering/tools 或 <dir>/tools（同样要求双指纹脚本）
 *   ⑥ 都找不到时回退到默认安装路径（保留可操作错误），而不是抛异常。
 *
 * 现场（BUG-001）：npm 包安装后 ~/.dsh/.agent-presets/engineering/tools 并不存在
 * （除非用户手动建 junction），而门禁 CLI 从仓库跑时把状态写在 <仓库>/engineering/tools。
 * 旧实现只列了 ③ 的默认路径且不检查目录存在 → 插件读不存在的文件报 ENOENT。
 * 注意：①② 是显式配置，绝不因"文件暂不存在"而跳过；③④⑤ 只在目录真实存在时采用，
 * 避免 Node 与 Python 各认一个目录造成状态分裂。
 */
function resolveWorkflowFile(config, nonEmpty) {
  const isAbs = v => typeof v === 'string' && isAbsolute(v);
  const isDir = d => { try { return !!d && existsSync(d); } catch { return false; } };
  // ① 显式指定文件
  const explicit = nonEmpty(config.workflowFile) || nonEmpty(process.env.DSH_SEVEN_STAGE_WORKFLOW_FILE);
  if (isAbs(explicit)) return explicit;
  // ② 显式状态目录
  const stateRoot = nonEmpty(process.env.DSH_STATE_DIR);
  if (isAbs(stateRoot)) return join(stateRoot, 'workflow_state.json');
  const home = nonEmpty(process.env.DSH_HOME)
    || (nonEmpty(process.env.USERPROFILE) ? join(process.env.USERPROFILE.trim(), '.dsh') : undefined)
    || (() => { try { return join(homedir(), '.dsh'); } catch { return undefined; } })();
  const userHome = nonEmpty(process.env.USERPROFILE) || nonEmpty(process.env.HOME);
  // ③ 安装副本 tools（目录真实存在才算）
  const installedCands = [];
  if (home) {
    installedCands.push(join(home, '.agent-presets', 'engineering', 'tools'));
    installedCands.push(join(home, 'engineering', 'tools'));
  }
  if (userHome) {
    installedCands.push(join(userHome, '.dsh', '.agent-presets', 'engineering', 'tools'));
    installedCands.push(join(userHome, '.dsh', 'engineering', 'tools'));
  }
  for (const d of installedCands) if (isDir(d)) return join(d, 'workflow_state.json');
  // ④ DSH_ENGINEERING_ROOT
  const envRoot = nonEmpty(process.env.DSH_ENGINEERING_ROOT);
  if (envRoot) {
    const r = isAbsolute(envRoot) ? envRoot : resolve(envRoot);
    const tools = r.replace(/[\\/]+$/, '').toLowerCase().endsWith('tools') ? r : join(r, 'tools');
    if (isDir(tools)) return join(tools, 'workflow_state.json');
  }
  // ⑤ 探测源码/仓库工程根（与 _root.py 相同的双指纹判据）
  // 先找已有状态。首次安装尚未 init 时，回退到含两个门禁脚本的随包目录，
  // 让插件与 Python _store 使用同一路径，不能回退到不存在的旧安装目录。
  const hasGates = dir => { try { return existsSync(join(dir, 'mode_gate.py')) && existsSync(join(dir, 'workflow_gate.py')); } catch { return false; } };
  const hasState = dir => { try { return existsSync(join(dir, 'workflow_state.json')); } catch { return false; } };
  let localTools;
  // a) 本插件随包分发的 tools（从模块位置向上）
  try {
    let d = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 8 && d; i++) {
      const cand = join(d, 'tools');
      if (!localTools && hasGates(cand)) localTools=cand;
      if (hasGates(cand) && hasState(cand)) return join(cand, 'workflow_state.json');
      const parent = dirname(d);
      if (parent === d) break;
      d = parent;
    }
  } catch {}
  // b) 从 cwd 向上：<dir>/engineering/tools 或 <dir>/tools
  try {
    let d = process.cwd();
    for (let i = 0; i < 24 && d; i++) {
      for (const cand of [join(d, 'engineering', 'tools'), join(d, 'tools')]) {
        if (!localTools && hasGates(cand)) localTools=cand;
        if (hasGates(cand) && hasState(cand)) return join(cand, 'workflow_state.json');
      }
      const parent = dirname(d);
      if (parent === d) break;
      d = parent;
    }
  } catch {}
  // 初次挂载早于 init 时，仅源码工程可先绑定本地 tools，不误选 npm 包的空目录。
  if (localTools) return join(localTools,'workflow_state.json');
  // ⑥ 默认安装路径（可能暂不存在 → 交给调用方报可操作错误）
  if (home) return join(home, '.agent-presets', 'engineering', 'tools', 'workflow_state.json');
  return undefined;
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

  const readWorkflow=()=>JSON.parse(readFileSync(workflowFile,'utf8').replace(/^\uFEFF/,''));
  function currentWorkflow(task) {
    const wf = readWorkflow();
    check(wf.task_id===task,'WRONG_DSH_WORKFLOW_TASK');
    check(!['1','3'].includes(wf.task_mode),'DIRECT_MODELING: 请按图或方案直接建模，无需启动工程分析');
    // 引擎标识保留 seven_v03 这个历史串：它是 workflow_state 里的【版本标记】，
    // 不是"七阶段引擎还在"的证据。改成新串会让所有已 init 的任务当场失效，
    // 当前任务仍以根会话身份绑定分析流程。
    check(wf.analysis_engine==='seven_v03' && wf.seven_stage_root_session_id,
      'WORKFLOW_EXPERT_CARDS_NOT_CONFIGURED');
    return wf;
  }

  // 【2026-12-25 第二轮 · BUG-05】capture 允许直接带 answers 时，无需再走 messages 取 messageId：
  //   主对话可把 ask_user_question 的答复原样经 dataJson.answers 传回，按与 engineeringAnswers
  //   相同的形状校验（逐题核对题面与选项）。显式 messageId 仍优先并保持原有行为。
  const answersFromPayload=(payload, question) => {
    const rows=Array.isArray(payload) ? payload : [];
    if(!rows.length) return {};
    return Object.fromEntries(question.items.flatMap(q=>{
      const hits=rows.filter(a=>a?.id===q.id);
      if(hits.length!==1) return [];
      const answer=hits[0];
      if(!q.options){
        const body=String(answer?.value ?? answer?.custom ?? (answer?.selected?.[0] ?? '')).trim();
        return body ? [[q.key, body]] : [];
      }
      const labels=q.options.map(o=>o.label);
      const selected=Array.isArray(answer?.selected) ? answer.selected : [];
      if(selected.length){
        if(selected.length!==1 || !labels.includes(selected[0])) return [];
        return [[q.key, selected[0]]];
      }
      // 与 engineeringAnswers 一致：带选项的题只有在允许自由填写的范围题里才接受 custom。
      if (!q.scope) return [];
      const custom=String(answer?.custom ?? answer?.value ?? '').trim();
      return custom ? [[q.key, custom]] : [];
    }));
  };
  const experts=installExpertCards(ctx,{stateDir,workflowFile,currentWorkflow,readWorkflow,actorOf,
    userMessages:directUser,answersOf:engineeringAnswers,message:msg,answersFromPayload,
    // 【2026-12-24 · OBS-006】透传步骤记忆的 inFlight 残留复位：宿主冷恢复时用于清理 DSH 异常停机遗留的
    //   inFlight:true（详见 expert-cards.js clearStaleInflight）。ctx 上的记忆服务可能是注入别名或
    //   ctx.get('engineeringStepMemory')，这里两者都兼容。
    clearStaleInflight: id => {
      try {
        const svc=ctx.engineeringStepMemory ?? ctx.get?.('engineeringStepMemory') ?? ctx.get?.('engineeringContextIsolation');
        return svc?.clearStaleInflight?.(id) === true;
      } catch { return false; }
    }});
  instances.add(experts);
  ctx.on('agent/turn-stopping', ({agent,turn}) => experts.afterTurn(agent,turn));
  // delivery=caller 的子会话不会向父级发送结束通知。按已落盘的真实回合判定失败和用户中止。
  ctx.on('session/event', (session,event) => experts.onSessionEvent(session,event));
  ctx.on('agent/disposed', ({agent}) => experts.onAgentStatus({agent,status:'disposed'}));
  // 【2026-12-20 · BUG-001 修复】记录子代理状态：回合被中断/异常后宿主会置 idle/error，
  //   若状态机仍停在 solving，dispatch/status 据此自动唤醒同一 worker 续跑。
  ctx.on('agent/status', payload => experts.onAgentStatus?.(payload));
  // 【2026-12-23 · BUG-006 修复】记录子代理回合失败码（EMPTY_RESPONSE 等）。宿主在回合因异常结束时
  //   不会触发 agent/turn-stopping，只发 agent/error 并把状态置 idle；不订阅它就识别不出空响应，
  //   插件会对同一坏会话反复唤醒直到上限。
  //   【2026-12-24 修复】异常回合结束时同样触发监控回调 onAgentError（内部会先 noteError 再按
  //   可退役失败码自动换人），不再只记录失败码等主对话下一次 dispatch。
  ctx.on('agent/error', payload => experts.onAgentError?.(payload));
  const dispose=()=>{ if (instances.delete(experts)) experts.dispose(); };
  ctx.on('dispose',dispose);
  return dispose;
}
