---
name: assembly-orchestration
description: >-
  AI 自主设计与按完备方案建模的多屋协作流程。
  主对话（大屋）按依赖编排多个子代理（小屋），独立任务分批并行，
  每个小屋有独立历史记录，结果压缩传递。
  模式 1 按图复现不启用本技能。
whenToUse: >-
  模式 2 按已批准的设计建模、模式 3 按给定方案建模时启用。
disable-model-invocation: false
user-invocable: true
source: engineering
provider: filesystem
---

## ██ 强制执行规则 ██

**以下规则必须遵守，不可跳过：**

1. **必须使用 subagent 创建小屋**
   - 模式 2、3 的建模房间必须用 `subagent_fork` 启动独立子代理
   - 禁止在主对话中直接完成小屋的设计工作
   - 每个小屋有独立历史，避免记忆堆积
   - 🚫【铁律】所有小屋创建完毕前，主对话禁止调用 sw_bridge.py 做任何建模操作

2. **小屋完成后必须清理**
   - 任务完成或失败后，立即调用 `interrupt_agent` 停止小屋
   - 禁止保留已完成的小屋会话

3. **重试必须创建新小屋**
   - 失败重试时，必须用 `subagent` 创建全新子代理
   - 新 prompt 必须包含失败原因和修正要求
   - 禁止在原子代理上 `send_message` 重试

# 分房建模与装配

## 适用范围及开房条件

主对话先按 `mode-selection` 确定任务模式。模式 1 由主对话直接按图绘制，不开小屋。已有任务先查 `status` 续跑。

### 模式 3 · 完备方案下的直接建模任务

主对话通读原方案，拆分部件、归属和依赖。执行 `workflow_gate.py init "<任务>" --mode 3`，进入 `direct_planning`。按 `mode-selection` 示例写分工文件，用 `workflow_gate.py plan-direct "<分工.json>"` 登记，按需显式列出总装和出图房间。执行无参 `workflow_gate.py select`，进入 `user_selected` 后直接按第 3.2 节调度。跳过分析、选卡、`register-design` 和 `provide_context`。主对话不建模，小屋不得改动既定设计。

### 模式 2 · AI自主设计机械任务

1. 核对需要 AI 完成的设计决策。
2. 新任务执行 `workflow_gate.py init "<任务原文>"`，成功后立即用 `next_tool.taskId` 调 `engineering_analysis_step` 的 `action=start` 进入 1.1。不要代填选择、深度或授权。
3. 主对话展示需求基线，按 `status.question` 用 `ask_user_question` 收取真实答复，再用 `capture` 登记。2.5 签核后插件按依赖并行派发独立分析题，各子代理仅处理本步任务包。独立复核通过后，主对话展示规格和结论，取得人工批准。
4. 批准后由主对话执行 `mode2_flow.py register-design`。登记成功后只执行一次 `workflow_gate.py provide_context "<已确认工况原文>"`。若 `load_is_estimate=true`，请用户复核并用 `workflow_gate.py confirm-load "<用户原话>"` 登记。
5. 直接执行无参 `workflow_gate.py select`。仅在门禁放行后，按本次 `wave1` 编制并行启动建模小屋，不再询问建模选项。

## 一、架构总览

> 主对话按 `select` 返回的编制开房间。模式 3 只执行方案要求的波次。

大屋（主对话）
  |  用户交互 | 门禁 | fork 编排 | 结果汇总 | 最终交付
  |
  +---> [模式 3] 按方案拆分 → plan-direct → 无参 select
  +---> [模式 2] 1.1 需求确认 → 选卡审核 → 并行求解 → 独立复核与人工批准
  |        | register-design 登记编制 → provide_context 与载荷复核 → 无参 select
  |        v
  +---> wave1（按依赖和并发上限分批并行）
  |       [建模房间1] [建模房间2] ... [建模房间N]   ← 数量来自编制，不是固定 3/5 个
  |       （零件验收由监控器逐件完成，没有额外的"监工"子代理）
  |         每个 fork 后立刻 mode_gate.py subagent-assign <房间> <id>
  |
  +---> wave2：[总装与验证]   （wave1 全部 room-end 后）
  +---> wave3：[工程图输出]   （wave2 room-end 后）
  |
  +---> 大屋汇总交付（监控器 verify-task 通过后归档）

### 错误路由（红线）
小屋N FAIL
    |
    v
大屋收到 FAIL -> 分析原因 -> 生成修正指令
    |
    +---> 启动新小屋N-1（修正指令 + 原始输入 + 错误信息）
    |         |
    |         v
    |      新小屋N-1 修正建模问题 -> 输出修正结果
    |         |
    |         v
    +---> 将修正结果传递给小屋N -> 重试
    |
    +---> 连续2次 FAIL -> 升级用户，请求人工决策

### 子代理生命周期管理

> **核心原则**：小屋完成任务或失败后，立即清理旧会话，避免记忆堆积。

#### 1. 小屋完成/失败后的清理流程

```
小屋N 状态: PASS/FAIL/TIMEOUT
    |
    v
大屋收到结果
    |
    +---> 用 interrupt_agent 停止小屋N（如果还在运行）
    |         ↓
    +---> 用 job_kill 终止后台任务
    |         ↓
    +---> 记录结果到 todo_write
    |         ↓
    +---> 继续下一个任务
```

#### 2. 重试时的"新对话"策略

当小屋N失败需要重试时：**不要**在原子代理上 `send_message` 重试，而是创建**全新子代理**：

