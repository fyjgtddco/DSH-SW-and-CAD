---
name: mode-selection
description: 根据图纸、设计方案和交付目标，为主对话选择 CAD 绘图、AI 自主设计或 SolidWorks 直接建模工具。
whenToUse: 收到 CAD 三视图（包括仅有附件）、机械设计需求或已定方案时，先判断任务模式。
disable-model-invocation: false
user-invocable: true
source: engineering
provider: filesystem
---

# 工程任务模式与工具选择

## ⛔ 先自查：你是【主对话】还是【被派出来的子代理】？

先核对当前会话的身份与权限。工程分析子代理和建模小屋均不得重复初始化主任务。

主会话读完需求、选定模式后，新任务第一步执行对应模式的 workflow_gate.py init。它先查旧任务的主会话、子代理、房间及 SW 占用，确认已空闲就自动归档旧状态并释放占位，保留已有交付。收到阻塞提示先查 gate-summary，不要强制覆盖。

判断依据（按顺序，只看代码事实，不看自己的感觉）：

| # | 判据 | 结论 |
|---|---|---|
| 1 | 宿主注入的 `DSH_SESSION_ID` 在 `workflow_state.seven_stage_root_session_id` 里 | **你是主对话** → 跑门禁 |
| 2 | 你收到工程分析插件派发的本步任务包 | **分析子代理** → 执行本步并提交 |
| 3 | 你在 `mode_gate` 的房间表里 | **建模小屋** → 不跑门禁，只建本房间 |

| 身份 | 允许做什么 | 禁止做什么 |
|---|---|---|
| **主对话（真实根会话）** | 模式 1 自行绘图和建模。模式 2 用 `engineering_analysis_step` 协调分析。模式 3 读取方案并分配零件。模式 2、3 调度建模小屋 | 代填真人答复、绕开审核或代替小屋建模 |
| **建模小屋** | 本房间建模、验证、`room-report`、`room-artifact` | `init` / `provide_context` / `select` / `confirm-assembly` 等门禁命令 |
| **分析子代理** | 总控核对需求和派工。Design 查漏和设计，Math 计算和比较，Coding 生成初版，Systems 独立终审。调用 `engineering_analysis_step` 原样回填四个身份字段 | shell、文件写入、再委派、直接向真人提问 |

> 分房建模适用于模式 2、3。仅模式 2 使用工程分析子代理和审批流程。

> ⚠️ **"子代理不跑门禁" ≠ "子代理不参与门禁"。**
> 子代理不得调 `workflow_gate`。分析子代理用 `engineering_analysis_step` 提交卡片结果，建模小屋按房间上报产物。

> 若建模小屋各自运行 `init`，会覆盖主对话的分析状态。
> 现在代码侧有两道闸：`ROOT_SESSION_REQUIRED`（子代理调编排命令直接拒绝）、
> `STEP_TOOL_FORBIDDEN` / `STEP_TOOL_NOT_ISSUED`（执行子代理只能用插件发的那一个工具），
> 以及**对主对话的显式豁免**（根会话不受记忆服务约束）。

## 先判断用户要复现还是设计

主对话先看用户要求和实际附件，按下表选择工具，直接开工。不要让用户答模式选择题。已有任务先查 `workflow_gate.py status`，沿用当前任务编号和输出目录。

| 用户输入与目标 | 模式 | 工具选择 |
|---|---|---|
| 直接发一张 CAD 三视图，含只有图、没有文字的情况，或明确要求照二维图绘制 | **1 · 直接画图型任务** | 主对话自行识别投影和尺寸。二维用 `cad-workflow`，三维用 `sw-design` |
| 需要 AI 从功能和工况出发设计机构、决定方案、选型计算或重新设计，即使附有参考图 | **2 · AI自主设计机械任务** | 原工程分析 1.1 → 复核批准 → `assembly-orchestration` 编排建模 |
| 已给出足以复现的完整设计方案，几何、尺寸、接口以及适用的装配关系都已确定 | **3 · 完备方案下的直接建模任务** | 主对话按方案分房，用 `assembly-orchestration` 编排子代理并行建模 |

