---
name: mode-selection
description: Task mode selector with mandatory workflow gate for design tasks
whenToUse: Every design task must pass through this skill before any work begins
disable-model-invocation: false
user-invocable: true
source: engineering
provider: filesystem
---

# Task Mode Selector with Code-Enforced Workflow Gate

## ⛔ 先自查：你是【主对话】还是【被派出来的子代理】？

> 🔧 **【BUG-seven-stage-tool-gate · P2 修复】这一节以前自相矛盾。**
> 旧版开头写「如果你是被 `subagent_fork` 派出来的子代理（delegationDepth>0），
> 不要执行本技能的门禁流程」，但同一份文档又把 `attach` / `capture` 规定为
> 「只能由真实主对话调」—— 子代理照字面理解，既以为自己该跳过门禁，
> 又发现自己没资格做门禁里唯一需要人做的事，于是卡在原地。
>
> 现在把身份拆成**四类**，每类只回答一个问题：**"我这一回合该不该跑门禁？"**

判断依据（按顺序，只看代码事实，不看自己的感觉）：

| # | 判据 | 结论 |
|---|---|---|
| 1 | 宿主注入的 `DSH_SESSION_ID` 在 `workflow_state.seven_stage_root_session_id` 里 | **你是主对话** → 跑门禁 |
| 2 | 你收到工程分析插件派发的本步任务包 | **分析子代理** → 执行本步并提交 |
| 4 | 你在 `mode_gate` 的房间表里 | **建模小屋** → 不跑门禁，只建本房间 |

| 身份 | 允许做什么 | 禁止做什么 |
|---|---|---|
| **主对话（真实根会话）** | 通过 `engineering_analysis_step` 的 start / status / capture / dispatch / record / revise / retry_cards 协调分析。用 `ask_user_question` 收取真人答复 | 代填真人答复或绕开审核 |
| **建模小屋** | 本房间建模、验证、`room-report`、`room-artifact` | `init` / `provide_context` / `select` / `confirm-assembly` 等门禁命令 |
| **分析子代理** | 总控核对需求和派工。Design 查漏和设计，Math 计算和比较，Coding 生成初版，Systems 独立终审。调用 `engineering_analysis_step` 原样回填四个身份字段 | shell、文件写入、再委派、直接向真人提问 |

> 主对话按需核对外部资料、标准和供应商规格。工程事实和审核由插件路由到主对话，请真人确认。

> ⚠️ **"子代理不跑门禁" ≠ "子代理不参与门禁"。**
> 执行子代理是门禁流水线里**必须存在**的一环，只是它**不调 `workflow_gate`**
> （那是主对话的活），而是用 `engineering_analysis_step` 把自己的卡片结果
> 交给主对话去审核登记。

> 实测教训（会话 `session-31c56a28`）：三个建模小屋各自加载本技能后又跑了一遍
> `init → provide_context → …`，把主对话的分析状态覆盖成四份。
> 现在代码侧有两道闸：`ROOT_SESSION_REQUIRED`（子代理调编排命令直接拒绝）、
> `STEP_TOOL_FORBIDDEN` / `STEP_TOOL_NOT_ISSUED`（执行子代理只能用插件发的那一个工具），
> 以及**对主对话的显式豁免**（根会话不受记忆服务约束）。

## Rules (Code-Enforced, Not Just Prompts)

**Rule 0: Any design work MUST go through this gate first.**（仅限主对话）

## Step 1: Analyze Task Type

| Feature | Mode | Architecture |
|---------|------|--------------|
| Single part, simple geometry | **Mode 1: Basic Part Building** | Single-thread direct modeling |
| Multi-part assembly, mechanism, transmission | **Mode 2: Complex Assembly** | Multi-room subagent collaboration |
| User sent image/screenshot | **Mode 3: Image Analysis** | Single-thread recognition rebuild |
| 用户要**仿真 / 运动学 / 碰撞 / 传感器 / 机器人跑起来**（不要求新图纸） | **附加动作，不是新模式** | 见下方「Webots 仿真分支」 |

> 🟦 **仿真不是第四种模式**：它挂在已有模式的输出端。先照旧判定 1/2/3 并走完该走的门禁，
> 再按下面的「Webots 仿真分支」把**已交付的模型**送进仿真。**绝不允许**因为"要仿真"
> 就跳过建模/出图，也绝不允许用仿真结果反过来替代三大防线。

## Step 2: Output Mode Declaration

Must output BEFORE any design work:
```
[MODE SELECTED] Mode 1 / Mode 2 / Mode 3
```

## Step 3: Mode-Specific Execution

- **Mode 1**: Direct modeling, NO subagent allowed
- **Mode 2**: Must use assembly-orchestration skill, MUST create subagent rooms
- **Mode 3**: Single-thread image analysis, NO subagent allowed

## 🔴 Mode 2 强制门禁流程（用命令行脚本，不是 DSH 工具！）

> ⚠️ **【BUG-03/04 修复 · 必读】**
>
> 旧版本文档把门禁入口写成了各种**门禁类 DSH 工具名**，照那些名字去调用必然失败。
> **本环境没有任何门禁类 DSH 工具；真实入口一律是命令行脚本** ——
> 照旧文档调用会直接失败（工具不存在），任务在第 1 步就卡死。
>
> **真实入口是命令行脚本**（下面所有命令都用这个）：
>
> ```powershell
> $WG = "<工程模式根目录>\tools\workflow_gate.py"
> ```

---

