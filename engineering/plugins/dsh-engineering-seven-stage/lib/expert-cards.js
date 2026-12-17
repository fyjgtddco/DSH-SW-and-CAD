import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkCadSpec } from './cad-contract.js';
import { baselineProfile, decide, fullCard, prompts, selectionFields } from './card-library/catalog.js';
import { assertComplete, bindParameters, bindPlan, examine, proposals, taskHelp, taskMaterial } from './card-library/routing.js';
import { conditionGroups, field, measured, requirements, reviewAreas, routePlan, userValue, verifyResult } from './project-plan.js';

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

function question(kind, rows) {
  return {kind,items:rows.map(({key,question,options})=>({
    key,id:'expert_'+randomUUID().replaceAll('-',''),header:'工程分析',question,
    ...(options ? {options:options.map(label=>({label,description:kind==='input' ? label : label==='批准' ?
      (kind==='startup' ? '确认需求基线并开始按依赖求解' : '同意此版本用于建模登记') : '退回当前版本继续修订'}))} : {})
  }))};
}

function inputQuestions(fields, prefix='') {
  return question('input',fields.map(item=>({key:item.key,
    question:prefix+item.question+(['yes-no','text'].includes(item.unit) ? '' : ' 单位 '+item.unit+'。'),
    options:item.unit==='yes-no' ? ['是','否','未知'] : undefined})));
}

