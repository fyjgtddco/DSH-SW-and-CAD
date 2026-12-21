import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

test('挂载早于 init，接管和重试只跟随当前任务及步骤', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-expert-lifecycle-'));
  const before = { ...process.env }, cwd = process.cwd();
  t.after(() => {
    process.env = before;
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  const tools = join(dir, 'engineering', 'tools');
  const plugin = join(dir, 'engineering', 'plugins', 'expert');
  mkdirSync(tools, { recursive: true });
  for (const file of ['mode_gate.py', 'workflow_gate.py']) writeFileSync(join(tools, file), '');
  cpSync(new URL('../lib', import.meta.url), join(plugin, 'lib'), {
    recursive: true, filter: file => !file.endsWith('.jsonl')
  });
  cpSync(new URL('../package.json', import.meta.url), join(plugin, 'package.json'));
  process.chdir(dir);
  process.env.USERPROFILE = process.env.HOME = process.env.DSH_HOME = join(dir, 'profile');
  for (const key of ['DSH_STATE_DIR','DSH_ENGINEERING_ROOT','DSH_SEVEN_STAGE_WORKFLOW_FILE','DSH_SEVEN_STAGE_STATE_DIR']) {
    delete process.env[key];
  }
  const { install, resolvePaths, activeExpertCards, activeSevenStage } =
    await import(pathToFileURL(join(plugin, 'lib', 'index.js')));
  const workflowFile = join(tools, 'workflow_state.json');
  const stateFile = join(tools, 'seven_stage', 'task.expert.json');
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.deepEqual(resolvePaths(), { workflowFile, stateDir: join(tools, 'seven_stage'), workflowFileExists: false });
  const messages = [{ id:'raw', role:'user', source:{kind:'user'}, content:[{type:'text', text:'夹具方案'}] }];
  const prompts = [], alerts = [], hooks = {}, agents = new Map();
  const root = { session:{ id:'root', deriveMessages:() => messages }, steer:m => alerts.push(m) };
  agents.set('root', root);
  let tool, worker;
  const dispose = install({ agents, tools:{ register:x => { tool = x; } }, on:(k,f) => { hooks[k] = f; },
    engineeringStepMemory:{ activate(){}, supply(){}, close(){} },
    subagents:{
      startActivation({childId}) {
        worker = { session:{id:childId,header:{parentSession:'root'}}, status:'running',
          followup:m => { prompts.push(m); worker.status = 'running'; } };
        agents.set(childId, worker);
        hooks['agent/created']({agent:worker});
        return { childId };
      },
      prompt(req) { prompts.push(req); }
    }
  }, {}, x => x);
  const wf = { task_id:'task', analysis_engine:'seven_v03', seven_stage_root_session_id:'root' };
  const call = async (action, body, agent = root) => JSON.parse((await tool.execute({
    taskId:'task', action, dataJson:JSON.stringify(body), ...(agent === root ? {} : state().active.identity)
  }, { agent })).text);
  assert.equal(activeExpertCards(root), null);
  writeFileSync(workflowFile, JSON.stringify(wf));
  assert.equal(resolvePaths().workflowFile, workflowFile);
  assert.equal((await call('start')).active.stepId, '1.1');
  assert.equal(activeExpertCards(root), true);
  assert.equal(activeSevenStage(worker), true);
  assert.equal(activeExpertCards({session:{id:'task'}}), null);
  writeFileSync(workflowFile, JSON.stringify({...wf, task_id:'next'}));
  assert.equal(activeExpertCards(root), null);
  writeFileSync(workflowFile, JSON.stringify(wf));

  // 等待提问与正常补发不占用中断预算，等待期间旧的 idle 事件也不得导致二次唤醒。
  const requested = await call('request', {group:'functions', fields:[
    {key:'purpose', unit:'text', question:'用途？', options:['定位','夹紧']}
  ]}, worker);
  assert.equal(requested.phase, 'blocked');
  worker.status = 'idle';
  hooks['agent/status']({agent:worker,status:'idle'});
  hooks['agent/turn-stopping']({agent:worker});
  await delay(15);
  const questions = (await call('dispatch')).question.items;
  assert.equal(prompts.length, 0);
  messages.push({role:'assistant',content:[{type:'tool-call',name:'ask_user_question',id:'ask',arguments:{questions}}]},
    {role:'tool',id:'answer',toolCallId:'ask',source:{kind:'tool',callId:'ask'},content:[
      {type:'text', text:JSON.stringify({answers:[{id:questions[0].id,selected:['定位']}]})}
    ]});
  assert.equal((await call('capture',{messageId:'answer'})).phase, 'solving');
  await call('status');
  assert.equal(prompts.length, 1);
  assert.equal(state().abandonRetries, undefined);

  const initial = state(), alertsBefore = alerts.length;
  for (let i = 1; i <= 6; i++) {
    worker.status = 'idle';
    const status = await call('status');
    assert.equal(state().abandonRetries, Math.min(i, 3));
    if (i > 3) assert.match(status.lastError, /WORKER_TURN_ABORTED/);
    else await call('dispatch'); // 正常 running 不重置计数
  }
  assert.equal(prompts.length, 4);
  assert.equal(alerts.length, alertsBefore + 1, '超限只通知主对话一次');
  writeFileSync(stateFile, JSON.stringify(initial));
  worker.status = 'running';
  worker.lastTurnEnd = {reason:{kind:'aborted'}};
  await call('dispatch');
  delete worker.lastTurnEnd;
  agents.delete(worker.session.id);
  await call('status');
  agents.set(worker.session.id, worker);
  hooks['agent/turn-stopping']({agent:worker});
  await delay(15);
  assert.equal(state().abandonRetries, 3);
  worker.status = 'idle';
  assert.match((await call('status')).lastError, /WORKER_TURN_ABORTED/);
  assert.equal(prompts.length, 7);
  assert.equal((await call('submit', {
    parameters:{functions:['定位'],boundaries:['夹具'],operatingConditions:['室内'],acceptance:['定位稳定'],depth:'方案'},
    calculations:'核对基线', basis:['已确认条件'], unresolved:[], checks:[]
  }, worker)).phase, 'closing');
  assert.equal(state().abandonRetries, undefined);
  assert.equal((await call('status')).phase, 'startup_review');
  assert.equal(prompts.length, 7);
  writeFileSync(stateFile, JSON.stringify({...initial,phase:'approved'}));
  assert.equal(activeExpertCards(worker), null);
  writeFileSync(stateFile, JSON.stringify(initial));
  dispose();
  assert.equal(activeExpertCards(root), null);
});
