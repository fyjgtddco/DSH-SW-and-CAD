# DSH 专家卡分析（历史资料）

专家卡入口和执行流程已停用。新任务使用工程分析，按需求基线和参数依赖派题，经过独立复核与人工批准。旧任务记录可读。下文记录旧版协议，供维护历史资料。

启动、求解和人工审核通过宿主工具 `engineering_analysis_step` 完成。主会话仍使用工程模式的 `workflow_gate.py init` 登记 taskId 和真实根会话。配置卡库后，新任务从专家卡工具开始。旧任务的七阶段记录仍能查询。

## 配置和开工

`DSH_EXPERT_TEMPLATES` 指向本地已复核卡库 JSON 文件的绝对路径。部署方也可配置分析插件的 `expertTemplates`，建议用环境变量，让调用侧提示与插件一致。每张模板匹配 `appliesTo` 的设备类型。需要手册定位、可执行方法、作者和独立复核者。目录与派工稿用于准备卡库。

卡片字段为 `id`、`revision`、`appliesTo`、执行 `role`、`problem`、`method`、`source` 和 `review:{status:"approved",reviewer,author}`。输入字段形如 `{key,unit,question}`，单位为 `text` 时接受文字。可以为允许计算中再询问的输入设置 `required:false`。输出为 `{key,unit}` 列表。明确依赖写成 `{cardId,field,unit}`。每条 `checks` 使用 `{id,criterion,legacySteps}`，对应 63 步映射中的计算或选型检查。同一组证据可覆盖多项旧步骤。

卡库未显式指定时，插件会查找当前工程 `workflow_state.json` 同目录的 `expert-cards.json`。主对话用
`templates` 查看已启用的设备类型，用 `lookup {query}` 查询同目录 `handbook-index.jsonl`。索引所载文件路径相对
`handbook-manifest.json` 的 source。按所选卡片完成求解后，若卡片无独立的 CAD 输出，插件会追加 DSH 的零件装配规格步骤。

子代理拓扑是固定的四个：`start` 时一次建齐总计子代理与其下三个 L2（knowledge / design / review），
建好后都处于待命状态，只有当前卡片对应的角色会被唤醒。

实际例证与覆盖范围应由手册复核者确认。试验卡只用于测试。不具备复核卡时工具返回 `EXPERT_TEMPLATE_LIBRARY_REQUIRED` 或 `EXPERT_NO_REVIEWED_TEMPLATES`。

`start` 接收 `machineType`、`boundary`、`operatingConditions`、`depth`，以及可选的 `requirementMessageId`。
省略 `requirementMessageId`（或传空串、传对不上的值）时，插件自动取最近一条 `source=user` 的真人原文；
只有多轮对话里必须锁定最初那条需求时才显式填。需要先看有哪些可选 id，调只读的 `action=messages`，
返回 `{id, source, text}` 列表。准入条件没有放宽：仍然只认真人来源。1.1 执行者提交 `parameters.assessment`、计算或整理记录、依据，工具将基线和候选卡发给主对话。主对话使用 `status.question.items` 的题号及原文走宿主问答。选择题由用户自填选卡 ID 的 JSON 数组。数值题包含模板规定的单位。随后用宿主问答结果消息 ID 调用 `capture`。

## 分析和记忆接口

执行子代理调用 `read/request/submit` 时，在顶层传入 `taskId/cardId/stepId/baselineVersion`。版本为字符串。需要可选输入时用 `request` 提交模板字段 `keys`。主对话交回真人回执后，分析插件通过记忆服务的 `supply` 恢复当前步骤。

子代理首次发起模型请求前，分析插件通过宿主创建事件调用 `enroll`、`activate`。后续任务包只含当前任务信息与本卡声明的依赖结果。每次派发前核对依赖字段、单位和结果档案。依赖投影使用当前基线，任务包同时保留实际计算版本。沿用未受影响的有效结果属于同一任务的增量修订。

提交包括 `parameters`（按输出名给 `{value,unit}`）、`checks`（逐项 `{id,passed,evidence}`）、`calculations`、`basis`、`unresolved`。最终建模规格使用名为 `cadSpec` 的输出，单位写 `1`，由现有 CAD 规格门卫校验。

结果与计算记录分别写入任务的专家卡档案。工具回执落到会话后，分析插件才调用 `close(agent,identity,{result:{path,sha256},calculations:{path,sha256}})`。如果关闭收到拒绝，主对话可通过 `dispatch` 重试。关闭与分析状态写盘之间发生进程异常时，当前协议会停在关闭待确认，需要查记忆端台账确认后恢复。

## 人工审核和建模

`record` 可查看指定卡或 `baseline` 的参数、依据及计算记录。完成后用 `review` 传入 `rooms`，零件归属须覆盖同一份 CAD 规格。主对话用宿主问题回执登记真人批准或退回。退回后调用 `retry_cards` 指定受影响卡。已有现场输入变化时，`revise` 指定 `keys`，重新采集并撤销相关卡及其下游的旧结果和人工批准。

人工批准后，`mode2_flow.py register-design` 核对审过的结果及两份存档的哈希，再登记 SolidWorks 编制。任务的分析状态保存在 `<taskId>.expert.json`。施工前重新验证当前版本是否仍持有原凭证。

## 本地核对

在工程仓库根目录运行 `node engineering/plugins/dsh-engineering-seven-stage/test/expert-cards.mjs`。旧流程对照测试使用同目录下的 `smoke.mjs`。旧 63 步逐项归属保存在 `lib/expert-mapping.js`。
