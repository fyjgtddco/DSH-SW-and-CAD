// 资料情况三选一、主对话联网门卫与中途改口回归。全部为临时目录内的测试状态，不读写真实任务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../lib/index.js';
import { resolveCardPackageDir } from '../lib/card-library/card-package.js';
import { scopeDetails } from '../lib/card-library/catalog.js';
import { MATERIAL_OPTIONS, onlineSearchAllowed } from '../lib/card-library/fields.js';

const OPTIONS = ['我有，但是部分需要你联网搜索', '我没有，都需要你联网搜索', '我有，无需你联网搜索'];

function host(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-materials-test-'));
  const wf = join(dir, 'workflow.json'), file = join(dir, 'test.expert.json');
  const writeWorkflow = patch => writeFileSync(wf, JSON.stringify({ task_id: 'test', seven_stage_root_session_id: 'root',
    analysis_engine: 'seven_v03', analysis_entry: 'direct', step: 'context_asked', task_mode: 2, ...patch }));
  writeWorkflow({});
  const agents = new Map(), hooks = new Map();
  const messages = [{ id: 'raw', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请设计一台救援无人机' }] }];
  const make = (id, parent) => {
    const a = { session: { id, header: { id, parentSession: parent, isSeeded: false }, snapshotEvents: () => [],
      deriveMessages: () => id === 'root' ? messages : [] }, status: 'running', steer() {}, followup() {} };
    agents.set(id, a); return a;
  };
  make('root', null); make('planner', 'root');
  let tool, guard;
  const dispose = install({ agents, on: (e, f) => hooks.set(e, f),
    tools: { register: x => { tool = x; }, guard: f => { guard = f; } },
    engineeringStepMemory: { isActive: () => false, close: async () => {}, activate() {}, enroll() {} },
    subagents: { interrupt() {}, startActivation: async s => ({ childId: s.childId, result: Promise.resolve() }),
      prompt: async () => ({}), listDescendants: async () => [] } }, { stateDir: dir, workflowFile: wf }, x => x);
  t.after(() => { dispose(); rmSync(dir, { recursive: true, force: true }); });
  const call = async (id, action, data = {}) =>
    JSON.parse((await tool.execute({ taskId: 'test', action, data }, { agent: agents.get(id) })).text);
  return { dir, file, wf, agents, hooks, messages, call, writeWorkflow,
    read: () => JSON.parse(readFileSync(file, 'utf8')), write: s => writeFileSync(file, JSON.stringify(s)),
    guard: (id, name) => guard({ agent: agents.get(id), name }) };
}

function hostForm(messages, items, choose = () => 0) {
  const questions = items.map(i => ({ id: i.key, question: i.question, options: i.options }));
  const answers = questions.map(q => ({ id: q.id, selected: [q.options[choose(q)].label] }));
  const id = 'q-' + messages.length;
  messages.push({ role: 'assistant', content: [{ type: 'tool-call', id, name: 'ask_user_question', arguments: { questions } }] },
    { role: 'tool', id: 'receipt-' + id, toolCallId: id, source: { kind: 'tool', callId: id },
      content: [{ type: 'text', text: JSON.stringify({ answers }) }] });
}
const say = (messages, id, text) => messages.push({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });

test('资料情况先于其它范围题，题干与三个选项逐字固定，未答不授权', () => {
  assert.deepEqual(MATERIAL_OPTIONS, OPTIONS);
  const scope = scopeDetails({ requirement: { text: '设计一台救援无人机，用于灾区投送物资' }, inputs: {}, scopeFirst: true, modelScope: true });
  assert.deepEqual(scope.questions.map(q => q.key), ['scopeMaterials']);
  assert.equal(scope.questions[0].question, '您是否有相关的材料');
  assert.deepEqual(scope.questions[0].options, OPTIONS);
  for (const value of [undefined, null, '', '我有，但是部分需要你联网搜索', '随便填的']) {
    assert.equal(onlineSearchAllowed({ scopeMaterials: { value, unit: 'text', source: {} } }), false);
  }
  for (const value of [OPTIONS[0], OPTIONS[1]]) {
    assert.equal(onlineSearchAllowed({ scopeMaterials: { value, unit: 'text', source: { messageId: 'ans' } } }), true);
  }
  assert.equal(onlineSearchAllowed({ scopeMaterials: { value: OPTIONS[2], unit: 'text', source: { messageId: 'ans' } } }), false);
});

test('三种答案分别决定主对话联网门卫；岗位与其它工具不受影响', { skip: !resolveCardPackageDir() }, async t => {
  for (const [index, expected] of [[0, true], [1, true], [2, false]]) {
    const h = host(t);
    let r = await h.call('root', 'start');
    assert.deepEqual(r.question.items.map(i => i.key), ['scopeMaterials']);
    assert.equal(r.question.items[0].question, '您是否有相关的材料');
    assert.deepEqual(r.question.items[0].options.map(o => o.label), OPTIONS);
    assert.equal(h.guard('root', 'web_search') !== undefined, true, '未答时不得放行');
    assert.equal(h.guard('root', 'web_fetch') !== undefined, true, '未答时不得放行');
    assert.equal(h.guard('root', 'pwsh'), undefined);
    assert.equal(h.guard('planner', 'web_search'), undefined);
    hostForm(h.messages, r.question.items, () => index);
    r = await h.call('root', 'capture');
    assert.equal(r.materials.value, OPTIONS[index]);
    assert.equal(r.onlineSearch, expected);
    assert.equal(h.read().baseline.inputs.scopeMaterials.source.messageId.startsWith('receipt-'), true);
    assert.equal(h.guard('root', 'web_search') === undefined, expected, OPTIONS[index]);
    assert.equal(h.guard('root', 'web_fetch') === undefined, expected, OPTIONS[index]);
    assert.equal(h.guard('planner', 'web_search'), undefined, '子代理不因主对话受限而被误拦');
    // 等待真人回答期间（已有授权）仍可联网，并可登记已取得的联网回执（仅定位，不作验收证据）。
    const rec = await h.call('root', 'record_web_use', { tool: 'web_search', query: 'low temperature battery icing test' });
    if (expected) assert.equal(rec.ok, true, JSON.stringify(rec));
    else { assert.equal(rec.ok, false); assert.equal(rec.error, 'MATERIALS_ONLINE_SEARCH_NOT_ALLOWED'); }
  }
});

test('已答无需联网后中途改口：先提示 revise，确认前继续拦截，重新 capture 后放行，再改回又拦截', { skip: !resolveCardPackageDir() }, async t => {
  const h = host(t);
  let r = await h.call('root', 'start');
  hostForm(h.messages, r.question.items, q => q.options.length === 3 ? 2 : 0);
  r = await h.call('root', 'capture');
  assert.equal(r.materials.status, 'owned');
  assert.match(h.guard('root', 'web_search'), /ENGINEERING_RESEARCH_ONLY/);
  assert.match(h.guard('root', 'web_fetch'), /ENGINEERING_RESEARCH_ONLY/);
  say(h.messages, 'm-change-online', '我这边没有这方面的资料');
  const status = await h.call('root', 'status');
  assert.deepEqual(status.scopeChange.keys, ['scopeMaterials']);
  assert.equal(status.scopeChange.messageId, 'm-change-online');
  assert.equal(status.scopeChange.materialsChange.onlineSearch, true);
  assert.equal(status.nextAction, 'revise');
  assert.equal(h.read().baseline.inputs.scopeMaterials.value, OPTIONS[2], '未 revise 前不改写旧回执');
  assert.match(h.guard('root', 'web_search'), /ENGINEERING_RESEARCH_ONLY/, '改口确认前不得联网');
  // 改口后未经新回执，也不能把搜索登记为当前授权。
  const refused = await h.call('root', 'record_web_use', { tool: 'web_search', query: 'low temperature battery' });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'MATERIALS_CHANGED_REVISE_REQUIRED');
  const revised = await h.call('root', 'revise', { keys: ['scopeMaterials'] });
  assert.deepEqual(revised.question.items.map(i => i.key), ['scopeMaterials']);
  assert.deepEqual(revised.question.items[0].options.map(o => o.label), OPTIONS);
  assert.match(h.guard('root', 'web_search'), /ENGINEERING_RESEARCH_ONLY/, '重新提问尚未作答不得联网');
  assert.equal((await h.call('root', 'capture')).error, 'EXPERT_HOST_ANSWER_REQUIRED');
  hostForm(h.messages, revised.question.items, q => 1);
  r = await h.call('root', 'capture');
  assert.equal(r.materials.value, OPTIONS[1]);
  assert.equal(r.onlineSearch, true);
  assert.equal(h.guard('root', 'web_search'), undefined);
  assert.equal(h.guard('root', 'web_fetch'), undefined);
  // 再改回已有资料无需联网：旧授权立即失效，需再次 revise/capture。
  say(h.messages, 'm-change-owned', '我想起来资料我有了，不需要联网搜索了');
  const back = await h.call('root', 'status');
  assert.deepEqual(back.scopeChange.keys, ['scopeMaterials']);
  assert.equal(back.scopeChange.materialsChange.onlineSearch, false);
  assert.match(h.guard('root', 'web_search'), /ENGINEERING_RESEARCH_ONLY/);
  assert.match(h.guard('root', 'web_fetch'), /ENGINEERING_RESEARCH_ONLY/);
  const revised2 = await h.call('root', 'revise', { keys: ['scopeMaterials'] });
  hostForm(h.messages, revised2.question.items, q => 2);
  r = await h.call('root', 'capture');
  assert.equal(r.materials.value, OPTIONS[2]);
  assert.equal(r.onlineSearch, false);
  assert.match(h.guard('root', 'web_search'), /ENGINEERING_RESEARCH_ONLY/);
});

test('改口识别只认明确的第一人称改口；疑问、否定和无关闲聊不误报', { skip: !resolveCardPackageDir() }, async t => {
  const h = host(t);
  let r = await h.call('root', 'start');
  hostForm(h.messages, r.question.items, () => 0);
  r = await h.call('root', 'capture');
  assert.equal(r.materials.status, 'partial');
  for (const [id, text] of [
    ['q1', '我没有相关资料吗？'],
    ['q2', '需要联网搜索吗？'],
    ['q3', '这部分资料我已经有了'],
    ['n1', '帮我检查一下安装尺寸'],
    ['n2', '联网搜索的资料要注明来源']
  ]) {
    say(h.messages, id, text);
    const st = await h.call('root', 'status');
    assert.equal(st.scopeChange, undefined, id + ' 不应被当作改口：' + text);
  }
  // 明确改口为全部需要联网时，部分资料→全部联网
  say(h.messages, 'n3', '剩下那些材料我也没有，全部都需要你联网搜索');
  const changed = await h.call('root', 'status');
  assert.deepEqual(changed.scopeChange.keys, ['scopeMaterials']);
  assert.equal(changed.scopeChange.materialsChange.to, OPTIONS[1]);
});

test('求解阶段 record_web_use 仅登记公开定位，脱敏且不能当验收证据', async t => {
  const h = host(t);
  const inputs = { scopeMaterials: { value: OPTIONS[0], unit: 'text', group: 'materials',
    source: { messageId: 'ans1', questionId: 'scopeMaterials' }, options: OPTIONS } };
  const base = { schema: 'dsh-expert-cards@1', analysisKind: 'project', routingVersion: 2, libraryVersion: 1, taskId: 'test',
    root: 'root', baselineVersion: '1', flowVersion: 3, fourRoles: true, scopeFirst: true, modelScope: true, phase: 'solving',
    cards: [], workers: { planner: 'planner' }, results: {}, history: [],
    baseline: { requirement: { id: 'raw', text: '救援无人机' }, inputs },
    active: { identity: { taskId: 'test', cardId: 'baseline', stepId: '1.1', baselineVersion: '1' }, role: 'planner', worker: 'planner', packet: {}, dependencies: [] },
    rounds: { identity: { taskId: 'test', cardId: 'baseline', stepId: '1.1', baselineVersion: '1' }, role: 'planner', used: 0, limit: 3 } };
  h.write(base);
  assert.equal(h.guard('root', 'web_search'), undefined);
  assert.equal(h.guard('root', 'web_fetch'), undefined);
  const rec = await h.call('root', 'record_web_use', { tool: 'web_search', query: 'low temperature battery icing test',
    sources: [{ title: '低温电池试验报告', url: 'https://example.org/a/b?token=secret#frag', snippet: '仅标题和摘要' }] });
  assert.equal(rec.ok, true, JSON.stringify(rec));
  assert.equal(rec.registered, 1);
  assert.equal(rec.webUse.entries[0].query, 'low temperature battery icing test');
  assert.equal(rec.webUse.entries[0].sources[0].url, 'https://example.org/a/b', '查询参数与锚点不进入回执');
  assert.match(rec.webUse.note, /不是验收证据/);
  assert.equal(rec.webUse.referenceOnly, undefined, '不是原文回执');
  const saved = h.read();
  assert.equal(saved.lastWebUse.baselineVersion, '1');
  assert.equal(saved.lastWebUse.materialStatus, 'partial');
  assert.equal(saved.webUseHistory.length, 1);
  const fetchRec = await h.call('root', 'record_web_use', { tool: 'web_fetch', url: 'https://www.nist.gov/publications/example' });
  assert.equal(fetchRec.ok, true, JSON.stringify(fetchRec));
  assert.equal(fetchRec.webUse.entries[0].tool, 'web_fetch');
  // 非公开、本机、带凭据或非法地址不登记。
  for (const bad of ['file:///etc/passwd', 'http://127.0.0.1/x', 'http://localhost/x', 'https://user:pass@example.org/x', 'not a url']) {
    const r = await h.call('root', 'record_web_use', { tool: 'web_fetch', url: bad });
    assert.equal(r.error, 'WEB_USE_RECEIPT_INVALID', bad);
  }
  // 非主对话不可登记。
  const workerCall = await h.call('planner', 'record_web_use', { query: 'x' });
  assert.equal(workerCall.ok, false);
  assert.match(workerCall.error, /EXPERT_ROOT_ACTION_DENIED|EXPERT_STEP_IDENTITY_MISMATCH/);
  // 主对话之外的非 root 会话（即使父级为 null）不能冒充主对话登记。
  const impostor = { session: { id: 'other', header: { id: 'other', parentSession: null, isSeeded: false },
    snapshotEvents: () => [], deriveMessages: () => [] }, status: 'running', steer() {}, followup() {} };
  h.agents.set('other', impostor);
  const outsider = await h.call('other', 'record_web_use', { query: 'x' });
  assert.equal(outsider.ok, false);
  assert.equal(h.read().webUseHistory.length, 2, '越权调用不写回执');
  // 选择无需联网后登记被拒绝。
  const owned = structuredClone(base); owned.baseline.inputs.scopeMaterials.value = OPTIONS[2]; h.write(owned);
  assert.match(h.guard('root', 'web_search'), /ENGINEERING_RESEARCH_ONLY/);
  assert.equal((await h.call('root', 'record_web_use', { query: 'x' })).error, 'MATERIALS_ONLINE_SEARCH_NOT_ALLOWED');
  // 2.4 退回补证阶段仍保持真人资料授权的联网能力（BUG-04）：主对话可查官方原文并登记回执。
  const returned = structuredClone(base); returned.phase = 'returned'; h.write(returned);
  assert.equal(h.guard('root', 'web_search'), undefined);
  assert.equal(h.guard('root', 'web_fetch'), undefined);
  assert.equal((await h.call('root', 'record_web_use', { query: 'x' })).ok, true);
  // 退回阶段但真人未授权联网（无需联网）仍拦截。
  const returnedOwned = structuredClone(returned); returnedOwned.baseline.inputs.scopeMaterials.value = OPTIONS[2]; h.write(returnedOwned);
  assert.match(h.guard('root', 'web_search'), /ENGINEERING_RESEARCH_ONLY/);
  assert.equal((await h.call('root', 'record_web_use', { query: 'x' })).error, 'MATERIALS_ONLINE_SEARCH_NOT_ALLOWED');
  // 旧流程没有资料题时不因缺答案被新门卫拦截；仍按原流程由旧守卫管理（此处只验证不因缺 scopeMaterials 报错）。
  const legacy = structuredClone(base); legacy.scopeFirst = false; legacy.baseline.inputs = {}; h.write(legacy);
  const legacyGate = h.guard('root', 'web_search');
  assert.ok(legacyGate === undefined || /ENGINEERING_RESEARCH_ONLY/.test(legacyGate));
  // 任务被用户强停后不能继续登记联网搜索。
  const stopped = structuredClone(base); h.write(stopped);
  writeFileSync(join(h.dir, 'test.stopped.json'), JSON.stringify({ taskId: 'test', root: 'root', reason: 'user' }));
  assert.equal((await h.call('root', 'record_web_use', { query: 'x' })).error, 'WORKER_STOPPED_BY_USER');
});