按实际内容判断，不按零件数量、文件名或“完整方案”字样猜测。完整方案附有三视图，按方案建整机用 3，只复现该图用 1。单件尺寸已定可用 3。普通照片、效果图不等于 CAD 三视图。若图纸不可读、关键标注缺失或相互矛盾，只核对影响复现的项目，不能按像素猜尺寸或擅自改变设计。用户要求 AI 补做设计决策时用 2。

### 三种模式共用的仿真规则

按 `init` 保存的 `simulation_enabled` 执行，默认模式 1 关、模式 2 和 3 开。设置变更从下次新建任务生效。

- **关闭**。跳过 FEA、疲劳和 Webots，保留材料、几何、配合、领域与出图检查。模式 2、3 小屋用 `python "$engRoot\tools\physics_bridge.py" validate-domain <domain> --room <room> --params-file <设计参数.json>` 独立做领域检查。
- **开启**。建模后先按 `physics-in-loop` 做 FEA 与疲劳校核。仅当主路径无法覆盖仍需验证的运动或碰撞，且本次 `simulation_result.webots_eligible=true` 时，才进入下方 Webots 分支。强度或疲劳 `FAIL` 必须如实报告，禁止转用 Webots 覆盖失败。

### 定位工程脚本

在 PowerShell 执行下列命令。它会先检查环境变量，再查找桌面安装和仓库中的工程脚本。

```powershell
$engRoot = @($env:DSH_ENGINEERING_ROOT, "$HOME\.dsh\.agent-presets\engineering", "$PWD\engineering", "$PWD") | Where-Object { $_ -and (Test-Path -LiteralPath "$_\tools\mode_gate.py" -PathType Leaf) -and (Test-Path -LiteralPath "$_\tools\workflow_gate.py" -PathType Leaf) } | Select-Object -First 1
if (-not $engRoot) { throw '找不到工程脚本，请检查 DSH_ENGINEERING_ROOT' }
python "$engRoot\tools\_root.py" --json
$WG = Join-Path $engRoot 'tools\workflow_gate.py'
```

新开的终端需重新执行，或将 `$engRoot` 换成自检返回的 `engineering_root` 绝对路径。技能目录只存说明文件。`init` 返回 `sw_locks_preview` 时先预览，确认已退出 SolidWorks 后，可用 `sw_locks_apply` 原地改名隔离。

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

## 模式 1 · 直接画图型任务

仅发图时用图名和复现目标描述任务。登记成功返回 `step=direct_modeling`、`task_id`、输出目录和建议工具。主对话自行执行，跳过工程分析和分房。

```powershell
python "$WG" init "<三视图及交付要求>" --mode 1
```

- **按图画 CAD**。核对单位、比例、投影方向、可见线、虚线、孔和剖面。用 `ac_bridge.get_ac()` 在新图中画可编辑几何及标注，或直接生成 DXF。保存到 `drawings_dir`，用 `sw_bridge.py cad-validate <DXF路径>` 并逐视图与原图比对。只需二维图时不启动 SW。只发三视图而未限定格式时，兼顾 CAD 和 SW。
- **按图建 SW**。按特征、基准和配合组织建模顺序。SW 监控器接入后，优先用 `engineering_direct_part({taskId, part, material, steps, parts})`，其中 `taskId` 取本次 `task_id`，名称不含扩展名。多件时每次传同一份完整 `parts` 名单，逐件提交。用 `job_output` 核实每次作业已保存。零件放入 `parts_dir`。
- **工具范围**。该零件工具支持 `sketch`、`line`、`rectangle`、`circle`、`end_sketch`、`extrude`、`cut`、`gear`、`helix_gear`。例如 40 × 20 × 5 mm 矩形板的 steps 为 `[{"op":"sketch","args":["Front Plane"]},{"op":"rectangle","args":[0,0,40,20]},{"op":"end_sketch","args":[]},{"op":"extrude","args":[5]}]`。其他特征、总装和出图按需用宿主支持的受监控 SW 桥。工具不支持时如实报告未完成项，不用简化件替代或绕开许可。
- **开启仿真时**。用用户确认的工况和真实零件，依次执行 `python "$engRoot\tools\sw_bridge.py" physics-validate-case <case>` 和 `python "$engRoot\tools\sw_bridge.py" physics-optimize <case> --part <part> --max-iter 1`。核对强度和疲劳结果，保留给定设计。
- **核验与交付**。核对原始标注、实体尺寸、数量及适用的材料、配合、姿态和干涉。按指定格式交付，用 `python "$WG" finish-direct` 登记文件。已开启仿真但缺少工况、材料或真实零件时，用 `python "$WG" finish-direct --simulation-unavailable "原因"` 记录未验证，不能借此忽略失败。返回路径、验证结果和限制。

