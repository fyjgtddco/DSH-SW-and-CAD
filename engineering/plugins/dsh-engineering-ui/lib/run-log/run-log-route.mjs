/**
 * run-log-route.mjs — GET /dsh-engineering-ui/run-log 与两块同源静态资源
 * ==========================================================================
 * 为什么单独成文件而不是塞进 lib/index.js：
 *   ① index.js 已经 350KB+，再往里加一段"会话谱系 + 状态文件定位 + 版本核对"
 *      就彻底没法单测；
 *   ② 本模块只依赖注入进来的四个宿主原语（readSessionLog / listDescendants /
 *      stateDirCandidates），可以脱离宿主直接跑用例；
 *   ③ 宿主只负责"注册 + 传依赖"，业务判定全部在这里，与本仓库既有的
 *      lib/run-log/monitor-log-route.mjs 同一分层。
 *
 * 只读，永不写会话、不调工具、不注入提示词。数据来源就两处：
 *   · 宿主持久化会话日志（readSessionLog：open(id,'read') → read() → close()）；
 *   · 专家卡插件写的任务状态文件 <stateDir>/<taskId>.expert.json。
 *
 * 安全边界（与接入手册第 2 节一致）：
 *   · rootSessionId 只允许宿主 ID 口径（调用方传入 ID_RE），不做模糊匹配；
 *   · 子会话必须用 header.parentSession 沿父链回到该根，回不去的一律丢弃并提示；
 *   · 状态文件必须 schema 一致且 state.root === rootSessionId，否则忽略；
 *   · 下发摘要及子代理可见输出。模型推理、原始消息和工具调用参数不直接导出。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSnapshot, cardStatus, hasPendingQuestion, workflowStep } from './model.mjs';
import { isDirectWorkflow, isSuppliedDesign, readSessionWorkflow, projectWorkflowExecution } from './workflow-execution.mjs';

// 本文件所在目录（只有宿主侧会用到，浏览器那半走独立模块）。
// 用 try 包住：万一某处把本文件当 CJS 文本求值，import.meta 会抛，
// 那时退回空串 —— 静态资源路由降级成 404，而摘要路由完全不受影响。
let HERE = '';
try {
  HERE = path.dirname(fileURLToPath(import.meta.url));
} catch (e) {
  HERE = '';
}

// 【2026-12-10】只认专家卡侧车：七阶段状态 schema 已随引擎下线。
const STATE_SCHEMA = 'dsh-expert-cards@1';
// 一次最多读几个子会话：与接入手册 MAX_SESSIONS=24 相比刻意收紧，
// 因为本路由会被面板轮询，5 份日志（含 2MB 级的子会话）已经够重。
const MAX_CHILD_SESSIONS = 12;
const MAX_LIMIT = 1000;
const DEFAULT_LIMIT = 300;
const STEPS_CACHE_MS = 30000;

/**
 * 在途请求去重表：key → Promise<snapshot>。
 *
 * 为什么需要：面板每 2.5s 轮询一次，而拼一份摘要要冷读根会话 + 最多 12 个子会话
 * （实测 5 个会话约 400ms）。同一根会话被两个标签页/两个面板同时打开时，
 * 不去重就会把同一份重活叠着干。这里只合并【同时在飞】的相同请求，
 * 不缓存结果 —— 下一次轮询仍然读到最新落盘事件，不会看到过期数据。
 */
const inFlight = new Map();

const ASSET_TYPES = {
  'view.mjs': 'text/javascript; charset=utf-8',
  'view.css': 'text/css; charset=utf-8',
};

/** 读同目录下的静态资源（浏览器半的 view.mjs / view.css）。 */
export function readRunLogAsset(name) {
  if (!HERE || !Object.hasOwn(ASSET_TYPES, name)) return null;
  try {
    return fs.readFileSync(path.join(HERE, name), 'utf8');
  } catch (e) {
    return null;
  }
}

