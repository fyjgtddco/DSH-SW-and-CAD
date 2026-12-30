import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { openJournal } from './journal.js';

/**
 * 步骤记忆（engineeringStepMemory）— 2026-12-22 从已删除的 dsh-engineering-memory-guarded
 * 迁入金鱼记忆插件（dsh-engineering-context-isolation）。本文件只负责步骤隔离/准入/
 * 工具守卫与持久化；由同包的 lib/index.js 在 apply() 里调用 apply(ctx) 安装。
 * 单独导出 createStepMemory / apply 供测试与外部复用（原导入路径已变更）。
 */

const FIELDS = ['taskId', 'cardId', 'stepId', 'baselineVersion'];
const TOOL = 'engineering_analysis_step';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const equal = (a, b) => FIELDS.every(key => a?.[key] === b?.[key]);
const copy = value => JSON.parse(JSON.stringify(value));
const permitFor = (step, message) => step.isolated ? sha(JSON.stringify([message.id, message.content])) : message.id;
const allowed = (step, name) => (step.tools ?? [TOOL, 'ask_user_question']).includes(name);

// snapshotEvents 是追加日志。压缩后的 replace 只能改写本步同一回执的正文，
// 不能算作第二次调用、给缺失的原回执补签，或改变成败与所属步骤。
function stepResults(events, step) {
  const results = new Map(), calls = new Map();
  for (const { type, seq, data, surfaceOp, sourceEventSeqs } of events) {
    if (!Number.isSafeInteger(seq) || seq <= step.floor) continue;
    if (type === 'assistant/message' && Array.isArray(data?.message?.content) && (surfaceOp === 'append' || surfaceOp === undefined)) {
      for (const b of data.message.content)
        if (b?.type === 'tool-call' && !calls.has(b.id)) calls.set(b.id, data);
    }
    if (type !== 'tool/result') continue;
    const m = data?.message, id = m?.toolCallId;
    if (m?.role !== 'tool' || typeof id !== 'string' || !id || (m.source && (m.source.kind !== 'tool' || m.source.callId !== id)) ||
        !Array.isArray(m.content) || (m.isError !== undefined && typeof m.isError !== 'boolean')) continue;
    const content = m.content.filter(b => b?.type === 'text' && typeof b.text === 'string');
    if (!content.length) continue;
    const current = results.get(id);
    if (surfaceOp === 'append' || surfaceOp === undefined) {
      // 计入工具使用和归档结算的原回执也必须与同一轮调用配对。旧日志可能只有工具回执。
      const call = calls.get(id);
      if (call && (call.turn !== data.turn || call.step !== data.step)) continue;
      if (!current) results.set(id, { seq, latest:seq, data, content });
      continue;
    }
    const target = surfaceOp?.startSeq;
    if (!current || surfaceOp?.op !== 'replace' || target !== surfaceOp.endSeq || seq <= current.latest ||
        (target !== current.seq && target !== current.latest) ||
        (sourceEventSeqs !== undefined && (!Array.isArray(sourceEventSeqs) || sourceEventSeqs.length !== 1 || sourceEventSeqs[0] !== target)) ||
        data.turn !== current.data.turn || data.step !== current.data.step ||
        m.id !== current.data.message.id || m.isError !== current.data.message.isError) continue;
    current.latest = seq;
    current.content = content;
  }
  return results;
}
// ══ 【2026-12-18 · BUG-002 修复】退化重复输出不得进入步骤记忆指纹与回放 ══
// 现场：worker 第 5 回合把同一句「请回答 3 道题」复述到 102091 字符（仅 222 个不同字符），
//   随后以 EMPTY_RESPONSE 崩掉。旧 stream() 把该回合的 text 块照常写入 outputs 指纹，
//   之后每次 project() 都把这 10 万字符回放给模型（单次请求 6.7 万输入 token），
//   继续诱发重复退化。
// 判据：长文本 + 8-gram 采样多样性极低（固定步长取 8 字符片段，去重后占比 < 8%）。
//   实测：真实崩溃输出(102091字) 采样多样性 0.04；正常技术长文/中英混排 0.8~0.95；
//   反复粘贴同一段的退化文本 < 0.02。用 8-gram 而非“不同字符数”：中文正常长文
//   字符去重率本来就只有 ~0.5%，按字符判会把正常长回复误杀。
const DEGENERATE_MIN_CHARS = 6000;
const DEGENERATE_SAMPLE_GRAMS = 2000;
const DEGENERATE_MAX_SAMPLE_RATIO = 0.08;
function degenerateText(text) {
  if (typeof text !== 'string' || text.length < DEGENERATE_MIN_CHARS) return false;
  const step = Math.max(1, Math.floor(text.length / DEGENERATE_SAMPLE_GRAMS));
  const seen = new Set();
  let count = 0;
  for (let i = 0; i + 8 <= text.length; i += step) { seen.add(text.slice(i, i + 8)); count++; }
  return count >= 1000 && seen.size / count < DEGENERATE_MAX_SAMPLE_RATIO;
}
function degenerateBlocks(blocks) {
  return Array.isArray(blocks) && blocks.some(block => block?.type === 'text' && degenerateText(block.text));
}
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

