import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { createRunControl } from '../lib/run-control.js';
const python=spawnSync('python',['-c','import sys;print(sys.executable)'],{encoding:'utf8'}).stdout.trim();
import { fileURLToPath } from 'node:url';
const mod = await import('../lib/webots.js').catch(() => ({}));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 's07-host-'));
const env = { DSH_STATE_DIR: temp, DSH_HOME: temp, DSH_ENGINEERING_ROOT: temp };
const agent = { id: 'child-1', preset: 'engineering' };
const ctx = { agents: { get: id => id === agent.id ? agent : undefined } };
const options = { env, findToolsDir: () => temp, presetOf: a => a.preset };
function state(task = 'task-1', room = '结构件', owner = 'child-1') {
 fs.writeFileSync(path.join(temp, 'workflow_state.json'), JSON.stringify({ task_id: task }));
 fs.writeFileSync(path.join(temp, 'mode_state.json'), JSON.stringify({ rooms: { [room]: { active: true, task_id: task } }, subagents: { [room]: { id: owner } } }));
}
function resolve() { assert.equal(typeof mod.resolveWebotsContext, 'function', 'host adapter is missing'); return mod.resolveWebotsContext(ctx, agent, options); }
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
test('real live room binding yields deterministic context without touching SW', () => {
 state(); const c = resolve();
 assert.equal(c.task_id, 'task-1'); assert.equal(c.room_label, '结构件');
 assert.equal(c.room_id, 'room-' + crypto.createHash('sha256').update('结构件').digest('hex'));
 assert.equal(c.state_dir, fs.realpathSync(temp));
});
const root = { id: 'main', preset: 'engineering', session: { id: 'root-1' } };
const directCtx = { agents: { get: id => id === root.id ? root : undefined, roots: () => [root] } };
function directState(task_mode, workflow = {}, mode = {}) {
 fs.writeFileSync(path.join(temp, 'workflow_state.json'), JSON.stringify({task_id:'task-1',task_mode,
   step:'direct_modeling',seven_stage_root_session_id:'root-1',work_dir:temp,...workflow}));
 fs.writeFileSync(path.join(temp, 'mode_state.json'), JSON.stringify({task_id:'task-1',mode:task_mode,...mode}));
}
test('only the live owner of an active same-mode direct task gets the main modeling room', () => {
 const read=()=>mod.resolveWebotsContext(directCtx,root,options);
 for (const mode of ['1','3']) {
   directState(mode);
   assert.deepEqual(read(), {task_id:'task-1',state_dir:fs.realpathSync(temp),room_label:'主会话建模',
     room_id:'room-'+crypto.createHash('sha256').update('主会话建模').digest('hex')});
 }
 for (const args of [[1], ['2'], ['3',{step:'finished'}], ['1',{seven_stage_root_session_id:'other'}],
   ['1',{}, {task_id:'old'}], ['3',{}, {mode:'1'}]]) {
   directState(...args); assert.throws(read);
 }
 directState('1');
 assert.throws(()=>mod.resolveWebotsContext({agents:{...directCtx.agents,roots:()=>[]}},root,options));
});
test('mode 3 with a supplied plan binds Webots to the assigned child only', () => {
 const setup = (step, owner, ok = true) => directState('3', {step,requires_subagent:true,monitor_plan:{ok}}, {requires_subagent:true,
   rooms:{支撑:{active:true,task_id:'task-1'}}, subagents:{支撑:{id:owner}}});
 setup('direct_planning',agent.id);
 assert.throws(resolve);
 setup('user_selected',agent.id,false);
 assert.throws(resolve);
 setup('user_selected',agent.id);
 assert.equal(resolve().room_label,'支撑');
 assert.throws(()=>mod.resolveWebotsContext(directCtx,root,options));
 setup('user_selected','other');
 assert.throws(resolve);
});
test('simulation switch and same-room FEA evidence gate execution, never ownership checks, reads or stops', () => {
 for (const mode of ['1','2','3']) {
   const direct=mode!=='2', caller=direct?root:agent, host=direct?directCtx:ctx;
   const setup=enabled=>{
     if (direct) return directState(mode,{simulation_enabled:enabled});
     state();
     fs.writeFileSync(path.join(temp,'workflow_state.json'), JSON.stringify({task_id:'task-1',
       task_mode:'2',work_dir:temp,simulation_enabled:enabled}));
   };
   setup(false);
   const {task_id,room_id}=mod.resolveWebotsContext(host,caller,options);
   const guard=mod.webotsGuard(host,options);
   const call=(name,owner={})=>guard({name:'mcp__webots__sim_'+name,arguments:{task_id,room_id,...owner},agent:caller});
   const file=path.join(temp,'reports',room_id+'.simulation.json');
   fs.mkdirSync(path.dirname(file),{recursive:true});
   assert.match(call('launch'),/^SIMULATION_DISABLED/);
   for (const enabled of [false,true]) {
     setup(enabled);
     for (const op of ['status','job','field','scene','devices','report','evidence','attribute','shutdown','cancel']) {
       assert.equal(call(op),undefined);
       assert.match(call(op,{task_id:'foreign'}),/CONTEXT/);
     }
   }
   for (const op of ['launch','motor','step','convert','reset','screenshot','contacts','sensor']) assert.match(call(op),/^FEA_FIRST/);
   const part_path=path.join(temp,'test.SLDPRT');
   fs.writeFileSync(part_path,'part fixture');
   const part_mtime_ns=Number(fs.statSync(part_path,{bigint:true}).mtimeNs);
   for (const patch of [{task_id:'foreign'},{room_id:'foreign'},{webots_eligible:'true'},
     {part_mtime_ns:0},{status:'FAIL'},{fatigue:'FAIL'},{}]) {
     fs.writeFileSync(file,JSON.stringify({task_id,room_id,webots_eligible:true,part_path,part_mtime_ns,...patch}));
     if (Object.keys(patch).length) assert.match(call('step'),/^FEA_FIRST/);
     else assert.equal(call('step'),undefined);
   }
   setup(false); assert.match(call('step'),/^SIMULATION_DISABLED/);
   fs.unlinkSync(file);
   setup(undefined); assert.equal(call('step'),undefined);
 }
});
test('context reads live task and rejects stale, duplicate, missing and forged identities', () => {
 state('task-2'); assert.equal(resolve().task_id, 'task-2');
 state('task-1', 'room-1', 'other'); assert.throws(resolve);
 state(); const ms = JSON.parse(fs.readFileSync(path.join(temp,'mode_state.json'))); ms.rooms['room-2']={active:true,task_id:'task-1'}; ms.subagents['room-2']={id:agent.id}; fs.writeFileSync(path.join(temp,'mode_state.json'),JSON.stringify(ms)); assert.throws(resolve);
 state(); const wf=path.join(temp,'workflow_state.json'); fs.writeFileSync(wf,JSON.stringify({task_id:'changed'})); assert.throws(resolve);
 state(); assert.throws(() => mod.resolveWebotsContext(ctx, {...agent}, options));
 agent.preset='default'; assert.throws(resolve); agent.preset='engineering';
});
test('explicit missing or mismatched state refuses installation fallback', () => {
 state(); resolve();
 assert.throws(() => mod.resolveWebotsContext(ctx,agent,{...options,env:{...env,DSH_STATE_DIR:path.join(temp,'missing')}}));
 assert.throws(() => mod.resolveWebotsContext(ctx,agent,{...options,findToolsDir:()=>path.dirname(temp)}));
});
test('guard rejects other contexts on all namespaced tools and leaves SW tools alone', () => {
 state('task-1','room-1'); resolve(); assert.equal(typeof mod.webotsGuard,'function');
 const guard=mod.webotsGuard(ctx,options);
 assert.equal(guard({name:'sw-tool',arguments:{},agent}),undefined);
 assert.equal(guard({name:'mcp__webots__sim_status',arguments:{task_id:'task-1',room_id:'room-'+crypto.createHash('sha256').update('room-1').digest('hex')},agent}),undefined);
 assert.match(guard({name:'mcp__webots__sim_step',arguments:{task_id:'task-2',room_id:'room-'+crypto.createHash('sha256').update('room-1').digest('hex')},agent}),/CONTEXT/);
 assert.match(guard({name:'mcp__webots__sim_status',arguments:{task_id:'task-1',room_id:'room-'+crypto.createHash('sha256').update('room-1').digest('hex')}}),/CONTEXT/);
});
test('read-only routes derive ownership, apply wrapper and preserve unavailable status', async () => {
 state('task-1','room-1'); resolve(); assert.equal(typeof mod.installWebots,'function');
 const routes=new Map(); let guard; let wrapped=0;
 const c={...ctx,tools:{guard(fn){guard=fn;return ()=>{};}},webServer:{register(r){routes.set(r.path,r);return ()=>{};}}};
 const cleanup=mod.installWebots(c,{...options,guardRoute:r=>{wrapped++;return r;},send:(res,status,body)=>Object.assign(res,{status,body}),queryOf:req=>new URL(req.url,'http://localhost').searchParams});
 assert.equal(wrapped,4); assert.equal(typeof guard,'function');
 const call=async (route,url,method='GET')=>{const res={};await routes.get('/dsh-engineering-ui/'+route).handler({url,method},res);return res;};
 let r=await call('webots-context','/?sessionId=child-1'); assert.equal(r.status,200);assert.equal(r.body.core_ready,false);assert.equal(r.body.error_code,'RUNTIME_NOT_READY'); assert.equal(r.body.job_state,'NEW');
 r=await call('webots-context','/?sessionId=unknown');assert.equal(r.status,403);
 r=await call('webots-context','/?sessionId=child-1','POST');assert.equal(r.status,405);
 r=await call('webots-report','/?sessionId=child-1&task_id=forged&run_id=run-1&report_type=experiment_report');assert.equal(r.status,400);
 r=await call('webots-report','/?sessionId=child-1&run_id=../escape&report_type=experiment_report');assert.equal(r.status,400);
 r=await call('webots-evidence','/?sessionId=child-1&run_id=run-1&limit=99999999');assert.equal(r.status,400);
 cleanup();
});