### 🔴 【BUG-01 修复】`<工程模式根目录>` 到底是什么？怎么找？

旧文档只写占位符 `<工程模式根目录>` 却从未定义它 —— 用户按字面理解常指向
`C:\Users\<user>\.dsh\skills\mode-selection\`（那里**只有 SKILL.md**），
于是第 1 步就 `[Errno 2] No such file or directory`，新用户直接卡死。

**判定标准**：工程模式根目录 = **同时包含 `tools\mode_gate.py` 与
`tools\workflow_gate.py` 的那个目录**。

**先跑这个自检**（打印根目录 + 全部门禁脚本路径 + 候选列表）：
```powershell
python "<任一已知的 tools 目录>\_root.py"
```

**三种可靠找法（按优先级）**：
1. **环境变量**（最稳，推荐设一次）：
   ```powershell
   $env:DSH_ENGINEERING_ROOT = "C:\Users\<你>\Desktop\DSH-SW-and-CAD-main\engineering"
   # 永久设置：setx DSH_ENGINEERING_ROOT "C:\...\engineering"
   ```
   设好后所有门禁脚本都会优先用它（见 `tools\_root.py`）。
2. **从脚本自身位置向上回溯**：找到 `engineering\tools\` 后，其**上一级**即根目录。
3. **常见备选搜索路径**（找不到时依次试）：
   - `%USERPROFILE%\.dsh\.agent-presets\engineering\`（**安装副本，最权威**，实测常见）
   - `<仓库根>\engineering\`
   - `%USERPROFILE%\.dsh\engineering\`

⚠️ 注意：`.dsh\skills\*` 下**只有 SKILL.md，没有 tools/** —— 那不是工程模式根目录。

下面所有 `<工程模式根目录>` 都请替换成上面找到的**绝对路径**。

### ⚠️ 读取含中文的 JSON 凭据：别用 PS 5.1 的 `Get-Content`

Windows PowerShell **5.1** 的 `Get-Content` 默认按系统 ANSI 代码页（简中 = cp936）
解码，UTF-8 的 JSON 会被误解码，`ConvertFrom-Json` 随即报
**「传入的对象无效，应为":"或"}"」**。**这不是文件坏了，是读法不对。**
文件名/内容含中文时尤其容易踩（`gate_load_case.json`、`mode_state.json` 等都可能这样）。

- ❌ `Get-Content x.json -Raw -Encoding UTF8 | ConvertFrom-Json`
  （PS 5.1 下 `-Encoding UTF8` 不足以保证按 UTF-8 解码）
- ✅ 首选：`python -c "import json,io;print(json.load(io.open(r'x.json',encoding='utf-8')))"`
- ✅ 或：直接用 **DSH 的 `read` 工具**读该文件（自动按 UTF-8 解码）
- ✅ 坚持用 PowerShell：先 `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8`
  与 `$OutputEncoding=[System.Text.Encoding]::UTF8`，再用 `Get-Content -Encoding UTF8`
  （或改用 PowerShell 7 `pwsh`，默认即 UTF-8）

---

**Mode 2（大型复杂器械装配）任务，必须在主对话中用 pwsh 调用以下命令：**

> ══ ★【流程已重排 · 2026-10-13】第一步不再是"参数需求强度" ★ ══════════
> 用户明确要求：**第一步 = 确认模式 + 问并行/串行 + 问是否 AI 自主设计**；
> 参数需求强度题**后移为第 2 步**；第 3 步走【工程分析】（engineering_analysis_step），
> 真人澄清由插件按影响专家卡选择的机械范围和工况缺口触发。原"第一步（多子代理并行建零件）"整体后移。
>
> ⚠️ 如果你（AI）按旧顺序问"参数需求强度"，用户会看到**和改造前一模一样**的行为 ——
>    这正是本次改造要消除的。**必须以 `init` 命令的返回为准**，见下方第 1 步。

### 第 1 步：`init`（确认模式 + 两个固定问题）

```powershell
python "<工程模式根目录>\tools\workflow_gate.py" init "<设计任务描述>"
```

- **作用**: 返回 **新流程的第一步** —— 确认模式 + 两个固定问题，**必须原样呈现给用户**
- 返回内容包含（以命令输出为准，勿自行改写）：
  1. 【模式确认】按**模式二 · 大型复杂器械/多零件装配体**执行
  2. **① 并行策略（D / E）**
     - 先单独调用 `ask_user_question`，问题 ID 为 `engineering_startup_parallel`。
     - D = 部分小屋并行（按波次分批启动）
     - E = 单小屋串联（一次一个房间，完成后开下一个）
  3. **② 搭建方式（A / B / C）** —— 即「**是否 AI 自主设计**」
     - A = 完全自主搭建（AI 自主决策）
     - B = 部分自主搭建（关键节点询问）
     - C = 步步确认（每个零件参数表逐件确认）
- 返回里还有 `flow_order` 字段，列出完整 5 步顺序，可直接呈现给用户。
- **MUST 等用户回答这两个问题后才能进入第 2 步！**

### 第 2 步：`provide_context` #1（收模式确认 → 返回参数需求强度题）

```powershell
python "<工程模式根目录>\tools\workflow_gate.py" provide_context "<用户对并行策略/搭建方式的回答原文>"
```

- 作用: 记录模式确认结果（并尽力解析出 D/E 与 A/B/C 预选项），
  返回**第 2 步的问题：参数需求强度**（强需求 / 不强）。
- **MUST 把返回的问题原样呈现给用户，等用户作答！**

### 第 3 步：`provide_context` #2（定设计范围 → 走工程分析）

```powershell
python "<工程模式根目录>\tools\workflow_gate.py" provide_context "<用户对参数需求强度的回答原文>"
```

- 判定**设计范围**（详细 / 精简）并返回工程分析指引。
  - 回答含「强需求 / 严格校核」→ **详细设计范围**
  - 回答含「不强 / 精简」或含糊 → **精简设计范围**
  - ⚠️ **题数区间已废除**：分析没有「强 10~50 / 弱 5~10」这种配额。
    真人澄清由插件按**影响专家卡选择的机械范围和工况缺口**触发（status.question → ask_user_question → capture），
    数量取决于任务本身，不取决于档位。`mode2_flow.validate_question_budget`
    与 `QUESTION_LIMITS` 已随十阶段引擎一起删除。
- ★ 返回内容会要求你**先走工程分析**（见 §3.6）。
- **MUST 按返回指引执行：由主对话自己调 `engineering_analysis_step`。**
  分析插件沿用现有岗位派题。

### 第 3.6 步：工程分析、独立复核与人工批准

1. 主对话直接调用 `engineering_analysis_step(taskId="<task_id>", action="start")`。可在 `dataJson` 写 `requirementMessageId` 和 `depth`。需要锁定较早的需求消息时，先用 `messages` 获取真人消息 ID。
2. 1.1 确认用途、工况、约束与验收目标。主对话用 `status` 查看拟定基线和问题，展示功能、边界、实际工况、验收标准与交付深度后，将 `question.items` 的 ID、题面和选项原样交给 `ask_user_question`。收到真人答复后直接 `capture`，按原题号匹配宿主回执。旧版或未匹配时传 `dataJson={"messageId":"<宿主答复消息 ID>"}`。禁止向用户索取设计值。
3. 基线确认后，总控按选定专家卡编排任务和依赖，AI 负责设计参数的推导、计算、校核和归档。Design 选后按相关性、完整性、必要性、专业性和组合合理性复核。缺专卡时先查本地库，再通过 `search_standards` 查国家标准全文公开系统。题录不能当条文，缺证要退回。Math 推导数值与比较，Design 复核结果，Coding 在上游尺寸齐备后编写受限 SW 工序。子代理用 `support` 申请补充前置题，总控重新校验编排。当前步骤存档完成并关闭后才派下一题。用 `record` 查当前记录，也可传 `{"history":true}` 列出存档编号，再按 `archiveId` 查看原记录。
4. 设计提交 CAD 规格和房间草案后，插件向系统工程师派发独立复核。复核退回时，依据具体问题用 `retry_cards`，在 `dataJson.cardIds` 填入退回的问题编号。复核通过时，主对话展示复核结论与规格，再通过宿主提问收取人工批准。修改已确认的后续现场输入用 `revise`，受影响问题及其下游需重算。
5. `phase=approved` 后，主对话运行 `python "<根>\\tools\\mode2_flow.py" register-design`。进度用 `python "<根>\\tools\\workflow_gate.py" seven-status` 查看。
6. 将 `register-design` 返回的 `coding_drafts` 与 `draft_runner` 交给对应建模小屋。完成原有选模式、编制和房间启动后，在该房间运行 `python "<根>\tools\sw_bridge.py" run "<draft_runner>" "<零件ID>" --room "<房间名>"`。由插件核验当前签核凭据和零件归属，仅新建未保存的初版。按回执标题继续完善，检查材料、细节和装配后再按原流程保存并验收。遇到 manual 按 note 单独建模。

分析子代理只使用任务包公布的工具，调用 `engineering_analysis_step` 时原样回填四个身份字段。真人提问、工作流门禁和编制登记由主对话执行。

### 第 4 步：力学估算（`provide_context` #3）

```powershell
python "<工程模式根目录>\tools\workflow_gate.py" provide_context "<全部提问回答原文>"
```
- 执行力学估算，返回 A/B/C 搭建方式 + D/E 并行策略选项
- **MUST wait for user to choose A/B/C and D/E!**
> 🔴 **调用前必须确认：工程分析已 `approved`。**
>   自查：`python "<根>\tools\mode2_flow.py" seven-status`（看 `analysis` 段）。
>   **没批准就调 #3，后面的 `select` 会直接报 `EXPERT_HANDOFF_REQUIRED`。**

> 📌 状态流转（**新流程，2026-10-13 重排**）：
> `mode_confirm_asked`（确认模式+D/E+A/B/C）
>   →（传模式确认答案）→ `depth_asked`（强/弱需求）
>   →（传强度答案）→ `context_asked`（工程分析 + 真人澄清）
>   →（传全部提问答案）→ `mechanics_done`（力学估算 + A/B/C、D/E 选项）。
> 不要跳步；`step` 不对时命令会直接报错拒绝。

> 📌 **【BUG-09/REV08 修复】设计域与疲劳参数**
>
> · **设计域**：自动推算来自"零件包络"提取，可能把【平面尺寸】当成了高度。
>   若你判断不对，可在回答里**显式指定三向包络**（四种写法都认）：
>   `设计域 420x300x340 mm` / `设计域 420×300×340` /
>   `包络 L=420 W=300 H=340` / `设计域 420 300 340`。
>   必须先实测确认，不要凭感觉填 —— 域给错的后果是"零件明明对，却被判出域"。
>
> · **疲劳循环次数**：传动类（减速器/齿轮箱）**不再套用 200000 次/年的默认值**。
>   插件会从你的回答里找转速（`n2=362.5 r/min`、`1450rpm` 等）和年工作小时
>   （`单班`/`双班`/`三班`）来推算；**找不到就留空并报"未执行"，绝不编一个**。
>   所以做传动件时，**务必在回答里写清转速与班制**，否则疲劳校核会被跳过。
>
> 📌 **【BUG-01/07 修复】载荷数值口径**
> 力学估算会**优先读取用户明确写出的载荷数值**（如「100N」「10kg」「0.1kN」），
> 关键词（冲击/动态）只用于确定**动载系数**，不再放大用户给的额定值。
> 若返回值带 `load_is_estimate=true`，说明用户没给数值、当前是估算基准，
> **必须向用户复核后再继续**。
> 命令同时把载荷工况落盘到 `tools/load_cases/gate_load_case.json`，
> **physics 校核必须用该文件**（额定载荷 = `magnitude_n`），
> 严禁另起一套数值（那正是 BUG-07「门禁 1000N / physics 100N」的根因）。

### 第 5 步：`select` 确认选择（前置：专家卡 approved + 已 register-design）

```powershell
python "<工程模式根目录>\tools\workflow_gate.py" select <A|B|C>,<D|E>
```

- **参数**: 搭建方式 A/B/C 与并行策略 D/E
- **A/B/C**: 搭建方式（完全自主/部分自主/步步确认）
- **D/E**: 并行策略（部分小屋并行 / 单小屋串联）
- **【BUG-03 修复】** 以下写法**全部等价可用**（旧文档只写了一种，极易踩坑）：
  ```powershell
  ... select C,E        # 推荐
  ... select C E
  ... select "C, E"
  ... select c e
  ... select --choice C --parallel E
  ```
- **MUST wait for user to confirm selection!**
- **【BUG-04 修复】** 并行策略的权威来源已统一：
  `select` 当场写入 `workflow_state.json`，并自动与 `mode_state.json` **对齐**，
  不再出现两个命令读到相反结论的情况。
- 🔴 **【2026-12-10】`select` 的硬前置：工程分析已 `approved` 且编制已登记。**
  未批准 / 未登记 → `select` 返回 **`EXPERT_HANDOFF_REQUIRED`**（凭证不可用）
  或 **`MODE2_SUBAGENT_PLAN_REQUIRED`**（凭证有了但没 `register-design`）；
  用户中途改答 → **`EXPERT_DESIGN_CHANGED`**（ticket 对不上）。
  三种都要按提示补齐，**不要试图改状态文件绕过**。
- 🔴 **任务引擎在 `init` 时就被固定为 `seven_v03`**（版本标记，不代表七阶段引擎还在），模型不能切换、也没有回退分支：
  旧任务请用旧版本工具链收尾。
- 🔴 **`select` 返回的 `wave1` = 编制里的【全部建模房间】。**
  房间数与细分**由工程分析结论决定**，主对话**不得**改用固定表（旧固定 3 房间 / 5 房间已废弃）。

### 第 3.5 步：★ 模式二新流程（全部为【代码强制】，不是提示词约定）

> 用户要求：「所有改动都要写在代码里面，强制执行的」。
> 以下每一条都由 `workflow_gate.py` / `mode2_flow.py` 的代码校验，**违反会被拒绝**。

#### 3.5.1 真人澄清：没有题数配额

> 🔴 **`validate_question_budget` / `QUESTION_LIMITS` / `ask` / `answer-question`
> 早已随旧引擎删除。** 不存在"必须问够 N 题"的机器判据。

工程分析把真人澄清收敛成三类问题，都由插件生成、由主对话原样转述：

| 问题来源 | 触发条件 | 主对话要做的事 |
|---|---|---|
| `kind=startup` | 总控提交功能、边界、工况和验收要求 | 先展示基线，再原样问、用 `capture` 回填 |
| `kind=input` | 影响实际设计的输入缺项 | 原样问并回填。数值答复注明单位 |
| `kind=final` | 系统工程师独立复核通过 | 展示本版规格和复核结论，收取批准或退回 |

查看现状：`python "<根>\\tools\\mode2_flow.py" questions`（只读，含 `open_question`）。

#### 3.5.2 工程分析流程

| 阶段 | 内容 | 完成判据 |
|---|---|---|
| 1 · 设计需求确认 | 总控分层查漏，真人确认需求基线 | `startupApproval` 已登记 |
| 2 · 专家卡选择与方案审核 | 2.1 总控检索选卡，2.2 基础原则，2.3 按需设计，2.4 Design 五项审核，2.5 核定总控计划 | 审核通过、回执结算、依赖和顺序一致 |
| 3 · 机械设计与计算 | Design 设计、Math 计算与比较、Coding 编写初版工序，按依赖补算及 CAD 汇总 | 各题结果和计算记录已存档 |
| 4 · 独立复核与人工批准 | Systems 系统工程师按冻结基线复核功能、性能、风险和接口。人工批准通过复核的版本 | `phase=approved` |

- 每小步每岗位尽量一次提交。prepare 可合并检索、读卡和查标准。查询、拒收与提交合计上限三次。收到 STEP_ROUND_LIMIT 时停止，主对话有具体修正后用 replan({reason}) 开新版本。
- 每个问题须给出 `parameters` / `checks`（逐项 `passed:true` + 证据）/
  `calculations` / `basis` / `unresolved:[]`，缺一即 `EXPERT_EVIDENCE_OR_UNRESOLVED`；
- 插件自动追加建模规格整理题，产出 `cadSpec` 和 `rooms`
  （零件 ID / 成形特征 / 材料或型号 / 带依据尺寸 / 相对基准位姿），由 CAD 契约校验。

进度：`python "<根>\\tools\\mode2_flow.py" seven-status`（旧名 `stage-status` 仍可用作别名）。

#### 3.5.3 房间草案由设计求解提交

> 🔴 **`set-subagent-plan` 已删除。** 编制只能来自
> `expert_stage_gate.read_design()` 读到的房间草案 —— 模型无法自报 ticket / revision /
> 分析者会话 ID。

**① 设计子代理随建模规格提交房间草案，主对话在人工批准后登记**

**每个房间必须有的 5 个字段**（与校验器同源，缺 `type` 必被拒）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | ✅ | 房间名，唯一、中文可读 |
| `type` | ✅ | 规范类型之一：`structural` / `transmission` / `housing` / `support` / `spring` / `thermal` / `corrosion`（总装 / 出图由登记流程补齐） |
| `parts` | ✅ | 用已通过审核的 CAD 零件 ID 分配建模房间，必须完整覆盖 `cadSpec.parts` |
| `why` | ✅ | 为什么需要这个房间（可审计的存在理由） |
| `depends_on` | ✅（可空数组） | 依赖的房间名；指向不存在的房间会被拒 |

拿一份现成示例：`python "<根>\\tools\\mode2_flow.py" rooms-template`
（只说明字段长什么样，**不**用来投喂登记命令）。

**② 真实主对话登记编制（唯一入口）**

```powershell
python "<根>\\tools\\mode2_flow.py" register-design
python "<根>\\tools\\mode2_flow.py" register-design --include-records   # 附带完整设计记录
```

- 它会 `read_design` 复核：真人批准 + 存档哈希 + CAD 规格 + 房间零件覆盖；
- 通过后把 `ticket / revision / analyst_session_id`，以及 `design_inputs` 和 `cad_spec`
  写进 `mode2_plan.json`。开始建模前按房间负责的零件 ID 读取该计划中的尺寸、材料和装配基准；
- 房间数 1~24；**总装(assembly) 与出图(drafting) 若草案没写会自动补齐**；
- 🔴 **他人不能代登记**：`register-design` 用的是 `workflow_state` 里的
  `task_id` + `seven_stage_root_session_id`，模型改不了这两个值；
- 🔴 **编制 = 全系统房间表的唯一来源。** `select` 的 `wave1` 直接取编制里的全部建模房间。

#### 3.5.5 零件验收：外部监控器逐件核验（无「总理子代理」）

> 🔴 **2026-11-12 起，「总理子代理」已整体删除。**
> 它原本负责"收各屋上报 → 校验相邻尺寸 → 统一核实 → 汇总 docx"。
> 这四件事现在全部由外部服务 **DSH-SW-Monitor** 以代码方式完成：
> 不需要一个额外的模型会话去重复确认同一批事实（那既慢又多一个可以自说自话的判定点）。

| 原先总理子代理做什么 | 现在谁做 | 怎么判 |
|---|---|---|
| 收「零件已建好」的上报 | `sw_bridge` 保存后自动发 `part-saved` | 带文件路径 + 文件指纹 + generation |
| 校验三道防线凭据 | 监控器 `review-part` | 材料/物理/领域逐件核对哈希、run_id、同房间 |
| 校验相邻零件尺寸 | 监控器 `verify-task` | 调 `part_registry` 审计台账与邻接表 |
| 汇总 docx | 仍然需要，但由谁导出都行 | 交付总闸核实磁盘上真的有一份合法 docx |

```powershell
# 只读：看当前任务每个零件到了哪一步（状态来自监控器）
python "<根>\tools\mode2_flow.py" parts-board
# 验收一个零件（receipts 省略时取 <任务>/reports/<房间>.physics.json / .domain.json）
python "<根>\tools\mode_gate.py" sw-monitor status     # 先确认监控器接上了
```

**"核实"不是自我声明**，而是监控器 `verify-task` 从磁盘重算：

| 核实项 | 判据 |
|---|---|
| 零件台账非空 | 空台账 → 拒绝（`fail-closed`） |
| 相邻尺寸一致性 | 有 mismatch → 拒绝结束 |
| 未决记录 | `unresolved` 还有 open → 拒绝结束 |
| **数据防篡改** | 逐零件重算 SHA-256 指纹；对不上 → 「真实性无法保证」，拒绝结束 |
| 可复现指纹 | 结论落盘 `digest`，事后任何人可重算验证 |

**"才能结束"的强制点**：`pre_delivery_check` 每次都**重算**一遍（不采信旧的
"已通过"结论），任一项不过 → `workflow_gate` 的交付总闸**拒绝归档**，
即**任务无法宣告完成**。

> 另：`part_registry.py` 自身还有一道**写入前**闸门 ——
> 改动若导致已登记的配合尺寸不一致，**默认拒绝落盘**（`CONSISTENCY_VERIFICATION_FAILED`），
> 并做内存回滚（磁盘字节不变）。确属设计允许时须 `--allow-mismatch "理由"`
> 如实说明，放行后记入 `unresolved` 台账，绝不静默消失。

#### 3.5.6 建模之后必须「看图」（第 6 项）

建模子代理必须以 **「看图 → 矫正 → 继续看 → 继续矫正」** 作为主要矫正方式：

```powershell
python "<根>\tools\visual_check.py" gate --part "<零件>.SLDPRT" `
       --expect '{"bbox_mm":[xmin,xmax,ymin,ymax,zmin,zmax]}'
```