```python
# 错误做法（旧会话堆积）:
send_message(subagent_id=N, message="重新做...")

# 正确做法（新对话，继承错误信息）:
new_prompt = f"""
【任务目标】{原始任务}
【历史错误】{N失败的错误信息}
【修正要求】根据错误修正建模，模式 3 按原方案复现，设计冲突上报主对话
【约束】{{
材料: xxx,
尺寸: xxx,
}}
"""
subagent(description="小屋N-重试", prompt=new_prompt)
```

#### 3. 超时处理

子代理配置了 **2分钟空闲超时**（`idleTimeout: 120000`）和 **最多16轮对话**。

当出现 `pi-ai stream idle timeout` 错误时：
1. 立即调用 `interrupt_agent` 停止该子代理
2. 记录超时原因
3. 创建新子代理重试（使用新 prompt，包含错误信息）

#### 4. 大屋的职责清单

每次启动小屋时，用 `todo_write` 记录：小屋ID / 启动时间 / 任务目标。
每次小屋完成后，把 todo 更新为 `completed` 或 `failed`。

**判活只认看板，不认"跑了多久"**：
```powershell
python "<工程模式根目录>\tools\mode_gate.py" room-board --json
```
- 只看每个房间的 `state`：
  · `starting` / `running` / `idle` → 正常（`running` 时禁止说"没反应"）；
  · `waiting_sw` → **在等监控器发使用权，属正常等待，禁止判死、禁止 reset**；
  · `unbound` → 平台 alive 但没 `subagent-assign` → **补 assign**；
  · `dead` → 才允许 `recover` / `restart`，且先看 `safe_to_restart`；
  · `done` → 收结果、更新 todo。

> 🔴 旧版这里写着"每 5 分钟扫一遍，`running` 且 `startedAt` 超过 3 分钟就 `interrupt_agent`"——
> **该做法已删除**：它会把排队等 SW 锁（`waiting_sw`）的正常小屋当超时杀掉。

## 二、三大功能运行区（黄线 & 蓝线）

每间小屋沿用主任务 `init` 保存的 `simulation_enabled`。模式 2、3 默认开启仿真，修改设置从下个新任务生效。关闭时跳过 FEA、疲劳校核与 Webots，材料、几何和领域检查照常执行。

> 注：本节用「小屋1/2/3」指代编制里的前几个**建模房间**（示例叫法）。
> 实际房间名与数量**以已登记的编制为准**。

### ① 领域特定验证代理（蓝线）— 作用于小屋1/2/3

**触发时机**：每个小屋完成零件设计后
**作用**：根据小屋的设计域类型，注入对应领域的验证规则

| 小屋 | 设计域 | 注入规则文件 | 检查内容 |
|------|--------|------------|---------|
| 小屋1 | 结构件 | structural_rules.json | 梁/板/支架的强度与刚度规则 |
| 小屋2 | 传动件 | transmission_rules.json | 轴/齿轮/轴承的接触疲劳与弯曲强度规则 |
| 小屋3 | 壳体/机架 | housing_rules.json | 箱体的刚度、壁厚、铸造工艺规则 |

仿真关闭时，按本房间真实设计参数独立做领域检查，使用 `python "$engRoot\tools\physics_bridge.py" validate-domain <domain> --room <room> --params-file <设计参数.json>`。缺失项如实标注。

### ② 开启仿真时的零件校核

1. 模式 2 使用主任务已确认的 `gate_load_case.json`，模式 3 使用所给方案的已确认工况，缺项上报主对话。先运行 `python "$engRoot\tools\sw_bridge.py" physics-validate-case <case>`。
2. 按 `physics-in-loop` 给出的命令带 `--room <room>` 核验真实零件的强度和疲劳。模式 3 只校核一次，不修改设计。强度或疲劳 `FAIL` 时保留失败。
3. 仅当 FEA 与疲劳校核未覆盖所需运动或碰撞目标，且本轮 `simulation_result.webots_eligible=true` 时，才按 `webots-simulation` 补充验证。使用当前任务分配的活跃小屋身份，在 `room-end` 前完成。Webots 不能覆盖强度或疲劳失败。

### ③ 设计规则检查与几何拓扑验证框架（黄线）— 作用于小屋4/5

**触发时机**：小屋4 总装后 + 小屋5 出图后

**A. 几何拓扑验证**（小屋4 总装阶段）：
- 干涉检查：全量配对干涉检测
- 运动学间隙：运动部件间隙是否满足最小要求
- 装配约束合理性：配合类型是否正确（重合/同轴/距离等）
- 调用：`python "<工程模式根目录>\tools\sw_bridge.py" status` + SW 内置干涉检查工具

**B. GB/T 制图规范检查**（小屋5 出图阶段）：
每次生成工程图（.slddrw）后**必须**自动运行：
1. 视图完整性：简单零件>=2个视图，复杂结构需剖视/局部放大图
2. 尺寸标注：外径、孔径、孔位、总长/宽/高必须标注
3. 公差标注：配合面需标注公差（GB/T 1800）
4. 表面粗糙度：关键配合面需标注粗糙度（GB/T 131）
5. 形位公差：同轴度、垂直度等必要时标注（GB/T 1182）
6. 标题栏：材料、比例、图号、设计者信息

**C. CADX 几何验证**（小屋5 出图后）：
`python "<工程模式根目录>\tools\sw_bridge.py" cad-validate <图纸.dxf>`
- 7项检查：未闭合多段线、重叠几何、尺寸过小、长宽比、墙厚、缺失元素、标注不一致
- CRITICAL（红线）：必须修复 -> 触发红线路由回小屋5
- WARNING（黄线）：建议修复

## 二点五、「上」方向契约（C1 · 单点声明、跨房间共享）

> 【2026-11-07】本节是**契约**，不是建议。违反它的机器判据写在 2.5.4，命中即判失败。

### 2.5.1 唯一事实源：任务级 `up` 契约