export const TOPOLOGY = ['planner', 'programmer', 'design', 'analyst', 'review'];
const PROJECT_ROLE_LABEL={planner:'工程总控',programmer:'编程助手',design:'设计工程师',analyst:'分析师',review:'系统工程师'};
const EXISTING_LABELS={planner:['总计子代理','总计子代理（工程分析）','总计子代理（专家卡分析）'],
  programmer:['programmer'], analyst:['analyst'], design:['设计','设计子代理','design','设计求解'],
  review:['反驳','反驳子代理','review']};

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
  const cardKey=(s,c)=>keyOf(s,c.id,'2.'+(s.cards.findIndex(k=>k.id===c.id)+2));
  const completed=s=>s.cards.filter(c=>Object.hasOwn(s.results,c.id)).length;
  const project=s=>s.analysisKind==='project';
  const view=s=>({ok:true,taskId:s.taskId,phase:s.phase,baselineVersion:s.baselineVersion,analysisKind:s.analysisKind,
    cardSelection:s.cardPlan && {selected:s.chosenCards ?? s.cardPlan.selected,excluded:s.cardPlan.excluded,
      pending:s.cardPlan.pending,alternatives:s.cardPlan.alternatives.map(x=>x.id)},
    completed:completed(s),total:s.cards.length,baseline:s.baseline,
    question:s.question,lastError:s.lastError,active:s.active?.identity,role:s.active?.role,
    independentReview:s.independentReview?.parameters,
    review:s.handoff ? {digest:s.handoff.digest,cadSpec:s.handoff.cadSpec,parameterBindings:s.handoff.parameterBindings,
      [project(s) ? 'problems' : 'cards']:s.cards.map(c=>({id:c.id,parameters:s.results[c.id].parameters,basis:s.results[c.id].basis,recommendation:s.results[c.id].recommendation}))} : undefined,
    [project(s) ? 'problems' : 'cards']:s.cards.map(c=>({id:c.id,problem:c.problem,complete:Object.hasOwn(s.results,c.id)}))});

  function envelope(s,current) {
    const role=current.role;
    return {...current.identity,
      tools:[expertTool],
      base:prompts.共用+'\n'+prompts[role],
      packet:JSON.stringify(current.packet),dependencies:current.dependencies};
  }

  function activate(s, agent) {
    const service=memory();
    service.enroll?.(agent,{project:project(s)});
    service.activate(agent,envelope(s,s.active));
    workerTasks.set(actorOf(agent).id,s.taskId);
  }
  ctx.on('agent/created',({agent})=>{
    const pending=reserved.get(actorOf(agent)?.id);
    if (pending) activate(pending.s,agent);
  });

  async function existingWorker(state,role,parentId) {
    const registered=state.workers[role];
    if (registered) {
      check(actorOf(workerOf(registered))?.parent===parentId,'PROJECT_WORKER_WRONG_PARENT: '+role);
      return registered;
    }
    const rows=await ctx.subagents.listDescendants?.(state.root);
    const matches=(Array.isArray(rows) ? rows : []).filter(row=>{
      const workerId=row.id ?? row.sessionId;
      return !Object.values(state.workers).includes(workerId) &&
        actorOf(workerOf(workerId))?.parent===parentId &&
        [PROJECT_ROLE_LABEL[role],...EXISTING_LABELS[role]].includes(row.label ?? row.name);
    });
    check(matches.length<=1,'PROJECT_WORKER_AMBIGUOUS: '+role);
    return matches[0]?.id ?? matches[0]?.sessionId;
  }

  async function dispatch(s) {
    if (s.pendingSupply && !s.active) {
      delete s.pendingSupply;
      delete s.lastError;
      save(s);
    }
    if (s.pendingSupply) {
      const worker=workerOf(s.active.worker);
      check(worker,'EXPERT_WORKER_UNAVAILABLE');
      memory().supply(worker,s.active.identity,s.pendingSupply);
      const merged=new Map(s.active.dependencies.map(item=>[item.name,item]));
      for (const item of s.pendingSupply) merged.set(item.name,item);
      s.active.dependencies=[...merged.values()];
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
          question:'请确认已列出的功能、边界、实际工况、验收要求和交付深度，是否按这份需求基线开工？'}]);
      }
      if (identity.cardId==='route-options') {
        s.pendingRoute='screen';
      } else if (identity.cardId==='route-screen') {
        s.pendingRoute='decision';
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

      return startStep(s,role,identity,packet,dependencies);
    }
    if (s.pendingRoute && !s.active && !s.question) return startRoute(s);
    if (s.question || s.active || !s.cards.length || s.approval || ['returned','startup_review'].includes(s.phase)) return;
    const remaining=s.cards.filter(c=>!Object.hasOwn(s.results,c.id));
    const ready=remaining.filter(c=>c.dependencies.every(d=>s.results[d.cardId]));
    const card=ready.find(c=>[...c.inputs,...(s.additionalInputs?.[c.id] ?? [])].every(f=>
      f.required===false || Object.hasOwn(s.baseline.inputs,f.key))) ?? ready[0];
    check(card || !remaining.length,'CARD_DEPENDENCY_UNRESOLVED');
    if (!card) {
      s.phase='ready_for_review'; delete s.lastError; save(s);
      await beginReview(s,s.results['dsh-cad-handoff'].parameters.rooms.value);
      return;
    }
    if (card.id==='dsh-cad-handoff' && s.cardPlan) {
      if (s.cardPlan.questions.length) return askBranch(s);
      if (s.cardPlan.pending.length) {
        s.phase='returned';
        s.lastError='CARD_BRANCH_UNRESOLVED: '+s.cardPlan.pending.map(r=>r.id+' '+r.why).join('；');
        save(s);
        informRoot(s);
        return;
      }
    }
    const declaredInputs=[...card.inputs,...(s.additionalInputs?.[card.id] ?? [])];
    const missing=declaredInputs.filter(f=>f.required!==false && !Object.hasOwn(s.baseline.inputs,f.key));
    if (missing.length) {
      s.phase='blocked';
      s.question=inputQuestions(missing,card.problem+'。');
      s.inputFields=missing;
      save(s); return;
    }
    const identity=cardKey(s,card);
    const inputs=Object.fromEntries(declaredInputs.filter(f=>Object.hasOwn(s.baseline.inputs,f.key))
      .map(f=>[f.key,s.baseline.inputs[f.key]]));
    for (const f of declaredInputs.filter(x=>Object.hasOwn(inputs,x.key))) {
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
      ...taskMaterial(card),
      ...(card.id==='dsh-cad-handoff' && s.chosenCards?.length ? {parameterBindings:bindingsFor(s),
        bindingRule:'逐一使用所给参数，part 必须对应 parts[].id。assembly 表示装配级参数。'} : {}),
      role:card.role,rule:card.rule,correction:s.rework?.[card.id],
      instructions:card.rule==='spurDistance' ? '按 formulaSource 原表和 calculationScope 代入，提交一个中心距结果及独立复核记录。'
        : card.role==='programmer'
        ? '按规则及所列顺序计算，先取 inputs 再取 dependencies。仅允许 convert、sum、difference（第一项减第二项）。'
        : card.role==='analyst' ? '比较同一指标的两个结果，输出第二项减第一项的差值。若还有一对对应自变量，说明变化影响，插件校验斜率。'
        : card.id==='dsh-cad-handoff' ? '输出 cadSpec 和 rooms。cadSpec 含 parts[{id,geometry,materialOrModel,dimensions:[{name,value,unit,basis}]}] 和 placement[{part,to,datum,position_mm,rotation_deg}]。rooms 为数组，元素字段 name/type/parts/why/depends_on，type 为 structural/transmission/housing/support/spring/thermal/corrosion。二者均用 {value:对象或数组,unit:"1"} 包装。'
        : '结合确认输入、计算和比较结果选型，另提交顶层 recommendation 说明推荐方案和取舍。缺关键事实用 request({fields:[{key,unit,question}]})，缺前置任务用 support({reason}) 转总控。',
      format:'parameters 每个输出为 {value,unit}，checks 每项为 {id,passed:true,evidence}。',
      checks:card.checks,outputs:card.outputs,inputs,
      inputFields:declaredInputs,dependencyArchives:card.dependencies.map(d=>({
        cardId:d.cardId,field:d.field,computedAtVersion:s.results[d.cardId].identity.baselineVersion
      }))},dependencies);
  }

  async function startStep(s,role,identity,packet,dependencies) {
    s.active={identity,role,packet,dependencies};
    s.phase=identity.cardId==='final-review' ? 'independent_review' : 'solving';
    delete s.lastError;
    try {
      const parentId=role==='planner' ? s.root : s.workers.planner;
      const parent=workerOf(parentId);
      check(parent && TOPOLOGY.includes(role),'PROJECT_PARENT_UNAVAILABLE: '+role);
      const previous=await existingWorker(s,role,parentId);
      const worker=previous ?? randomUUID();
      s.active.worker=worker;
      save(s);
      if (previous) {
        s.workers[role]=worker;
        save(s);
        const agent=workerOf(worker);
        if (!memory().isActive?.(agent,identity)) activate(s,agent);
        else workerTasks.set(worker,s.taskId);
        if (typeof agent.followup==='function') await agent.followup(message('处理当前分析任务 '+identity.stepId));
        else await ctx.subagents.prompt({requestId:randomUUID(),childSessionId:worker,delivery:'steer',
          content:[{type:'text',text:'处理当前分析任务 '+identity.stepId}]},AbortSignal.timeout(15_000));
      } else {
        reserved.set(worker,{s});
        try {
          const handle=await ctx.subagents.startActivation({provider:'fork',label:PROJECT_ROLE_LABEL[role],
            childId:worker,parent,maxDepth:role==='planner' ? 2 : 1,delivery:'caller',
            signal:AbortSignal.timeout(15_000),prompt:[{type:'text',text:'处理已发放的本步任务包。'}]});
          check(handle.childId===worker && workerTasks.get(worker)===s.taskId,'EXPERT_WORKER_NOT_ENROLLED');
          s.workers[role]=worker;
          save(s);
          Promise.resolve(handle.result).catch(err=>ctx.logger?.warn?.(String(err.message)));
        } finally { reserved.delete(worker); }
      }
    } catch (err) {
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
      worker,role:s.active.role,recommendation:data.recommendation,sensitivity:data.sensitivity,kind,
      ...(data.boundParameters ? {boundParameters:data.boundParameters} : {})};
    const receipt={
      result:persist(name+'.result.json',result),
      calculations:persist(name+'.calculations.json',{identity,worker,calculations:data.calculations})
    };
    (s.history ??= []).push({archiveId,identity,worker,receipt});
    if (identity.stepId==='1.1') s.baselineAssessment={...result,receipt};
    else if (identity.cardId==='route-options') s.routeOptions={...result,receipt};
    else if (identity.cardId==='route-screen') s.routeScreen={...result,receipt};
    else if (identity.cardId==='route') s.route={...result,receipt};
    else if (identity.cardId==='final-review') s.independentReview={...result,receipt};
    else if (kind==='support') (s.referrals ??= []).push({...result,receipt});
    else s.results[identity.cardId]={...result,receipt};
    delete s.active;
    s.pendingClose={identity,worker,receipt};
    s.phase='closing';
    save(s);
  }

  async function startBaseline(s) {
    await startStep(s,'planner',keyOf(s,'baseline','1.1'),{
      profileFormat:'parameters.profile 填数组 [{key,value,state,origin,evidence}]，value 为原文或简述字符串。key 覆盖 object、function、action、conditions、limits、acceptance、keywords。插件写入当前版本。不要在基线中选卡。',
      problem:'只核实功能、工况、边界约束和验收前提，按影响分层提问。',
      originalRequirement:s.baseline.requirement,depthHint:s.baseline.depth,
      correction:s.baseline.correction,confirmedInputs:s.baseline.inputs,
      instructions:'本步禁止选型和拆设计题。缺关键前提用 request({group,fields:[{key,unit,question,min?,max?}]})，group 取 functions、operatingConditions、boundaries、acceptance。是非题 unit 用 yes-no。submit 的 parameters 含 functions、operatingConditions、boundaries、acceptance 四个字符串数组、depth 字符串及 profile。若涉及齿轮轴毂，与本项目相关的条件用以下键以便复用。',conditionKeys:selectionFields
    },[]);
  }

  function askBranch(s) {
    const missing=s.cardPlan.questions.filter(f=>!Object.hasOwn(s.baseline.inputs,f.key));
    if (!missing.length) {
      check(s.cardPlan.questions.every(f=>s.baseline.inputs[f.key].unit==='yes-no' && s.baseline.inputs[f.key].source?.messageId && ['是','否'].includes(s.baseline.inputs[f.key].value)),'CARD_CONDITION_UNIT_INVALID');
      invalidate(s,[]);
      s.pendingRoute=true;
      return startRoute(s);
    }
    s.inputFields=missing;
    s.question=inputQuestions(s.inputFields);
    s.waitingForBranch=true;
    s.phase='blocked';
    delete s.pendingRoute;
    save(s);
    informRoot(s);
  }

  async function startRoute(s) {
    check(s.startupApproval && s.baseline.frozen,'PROJECT_BASELINE_NOT_APPROVED');
    const round=s.pendingRoute;
    if (s.libraryVersion && round===true) {
      s.cardPlan=decide({...s.baseline.frozen,inputs:s.baseline.inputs});
      delete s.chosenCards;
      delete s.routeOptions;
      delete s.routeScreen;
    }
    const plan=s.cardPlan;
    delete s.pendingRoute;
    if (plan?.questions.length && !plan.selected.length) return askBranch(s);
    if (plan?.pending.length && !plan.questions.length && !plan.selected.length) {
      s.phase='returned';
      s.lastError='CARD_BRANCH_UNRESOLVED: '+plan.pending.map(r=>r.why).join('；');
      save(s);
      informRoot(s);
      return;
    }
    if (plan?.alternatives.length && round!=='decision') {
      const screening=round==='screen';
      return startStep(s,screening?'design':'planner',
        keyOf(s,screening?'route-screen':'route-options',screening?'2.1.screen':'2.1.options'),{
          baseline:s.baseline.frozen,confirmedInputs:s.baseline.inputs,
          options:screening?s.routeOptions.parameters.options:plan.alternatives,
          ...(screening ? {structureCard:fullCard('V3-L01-006')} : {}),
          instructions:screening
            ? '逐个审结构和遗漏。提交 parameters:{assessments:[{id,structure,omissions,feasibility,verdict:"可行|排除|待核"}],requests:[{kind:"补卡|排卡|替代",target,reason}]}。'
            : '为候选组合提出结构与接口，尚未定案。提交 parameters:{options:[{id,structure,interfaces}]}，覆盖全部可选路线。'
        },[]);
    }
    await startStep(s,'planner',keyOf(s,'route','2.1'),{
      ...(plan ? {cardPlan:plan,cardRules:taskHelp,designReview:s.routeScreen?.parameters,
        retained:s.cards.filter(c=>s.results[c.id]).map(c=>({problem:c,completedAt:s.results[c.id].identity.baselineVersion})),
        reuse:'不受变更影响的已完成题沿用原定义和依赖，避免重复派工。',
        calculationExtension:plan.straight==='是' ? '标准直齿另可用 programmer rule=spurDistance。inputs 依次为 z1、z2，单位 1，唯一依赖 V2-H01-003.module，单位 mm。一个输出 center，单位 mm，交由本路线几何设计题消费。' : undefined,
        alternatives:s.routeOptions?.parameters.options,
        decision:plan.alternatives.length ? 'parameters.choice={id,reason,dispositions:[{target,reason}]}，仅选设计已审可行的一条。' : '唯一适用路线直接采用。'} : {}),
      problem:'按已确认的工程前提编排求解任务和显式依赖。只安排需要的角色。',
      baseline:s.baseline.frozen,confirmedInputs:s.baseline.inputs,request:s.routeRequest,
      instructions:'提交 parameters:{problems:[{id,role,problem,method,inputs:[{key,unit,question,min?,max?}],outputs:[{key,unit,min?,max?}],dependencies:[{cardId,field,unit}],checks:[{id,criterion}]}]}。id 用字母开头的英文标识。design 负责实际取舍，至少一个设计题。programmer 按 rule:convert、sum、difference 或本包明确给出的 calculationExtension 计算一个输出，依次取 inputs 和 dependencies。analyst 仅在有两个同字段同单位的可比结果时启用，依赖顺序为指标 A、B，可再带同两方案的自变量 A、B。输出一个同单位差值。缺关键条件用 request({group,fields})，勿猜。CAD 汇总由插件追加。'
    },[]);
  }

  function requestSupport(s,data) {
    const current=s.cards.find(item=>item.id===s.active.identity.cardId);
    check(current && text(data.reason) && data.reason.length<=1200,'PROJECT_SUPPORT_REASON_INVALID');
    check(!s.referrals?.some(item=>item.parameters.target===current.id),'PROJECT_SUPPORT_LIMIT');
    s.routeRequest={target:current.id,reason:data.reason};
    s.pendingRoute=true;
    invalidate(s,[current.id]);
    archive(s,{parameters:s.routeRequest,checks:[],calculations:data.reason,
      basis:['当前步骤提出的前置缺口'],unresolved:[]},'support');
  }

  function submit(s,data) {
    check(data.evidenceStatus===undefined || data.evidenceStatus==='verified','PROJECT_REFERENCE_ONLY');
    delete data.sensitivity;
    delete data.boundParameters;
    if (s.active.role!=='design') delete data.recommendation;
    if (s.active.identity.stepId==='1.1') {
      const summary=requirements(data.parameters);
      if (s.libraryVersion) summary.profile=baselineProfile(data.parameters,s.baseline,s.baselineVersion);
      s.baseline.proposed={...summary,inputs:{...s.baseline.inputs}};
      data.parameters=s.baseline.proposed;
    } else if (s.active.identity.cardId==='route-options') {
      data.parameters={options:proposals(s.cardPlan,data.parameters?.options)};
    } else if (s.active.identity.cardId==='route-screen') {
      data.parameters=examine(s.cardPlan,data.parameters);
    } else if (s.active.identity.cardId==='route') {
      check(s.active.role==='planner' && s.startupApproval,'PROJECT_ROUTE_CONTROLLER_REQUIRED');
      const problems=routePlan(data.parameters?.problems,s.baseline.inputs);
      if(s.cardPlan) s.chosenCards=bindPlan(s.cardPlan,s.routeScreen?.parameters,data.parameters,problems);
      const plan=orderProblems(problems);
      const previous=new Map(s.cards.map(item=>[item.id,item]));
      const changed=new Set(plan.filter(item=>JSON.stringify(previous.get(item.id))!==JSON.stringify(item)).map(item=>item.id));
      for (const task of plan) if (task.dependencies.some(dep=>changed.has(dep.cardId))) changed.add(task.id);
      s.results=Object.fromEntries(plan.filter(item=>!changed.has(item.id) && s.results[item.id])
        .map(item=>[item.id,s.results[item.id]]));
      s.cards=plan;
      data.parameters={problems:plan,...(s.cardPlan ? {selected:s.chosenCards,excluded:s.cardPlan.excluded,
        pending:s.cardPlan.pending,choice:data.parameters.choice,screen:s.routeScreen?.receipt.result.sha256} : {})};
      delete s.routeRequest;
    } else if (s.active.identity.cardId==='final-review') {
      const {verdict,findings,issues}=data.parameters ?? {};
      check(['pass','return'].includes(verdict) && findings && reviewAreas.every(area=>text(findings[area])) &&
        Array.isArray(issues) && (verdict==='pass' ? !issues.length : issues.length &&
          issues.every(i=>s.cards.some(c=>c.id===i?.problemId) && text(i.reason))),
        'PROJECT_INDEPENDENT_REVIEW_INVALID');
      data.parameters={digest:s.handoff.digest,verdict,findings,issues,approvedVersion:s.handoff};
    } else {
      const card=s.cards.find(c=>c.id===s.active.identity.cardId);
      check(data.parameters && Object.keys(data.parameters).length===card.outputs.length,'EXPERT_OUTPUT_FIELDS');
      for (const f of card.outputs) {
        const row=Object.hasOwn(data.parameters,f.key) && data.parameters[f.key];
        const value=row?.value;
        if (!['cadSpec','rooms'].includes(f.key)) {
          check(row && text(row.unit),'PROJECT_OUTPUT_MISSING: '+f.key);
          data.parameters[f.key]={value:measured(value,row.unit,f),unit:f.unit};
        } else {
          check(row?.unit===f.unit && (text(value)||Number.isFinite(value)||f.key==='cadSpec'||f.key==='rooms'),
            'EXPERT_OUTPUT_INVALID: '+f.key);
          if (f.key==='cadSpec') {
            checkCadSpec(value);
            for (const b of bindingsFor(s)) check(b.part==='assembly' || value.parts.some(p=>p.id===b.part),
              'CARD_BINDING_PART_UNKNOWN: '+b.part);
          }
          if (f.key==='rooms') validateRooms(data.parameters.cadSpec?.value,value);
        }
      }
      check(Array.isArray(data.checks) && data.checks.length===card.checks.length && card.checks.every(k=>
        data.checks.some(row=>row.id===k.id && row.passed===true && text(row.evidence))),
        'EXPERT_CARD_CHECK_FAILED');
      if (card.id!=='dsh-cad-handoff') verifyResult(card,s.active,data);
      if (card.expertCard) data.boundParameters=bindParameters(card,s.active,s.baseline,data);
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

  function bindingsFor(s) {
    return (s.chosenCards ?? []).flatMap(c=>Object.values(s.results[c.id].boundParameters));
  }

  async function beginReview(s,rooms) {
    check(s.phase==='ready_for_review' && completed(s)===s.cards.length,'EXPERT_RESULTS_INCOMPLETE');
    const cad=s.cards.map(c=>s.results[c.id].parameters.cadSpec?.value).filter(Boolean);
    check(cad.length===1,'EXPERT_CAD_SPEC_REQUIRED');
    checkCadSpec(cad[0]);
    validateRooms(cad[0],rooms);
    const index=s.cards.map(c=>({id:c.id,result:s.results[c.id].receipt.result.sha256,
      calculations:s.results[c.id].receipt.calculations.sha256}));
    if (s.cardPlan) assertComplete(s.cardPlan);
    const handoff={cadSpec:cad[0],rooms,index,baselineVersion:s.baselineVersion,
      ...(s.chosenCards?.length ? {parameterBindings:bindingsFor(s)} : {}),
      route:s.route.receipt.result.sha256,baseline:s.startupApproval.result};
    const digest=sha(JSON.stringify(handoff));
    s.handoff={...handoff,digest};
    check(s.startupApproval?.planner===s.workers.planner,'PROJECT_CONTROLLER_REQUIRED');
    const evidence=s.cards.map(c=>({id:c.id,problem:c.problem,
      ...Object.fromEntries(['parameters','checks','basis','recommendation','sensitivity','boundParameters'].map(k=>[k,s.results[c.id][k]]))}));
    await startStep(s,'review',keyOf(s,'final-review','3.1'),{problem:'独立核对当前版本是否达到冻结基线',
      frozenBaseline:s.baseline.frozen, confirmedInputs:s.baseline.inputs, evidence,
      instructions:'独立复核功能、性能、风险和接口，覆盖内部机构、现实波动与供应商互换。parameters 提交 {verdict:"pass"或"return",findings:{function,performance,risk,interfaces},issues:[{problemId,reason}]}。不合格则指明应重算的问题，自己不要代改设计。'},[]);
  }

  function askFinal(s) {
    s.question=question('final',[{key:'final',options:['批准','退回'],
      question:'审核设计版本 '+s.baselineVersion+' / '+s.handoff.digest+
        '。请核对独立复核意见和建模规格后选择批准或退回。'}]);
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
          question:'需求基线有哪些错误或缺漏？请提供会影响设计的实际条件。'}]);
        save(s); return;
      }
      s.pendingRoute=true;
      s.baseline.frozen={...s.baseline.proposed,requirement:s.baseline.requirement};
      s.baseline.depth=s.baseline.frozen.depth;
      delete s.baseline.proposed;
      s.startupApproval={messageId,question:q.items[0].id,actor:s.root,planner:s.workers.planner,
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
        check((s.independentReview?.worker===s.workers.review && s.workers.review!==s.workers.planner &&
          s.independentReview.parameters.verdict==='pass' && s.independentReview.parameters.digest===s.handoff.digest),
          'PROJECT_INDEPENDENT_REVIEW_REQUIRED');
        s.approval={messageId,question:q.items[0].id,actor:s.root,digest:s.handoff.digest};
        s.phase='approved';
      } else s.phase='returned';
      save(s); return;
    } else {
      const unknown=s.inputFields.filter(item=>item.unit==='yes-no' && answers[item.key]==='未知');
      const deferred=unknown.filter(f=>s.active?.identity.stepId==='1.1' && Object.hasOwn(selectionFields,f.key));
      for (const f of s.inputFields.filter(item=>!unknown.includes(item))) s.baseline.inputs[f.key]={
        value:userValue(answers[f.key],f),
        unit:f.unit,group:f.group,question:f.question,source:{messageId,questionId:q.items.find(item=>item.key===f.key).id},
        baselineVersion:s.baselineVersion
      };
      if (deferred.length) {
        s.baseline.deferred=deferred.map(f=>({key:f.key,state:'未知',messageId}));
      }
      const retry=unknown.filter(item=>!deferred.includes(item));
      if (retry.length) {
        s.inputFields=retry;
        s.question=inputQuestions(retry,'该条件仍未知，请核实后确认。');
        save(s); return;
      }
      delete s.inputFields;
      if (s.waitingForBranch) {
        delete s.waitingForBranch;
        invalidate(s,[]);
        s.pendingRoute=true;
        save(s);
        return dispatch(s);
      }
      if (s.reconfirm) {
        delete s.reconfirm;
        await startBaseline(s); return;
      }
      if (s.active) {
        s.pendingSupply=Object.entries(s.baseline.inputs).filter(([name])=>s.active.requestKeys?.includes(name))
          .map(([name,v])=>({name,value:v.value,unit:v.unit,status:'human-confirmed',
            source:s.active.identity}));
        delete s.active.requestKeys;
        if (deferred.length && !s.pendingSupply.length) {
          delete s.pendingSupply;
          s.phase='solving';
          save(s);
          await ctx.subagents.prompt({requestId:randomUUID(),childSessionId:s.active.worker,delivery:'steer',
            content:[{type:'text',text:'本步分支条件仍未知。只整理基线，2.1 继续独立分支。'}]},AbortSignal.timeout(15_000));
          return;
        }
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
          check(TOPOLOGY.includes(role) && (role==='planner' ? parent===actor.id :
            workers.planner && parent===workers.planner), 'PROJECT_WORKER_WRONG_PARENT');
        }
        check(new Set(Object.values(workers)).size===Object.keys(workers).length,'EXPERT_WORKERS_NOT_DISTINCT');
        s={schema,analysisKind:'project',routingVersion:2,libraryVersion:1,taskId,root:actor.id,baselineVersion:'1',cards:[],workers,results:{},
          baseline:{requirement:{id:req.id,text:req.text},depth:text(data.depth) ? data.depth : 'CAD',inputs:{}}};
        await startBaseline(s);
        return view(s);
      }
      check(s.schema===schema && s.root===wf.seven_stage_root_session_id,'EXPERT_STATE_IDENTITY');
      if (!project(s) || s.routingVersion!==2) {
        check(root && ['status','record'].includes(action),'PROJECT_LEGACY_READ_ONLY');
        if (action==='status') return {...view(s),historical:true};
      }
      if (!root) {
        check(!s.pendingClose && s.active && s.active.worker===actor.id && s.workers[s.active.role]===actor.id &&
          (actor.parent===s.root || (s.workers.planner && actor.parent===s.workers.planner))
          && equal(args,s.active.identity),'EXPERT_STEP_IDENTITY_MISMATCH');
        if (action==='read') return {ok:true,packet:s.active.packet,dependencies:s.active.dependencies};
        if (action==='request') {
          check(!s.question && !s.pendingSupply && s.active.identity.cardId!=='final-review','EXPERT_QUESTION_UNAVAILABLE');
          const card=s.cards.find(c=>c.id===s.active.identity.cardId);
          const proposed=(s.active.role==='planner' || s.active.role==='design') &&
            Array.isArray(data.fields)
            ? data.fields.map(f=>field(f,true)) : [];
          if (s.active.role==='planner') {
            check(conditionGroups.includes(data.group),'PROJECT_CONDITION_GROUP_REQUIRED');
            for (const item of proposed) item.group=data.group;
          }
          if (card && proposed.length) {
            for (const f of proposed) {
              const declared=s.cards.flatMap(c=>c.inputs).find(x=>x.key===f.key);
              check(!declared || declared.unit===f.unit,'PROJECT_INPUT_UNIT_CONFLICT: '+f.key);
            }
            s.additionalInputs ??= {};
            const extras=s.additionalInputs[card.id] ??= [];
            extras.push(...proposed.filter(item=>![...card.inputs,...extras].some(input=>input.key===item.key)));
          }
          const requested=(Array.isArray(data.keys) ? (card?.inputs ?? []).filter(f=>data.keys.includes(f.key)) : proposed)
            .filter(f=>!Object.hasOwn(s.baseline.inputs,f.key));
          check(requested.length<=12 && new Set(requested.map(f=>f.key)).size===requested.length,'PROJECT_REQUEST_FIELDS_INVALID');
          check(requested.length,'EXPERT_NO_UNCONFIRMED_DECLARED_INPUT');
          s.inputFields=requested;
          s.active.requestKeys=requested.map(item=>item.key);
          s.question=inputQuestions(requested);
          s.phase='blocked'; save(s); informRoot(s);
          return {ok:true,phase:s.phase};
        }
        if (action==='support') {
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
        const record=data.cardId==='baseline' ? s.baselineAssessment : data.cardId==='route' ? s.route :
          data.cardId==='final-review' ? s.independentReview : s.results[data.cardId];
        const selected=data.archiveId && project(s) ? s.history?.find(r=>r.archiveId===data.archiveId) : record;
        check(selected,'EXPERT_RECORD_NOT_FOUND');
        return {ok:true,record:read(selected.receipt.result.path),calculations:read(selected.receipt.calculations.path)};
      }
      if (action==='capture') await capture(s,exec.agent,data.messageId);
      else if (action==='dispatch') await dispatch(s);
      else if (action==='review') throw Error('PROJECT_REVIEW_AUTOMATIC');
      else if (action==='revise') {
        check(!s.active && !s.pendingClose && !s.pendingSupply && s.startupApproval &&
          Array.isArray(data.keys) && data.keys.length && new Set(data.keys).size===data.keys.length &&
          data.keys.every(name=>Object.hasOwn(s.baseline.inputs,name)),'EXPERT_REVISION_INPUT_INVALID');
        const geometryKeys=['standardGear','standardCenter','shifted','internal'];
        const geometryChanged=data.keys.some(name=>geometryKeys.includes(name));
        const hubChanged=data.keys.some(k=>Object.hasOwn(selectionFields,k) && !geometryKeys.includes(k));
        const changedBranch=s.cardPlan && (geometryChanged || hubChanged);
        const impacted=s.cards.filter(task=>[...task.inputs,...(s.additionalInputs?.[task.id] ?? [])].some(item=>data.keys.includes(item.key)) ||
          (changedBranch && (geometryChanged && (task.id.startsWith('V2-H01-') || task.geometrySource) ||
            hubChanged && (task.id.startsWith('V2-E') || task.id==='V3-L01-006'))));
        s.inputFields=data.keys.map(name=>{
          const item=s.cards.flatMap(task=>task.inputs).find(input=>input.key===name);
          const value=s.baseline.inputs[name];
          return {...(item ?? {key:name,unit:value.unit,question:value.question ?? name}),group:value.group};
        });
        invalidate(s,impacted.map(task=>task.id));
        if (changedBranch) s.pendingRoute=true;
        s.reconfirm=data.keys.some(name=>s.baseline.inputs[name].group);
        for (const name of data.keys) delete s.baseline.inputs[name];
        if (s.reconfirm) {
          delete s.startupApproval;
          s.routeRequest={changedInputs:data.keys};
        }
        s.question=inputQuestions(s.inputFields);
        save(s);
      } else if (action==='retry_cards') {
        check(s.phase==='returned' && Array.isArray(data.cardIds) && data.cardIds.length
          && data.cardIds.every(id=>Object.hasOwn(s.results,id)) &&
          (s.independentReview?.parameters.verdict!=='return' ||
            s.independentReview.parameters.issues.every(issue=>data.cardIds.includes(issue.problemId))),
          'EXPERT_RETRY_CARDS_INVALID');
        s.rework=Object.fromEntries((s.independentReview?.parameters.issues ?? []).map(issue=>[issue.problemId,issue.reason]));
        invalidate(s,data.cardIds); save(s); await dispatch(s);
      } else {
        check(action==='status','EXPERT_ROOT_ACTION_DENIED');
        if (s.pendingClose || s.pendingSupply || s.pendingRoute) await dispatch(s);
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
    description:'工程分析。主对话直接 start，确认基线后总控编排任务。主对话用 messages/status/capture/dispatch/record/revise/retry_cards。'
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
