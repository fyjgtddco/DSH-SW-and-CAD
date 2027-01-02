/**
 * bug-20270101-fire-dog-evidence-loop.test.mjs
 *
 * 回归的是通用规则，不是某一次任务或某个字段：
 *   BUG-001  子代理（总控/Design）误调主对话只读动作时，只读拒绝先于轮次与计次，且按岗位给出替代动作。
 *   BUG-002  2.4 Design 审核的证据字段纯格式错误要返还次数，允许带 draftId 只补证据字段并保留原审核参数；内容性错误仍计次。
 *   BUG-003  联网检索的公开词提交超过一批时，回执给出可识别的公开词与分批建议，绝不回显私有输入。
 *   BUG-004  一个出处对象写多个题号.字段时按多字段规范化，未知字段仍先拒绝且不污染状态。
 *   BUG-005  验收证据连续多轮不退让地缺证时，到上限停止自动补交来源重排；保留审核原文，等真人给原始资料或批准调整范围。
 *
 * 所有状态、任务与记录都落在每个用例自己的临时目录里，使用合成文本；不触碰真实任务或用户数据。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { install } from '../lib/index.js';
import { createStepMemory } from '../../dsh-engineering-context-isolation/lib/step-memory.js';
import { resolveCardPackageDir } from '../lib/card-library/card-package.js';

const hasPackage = !!resolveCardPackageDir();
const noPackageReason = '运行副本未下载专家卡包；请在桌面安装副本或已带卡包的副本运行。';
const ACCEPTANCE = '【验收缺证】pumpShaft.sealPressure：缺少原厂密封承压曲线与实测报告。';
const FINDINGS = { 相关性: 'armDesign 决定构型与接口', 完整性: 'armDesign 覆盖主要设计输出', 必要性: 'armDesign 支撑验收闭合', 专业性: 'armDesign 按机械方法复核', 组合合理性: 'armDesign 与后续计算衔接' };
const ROUTE = 'r'.repeat(64);

function makeHost() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bug-20270101-'));
  const taskId = 'job', rootId = 'root';
  const stateDir = join(dir, 'seven_stage'); mkdirSync(stateDir, { recursive: true });
  const workflowFile = join(dir, 'workflow.json');
  writeFileSync(workflowFile, JSON.stringify({ task_id: taskId, seven_stage_root_session_id: rootId, analysis_engine: 'seven_v03', param_depth: 'full' }));
  const statePath = join(stateDir, taskId + '.expert.json');
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const save = s => writeFileSync(statePath, JSON.stringify(s));
  const agents = new Map(), hooks = new Map(), steered = [], prompts = [];
  const rootMessages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我设计一台合成供液装置的机械方案。' }] }];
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
      c.session.header.origin = 'subagent'; c.session.header.isSeeded = false;
      hooks.get('agent/created')?.({ agent: c });
      return { childId: spec.childId, result: Promise.resolve() };
    },
    async prompt(req) { prompts.push(req); const live = agents.get(req.childSessionId); if (live) live.status = 'running'; steered.push({ id: req.childSessionId, text: req.content.map(c => c.text).join('') }); return { ok: true }; },
    listDescendants: async () => [], lastTurnEnd: () => null,
  }, tools: { register: t => { tool = t; } }, on: (k, f) => hooks.set(k, f) }, { stateDir, workflowFile }, x => x);
  const call = async (a, action, data = {}, identity = {}) => JSON.parse((await tool.execute({ taskId, action, ...identity, dataJson: JSON.stringify(data) }, { agent: a })).text);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { dir, stateDir, statePath, state, save, agents, hooks, steered, prompts, root, call, cleanup, makeAgent, memory, tool };
}

// 2.4 Design 已归档退回（pendingClose 已结算）的最小任务；只用于让 dispatch 进入证据门禁。
function seedDesignReturn(host, { gaps = [ACCEPTANCE], auditReturns = 2, auditReplans, history, auditExtras = {} } = {}) {
  const identity = { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: '9' };
  const planner = host.makeAgent('planner-1', 'root'); planner.session.header.origin = 'subagent';
  const design = host.makeAgent('design-1', 'planner-1'); design.session.header.origin = 'subagent';
  const card = { id: 'armDesign', role: 'design', problem: '设计合成供液装置', method: '按卡', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] };
  const parameters = { verdict: 'return', findings: { ...FINDINGS }, gaps: [...gaps], missingSpecialty: false, standards: [], selected: ['armDesign'], route: ROUTE };
  const s = {
    schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, taskId: 'job', root: 'root',
    baselineVersion: '9', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, phase: 'solving',
    cards: [card], workers: { planner: 'planner-1', design: 'design-1' }, results: {}, history: [],
    chosenCards: [{ id: 'armDesign', title: 't', layer: '按需设计' }],
    baseline: { requirement: { id: 'raw', text: '帮我设计一台合成供液装置的机械方案。' }, depth: 'full', inputs: {}, frozen: { functions: ['演示'], operatingConditions: ['常温'], boundaries: ['仅演示'], acceptance: ['可复现'], depth: 'full' } },
    startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: 'planner-1', result: 'r' },
    route: { worker: 'planner-1', role: 'planner', parameters: { problems: [card], selected: [{ id: 'armDesign', title: 't', layer: '按需设计' }], reviewScope: { mode: 'full', targets: [], changed: [], affected: [] } }, receipt: { result: { sha256: ROUTE } } },
    designAudit: { identity, parameters, checks: [], basis: ['已确认基线'], unresolved: [], role: 'design', worker: 'design-1', receipt: { result: { path: 'x', sha256: 'a'.repeat(64) }, calculations: { path: 'y', sha256: 'b'.repeat(64) } } },
    auditReturns, ...(auditReplans !== undefined ? { auditReplans } : {}),
    lastAuditReturn: { at: 100, version: '9', audit: '2.4', parameters },
    cardPlan: { expanded: false, selected: [{ id: 'armDesign', title: 't', layer: '按需设计' }], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [], requiredChecks: [], specialtyChecks: [] },
    ...(history ? { auditReturnHistory: history } : {}),
    ...auditExtras,
  };
  host.save(s);
  host.hooks.get('agent/created')?.({ agent: planner });
  host.hooks.get('agent/created')?.({ agent: design });
  return { s, identity, parameters };
}

// 真实 2.4 审核 active：用插件自己的 start 建状态（需要卡包），然后把任务放到设计审核岗、用步骤记忆激活 worker。
async function openAudit(host) {
  const started = await host.call(host.root, 'start', { requirementMessageId: 'raw' });
  assert.ok(started.ok !== false, 'start 失败: ' + JSON.stringify(started).slice(0, 260));
  const s = host.state();
  const identity = { taskId: 'job', cardId: 'dsh-design-audit', stepId: '2.4', baselineVersion: s.baselineVersion };
  const plannerId = 'planner-1', workerId = 'design-worker-1';
  const planner = host.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
  const design = host.makeAgent(workerId, plannerId); design.session.header.origin = 'subagent';
  const card = { id: 'armDesign', role: 'design', problem: '设计合成供液装置', method: '按卡', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c1', criterion: 'ok' }] };
  s.workers = { planner: plannerId, design: workerId };
  s.startupApproval = { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' };
  s.cards = [card];
  s.chosenCards = [{ id: 'armDesign', title: 't', layer: '按需设计' }];
  s.route = { worker: plannerId, role: 'planner', parameters: { problems: s.cards }, receipt: { result: { sha256: ROUTE } } };
  s.active = { identity, role: 'design', worker: workerId, packet: { mustSearch: false, problems: s.cards, selected: [], excluded: [], specialties: [] }, dependencies: [] };
  s.rounds = { identity, role: 'design', used: 0, limit: 3 };
  s.flowVersion = 3; s.phase = 'solving'; s.baseline.depth = 'full';
  delete s.question; delete s.inputFields;
  host.save(s);
  host.memory.enroll(design, {});
  host.memory.activate(design, { ...identity, isolated: false, tools: ['engineering_analysis_step'], base: '合成测试 base', packet: JSON.stringify({ mustSearch: false }), dependencies: [] });
  host.hooks.get('agent/created')?.({ agent: design });
  return { identity, design, planner, state: host.state() };
}

const returnData = { parameters: { verdict: 'return', findings: { ...FINDINGS }, gaps: [ACCEPTANCE], missingSpecialty: false, standards: [], selected: ['armDesign'], route: ROUTE }, calculations: '按原路线复核合成供液装置的密封承压设计。', basis: ['已确认基线'], checks: [], unresolved: [] };

// ───────────────────────── BUG-001 ─────────────────────────
test('BUG-001 子代理误调 status/messages 只读拒绝：不计次不落盘，按岗位给 read/prepare/submit 替代', async () => {
  const h = makeHost();
  try {
    // 2.1 总控（route）与 2.4 Design 各一份活动步骤。
    const routeState = () => {
      const plannerId = 'planner-1';
      const planner = h.makeAgent(plannerId, 'root'); planner.session.header.origin = 'subagent';
      const identity = { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' };
      const s = {
        schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, taskId: 'job', root: 'root', flowVersion: 3,
        phase: 'solving', cards: [], workers: { planner: plannerId }, results: {}, history: [],
        baseline: { requirement: { id: 'raw', text: '帮我设计一台合成供液装置的机械方案。' }, depth: 'full', inputs: {} },
        rounds: { identity, role: 'planner', used: 0, limit: 3 },
        startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: plannerId, result: 'r' },
        active: { identity, role: 'planner', worker: plannerId, packet: { cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] } }, dependencies: [], cardReads: {} },
        cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] },
      };
      h.save(s); h.hooks.get('agent/created')?.({ agent: planner });
      return { planner, identity, raw: JSON.stringify(s) };
    };
    const { planner, identity: rid, raw: beforeRoute } = routeState();
    for (const action of ['status', 'messages']) {
      const r = await h.call(planner, action, {}, rid);
      assert.equal(r.ok, false); assert.equal(r.error, 'EXPERT_STEP_ACTION_DENIED');
      assert.equal(r.readOnly, true); assert.equal(r.charged, false); assert.equal(r.round, undefined);
      assert.ok(Array.isArray(r.allowedInstead) && r.allowedInstead.some(t => t.includes('read({})')) && r.allowedInstead.some(t => t.includes('prepare(')), JSON.stringify(r.allowedInstead));
      assert.match(r.hint, /不计次|不消耗提交次数/); assert.match(r.hint, /总控|2\.1/);
      assert.equal(JSON.stringify(h.state()), beforeRoute, '只读拒绝不得改动状态/计次/错误');
    }
    // 主对话的 status 照常可用，且能报告步骤仍在原状态。
    const st = await h.call(h.root, 'status');
    assert.equal(st.ok !== false, true); assert.equal(st.rounds.used, 0);
    // 写动作不走只读拒绝通道：总控误调 replan 仍受原轮次/权限规则限制，不返回 readOnly:true 诱导重试。
    const w = await h.call(planner, 'replan', { reason: '这是一条用于验证写动作仍受限的合成理由。' }, rid);
    assert.equal(w.ok, false); assert.notEqual(w.readOnly, true);

    // Design 岗：删掉 route 状态，重新起一份真实 2.4 active。
    rmSync(h.statePath, { force: true });
    const { identity: did, design } = await openAudit(h);
    const beforeDesign = JSON.stringify(h.state());
    const st2 = await h.call(design, 'status', {}, did);
    assert.equal(st2.error, 'EXPERT_STEP_ACTION_DENIED'); assert.equal(st2.readOnly, true); assert.equal(st2.charged, false);
    assert.ok(st2.allowedInstead.some(t => t.includes('read({research:true})')) && st2.allowedInstead.some(t => t.includes('read({signedResults')));
    assert.match(st2.hint, /Design|2\.4/); assert.match(st2.hint, /不计次|不消耗提交次数/);
    assert.equal(JSON.stringify(h.state()), beforeDesign, 'Design 被拒后 active/rounds/lastError 均不应改变');
  } finally { h.cleanup(); }
});

test('BUG-001 三轮用尽时子代理 status 仍守最终提交限制（原 STEP_ROUND_LIMIT 语义保留）', async () => {
  const h = makeHost();
  try {
    const planner = h.makeAgent('planner-1', 'root'); planner.session.header.origin = 'subagent';
    const identity = { taskId: 'job', cardId: 'route', stepId: '2.1', baselineVersion: '1' };
    const s = { schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, taskId: 'job', root: 'root', flowVersion: 3, phase: 'solving', cards: [], workers: { planner: 'planner-1' }, results: {}, history: [], baseline: { requirement: { id: 'raw', text: '合成需求。' }, depth: 'full', inputs: {} }, rounds: { identity, role: 'planner', used: 3, limit: 3 }, startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: 'planner-1', result: 'r' }, active: { identity, role: 'planner', worker: 'planner-1', packet: { cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] } }, dependencies: [], cardReads: {} }, cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [] } };
    h.save(s); h.hooks.get('agent/created')?.({ agent: planner });
    const r = await h.call(planner, 'status', {}, identity);
    assert.equal(r.error, 'STEP_ROUND_LIMIT');
  } finally { h.cleanup(); }
});

// ───────────────────────── BUG-002 ─────────────────────────
test('BUG-002 2.4 calculations:null 首提返还并保留原审核参数；draft 补交合并后归档，原件不丢失', { skip: !hasPackage && noPackageReason }, async () => {
  const h = makeHost();
  try {
    const { identity, design } = await openAudit(h);
    const first = await h.call(design, 'submit', { ...returnData, calculations: null }, identity);
    assert.equal(first.ok, false); assert.equal(first.error, 'EXPERT_EVIDENCE_OR_UNRESOLVED');
    assert.deepEqual(first.fields, ['calculations']);
    assert.equal(first.quotaRefunded, true); assert.equal(first.refundedFormat, 1);
    assert.ok(first.draftId); assert.deepEqual(first.repairFields, { draftId: first.draftId, calculations: null });
    assert.match(first.retry, /原参数已保留/); assert.match(first.retry, /去掉 draftId/);
    let s = h.state();
    assert.equal(s.rounds.used, 0, '纯格式首提不应消耗内容次数');
    assert.equal(s.formatRefunded, 1); assert.equal(s.formatRetries.EXPERT_EVIDENCE_OR_UNRESOLVED, 1);
    assert.equal(s.active.submissionDraftRef, true); assert.equal(s.active.submissionDraft, undefined, '大草稿侧载，不进主状态');
    const payload = JSON.parse(readFileSync(join(h.stateDir, 'job.expert.payload.json'), 'utf8'));
    assert.equal(payload.submissionDraft.id, first.draftId);
    assert.equal(payload.submissionDraft.worker, 'design-worker-1');
    assert.deepEqual(payload.submissionDraft.data.parameters, returnData.parameters);
    assert.equal(payload.submissionDraft.data.parameters.gaps[0], ACCEPTANCE, '原退回结论/缺口保留');
    assert.equal(payload.submissionDraft.data.parameters.route, ROUTE);

    // 旧票/同批未被替换的当前票：错 draftId、改参数、空修补都被拒绝，不消耗有效草稿。
    const stale = await h.call(design, 'submit', { draftId: 'not-the-latest', calculations: '补齐真实证据文本。' }, identity);
    assert.equal(stale.error, 'STEP_DRAFT_STALE');
    assert.equal(h.state().active.submissionDraftRef, true);
    assert.equal(h.state().active.submissionDraft, undefined);
    const tampered = await h.call(design, 'submit', { draftId: first.draftId, parameters: { ...returnData.parameters, verdict: 'pass', gaps: [] } }, identity);
    assert.equal(tampered.error, 'STEP_DRAFT_FIELDS');
    assert.equal(h.state().active.submissionDraftRef, true, '格式失败后当前有效草稿仍保留供正确补交');
    const afterStale = h.state();
    assert.equal(afterStale.rounds.used, 1, '错票按既有提交规则计一次；格式类改参被拒不再额外扣次');
    // 原样带回 parameters 视为回显而不是改结论；顺带补一项合法证据但 calculations 仍缺，合并后全量复验仍拒绝、仍走格式额度。
    const echo = await h.call(design, 'submit', { draftId: first.draftId, parameters: { ...returnData.parameters }, basis: ['原始记录 R12 第3页，合成复核依据'] }, identity);
    assert.equal(echo.error, 'EXPERT_EVIDENCE_OR_UNRESOLVED', '没有补 calculations 仍被拒');
    assert.equal(echo.quotaRefunded, true); assert.equal(echo.fields.includes('calculations'), true);
    assert.equal(h.state().rounds.used, 1, '再次纯格式遗漏仍只使用格式额度，不再消耗内容次数');
    assert.equal(h.state().active.submissionDraftRef, true);
    assert.equal(h.state().results.armDesign, undefined); assert.equal((h.state().history??[]).length, 0);

    const fixed = await h.call(design, 'submit', { draftId: echo.draftId, calculations: '依据原始记录 R12 第3页：密封腔承压余量复核完成，合成值 1.6 MPa。' }, identity);
    assert.equal(fixed.ok, true, JSON.stringify(fixed).slice(0, 300)); assert.equal(fixed.phase, 'closing'); assert.equal(fixed.round, 2); assert.equal(fixed.remaining, 1);
    s = h.state();
    assert.ok(s.pendingClose, '成功提交进入 closing 待归档'); assert.equal(s.rounds, undefined, '归档后本次轮次回收'); assert.equal(s.history[0].rounds, 2);
    assert.equal(s.history.length, 1); assert.equal(s.history[0].rounds, 2, '错票 1 次 + 补交成功 1 次；三次纯格式错误均已返还');
    const archived = JSON.parse(readFileSync(s.history[0].receipt.result.path, 'utf8'));
    assert.deepEqual(archived.parameters, returnData.parameters, '补交只改证据字段，审核结论/缺口/路线与原始提交一致');
    assert.equal(archived.parameters.verdict, 'return'); assert.equal(archived.parameters.gaps.length, 1);
    assert.match(archived.parameters.findings['相关性'], /armDesign/);
    assert.equal(JSON.parse(readFileSync(s.history[0].receipt.calculations.path, 'utf8')).calculations, '依据原始记录 R12 第3页：密封腔承压余量复核完成，合成值 1.6 MPa。');
    assert.deepEqual(archived.basis, ['原始记录 R12 第3页，合成复核依据'], '补交的 basis 合并进最终回执'); assert.equal(archived.parameters.missingSpecialty, false);
    assert.equal(s.evidenceRounds, 1, '真实归档的退回计一轮');
  } finally { h.cleanup(); }
});

test('BUG-002 阻断未决/内容错误不返还、不给 draft；状态重载后最新草稿可继续合并；格式额度耗尽仍计次', { skip: !hasPackage && noPackageReason }, async () => {
  for (const [label, bad, expectFields] of [
    ['阻断未决', { ...returnData, unresolved: [{ blocking: true, reason: '缺少原始承压记录' }] }, ['unresolved']],
    ['非数组未决', { ...returnData, unresolved: '缺少原始承压记录' }, ['unresolved']],
  ]) {
    const h = makeHost();
    try {
      const { identity, design } = await openAudit(h);
      const r = await h.call(design, 'submit', bad, identity);
      assert.equal(r.error, 'EXPERT_EVIDENCE_OR_UNRESOLVED', label);
      assert.equal(r.quotaRefunded, undefined, label + ' 不应返还'); assert.equal(r.draftId, undefined, label + ' 不给草稿票');
      assert.deepEqual(r.fields, expectFields, label);
      const s = h.state();
      assert.equal(s.rounds.used, 1, label + ' 应计一次内容提交'); assert.equal(s.formatRefunded, undefined);
      assert.equal(s.active.submissionDraft, undefined); assert.equal((s.history??[]).length, 0);
    } finally { h.cleanup(); }
  }

  // 侧载恢复：首提后仅主状态被 load() 读入一次（比如 status/dispatch 后），仍能用同一草稿票补交。
  const h = makeHost();
  try {
    const { identity, design } = await openAudit(h);
    const first = await h.call(design, 'submit', { ...returnData, basis: [] }, identity);
    assert.equal(first.error, 'EXPERT_EVIDENCE_OR_UNRESOLVED'); assert.deepEqual(first.fields, ['basis']); assert.equal(first.quotaRefunded, true);
    await h.call(h.root, 'status');
    const good = await h.call(design, 'submit', { draftId: first.draftId, basis: ['原始记录 R12 第3页，合成复核依据'] }, identity);
    assert.equal(good.ok, true, JSON.stringify(good).slice(0, 260));
    assert.equal(h.state().rounds, undefined, '归档回收本步次数');
    assert.equal(h.state().history[0].rounds, 1, '成功补交正常计一次内容提交');
    const archived = JSON.parse(readFileSync(h.state().history[0].receipt.result.path, 'utf8'));
    assert.deepEqual(archived.basis, ['原始记录 R12 第3页，合成复核依据']);
    assert.deepEqual(archived.parameters, returnData.parameters);
  } finally { h.cleanup(); }

  // 格式额度用尽：不返还、不建新草稿、仍计入内容次数（有上限防无限重提）。
  const h2 = makeHost();
  try {
    const { identity, design } = await openAudit(h2);
    const s0 = h2.state(); s0.rounds.formatScoped = true; s0.formatRefunded = 8; s0.formatRetries = { EXPERT_EVIDENCE_OR_UNRESOLVED: 8 }; s0.formatRetriesTotal = 8; h2.save(s0);
    const r = await h2.call(design, 'submit', { ...returnData, calculations: null }, identity);
    assert.equal(r.error, 'EXPERT_EVIDENCE_OR_UNRESOLVED'); assert.equal(r.quotaRefunded, undefined, '免费额度用尽后不再返还');
    assert.ok(r.draftId, '仍可保留原参数供本次补救；只是不返还计次');
    assert.equal(h2.state().rounds.used, 1, '仍计入内容提交次数');
    assert.equal(h2.state().formatRefunded, 8, '返还计数不增加');
    assert.equal(h2.state().formatRetries.EXPERT_EVIDENCE_OR_UNRESOLVED, 9, '只记录同类错误次数，不再退款');
  } finally { h2.cleanup(); }
});

// ───────────────────────── BUG-003 ─────────────────────────
function seedResearch() {
  const h = makeHost();
  const planner = h.makeAgent('planner-1', 'root'); planner.session.header.origin = 'subagent';
  const s = {
    schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, taskId: 'job', root: 'root', flowVersion: 3, fourRoles: true,
    phase: 'returned', cards: [], workers: { planner: 'planner-1' }, results: {}, history: [],
    baseline: { requirement: { id: 'raw', text: '为合成客户 X903836 的私有机型做方案，联系人 13800000000，图纸 invalid.example/图号X903836。' }, depth: 'full', inputs: {} },
    designAudit: { parameters: { verdict: 'return', gaps: ['验收依据待补。'], findings: {}, route: ROUTE } },
    startupApproval: { messageId: 'ans', question: 'q', actor: 'root', planner: 'planner-1', result: 'r' },
    cardPlan: { expanded: false, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [], requiredChecks: [], specialtyChecks: [] },
  };
  h.save(s); h.hooks.get('agent/created')?.({ agent: planner });
  return { h, raw: s.baseline.requirement.text };
}
test('BUG-003 一次提交超过一批的公开专业词：拒绝但不回显原文，给 recognized/batches/nextBatch，按建议一批可进入真人确认', { skip: !hasPackage && noPackageReason }, async () => {
  const { h, raw } = seedResearch();
  try {
    const words = ['低温', '高温', '真空', '防爆', '腐蚀', '结冰', '防冰', '机械臂'];
    const r = await h.call(h.root, 'research', { webTerms: words });
    assert.equal(r.ok, false); assert.equal(r.error, 'DESIGN_PUBLIC_TERMS_ONLY');
    assert.ok(Array.isArray(r.allowed) && r.allowed.length <= 8, '原 allowed 示例保留且与旧契约相容');
    const g = r.termGuide;
    assert.ok(g && typeof g === 'object', '必须带结构化指引');
    assert.equal(g.limit, 3); assert.equal(g.receivedCount, 8); assert.equal(g.recognizedCount, words.length); assert.equal(g.rejectedCount, 0);
    assert.deepEqual(g.recognized, words, '识别到的公开词按原顺序');
    assert.equal(g.batches.length, 3); assert.ok(g.batches.every(b => b.length >= 1 && b.length <= 3));
    assert.deepEqual(g.nextBatch, g.batches[0]); assert.deepEqual(g.batches.flat(), words);
    assert.match(r.hint, /3 批/); assert.match(g.guidance, /nextBatch/);
    assert.equal(h.state().phase, 'returned', '只读拒绝不应发起查询或进入 blocked');
    assert.equal(h.state().question, undefined);

    // 按建议分批：第一批三个公开词可正常提案（等待真人确认），不自动发起联网。
    const good = await h.call(h.root, 'research', { webTerms: r.termGuide.nextBatch });
    assert.equal(good.ok, true, JSON.stringify(good).slice(0, 240)); assert.equal(good.phase, 'blocked');
    const q = h.state().question; assert.equal(q.kind, 'research'); assert.deepEqual(q.web, r.termGuide.nextBatch);
    // 仍允许 1–3 个公开专业词原样提交。
  } finally { h.cleanup(); }
});
test('BUG-003 长句/网址混合私有信息：回执与指引都不回显原始私有片段，仅列可识别的公开词并给出拆批建议', { skip: !hasPackage && noPackageReason }, async () => {
  const { h, raw } = seedResearch();
  try {
    const privateBits = ['X903836', '13800000000', 'invalid.example', '私有机型', '联系人'];
    const inputs = ['客户 X903836 的私有机型 联系人 13800000000', 'https://invalid.example/图号X903836', '低温 密封 公差配合', '材料'];
    const r = await h.call(h.root, 'research', { webTerms: inputs });
    assert.equal(r.error, 'DESIGN_PUBLIC_TERMS_ONLY'); assert.equal(r.ok, false);
    const serialized = JSON.stringify(r);
    for (const bit of privateBits) assert.equal(serialized.includes(bit), false, '回执泄漏了原始私有输入：' + bit);
    for (const bit of privateBits) assert.equal(r.hint.includes(bit), false);
    assert.deepEqual([...r.termGuide.recognized].sort(), [...new Set(['低温', '密封', '公差配合', '材料'])].sort(), '只保留原输入中拆出的完整公开专业词');
    assert.equal(r.termGuide.batches.flat().length, r.termGuide.recognizedCount);
    assert.ok(r.termGuide.nextBatch.length <= 3);
    assert.equal(r.termGuide.receivedCount, 4); assert.ok(r.termGuide.rejectedCount >= 2);
    assert.ok(r.termGuide.reasons.length >= 2); assert.ok(r.termGuide.batches.length >= 1); assert.ok(r.termGuide.batches.every(b => b.length <= 3));
    assert.ok(r.termGuide.recognized.every(w => !privateBits.some(bit => w.includes(bit))));
    assert.equal(h.state().phase, 'returned'); assert.equal(h.state().question, undefined);
  } finally { h.cleanup(); }
});

// ───────────────────────── BUG-004 ─────────────────────────
test('BUG-004 一个出处对象写多个题号.字段：按字段拆成多条规范来源并逐条带原文内容；未知字段仍拒绝且不污染状态', async () => {
  const h = makeHost();
  try {
    const gapA = '【验收缺证】pumpShaft.sealPressure：缺少原厂密封承压曲线与实测报告。';
    const gapB = '【验收缺证】pumpShaft.sealLeakage：缺少原厂密封泄漏量实测数据。';
    const { s: seeded } = seedDesignReturn(h, { gaps: [gapA, gapB], history: [{ at: 1, version: '8', gaps: [gapA], findings: {} }] });
    const d = await h.call(h.root, 'dispatch');
    assert.equal(d.ok !== false, true, JSON.stringify(d).slice(0, 260));
    assert.equal(h.state().phase, 'returned'); assert.deepEqual(new Set(d.evidenceUnavailable.required), new Set([gapA, gapB]));
    const before = JSON.stringify(h.state());
    const base = { title: '合成泵轴密封试验记录 R12', condition: '常温，额定转速', location: '第3页表4', excerpt: '合成曲线峰值 1.6 MPa；合成泄漏量 0.02 mL/min。', url: 'https://example.org/r12' };
    const bad = await h.call(h.root, 'decide_evidence', { choice: 'supplement', scope: 'acceptance', sources: [{ ...base, field: 'pumpShaft.sealPressure,pumpShaft.noSuchField' }] });
    assert.equal(bad.error, 'EVIDENCE_FIELD_INVALID');
    assert.ok(Array.isArray(bad.received) && bad.received.includes('pumpShaft.noSuchField'), JSON.stringify(bad.received));
    assert.ok(Array.isArray(bad.allowed) && bad.allowed.includes('pumpShaft.sealPressure') && bad.allowed.includes('pumpShaft.sealLeakage'));
    assert.equal(JSON.stringify(h.state()), before, '被拒后 evidencePolicy/rounds/active 必须完全不变');
    for (const locator of ['https://example.org/r12', 'GB/T 0000-2020']) {
      const r = await h.call(h.root, 'decide_evidence', { choice: 'supplement', scope: 'acceptance', sources: [locator] });
      assert.equal(r.error, 'EVIDENCE_CONTENT_REQUIRED', '纯链接/题录不能作证'); assert.equal(JSON.stringify(h.state()), before);
    }
    const ok = await h.call(h.root, 'decide_evidence', { choice: 'supplement', scope: 'acceptance', sources: [{ ...base, field: 'pumpShaft.sealPressure，pumpShaft.sealLeakage' }] });
    assert.equal(ok.ok !== false, true, JSON.stringify(ok).slice(0, 280));
    const s = h.state();
    const policy = s.evidencePolicy; assert.ok(policy && policy.verified === false);
    assert.equal(policy.sources.length, 2, '两个字段应规范为两条来源');
    const [one, two] = policy.sources;
    assert.match(one, /^合成泵轴密封试验记录 R12 \| pumpShaft\.sealPressure \| 常温，额定转速 \| 第3页表4 \| 合成曲线峰值 1\.6 MPa；合成泄漏量 0\.02 mL\/min。 \| https:\/\/example\.org\/r12$/);
    assert.match(two, /^合成泵轴密封试验记录 R12 \| pumpShaft\.sealLeakage \| 常温，额定转速 \| 第3页表4 \| 合成曲线峰值 1\.6 MPa；合成泄漏量 0\.02 mL\/min。 \| https:\/\/example\.org\/r12$/);
    assert.deepEqual(s.evidencePolicy.sources.map(t => t.split(' | ')[1]), ['pumpShaft.sealPressure', 'pumpShaft.sealLeakage'], '按输入字段顺序拆成两条，每条只带自己的字段');
    // 补充入参已被规范为两个单字段来源；再次送审同一内容视为重复，不会制造新的计数或派工。
    assert.ok(s.active?.identity?.cardId === 'dsh-design-audit' || s.evidencePolicy?.pending);
  } finally { h.cleanup(); }
});

// ───────────────────────── BUG-005 ─────────────────────────
test('BUG-005 前两轮正常、第三轮真实退回封顶：status/dispatch/load 幂等，保留原文/缺口/基线；replan/补证/designFirst 均拒', async () => {
  const h = makeHost();
  try {
    const gapA = '【验收缺证】pumpShaft.sealPressure：缺少原厂密封承压曲线与实测报告。';
    const gapB = '【设计错误】供液管内径大于外径，请重算壁厚。';
    const designGap = '供液管内径大于外径，请重算壁厚。';
    const history = [
      { at: 1, version: '7', gaps: [gapA], findings: {} },
      { at: 2, version: '8', gaps: ['【验收缺证】轴承.ratedLoad：缺少额定动载荷实测记录。'], findings: {} },
      { at: 3, version: '9', gaps: [gapA, designGap], findings: {} },
    ];
    seedDesignReturn(h, { gaps: [designGap, gapA], history });
    // 旧档没有 evidenceRounds；只读 status 读档即可回填并按 auditReturnHistory 的 3 条验收退回封顶。
    const s0 = await h.call(h.root, 'status');
    assert.equal(s0.auditLoop.evidenceReturns, 3); assert.equal(s0.auditLoop.evidenceEscalated, true);
    assert.equal(s0.auditLoop.evidenceLoop.used, 3); assert.equal(s0.auditLoop.evidenceLimit, 3); assert.equal(s0.auditLoop.evidenceRemaining, 0);
    assert.match(s0.auditLoop.evidenceNext, /reaudit/); assert.match(s0.auditLoop.evidenceNext, /reduce_depth/);
    const auditBefore = JSON.stringify(h.state().designAudit);
    // dispatch 重复结算不叠加（历史三条回填 3；归档的是上一条已含验收缺证的退回，不能算成第 4 轮）。
    for (let i = 0; i < 3; i++) {
      const d = await h.call(h.root, 'dispatch');
      assert.equal(d.phase, 'returned'); assert.equal(d.nextAction, 'decide_evidence');
      assert.equal(d.auditLoop.evidenceReturns, 3); assert.equal(d.auditLoop.evidenceEscalated, true);
      assert.equal(d.evidenceUnavailable.escalated, true); assert.equal(d.evidenceUnavailable.loop.used, 3);
      assert.equal(d.evidenceUnavailable.requiresHuman, true); assert.deepEqual(d.evidenceUnavailable.allowedActions, ['reaudit', 'reduce_depth']);
      assert.equal(d.evidenceUnavailable.nextStep, 'await_human_evidence');
      assert.ok(d.evidenceUnavailable.required.includes(gapA)); assert.ok(!d.evidenceUnavailable.required.includes(gapB), '设计缺口不是验收缺证');
      assert.match(d.evidenceUnavailable.resolution, /停止自动补证重排/); assert.match(d.evidenceUnavailable.resolution, /reaudit\(\{sources\}\)/);
      assert.match(d.evidenceUnavailable.resolution, /reduce_depth/);
      assert.doesNotMatch(String(d.evidenceUnavailable.resolution), /可在补交 sources 时附 replanReason 合并派工/, '封顶策略不得被通用设计缺口 resolution 覆盖');
      assert.match(String(d.lastError), /^EVIDENCE_LOOP_LIMIT:/); assert.doesNotMatch(String(d.lastError), /^EVIDENCE_UNAVAILABLE:/);
      assert.equal(d.auditLoop.limitReason, 'evidence_loop');
      assert.equal(JSON.stringify(h.state().designAudit), auditBefore, '只读/重复结算不改审核原文或结论');
      assert.ok(d.evidenceUnavailable.required.length === 1, '不删除 required、不伪造 pass、也不把设计缺口算进 required');
    }
    const before = h.state();
    // 所有自动重排入口一律拒绝，状态（原文、策略、基线版本、已归档轮次、审计记录）保持原样。
    const reason = '把壁厚按新的合成载荷重算，并继续复核原待核的密封承压项目。';
    for (const [label, action, data, expectedError] of [
      ['直接 replan', 'replan', { reason }, 'EVIDENCE_REPLAN_LIMIT'],
      ['designFirst', 'replan', { designFirst: true, reason }, 'EVIDENCE_REPLAN_LIMIT'],
      ['取消/放宽', 'decide_evidence', { choice: 'relax', reason: '只放宽证据出处' }, 'EVIDENCE_ACCEPTANCE_REQUIRED'],
      ['补交来源并改题', 'decide_evidence', { choice: 'supplement', sources: ['合成原始试验记录 R12 第3页：常温 1.6 MPa，泄漏 0.02 mL/min。'], replanReason: reason }, 'EVIDENCE_REPLAN_LIMIT'],
      ['仅补交来源的补充决策', 'decide_evidence', { choice: 'supplement', sources: ['合成原始试验记录 R12 第3页：常温 1.6 MPa，泄漏 0.02 mL/min。'] }, 'EVIDENCE_REPLAN_LIMIT'],
      ['reaudit 附 replanReason', 'reaudit', { sources: ['合成原始试验记录 R12 第3页：常温 1.6 MPa，泄漏 0.02 mL/min。'], replanReason: reason }, 'EVIDENCE_REPLAN_LIMIT'],
    ]) {
      const r = await h.call(h.root, action, data);
      assert.equal(r.ok, false, label + ' 应拒绝'); assert.equal(r.error, expectedError, label + ' 错误码：' + JSON.stringify(r).slice(0, 260));
      assert.equal(r.replanned, undefined); assert.equal(r.queued, undefined);
      const now = h.state();
      assert.equal(JSON.stringify(now.designAudit), JSON.stringify(before.designAudit), label + ' 不得改写 designAudit');
      assert.equal(now.evidenceRounds, 3, label + ' 不得迭加或清零轮次');
      assert.equal(now.baselineVersion, before.baselineVersion, label + ' 不得推进基线版本');
      assert.equal(JSON.stringify(now.evidencePolicy), JSON.stringify(before.evidencePolicy), label + ' 不得留下新 evidencePolicy');
      assert.equal(JSON.stringify(now.evidenceUnavailable?.replan), JSON.stringify(before.evidenceUnavailable?.replan), label + ' 不得登记 replan');
      assert.equal(now.phase, before.phase, label + ' 不得改 phase');
      assert.ok(before.designAudit.parameters.gaps.every(g => now.designAudit.parameters.gaps.includes(g)) && now.designAudit.parameters.verdict === 'return');
      assert.ok(before.evidenceUnavailable.required.length === 1 && now.evidenceUnavailable.required.length === 1);
    }
    // 旧版遗留的 pending replan + reaudit(sources)：封顶后不得登记策略，也不得启动重排。
    const legacy = h.state();
    legacy.evidenceUnavailable.replan = { route: ROUTE, baselineVersion: legacy.baselineVersion, reason };
    legacy.evidencePolicy = { choice: 'supplement', pending: true, scope: [gapA], sources: ['合成旧记录第2页'], route: ROUTE, baselineVersion: legacy.baselineVersion, humanConfirmed: false, verified: false };
    h.save(legacy);
    const oldPolicy = JSON.stringify(h.state().evidencePolicy);
    const blocked = await h.call(h.root, 'reaudit', { sources: ['合成原始试验记录 R12 第4页：供液泵密封承压复核。'] });
    assert.equal(blocked.error, 'EVIDENCE_REPLAN_LIMIT', JSON.stringify(blocked).slice(0, 450));
    assert.equal(h.state().evidenceRounds, 3); assert.equal(JSON.stringify(h.state().evidencePolicy), oldPolicy);
    assert.equal(JSON.stringify(h.state().designAudit), auditBefore); assert.equal(h.state().phase, 'returned');
    // 摘掉遗留 pending 后再派发：状态一致、仍封顶。
    const cleaned = h.state(); delete cleaned.evidenceUnavailable.replan; delete cleaned.evidencePolicy; h.save(cleaned);
    const again = await h.call(h.root, 'dispatch');
    assert.equal(again.evidenceUnavailable.escalated, true); assert.equal(again.auditLoop.evidenceReturns, 3);
    assert.equal(again.phase, 'returned'); assert.equal(again.evidenceUnavailable.replan, undefined);
  } finally { h.cleanup(); }
});

test('BUG-005 缺口措辞/字段名无关：不同验收缺证连续三轮即封顶；纯设计退回不误计，恢复为设计修订不误封', async () => {
  // 通用性：完全不同的项目语言、部件和字段名，仍然只按「含验收缺证的退回」计。
  const h = makeHost();
  try {
    const gap1 = '【验收缺证】回转支承.contactLife：缺少原厂接触疲劳寿命试验曲线与实测报告。';
    const gap2 = '【验收缺证】偏航制动器.brakeTorque：额定静制动转矩无厂商试验实测数据。';
    const gap3 = '【验收缺证】主轴承.allowableLoad：许用轴向载荷缺少官方样本曲线与实测报告。';
    seedDesignReturn(h, { gaps: [gap1], history: [{ at: 1, gaps: [gap1] }, { at: 2, gaps: [gap2] }, { at: 3, gaps: [gap3] }] });
    const r = await h.call(h.root, 'status');
    assert.equal(r.auditLoop.evidenceReturns, 3); assert.equal(r.auditLoop.evidenceEscalated, true);
    const d = await h.call(h.root, 'dispatch');
    assert.equal(d.evidenceUnavailable.escalated, true); assert.ok(d.evidenceUnavailable.required.includes(gap1));
    assert.equal((await h.call(h.root, 'replan', { reason: '按新试验数据重算回转支承的接触疲劳并继续审核。' })).error, 'EVIDENCE_REPLAN_LIMIT');
    // 旧回执只含纯设计缺口（没有验收缺证）：旧档回填不应误计下两轮。
    const pure = ['供液管内径大于外径，请重算壁厚。', '轴的配合公差与轴承内径不一致，请修订尺寸链。', '支架缺少倾覆力矩校核，无法确认设计闭合。'];
    const h2 = makeHost();
    try {
      seedDesignReturn(h2, { gaps: [pure[0]], history: pure.map((g, i) => ({ at: i + 1, gaps: [g] })) });
      const s2 = await h2.call(h2.root, 'status');
      assert.equal(s2.auditLoop?.evidenceReturns ?? 0, 0, '纯设计退回不计入验收证据轮次');
      assert.notEqual(s2.auditLoop?.evidenceEscalated, true);
      const d2 = await h2.call(h2.root, 'dispatch');
      assert.equal(d2.phase, 'returned'); assert.notEqual(d2.evidenceUnavailable?.escalated, true);
      const rp = await h2.call(h2.root, 'replan', { reason: '修订壁厚和尺寸链，并补充支架倾覆校核使设计闭合。' });
      assert.equal(rp.ok, true, JSON.stringify(rp).slice(0, 260)); assert.equal(h2.state().evidenceRounds ?? 0, 0);
    } finally { h2.cleanup(); }
  } finally { h.cleanup(); }
});

test('BUG-005 封顶后真人提供原文可 reaudit 原路线重审；再次真实退回仍封顶；减少交付深度须真人批准，退回不复位、批准后复位', { skip: !hasPackage && noPackageReason }, async () => {
  const h = makeHost();
  try {
    seedDesignReturn(h, { auditReturns: 2, history: [{ at: 1, gaps: [ACCEPTANCE] }, { at: 2, gaps: [ACCEPTANCE] }, { at: 3, gaps: [ACCEPTANCE] }] });
    await h.call(h.root, 'dispatch');
    assert.equal(h.state().evidenceUnavailable.escalated, true);
    const auditBefore = JSON.stringify(h.state().designAudit);
    const source = { title: '合成供液泵密封原始试验记录 R12', field: 'pumpShaft.sealPressure', condition: '常温，额定转速', location: '第3页表4曲线', excerpt: '合成实测承压曲线峰值 1.6 MPa，保压 30 min 无泄漏。' };
    const direct = await h.call(h.root, 'reaudit', { sources: [source], reason: '真人提供了原厂密封承压曲线与实测记录第3页，请按原始资料复核泵轴密封。' });
    assert.equal(direct.ok, true, JSON.stringify(direct).slice(0, 300)); assert.equal(direct.phase, 'solving'); assert.equal(direct.applied ?? true, true);
    let s = h.state();
    assert.equal(s.active?.identity?.cardId, 'dsh-design-audit'); assert.equal(s.active?.identity?.stepId, '2.4');
    assert.equal(s.evidenceRounds, 3, '新送审时不清零'); assert.equal(s.evidencePolicy.sources.length, 1); assert.match(s.evidencePolicy.sources[0], /pumpShaft\.sealPressure/);
    assert.equal(s.evidenceUnavailable, undefined); assert.equal(s.reauditOnly, true);

    // 新审核上下文仍退回同样缺证：真实归档后再记一轮（轮次只增不减），视图仍为封顶，不会归零。
    const worker = s.active.worker;
    const live = h.agents.get(worker); assert.ok(live, '新 Design worker 应由真实派工产生');
    const identity = s.active.identity;
    const data = { parameters: { verdict: 'return', findings: { ...FINDINGS }, gaps: [ACCEPTANCE], missingSpecialty: false, selected: ['armDesign'], route: ROUTE }, calculations: '按真人资料复核：原始记录显示合成曲线完整，但本版方案压力余量仍待重新计算。', basis: ['合成原始试验记录 R12 第3页'], checks: [], unresolved: [] };
    const sub = await h.call(live, 'submit', data, identity);
    assert.equal(sub.ok, true, JSON.stringify(sub).slice(0, 260));
    const closed = h.state();
    assert.equal(closed.evidenceRounds, 4, '真实归档的新退回继续计轮'); assert.ok(closed.pendingClose);
    const settle = await h.call(h.root, 'dispatch');
    assert.equal(settle.phase, 'returned'); assert.equal(settle.auditLoop.evidenceReturns, 4); assert.equal(settle.evidenceUnavailable.escalated, true);
    assert.notEqual(JSON.stringify(h.state().designAudit.parameters), auditBefore.split('"parameters":')[1] ?? '', '新审核归档确实替换了旧回执');
    const again = await h.call(h.root, 'replan', { reason: '新的审核仍然只差验收依据，再尝试自动补交一次。' });
    assert.equal(again.error, 'EVIDENCE_REPLAN_LIMIT');

    // 真人批准调整交付深度：提议 → 真人答“退回”不复位 → 再提议 → 真人答“批准”才复位并进入重新确认基线。
    const proposal = await h.call(h.root, 'decide_evidence', { choice: 'reduce_depth', depth: '仅提交接口与原理方案，不验收泵轴承压密封指标。' });
    assert.equal(proposal.ok, true, JSON.stringify(proposal).slice(0, 280)); assert.equal(proposal.phase, 'blocked');
    assert.ok(proposal.question?.items?.length); assert.equal(h.state().evidenceRounds, 4);
    const ask = (questions, id, answer) => {
      h.root.session.deriveMessages().push({ role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question', id, arguments: { questions } }] },
        { id: id + '-ans', role: 'tool', toolCallId: id, source: { kind: 'tool', callId: id }, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: questions[0].id, selected: [answer] }] }) }] });
    };
    ask(proposal.question.items, 'ask-depth-deny', '退回');
    const denied = await h.call(h.root, 'capture');
    assert.equal(denied.ok, true, JSON.stringify(denied).slice(0, 240));
    assert.equal(denied.phase, 'returned', '真人退回后保持退回待处置状态');
    assert.equal(h.state().evidenceRounds, 4, '真人退回不把封顶轮次清零');
    assert.equal(h.state().evidenceUnavailable?.escalated, true, '退回后仍显示验收证据封顶、需真人决定');
    assert.equal(h.state().baseline.depth, 'full', '退回不改交付深度');
    assert.equal(h.state().baseline.depthDecision, undefined, '退回不留下批准记录');
    assert.equal(h.state().question, undefined, '退回后问题已关闭，但审核缺口仍在');

    // 再提一次相同深度，真人批准后才复位证据轮次并进入重新确认基线；不伪造原审核 pass。
    const againProposal = await h.call(h.root, 'decide_evidence', { choice: 'reduce_depth', depth: '仅提交接口与原理方案，不验收泵轴承压密封指标。' });
    assert.equal(againProposal.ok, true, JSON.stringify(againProposal).slice(0, 280)); assert.equal(againProposal.phase, 'blocked');
    assert.ok(againProposal.question?.items?.length); assert.equal(h.state().evidenceRounds, 4);
    ask(againProposal.question.items, 'ask-depth-approve', '批准');
    const approved = await h.call(h.root, 'capture');
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 280));
    const after = h.state();
    assert.equal(after.evidenceRounds, 0, '真人批准调整交付深度后证据轮次复位');
    assert.deepEqual(after.evidenceRoundMarks, []);
    assert.equal(after.baseline.depth, '仅提交接口与原理方案，不验收泵轴承压密封指标。');
    assert.equal(after.baseline.depthDecision?.humanConfirmed, true); assert.equal(after.baseline.depthDecision?.verified, false);
    assert.ok(after.baseline.depthDecision?.scope.includes(ACCEPTANCE), '批准记录明示该项暂不验收，原缺证范围被保留为不验收边界，不代表达标');
    assert.equal(after.evidenceUnavailable, undefined, '旧退回的缺证门禁已由真人裁定关闭');
    assert.notEqual(after.phase, 'approved');
  } finally { h.cleanup(); }
});