## 模式 3 · 完备方案下的直接建模任务

主对话先通读方案，按零件、接口和依赖划分建模房间。只做任务拆分和调度，即使单件也交给子代理。跳过工程分析、选卡、`register-design` 和 `provide_context`，不得自行改设计或代建。仅续跑旧任务且 `status` 明示 `direct_modeling`、`requires_subagent=false` 时，按该任务原有工具和收尾提示执行。

1. 执行 `python "$WG" init "<所给方案及建模要求>" --mode 3`，取得 `step=direct_planning` 和 `task_id`。
2. 将分工保存为 UTF-8 JSON。顶层 `parts` 列出全部零件文件名（不含扩展名），每件只归一个建模房间。房间名唯一，`depends_on` 引用上游房间名，不得成环。仅在需要总装或出图时显式列出 `assembly` 或 `drafting` 房间。示例中的任务号和名称须按本次任务替换。

```json
{
  "task_id": "<init 返回的 task_id>",
  "parts": ["DSH_底座", "DSH_滑块"],
  "rooms": [
    {"name":"基座","type":"structural","parts":["DSH_底座"],"why":"按方案建立导向槽和安装面","depends_on":[]},
    {"name":"滑动件","type":"transmission","parts":["DSH_滑块"],"why":"按给定配合尺寸建立滑块","depends_on":[]},
    {"name":"总装","type":"assembly","parts":["DSH_滑台装配体"],"why":"核对行程和干涉","depends_on":["基座","滑动件"]},
    {"name":"出图","type":"drafting","parts":["DSH_滑台图纸"],"why":"按要求输出装配图","depends_on":["总装"]}
  ]
}
```

3. 执行 `python "$WG" plan-direct "<分工.json>"`，成功后执行 `python "$WG" select`。进入 `step=user_selected` 后，按下文「并行创建建模小屋」和 `assembly-orchestration` 调度。给每个房间下发原方案、零件归属、尺寸、材料、基准、接口、适用工况和交付路径。子代理用 `sw-design`、`solidworks-bridge` 按原方案建模、验证。关键数据缺失或冲突时只核对缺项，不擅改尺寸。
4. 已绑定的建模子代理可用 `engineering_direct_part` 逐件提交本房间零件。工具支持的工序见模式 1「工具范围」。用 `job_output` 核对 `state=saved`，再做材料、尺寸和房间验收。不得跨房间提交，装配体和图纸使用对应的受监控工具。
5. 按已登记的房间逐波执行，最后用无参 `select` 核验收尾。不得用 `finish-direct`。续跑先用 `status` 确认当前步骤和任务号，避免重复登记。

## 模式 2 · AI自主设计机械任务

### 新任务直接进入工程分析 1.1

```powershell
python "$engRoot\tools\workflow_gate.py" init "<任务原文>"
```

成功时 `analysis_entry=direct`、`first_step=1.1`，`step=context_asked` 是内部状态。不要在开工前提问、代选模式、预设深度或写入用户许可。`next_tool` 为空时先处理阻塞原因。已有任务用 `status` 续跑，避免重复初始化。