- `room-end` 时会**强制核实**本房间每个零件是否留有经核实的看图证据
  （截图真实存在且非空 + 闭环 PASS）；缺失 → `VISUAL_EVIDENCE_REQUIRED`，**拒绝下线**。
- 截图被事后删除/替换也会被重新拦下。

#### 3.5.7 SW 健康看护（第 4 项，超阈值立即关 SW）

**两条路并行（互补），都在取锁那一刻自动触发，无需模型记得启动：**

| 路径 | 机制 | 优点 | 局限 |
|---|---|---|---|
| ① OS 子进程 | `mode_gate.py sw-guard-start`（`sw_bridge` 取锁时自动调） | 不依赖 DSH 运行时，**必然**有看护 | 没有 DSH job id |
| ② **`ctx.jobs`** | 插件 `POST /dsh-engineering-ui/sw-guard-job` | **有 job id**，可 `job_list`/`job_output`/`job_kill` 管理 | 需 DSH 运行时 + jobs 服务 |

用户要求的两点分别由它们满足：
- 「利用 DSH 的后台任务运行时（ctx.jobs）…这个 job 会立即返回一个 job id」→ 路径 ②
- 「一旦内存、CPU超85％阈值就输出一行警报…立马关闭SW」→ 两条路都实现

```powershell
# 查 OS 子进程看护状态（含最近采样值）
python "<根>\tools\mode_gate.py" sw-guard-status
# 手动启动 / 停止
python "<根>\tools\mode_gate.py" sw-guard-start
python "<根>\tools\mode_gate.py" sw-guard-stop
```
```powershell
# ctx.jobs 版：启动（幂等，返回 job id）/ 查状态
curl -X POST http://127.0.0.1:19387/dsh-engineering-ui/sw-guard-job
curl        http://127.0.0.1:19387/dsh-engineering-ui/sw-guard-job
```

