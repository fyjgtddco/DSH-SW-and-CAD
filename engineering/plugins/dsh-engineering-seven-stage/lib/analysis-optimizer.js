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
  // Keywords discover cards. Only explicit capability bindings can cover a goal.
  const coverage = unique([...list(candidate?.coverage), ...list(candidate?.goals)]).filter(Boolean);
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
  const goals = new Set(list(input.goals).filter(goal => goal.trim()));
  const rows = (Array.isArray(input.candidates) ? input.candidates : []).map(normalizeCandidate);
  for (const row of rows) row.coverage = row.coverage.filter(goal => goals.has(goal));
  const byId = new Map(rows.map(row => [row.id, row]));
  const excluded = new Set(list(input.excludedIds));
  const required = new Set(list(input.requiredIds));
  const maxCards = Math.max(0, Math.floor(finite(input.maxCards, rows.length)));
  const budget = Math.max(0, finite(input.budget, Infinity));
  const riskBudget = Math.max(0, finite(input.riskBudget, Infinity));
  const selected = [];
  const selectedIds = new Set();
  const selectedConflicts = new Set();
  const covered = new Set();
  const rejected = [];
  let totalCost = 0;
  let totalRisk = 0;

  // Evaluate the whole dependency chain before committing any of it. A missing
  // or conflicting prerequisite must not leave either cost or coverage behind.
  function bundle(id, mandatory = false) {
    const pending = new Map();
    const pendingConflicts = new Set();
    const visiting = new Set();
    const gain = new Set();
    let cost = 0, risk = 0;
    function visit(key) {
      if (selectedIds.has(key) || pending.has(key)) return true;
      const row = byId.get(key);
      function reject(reason) {
        if (mandatory) rejected.push({id: key, reason});
        return false;
      }
      if (!row) return reject('missing-required');
      if (excluded.has(key)) return reject('excluded');
      if (visiting.has(key)) return reject('prerequisite-cycle');
      visiting.add(key);
      if (!row.prerequisites.every(visit)) return false;
      visiting.delete(key);
      if (selectedConflicts.has(key) || pendingConflicts.has(key) ||
          row.conflicts.some(other => other === key || selectedIds.has(other) || pending.has(other)))
        return reject('conflict');
      cost += row.cost;
      risk += row.risk;
      if (selected.length + pending.size >= maxCards || totalCost + cost > budget || totalRisk + risk > riskBudget)
        return reject('budget');
      pending.set(key, row);
      for (const other of row.conflicts) pendingConflicts.add(other);
      for (const goal of row.coverage) if (!covered.has(goal)) gain.add(goal);
      return true;
    }
    return visit(id) ? {pending, pendingConflicts, cost, risk, gain} : null;
  }

  function commit(group) {
    for (const [id, row] of group.pending) { selected.push(row); selectedIds.add(id); }
    for (const other of group.pendingConflicts) selectedConflicts.add(other);
    totalCost += group.cost;
    totalRisk += group.risk;
    for (const goal of group.gain) covered.add(goal);
  }
  for (const id of required) {
    const group = bundle(id, true);
    if (group) commit(group);
  }

  while (selected.length < maxCards && covered.size < goals.size) {
    let best = null;
    for (const row of rows) {
      if (selectedIds.has(row.id) || required.has(row.id) || !row.coverage.some(goal => !covered.has(goal))) continue;
      const group = bundle(row.id);
      if (!group) continue;
      const score = (group.gain.size * row.quality * Math.max(0.1, row.evidence) + row.priority * 0.1)
        / group.cost - group.risk * 0.2;
      if (!best || score > best.score || (score === best.score && row.id < best.id))
        best = {id: row.id, group, score};
    }
    if (!best) break;
    commit(best.group);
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
    complete: goals.size > 0 && uncovered.length === 0 && [...required].every(id => selectedIds.has(id))
  };
}
