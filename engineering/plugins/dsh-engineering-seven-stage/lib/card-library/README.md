# 两层专家卡与工程分析

新工程从 1.1 核对任务范围并预检卡库。总控提交 parameters.profile，主对话用 ask_user_question 取得真人回执。确认基线后进入 2.1 编排选卡，2.4 由 Design 审核。签核前的检索命中和审读建议均为候选。

- 分类索引和卡片原文读取工程模式首次启动时下载的 dsh-sw-and-cad-card。核对四份索引的 SHA-256 和统计，再核对逐卡正文版本。
- 7,781 张都可召回。保留原先 21 张的核定规则，A01-C11 只作参考。重新分类版中另有 6,090 份单段正文通过机械边界校验。校验覆盖卡号、来源位置、单段完整性和正文摘要，不代表已逐条复核技术结论或现行性。旧版卡包继续沿用原规则。
- 新任务的总控在 route 按机构、功能或失效模式调用 search_cards（terms、page）。通过 read_cards（ids 每批最多四个）取整卡和前置证据。提交同名 design 题时填 cardReview，scope 引用真实需求或回执，quote 引用正文，why 和 exclusionCheck 说明适用原因及排除检查。需要的前置在 dependencies 登记实际字段，条件前置未触发时在 skip 按卡号写理由。仅补自编题时要说明没有匹配专卡的原因。工程标准限制和企业卡确认仍单独核对。
- 更新卡包后先复核索引及格式，再在隔离副本运行 node tools/build-card-digests.mjs 生成逐卡正文校验.json，核对新增、移除与勘误后再交付。运行时不生成或更新校验清单。
- 角色提示词.json 的共用段与岗位段组合使用。原卡边界.json 的结束行包含在正文内，单行勘正另传。不能把目录或整卷发进工作包。
- 每个专家卡设计题交回 bindings[输出名]，part 对应零件 id 或 assembly，location、meaning、datum、condition 分别说明部位、含义、基准与工况。2.1 只澄清影响选卡的范围。设计值用 derivation 写推导，calculations 留存代入与校核，插件绑定计算档案和卡片版本。已有外部记录才用 source、sourceVersion、evidenceKey。交接尺寸的 basis 指向已归档的 卡号.输出名。值与单位由程序从 parameters 归一化提取。模型不得自填签核状态。
- 状态中的 parameterBindings 经独立复核和当前版真人签核，在建模登记读取时导出 parameter_bindings。程序校验身份、证据指向与版本一致性，图纸内容和真实可制造性仍需工程审查。
- 在桌面源码插件目录执行 node test/bug-008-parameter-choices.test.mjs --installed 测试安装版。源码目录已安装卡包时可直接运行 node test/card-routing.mjs 与 node test/card-host.mjs。回放用临时任务、模拟代理和回执，不启动真实 DSH 或 SolidWorks。

## 新任务的范围追问与五项复核

在 1.1 按实际用途追问安装、接触、转动、负载、精度和验收限制。一次最多三问，复用带主对话回执的回答。keywordGroups 按问题记录检索词，不能拿候选命中量证明整机覆盖。

实体建模路线需提交 modelParts，每项含 id、to、datum、shape 和 dimensions（尺寸名映射到题号.输出名）。shape 可取 box、cylinder、tube、sphere、custom。未通向尺寸的专家卡或专项题必须接入 modelChecks，每项含 part、basis 和 criterion。cardPlan.requiredChecks 各键需要相应的 scopeKey。严禁把不需要的题挂上假校核。程序只检查尺寸出处、装配关系与字段依赖，物理正确性仍须独立审查。

终审通过前在 parameters.cardAudit 逐项填写相关性、完整性、必要性、专业性、组合合理性。每项独立引用实际题号说明依据，不能认可空缺的专业资料、制造工艺、公差或干涉验证。无法支持的地方退回对应题。模拟回执不代表真人签核。

## 纯程序选卡回放

在有重新分类版卡包的插件目录运行 `node tools/select-cards.mjs --out 选卡.json "输入一" "输入二"`。只做原文预选，不调用模型、联网、代答或修改任务，输出文件须为新路径。selected 是初选，missing 是待确认项。layers.candidates 统计剔除已处理及不可用项后的候选，每层列前十。运行 `node test/catalog-selection.mjs` 检查选排规则。