/** 同源静态资源路由（与摘要路由同一套 guardRoute 访问范围，由宿主包裹）。 */
export function createRunLogAssetHandler(name) {
  const type = ASSET_TYPES[name];
  if (!type) throw new Error('run-log: unknown asset ' + name);
  return async function runLogAssetHandler(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try { res.setHeader('allow', 'GET, HEAD'); } catch (e) {}
      res.statusCode = 405;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end('GET only');
      return;
    }
    const text = readRunLogAsset(name);
    res.statusCode = text == null ? 404 : 200;
    res.setHeader('content-type', text == null ? 'text/plain; charset=utf-8' : type);
    // 面板是 dev 期热改的，不做长缓存；nost敏感性 = 资源本身是插件源码。
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    res.end(req.method === 'HEAD' ? undefined : (text == null ? 'not found' : text));
  };
}

const safeJson = (file) => {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (e) {
    return null;
  }
};

const mtimeOf = (file) => {
  try { return fs.statSync(file).mtimeMs; } catch (e) { return 0; }
};


// 【2026-12-10 · 七阶段下线】七阶段（63 小步 / steps.json）已整体删除，
// 分析路径只剩专家卡：
//   · 有 <taskId>.expert.json → 展示需求、选卡审核、求解和签核。
//   · 没有侧车 → 明确返回"尚未开始分析"，不再回退任何按步号投影的旧路径。

// 只向界面传递卡号、标题和依据状态。匹配词里可能含有用户原话。
const cardLayers=['基础原则','按需设计'];
function recallSummary(state) {
  // 【2026-12-25 第三批 · BUG-03】主状态文件只保留 recall 摘要（examples 置空、omitted:true），
  //   完整候选元数据外置在 <taskId>.expert.payload.json；这里按需合并，界面展示不受影响。
  let recorded=state.cardPlan?.recall ?? state.active?.packet?.recall;
  let projectPlanRecall=false;
  if(state.cardPlan?.recallRef==='payload') projectPlanRecall=true;
  else if(state.active?.packet?.recallRef==='payload' && !state.cardPlan?.recall) projectPlanRecall=true;
  if(projectPlanRecall && typeof state.__payloadRecall==='undefined' && typeof state.__payloadFile==='string'){
    try {
      const raw=fs.readFileSync(state.__payloadFile,'utf8');
      const p=JSON.parse(raw);
      state.__payloadRecall=p?.cardPlanRecall ?? p?.packetCardPlanRecall ?? p?.packetRecall ?? null;
    } catch { state.__payloadRecall=null; }
  }
  if(Array.isArray(state.__payloadRecall) && (!Array.isArray(recorded) || recorded.every(g=>g?.omitted))) recorded=state.__payloadRecall;
  if(!Array.isArray(recorded)) return [];
  return cardLayers.map(layer=>{
    const group=recorded.find(g=>g?.layer===layer);
    return {layer,count:group?.count ?? 0,examples:(group?.examples ?? []).map(({id,title,reason})=>({id,title,reason}))};
  });
}

async function recallDetails(state) {
  const groups=recallSummary(state);
  const b=state.baseline;
  if (b?.frozen && state.cardPlan?.recall && groups.some(g=>g.count>g.examples.length)) {
    try {
      const {recallForDisplay}=await import('../../../dsh-engineering-seven-stage/lib/card-library/catalog.js');
      const all=recallForDisplay({...b.frozen,inputs:b.inputs,scopeFirst:state.scopeFirst,expandCards:state.expandCards,modelScope:state.modelScope});
      for(const group of groups){
        const full=all.find(g=>g.layer===group.layer);
        if(full?.count!==group.count || full.examples.length!==group.count ||
           !group.examples.every((c,i)=>full.examples[i]?.id===c.id)) continue;
        group.examples=full.examples.map(({id,title,reason})=>({id,title,reason}));
        group.replayed=true;
      }
    } catch { /* 卡包不可用时仍可展示当时实际存档的样例。 */ }
  }
  return groups;
}