强停后如需另开任务，主会话直接执行 `init "<新任务>"`。即使没有停止记录，只要宿主快照和占用检查能确认旧任务空闲，也会自动归档。原会话用相同需求和模式初始化会保留进度，只有用户明确要求继续才用 `dispatch`。遇 `STOPPED_TASK_NOT_DRAINED` 先确认子代理和建模占用已解除。旧岗位收到 `stopped` 或 `WRONG_DSH_WORKFLOW_TASK` 立即结束。

原文有歧义时，用 `messages` 查看 `source=user` 原话，给 `start` 指定 `data.requirementMessageId`。已经启动时用 `revise({requirementMessageId})` 更正原文，重新确认范围。误选后主对话可随时用 `revise({keys:["scopePurpose"]})` 等重问已答项。等待时留意新的真人消息和 `status.scopeChange`。明确变更后优先 `revise({keys})` 仅重开冲突项，普通聊天不能直接改写回执。范围变更会中断旧派工并回到 1.1。使用返回的新题号，请勿用自拟题号或 `answers` 覆盖真人答复。

恢复后检查 `status.question`。若 `receiptMissing` 或 `receiptInvalid` 为真，确认宿主没有在途提问后按本批原题号和选项重问。已有有效回执则直接 `capture`。

1. 主对话立即用 `next_tool.taskId` 调用 `engineering_analysis_step(taskId="<返回的 taskId>", action="start")`。
2. 1.1 确认用途、工况、约束与验收目标。主对话用 `status` 查看拟定基线和问题，展示功能、边界、实际工况、验收标准及已明确的交付目标后，将 `question.items` 的 ID、题面和选项原样交给 `ask_user_question`。收到真人答复后直接 `capture`，按原题号匹配宿主回执。旧版或未匹配时传 `data={"messageId":"<宿主答复消息 ID>"}`。禁止向用户索取设计值。沿用条件由 `scopeInterfaceData` 确认资料可得性，主对话另行核对已有原图、规格或实测记录。初值包络和待测登记不能用于现场验收。
3. 基线确认后，总控按选定专家卡编排任务和依赖，AI 负责设计参数的推导、计算、校核和归档。Design 选后按相关性、完整性、必要性、专业性和组合合理性复核。缺专卡时先查本地库，再通过 `search_standards` 查国家标准全文公开系统。题录不能当条文，实质缺口要退回。Math 推导数值与比较，Design 复核结果，Coding 在上游尺寸齐备后编写受限 SW 工序。子代理用 `support` 申请补充前置题，总控重新校验编排。2.5 签核后由插件在并发上限内并行派发独立题，每名子代理仅处理自己的任务包，有依赖的题须等上游存档、关闭并提交后才派发。用 `record` 查当前记录，也可传 `{"history":true}` 列出存档编号，再按 `archiveId` 查看原记录。
4. 设计提交 CAD 规格和房间草案后，插件向系统工程师派发独立复核。复核退回时，依据具体问题用 `retry_cards`，在 `data.cardIds` 填入退回的问题编号。复核通过时，主对话展示复核结论与规格，再通过宿主提问收取人工批准。修改已确认的后续现场输入用 `revise`，受影响问题及其下游需重算。
5. `phase=approved` 后，主对话运行 `python "$engRoot\tools\mode2_flow.py" register-design`。进度用 `python "$engRoot\tools\workflow_gate.py" seven-status` 查看。

分析子代理只使用任务包公布的工具，调用 `engineering_analysis_step` 时原样回填四个身份字段。真人提问、工作流门禁和编制登记由主对话执行。

- 2.1 按已确认的工况和验收要求反查每条设计链，核对输入、单位、输出和实际可读取的数据。查表键要先确定。首轮按工况和排除项集中审读，第二轮只补缺口。`prepare` 分开显示读卡、标准排队和取得原文的状态。已读同版按需 `read_cards` 展开。检索词仅召回，`scope` 要逐字引用已确认的原话。2.4 首轮一次列全实质缺口，之后按 `reviewScope` 复核修改及受影响的接口。
- 3.x 的 `support` 暂停相关题和下游，其余分支先继续。总控按 `request.targets` 修正，禁止无关重写。仅在分析工具 `status` 确认 `nextAction=wait` 且 `workerAlive=true` 时使用 `wait_agent`，单次最多 30000 毫秒。超时或收到异常通知后立即查分析工具 `status`，按其返回动作处理。用户主动停止后等待明确恢复指令。

