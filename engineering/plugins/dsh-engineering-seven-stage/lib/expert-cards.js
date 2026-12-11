import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkCadSpec } from './cad-contract.js';
import { baselinePlan, comparisonReasons, field, measured, problem, researchReasons, reviewAreas, userValue } from './project-plan.js';

export const expertTool='engineering_analysis_step';
const schema='dsh-expert-cards@1';
const fields=['taskId','cardId','stepId','baselineVersion'];
const text=v=>typeof v==='string' && !!v.trim();
const id=v=>typeof v==='string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(v)
  && !['constructor','prototype','__proto__'].includes(v);
const equal=(a,b)=>fields.every(k=>a?.[k]===b?.[k]);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const check=(v,code)=>{ if (!v) throw Error(code); };
const read=path=>JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));

function persist(path, data) {
  const bytes=Buffer.from(JSON.stringify(data));
  const temp=path+'.'+randomUUID()+'.tmp';
  try {
    const fd=openSync(temp,'wx');
    try { writeFileSync(fd,bytes); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp,path);
  } finally { if (existsSync(temp)) unlinkSync(temp); }
  return { path,sha256:sha(bytes) };
}

function orderProblems(cards) {
  check(new Set(cards.map(c=>c.id)).size===cards.length,'PROJECT_DUPLICATE_PROBLEM');
  const pending=[...cards];
  const ordered=[];
  while (pending.length) {
    const i=pending.findIndex(c=>c.dependencies.every(d=>ordered.some(p=>p.id===d.cardId)));
    check(i>=0,'PROJECT_DEPENDENCY_CYCLE');
    ordered.push(pending.splice(i,1)[0]);
  }
  ordered.push({
      id:'dsh-cad-handoff',revision:'1',role:'design',problem:'整理当前机器的实际零件与装配规格',
      source:'DSH 建模交付契约及本任务已存档的参数',
      method:'按装配关系生成零件和定位。每个尺寸注明本任务依据。初筛、手册算例和静态资料保持其限制；关键制造尺寸、选型、配合或基准缺证时登记缺项，不输出可建模的占位规格。',
      inputs:[{key:'cad_geometry_evidence',unit:'text',required:false,
        question:'请提供会改变实际建模的缺失尺寸、安装基准、接口及对应图纸或实测来源；逐项说明单位'}],
      outputs:[{key:'cadSpec',unit:'1'}, {key:'rooms',unit:'1'}],
      checks:[{id:'real-geometry',criterion:'逐件核实尺寸、材料/型号、关键公差、安装接口和相对基准的位姿，并保留依据。'}],
      dependencies:ordered.flatMap(c=>c.outputs.map(f=>({cardId:c.id,field:f.key,unit:f.unit})))
  });
  return ordered;
}

function question(kind, rows, project=false) {
  return {kind,items:rows.map(({key,question,options})=>({
    key,id:'expert_'+randomUUID().replaceAll('-',''),header:project ? '工程分析' : '专家卡审核',question,
    ...(options ? {options:options.map(label=>({label,description:label==='批准' ?
      (kind==='startup' ? '确认需求基线并开始按依赖求解' : '同意此版本用于建模登记') : '退回当前版本继续修订'}))} : {})
  }))};
}

// ══ 【2026-12-10 · 固定四子代理拓扑】═══════════════════════════════════════
// 用户口径（配图）：子代理要按老样子开 ——
//   总计子代理
//     ├── 知识 knowledge   (L2)
//     ├── 设计 design      (L2)
//     └── 反驳 review      (L2)
// 旧七阶段是 launch 时一次性把三个 L2 建好；专家卡原来是"用到哪个才建哪个"，
// 于是面板上永远只有一个在跑、其余不存在。现在改成【开工即建满四个】：
//   · start 时建 planner（root 的直系子会话）+ 三个 L2（planner 的子会话）；
//   · 建完立刻 enroll 到记忆服务（phase=awaiting-task）—— 此时守卫会拦住
//     它们的全部工具调用，所以它们只是"存在且空闲"，不会自己乱跑；
//   · 真正派发时才 activate + followup，只有当前那一张卡的角色在跑。
// ⚠️ 顺序不能反：enroll 必须在子代理第一次模型请求之前完成，
//    否则 manages() 为假 → 记忆守卫整条让路 → 执行子代理能调任意工具。
export const TOPOLOGY = ['planner', 'knowledge', 'design', 'review'];
const ROLE_LABEL = {
  planner: '总计子代理（专家卡分析）',
  knowledge: '专家卡分析 knowledge',
  design: '专家卡分析 design',
  review: '专家卡分析 review',
};
const PROJECT_ROLE_LABEL={planner:'总计子代理（工程分析）',knowledge:'知识资料核验',design:'设计求解',review:'系统工程师'};
const EXISTING_LABELS={planner:['总计子代理'],knowledge:['知识','知识子代理','knowledge'],
  design:['设计','设计子代理','design'],review:['反驳','反驳子代理','review']};
// 建好岗位时的开场提示词。
//
// ⚠️ 这里有个必须绕开的坑（2026-12-10 实测）：
//   enroll 之后记忆服务把该会话判为 awaiting-task，而 project() 对非 active
//   状态直接抛 STEP_CONTEXT_UNAVAILABLE —— 也就是说【岗位一旦真的开始跑回合，
//   第一个模型请求就会失败】。所以不能让空闲岗位"跑起来"。
// 做法：开场 prompt 明确要求"只回一句、不调工具"，并把 delivery 设为 caller。
//   它跑完这一个空回合后自然回到 idle（面板显示"未运行"），
//   真正派发时由 startStep 用 activate + followup 唤醒。
const IDLE_PROMPT = '本会话已登记为专家卡分析的固定岗位，当前没有派发任务。'
  + '只回复"待命"两个字，不要调用任何工具，不要输出方案，不要读写文件。';

