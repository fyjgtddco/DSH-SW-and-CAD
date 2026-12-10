import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { openJournal } from './guarded-memory.js';

const FIELDS = ['taskId', 'cardId', 'stepId', 'baselineVersion'];
const TOOL = 'engineering_analysis_step';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const equal = (a, b) => FIELDS.every(key => a?.[key] === b?.[key]);
const copy = value => JSON.parse(JSON.stringify(value));

function identity(value) {
  const result = {};
  for (const key of FIELDS) {
    if (typeof value?.[key] !== 'string' || !/^[\w.-]{1,120}$/.test(value[key])) {
      throw new Error('STEP_IDENTITY_INVALID: ' + key);
    }
    result[key] = value[key];
  }
  return result;
}

function dependencies(values, key) {
  if (!Array.isArray(values)) throw new Error('STEP_DEPENDENCIES_INVALID');
  return values.map(value => {
    if (typeof value?.name !== 'string' || !value.name.trim() ||
        !['string', 'number'].includes(typeof value.value) ||
        typeof value.unit !== 'string' ||
        !['human-confirmed', 'reviewed'].includes(value.status)) throw new Error('STEP_DEPENDENCY_UNCONFIRMED');
    const source = identity(value.source);
    if (source.taskId !== key.taskId || source.baselineVersion !== key.baselineVersion) {
      throw new Error('STEP_DEPENDENCY_VERSION_MISMATCH');
    }
    return { name: value.name, value: value.value, unit: value.unit, source, status: value.status };
  });
}