test('ASCII names cannot impersonate a non-ASCII room identity',()=>{
 state('task-1','结构件');const first=resolve().room_id;
 state('task-1',first);const second=resolve().room_id;assert.notEqual(second,first);
});
test('a slow read subprocess does not block host context queries',async()=>{
 state('task-1','room-1'); const tools=path.join(temp,'engineering','tools');const pkg=path.join(tools,'webots_mcp');fs.mkdirSync(pkg,{recursive:true});
 fs.writeFileSync(path.join(pkg,'__init__.py'),'');fs.writeFileSync(path.join(pkg,'host.py'),'import time,json\ntime.sleep(0.3)\nprint(json.dumps({"ok":True,"data":{"fixture":"slow-reader"}}))');
 const routes=new Map();const c={...ctx,tools:{guard:()=>()=>{}},webServer:{register:r=>{routes.set(r.path,r);return ()=>{};}}};
 const dispose=mod.installWebots(c,{...options,env:{...env,DSH_WEBOTS_PYTHON:python,DSH_ENGINEERING_ROOT:path.dirname(tools)},guardRoute:r=>r,send:(res,status,body)=>Object.assign(res,{status,body}),queryOf:req=>new URL(req.url,'http://localhost').searchParams});
 const response={};let finished=false;
 const reading=routes.get('/dsh-engineering-ui/webots-report').handler({method:'GET',url:'/?sessionId=child-1&run_id=run-1&report_type=experiment_report'},response).then(()=>{finished=true;});
 await new Promise(resolve=>setTimeout(resolve,30));
 const status={};await routes.get('/dsh-engineering-ui/webots-context').handler({method:'GET',url:'/?sessionId=child-1'},status);
 assert.equal(finished,false,'slow reader blocked the host');assert.equal(status.status,200);await reading;assert.equal(response.status,200);assert.equal(response.body.data.fixture,'slow-reader');dispose();
});