function declaredDependencyVersions(packet) {
  try {
    const parsed = JSON.parse(packet);
    const rows = Array.isArray(parsed?.dependencyArchives) ? parsed.dependencyArchives : [];
    return new Map(rows
      .filter(row => typeof row?.cardId === 'string' && typeof row?.field === 'string' &&
        typeof row?.computedAtVersion === 'string')
      .map(row => [`${row.cardId}.${row.field}`, row.computedAtVersion]));
  } catch {
    return new Map();
  }
}

function dependencies(values, key, declaredVersions = new Map()) {
  if (!Array.isArray(values)) throw new Error('STEP_DEPENDENCIES_INVALID');
  return values.map(value => {
    if (typeof value?.name !== 'string' || !value.name.trim() ||
        !['string', 'number'].includes(typeof value.value) ||
        typeof value.unit !== 'string' ||
        !['human-confirmed', 'reviewed'].includes(value.status)) throw new Error('STEP_DEPENDENCY_UNCONFIRMED');
    const source = identity(value.source);
    const archivedVersion = declaredVersions.get(value.name);
    const sameBaseline = source.baselineVersion === key.baselineVersion;
    const declaredArchived = archivedVersion === source.baselineVersion;
    if (source.taskId !== key.taskId || (!sameBaseline && !declaredArchived)) {
      throw Object.assign(new Error('STEP_DEPENDENCY_VERSION_MISMATCH'), {dependency:{
        name:value.name,expectedBaseline:key.baselineVersion,sourceBaseline:source.baselineVersion,
        archivedBaseline:archivedVersion,sourceTaskId:source.taskId}});
    }
    return { name: value.name, value: value.value, unit: value.unit, source, status: value.status };
  });
}

// 主机在 max-tokens 时会丢弃工具块。仅只读预检可补最后一个外层 }，不移动字段。
// 扫描时跳过带转义的字符串，并拒绝重名键，避免 JSON.parse 悄悄选取最后一个值。
function repairToolEnvelope(raw, key) {
  const objects = [];
  let remove = -1;
  try {
    for (const { 0: token, 1: colon, index } of raw.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
      if (token === '{') objects.push(new Set());
      else if (token === '}') {
        if (objects.length === 1 && remove < 0) {
          const tail = raw.slice(index + 1);
          if (/^\s*}\s*$/.test(tail)) { remove = raw.lastIndexOf('}'); break; }
          if (!/^\s*,\s*"(?:taskId|stepId|cardId|baselineVersion)"\s*:/.test(tail)) return;
          remove = index;
          continue;
        }
        objects.pop();
      } else if (colon) {
        const name = JSON.parse(token.slice(0, -colon.length)), keys = objects.at(-1);
        if (!keys || keys.has(name) || (remove >= 0 && !FIELDS.includes(name))) return;
        keys.add(name);
      }
    }
    const missing = remove < 0;
    if (missing && (objects.length !== 1 || key.cardId !== 'route' || !raw.trimEnd().endsWith('}'))) return;
    const fixed = missing ? raw + '}' : raw.slice(0, remove) + raw.slice(remove + 1);
    const args = JSON.parse(fixed);
    if (!equal(args, key) || Object.keys(args).length !== FIELDS.length + 2 ||
        !args.data || typeof args.data !== 'object' || Array.isArray(args.data)) return;
    const { parameters, previewId } = args.data;
    if (!(parameters && typeof parameters === 'object' && !Array.isArray(parameters)) &&
        !(key.cardId === 'route' && typeof previewId === 'string' && previewId.trim())) return;
    if (args.action !== 'submit' && !(key.cardId === 'route' && args.action === 'validate_route')) return;
    if (missing && (args.action !== 'validate_route' || FIELDS.some(k => Object.hasOwn(args.data, k)))) return;
    return { fixed, kind: missing ? 'missing-root-brace' : 'extra-root-brace' };
  } catch { /* 结构仍不完整，保留原始中断。 */ }
}

