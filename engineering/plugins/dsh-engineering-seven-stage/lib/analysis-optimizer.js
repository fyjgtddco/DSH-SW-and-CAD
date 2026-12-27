// Pure planning helpers for the engineering analysis flow.
// They do not mutate task state or call workers. The live state machine can
// adopt the returned plan after its concurrency and commit rules are ready.

const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const list = value => Array.isArray(value) ? value.filter(x => x !== undefined && x !== null).map(String) : [];
const unique = values => [...new Set(values)];

function conflict(a, b) {
  const aw = new Set(list(a.writes));
  const ar = new Set(list(a.reads));
  const bw = new Set(list(b.writes));
  const br = new Set(list(b.reads));
  return [...aw].some(x => bw.has(x) || br.has(x)) || [...bw].some(x => ar.has(x));
}

function normalizeTask(task, index) {
  const id = String(task?.id ?? '').trim();
  return {
    ...task,
    id: id || `task-${index + 1}`,
    dependencies: unique(list(task?.dependencies)),
    role: String(task?.role ?? 'default'),
    resources: unique(list(task?.resources)),
    reads: unique(list(task?.reads)),
    writes: unique(list(task?.writes)),
    priority: finite(task?.priority, 0),
    estimatedCost: Math.max(0.01, finite(task?.estimatedCost, 1)),
    risk: Math.max(0, finite(task?.risk, 0))
  };
}

/**
 * Build deterministic execution waves for an already validated task DAG.
 * A wave contains tasks that can start together under the supplied caps.
 * ponytail: greedy waves keep the scheduler explainable. Replace with a
 * resource-constrained optimizer only after measured workloads need it.
 */
export function buildExecutionSchedule(tasks, options = {}) {
  const rows = (Array.isArray(tasks) ? tasks : []).map(normalizeTask);
  const byId = new Map();
  const errors = [];
  for (const row of rows) {
    if (byId.has(row.id)) errors.push(`DUPLICATE_TASK:${row.id}`);
    byId.set(row.id, row);
  }
  for (const row of rows) {
    for (const dep of row.dependencies) if (!byId.has(dep)) errors.push(`MISSING_DEPENDENCY:${row.id}<-${dep}`);
  }
  if (errors.length) return { waves: [], order: [], width: 0, criticalPath: 0, errors, unscheduled: rows.map(x => x.id) };

  const indegree = new Map(rows.map(row => [row.id, row.dependencies.length]));
  const children = new Map(rows.map(row => [row.id, []]));
  for (const row of rows) for (const dep of row.dependencies) children.get(dep).push(row.id);
  const topo = [];
  const queue = rows.filter(row => indegree.get(row.id) === 0).map(row => row.id);
  while (queue.length) {
    queue.sort();
    const id = queue.shift();
    topo.push(id);
    for (const child of children.get(id)) {
      const next = indegree.get(child) - 1;
      indegree.set(child, next);
      if (next === 0) queue.push(child);
    }
  }
  if (topo.length !== rows.length) {
    const cycle = rows.filter(row => !topo.includes(row.id)).map(row => row.id);
    return { waves: [], order: topo, width: 0, criticalPath: 0, errors: [`DEPENDENCY_CYCLE:${cycle.join(',')}`], unscheduled: cycle };
  }

  const critical = new Map();
  for (const id of [...topo].reverse()) {
    const row = byId.get(id);
    const childPath = children.get(id).map(child => critical.get(child) ?? 0);
    critical.set(id, row.estimatedCost + (childPath.length ? Math.max(...childPath) : 0));
  }
  const maxConcurrency = Math.max(1, Math.floor(finite(options.maxConcurrency, 1)));
  const roleCapacity = options.roleCapacity && typeof options.roleCapacity === 'object' ? options.roleCapacity : {};
  const resourceCapacity = options.resourceCapacity && typeof options.resourceCapacity === 'object' ? options.resourceCapacity : {};
  const done = new Set();
  const remaining = new Set(rows.map(row => row.id));
  const waves = [];
  const score = row => [critical.get(row.id) ?? 0, row.priority, row.risk, -row.estimatedCost, row.id];
  const compare = (a, b) => {
    const sa = score(a), sb = score(b);
    for (let i = 0; i < sa.length - 1; i++) if (sa[i] !== sb[i]) return sb[i] - sa[i];
    return String(sa.at(-1)).localeCompare(String(sb.at(-1)));
  };

  while (remaining.size) {
    const ready = [...remaining].map(id => byId.get(id))
      .filter(row => row.dependencies.every(dep => done.has(dep))).sort(compare);
    if (!ready.length) return { waves, order: waves.flatMap(w => w.map(x => x.id)), width: Math.max(0, ...waves.map(w => w.length)), criticalPath: Math.max(...critical.values(), 0), errors: ['SCHEDULER_STALLED'], unscheduled: [...remaining] };
    const wave = [];
    const roleCounts = new Map();
    const resourceCounts = new Map();
    for (const row of ready) {
      if (wave.length >= maxConcurrency) break;
      const roleLimit = Math.max(1, Math.floor(finite(roleCapacity[row.role], maxConcurrency)));
      if ((roleCounts.get(row.role) ?? 0) >= roleLimit) continue;
      if (wave.some(other => conflict(row, other))) continue;
      let resourceBlocked = false;
      for (const resource of row.resources) {
        const limit = Math.max(1, Math.floor(finite(resourceCapacity[resource], 1)));
        if ((resourceCounts.get(resource) ?? 0) >= limit) { resourceBlocked = true; break; }
      }
      if (resourceBlocked) continue;
      wave.push(row);
      roleCounts.set(row.role, (roleCounts.get(row.role) ?? 0) + 1);
      for (const resource of row.resources) resourceCounts.set(resource, (resourceCounts.get(resource) ?? 0) + 1);
    }
    // At least one ready task must advance even when its resource cap is tight.
    if (!wave.length) wave.push(ready[0]);
    waves.push(wave);
    for (const row of wave) { done.add(row.id); remaining.delete(row.id); }
  }
  return {
    waves: waves.map((wave, index) => wave.map(row => ({
      id: row.id, role: row.role, dependencies: row.dependencies,
      estimatedCost: row.estimatedCost, priority: row.priority,
      criticalPath: critical.get(row.id), wave: index
    }))),
    order: waves.flatMap(wave => wave.map(row => row.id)),
    width: Math.max(0, ...waves.map(wave => wave.length)),
    criticalPath: Math.max(...critical.values(), 0),
    errors: [],
    unscheduled: []
  };
}