整个任务只允许**一个**"上"。它在开工时由**主对话按工程分析结论**一次性写定，
落在任务目录 `reports/up_contract.json`，之后**建模 / 总装 / 出图三波共用同一份**：

```json
{
  "schema": "dsh-engineering/up-contract@1",
  "world_up": "Z",
  "world_up_sign": 1,
  "origin_mode": "center_bottom",
  "decided_by": "专家卡分析",
  "summary": "整机 +Z 朝上；原点=底面中心；回转件主轴写 main_axis",
  "rooms": { "结构件": {"up_axis": "Z", "up_sign": 1}, "传动件": {"up_axis": "Z", "up_sign": 1} }
}
```

- `world_up` / `world_up_sign`：**世界坐标**里的"上"（只能是 X/Y/Z 与 +1/−1），
  总装房做朝向断言时用的就是这两个值；
- `origin_mode`：与 `<零件>.SLDPRT.origin.json` 的 `origin_mode` **同口径**
  （标准值 `center_bottom`：XY 原点=底面轮廓中心，Z=0 在底面，+Z 朝上）；
- `rooms`：按房间登记的 `up_axis`/`up_sign`，必须与该房间产出的
  `<零件>.SLDPRT.pr.json` 逐件一致。

> 写法固定为**先声明、再在 prompt 里原样下发**。主对话 / 各小屋**不许**各自解释"上"。

### 2.5.2 三波怎么共享（把契约贴进每个小屋 prompt）

主对话为每个房间写 prompt 时，必须原样包含下面这段（只改房间名与零件名，**不是转述**）：

```text
【朝向契约 · 原样执行，不许自行解释】
世界"上" = +Z（来自 reports/up_contract.json，唯一事实源）
原点约定 = center_bottom（XY 原点在底面轮廓中心，Z=0 在底面）
本房间零件：<零件名...>
要求：① save 后必须写 <零件>.SLDPRT.pr.json，up_axis="Z"、up_sign=+1、main_axis=<主轴>；
      ② Top Plane 草图 y = −世界Z（ZSIGN 修正），cut 方向按材料所在侧给 flip；
③ 不许改 origin 约定；如需偏离，停下上报主对话，由它统一改契约。
```

- **建模波（wave1）**：每个小屋按 `rooms[房间名]` 写 `.pr.json`；
- **总装波（wave2）**：用 `world_up` / `world_up_sign` 做朝向断言（见 2.5.4），
  **不是**用总装房自己临时决定的某个轴；
- **出图波（wave3）**：主视图方向按 `world_up` 定，图纸上"上"必须与整机"上"一致。

> 🔴 出现"某个房间想用自己的 +Y 当上"时，唯一合法动作是：`escalate_to_parent=true`
> 上报 → 由主对话统一改 `up_contract.json` → 再原样下发。**不许房间内私改**。

### 2.5.3 每件零件必须携带的声明

建模小屋 `save()` 之后必须写 `<零件>.SLDPRT.pr.json`（与 `.origin.json` 同目录同基）：

```json
{
  "schema": "dsh-engineering/part-orientation@1",
  "part": "<绝对路径>",
  "part_name": "DSH_立柱",
  "up_axis": "Z",
  "up_sign": 1,
  "main_axis": "Z",
  "base_plane": "Top Plane",
  "note": "底面中心为原点，+Z 朝上"
}
```

字段口径见 skill `sw-design` 第〇.3 节（含正例/反例代码）。**缺 `.pr.json` 的零件不许进总装**。

### 2.5.4 机器判据（命中任一条 = 判失败，不是"提醒"）

| # | 判据 | 怎么读 |
|---|---|---|
| J1 | 房间 `pr.json` 的 `up_axis`/`up_sign` ≠ 契约 `rooms[房间]` | 直接比对两个 JSON |
| J2 | 零件 `pr.json` 的 `up_axis` ≠ 契约 `world_up`（且未被房间级声明解释） | 逐件比对 |
| J3 | 总装 `verify_assembly_placement()["rotation_anomalies"]` 非空 | 姿态被配合/拖动改过 |
| J4 | **零旋转装配报警**：声明 `up_axis` ≠ 世界 `world_up`，但组件旋转子矩阵仍是单位阵（`rotation_ok=true`） | 零件根本没摆正；本仓库无旋转路径 → 只能**重建该零件**，不是"总装时转一下" |
| J5 | 反向异常：声明已对齐（`up_axis == world_up`）却 `rotation_ok=false` | 姿态被别的路径（配合求解/拖动）改过，必须复核 |
| J6 | 缺 `up_contract.json`，或某零件缺 `.pr.json` | 无声明 = 不可审计，一律不通过 |

```python
# 总装房的强制闸门（J3~J5 用现成工具，J1/J2 是两份 JSON 的比对）
r = m.verify_assembly_placement(expected)
if not r["assembly_ok"]:
    raise RuntimeError(r["verdict"])                       # J3/J5
assert_orientation(m, [(n, load_pr(n)) for n in planned], world_up=contract["world_up"])  # J4
```

> 现场（为什么必须写成机器判据）：同一个任务里三处"上"各不相同 ——
> 零件按 +Z 建、总装房按 +Y 摆、出图房按 +Z 出图。每处单独看都对，
> 合起来整机错位 90°；到干涉检查才炸，而那时零件图全部"已验证过"。

## 三、大屋（主对话）职责清单

### 3.1 按已批准的设计或所给方案核对系统分解
1. 理解用户需求的整体功能目标
2. 识别系统的**主要功能模块**（结构/传动/壳体等）
3. 确定模块间的**接口关系**（哪些尺寸/位置需要耦合）
4. 确定模块间的**依赖关系**（哪些必须串行，哪些可以并行）
5. 用 todo_write 列出各小屋的任务清单

