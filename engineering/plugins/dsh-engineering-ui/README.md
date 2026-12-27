# dsh-engineering-ui

DSH「工程模式」配套 UI 插件。

## 功能

### 工程模型插件目录（左栏「工程模型插件」）

左栏导航里新增一个「工程模型插件」入口（与「面板」「自动化任务」「Jet Hub」同一列）。
点开是一张目录：工程模式自带的插件、引擎、技能全部列出来，点任意一条看它
**做什么、在七阶段的哪一步起作用、在界面的哪里能看到、守的是哪道门**。

- 版式对照官方「插件」页：左列条目（图标 + 名称 + 一句话），右侧详情。
- 每条带安装态圆点：**绿=已安装**、**黄=仅在仓库未装**、**灰=未找到**。
  版本号从各包 `package.json` 实读，不硬编码。
- 数据来自宿主只读端点 `GET /dsh-engineering-ui/engineering-plugins`，
  目录内容在 `lib/engineering-catalog.mjs`（**唯一权威**），
  路由在 `lib/run-log/engineering-catalog-route.mjs`。
- 它是**目录不是管理器**：不装、不卸、不改任何 profile。
- 与「工程模式」预设解耦：任何会话都能看这个目录。

> ⚠️ 宿主半是**进程级**的。改完插件代码必须**完全退出并重开 DSH**，
> 否则该端点返回 404，面板会提示「宿主还没加载这个端点」。

### 工程启动与全局停止

主对话按已有资料和交付目标选择工具，无需用户手动选模式。

- **1 · 直接画图型任务**。收到 CAD 二维三视图后，执行 `workflow_gate.py init "<任务>" --mode 1`，按需在 AutoCAD 绘图或在 SolidWorks 建模，支持同时交付两者。
- **2 · AI自主设计机械任务**。需要 AI 设计时，执行 `workflow_gate.py init "<任务>" --mode 2`（可省略 `--mode 2`），按 `next_tool` 进入工程分析 1.1。工况缺项、需求基线与终审仍通过宿主原生提问收取真实答复。
- **3 · 完备方案下的直接建模任务**。主对话按给定方案拆分部件、归属和依赖，执行 `workflow_gate.py init "<任务>" --mode 3`，用 `workflow_gate.py plan-direct "<分工.json>"` 登记分工，再执行 `workflow_gate.py select` 委派子代理并行建模和验证。

模式 1 和 3 跳过专家卡分析。模式 1 由主对话核验交付物并运行 `workflow_gate.py finish-direct`。模式 2、3 按房间依赖分批执行，用无参 `select` 推进和收尾。

在 **工程模式专属插件页 → 可更改的 → 流程安排设计** 中，三种任务的仿真开关依次默认为关、开、开。也可从 **引擎与工具链 → 流程安排设计** 打开同一页面。每个开关单独保存，当前任务不受影响。

`GET /dsh-engineering-ui/settings` 返回顶层字段 `simulation_by_mode`，默认值为 `{"1":false,"2":true,"3":true}`。向同一路径 POST `{"key":"simulation_by_mode","value":{"1":true}}` 只更新模式 1。`init` 将该模式的值保存为任务的 `simulation_enabled`，后续修改从下个新任务生效。

关闭时跳过 FEA、疲劳校核和 Webots，保留材料、几何和领域检查。开启时先做 FEA 和疲劳校核。仅当仍需补充运动或碰撞验证且本次 `simulation_result.webots_eligible=true` 时才允许 Webots 执行。强度或疲劳失败不能用 Webots 结果覆盖。主会话或建模小屋在查询、取消和安全停止时仍须通过任务归属检查。

会话输入栏的权限按钮旁是「全局停止」。它作用于当前 DSH 宿主内的所有主会话和子代理树。

- **立即停止**会取消当前运行、清空待执行消息，并让 DSH 回收子代理及其后代。再次在原会话里委派任务前，需要重新打开该会话，让 DSH 重新建立代理实例。
- **安全停止**会向正在运行的会话投递收尾指令。会话在可处理下一条消息时读取指令。外部后端如果没有会话输入能力，可用「立即停止」终止其执行。

### 1. 子代理三栏工作区
- **主对话 3/4**：有子代理时自动把主对话压到 3/4 宽。
- **中间竖排频道列表**：每个子代理一个频道按钮，绿点=运行中，点击切换右侧屏幕。
- **右侧 1/4 工作区**：所选子代理的实时输出、工具调用/结果、运行状态。
- **无子代理时全部隐藏**，回到全宽正常聊天。