- 间隔 **10 秒**、阈值 **CPU/内存 85%** —— 均为代码常量
  （`SW_GUARD_INTERVAL_MS` / `SW_GUARD_CPU_LIMIT` / `SW_GUARD_MEM_LIMIT`）。
- 恰好等于 85% **不触发**（避免临界误杀，与 `sw_guard.py` 口径一致）。
- 显式关闭：设 `DSH_SW_GUARD_OFF=1`。
- ⚠️ **`ctx.jobs` 缺失时显式降级**（不假装成功）：返回 `job_id=null` +
  `degraded=true` + 说明「① 那条路仍在工作」。
- ⚠️ **插件 host 半改动是进程级的** —— 改完必须**重启 DSH** 才生效；
  验证方法：`/agents` 返回 200 而 `/sw-guard-job` 返回 404，即"代码已就位、待重启"。

#### 3.5.8 交付前总闸

```powershell
python "<根>\tools\workflow_gate.py" pre-delivery
```

任一不满足即**拒绝宣告完成**（拒绝归档）：
工程分析凭证不可用或与已登记 ticket 不一致 / 编制缺失或草案来源不匹配 /
监控器 `verify-task` 未通过 / 存在未处理的相邻尺寸不一致 / 缺 docx 汇总。

自查：`python "<根>\tools\mode2_flow.py" seven-status` —— 看
`current.ok` / `registered.ticket` / `subagent_plan.ready` 三处是否都对得上。