### 3.2 按波次并行编排小屋

模式 2 用 `mode2_flow.py register-design` 登记已批准的房间草案，模式 3 用 `workflow_gate.py plan-direct` 登记分工。房间数量和职责以无参 `select` 返回的编制为准。

1. 核对房间依赖与 `part_ownership`。只将上游结果就绪、零件不重叠的房间放进同一批，遵守宿主对根会话的并发限制，默认最多 3 个子代理。
2. 每个房间先 `mode_gate.py room-start <房间名>`，再 `subagent_fork`。每次启动后立即 `mode_gate.py subagent-assign <房间名> <返回的 id>`。同批独立房间并行执行，无须等待上一间完成。
3. 任务包写清房间的零件归属、接口和基准。各小屋只做自己的零件，独立保存脚本和结果。模式 3 绑定后，可用 `engineering_direct_part` 逐件提交本房间支持的工序，用 `job_output` 确认保存。SolidWorks 使用权由监控器排队分配。
4. 本批收工后用 `interrupt_agent` 释放子代理，再逐间 `room-end`。收到 `SUBAGENT_LIMIT_REACHED` 时先查房间看板和驻留会话，确认可用名额后再开下一批。
5. 每批结束后再次无参 `select`。如有总装，全部建模房间 `room-end` 后按提示执行 `workflow_gate.py confirm-assembly "<零件名和路径清单>"`，再 `select`。按需委派总装、出图，均用 `subagent` 下发所需文件和交付路径，照常登记房间、绑定代理和收尾。直至 `select` 返回 `finished=true`。

报错回退：定位出错源房间（房间名以**编制为准**）→ `mode_gate.py room-fail <源房间>`
→ 重新 `select` → 重做该房间 → 再进 wave2。

**零件验收（无「总理子代理」）**：
- 零件建成 = 监控器收到 `part-saved`（`sw_bridge` 保存后自动发，带文件指纹与 generation）；
- 逐件验收 = 监控器 `review-part`；房间收尾 = `review-room` → `close-room`；
- 全任务总核实 = `verify-task`（台账审计 + 邻接尺寸 + 未决冲突 + 凭据哈希）；
- 只读进度：`python "<根>\tools\mode2_flow.py" parts-board`（数据源就是监控器 board）。

SW 使用权 = 外部监控器统一发放（进程级 FIFO 票据，不再是"检测 SLDWORKS.EXE 在不在"）：
  - 每条 `sw_bridge.py` 命令执行前自动向监控器取一次性许可，拿不到就【不执行】；
  - 忙时返回 `sw_busy:true` + **job_id** → 用 `job_output` 等它**自然结束**，再重试同一条命令；
    **禁止 sleep 轮询、禁止反复重试、禁止 job_kill**（等待在后台任务里，不占回合）；
  - `room-board` 这时显示 `waiting_sw`，**属正常等待，不是死亡**；
  - 监控器没接上（`MONITOR_NOT_CONFIGURED`）时所有建模命令一律拒绝，旧锁已删除无回退路径。
    以为 DSH 卡死（2026-10-31 事故根因，见 docs/DSH卡死事故分析_job_output阻塞.md）
  - 🔴**【A1-① 修复 · 等房间一律用阻塞原语，禁止 time.sleep 轮询】**
    现场：旧提示词写着"宁可多轮短等"，被照抄成单轮 477 次 `sleep(30)`、轮询 4 小时 02 分
    （占墙钟 66%），期间零产物；用户以为进程卡死。
    · **只准**用阻塞原语：`mode_gate.py wait-rooms "<房间...>" --timeout 20`（等房间验收收尾，一次拿结论）、
      `mode_gate.py room-board --wait 900`（等看板有变化再返回）、
      `wait-rooms --all-active`
      —— 一次调用拿到结论，**外面禁止再套 sleep 循环**；
    · 判据用 `room-board --json` 的 `state`/`safe_to_restart`/`next_action`，
      不要"看时间过去了多久"来猜；
    · **只有在确实没有阻塞原语可用时**（例：等一个 `sw_bridge run` 的后台 job 收尾）
      才允许短 sleep，且**同一等待目标连续不得超过 3 次**；第 4 次必须改用上面的原语，
      或按 `[WAITING]` 结束回合（见下）；
    · 等待期间**允许结束回合**：`[WAITING] 在等：<房间/锁/后台job>；判据：room-board state=…；
      唤醒条件：<state 变成 done/failed/dead 或产物落盘 <路径>>`。
      但房间已是 `done/failed/dead/detached` 时必须先按 `next_action` 处置，
      **禁止用 [WAITING] 掩盖"其实已经完事"或"根本没开工"**。
  - 队首完全关闭 SW 进程后，下一个房间才获得 SW 使用权
  - 小屋完成建模后必须 sw_bridge.py close-all 完全关闭 SW 再收工
  - room-end 兜底：发现本房间启动的残留 SW 进程，等 20 秒后强制关闭
  - 模式 3 绑定后逐件调用 engineering_direct_part 并核对 job_output。只有监控器明确支持脚本时才用 sw_bridge.py run。
  - 每波开始前用 `close-all` 确认 SW 已收尾。同批房间启动时，禁止关闭其他房间正在使用的 SW。
  - **🔴【Bug-23 修复 + 2026-10-28】存活判定只认 `room-board`**：
    用户明确要求"去掉心跳机制，直接采用 DSH 平台 running 状态判定子代理是否死亡"。
    实测：小屋心跳 age 涨到 1222~1777s，但平台侧 list_agents 始终 running、
    且持续产出零件 —— 心跳完全失真（小屋忙于 SW 建模没空调 mode_gate）。
    · **唯一权威看板**：`python "<工程模式根目录>\tools\mode_gate.py" room-board --json`，
      每房间给 `state` / `detail` / `subagent_id` / `platform` / `report_stage` /
      `sw_queue_pos` / `safe_to_restart` / `next_action`；
    · 只看 tuple（`state` / `safe_to_restart` / `next_action`）：
      `running`/`starting`/`idle` 正常；**`waiting_sw` = 在等监控器发使用权，属正常，禁止判死**；
      `unbound` = 平台 alive 但没 assign → **补 assign，禁止 reset**；`dead` 才可 recover/restart；
    · 主对话**不再**必须手写 `platform-sync`（保留为人工覆盖手段，不是心跳义务）；
    · 小屋 **不需要** room-heartbeat（命令保留兼容，已降级为辅助证据）；
    · 小屋只需在关键节点 room-report，并在 save 后 room-artifact 登记产物归属。

