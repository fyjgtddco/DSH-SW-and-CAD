import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const sha = text => createHash('sha256').update(text).digest('hex');
const fixtureBody = '### TEST-1 表 7.2-16 性能查询\n| 设计动作 | 查询键=牌号；数据落 tables/performance.csv |\n| 来源 | 3 个牌号，逐值已核 |';
const fixtureCSV = 'grade,proof_min_MPa,note\r\nA1,20,"含,逗号"\r\nB2,32,"双""引号"\r\nC3,40,常规\r\n';

// 仅替换测试副本中的卡库接口。生产模块没有可由模型传入的文件路径或注入函数。
async function fixture(t, { body = fixtureBody, fields = 'grade', csv = fixtureCSV,
  table = 'performance.csv', bundled = false } = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'dsh-evidence-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const folder = join(temp, 'pkg', '数据与核对');
  const source = join(temp, 'source');
  const base = bundled ? join(temp, 'pkg') : source;
  const sourcePath = '2/A01/cards.md';
  const tablePath = '2/A01/tables/' + table;
  const file = join(base, tablePath);
  for (const path of [folder, join(temp, 'card-library'), join(source, '2/A01'), join(base, '2/A01/tables')])
    mkdirSync(path, { recursive: true });
  const text = '首行\n' + body + '\n';
  writeFileSync(join(source, sourcePath), text);
  writeFileSync(file, csv);
  const manifest = { root: source, sha256: { [sourcePath]: sha(text), [tablePath]: sha(csv) } };
  const save = () => writeFileSync(join(folder, '源文件指纹.json'), JSON.stringify(manifest));
  save();
  const material = { id: 'TEST-1', body, location: sourcePath + '#L2', sha256: sha(body) };
  const card = { id: material.id, expertCard: { id: material.id, sha256: material.sha256 },
    role: 'design', inputs: [], outputs: [{ key: 'grade', unit: 'text' }, { key: 'proofMin', unit: 'MPa' }],
    problem: '在 A1…C3 范围内选牌号，查询强度。', method: '按牌号行逐值取数', dependencies: [] };
  writeFileSync(join(temp, 'package.json'), '{"type":"module"}');
  writeFileSync(join(temp, 'card-library/catalog.js'), [
    'const material = ' + JSON.stringify(material) + ';',
    'const row = ' + JSON.stringify({ locations: [material.location], inputs: fields, outputs:'proof_min' }) + ';',
    'export const canInspect = id => id === material.id;',
    'export const fullCard = () => material;',
    'export const catalog = () => ({folder:' + JSON.stringify(folder) + ', paused:new Set(), cards:new Map([[material.id,row]])});',
  ].join('\n'));
  const moduleFile = join(temp, 'evidence-readiness.js');
  copyFileSync(new URL('../lib/evidence-readiness.js', import.meta.url), moduleFile);
  const api = await import(pathToFileURL(moduleFile).href);
  return { ...api, card, material, source, folder, file, manifest, save, temp, tablePath };
}

test('选型流程卡引用公式表时，不把叙述性的工况说明切成查表键', async t => {
  const {card,assessPlanEvidence} = await fixture(t, {
    body:'## 选型七步法\n工作机系数由上游查表取值。资源 tables/formulas.csv',
    fields:'①n₁、n₂（或 i_s）；②载荷功率 P₂（kW，工作机所需）；⑧环境温度、海拔、安装姿态'
  });
  assert.deepEqual(assessPlanEvidence([card]), []);
});

test('2.1 识别本题输出冒充查表输入，给出可选项及回执，不返回表格内容', async t => {
  const { card, assessPlanEvidence } = await fixture(t);
  const [plan] = assessPlanEvidence([card], { inputs: { scopePurpose: { value: '牌号候选 A1' } } });
  assert.equal(plan.status, 'blocked');
  assert.deepEqual(plan.requiredFields, ['grade']);
  assert.deepEqual(plan.gaps, [{ code: 'LOOKUP_KEY_REQUIRED', field: 'grade', outputOnly: true }]);
  assert.deepEqual(plan.lookupKeys[0].options, ['A1', 'B2', 'C3']);
  assert.equal(plan.lookupKeys[0].optionCount, 3);
  assert.equal(plan.receipt.location, '2/A01/cards.md#L2');
  assert.equal(plan.receipt.tableNumber, '7.2-16');
  assert.equal(plan.tables[0].path, '2/A01/tables/performance.csv');
  assert.equal(plan.tables[0].sha256, sha(fixtureCSV));
  assert.equal(plan.tables[0].rowCount, 3);
  assert.ok(!JSON.stringify(plan).includes('含,逗号'));
  assert.equal(plan.tables[0].rows, undefined);
});