export function createStepMemory(ctx) {
  const agents = new Map();
  function entry(agent) {
    agents.set(agent.session.id, agent);
    const location = ctx.sessionPersistence.locate(agent.session.header);
    if (!location?.path) throw new Error('STEP_STORAGE_REQUIRED');
    const journal = openJournal(dirname(location.path), agent.session.id);
    return { agent, journal, state: journal.state() };
  }
  function save(item, step) {
    item.journal.save({ ...item.journal.state(), stepMemory: step });
  }
  function active(agent, key) {
    const item = entry(agent);
    if (item.state.pending || !item.state.stepMemory || item.state.stepMemory.phase !== 'active' ||
        !equal(item.state.stepMemory.identity, identity(key))) throw new Error('STEP_IDENTITY_MISMATCH');
    return item;
  }
  function lookup(id) {
    const agent = agents.get(id);
    const session = ctx.sessions.get(id);
    if (!agent && !session) return null;
    return entry(agent ?? { session });
  }
  const api = {
    manages(agent) { return Boolean(entry(agent).state.stepMemory); },
    enroll(agent) {
      const item = entry(agent);
      if (item.state.pending) throw new Error('STEP_STORAGE_RECOVERY_REQUIRED');
      if (!item.state.stepMemory) save(item, { phase: 'awaiting-task' });
    },
    activate(agent, envelope) {
      const item = entry(agent);
      if (item.state.pending) throw new Error('STEP_STORAGE_RECOVERY_REQUIRED');
      const previous = item.state.stepMemory;
      const key = identity(envelope);
      if (previous && !['closed', 'awaiting-task'].includes(previous.phase)) throw new Error('STEP_NOT_ARCHIVED');
      if (previous && equal(previous.identity, key)) throw new Error('STEP_ALREADY_CLOSED');
      if (typeof envelope.base !== 'string' || !envelope.base.trim() ||
          typeof envelope.packet !== 'string' || !envelope.packet.trim()) {
        throw new Error('STEP_ENVELOPE_INVALID');
      }
      const step = { identity: key, phase: 'active', base: envelope.base,
        packet: envelope.packet, dependencies: dependencies(envelope.dependencies, key),
        floor: agent.session.snapshotEvents().at(-1)?.seq ?? -1,
        executionId: randomUUID(), admitted: [], outputs: [], calls: {}, inFlight: false };
      save(item, step);
      return copy(key);
    },
    supply(agent, key, values) {
      const item = active(agent, key);
      const step = item.state.stepMemory;
      if (step.inFlight) throw new Error('STEP_REQUEST_IN_FLIGHT');
      const merged = new Map(step.dependencies.map(value => [value.name, value]));
      for (const value of dependencies(values, step.identity)) merged.set(value.name, value);
      save(item, { ...step, dependencies: [...merged.values()] });
    },
    admit(agent, key, message) {
      const item = active(agent, key);
      if (!message?.id || message.role !== 'user' ||
          message.content?.some(block => block.type !== 'text')) throw new Error('STEP_MESSAGE_INVALID');
      const step = item.state.stepMemory;
      if (!step.admitted.includes(message.id)) save(item, { ...step, admitted: [...step.admitted, message.id] });
    },
    close(agent, key, receipt) {
      const item = active(agent, key);
      const step = item.state.stepMemory;
      if (step.inFlight) throw new Error('STEP_REQUEST_IN_FLIGHT');
      const returned = new Set(agent.session.snapshotEvents()
        .filter(event => event.seq > step.floor && event.type === 'tool/result')
        .map(event => event.data.message.toolCallId));
      if (Object.keys(step.calls).some(id => !returned.has(id))) throw new Error('STEP_TOOLS_PENDING');
      for (const name of ['result', 'calculations']) {
        const proof = receipt?.[name];
        if (!proof?.path || !/^[a-f0-9]{64}$/.test(proof.sha256 ?? '')) throw new Error('STEP_ARCHIVE_REQUIRED');
        const bytes = readFileSync(proof.path);
        if (sha(bytes) !== proof.sha256 || !equal(JSON.parse(bytes.toString('utf8')).identity, step.identity)) {
          throw new Error('STEP_ARCHIVE_INVALID');
        }
      }
      save(item, { ...step, phase: 'closed', receipt: copy(receipt) });
    },
    project(options) {
      const item = lookup(options.sessionId);
      if (!item?.state.stepMemory) return null;
      const step = item.state.stepMemory;
      if (item.state.pending || step.phase !== 'active' || step.inFlight) throw new Error('STEP_CONTEXT_UNAVAILABLE');
      const messages = [
        { role: 'system', content: [{ type: 'text', text: step.base }] },
        { role: 'user', content: [{ type: 'text', text: JSON.stringify({
          ...step.identity, packet: step.packet, dependencies: step.dependencies,
        }) }] },
      ];
      const calls = new Set();
      for (const event of item.agent.session.snapshotEvents()) {
        if (event.seq <= step.floor) continue;
        const message = event.type === 'assistant/message' ? event.data.message
          : event.type === 'user/message' ? event.data : event.type === 'tool/result' ? event.data.message : null;
        if (!message) continue;
        if (message.role === 'user' && !step.admitted.includes(message.id)) continue;
        if (message.role === 'tool' && !calls.has(message.toolCallId ?? message.source?.callId)) continue;
        if (!['user', 'assistant', 'tool'].includes(message.role)) continue;
        const content = message.content.filter(block => block.type === 'text' || block.type === 'tool-call');
        if (message.role === 'assistant' && !step.outputs.includes(sha(JSON.stringify(content)))) continue;
        for (const block of content) {
          if (block.type !== 'tool-call') continue;
          if (![TOOL, 'ask_user_question'].includes(block.name)) throw new Error('STEP_TOOL_FORBIDDEN');
          calls.add(block.id);
        }
        if (content.length) messages.push({ role: message.role, content: copy(content),
          ...(message.role === 'tool' ? { toolCallId: message.toolCallId, isError: message.isError } : {}) });
      }
      const result = {};
      for (const key of ['provider', 'model', 'temperature', 'maxTokens', 'stop', 'reasoningEffort', 'signal']) {
        if (options[key] !== undefined) result[key] = options[key];
      }
      result.sessionId = step.executionId;
      result.messages = messages;
      result.tools = options.tools?.filter(tool => [TOOL, 'ask_user_question'].includes(tool.name));
      return { item, step, options: result };
    },
    stream(options, dispatch) {
      const projected = api.project(options);
      if (!projected) return dispatch(options);
      return (async function* () {
        const { item, step } = projected;
        const current = entry(item.agent).state.stepMemory;
        if (current?.phase !== 'active' || current.inFlight ||
            !equal(current.identity, step.identity)) throw new Error('STEP_STALE_REQUEST');
        save(item, { ...step, inFlight: true });
        const blocks = [];
        try {
          for await (const chunk of dispatch(projected.options)) {
            if (!equal(entry(item.agent).state.stepMemory?.identity, step.identity)) throw new Error('STEP_STALE_RESPONSE');
            if (chunk.type === 'block-end' && ['text', 'tool-call'].includes(chunk.block?.type)) blocks.push(copy(chunk.block));
            yield chunk;
          }
        } finally {
          const latest = entry(item.agent).state.stepMemory;
          const calls = { ...latest.calls };
          for (const block of blocks) {
            if (block.type !== 'tool-call') continue;
            try { calls[block.id] = { name: block.name, arguments: JSON.parse(block.arguments) }; }
            catch { /* Invalid arguments never acquire a tool execution permit. */ }
          }
          save(item, { ...latest, inFlight: false, calls,
            outputs: blocks.length ? [...latest.outputs, sha(JSON.stringify(blocks))] : latest.outputs });
        }
      })();
    },
    guard(exec) {
      if (!exec.agent || !api.manages(exec.agent)) return undefined;
      const state = entry(exec.agent).state;
      const step = state.stepMemory;
      if (state.pending || step.phase !== 'active') return 'STEP_CONTEXT_UNAVAILABLE';
      const issued = step.calls[exec.callId];
      if (!issued || issued.name !== exec.name || JSON.stringify(issued.arguments) !== JSON.stringify(exec.arguments)) return 'STEP_TOOL_NOT_ISSUED';
      if (exec.name === 'ask_user_question') return undefined;
      if (exec.name !== TOOL || !equal(step.identity, exec.arguments)) return 'STEP_TOOL_FORBIDDEN';
      return undefined;
    },
  };
  return Object.freeze(api);
}

export const inject = ['llm', 'tools', 'sessions', 'sessionPersistence'];

export function apply(ctx) {
  const api = createStepMemory(ctx);
  ctx.provide('engineeringStepMemory', api);
  const llm = ctx.llm;
  const stream = llm.stream;
  const prepare = llm.prepareCall;
  llm.stream = options => api.stream(options, clean => stream.call(llm, clean));
  llm.prepareCall = async (...args) => {
    const call = await prepare.apply(llm, args);
    return { ...call, stream: options => api.stream(options, clean => call.stream(clean)) };
  };
  ctx.tools.guard(exec => api.guard(exec));
  ctx.effect(() => () => { llm.stream = stream; llm.prepareCall = prepare; });
}