// 只暂存单个工具调用的收尾帧。block-end 是宿主和工具守卫共同采用的最终参数。
async function* checkedToolStream(chunks, step, options, repair) {
  const { cardId, stepId } = step.identity;
  const eligible = (stepId === '2.1' && cardId === 'route') || (stepId === '2.4' && cardId === 'dsh-design-audit');
  if (!step.isolated || !eligible || !options.tools?.some(t => t.name === TOOL)) {
    yield* chunks;
    return;
  }
  let index, id, delta = '', tokens, tail, single = true;
  for await (const chunk of chunks) {
    if (chunk.type === 'usage') tokens = chunk.usage?.outputTokens;
    if (chunk.type === 'block-start' && chunk.blockType !== 'reasoning') {
      if (index !== undefined || chunk.blockType !== 'tool-call' || !Number.isInteger(chunk.index)) single = false;
      index = chunk.index;
    }
    if (chunk.type === 'block-end' && !['reasoning', 'tool-call'].includes(chunk.block?.type)) single = false;
    if (chunk.type === 'tool-call-delta') {
      id ??= chunk.id;
      if (index === undefined || index !== chunk.index || id !== chunk.id || (chunk.name && chunk.name !== TOOL) ||
          typeof chunk.argumentsDelta !== 'string' || delta.length + chunk.argumentsDelta.length >= 350_000) single = false;
      if (single) delta += chunk.argumentsDelta;
    }
    if (tail) {
      if (tail.length < 3 && (chunk.type === 'usage' || (chunk.type === 'block-end' && chunk.block?.type === 'reasoning'))) {
        tail.push(chunk);
        continue;
      }
      if (single && chunk.type === 'finish' && chunk.reason?.kind === 'max-tokens' &&
          !chunk.replayState && !options.signal?.aborted && Number.isSafeInteger(tokens) && tokens > 0 &&
          (options.maxTokens == null || tokens < options.maxTokens)) {
        const result = repairToolEnvelope(delta, step.identity);
        if (result) {
          repair.id = id;
          repair.kind = result.kind;
          yield { ...tail[0], block: { ...tail[0].block, arguments: result.fixed } };
          yield* tail.slice(1);
          tail = undefined;
          single = false;
          repair.completed = !options.signal?.aborted;
          yield repair.completed ? { ...chunk, reason: { kind: 'tool-calls' } } : chunk;
          continue;
        }
      }
      yield* tail;
      tail = undefined;
      single = false;
    }
    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') {
      if (single && index === chunk.index && typeof id === 'string' && id && id === chunk.block.id &&
          chunk.block.name === TOOL && !(id in step.calls) && delta === chunk.block.arguments) {
        tail = [chunk];
        continue;
      }
      single = false;
    }
    yield chunk;
  }
  if (tail) yield* tail;
}

