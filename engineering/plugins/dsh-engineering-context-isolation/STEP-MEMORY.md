# DSH 双插件 1210 记忆接口

基线为 227b8bf4fc782dedd9e46c347bef0b8911a63869。本分支仅改记忆插件。

记忆服务名为 `engineeringStepMemory`。分析端创建分析子代理后，在第一次投递或 steer 前调用 `enroll(agent)`，此时请求会停在 awaiting-task。随后激活 1.1 才能发送第一次模型请求。所有角色均从 1.1 开始使用此协议。注册该服务的作用域必须同时覆盖分析端与记忆端。本服务已并入金鱼记忆插件 `dsh-engineering-context-isolation`：其 `apply(ctx)` 一并安装 `engineeringStepMemory` 并提供 `engineeringContextIsolation`；preset 的 `engineering-context-isolation` 行与 `engineering-seven-stage` 行通过 `isolate: engineeringStepMemory: dsh-engineering-step-memory` 共享同一实例。

## 激活与关闭

`activate(agent, envelope)` 的 envelope 包含字符串字段 taskId、cardId、stepId、baselineVersion、base、packet，及结构化数组 dependencies。

- base 只含身份、职责、通用要求和输出约定，由分析插件提供固定模板。
- packet 是本步任务正文。dependencies 逐项提供已确认的依赖结论及来源性质。
- 依赖条目的格式为 `{name:"最大宽度",value:280,unit:"mm",source:{taskId:"task",cardId:"card",stepId:"2.1",baselineVersion:"v1"},status:"human-confirmed"}`。status 可用 human-confirmed 或 reviewed。插件仅发送这些明确字段。来源必须与当前 taskId 和 baselineVersion 一致，否则拒收。
- 本步缺项时，模型通过本步分析工具发起依赖申请。分析端查询外部已审核结果，在确认来源和基线后用 `supply(agent, identity, dependencies)` 补发结论。上下游步骤均采用此入口。若尚无确认结果，分析端应返回需要补充的项，随后由同一步的问答流程补齐。supply 会按 name 更新当前依赖，保留本步后续计算。
- 分析端负责筛选任务正文与依赖，交付时应排除旧对话、旧摘要、文件句柄和可恢复旧会话的引用。
- 第一次激活从当前日志末尾建立边界。随后激活需要旧步骤已经关闭，四字段完全相同的已关闭步骤不能复用。
- 同一步的真人追问和答复，通过 `admit(agent, identity, userMessage)` 准入。应在投递前提供消息 id，实际投递时使用同一 id。
- `close(agent, identity, receipt)` 要在最后一次工具结果已返回之后调用。receipt.result 与 receipt.calculations 均为 `{path, sha256}`。JSON 文件顶层包含 identity 四字段，哈希针对文件原始字节。插件读回验证两个文件后持久化 closed。流仍在运行或有待返回工具时会拒绝关闭。

分析端应在工具 settlement 之后关闭，而非在 submit 工具 execute 尚未返回时关闭。保存失败保留当前 active，不能 activate 新步。

## 请求与工具边界

普通 `llm.stream` 和 `prepareCall(...).stream` 两条实际入口均重建请求。冻结的宿主请求保持可传入，发送内容只由 base、packet、dependencies 和本步准入消息生成。每步有新的随机执行 sessionId。旧 system、toolHistory、供应商历史引用和父会话消息不进入请求。

同一步的 assistant 消息必须匹配本步实际流出的内容指纹。工具结果必须关联本步模型已发出的调用。逻辑会话完整日志保留供界面阅读。

允许的工具为 `ask_user_question` 和分析端提供的 `engineering_analysis_step`。后者参数顶层必须带四字段，且执行时与当前步骤一致。两种工具均要求真实本步调用 id 及参数一致。分析别名的实现还须限制读取范围为当前卡及步骤，拒绝旧步骤查询。通用 read、shell、记忆读取及子代理工具被阻止。

主动加入步骤隔离的会话停止走原来的跨步压缩。持久化隔离状态无法读取、缺任务包、步骤不符时均报错。进程异常中断时若 inFlight 留存，会停在 STEP_CONTEXT_UNAVAILABLE，需分析端检查和恢复，当前接口不会自动清空状态。

## 验证

在仓库根目录运行 `node --test engineering/plugins/dsh-engineering-context-isolation/test/step-memory.test.mjs`。

本机 DSH 0.2.2-rc.5 的实际运行时验证位于 `test/step-host.cjs`。设置 ELECTRON_RUN_AS_NODE=1，用 `Z:\DSH\DeepSeek Harness.exe --expose-internals engineering/plugins/dsh-engineering-context-isolation/test/step-host.cjs` 从仓库根目录运行。它捕获模拟适配器收到的请求，验证两条路径均无旧标记与恢复引用，并包含 280 mm 依赖。

联合验收还须由分析端接入本服务和本步工具别名。最终集成人员应在当前分析插件上运行保存失败、迟到回复与同一步问答的联合测试，之后再统一同步。
