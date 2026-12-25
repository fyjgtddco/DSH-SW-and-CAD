// BUG-003 回归：总控补卡 cardReview 适用性校验不得把如实声明缺口/引用原卡排除栏的合规写法误判为违规，
// 并且一次提交里的多张不合格卡要汇总进同一条 hint，避免“改一张、卡下一张”的往返死锁。
// 仅使用已下载专家卡包做只读校验；源码树未下载卡包时跳过。
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCardPackageDir } from '../lib/card-library/card-package.js';
import { catalog, fullCard } from '../lib/card-library/catalog.js';
import { bindPlan } from '../lib/card-library/routing.js';

const ready = !!resolveCardPackageDir();
const baseline = {
  requirement: { text: '帮我建造一个机械臂，同时这也是一个测试，所以如果有bug，请你写一个.md帮我记录下来。' },
  inputs: {
    scopePurpose: { value: '空载轨迹演示', unit: 'text', source: { messageId: 'm1' } },
    scopeSite: { value: '桌面局部区域', unit: 'text', source: { messageId: 'm1' } },
    scopeMotion: { value: '空间定位，工具方向固定', unit: 'text', source: { messageId: 'm1' } },
    scopeInterface: { value: '全新设计，接口可自定', unit: 'text', source: { messageId: 'm1' } },
  },
};
const active = { identity: { taskId: 't', cardId: 'route', stepId: '2.1', baselineVersion: '2' }, role: 'planner', cardReads: {} };

function setup(ids) {
  const plan = { expanded: true, selected: [], excluded: [], pending: [], alternatives: [], questions: [], relations: [], requiredReview: [], negativeTerms: [], specialtyChecks: [], specialtySearchRequired: false };
  for (const id of ids) active.cardReads[id] = fullCard(id, true).sha256;
  return plan;
}
const task = (id, extra = {}) => ({ id, role: 'design', problem: '补卡决定', method: '按卡推导', inputs: [], outputs: [{ key: 'decision', unit: 'text' }], dependencies: [], checks: [{ id: 'c', criterion: '核对' }], ...extra });
const review = (id, over = {}) => {
  const body = fullCard(id, true).body;
  const line = body.split('\n').find(l => l.trim().length >= 20) ?? body;
  return { scope: '空载轨迹演示', quote: line.slice(0, 30), why: '本项目空载定位需要按该卡方法确定对应设计决定并形成验收指标。', exclusionCheck: '核对原卡排除条件：本项目不属于其排除情形，按触发条件采用本卡。', ...over };
};

test('BUG-003 补卡适用性校验不再误杀合规写法，并一次汇总全部不合格卡', { skip: !ready && '源码树未下载卡包，跳过只读校验' }, () => {
  // 1) 如实声明下游数据缺口（「未知时不虚构数值」）属于缺口处置，不应判为不确定措辞。
  {
    const plan = setup(['D03-012']);
    const problems = [task('D03-012', { cardReview: review('D03-012', {
      why: '本项目为空间定位，工具方向固定，按准确度、精密度、精确度三分法建立精度分解与误差源类别。',
      exclusionCheck: '核对排除项「无精度要求（纯承载结构）」：本项目有空间定位要求，触发本卡，精度指标未知时不虚构数值。',
    }) })];
    const chosen = bindPlan(plan, undefined, { problems }, problems, active, baseline, []);
    assert.ok(chosen.some(c => c.id === 'D03-012'));
    assert.equal(chosen.find(c => c.id === 'D03-012').review.exclusionCheck.includes('不虚构数值'), true);
  }
  // 2) 引用原卡排除栏原文作 quote（短于 8 字但确实逐字来自原卡，如「配合已给定」）应允许。
  {
    const c = catalog().cards.get('B04-027');
    assert.equal(c.exclude, '配合已给定');
    const plan = setup(['B04-027']);
    const problems = [task('B04-027', { cardReview: review('B04-027', { quote: '配合已给定' }) })];
    const chosen = bindPlan(plan, undefined, { problems }, problems, active, baseline, []);
    assert.ok(chosen.some(c => c.id === 'B04-027'));
  }
  // 3) 硬前置在本项目不触发时可用 cardReview.skip 写确定理由跳过（如无镀层 → 不触发 B02-DIM-012）。
  {
    const c = catalog().cards.get('B02-TOL-001');
    assert.deepEqual(c.up, ['B02-DIM-012']);
    const plan = setup(['B02-TOL-001']);
    const problems = [task('B02-TOL-001', { cardReview: review('B02-TOL-001', {
      quote: '上下偏差的小数点必须对齐',
      exclusionCheck: '核对排除项「未注公差尺寸（另按一般公差处理，见待核后续页）」：本卡仅覆盖已定公差带的关键尺寸，未注公差尺寸另按一般公差处理。',
      skip: { 'B02-DIM-012': '本项目零件未规定镀（涂）层且不涉及镀层影响配合的尺寸注法，条件前置不触发' },
    }) })];
    const chosen = bindPlan(plan, undefined, { problems }, problems, active, baseline, []);
    assert.equal(chosen.find(c => c.id === 'B02-TOL-001').review.skip['B02-DIM-012'].includes('不触发'), true);
  }
  // 4) 真的把不确定内容当作判断依据（非引用、非缺口处置）仍要拒绝，并给出字段名。
  {
    const plan = setup(['D03-012']);
    const problems = [task('D03-012', { cardReview: review('D03-012', { why: '本项目精度指标待定，按待核结论选择本卡。' }) })];
    assert.throws(() => bindPlan(plan, undefined, { problems }, problems, active, baseline, []), (e) => {
      assert.match(e.message, /^CARD_APPLICABILITY_REQUIRED: D03-012/);
      assert.match(e.hint, /why 含待核.*不确定措辞/);
      return true;
    });
  }
  // 5) 同一提交多张卡不合格时，hint 一次列出全部，error 保持第一张（兼容旧断言）。
  {
    const plan = setup(['D03-012', 'B04-027']);
    const problems = [
      task('D03-012', { cardReview: review('D03-012', { quote: '的距离' }) }),
      task('B04-027', { cardReview: review('B04-027', { why: '本项目公差配合待核后再确定选用方法。' }) }),
    ];
    assert.throws(() => bindPlan(plan, undefined, { problems }, problems, active, baseline, []), (e) => {
      assert.match(e.message, /^CARD_APPLICABILITY_REQUIRED: D03-012/);
      assert.match(e.hint, /共有 2 张补卡不合格/);
      assert.match(e.hint, /D03-012：quote 须摘取原卡连续原文至少 4 字/);
      assert.match(e.hint, /B04-027：why 含待核.*不确定措辞/);
      return true;
    });
  }
});
