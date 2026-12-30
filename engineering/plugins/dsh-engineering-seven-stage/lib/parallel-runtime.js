// Runtime bookkeeping for bounded multi-worker execution.
// This module only manages isolated slots and commit checks. Worker creation,
// evidence validation and archive persistence remain in expert-cards.js.

const text = value => typeof value === 'string' && value.trim();
const list = value => Array.isArray(value) ? [...new Set(value.filter(text).map(String))] : [];

function overlaps(left, right) {
  const set = new Set(left);
  return right.some(value => set.has(value));
}

export function createParallelState(options = {}) {
  const max = Number(options.maxConcurrency);
  return {
    schema: 'dsh-parallel-runtime@1',
    requested: true,
    enabled: false,
    maxConcurrency: Number.isFinite(max) ? Math.max(1, Math.min(12, Math.floor(max))) : 3,
    tasks: {},
    workerToTask: {},
    closing: {},
    committedWrites: {},
    commitVersion: 0,
    conflicts: []
  };
}

export function activeParallelTasks(state) {
  return Object.values(state?.tasks ?? {}).filter(task => ['running', 'closing'].includes(task.status));
}

export function parallelTaskForWorker(state, worker) {
  const id = state?.workerToTask?.[String(worker)];
  return id ? state.tasks?.[id] : undefined;
}

export function parallelTaskConflict(left, right) {
  const lw = list(left?.writes), lr = list(left?.reads);
  const rw = list(right?.writes), rr = list(right?.reads);
  return overlaps(lw, rw) || overlaps(lw, rr) || overlaps(rw, lr);
}

export function registerParallelTask(state, task) {
  if (!state || !text(task?.id) || !text(task?.worker)) throw Error('PARALLEL_TASK_ID_REQUIRED');
  if (Object.hasOwn(state.workerToTask, task.worker)) throw Error('PARALLEL_WORKER_ALREADY_ASSIGNED: '+task.worker);
  if (state.tasks[task.id] && !['committed', 'failed', 'cancelled'].includes(state.tasks[task.id].status))
    throw Error('PARALLEL_TASK_ALREADY_RUNNING: '+task.id);
  const row = {
    id: String(task.id), worker: String(task.worker), role: String(task.role ?? 'default'),
    identity: task.identity, active: task.active, runtime: task.runtime ?? {}, reads: list(task.reads), writes: list(task.writes),
    status: 'running', startedAt: Date.now(), baseBaselineVersion: String(task.identity?.baselineVersion ?? ''),
    staged: undefined, committedAt: undefined, error: undefined
  };
  for (const other of activeParallelTasks(state)) {
    if (other.id !== row.id && parallelTaskConflict(row, other)) {
      state.conflicts = [...(state.conflicts ?? []), {at: Date.now(), taskId: row.id, with: other.id}].slice(-24);
      throw Error('PARALLEL_RESOURCE_CONFLICT: '+row.id+' conflicts with '+other.id);
    }
  }
  state.tasks[row.id] = row;
  state.workerToTask[row.worker] = row.id;
  return row;
}

function validateIdentity(state, taskId, payload) {
  const task = state?.tasks?.[taskId];
  if (!task || task.status !== 'running') throw Error('PARALLEL_TASK_NOT_RUNNING: '+taskId);
  const expected=task.identity??{}, actual=payload?.identity??{};
  if((payload?.worker!==undefined && payload.worker!==task.worker) ||
    ['taskId','cardId','stepId'].some(key=>String(actual[key]??'')!==String(expected[key]??'')))
    throw Error('PARALLEL_IDENTITY_MISMATCH: '+taskId);
  const version = String(actual.baselineVersion ?? '');
  if (version !== task.baseBaselineVersion) throw Error('PARALLEL_STALE_BASELINE: '+taskId);
  return task;
}

function checkWrites(state, task) {
  for (const resource of task.writes) {
    const owner = state.committedWrites?.[resource];
    if (owner && owner !== task.id) throw Error('PARALLEL_COMMIT_CONFLICT: '+resource);
  }
}

export function validateParallelResult(state, taskId, payload) {
  const task = validateIdentity(state, taskId, payload);
  if (payload.kind !== 'support') checkWrites(state, task);
}

export function stageParallelResult(state, taskId, payload) {
  const task=validateIdentity(state,taskId,payload);
  task.staged = {payload, at: Date.now()};
  task.status = 'staged';
  return task;
}

export function commitParallelResult(state, taskId) {
  const task = state?.tasks?.[taskId];
  if (!task || task.status !== 'staged' || !task.staged) throw Error('PARALLEL_RESULT_NOT_STAGED: '+taskId);
  if (task.staged.payload.kind !== 'support') {
    checkWrites(state,task);
    for (const resource of task.writes) state.committedWrites[resource] = taskId;
  }
  task.status = 'closing';
  task.committedAt = Date.now();
  state.commitVersion = (Number(state.commitVersion) || 0) + 1;
  return task.staged.payload;
}

export function markParallelClosing(state, taskId, closing) {
  const task = state?.tasks?.[taskId];
  if (!task || !['closing', 'staged'].includes(task.status)) throw Error('PARALLEL_TASK_NOT_CLOSING: '+taskId);
  task.status = 'closing';
  state.closing[taskId] = closing;
  return task;
}

export function markParallelCommitted(state, taskId) {
  const task = state?.tasks?.[taskId];
  if (!task) throw Error('PARALLEL_TASK_UNKNOWN: '+taskId);
  task.status = 'committed';
  delete task.staged;
  task.finishedAt = Date.now();
  delete state.closing[taskId];
  if (task.worker && state.workerToTask[task.worker] === taskId) delete state.workerToTask[task.worker];
  return task;
}

export function markParallelFailed(state, taskId, error) {
  const task = state?.tasks?.[taskId];
  if (!task) return;
  task.status = 'failed';
  task.error = String(error?.message ?? error ?? 'PARALLEL_TASK_FAILED');
  task.finishedAt = Date.now();
  delete state.closing[taskId];
  if (task.worker && state.workerToTask[task.worker] === taskId) delete state.workerToTask[task.worker];
}
