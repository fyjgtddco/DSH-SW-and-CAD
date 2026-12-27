import assert from 'node:assert/strict';
import {
  activeParallelTasks, commitParallelResult, createParallelState, markParallelCommitted,
  markParallelClosing, parallelTaskConflict, parallelTaskForWorker, registerParallelTask,
  stageParallelResult
} from '../lib/parallel-runtime.js';

const state = createParallelState({maxConcurrency:2});
const identity = {taskId:'job',cardId:'a',stepId:'3.1',baselineVersion:'1'};
const a = registerParallelTask(state,{id:'a',worker:'worker-a',role:'design',identity,reads:['input:x'],writes:['result:a']});
assert.equal(a.status,'running');
assert.equal(parallelTaskForWorker(state,'worker-a').id,'a');
assert.equal(activeParallelTasks(state).length,1);
const bIdentity = {...identity,cardId:'b',stepId:'3.2'};
const b = registerParallelTask(state,{id:'b',worker:'worker-b',role:'design',identity:bIdentity,reads:['input:x'],writes:['result:b']});
assert.equal(activeParallelTasks(state).length,2);
assert.equal(parallelTaskConflict(a,b),false);

const conflict = createParallelState();
registerParallelTask(conflict,{id:'a',worker:'wa',identity,reads:[],writes:['cad:part']});
assert.throws(()=>registerParallelTask(conflict,{id:'b',worker:'wb',identity:bIdentity,reads:[],writes:['cad:part']}),/PARALLEL_RESOURCE_CONFLICT/);

stageParallelResult(state,'a',{identity,result:'a'});
commitParallelResult(state,'a');
markParallelClosing(state,'a',{identity,worker:'worker-a',receipt:{}});
assert.equal(state.tasks.a.status,'closing');
markParallelCommitted(state,'a');
assert.equal(state.tasks.a.status,'committed');
assert.equal(parallelTaskForWorker(state,'worker-a'),undefined);
assert.throws(()=>stageParallelResult(state,'b',{identity:{...bIdentity,cardId:'wrong'}}),/PARALLEL_IDENTITY_MISMATCH/);
assert.throws(()=>stageParallelResult(state,'b',{identity:{...bIdentity,baselineVersion:'2'}}),/PARALLEL_STALE_BASELINE/);
const commitConflict=createParallelState();
const ci={taskId:'job',cardId:'c',stepId:'3.3',baselineVersion:'1'};
registerParallelTask(commitConflict,{id:'c',worker:'wc',identity:ci,writes:['result:shared']});
stageParallelResult(commitConflict,'c',{identity:ci,result:'c'}); commitParallelResult(commitConflict,'c');
registerParallelTask(commitConflict,{id:'d',worker:'wd',identity:{...ci,cardId:'d',stepId:'3.4'},writes:['result:other']});
commitConflict.tasks.d.writes=['result:shared'];
stageParallelResult(commitConflict,'d',{identity:{...ci,cardId:'d',stepId:'3.4'},result:'d'});
assert.throws(()=>commitParallelResult(commitConflict,'d'),/PARALLEL_COMMIT_CONFLICT/);
console.log('parallel runtime OK');