export function projectEngineeringWorkflow(state) {
  if (state?.schema==='dsh-expert-cards@1') {
    const cards=Array.isArray(state.cards) ? state.cards : [];
    const project=state.analysisKind==='project';
    const routed=project && state.routingVersion===2;
    const active=state.active?.identity??state.pendingClose?.identity;
    const currentId=workflowStep(state);
    const finished=state.phase==='approved';
    const hasStartup=!!state.startupApproval;
    const waiting=hasPendingQuestion(state);
    const row=(id,title,status,outputs=[],detail)=>({id,title,status,outputs,detail});
    const currentStatus=waiting?'waiting':state.phase==='returned'?'revisit':
      ['paused','blocked','dispatch_failed'].includes(state.phase)||state.active?.userStopped?'blocked':'active';
    const here=id=>currentId===id?currentStatus:'pending';
    const route=state.route?.parameters;
    const settlingRoute=state.pendingClose?.identity?.cardId==='route';
    const choosing=routed&&(!hasStartup||currentId==='2.1'&&!settlingRoute);
    const previous=!!(choosing&&route?.selected?.length);
    const chosen=choosing?route?.selected:state.chosenCards??route?.selected;
    const plan=state.cardPlan;
    const required=new Set(route?.required??[...(previous?[]:plan?.selected??[]).map(c=>c.id),...(previous?[]:plan?.requiredReview??[])]);
    const selected=new Map((chosen??[]).map(c=>[c.id,c]));
    if(!choosing&&!chosen)for(const c of cards)if(!project||c.expertCard)selected.set(c.id,{...c.expertCard,id:c.id,title:c.problem});
    const picks=[...selected.values()].map(c=>{
      const item=cards.find(t=>t.id===c.id);
      const ent=state.enterpriseChecks?.[c.id];
      const mandatory=required.has(c.id);
      const tag=mandatory?'必选':c.review?'补选':'选用';
      return {cardId:c.id,title:c.title||item?.problem||c.id,layer:c.layer??item?.expertCard?.layer,
        mandatory,tag,why:c.why||item?.expertCard?.reason||'历史记录未写明理由',
        source:ent?.choice==='采用企业卡'?[ent.card?.doc,ent.card?.version].filter(Boolean).join(' '):''};
    });
    const recall=recallSummary(state);
    const excluded=(previous?route?.excluded:plan?.excluded??route?.excluded)??[];
    const pending=(previous?route?.pending:plan?.pending??route?.pending)??[];
    const layers=cardLayers.slice();
    if(picks.some(c=>!layers.includes(c.layer)))layers.push('未记录层级');
    const issued=!!(state.route||!routed&&cards.length)&&!choosing;
    const audit=state.designAudit?.parameters;
    const audited=issued&&(state.fourRoles?audit?.verdict==='pass'&&active?.cardId!=='dsh-design-audit':true);
    const confirmed=audited&&(state.flowVersion!==3||!!state.executionPlan);
    const reviewFailed=audit?.verdict==='return'||!!(choosing&&state.designFeedback);
    const version=state.route?.identity?.baselineVersion;
    const note=previous?'重排中，以下为上次签发'+(version?'（v'+version+'）':'')+'的清单。'+
      (state.designFeedback?.gaps??[]).join('；'):route?.noMatchReason?'专项资料缺口 · '+route.noMatchReason:'';
    const summary=(previous?'重排中 · 上版 ':!issued?'待选卡':picks.length?'已选 ':'无选卡记录')+
      (picks.length?picks.length+' 张':'')+(issued&&state.fourRoles?(confirmed?' · 已核定':reviewFailed?' · 退回':' · 审核中'):'');
    const steps2=[
      row('2.1','全库检索与专家卡选择',issued&&!settlingRoute?'complete':here('2.1'),[],
        [note,'召回 '+recall.reduce((n,g)=>n+g.count,0)+' 张（含已选）','排除 '+excluded.length+' 张','待核 '+pending.length+' 张'].filter(Boolean).join(' · ')),
      ...cardLayers.map((layer,i)=>row('2.'+(i+2),layer+'卡清单',issued?'complete':'pending')),
      row('2.4','Design · 方案审核',reviewFailed?'revisit':audited?'complete':here('2.4'),[],
        reviewFailed?(audit?.gaps??state.designFeedback?.gaps??[]).join('；'):
          audit?Object.entries(audit.findings??{}).map(([key,value])=>key+' · '+value).join(' ｜ '):
          state.fourRoles?'相关性、完整性、必要性、专业性、组合合理性':'历史流程未单列审核'),
      row('2.5','总控核定卡片组合、依赖与执行顺序',confirmed?'complete':here('2.5'),[],
        confirmed?'已核定 '+cards.length+' 道工程题，按依赖执行。':'审核通过后核定执行计划。')
    ];
    const steps3=cards.map((task,i)=>{
      const id='3.'+(i+1);
      const result=state.results?.[task.id];
      const status=currentId===id?here(id):cardStatus(state,task.id);
      const outputs=(task.outputs??[]).map(f=>{
        const p=result?.parameters?.[f.key]??state.mathResults?.[task.id]?.parameters?.values?.[f.key];
        if(typeof p?.value==='number')return f.key+' = '+p.value+(!p.unit||['1','text'].includes(p.unit)?'':' '+p.unit);
        if(typeof p?.value==='string')return f.key+' = '+p.value.slice(0,150);
        if(f.key==='cadSpec'&&p?.value?.parts)return 'CAD 规格 · '+p.value.parts.length+' 件';
        if(f.key==='rooms'&&Array.isArray(p?.value))return '建模房间 · '+p.value.length+' 间';
        return f.key;
      });
      const drafts=(state.coding??[]).filter(b=>b.parameters.sources.includes(task.id)).flatMap(b=>b.parameters.scripts);
      const deps=[...new Set((task.dependencies??[]).map(d=>cards.findIndex(c=>c.id===d.cardId)).filter(n=>n>=0).map(n=>'3.'+(n+1)))];
      const role=currentId===id?state.active?.role??task.role:task.role;
      const slot=state.parallel?.tasks?.[task.id];
      const request=(state.parallel?.support??state.deferredSupport)?.find(r=>r.target===task.id);
      const reason=request?'等待局部修正 · '+request.reason:slot?.active?.userStopped?'已暂停，等待手动继续':
        slot?.runtime?.stepLimit?.error??(currentId===id?state.lastError||state.question?.items?.map(q=>q.question).join('；'):null);
      const detail=[({math:'Math',design:'Design',coding:'Coding',programmer:'计算',analyst:'比较'})[role],
        deps.length?'依赖 '+deps.join('、'):'',state.mathResults?.[task.id]?'Math 已归档':'',
        ...drafts.map(d=>d.part+(d.op==='manual'?' 需单独建模':' SW 初版已编写')),
        state.independentReview?.parameters?.issues?.find(x=>x.problemId===task.id)?.reason,reason].filter(Boolean).join(' · ');
      return row(id,task.problem||task.id,status,outputs,detail);
    });
    const passed=state.independentReview?.parameters?.verdict==='pass'&&!state.pendingClose;
    const returned=state.independentReview?.parameters?.verdict==='return';
    const stages=[
      {id:1,title:'设计需求确认',steps:[row('1.1','确认用途、工况、限制和验收目标',hasStartup?'complete':here('1.1'))]},
      {id:2,title:'专家卡选择与方案审核',summary,steps:steps2,previous,note,recall,picks,layers,
        excluded:excluded.map(({id,why})=>({id,why})),pending:pending.map(({id,why})=>({id,why}))},
      {id:3,title:project?'机械设计与计算':'按卡求解',steps:steps3,emptyText:'待总控核定执行计划。'},
      {id:4,title:project?'独立复核与人工批准':'人工审核',steps:project?[
        row('4.1','Systems · 独立复核整体方案和冻结基线',returned?'revisit':passed||finished?'complete':here('4.1')),
        row('4.2','真人批准当前版本',finished?'complete':state.phase==='returned'&&passed?'revisit':here('4.2'))
      ]:[row('4.1','历史人工审核',finished?'complete':state.phase==='returned'?'revisit':['ready_for_review','final_review'].includes(state.phase)?'waiting':'pending')]}
    ];
    const current=stages.flatMap(g=>g.steps).find(r=>r.id===currentId);
    return {ok:true,expert:true,analysisKind:state.analysisKind,phase:finished?'ready':state.phase,
      taskId:state.taskId,revision:Number(state.baselineVersion),analysisError:state.lastError,
      completed:cards.filter(c=>cardStatus(state,c.id)==='complete').length,total:cards.length,
      current:current?{id:currentId,title:state.active?.packet?.problem||current.title,waiting,
        ...(state.rounds?{round:state.rounds.used,limit:state.rounds.limit}:{})}:null,stages};
  }
  // 没有专家卡侧车 = 本任务还没开始分析（或只跑了旧引擎的遗留状态）。
  // 这里【不再】回退任何"按步号投影"的路径：没有第二种分析引擎了。
  return { ok: true, expert: false, phase: null, taskId: null, current: null,
    completed: 0, total: 0, stages: [], analysisError: null };
}