### 2. 非工程模式警告横幅 —— 【问题2 修复：已移除】
该横幅原本只为「SW单行模式」权限预设配套。随 SW单行模式 一并删除后，
本插件不再注册 `conversation.input.dock` 横幅插槽，也不再注入预设图标。
权限只保留 DSH 标准三档（read-only / workspace-write / danger-full-access）。

### 3. 阻塞式代问（子代理提问桥接）
DSH 平台禁止子代理直接向用户提问（`userQuestions.ask()` 校验 `agents.roots()`，
子代理必抛 `DELEGATED_CALLER`）。本插件把子代理的提问路由到**主对话**的
`userQuestions` 上真正挂起，用户在主对话框作答后，答案以 **tool_result**
形式回到提问方 —— 而不是用 `followup` 当"新消息"投递（那会造成自问自答/消息错乱）。

### 4. turn-stopping 收尾守卫
仅对 `engineering` 预设生效：任务未进入**代码级终态**时阻止对话提前结束，
并提示模型继续推进。

放行的唯一途径（任一即可）：
1. `workflow_state.json` 的 `step == 'finished'`；
2. `mode_state.json` 中无 active 房间（全房间 room-end/room-fail）；
3. `TASK_FINISHED.json` 标记 `finished`；
4. 正文【单独一行】写出 `[TASK_DONE]`；
5. 用户明确要求停止。

### 5. ~~重复输出自动阻断（Bug-47）~~ —— 【已移除】

该功能原本挂在 `agent/assistant-stream` 上，按"同一段文字在时间窗内出现
次数"判定病态循环，达阈值即 `agent.cancel()` 打断本轮。

**移除原因（用户决定）**：该判定在实际作业中误伤正常行为 ——
进度播报（`[进度: 60%]`）、状态复述、工具重试提示在正常工作节奏下本就会
重复出现，却被当成病态循环直接终止对话，表现为"模型自己就断了"。

若将来确需防死循环，应基于**回合数 / 无进展**这类结构性信号，
而不是"文字重复次数"。该监听器的注册已一并删除。

### 6. 设置页「工程模式」分区（三层结构 + 显示页开关）
在 DSH 设置页注册一个 `settings.section`（id=`engineering`，order=25，标签「工程模式」），
位于「Agent 预设」之后。内容分**三层**：

| 层 | 标题 | 内容 |
|----|------|------|
| 1 | **概览** | 分区用途 + 当前生效状态 |
| 2 | **工作流与门禁** | 流程约束说明（默认折叠） |
| 3 | **界面与显示** | ★ **「使用工程模式自带的子代理显示页」开关** |

#### 开关语义（用户需求原文：「是否使用工程模式自带的子代理显示页」）

- **开（默认）**
  1. 右侧子代理面板由本插件接管（三栏布局）；
  2. **官方右侧的子代理入口也指向本插件** —— 用同 kind + `priority:'extension'`
     接管官方 `subagentchat` tab 类型（官方档位规则
     `extension(3) > builtin(2) > fallback(1)`，属官方一等机制，非 hack）；
  3. `canOpen` 限定工程模式：非工程模式自动回退官方界面。
- **关** → 隐藏本插件面板，右侧**完全交回 DSH 官方**。

#### 持久化

`localStorage`，键 `dsh-engineering-ui/settings/v1`。
这是官方认可的做法（`packages/client/store` 的 `persist` 与 `shortcuts` 都这么做），
且**不需要改动 Host 半**，别人 clone 仓库后行为完全一致。

#### 两个已修的坑（不要改回去）

1. **必须把设置纳入 effect 依赖**：控制 `body` 类的 `useEffect` 若只依赖
   `[active, paneOpen, embedded]`，关闭开关后组件 `return null` 但依赖未变
   → **清理函数不执行** → `dsh-eng-dock` / `eng-pane-open` / `dsh-eng-mode`
   残留 → CSS 继续强改 `grid-template-columns` → **右侧留空白蓝带，
   连左侧项目栏的列宽也被改**。修复：加 `engAllowed` 依赖 + 无条件清理。
2. **让位判据只认官方 `isExpanded()`**：不要把 `openTabs` 或 `active()` 当
   "官方占用右列"的判据 —— 官方该快照**跨全部会话 + localStorage 持久化**，
   只要历史上开过任何 tab 就永远非空 → **永久让位** → 面板"该出没出"。

### 7. 模型自动接替（0.2.2 起改走 `agent.model.select`）

工程模式会话里按 `model_chain.json` 的顺序兜底：当前模型额度耗尽 / 限流 /
反复失败，就换下一个候选。**两条通道按宿主能力自动选**：