### 第 6 步：创建子代理小屋（房间表由工程分析结论决定！）

> 🔴 **房间表 = `select` 返回的 `wave1` = 编制里的全部建模房间。**
> **数量与细分由工程分析结论决定** —— 不要写死旧的固定五房间表
> （结构件 / 传动机构 / 壳体机架 / 总装与验证 / 工程图输出），
> 也不要写死「第1波 = 结构件 + 传动机构 + 壳体机架」这种固定三房间说法。

**并行模式 D —— 三波式：**

```
wave1 = select.wave1 = 全部建模房间   ← 同时 fork
wave2 = 总装与验证（等 wave1 全部 room-end）
wave3 = 工程图输出（等 wave2 room-end）
```

**wave1 执行顺序（不可打乱）：**
1. **先**对每个房间 `python "<根>\tools\mode_gate.py" room-start <房间名>`
   （登记，**BEFORE** 创建 subagent；未 room-start 的房间 `subagent-assign` 会报 `ROOM_NOT_REGISTERED`）
2. **再**在同一条回复里**一次性 `subagent_fork` 该批全部房间**——
   ⚠️ 严禁只开一个、严禁分多条回复慢慢开：**同批房间必须同时启动**。
   ⚠️ **每批最多 3 个**：宿主对同一 root 的子代理有名额上限，
      插件在 `tools/pre-execute` 做了硬闸门，第 4 个会直接返回
      `SUBAGENT_LIMIT_REACHED`。编制超过 3 个房间就**分批**：本批全部
      `room-end`（名额释放）后再开下一批，不要原样重试被拒的那次调用。