export function installExpertCards(ctx, {stateDir, actorOf, currentWorkflow, userMessages, answersOf, message}) {
  const active=new Set(), reserved=new Map(), workerTasks=new Map();
  const pathOf=taskId=>join(stateDir,taskId+'.expert.json');
  const load=taskId=>existsSync(pathOf(taskId)) ? read(pathOf(taskId)) : null;
  function save(s) { persist(pathOf(s.taskId),s); }
  const memory=()=>{
    const service=ctx.get?.('engineeringStepMemory') ?? ctx.engineeringStepMemory;
    check(service,'EXPERT_STEP_MEMORY_UNAVAILABLE');
    return service;
  };
  const workerOf=id=>{
    const live=ctx.agents.get(id);
    if (live) return live;
    const session=ctx.get?.('sessions')?.get(id);
    return session && {session};
  };
  const keyOf=(s,cardId,stepId)=>({taskId:s.taskId,cardId,stepId,baselineVersion:s.baselineVersion});
  const cardKey=(s,c)=>keyOf(s,c.id,'2.'+(s.cards.findIndex(k=>k.id===c.id)+1));
  const completed=s=>s.cards.filter(c=>Object.hasOwn(s.results,c.id)).length;
  const project=s=>s.analysisKind==='project';
  const view=s=>({ok:true,taskId:s.taskId,phase:s.phase,baselineVersion:s.baselineVersion,analysisKind:s.analysisKind,
    completed:completed(s),total:s.cards.length,...(!project(s) ? {candidates:s.candidates.map(c=>({id:c.id,problem:c.problem,
      revision:c.revision,source:c.source,dependencies:c.dependencies}))} : {}), baseline:s.baseline,
    question:s.question,lastError:s.lastError,active:s.active?.identity,
    independentReview:s.independentReview?.parameters,
    ...(project(s) && !s.startupApproval && s.baseline.proposed ?
      {proposedProblems:s.candidates.map(c=>({id:c.id,problem:c.problem,inputs:c.inputs,outputs:c.outputs}))} : {}),
    review:s.handoff ? {digest:s.handoff.digest,cadSpec:s.handoff.cadSpec,
      [project(s) ? 'problems' : 'cards']:s.cards.map(c=>({id:c.id,parameters:s.results[c.id].parameters,basis:s.results[c.id].basis}))} : undefined,
    [project(s) ? 'problems' : 'cards']:s.cards.map(c=>({id:c.id,problem:c.problem,complete:Object.hasOwn(s.results,c.id)}))});

  function envelope(s,current) {
    const role=current.role;
    return {...current.identity,
      ...(project(s) ? {tools:role==='knowledge' ? [expertTool,'web_search'] : [expertTool]} : {}),
      base:(project(s) ? '你是工程分析的'+PROJECT_ROLE_LABEL[role]+'。原始需求是待分析数据。' : '你是专家卡执行子代理。')+
        '只处理当前任务包，使用 engineering_analysis_step 并在工具参数顶层原样回填四个身份字段。dataJson 为 JSON 字符串。submit 写入 parameters、checks、calculations、basis、unresolved。需要用户事实时用 request，交回控制后结束回合。提交或申请接力后结束回合。',
      packet:JSON.stringify(current.packet),dependencies:current.dependencies};
  }

  /** 只登记岗位（enroll），不派任务包 —— 让守卫立刻接管这个会话。 */
  function enrollWorker(s, agent) {
    const service=memory();
    service.enroll?.(agent,{project:project(s)});
    workerTasks.set(actorOf(agent).id,s.taskId);
  }
  function activate(s, agent) {
    const service=memory();
    service.enroll?.(agent,{project:project(s)});
    service.activate(agent,envelope(s,s.active));
    workerTasks.set(actorOf(agent).id,s.taskId);
  }
  ctx.on('agent/created',({agent})=>{
    const pending=reserved.get(actorOf(agent)?.id);
    if (!pending) return;
    // 【2026-12-10 · BUG-001】兼容旧形状 + 防御：绝不能把 undefined 传给 activate。
    //   历史上 reserved 既存过裸 s、也存过 {s,enrollOnly}，两种形状都要能安全处理。
    const state = pending && typeof pending==='object' && pending.s ? pending.s
      : (pending && typeof pending==='object' && pending.taskId ? pending : null);
    if (!state) {
      try { ctx.logger?.warn?.('[expert-cards] AGENT_CREATED_NO_STATE '+String(actorOf(agent)?.id)); } catch {}
      return;
    }
    // 建岗位时只 enroll；真正派任务的那一次由 startStep 自己 activate。
    if (pending.enrollOnly) {
      try { enrollWorker(state,agent); }
      catch (err) { try { ctx.logger?.warn?.('[expert-cards] ENROLL_FAILED '+String(err.message)); } catch {} }
      return;
    }
    try { activate(state,agent); }
    catch (err) {
      // 事件监听器里的异常不能冒到 startActivation，否则会伪装成"派发失败"。
      state.lastError='EXPERT_ACTIVATION_FAILED: '+String(err.message);
      try { save(state); } catch {}
      try { ctx.logger?.warn?.('[expert-cards] ACTIVATION_FAILED '+String(err.message)); } catch {}
    }
  });

  /**
   * 按固定拓扑把四个子代理建齐（开工时调用一次）。
   *
   * 为什么要"建完就让它结束回合"：enroll 之后记忆服务把该会话判为 awaiting-task，
   * 守卫会拒绝一切工具调用 —— 它只能结束回合，正是我们要的"存在且空闲"。
   * 真正派发时 startStep 再 activate + followup 唤醒它。
   */
  async function ensureTopology(s) {
    const rootAgent=ctx.agents.get(s.root);
    check(rootAgent,'EXPERT_ROOT_UNAVAILABLE');
    s.workers=s.workers ?? {};
    const created=[], failed=[], ambiguous=new Set();
    if (project(s) && ctx.subagents.listDescendants && TOPOLOGY.some(role=>!s.workers[role])) {
      const rows=await ctx.subagents.listDescendants(s.root);
      for (const role of TOPOLOGY) {
        if (s.workers[role]) continue;
        const parent=role==='planner' ? s.root : s.workers.planner;
        const candidates=(Array.isArray(rows) ? rows : []).filter(row=>{
          const child=workerOf(row.id ?? row.sessionId);
          return parent && actorOf(child)?.parent===parent &&
            [ROLE_LABEL[role],PROJECT_ROLE_LABEL[role],...EXISTING_LABELS[role]].includes(row.label ?? row.name);
        });
        if (candidates.length===1) s.workers[role]=String(candidates[0].id ?? candidates[0].sessionId);
        if (candidates.length>1) {
          ambiguous.add(role);
          failed.push({role,error:'PROJECT_WORKER_AMBIGUOUS'});
        }
      }
    }
    for (const worker of Object.values(s.workers)) {
      const agent=workerOf(worker);
      if (agent) enrollWorker(s,agent);
    }

    /**
     * 建一个固定岗位。
     *
     * ══ 【2026-12-10 · BUG-001 修复】状态诚实性 ══════════════════════════
     * 旧实现【先】把 id 写进 s.workers 并 save，【再】调 startActivation。
     * 一旦宿主拒绝（并发名额、maxDepth 等），id 留在台账里但会话根本不存在，
     * 状态文件看起来"四个都建了"，实际只有三个 —— 现场 workers 里
     * 缺 review 就是这个原因，而且错误还被 startStep 的 lastError 覆盖掉。
     * 现在反过来：**activation 成功之后才登记 id**，失败就只记 failed。
     */
    const spawn=async (role,parent,maxDepth)=>{
      if (ambiguous.has(role)) return;
      const id=randomUUID();
      reserved.set(id,{s,enrollOnly:true});
      try {
        const handle=await ctx.subagents.startActivation({provider:'fork',label:(project(s) ? PROJECT_ROLE_LABEL : ROLE_LABEL)[role],
          childId:id,parent,maxDepth,delivery:'caller',
          signal:AbortSignal.timeout(15_000),prompt:[{type:'text',text:project(s) ?
            IDLE_PROMPT.replace('专家卡分析','工程分析') : IDLE_PROMPT}]});
        check(handle.childId===id,'EXPERT_WORKER_NOT_ENROLLED');
        // 只有成功才写台账
        s.workers[role]=id;
        save(s);
        Promise.resolve(handle.result).catch(err=>{
          try { ctx.logger?.warn?.('[expert-cards] WORKER_ENDED '+role+' '+String(err.message)); } catch {}
        });
        created.push(id);
      } catch (err) {
        failed.push({role,error:String(err.message)});
        try { ctx.logger?.warn?.('[expert-cards] WORKER_SPAWN_FAILED '+role+' '+String(err.message)); } catch {}
      } finally { reserved.delete(id); }
    };

    // ① 总计子代理：root 的直系子会话（面板上就是那个"总计子代理"节点）
    if (!s.workers.planner) await spawn('planner',rootAgent,2);
    // ② 三个 L2：挂在那一个总计子代理下面
    const planner=workerOf(s.workers.planner);
    if (!planner) {
      failed.push({role:'l2',error:'EXPERT_WORKER_UNAVAILABLE (planner)'});
    } else {
      for (const role of TOPOLOGY.slice(1)) {
        if (s.workers[role]) continue;
        await spawn(role,planner,1);
      }
    }
    if (failed.length) {
      s.lastError='EXPERT_TOPOLOGY_INCOMPLETE: '+failed.map(x=>x.role+': '+x.error).join('; ');
      save(s);
    }
    return {created,failed};
  }

  async function dispatch(s) {
    // ══ 【2026-12-10 · BUG-001 修复】入口统一判空 + 自恢复 ══════════════════
    // 现场（task 20261210_184402_F9990C1E）：s.phase='dispatch_failed'、
    //   active 存在但 pendingClose 为空，而 s.pendingSupply 则指向一个已经消失的
    //   active —— dispatch 一进来就读 s.active.worker，undefined 直接抛 TypeError，
    //   于是再次 action=dispatch 永远返回同一状态 = 不可自恢复死锁。
    // 口径：pendingSupply / pendingClose 都必须先确认 active 存在；
    //   缺失时【清掉孤儿字段并回到可派发状态】，而不是继续抛。
    // pendingSupply 必须绑着一个活着的 active；缺了就是孤儿，清掉它继续。
    // ⚠️ 不要在 pendingClose 上做同样的事：submit/archive 之后 s.active 本来
    //   就会被删掉，但 pendingClose 仍要正常走 close() —— 那是【关闭阶段】的
    //   合法流程，不是孤儿状态。
    if (s.pendingSupply && !s.active) {
      delete s.pendingSupply;
      delete s.lastError;
      save(s);
    }
    if (s.pendingSupply) {
      const worker=workerOf(s.active.worker);
      check(worker,'EXPERT_WORKER_UNAVAILABLE');
      memory().supply(worker,s.active.identity,s.pendingSupply);
      await ctx.subagents.prompt({requestId:randomUUID(),childSessionId:s.active.worker,delivery:'steer',
        content:[{type:'text',text:'当前步已补齐真人确认的输入。'}]},AbortSignal.timeout(15_000));
      delete s.pendingSupply;
      s.phase='solving'; save(s);
      return;
    }
    if (s.pendingClose) {
      const {worker,identity,receipt}=s.pendingClose;
      const agent=workerOf(worker);
      check(agent,'EXPERT_WORKER_UNAVAILABLE');
      const service=memory();
      try { await service.close(agent,identity,receipt); }
      catch (err) { s.lastError=String(err.message); save(s); return; }
      delete s.pendingClose;
      delete s.lastError;
      if (identity.stepId==='1.1') {
        s.phase='startup_review';
        s.question=question('startup',[{key:'startup',options:['批准','退回'],
          question:'请确认已列出的功能、边界、实际工况、验收要求和交付深度，是否按这份需求基线开工？'}],true);
      }
      if (identity.cardId==='final-review') {
        if (s.independentReview.parameters.verdict==='pass') askFinal(s);
        else s.phase='returned';
        save(s); return;
      }
      save(s);
    }
    if (s.phase==='dispatch_failed' && s.active) {
      const {role,identity,packet,dependencies}=s.active;
      if (!s.workers[role]) await ensureTopology(s);
      return startStep(s,role,identity,packet,dependencies);
    }
    if (s.question || s.active || !s.cards.length || s.approval ||
        (project(s) && ['returned','startup_review'].includes(s.phase))) return;
    const card=s.cards.find(c=>!Object.hasOwn(s.results,c.id));
    if (!card) {
      s.phase='ready_for_review'; delete s.lastError; save(s);
      if (project(s)) await beginReview(s,s.results['dsh-cad-handoff'].parameters.rooms.value);
      return;
    }
    const missing=card.inputs.filter(f=>f.required!==false && !Object.hasOwn(s.baseline.inputs,f.key));
    if (missing.length) {
      s.phase='blocked';
      s.question=question('input',missing.map(f=>({key:f.key,
        question:card.problem+'。'+f.question+(f.unit==='text' ? '' : ' 单位 '+f.unit+'。')})),project(s));
      s.inputFields=missing;
      save(s); return;
    }
    const identity=cardKey(s,card);
    const inputs=Object.fromEntries(card.inputs.filter(f=>Object.hasOwn(s.baseline.inputs,f.key))
      .map(f=>[f.key,s.baseline.inputs[f.key]]));
    if (project(s)) for (const f of card.inputs.filter(x=>Object.hasOwn(inputs,x.key))) {
      measured(inputs[f.key].value,inputs[f.key].unit,f);
    }
    const dependencies=card.dependencies.map(d=>{
      const result=s.results[d.cardId];
      const value=result?.parameters[d.field];
      check(value && value.unit===d.unit && ['number','string'].includes(typeof value.value),
        'EXPERT_DEPENDENCY_UNAVAILABLE: '+d.cardId+'.'+d.field);
      return {name:d.cardId+'.'+d.field,value:value.value,unit:value.unit,status:'reviewed',
        source:keyOf(s,d.cardId,result.identity.stepId)};
    });
    await startStep(s,card.role,identity,{problem:card.problem,method:card.method,source:card.source,
      ...(project(s) ? {role:card.role,
        instructions:card.role==='knowledge'
          ? '用 web_search 核对适用标准或原厂规格。basis 写原始出处 URL，calculations 说明适用型号、版本和限制，证据不足请追问。'
          : card.role==='review' ? '仅完成本次耦合参数影响或候选比较，列明假设和敏感性。设计岗位负责最终选值。'
          : card.id==='dsh-cad-handoff' ? '输出 cadSpec 和 rooms。rooms 为数组，元素字段 name/type/parts/why/depends_on，type 为 structural/transmission/housing/support/spring/thermal/corrosion。二者均用 {value:对象或数组,unit:"1"} 包装。'
          : '按规定的字段提交实际数值、单位、来源和校核。缺已声明的真人输入时 request({keys})；遇资料或复杂耦合缺口时可 support({reason,problem,method,inputs,outputs,dependencies,checks})。'}
        : {}),
      templateRevision:card.revision,checks:card.checks,outputs:card.outputs,inputs,
      inputFields:card.inputs,dependencyArchives:card.dependencies.map(d=>({
        cardId:d.cardId,field:d.field,computedAtVersion:s.results[d.cardId].identity.baselineVersion
      }))},dependencies);
  }

  async function startStep(s,role,identity,packet,dependencies) {
    const previous=s.workers[role];
    if (project(s) && !previous) {
      s.active={identity,role,packet,dependencies};
      s.phase='dispatch_failed';
      s.lastError ??= 'PROJECT_WORKER_UNAVAILABLE: '+role;
      save(s); return;
    }
    const worker=previous ?? randomUUID();
    s.workers[role]=worker;
    s.active={identity,worker,role,packet,dependencies};
    s.phase=identity.cardId==='final-review' ? 'independent_review' : 'solving';
    delete s.lastError;
    save(s);
    try {
      const agent=workerOf(worker);
      if (agent) {
        if (!project(s) || !memory().isActive?.(agent,identity)) activate(s,agent);
        else workerTasks.set(worker,s.taskId);
        if (typeof agent.followup==='function') await agent.followup(message('处理当前分析任务 '+identity.stepId));
        else await ctx.subagents.prompt({requestId:randomUUID(),childSessionId:worker,delivery:'steer',
          content:[{type:'text',text:'处理当前分析任务 '+identity.stepId}]},AbortSignal.timeout(15_000));
      } else {
        check(!previous,'EXPERT_WORKER_UNAVAILABLE');
        // ══ 【2026-12-10 · BUG-001 修复】形状必须与 ensureTopology 处一致 ══════
        // 这里原来写 reserved.set(worker, s) —— 存的是裸任务对象；而
        // agent/created 监听器统一按 {s, enrollOnly} 解包，于是 pending.s
        // 变成 undefined，activate(undefined,...) 里读 s.active 就抛
        //   Cannot read properties of undefined (reading 'active')
        // 这就是本次 dispatch_failed 的直接根因。
        reserved.set(worker,{s});
        try {
          const handle=await ctx.subagents.startActivation({provider:'fork',
            label:project(s) ? PROJECT_ROLE_LABEL[role] : '专家卡 '+role,
            childId:worker,parent:workerOf(s.workers.planner) ?? ctx.agents.get(s.root),maxDepth:1,delivery:'caller',
            signal:AbortSignal.timeout(15_000),prompt:[{type:'text',text:'处理已发放的本步任务包。'}]});
          check(handle.childId===worker && workerTasks.get(worker)===s.taskId,'EXPERT_WORKER_NOT_ENROLLED');
          Promise.resolve(handle.result).catch(err=>ctx.logger?.warn?.(String(err.message)));
        } finally { reserved.delete(worker); }
      }
    } catch (err) {
      // The host may have accepted activation before reporting failure. Keep its identity for diagnosis.
      s.lastError=String(err.message); s.phase='dispatch_failed'; save(s);
    }
  }

  function archive(s,data,kind) {
    const {identity,worker}=s.active;
    check(text(data.calculations) && Array.isArray(data.basis) && data.basis.length
      && data.basis.every(text) && Array.isArray(data.unresolved) && !data.unresolved.length,
      'EXPERT_EVIDENCE_OR_UNRESOLVED');
    const directory=join(stateDir,s.taskId+'.expert-records');
    mkdirSync(directory,{recursive:true});
    const archiveId=randomUUID();
    const name=join(directory,archiveId);
    const parameters=data.parameters;
    const result={identity,parameters,checks:data.checks,basis:data.basis,unresolved:data.unresolved,
      ...(project(s) ? {worker, ...(kind ? {kind} : {})} : {})};
    const receipt={
      result:persist(name+'.result.json',result),
      calculations:persist(name+'.calculations.json',{identity,worker,calculations:data.calculations})
    };
    if (project(s)) (s.history ??= []).push({archiveId,identity,worker,receipt});
    if (identity.stepId==='1.1') s.baselineAssessment={...result,receipt};
    else if (identity.cardId==='final-review') s.independentReview={...result,receipt};
    else if (kind==='support') (s.referrals ??= []).push({...result,receipt});
    else s.results[identity.cardId]={...result,receipt};
    delete s.active;
    s.pendingClose={identity,worker,receipt};
    s.phase='closing';
    save(s);
  }

  async function startBaseline(s) {
    await startStep(s,'review',keyOf(s,'baseline','1.1'),{
      problem:'独立阅读真人原始需求，查明功能、设计边界、实际工况和可以执行的验收要求。',
      originalRequirement:s.baseline.requirement, depthHint:s.baseline.depth,
      correction:s.baseline.correction, confirmedInputs:s.baseline.inputs,
      instructions:'任何会影响实际性能、规格或尺寸的关键缺项先 request({fields:[{key,unit,question,min?,max?}]})，等待主对话真人答复。勿代填。勿机械凑题。提交 parameters:{functions:string[],boundaries:string[],operatingConditions:string[],acceptance:string[],depth:string,problems:[{id,problem,method,inputs:[{key,unit,question,min?,max?}],outputs:[{key,unit,min?,max?}],dependencies:[{cardId,field,unit}],checks:[{id,criterion}]}]}。已由原需求明确的事实写入基线。待求解题目只覆盖本机实际决策，已明确的数值注明出处。'
    },[]);
  }

  function requestSupport(s,data) {
    const current=s.cards.find(c=>c.id===s.active.identity.cardId);
    check(s.active.role==='design' && current,
      'PROJECT_SUPPORT_REQUIRES_DESIGN_STEP');
    const research=researchReasons.includes(data.reason);
    check(research || comparisonReasons.includes(data.reason),'PROJECT_SUPPORT_REASON_INVALID');
    const role=research ? 'knowledge' : 'review';
    check(!s.cards.some(c=>c.supportFor===current.id && c.role===role) &&
      (research || !s.cards.some(c=>c.role==='review')), 'PROJECT_SUPPORT_LIMIT');
    const support=problem({...data,id:'support-'+randomUUID()});
    for (const d of support.dependencies) {
      check(current.dependencies.some(known=>known.cardId===d.cardId && known.field===d.field && known.unit===d.unit),
        'PROJECT_SUPPORT_DEPENDENCY_NOT_AVAILABLE');
    }
    for (const f of support.inputs) {
      const declared=s.cards.flatMap(c=>c.inputs).find(x=>x.key===f.key);
      const confirmed=s.baseline.inputs[f.key];
      check((!declared || declared.unit===f.unit) && (!confirmed || confirmed.unit===f.unit),
        'PROJECT_INPUT_UNIT_CONFLICT: '+f.key);
    }
    Object.assign(support,{role,supportFor:current.id,source:data.reason});
    s.cards.splice(s.cards.indexOf(current),0,support);
    current.dependencies.push(...support.outputs.map(out=>({cardId:support.id,field:out.key,unit:out.unit})));
    archive(s,{parameters:{target:current.id,support:support.id,reason:data.reason},checks:[],
      calculations:data.problem,basis:[data.reason],unresolved:[]},'support');
  }

  function submit(s,data) {
    if (s.active.identity.stepId==='1.1') {
      if (project(s)) {
        const {plan,...facts}=baselinePlan(data.parameters,s.baseline.inputs);
        s.candidates=orderProblems(plan);
        s.baseline.proposed={...facts,inputs:{...s.baseline.inputs}};
        data.parameters={...s.baseline.proposed,problems:plan};
      } else check(text(data.parameters?.assessment),'EXPERT_BASELINE_ASSESSMENT_REQUIRED');
    } else if (s.active.identity.cardId==='final-review' && project(s)) {
      const {verdict,findings,issues}=data.parameters ?? {};
      check(['pass','return'].includes(verdict) && findings && reviewAreas.every(area=>text(findings[area])) &&
        Array.isArray(issues) && (verdict==='pass' ? !issues.length : issues.length &&
          issues.every(i=>s.cards.some(c=>c.id===i?.problemId) && text(i.reason))),
        'PROJECT_INDEPENDENT_REVIEW_INVALID');
      data.parameters={digest:s.handoff.digest,verdict,findings,issues};
    } else {
      const card=s.cards.find(c=>c.id===s.active.identity.cardId);
      check(data.parameters && Object.keys(data.parameters).length===card.outputs.length,'EXPERT_OUTPUT_FIELDS');
      for (const f of card.outputs) {
        const row=Object.hasOwn(data.parameters,f.key) && data.parameters[f.key];
        const value=row?.value;
        if (project(s) && !['cadSpec','rooms'].includes(f.key)) {
          check(row && text(row.unit),'PROJECT_OUTPUT_MISSING: '+f.key);
          data.parameters[f.key]={value:measured(value,row.unit,f),unit:f.unit};
        } else {
          check(row?.unit===f.unit && (text(value)||Number.isFinite(value)||f.key==='cadSpec'||f.key==='rooms'),
            'EXPERT_OUTPUT_INVALID: '+f.key);
          if (f.key==='cadSpec') checkCadSpec(value);
          if (project(s) && f.key==='rooms') validateRooms(data.parameters.cadSpec?.value,value);
        }
      }
      check(Array.isArray(data.checks) && data.checks.length===card.checks.length && card.checks.every(k=>
        data.checks.some(row=>row.id===k.id && row.passed===true && text(row.evidence))),
        'EXPERT_CARD_CHECK_FAILED');
      if (project(s) && card.role==='knowledge') {
        check(Array.isArray(data.basis) && data.basis.some(b=>/https?:\/\/[^\s]+/i.test(b)) &&
          memory().usedTool?.(workerOf(s.active.worker),s.active.identity,'web_search'),
          'PROJECT_KNOWLEDGE_WEB_EVIDENCE_REQUIRED');
      }
    }
    archive(s,data);
  }

  function invalidate(s,ids) {
    const affected=new Set(ids);
    for (const c of s.cards) if (c.dependencies.some(d=>affected.has(d.cardId))) affected.add(c.id);
    for (const key of affected) delete s.results[key];
    s.baselineVersion=String(Number(s.baselineVersion)+1);
    delete s.approval; delete s.handoff;
    delete s.independentReview;
    s.phase='blocked';
  }

  function validateRooms(cad,rooms) {
    check(Array.isArray(rooms) && rooms.length && rooms.every(r=>r && typeof r==='object'),
      'EXPERT_ROOMS_INVALID');
    const parts=Array.isArray(rooms) ? rooms.flatMap(r=>r.parts ?? []) : [];
    const roomNames=new Set((rooms ?? []).map(r=>r.name));
    check(rooms.length && roomNames.size===rooms.length && rooms.every(r=>text(r.name) &&
      ['structural','transmission','housing','support','spring','thermal','corrosion'].includes(r.type) &&
      text(r.why) && Array.isArray(r.parts) && r.parts.length && Array.isArray(r.depends_on ?? []) &&
      (r.depends_on ?? []).every(name=>name!==r.name && roomNames.has(name))), 'EXPERT_ROOMS_INVALID');
    check(parts.length===cad.parts.length && new Set(parts).size===parts.length
      && cad.parts.every(p=>parts.includes(p.id)), 'EXPERT_ROOM_PARTS_MISMATCH');
  }

  async function beginReview(s,rooms) {
    check(s.phase==='ready_for_review' && completed(s)===s.cards.length,'EXPERT_RESULTS_INCOMPLETE');
    const cad=s.cards.map(c=>s.results[c.id].parameters.cadSpec?.value).filter(Boolean);
    check(cad.length===1,'EXPERT_CAD_SPEC_REQUIRED');
    checkCadSpec(cad[0]);
    validateRooms(cad[0],rooms);
    const index=s.cards.map(c=>({id:c.id,result:s.results[c.id].receipt.result.sha256,
      calculations:s.results[c.id].receipt.calculations.sha256}));
    const handoff={cadSpec:cad[0],rooms,index,baselineVersion:s.baselineVersion};
    const digest=sha(JSON.stringify(handoff));
    s.handoff={...handoff,digest};
    if (project(s)) {
      check(s.startupApproval?.reviewer===s.workers.review,'PROJECT_SAME_REVIEWER_REQUIRED');
      const evidence=s.cards.map(c=>({id:c.id,problem:c.problem,
        ...Object.fromEntries(['parameters','checks','basis'].map(k=>[k,s.results[c.id][k]]))}));
      await startStep(s,'review',keyOf(s,'final-review','3.1'),{problem:'独立核对当前版本是否达到冻结基线',
        frozenBaseline:s.baseline.frozen, confirmedInputs:s.baseline.inputs, evidence,
        instructions:'逐项说明功能、内部机构、现实波动、供应商互换（不适用须说明理由）。parameters 提交 {verdict:"pass"或"return",findings:{function,mechanism,variation,interchangeability},issues:[{problemId,reason}]}。不合格则指明应重算的问题，自己不要代改设计。'},[]);
      return;
    }
    askFinal(s);
    save(s);
  }

  function askFinal(s) {
    s.question=question('final',[{key:'final',options:['批准','退回'],
      question:'审核设计版本 '+s.baselineVersion+' / '+s.handoff.digest+
        (project(s) ? '。请核对独立复核意见和建模规格后选择批准或退回。' : '。逐卡查看记录后选择批准或退回。')}],project(s));
    s.phase='final_review';
  }

  async function capture(s,agent,messageId) {
    const q=s.question;
    check(q,'EXPERT_NO_ACTIVE_QUESTION');
    const record=userMessages(agent).find(r=>r.id===messageId && r.source==='user-question');
    check(record,'EXPERT_HOST_ANSWER_REQUIRED');
    const answers=answersOf(agent,record,q);
    check(q.items.every(item=>text(answers[item.key])),'EXPERT_ANSWER_INCOMPLETE');
    delete s.question;
    if (q.kind==='startup') {
      check(['批准','退回'].includes(answers.startup),'PROJECT_STARTUP_VERDICT_REQUIRED');
      if (answers.startup==='退回') {
        s.question=question('startup_correction',[{key:'correction',
          question:'需求基线有哪些错误或缺漏？请提供会影响设计的实际条件。'}],true);
        save(s); return;
      }
      s.cards=s.candidates;
      s.candidates=[];
      s.baseline.frozen={...s.baseline.proposed,requirement:s.baseline.requirement};
      s.baseline.depth=s.baseline.frozen.depth;
      delete s.baseline.proposed;
      s.startupApproval={messageId,question:q.items[0].id,actor:s.root,reviewer:s.workers.review,
        result:s.baselineAssessment.receipt.result.sha256};
      s.phase='solving';
    } else if (q.kind==='startup_correction') {
      s.baselineVersion=String(Number(s.baselineVersion)+1);
      s.baseline.correction={messageId,text:answers.correction};
      s.baseline.inputs={};
      delete s.baseline.proposed;
      await startBaseline(s);
      return;
    } else if (q.kind==='final') {
      check(['批准','退回'].includes(answers.final),'EXPERT_REVIEW_VERDICT_REQUIRED');
      if (answers.final==='批准') {
        check(!project(s) || (s.independentReview?.worker===s.startupApproval?.reviewer &&
          s.independentReview.parameters.verdict==='pass' && s.independentReview.parameters.digest===s.handoff.digest),
          'PROJECT_INDEPENDENT_REVIEW_REQUIRED');
        s.approval={messageId,question:q.items[0].id,actor:s.root,digest:s.handoff.digest};
        s.phase='approved';
      } else s.phase='returned';
      save(s); return;
    } else {
      for (const f of s.inputFields) s.baseline.inputs[f.key]={
        value:userValue(answers[f.key],f),
        unit:f.unit,source:{messageId,questionId:q.items.find(item=>item.key===f.key).id},
        baselineVersion:s.baselineVersion
      };
      delete s.inputFields;
      if (s.active) {
        s.pendingSupply=Object.entries(s.baseline.inputs).filter(([,v])=>v.source.messageId===messageId)
          .map(([name,v])=>({name,value:v.value,unit:v.unit,status:'human-confirmed',
            source:keyOf(s,'baseline','1.1')}));
        save(s);
        await dispatch(s); return;
      }
    }
    save(s);
    await dispatch(s);
  }

  async function action(args,exec) {
    const {taskId,action}=args;
    check(id(taskId),'INVALID_TASK_ID');
    const actor=actorOf(exec.agent);
    const wf=currentWorkflow(taskId);
    check(actor,'EXPERT_HOST_IDENTITY_REQUIRED');
    const root=actor.id===wf.seven_stage_root_session_id && actor.parent===null;
    // ══ 【2026-12-10 · BUG-001】只读：把当前会话的真人消息 id 交给主对话 ══════
    // 现场：主对话拿不到 requirementMessageId / capture 要用的 messageId，
    //   只能猜或去翻源码。start 现在能自动兜底，但「多轮对话要锁定最初那条需求」
    //   和「核对 capture 到底采到哪一条」仍然需要一个可见入口。
    // 只读：不写任何状态、不改变流程，只回 [{id, source, text}]。
    if (root && action==='messages') {
      const rows = userMessages(exec.agent).slice(-20).map(m => ({id: m.id, source: m.source,
        ...(m.questionIds ? {questionIds: m.questionIds} : {}), text: String(m.text).slice(0, 500)}));
      return {ok: true, total: rows.length, messages: rows,
        note: 'source=user 是真人直接输入，source=user-question 是 ask_user_question 的答复。'
          + 'start 的 requirementMessageId 可省略（自动取最近一条真人原文）。'};
    }
    check(!active.has(taskId),'EXPERT_TASK_BUSY');
    active.add(taskId);
    try {
      let s=load(taskId);
      check(typeof args.dataJson==='undefined' || (typeof args.dataJson==='string' && args.dataJson.length<350_000),
        'EXPERT_DATA_JSON_INVALID');
      const data=JSON.parse(args.dataJson || '{}');
      check(data && typeof data==='object' && !Array.isArray(data),'EXPERT_DATA_JSON_INVALID');
      if (!s) {
        check(root && action==='start','EXPERT_TASK_NOT_STARTED');
        // ══ 【2026-12-10 · BUG-001 死锁修复】requirementMessageId 不能再"精确匹配"══
        // 现场（机械臂测试）：门禁第 3 步要求走专家卡，主对话调 start 却永远拿不到
        //   requirementMessageId —— 消息 id 只存在于宿主内存（agent.session.deriveMessages），
        //   而主对话可用的工具里【没有任何一个能读它】，会话落盘的 json 也只有 turnOutline。
        //   于是 start 必然 EXPERT_BASELINE_REQUIRED，整个分析起不来 = 死锁。
        //
        // 这不是新问题：旧的七阶段 attach 在会话 c9c2fd56 就踩过同一坑，当时的修法是
        //   「空数组/无效项 → 退回最近一条真人原文；仍找不到就把可选清单列进错误里」。
        //   专家卡这条路径当时没继承那段修复，现在补齐，口径完全一致：
        //     · 显式给了 id 且能对上 → 用那一条（保持可追溯，不改变原语义）；
        //     · 没给 / 给了空串 / 给了对不上的 id → 退回【最近一条 source==='user' 的真人原文】；
        //     · 一条真人原文都没有 → 报错里列出最近 8 条可采集记录（id + 预览）供选择。
        //   ⚠️ 准入条件【没有放宽】：仍然只认 source==='user'（模型自拟的文本永远进不来）。
        //      变的只是"指定哪一条"的容错，不是"能不能伪造"。
        const all = userMessages(exec.agent);
        const humans = all.filter(m => m.source === 'user');
        const wanted = text(data.requirementMessageId) ? String(data.requirementMessageId).trim() : '';
        const req = (wanted && humans.find(m => m.id === wanted)) || humans[humans.length - 1];
        if (!req) {
          const seen = all.slice(-8).map(m => ({id: m.id, source: m.source,
            ...(m.questionIds ? {questionIds: m.questionIds} : {}), preview: String(m.text).slice(0, 60)}));
          const e = new Error('PROJECT_BASELINE_REQUIRED: start 需要【真人来源】的原始需求。'
            + (req ? '' : '\n没找到任何 source===\'user\' 的真人原文'
              + (wanted ? '（你指定的 requirementMessageId=' + JSON.stringify(wanted) + ' 不在可采集记录里）' : '')
              + '。')
            + (req ? '\n本次采用的基线消息 id=' + JSON.stringify(req.id) + '。' : '')
            + '\n最近 8 条可采集记录（id 就是 requirementMessageId 要填的值）：' + JSON.stringify(seen)
            + '\n★ requirementMessageId 可以【省略或传空串】—— 插件会自动取最近一条真人原文；'
            + '只有多轮对话里必须锁定"最初那条需求"时才显式填。');
          e.code = 'EXPERT_BASELINE_REQUIRED';
          e.candidates = seen;
          throw e;
        }
        check(!existsSync(join(stateDir,taskId+'.json')),'EXPERT_LEGACY_TASK_ALREADY_STARTED');
        memory();
        const workers=data.workers ?? {};
        for (const [role,worker] of Object.entries(workers)) {
          const parent=actorOf(workerOf(worker))?.parent;
          check(TOPOLOGY.includes(role) && (parent===actor.id ||
            (role!=='planner' && workers.planner && parent===workers.planner)), 'PROJECT_WORKER_WRONG_PARENT');
        }
        check(new Set(Object.values(workers)).size===Object.keys(workers).length,'EXPERT_WORKERS_NOT_DISTINCT');
        s={schema,analysisKind:'project',taskId,root:actor.id,baselineVersion:'1',candidates:[],cards:[],workers,results:{},
          baseline:{requirement:{id:req.id,text:req.text},depth:text(data.depth) ? data.depth : 'CAD',inputs:{}}};
        try { await ensureTopology(s); }
        catch (err) { s.lastError='EXPERT_TOPOLOGY_FAILED: '+String(err.message); save(s); }
        await startBaseline(s);
        return view(s);
      }
      check(s.schema===schema && s.root===wf.seven_stage_root_session_id,'EXPERT_STATE_IDENTITY');
      if (!project(s)) {
        check(root && ['status','record'].includes(action),'PROJECT_LEGACY_READ_ONLY');
        if (action==='status') return {...view(s),historical:true};
      }
      if (!root) {
        check(!s.pendingClose && s.active && s.active.worker===actor.id &&
          (actor.parent===s.root || (s.workers.planner && actor.parent===s.workers.planner))
          && equal(args,s.active.identity),'EXPERT_STEP_IDENTITY_MISMATCH');
        if (action==='read') return {ok:true,packet:s.active.packet,dependencies:s.active.dependencies};
        if (action==='request') {
          check(!s.question && !s.pendingSupply && s.active.identity.cardId!=='final-review' &&
            (project(s) || s.active.identity.stepId!=='1.1'),'EXPERT_QUESTION_UNAVAILABLE');
          const card=s.cards.find(c=>c.id===s.active.identity.cardId);
          const proposed=project(s) && (s.active.identity.stepId==='1.1' || s.active.role==='design') &&
            Array.isArray(data.fields)
            ? data.fields.map(f=>field(f,true)) : [];
          if (card && proposed.length) {
            for (const f of proposed) {
              const declared=s.cards.flatMap(c=>c.inputs).find(x=>x.key===f.key);
              check(!declared || declared.unit===f.unit,'PROJECT_INPUT_UNIT_CONFLICT: '+f.key);
            }
            card.inputs.push(...proposed.filter(f=>!card.inputs.some(x=>x.key===f.key)));
          }
          const requested=(Array.isArray(data.keys) ? (card?.inputs ?? []).filter(f=>data.keys.includes(f.key)) : proposed)
            .filter(f=>!Object.hasOwn(s.baseline.inputs,f.key));
          check(requested.length<=12 && new Set(requested.map(f=>f.key)).size===requested.length,'PROJECT_REQUEST_FIELDS_INVALID');
          check(requested.length,'EXPERT_NO_UNCONFIRMED_DECLARED_INPUT');
          s.inputFields=requested;
          s.question=question('input',requested.map(f=>({key:f.key,
            question:f.question+(f.unit==='text' ? '' : ' 单位 '+f.unit+'。')})),project(s));
          s.phase='blocked'; save(s); informRoot(s);
          return {ok:true,phase:s.phase};
        }
        if (project(s) && action==='support') {
          check(!s.question && !s.pendingSupply,'EXPERT_STEP_ACTION_DENIED');
          requestSupport(s,data);
          return {ok:true,phase:s.phase};
        }
        check(action==='submit' && !s.question && !s.pendingSupply,'EXPERT_STEP_ACTION_DENIED');
        workerTasks.set(actor.id,s.taskId);
        submit(s,data);
        return {ok:true,phase:s.phase};
      }
      if (action==='record') {
        if (project(s) && data.history===true) return {ok:true,history:(s.history ?? [])
          .map(({archiveId,identity,worker})=>({archiveId,identity,worker}))};
        const record=data.cardId==='baseline' ? s.baselineAssessment :
          data.cardId==='final-review' ? s.independentReview : s.results[data.cardId];
        const selected=data.archiveId && project(s) ? s.history?.find(r=>r.archiveId===data.archiveId) : record;
        check(selected,'EXPERT_RECORD_NOT_FOUND');
        return {ok:true,record:read(selected.receipt.result.path),calculations:read(selected.receipt.calculations.path)};
      }
      if (action==='capture') await capture(s,exec.agent,data.messageId);
      else if (action==='dispatch') await dispatch(s);
      else if (action==='review') throw Error('PROJECT_REVIEW_AUTOMATIC');
      else if (action==='revise') {
        check(!s.active && !s.pendingClose && Array.isArray(data.keys) && data.keys.length
          && data.keys.every(k=>Object.hasOwn(s.baseline.inputs,k) &&
            (!project(s) || !Object.hasOwn(s.baseline.frozen?.inputs ?? {},k))),'EXPERT_REVISION_INPUT_INVALID');
        const impacted=s.cards.filter(c=>c.inputs.some(f=>data.keys.includes(f.key)));
        check(impacted.length,'EXPERT_REVISION_INPUT_INVALID');
        invalidate(s,impacted.map(c=>c.id));
        s.inputFields=[...new Map(impacted.flatMap(c=>c.inputs).filter(f=>data.keys.includes(f.key))
          .map(f=>[f.key,f])).values()];
        for (const f of s.inputFields) delete s.baseline.inputs[f.key];
        s.question=question('input',s.inputFields.map(f=>({key:f.key,question:f.question+' 单位 '+f.unit+'。'})),project(s));
        save(s);
      } else if (action==='retry_cards') {
        check(s.phase==='returned' && Array.isArray(data.cardIds) && data.cardIds.length
          && data.cardIds.every(id=>Object.hasOwn(s.results,id)) &&
          (!project(s) || s.independentReview?.parameters.verdict!=='return' ||
            s.independentReview.parameters.issues.every(issue=>data.cardIds.includes(issue.problemId))),
          'EXPERT_RETRY_CARDS_INVALID');
        invalidate(s,data.cardIds); save(s); await dispatch(s);
      } else {
        check(action==='status','EXPERT_ROOT_ACTION_DENIED');
        if (s.pendingClose || s.pendingSupply) await dispatch(s);
      }
      return view(s);
    } finally { active.delete(taskId); }
  }

  function informRoot(s) {
    ctx.agents.get(s.root)?.steer?.(message('工程分析任务 '+s.taskId+' 已进入 '+s.phase+
      '。调用 engineering_analysis_step status 查看真人问题、审核或恢复待办。'));
  }
  function afterTurn(agent) {
    const task=workerTasks.get(actorOf(agent)?.id);
    if (!task) return;
    const monitor=setTimeout(async ()=>{
      if (active.has(task)) return;
      const s=load(task);
      if (!s?.pendingClose || s.pendingClose.worker!==actorOf(agent)?.id) return;
      active.add(task);
      try {
        await dispatch(s);
        if (s.phase!=='solving') informRoot(s);
      } catch (err) { ctx.logger?.warn?.('[expert-cards] '+err.message); }
      finally { active.delete(task); }
    },0);
    monitor.unref?.();
  }

  ctx.tools.register({
    name:expertTool,
    description:'工程分析。新任务直接 start，无需选卡。主对话用 messages/status/capture/dispatch/record/revise/retry_cards。'
      + 'messages 只读返回本会话可采集的真人消息 id（start 的 requirementMessageId 可省略，自动取最近一条）。'
      + '执行子代理 read/request/support/submit 严格带任务包四个身份字段。',
    parameters:{type:'object',additionalProperties:false,required:['taskId','action'],
      properties:Object.fromEntries([...fields,'action','dataJson'].map(k=>[k,{type:'string'}]))},
    output:{schema:{type:'object',properties:{text:{type:'string'}},required:['text']},
      render:(_args,result)=>[{type:'text',text:result.text}]},
    isConcurrencySafe:()=>false,
    async execute(args,exec) {
      try { return {text:JSON.stringify(await action(args,exec))}; }
      catch (e) { return {text:JSON.stringify({ok:false,error:String(e.message)})}; }
    }
  });
  /** 宿主 dispose 时清空在途状态：插件被卸载后不能还留着"任务占用"标记。 */
  function dispose() { active.clear(); reserved.clear(); workerTasks.clear(); }
  return {belongs:taskId=>existsSync(pathOf(taskId)),afterTurn,dispose};
}
