import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync,renameSync,mkdirSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';

const here=dirname(fileURLToPath(import.meta.url));
const installed=join(homedir(),'.dsh','profiles','desktop','node_modules');
const pkg=process.argv.includes('--installed') ? join(installed,'dsh-engineering-seven-stage') : join(here,'..');
const {install}=await import(pathToFileURL(join(pkg,'lib','index.js')));
const sibling=join(here,'../../dsh-engineering-memory-guarded/lib/step-memory.js');
const {createStepMemory}=await import(pathToFileURL(existsSync(sibling) && !process.argv.includes('--installed') ?
  sibling:join(installed,'dsh-engineering-memory-guarded','lib','step-memory.js')));
const tools=process.argv.includes('--installed') ? join(homedir(),'.dsh','.agent-presets','engineering','tools')
  : join(here,existsSync(join(here,'../../tools/expert_stage_gate.py'))?'../../tools':'../../../tools');
const trace=[];
async function run(sliding) {
  const dir=mkdtempSync(join(tmpdir(),'DSH-CARD-TEST-'));
  const store=join(dir,'isolated-cards');
  const prevStore=process.env.DSH_CARD_STORE_DIR;
  process.env.DSH_CARD_STORE_DIR=store;
  const enterprise=process.argv.includes('--enterprise');
  const {changeEnterprise,enterpriseInfo}=await import(pathToFileURL(join(pkg,'lib','card-library','enterprise.js')));
  const taskId='TEST-CARD-HOST';
  const path=join(dir,taskId+'.expert.json');
  const read=()=>JSON.parse(readFileSync(path,'utf8'));
  const workflowFile=join(dir,'workflow.json');
  writeFileSync(workflowFile,JSON.stringify({task_id:taskId,analysis_engine:'seven_v03',seven_stage_root_session_id:'root'}));
  const calls=[],hooks=new Map(),agents=new Map();
  const text='民用输送机齿轮怎么放？轴毂连接，不用平键，必须可拆，允许开槽，需要经常拆装，无液压装拆，装拆净空和表面条件均满足。';
  const messages=[{id:'TEST-source',role:'user',source:{kind:'user'},content:[{type:'text',text}]}];
  const make=(id,parent)=> {
    const a={session:{id,header:{id,parentSession:parent},snapshotEvents:()=>[],deriveMessages:()=>id==='root'?messages:[]},
      followup:()=>calls.push(id),steer:()=>calls.push('root')};
    agents.set(id,a);
    return a;
  };
  const root=make('root',null),planner=make('planner','root'),design=make('design','planner');
  make('review','planner');
  const memory=createStepMemory({sessions:{get:id=>agents.get(id)?.session},
    sessionPersistence:{locate:h=>({path:join(dir,h.id+'.jsonl')})}});
  let tool;
  const dispose=install({agents,engineeringStepMemory:memory,
    tools:{register:t=>{tool=t;}},on:(k,f)=>hooks.set(k,f),
    subagents:{startActivation(){throw Error('UNEXPECTED_AGENT');},prompt:async()=>{},listDescendants:async()=>[]}},
    {stateDir:dir,workflowFile},x=>x);
  const call=async (agent,action,data={},identity={})=>JSON.parse((await tool.execute(
    {taskId,action,...identity,dataJson:JSON.stringify(data)},{agent})).text);
  const reply=async (value,fake=false)=>{
    const questions=read().question.items,id='TEST-answer-'+messages.length,callId='TEST-ask-'+id;
    if (fake==='options') questions[0].options.reverse();
    messages.push({role:'assistant',content:[{type:'tool-call',name:fake===true?'other':'ask_user_question',id:callId,
      arguments:{questions}}]},{id,role:'tool',toolCallId:callId,source:{kind:'tool',callId},
      content:[{type:'text',text:JSON.stringify({answers:questions.map(q=>{
        // 审批/分支等选择题按给定选项点选；参数采集题（designIntake，值为按 key 的映射）走宿主「自定义」栏填写实际数值。
        const byChoice=q.options && (typeof value==='string' || value===true);
        return {id:q.id,selected:byChoice?[value]:[],custom:byChoice?'':(typeof value==='string'?value:value[q.key])};
      })})}]});
    return call(root,'capture',{messageId:id});
  };
  async function submit(parameters,extra={}) {
    const s=read(),a=s.active,worker=agents.get(a.worker);
    const projection=memory.project({sessionId:a.worker,previous_response_id:'OLD_RESPONSE',
      messages:[{role:'user',content:[{type:'text',text:'OLD_DIALOGUE'}]}],
      tools:[{name:'engineering_analysis_step'},{name:'ask_user_question'}]}).options;
    assert.doesNotMatch(JSON.stringify(projection.messages),/OLD_DIALOGUE|OLD_RESPONSE/);
    assert.deepEqual(projection.tools.map(t=>t.name),['engineering_analysis_step']);
    return call(worker,'submit',{parameters,checks:[{id:'check',passed:true,evidence:'TEST 独立回放'}],
      calculations:'TEST 校验本步对象与凭证',basis:['TEST 临时回放夹具'],recommendation:'TEST 保留拆卸空间',
      unresolved:[],...extra},a.identity);
  }
  async function finish(parameters,extra) {
    const a=read().active;
    const result=await submit(parameters,extra);
    assert.equal(result.phase,'closing',JSON.stringify(result));
    const s=read();
    assert.ok(s.pendingClose && !s.active);
    for (const file of Object.values(s.pendingClose.receipt)) {
      assert.deepEqual(JSON.parse(readFileSync(file.path,'utf8')).identity,a.identity);
    }
    trace.push({testOnly:true,case:sliding,role:a.role,...a.identity,archived:true,
      parameterBindings:s.results[a.identity.cardId]?.boundParameters});
    hooks.get('agent/turn-stopping')({agent:agents.get(a.worker)});
    await new Promise(resolve=>setTimeout(resolve,25));
    const next=await call(root,'status');
    assert.ok(next.ok && !next.lastError,JSON.stringify(next).slice(-500));
    return next;
  }
  const trialSource='FIXTURE-01 轴系试验图第 2 页 R3';
  // 所有面向用户的输入题都是选择题：document 给出候选证据编号，trialSource 必须是其中一个选项。
  const input={key:'document',unit:'text',question:'装配图编号、页码与版次？',options:['FIXTURE-01 轴系试验图第 2 页 R3','FIXTURE-02 轴系试验图第 1 页 R1']};
  const layout='V3-L01-003',hub='V3-L01-006';
  const methodId=sliding==='是'?'V2-E05-005':'V2-E07-001';
  const replace=version=>changeEnterprise(methodId,store,{action:'enterprise-apply',confirmed:true,
    baseRevision:enterpriseInfo(methodId,store).revision,card:{id:methodId,text:'临时夹具 · 数据版本 '+version,
    field:enterpriseInfo(methodId,store).candidate,title:'临时夹具',issuer:'本企业',version,doc:'FIXTURE-Q',
    clause:'4.1',scope:'回放夹具',until:'2099-01-01',evidence:'FIXTURE-01',change:'夹具工艺方案复核'}});
  function task(id,dep) {
    return {id,role:'design',problem:'核实 '+id,method:'按整卡逐项审查结构与约束',inputs:[input],
      outputs:[{key:id===layout?'position':id===hub?'travel':'faceWidth',unit:'mm'}],
      dependencies:dep?[{cardId:dep,field:'travel',unit:'mm'}]:[],
      checks:[{id:'check',criterion:'引用本步独立依据'}]};
  }
  const params={position:{value:35,unit:'mm'}};
  const bindings={position:{part:'gear',location:'齿宽中面',datum:'左轴承中心平面',meaning:'沿轴安装坐标',
    condition:'空载定位',source:trialSource,sourceVersion:'R3',evidenceKey:'document'}};
  try {
    if(enterprise)replace('R1');
    const start=await call(root,'start',{workers:{planner:'planner',design:'design',review:'review'}});
    assert.equal(start.active.stepId,'1.1');
    assert.ok(!read().cardPlan);
    const initial=await finish({functions:['传递扭矩'],boundaries:['可拆装'],operatingConditions:['室内连续运行'],
      acceptance:['核实装拆与配合'],depth:'TEST 模拟'});
    assert.equal(initial.question.kind,'startup');
    assert.equal((await reply('批准',true)).error,'EXPERT_ANSWER_INCOMPLETE');
    assert.equal((await reply('批准')).active.stepId,'2.1');
    assert.equal(read().cardPlan.questions[0].key,'axialSlide');
    assert.deepEqual(read().cardPlan.selected.map(c=>c.id),[layout]);
    assert.match((await submit({problems:[task('V2-J06-005')]})).error,/CARD_NOT_AUTHORIZED/);
    const a=await finish({problems:[task(layout)]});
    assert.equal(a.question.items[0].key,'document');
    assert.ok(a.question.items.every(item=>Array.isArray(item.options)&&item.options.length>=2),'输入题必须带选项');
    assert.equal((await reply(trialSource)).active.cardId,layout);
    const material=read().active.packet.expertMaterial;
    assert.equal(material.id,layout);
    assert.ok(!material.body.includes('## V3-L01-004'));
    assert.match((await submit(params)).error,/CARD_BINDING_REQUIRED/);
    assert.match((await submit(params,{bindings:{position:{...bindings.position,sourceVersion:'R4'}}})).error,
      /CARD_INDEPENDENT_EVIDENCE_REQUIRED/);
    const archives=join(dir,taskId+'.expert-records');
    renameSync(archives,archives+'-backup');
    writeFileSync(archives,'TEST fault');
    assert.equal((await submit(params,{bindings})).ok,false);
    assert.equal(read().active.identity.cardId,layout);
    rmSync(archives);
    renameSync(archives+'-backup',archives);
    const paused=await finish(params,{bindings});
    assert.equal(paused.question.items.length,1);
    assert.equal(paused.question.items[0].key,'axialSlide');
    assert.equal((await call(design,'capture',{messageId:'TEST-source'})).ok,false);
    assert.equal((await reply(sliding,'options')).error,'EXPERT_ANSWER_INCOMPLETE');
    const original=read().results[layout].receipt.result.sha256;
    assert.ok(paused.question.items.every(item=>Array.isArray(item.options)&&item.options.length>=2),'重问也必须是选择题');
    let route=await reply(sliding);
    assert.equal(route.baselineVersion,'2');
    let choice;
    if (sliding==='否') {
      assert.equal(route.active.cardId,'route-options');
      const options=read().cardPlan.alternatives.map(r=>({id:r.id,structure:'结构 '+r.name,interfaces:'轴颈与轮毂'}));
      assert.equal((await finish({options})).active.cardId,'route-screen');
      assert.equal(read().active.role,'design');
      const assessments=options.map(r=>({...r,omissions:'需做承载校核',feasibility:'有拆卸净空',verdict:'可行'}));
      route=await finish({assessments,requests:[]});
      choice={id:'V2-E07-001',reason:'保留光轴和装拆空间'};
    } else assert.ok(!read().routeScreen);
    assert.equal(route.active.cardId,'route');
    const method=choice?.id ?? 'V2-E05-005';
    const problems=[task(layout),task(hub),task(method,hub)];
    const step=await finish({problems,choice});
    assert.equal(step.active.cardId,hub);
    assert.equal(read().results[layout].receipt.result.sha256,original);
    const travel=sliding==='是'?4:0;
    let travelStep=await finish({travel:{value:travel,unit:'mm'}},{bindings:{travel:{...bindings.position,
      location:'轮毂定位端面',meaning:'工作时轴向行程',datum:'行程起点',condition:'试验件工作位'}}});
    if(enterprise){
      assert.equal(travelStep.question.kind,'enterprise');
      assert.equal((await reply('暂停核对')).question.kind,'enterprise');
      assert.ok(read().question.items.every(item=>Array.isArray(item.options)&&item.options.length>=2),'企业卡确认题必须是选择题');
      travelStep=await reply(sliding==='是'?'采用企业卡':'沿用原卡');
      assert.equal(read().active.packet.enterpriseMaterial?.card.version,sliding==='是'?'R1':undefined);
    }
    assert.equal(travelStep.active.cardId,method);
    assert.equal(read().active.dependencies[0].name,hub+'.travel');
    assert.equal(read().active.dependencies[0].value,travel);
    assert.equal((await finish({faceWidth:{value:12,unit:'mm'}},{bindings:{faceWidth:{...bindings.position,
      location:'轮毂两端面',meaning:'轮毂宽度',datum:'轮毂左端面'}}})).question.stage,'cad');
    assert.equal((await reply({use:'齿轮轴毂传动',load:'10 Nm',space:'轴端 50 mm',acceptance:'定位误差 1 mm',
      cad_dimensions:'轮毂宽度 12 mm',cad_material:'FIXTURE-01',cad_datum:'底面中心',
      cad_fit:'H7/g6',cad_source:'图纸 FIXTURE-01'})).active.cardId,'dsh-cad-handoff');
    const cadSpec={parts:[{id:'gear',geometry:'TEST 圆柱定位样件',materialOrModel:'FIXTURE-01',
      dimensions:[{name:'厚度',value:12,unit:'mm',basis:'TEST 临时样件'}]}],
      placement:[{part:'gear',to:'ground',datum:'底面中心',position_mm:[0,0,35],rotation_deg:[0,0,0]}]};
    const rooms=[{type:'structural',name:'TEST',parts:['gear'],why:'TEST 临时验证',depends_on:[]}];
    assert.equal(read().active.packet.parameterBindings.length,3);
    const wrongPart=JSON.parse(JSON.stringify(cadSpec).replaceAll('"gear"','"orphan"'));
    assert.match((await submit({cadSpec:{value:wrongPart,unit:'1'},rooms:{value:rooms,unit:'1'}})).error,
      /CARD_BINDING_PART_UNKNOWN/);
    const review=await finish({cadSpec:{value:cadSpec,unit:'1'},rooms:{value:rooms,unit:'1'}},
      {checks:[{id:'real-geometry',passed:true,evidence:'TEST 夹具'}]});
    assert.equal(review.role,'review');
    assert.equal(read().handoff.parameterBindings.length,3);
    const findings={function:'TEST 功能与内部机构',performance:'TEST 波动',risk:'TEST 风险',interfaces:'TEST 配合与供应商互换'};
    const unsigned=await finish({verdict:'pass',findings,issues:[]});
    assert.equal(unsigned.question.kind,'final');
    const gate=spawnSync('python',['-B','-c',
      'import sys;sys.path.insert(0,sys.argv[1]);from expert_stage_gate import read_design; r=read_design(sys.argv[2],"root");assert r.get("code")=="EXPERT_HUMAN_APPROVAL_REQUIRED",r',
      tools,taskId],{env:{...process.env,DSH_SEVEN_STAGE_STATE_DIR:dir},encoding:'utf8'});
    assert.equal(gate.status,0,gate.stderr);
    assert.equal(read().approval,undefined);
    if(enterprise){
      assert.equal(read().handoff.enterpriseChecks[method].card.version,'R1');
      // 仅在临时夹具内测试版本失效，不生成建模文件。
      assert.equal((await reply('批准')).phase,'approved');
      const verify=expected=>{
        const run=spawnSync('python',['-B','-c',
          'import sys;sys.path.insert(0,sys.argv[1]);from expert_stage_gate import read_design; r=read_design(sys.argv[2],"root");assert r.get("code","OK")==sys.argv[3],r',
          tools,taskId,expected],{env:{...process.env,DSH_SEVEN_STAGE_STATE_DIR:dir},encoding:'utf8'});
        assert.equal(run.status,0,run.stderr);
      };
      verify('OK');
      replace('R2');
      verify('ENTERPRISE_REVISION_STALE');
      assert.equal((await call(root,'status')).active.cardId,sliding==='是'?'route':'route-options');
      const reloaded=read();
      assert.ok(!reloaded.approval && !reloaded.results[method] && reloaded.results[hub] && reloaded.results[layout]);
      console.log('TEST 临时企业卡：'+sliding+'，项目采用、暂停、原卡回退、旧签核阻断与局部失效通过');
      return;
    }
    const revised=await call(root,'revise',{keys:['axialSlide']});
    assert.equal(revised.baselineVersion,'3');
    assert.equal(read().results[layout].receipt.result.sha256,original);
    assert.ok(!read().results[hub] && !read().results[method] && !read().handoff && !read().independentReview);
    assert.equal(read().question.kind,'input');
    assert.ok(calls.includes('root'));
    console.log('TEST 临时宿主：滑动='+sliding+'，独立支路复用、工单直达、双档、整卡、签核拦截与局部失效通过');
  } finally {
    dispose();
    if(prevStore===undefined)delete process.env.DSH_CARD_STORE_DIR;
    else process.env.DSH_CARD_STORE_DIR=prevStore;
    rmSync(dir,{recursive:true,force:true});
  }
}
await run('是');
await run('否');
if (process.argv.includes('--report')) {
  const out=new URL('../../回放结果/',import.meta.url);
  mkdirSync(out,{recursive:true});
  writeFileSync(new URL('派工轨迹.json',out),
    JSON.stringify({testOnly:true,description:'临时模拟宿主，回执均为测试数据，无真人签字。',trace},null,2));
}
