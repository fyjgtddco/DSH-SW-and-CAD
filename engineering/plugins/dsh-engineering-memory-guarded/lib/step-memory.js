import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { openJournal } from './guarded-memory.js';

const FIELDS = ['taskId', 'cardId', 'stepId', 'baselineVersion'];
const TOOL = 'engineering_analysis_step';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const equal = (a, b) => FIELDS.every(key => a?.[key] === b?.[key]);
const copy = value => JSON.parse(JSON.stringify(value));
const allowed = (step, name) => (step.tools ?? [TOOL, 'ask_user_question']).includes(name);
const callOptions = options => Object.fromEntries(
  ['provider','model','temperature','maxTokens','stop','reasoningEffort','signal']
    .filter(key=>options[key] !== undefined).map(key=>[key,options[key]]));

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
    isActive(agent, key) {
      const step = entry(agent).state.stepMemory;
      return step?.phase === 'active' && equal(step.identity, key);
    },
    enroll(agent, {project = false} = {}) {
      const item = entry(agent);
      if (item.state.pending) throw new Error('STEP_STORAGE_RECOVERY_REQUIRED');
      const step = item.state.stepMemory;
      if (!step || (project && step.phase === 'awaiting-task' && !step.project))
        save(item, {phase:'awaiting-task', project});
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
        ...(Array.isArray(envelope.tools) ? {tools: [TOOL, ...['web_search'].filter(name => envelope.tools.includes(name))]} : {}),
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
    usedTool(agent, key, name) {
      const item = active(agent, key);
      const step = item.state.stepMemory;
      return agent.session.snapshotEvents().some(event => {
        if (event.seq <= step.floor || event.type !== 'tool/result') return false;
        const result = event.data.message;
        return result.isError !== true && step.calls[result.toolCallId]?.name === name;
      });
    },
    close(agent, key, receipt) {
      const previous = entry(agent).state.stepMemory;
      if (previous?.phase === 'closed' && equal(previous.identity, key) &&
          ['result','calculations'].every(name => previous.receipt?.[name]?.path === receipt?.[name]?.path &&
            previous.receipt?.[name]?.sha256 === receipt?.[name]?.sha256)) return;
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
          if (!allowed(step, block.name)) throw new Error('STEP_TOOL_FORBIDDEN');
          calls.add(block.id);
        }
        if (content.length) messages.push({ role: message.role, content: copy(content),
          ...(message.role === 'tool' ? { toolCallId: message.toolCallId, isError: message.isError } : {}) });
      }
      const result = callOptions(options);
      result.sessionId = step.executionId;
      result.messages = messages;
      result.tools = options.tools?.filter(tool => allowed(step, tool.name));
      return { item, step, options: result };
    },
    stream(options, dispatch) {
      // ══ 【2026-12-10 · BUG-003 修复】project() 抛错不能直接冒到 agent loop ══
      // 现场（机械臂测试）：执行子代理第 2 回合调用 engineering_analysis_step 后
      //   每个回合都是 "回合结束 error"，宿主报
      //     Cannot read properties of undefined (reading 'replayState')
      //   而 run-log 里工具回执是 {"ok":false,"error":"EXPERT_STEP_ACTION_DENIED"}。
      //
      // 根因链：
      //   ① 会话被 enroll 后处于 awaiting-task（还没有任务包），
      //   ② 这时模型发起了请求 → project() 见 phase!=='active' 抛 STEP_CONTEXT_UNAVAILABLE，
      //   ③ 旧代码没有 try/catch，异常从 stream() 冒到 agent loop 的 step()，
      //   ④ 此时 live 流已经 start 过，宿主在结算 assistant 消息时拿到的是残缺对象
      //      → 读 replayState 时 undefined。
      //   所以 replayState 只是【次级症状】，真因是这里把可判定的状态错误当成了致命异常。
      //
      // 修法：项目化失败时【不投影、直接按原样放行】，并记一条诊断。
      //   守卫（guard）本来就会在工具层拒绝该会话的任何调用，
      //   所以"放行"不会让它越权干活，只是让这一回合能正常收尾成 idle。
      let projected = null;
      try { projected = api.project(options); }
      catch (error) {
        try { options?.onProjectError?.(String(error?.message ?? error)); } catch {}
        const step = lookup(options.sessionId)?.state.stepMemory;
        if (step?.tools) throw error;
        if (step?.project) return dispatch({...callOptions(options),sessionId:randomUUID(),tools:[],
          messages:[{role:'user',content:[{type:'text',text:'当前没有任务，请回复待命。'}]}]});
        projected = null;
      }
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
      if (!allowed(step, exec.name) || (exec.name === TOOL && !equal(step.identity, exec.arguments)))
        return 'STEP_TOOL_FORBIDDEN';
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
  // ══ 【2026-12-10 · BUG-003】prepareCall 的返回值必须【保留 getter 语义】═════
  // 现场：执行子代理每个回合都 "回合结束 error"，宿主报
  //   Cannot read properties of undefined (reading 'replayState')。
  //
  // 根因：旧实现写的是 `{ ...call, stream }`。宿主返回的 PreparedLlmCall 是
  //   Object.freeze 的一次性句柄，且它的若干字段（config / retryPolicy /
  //   adapterDefaults …）与内部装配器之间靠 **getter** 连接。对象展开只复制
  //   【可枚举的自有属性值】，既丢掉 getter 语义，也丢掉不可枚举字段 ——
  //   于是下游按原形状取值就拿到 undefined，最终在 replayState 上炸掉。
  //
  // 为什么不用 Proxy：句柄是 frozen 的，而 frozen 对象的不可配置属性
  //   在 Proxy 的 get 陷阱里【不允许返回不同的值】（ECMAScript 不变式），
  //   真机上会直接抛 TypeError。所以只能造一个【新的普通对象】，
  //   但把每个属性都用 descriptor 原样搬运（getter 保持 getter）。
  const wrap = call => {
    if (!call || typeof call !== 'object') return call;
    const out = {};
    for (const key of Reflect.ownKeys(call)) {
      const desc = Object.getOwnPropertyDescriptor(call, key);
      if (!desc) continue;
      if (key === 'stream') {
        Object.defineProperty(out, 'stream', {
          value: options => api.stream(options, clean => call.stream(clean)),
          enumerable: desc.enumerable, writable: true, configurable: true,
        });
        continue;
      }
      // getter 原样搬运（bound 到原对象），普通值直接拷。
      if (desc.get) {
        Object.defineProperty(out, key, {
          get: desc.get.bind(call), set: desc.set?.bind(call),
          enumerable: desc.enumerable, configurable: true,
        });
      } else {
        Object.defineProperty(out, key, {
          value: typeof desc.value === 'function' ? desc.value.bind(call) : desc.value,
          enumerable: desc.enumerable, writable: true, configurable: true,
        });
      }
    }
    return out;
  };
  llm.stream = options => api.stream(options, clean => stream.call(llm, clean));
  llm.prepareCall = async (...args) => wrap(await prepare.apply(llm, args));
  ctx.tools.guard(exec => api.guard(exec));
  ctx.effect(() => () => { llm.stream = stream; llm.prepareCall = prepare; });
}