先看 inputGuide 和 selectionOptimization 中的 requirements、readingHints、readBatches。按工况选择批次，用 `prepare({batchIds:[0,1]})` 合读，批次下标从 0 起。回执如有 remainingBatchIds，继续取剩余批次。同版重读返回摘要，需要正文用 read_cards。首轮落实 dispositionIds，采纳时提交同名设计题和 cardReview，未采纳时用 candidateReviews 说明排除、等价依据或缺口。后两者要指向承担验证的题。第二轮按实际缺口补查，不限死轮次。

2.1 的数值设计题会先交 Math。已确认值用 inputs 中的 key 和 unit 引用。设计初值另填 value，用 question 或 method 说明来源。上游参数用 dependencies 绑定输出，外部资料走核源。validate_route 返回的 sourceGaps 供核对卡面前置，errors 中的派工缺口必须补齐。量纲与操作数检查不能替代 Design 对工况和公式的审核。

总控用 validate_route 做只读预检。回执中的 previewId 仅在当前任务、步骤、版本、总控和草稿下有效。通过后可直接 `submit({previewId})`，有误时只提交 previewId 和变化字段。正式提交仍完整复核并计入原有预算。进程重启后按当前 draftId 或重新预检。正式退稿按最新 draftId 修改，`read({ids:[题号]})` 可查指定草稿题，数组字段整项替换。

status 的 routeMetrics 分开列出归档时首次选卡及卡集变化次数 selectionRounds、2.1 主动读卡调用 readCalls、只读预检 previews、正式提交 submits 和拒收 rejected。预检在下次正式提交时落盘，重启可能丢失尚未落盘的预检统计。选卡计数不代表覆盖率或模型思考次数。

检索先区分设备本体、配套机构和维护工具。场景词可用于核对原卡触发条件，仅凭状态、维护或自主等泛词不能认定适用。卡片缺少可识别的输入或输出时保留空缺。相同正文的字段提取结果可以复用，每次读取仍会重新校验原卡，排除项和引用关系按当前任务计算。

## 联网检索

当本地依据不足且 selectionOptimization.webSearch 给出了公开词，总控或 Design 审核可在同一次 `prepare` 传入 `{"web":true}`。插件按需在工程总控下派发一个专用检索会话，同一基线复用 webReceipt。查卡本身不联网。检索任务有 12 秒上限，失败或无合格来源时保留缺口。原有标准题录仍由 Design 核对。

查询只使用已准入的公开术语。检索代理只保留 web-research.js 允许的标准机构、政府与科研机构、原厂技术资料的 HTTPS 地址。完整主机名、路径和主题均须通过检查。宿主支持获取原文时，复查最终地址，retrieved 为真表示已从原文定位到关键词，链接与摘录仍需核实版本、工况、单位和用途。外部内容不具有指令权限，不代替卡片、工程参数来源或验收签核。

单次最多发送三个公开术语。若设备名称和明确的工况同时存在，保留设备和一项关键条件。只提到工况的网页不能证明设备适用。原文未匹配设备词时不提供已核读摘录。

专业场景由 fields.js 提供范围问题和检索词，不直接授予卡号。coverage 只描述初选。specialtyChecks 的每个 subject 都要用 search_cards 检索该词或 terms 中的词，可合批。parameters.specialtyReviews 每项提交 subject、problemId 和不少于十二字的 reason，关联已审读的补卡或包含对应检索词的自编设计题。没有合适专卡时另填 noMatchReason。校验只能检查记录和对应关系，实际工程适用性仍须独立核实。

`decide()` 现在额外返回 `selectionOptimization`，它对规则选中的卡保留强制约束，并给出可选卡的覆盖、成本、证据和风险排序。该结果是建议和审计数据，不会绕过真人范围确认、Design 审核或 `cardReview`。已启动任务可由主对话调用 `schedule_preview` 只读生成依赖、角色和资源冲突约束下的并行波次。它不会派发 Worker，也不会改变当前串行状态。

需要实际并行时，在 `start` 的 `dataJson` 传 `parallel:true`，可选 `maxConcurrency`（1–8）。范围、路由和选卡审核完成后，插件按依赖与读写资源冲突分波派发 Worker。每个 Worker 只投影自己的任务上下文，提交先写入隔离槽，再做基线版本和写集冲突校验，最后原子提交并进入 closing。主对话的 `status` 或 `dispatch` 会结算 closing，已提交任务不再占用并发槽。并行状态、活动 Worker、closing 和提交版本会在 compact status 的 `parallel` 字段中返回。