function normalizeCandidate(candidate, index) {
  const id = String(candidate?.id ?? '').trim();
  const coverage = unique([
    ...list(candidate?.coverage),
    ...list(candidate?.goals),
    ...list(candidate?.keywords)
  ]).filter(Boolean);
  return {
    ...candidate,
    id: id || `candidate-${index + 1}`,
    coverage,
    prerequisites: unique(list(candidate?.prerequisites)),
    conflicts: unique(list(candidate?.conflicts)),
    cost: Math.max(0.01, finite(candidate?.cost, 1)),
    risk: Math.max(0, finite(candidate?.risk, 0)),
    quality: Math.max(0, finite(candidate?.quality, 1)),
    evidence: Math.max(0, finite(candidate?.evidence, 0.5)),
    priority: finite(candidate?.priority, 0)
  };
}

/**
 * Greedy constrained card selection. Required cards are preserved, optional
 * cards are chosen by marginal coverage per cost with risk and evidence terms.
 */
export function optimizeCardSelection(input = {}) {
  const rows = (Array.isArray(input.candidates) ? input.candidates : []).map(normalizeCandidate);
  const byId = new Map(rows.map(row => [row.id, row]));
  const goals = new Set(unique(list(input.goals)));
  for (const row of rows) for (const goal of row.coverage) goals.add(goal);
  const excluded = new Set(list(input.excludedIds));
  const required = new Set(list(input.requiredIds));
  const maxCards = Math.max(0, Math.floor(finite(input.maxCards, rows.length)));
  const budget = Math.max(0, finite(input.budget, Infinity));
  const riskBudget = Math.max(0, finite(input.riskBudget, Infinity));
  const selected = [];
  const selectedIds = new Set();
  const covered = new Set();
  const rejected = [];
  let totalCost = 0;
  let totalRisk = 0;

  const conflictWithSelected = row => row.conflicts.some(id => selectedIds.has(id)) || selected.some(other => other.conflicts.includes(row.id));
  const add = row => {
    if (!row || selectedIds.has(row.id)) return true;
    if (excluded.has(row.id)) { rejected.push({id: row.id, reason: 'excluded'}); return false; }
    if (conflictWithSelected(row)) { rejected.push({id: row.id, reason: 'conflict'}); return false; }
    if (selected.length >= maxCards || totalCost + row.cost > budget || totalRisk + row.risk > riskBudget) {
      rejected.push({id: row.id, reason: 'budget'}); return false;
    }
    selected.push(row); selectedIds.add(row.id); totalCost += row.cost; totalRisk += row.risk;
    for (const goal of row.coverage) covered.add(goal);
    return true;
  };
  const visiting = new Set();
  const addRequired = id => {
    if (selectedIds.has(id)) return true;
    const row = byId.get(id);
    if (!row) { rejected.push({id, reason: 'missing-required'}); return false; }
    if (visiting.has(id)) { rejected.push({id, reason: 'prerequisite-cycle'}); return false; }
    visiting.add(id);
    let ok = true;
    for (const dep of row.prerequisites) ok = addRequired(dep) && ok;
    visiting.delete(id);
    return add(row) && ok;
  };
  for (const id of required) addRequired(id);

  while (selected.length < maxCards) {
    const candidates = rows.filter(row => !selectedIds.has(row.id) && !excluded.has(row.id) && !conflictWithSelected(row));
    let best = null;
    for (const row of candidates) {
      if (row.prerequisites.some(id => !selectedIds.has(id) && !byId.has(id))) continue;
      if (totalCost + row.cost > budget || totalRisk + row.risk > riskBudget) continue;
      const gain = row.coverage.reduce((count, goal) => count + (covered.has(goal) ? 0 : 1), 0);
      const score = (gain * row.quality * Math.max(0.1, row.evidence) + row.priority * 0.1) / row.cost - row.risk * 0.2;
      const candidate = {row, gain, score};
      if (!best || candidate.score > best.score || candidate.score === best.score && row.id < best.row.id) best = candidate;
    }
    if (!best || best.gain === 0) break;
    if (!add(best.row)) break;
  }
  const uncovered = [...goals].filter(goal => !covered.has(goal));
  return {
    selected: selected.map(row => row.id),
    selectedCards: selected,
    rejected,
    uncovered,
    covered: [...covered],
    totalCost,
    totalRisk,
    objective: covered.size - totalCost * 0.1 - totalRisk * 0.2,
    complete: uncovered.length === 0
  };
}