/**
 * 按"离当前部署越近越权威"的顺序找该根会话的专家卡状态文件。
 * @returns {{state:object|null, file:string|null, dir:string|null, stale:string[]}}
 */
function findState(rootSessionId, dirs, taskId) {
  const stale = [];
  let best = null;
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) continue;
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { continue; }
    for (const name of names) {
      // 专家卡侧车的文件名是 <taskId>.expert.json —— 任务 ID 本身不含点，
      // 所以这里必须显式允许中间的 .expert 段，否则永远扫不到侧车。
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}(?:\.expert)?\.json$/.test(name)) continue;
      const file = path.join(dir, name);
      const state = safeJson(file);
      if (!state || state.schema !== STATE_SCHEMA) continue;
      if (String(state.root || '') !== rootSessionId || (taskId && state.taskId !== taskId)) {
        if (state.taskId && !stale.includes(String(state.taskId))) stale.push(String(state.taskId));
        continue;
      }
      const at = mtimeOf(file);
      if (!best || at > best.at) best = { state, file, dir, at };
    }
    // 命中即停：优先级高的目录里已经有本根会话的状态，就不再去低优先级目录里找
    // （与 findToolsDir 的"认哪个目录就只认那个目录"口径一致，避免跨部署串数据）。
    if (best) break;
  }
  return { state: best ? best.state : null, file: best ? best.file : null,
    dir: best ? best.dir : null, mtime: best ? best.at : 0, stale };
}