| 宿主 | 机制 | 生效时机 |
|---|---|---|
| 0.2.2+（有 `agent.model.select`） | `agent/request-error` → 隔离该 provider + `select(下一个候选)` | **下一次尝试**（下一步 / 下一轮 / 新建子代理） |
| 0.2.1 及以前 | `agent/request` 改 `{provider, model}` + 返回 `{kind:'retry'}` | 同一步内立刻换 |

为什么要分两条：0.2.2 在提示词组装前就钉死本步路由，`agent/request` 再改
`provider/model/reasoningEffort` 会直接抛
`agent/request proposed "p/m" after step preparation fixed "p/m"; use agent.model.select() before step preparation`
—— 也就是说"同一步内换模型重试"被官方封死了，硬来只会让本该接替的一轮
提前 `turn/end error`。所以 0.2.2 下：

- 本步仍以该错误结束（无法避免），**但路由已经换好**；
- **插件会自己补一条「继续」把这一轮接上**（见下「自动续跑」），不需要手动重发；
- 被判定失效的 provider 会被隔离 10 分钟，同批 fork 出来的子代理会跳过它；
- 用户手动改选模型 → 立即交还控制权并解除隔离（`agent/pre-step` 里判定）。

#### 自动续跑（autoResume）

0.2.2 的 turn 一旦因模型错误结束，只能靠 `agent.followup()` 唤醒驱动器再开一轮
（`inject()` 不唤醒，宿主没有"静默续跑"接口）。所以失败后插件会延迟约 1.2 秒
（等 `turn/end` 落盘、驱动器回 idle）自己发一条来源为 `plugin:dsh-engineering-ui`
的消息：

> （模型自动接替：上一个模型返回 QUOTA_EXCEEDED，已切到 xxx/yyy。请从上次中断处继续；已经完成的步骤、已经成功的工具调用不要重做。）

在 `tools/model_chain.json` 里可以调：

| 键 | 默认 | 说明 |
|---|---|---|
| `autoResume` | `true` | 关掉就退回"失败后等手动重发" |
| `autoResumeMax` | `3` | 同一轮用户输入内最多自动续几次（防整条链都挂时无限重试） |
| `autoResumeDelayMs` | `1200` | 延迟多久再续（太短会在驱动器还 running 时投递，不唤醒） |

用户手动发新消息时续跑计数立刻清零，未触发的续跑定时器也会撤销；
设置页保存模型链是**合并写入**，手写的这三个键不会被覆盖。

## HTTP 接口（13 条，与 Harness Web 同源）

只读（GET）：
- `/dsh-engineering-ui/agents?rootSessionId=...` — 子代理树
- `/dsh-engineering-ui/log?sessionId=...&since=...&limit=...` — 单个子代理的实时日志
- `/dsh-engineering-ui/verify-subagent?...` — 【Bug-32】子代理启动校验
- `/dsh-engineering-ui/notify-room` — 【Bug-21】房间通知（不打断建模）
- `/dsh-engineering-ui/pending-child` — 查询待答提问
- `/dsh-engineering-ui/result-child` — 取回已答结果

提问桥接：
- `/dsh-engineering-ui/ask` / `/answer` — 主对话阻塞式提问与作答
- `/dsh-engineering-ui/ask-child` — 子代理提问（挂起到主对话）

防线凭据（HMAC 签名信任根）：
- `/dsh-engineering-ui/defense/sign` — 宿主签发凭据
- `/dsh-engineering-ui/defense/verify` — 验签
- `/dsh-engineering-ui/defense/info` — 签名宿主信息
- `/dsh-engineering-ui/defense/judge` — 总判定

## 安装

本插件随工程模式预设一起分发。安装脚本（`install-0.2.0.ps1` 或
`engineering/install-plugin.ps1`）会把它复制进 profile 的 `node_modules`
并登记到 `package.json`（`dependencies` + `dsh.profile.bundles`）。

> ⚠️ 插件 host 半与宿主层配置都是**进程级** → 改完**必须重启 DSH**；
> client 半改动**刷新页面**即可。

## 边界

不注册任何模型工具，不改变子代理调度、模型、权限或上下文。

主机侧**唯一**的写行为：
- 【Bug-21】房间通知文件 `reports/<房间>.notify.json`；
- 防线凭据的**签名**（`defense/sign`，私钥仅存于宿主内存，不落盘）。

> 2.5 签核后，独立分析题按依赖并行派发。终审批准后主对话执行 `mode2_flow.py register-design`，再用 `workflow_gate.py provide_context` 一次提交已确认工况。必要时复核估算载荷，随后执行无参 `workflow_gate.py select` 分批并行建模。
> 强制点移到 `workflow_gate.py select` 的参数校验。
