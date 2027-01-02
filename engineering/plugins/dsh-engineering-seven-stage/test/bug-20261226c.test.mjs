/**
 * bug-20261226c.test.mjs — 任务 20261226_161237_6AA8BB85（机械臂项目 BUG 记录）修复回归
 *
 * 覆盖：
 *   BUG-06：prepare / read_cards / search_cards / search_standards / read 等只读取证 action 不计入
 *           STEP_ROUND_LIMIT 往返次数；submit 仍计次，第 3 次仍只允许 submit/support。
 *   BUG-07：phase=closing（pendingClose 仍在途）时 replan 不再返回假成功：明确报 REPLAN_QUEUED_CLOSING，
 *           不改 stepLimit / baselineVersion / phase；归档结算后 replan 才能生效。
 *   BUG-04：路由校验聚合的全部违规项（errors）随错误回执返回，worker 一次看到全部问题。
 *   BUG-05：Design 退回的缺口全部属于本地标准库检索不可得（本页未匹配/检索失败留痕）时，
 *           不再自动空转重排，转 returned 并通过 decide_evidence 显式选择。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { routePlan } from '../lib/project-plan.js';

function makeHost({ paramDepth = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261226c-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage'); mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03', ...(paramDepth ? { param_depth: paramDepth } : {}) }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const agents = new Map(), hooks = new Map(), steered = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂。' }] }];
  function makeAgent(id, parent) {
    const a = { session: { id, header: { id, parentSession: parent, origin: id === rootId ? undefined : 'subagent', isSeeded: false }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
      status: 'running', followup: m => steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }), steer: m => steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }) };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
    async startActivation(spec) {
      const c = makeAgent(spec.childId, spec.parent.session.id);
      c.session.header.origin = 'subagent'; c.session.header.isSeeded = false;
      hooks.get('agent/created')?.({ agent: c });
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt(req) { const live = agents.get(req.childSessionId); if (live) live.status = 'running'; steered.push({ id: req.childSessionId, text: req.content.map(c => c.text).join('') }); return { ok: true }; },
    listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, stateDir, statePath, state, agents, hooks, steered, root, call, cleanup, makeAgent, memory, tool };
}

// 启动一个处在 route/2.1（flowVersion=3，rounds.used=0）的最小任务。
// 注意：不调用 start（源码树未下载专家卡包时 start 会抛 CARD_INDEX_NOT_FOUND）；直接落一份最小状态，
// 由 install() 的 load() 读入。root 仍是 host.root，planner 为在线子代理。
async function openRoute(host) {
  const plannerId = 'planner-1';
  const p = host.makeAgent(plannerId, 'root');
  p.session.header.origin = 'subagent';
  const identity = { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' };
  const s = {
    schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'job', root: 'root',
    baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true,
    phase: 'solving', cards: [], workers: { planner: plannerId }, results: {}, history: [],
    baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {} },
    rounds: { identity, role: 'planner', used: 0, limit: 3 },
    startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
    active: { identity, role: 'planner', worker: plannerId, packet: { cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] } }, dependencies: [], cardReads: {} },
    cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
  };
  writeFileSync(host.statePath, JSON.stringify(s));
  host.hooks.get('agent/created')?.({ agent: p });
  return { s, identity, planner: p, plannerId };
}

// 构造 Design 审核退回后的归档态（pendingClose 已结算）：供 BUG-05 用例直接驱动 dispatch。
function seedDesignReturn(host, { designId = 'design-1', plannerId = 'planner-1', auditReturns = 2, gaps = [], standards = [], missingSpecialty = true } = {}) {
  const identity = { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: '9' };
  const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
  const design = host.makeAgent(designId, plannerId); design.session.header.origin = 'subagent';
  const card = { id: 'armDesign', role: 'design', problem: '设计机械臂', method: '按卡', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] };
  const result = { identity, parameters: { verdict: 'return', findings: {}, gaps, missingSpecialty, standards, selected: ['armDesign'], route: 'r'.repeat(64) }, checks: [], basis: ['已确认基线'], unresolved: [] };
  const s = {
    schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, taskId: 'job', root: 'root',
    baselineVersion: '9', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true,
    phase: 'solving', cards: [card], workers: { planner: plannerId, design: designId }, results: {}, history: [],
    chosenCards: [{ id: 'armDesign', title: 't', layer: '按需设计' }],
    baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {}, frozen: { functions: ['演示'], operatingConditions: ['常温'], boundaries: ['仅演示'], acceptance: ['可复现'], depth: 'full' } },
    startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
    route: { worker: plannerId, role: 'planner', parameters: { problems: [card] }, receipt: { result: { sha256: 'r'.repeat(64) } } },
    designAudit: { ...result, role: 'design', worker: designId, identity, receipt: { result: { path: 'x', sha256: 'a'.repeat(64) }, calculations: { path: 'y', sha256: 'b'.repeat(64) } } },
    auditReturns,
    cardPlan: { expanded: false, selected: [{ id: 'armDesign', title: 't', layer: '按需设计' }], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [], requiredChecks: [], specialtyChecks: [] },
  };
  writeFileSync(host.statePath, JSON.stringify(s));
  host.hooks.get('agent/created')?.({ agent: planner });
  host.hooks.get('agent/created')?.({ agent: design });
  return { s, identity, planner, design };
}

for (const first of ['replan','decide_evidence']) test('混合退回先 '+first+'，两项处置只启动一轮修订',async()=>{
  const h=makeHost();
  try{
    const gaps=['泵的额定轴功率样本原文未取得，缺少出处','管路压力计算缺少上游阻力系数，须修订依赖。'];
    const {planner}=seedDesignReturn(h,{gaps,auditReturns:2,missingSpecialty:false});
    const state=await h.call(h.root,'dispatch');
    assert.equal(state.evidenceUnavailable.blockingGaps,1);
    const reason='核查泵站出口设计压力，并重新接入管路阻力系数。'.repeat(12);
    const actions={replan:{reason},decide_evidence:{choice:'relax',scope:[gaps[0]]}};
    const second=first==='replan'?'decide_evidence':'replan';
    const pending=await h.call(h.root,first,actions[first]);
    assert.equal(pending.ok,true);
    assert.equal(pending.phase,'returned');
    assert.equal(pending.auditLoop.returns,2);
    assert.equal(pending.auditLoop.replans,0);
    assert.equal(pending.nextAction,second);
    assert.equal(h.state().active,undefined);
    assert.equal((await h.call(h.root,'status')).nextAction,second);
    assert.equal((await h.call(planner,second,actions[second])).ok,false);
    assert.equal(h.state().baselineVersion,'9');
    const result=await h.call(h.root,second,actions[second]);
    assert.equal(result.replanned,true,JSON.stringify(result).slice(0,300));
    const s=h.state();
    assert.equal(s.baselineVersion,'10');
    assert.equal(s.active.identity.cardId,'route');
    assert.equal(s.lastInvalidation.cause.reason,reason);
    assert.equal(s.active.packet.request.priorEvidenceDecision.verified,false);
    assert.deepEqual(s.active.packet.request.priorEvidenceDecision.scope,[gaps[0]]);
    assert.equal(s.evidenceUnavailable,undefined);
    assert.equal(s.reauditOnly,undefined);
    assert.equal(s.auditReplans,1);
    assert.equal(s.auditReturns,0);
    assert.equal((await h.call(h.root,second,actions[second])).ok,false);
    assert.equal(h.state().baselineVersion,'10');
  }finally{h.cleanup();}
});

test('混合退稿可先修题一次，保留待核项并禁止覆盖已登记修订',async()=>{
  const h=makeHost();
  try{
    const gaps=['风机无对应校核题，噪声另取证，后续无承接题','【验收缺证】fan.noise：缺少额定转速噪声报告'];
    const {s}=seedDesignReturn(h,{gaps,missingSpecialty:false});
    s.modelScope=false;
    writeFileSync(h.statePath,JSON.stringify(s));
    const info=(await h.call(h.root,'dispatch')).evidenceUnavailable;
    assert.deepEqual(info.gaps,gaps.slice(1));
    assert.equal(info.designFirst,true);
    const reason='增补风机工况的噪声判据与负责核对的设计题';
    assert.equal((await h.call(h.root,'replan',{reason})).queued,true);
    assert.equal((await h.call(h.root,'replan',{reason:reason+'覆盖意见',designFirst:true})).error,'REPLAN_ALREADY_QUEUED');
    assert.equal((await h.call(h.root,'replan',{designFirst:true})).applied,true);
    const pending=h.state().active.packet.request;
    assert.equal(pending.reason,reason);
    assert.equal(pending.designFirst,true);
    assert.deepEqual(pending.designFeedback.gaps,gaps);
    assert.equal((await h.call(h.root,'replan',{reason,designFirst:true})).ok,false);
    assert.equal(h.state().auditReplans,1);
  }finally{h.cleanup();}
});

test('制冷系统的验收证据与设计问题并列时，立即一次性列清，补交不等于通过',async()=>{
  const h=makeHost();
  try{
    const gaps=['机组额定制冷量及性能曲线尚未取得原厂样本，不能作为验收依据',
      '【验收缺证】fan.noise：低速噪声测试缺第三方声学报告','供液管内径大于外径，请重算壁厚。'];
    seedDesignReturn(h,{gaps,auditReturns:0,missingSpecialty:false});
    const first=await h.call(h.root,'dispatch');
    assert.equal(first.nextAction,'decide_evidence');
    assert.deepEqual(first.evidenceUnavailable.required,gaps.slice(0,2));
    assert.deepEqual(first.evidenceUnavailable.choices,['supplement','reduce_depth']);
    assert.equal(first.evidenceUnavailable.blockingGaps,1);
    assert.equal((await h.call(h.root,'decide_evidence',{choice:'relax'})).error,'EVIDENCE_ACCEPTANCE_REQUIRED');
    assert.equal((await h.call(h.root,'decide_evidence',{choice:'reduce_depth',scope:[gaps[1]],depth:'外形'})).error,'EVIDENCE_SCOPE_INVALID');
    assert.equal((await h.call(h.root,'reaudit',{reason:'尚未取得任何新证据'})).error,'EVIDENCE_SUPPLEMENT_REQUIRED');
    const next=await h.call(h.root,'decide_evidence',{choice:'supplement',sources:['合成试验报告与性能表']});
    assert.equal(next.nextAction,'replan');
    assert.equal((await h.call(h.root,'status')).nextAction,'replan');
    assert.equal(h.state().active,undefined);
    const result=await h.call(h.root,'replan',{reason:'重新核对验收资料，同时修正供液管壁厚'});
    assert.equal(result.replanned,true);
    assert.equal(h.state().active.packet.request.priorEvidenceDecision.verified,false);
    assert.equal(h.state().auditReplans,1);
  }finally{h.cleanup();}
});

test('泵站旧稿只将确有改动且明确关闭的同字段说明移出待办，保留同工况原要求',async()=>{
  const old='【验收缺证】pump.head：工况为低温；所缺依据为原厂扬程曲线。';
  const expanded='【验收缺证】pump.head、pump.flow：工况为低温；所缺依据为流量范围。';
  const other=old.replace('低温','常温');
  const prior='【定义补正】pump.head：标高与扬程的基准混淆。';
  const note='【定义补正已关闭】上版 pump.head 已在本版统一为入口中心标高；该设计缺口已闭合，仅保留以上两项验收缺证。';
  for(const [line,changed,n] of [[note,['pump'],0],[note,[],1],[note.replace('head','flow'),['pump'],1],
    [note.replace('；','，复核不通过，安全裕量为负；'),['pump'],1],
    [note+'但仍缺少上游水位。',['pump'],1],[note.replace('已闭合','尚未闭合'),['pump'],1]]){
    const h=makeHost();
    try{
      const gaps=[expanded,other,line,old];
      const {s}=seedDesignReturn(h,{gaps,missingSpecialty:false});
      Object.assign(s.cards[0],{id:'pump',outputs:[{key:'head',unit:'m'},{key:'flow',unit:'L/s'}]});
      s.route.parameters.reviewScope={mode:'delta',designFirst:true,priorGaps:[old,other,prior],changed};
      s.phase='returned';
      s.evidenceUnavailable={blockingGaps:1,required:[expanded,other,old],gaps:[expanded,other,old],terms:[]};
      writeFileSync(h.statePath,JSON.stringify(s));
      const r=await h.call(h.root,'status');
      assert.equal(r.evidenceUnavailable.blockingGaps,n,line);
      assert.equal(r.evidenceUnavailable.required.length,2);
      assert.match(r.evidenceUnavailable.required.join(' '),/原厂扬程曲线/);
      assert.deepEqual(h.state().designAudit.parameters.gaps,gaps);
      if(!n){
        assert.equal((await h.call(h.root,'replan')).error,'EVIDENCE_DECISION_REQUIRED');
        assert.equal((await h.call(h.root,'decide_evidence',{choice:'relax'})).error,'EVIDENCE_ACCEPTANCE_REQUIRED');
        const q=await h.call(h.root,'decide_evidence',{choice:'reduce_depth',depth:'仅外形测试'});
        const questions=q.question.items;
        assert.ok(questions[0].question.includes(old)&&questions[0].question.includes(expanded));
        h.root.session.deriveMessages().push(
          {role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:'ask-depth',arguments:{questions}}]},
          {id:'depth-answer',role:'tool',toolCallId:'ask-depth',source:{kind:'tool',callId:'ask-depth'},
            content:[{type:'text',text:JSON.stringify({answers:[{id:questions[0].id,selected:['批准']}]})}]});
        await h.call(h.root,'capture');
        const approval=h.state().baseline.depthDecision;
        assert.deepEqual(new Set(approval.scope),new Set([...r.evidenceUnavailable.required,old,expanded]));
        assert.equal(approval.verified,false);
      }
    }finally{h.cleanup();}
  }
});

test('补证关联机组工况和原文位置，标准目录和没有条文的链接不得触发复审',async()=>{
  const h=makeHost();
  try{
    const gaps=['【验收缺证】fan.noise：工况为低速；所缺依据为原厂噪声实测数据。'];
    seedDesignReturn(h,{gaps,missingSpecialty:false});
    await h.call(h.root,'dispatch');
    const send=source=>h.call(h.root,'decide_evidence',{choice:'supplement',scope:'acceptance',sources:[source]});
    const lead={title:'机组试验记录 R4',url:'https://example.org/index'};
    for(const src of [lead,lead.url,'GB/T 0000-2020 机组试验方法（国家标准全文公开系统，用于声压级验收）']){
      assert.equal((await send(src)).error,'EVIDENCE_CONTENT_REQUIRED');
      assert.equal(h.state().active,undefined);
    }
    const report={...lead,field:'fan.noise',condition:'低速',location:'第3页表4',excerpt:'合成测试记录，低速 45 dB。'};
    assert.equal((await send({...report,field:'pump.noise'})).error,'EVIDENCE_FIELD_INVALID');
    const r=await send(report);
    assert.equal(r.ok,true,r.hint);
    const policy=h.state().active.packet.evidencePolicy;
    assert.equal(policy.verified,false);
    assert.deepEqual(policy.scope,gaps);
    assert.match(policy.sources[0],/fan\.noise.*低速.*第3页表4.*45 dB/);
    assert.equal((await h.call(h.root,'replan',{reason:'旧的修订指令不应打断正在进行的复审'})).error,'DESIGN_REPLAN_DENIED');
    assert.equal(h.state().active.identity.stepId,'2.4');
  }finally{h.cleanup();}
});

test('编排状态只记录岗位工具活动，主会话轮询不伪造进展或消耗提交次数',async()=>{
  const h=makeHost();
  try{
    const {identity,planner}=await openRoute(h);
    const fail=await h.call(planner,'validate_route',{parameters:{problems:[]}},identity);
    assert.equal(fail.ok,false);
    const before=await h.call(h.root,'status');
    assert.equal(before.routeActivity.action,'validate_route');
    assert.equal(before.routeActivity.valid,false);
    assert.ok(before.routeActivity.at>0);
    const after=await h.call(h.root,'status');
    assert.equal(after.routeActivity.at,before.routeActivity.at);
    assert.equal(after.routeMetrics.previews,1);
    assert.equal(h.state().rounds.used,0);
  }finally{h.cleanup();}
});

test('泵站补证可一次登记修订，不能空交来源或重复派发',async()=>{
  const h=makeHost();
  try{
    const gaps=['泵的额定流量和扬程曲线缺少厂家样本','出口管径与接头冲突'];
    seedDesignReturn(h,{gaps,auditReturns:0});
    const first=await h.call(h.root,'dispatch');
    assert.equal(first.nextAction,'decide_evidence');
    const data={choice:'supplement',replanReason:'按泵的实际曲线重算流量并同步出水口管径'};
    assert.equal((await h.call(h.root,'decide_evidence',data)).ok,false);
    assert.equal(h.state().baselineVersion,'9');
    data.sources=['测试用泵站性能曲线 P-12'];
    assert.equal((await h.call(h.root,'decide_evidence',data)).replanned,true);
    const {request}=h.state().active.packet;
    assert.equal(request.reason,data.replanReason);
    assert.equal(request.priorEvidenceDecision.verified,false);
    assert.deepEqual(request.designFeedback.gaps,gaps);
    assert.equal((await h.call(h.root,'decide_evidence',data)).ok,false);
    assert.equal(h.state().auditReplans,1);
  }finally{h.cleanup();}
});

test('实测已取得但设计仍超限时，不弹出证据决定',async()=>{
  const h=makeHost();
  try{
    seedDesignReturn(h,{gaps:['实测数据与原厂性能曲线均已取得，额定工况压降超限，请修改流道。'],auditReturns:2});
    const st=await h.call(h.root,'dispatch');
    assert.equal(st.nextAction,'replan');
    assert.equal(st.evidenceUnavailable,undefined);
  }finally{h.cleanup();}
});

test('先重排再要求补证时，未交来源不派工，补证完成只派一次',async()=>{
  const h=makeHost();
  try{
    const gaps=['样本额定静载出处未取得','安全系数不足，调整截面。'];
    seedDesignReturn(h,{gaps,auditReturns:2});
    await h.call(h.root,'dispatch');
    await h.call(h.root,'replan',{reason:'根据压力计算修订截面'});
    const noSources=await h.call(h.root,'decide_evidence',{choice:'supplement'});
    assert.equal(noSources.nextAction,'reaudit');
    assert.equal((await h.call(h.root,'reaudit',{reason:'没有补齐可验证的出处'})).ok,false);
    assert.equal(h.state().active,undefined);
    const result=await h.call(h.root,'reaudit',{sources:['合成测试件试验回执编号 A12']});
    assert.equal(result.replanned,true);
    const {request}=h.state().active.packet;
    assert.equal(request.priorEvidenceDecision.choice,'supplement');
    assert.equal(request.priorEvidenceDecision.verified,false);
  }finally{h.cleanup();}
});

test('BUG-06 只读取证类 action 不计入往返次数；submit 计次且第 3 次仍只允许 submit/support', async () => {
  const host = makeHost();
  try {
    const { identity, planner } = await openRoute(host);
    const act = (action, data = {}) => host.call(planner, action, data, identity);
    const r2 = await act('read', {});
    assert.equal(r2.ok, true, 'read 不应计次: ' + JSON.stringify(r2).slice(0, 120));
    assert.equal(r2.round, undefined, 'read 不应带 round');
    assert.equal(host.state().rounds.used, 0, 'read 后 rounds.used 仍为 0');
    // 只读取证类：即使因缺专家卡包/索引而报错，也绝不能消耗往返次数（源码树无卡包时走错误分支）。
    for (const [action, data] of [['prepare', { terms: ['机器人'], ids: ['V5-C01-015'] }], ['search_cards', { terms: ['机器人'] }], ['read_cards', { ids: ['V5-C01-015'] }]]) {
      const r = await act(action, data);
      assert.notEqual(r.error, 'STEP_ROUND_LIMIT', action + ' 不得被判轮次耗尽');
      assert.notEqual(r.error, 'STEP_FINAL_SUBMISSION_REQUIRED', action + ' 不得触发最终提交限制');
      assert.equal(r.round, undefined, action + ' 不应计次');
      assert.equal(host.state().rounds.used, 0, action + ' 后 rounds.used 仍为 0: ' + JSON.stringify(r).slice(0, 120));
    }
    // 只读取证之后仍有完整 3 次提交机会。
    for (let i = 1; i <= 2; i++) {
      const bad = await act('submit', { parameters: { problems: [] } });
      assert.equal(bad.ok, false);
      assert.equal(bad.round, i, 'submit 应计次');
      assert.equal(bad.remaining, 3 - i);
    }
    assert.equal(host.state().rounds.used, 2);
    // 第 3 次只允许 submit/support：request 被 STEP_FINAL_SUBMISSION_REQUIRED 拒绝并停为 returned。
    const late = await act('request', { fields: [] });
    assert.equal(late.ok, false);
    assert.equal(late.error, 'STEP_FINAL_SUBMISSION_REQUIRED');
    assert.equal(late.round, 3);
    assert.equal(late.stopped, true);
    const after = host.state();
    assert.equal(after.rounds.used, 3);
    assert.equal(after.phase, 'returned');
    assert.equal(after.stepLimit.error, 'STEP_FINAL_SUBMISSION_REQUIRED');
    // 第 3 次用 submit 仍允许进入校验（计次正确）。
    const host2 = makeHost();
    try {
      const o = await openRoute(host2);
      const a2 = (action, data = {}) => host2.call(o.planner, action, data, o.identity);
      await a2('submit', { parameters: { problems: [] } });
      await a2('submit', { parameters: { problems: [] } });
      const prep = await a2('prepare', { terms: ['机器人'], ids: ['V5-C01-015'] });
      assert.notEqual(prep.error, 'STEP_FINAL_SUBMISSION_REQUIRED', '第 3 次之前仍可只读取证');
      assert.equal(host2.state().rounds.used, 2, 'prepare 不消耗第 3 次');
      const third = await a2('submit', { parameters: { problems: [] } });
      assert.equal(third.round, 3);
      assert.equal(host2.state().rounds.used, 3);
      assert.equal(host2.state().stepLimit.error.startsWith('PROJECT_'), true, '第 3 次 submit 真正进入校验并以校验错误收尾: ' + host2.state().stepLimit.error);
    } finally { host2.cleanup(); }
  } finally { host.cleanup(); }
});

test('BUG-07 closing 在途时 replan 不再返回假成功：明确拒绝且不改状态；结算后才生效', async () => {
  const host = makeHost();
  try {
    const { identity, planner } = await openRoute(host);
    // 造出 v11 式现场：stepLimit + returned，但上一版提交尚在 closing（pendingClose 存在）。
    const s = host.state();
    s.stepLimit = { ...s.rounds, used: 3, error: 'STEP_FINAL_SUBMISSION_REQUIRED' };
    s.rounds.used = 3;
    s.phase = 'returned';
    s.lastError = 'STEP_ROUND_LIMIT: 2.1 · planner 已用 3/3，STEP_FINAL_SUBMISSION_REQUIRED。有具体修正后由主对话 replan({reason})。';
    s.pendingClose = { identity: { ...identity, baselineVersion: '10' }, worker: planner, receipt: {}, submittedAt: Date.now(), inFlightWait: { firstAt: Date.now() - 1000, count: 2, lastError: 'STEP_REQUEST_IN_FLIGHT' } };
    const before = JSON.stringify({ stepLimit: s.stepLimit, phase: s.phase, baselineVersion: s.baselineVersion, lastDispatch: s.lastDispatch ?? null });
    writeFileSync(host.statePath, JSON.stringify(s));
    const rp = await host.call(host.root, 'replan', { reason: '上一轮失败原因是 STEP_FINAL_SUBMISSION_REQUIRED，请先 prepare 读卡再一次改对后提交' });
    assert.equal(rp.ok, false, 'closing 在途时 replan 必须明确失败，而不是 ok:true');
    assert.equal(rp.error, 'REPLAN_QUEUED_CLOSING');
    assert.match(rp.hint || '', /closingWait|在途|归档/);
    const after = host.state();
    assert.equal(after.stepLimit.error, 'STEP_FINAL_SUBMISSION_REQUIRED', 'stepLimit 不得被半截删除');
    assert.equal(after.phase, 'returned');
    assert.equal(after.baselineVersion, s.baselineVersion, 'baselineVersion 不得只抬 1 造成假进展');
    assert.deepEqual({ stepLimit: after.stepLimit, phase: after.phase, baselineVersion: after.baselineVersion, lastDispatch: after.lastDispatch ?? null }, JSON.parse(before), 'replan 被拒时不得改动状态');
    assert.equal(after.resumeLimited, undefined, '不得写入半截 resumeLimited');
    // 归档结算后（无 pendingClose）replan 才生效：applied:true 且真的派工。
    delete after.pendingClose;
    writeFileSync(host.statePath, JSON.stringify(after));
    const rp2 = await host.call(host.root, 'replan', { reason: '上一轮失败原因是 STEP_FINAL_SUBMISSION_REQUIRED，请先 prepare 读卡再一次改对后提交' });
    assert.equal(rp2.ok, true, JSON.stringify(rp2).slice(0, 300));
    assert.equal(rp2.applied, true, '结算后 replan 必须真正生效: ' + JSON.stringify({ phase: rp2.phase, applied: rp2.applied, msg: rp2.message }));
    assert.notEqual(rp2.baselineVersion, s.baselineVersion, 'replan 生效后应递增版本');
    assert.notEqual(rp2.phase, 'closing');
    assert.ok(rp2.rounds?.used === 0 || rp2.rounds === undefined || rp2.active, 'replan 后应重置或进入新步骤');
  } finally { host.cleanup(); }
});

test('BUG-04 路由校验聚合的多项违规随回执 errors 一次返回', async () => {
  const design = { id: 'geom', role: 'design', problem: '确定连杆几何', method: '按卡设计', inputs: [], outputs: [{ key: 'len', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: '尺寸有依据' }] };
  const a = { ...design, id: 'badA', role: 'design' };
  const b = { ...design, id: 'badB', role: 'design' };
  const reach = { id: 'math_total_reach', role: 'programmer', rule: 'convert', problem: '计算臂展合计', method: '换算', inputs: [], outputs: [{ key: 'totalReach', unit: 'mm' }], dependencies: [{ cardId: 'geom', field: 'len', unit: 'mm' }], checks: [{ id: 'c1', criterion: '结果有依据' }] };
  const margin = { id: 'math_reach_margin', role: 'programmer', rule: 'convert', problem: '计算臂展余量', method: '换算', inputs: [], outputs: [{ key: 'reachMargin', unit: 'mm' }], dependencies: [{ cardId: 'geom', field: 'len', unit: 'mm' }], checks: [{ id: 'c1', criterion: '结果有依据' }] };
  let caught;
  try { routePlan([design, reach, margin], {}); } catch (e) { caught = e; }
  assert.ok(caught, '未消费的 math 题仍应被拒绝');
  assert.ok(Array.isArray(caught.errors) && caught.errors.length >= 2, '应聚合全部未消费题: ' + JSON.stringify(caught.errors));
  // 多个字段/依赖错误同样聚合在 errors 中。
  let fieldCaught;
  try { routePlan([design, { ...design, id: 'badDep', dependencies: [{ cardId: 'ghost', field: 'x', unit: 'mm' }] }], {}); } catch (e) { fieldCaught = e; }
  assert.ok(fieldCaught && Array.isArray(fieldCaught.errors) && fieldCaught.errors.length >= 1, '字段/依赖错误应聚合');
  // tool.execute 的 catch 会把 errors 原样回传。
  const host = makeHost();
  try {
    const { identity, planner } = await openRoute(host);
    const r = await host.call(planner, 'submit', { parameters: { problems: [design, reach, margin] } }, identity);
    assert.equal(r.ok, false);
    assert.match(r.error, /PROJECT_UNUSED_RESULT/);
    assert.ok(Array.isArray(r.errors) && r.errors.length >= 2, '回执必须带全部未消费题 errors: ' + JSON.stringify(r.errors));
    assert.ok(r.errors.every(x => /PROJECT_UNUSED_RESULT/.test(x.error)));
  } finally { host.cleanup(); }
});

test('BUG-05/06 证据决策与普通重排分开，原路线直接重审并沿用回执', async () => {
  const host = makeHost({ paramDepth: 'full' });
  try {
    const gap1 = '补公差取证链：标准题录中公差配合、几何公差两词未匹配，请补出可复核版本或题录，否则无数值依据。';
    const gap2 = '补轴承标准侧依据：无额定动载 C 与额定静载 C0 取值条文，请补查额定动载与额定寿命类标准题录。';
    seedDesignReturn(host, { auditReturns: 2, gaps: [gap1, gap2], missingSpecialty: true,
      standards: [{ term: '公差配合', status: '本页未匹配', records: [] }, { term: '几何公差', status: '本页未匹配', records: [] }, { term: '滚动轴承', status: '题录待核', records: [{ number: 'GB/T 27558-2026', title: '滚动轴承 直线运动滚动支承 分类' }] }] });
    const st = await host.call(host.root, 'dispatch');
    const after = host.state();
    assert.equal(after.phase, 'returned', '证据不可得应停为 returned 等待人工: ' + JSON.stringify(st).slice(0, 300));
    assert.match(String(after.lastError), /^EVIDENCE_UNAVAILABLE/);
    assert.ok(after.evidenceUnavailable && after.evidenceUnavailable.terms.includes('公差配合') && after.evidenceUnavailable.terms.includes('几何公差'), 'evidenceUnavailable 应列出未命中检索词: ' + JSON.stringify(after.evidenceUnavailable));
    assert.ok(after.evidenceUnavailable.gaps.length >= 2, '应列出全部不可得缺口');
    assert.equal(st.evidenceUnavailable.terms.includes('公差配合'), true, 'status 顶层透出 evidenceUnavailable');
    assert.match(after.evidenceUnavailable.note, /放宽|补录|降低/);
    assert.equal(st.nextAction,'decide_evidence');
    const beforeVersion = after.baselineVersion;
    assert.equal((await host.call(host.root,'replan',{reason:'原路线有待复核标准，需要继续处理'})).error,'EVIDENCE_DECISION_REQUIRED');
    assert.equal((await host.call(host.root,'decide_evidence',{choice:'relax',scope:['无关领域']})).error,'EVIDENCE_SCOPE_INVALID');
    const rp2 = await host.call(host.root, 'decide_evidence', { choice:'relax',scope:['公差配合'],reason:'放宽公差配合的题录要求，手册版次待核' });
    assert.equal(rp2.ok, true, JSON.stringify(rp2).slice(0, 300));
    const relaxed = host.state();
    assert.ok(relaxed.evidenceRelaxed && /放宽/.test(relaxed.evidenceRelaxed.reason), '应记录主对话放宽决定');
    assert.equal(relaxed.baselineVersion,beforeVersion);
    assert.deepEqual(relaxed.route,after.route);
    assert.equal(rp2.evidencePolicy.choice,'relax');
    assert.deepEqual(relaxed.active.packet.evidenceWaiver.scope,['公差配合']);
    assert.equal(relaxed.active.packet.humanEvidenceWaiver,undefined);
    assert.equal(relaxed.active.packet.evidenceWaiver.decisionSource,'root-session');
    assert.equal(relaxed.active.packet.evidenceWaiver.actor,host.root.session.id);
    assert.equal(relaxed.active.packet.evidenceWaiver.humanConfirmed,false);
    assert.equal(relaxed.evidenceRelaxed.verified,false);
    assert.deepEqual(relaxed.active.packet.standardReceipts,after.designAudit.parameters.standards);
    assert.equal(relaxed.phase, 'solving');
    assert.equal(relaxed.evidenceUnavailable, undefined);
    // 放宽决定已记录，下一次 Design 审核启动时 startStep 会把它写入任务包（evidenceWaiver）。
    assert.equal(relaxed.evidenceRelaxed.at > 0, true);
    assert.equal(relaxed.active?.identity?.cardId, 'dsh-design-audit');
    assert.notEqual(relaxed.active.worker,after.designAudit.worker);
  } finally { host.cleanup(); }
});

test('BUG-05 可补的设计缺口仍走自动重排，不被误判为证据不可得', async () => {
  const host = makeHost({ paramDepth: 'full' });
  try {
    seedDesignReturn(host, { auditReturns: 0, gaps: ['驱动接口尺寸尚无依据，请补充关节接口布置说明'], missingSpecialty: false, standards: [] });
    const st = await host.call(host.root, 'dispatch');
    const after = host.state();
    assert.notEqual(after.lastError && String(after.lastError).startsWith('EVIDENCE_UNAVAILABLE'), true, '可补设计缺口不应判为证据不可得');
    assert.equal(after.evidenceUnavailable, undefined, '不应误记 evidenceUnavailable');
    assert.equal(after.phase, 'solving', JSON.stringify(st).slice(0, 300));
    assert.ok(after.active?.identity?.cardId === 'route' || after.pendingRoute, '应自动重排回 route');
  } finally { host.cleanup(); }
});

test('结构化 submit 对证据缺口执行软门禁并保留待复核留痕', async () => {
  const host = makeHost({ paramDepth: 'full' });
  try {
    const plannerId = 'planner-1', designId = 'design-1';
    host.makeAgent(plannerId, 'root');
    const design = host.makeAgent(designId, plannerId);
    const card = { id: 'armDesign', role: 'design', problem: '设计机械臂', method: '按卡', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] };
    const identity = { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: '1' };
    writeFileSync(host.statePath, JSON.stringify({
      schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, taskId: 'job', root: 'root',
      baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, phase: 'solving',
      cards: [card], workers: { planner: plannerId, design: designId }, results: {}, history: [],
      chosenCards: [{ id: card.id, title: 't', layer: '按需设计' }],
      baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, frozen: {}, inputs: {} },
      startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
      route: { parameters: { problems: [card] }, receipt: { result: { sha256: 'r'.repeat(64) } } },
      cardPlan: { selected: [{ id: card.id, title: 't', layer: '按需设计' }], requiredReview: [], requiredChecks: [], specialtyChecks: [] },
      active: { identity, role: 'design', worker: designId, dependencies: [], packet: { mustSearch: true } },
      rounds: { identity, role: 'design', used: 0, limit: 3 },
      standardsUnavailable: [{ ...identity,term: '公差配合', status: '检索失败', error: 'fetch failed', role:'design' }]
    }));
    host.hooks.get('agent/created')?.({ agent: design });
    const findings = { 相关性: 'armDesign 决定构型与接口', 完整性: 'armDesign 覆盖主要设计输出', 必要性: 'armDesign 支撑验收闭合', 专业性: 'armDesign 按机械方法复核', 组合合理性: 'armDesign 与后续计算衔接' };
    const result = JSON.parse((await host.tool.execute({ taskId: 'job', action: 'submit', ...identity, data: {
      parameters: { verdict: 'return', missingSpecialty: true, gaps: ['补公差取证链：本页未匹配公差配合题录'], standards: [{ term: '公差配合', status: '检索失败', records: [] }], findings },
      calculations: '已按当前卡面复核', checks: [], basis: ['任务包基线'], unresolved: []
    } }, { agent: design })).text);
    assert.equal(result.ok, true, JSON.stringify(result));
    const after = host.state();
    assert.equal(after.evidenceRelaxed.mode, 'soft-gate');
    const archived = JSON.parse(readFileSync(after.pendingClose.receipt.result.path, 'utf8'));
    assert.equal(archived.parameters.verdict, 'pass');
    assert.equal(archived.parameters.gaps.length, 0);
    assert.equal(archived.parameters.evidenceGaps.length, 1);
  } finally { host.cleanup(); }
});

test('机械臂重审补录来源或申请调整深度，不自动放行或改写已批准的基线',async()=>{
  for(const choice of ['supplement','reduce_depth']){
    const h=makeHost();
    try{
      const {s}=seedDesignReturn(h,{gaps:['公差配合标准题录本页未匹配'],standards:[{term:'公差配合',status:'本页未匹配'}]});
      await h.call(h.root,'dispatch');
      const decision=await h.call(h.root,'decide_evidence',{choice,depth:'方案级'});
      assert.equal(decision.evidencePolicy.choice,choice);
      assert.equal(decision.baselineVersion,s.baselineVersion);
      assert.equal(decision.baseline.depth,'full');
      if(choice==='supplement'){
        assert.equal(decision.nextAction,'reaudit');
        assert.equal((await h.call(h.root,'reaudit',{reason:'空口补证不能放行，必须附来源'})).error,'EVIDENCE_SUPPLEMENT_REQUIRED');
        const checked=await h.call(h.root,'reaudit',{sources:['试验用资料 R2 第 18 页，复核公差']});
        assert.equal(checked.active.stepId,'2.4');
        assert.equal(h.state().active.packet.evidencePolicy.sources.length,1);
      }else{
        assert.equal(decision.phaseLabel,'awaiting_user_input');
        assert.equal(decision.nextAction,'capture');
        assert.ok(h.steered.some(m=>m.text.includes('尚有 1 题待答')&&!m.text.includes('进入 blocked')));
        assert.equal((await h.call(h.root,'capture',{answers:[{id:decision.question.items[0].id,selected:['批准']}]})).error,'EXPERT_HOST_ANSWER_REQUIRED');
        const questions=decision.question.items;
        h.root.session.deriveMessages().push(
          {role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:'ask-depth',arguments:{questions}}]},
          {id:'depth-answer',role:'tool',toolCallId:'ask-depth',source:{kind:'tool',callId:'ask-depth'},
            content:[{type:'text',text:JSON.stringify({answers:[{id:questions[0].id,selected:['退回']}]})}]});
        const refused=await h.call(h.root,'capture');
        assert.equal(refused.phase,'returned');
        assert.equal(refused.baseline.depth,'full');
      }
    }finally{h.cleanup();}
  }
});

test('重审仍阻止含额定值和题录字样的结构缺口，模型自报 evidenceGaps 不能绕过校验',async()=>{
  const h=makeHost();
  try{
    seedDesignReturn(h,{gaps:['公差配合的题录没有命中'],standards:[{term:'公差配合',status:'本页未匹配'}]});
    await h.call(h.root,'dispatch');
    await h.call(h.root,'reaudit',{reason:'只核对原有的承载校核是否完整'});
    const a=h.state().active;
    const findings={相关性:'armDesign 决定构型与接口',完整性:'armDesign 覆盖主要设计输出',必要性:'armDesign 支撑验收闭合',专业性:'armDesign 按机械方法复核',组合合理性:'armDesign 与后续计算衔接'};
    const submit=parameters=>h.call(h.agents.get(a.worker),'submit',{parameters:{findings,missingSpecialty:true,...parameters},
      calculations:'按原路线复核承载和证据',basis:['已批准基线'],checks:[],unresolved:[]},a.identity);
    const forged=await submit({verdict:'pass',gaps:[],evidenceGaps:['虚构检索未命中']});
    assert.equal(forged.error,'DESIGN_ALTERNATIVE_REQUIRED');
    const structural='公差配合题录缺失且关节额定载荷未乘动载系数，承载不闭合';
    const notEvidence=['公差配合标准原文待复核，轴承承载能力不足','公差配合题录缺失且缺少额定值','公差配合手册留待复核，预紧力无数值依据',
      '公差配合题录本页未匹配，厂商样本额定流量与性能曲线仍不可得',
      '【验收缺证】filter.grade：公差配合题录未匹配，需补过滤等级测试报告',
      '为强度题登记材料牌号与强度的具体来源（标准或手册），明确许用应力折减系数。公差配合题录未匹配。',
      '须给出轴与轴承内圈、座孔与轴承外圈的实际公差带与配合代号。公差配合题录本页未命中。'];
    const result=await submit({verdict:'return',gaps:[structural,...notEvidence,'公差配合题录本页未匹配']});
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.deepEqual(h.state().designAudit.parameters.gaps,[structural,...notEvidence]);
    assert.equal(h.state().designAudit.parameters.verdict,'return');
    assert.deepEqual(h.state().designAudit.parameters.evidenceGaps,['公差配合题录本页未匹配']);
  }finally{h.cleanup();}
});


// ══ 【2026-12-30 · 机械臂任务 20261230_125025_0C0D2FBD · BUG-02 回归】══════════════════════════
//   现场：2.4 退回后 nextAction=decide_evidence；主对话按提示先 decide_evidence(relax)，插件自动进入
//   同路线复审（reauditOnly=true、phase=solving），随后主对话再 replan 被 DESIGN_REPLAN_DENIED 拒绝。
//   修复：同路线复审在途时 replan 也合法，按原退回缺口重新派工 2.1 修订。
test('BUG-02 同路线复审在途时主对话仍可 replan 修订设计缺口', async () => {
  const host = makeHost({ paramDepth: 'full' });
  try {
    const gap = '补公差取证链：标准题录中公差配合、几何公差两词未匹配，请补出可复核版本或题录，否则无数值依据。';
    seedDesignReturn(host, { auditReturns: 2, gaps: [gap], missingSpecialty: false,
      standards: [{ term: '公差配合', status: '本页未匹配', records: [] }] });
    await host.call(host.root, 'dispatch');
    let s = host.state();
    assert.equal(s.phase, 'returned');
    assert.equal(s.lastError?.startsWith('EVIDENCE_UNAVAILABLE'), true, '证据不可得应停为 returned: ' + String(s.lastError).slice(0, 120));
    const relaxed = await host.call(host.root, 'decide_evidence', { choice: 'relax', scope: ['公差配合'], reason: '官方原文抓取 403，仅放宽题录留痕' });
    assert.equal(relaxed.ok, true, JSON.stringify(relaxed).slice(0, 300));
    s = host.state();
    assert.equal(s.phase, 'solving', 'decide_evidence 后进入同路线复审');
    assert.equal(s.reauditOnly, true);
    assert.equal(s.active?.identity?.cardId, 'dsh-design-audit');
    // 关键：此时主对话仍可 replan，而不是被 DESIGN_REPLAN_DENIED 拒绝
    const rp = await host.call(host.root, 'replan', { reason: '按本轮退回缺口修订：实填 requirements.toolInterface.matchedIds，并修正依赖口径。' });
    assert.equal(rp.ok, true, JSON.stringify(rp).slice(0, 300));
    assert.equal(rp.replanned, true);
    const after = host.state();
    assert.equal(after.phase, 'solving');
    assert.equal(after.reauditOnly, undefined, 'replan 后取消同路线复审标记');
    assert.equal(after.active?.identity?.cardId, 'route', '应重新派工 2.1 总控修订');
    assert.notEqual(after.baselineVersion, '9', 'replan 后基线版本递增');
    assert.match(String(after.active?.packet?.request?.reason || after.routeRequest?.reason || ''), /matchedIds/);
  } finally { host.cleanup(); }
});
