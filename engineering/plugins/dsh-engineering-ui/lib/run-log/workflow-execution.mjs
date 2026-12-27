import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { workflowGuide } from './workflow-guide.mjs';

const list = value => Array.isArray(value) ? value : [];
const basename = value => typeof value === 'string' ? value.split(/[\\/]/).pop() : '';
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : null;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { return null; }
}

export function readSessionWorkflow(file, sessionId) {
  if (!file || !path.isAbsolute(file) || !sessionId) return null;
  const wf = readJson(file);
  return wf?.seven_stage_root_session_id === sessionId &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(wf.task_id ?? '') ? wf : null;
}

export function isSuppliedDesign(wf) {
  return wf?.task_mode === '3' && wf.requires_subagent === true;
}

export function matchesSuppliedPlan(wf, plan) {
  return isSuppliedDesign(wf) && plan?.task_id === wf.task_id && plan.decided_by === 'supplied_design' &&
    Array.isArray(wf.direct_rooms) && wf.direct_rooms.length > 0 && isDeepStrictEqual(wf.direct_rooms, plan.rooms);
}

export function isDirectWorkflow(wf) {
  return !isSuppliedDesign(wf) && ['1', '3'].includes(wf?.task_mode) && ['direct_modeling', 'finished'].includes(wf.step);
}

const states = {
  not_started: '未开始', queued: '等待 SolidWorks', building: '建模中', validating: '已保存，待核验',
  done: '逐件验收通过', failed: '失败待处理', blocked: '验收受阻', stale: '证据变更，待复核', disconnected: '监控器已断开',
};
const checks = { PASS: '通过', BLOCK: '未通过', UNSUPPORTED: '不支持', NOT_REQUIRED: '不要求', NOT_APPLICABLE: '不适用' };
function aggregate(rows) {
  const statuses = rows.map(row => row.status);
  if (!statuses.length) return 'pending';
  if (statuses.includes('blocked')) return 'blocked';
  if (statuses.every(status => status === 'skipped')) return 'skipped';
  if (statuses.every(status => status === 'skipped' || status === 'complete')) return 'complete';
  if (statuses.includes('active')) return 'active';
  if (statuses.includes('complete')) return 'partial';
  return statuses.includes('unknown') ? 'unknown' : 'pending';
}