- 工程工具缺失时先核对是否使用工程预设及其插件。重启后先 `status`，按 `nextAction` 继续。处于求解中且 `workerAlive` 为 false 或旧版 null 时用 `dispatch`。`phaseLabel=awaiting_user_input` 表示仍需收取真人答复。
- 2.1 用 `data` 对象预检，`parameters`、`basis`、`checks`、`calculations`、`unresolved` 同层。按 `changes` 和 `repairFields` 只传变动字段，数组整项替换。使用最新 `previewId` 或有效 `draftId` 之一，`valid=true` 后只交 `submit({previewId})`。旧号失效按 `retryFrom` 或新稿号 `read` 核对，不重抄。`STEP_ROUND_LIMIT` 时核对 `pendingFixes`，用 `replan` 写明具体修正，限 8 至 4000 字。
- 2.4 退回后，原路线补充依据用 `reaudit`，证据不可得按 `evidenceUnavailable` 用 `decide_evidence`。`relax` 仅可留存已查无结果的出处缺口，`supplement` 补交 `sources`，`reduce_depth` 需要真人再次确认。主对话放宽不代表真人确认，估算和未核来源必须单列。现场资料缺失用 `reaudit({sources})` 补证或 `revise` 确认范围变化。看 `auditLoop.limitReason` 决定下一步，重复意见条数不能当作重排次数。载荷、强度、制动等实质缺口必须修正。

### 登记后提交已确认的工况

确认 `phase=approved` 且 `register-design` 成功。主对话只提交一次已经确认的实际工况，不能用模式答案或虚构数值代替。

```powershell
python "$engRoot\tools\workflow_gate.py" provide_context "<已确认工况原文>"
```

若 `load_is_estimate=true`，用 `ask_user_question` 请真人确认或修正载荷，收到答复后执行下列命令。

```powershell
python "$engRoot\tools\workflow_gate.py" confirm-load "<用户原话>"
```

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

### 无参启动并行建模

工况已提交，必要的载荷复核也完成后，主对话直接执行下列命令。

```powershell
python "$engRoot\tools\workflow_gate.py" select
```

后续获取波次或回退时也使用无参 `select`。不再询问建模选项，也不把并行执行视为用户授权。

- 🔴 **【2026-12-10】`select` 的硬前置：工程分析已 `approved` 且编制已登记。**
  未批准 / 未登记 → `select` 返回 **`EXPERT_HANDOFF_REQUIRED`**（凭证不可用）
  或 **`MODE2_SUBAGENT_PLAN_REQUIRED`**（凭证有了但没 `register-design`）；
  用户中途改答 → **`EXPERT_DESIGN_CHANGED`**（ticket 对不上）。
  三种都要按提示补齐，**不要试图改状态文件绕过**。
- 🔴 **任务引擎在 `init` 时就被固定为 `seven_v03`**（版本标记，不代表七阶段引擎还在），模型不能切换、也没有回退分支：
  旧任务请用旧版本工具链收尾。
- 🔴 **`select` 返回的 `wave1` = 编制里的【全部建模房间】。**
  房间数与细分**由工程分析结论决定**，主对话**不得**改用固定表（旧固定 3 房间 / 5 房间已废弃）。

### 工程分析与建模校验

#### 3.5.1 真人澄清：没有题数配额

> 🔴 **`validate_question_budget` / `QUESTION_LIMITS` / `ask` / `answer-question`
> 早已随旧引擎删除。** 不存在"必须问够 N 题"的机器判据。

工程分析把真人澄清收敛成三类问题，都由插件生成、由主对话原样转述：