## 四、小屋工作规范

### 🚫 小屋铁律（不可违反）🚫

**大屋（主对话）独占：mode_gate / workflow_gate / subagent 相关命令**
小屋（子代理）在任何情况下都**绝对禁止**调用以下命令——调用了就是夺舍，主流程会被劫持：
- ❌ 禁止调用 mode_gate.py **编排命令**（room-start / room-end / room-fail / sw-monitor / declare / check）
- ❌ 禁止调用 workflow_gate.py（init / provide_context / select / status）
- ❌ 禁止调用 list_agents / interrupt_agent / send_message / subagent_fork 等编排命令
- ❌ 禁止修改 mode_state.json / workflow_state.json

✅ **小屋允许调用的 mode_gate.py 命令（仅进度上报通道）**：
- room-report <房间名> <阶段> <详情>   —— 上报建模进度
- room-artifact <房间名> <文件路径> [零件名]  —— 【Bug-16/17】登记本房间产物归属
- room-report-read                     —— 读取进度报告
- whoami <房间名>                      —— 【Bug#5 修复】自查身份，**无需任何参数**
- room-heartbeat <房间名>              —— 【Bug-23】兼容保留，**已非必需**

这些命令**只写入 reports/ 与 heartbeats/ 文件**，不修改 mode_state.json 的
房间状态、SW 使用权队列，因此不属于编排命令，小屋可安全调用。

> 🔴 **【2026-12-10】执行子代理是唯一例外**（它不是建模小屋，职责是求解本步问题）：
> **允许**调工具 `engineering_analysis_step` 的 `read` / `request` / `submit`
> （四个身份字段必须原样回填）。
> ⚠️ 旧引擎的 `analyst-bind` / `begin-stage` / `mark-stage-done` / `ask` /
> `answer-question` / `refresh-stage` / `set-subagent-plan` 与 `ask_user.py` 提问桥
> **已随引擎删除**；真人澄清改由插件生成问题、主对话 `ask_user_question` → `capture` 完成
> （`capture` 只能由**真实主对话**调，它才拿得到宿主 user 消息）。
> 它**仍然禁止**调 `mode_gate.py` 的编排命令（room-start / room-end / subagent-assign / recover 等）——
> 那是主对话的职责。**别的命令都不许由小屋碰。**

小屋的唯一职责：在本小屋负责的房间内完成建模 / 验证 / 输出文件，并上报进度。
所有房间登记、锁管理、波次推进、子代理编排，**全部由大屋统一调度**，小屋一概不参与。

### 🆔 身份自查（Bug#5 修复 · 一条命令搞定）

小屋开工第一件事：

```
python "<工程模式根目录>\tools\mode_gate.py" whoami "<你的房间名>"
```

**不需要传 --session-id！** 本命令自动从 DSH 注入的环境变量
（`DSH_SESSION_JSONL` / `DSH_SESSION_ID`）反解出你自己的 sessionId 并就地登记。
返回的 `subagent_id` 即 `ask_user.py --child` 的值。

> 【Bug#5 修复背景】旧流程要求小屋"知道自己的 sessionId"，但该 id 由 DSH 在
> fork 时分配、**根本不在小屋 prompt 里可见** → 小屋只能走 `--wait 30` 兜底，
> 一旦主对话尚未 `subagent-assign` 就超时失败（时序竞态）。
> 现在 whoami 自给自足，竞态被彻底消除。

### 🔒 并发脚本隔离（Bug-39 修复 · 已自动生效）

**小屋无需做任何事**：`sw_bridge.py run` 已修复并行脚本串号问题。

> 【Bug-39 背景】原实现把执行包装器写成固定名 `_sw_run_wrapper.py` 且放在
> **脚本同目录** —— 多小屋并行时互相覆盖，导致
> "执行 build_transmission_6.py 实际跑的是 build_servo_v6.py"（**无任何报错**）。
> 修复后：① 包装器名含 pid+脚本哈希，写在**临时目录**；
> ② 包装器内**自校验**脚本路径与内容哈希，不符即拒绝执行（exit 3/4）；
> ③ 返回值新增 `executed_script` / `executed_script_sha1` 供核对。
> 若看到 `script_identity_verified: false`，说明脚本在运行前被改动，需排查。

### 📋 零件归属清单（Bug-38 修复 · 大屋 + 小屋都用）

`select` 现在额外返回 `part_ownership`（machine-readable JSON）并落盘到交付目录：

```json
{
  "schema": "dsh-engineering/part-ownership@1",
  "rooms": {
    "结构件":   {"type": "structural",   "keywords": ["车架底板","横梁","悬架臂"]},
    "传动机构": {"type": "transmission", "keywords": ["电机座","主动齿轮"]}
  },
  "part_to_room": { "车架底板": "结构件", "电机座": "传动机构" }
}
```

