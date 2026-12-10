import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { checkCadSpec } from './cad-contract.js';
import { legacyMapping } from './expert-mapping.js';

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

function catalog(path, type) {
  check(path && isAbsolute(path) && existsSync(path),'EXPERT_TEMPLATE_LIBRARY_REQUIRED');
  const library=read(path);
  check(Array.isArray(library),'EXPERT_TEMPLATE_LIBRARY_INVALID');
  const cards=library.filter(c=>Array.isArray(c.appliesTo) && c.appliesTo.includes(type) && c.review?.status==='approved');
  const indexed=new Map();
  for (const c of cards) {
    const validFields=(values)=>Array.isArray(values) && values.every(f=>id(f.key) && text(f.unit))
      && new Set(values.map(f=>f.key)).size===values.length;
  check(id(c.id) && !['baseline','dsh-cad-handoff'].includes(c.id) && !indexed.has(c.id) && id(c.role) && text(c.revision)
      && text(c.problem) && text(c.method) && text(c.source)
      && text(c.review.reviewer) && text(c.review.author) && c.review.reviewer!==c.review.author
      && validFields(c.inputs) && c.inputs.every(f=>text(f.question))
      && validFields(c.outputs) && c.outputs.length && Array.isArray(c.dependencies)
      && c.dependencies.every(d=>id(d.cardId) && id(d.field) && text(d.unit))
      && Array.isArray(c.checks) && c.checks.length
      && c.checks.every(k=>id(k.id) && text(k.criterion) && Array.isArray(k.legacySteps)
        && k.legacySteps.length && k.legacySteps.every(step=>legacyMapping[step]?.[0]==='card'))
      && new Set(c.checks.map(k=>k.id)).size===c.checks.length,'EXPERT_TEMPLATE_INVALID: '+c.id);
    indexed.set(c.id,c);
  }
  check(cards.length,'EXPERT_NO_REVIEWED_TEMPLATES');
  for (const c of cards) for (const d of c.dependencies)
    check(indexed.get(d.cardId)?.outputs.some(f=>f.key===d.field && f.unit===d.unit),
      'EXPERT_DEPENDENCY_INVALID: '+c.id+' / '+d.cardId+'.'+d.field);
  const units=new Map();
  for (const c of cards) for (const f of c.inputs) {
    check(!units.has(f.key) || units.get(f.key)===f.unit,'EXPERT_INPUT_UNIT_CONFLICT: '+f.key);
    units.set(f.key,f.unit);
  }
  return cards;
}

function orderCards(cards, selected) {
  check(Array.isArray(selected) && selected.length && new Set(selected).size===selected.length
    && selected.every(x=>cards.some(c=>c.id===x)), 'EXPERT_SELECTION_INVALID');
  const pending=cards.filter(c=>selected.includes(c.id));
  const ordered=[];
  while (pending.length) {
    const i=pending.findIndex(c=>c.dependencies.every(d=>ordered.some(p=>p.id===d.cardId)));
    check(i>=0,'EXPERT_SELECTION_MISSING_DEPENDENCY_OR_CYCLE');
    ordered.push(pending.splice(i,1)[0]);
  }
  if (!ordered.some(c=>c.outputs.some(f=>f.key==='cadSpec'))) {
    // Project handoff uses actual card results. It is a DSH step, not a handbook recommendation.
    ordered.push({
      id:'dsh-cad-handoff',revision:'1',role:'design',problem:'整理当前机器的实际零件与装配规格',
      source:'DSH CAD交付契约及本任务已经存档的专家卡结论',
      method:'按装配关系生成零件和定位。每个尺寸注明本任务依据。初筛、手册算例和静态资料保持其限制；关键制造尺寸、选型、配合或基准缺证时登记缺项，不输出可建模的占位规格。',
      inputs:[{key:'cad_geometry_evidence',unit:'text',required:false,
        question:'请提供会改变实际建模的缺失尺寸、安装基准、接口及对应图纸或实测来源；逐项说明单位'}],
      outputs:[{key:'cadSpec',unit:'1'}],
      checks:[{id:'real-geometry',criterion:'逐件核实尺寸、材料/型号、关键公差、安装接口和相对基准的位姿，并保留依据。',
        legacySteps:['5.5','5.8','6.3','6.9','6.10']}],
      dependencies:ordered.flatMap(c=>c.outputs.map(f=>({cardId:c.id,field:f.key,unit:f.unit})))
    });
  }
  return ordered;
}