3. **每个 fork 之后立刻**用返回的 id 绑定（漏了就永远 `unbound`）：
   ```powershell
   python "<根>\tools\mode_gate.py" subagent-assign <房间名> <subagent_fork 返回的 id>
   ```
4. 建模小屋 prompt 必须写「只做本房间零件」，并带上 `select` 返回的 `part_ownership` keywords。

**监控器接替「总理」的验收职责（不需要额外的模型会话）：**
- 零件建成 = 监控器收到 `part-saved`（sw_bridge 保存后自动发，带文件指纹与 generation）；
- 逐件验收 = 监控器 `review-part`（材料/物理/领域凭据核对哈希、run_id、同房间）；
- 房间收尾 = `review-room` → `close-room`；全任务总核实 = `verify-task`；
- 只读进度：`python "<根>\tools\mode2_flow.py" parts-board`（数据源就是监控器 board）；

**串行模式 E 严格顺序（不可打乱）：**
1. **先**调 `mode_gate.py room-start <房间名>`（登记， BEFORE 创建 subagent）
2. **再**用 subagent/subagent_fork 创建该小屋，**并立刻** `subagent-assign <房间> <id>`
3. 等待该小屋完成（`room-board` 看 `state=done`，或 `list_agents` 检查）
4. 调 `mode_gate.py room-end <房间名>`（解锁，才能开下一个）
5. 重复 1~4 处理下一个房间