| 问题来源 | 触发条件 | 主对话要做的事 |
|---|---|---|
| `kind=startup` | 总控提交功能、边界、工况和验收要求 | 先展示基线，再原样问、用 `capture` 回填 |
| `kind=input` | 影响实际设计的输入缺项 | 原样问并回填。数值答复注明单位 |
| `kind=final` | 系统工程师独立复核通过 | 展示本版规格和复核结论，收取批准或退回 |

查看现状：`python "$engRoot\tools\mode2_flow.py" questions`（只读，含 `open_question`）。

#### 3.5.2 工程分析流程

| 阶段 | 内容 | 完成判据 |
|---|---|---|
| 1 · 设计需求确认 | 总控分层查漏，真人确认需求基线 | `startupApproval` 已登记 |
| 2 · 专家卡选择与方案审核 | 2.1 总控检索选卡，2.2 基础原则，2.3 按需设计，2.4 Design 五项审核，2.5 核定总控计划 | 审核通过、回执结算、依赖和顺序一致 |
| 3 · 机械设计与计算 | Design 设计、Math 计算与比较、Coding 编写初版工序，按依赖补算及 CAD 汇总 | 各题结果和计算记录已存档 |
| 4 · 独立复核与人工批准 | Systems 系统工程师按冻结基线复核功能、性能、风险和接口。人工批准通过复核的版本 | `phase=approved` |

- 每步每岗尽量一次交齐，最多三次。`prepare` 可合并检索、读卡和查标准。只读取证和 `validate_route` 不计次，图结构错误按回执退还，每步最多八次。收到 `STEP_ROUND_LIMIT` 后停止，主对话按 `pendingFixes` 写明修正，再用 `replan({reason})` 开新版本。
- 每个问题须给出 `parameters` / `checks`（逐项 `passed:true` + 证据）/
  `calculations` / `basis` / `unresolved:[]`，缺一即 `EXPERT_EVIDENCE_OR_UNRESOLVED`；
- 插件自动追加建模规格整理题，产出 `cadSpec` 和 `rooms`
  （零件 ID / 成形特征 / 材料或型号 / 带依据尺寸 / 相对基准位姿），由 CAD 契约校验。

进度：`python "$engRoot\tools\mode2_flow.py" seven-status`（旧名 `stage-status` 仍可用作别名）。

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

拿一份现成示例：`python "$engRoot\tools\mode2_flow.py" rooms-template`
（只说明字段长什么样，**不**用来投喂登记命令）。

**② 真实主对话登记编制（唯一入口）**

```powershell
python "$engRoot\tools\mode2_flow.py" register-design
python "$engRoot\tools\mode2_flow.py" register-design --include-records   # 附带完整设计记录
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
| 校验防线凭据 | 监控器 `review-part` | 材料和领域逐件核对，开启仿真时另查物理凭据 |
| 校验相邻零件尺寸 | 监控器 `verify-task` | 调 `part_registry` 审计台账与邻接表 |
| 汇总 docx | 仍然需要，但由谁导出都行 | 交付总闸核实磁盘上真的有一份合法 docx |

```powershell
# 只读：看当前任务每个零件到了哪一步（状态来自监控器）
python "$engRoot\tools\mode2_flow.py" parts-board
# 验收一个零件（receipts 省略时取 <任务>/reports/<房间>.physics.json / .domain.json）
python "$engRoot\tools\mode_gate.py" sw-monitor status     # 先确认监控器接上了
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
python "$engRoot\tools\visual_check.py" gate --part "<零件>.SLDPRT" `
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
python "$engRoot\tools\mode_gate.py" sw-guard-status
# 手动启动 / 停止
python "$engRoot\tools\mode_gate.py" sw-guard-start
python "$engRoot\tools\mode_gate.py" sw-guard-stop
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
python "$engRoot\tools\workflow_gate.py" pre-delivery
```

任一不满足即**拒绝宣告完成**（拒绝归档）：
工程分析凭证不可用或与已登记 ticket 不一致 / 编制缺失或草案来源不匹配 /
监控器 `verify-task` 未通过 / 存在未处理的相邻尺寸不一致 / 缺 docx 汇总。