> 【A12 修复】`rooms.*` 也补上了 `type` 字段（与 register-design 的编制同口径，
> 取值见 `mode2_flow.py rooms-template` 的 `allowed_types`）。`part_ownership` 是
> **只读产物**（由 `select` 生成、`verify-ownership` 核对），**不要手写**。模式 2 修改编制需主对话重跑 `review` 再 `register-design`。模式 3 按原方案在 `plan-direct` 时核定归属。

**大屋**：把每个房间的 keywords 写进小屋 prompt（"只允许产出这些零件"）。
**小屋**：保存前自检 —— `python sw_bridge.py check-part <文件> --room <房间名>`；
越界零件会被**拒绝保存**并记入 `part_ownership_violations.json`。
**总装前**：`python "<工程模式根目录>\tools\workflow_gate.py" verify-ownership`
做归属核对与**去重**（递归扫描各小屋子目录，检出同名重复零件）。

> 【Bug-38 背景】实测结构件小屋误产"电机座"（属传动机构）、
> 传动机构小屋误产"转向支撑座"（属支撑结构），产出目录混入别房间零件；
> 若小屋不自纠，总装时会出现重复或缺失零件。

### 🧭 产物归属登记（Bug-16/17 修复 · 小屋必做）

小屋每次 `save` 出零件后，**主动登记产物归属**，取代 mode_gate 的 mtime 猜测：

```
python "<工程模式根目录>\tools\mode_gate.py" room-artifact <房间名> "<文件绝对路径>" [零件名]
```

> 【Bug-16/17 修复背景】原实现只按"工作目录里最近 mtime 的文件"推断产物归属，
> 导致结构件刚产出的 `DSH_车架底板.SLDPRT` 被**同时归到 4 个房间**名下
> （各房间 `disk_artifact=true`、`age_sec=2.5`）。后果：房间完成判定过早、
> recover 误判、无法追溯"哪个房间造了哪个零件"。
> 登记后 room-status 只显示**本房间登记过**的文件，归属确定。

### 💓 心跳（Bug-23 / 2026-10-28 · 已停用；判活只认 room-board）

**小屋不需要心跳，主对话也不需要手写 `platform-sync`**。唯一权威看板：

```powershell
python "<工程模式根目录>\tools\mode_gate.py" room-board --json
```

每房间给 `state` / `detail` / `subagent_id` / `subagent_label` / `platform` /
`report_stage` / `sw_queue_pos` / `safe_to_restart` / `next_action`。

- **只看 tuple（`state` / `safe_to_restart` / `next_action`）**，不要拿 mtime、心跳 age、
  `list_agents.startedAt` 自行推算死活；
- `waiting_sw` = 在等监控器发使用权，**属正常等待**；
- `unbound` = 平台 alive 但没 assign → **补 assign**，**禁止 reset**；
- `dead` 才允许 `recover` / `restart`。

> 【Bug-23 修复背景】旧设计依赖心跳，实测心跳 age 涨到 1222~1777s 而平台侧
> 始终 running、且持续产出零件 —— 心跳完全失真，据此 recover 只会误杀
> 正在干活的屋子。`sw_bridge.py` 仍会在取锁/释放时顺手刷新心跳（兼容），
> 但它**不再是判定死活的前提**。

### 🧹 残留检测（本轮新增 · 开始前 + 结束前各一次）

大屋在**开工前**与**收尾前**各跑一次体检，确保没有上一个对话的子对话残留干扰：

```
python "<工程模式根目录>\tools\mode_gate.py" residue-check          # 只体检
python "<工程模式根目录>\tools\mode_gate.py" residue-check --clean  # 体检并清理
```

- **开始前**：`workflow_gate.py init` 会自动调用。
  若检出上一轮残留（僵尸房间/孤儿 subagent 映射/step 卡在 user_selected），
  **自动清理**后放行；若检出仍有**活着的**子对话，则拒绝 init 并告诉你谁在跑。
- **结束前**：归档 `finished` 之前自动体检。
  仍有活动的子对话 → **拒绝宣告完成**（防止"活没干完就说结束"）。

> 【修复背景】旧版新任务会被上一轮的 `step=user_selected` 拦截（Bug#1），
> 或把上一轮的 `ended_at` 误判为本轮完成（假 finished，Bug#6 同源）。

---

### 4.1 启动时接收的输入格式
【任务目标】
{本小屋的设计目标描述}

【上游输入】
- 用户需求摘要: {从大屋压缩的关键需求}
- 小屋N-1结果: {上一个/多个小屋的压缩结果}

【约束条件】
- 材料: {指定材料或 TBD}
- 接口尺寸: {来自上游的必须遵守的尺寸}
- 载荷工况: {如有}
- 仿真开关: {主任务的 simulation_enabled}
- 其他约束: {如空间限制、重量限制等}

【交付要求】
- 输出文件: {必须生成的文件}
- 验证标准: {必须通过的验证项}
- 输出格式: {JSON摘要 + 文件路径}

### 4.2 小屋必须完成的工作
每个小屋在其独立历史中完成：
1. **设计**：根据输入进行三维建模（调用 DSH_SW）
2. **验证**：
   - 几何门禁检查（geometry_gate.py）
   - 仅开启仿真时做 FEA 和疲劳校核
   - 领域规则检查（refine_rules.py）
   - 三大功能运行区按上述规则自动触发
3. **输出**：
   - 零件文件（.sldprt）
   - 压缩结果摘要（JSON 格式）
   - 若有 FAIL，必须填写 errors 字段