**严禁一次性创建多个 subagent（串行模式）！** 串行锁会拒绝第二个 room-start。
- 🚫【铁律】所有小屋创建完毕前，主对话禁止调用 sw_bridge.py 做任何建模操作！

## 🟦 Webots 仿真分支（Mode 1/2/3 的附加产物，不改变原门禁）

> **一句话**：仿真只在**模型已经存在**之后发生；它消费 `select` 建立的 task/room 身份，
> 自己**不建房间、不改 workflow_state.json、不申请 SW 写锁**。

### 什么时候走这一支

用户明确说要「仿真 / 跑起来 / 看运动 / 查干涉 / 传感器数据 / 机器人行为」时。
只是要强度、疲劳、FEA、出图 —— **不走这里**，走 physics-in-loop。

### 硬约束（代码级，不是提示词）

| 约束 | 由谁保证 |
|---|---|
| 归属必须由**当前 live 的工程 agent + 唯一活跃房间**推导 | `lib/webots.js` 的 `resolveWebotsContext()`，不符即 `CONTEXT_UNAVAILABLE` |
| room_id = `room-` + 房间名 UTF-8 的**完整 SHA-256** | 同上；ASCII 与中文走同一映射，禁止给 ASCII 名称开直通域 |
| 每次调用必须带**真实** `task_id` / `room_id` | `ctx.tools.guard` 拦截 `mcp__webots__*`，自报值对不上直接拒 |
| 未配置 runtime 时一律 `not_started` / `core_ready=false` | 状态投影取保守值，**不许**把"装好了"说成 READY |

### 执行顺序

1. **先有 run**：`sim_status` 只读；真正要跑先 `sim_launch`（需要 pinned runtime）。
2. **未知结果不许重发**：返回 `OUTCOME_UNKNOWN` / 超时 / 断连时，保留
   operation_id / job_id / run_id / session_generation，用原身份查 `sim_job`，**禁止重发动作**。
3. **读证据而不是猜**：`sim_report`（model_manifest / conversion_report / experiment_report）
   与 `sim_evidence`（UTF-8 字节分页；翻页要带上一页的 `sha256` 作 `expected_sha256`）。
4. **归因只列候选**：`sim_attribute` 只读；`fake` / `fixture` / `synthetic` /
   静态校验 / 空接触 **都不等于物理 PASS**。
5. **回写 SW 要单独授权**：本版未实现原生回写（`authorized_native_repair` 在
   `blocked_native` 里），只能报告缺口，**不许**自行改质量/摩擦/重力去凑通过。

### 启用条件（缺一即视为未启用，不是"坏了"）

```powershell
$env:DSH_WEBOTS_ENABLE     = '1'                       # 唯一开关，不是 1 就整行禁用
$env:DSH_WEBOTS_PYTHON     = '<绝对路径>\python.exe'   # 已装 engineering/tools/webots_mcp/requirements.txt
$env:DSH_WEBOTS_INPUT_ROOT = '<已存在的只读输入根>'
$env:DSH_STATE_DIR         = '<已存在的绝对 state 目录>' # Node 与 Python 必须解析到同一目录
$env:DSH_ENGINEERING_ROOT  = '<工程模式根>\engineering'
$env:WEBOTS_HOME           = '<Webots 安装根>'          # 例：D:\Webots
# 可选：$env:DSH_WEBOTS_RUNTIME_CONFIG = '<绝对路径>\runtime.json'
```

**先跑自检**（只读，不启动任何东西）：

```powershell
python "<工程模式根>\tools\webots_env.py"        # 人类可读
python "<工程模式根>\tools\webots_env.py" --json # AI 读 blocking 字段
```

任一缺失 → MCP 行被 `disabled`，或进程起不来但 `failOnStartupError:false` 让预设照常加载。
**这时正确行为是如实报告"仿真不可用"，不是伪造结果。**

### 报告里必须保留的四件事

`provenance`（fixture / static-derived / real-sw-export / real-webots）、
`core_ready`、`execution_state`、`stale` + `snapshot_at`。
把这四项抹掉、只说"仿真通过"，等同于交付虚假证据。

---

## ⚠️ 关键规则

- **【BUG-03 修复】必须用命令行脚本；本环境没有任何门禁类 DSH 工具！**
  - ✅ 正确：`python "<工程模式根目录>\tools\workflow_gate.py" init "<任务>"`
  - ❌ 错误：凭印象调用任意门禁类 DSH 工具（**本环境不存在，必然失败**）