自查：`python "$engRoot\tools\mode2_flow.py" seven-status` —— 看
`current.ok` / `registered.ticket` / `subagent_plan.ready` 三处是否都对得上。

## 并行创建建模小屋（模式 2、3）

> 🔴 **房间表 = `select` 返回的 `wave1` = 编制里的全部建模房间。**
> **模式 2 采用已批准的分析编制，模式 3 采用已登记的方案分工**。不要写死旧的固定五房间表
> （结构件 / 传动机构 / 壳体机架 / 总装与验证 / 工程图输出），
> 也不要写死「第1波 = 结构件 + 传动机构 + 壳体机架」这种固定三房间说法。

独立建模房间分批并行。只执行已登记的波次。

1. 对依赖就绪、零件互不重叠的房间，逐一执行 `python "$engRoot\tools\mode_gate.py" room-start <房间名>`。未登记不能创建子代理。
2. 本批房间并行用 `subagent_fork` 启动，遵守宿主限制，默认每个根会话最多 3 个子代理。若遇 `SUBAGENT_LIMIT_REACHED`，先查 `room-board` 及驻留会话。
3. **每个 fork 之后立刻**用返回的 id 绑定（漏了就永远 `unbound`）：
   ```powershell
   python "$engRoot\tools\mode_gate.py" subagent-assign <房间名> <subagent_fork 返回的 id>
   ```
4. 每个建模小屋只做本房间零件，使用 `select` 返回的 `part_ownership` 限定范围，独立保存脚本和结果。SW 操作由监控器分配使用权。
5. **仅模式 2** 将 `register-design` 返回的 `coding_drafts` 与 `draft_runner` 交给对应小屋。开房后执行 `python "$engRoot\tools\sw_bridge.py" run "<draft_runner>" "<零件ID>" --room "<房间名>"`。插件核验签核凭据和零件归属，生成未保存的初版。按回执标题继续完善，检查材料、细节和装配后保存验收。manual 项按 note 单独建模。
6. 本批完成后先用 `interrupt_agent` 清理对应子代理，再做 `room-end`。重新执行无参 `select` 获取就绪房间。若返回 `ASSEMBLY_CONFIRM_REQUIRED`，核实建模房间全部完成，执行 `python "$WG" confirm-assembly "<零件名和路径清单>"` 后再 `select`。按编制委派总装、出图，直至 `select` 返回 `finished=true`。

**监控器接替「总理」的验收职责（不需要额外的模型会话）：**
- 零件建成 = 监控器收到 `part-saved`（sw_bridge 保存后自动发，带文件指纹与 generation）；
- 逐件验收 = 监控器 `review-part`（材料/物理/领域凭据核对哈希、run_id、同房间）；
- 房间收尾 = `review-room` → `close-room`；全任务总核实 = `verify-task`；
- 只读进度：`python "$engRoot\tools\mode2_flow.py" parts-board`（数据源就是监控器 board）；

- 🚫【铁律】所有小屋创建完毕前，主对话禁止调用 sw_bridge.py 做任何建模操作！

## 🟦 Webots 仿真分支

执行前核对本任务已开启仿真、本轮 `simulation_result.webots_eligible=true` 且仍有未覆盖的运动或碰撞目标。使用 `webots-simulation`。只读查询、取消和安全停止仅需真实归属。不得为仿真新建小屋或改写任务状态。

### 硬约束（代码级，不是提示词）

| 约束 | 由谁保证 |
|---|---|
| 模式 1 | `direct_modeling` 时，仅同任务、同模式的工程根会话绑定「主会话建模」，在 `finish-direct` 之前使用 |
| 模式 2、3 | `select` 后至 `room-end` 前，当前工程代理须唯一绑定本任务活跃小屋 |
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
$env:DSH_WEBOTS_ENABLE     = '1'                       # 仅启用 MCP 服务，仍须满足本任务的仿真条件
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

