/**
 * bug-20261230-support-loop.test.mjs — BUG-005 回归测试
 *
 * 现场（task 20261230_111556_F64700AA，session-ef13b9e8-4b0a-436d-bdb7-ce13a6b78b0a）：
 *   V5-C01-008 在 bv5/6/9 连续因 assessment support 退回（Math 提交被自动判 unverified），
 *   每次 repairBranches 都 invalidate 22 题 → baselineVersion+1 → 重排；Design pass 又把
 *   auditReturns 清零，于是同一题可以无限自动重排（v6→v10，completed 停在 21/43）。
 *   主对话因 phase=solving、nextAction=wait 没有合法 replan 入口。
 *
 * 修复：同一题 assessment support 自动退回达 supportReturnLimit 次后不再自动重排，停在
 *   returned（lastError 以 SUPPORT_RETURN_LIMIT 开头），主对话 replan({reason}) 复位计数并继续。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';

function makeHost() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20261230-support-'));
  const taskId = 'job', rootId = 'root';
  const workflowFile = join(dir, 'workflow.json');
  const stateDir = join(dir, 'seven_stage'); mkdirSync(stateDir, { recursive: true });
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const agents = new Map(), hooks = new Map(), steered = [];
  function makeAgent(id, parent) {
    const a = { session: { id, header: { id, parentSession: parent, origin: id === rootId ? undefined : 'subagent', isSeeded: false }, snapshotEvents: () => [], deriveMessages: () => [] },
      status: 'running', followup: m => steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }), steer: m => steered.push({ id, text: typeof m === 'string' ? m : JSON.stringify(m) }) };
    agents.set(id, a); return a;
  }
  const root = makeAgent(rootId, null);
  const memory = createStepMemory({ sessions: { get: id => agents.get(id)?.session }, sessionPersistence: { locate: h => ({ path: join(dir, h.id + '.jsonl') }) } });
  let tool;
  install({ dispatchBackoffMs: 0, agents, engineeringStepMemory: memory, subagents: {
    interrupt() {},
    async startActivation(spec) {
      const c = makeAgent(spec.childId, spec.parent.session.id);
      c.session.header.origin = 'subagent'; c.session.header.isSeeded = false;
      hooks.get('agent/created')?.({ agent: c });
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt(req) { const live = agents.get(req.childSessionId); if (live) live.status = 'running'; return { ok: true }; },
    listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { statePath, state, agents, hooks, steered, root, call, cleanup, makeAgent };
}

const CARD = { id: 'armDesign', role: 'design', problem: '设计机械臂', method: '按卡', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] };
const receiptOf = { result: { path: 'x', sha256: 'a'.repeat(64) }, calculations: { path: 'y', sha256: 'b'.repeat(64) } };
const assessmentIssue = (target) => ({ target, checkId: 'chk_x', status: 'unverified', fields: ['x'], fingerprint: 'f'.repeat(64), reason: target + ' / chk_x x 缺证或对象、工况、基准、方向与签发判据不符。' });

function seed(host, overrides = {}) {
  const plannerId = 'planner-1';
  const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
  const s = {
    schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, taskId: 'job', root: 'root',
    baselineVersion: '9', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true,
    phase: 'solving', cards: [CARD], workers: { planner: plannerId }, results: { armDesign: { identity: { taskId: 'job', cardId: 'armDesign', stepId: '3.1', baselineVersion: '9' }, parameters: { decision: { value: '已定', unit: 'text' } }, receipt: receiptOf } }, history: [],
    chosenCards: [{ id: 'armDesign', title: 't', layer: '按需设计' }],
    baseline: { requirement: { id: 'raw', text: '帮我建造一个机械臂。' }, depth: 'full', inputs: {}, frozen: { functions: ['演示'], operatingConditions: ['常温'], boundaries: ['仅演示'], acceptance: ['可复现'], depth: 'full' } },
    startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
    route: { worker: plannerId, role: 'planner', parameters: { problems: [CARD], selected: [{ id: 'armDesign', title: 't', layer: '按需设计' }], reviewScope: { mode: 'full', targets: [], changed: [], affected: [] } }, receipt: { result: { sha256: 'r'.repeat(64) } } },
    designAudit: { role: 'design', worker: 'design-1', identity: { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: '9' },
      parameters: { verdict: 'pass', route: 'r'.repeat(64), selected: ['armDesign'], findings: { 相关性: 'armDesign 对应需求', 完整性: 'armDesign 完整', 必要性: 'armDesign 必要', 专业性: 'armDesign 专业', 组合合理性: 'armDesign 合理' } }, receipt: receiptOf },
    executionPlan: { stepId: '2.5', baselineVersion: '9', planner: plannerId, route: 'r'.repeat(64), audit: 'd'.repeat(64), order: ['armDesign'] },
    cardPlan: { expanded: false, selected: [{ id: 'armDesign', title: 't', layer: '按需设计' }], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [], requiredChecks: [], specialtyChecks: [] },
    deferredSupport: [{ target: 'armDesign', reason: 'armDesign / chk_x 缺证', assessment: [assessmentIssue('armDesign')] }],
    referrals: [], supportReturnCounts: { armDesign: 3 },
    ...overrides,
  };
  writeFileSync(host.statePath, JSON.stringify(s));
  host.hooks.get('agent/created')?.({ agent: planner });
  return s;
}

test('BUG-005：同一题 assessment support 自动退回达上限后停为 returned，不再无限重排；主对话 replan 复位后继续', async () => {
  const host = makeHost();
  try {
    seed(host);
    const st = await host.call(host.root, 'dispatch');
    let after = host.state();
    assert.equal(after.phase, 'returned', '达上限后必须停为 returned: ' + JSON.stringify(st).slice(0, 300));
    assert.match(String(after.lastError), /^SUPPORT_RETURN_LIMIT/, '必须报 SUPPORT_RETURN_LIMIT: ' + after.lastError);
    assert.equal(after.supportLoop?.targets?.[0], 'armDesign');
    assert.equal(st.nextAction, 'replan', '主对话必须拿到合法 replan 入口');
    assert.equal(after.baselineVersion, '9', '停为 returned 时不得继续自动升版');
    assert.ok(after.deferredSupport === undefined && after.parallel?.support === undefined, '停止时清掉待处理 support 队列');
    // 主对话 replan({reason})：复位计数并重新派工 2.1
    const rp = await host.call(host.root, 'replan', { reason: '核对 chk_x 的签发判据：提供方为非专家卡，无法携带比较上下文' });
    assert.equal(rp.ok, true, JSON.stringify(rp).slice(0, 300));
    assert.equal(rp.replanned, true);
    after = host.state();
    assert.equal(after.phase, 'solving', JSON.stringify({phase:after.phase,lastError:after.lastError,lastDispatchFailure:after.lastDispatchFailure,lastDispatch:after.lastDispatch}).slice(0,900));
    assert.equal(after.supportLoop, undefined, 'replan 后清掉停机标记');
    assert.equal(after.supportReturnCounts, undefined, 'replan 后复位 support 退回计数');
    assert.equal(after.active?.identity?.cardId, 'route', '应重新派工 2.1 总控');
    assert.notEqual(after.baselineVersion, '9', 'replan 后基线版本递增');
    assert.match(String(after.active?.packet?.request?.reason || after.routeRequest?.reason || ''), /核对 chk_x/);
    // replan 之后（新版本）再次出现 assessment support 退回：应重新开始计数、自动重排，不得立即停机
    const again = host.state();
    again.referrals = [{ identity: { baselineVersion: '9' }, parameters: { target: 'armDesign' } },
      { identity: { baselineVersion: '9' }, parameters: { target: 'armDesign' } },
      { identity: { baselineVersion: '9' }, parameters: { target: 'armDesign' } }];
    again.phase = 'solving';
    delete again.active;
    again.designAudit = { role: 'design', worker: 'design-1', identity: { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: again.baselineVersion },
      parameters: { verdict: 'pass', route: 'r'.repeat(64), selected: ['armDesign'], findings: { 相关性: 'armDesign 对应需求', 完整性: 'armDesign 完整', 必要性: 'armDesign 必要', 专业性: 'armDesign 专业', 组合合理性: 'armDesign 合理' } }, receipt: receiptOf };
    again.deferredSupport = [{ target: 'armDesign', reason: 'armDesign / chk_x 缺证', assessment: [assessmentIssue('armDesign')] }];
    writeFileSync(host.statePath, JSON.stringify(again));
    await host.call(host.root, 'dispatch');
    const resumed = host.state();
    assert.notEqual(resumed.phase, 'returned', 'replan 复位后旧版本 referrals 不得再计入，应继续自动重排: ' + String(resumed.lastError || ''));
    assert.equal(resumed.supportLoop, undefined);
  } finally { host.cleanup(); }
});

test('同版本同题的支援先归档后计数，只算一次，不重复算手动重排前的旧档',async()=>{
  const host=makeHost();
  try{
    const s=seed(host,{supportReturnCounts:undefined,supportReturnBaseline:{armDesign:'7'}});
    s.referrals=['6','7','8','8','9'].map(baselineVersion=>({
      identity:{baselineVersion},parameters:s.deferredSupport[0]}));
    writeFileSync(host.statePath,JSON.stringify(s));
    await host.call(host.root,'dispatch');
    const after=host.state();
    assert.equal(after.supportReturnCounts.armDesign,2);
    assert.equal(after.active.identity.cardId,'route');
  }finally{host.cleanup();}
});

test('BUG-005：未达上限时仍自动重排，不误停', async () => {
  const host = makeHost();
  try {
    seed(host, { supportReturnCounts: { armDesign: 1 } });
    await host.call(host.root, 'dispatch');
    const after = host.state();
    assert.notEqual(after.phase, 'returned', '未达上限应继续自动重排: ' + String(after.lastError || ''));
    assert.equal(after.supportLoop, undefined);
    assert.equal(after.active?.identity?.cardId, 'route');
  } finally { host.cleanup(); }
});

test('普通题缺少工况时自动回退与旧版停机后的 replan 都撤回真实来源，保留无关档案',async()=>{
  for(const mode of ['auto','limited','legacy']){
    const host=makeHost();
    try{
      const provider={...CARD,id:'inlet',outputs:[{key:'head',unit:'m'}]};
      const pump={...CARD,id:'pump',dependencies:[{cardId:'inlet',field:'head',unit:'m'}],checks:[
        {id:'chk_x',criterion:'最小扬程',comparison:{actual:'inlet.head',operator:'>=',limit:5,part:'rotor',condition:'低速'}}]};
      const issue={...assessmentIssue('pump'),fields:['inlet.head']};
      const request={target:'pump',reason:issue.reason,assessment:[issue]};
      const s=seed(host,{cards:[provider,pump,CARD],deferredSupport:[request],supportReturnCounts:{pump:mode==='auto'?0:3}});
      s.route.parameters.problems=s.cards;
      s.results.inlet={...s.results.armDesign,identity:{...s.results.armDesign.identity,cardId:'inlet'},parameters:{head:{value:7,unit:'m'}}};
      s.referrals=[{identity:{baselineVersion:'9'},parameters:request}];
      writeFileSync(host.statePath,JSON.stringify(s));
      await host.call(host.root,'dispatch');
      if(mode!=='auto'){
        const returned=host.state();
        assert.equal(returned.phase,'returned');
        if(mode==='legacy'){
          delete returned.supportLoop.requests;
          writeFileSync(host.statePath,JSON.stringify(returned));
        }
        assert.equal((await host.call(host.root,'replan',{reason:'核对来源工况，另一个无关结果 armDesign 不应撤销'})).ok,true);
      }
      const after=host.state();
      assert.deepEqual(after.routeRequest.targets,['pump','inlet']);
      assert.equal(after.active.packet.request.contextGaps[0].field,'inlet.head');
      assert.equal(after.results.inlet,undefined);
      assert.deepEqual(after.results.armDesign,s.results.armDesign);
      assert.equal(after.designAudit,undefined);
      assert.equal(after.active.identity.cardId,'route');
    }finally{host.cleanup()}
  }
});
