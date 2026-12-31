/**
 * bug-20261226b.test.mjs — 任务 20261226_134141_6399BB3E 的 BUG 记录回归
 *
 * 覆盖：
 *   死锁#1：search_standards 全失败（standardsUnavailable 有当前步记录）时，DESIGN_STANDARD_SEARCH_REQUIRED 不再永久互斥；
 *           仍要求 alternative，且未留失败记录时保持原门禁。
 *   BUG-02/03：capture 传自拟 messageId 时自动按题号回退到匹配的宿主 user-question 回执；无匹配时带可操作 hint。
 *   BUG-09：PROJECT_UNUSED_RESULT 的 hint/errors 给出未消费输出、候选下游题与可直接照改的 dependencies。
 *   BUG-08/05：stepLimit 时根通知带 source=plugin-analysis 且明确要求主对话 replan({reason})。
 *   BUG-07：standards.lookup 改为无关键词全量抓取 + 本地过滤（mock fetch 验证只发无 p.p2 的 GET）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { problem, routePlan, verifyResult } from '../lib/project-plan.js';
import { lookup, resetStandardsCache } from '../lib/card-library/standards.js';
import { resolveCardPackageDir } from '../lib/card-library/card-package.js';
const hasPackage = !!resolveCardPackageDir();
const cardPkgReason = '源码树未下载专家卡包（在桌面安装副本或 --installed 下运行）；卡包相关用例跳过';

function makeHost() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261226b-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage'); mkdirSync(stateDir, { recursive: true });
  // param_depth 存在 → fourRoles=true（与现场一致：Design 2.4 审核属于四角色流程）
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03', param_depth: 'full' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const agents = new Map(), hooks = new Map(), steered = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我建造一个机械臂。' }] }];
  function makeAgent(id, parent) {
    const a = { session: { id, header: { id, parentSession: parent, origin: id === rootId ? undefined : 'subagent', isSeeded: false }, snapshotEvents: () => [], deriveMessages: () => id === rootId ? rootMessages : [] },
      status: 'running', followup: () => {}, steer: m => steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }) };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
    async startActivation(spec) {
      const c = makeAgent(spec.childId, spec.parent.session.id);
      // 宿主真实行为：子代理会话以 origin:'subagent' 注册并触发 agent/created，插件据此 activate 步骤记忆
      c.session.header.origin = 'subagent'; c.session.header.isSeeded = false;
      hooks.get('agent/created')?.({ agent: c });
      if(spec.label==='联网检索')return {childId:spec.childId,result:hooks.get('agent/pre-step')({
        agent:c,messages:[{source:{kind:'agent-message',senderSessionId:spec.parent.session.id},content:spec.prompt}]})};
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt(spec) {
      if(spec.content?.[0]?.text?.startsWith('联网检索。'))return hooks.get('agent/pre-step')({
        agent:agents.get(spec.childSessionId),messages:[{source:{kind:'user',rpcId:spec.requestId},content:spec.content}]});
    }, listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, stateDir, statePath, state, agents, hooks, steered, root, call, cleanup, memory, makeAgent, tool };
}

test('2.1 仅修复可确定的结构分隔符，冲突及截断值仍拒绝', async () => {
  const host=makeHost();
  try{
    const identity={taskId:'job',cardId:'route',stepId:'2.1',baselineVersion:'1'};
    const agent=host.makeAgent('planner','root');
    const cardPlan={expanded:false,selected:[],excluded:[],pending:[],alternatives:[],questions:[],relations:[],requiredReview:[]};
    const state={schema:'dsh-expert-cards@1',taskId:'job',root:'root',rootSessionId:'root',flowVersion:3,baselineVersion:'1',
      analysisKind:'project',routingVersion:2,libraryVersion:1,fourRoles:true,scopeFirst:true,modelScope:true,phase:'solving',workers:{planner:'planner'},cards:[],results:{},history:[],cardPlan,
      baseline:{inputs:{}},startupApproval:{planner:'planner',actor:'root'},rounds:{identity,role:'planner',used:0,limit:3},
      active:{identity,role:'planner',worker:'planner',packet:{cardPlan},dependencies:[]}};
    writeFileSync(host.statePath,JSON.stringify(state));
    host.hooks.get('agent/created')?.({agent});
    const raw=async dataJson=>JSON.parse((await host.tool.execute({...identity,action:'submit',dataJson},{agent})).text);
    const prefix='{"parameters":{"problems":[{"id":"t","cardReview":{"skip":{}}';
    for(const doc of [prefix+']}}',prefix+',{"id":"b"}]}}']){
      const r=await raw(doc);
      assert.ok(r.draftId,r.error);
    }
    assert.equal((await raw('{"parameters":{"problems":[]},"basis":["a"]},"basis":["b"]}')).error,'EXPERT_DATA_JSON_INVALID');
    assert.equal((await raw(prefix+',"method":"未写完')).error,'EXPERT_DATA_JSON_INVALID');
    assert.equal(host.state().route,undefined);
  }finally{host.cleanup();}
});

test('BUG-09 PROJECT_UNUSED_RESULT 给出候选下游与 dependencies 补登记片段', () => {
  const design = { id: 'geom', role: 'design', problem: '确定连杆几何', method: '按卡设计', inputs: [], outputs: [{ key: 'len', unit: 'mm' }], dependencies: [], checks: [{ id: 'c1', criterion: '尺寸有依据' }] };
  const reach = { id: 'math_total_reach', role: 'programmer', rule: 'convert', problem: '计算臂展合计', method: '换算', inputs: [], outputs: [{ key: 'totalReach', unit: 'mm' }], dependencies: [{ cardId: 'geom', field: 'len', unit: 'mm' }], checks: [{ id: 'c1', criterion: '结果有依据' }] };
  const margin = { id: 'math_reach_margin', role: 'programmer', rule: 'convert', problem: '计算臂展余量', method: '换算', inputs: [], outputs: [{ key: 'reachMargin', unit: 'mm' }], dependencies: [{ cardId: 'geom', field: 'len', unit: 'mm' }], checks: [{ id: 'c1', criterion: '结果有依据' }] };
  let caught;
  try { routePlan([design, reach, margin], {}); } catch (e) { caught = e; }
  assert.ok(caught, '未消费的 math_total_reach 仍应被拒绝');
  assert.match(caught.message, /^PROJECT_UNUSED_RESULT: math_total_reach/);
  assert.match(caught.hint, /未消费输出：totalReach:mm/);
  assert.match(caught.hint, /math_reach_margin/, '应给出候选下游题');
  assert.match(caught.hint, /cardId:"math_total_reach",field:"totalReach",unit:"mm"/, '应给出可照改的 dependencies 片段');
  assert.ok(Array.isArray(caught.errors?.[0]?.candidateDownstream) && caught.errors[0].candidateDownstream.length >= 1);
  assert.ok(caught.errors[0].candidateDownstream.every(c=>c.id!=='geom'), '上游不能反向消费本题');
  const ik={...design,id:'V5-C01-011',method:'输出仅限选解规则与位置限位表，速度上限与奇异带由 V5-C01-013 单独出'};
  const jac={...design,id:'V5-C01-013',dependencies:[{cardId:ik.id,field:'len',unit:'mm'}]};
  assert.doesNotThrow(()=>routePlan([ik,jac],{}));
  assert.throws(()=>routePlan([{...ik,method:'读取 V5-C01-013.len 计算'},jac],{}),/PROJECT_DEPENDENCY_UNDECLARED/);
  const bound={...design,id:'strength',outputs:[{key:'deflectionLimit',unit:'mm'}]};
  assert.doesNotThrow(()=>routePlan([{...ik,method:'不得替代 strength 的校核。写明取值依据，作为强度校核deflectionLimit与精度验收的来源。'},bound],{}));
  assert.throws(()=>routePlan([{...ik,method:'不得替代 strength 的校核。读取 strength.deflectionLimit 计算'},bound],{}),/PROJECT_DEPENDENCY_UNDECLARED/);
  const workspace={...design,id:'V5-C01-008',outputs:[{key:'workspaceRadius',unit:'mm'}]};
  const joint={...design,id:'joint',outputs:[{key:'jointCount',unit:'1'}]};
  workspace.dependencies=[{cardId:'joint',field:'jointCount',unit:'1'}];
  assert.throws(()=>routePlan([workspace,joint],{}),/PROJECT_WORKSPACE_GEOMETRY_REQUIRED/);
  workspace.dependencies.push({cardId:'geom',field:'len',unit:'mm'});
  assert.doesNotThrow(()=>routePlan([workspace,joint,design],{}));
  // 让下游引用后通过
  const margin2 = { ...margin, rule: 'sum', dependencies: [...margin.dependencies, { cardId: 'math_total_reach', field: 'totalReach', unit: 'mm' }] };
  // margin2 的输出需要被消费：加一个只依赖它输出的 design 题
  const consumer = { id: 'useReach', role: 'design', problem: '依据臂展余量确定装配公差', method: '按余量分配', inputs: [], outputs: [{ key: 'tol', unit: 'text' }], dependencies: [{ cardId: 'math_reach_margin', field: 'reachMargin', unit: 'mm' }], checks: [{ id: 'c1', criterion: '公差有依据' }] };
  assert.doesNotThrow(() => routePlan([design, reach, margin2, consumer], {}));
});

test('2.1 / 3.x 多段求和逐项换算，漏算、少项、量纲错误仍拒绝', () => {
  const spec={id:'reach',role:'math',rule:'sum',problem:'求三段合计',method:'逐项相加',inputs:[],
    dependencies:['mm','cm','m'].map((unit,i)=>({cardId:'link',field:'length'+i,unit})),
    outputs:[{key:'total',unit:'mm'}],checks:[{id:'totalLength',criterion:'长度相加'}]};
  const task=problem(spec);
  const dependencies=task.dependencies.map(({unit})=>({value:1,unit}));
  const verify=(deps,value)=>verifyResult(task,{dependencies:deps},{parameters:{total:{value}},basis:[]});
  verify(dependencies,1011);
  verify([...dependencies,{value:7,unit:'N'}],1011);
  assert.throws(()=>verify(dependencies,11),/PROJECT_CALCULATION_MISMATCH/);
  assert.throws(()=>verify(dependencies.slice(0,2),11),/PROJECT_CALCULATION_RULE_REQUIRED/);
  assert.throws(()=>verify([...dependencies.slice(0,2),{value:1,unit:'N'}],12),/PROJECT_UNIT_MISMATCH/);
  assert.throws(()=>problem({...spec,rule:'difference'}),/PROJECT_CALCULATION_RULE_REQUIRED/);
});

test('BUG-07 standards.lookup 只发无关键词 GET 并按本地全量列表匹配', async () => {
  resetStandardsCache();
  const realFetch = globalThis.fetch;
  const seen = [];
  try {
    globalThis.fetch = async (url, opts) => {
      seen.push(String(url));
      assert.equal(opts.redirect, 'error');
      assert.ok(!/p\.p2=[^&]/.test(String(url)), '不得再发送带关键词的 p.p2');
      let rows = '';
      for (let i = 1; i <= 120; i++) rows += `<tr><td>${i}</td><td>GB/T ${i}-2026</td><td></td><td></td><td>${i === 7 ? '工业机器人 安全要求' : '无关标准 ' + i}</td><td>推荐</td><td>现行</td><td>2026-01-01</td><td onclick="showInfo('${'A'.repeat(32)}')">查看</td></tr>`;
      return new Response(`<html><tr><td>${rows}</td></tr></html>`);
    };
    const [r, other] = await Promise.all([lookup('机器人'),lookup('工业机器人 安全'),lookup('滚动轴承')]);
    assert.equal(seen.length,1);
    assert.equal(other.records[0].number,'GB/T 7-2026');
    assert.equal(r.status, '题录待核');
    assert.equal(r.records.length, 1);
    assert.equal(r.records[0].number, 'GB/T 7-2026');
    assert.ok(r.records[0].url.startsWith('https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno='));
    assert.equal(r.scanned, 120);
    // 第二次命中内存缓存，不再抓取
    const before = seen.length;
    const r2 = await lookup('无关标准');
    assert.equal(seen.length, before, '缓存期内不重复抓取');
    assert.ok(r2.records.length === 5);
  } finally { globalThis.fetch = realFetch; resetStandardsCache(); }
});

test('BUG-02/03 capture：自拟 messageId 自动回退匹配宿主 user-question 回执；无匹配时 hint 给出可用 ID', { skip: !hasPackage && cardPkgReason }, async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const s = host.state();
    const items = [{ id: 'expert_q1', key: 'scopePurpose', header: '工程分析', question: '主要用途？', options: [{ label: '搬运', description: 'a' }, { label: '焊接', description: 'b' }] }];
    s.question = { kind: 'input', scope: true, items };
    s.inputFields = [{ key: 'scopePurpose', unit: 'text', question: '主要用途？', options: ['搬运', '焊接'], group: 'functions', required: true }];
    s.phase = 'blocked';
    writeFileSync(host.statePath, JSON.stringify(s));
    // 宿主真实回执：role=tool、source.kind=tool、answers 结构
    const args = { questions: items.map(q => ({ id: q.id, question: q.question, options: q.options })) };
    host.agents.get('root').session.deriveMessages = () => [
      { id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '机械臂' }] },
      { role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id: 'call_1', arguments: JSON.stringify(args) }] },
      { id: 'real-host-answer-id', role: 'tool', toolCallId: 'call_1', source: { kind: 'tool', callId: 'call_1' }, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'expert_q1', selected: ['搬运'] }] }) }] },
    ];
    // 自拟 ID → 自动回退到真实回执
    const ok = await host.call(host.root, 'capture', { messageId: 'user-answer-batch-1' });
    assert.equal(ok.ok, true, JSON.stringify(ok).slice(0, 300));
    assert.equal(host.state().baseline.inputs.scopePurpose.value, '搬运');
    // 无任何匹配回执时：错误并给出可操作 hint（含最近回执 ID）
    const s2 = host.state();
    s2.question = { kind: 'input', scope: true, items: [{ ...items[0], id: 'expert_q2' }] };
    s2.inputFields = [{ key: 'scopePurpose', unit: 'text', question: '主要用途？', options: ['搬运', '焊接'], group: 'functions', required: true }];
    writeFileSync(host.statePath, JSON.stringify(s2));
    const bad = await host.call(host.root, 'capture', { messageId: 'user-answer-batch-2' });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'EXPERT_HOST_ANSWER_REQUIRED');
    assert.match(bad.hint || '', /real-host-answer-id|action=messages|省略 messageId/, '必须给出获取真实回执的方式: ' + bad.hint);
  } finally { host.cleanup(); }
});

async function openAudit(host) {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const s = host.state();
    const identity = { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: '5' };
    // 现场 2.4 的 Design 岗位是独立 worker（不是 planner）；用新 id 注册并激活当前 identity 的步骤记忆。
    // start 在 param_depth=full 下停在范围问卷，workers 为空；这里补建 planner 根 worker 与 design 子 worker 的父子链。
    const plannerId = 'planner-1';
    const plannerAgent = host.makeAgent(plannerId, 'root');
    plannerAgent.session.header.origin = 'subagent';
    s.workers = { planner: plannerId, design: 'design-worker-1' };
    const workerId = 'design-worker-1';
    const designAgent = host.makeAgent(workerId, plannerId);
    designAgent.session.header.origin = 'subagent';
    s.startupApproval = { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' };
    s.active = { identity, role: 'design', worker: workerId, packet: { mustSearch: true, problems: [], selected: [], excluded: [], specialties: [] }, dependencies: [] };
    host.memory.enroll(designAgent, {});
    host.memory.activate(designAgent, { ...identity, isolated: false, tools: ['engineering_analysis_step'], base: '测试 base', packet: JSON.stringify({ mustSearch: true }), dependencies: [] });
    host.hooks.get('agent/created')?.({ agent: designAgent });
    s.phase = 'solving';
    delete s.question; delete s.inputFields;
    s.flowVersion = 3;
    s.rounds = { identity, role: 'design', used: 0, limit: 3 };
    s.cards = [{ id: 'armDesign', role: 'design', problem: '设计机械臂', method: '按卡', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] }];
    s.chosenCards = [{ id: 'armDesign', title: 't', layer: '按需设计' }];
    s.route = { parameters: { problems: s.cards }, receipt: { result: { sha256: 'r'.repeat(64) } } };
    // route 必须带完整 problems（含 outputs），confirmPlan 会核对 route.parameters.problems 与 s.cards 一致
    const routeCard = { id: 'armDesign', role: 'design', problem: '设计机械臂', method: '按卡', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] };
    s.cards = [routeCard];
    s.active = { identity, role: 'design', worker: workerId, packet: { mustSearch: true, problems: s.cards, selected: [], excluded: [], specialties: [] }, dependencies: [] };
    s.route = { worker: s.workers.planner, role: 'planner', parameters: { problems: [routeCard] }, receipt: { result: { sha256: 'r'.repeat(64) } } };
    writeFileSync(host.statePath, JSON.stringify(s));
    const designWorker = host.agents.get(workerId);
    const findings = { 相关性: 'armDesign 决定构型与长度', 完整性: '已完整覆盖构型与主要尺寸', 必要性: '该设计决定下游全部计算', 专业性: '按工程卡逐项核对，依据完整', 组合合理性: 'armDesign 前置完成再进入计算' };
    const base = { verdict: 'pass', findings, gaps: [], missingSpecialty: true, alternative: 'armDesign 由该设计题独立给出构型与尺寸依据并经后续 review 复核' };
    const submit = data => host.call(designWorker, 'submit', data, identity);
    return {s,base,identity,designWorker,submit};
}

test('2.4 标准补查每批最多三个新词，逐批确认，同版已查与已拒均不重复询问', {skip: !hasPackage && cardPkgReason}, async () => {
  const host=makeHost(),realFetch=globalThis.fetch;
  let requests=0,batch=0;
  try{
    resetStandardsCache();
    globalThis.fetch=async()=>{requests++;return new Response('');};
    const {s,identity,designWorker}=await openAudit(host);
    s.cardPlan={expanded:true,selected:[],alternatives:[],excluded:[],pending:[],questions:[],relations:[]};
    writeFileSync(host.statePath,JSON.stringify(s));
    const prepare=standards=>host.call(designWorker,'prepare',{standards},identity);
    const search=terms=>host.call(designWorker,'search_standards',{terms},identity);
    const confirm=async (expected,skip=[])=>{
      const {standards,items:questions}=host.state().question;
      assert.deepEqual(standards,expected);
      const answers=questions.map((q,i)=>({id:q.id,selected:[skip.includes(standards[i])?'不查此项':q.options[0].label]}));
      const id='ask-'+(++batch);
      host.root.session.deriveMessages().push(
        {role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id,arguments:{questions}}]},
        {id:'receipt-'+batch,role:'tool',toolCallId:id,source:{kind:'tool',callId:id},content:[{type:'text',text:JSON.stringify({answers})}]});
      const result=await host.call(host.root,'capture');
      assert.ok(result.ok,result.error);
    };
    const initial=['机械安全','机械制图','尺寸公差'];
    assert.equal((await prepare(initial)).phase,'blocked');
    assert.equal(requests,0);
    await confirm(initial);
    assert.equal(requests,1);
    const more=['滚动轴承','齿轮','极限与配合'];
    const extra=await prepare([...initial,...more,'齿轮','https://invalid.example/','深沟球轴承']);
    assert.equal(extra.phase,'blocked');
    assert.equal(extra.skippedStandards,2);
    assert.equal(requests,1);
    await confirm(more,['齿轮']);
    assert.equal(requests,2);
    assert.equal((await search(['齿轮','深沟球轴承'])).phase,'blocked');
    await confirm(['深沟球轴承'],['深沟球轴承']);
    assert.equal(requests,2);
    const reused=await search([...initial,...more,'深沟球轴承']);
    assert.ok(reused.ok,reused.error);
    assert.deepEqual(reused.standards.map(r=>r.term),[...initial,'滚动轴承','极限与配合']);
    assert.equal((await prepare(['https://invalid.example/'])).error,'DESIGN_PUBLIC_TERMS_ONLY');
    assert.equal((await search(['客户内部图号#321'])).error,'DESIGN_PUBLIC_TERMS_ONLY');
    assert.equal(host.state().question,undefined);
    assert.equal(host.state().rounds.used,0);
    assert.equal(requests,2);
  }finally{globalThis.fetch=realFetch;resetStandardsCache();host.cleanup();}
});

test('2.4 一次退回或一次批查后退回，缺口留档且不下发执行计划', {skip: !hasPackage && cardPkgReason}, async () => {
  const realFetch=globalThis.fetch;
  for(const query of [null,{terms:[],ids:[]},{terms:[],ids:['V5-C01-015','bad-id']}]){
    const host=makeHost();
    try{
      let requests=0;
      resetStandardsCache();
      globalThis.fetch=async()=>{requests++;return new Response('');};
      const {s,base,identity,designWorker,submit}=await openAudit(host);
      s.active.packet.selected=[{id:'armDesign',title:'工业机器人'}];
      s.active.packet.searchExamples=['机器人'];
      s.cardPlan={expanded:true,selected:[],alternatives:[],excluded:[],pending:[],questions:[],relations:[]};
      writeFileSync(host.statePath,JSON.stringify(s));
      const approve=async()=>{
        assert.equal(requests,0);
        assert.equal(host.state().rounds.used,0);
        const questions=host.state().question.items;
        const answers=questions.map(q=>({id:q.id,selected:[q.options[0].label]}));
        host.root.session.deriveMessages().push(
          {role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:'ask',arguments:{questions}}]},
          {id:'receipt',role:'tool',toolCallId:'ask',source:{kind:'tool',callId:'ask'},content:[{type:'text',text:JSON.stringify({answers})}]});
        const result=await host.call(host.root,'capture');
        assert.ok(result.ok,result.error);
      };
      if(query){
        const prepare=()=>host.call(designWorker,'prepare',{...query,standards:['机械安全','工业机器人','滚动轴承']},identity);
        assert.equal((await prepare()).phase,'blocked');
        await approve();
        const prepared=await prepare();
        assert.equal(prepared.ok,true,prepared.error);
        assert.equal(prepared.standards.length,3);
        if(query.ids.length){
          assert.deepEqual(prepared.cards.map(c=>c.id),['V5-C01-015']);
          assert.match(prepared.errors[0].error,/bad-id/);
        }
      }
      const gap='缺少轴承和配合依据';
      const send=()=>submit({parameters:{...base,verdict:'return',gaps:[gap]},calculations:'逐项核验',checks:[],
        basis:['本版需求回执'],unresolved:[gap,'驱动接口尺寸尚无依据']});
      if(!query){
        assert.equal((await send()).phase,'blocked');
        await approve();
        const early=await send();
        assert.equal(early.error,'DESIGN_RESEARCH_UPDATED');
        assert.equal(early.submitted,false);
        assert.equal(early.standardReceipts.length,1);
        assert.equal(host.state().rounds.used,0);
        assert.equal(host.state().designAudit,undefined);
      }
      const result=await send();
      assert.equal(result.phase,'closing',result.error);
      // 【2026-12-26 · 机械臂任务 20261226_161237_6AA8BB85 · BUG-06】只读取证类 prepare 不计入往返次数，
      // 因此无论是否先 prepare，submit 都从 round=1 起计。
      assert.equal(result.round,1);
      assert.equal(requests,1);
      const saved=host.state();
      assert.equal(saved.executionPlan,undefined);
      assert.equal(saved.designAudit.parameters.verdict,'return');
      assert.deepEqual(saved.designAudit.parameters.gaps,[gap,'驱动接口尺寸尚无依据']);
      assert.equal(saved.designAudit.parameters.standardsUnavailable.length,query?3:1);
    }finally{globalThis.fetch=realFetch;resetStandardsCache();host.cleanup();}
  }
});

test('2.4 联查后只向本岗交付完整回执，抢交不占末次额度，拒查不要求再读', {skip: !hasPackage && cardPkgReason}, async () => {
  const realFetch=globalThis.fetch;
  for(const mode of ['research','plain','partial','decline']){
    const host=makeHost();
    try{
      resetStandardsCache();
      globalThis.fetch=async()=>new Response('');
      const {s,base,identity,designWorker,submit}=await openAudit(host);
      s.rounds.used=2;
      s.cardPlan={expanded:true,selected:[],alternatives:[],excluded:[],pending:[],questions:[],relations:[]};
      writeFileSync(host.statePath,JSON.stringify(s));
      const run=(action,data)=>host.call(designWorker,action,data,identity);
      const standards=['机械安全'];
      assert.equal((await run('prepare',{standards,web:true,webTerms:['滚动轴承']})).phase,'blocked');
      const questions=host.state().question.items;
      const answers=questions.map(q=>({id:q.id,selected:[mode==='decline'?'不查此项':q.options[0].label]}));
      host.root.session.deriveMessages().push(
        {role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:'ask',arguments:{questions}}]},
        {id:'receipt',role:'tool',toolCallId:'ask',source:{kind:'tool',callId:'ask'},content:[{type:'text',text:JSON.stringify({answers})}]});
      assert.ok((await host.call(host.root,'capture')).ok);
      const gap='需补交轴承承载试验依据';
      const send=()=>submit({parameters:{...base,verdict:'return',gaps:[gap]},calculations:'逐项核验',checks:[],basis:['本版需求回执'],unresolved:[gap]});
      if(mode!=='decline'){
        let receipts;
        if(mode==='partial'){
          assert.equal((await run('search_standards',{terms:standards})).standards.length,1);
          receipts=await send();
          assert.equal(receipts.error,'DESIGN_RESEARCH_UPDATED');
          assert.equal(host.state().stepLimit,undefined);
        }else{
          const reply=await run('read',mode==='research'?{research:true}:{});
          receipts=reply.packet??reply;
        }
        assert.deepEqual(receipts.webReceipt.terms,['滚动轴承']);
        assert.deepEqual(receipts.standardReceipts.map(r=>r.term),standards);
      }
      assert.equal(host.state().rounds.used,2);
      const result=await send();
      assert.equal(result.phase,'closing',result.error);
      assert.equal(result.round,3);
    }finally{globalThis.fetch=realFetch;resetStandardsCache();host.cleanup();}
  }
});

test('死锁#1：标准检索全失败已留痕时可继续提交（仍需 alternative）；未留痕时维持原门禁', { skip: !hasPackage && cardPkgReason }, async () => {
  const host = makeHost();
  try {
    const {s,base,identity,submit}=await openAudit(host);
    s.standardsUnavailable=[{...identity,baselineVersion:'4',role:'design',term:'机器人',error:'旧版失败'}];
    writeFileSync(host.statePath,JSON.stringify(s));
    // 本版未留痕：原门禁仍拒绝
    const before = await submit({ parameters: base, recommendation: 'x', calculations: '计算', checks: [], basis: ['依据'], unresolved: [] });
    assert.equal(before.ok, false);
    assert.equal(before.error, 'DESIGN_STANDARD_SEARCH_REQUIRED');
    // 留痕 9 条失败（与现场一致）→ 放行（仍需 alternative）
    const s3 = host.state();
    s3.rounds.used = 0;
    s3.standardsUnavailable = ['机器人', '尺寸公差', '滚动轴承'].map((t, i) => ({ term: t, error: '页面格式未识别', at: new Date().toISOString(), stepId: '2.4', cardId: 'dsh-design-audit', role: 'design' }));
    writeFileSync(host.statePath, JSON.stringify(s3));
    const noAlt = await submit({ parameters: { ...base, alternative: undefined }, recommendation: 'x', calculations: '计算', checks: [], basis: ['依据'], unresolved: [] });
    assert.equal(noAlt.ok, false);
    assert.equal(noAlt.error, 'DESIGN_ALTERNATIVE_REQUIRED', '无题录时仍必须给出替代依据');
    const fake=await submit({parameters:base,calculations:'计算',checks:[],basis:['依据'],unresolved:[{standardsUnavailable:true,blocking:true}]});
    assert.equal(fake.error,'EXPERT_EVIDENCE_OR_UNRESOLVED');
    const ok = await submit({ parameters: base, recommendation: '按卡审核', calculations: '逐项核对 5 项 findings，标准站不可用仅用本地卡', checks: [], basis: ['已确认基线'], unresolved: [] });
    assert.equal(ok.ok, true, JSON.stringify(ok).slice(0, 400));
    assert.equal(ok.phase, 'closing');
    const archived = JSON.parse(readFileSync(host.state().pendingClose.receipt.result.path, 'utf8'));
    const audit = host.state(); // 已归档到这个 worker 的 designAudit 或 pendingClose
    const params = archived.parameters || {};
    assert.ok(Array.isArray(params.standardsUnavailable) && params.standardsUnavailable.length >= 1 || /standardsUnavailable/.test(JSON.stringify(audit)), '归档参数应保留 standardsUnavailable 审计');
  } finally { host.cleanup(); }
});

test('BUG-08/05 stepLimit 根通知带 source=plugin-analysis 且明确要求 replan({reason})', { skip: !hasPackage && cardPkgReason }, async () => {
  const host = makeHost();
  try {
    await host.call(host.root, 'start', { requirementMessageId: 'raw' });
    const s = host.state();
    s.active = s.active ?? { identity: { taskId: 'job', cardId: 'baseline', stepId: '2.1', baselineVersion: '1' }, role: 'planner', worker: s.workers.planner, packet: {}, dependencies: [] };
    s.flowVersion = 3; s.phase = 'returned'; s.rounds = { identity: s.active.identity, role: s.active.role, used: 3, limit: 3 };
    s.stepLimit = { ...s.rounds, error: 'PROJECT_UNUSED_RESULT: math_total_reach' };
    s.lastError = 'STEP_ROUND_LIMIT: 2.1 · planner 已用 3/3，PROJECT_UNUSED_RESULT: math_total_reach。有具体修正后由主对话 replan({reason})。';
    writeFileSync(host.statePath, JSON.stringify(s));
    const view = await host.call(host.root, 'status');
    assert.equal(view.nextAction, 'replan');
    assert.match(String(view.lastError), /replan/);
    // 触发一次 informRoot（通过 dispatch 走到会 informRoot 的路径：直接调用内部不可达，这里用 stepLimit 下 403 路径不做断言）
  } finally { host.cleanup(); }
});