test('actual host apply keeps connection and read-only routes available without MCP',async()=>{
 state('task-1','room-1');const routes=new Map();const guards=[];const hooks=new Map();
 const ctx2={...ctx,webServer:{register:r=>{routes.set(r.path,r);return ()=>{};}},tools:{guard:fn=>{guards.push(fn);return ()=>{};}},on:(name,fn)=>{hooks.set(name,fn);return ()=>{};},get:()=>undefined,inject:()=>()=>{}};
 const source=fs.readFileSync(process.env.DSH_S07_HOST_SOURCE || new URL('../lib/index.js',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export /gm,'');
 // ── 【2026-11-16 修复】上面把 index.js 的 import 整行剥掉再丢进 vm，
 //   于是 import 进来的绑定（memoryPageRoute）在沙箱里不存在 →
 //   "ReferenceError: memoryPageRoute is not defined"，整个用例长期红着。
 //   它守的恰恰是"宿主半能否真正装配"，红了就等于这道门失效。
 //   这里按同样签名补成沙箱桩（只求能装配能起路由，页面表逻辑另有独立用例）。
 const memoryPageRoute=(guardWrap)=>guardWrap({kind:'exact',path:'/dsh-engineering-ui/page-table',handler:async()=>{}});
 // 其余被剥掉的相对 import 同样要补桩，否则还是"跑到哪行崩哪行"
 // （实测依次崩在 memoryPageRoute → installMemoryTrace → …）。
 // 这些模块各有独立用例，这里只求"宿主半装配得起来、路由起得来"。
 const installMemoryTrace=()=>()=>{};
 const installJobWaitGuard=()=>()=>{};
 const MonitorBridge=class{};
 // 【2026-11-26】诊断日志路由：import 被整行剥掉后同样要补桩，
 //   否则 apply() 跑到 createMonitorLogHandler(...) 就 ReferenceError。
 //   该路由的正确性由 test/monitor-log.test.mjs 独立覆盖。
 const createMonitorLogHandler=()=>async()=>{};
 // 【2026-11-26】分析运行日志路由（另路接入）同样被剥掉 import，也要补桩：
 //   /run-log 及其两块静态资源的路由逻辑由 run-log 面板自己的用例覆盖。
 const createRunLogHandler=()=>async()=>{};
 const createRunLogAssetHandler=()=>async()=>{};
 // 【2026-12-11】工程插件目录路由（/engineering-plugins）同样被剥掉 import，
 //   必须补桩，否则 apply() 跑到 createEngineeringCatalogHandler(...) 就
 //   ReferenceError，整个「宿主半能否装配」的用例跟着红。
 //   该路由的正确性由 test/engineering-catalog.test.mjs 独立覆盖。
 const createEngineeringCatalogHandler=()=>async()=>{};
 // 目录数据也是被剥掉的 import（import * as engineeringCatalog），同样补桩。
 const engineeringCatalog={CATALOG:[],STAGES:[],resolveCatalog:()=>[],summarize:()=>({})};
 // 【2026-12-18】专家卡路由的 import 同样被剥掉，补桩；其正确性由 expert-cards.test.mjs 覆盖。
 const createExpertCardsHandler=()=>async()=>{};
 // 【2026-12-19】首次启动弹窗控制器 import 被剥掉，补桩；其正确性由 first-run 测试覆盖。
 const createFirstRunController=()=>({handle:async()=>{},status:()=>({}),startInstall:()=>{},publicJob:()=>({})});
 const resolvePackageRoot=()=>null;
 const resolveBundledToolsDir=()=>null;
 const resolveBundledSkillsDir=()=>null;
 const CARD_PACKAGE='dsh-sw-and-cad-card';
 const CARD_REGISTRY='https://registry.npmmirror.com';
 const CONFIG_NAME='sw_monitor.json';
 const classifyModelError=e=>({kind:'unknown',message:String(e&&e.message||e)});
 const backoffMsOf=()=>0;
 const hasStandaloneMarker=()=>false;
 const collectWaitingEvidence=()=>[];
 const turnGuardIsAnalystAgent=()=>false;
 const readAnalystSessionId=()=>null;
 const latestContextWindow=()=>null;
 const memGuardEnabled=()=>false;
 const maxActiveSubagents=()=>4;
 const reclaimThresholdPct=()=>85;
 const reclaimIntervalMs=()=>60000;
 const evaluateConcurrency=()=>({ok:true});
 const countOccupiedChildren=()=>0;
 const memorySnapshot=()=>({});
 const createReclaimer=()=>()=>{};
 const sandbox={fs,path,os,crypto,spawnSync,installWebots:mod.installWebots,agentPresets:{},memoryPageRoute,
  installMemoryTrace,installJobWaitGuard,MonitorBridge,CONFIG_NAME,classifyModelError,backoffMsOf,
  hasStandaloneMarker,collectWaitingEvidence,turnGuardIsAnalystAgent,readAnalystSessionId,latestContextWindow,
  memGuardEnabled,maxActiveSubagents,reclaimThresholdPct,reclaimIntervalMs,evaluateConcurrency,
  countOccupiedChildren,memorySnapshot,createReclaimer,createMonitorLogHandler,
  createRunLogHandler,createRunLogAssetHandler,createRunControl,createEngineeringCatalogHandler,engineeringCatalog,
  createExpertCardsHandler,createFirstRunController,resolvePackageRoot,resolveBundledToolsDir,resolveBundledSkillsDir,CARD_PACKAGE,CARD_REGISTRY,
  childRunMonitor:()=>({dispose(){}}),monitorService:()=>({}),
  DefenseSigner:class{writeRuntime(){}startGuard(){}stopGuard(){}},process:{env:{...env},platform:process.platform,cwd:()=>temp},console:{log(){},warn(){},error(){}},setTimeout:()=>0,clearTimeout(){},setInterval:()=>0,clearInterval(){},URL,URLSearchParams};
 vm.runInNewContext(source+'\nthis.boot=apply;',sandbox);const dispose=sandbox.boot(ctx2);
 assert.ok(routes.has('/dsh-engineering-ui/conn-state'));assert.ok(routes.has('/dsh-engineering-ui/webots-context'),'host did not install Webots routes');assert.equal(guards.length,1);
 let body;const res={setHeader(){},end:text=>{body=JSON.parse(text);}};
 await routes.get('/dsh-engineering-ui/webots-context').handler({method:'GET',url:'/?sessionId=child-1'},res);
 assert.equal(body.ok,true);assert.equal(body.core_ready,false);assert.equal(body.error_code,'RUNTIME_NOT_READY');
 const forbidden={setHeader(){},end:text=>{body=JSON.parse(text);}};
 await routes.get('/dsh-engineering-ui/webots-context').handler({method:'GET',url:'/?sessionId=child-1',headers:{origin:'https://evil.example'}},forbidden);assert.equal(forbidden.statusCode,403);
 dispose();
});

test('a binding revoked while reading cannot return the old owner data',async()=>{
 state('task-1','room-1');const tools=path.join(temp,'revoked','tools');const pkg=path.join(tools,'webots_mcp');fs.mkdirSync(pkg,{recursive:true});
 fs.writeFileSync(path.join(pkg,'__init__.py'),'');fs.writeFileSync(path.join(pkg,'host.py'),'import time,json\ntime.sleep(0.3)\nprint(json.dumps({"ok":True,"data":{"private":"old task"}}))');
 const routes=new Map();const c={...ctx,tools:{guard:()=>()=>{}},webServer:{register:r=>{routes.set(r.path,r);return ()=>{};}}};
 const dispose=mod.installWebots(c,{...options,env:{...env,DSH_WEBOTS_PYTHON:python,DSH_ENGINEERING_ROOT:path.dirname(tools)},guardRoute:r=>r,send:(res,status,body)=>Object.assign(res,{status,body}),queryOf:req=>new URL(req.url,'http://localhost').searchParams});
 const response={};const pending=routes.get('/dsh-engineering-ui/webots-report').handler({method:'GET',url:'/?sessionId=child-1&run_id=run-1&report_type=experiment_report'},response);
 state('task-2','room-1');await pending;assert.equal(response.status,403);assert.equal(response.body.error_code,'CONTEXT_UNAVAILABLE');assert.equal(response.body.data,undefined);dispose();
});
test('host route reads real owned S04 reports and UTF8 pages without upgrading fixture evidence',async()=>{
 state('task-real','room-real');const tools=fileURLToPath(new URL('../../../tools/',import.meta.url));
 const room='room-'+crypto.createHash('sha256').update('room-real').digest('hex');
 const readerEnv={...process.env,...env,DSH_WEBOTS_PYTHON:python,DSH_ENGINEERING_ROOT:path.dirname(tools.replace(/[\\/]$/,'')),PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1'};
 const script='import os;from pathlib import Path;from webots_mcp.evidence import EvidenceStore;'+
  's=EvidenceStore(Path(os.environ["DSH_STATE_DIR"]),task_id="task-real",room_id="'+room+'");'+
  's.write_report(s.new_report("experiment_report","run-real",provenance="synthetic",data={"issues":[{"evidence_level":"suspected","candidate_parts":["bolt1","bolt2"]}],"verdict":{"status":"unknown"}}));s.append_log("run-real","中文日志");'+
  'f=EvidenceStore(Path(os.environ["DSH_STATE_DIR"]),task_id="foreign",room_id="foreign");f.write_report(f.new_report("experiment_report","run-foreign",provenance="synthetic"))';
 const created=spawnSync(python,['-B','-c',script],{cwd:tools,env:readerEnv,encoding:'utf8'});assert.equal(created.status,0,created.stderr);
 const routes=new Map();const c={...ctx,tools:{guard:()=>()=>{}},webServer:{register:r=>{routes.set(r.path,r);return ()=>{};}}};
 const dispose=mod.installWebots(c,{...options,env:readerEnv,guardRoute:r=>r,send:(res,status,body)=>Object.assign(res,{status,body}),queryOf:req=>new URL(req.url,'http://localhost').searchParams});
 const call=async(kind,query)=>{const response={};await routes.get('/dsh-engineering-ui/webots-'+kind).handler({method:'GET',url:'/?sessionId=child-1&'+query},response);return response;};
 let response=await call('report','run_id=run-real&report_type=experiment_report');assert.equal(response.status,200);assert.equal(response.body.core_ready,false);assert.equal(response.body.data.provenance.kind,'synthetic');assert.equal(response.body.data.data.verdict.status,'unknown');assert.deepEqual(response.body.data.data.issues[0].candidate_parts,['bolt1','bolt2']);
 response=await call('evidence','run_id=run-real&limit=6');assert.equal(response.status,200);assert.equal(response.body.data.text,'中文');assert.equal(response.body.data.next_offset,6);
 response=await call('report','run_id=run-foreign&report_type=experiment_report');assert.equal(response.status,403);assert.equal(response.body.error_code,'OWNERSHIP_MISMATCH');assert.equal(response.body.data,undefined);dispose();
});

test('context projection is scoped, expires and never revives unconfigured core',async()=>{
 state('task-1','room-1');
 const routes=new Map(); const c={...ctx,tools:{guard(){return ()=>{};}},webServer:{register(r){routes.set(r.path,r);return ()=>{};}}};
 const cleanup=mod.installWebots(c,{...options,guardRoute:r=>r,send:(res,status,body)=>Object.assign(res,{status,body}),queryOf:req=>new URL(req.url,'http://localhost').searchParams});
 const call=async()=>{const res={};await routes.get('/dsh-engineering-ui/webots-context').handler({method:'GET',url:'/?sessionId=child-1'},res);return res.body;};
 const file=path.join(temp,'webots_state.json');
 const projection={schema_version:1,...resolve(),run_id:'run-1',session_generation:1,provenance:'real-webots',core_ready:true,stale:false,job_state:'READY',snapshot_at:new Date().toISOString(),valid_until:new Date(Date.now()+1500).toISOString(),sim_time:.032,completed_steps:1};
 fs.writeFileSync(file,JSON.stringify(projection)); assert.equal((await call()).core_ready,true);
 fs.writeFileSync(file,JSON.stringify({...projection,valid_until:new Date(0).toISOString()}));const stale=await call();assert.equal(stale.core_ready,false);assert.equal(stale.stale,true);
 fs.writeFileSync(file,JSON.stringify({...projection,room_id:'foreign'}));assert.equal((await call()).core_ready,false);
 fs.unlinkSync(file);cleanup();
});


