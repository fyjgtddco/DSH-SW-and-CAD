import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStepMemory } from '../lib/step-memory.js';

const dir = mkdtempSync(join(tmpdir(), 'goldfish-deps-'));
const agent = { session: { id: 'worker', header: {}, snapshotEvents: () => [] } };
const ctx = { sessions: new Map([['worker', agent.session]]),
  sessionPersistence: { locate: () => ({ path: join(dir, 'session.jsonl') }) } };
const api = createStepMemory(ctx);
const key = { taskId: 'task', cardId: 'next', stepId: '3.16', baselineVersion: '9' };
const dependency = { name: 'torqueSum.estimatedTorqueNm', value: 3.54, unit: 'N*m',
  status: 'reviewed', source: { taskId: 'task', cardId: 'torqueSum', stepId: '3.13', baselineVersion: '8' } };

api.activate(agent, { ...key, isolated: true, base: 'fresh', packet: JSON.stringify({
  dependencyArchives: [{ cardId: 'torqueSum', field: 'estimatedTorqueNm', computedAtVersion: '8' }],
}), dependencies: [dependency] });
assert.equal(api.isActive(agent, key), true);
