/**
 * journal.js — 步骤记忆（engineeringStepMemory）的持久化日志。
 *
 * 从原 dsh-engineering-memory-guarded/lib/guarded-memory.js 拆出，2026-12-22 随步骤
 * 记忆一并并入金鱼记忆插件 dsh-engineering-context-isolation。受约束记忆压缩器已删除，
 * 但步骤记忆与「金鱼记忆」仍需要按会话持久化状态。
 * 存储格式与路径保持完全兼容（<sessionDir>/.engineering-compaction-v2/<digest>/），
 * 已有会话的步骤状态不会因为迁移而丢失。
 */
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SHA256 = /^[a-f0-9]{64}$/;

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function read(path) {
  let bytes;
  try { bytes = readFileSync(path); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return JSON.parse(text);
}

function put(path, value) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    const fd = openSync(temp, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(value), 'utf8');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

export function openJournal(sessionDirectory, session) {
  const directory = join(sessionDirectory, '.engineering-compaction-v2', digest(session));
  const index = join(directory, 'agent.json');
  const previous = join(directory, 'agent.previous.json');
  function readState(path) {
    const record = read(path);
    if (record === undefined) return undefined;
    if (record.state?.session !== session || record.state?.version !== 2 || digest(record.state) !== record.hash) {
      throw new Error('MEMORY_AGENT_RECORD_INVALID');
    }
    return record;
  }
  function backupPath(hash) {
    if (!SHA256.test(hash)) throw new Error('MEMORY_HASH_INVALID');
    return join(directory, hash + '.json');
  }
  function loadRecord(hash) {
    const record = read(backupPath(hash));
    if (!record || record.session !== session || digest(record) !== hash) throw new Error('MEMORY_BACKUP_HASH_MISMATCH');
    return record;
  }
  function load(hash) { return loadRecord(hash).data; }
  return {
    directory,
    // save() commits by rename. Never use this stamp as a tool permit or an integrity check.
    revision() {
      const stat = statSync(index, { bigint: true, throwIfNoEntry: false });
      return stat && [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
    },
    state() {
      let primaryError;
      try {
        const record = readState(index);
        if (record) return record.state;
      } catch (error) { primaryError = error; }
      const fallback = readState(previous);
      if (fallback) {
        const state = fallback.state;
        return { ...state, pending: {
          id: 'recovery-' + fallback.hash, graph: state.graph, changes: [], consumed: [], range: null,
          ...state.pending, failure: 'MEMORY_AGENT_RECORD_RESTORED',
        } };
      }
      if (primaryError) throw primaryError;
      return { version: 2, session, graph: {}, pending: null, pins: [], consumed: [] };
    },
    save(state) {
      if (state.session !== session) throw new Error('MEMORY_WRONG_SESSION');
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      let current;
      try { current = readState(index); } catch { /* preserve the last verified previous record */ }
      if (current) put(previous, current);
      put(index, { state, hash: digest(state) });
    },
    /**
     * 写一份不可变备份，返回内容哈希。
     *
     * extra 是【附加证据】字段（例如 sourceRefs / label / hostId），它**不参与**
     * 主体 data 的哈希计算之外的校验口径：record = { session, data, ...extra }，
     * 哈希对整条 record 计算，所以附加字段同样被 SHA-256 保护 —— 篡改任何一位
     * 都会让 load() 抛 MEMORY_BACKUP_HASH_MISMATCH。
     */
    backup(data, extra) {
      const record = { session, data };
      if (extra && typeof extra === 'object') {
        for (const key of Object.keys(extra)) {
          if (key === 'session' || key === 'data') continue;
          record[key] = extra[key];
        }
      }
      const hash = digest(record);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const file = backupPath(hash);
      const existing = read(file);
      if (existing === undefined) put(file, record);
      load(hash);
      return hash;
    },
    load,
    loadRecord,
    backupPath,
    recordRead(pins) {
      if (pins.length === 0) return;
      appendFileSync(join(directory, 'reads.jsonl'), JSON.stringify({ at: Date.now(), session,
        checkpoints: pins.map(({ attempt, message, hash }) => ({ attempt, message, hash })),
      }) + '\n', { encoding: 'utf8', mode: 0o600 });
    },
  };
}
