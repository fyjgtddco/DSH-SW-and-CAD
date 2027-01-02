// 仅临时宿主回放。所有题目、证据、计算与批准均为测试数据。
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import test from 'node:test';
const installed=process.argv.includes('--installed');
const eng=installed ? join(homedir(),'.dsh','profiles','desktop','node_modules','dsh-sw-and-cad','engineering')
  : fileURLToPath(new URL('../../../',import.meta.url));
const moduleAt=name=>import(pathToFileURL(join(eng,'plugins',name)));
const {install}=await moduleAt('dsh-engineering-seven-stage/lib/index.js');
const {createStepMemory}=await moduleAt('dsh-engineering-context-isolation/lib/step-memory.js');
const {decide,scopePlan}=await moduleAt('dsh-engineering-seven-stage/lib/card-library/catalog.js');
const {resolveCardPackageDir}=await moduleAt('dsh-engineering-seven-stage/lib/card-library/card-package.js');
for(const parallel of [false,true])test('按机械范围选卡并由 AI 回填设计值 · '+(parallel?'并行':'串行'), {skip:!installed && !resolveCardPackageDir() && '源码树未下载卡包，可用 --installed 回放安装版'},async()=>{
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug008-choices-'));
  const previousParallel=process.env.DSH_EXPERT_PARALLEL;
  delete process.env.DSH_EXPERT_PARALLEL;
  try {
    const taskId = 'job', rootId = 'root';
    const workflowFile = join(dir, 'workflow.json');
    const stateDir = join(dir, 'seven_stage');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03',
      ...(parallel ? {analysis_entry:'direct',parallel_mode:'parallel',max_subagents:3} : {param_depth:'full',prefill_parallel:'E'}) }));
    const statePath = join(stateDir, taskId + '.expert.json');
    const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
    const agents = new Map(), hooks = new Map(), spawned = [], steered = [];
    const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂（演示用）。' }] }];
    function makeAgent(id, parentSession, header = {}) {
      const a = { session: { id, header: { id, parentSession, ...header }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
        status: 'running', followup: m => { a.status = 'running'; steered.push({ id, text: JSON.stringify(m) }); }, steer: () => {} };
      agents.set(id, a); return a;
    }
    const root = makeAgent(rootId, null);
    let plannerWake;
    const otherMessage={id:'real',role:'user',source:{kind:'user',rpcId:'ordinary'},content:[{type:'text',text:'保留我的补充'}]};
    const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
    let tool;
    install({ agents, engineeringStepMemory: memory, subagents: {
      async startActivation(spec) {
        const snapshot=state(),{workers}=snapshot;
        const active=snapshot.codingJob?.active?.worker===spec.childId?snapshot.codingJob.active:snapshot.active;
        const parentId=active.role==='planner' ? rootId : workers.planner;
        assert.equal(spec.parent,agents.get(parentId),active.role+' 必须由指定的在线父会话派出');
        const delegationDepth=(spec.parent.session.header.delegationDepth??0)+1;
        assert.equal(delegationDepth,active.role==='planner'?1:2);
        assert.ok(delegationDepth<=spec.maxDepth);
        const created = makeAgent(spec.childId, parentId, { origin: 'subagent', delegationDepth, isSeeded: false });
        hooks.get('agent/created')({ agent: created });
        if(spec.label==='联网检索')return {childId:spec.childId,result:hooks.get('agent/pre-step')({
          agent:created,messages:[{source:{kind:'agent-message',senderSessionId:parentId},content:spec.prompt}]})};
        spawned.push({ id: spec.childId, label: spec.label });
        return { childId: spec.childId, result: Promise.resolve() };
      },
      async prompt(req) {
        if(!agents.has(req.childSessionId)){
          assert.equal(req.childSessionId,state().workers.planner);
          const agent=makeAgent(req.childSessionId,rootId,{origin:'subagent',delegationDepth:1,isSeeded:false});
          hooks.get('agent/created')({agent});
          const messages=[{id:'wake',role:'user',source:{kind:'user',rpcId:req.requestId},content:req.content}];
          if(parallel)messages.push(otherMessage);
          plannerWake=hooks.get('agent/pre-step')({agent,messages,turn:3,step:1},()=>({kind:'enter',messages}));
          return {messageId:'wake'};
        }
        const live=agents.get(req.childSessionId);
        live.status='running';
        steered.push({id:req.childSessionId,text:req.content.map(c=>c.text).join('')});
        return {ok:true};
      },
      listDescendants: async () => [], lastTurnEnd: () => null,
    }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
    const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);

    // 宿主 ask_user_question 的真实回执形状：{id,selected:[label]} 或 {id,selected:[],custom:'...'}
    const hostReply = (items, mode) => {
      const id = 'ans-' + rootMessages.length, callId = 'ask-' + id;
      const questions = items.map(q => ({ ...q, options: q.options ? q.options.map(o => ({ label: o.label, description: o.description })) : undefined }));
      rootMessages.push({ role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: callId, arguments: { questions } }] },
        { id, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId },
          content: [{ type: 'text', text: JSON.stringify({ answers: mode(items) }) }] });
      return id;
    };
    const expectChoices = (items, label) => {
      assert.ok(items.length > 0, label + ': 应有题目');
      for (const item of items) {
        assert.ok(Array.isArray(item.options), `${label}: 参数题 ${item.key} 必须带 options（不能是填空题）`);
        assert.ok(item.options.length >= 2 && item.options.length <= 4, `${label}: ${item.key} 选项数必须为 2–4，实际 ${item.options.length}`);
        const labels = item.options.map(o => o.label);
        assert.ok(item.options.every(o => typeof o.label === 'string' && o.label.trim() && typeof o.description === 'string'), `${label}: ${item.key} 选项须为 {label,description}`);
        assert.equal(new Set(labels).size, labels.length, `${label}: ${item.key} 选项不得重复`);
      }
    };
    const reply=async (choose=()=>0,items=state().question.items)=>call(root,'capture',{messageId:hostReply(items,
      rows=>rows.map(q=>({id:q.id,selected:[q.options[choose(q)].label]})))});
    const act=(action,data)=>{
      const a=state().active;
      return call(agents.get(a.worker),action,data,a.identity);
    };
    const submit=(parameters,extra={})=>act('submit',{parameters,calculations:'按临时夹具方案推导',
      recommendation:'保留设计验证余量',checks:[{id:'check',passed:true,evidence:'回放核对'}],
      basis:['临时夹具 R1'],unresolved:[],...extra});
    // 负例分别使用同一未提交快照，验证字段拒收，不占用主路径的真实轮次。
    const rejected=async fn=>{
      const snapshot=readFileSync(statePath);
      const result=await fn();
      assert.equal(result.ok,false);
      writeFileSync(statePath,snapshot);
      return result;
    };
    const badSubmit=parameters=>rejected(()=>submit(parameters));
    const next=async a=>{
      hooks.get('agent/turn-stopping')({agent:agents.get(a.worker)});
      // 2.1 提交后总控被回收，首次派 Design 必须恢复原总控，不能平挂到主对话。
      if(a.identity.cardId==='route'&&!plannerWake)agents.delete(a.worker);
      await new Promise(resolve=>setTimeout(resolve,25));
      const r=await call(root,'status');
      assert.ok(r.ok && !r.lastError,JSON.stringify(r).slice(-500));return r;
    };
    const finish=async (parameters,extra)=>{
      const a=state().active,r=await submit(parameters,extra);
      assert.equal(r.phase,'closing',JSON.stringify(r).slice(-500));
      return next(a);
    };
    const gate=code=>{
      const r=spawnSync('python',['-B','-c',
        'import sys;sys.path.insert(0,sys.argv[1]);from expert_stage_gate import read_design; r=read_design("job","root");assert r.get("code","OK")==sys.argv[2],r',
        join(eng,'tools'),code],
        {env:{...process.env,DSH_SEVEN_STAGE_STATE_DIR:stateDir},encoding:'utf8'});
      assert.equal(r.status,0,r.stderr);
    };
    let st=await call(root,'start',parallel?{}:{requirementMessageId:'raw',parallel:true});
    assert.equal(state().flowVersion,3);
    if(parallel){
      assert.equal(state().baseline.depth,undefined);
      assert.equal(state().parallel.maxConcurrency,3);
    }
    assert.equal(!!state().parallel?.requested,parallel);
    assert.ok(!state().parallel?.enabled,'2.5 前不得开始并行求解');
    assert.ok(st.question,JSON.stringify(st));
    // 流程前先问资料情况（三选一原文），未答只问这一题。
    {
      const m=st.question.items;
      assert.deepEqual(m.map(q=>q.key),['scopeMaterials']);
      expectChoices(m,'资料情况');
      assert.equal(m[0].question,'您是否有相关的材料');
      assert.deepEqual(m[0].options.map(o=>o.label),['我有，但是部分需要你联网搜索','我没有，都需要你联网搜索','我有，无需你联网搜索']);
      assert.equal((await call(root,'capture',{answers:m.map(q=>({id:q.id,selected:[q.options[0].label]}))})).error,'EXPERT_HOST_ANSWER_REQUIRED');
      assert.equal(spawned.length,0);
      st=await reply(q=>q.key==='scopeMaterials'?2:0);
      assert.equal(state().baseline.inputs.scopeMaterials.value,'我有，无需你联网搜索');
      assert.ok(st.question,JSON.stringify(st).slice(-300));
      assert.deepEqual(st.question.items.map(q=>q.key),['scopePurpose','scopeSite','scopeMotion']);
    }
    const items=st.question.items;
    assert.equal((await call(root,'capture',{answers:items.map(q=>({id:q.id,selected:[q.options[0].label]}))})).error,'EXPERT_HOST_ANSWER_REQUIRED');
    expectChoices(items,'范围');
    assert.deepEqual(items.map(q=>q.key),['scopePurpose','scopeSite','scopeMotion']);
    assert.equal(spawned.length,0);
    assert.equal((await call(root,'capture',{messageId:'raw'})).error,'EXPERT_HOST_ANSWER_REQUIRED');
    assert.equal((await reply(()=>0,items.map(q=>({...q,options:[...q.options].reverse()})))).error,'EXPERT_ANSWER_INCOMPLETE');
    hostReply(items,rows=>rows.map(q=>({id:q.id,selected:[q.options[q.key==='scopePurpose'?1:0].label]})));
    st=await call(root,'capture');
    assert.equal(st.ok,true,JSON.stringify(st).slice(-180));
    assert.deepEqual(st.question.items.map(q=>q.key),['scopeInterface','scopeContact','scopeDuty']);
    expectChoices(st.question.items,'建模边界');
    st=await reply(q=>q.key==='scopeContact'?3:0);
    assert.equal(st.active?.stepId,'1.1',JSON.stringify(st).slice(-500));
    assert.ok(state().active.packet.recall);
    assert.equal(state().baseline.inputs.scopePurpose.value,'抓取搬运工件');
    const bad={group:'functions',fields:[{key:'scopeLoad',unit:'text',question:'连杆长度？',options:['长','短']}]};
    assert.equal((await act('request',bad)).error,'PROJECT_SCOPE_ONLY');
    const params={functions:['抓取搬运工件'],operatingConditions:['桌面'],boundaries:['平面内移动'],
      acceptance:['可达且无干涉'],depth:'详细设计'};
    assert.equal((await finish(params)).question.kind,'startup');
    assert.equal((await reply()).active.cardId,'route');
    assert.match(state().active.packet.cardReviewHelp,/scope 逐字摘取/);
    const plan=state().cardPlan, ids=plan.selected.map(c=>c.id);
    const checkSources=!installed||Array.isArray(plan.selectionOptimization?.dispositionIds);
    const projected=memory.project({sessionId:state().active.worker,messages:[],tools:[{name:'engineering_analysis_step'}]}).options;
    const initial=JSON.parse(JSON.parse(projected.messages[1].content[0].text).packet);
    assert.deepEqual(Object.keys(initial.submission.designDependencies),ids);
    assert.deepEqual(initial.submission.data.parameters.modelChecks.map(x=>x.scopeKey),plan.requiredChecks);
    assert.deepEqual(initial.submission.data.unresolved,[]);
    assert.ok(initial.confirmedInputs.scopePurpose&&!initial.baseline.inputs);
    for(const r of plan.relations.filter(r=>r.mode.startsWith('全选')))assert.ok(initial.submission.designDependencies[r.owner].includes(r.target));
    assert.ok(ids.includes('V5-C01-014') && ids.includes('V5-C01-015'));
    const free={...state().baseline.frozen,scopeFirst:true};
    free.inputs.scopePurpose.value='空载轨迹演示';
    assert.ok(!decide(free).selected.some(c=>c.id==='V5-C01-014'));
    assert.deepEqual(scopePlan({requirement:{text:'桌面空载平面机械臂'},inputs:{}}).questions,[]);
    // 总控从自动路线以外补选控制接口卡。不能伪造已读、跳过原文或用回执替代项目事实。
    const extra='V5-C01-023';
    assert.ok(!ids.includes(extra));
    const page=await act('prepare',{terms:['控制方式',extra],ids:[extra]});
    // 【2026-12-26 · 机械臂任务 20261226_161237_6AA8BB85 · BUG-06】只读取证类 prepare 不计入往返次数，
    // 回执不再带 round/remaining；rounds.used 保持为 0，后续 submit 仍从 round=1 起计。
    assert.equal(page.round,undefined);
    assert.equal(page.remaining,undefined);
    assert.equal(state().rounds.used,0);
    assert.ok(page.groups.some(g=>g.cards.some(c=>c.id===extra)),JSON.stringify(page).slice(0,150));
    ids.push(extra);
    const final='V5-C01-015';
    const values={length:150,width:30,height:20,diameter:80,thickness:12};
    const modelParts=[
      {id:'base',to:'ground',datum:'底面中心',shape:'cylinder',dimensions:{直径:final+'.diameter',厚度:final+'.thickness'}},
      {id:'link',to:'base',datum:'基座上表面',shape:'box',dimensions:{杆长:final+'.length',宽度:final+'.width',高度:final+'.height'}}
    ];
    const modelChecks=[{part:'assembly',basis:extra+'.decision',criterion:'复核控制接口与点位运动匹配'}];
    const problems=ids.map(id=>({id,role:'design',problem:'确定'+id+'的设计结果',method:'按本卡方法推导并复核',
      inputs:[],outputs:id===final?Object.keys(values).map(key=>({key,unit:'mm'})):[{key:'decision',unit:'text'}],
      dependencies:plan.relations.filter(r=>r.owner===id).map(r=>({cardId:r.target,field:'decision',unit:'text'})),
      checks:[{id:'check',criterion:'校验适用性和设计结果'}]}));
    if(checkSources)problems.find(c=>c.id===final).inputs.push({key:'initialSpan',value:300,unit:'mm',question:'按两段等长连杆选定的设计跨度'});
    assert.equal((await badSubmit({problems:[{...problems[0],inputs:bad.fields}]})).error,'PROJECT_SCOPE_ONLY');
    assert.equal((await badSubmit({problems:[problems[0]]})).error,'PROJECT_DIMENSION_OUTPUT_REQUIRED');
    const miss=await badSubmit({problems});
    assert.match(miss.error,/CARD_READ_REQUIRED/);
    assert.equal(miss.cardBodies[0].id,extra);
    assert.equal(miss.cardBodies[0].body,page.cards[0].body);
    const read=page;
    assert.ok(read.ok,JSON.stringify(read).slice(0,150));
    const audit={scope:'抓取搬运工件',why:'搬运任务需明确点位运动控制接口',exclusionCheck:'本步仅作控制接口归类，不选择焊接轨迹模式',
      quote:read.cards[0].body.split('\n').find(line=>line.includes('已核用途')).slice(-24)};
    problems.at(-1).cardReview={...audit,scope:'虚构的现场条件'};
    // 【BUG-003】适用性拒收必须给出逐字段 hint，避免总控盲改形成死锁。
    const scopeReject=await badSubmit({problems});
    assert.match(scopeReject.error,/CARD_APPLICABILITY_REQUIRED/);
    assert.match(scopeReject.hint,/scope=.*未逐字出现在原需求或真人输入中/);
    problems.at(-1).cardReview={...audit,quote:'的距离'};
    const quoteReject=await badSubmit({problems});
    assert.match(quoteReject.hint,/quote 须摘取原卡连续原文至少 4 字/);
    problems.at(-1).cardReview={...audit,why:'本项目按点位控制方式归档并据此确定验收指标',exclusionCheck:'本项目待核后排除连续轨迹指标'};
    const vagueReject=await badSubmit({problems});
    assert.match(vagueReject.hint,/exclusionCheck 含待核.*不确定措辞/);
    problems.at(-1).cardReview={...audit,exclusionCheck:audit.why};
    const sameReject=await badSubmit({problems});
    assert.match(sameReject.hint,/why 与 exclusionCheck 不得完全相同/);
    problems.at(-1).cardReview=audit;
    assert.equal((await badSubmit({problems,excluded:[{id:'dsh-cad-handoff',decision:'仅仿真'}]})).error,'PROJECT_DELIVERY_CONFIRMATION_REQUIRED');
    const candidateReviews=[];
    if(checkSources){
      const [frame]=plan.selectionOptimization.dispositionIds;
      assert.match((await badSubmit({problems})).error,/CARD_CANDIDATE_DISPOSITION/);
      assert.ok((await act('prepare',{batchIds:[0]})).cards.some(c=>c.id===frame&&c.body));
      candidateReviews.push({id:frame,decision:'equivalent',problemId:'V5-C01-001',scope:'抓取搬运工件',
        reason:'基座和连杆的装配原点、轴向及相对位置由坐标系基准题统一定义'});
    }
    assert.match((await badSubmit({problems,candidateReviews})).error,/PROJECT_MODEL_PLAN_INVALID/);
    assert.match((await badSubmit({problems,candidateReviews,modelParts})).error,/没有接入/);
    // 验收项直接使用的计算结果有效，虚构字段、悬空题和缺证仍被拒。
    const calcTask={...problems[0],problem:'换算连杆可达距离',id:'reachMargin',role:'math',rule:'convert',
      dependencies:[{cardId:final,field:'length',unit:'mm'}],outputs:[{key:'distance',unit:'mm'}]};
    const byCheck={problems:[...problems,calcTask],modelParts,modelChecks,candidateReviews};
    assert.match((await badSubmit(byCheck)).error,/PROJECT_UNUSED_RESULT/);
    const used={...byCheck,modelChecks:[...modelChecks,{part:'assembly',basis:'reachMargin.distance',criterion:'复核可达距离'}]};
    assert.match((await badSubmit({...used,modelChecks:[...modelChecks,{...used.modelChecks.at(-1),part:'ghost'}]})).error,/PROJECT_MODEL_PLAN_INVALID/);
    const failed=await rejected(async()=>{
      const result=await submit(used,{basis:[]});
      assert.equal(state().route,undefined);
      assert.equal(state().cards.length,0);
      assert.equal(state().chosenCards,undefined);
      return result;
    });
    assert.equal(failed.error,'EXPERT_EVIDENCE_OR_UNRESOLVED');
    st=await finish({problems,modelParts,modelChecks,candidateReviews});
    assert.equal(state().chosenCards.find(c=>c.id===extra).review.scope,audit.scope);
    const designAudit={verdict:'pass',missingSpecialty:false,gaps:[],findings:{
      相关性:final+' 搬运需要明确平面定位基准',完整性:'基座、连杆及工作空间均有安排',必要性:'控制接口用于搬运定位验收',
      专业性:'已查机器人机构并根据平面运动筛选',组合合理性:'工作空间决定连杆，再传给装配'}};
    assert.equal(st.active.cardId,'dsh-design-audit');
    assert.equal(st.role,'design');
    assert.equal(st.active.stepId,'2.4');
    if(checkSources){
      const audit=state().active.packet;
      assert.deepEqual(audit.mathFirst,[final]);
      assert.equal(audit.problems.find(c=>c.id===final).inputs[0].value,300);
      assert.deepEqual(audit.candidateReviews,candidateReviews);
    }
    assert.deepEqual(await plannerWake,parallel?{kind:'enter',messages:[otherMessage]}:{kind:'reject'},'纯内部唤醒阻止外层追加目录，混合消息只消费插件内部请求');
    const plannerId=state().workers.planner;
    const record=hooks.get('session/event');
    record({id:plannerId},{type:'turn/end',data:{turn:3,reason:{kind:'blocked'}}});
    const notice=(id,senderSessionId=plannerId,stopReason='refusal')=>({id,role:'user',source:{kind:'subagent-settled',form:'notice',senderSessionId,stopReason}});
    const hidden=notice('internal'),real=[notice('other','unrelated'),notice('error',plannerId,'error'),notice('genuine'),otherMessage];
    record(root.session,{type:'agent/inbox/spliced',data:{inserted:[hidden,...real]}});
    const receive=messages=>hooks.get('agent/pre-step')({agent:root,messages,step:4},()=>({kind:'enter',messages}));
    assert.deepEqual(await receive([hidden]),{kind:'enter',messages:parallel?[hidden]:[]},'只过滤内部唤醒结算，不能中止正在工作的主回合');
    assert.deepEqual(await receive(real),{kind:'enter',messages:real},'保留其他会话、错误、同一总控后续真实拒绝和用户补充');
    const {worker,identity}=state().active;
    const impostor={session:{id:worker,header:{parentSession:rootId}}};
    const rounds=state().rounds.used;
    assert.equal((await call(impostor,'submit',{},identity)).error,'PROJECT_WORKER_WRONG_PARENT');
    assert.equal(state().rounds.used,rounds);
    assert.equal(state().executionPlan,undefined);
    assert.equal((await badSubmit({...designAudit,missingSpecialty:true})).error,'DESIGN_STANDARD_SEARCH_REQUIRED');
    assert.equal((await rejected(()=>act('search_standards',{terms:['https://example.com']}))).error,'DESIGN_PUBLIC_TERMS_ONLY');
    const realFetch=globalThis.fetch;
    try{
      globalThis.fetch=async(url,opts)=>{
        assert.equal(url.origin,'https://openstd.samr.gov.cn');
        assert.equal(opts.redirect,'error');
        return new Response("<tr><td>1</td><td><a onclick=\"showInfo('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')\">GB/T 测试</a></td><td></td><td></td><td>机器人测试条目</td><td></td><td>现行</td></tr>");
      };
      const request=await act('search_standards',{terms:['机器人']});
      assert.equal(request.phase,'blocked');
      assert.equal(state().active.standards,undefined);
      assert.ok((await reply()).ok);
      const ref=await act('search_standards',{terms:['机器人']});
      assert.equal(ref.standards[0].records.length,1);
      assert.ok(ref.standards[0].referenceOnly);
      assert.equal((await submit({...designAudit,missingSpecialty:true})).error,'DESIGN_ALTERNATIVE_REQUIRED');
    }finally{globalThis.fetch=realFetch;}
    // Design 退回缺口 → 总控拿到检索回执重排，禁止直接开始原题。
    st=await finish({...designAudit,verdict:'return',missingSpecialty:true,gaps:['需补充控制信号与定位接口复核']});
    agents.get(worker).status='idle';
    assert.equal(st.active.cardId,'route');
    assert.equal(state().active.packet.request.designFeedback.standards[0].records.length,1);
    assert.equal(st.completed,0);
    const a2=state().active;
    assert.equal(a2.packet.revision.length,problems.length);
    assert.ok(a2.packet.revision.find(t=>t.id===extra).hasReview);
    const priorDraft=a2.packet.submission.dataJson.draftId;
    assert.ok(priorDraft);
    const incomplete=problems.map(c=>c.id===final?{...c,dependencies:[]}:c);
    const reject=await submit({problems:incomplete,candidateReviews},{basis:[]});
    assert.equal(reject.quotaRefunded,true,JSON.stringify(reject).slice(0,250));
    assert.equal(state().rounds.used,0);
    assert.ok(reject.draftId);
    assert.match(reject.fixTogether.join(),/缺前置/);
    assert.match(reject.fixTogether.join(),/modelParts/);
    assert.match(reject.fixTogether.join(),/basis/);
    if(checkSources){
      const updated=memory.project({sessionId:a2.worker,messages:[],tools:[{name:'engineering_analysis_step'}]}).options;
      const pkt=JSON.parse(JSON.parse(updated.messages[1].content[0].text).packet);
      assert.notEqual(priorDraft,reject.draftId);
      assert.equal(pkt.submission.data.draftId,reject.draftId);
      const targeted=await act('read',{ids:[final]});
      assert.equal(targeted.draftId,reject.draftId);
      assert.deepEqual(targeted.problems,[incomplete.find(c=>c.id===final)]);
    }
    const stale=await rejected(()=>act('submit',{draftId:'other'}));
    assert.equal(stale.error,'ROUTE_DRAFT_STALE');
    assert.equal(stale.draftId,reject.draftId);
    const repairData={draftId:reject.draftId,basis:['临时夹具 R1'],
      parameters:{problems:[{id:final,dependencies:problems.find(c=>c.id===final).dependencies}],modelParts,modelChecks}};
    const files=[statePath,statePath.replace(/\.json$/,'.payload.json')];
    const before=files.map(p=>readFileSync(p));
    const preview=await act('validate_route',repairData);
    assert.ok(preview.valid&&preview.readOnly,JSON.stringify(preview).slice(0,500));
    assert.equal((await call(root,'validate_route',repairData)).problems,problems.length);
    assert.equal((await call(agents.get(state().workers.design),'validate_route',repairData,a2.identity)).error,'EXPERT_STEP_IDENTITY_MISMATCH');
    assert.ok(files.every((p,i)=>readFileSync(p).equals(before[i])));
    const patch=await act('submit',repairData);
    assert.equal(patch.phase,'closing',JSON.stringify(patch).slice(0,450));
    assert.equal(patch.round,1);
    st=await next(a2);
    assert.equal(st.active.cardId,'dsh-design-audit');
    assert.equal(state().active.worker,worker,'2.4 复审复用已结算的 Design 岗位');
    assert.ok(state().active.packet.mustSearch);
    st=await finish({...designAudit,alternative:extra+' 根据点位控制方式逐项复查搬运信号与定位接口'});
    assert.equal(st.active.stepId,'3.1');
    assert.deepEqual(Object.keys(state().active.packet.submission.dataJson.parameters),state().active.packet.outputs.map(f=>f.key));
    assert.deepEqual(state().executionPlan.order,state().cards.map(c=>c.id));
    assert.equal(state().executionPlan.stepId,'2.5');
    if(checkSources)assert.deepEqual(state().executionPlan.parallelPlan.mathFirst,[final]);
    if(parallel){
      const jobs=Object.values(state().parallel.tasks);
      assert.ok(jobs.length>=2&&jobs.length<=state().parallel.maxConcurrency);
      for(const role of ['design','math'])assert.ok(jobs.filter(j=>j.role===role).length<=2);
      assert.equal(new Set(jobs.map(job=>job.worker)).size,jobs.length);
      assert.ok(jobs.every(j=>j.status==='running'));
    }
    const scripts=[{part:'base',op:'cylinder',dimensions:['直径','厚度'],plane:'Front Plane',note:'圆柱底座未开孔'},
      {part:'link',op:'box',dimensions:['杆长','宽度','高度'],plane:'Front Plane',note:'矩形连杆未加工铰点'}];
    const calc='设计跨度 300 / 2 = 150 mm，临时样件 30 mm、20 mm，底座 80 mm、12 mm';
    const outMM=Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{value,unit:'mm'}]));
    for(let i=0;i<ids.length;i++){
      if(st.role==='coding'){
        assert.deepEqual(state().active.packet.submission.dataJson.parameters.scripts.map(x=>x.op),['cylinder','box']);
        assert.equal((await act('search_standards',{terms:['机器人']})).error,'DESIGN_REVIEW_ONLY');
        assert.match((await submit({scripts:[{...scripts[0],op:'eval'},scripts[1]]})).error,/DRAFT_SCRIPT_INVALID/);
        st=await finish({scripts});
      }
      if(st.role==='math'){
        assert.equal(state().active.packet.target,final);
        if(checkSources){
          const initial=state().active.packet.inputs.initialSpan;
          assert.equal(initial.value,300);
          assert.equal(initial.source,'2.1 设计初值');
        }
        assert.match((await submit(outMM)).error,/MATH_RESULT_REQUIRED/);
        st=await finish(outMM,{calculations:calc});
        assert.equal(state().active.packet.math.values.length.value,150);
      }
      const id=st.active?.cardId;
      assert.ok(ids.includes(id),JSON.stringify(st).slice(-500));
      assert.equal(state().active.packet.expertMaterial.id,id);
      const isLength=id===final,key=isLength?'length':'decision';
      const b={part:isLength?'link':'assembly',location:'臂端',meaning:'工作空间控制',condition:'桌面搬运',
        datum:'基座中心',derivation:isLength?'按等长两段分配设计跨度':'按作业平面确定安装条件'};
      const out=isLength?Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{value,unit:'mm'}])):{decision:{value:'按平面运动约束设计',unit:'text'}};
      const bindings=Object.fromEntries(Object.keys(out).map(k=>[k,{...b,...(isLength?{part:['diameter','thickness'].includes(k)?'base':'link',meaning:k}:{})}]));
      if(!i){
        assert.equal((await rejected(()=>act('read_cards',{ids:[extra]}))).error,'CARD_ROUTE_PLANNER_ONLY');
        assert.equal((await act('request',bad)).error,'PROJECT_SCOPE_ONLY');
        assert.match((await submit(out)).error,/CARD_BINDING_REQUIRED/);
      }
      if(isLength) assert.match((await submit({...out,length:{value:151,unit:'mm'}},{bindings})).error,/MATH_VALUE_MISMATCH/);
      if(isLength){
        const preset=state().active.packet.submission.dataJson.bindings;
        assert.equal(preset.length.part,'link');
        assert.equal(preset.diameter.part,'base');
        delete out.length;
      }
      st=await finish(out,{bindings,calculations:isLength?'设计跨度 300 / 2 = 150 mm，临时样件 30 mm、20 mm，底座 80 mm、12 mm':'对照范围与前置约束完成方案取舍'});
      const row=state().results[id];
      if(isLength)assert.deepEqual(row.parameters.length,{value:150,unit:'mm'});
      assert.equal(row.boundParameters[key].receipt.sha256,row.receipt.calculations.sha256);
    }
    if(st.role==='coding')st=await finish({scripts});
    if(parallel){
      assert.ok(state().codingJob?.active,'脚本在后台运行');
      assert.equal(st.codingProgress.independent,true);
    }else{
      assert.equal(state().coding.length,1);
      assert.deepEqual(state().coding[0].parameters.scripts[0].program[1],['circle',0,0,40]);
    }
    assert.equal(st.active.cardId,'dsh-cad-handoff');
    assert.equal(st.question,undefined);
    const cadSpec={parts:[{id:'link',geometry:'矩形连杆',materialOrModel:'铝合金',
      dimensions:[{name:'杆长',value:151,unit:'mm',basis:final+'.length'}]}],
      placement:[{part:'link',to:'ground',datum:'底面中心',position_mm:[0,0,0],rotation_deg:[0,0,0]}]};
    const cad={cadSpec:{value:cadSpec,unit:'1'},rooms:{value:[{type:'structural',name:'回放',parts:['link'],why:'结构',depends_on:[]}],unit:'1'}};
    const checks=[{id:'real-geometry',passed:true,evidence:'临时夹具'}];
    assert.match((await submit(cad,{checks})).error,/CAD_SPEC_INVALID/);
    const a=state().active;
    assert.equal((await act('support',{reason:'需补算连杆截面'})).phase,'closing');
    st=await next(a);
    assert.equal(st.active?.cardId,'route',JSON.stringify(st).slice(-400));
    assert.equal(state().active.packet.request.target,'dsh-cad-handoff');
    assert.equal(st.question,undefined);
    const oldPlan=state().route.parameters;
    const brief=state().active.packet.submission.dataJson;
    assert.ok(brief.draftId&&brief.draftId!==priorDraft);
    assert.equal((await rejected(()=>act('submit',{draftId:priorDraft}))).error,'ROUTE_DRAFT_STALE');
    // 补算时只发单题，其他题、卡证和 CAD 清单由插件合并后重验。
    st=await finish({problems:[{id:problems[1].id,dependencies:problems[1].dependencies}]},{draftId:brief.draftId});
    assert.deepEqual(state().route.parameters.problems,oldPlan.problems);
    assert.equal(state().chosenCards.length,ids.length);
    // 同一问题集补算沿用上次 Design 的审核，变更组合时必须重审。
    assert.notEqual(st.active.cardId,'dsh-design-audit','相同计划的补算不应重复唤醒审核');
    assert.equal(state().executionPlan.route,state().route.receipt.result.sha256);
    if(!parallel)assert.equal(state().coding.length,1);
    else assert.equal(state().codingJob.active.identity.baselineVersion,state().baselineVersion);
    assert.equal(st.active?.cardId,'dsh-cad-handoff',JSON.stringify(st).slice(-400));
    if(!parallel){
      // 隔离夹具模拟旧版已接受的非法归属。原始双档不动，新结果必须由来源岗重新提交。
      const old=state(),oldReceipt=old.results[extra].receipt.result;
      const original=readFileSync(oldReceipt.path);
      old.results[extra].boundParameters.decision.part='absent';
      writeFileSync(statePath,JSON.stringify(old));
      const limited=old.active;
      for(let i=0;i<3;i++)assert.match((await submit(cad,{checks})).error,/CARD_BINDING_PART_UNKNOWN/);
      assert.equal(state().phase,'returned');
      assert.equal((await call(root,'status')).sourceIssues[0].key,'decision');
      const replan=await call(root,'replan',{reason:'按实际模型清单修订原控制接口归属'});
      assert.equal(replan.active?.cardId,'route',JSON.stringify(replan).slice(-420));
      assert.deepEqual(state().lastInvalidation.invalidatedCompleted,[extra]);
      assert.deepEqual(state().coding,old.coding);
      const draftId=state().active.packet.submission.dataJson.draftId;
      st=await finish({},{draftId,recommendation:undefined});
      assert.equal(st.active.cardId,'dsh-design-audit');
      assert.equal(state().active.packet.signedResults[extra].withdrawn,true);
      assert.equal((await call(agents.get(limited.worker),'submit',{},limited.identity)).ok,false);
      st=await finish({...designAudit,alternative:extra+' 根据点位控制方式逐项复查搬运信号与定位接口'});
      assert.equal(st.active.cardId,extra);
      assert.equal(state().active.packet.sourceIssues[0].part,'absent');
      const {parameters,checks:priorChecks}=old.results[extra];
      const partial=await act('submit',{parameters,checks:priorChecks,calculations:'复核本项目的控制接口和信号覆盖范围',unresolved:[]});
      assert.equal(partial.quotaRefunded,true);
      assert.deepEqual(Object.keys(partial.repairFields).sort(),['basis','bindings','draftId','recommendation']);
      const a=state().active,patch={draftId:partial.draftId,parameters,unresolved:[],recommendation:'按点位控制完成接口归属复核',
        basis:['临时夹具接口确认 R2'],bindings:{decision:{part:'assembly',location:'控制接口',meaning:'运动范围',
          datum:'基座中心',condition:'桌面搬运',derivation:'按作业平面确定安装条件'}}};
      assert.equal((await act('submit',{...patch,parameters:{}})).error,'STEP_DRAFT_FIELDS');
      const issued=await act('submit',patch);
      assert.equal(issued.phase,'closing',JSON.stringify(issued).slice(0,300));
      st=await next(a);
      const current=state();
      assert.equal(st.active.cardId,'dsh-cad-handoff');
      assert.notEqual(current.results[extra].receipt.result.sha256,oldReceipt.sha256);
      assert.ok(readFileSync(oldReceipt.path).equals(original));
      const ref=extra+'.decision';
      assert.equal(current.active.dependencies.find(d=>d.name===ref).source.baselineVersion,current.baselineVersion);
      const full=await act('read',{bindings:[ref]});
      assert.equal(full.bindings[0].part,'assembly');
      assert.equal(full.bindings[0].identity.baselineVersion,current.baselineVersion);
      assert.ok(!current.active.packet.parameterBindings.some(b=>b.part==='absent'));
    }
    cadSpec.parts[0].dimensions[0].value=150;
    assert.match((await submit(cad,{checks})).error,/CAD_SPEC_INVALID/);
    cadSpec.parts=modelParts.map(p=>({id:p.id,geometry:p.shape==='box'?'矩形连杆':'圆柱底座',materialOrModel:'铝合金',
      dimensions:Object.entries(p.dimensions).map(([name,basis])=>({name,basis,unit:'mm',value:values[basis.split('.')[1]]}))}));
    cadSpec.placement=modelParts.map(p=>({part:p.id,to:p.to,datum:p.datum,position_mm:[0,0,p.id==='link'?12:0],rotation_deg:[0,0,0]}));
    cad.rooms.value[0].parts=['link','base'];
    const expectedDimensions=cadSpec.parts[0].dimensions;
    delete cadSpec.parts[0].dimensions;
    assert.equal((await finish(cad,{checks})).role,'review');
    assert.deepEqual(state().results['dsh-cad-handoff'].parameters.cadSpec.value.parts[0].dimensions,expectedDimensions);
    assert.ok(state().active.packet.submission.dataJson.parameters.cardAudit);
    const findings={function:'功能和内部机构',performance:'性能波动',risk:'风险核对',interfaces:'接口与互换'};
    assert.equal((await submit({verdict:'pass',findings,issues:[]})).error,'CARD_AUDIT_REQUIRED');
    const cardAudit={相关性:final+' 确定臂的结构要求',完整性:final+' 底座和连杆测试尺寸已登记',必要性:extra+' 复核点位控制方式',专业性:extra+' 按机器人控制分类复核',组合合理性:final+' 通过工作空间结果推导杆长'};
    assert.equal((await finish({verdict:'pass',findings,issues:[],cardAudit})).question.kind,'final');
    gate('EXPERT_HUMAN_APPROVAL_REQUIRED');
    assert.equal((await reply()).phase,'approved');
    if(parallel){
      const frozen=state(),job=frozen.codingJob.active;
      assert.deepEqual(frozen.handoff.pendingDraftParts.sort(),['base','link']);
      gate('EXPERT_CODING_PENDING');
      const deliver=scripts=>call(agents.get(job.worker),'submit',{parameters:{scripts},
        calculations:'按临时夹具方案推导',checks:[],basis:['临时夹具 R1'],unresolved:[]},job.identity);
      assert.match((await deliver([{...scripts[0],op:'eval'},scripts[1]])).error,/DRAFT_SCRIPT_INVALID/);
      assert.equal(state().phase,'approved');
      assert.equal((await deliver(scripts)).phase,'closing');
      assert.equal((await next(job)).phase,'approved');
      assert.equal(state().codingJob,undefined);
      assert.deepEqual(state().handoff,frozen.handoff);
      assert.deepEqual(state().approval,frozen.approval);
    }
    gate('OK');
    const saved=state();
    const roles=new Set([...Object.keys(saved.workers),...saved.history.filter(h=>h.parallelTaskId).map(h=>h.role)]);
    assert.deepEqual([...roles].sort(),['coding','design','math','planner','research','review']);
    assert.equal(saved.workerSessions[saved.workers.research].parentSession,saved.workers.planner);
    if(!parallel){
      // 岗位被替换不能抹掉已签发的审核、串行求解、计算和脚本；旧签发人必须逐份可追溯。
      const changed=structuredClone(saved);
      for(const role of ['design','math','coding']){
        const id=changed.workers[role]='replacement-'+role;
        changed.workerSessions[id]={id,role,parentSession:changed.workers.planner};
        changed.workerProviders[id]='spawn';
      }
      const checkGate=(snapshot,expected)=>{
        writeFileSync(statePath,JSON.stringify(snapshot));
        gate(expected);
      };
      const audit=changed.designAudit.worker,coder=changed.coding[0].worker;
      checkGate(changed,'OK');
      for(const mutate of [
        s=>{delete s.workerSessions[audit].role;},
        s=>{s.workerSessions[audit].role='coding';},
        s=>{s.workerSessions[audit].parentSession='other-planner';},
        s=>{s.workerProviders[coder]='fork';},
        s=>{s.history=s.history.filter(h=>h.worker!==coder);},
        s=>{s.history.find(h=>h.worker===coder).receipt.calculations.sha256='bad';}
      ]){
        const invalid=structuredClone(changed);
        mutate(invalid);
        checkGate(invalid,'PROJECT_REVIEW_STALE');
      }
      const missing=structuredClone(changed);
      missing.history=missing.history.filter(h=>h.identity.cardId!=='dsh-cad-handoff');
      checkGate(missing,'PROJECT_ROUTE_STALE');
      const moved=structuredClone(changed),from=moved.workers.planner,to='replacement-planner';
      moved.workers.planner=to;
      moved.workerSessions[to]={id:to,role:'planner',parentSession:moved.root};
      moved.workerProviders[to]='spawn';
      moved.startupApproval.originalPlanner=from;
      moved.startupApproval.planner=to;
      for(const role of ['design','math','coding'])moved.workerSessions[moved.workers[role]].parentSession=to;
      const archived=Object.fromEntries(moved.history.filter(h=>['design','math','coding'].includes(h.role)).map(h=>[h.worker,h.role]));
      moved.controllerTransfers=[{from,to,taskId:moved.taskId,root:moved.root,kept:{},archived,route:moved.route.receipt.result.sha256}];
      checkGate(moved,'OK');
      delete archived[audit];
      checkGate(moved,'PROJECT_REVIEW_STALE');
      writeFileSync(statePath,JSON.stringify(saved));
    }
    if(parallel){
      assert.ok(saved.history.some(h=>h.parallelTaskId===final&&h.role==='math'));
      assert.ok(Object.values(saved.parallel.tasks).every(t=>t.status==='committed'));
      const uncommitted=state();
      uncommitted.parallel.tasks[final].status='closing';
      writeFileSync(statePath,JSON.stringify(uncommitted));
      gate('EXPERT_HUMAN_APPROVAL_REQUIRED');
      uncommitted.parallel.tasks[final].status='committed';
      uncommitted.parallel.tasks[final].worker=saved.workers.planner;
      writeFileSync(statePath,JSON.stringify(uncommitted));
      gate('PROJECT_ROUTE_STALE');
      writeFileSync(statePath,JSON.stringify(saved));
    }
    assert.ok(saved.history.every(r=>r.rounds>=1&&r.rounds<=3));
    assert.ok(saved.history.some(r=>r.rounds===1));
    console.log('模拟归档的每步往返次数',saved.history.map(r=>r.rounds).join(','));
    assert.equal(saved.independentReview.identity.stepId,'4.1');
    const wrongOrder=state();
    const wrongWave=state();
    wrongWave.executionPlan.parallelPlan.waves[0][0].wave=99;
    writeFileSync(statePath,JSON.stringify(wrongWave));
    gate('PROJECT_ROUTE_STALE');
    wrongOrder.executionPlan.order.reverse();
    writeFileSync(statePath,JSON.stringify(wrongOrder));
    gate('PROJECT_ROUTE_STALE');
    writeFileSync(statePath,JSON.stringify(saved));
    assert.equal(saved.coding[0].parameters.scripts.find(s=>s.part==='link').program.at(-1)[1],20);
    const probe=spawnSync('python',['-B','-c',`
import sys,runpy
from unittest.mock import Mock
sys.path.insert(0,sys.argv[1])
from expert_stage_gate import read_design
design=read_design("job","root")
gate=Mock()
flow=Mock()
api=Mock()
sys.modules.update(mode_gate=gate,mode2_flow=flow,swapi=api)
model=api.new_part.return_value
model.title='test draft'
flow.recheck_design.return_value=design
gate._room_active.return_value=True
room=design["rooms"][0]["name"]
def invoke(room):
    sys.argv[1:]=['base']
    return runpy.run_path(script,init_globals={'sw':Mock(),'__dsh_room__':room},run_name='__main__')['__RESULT__']
script=sys.argv[1]+'/expert_draft.py'
try: invoke('wrong-room')
except ValueError as e: assert 'DRAFT_ROOM_PART_MISMATCH' in str(e)
else: raise AssertionError('room')
api.new_part.assert_not_called()
assert invoke(room)['saved'] is False
model.circle.assert_called_once_with(0,0,40)
model.extrude.assert_called_once_with(12)
model.save.assert_not_called()
flow.recheck_design.return_value={'ok':False}
try: invoke(room)
except ValueError as e: assert 'DRAFT_APPROVAL_REQUIRED' in str(e)
else: raise AssertionError('approval')
api.new_part.assert_called_once()
`,join(eng,'tools')],{env:{...process.env,DSH_SEVEN_STAGE_STATE_DIR:stateDir},encoding:'utf8'});
    assert.equal(probe.status,0,probe.stderr);
    const edited=state();
    edited.coding[0].parameters.scripts[0].program[1][3]=41;
    writeFileSync(statePath,JSON.stringify(edited));
    gate('PROJECT_REVIEW_STALE');
    writeFileSync(statePath,JSON.stringify(saved));
    st=await call(root,'revise',{keys:['scopePurpose']});
    assert.equal(st.question.items.length,1);
    assert.equal(state().approval,undefined);
    assert.equal(state().coding.length,0);
    assert.equal(Object.keys(state().mathResults).length,0);
    assert.equal((await reply()).active.cardId,'baseline');
    await finish({...params,functions:['空载轨迹演示']});
    assert.equal((await reply()).active.cardId,'route');
    assert.ok(!state().cardPlan.selected.some(c=>c.id==='V5-C01-014'));
    assert.equal(state().active.packet.revision,undefined,'更改需求后不能带入旧草稿');
    const badRoute={problems:[{id:'onlyId'}]};
    assert.equal((await submit({problems:[]})).round,1);
    for(let i=1;i<=8;i++){
      const fix=await submit(badRoute);
      assert.equal(fix.refundedFormat,i);
      assert.equal(state().rounds.used,1);
    }
    assert.equal((await submit(badRoute)).round,2);
    const stopped=await submit(badRoute);
    assert.equal(stopped.remaining,0);
    assert.ok(stopped.stopped);
    assert.ok(stopped.errors.some(e=>e.missingPath?.startsWith('parameters.problems[0]')));
    const stopState=state();
    assert.ok(stopState.stepLimit.pendingFixes.some(e=>e.missingPath?.startsWith('parameters.problems[0]')));
    assert.equal((await call(root,'dispatch')).phase,'returned');
    assert.equal((await act('read',{})).error,'STEP_ROUND_LIMIT');
    assert.equal((await call(root,'retry_step')).error,'STEP_ROUND_LIMIT');
    assert.equal((await call(root,'replan')).error,'STEP_CORRECTION_REQUIRED');
    assert.equal(state().history.length,stopState.history.length);
    const repair=await call(root,'replan',{reason:'上一版漏列已选题目，按实际清单补齐输出和依赖'});
    assert.equal(repair.active.cardId,'route',JSON.stringify(repair).slice(-380));
    assert.notEqual(repair.baselineVersion,stopState.baselineVersion);
    assert.equal(repair.rounds.used,0);
    assert.equal(state().formatRefunded,undefined);
    const fresh=state().active.packet.submission.dataJson.draftId;
    assert.ok(fresh&&fresh!==priorDraft);
    assert.equal(state().active.packet.revision[0].id,'onlyId');
    assert.equal((await act('submit',{draftId:priorDraft})).error,'ROUTE_DRAFT_STALE');
    console.log('PASS 2.1 范围选卡、AI 参数归档、CAD 核对、退回补算及签核门禁');
  } finally {
    if(previousParallel!==undefined)process.env.DSH_EXPERT_PARALLEL=previousParallel;
    rmSync(dir,{recursive:true,force:true});
  }
});
