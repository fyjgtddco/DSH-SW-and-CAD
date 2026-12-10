import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { install } from '../lib/index.js';
import { steps } from '../lib/flow.js';
import { legacyMapping } from '../lib/expert-mapping.js';
import { projectEngineeringWorkflow } from '../../dsh-engineering-ui/lib/run-log/run-log-route.mjs';

assert.deepEqual(Object.keys(legacyMapping).sort(), steps.map(s=>s.id).sort());
const dir=mkdtempSync(join(tmpdir(),'expert-cards-'));
try {
  const taskId='job', workflowFile=join(dir,'workflow.json'), templates=join(dir,'cards.json');
  writeFileSync(workflowFile,JSON.stringify({task_id:taskId,seven_stage_root_session_id:'root',analysis_engine:'seven_v03'}));
  const template=(id, inputs, outputs, dependencies=[])=>({
    id, revision:'1', appliesTo:['fixture'], role:'design', problem:id, method:'Test method',
    source:'Fixture only', review:{status:'approved',reviewer:'fixture-reviewer',author:'fixture-author'},
    checks:[{id:'check', criterion:'Fixture criterion',legacySteps:['6.4']}],
    inputs, outputs, dependencies
  });
  writeFileSync(templates,JSON.stringify([
    template('size',[{key:'load',unit:'N',question:'What load?'}],[{key:'diameter',unit:'mm'}]),
    template('fit',[],[{key:'clearance',unit:'mm'}],[{cardId:'size',field:'diameter',unit:'mm'}]),
    template('parts',[],[{key:'partInterface',unit:'text'}])
  ]));
  const tools=new Map(), events=[], rootMessages=[{id:'request',role:'user',source:{kind:'user'},
    content:[{type:'text',text:'Fixture. load=20'}]}];
  const root={session:{id:'root',deriveMessages:()=>rootMessages}};
  const child={session:{id:'worker',header:{parentSession:'root'},snapshotEvents:()=>[]}};
  const memoryFile=new URL('../../dsh-engineering-memory-guarded/lib/step-memory.js',import.meta.url);
  const real=existsSync(memoryFile) ? (await import(memoryFile)).createStepMemory({
    sessionPersistence:{locate:()=>({path:join(dir,'worker.jsonl')})},sessions:{get:()=>child.session}
  }) : null;
  const hooks={};
  install({tools:{register:t=>tools.set(t.name,t),guard(){}},
    agents:{get:id=>id==='root' ? root : id===child.session.id ? child : undefined},
    subagents:{
      async startActivation(spec) {
        child.session.id=spec.childId;
        hooks['agent/created']({agent:child});
        assert.equal(events.at(-1)[1].stepId,'1.1','the native worker receives 1.1 at creation');
        return {childId:spec.childId,result:Promise.resolve()};
      },
      listDescendants(){},prompt:async()=>{}
    },on:(event,f)=>{hooks[event]=f;},
    engineeringStepMemory:{
      enroll:agent=>real?.enroll(agent),
      activate:(agent,envelope)=>{real?.activate(agent,envelope); events.push(['open',envelope]);},
      close:async (_agent,identity,receipt)=>{
        const result=JSON.parse(readFileSync(receipt.result.path,'utf8'));
        const record=JSON.parse(readFileSync(receipt.calculations.path,'utf8'));
        assert.deepEqual(result.identity,identity);
        assert.deepEqual(record.identity,identity);
        events.push(['close',identity]);
        if (identity.stepId==='2.1' && events.filter(e=>e[0]==='close' && e[1].stepId==='2.1').length===1)
          throw Error('fixture close failure');
        real?.close(_agent,identity,receipt);
      }
    }
  },{stateDir:dir,workflowFile,expertTemplates:templates},x=>x);
  const tool=tools.get('engineering_analysis_step');
  assert.ok(tool,'host registers the expert-card entry point');
  const call=async (agent,action,identity={},data={})=>JSON.parse((await tool.execute({
    taskId,action,...identity,dataJson:JSON.stringify(data)
  },{agent,signal:new AbortController().signal})).text);
  function reply(question, selected, custom) {
    const callId='call-'+question.id, id='answer-'+question.id;
    rootMessages.push({role:'assistant',content:[{type:'tool-call',id:callId,name:'ask_user_question',
      arguments:{questions:[{...question,options:question.options??[]}]}}]},
    {id,role:'tool',toolCallId:callId,source:{kind:'tool',callId},content:[{type:'text',
      text:JSON.stringify({answers:[{id:question.id,selected,custom}]})}]});
    return id;
  }
  let start=await call(root,'start',{},{
    machineType:'fixture', requirementMessageId:'request', boundary:'fixture boundary',depth:'CAD',
    operatingConditions:'fixture condition'
  });
  assert.equal(start.phase,'solving',JSON.stringify(start));
  const identityOf=e=>Object.fromEntries(['taskId','cardId','stepId','baselineVersion'].map(k=>[k,e[k]]));
  const baseline=identityOf(events[0][1]);
  assert.equal(baseline.stepId,'1.1');
  const payload=(parameters)=>({parameters,checks:[{id:'check',passed:true,evidence:'evaluated fixture'}],
    calculations:'fixture calculation',basis:['fixture'],unresolved:[]});
  assert.equal((await call(child,'submit',baseline,payload({assessment:'fixture baseline'}))).phase,'closing');
  assert.equal(events.length,1,'submit returns before memory close');
  start=await call(root,'dispatch');
  assert.equal(start.phase,'startup_review',JSON.stringify(start));
  events.length=0;
  const question=start.question.items[0];
  const wrong=await call(root,'capture',{}, {messageId:'request',selected:['size','fit','parts']});
  assert.equal(wrong.ok,false);
  const planned=await call(root,'capture',{}, {messageId:reply(question,[],JSON.stringify(['size','fit','parts']))});
  assert.equal(planned.phase,'blocked',JSON.stringify(planned));
  const load=planned.question.items[0];
  const running=await call(root,'capture',{}, {messageId:reply(load,[],'20 N')});
  assert.equal(running.phase,'solving',JSON.stringify(running));
  const identity=identityOf(events[0][1]);
  const current=await call(child,'read',identity);
  assert.equal(current.packet.inputs.load.value,20);
  assert.equal((await call(child,'read',{...identity,stepId:'2.9'})).ok,false);
  const archiveDir=join(dir,taskId+'.expert-records');
  renameSync(archiveDir,archiveDir+'.backup');
  writeFileSync(archiveDir,'file blocks archive directory creation');
  assert.equal((await call(child,'submit',identity,payload({diameter:{value:5,unit:'mm'}}))).ok,false);
  assert.equal((await call(child,'read',identity)).ok,true,'archive write failure leaves the same step active');
  assert.deepEqual(events.map(e=>e[0]),['open']);
  rmSync(archiveDir);
  renameSync(archiveDir+'.backup',archiveDir);
  const saved=await call(child,'submit',identity,payload({diameter:{value:5,unit:'mm'}}));
  assert.equal(saved.phase,'closing',JSON.stringify(saved));
  assert.deepEqual(events.map(e=>e[0]),['open']);
  assert.equal((await call(root,'dispatch')).phase,'closing');
  const resumed=await call(root,'dispatch');
  assert.equal(resumed.phase,'solving',JSON.stringify(resumed));
  assert.deepEqual(events.map(e=>e[0]),['open','close','close','open']);
  assert.equal(events[3][1].dependencies[0].value,5);
  assert.equal(events[3][1].dependencies[0].source.baselineVersion,'1');
  assert.equal((await call(child,'read',identity)).ok,false);
  const fit=identityOf(events[3][1]);
  await call(child,'submit',fit,payload({clearance:{value:0.1,unit:'mm'}}));
  await call(root,'dispatch');
  const parts=identityOf(events.at(-1)[1]);
  await call(child,'submit',parts,payload({partInterface:{value:'fixture mounting face',unit:'text'}}));
  await call(root,'dispatch');
  const assembly=identityOf(events.at(-1)[1]);
  assert.equal(assembly.cardId,'dsh-cad-handoff');
  assert.equal(events.at(-1)[1].dependencies.length,3);
  const cadSpec={parts:[{id:'base',geometry:'rectangular plate',materialOrModel:'6061',
    dimensions:[{name:'width',value:10,unit:'mm',basis:'fixture dimension'}]}],
    placement:[{part:'base',to:'ground',datum:'top surface',position_mm:[0,0,0],rotation_deg:[0,0,0]}]};
  await call(child,'submit',assembly,{...payload({cadSpec:{value:cadSpec,unit:'1'}}),
    checks:[{id:'real-geometry',passed:true,evidence:'fixture dimensions'}]});
  await call(root,'dispatch');
  function gate(expected) {
    const code='import sys; sys.path.insert(0,sys.argv[1]); from seven_stage_gate import read_design; r=read_design("job","root"); print(r); assert r["ok"] is (sys.argv[2]=="true")';
    const result=spawnSync('python',['-B','-c',code,new URL('../../../tools/',import.meta.url).pathname.replace(/^\/(?=[A-Z]:)/i,''),String(expected)],
      {env:{...process.env,DSH_SEVEN_STAGE_STATE_DIR:dir,PYTHONIOENCODING:'utf8'},encoding:'utf8'});
    assert.equal(result.status,0,result.error?.message || result.stdout+result.stderr);
  }
  gate(false);
  const project=()=>projectEngineeringWorkflow(null,JSON.parse(readFileSync(join(dir,'job.expert.json'),'utf8')));
  let review=await call(root,'review',{}, {rooms:[{name:'base room',type:'structural',parts:['base'],why:'fixture'}]});
  assert.equal(review.phase,'final_review',JSON.stringify(review));
  assert.deepEqual(project().stages.map(s=>s.title),['开工审核','按卡求解','人工审核']);
  assert.equal(project().stages[2].steps[0].status,'waiting');
  const approve=await call(root,'capture',{}, {messageId:reply(review.question.items[0],['批准'])});
  assert.equal(approve.phase,'approved',JSON.stringify(approve));
  assert.equal(project().stages[2].steps[0].status,'complete');
  gate(true);
  const revise=await call(root,'revise',{}, {keys:['load']});
  gate(false);
  const rerun=await call(root,'capture',{}, {messageId:reply(revise.question.items[0],[],'25 N')});
  assert.equal(rerun.phase,'solving',JSON.stringify(rerun));
  assert.equal(rerun.completed,1,'unaffected parts card was retained');
  assert.equal(events.at(-1)[1].baselineVersion,'2');
  console.log('Expert card host flow verified');
  if (real) console.log('Analysis receipts verified by real step-memory service');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
