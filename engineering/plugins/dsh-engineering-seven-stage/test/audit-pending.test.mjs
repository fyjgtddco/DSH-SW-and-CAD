import test from 'node:test';
import assert from 'node:assert/strict';
import {executionGaps,reviewConflicts} from '../lib/route-revision.js';

test('2.4 审方案时，已声明的上游输出无需在 3.x 前签发或重新排卡',()=>{
  const s={cards:[
    {id:'B03-SK01',outputs:[{key:'constraints'}]},
    {id:'loadCases',outputs:[{key:'matrix'}],dependencies:[{cardId:'B03-SK01',field:'constraints'}]},
    {id:'layout',dependencies:[{cardId:'loadCases',field:'matrix'}]}
  ],active:{packet:{}},results:{}};
  const pending='【前置输出缺失】B03-SK01.constraints、loadCases.matrix 均待 3.x 执行，需在依赖题完成后回代，不能把题面或初值当已得输出。';
  const reorder='【排卡与接口缺口】loadCases 依赖 B03-SK01.constraints，layout 依赖 loadCases.matrix；须按依赖排序重排并在上游输出落定后派工。';
  const mixed=pending+'另缺厂家试验报告。';
  assert.deepEqual(executionGaps(s,[pending,mixed,pending.replace('matrix','wrong')]),[pending]);
  for(const mode of ['full','delta']){
    s.route={parameters:{reviewScope:{mode}}};
    assert.match(reviewConflicts(s,[reorder]).join(''),/依赖已登记/);
    assert.match(reviewConflicts(s,['layout 缺少依赖 loadCases.matrix']).join(''),/依赖已登记/);
    assert.deepEqual(reviewConflicts(s,[reorder.replace('loadCases.matrix','B03-SK01.constraints'),
      reorder+'另缺防护取证题。','layout 缺少依赖 loadCases.other']),[]);
  }
  s.results.loadCases={parameters:{matrix:'已签'}};
  assert.deepEqual(executionGaps(s,[pending]),[]);
});