function question(kind, rows) {
  return {kind,items:rows.map(({key,question,options})=>({
    key,id:'expert_'+randomUUID().replaceAll('-',''),header:'专家卡审核',question,
    ...(options ? {options:options.map(label=>({label,description:label==='批准' ?
      '同意此版本用于建模登记' : '退回当前版本继续修订'}))} : {})
  }))};
}

function inputValue(answer, unit) {
  if (unit==='text') {
    check(text(answer),'EXPERT_INPUT_VALUE_REQUIRED');
    return answer;
  }
  const match=/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(.*)$/i.exec(answer.trim());
  check(match && match[2]===unit && Number.isFinite(Number(match[1])),'EXPERT_INPUT_UNIT_REQUIRED: '+unit);
  return Number(match[1]);
}

export function installExpertCards(ctx, {stateDir, templates, actorOf, currentWorkflow, userMessages, answersOf, message}) {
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
  const view=s=>({ok:true,taskId:s.taskId,phase:s.phase,baselineVersion:s.baselineVersion,
    completed:completed(s),total:s.cards.length,candidates:s.candidates.map(c=>({id:c.id,problem:c.problem,
      revision:c.revision,source:c.source,dependencies:c.dependencies})), baseline:s.baseline,
    question:s.question,lastError:s.lastError,active:s.active?.identity,
    review:s.handoff ? {digest:s.handoff.digest,cadSpec:s.handoff.cadSpec,
      cards:s.cards.map(c=>({id:c.id,parameters:s.results[c.id].parameters,basis:s.results[c.id].basis}))} : undefined,
    cards:s.cards.map(c=>({id:c.id,problem:c.problem,complete:Object.hasOwn(s.results,c.id)}))});

  function envelope(s,current) {
    return {...current.identity,
      base:'你是专家卡执行子代理。只处理当前任务包，使用 engineering_analysis_step 并在工具参数顶层原样回填四个身份字段。submit 写入 parameters、checks、calculations、basis、unresolved。需要用户事实时用 request，交回控制后结束回合。',
      packet:JSON.stringify(current.packet),dependencies:current.dependencies};
  }

  function activate(s, agent) {
    const service=memory();
    service.enroll?.(agent);
    service.activate(agent,envelope(s,s.active));
    workerTasks.set(actorOf(agent).id,s.taskId);
  }
  ctx.on('agent/created',({agent})=>{
    const pending=reserved.get(actorOf(agent)?.id);
    if (pending) activate(pending,agent);
  });

  async function dispatch(s) {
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
        s.question=question('selection',[{key:'selection',
          question:'确认开工基线和候选专家卡。自填需启用的卡 ID JSON 数组。'+
            JSON.stringify(s.candidates.map(c=>({id:c.id,problem:c.problem,source:c.source})))+
            '。基线 '+JSON.stringify(s.baseline)}]);
      }
      save(s);
    }
    if (s.question || s.active || !s.cards.length || s.approval) return;
    const card=s.cards.find(c=>!Object.hasOwn(s.results,c.id));
    if (!card) {
      s.phase='ready_for_review'; delete s.lastError; save(s); return;
    }
    const missing=card.inputs.filter(f=>f.required!==false && !Object.hasOwn(s.baseline.inputs,f.key));
    if (missing.length) {
      s.phase='blocked';
      s.question=question('input',missing.map(f=>({key:f.key,
        question:card.problem+'。'+f.question+' 单位 '+f.unit+'。'})));
      s.inputFields=missing;
      save(s); return;
    }
    const identity=cardKey(s,card);
    const inputs=Object.fromEntries(card.inputs.filter(f=>Object.hasOwn(s.baseline.inputs,f.key))
      .map(f=>[f.key,s.baseline.inputs[f.key]]));
    const dependencies=card.dependencies.map(d=>{
      const result=s.results[d.cardId];
      const value=result?.parameters[d.field];
      check(value && value.unit===d.unit && ['number','string'].includes(typeof value.value),
        'EXPERT_DEPENDENCY_UNAVAILABLE: '+d.cardId+'.'+d.field);
      return {name:d.cardId+'.'+d.field,value:value.value,unit:value.unit,status:'reviewed',
        source:keyOf(s,d.cardId,result.identity.stepId)};
    });
    await startStep(s,card.role,identity,{problem:card.problem,method:card.method,source:card.source,
      templateRevision:card.revision,checks:card.checks,outputs:card.outputs,inputs,
      inputFields:card.inputs,dependencyArchives:card.dependencies.map(d=>({
        cardId:d.cardId,field:d.field,computedAtVersion:s.results[d.cardId].identity.baselineVersion
      }))},dependencies);
  }

  async function startStep(s,role,identity,packet,dependencies) {
    const previous=s.workers[role];
    const worker=previous ?? randomUUID();
    s.workers[role]=worker;
    s.active={identity,worker,packet,dependencies};
    s.phase='solving';
    delete s.lastError;
    save(s);
    try {
      const agent=workerOf(worker);
      if (agent) {
        await activate(s,agent);
        if (typeof agent.followup==='function') agent.followup(message('处理专家卡当前任务 '+identity.stepId));
        else await ctx.subagents.prompt({requestId:randomUUID(),childSessionId:worker,delivery:'steer',
          content:[{type:'text',text:'处理当前专家卡任务 '+identity.stepId}]},AbortSignal.timeout(15_000));
      } else {
        check(!previous,'EXPERT_WORKER_UNAVAILABLE');
        reserved.set(worker,s);
        try {
          const handle=await ctx.subagents.startActivation({provider:'fork',label:'专家卡 '+role,
            childId:worker,parent:ctx.agents.get(s.root),maxDepth:1,delivery:'caller',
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

  function archive(s,data) {
    const {identity,worker}=s.active;
    check(text(data.calculations) && Array.isArray(data.basis) && data.basis.length
      && data.basis.every(text) && Array.isArray(data.unresolved) && !data.unresolved.length,
      'EXPERT_EVIDENCE_OR_UNRESOLVED');
    const directory=join(stateDir,s.taskId+'.expert-records');
    mkdirSync(directory,{recursive:true});
    const name=join(directory,randomUUID());
    const parameters=data.parameters;
    const result={identity,parameters,checks:data.checks,basis:data.basis,unresolved:data.unresolved};
    const receipt={
      result:persist(name+'.result.json',result),
      calculations:persist(name+'.calculations.json',{identity,worker,calculations:data.calculations})
    };
    if (identity.stepId==='1.1') s.baselineAssessment={...result,receipt};
    else s.results[identity.cardId]={...result,receipt};
    delete s.active;
    s.pendingClose={identity,worker,receipt};
    s.phase='closing';
    save(s);
  }

  function submit(s,data) {
    if (s.active.identity.stepId==='1.1') {
      check(text(data.parameters?.assessment),'EXPERT_BASELINE_ASSESSMENT_REQUIRED');
    } else {
      const card=s.cards.find(c=>c.id===s.active.identity.cardId);
      check(data.parameters && Object.keys(data.parameters).length===card.outputs.length,'EXPERT_OUTPUT_FIELDS');
      for (const f of card.outputs) {
        const row=Object.hasOwn(data.parameters,f.key) && data.parameters[f.key];
        const value=row?.value;
        check(row?.unit===f.unit && (text(value)||Number.isFinite(value)||f.key==='cadSpec'),
          'EXPERT_OUTPUT_INVALID: '+f.key);
        if (f.key==='cadSpec') checkCadSpec(value);
      }
      check(Array.isArray(data.checks) && data.checks.length===card.checks.length && card.checks.every(k=>
        data.checks.some(row=>row.id===k.id && row.passed===true && text(row.evidence))),
        'EXPERT_CARD_CHECK_FAILED');
    }
    archive(s,data);
  }

  function invalidate(s,ids) {
    const affected=new Set(ids);
    for (const c of s.cards) if (c.dependencies.some(d=>affected.has(d.cardId))) affected.add(c.id);
    for (const key of affected) delete s.results[key];
    s.baselineVersion=String(Number(s.baselineVersion)+1);
    delete s.approval; delete s.handoff;
    s.phase='blocked';
  }

  function beginReview(s,rooms) {
    check(s.phase==='ready_for_review' && completed(s)===s.cards.length,'EXPERT_RESULTS_INCOMPLETE');
    const cad=s.cards.map(c=>s.results[c.id].parameters.cadSpec?.value).filter(Boolean);
    check(cad.length===1,'EXPERT_CAD_SPEC_REQUIRED');
    checkCadSpec(cad[0]);
    const parts=Array.isArray(rooms) ? rooms.flatMap(r=>r.parts ?? []) : [];
    const roomNames=new Set((rooms ?? []).map(r=>r.name));
    check(rooms.length && roomNames.size===rooms.length && rooms.every(r=>text(r.name) &&
      ['structural','transmission','housing','support','spring','thermal','corrosion'].includes(r.type) &&
      text(r.why) && Array.isArray(r.parts) && r.parts.length && Array.isArray(r.depends_on ?? []) &&
      (r.depends_on ?? []).every(name=>name!==r.name && roomNames.has(name))), 'EXPERT_ROOMS_INVALID');
    check(parts.length===cad[0].parts.length && new Set(parts).size===parts.length
      && cad[0].parts.every(p=>parts.includes(p.id)), 'EXPERT_ROOM_PARTS_MISMATCH');
    const index=s.cards.map(c=>({id:c.id,result:s.results[c.id].receipt.result.sha256,
      calculations:s.results[c.id].receipt.calculations.sha256}));
    const handoff={cadSpec:cad[0],rooms,index,baselineVersion:s.baselineVersion};
    const digest=sha(JSON.stringify(handoff));
    s.handoff={...handoff,digest};
    s.question=question('final',[{key:'final',options:['批准','退回'],
      question:'审核设计版本 '+s.baselineVersion+' / '+digest+'。逐卡查看记录后选择批准或退回。'}]);
    s.phase='final_review'; save(s);
  }

  async function capture(s,agent,messageId) {
    const q=s.question;
    check(q,'EXPERT_NO_ACTIVE_QUESTION');
    const record=userMessages(agent).find(r=>r.id===messageId && r.source==='user-question');
    check(record,'EXPERT_HOST_ANSWER_REQUIRED');
    const answers=answersOf(agent,record,q);
    check(q.items.every(item=>text(answers[item.key])),'EXPERT_ANSWER_INCOMPLETE');
    delete s.question;
    if (q.kind==='selection') {
      s.cards=orderCards(s.candidates,JSON.parse(answers.selection));
      s.startupApproval={messageId,question:q.items[0].id};
    } else if (q.kind==='final') {
      check(['批准','退回'].includes(answers.final),'EXPERT_REVIEW_VERDICT_REQUIRED');
      if (answers.final==='批准') {
        s.approval={messageId,question:q.items[0].id,actor:s.root,digest:s.handoff.digest};
        s.phase='approved';
      } else s.phase='returned';
      save(s); return;
    } else {
      for (const f of s.inputFields) s.baseline.inputs[f.key]={
        value:inputValue(answers[f.key],f.unit),unit:f.unit,source:{messageId,questionId:q.items.find(item=>item.key===f.key).id},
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
    if (root && action==='templates') {
      check(templates && isAbsolute(templates) && existsSync(templates),'EXPERT_TEMPLATE_LIBRARY_REQUIRED');
      const library=read(templates);
      check(Array.isArray(library),'EXPERT_TEMPLATE_LIBRARY_INVALID');
      return {ok:true,machineTypes:[...new Set(library.filter(c=>c.review?.status==='approved')
        .flatMap(c=>c.appliesTo))]};
    }
    if (root && action==='lookup') {
      const index=templates && join(dirname(templates),'handbook-index.jsonl');
      const {query}=JSON.parse(args.dataJson || '{}');
      check(index && existsSync(index),'EXPERT_HANDBOOK_INDEX_UNAVAILABLE');
      check(text(query) && query.length<=200,'EXPERT_LOOKUP_QUERY_REQUIRED');
      const terms=query.toLowerCase().trim().split(/\s+/);
      const hits=[];
      for (const line of readFileSync(index,'utf8').split('\n')) {
        if (!line || !terms.every(t=>line.toLowerCase().includes(t))) continue;
        const row=JSON.parse(line);
        hits.push({...row,references:row.references.slice(0,2)});
        if (hits.length>=12) break;
      }
      return {ok:true,hits,note:'reference 条目用于回原页和复核，只有 released-scope 条目可按已审核用途派发。'};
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
        const req=userMessages(exec.agent).find(x=>x.id===data.requirementMessageId && x.source==='user');
        check(req && text(data.boundary) && text(data.operatingConditions) && text(data.depth),
          'EXPERT_BASELINE_REQUIRED');
        check(!existsSync(join(stateDir,taskId+'.json')),'EXPERT_LEGACY_TASK_ALREADY_STARTED');
        memory();
        const candidates=catalog(templates,data.machineType), workers=data.workers ?? {};
        for (const [role,worker] of Object.entries(workers)) {
          check(id(role) && actorOf(ctx.agents.get(worker))?.parent===actor.id,'EXPERT_WORKER_NOT_DIRECT_CHILD');
        }
        check(new Set(Object.values(workers)).size===Object.keys(workers).length,'EXPERT_WORKERS_NOT_DISTINCT');
        s={schema,taskId,root:actor.id,baselineVersion:'1',candidates,cards:[],workers,results:{},
          baseline:{requirement:{id:req.id,text:req.text},machineType:data.machineType,boundary:data.boundary,
            operatingConditions:data.operatingConditions,depth:data.depth,inputs:{}}};
        await startStep(s,'design',keyOf(s,'baseline','1.1'),{problem:'梳理任务基线及决定性缺项',
          outputs:['assessment'],baseline:s.baseline,candidates:candidates.map(c=>({id:c.id,problem:c.problem,
            inputs:c.inputs,outputs:c.outputs}))},[]);
        return view(s);
      }
      check(s.schema===schema && s.root===wf.seven_stage_root_session_id,'EXPERT_STATE_IDENTITY');
      if (!root) {
        check(!s.pendingClose && s.active && s.active.worker===actor.id && actor.parent===s.root
          && equal(args,s.active.identity),'EXPERT_STEP_IDENTITY_MISMATCH');
        if (action==='read') return {ok:true,packet:s.active.packet,dependencies:s.active.dependencies};
        if (action==='request') {
          check(!s.question && s.active.identity.stepId!=='1.1','EXPERT_QUESTION_UNAVAILABLE');
          const card=s.cards.find(c=>c.id===s.active.identity.cardId);
          const requested=Array.isArray(data.keys) ? card.inputs.filter(f=>data.keys.includes(f.key) &&
            !Object.hasOwn(s.baseline.inputs,f.key)) : [];
          check(requested.length,'EXPERT_NO_UNCONFIRMED_DECLARED_INPUT');
          s.inputFields=requested;
          s.question=question('input',requested.map(f=>({key:f.key,question:f.question+' 单位 '+f.unit+'。'})));
          s.phase='blocked'; save(s); informRoot(s);
          return {ok:true,phase:s.phase};
        }
        check(action==='submit' && !s.question && !s.pendingSupply,'EXPERT_STEP_ACTION_DENIED');
        workerTasks.set(actor.id,s.taskId);
        submit(s,data);
        return {ok:true,phase:s.phase};
      }
      if (action==='record') {
        const record=data.cardId==='baseline' ? s.baselineAssessment : s.results[data.cardId];
        check(record,'EXPERT_RECORD_NOT_FOUND');
        return {ok:true,record:read(record.receipt.result.path),calculations:read(record.receipt.calculations.path)};
      }
      if (action==='capture') await capture(s,exec.agent,data.messageId);
      else if (action==='dispatch') await dispatch(s);
      else if (action==='review') beginReview(s,data.rooms);
      else if (action==='revise') {
        check(!s.active && !s.pendingClose && Array.isArray(data.keys) && data.keys.length
          && data.keys.every(k=>Object.hasOwn(s.baseline.inputs,k)),'EXPERT_REVISION_INPUT_INVALID');
        const impacted=s.cards.filter(c=>c.inputs.some(f=>data.keys.includes(f.key)));
        check(impacted.length,'EXPERT_REVISION_INPUT_INVALID');
        invalidate(s,impacted.map(c=>c.id));
        s.inputFields=[...new Map(impacted.flatMap(c=>c.inputs).filter(f=>data.keys.includes(f.key))
          .map(f=>[f.key,f])).values()];
        for (const f of s.inputFields) delete s.baseline.inputs[f.key];
        s.question=question('input',s.inputFields.map(f=>({key:f.key,question:f.question+' 单位 '+f.unit+'。'})));
        save(s);
      } else if (action==='retry_cards') {
        check(s.phase==='returned' && Array.isArray(data.cardIds) && data.cardIds.length
          && data.cardIds.every(id=>Object.hasOwn(s.results,id)),'EXPERT_RETRY_CARDS_INVALID');
        invalidate(s,data.cardIds); save(s); await dispatch(s);
      } else check(action==='status','EXPERT_ROOT_ACTION_DENIED');
      return view(s);
    } finally { active.delete(taskId); }
  }

  function informRoot(s) {
    ctx.agents.get(s.root)?.steer?.(message('专家卡任务 '+s.taskId+' 已进入 '+s.phase+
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
    description:'专家卡分析。主对话 templates/lookup/start/status/capture/dispatch/record/review/revise/retry_cards。lookup 按关键字检索手册索引。执行子代理 read/request/submit 严格带任务包四个身份字段。',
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
  return {belongs:taskId=>existsSync(pathOf(taskId)),afterTurn};
}
