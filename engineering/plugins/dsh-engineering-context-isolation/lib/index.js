import { createHash } from 'node:crypto';
import { apply as installStepMemory } from './step-memory.js';

// 【2026-12-22】步骤记忆服务（engineeringStepMemory）并入金鱼记忆插件：
// 原受约束压缩器 dsh-engineering-memory-guarded 已整体删除，而步骤记忆是七阶段
// 专家卡与金鱼记忆共用的依赖，因此由本包在同一 apply() 里一并安装并 provide。
// inject 列表覆盖步骤记忆所需服务：llm / tools / sessions / sessionPersistence。
export const inject = ['llm', 'tools', 'sessions', 'sessionPersistence'];

// 兼容旧的直接导入路径：测试与外部可直接从包入口取到步骤记忆工厂与日志。
export { createStepMemory } from './step-memory.js';
export { openJournal } from './journal.js';

// 与 projectEngineeringWorkflow 的用户可见阶段一致。选中的 3.x 卡由对应的 2.x 任务执行。
// 基线和复核在部分版本的内部编号也是 2.1、3.1，实际属于 1.1 和 4.1。
export function covers({ cardId, stepId }) {
  return cardId !== 'baseline' && cardId !== 'final-review' &&
    /^(?:[23]\.[1-9]\d*|2\.1\.(?:options|screen))$/.test(stepId);
}

const digest = text => createHash('sha256').update(text).digest('hex');

export function apply(ctx) {
  // 安装步骤记忆服务（engineeringStepMemory）。原受约束压缩器已删除，该服务并入本包，
  // 由金鱼记忆插件一并 provide，七阶段专家卡与金鱼记忆共用同一实例。
  // 若宿主已经提供（如测试替身/旧接线），优先复用，避免重复 provide。
  const provided = typeof ctx.get === 'function' ? ctx.get('engineeringStepMemory') : undefined;
  const memory = provided ?? installStepMemory(ctx);
  const wakes = new Map();
  const service = Object.freeze({
    covers,
    // 冷恢复时还拿不到 agent 和消息 id。只登记本步唤醒文本的指纹，宿主认领后再绑定 id。
    expectWake(sessionId, key, text) {
      if (covers(key)) wakes.set(sessionId, { key: { ...key }, hash: digest(text) });
    },
  });
  ctx.on('agent/pre-step', ({ agent, messages }, next) => {
    const id = agent?.session?.id;
    const wake = wakes.get(id);
    if (wake && memory.isActive(agent, wake.key)) {
      const match = messages?.find(m => m?.id && m.role === 'user' && m.content?.length === 1 &&
        m.content[0]?.type === 'text' && typeof m.content[0].text === 'string' && digest(m.content[0].text) === wake.hash);
      if (match) {
        memory.admit(agent, wake.key, match);
        wakes.delete(id);
      }
    }
    return next();
  });
  ctx.provide('engineeringContextIsolation', service);
  return memory;
}