export function projectWorkflowExecution(file, wf, analysis, board) {
  const finished = wf?.step === 'finished';
  const stage = (id, title, status, detail, rows = []) =>
    ({ id, title, status: wf ? status : 'unknown', detail, rows, guide: workflowGuide[id] });
  if (isDirectWorkflow(wf)) {
    const drawing = wf.task_mode === '1';
    return {
      direct: true, hasWorkflow: true, finished, modeName: wf.mode_name,
      stages: [stage(drawing ? 'directDrawing' : 'directModeling', drawing ? '按三视图绘图' : '按方案建模',
        finished ? 'complete' : 'active', drawing ? 'CAD 制图或三维重建' : 'SolidWorks 建模与装配')],
      files: [...new Set(list(wf.deliverables).map(basename).filter(Boolean))],
    };
  }
  const tid = wf?.task_id;
  const supplied = isSuppliedDesign(wf);
  const dir = wf ? path.dirname(file) : null;
  const mode = dir ? readJson(path.join(dir, 'mode_state.json')) : null;
  const registry = dir ? readJson(path.join(dir, `artifacts_registry.${tid}.json`)) : null;
  const record = wf && typeof wf.work_dir === 'string' && path.isAbsolute(wf.work_dir)
    ? readJson(path.join(wf.work_dir, 'mode2_plan.json')) : null;
  const plan = record && record.subagent_plan?.task_id === tid && (supplied
    ? wf.step !== 'direct_planning' && matchesSuppliedPlan(wf, record.subagent_plan)
    : record.seven_stage?.task_id === tid) ? record : null;
  const stale = !supplied && plan && analysis && (analysis.phase !== 'ready' || plan.seven_stage.revision !== analysis.revision);
  const planned = list(plan?.subagent_plan?.rooms).filter(room => typeof room?.name === 'string' && room.name);
  const watched = board?.task === tid && Array.isArray(board?.parts) ? board : null;
  const rooms = planned.map(item => {
    const live = own(mode?.rooms, item.name);
    const current = live?.task_id === tid ? live : null;
    const review = own(watched?.rooms, item.name);
    return {
      ...item, parts: list(item.parts), closed: review?.closed === true && review.passed === true,
      status: current?.failed_at || ['blocked', 'stale'].includes(review?.status) ? 'blocked'
        : current?.active ? 'active' : current?.ended_at ? 'complete' : 'pending',
      files: list(own(registry, item.name)).map(row => basename(row?.path)).filter(Boolean),
    };
  });
  const models = rooms.filter(room => !['assembly', 'drafting', 'purchased', 'coordination'].includes(room.type));
  const roomRows = rooms => rooms.map(room => ({ name: room.name, status: room.status, detail: room.files.join('、') || room.parts.join('、') }));
  const parts = models.flatMap(room => room.parts.map(part => {
    const live = watched?.parts.find(row => row?.room === room.name && row.name === part);
    return { room, name: room.name + ' / ' + part, live };
  }));
  const model = parts.map(({ room, name, live }) => {
    const status = live?.file && ['validating', 'done', 'blocked', 'stale'].includes(live.state) ? 'complete'
      : room.status === 'blocked' || live?.state === 'failed' ? 'blocked'
      : ['building', 'queued'].includes(live?.state) ? 'active' : live?.state === 'not_started' ? 'pending' : 'unknown';
    return { name, status, detail: own(states, live?.state) || '暂无逐件保存状态' };
  });
  const results = keys => parts.map(({ name, live }) => {
    const values = keys.map(key => own(live?.checks, key)?.status);
    const status = values.some(value => ['BLOCK', 'UNSUPPORTED'].includes(value)) ? 'blocked'
      : values.every(value => ['NOT_REQUIRED', 'NOT_APPLICABLE'].includes(value)) ? 'skipped'
      : values.every(value => ['PASS', 'NOT_REQUIRED', 'NOT_APPLICABLE'].includes(value)) ? 'complete'
      : ['failed', 'stale'].includes(live?.state) ? 'blocked'
      : live?.state === 'validating' ? 'active' : watched ? 'pending' : 'unknown';
    return { name, status, detail: keys.map((key, i) => key + '：' + (own(checks, values[i]) || '待核验')).join(' · ') };
  });
  const verification = results(['材料', '物理', '领域']);
  const simulation = results(['仿真']);
  const webots = dir ? readJson(path.join(dir, 'webots_state.json')) : null;
  const now = Date.now(), from = Date.parse(webots?.snapshot_at), until = Date.parse(webots?.valid_until);
  const webotsRoom = rooms.find(room => webots?.room_id === 'room-' + createHash('sha256').update(room.name).digest('hex'));
  const webotsLive = webotsRoom && webots.task_id === tid && webots.schema_version === 1 &&
    webots.stale === false && webots.provenance === 'real-webots' && from <= now && now < until && until - from <= 3000 &&
    own(mode?.rooms, webotsRoom.name)?.active === true && own(mode?.rooms, webotsRoom.name)?.task_id === tid &&
    ['STARTING', 'RUNNING'].includes(webots.job_state);
  const assembly = roomRows(rooms.filter(room => room.type === 'assembly'));
  const drawing = roomRows(rooms.filter(room => room.type === 'drafting'));
  const auxiliary = roomRows(rooms.filter(room => ['coordination', 'purchased'].includes(room.type)));
  const loadPending = wf?.load_is_estimate === true && !wf.load_confirmed_at;
  const handedOff = finished || wf?.step === 'user_selected' || analysis?.phase === 'ready';
  const baseline = analysis?.stages?.find(stage => stage.id === 1)?.steps?.find(step => step.id === '1.1');
  const intake = handedOff ? 'complete' : wf?.analysis_entry === 'direct'
    ? baseline?.status ?? (wf.seven_stage_blocked ? 'blocked' : 'active')
    : wf?.mechanics_result ? 'complete' : 'waiting';
  const docx = basename(plan?.docx_export?.path);
  const reviewed = rooms.filter(room => models.includes(room) || room.type === 'purchased');
  const closed = reviewed.filter(room => room.closed).length;
  const assignmentRows = rooms.map(room => ({ name: room.name, status: stale ? 'revisit' : 'complete', detail: room.parts.join('、') }));
  const stages = supplied ? [
    stage('directPlanning', '按已有方案分工', rooms.length ? 'complete' : wf.step === 'direct_planning' ? 'active' : 'blocked',
      rooms.length ? `已登记 ${rooms.length} 个房间` : '主会话核对零件清单、分配房间并登记依赖', assignmentRows),
  ] : [
    stage('intake', '任务与工况确认', loadPending ? 'waiting' : intake,
      loadPending ? '估算载荷待复核' : intake === 'complete' ? '工程需求已确认' : '1.1 确认用途、工况、限制和验收目标', wf ? [
        { name: '工程需求与验收目标', status: intake },
        { name: '载荷及工况', status: loadPending ? 'waiting' : intake },
      ] : []),
    stage('handoff', '方案交接与房间编制', stale ? 'revisit' : rooms.length ? 'complete' : 'pending',
      stale ? '方案已变化，编制待重新登记' : rooms.length ? `已登记 ${rooms.length} 个房间` : '等待登记通过复审的方案与编制',
      assignmentRows),
  ];
  stages.push(
    stage('model', 'SolidWorks 零件建模', aggregate(model),
      model.length ? `已确认保存 ${model.filter(row => row.status === 'complete').length} / ${model.length} 件` : '等待零件编制', model),
    stage('verification', '材料、物理与领域校核', aggregate(verification), '逐件核对当前版本的三类凭据', verification),
    supplied && wf.simulation_enabled === false ? stage('simulation', '专项仿真与 Webots', 'skipped', '本任务未开启仿真')
    : stage('simulation', '专项仿真与 Webots', webotsLive ? 'active' : aggregate(simulation),
      webotsLive ? `Webots · ${webotsRoom.name} · ${webots.job_state === 'RUNNING' ? '正在运行' : '正在启动'}` : '逐件查看专项仿真结论', simulation),
    stage('assembly', '整机装配与验证', supplied && plan && !assembly.length ? 'skipped' : aggregate(assembly),
      wf?.assembly_confirmed ? '总装输入已获确认' : '总装输入、装配配合与干涉检查', assembly),
    stage('drawing', '工程图与格式导出', supplied && plan && !drawing.length ? 'skipped' : aggregate(drawing),
      '零件图、装配图及适用的交付格式', drawing),
    stage('delivery', '整体验收与交付', finished ? 'complete' : 'pending',
      finished ? '流程门禁已归档本任务' : '统一核实、资料汇总与归档', wf ? [
        ...auxiliary,
        { name: '监控器建模与采购房间验收', status: !watched ? 'unknown' : closed && closed === reviewed.length ? 'complete' : closed ? 'partial' : 'pending',
          detail: watched ? `${closed} / ${reviewed.length} 个房间` : '' },
        { name: 'DOCX 汇总登记', status: docx ? 'complete' : 'unknown', detail: docx },
        { name: '任务归档', status: finished ? 'complete' : 'pending', detail: wf.finished_at },
      ] : []),
  );
  if (auxiliary.length) stages.at(-1).guide = [...workflowGuide.auxiliary, ...workflowGuide.delivery];
  return {
    stages, finished, hasWorkflow: Boolean(wf), modeName: wf?.mode_name,
    ...(supplied ? { direct: true, roomRun: {
      taskId: tid, source: '房间编制与执行记录',
      phase: finished ? '已归档' : wf.step === 'direct_planning' ? '按已有方案分工' : '按房间执行',
      step: rooms.filter(room => room.status === 'active').map(room => room.name).join('、') || null,
      done: rooms.filter(room => room.status === 'complete').length, total: rooms.length,
      workers: mode?.task_id === tid ? rooms.map(room => own(mode.subagents, room.name)?.id).filter(Boolean) : [],
    } } : {}),
    monitor: !watched && rooms.length ? '暂未取得本任务的监控器逐件看板。' : '',
    files: [...new Set([...rooms.flatMap(room => room.files), ...(docx ? [docx] : [])])],
  };
}