### 4.3 小屋输出格式
{
  "room": "小屋N名称",
  "status": "PASS",
  "design_summary": "设计要点简述（<=200字）",
  "files": {
    "part_path": "C:\...\DSH_xxx.sldprt",
    "drawing_path": "C:\...\DSH_xxx.SLDDRW"
  },
  "verification": {
    "safety_factor": 3.2,
    "interference": false,
    "notes": "验证通过，无干涉"
  },
  "interface_requirements": [
    "下一屋必须保持安装孔中心距 120mm",
    "下一屋必须匹配轴径 d=25mm"
  ],
  "errors": null
}

## 五、小屋配置模板（示例 · 非固定表，实际以编制为准）

> 🔴 **【2026-10-28】** 下面只是**常见示例**，**不是默认编制**。
> 以下设计示例针对模式 2，实际房间表来自已登记的 rooms，
> 可能与下面的 5 个房间完全不同 —— **禁止把本节当成固定房间表来开局**。

### 小屋1：结构件设计（示例）
- **输入**：用户需求 -> 系统分解 -> 载荷推断
- **工作**：设计承力结构零件（支架、梁、板等）
- **验证**：领域规则检查（structural_rules），开启仿真时做 FEA 和疲劳校核
- **输出接口**：安装面位置、孔径、关键尺寸

### 小屋2：传动机构设计
- **输入**：用户需求 + 小屋1的结构接口
- **工作**：设计轴、齿轮、轴承、连杆等传动零件
- **验证**：强度校核 + 运动学间隙检查 + 领域规则检查（transmission_rules）
- **输出接口**：轴径、中心距、齿轮参数

### 小屋3：壳体/机架设计
- **输入**：用户需求 + 小屋1+2 的接口尺寸
- **工作**：设计外壳、机架、安装基板
- **验证**：刚度校核 + 干涉预检查 + 领域规则检查（housing_rules）
- **输出接口**：安装孔位、容纳空间

### 小屋4：总装与验证
- **输入**：用户需求 + 小屋1+2+3 的所有零件
- **工作**：
  1. 在 SolidWorks 中组装所有零件
  2. 全量干涉检查（几何拓扑验证）
  3. 有运动副时检查运动间隙，补充仿真须满足第②节条件
  4. 设计规则检查（GB/T）
  5. 开启仿真且支持整体求解时做装配验证
- **输出**：最终装配体（.sldasm）+ 验证报告

### 小屋5：工程图输出
- **输入**：小屋4 的最终装配体
- **工作**：
  1. 生成总装工程图（三视图 + 剖视 + 明细栏）
  2. 各零件工程图
  3. GB/T 制图规范检查
  4. CADX 几何验证
  5. SW->DWG/PDF 导出
- **输出**：SLDDRW + DWG + PDF

## 六、进度标注规范

大屋必须在每个关键节点用 [进度: X%] 标注（下表房间名是示例，按实际编制替换）：

| 阶段 | 进度 | 标注示例 |
|------|------|---------|
| 系统分解完成 | 10% | [进度: 10%] 系统分解完成，识别到3个设计域 |
| 小屋1启动 | 20% | [进度: 20%] 小屋1（结构件）已启动 |
| 小屋1完成 | 30% | [进度: 30%] 小屋1完成，安全系数 3.2，传递中... |
| 小屋2启动 | 35% | [进度: 35%] 小屋2（传动）已启动 |
| 小屋2完成 | 50% | [进度: 50%] 小屋2完成，轴径 d=25mm 已确认 |
| 小屋3启动 | 55% | [进度: 55%] 小屋3（壳体）已启动 |
| 小屋3完成 | 70% | [进度: 70%] 小屋3完成，安装孔位已确定 |
| 小屋4启动 | 75% | [进度: 75%] 小屋4（总装）已启动 |
| 小屋4完成 | 90% | [进度: 90%] 小屋4完成，无干涉，干涉检查通过 |
| 小屋5启动 | 92% | [进度: 92%] 小屋5（出图）已启动 |
| 全部完成 | 100% | [进度: 100%] 全部完成，汇总交付 |

## 七、并行优化策略（三波式，代码级强制）

主对话用无参 `workflow_gate.py select` 按波次获取房间，遵守各波次的前置条件。
**房间表以已登记的 rooms 为准**（模式 2 用 `register-design`，模式 3 用 `plan-direct`），
**代码默认表不得作为兜底**。

| 波次 | 名称 | 房间 | 启动方式 | 前置条件 |
|------|------|------|---------|---------|
| wave1 | 零件建模 | `select` 返回的已登记房间 | 依赖就绪的房间分批并行，默认每批最多 3 个 | 模式 2 完成人工批准、编制登记及载荷复核，模式 3 完成方案分工登记 |
| wave2 | 总装 | 总装与验证 | 按编制单独创建 | wave1 全部 room-end 且已 confirm-assembly |
| wave3 | 出图期 | 工程图输出 | 按编制单独创建 | 已登记的前置房间全部 room-end |

## 六点五、任务目录分层与收尾清理（2026-11-07，代码级）

用户要求：「一堆奇奇怪怪的文件夹……根本就找不到你需要的文件在哪里。
让主对话最后收尾的时候，直接删去那些奇奇怪怪的文件和失败的建模文档」。

**任务目录契约**（`tools/task_workspace.py` 是唯一权威）：

| 目录 | 放什么 | 收尾 |
|------|--------|------|
| `parts/` | 零件 .sldprt/.sldasm | **保留**（交付物） |
| `drawings/` | 工程图 .slddrw/.dwg/.dxf/.pdf | **保留**（交付物） |
| `reports/` | 防线凭据 / 房间报告 / 清理清单 | **保留**（证据） |
| `intermediate/` | py/json/txt/log/pyc 等中间产物 | **整目录删除** |
| `parts_rejects/` | 建模失败/废弃的零件 | **整目录删除** |
| `scripts/` | 建模脚本 | 归档到 `reports/scripts_archive/` |

