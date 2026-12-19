# 两层专家卡与工程分析

只用于新建的 analysisKind=project、routingVersion=2、libraryVersion=1 任务。1.1 总控提交 parameters.profile，主对话核对需求并用 ask_user_question 取回执。2.1 开始检索，按条件签发所需整卡。只执行当前已核规则。旧任务不补发新卡。

- 分类索引查找顺序：环境变量 DSH_CARD_INDEX_DIR 指定目录 → 桌面「机械设计专家卡_7781张_重新分类/数据与核对」（ChatGPT 重新分类版，全卡 7781 张、关系 19097 条、前置关系 5017 条、暂停 99 张）→ 桌面旧名「机械设计专家卡_7781张_分类与依赖/数据与核对」（旧版，关系 19095 条、前置 5015 条、暂停 73 张）→ 本插件随包分发的只读副本 `lib/card-library/data/`（`全卡.jsonl`、`关系.jsonl`、`复核线索.json`、`验证报告.json`）。每套数据按各自 SHA-256 与统计口径校验，GitHub 分发到任何机器都无需作者本机桌面路径。原文默认 `Z:/可`，可用 DSH_CARD_SOURCE_DIR 指定。两者只读。四份索引校验通过后进程内复用。更新后须重新核对摘要、适用规则和原文边界，再重载插件。
- 企标分类（企业卡）查找顺序：DSH_CARD_STANDARD_DIR → 桌面「机械设计专家卡_7781张_重新分类/数据与核对/标准与企标.jsonl」→ 旧目录「机械设计专家卡_7781张_标准与企标分类/七卷专家卡_标准与企标分类.jsonl」→ 插件 `lib/card-library/data/标准与企标.jsonl`。
- 7,781 张都可召回。当前仅核定齿轮轴毂样例的 13 处边界，其中 12 张用于设计推理，A01-C11 只作参考。召回分数和卡片内容都无审批权。未校订的卡不能作为任务主动签发。通用工程仍由总控按已有机制编排。
- 角色提示词.json 的共用段与岗位段组合使用。原卡边界.json 的结束行包含在正文内，单行勘正另传。不能把目录或整卷发进工作包。
- 每个专家卡设计题交回 bindings[输出名]，part 对应零件 id 或 assembly，location、meaning、datum、condition 分别说明部位、含义、基准与工况。source 原样取自 evidenceKey 对应的真人 text 输入，sourceVersion 要能在其中找到。值与单位由程序从 parameters 归一化提取。模型不得自填签核状态。
- 状态中的 parameterBindings 经独立复核和当前版真人签核，在建模登记读取时导出 parameter_bindings。程序校验身份、证据指向与版本一致性，图纸内容和真实可制造性仍需工程审查。
- 在桌面源码插件目录执行 node test/card-routing.mjs 与 node test/card-host.mjs。回放用临时任务、模拟代理和回执，不启动真实 DSH 或 SolidWorks。
