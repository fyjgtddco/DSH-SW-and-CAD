import assert from 'node:assert/strict';
import {buildExecutionSchedule, optimizeCardSelection} from '../lib/analysis-optimizer.js';

const schedule = buildExecutionSchedule([
  {id:'base', role:'design', estimatedCost:2},
  {id:'left', dependencies:['base'], role:'math', priority:1},
  {id:'right', dependencies:['base'], role:'math', priority:2},
  {id:'final', dependencies:['left','right'], role:'review'}
], {maxConcurrency:2});
assert.deepEqual(schedule.waves.map(wave => wave.map(task => task.id)), [['base'], ['right','left'], ['final']]);
assert.equal(schedule.width, 2);
assert.equal(schedule.errors.length, 0);

const conflict = buildExecutionSchedule([
  {id:'a', writes:['cad:part'], role:'design'},
  {id:'b', writes:['cad:part'], role:'design'}
], {maxConcurrency:2});
assert.equal(conflict.width, 1);

const invalid = buildExecutionSchedule([{id:'broken', dependencies:['missing']}]);
assert.ok(invalid.errors.includes('MISSING_DEPENDENCY:broken<-missing'));
const cyclic = buildExecutionSchedule([{id:'a', dependencies:['b']}, {id:'b', dependencies:['a']}]);
assert.match(cyclic.errors[0], /^DEPENDENCY_CYCLE:/);

const selection = optimizeCardSelection({
  goals:['geometry','safety','evidence'],
  requiredIds:['base'],
  maxCards:3,
  candidates:[
    {id:'base', coverage:['geometry'], cost:1, quality:1, evidence:1},
    {id:'safe', coverage:['safety','evidence'], cost:1, quality:1, evidence:1},
    {id:'cheap', coverage:['safety'], cost:0.5, quality:0.5, evidence:0.2},
    {id:'bad', coverage:['evidence'], cost:1, conflicts:['safe'], quality:1, evidence:0.1}
  ]
});
assert.deepEqual(selection.selected, ['base','safe']);
assert.equal(selection.complete, true);
assert.equal(selection.uncovered.length, 0);
console.log('analysis optimizer OK');