export function createStepMemory(ctx) {
  const agents = new Map();
  function entry(agent) {
    agents.set(agent.session.id, agent);
    const location = ctx.sessionPersistence.locate(agent.session.header);
    if (!location?.path) throw new Error('STEP_STORAGE_REQUIRED');
    const journal = openJournal(dirname(location.path), agent.session.id);
    return { agent, journal, path: location.path, state: journal.state() };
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
    lastUsage(agent, key) {
      if (!agent) return;
      const step=entry(agent).state.stepMemory;
      if (step && equal(step.identity, identity(key))) return copy(step.lastUsage ?? {});
    },
    validateDependencies(key, packet, values) {
      dependencies(values, identity(key), declaredDependencyVersions(packet));
    },
    canReuse(agent, key) {
      const {state} = entry(agent);
      const previous = state.stepMemory;
      return !state.pending && previous?.phase === 'closed' && !previous.inFlight &&
        previous.identity?.taskId === key.taskId && !equal(previous.identity, key);
    },
    manages(agent) { return Boolean(entry(agent).state.stepMemory); },
    isActive(agent, key) {
      const step = entry(agent).state.stepMemory;
      return step?.phase === 'active' && equal(step.identity, key);
    },
    // ══ 【2026-12-24 · OBS-006】步骤记忆 inFlight 残留的只读探测与冷恢复复位 ═══════════
    // 现场（task 20261224_083351_20641E31）：DSH 关闭打断 Turn 5，子代理 f6c732f5 的步骤记忆
    //   agent.json 残留 inFlight:true。正常流结束会在 stream() 的 finally 里清零；进程异常消失时
    //   finally 永不执行，于是磁盘记录永久停在 inFlight:true。DSH 重启后先前的模型流早已不存在，
    //   冷恢复的 worker 第一回合就因 project() 见 inFlight 抛 STEP_CONTEXT_UNAVAILABLE 而零输出死亡。
    // 修复：提供 isInFlight / clearStaleInflight 供七阶段插件在「宿主冷恢复（agent/created）」路径调用，
    //   只清残留标志，不碰 identity/calls/outputs；运行中的活跃流在内存里，宿主恢复不会对它调用此方法。
    isInFlight(agent, key) {
      const step = entry(agent).state.stepMemory;
      return step?.phase === 'active' && equal(step.identity, key) && step.inFlight === true;
    },
    clearStaleInflight(target) {
      let item;
      if (typeof target === 'string') {
        const agent = agents.get(target);
        if (!agent) return false;
        item = entry(agent);
      } else if (target?.session?.id) {
        item = entry(target);
      } else return false;
      const step = item.state.stepMemory;
      if (!step || step.phase !== 'active' || step.inFlight !== true) return false;
      save(item, { ...step, inFlight: false });
      return true;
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
      const isolated = envelope.isolated === true;
      const dependencyArchives = declaredDependencyVersions(envelope.packet);
      const step = { identity: key, phase: 'active', base: envelope.base,
        ...(isolated ? { isolated, tools: [TOOL] } :
          Array.isArray(envelope.tools) ? {tools: [TOOL, ...['web_search'].filter(name => envelope.tools.includes(name))]} : {}),
        packet: envelope.packet, dependencyArchives: [...dependencyArchives],
        dependencies: dependencies(envelope.dependencies, key, dependencyArchives),
        floor: agent.session.snapshotEvents().at(-1)?.seq ?? -1,
        executionId: randomUUID(), admitted: [], outputs: [], calls: {}, inFlight: false };
      save(item, step);
      return copy(key);
    },
    // Only replace the planner's projection. Keep tool permits and the isolation boundary intact.
    refreshRoute(agent, key, packet) {
      const item = active(agent, key), step = item.state.stepMemory;
      if (step.identity.cardId !== 'route' || step.inFlight) throw new Error('STEP_CONTEXT_UNAVAILABLE');
      const template = JSON.parse(packet)?.submission;
      const draft = (template?.data ?? template?.dataJson)?.draftId;
      if (typeof draft !== 'string' || !draft) throw new Error('STEP_ENVELOPE_INVALID');
      save(item, { ...step, packet });
    },
    supply(agent, key, values) {
      const item = active(agent, key);
      const step = item.state.stepMemory;
      if (step.inFlight) throw new Error('STEP_REQUEST_IN_FLIGHT');
      const merged = new Map(step.dependencies.map(value => [value.name, value]));
      const declaredVersions = new Map(step.dependencyArchives ?? []);
      for (const value of dependencies(values, step.identity, declaredVersions)) merged.set(value.name, value);
      const mergedDeps = [...merged.values()];
      // ══ 【2026-12-18 · BUG-01 修复】supply 后让任务包里的 confirmedInputs 同步更新 ══
      // 现场：capture 已把真人答案写入 dependencies（journal 可查），但 worker 冷恢复后
      //   packet.confirmedInputs 仍是 {}，模型据此以为"回执还没到"，反复结束回合不 submit。
      // 修法：把 human-confirmed 依赖同步写进 packet.confirmedInputs，并随任务包一起投影。
      let packet = step.packet;
      try {
        const parsed = JSON.parse(packet);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const confirmed = (parsed.confirmedInputs && typeof parsed.confirmedInputs === 'object' && !Array.isArray(parsed.confirmedInputs))
            ? { ...parsed.confirmedInputs } : {};
          for (const dep of mergedDeps) {
            if (dep.status === 'human-confirmed') confirmed[dep.name] = { value: dep.value, unit: dep.unit, status: dep.status };
          }
          parsed.confirmedInputs = confirmed;
          packet = JSON.stringify(parsed);
        }
      } catch { /* 非 JSON 任务包保持原文，不阻断 supply */ }
      save(item, { ...step, dependencies: mergedDeps, packet });
    },
    admit(agent, key, message) {
      const item = active(agent, key);
      if (!message?.id || message.role !== 'user' ||
          message.content?.some(block => block.type !== 'text')) throw new Error('STEP_MESSAGE_INVALID');
      const step = item.state.stepMemory;
      const permit = permitFor(step, message);
      if (!step.admitted.includes(permit)) save(item, { ...step, admitted: [...step.admitted, permit] });
    },
    // ══ 【2026-12-18 · BUG-003 修复】宿主认领进模型请求的 user 消息必须自动准入 ══
    // 现场（19:07 机械臂任务）：插件通过 subagents.prompt 冷恢复 / 根对话 send_message /
    //   同一步唤醒文案投递给 worker 的用户消息，在 project() 里因 step.admitted 为空被【整条过滤掉】。
    //   worker 模型始终只看到最初那份任务包和旧答复，收不到「请复用已确认输入并 submit」的新消息，
    //   于是反复输出「请回答那 3 道题」，最终 64000 token 仍无有效内容 → EMPTY_RESPONSE。
    // 修法：在宿主 agent/pre-step 认领消息（先于本次模型请求）时，把发给当前 active worker 的
    //   有效输入（真人 user 消息、父代理 agent-message、插件自己的唤醒文案）写入 admitted。
    //   只放行这三类来源；UI 守卫催办（plugin:dsh-engineering-ui）与系统提醒（ptc-mode /
    //   runtime-context / skill-catalog）不进入投影，避免模型上下文被无关消息污染。
    admitPending(agent, message) {
      if (!agent?.session?.id) return false;
      let item;
      try { item = entry(agent); } catch { return false; }
      const step = item.state?.stepMemory;
      if (item.state?.pending || !step || step.isolated || step.phase !== 'active') return false;
      if (!message?.id || message.role !== 'user' || !Array.isArray(message.content) ||
          !message.content.length || message.content.some(block => block?.type !== 'text')) return false;
      const kind = message.source?.kind;
      if (!['user', 'agent-message', 'plugin:dsh-engineering-seven-stage'].includes(kind)) return false;
      if (!step.admitted.includes(message.id)) save(item, { ...step, admitted: [...step.admitted, message.id] });
      return true;
    },
    usedTool(agent, key, name) {
      const item = active(agent, key);
      const step = item.state.stepMemory;
      for (const [id, result] of stepResults(agent.session.snapshotEvents(), step))
        if (!result.data.message.isError && step.calls[id]?.name === name) return true;
      return false;
    },
    close(agent, key, receipt) {
      const previous = entry(agent).state.stepMemory;
      if (previous?.phase === 'closed' && equal(previous.identity, key) &&
          ['result','calculations'].every(name => previous.receipt?.[name]?.path === receipt?.[name]?.path &&
            previous.receipt?.[name]?.sha256 === receipt?.[name]?.sha256)) return;
      const item = active(agent, key);
      const step = item.state.stepMemory;
      if (step.inFlight) throw new Error('STEP_REQUEST_IN_FLIGHT');
      // ══ 【2026-12-23 · BUG-003 后续修复】已提交成功的步骤不得被「幽灵调用」永久卡在 closing ══
      // 现场（task 20261223_174157_2462AEBA，2.1 route）：总控提交成功（ok:true, phase:closing），
      //   归档回执已落盘，但 steps.calls 里残留 2 个没有对应 tool/result 的 submit 调用 id
      //   （来自早期模型流重试/中断，会话日志里根本不存在这两个调用），close() 每次都抛
      //   STEP_TOOLS_PENDING；expert-cards 把该错误当成“正常在途等待”静默保留 pendingClose，
      //   于是 phase 永远 closing、completed 永远 0。pendingClose 只会在 submit 已成功、
      //   归档文件校验通过并写入后才出现，所以：
      //   · 仍然保留对真实在途调用的检查：没有回执的读卡/检索/提问等调用继续等待；
      //   · 只忽略「action=submit」且从未拿到回执的幽灵调用：成功提交的 submit 必定有回执
      //     （正是它触发了 pendingClose 与本次 close），失败提交也有回执；没有回执的 submit
      //     只可能是被模型流重试/中断丢弃、从未真正执行的残留记录，不能让它永久阻塞归档。
      const returned = stepResults(agent.session.snapshotEvents(), step);
      const pending = Object.keys(step.calls).filter(id => !returned.has(id) &&
        step.calls[id]?.arguments?.action !== 'submit');
      if (pending.length) throw new Error('STEP_TOOLS_PENDING');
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
      // ══ 【2026-12-18 · BUG-01 修复】把真人已确认输入作为显式提示块随任务包投影 ══
      // 现场：worker 冷恢复后只看到首条任务包里的 dependencies 数组（且 packet.confirmedInputs 为空），
      //   模型仍按旧认知回复"等待真人回执"，不消费已回填答案 → 活锁。
      // 现在：只要有 status=human-confirmed 的依赖，就在同一条 user 消息里追加一个明确的
      //   文本块，逐项列出已确认答案并指示直接复用、不要重复 request、完成后 submit。
      const confirmedDeps = step.dependencies.filter(dep => dep.status === 'human-confirmed');
      const confirmedNote = confirmedDeps.length ? {
        type: 'text',
        text: '【真人已确认的输入（dependencies 中 status=human-confirmed）】\n'
          + confirmedDeps.map(dep => '- ' + dep.name + ' = ' + String(dep.value)
            + (dep.unit && dep.unit !== 'text' ? ' ' + dep.unit : '')).join('\n')
          + '\n以上是主对话经 ask_user_question 采集并 capture 回填的真人确认答案，已写入本步 dependencies 与 packet.confirmedInputs。'
          + '请直接复用这些答案继续当前步骤：不要再次 request 已确认的字段；信息足够时按 base/packet 要求调用 engineering_analysis_step action=submit 提交本步结果。',
      } : null;
      const messages = [
        { role: 'system', content: [{ type: 'text', text: step.base }] },
        { role: 'user', content: [{ type: 'text', text: JSON.stringify({
          ...step.identity, packet: step.packet, dependencies: step.dependencies,
        }) }, ...(confirmedNote ? [confirmedNote] : [])] },
      ];
      const events = item.agent.session.snapshotEvents();
      const results = stepResults(events, step);
      for (const event of events) {
        if (!Number.isSafeInteger(event.seq) || event.seq <= step.floor ||
            (event.surfaceOp !== undefined && event.surfaceOp !== 'append')) continue;
        const message = event.type === 'assistant/message' ? event.data?.message
          : event.type === 'user/message' ? event.data : null;
        if (!Array.isArray(message?.content) || event.type !== message.role + '/message') continue;
        if (message.role === 'user' && !step.admitted.includes(permitFor(step, message))) continue;
        // 内容投影与 stream() 记账保持同一白名单：只有 text / tool-call 进入投影与指纹。
        // reasoning 是模型私有草稿：既不在 outputs 指纹里，也可能在签名、redacted 或
        // 不透明 replayState.blocks 上与宿主不一致；一旦带回去，pi-ai replayedAssistant
        // 会因 block 数量/类型不匹配整条降级或报错。所以只搬运已记账的 text/tool-call。
        let content = message.content.filter(block => block?.type === 'text' || (message.role === 'assistant' && block?.type === 'tool-call'));
        // 【2026-12-18 · BUG-002】历史日志里已经记账的退化重复输出同样不得回放。
        if (message.role === 'assistant' && degenerateBlocks(content)) continue;
        if (message.role === 'assistant' && !step.outputs.includes(sha(JSON.stringify(content)))) continue;
        // 先核验整条模型输出，再仅回放完整的调用对。并发回执按调用顺序紧随原消息。
        const paired = [];
        content = content.filter(block => {
          if (block.type !== 'tool-call') return true;
          if (!allowed(step, block.name)) throw new Error('STEP_TOOL_FORBIDDEN');
          const result = results.get(block.id);
          if (!result || result.seq <= event.seq || result.data.turn !== event.data.turn || result.data.step !== event.data.step) return false;
          results.delete(block.id);
          paired.push({ role:'tool', toolCallId:block.id, source:{ kind:'tool', callId:block.id },
            content:copy(result.content), isError:result.data.message.isError });
          return true;
        });
        // ══ 【2026-12-18 · 修复 replayState 崩溃】assistant 消息必须保留 source ══════════
        // 宿主 dsh-llm.adapterStream → forAdapter() 和 pi-ai 的 toPiAssistant() 都会读
        //   message.source.replayState；旧投影只留下 role/content/toolCallId，source 丢失，
        //   工具调用后的下一轮模型请求必然抛
        //   Cannot read properties of undefined (reading 'replayState')。
        // source 属于本轮模型输出的宿主元数据（provider/model/replayState），只读复制，
        // 不改变投影白名单与内容指纹。
        // source 与 content 必须成对保留：宿主对 assistant 消息的 source 只认 replayState 的
        // 原始形状。若投影裁掉了 reasoning 等块，而 source.replayState 仍按完整原内容记录，
        // 两者就不一致了。这里按 source 与投影后的 content 是否匹配来决定：匹配则原样保留
        // replayState（同模型同适配器可原生重放），不匹配则只保留 provider/model 元数据
        // （宿主 forAdapter/pi-ai 会安全降级为 provider-neutral 历史）。
        let source;
        if (step.isolated && message.role === 'assistant') {
          // 只重放本步已核验的正文，不带供应商会话引用或不透明的 replayState。
          source = { kind: 'model', provider: message.source?.provider, model: message.source?.model };
        } else if (message.role === 'assistant' && message.source && typeof message.source === 'object') {
          source = copy(message.source);
          const replay = source.replayState;
          const blocks = replay && typeof replay === 'object' ? (Array.isArray(replay.blocks) ? replay.blocks : null) : null;
          if (replay !== undefined && (!blocks || blocks.length !== content.length ||
              blocks.some((block, index) => block?.type !== content[index]?.type))) {
            delete source.replayState;
          }
        }
        if (content.length) messages.push({ role: message.role, content: copy(content), ...(source ? { source } : {}) }, ...paired);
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
      // 隔离步骤投影失败必须停止，不能把原始历史发给模型。项目待命只能发送空白待命指令。
      let projected = null;
      try { projected = api.project(options); }
      catch (error) {
        try { options?.onProjectError?.(String(error?.message ?? error)); } catch {}
        const step = lookup(options.sessionId)?.state.stepMemory;
        if (step?.isolated || step?.tools) throw error;
        if (step?.project) return dispatch({...callOptions(options),sessionId:randomUUID(),tools:[],
          messages:[{role:'user',content:[{type:'text',text:'当前没有任务，请回复待命。'}]}]});
        projected = null;
      }
      if (!projected) return dispatch(options);
      return (async function* () {
        const { item, step } = projected;
        const current = entry(item.agent).state.stepMemory;
        if (current?.phase !== 'active' || current.inFlight || current.executionId !== step.executionId ||
            !equal(current.identity, step.identity)) throw new Error('STEP_STALE_REQUEST');
        save(item, { ...current, inFlight: true });
        const ended = [], repair = {}, lastUsage = {};
        if (Number.isSafeInteger(projected.options.maxTokens)) lastUsage.maxTokens = projected.options.maxTokens;
        let verified;
        function verifyStream() {
          const record = item.journal.state(), live = record.stepMemory;
          if (record.pending || live?.phase !== 'active' || !live.inFlight || live.executionId !== step.executionId ||
              !equal(live.identity, step.identity)) throw new Error('STEP_STALE_RESPONSE');
          return live;
        }
        try {
          for await (const chunk of checkedToolStream(dispatch(projected.options), step, projected.options, repair)) {
            // 高频增量只复用同一日志版本。块边界、结束、登记调用和 guard 始终重验完整记录。
            if (ctx.sessionPersistence.locate(item.agent.session.header)?.path !== item.path) throw new Error('STEP_STALE_RESPONSE');
            const revision = item.journal.revision();
            if (!revision || revision !== verified || !['text-delta','reasoning-delta','tool-call-delta'].includes(chunk.type)) {
              verifyStream();
              verified = revision;
            }
            if (chunk.type === 'usage') for (const k of ['inputTokens','cacheReadTokens','cacheWriteTokens','outputTokens','totalTokens'])
              if (Number.isSafeInteger(chunk.usage?.[k])) lastUsage[k] = chunk.usage[k];
            if (chunk.type === 'block-end' && ['text', 'tool-call'].includes(chunk.block?.type)) {
              ended.push({ index: chunk.index, block: copy(chunk.block) });
            }
            yield chunk;
          }
        } finally {
          const latest = verifyStream();
          if (repair.id && !repair.completed) ended.length = 0;
          // 宿主按块序号保存消息，正文可能比并发工具更晚结束。无可靠序号时沿用原顺序。
          if (ended.length > 1 && ended.every(e => Number.isSafeInteger(e.index) && e.index >= 0) &&
              new Set(ended.map(e => e.index)).size === ended.length) ended.sort((a, b) => a.index - b.index);
          const blocks = ended.map(e => e.block);
          const calls = { ...latest.calls };
          for (const block of blocks) {
            if (block.type !== 'tool-call') continue;
            try { calls[block.id] = { name: block.name, arguments: JSON.parse(block.arguments),
              ...(repair.id && repair.id === block.id ? { repair: repair.kind } : {}) }; }
            catch { lastUsage.invalidToolArguments = true; }
          }
          save(item, { ...latest, inFlight: false, calls, lastUsage,
            outputs: blocks.length && !degenerateBlocks(blocks)
              ? [...latest.outputs, sha(JSON.stringify(blocks))] : latest.outputs });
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
  if (typeof ctx.on === 'function') {
    ctx.on('agent/pre-step', (payload, next) => {
      try {
        const agent = payload?.agent;
        const claimed = Array.isArray(payload?.messages) ? payload.messages : [];
        if (agent && claimed.length) for (const message of claimed) api.admitPending(agent, message);
      } catch { /* 准入失败不阻断宿主推进；未准入消息只会被投影过滤，模型不会越权 */ }
      return next();
    });
  }
  ctx.effect(() => () => { llm.stream = stream; llm.prepareCall = prepare; });
  // 返回服务实例，供同包的 index.js（金鱼记忆）直接使用，避免依赖 ctx.get 在
  // 同一 fiber apply 期间的严格状态检查。
  return api;
}