- 子命令名用**下划线**：`init` / `provide_context` / `select` / `confirm-assembly`
- **`provide_context` 必须调用三次**（新流程）：
  ① 传「并行策略 D/E + 是否 AI 自主 A/B/C」的答案；
  ② 传「参数需求强度（强/不强）」的答案；
  ③ 传「全部按需提问」的答案（此时才出力学估算）。
  ⚠️ 顺序不能颠倒：模式确认在前、强度在后（2026-10-13 重排）。
- **`select` 支持 `C,E` / `C E` / `"C, E"` / `--choice C --parallel E` 等写法**（BUG-03）
- 🔴 **谁调什么（2026-10-28 重排）**：
  · `workflow_gate.py`（init / provide_context / select）与 `mode_gate.py`（room-start / room-end /
    subagent-assign / room-board / recover）**由主对话调**；
  · `engineering_analysis_step` 的 `start` / `capture` / `review` / `revise`
    **只能由真实主对话调**；`read` / `request` / `submit` 由执行子代理调（身份字段原样回填）。
  · `mode2_flow.py` 的 `register-design` / `recheck-design` / `seven-status` 由**主对话**调；
    `parts-board` / `export-docx` / `pre-delivery` 谁调都行（只读或汇总）。
  · 旧规则「门禁每一步都在主对话完成、不进子代理」**已废除（deprecated）**。
- 🔴 **等房间/等锁禁止 sleep 轮询（【A1-①】）**：用一次性接口
  `room-board --wait 900` / `wait-rooms "<房间>" --timeout 20`（返回 `job_required=true` 时改挂宿主后台 job）；
  等 SW 使用权则用 `job_output` 等 sw_busy 返回的 `job_id`。判据只读 `state`，不看"等了多久"。
- 🔴 **子代理死活只看 `python "<根>\tools\mode_gate.py" room-board --json` 的 `state`**：
  · `waiting_sw`（在等监控器发使用权）/ `running` / `starting` / `idle` = **正常，禁止判死**；
  · `unbound` = 平台 alive 但没 `subagent-assign` → **补 assign**（不是僵尸）；
  · `dead` = 才允许 `recover` / `restart`，且先看 `safe_to_restart`；
  · **禁止对 `running` / `waiting_sw` / `idle` 的房间 `reset`**（会把还在干活的小屋清掉）。
- 严禁跳过门禁直接开始设计

## Violation Handling

- Skip workflow_gate = **CODE BLOCKED**
- Mode 2 without subagent rooms = **CODE BLOCKED**
- **执行子代理调 `start` / `review`** = **CODE BLOCKED**（`EXPERT_STEP_IDENTITY_MISMATCH`）
- **没批准 / 没 `register-design` 就 `select`** = **CODE BLOCKED**
  （`EXPERT_HANDOFF_REQUIRED` / `MODE2_SUBAGENT_PLAN_REQUIRED`）
- **用户改答后不重登记就继续建模** = **CODE BLOCKED**（`EXPERT_DESIGN_CHANGED`）
- **`fork` 后漏 `subagent-assign`** = 房间显示 `unbound`，上报与判定全部失真
- Used subagent in Mode 1/3 = **FAIL**

## Example Flow

User: "Design a planetary reducer"

AI must（门禁命令与工程分析都在主对话；问题由插件按职责派发）：
1. Output: [MODE SELECTED] Mode 2
2. 执行 `python "<工程模式根目录>\tools\workflow_gate.py" init "Design a planetary reducer"`
   → 返回**第 1 步：确认模式 + ① 并行策略 D/E + ② 是否 AI 自主 A/B/C**
   → **把这两问呈现给用户，必须等用户回答！**
3. 用户回答后，执行
   `... workflow_gate.py provide_context "<并行策略+搭建方式的答案>"`
   → 返回**第 2 步：参数需求强度（强需求 / 不强）** → 呈现给用户，等作答
4. 用户答完参数强度后，**再次**执行
   `... workflow_gate.py provide_context "<参数强度的答案>"`
   → 返回工程分析指引（engineering_analysis_step）
5. 主对话调用 `engineering_analysis_step(taskId=..., action="start")`。可传 requirementMessageId 和 depth。
   - 插件写 `status.question` 时，用 `ask_user_question` 原样问用户，再 `action=capture` 回填消息 ID
   - 插件给已有岗位派题。主对话负责展示基线、提问、回填和查看 `record`
   - 独立复核通过后展示复核结论及规格，再请用户批准当前版本
6. 批准后执行
   `... provide_context "<全部澄清的答案>"` → 力学估算 + 落盘 `tools/load_cases/gate_load_case.json`
7. 主对话登记编制：`python "<根>\tools\mode2_flow.py" register-design`；
   再问 A/B/C 与 D/E → 执行 `... workflow_gate.py select C,E`
   → `wave1` = 编制里的**全部建模房间**（数量由房间草案决定）
   → 返回 **`EXPERT_HANDOFF_REQUIRED`** = 工程分析未批准 / 没登记（回第 5~7 步补齐）
8. **wave1 一次性 fork 全部建模房间**（写进同一条回复）；
   每个 fork 后立刻 `python "<根>\tools\mode_gate.py" subagent-assign <房间> <id>`
9. 每个小屋开工先 `mode_gate.py room-board --json` 确认自己是 running
   （`waiting_sw` 只是排队，不许判死）；wave2 = 总装、wave3 = 出图；
   零件验收由监控器逐件完成，**没有总理子代理需要收尾**。