/**
 * @param {object} deps
 * @param {(id:string)=>Promise<{header:object,events:Array,inheritedEventCount?:number}|null>} deps.readSessionLog
 * @param {(rootId:string)=>Promise<Array<object>>} deps.listDescendants
 * @param {()=>string[]} deps.stateDirCandidates 七阶段状态目录候选（绝对路径，按优先级）
 * @param {(id:string)=>boolean} [deps.isLiveSession] 该会话此刻是否还在宿主里跑
 * @param {(req:any)=>URLSearchParams} deps.queryOf
 * @param {(res:any,status:number,body:any)=>void} deps.send
 * @param {(msg:string)=>void} [deps.warn]
 * @param {RegExp} [deps.idRe] 宿主会话 ID 口径（默认与 index.js 的 ID_RE 同源）
 */
export function createRunLogHandler(deps) {
  const {
    readSessionLog, listDescendants, stateDirCandidates,
    isLiveSession, childMonitor, workflowFile, readMonitorBoard, queryOf, send, warn, idRe,
  } = deps || {};
  const ID = idRe instanceof RegExp ? idRe : /^[A-Za-z0-9_.:-]{1,128}$/;
  const note = typeof warn === 'function' ? warn : () => {};

  if (typeof readSessionLog !== 'function' || typeof listDescendants !== 'function' ||
      typeof send !== 'function' || typeof queryOf !== 'function') {
    throw new TypeError('run-log: readSessionLog / listDescendants / queryOf / send 均为必需');
  }
  const stateDirs = typeof stateDirCandidates === 'function' ? stateDirCandidates : () => [];

  return async function runLogHandler(req, res) {
    if (req.method !== 'GET') {
      try { res.setHeader('allow', 'GET'); } catch (e) {}
      return send(res, 405, { ok: false, error: 'GET only' });
    }
    const q = queryOf(req);
    const rootSessionId = String((q && q.get ? q.get('rootSessionId') : '') || '').trim();
    if (!ID.test(rootSessionId)) {
      return send(res, 400, { ok: false, error: 'bad rootSessionId' });
    }
    if (q.get('view') === 'workflow') {
      const file = workflowFile?.();
      const wf = readSessionWorkflow(file, rootSessionId);
      if (isDirectWorkflow(wf) || isSuppliedDesign(wf)) {
        if (q.get('recall') === '1') return send(res, 409, { ok: false, error: '任务已变化，请刷新流程。' });
        const board = isSuppliedDesign(wf) && ['user_selected', 'finished'].includes(wf.step) && readMonitorBoard
          ? await readMonitorBoard(wf.task_id).catch(() => null) : null;
        const latest = readSessionWorkflow(file, rootSessionId);
        if (latest?.task_id !== wf.task_id) return send(res, 409, { ok: false, error: '任务已变化，请刷新流程。' });
        res.setHeader?.('cache-control', 'no-store');
        return send(res, 200, { ...projectEngineeringWorkflow(null), taskId: wf.task_id,
          execution: projectWorkflowExecution(file, latest, null, board) });
      }
      let { state } = findState(rootSessionId, stateDirs(), wf?.task_id);
      if (wf && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(wf.task_id)) {
        for (const dir of stateDirs()) {
          try {
            const candidate=JSON.parse(fs.readFileSync(path.join(dir,wf.task_id+'.expert.json'),'utf8'));
            if (candidate.schema==='dsh-expert-cards@1' && candidate.root===rootSessionId
                && candidate.taskId===wf.task_id) {
              // 【2026-12-25 第三批 · BUG-03】附带 payload 伴随文件路径，recallSummary 可按需读取完整候选。
              state={...candidate,__payloadFile:path.join(dir,wf.task_id+'.expert.payload.json')};
              break;
            }
          } catch { /* A missing sidecar is normal for an earlier analysis. */ }
        }
      }
      if(q.get('recall')==='1'){
        if(!state || state.taskId!==q.get('taskId') || String(state.baselineVersion)!==q.get('revision'))
          return send(res,409,{ok:false,error:'任务版本已变化，请刷新流程。'});
        return send(res,200,{ok:true,groups:await recallDetails(state)});
      }
      const analysis = projectEngineeringWorkflow(state);
      const handedOff = wf && (['user_selected', 'finished'].includes(wf.step) || analysis.phase === 'ready');
      const board = handedOff && readMonitorBoard ? await readMonitorBoard(wf.task_id).catch(() => null) : null;
      const latest = readSessionWorkflow(file, rootSessionId);
      const execution = projectWorkflowExecution(file, latest?.task_id === wf?.task_id ? latest : null,
        analysis.expert ? analysis : state, board);
      try { res.setHeader('cache-control', 'no-store'); } catch (e) {}
      return send(res, 200, { ...analysis, ok: true,
        taskId: wf?.task_id ?? analysis.taskId ?? null, execution });
    }
    const download = String((q.get && q.get('download')) || '') === '1';
    const rawLimit = Number((q.get && q.get('limit')) || DEFAULT_LIMIT);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(MAX_LIMIT, Math.max(1, Math.trunc(rawLimit)))
      : DEFAULT_LIMIT;

    // 轮询请求按「根会话 + limit」合并：面板每 2.5s 一次，而拼一份摘要要冷读
    //   根会话 + 最多 12 个子会话（实测 5 个会话约 400ms）。两个标签页同时开
    //   同一个任务时不去重就会把同一份重活叠着干。
    //   ⚠️ 只合并【同时在飞】的请求，不缓存结果 —— 下一次轮询仍然读到最新落盘
    //      事件；串行的两次请求各读一次，绝不会看到过期快照。
    //   download=1 不参与合并：那是一次性的大活，也不该被 300 条的轮询"搭便车"。
    const pendingKey = rootSessionId + '|' + limit;
    let snapshot;
    try {
      if (!download) {
        const shared = inFlight.get(pendingKey);
        if (shared) {
          snapshot = await shared;
        } else {
          const task = compose();
          inFlight.set(pendingKey, task);
          try {
            snapshot = await task;
          } finally {
            inFlight.delete(pendingKey);
          }
        }
      } else {
        snapshot = await compose();
      }
    } catch (error) {
      const status = (error && error.httpStatus) || 503;
      // 响应体只给固定提示，具体原因进宿主诊断日志（可能含路径与会话 ID）。
      note('run-log 组装失败：' + String((error && error.message) || error));
      return send(res, status, (error && error.httpBody)
        || { ok: false, error: '运行日志暂时不可读' });
    }
    try {
      res.setHeader('cache-control', 'no-store');
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('cross-origin-resource-policy', 'same-origin');
    } catch (e) {}
    return send(res, 200, snapshot);

    /** 取数 + 组装。可判定的失败抛带 httpStatus 的错误，由上面的 catch 统一回。 */
    async function compose() {
      const warnings = [];
      const fail = (httpStatus, httpBody) => {
        const err = new Error(httpBody.error);
        err.httpStatus = httpStatus;
        err.httpBody = httpBody;
        return err;
      };
      let root = null;
      try {
        root = await readSessionLog(rootSessionId);
      } catch (e) {
        root = null;
      }
      if (!root || !root.header || !root.header.id) {
        throw fail(404, { ok: false, error: '会话日志不可读' });
      }
      if (String(root.header.id) !== rootSessionId) {
        throw fail(404, { ok: false, error: '会话日志与会话 ID 不匹配' });
      }
      // 根会话才是谱系的起点：拿子会话当根会把"别人那段"当成本任务（串数据）。
      if (root.header.parentSession) {
        throw fail(400, { ok: false, error: '该会话不是根会话' });
      }
      const rootEvents = Array.isArray(root.events) ? root.events : [];
      if (!rootEvents.length) {
        warnings.push('根会话只取得元数据，日志正文暂不可读。');
      }
      const sessions = [{
        header: root.header,
        events: rootEvents,
        inheritedEventCount: Number(root.inheritedEventCount) || 0,
      }];

      // ── 子会话：先按宿主名册取候选，再用 header.parentSession 沿父链回根 ──
      const monitor = childMonitor?.status(rootSessionId) ?? null;
      const tracked = new Set([...(monitor?.active ?? []), ...(monitor?.collecting ?? []).map(row => row.id)]);
      let rows = [];
      try {
        rows = await listDescendants(rootSessionId);
      } catch (e) {
        warnings.push('子代理名册暂不可读。');
      }
      try { rows = [...rows, ...(await childMonitor?.archives(rootSessionId) ?? [])]; }
      catch (error) { warnings.push('CHILD_RUN_ARCHIVE_LIST_FAILED · ' + (error.code || error.name)); }
      rows = [...[...tracked].map(id => ({ id, kind: 'child' })), ...rows];
      const childIds = [];
      for (const row of Array.isArray(rows) ? rows : []) {
        const cid = String((row && row.id) || '');
        if (!cid || cid === rootSessionId || childIds.includes(cid)) continue;
        if (row && row.kind && row.kind !== 'child') continue;
        if (!ID.test(cid)) continue;
        if (!download && !childMonitor && childIds.length >= MAX_CHILD_SESSIONS) {
          warnings.push('子会话数量超过 ' + MAX_CHILD_SESSIONS + ' 个，时间线可能不完整。');
          break;
        }
        childIds.push(cid);
      }
      for (const cid of childIds) {
        let archive = null;
        try { archive = await childMonitor?.readArchive(rootSessionId, cid); }
        catch (error) { warnings.push('CHILD_RUN_ARCHIVE_READ_FAILED · ' + cid + ' · ' + (error.code || error.name)); }
        if (archive && !archive.pending && !tracked.has(cid)) {
          sessions.push(archive);
          continue;
        }
        let log = null;
        try { log = await readSessionLog(cid); } catch (e) { log = null; }
        if (archive && (!log?.complete || !log.events.length)) {
          sessions.push(archive);
          continue;
        }
        if (!log || !log.header || String(log.header.id || '') !== cid) {
          warnings.push('子会话日志暂未取得：' + cid);
          continue;
        }
        sessions.push({
          header: log.header,
          events: Array.isArray(log.events) ? log.events : [],
          inheritedEventCount: Number(log.inheritedEventCount) || 0,
        });
      }
      const parentOf = new Map(sessions.map((s) => [String(s.header.id),
        s.header.parentSession ? String(s.header.parentSession) : null]));
      const onChain = (sid) => {
        const seen = new Set([sid]);
        let cur = parentOf.get(sid) ?? null;
        while (cur) {
          if (cur === rootSessionId) return true;
          if (seen.has(cur)) return false;
          seen.add(cur);
          cur = parentOf.get(cur) ?? null;
        }
        return false;
      };
      const kept = [];
      for (const s of sessions) {
        const sid = String(s.header.id);
        if (sid === rootSessionId || onChain(sid)) kept.push(s);
        else warnings.push('已忽略不属于该根会话的子会话日志：' + sid);
      }

      const file = workflowFile?.();
      const wf = readSessionWorkflow(file, rootSessionId);
      const roomRun = isSuppliedDesign(wf) ? projectWorkflowExecution(file, wf).roomRun : null;
      // ── 七阶段状态：schema + 根会话归属都要对得上 ─────────────────────
      let found = { state: null, file: null, dir: null, mtime: 0, stale: [] };
      try {
        if (!roomRun) found = findState(rootSessionId, stateDirs());
      } catch (e) {
        found = { state: null, file: null, dir: null, mtime: 0, stale: [] };
      }
      if (!roomRun && !found.state) {
        warnings.push(found.stale.length
          ? '状态目录里的任务不属于当前根会话（' + found.stale.slice(0, 3).join('、') + '），已忽略。'
          : '未找到该根会话的七阶段状态文件，阶段信息改取工具回执。');
      }

      // 【2026-12-10】七阶段 steps.json 已删除：不再补步号，面板只用专家卡阶段。

      let mode = 'history';
      try {
        if (childMonitor ? tracked.size > 0
          : typeof isLiveSession === 'function' && isLiveSession(rootSessionId)) mode = 'live';
      } catch (e) {
        mode = 'history';
      }

      return buildSnapshot({
        rootSessionId,
        sessions: kept,
        roomRun,
        state: found.state,
        steps: null,
        mode,
        warnings,
        observedAt: Date.now(),
        limit,
        includeAll: download,
        monitor,
      });
    }
  };
}
