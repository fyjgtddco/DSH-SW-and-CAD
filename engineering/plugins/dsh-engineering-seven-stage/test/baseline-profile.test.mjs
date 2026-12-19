import assert from 'node:assert/strict';
import { baselineProfile } from '../lib/card-library/catalog.js';

// 回归（2026-12-18 · BUG-004）：baseline 1.1 的 profile 是按设计把多条已确认输入归纳成
//   function/action/conditions/limits/acceptance 等条目；worker 把它们标成 origin=真人确认 提交时，
//   旧实现要求 value 必须逐字出现在原文或与某条已确认输入完全相同，否则 CARD_BASELINE_SOURCE_REQUIRED。
//   结果 worker 连续 12 次重试被拒（function → conditions → limits），任务永远停在 solving。
//   修复后：逐字匹配的保留 真人确认；归纳/拼接/转述的自动降为 模型假设（不再拒绝提交）。
const requirement={id:'raw',text:'帮我建造一个机械臂，同时这也是一个测试，所以如果有bug，请你写一个.md帮我记录下来。如果有死锁，可以停下来让我修好再说。\n同时所有的文字输出都要和我用中文交流'};
const inputs={
  deliveryForm:{value:'实物+仿真+控制程序全套',unit:'text',source:{messageId:'m1'}},
  primaryTask:{value:'按预设轨迹做运动演示（测试基线）',unit:'text',source:{messageId:'m1'}},
  controlInput:{value:'脚本或代码接口控制',unit:'text',source:{messageId:'m1'}},
};
const baseline={requirement,inputs};
const key=row=>row.key;
const row=(k,value,origin='真人确认',state='是')=>({key:k,value,state,origin,evidence:'来源说明'});
const submit=rows=>baselineProfile({profile:rows},baseline,'1');

// ① 现场被拒的真实形状：归纳/拼接的 真人确认 条目必须被接受，并自动降级为 模型假设。
const live=submit([
  row('object','机械臂'),
  row('function','按预设轨迹做运动演示（测试基线）；交付实物+仿真+控制程序全套'),
  row('action','接收脚本或代码接口指令，驱动机械臂按预设轨迹运动演示；发现 bug 写入 .md；遇死锁停止并等待真人修复；文字输出使用中文'),
  row('conditions','测试基线；脚本或代码接口控制；预设轨迹运动演示；死锁异常时停止等待修复'),
  row('limits','所有文字输出必须中文；bug 用 .md 记录；死锁可停止待修复；本步禁止选型和拆设计题'),
  row('acceptance','具备实物、仿真、控制程序全套；能按预设轨迹演示；可由脚本或代码接口控制；bug 有 .md 记录；死锁停止待修复；文字输出中文'),
  row('keywords','机械臂, 预设轨迹, 运动演示, 测试基线, 脚本控制, 代码接口, 实物, 仿真, 控制程序, bug记录, .md, 死锁, 中文输出'),
  row('unconfirmedSpecs','机械臂自由度、负载、行程、精度、速度、工作环境、安全边界未确认','模型假设','未知'),
]);
assert.equal(live.length,8);
assert.equal(live[0].origin,'真人确认','逐字来自原文的 object=机械臂 保留真人确认');
for(const r of live.slice(1,7)) assert.equal(r.origin,'模型假设','归纳条目 '+r.key+' 自动降为模型假设');
assert.equal(live[7].origin,'模型假设');
assert.ok(live.every(r=>r.version==='1'),'版本由插件写入');
assert.equal(live[0].value,'机械臂');
// ② 与某条已确认输入完全相同的 value 保留 真人确认（即使原文里没有逐字出现）。
const exact=submit([
  row('object','机械臂'), row('function','按预设轨迹做运动演示（测试基线）'), row('action','脚本或代码接口控制'),
  row('conditions','实物+仿真+控制程序全套'), row('limits','任何文字输出都使用中文'),
  row('acceptance','实物+仿真+控制程序全套'), row('keywords','机械臂 测试 仿真'),
]);
assert.equal(exact[1].origin,'真人确认','function 等于已确认输入 primaryTask → 保留真人确认');
assert.equal(exact[2].origin,'真人确认','action 等于已确认输入 controlInput → 保留真人确认');
assert.equal(exact[3].origin,'真人确认','conditions 等于已确认输入 deliveryForm → 保留真人确认');
assert.equal(exact[4].origin,'模型假设','原文子串但非逐字（原文是“所有的文字输出都要和我用中文交流”）→ 模型假设');
assert.equal(exact[6].origin,'模型假设','关键词拼接不是逐字输入 → 模型假设');
// ③ 自报非 真人确认 的 origin 原样保留，绝不升格。
const other=submit([
  row('object','机械臂','可查资料'), row('function','搬运','模型假设'), row('action','旋转','计算结果'),
  row('conditions','室内','模型假设'), row('limits','无','模型假设'), row('acceptance','稳定','可查资料'), row('keywords','机械臂','模型假设'),
]);
assert.deepEqual(other.map(r=>r.origin),['可查资料','模型假设','计算结果','模型假设','模型假设','可查资料','模型假设']);
// ④ 形状校验不放宽：缺 key、非法 state/origin、空 evidence 仍拒绝。
assert.throws(()=>submit([row('object','机械臂')]),/CARD_PROFILE_FIELDS_REQUIRED/);
const full=['object','function','action','conditions','limits','acceptance','keywords'];
const rowsWith=(patch)=>full.map(k=>k==='object'?{...row('object','机械臂'),...patch}:row(k,'模型假设'));
assert.throws(()=>submit(rowsWith({origin:'自造来源'})),/CARD_PROFILE_INVALID: object/);
assert.throws(()=>submit(rowsWith({state:'可能'})),/CARD_PROFILE_INVALID: object/);
assert.throws(()=>submit(rowsWith({evidence:'  '})),/CARD_PROFILE_INVALID: object/);
assert.throws(()=>submit(rowsWith({value:''})),/CARD_PROFILE_INVALID: object/);
// ⑤ 旧格式（未传 profile）：仍按原逻辑由 functions 等生成 模型假设 条目。
const legacy=baselineProfile({functions:['抓取小物'],operatingConditions:['室内'],boundaries:['桌面'],acceptance:['抓取稳定'],depth:'CAD'},baseline,'1');
assert.equal(legacy.length,7);
assert.ok(legacy.every(r=>r.origin==='模型假设'));
assert.equal(legacy.find(r=>r.key==='function').value,'抓取小物');
console.log('PASS baselineProfile provenance normalization (BUG-004)');