- 仅主对话运行门禁脚本。仅模式 2 在 `init` 成功后按 `next_tool` 进入 1.1。
- 模式 2 批准并登记后只调用一次 `provide_context`，完成必要的载荷复核，再执行无参 `select`。模式 3 用 `plan-direct` 登记后直接 `select`。
- 🔴 **谁调什么（2026-10-28 重排）**：
  · `workflow_gate.py`（init / plan-direct / provide_context / select）与 `mode_gate.py`（room-start / room-end /
    subagent-assign / room-board / recover）**由主对话调**；
  · `engineering_analysis_step` 的 `start` / `capture` / `status` / `revise`
    **只能由真实主对话调**；任务包允许的 `read` / `submit` 等操作 由执行子代理调（身份字段原样回填）。
  · `mode2_flow.py` 的 `register-design` / `recheck-design` / `seven-status` 由**主对话**调；
    `parts-board` / `export-docx` / `pre-delivery` 谁调都行（只读或汇总）。
  · 旧规则「门禁每一步都在主对话完成、不进子代理」**已废除（deprecated）**。
- 🔴 **等房间/等锁禁止 sleep 轮询（【A1-①】）**：用一次性接口
  `room-board --wait 900` / `wait-rooms "<房间>" --timeout 20`（返回 `job_required=true` 时改挂宿主后台 job）；
  等 SW 使用权则用 `job_output` 等 sw_busy 返回的 `job_id`。判据只读 `state`，不看"等了多久"。
- 🔴 **子代理死活只看 `python "$engRoot\tools\mode_gate.py" room-board --json` 的 `state`**：
  · `waiting_sw`（在等监控器发使用权）/ `running` / `starting` / `idle` = **正常，禁止判死**；
  · `unbound` = 平台 alive 但没 `subagent-assign` → **补 assign**（不是僵尸）；
  · `dead` = 才允许 `recover` / `restart`，且先看 `safe_to_restart`；
  · **禁止对 `running` / `waiting_sw` / `idle` 的房间 `reset`**（会把还在干活的小屋清掉）。
- 严禁跳过门禁直接开始设计

## Violation Handling

- Skip workflow_gate = **CODE BLOCKED**
- Mode 2 or 3 without subagent rooms = **CODE BLOCKED**
- **执行子代理调 `start` / `capture`** = **CODE BLOCKED**（`EXPERT_STEP_IDENTITY_MISMATCH`）
- **模式 2 没批准 / 没 `register-design` 就 `select`** = **CODE BLOCKED**
  （`EXPERT_HANDOFF_REQUIRED` / `MODE2_SUBAGENT_PLAN_REQUIRED`）
- **用户改答后不重登记就继续建模** = **CODE BLOCKED**（`EXPERT_DESIGN_CHANGED`）
- **`fork` 后漏 `subagent-assign`** = 房间显示 `unbound`，上报与判定全部失真
- Used subagent in Mode 1 = **FAIL**

## Example Flow

User: "Design a planetary reducer"

1. 主对话执行 `python "$engRoot\tools\workflow_gate.py" init "Design a planetary reducer"`。立即使用 `next_tool.taskId` 调 `engineering_analysis_step`，以 `action=start` 进入 1.1。
2. 展示用途、工况、限制与验收基线。按 `status.question` 原样提问，用 `capture` 登记真人回执。
3. 2.5 签核后插件并行派发独立分析题。Systems 独立复核通过后，主对话展示规格与结论，取得真人批准。
4. 主对话执行 `python "$engRoot\tools\mode2_flow.py" register-design`，再执行一次 `python "$engRoot\tools\workflow_gate.py" provide_context "<已确认工况原文>"`。如需复核估算载荷，收到真人答复后用 `confirm-load` 登记。
5. 直接执行 `python "$engRoot\tools\workflow_gate.py" select`，对 `wave1` 中就绪的独立房间分批并行建模。每个房间先 `room-start`，每次 `subagent_fork` 后立即 `subagent-assign`。
6. `waiting_sw` 表示正常排队。全部建模房间 `room-end` 后进入总装，再进入出图。由监控器逐件验收及核实交付。
   零件验收由监控器逐件完成，**没有总理子代理需要收尾**。