- `init` 时自动建骨架并 `tidy` 一次（散落文件归位）；
- 保存失败时 `sw_bridge` / `swapi` 自动把半成品移入 `parts_rejects/`，
  **不会**留在 `parts/` 里冒充交付物；
- 收尾（`_archive_finished`）自动 `cleanup`，并写 `reports/cleanup_manifest.json`；
- 手动：`workflow_gate.py workspace` / `tidy [--dry-run]` / `cleanup [--dry-run]`。

> 手动删除失败件前先查 `mode2_flow.py delete-policy`。仅在明确返回 `may_delete_silently=true` 时可直接删除，其余情况都由主对话用 `ask_user_question` 收取用户明确同意后再删。

## 六点六、零件进度表（2026-11-07）

零件完成度由外部监控器维护（`mode2_flow.py parts-board` 直接转发 board）：

| 状态 | 含义 |
|------|------|
| `not_started` 未开始 | 编制里有、房间还没开工 |
| `queued` 等待 SW | 房间已开工，正在监控器队列里等使用权 |
| `building` 正在建 | 房间正在实际建模（有在途 SW 命令） |
| `validating` 待验收 | 零件已保存，监控器正在核材料/物理/领域凭据 |
| `done` 完成 | 逐件验收通过（凭据哈希、run_id、同房间全部对得上） |
| `rebuilding` 需要重建 | 房间被 `room-fail`/`restart` 过，正在或等着重做 |
| `blocked` 验收受阻 | 凭据缺失/不合规，监控器给出具体缺口 |
| `stale` 已变更 | 验收后模型或凭据被改动，旧结论作废 |
| `failed` 失败 | 建模失败，或命令结束时仍未上报保存 |
| `disconnected` 宿主失联 | 宿主心跳断了，此时不要动 SW |

> 右侧面板「零件」区读的就是这一份（`GET /parts-board`），
> **不要在对话里另报一套状态**。

> 🔴 **并发硬上限 = 3（2026-11-06，代码级）**
> 宿主按 root 统一计数（含已跑完但仍驻留的小屋）。插件在 `tools/pre-execute`
> 里加了闸门：第 4 个 `subagent` / `subagent_fork` 直接返回
> `SUBAGENT_LIMIT_REACHED`，不会真的创建。
> ⇒ 编制有 5 个建模房间时，wave1 必须**分两批**（3 + 2）：第一批全部 `room-end`、
> 名额释放后再开第二批。收到该错误**不要原样重试**，先 `room-board` 看谁还没收工。
> 上限可在设置页「工程模式 → 内存与并发」调整（默认 3，1..12），或
> `DSH_ENG_MAX_SUBAGENTS`；关掉守卫用 `DSH_ENG_MEM_GUARD=0`。

依赖原理：
- wave1 依赖就绪的独立建模房间可并行执行，SW 操作由监控器排队，排队中即 `waiting_sw`
- 零件验收由监控器逐件进行，**不额外占用一个子代理名额**
- wave2 总装需要 wave1 的全部零件文件 → 必须等 wave1 全部 room-end
- wave3 有总装时等 wave2 完成，仅出零件图时等 wave1 完成

报错回退（wave2 失败时）：
1. 大屋分析总装错误，定位出错源房间（房间名以**编制**为准）
2. 调用 `python "<工程模式根目录>\tools\mode_gate.py" room-fail <源房间名>` —— 该房间回到待处理状态
3. 重新调用 select → 返回 wave1（只含失败房间）→ 重做
4. 重做完成后再次 select → 重新进入 wave2

SW 使用权（多屋并行时）：
- SolidWorks 使用权由外部监控器（DSH-SW-Monitor）统一发放，每条命令前先取许可；
- 多个建模房间并行时，某个房间正在用 SW，其他房间的命令会返回 `sw_busy` + **job_id**，
  用 `job_output` 等它自然结束再重试同一条命令（**禁止 sleep 轮询 / 反复重试 / job_kill**）；
- 期间 `room-board` 显示 `waiting_sw` —— **这是正常等待，不是死亡，禁止 reset**；
- 用完释放后按 FIFO 顺序流转；**没有"持锁超时自动接管"**：已领取的使用权不会自动过期，
  只有宿主确认排空后的 `release` 才归还。

## 八、典型执行示例

用户："帮我设计一个减速箱"

大屋按已批准的房间编制执行。

1. 运行 `workflow_gate.py init "帮我设计一个减速箱"`，取 `next_tool.taskId` 立即调用 `engineering_analysis_step` 的 `action=start` 进入 1.1。
2. 问清实际工况并确认基线，2.5 签核后并行派发独立分析题。独立复核通过并获人工批准后执行 `mode2_flow.py register-design`。
3. 一次性提交 `workflow_gate.py provide_context "<已确认工况原文>"`。若为估算载荷，取得真人答复并登记 `confirm-load`，随后直接 `workflow_gate.py select`。
4. 按 `wave1` 分批并行启动就绪房间，各房间先 `room-start`，再 `subagent_fork`，立即 `subagent-assign <房间> <id>`。用 `room-board --json` 核实状态。
5. [进度: 60%] wave1 各房间建模 → 按开关做 FEA 和疲劳校核 → 领域规则 → 压缩摘要 → room-end
   （SW 排队时 `waiting_sw`，正常等待，**禁止判死/reset**）
6. [进度: 75%] wave2：总装与验证（等 wave1 全部 room-end）→ 干涉检查，按开关和求解能力做装配验证
7. [进度: 92%] wave3：工程图输出 → GB/T 检查 → CADX 验证
8. [进度: 100%] 汇总交付：监控器 `verify-task` 通过 → 导出 docx → 文件清单 + 验证报告