test('2.4 上游依赖声明可用于计划，3.x Math 必须收到实际的已解析值，原样保留表头与物理行', async t => {
  const { card, material, assessPlanEvidence, assessEvidenceReadiness: inspect } = await fixture(t);
  card.dependencies = [{ cardId: 'select', field: 'grade', unit: 'text' }];
  const [plan] = assessPlanEvidence([card]);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.lookupKeys[0].source, 'dependencies.select.grade');
  assert.equal(inspect(card, { stage: 'execute', material }).status, 'blocked');
  const after = inspect(card, { stage: 'execute', material,
    dependencies: [{ name: 'select.grade', value: 'B2', unit: 'text', status: 'reviewed' }] });
  assert.equal(after.status, 'ready');
  assert.equal(after.lookupKeys[0].value, 'B2');
  assert.deepEqual(after.tables[0].columns, ['grade', 'proof_min_MPa', 'note']);
  assert.deepEqual(after.tables[0].rows, [{ line: 3, values: ['B2', '32', '双"引号'] }]);
  assert.equal(card.inputs.length, 0);
  assert.equal(card.outputs.length, 2);
});

test('只接受确认字段或明确且可核验的条件，不能从例子、范围、候选和缺失行中代选', async t => {
  const { card, assessEvidenceReadiness: inspect } = await fixture(t, { bundled: true });
  const read = (inputs, problem = card.problem) => inspect({ ...card, problem }, { stage: 'execute', inputs });
  assert.deepEqual(read({ grade: { value: 'A1', unit: 'text' } }).tables[0].rows[0].values, ['A1','20','含,逗号']);
  assert.equal(read({}, '已确定牌号为B2，查相应强度。').status, 'ready');
  for (const p of ['例如牌号为B2', '候选 grade=A1 或 B2', '牌号=A1…C3', 'grade=A1，grade=C3'])
    assert.equal(read({}, p).status, 'blocked', p);
  assert.equal(read({ grade:'C3' }, 'grade=A1').gaps[0].code, 'LOOKUP_KEY_CONFLICT');
  assert.equal(read({ grade:'MISSING' }).gaps[0].code, 'TABLE_ROW_MISSING');
});

test('多条件查表，缺少条件不得从其他行拼数，缺值与重复行均可定位', async t => {
  const { card, assessEvidenceReadiness: inspect } = await fixture(t, {
    body:'### TEST-1 表 4.7-3\n查询键=直径 + 工况；查表 tables/size.csv',
    fields:'diameter|duty', table:'size.csv',
    csv:'diameter_mm,duty,proof_min_MPa\n10,静,4\n10,动,-\n20,动,10\n20,动,11\n',
  });
  const read = inputs => inspect(card, { stage: 'execute', inputs });
  assert.deepEqual(read({ diameter: 10 }).requiredFields, ['diameter','duty']);
  assert.equal(read({ diameter: 10 }).gaps[0].field, 'duty');
  assert.equal(read({ diameter: 10, duty: '静' }).tables[0].rows[0].line, 2);
  assert.equal(read({ diameter: 10, duty: '动' }).gaps[0].code, 'TABLE_VALUES_MISSING');
  assert.equal(read({ diameter: 20, duty: '动' }).gaps[0].code, 'TABLE_ROW_AMBIGUOUS');
  assert.equal(read({ diameter: 20, duty: '静' }).gaps[0].code, 'TABLE_ROW_MISSING');
});

test('不按模型提供的路径读文件，表源、原卡与登记摘要必须一致，跨次执行不能复用过期行', async t => {
  const { card, material, file, source, tablePath, save, manifest, assessEvidenceReadiness: inspect } = await fixture(t);
  const read = () => inspect({ ...card, problem: 'tables/secret.csv', source:'../../secret.csv' },
    { stage:'execute', inputs:{ grade:'A1' }, material:{ ...material, body: '查询键=牌号；tables/secret.csv' } });
  assert.equal(read().tables[0].path, tablePath);
  writeFileSync(file, fixtureCSV.replace('A1,20','A1,300'));
  assert.equal(read().gaps[0].code, 'TABLE_HASH_MISMATCH');
  writeFileSync(file, fixtureCSV);
  writeFileSync(join(source, '2/A01/cards.md'), '其他版本');
  assert.equal(read().gaps[0].code, 'TABLE_HASH_MISMATCH');
  manifest.sha256['2/A01/cards.md'] = sha('其他版本');
  save();
  assert.equal(read().gaps[0].code, 'TABLE_SOURCE_UNVERIFIED');
  delete manifest.sha256[tablePath];
  save();
  assert.equal(read().gaps[0].code, 'TABLE_NOT_REGISTERED');
  assert.equal(read().tables[0].rows, undefined);
});

test('即使清单含相同摘要，目录链接越出受信库仍然拒绝', async t => {
  const { card, source, temp, file, assessEvidenceReadiness: inspect } = await fixture(t);
  const outside = join(temp, 'other');
  mkdirSync(outside);
  copyFileSync(file, join(outside, 'performance.csv'));
  const tables = join(source, '2/A01/tables');
  rmSync(tables, { recursive: true, force: true });
  symlinkSync(outside, tables, process.platform === 'win32' ? 'junction' : 'dir');
  const result = inspect(card, { stage:'execute', inputs:{ grade:'B2' } });
  assert.equal(result.gaps[0].code, 'TABLE_LOCATION_INVALID');
  assert.equal(result.tables[0].rows, undefined);
});

test('表不存在、仅有统计摘要、空表和异常 CSV 均不能制造证据', async t => {
  const missing = await fixture(t);
  rmSync(missing.file);
  const read = f => f.assessEvidenceReadiness(f.card, { stage:'execute', inputs:{ grade:'A1' } });
  assert.equal(read(missing).gaps[0].code, 'TABLE_FILE_MISSING');
  const summary = await fixture(t, { body:'### TEST-1 表 9.8-2\n查询键=牌号；17 个牌号 68 个数值；状态=逐值已核' });
  assert.equal(read(summary).gaps[0].code, 'TABLE_REFERENCE_MISSING');
  for (const csv of ['grade,val\n', 'grade,val\nA1,"20', 'grade,val\nA1,9,9', 'grade,val\nA1,' + '9'.repeat(262144)]) {
    const result = read(await fixture(t, { csv }));
    assert.equal(result.status, 'blocked');
    assert.match(result.gaps[0].code, /TABLE_(FORMAT_INVALID|SIZE_LIMIT)/);
    assert.equal(result.tables[0].rows, undefined);
  }
});

test('说明性表号、非专家题、无数值输出和测试伪卡不拦；无关题不受局部缺口影响', async t => {
  const { card, assessPlanEvidence: plan } = await fixture(t);
  assert.deepEqual(plan([{ id:'unrelated' }, { ...card, expertCard: undefined }, { ...card, outputs:[{ key:'grade', unit:'text' }] },
    { ...card, id:'fake', expertCard:{ id:'fake', sha256:sha('abc') } }]), []);
  const other = await fixture(t, { body:'### TEST-1 表 1-8 材料边界\n引用表 7.2-16 说明不同体系，不要求查表。' });
  assert.deepEqual(other.assessPlanEvidence([other.card]), []);
  assert.equal(plan([{ id:'unrelated' },card]).length, 1);
});

test('长表限制候选数量，但可按真实键查询未展示的行，BOM、带引号换行不破坏行号', async t => {
  const csv = '\uFEFFgrade,proof_min_MPa,note\nA0,1,"a\nb"\n' + Array.from({length:80}, (_,i) => 'A'+(i+1)+',10,ok').join('\n');
  const { card, assessEvidenceReadiness: inspect } = await fixture(t, { csv });
  const result = inspect(card, { stage:'execute', inputs:{ grade:'A80' } });
  assert.equal(result.lookupKeys[0].optionCount, 81);
  assert.equal(result.lookupKeys[0].options.length, 32);
  assert.deepEqual(result.tables[0].rows, [{ line:83, values:['A80','10','ok'] }]);
});

test('核定原卡已含完整数据行时按原行取值，不把表号、统计文字作为数表', async t => {
  const body = '### TEST-1 表 8.1-5\n查询键=牌号\n| 层次 | 内容 |\n|---|---|\n| 数据量 | 100 |\n' +
    '| grade | proof_min_MPa |\n|---|---|\n| R9 | 9.80 |';
  const { card, folder, assessEvidenceReadiness: inspect } = await fixture(t, { body });
  rmSync(join(folder, '源文件指纹.json'));
  const result = inspect(card, { stage:'execute', inputs:{ grade:'R9' } });
  assert.equal(result.status, 'ready');
  assert.equal(result.tables[0].path, '2/A01/cards.md#L2');
  assert.equal(result.tables[0].sha256, sha(body));
  assert.deepEqual(result.tables[0].rows, [{ line:9, values:['R9','9.80'] }]);
});

test('正文仅有查询键和表号时只匹配同来源目录的唯一登记表，不能猜测同名表', async t => {
  const { card, save, manifest, assessEvidenceReadiness: inspect } = await fixture(t, {
    body:'### TEST-1 表 8.2-113\n查询键=牌号', table:'t8_2-113.csv',
  });
  manifest.sha256['2/OTHER/tables/t8_2-113.csv'] = sha(fixtureCSV);
  save();
  const read = () => inspect(card, { stage:'execute', inputs:{ grade:'C3' } });
  assert.equal(read().status, 'ready');
  assert.equal(read().tables[0].path, '2/A01/tables/t8_2-113.csv');
  manifest.sha256['2/A01/tables/8.2-113.csv'] = sha(fixtureCSV);
  save();
  assert.equal(read().gaps[0].code, 'TABLE_REFERENCE_AMBIGUOUS');
});

test('带数字的无关列不能替代已声明的缺失数值列', async t => {
  const { card, assessEvidenceReadiness: inspect } = await fixture(t, { csv:'grade,note\nA1,见表编号3' });
  const result = inspect(card, { stage:'execute', inputs:{ grade:'A1' } });
  assert.deepEqual(result.gaps[0].fields, ['proofMin']);
  assert.equal(result.tables[0].rows, undefined);
});
