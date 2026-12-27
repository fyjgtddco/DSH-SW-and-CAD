// Repair incomplete conversation preferences before the host restores its draft.
(function repairMissingConversationDrafts() {
  try {
    var repairs = [];
    Object.keys(localStorage).forEach(function (key) {
      if (key.indexOf('dsh.conversation.') !== 0) return;
      var raw = localStorage.getItem(key);
      var state;
      try { state = JSON.parse(raw); } catch (e) { return; }
      if (!state || typeof state !== 'object' || Array.isArray(state) ||
          Object.prototype.hasOwnProperty.call(state, 'draft')) return;
      repairs.push({ key: key, raw: raw, state: state });
    });
    if (!repairs.length) return;
    var backupKey = 'dsh-engineering-ui/recovery-before-draft-fix/20261004';
    if (localStorage.getItem(backupKey) === null) {
      localStorage.setItem(backupKey, JSON.stringify(repairs.map(function (entry) {
        return { key: entry.key, raw: entry.raw };
      })));
    }
    repairs.forEach(function (entry) {
      entry.state.draft = '';
      if (!Object.prototype.hasOwnProperty.call(entry.state, 'viewRequest')) entry.state.viewRequest = null;
      localStorage.setItem(entry.key, JSON.stringify(entry.state));
    });
  } catch (e) { console.warn('[dsh-engineering-ui] conversation draft recovery', e); }
})();

// FINAL_UI_FIX_1789137672695
// dsh-engineering-ui — Client 半
// ==========================================================================
// 工程模式三面板控制台
//   [主对话 60%]  DSH 原生 center 列
//   [目录 11.4%]  子代理列表
//   [详情 28.6%]  子代理对话流（气泡 / 思考引用框 / 工具卡 / 交互提问）
// ==========================================================================
// 【客户端模块 id · 2026-12-19】
// DSH 的 client-modules 用【npm 包名】作为客户端模块 id（WebBootEntry.id == package name）。
// 本文件作为 npm 包 dsh-sw-and-cad 的客户端入口（根 package.json exports["./client"]），
// 加载 URL 形如 /plugins/dsh-sw-and-cad/client.js（或 ??dsh-sw-and-cad/client.js 组合脚本），
// 所以注册 id 必须是 'dsh-sw-and-cad'；写成 'dsh-engineering-ui' 会报：
//   client-modules: could not load "dsh-sw-and-cad": ... loaded without registering "dsh-sw-and-cad"
// ==========================================================================
window.__ModuleLoader__.load({
  id: 'dsh-sw-and-cad',
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require('react');
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useRef = React.useRef;
    var _reactCreateElement = React.createElement;

    // ── 工程模式设置页的中英文文案 ───────────────────────────────────────
    // 使用宿主 locale 服务。宿主不可用时回退中文，保证旧版 DSH 仍能渲染。
    var ENG_LOCALE_NS = 'dsh-engineering-ui';
    var ENG_ZH = {
      nav: '工程模式',
      catalogNav: '工程模式专属插件页',
      title: '工程模式',
      subtitle: 'SolidWorks / CAD 机械设计工作流的专用设置',
      connectionGroup: '连接区',
      connectionHint: '连接外部设计工具，状态会自动刷新。',
      visualGroup: '美化工程模式',
      useOwnSubagent: '使用工程模式自带的子代理显示页',
      useOwnOn: '右侧由工程模式接管（三栏布局），官方入口也指向本面板。',
      useOwnOff: '已关闭：右侧交回 DSH 官方显示。',
      showConversation: '显示工程模式会话视图',
      showConversationOn: '在对话页头显示「工程模式」页签，可打开日常使用和开发者使用栏目。',
      showConversationOff: '已关闭：「工程模式」页签不出现（仅影响工程模式会话）。',
      sw: 'SOLIDWORKS连接',
      cad: 'AutoCAD 连接',
      abaqus: 'Abaqus连接',
      webots: 'Webots连接',
      connect: '连接',
      launch: '启动',
      probing: '探测中…',
      launching: '启动中…',
      connected: '已连接',
      disconnected: '未连接',
      unchecked: '未检测',
      placeholder: '{0} 连接（预留，暂未接入）',
      close: '关闭',
      startupLog: '启动日志',
      sendDiagnostic: '发给模型诊断',
      sending: '发送中',
      sent: '已发送 ✓',
      sendFailed: '发送失败：{0}',
      probeFailed: '探测失败：{0}',
      cannotRead: '无法读取连接状态（宿主端点不可用）',
      starting: '正在启动 {0}（首次启动可能要几十秒）…',
      startSuccess: '启动成功',
      startFailed: '启动失败：{0}',
      processReady: '（进程已就绪）',
      targetNotRunning: '{0} 未运行 —— 点「启动」自动拉起',
      processCom: '进程在运行，但 COM 未连上',
      noComAbaqus: 'Abaqus 进程在运行（无 COM 接口，集成走 abaqus python 脚本）',
      webotsAvailable: '安装/进程可用；仿真未确认（需真实控制器握手与机器人身份）',
      webotsRunning: 'Webots 进程在运行（无 COM 接口，外部控制走 webots-controller）',
      webotsMissing: '未检测到 Webots 进程或安装（检测于 {0}）',
      webotsOnLabel: '安装/进程可用',
      stale: '（状态可能已过期）',
      notConnectedAt: '未连接（检测于 {0}）',
      notCheckedHint: '尚未检测过 —— 点「连接」探测，或点「启动」直接拉起',
      placeholderHint: '预留项：连接能力尚未接入（后续版本开放）。',
      launchReserved: '{0} 启动为预留项，暂未接入',
      manualLaunch: '{0} 启动为预留项，暂未接入；当前请手动启动该软件，或在命令行下调用。',
      launchRequestDone: '启动请求完成；仿真未确认',
      launchReady: '启动成功{0}',
      diagnosticTitle: '把这段日志作为消息发给当前会话，让 DSH 模型判断根因',
      startupError: '启动失败：{0}',
      unknownError: '未知错误',
      modeTitle: '工程模式',
      languageGroup: '界面与语言',
      languageLabel: '工程模式语言',
      languageHint: '选择中文、English，或跟随 DSH 的界面语言。',
      languageFollowHost: '跟随 DSH',
      languageChinese: '中文',
      languageEnglish: 'English',
    };
    var ENG_EN = {
      nav: 'Engineering Mode',
      catalogNav: 'Engineering Mode Plugins',
      title: 'Engineering Mode',
      subtitle: 'SolidWorks / CAD mechanical design workflow settings',
      connectionGroup: 'Connections',
      connectionHint: 'Connect external design tools. Status refreshes automatically.',
      visualGroup: 'Interface & display',
      useOwnSubagent: 'Use the Engineering Mode sub-agent view',
      useOwnOn: 'Engineering Mode controls the right panel with a three-column layout.',
      useOwnOff: 'Disabled. The right panel is returned to the DSH built-in view.',
      showConversation: 'Show the Engineering Mode conversation view',
      showConversationOn: 'Show the Engineering Mode tab in conversations with daily and developer views.',
      showConversationOff: 'Disabled. The Engineering Mode tab is hidden for Engineering Mode sessions.',
      sw: 'SOLIDWORKS connection',
      cad: 'AutoCAD connection',
      abaqus: 'Abaqus connection',
      webots: 'Webots connection',
      connect: 'Connect',
      launch: 'Start',
      probing: 'Checking…',
      launching: 'Starting…',
      connected: 'Connected',
      disconnected: 'Disconnected',
      unchecked: 'Not checked',
      placeholder: '{0} connection (reserved, not integrated)',
      close: 'Close',
      startupLog: 'Startup log',
      sendDiagnostic: 'Send diagnostic to model',
      sending: 'Sending',
      sent: 'Sent ✓',
      sendFailed: 'Send failed: {0}',
      probeFailed: 'Check failed: {0}',
      cannotRead: 'Unable to read connection status (host endpoint unavailable)',
      starting: 'Starting {0} (the first launch may take a few seconds)…',
      startSuccess: 'Started successfully',
      startFailed: 'Start failed: {0}',
      processReady: ' (process ready)',
      targetNotRunning: '{0} is not running — press Start to launch it',
      processCom: 'Process is running, but COM is not connected',
      noComAbaqus: 'Abaqus is running (no COM interface, integration uses the abaqus python script)',
      webotsAvailable: 'Installation/process available. Simulation is not confirmed (controller handshake and robot identity are still required).',
      webotsRunning: 'Webots is running (no COM interface, external control uses webots-controller)',
      webotsMissing: 'Webots process or installation not found (checked at {0})',
      webotsOnLabel: 'Install/process available',
      stale: ' (status may be stale)',
      notConnectedAt: 'Disconnected (checked at {0})',
      notCheckedHint: 'Not checked yet — press Connect to probe, or Start to launch',
      placeholderHint: 'Reserved item. Connection is not integrated yet.',
      launchReserved: '{0} start is reserved and not integrated yet',
      manualLaunch: '{0} start is reserved and not integrated yet. Start it manually or use the command line.',
      launchRequestDone: 'Start request completed. Simulation is not confirmed.',
      launchReady: 'Started successfully{0}',
      diagnosticTitle: 'Send this log to the current conversation so the DSH model can diagnose it',
      startupError: 'Start failed: {0}',
      unknownError: 'Unknown error',
      modeTitle: 'Engineering Mode',
      languageGroup: 'Interface & language',
      languageLabel: 'Engineering Mode language',
      languageHint: 'Choose Chinese, English, or follow the DSH interface language.',
      languageFollowHost: 'Follow DSH',
      languageChinese: 'Chinese',
      languageEnglish: 'English',
    };
    // 其余工程面板沿用旧组件，统一在 React 节点边界翻译常见 UI 文案。
    // 未收录的动态内容保持原文，避免改动用户输入、模型输出和文件内容。
    var ENG_RAW_EN = {
      'lib/index.js（宿主） · lib/client.js（浏览器）': 'lib/index.js (host) · lib/client.js (browser)',
      '见 tools/solidworks-modeling.md': 'See tools/solidworks-modeling.md',
      'physics-in-loop 技能 · load_cases/*.json': 'physics-in-loop skill · load_cases/*.json',
      'python "<根>\\tools\\sw_bridge.py" run <脚本>': 'python "<root>\\tools\\sw_bridge.py" run <script>',
      'python "<根>\\tools\\part_registry.py" …': 'python "<root>\\tools\\part_registry.py" …',
      'python "<根>\\tools\\defense_gate.py" check-room <房间>': 'python "<root>\\tools\\defense_gate.py" check-room <room>',
      'python "<根>\\tools\\ac_validate.py" …': 'python "<root>\\tools\\ac_validate.py" …',
      'python "<根>\\tools\\sw_monitor\\monitor.py"': 'python "<root>\\tools\\sw_monitor\\monitor.py"',
      'python "<根>\\tools\\mode_gate.py" room-start <房间>': 'python "<root>\\tools\\mode_gate.py" room-start <room>',
      'workflow_gate.py init "<任务>" --mode 1|2|3 · 模式 2 继续调用 engineering_analysis_step(taskId="当前任务 ID", action="start")': 'workflow_gate.py init "<task>" --mode 1|2|3 · For mode 2, continue with engineering_analysis_step(taskId="current task ID", action="start")',
      // 工程目录（宿主下发的名称和说明）
      '工程设计分析': 'Engineering design analysis',
      '确认设计前提后，总控按项目需要编排求解和复核。': 'Once design inputs are confirmed, the coordinator schedules analysis and reviews for this project.',
      '总控核对功能、工况、约束和验收，主对话收取真人答复。': 'The coordinator checks functions, operating conditions, constraints and acceptance criteria. The main conversation collects your answers.',
      'Design 选卡后查漏，Math 计算，Coding 按已归档尺寸编写 SW 初版，Systems 在 4.1 独立终审。': 'Design checks the selected cards for gaps. Math calculates values. Coding drafts the SolidWorks model from recorded dimensions. Systems independently reviews it at step 4.1.',
      '人工批准的当前版本才可登记建模规格。': 'Only the current version approved by a person can be used to register modeling specifications.',
      '工程模式 → 工程流程及运行日志。': 'Engineering Mode → Workflow and run log.',
      '开工确认、独立复核和人工签核': 'Kickoff confirmation, independent review and manual sign-off', '金鱼记忆': 'Goldfish memory',
      '同一子代理每换一步，就从当前任务包开始。上一步的对话不会带入。': 'Each step starts with its own task package. The same sub-agent can continue without carrying over the previous conversation.',
      '从 2.1 选卡到最后一道 3.x 工程题，每项任务单独建立模型上下文。': 'From card selection at 2.1 through the last 3.x engineering task, each task gets a separate model context.',
      '同一步可以继续追问、补充输入或重试。切换步骤后，模型看不到旧对话、摘要和工具记录。': 'Follow-up questions, extra input and retries are available within a step. After a step change, the model no longer sees previous messages, summaries or tool records.',
      '工程设计分析负责下发任务和必要依赖、接收结果及总结。原会话记录仍可查看。': 'Engineering design analysis sends the task and its dependencies, receives results and summarizes them. The original conversation stays accessible.',
      '同时提供步骤记忆服务 engineeringStepMemory（步骤状态持久化、准入与工具守卫），供七阶段专家卡与本插件共用。': 'The shared engineeringStepMemory service persists step state and checks access and tool use for this plugin and the seven-stage expert cards.',
      '工程模式专属插件页 → 专属插件 → 金鱼记忆': 'Engineering Mode Plugins → Dedicated plugins → Goldfish memory',
      '仅限分析子代理。主对话、需求确认、最终复核和建模不启用金鱼记忆。': 'Only analysis sub-agents use it. The main conversation, requirements confirmation, final review and modeling are excluded.',
      '工程工作台 UI': 'Engineering workbench UI',
      '把上面这些全部接成看得见的界面：三栏工作区、运行日志、零件进度、设置页。': 'Provides the three-column workspace, run log, part progress and settings.',
      '子代理三栏工作区（主对话 / 频道列表 / 实时工作区），右侧接管官方子代理页。': 'The sub-agent workspace shows the main conversation, channel list and live workspace. It manages the right panel.',
      '会话页签「工程模式」：工程流程、日常使用、开发者使用（运行日志 + 诊断日志）。': 'The Engineering Mode conversation tab contains Workflow, Daily use and Developer, including run and diagnostic logs.',
      '零件进度看板、运行日志、连接区、工程环境检查、模型自动接管 —— 都在设置页与面板里。': 'Panels and settings show part progress, logs, connections, environment checks and model fallback.',
      '同时是宿主半：所有 /dsh-engineering-ui/* 端点（门禁、连接、防线签名、日志）都由它注册。': 'It also registers all /dsh-engineering-ui/* host endpoints for checks, connections, report signatures and logs.',
      '左栏面板入口；会话页签「工程模式」；设置 → 工程模式；右列子代理工作区。': 'The sidebar, the Engineering Mode tab, Settings → Engineering Mode and the sub-agent workspace on the right.',
      '—（它是通道，不是门）': '— Display and communication only', 'SolidWorks 桥接': 'SolidWorks bridge',
      'Python win32com 驱动 SolidWorks 2018~2025，单位统一 mm。': 'Drives SolidWorks 2018–2025 with Python win32com. Dimensions use millimeters.',
      '建模脚本只能通过它落到 SW：run / save / show / status / doctor。': 'Modeling scripts use the bridge for run, save, show, status and doctor commands.',
      '连接只用 Dispatch（SW 不注册 ROT），失败按「常见SW启动失败问题.md」逐条排查。': 'Connections use Dispatch because SolidWorks does not register in the ROT. For errors, see 常见SW启动失败问题.md.',
      'SW 是进程级单实例：并发驱动会串写，所以谁在用由外部监控器发许可、FIFO 排队。': 'The external monitor grants access in FIFO order so simultaneous operations cannot write to the same SolidWorks instance.',
      '终端（python sw_bridge.py …）；设置页「连接区」的 SOLIDWORKS 连接状态。': 'Run python sw_bridge.py in a terminal or check SOLIDWORKS under Connections in Settings.',
      'sw_guard（房间锁 / 单实例复用 / 命令许可）': 'sw_guard checks room locks, instance reuse and command permissions',
      '建模 API 层（swapi）': 'Modeling API (swapi)',
      '建模脚本真正调用的一层：草图、拉伸、切除、圆角、阵列、装配配合。': 'Scripts use this layer for sketches, extrusions, cuts, fillets, patterns and assembly mates.',
      '把 SW COM 的细碎调用封成「一步一件事」，脚本出错能定位到具体特征。': 'It groups SolidWorks COM calls by operation so each error can be traced to a feature.',
      '统一的单位与容差在这里，脚本里不再出现英寸/毫米换算。': 'Centralized units and tolerances keep inch-to-millimeter conversions out of scripts.',
      '终端；建模脚本内部。': 'In the terminal and inside modeling scripts.', '零件台账': 'Part registry',
      '「这个零件是不是已经建过了」的唯一判据，带任务归属与 SHA-256 指纹。': 'Records which parts exist, their tasks and SHA-256 fingerprints.',
      '建模前查重：台账有记录 + 文件真在磁盘 + 尺寸/材料一致 → 判 reuse，禁止再建同名件。': 'Before modeling, reuse a registered part when the file exists and its dimensions and material match. Do not rebuild a matching part with the same name.',
      '建模后自动登记：每个 .sldprt 取 sha256，材料与包围盒从旁挂文件读。': 'After modeling, register the SHA-256 of each .sldprt and read the material and bounding box from its sidecar file.',
      '缺可比字段一律判 unknown，绝不折叠成「已建好」；审计时重算指纹，不一致即 tampered。': 'Missing comparison data gives unknown. Audits recalculate fingerprints and flag mismatches as tampered.',
      '零件进度看板（左栏红线下方 / 开发者使用页）。': 'Part progress in the sidebar and Developer view.',
      '查重闸（同名同规格不得重建）': 'Prevents duplicate parts with the same name and specifications', '三大防线': 'Engineering checks',
      '材料 / 物理 / 领域三道代码级硬门禁，凭据必须宿主签名（HMAC 仅内存）。': 'The host signs evidence for material, physical and domain checks. The HMAC key stays in memory.',
      '① 材料：.sldprt 必须带 <零件>.material.json，禁缺失、禁密度 1000（水）、禁跨标准替代。': 'Material checks require a <part>.material.json file for each .sldprt. Missing data, water density (1000) and substitutions across standards are rejected.',
      '② 物理：每个房间必须出 reports/<房间>.physics.json，FAIL 或寿命不足直接拒 room-end。': 'Each room needs reports/<room>.physics.json. A FAIL or insufficient service life blocks room-end.',
      '③ 领域：每个房间必须出 reports/<房间>.domain.json，有 CRITICAL 拒绝 room-end。': 'Each room needs reports/<room>.domain.json. A CRITICAL finding blocks room-end.',
      '改报告文件必验签失败并进 .defense/quarantine —— 这就是「不许自己写合格证」。': 'Edited reports fail signature verification and go to .defense/quarantine.',
      '设置页「工程环境检查」；房间结束时的阻断信息；reports/ 下的凭据文件。': 'Environment check, room completion messages and evidence in reports/.',
      '材料 / 物理 / 领域（fail-closed：宿主不可用即不通过）': 'Material, physical and domain checks require an available host',
      '物理仿真（FEA / 疲劳）': 'Physical simulation (FEA / fatigue)',
      '纯 Python + numpy 的有限元（2D CST / 3D CTE）与 Basquin+Miner 疲劳校核。': 'Python and NumPy finite elements (2D CST and 3D CTE) with Basquin and Miner fatigue checks.',
      '从载荷工况 JSON 出发：网格 → 求解 → 应力/位移 → 安全系数 → 迭代。': 'Start with load case JSON, then mesh, solve, check stress and displacement, evaluate safety factors and iterate.',
      '材料取 GB 库（E-ν-σy-σb-ρ），疲劳按 Marin 修正 + Miner 累积损伤，默认 30 年寿命。': 'Uses GB material data (E, ν, σy, σb and ρ), Marin corrections and Miner cumulative damage. The default service life is 30 years.',
      '可选接 Gmsh / CalculiX / Code_Aster / SW Simulation，没有也能跑纯 Python 那条路。': 'Optional solvers include Gmsh, CalculiX, Code_Aster and SW Simulation. The Python solver can run independently.',
      'reports/<房间>.physics.json；运行日志的物理校核记录。': 'See reports/<room>.physics.json and the physical checks in the run log.',
      '物理防线（安全系数 / 位移 / 寿命）': 'Safety factor, displacement and service life',
      'CAD 出图与几何校验（CADX）': 'CAD drawings and checks (CADX)',
      'AutoCAD 侧出图（DWG/DXF/PDF）+ CADX 七项几何检查。': 'AutoCAD drawing export (DWG, DXF and PDF) and seven CADX geometry checks.',
      '三视图 + 等轴测 → .SLDDRW / .DWG / .DXF / .PDF，按 GB/T 排版规范。': 'Exports three standard views and an isometric view as SLDDRW, DWG, DXF or PDF with GB/T layouts.',
      'CADX 七项：图层、图幅、线型、重叠、尺寸链、标注完整性、视图一致性。': 'CADX checks layers, sheet size, line types, overlap, dimension chains, annotation completeness and view consistency.',
      '几何对不上就不算交付 —— 这是「出图」与「真出图」的分界线。': 'Delivery requires matching geometry.',
      '交付目录 output/；运行日志的图纸校验记录。': 'The output/ directory and the drawing checks in the run log.',
      'CADX 七项几何检查': 'Seven CADX geometry checks', 'SW 外部监控器': 'External SolidWorks monitor',
      '进程外的独立服务：谁拿到 SolidWorks、排第几、建到哪一步，都由它裁决。': 'An independent service tracks who has SolidWorks access, queue position and modeling progress.',
      'SW 是单实例，多小屋同时建模会串写。监控器发许可、FIFO 排队，等待的房间是 waiting_sw。': 'SolidWorks has a single instance. The monitor grants access in FIFO order and marks queued rooms as waiting_sw.',
      '逐零件看板：part-saved 对同一路径做 FILE_ALREADY_ASSIGNED 互斥认领。': 'The part-saved event prevents two parts claiming the same file path with FILE_ALREADY_ASSIGNED.',
      '诊断日志（monitor_diagnostics）记录接管被拒、COM 失败、验收阻断，面板直接读它。': 'The panel reads monitor_diagnostics for denied requests, COM errors and blocked acceptance checks.',
      '设置页「连接区」下方状态；开发者使用页的「诊断日志」；零件进度看板。': 'Status below Connections, Developer diagnostics and part progress.',
      'SW 使用权（房间锁 + 命令许可）': 'Room locks and command permissions for SolidWorks', '工作流门禁': 'Workflow checks',
      '主会话在这里登记和恢复任务。只有「AI自主设计机械任务」进入工程分析。': 'The main session registers and resumes tasks here. Only autonomous mechanical design runs engineering analysis.',
      '模式 1 用 init "<任务>" --mode 1 登记，主会话按图建模，核对交付物后用 finish-direct 收尾。': 'Mode 1 uses init "<task>" --mode 1. The main session models from the drawings, checks deliverables and runs finish-direct.',
      '模式 3 用 init "<任务>" --mode 3 登记。主会话用 plan-direct 登记已有方案的分工，再用 select 查看可启动的房间。': 'Mode 3 uses init "<task>" --mode 3. The main session registers assignments from the supplied design with plan-direct and uses select to list available rooms.',
      '模式 2 用 init 登记任务后，主会话调用 engineering_analysis_step 的 start，直接进入 1.1 确认工程需求。': 'In mode 2, the main session registers the task with init, then calls engineering_analysis_step with start to confirm requirements at 1.1.',
      '独立任务可以交给子代理并行处理。有依赖的任务等上游结果确认后再启动。': 'Independent tasks can run on parallel sub-agents. Dependent tasks wait for confirmed upstream results.',
      '编排命令只许根会话调用；子代理调用一律拒绝（ROOT_SESSION_REQUIRED）。': 'Only the root session can call orchestration commands. Sub-agents receive ROOT_SESSION_REQUIRED.',
      '会话页签「工程模式」→ 工程流程（当前阶段高亮）。': 'Engineering Mode → Workflow, with the active stage highlighted.',
      '模式 2 核对已批准的方案，模式 2 和 3 均须先登记房间分工': 'Mode 2 checks the approved design. Modes 2 and 3 both require room assignments before modeling.',
      '房间门禁（多屋协作）': 'Room checks (multi-room work)',
      '模式 2 和 3 由主会话按方案分工，子代理分别建模和验收。': 'In modes 2 and 3, the main session assigns rooms. Subagents model and validate their parts.',
      'room-start / room-end / room-fail 记录房间生命周期；外购件房间走 purchased 类型豁免建模。': 'room-start, room-end and room-fail track each room. Purchased parts use the purchased type and skip modeling.',
      'C 模式（步步确认）是代码强制的：每个零件单独提问、单独答复、单独发授权令牌。': 'Mode C requires a separate question, answer and authorization token for each part.',
      '看板九态：只有 done/failed/dead 允许重启；waiting_sw（排队等 SW）严禁判死。': 'Of the nine states, only done, failed and dead allow restart. A room in waiting_sw is queued for SolidWorks and must remain active.',
      '左栏子代理列表；零件进度看板；运行日志的房间记录。': 'Sub-agent list, part progress and room entries in the run log.',
      '房间验收（缺报告不许 room-end）': 'Room acceptance blocks room-end if a report is missing',
      '技能目录 <DSH_HOME>/skills/sw-design/SKILL.md': 'Skill file <DSH_HOME>/skills/sw-design/SKILL.md',
      'sw-design（SolidWorks 设计）': 'sw-design (SolidWorks design)',
      '三维建模、装配、出图、GB/T 规范、CADX 校验的总技能。': 'Covers 3D modeling, assembly, drawings, GB/T standards and CADX checks.',
      '进入建模阶段先加载它：它给出这一步的建模顺序、检查项与出图要求。': 'Load at the start of modeling for the order of operations, checks and drawing requirements.',
      '技能目录 <DSH_HOME>/skills/cad-workflow/SKILL.md': 'Skill file <DSH_HOME>/skills/cad-workflow/SKILL.md',
      'cad-workflow（CAD 工作流）': 'cad-workflow (CAD workflow)',
      'AutoCAD 二维图纸设计与 DXF 几何验证。': 'Designs 2D AutoCAD drawings and verifies DXF geometry.',
      '需要出 AutoCAD 图纸或做 DXF 几何验证时加载。': 'Use for AutoCAD drawings or DXF geometry checks.',
      '技能目录 <DSH_HOME>/skills/solidworks-bridge/SKILL.md': 'Skill file <DSH_HOME>/skills/solidworks-bridge/SKILL.md',
      'solidworks-bridge（桥接用法）': 'solidworks-bridge (bridge usage)',
      'sw_bridge.py 的命令、返回码与排障。': 'Commands, return codes and troubleshooting for sw_bridge.py.',
      '连接失败、脚本报错、SW 起不来时先看它。': 'Start here for connection, script or SolidWorks startup failures.',
      '技能目录 <DSH_HOME>/skills/sw-to-cad/SKILL.md': 'Skill file <DSH_HOME>/skills/sw-to-cad/SKILL.md',
      'sw-to-cad（零件转工程图）': 'sw-to-cad (part drawings)',
      '从 .sldprt 一键生成标准三视图并导出 DWG/PDF。': 'Generates three standard views from a .sldprt and exports DWG or PDF.',
      '单件出图的标准路径，出图前会走 CADX 校验。': 'For single-part drawings. Runs CADX checks before export.',
      '技能目录 <DSH_HOME>/skills/physics-in-loop/SKILL.md': 'Skill file <DSH_HOME>/skills/physics-in-loop/SKILL.md',
      'physics-in-loop（物理闭环）': 'physics-in-loop (validation)',
      '从载荷工况到 FEA 验证、迭代优化，直到满足安全系数。': 'Iterates from load cases through FEA until the safety factor is met.',
      '要做强度/寿命校核、拓扑优化时加载。': 'Use for strength, service life or topology optimization.',
      '技能目录 <DSH_HOME>/skills/assembly-orchestration/SKILL.md': 'Skill file <DSH_HOME>/skills/assembly-orchestration/SKILL.md',
      'assembly-orchestration（多屋协作）': 'assembly-orchestration (multi-room work)',
      '主对话编排多个子代理（小屋）串行/并行，结果压缩传递。': 'The main conversation coordinates sequential or parallel sub-agents and sends condensed results.',
      '模式 2 按已批准的设计、模式 3 按用户提供的方案编排零件建模与总装。': 'Schedules part modeling and assembly from an approved design in mode 2 or the supplied design in mode 3.',
      '技能目录 <DSH_HOME>/skills/mode-selection/SKILL.md': 'Skill file <DSH_HOME>/skills/mode-selection/SKILL.md',
      'mode-selection（模式选择）': 'mode-selection (task routing)',
      'Agent 根据图纸、方案完整度和设计需求选择建模工具。': 'The agent chooses tools based on drawings, design completeness and requirements.',
      '1 · 直接画图型任务。收到 CAD 三视图，主会话按需用 cad-workflow 和 ac_bridge.py 绘制二维图，用 sw-design 和 engineering_direct_part 重建三维模型。': '1 · Direct drawing. Given three CAD views, use cad-workflow and ac_bridge.py for 2D or sw-design and engineering_direct_part for 3D reconstruction.',
      '2 · AI自主设计机械任务。需要设计方案或推导参数时，使用 engineering_analysis_step 分析、复核，再按批准的方案建模。': '2 · Autonomous mechanical design. For new solutions or derived parameters, use engineering_analysis_step for analysis and review. Model the approved design.',
      '3 · 完备方案下的直接建模任务。主会话用 plan-direct 登记分工并执行 select。已绑定的子代理用 sw-design 和 engineering_direct_part 创建本房间的零件，再按依赖完成总装与出图。': '3 · Direct modeling from a complete design. The main session runs plan-direct and select. Assigned subagents use sw-design and engineering_direct_part to model their own parts, then proceed to assembly and drawings in dependency order.',
      '技能目录 <DSH_HOME>/skills/webots-simulation/SKILL.md': 'Skill file <DSH_HOME>/skills/webots-simulation/SKILL.md',
      'webots-simulation（仿真）': 'webots-simulation (simulation)',
      'Webots 场景、机器人驱动、传感器实验与碰撞证据。': 'Webots scenes, robot drives, sensor experiments and collision evidence.',
      '仿真开启后先做 FEA 和疲劳校核。仅在仍需运动或碰撞验证且本次校核允许时加载 Webots。': 'With simulation enabled, run FEA and fatigue checks first. Load Webots only for outstanding motion or collision checks when the current results permit it.',
      '现场与边界': 'Site', '设备装在哪、跟什么对接': 'Installation site and external interfaces', '工件与工艺': 'Workpiece',
      '实际处理什么对象': 'Workpiece and process', '需求与验收': 'Requirements',
      '哪些指标必须达到': 'Required performance and acceptance criteria', '功能与路线': 'Approach',
      '需要哪些功能、有哪些方案': 'Functions and possible approaches', '骨架与接口': 'Interfaces',
      '载荷、运动、基准与接口': 'Loads, motion, datums and interfaces', '零件与连接': 'Parts', '零件怎么实现功能': 'Parts and connections',
      '整机集成': 'Integration', '装配、制造、维护怎么配合': 'Assembly, manufacturing and maintenance', '七阶段流程定位': 'Seven workflow stages',
      '阶段：': 'Stage: ', '本项主要作用于 ': 'Main stage: ', '2.1 至最后一个 3.x': '2.1 through the last 3.x step',
      '覆盖 2.1 总控选卡、2.4 方案审核及 3.x 设计与计算。清单和计划核定由插件完成。': 'Covers coordinator card selection at 2.1, design review at 2.4, and design and calculations at 3.x. The plugin verifies the list and plan.',
      '物理防线': 'Physical checks', '按任务内容自动选择工具，无需用户选择模式': 'Tools are selected automatically for each task.',
      '物理门（physical_gate）': 'Physical check (physical_gate)',
      '主会话在这里登记任务、恢复工程进度并校验建模交接。': 'The main session registers tasks, resumes progress and checks the handoff to modeling.',
      'init 登记任务后，主会话调用 engineering_analysis_step 的 start，直接进入 1.1 确认工程需求。': 'After registering the task with init, the main session calls engineering_analysis_step with start to confirm requirements at 1.1.',
      '建模前核对已批准的设计方案与房间编制': 'Check the approved design and room assignments before modeling.',
      '多零件任务拆成「房间」，每间小屋独立建模、独立验收、独立下线。': 'Multi-part tasks are split into rooms. Each room models, validates and finishes independently.',
      '多零件 / 机构 / 传动系统的总装编排。': 'Coordinates assembly for multi-part products, mechanisms and transmission systems.',
      '任务开工前的第一道关：判定模式 1 / 2 / 3 并声明。': 'Select and declare task mode 1, 2 or 3 before starting.',
      '每个设计任务都必须先过它，漏做算失败。': 'Each design task must complete this check before starting.',
      '模式声明（[MODE SELECTED]）': 'Mode declaration ([MODE SELECTED])',
      // 设计过程优化
      '额度/限流耗尽时按列表顺序换下一个模型（含子代理）。': 'When a model hits a limit, switch to the next one in order, including for sub-agents.',
      '并行子代理上限（默认 3）+ 只回收工作集、不杀进程。': 'Limit concurrent sub-agents (default 3). Trim working sets while keeping processes running.',
      '工程会话先使用所选模型，遇到限流、额度耗尽等故障时按优先级接管。': 'Engineering sessions start with the selected model. On rate limits, exhausted quota or other failures, alternatives take over in priority order.',
      '已关闭': 'Off', '待配置备用模型': 'No fallback models configured', '配置读取失败': 'Could not load settings',
      '正在读取配置…': 'Loading settings…', '启用自动接管': 'Enable fallback', '接管后自动续跑': 'Resume automatically after switching',
      '提供商': 'Provider', '备用模型': 'Fallback model', '思考档位': 'Reasoning effort', '窗口 / tokens': 'Context (tokens)',
      '窗口': 'Context', '— 选择 provider —': 'Select provider', '— 先选 provider —': 'Choose a provider first',
      '— 选择模型 —': 'Select model', '— 该 provider 无广告模型，请「手填」—': 'No listed models. Enter one manually.', '上移': 'Move up',
      '下移': 'Move down', '选择模型': 'Choose model', '选择 provider': 'Choose provider', '手填': 'Manual', '下拉': 'List',
      '改回下拉选择': 'Choose from list', '目录里没有？手动填写': 'Enter an unlisted model manually', '删除这一行': 'Remove row',
      '＋ 添加模型': '+ Add model', '保存配置': 'Save settings', '刷新目录': 'Refresh list', '清空并关闭': 'Clear and disable',
      '并行子代理上限': 'Concurrent sub-agent limit', '优先级': 'Priority', '自动接管配置': 'Model fallback settings',
      '正在读取模型目录…': 'Loading models…',
      '模型目录读取失败 · 可手动填写提供商和模型': 'Could not load the list. Enter the provider and model manually.',
      '上下文窗口（token）。留空=未知。填了就能避免切到装不下的小窗口模型': 'Context length in tokens. If known, enter it to avoid switching to a model with too little context.',
      '思考档位（留空=模型默认）': 'Reasoning effort. Leave blank for the model default.',
      '内存占用超阈值时只调用 EmptyWorkingSet 回收工作集，不杀进程': 'Trim working sets above the memory threshold. Processes keep running.',
      '立刻回收内存': 'Reclaim memory now', '设定': 'Setting', '说明': 'Description', '最多同时': 'Maximum at once', '处理中…': 'Working…',
      '有未保存的更改': 'Unsaved changes',
      '当前没有待观察批次；整批收工后自动回收一次': 'No active batch. Memory is reclaimed when each batch finishes.',
      '这段文字会在【工程模式】的新一轮请求开始时作为提示词发给模型。留空则不发送。修改后从下一轮对话起生效，无需重启。': 'Engineering Mode sends this text as a prompt at the start of each turn. Leave it blank to send nothing. Changes take effect on the next turn.',
      '当前为空（不发送人设）': 'Empty. No persona will be sent.', '已保存': 'Saved', '保存失败': 'Save failed', '读取失败': 'Could not load',
      '请添加备用模型': 'Add a fallback model',
      '例如：\n你是一位资深机械结构工程师，沟通简洁、先给结论再给依据。\n所有尺寸默认单位 mm；不确定的参数必须先问我，不要自行假设。': 'Example\nYou are a senior mechanical engineer. Give the conclusion first, then the evidence.\nUse millimeters by default and ask about uncertain parameters before proceeding.',
      '默认': 'Default', '如 raccoon': 'e.g. raccoon', '如 sn-sensenova-6-8-flash': 'e.g. sn-sensenova-6-8-flash',
      '内存：': 'Memory: ', '回收阈值 ': 'Reclaim at ', '最小间隔 ': 'Minimum interval ', '宿主默认模型 · ': 'DSH default model · ',
      '（目录外）': ' (unlisted)', '模型目录为空': 'No models found', '未保存的更改': 'Unsaved changes',
      // 专家卡界面
      '子目录 · 专家卡': 'Expert card library', '专家卡子目录': 'Expert card library', '打开 ': 'Open ',
      '七卷分类总表 · 原文投屏 · 可改可归档': 'Seven-volume index · Read, edit or archive',
      '按七卷分类总表检索，查看原文，编辑草稿、归档或恢复卡片。': 'Search all seven volumes, read originals, edit drafts, archive or restore cards.',
      '在「层级」筛选企业可替换的标准卡，查看可改项并导出清单。原卡只读。': 'Use Level to find standards that can be replaced with company cards, review editable fields and export the list. Originals are read-only.',
      ' 张': ' cards', '当前列表 ': 'Showing ', '分类：七卷分类总表': 'Source: seven-volume index',
      '分类：索引字段（未用总表）': 'Source: index fields', '已回退到索引同名字段': 'Using the corresponding index fields',
      '刷新专家卡': 'Refresh expert cards', '正在刷新专家卡': 'Refreshing cards', '重新读取列表与当前卡': 'Reload the list and the selected card',
      '专家卡目录暂时读不到：宿主还没有加载 /expert-cards 端点。请完全退出并重开 DSH 后再试。': 'Quit and reopen DSH to load the expert card library.',
      '请在工程模式首次启动弹窗第 2 步下载专家卡；下载完成后这里才会显示卡片。': 'Download expert cards in step 2 of the Engineering Mode setup to see them here.',
      '搜索专家卡：关键词、卡号、标题': 'Search by keyword, card ID or title', '卷别': 'Volume', '层级': 'Level', '领域': 'Domain', '性质': 'Type',
      '约束': 'Rule', '排序': 'Sort', '自动（有关键词按召回）': 'Automatic', '召回相关度优先': 'Relevance', '索引原顺序': 'Index order',
      '在库 ': 'Available ', '已归档 ': 'Archived ', '按归档状态筛选': 'Filter by archive status',
      '企业可改范围': 'Company customization scope', '快捷检索词': 'Quick search', '流程试查': 'Try a search', '齿轮怎么放': 'Gear placement',
      '轴毂连接': 'Shaft-hub joint', '外啮合': 'External meshing', '硬度换算': 'Hardness conversion', '密封': 'Seals',
      '轴承 寿命': 'Bearing life', '· 关键词召回候选，不替代签发/放行': '· Search results still require review and approval.',
      '在库卡片点「归档」后会出现在这里': 'Cards appear here when archived.', '换个关键词，或清空筛选再试': 'Try other keywords or reset the filters.',
      '已改': 'Edited', '已归档卡片': 'Archived cards', '检索结果': 'Results', '卡片目录': 'Cards', '上一页专家卡': 'Previous page of cards',
      '下一页专家卡': 'Next page of cards', '没有可显示的卡片': 'No cards to show',
      '选中一张在库卡片，点「归档」后可以在「已归档」里恢复。': 'Archive an available card to restore it here later.',
      '调整搜索词或筛选条件后再试。': 'Try changing the search or filters.', '这张卡的原文暂时读不到': 'Could not load the original card',
      '正在读取原文…': 'Loading original…', '卡片标题': 'Card title', '编辑专家卡文字': 'Edit card text',
      '在这里修改卡片文字…': 'Edit card text here…', '专家卡文字展示屏': 'Card reader', '专家卡草稿文字': 'Card draft', '专家卡原文排版': 'Original card',
      '专家卡原文': 'Original card text', '（原文为空）': 'No original text', '保存于 ': 'Saved ', '原文修改 ': 'Modified ',
      '原文修改时间 ': 'Last modified ', '草稿保存时间': 'Draft saved', '原文文件修改时间': 'Original file modified', '你的草稿': 'Your draft',
      '替换企业卡': 'Replace with company card', '管理企业卡': 'Manage company card',
      '企业卡说明与可改范围': 'Company cards and editable fields',
      '修改这张卡的文字（保存到草稿层，不改原始文件）': 'Edit a draft without changing the original',
      '丢弃草稿里的修改，恢复为索引原文': 'Discard the draft and restore the original text', '已恢复到在库卡片': 'Card restored',
      '已归档，可在「已归档」里恢复': 'Card archived. Restore it under Archived.', '已还原为索引原文': 'Original text restored',
      '内容较长，已截取到显示上限；完整内容请查看原文件。': 'Preview truncated. Open the original file for the full text.',
      '可对标替换': 'Equivalent replacement', '可设企业默认': 'Company default allowed', '仅补充或收严': 'Supplement or tighten only',
      '仅换核实数据': 'Verified data only', '全部可改': 'All editable', '派题时核对': 'Check at assignment', '仅资料库': 'Reference only',
      '按需设计': 'Design as needed', '基础原则': 'Basic principles', '推荐方法': 'Recommended method', '条件规则': 'Conditional rule',
      '计算或查表': 'Calculation or lookup', '仅参考': 'Reference only', '强制候选，待核依据': 'Potential requirement, pending verification',
      '方法与原理': 'Methods and principles', '结构与制造': 'Structure and manufacturing', '方案与选型': 'Design and selection',
      '计算与分析': 'Calculation and analysis', '基础规范': 'Basic standards', '校核与验收': 'Verification and acceptance',
      '适用性判断': 'Applicability', '流程与交付': 'Process and delivery', '标准与查表': 'Standards and lookup', '案例参考': 'Examples',
      '资料核对': 'Data verification', '保留号': 'Reserved ID',
      // 专家卡分类名称
      '机械工程材料': 'Mechanical materials', '液压传动与控制': 'Hydraulic drives and control', '气压传动与控制': 'Pneumatic drives and control',
      '机械零部件结构设计': 'Mechanical component design', '制图': 'Technical drawing', '液力传动': 'Hydrodynamic transmissions',
      '机械状态监测与故障诊断技术': 'Condition monitoring and fault diagnosis', '机器人与机器人装备': 'Robots and robotic equipment',
      '机电一体化技术及设计': 'Mechatronics and design', '微机电系统及设计': 'MEMS and design', '机构设计': 'Mechanism design',
      '齿轮传动': 'Gear drives', '系统化设计理论与方法': 'Systematic design methods', '机电系统控制': 'Electromechanical control',
      '常用设计资料和数据': 'Design references and data', '连接与紧固': 'Joints and fasteners', '滚动轴承': 'Rolling bearings',
      '激光及其在机械工程中的应用': 'Laser applications in mechanical engineering', '减速器和变速器': 'Reducers and gearboxes',
      '数控技术': 'Numerical control', '联轴器、离合器与制动器': 'Couplings, clutches and brakes', '绿色设计与和谐设计': 'Sustainable design',
      '电动机、电器与常用传感器': 'Motors, electrical devices and sensors', '轮系': 'Gear trains', '滑动轴承': 'Plain bearings',
      '带传动和链传动': 'Belt and chain drives', '润滑': 'Lubrication', '工业通信网络': 'Industrial communication networks',
      '机架、箱体与导轨': 'Frames, housings and guides', '互联网上的合作设计': 'Collaborative online design',
      '起重运输机械零部件': 'Lifting and conveying components', '机械系统的振动设计及噪声控制': 'Vibration and noise control', '弹簧': 'Springs',
      '智能设计': 'Intelligent design', '3D 打印设计与制造技术': '3D printing and manufacturing', '仿生机械设计': 'Biomimetic design',
      '疲劳强度设计': 'Fatigue strength design', '面向机械工程领域的大数据、云计算与物联网技术': 'Big data, cloud and IoT for mechanical engineering',
      '摩擦轮与螺旋传动': 'Friction and screw drives', '轴系零件': 'Shaft components',
      '创新原理、思维、方法与应用': 'Innovation principles and methods', '机械结构的有限元设计': 'Structural finite element design',
      '机械可靠性设计': 'Mechanical reliability', '工业设计与人机工程': 'Industrial design and ergonomics',
      '机械系统概念设计': 'Conceptual mechanical design', '摩擦学设计': 'Tribology', '顶层设计原理、方法与应用': 'Top-level design',
      '优化设计': 'Design optimization', '创新设计方法论': 'Design innovation methodology', '数字化设计': 'Digital design',
      '试验优化设计': 'Experimental optimization', '现代设计理论与方法综述': 'Modern design methods', '机械创新设计概论': 'Mechanical innovation',
      '工程模式': 'Engineering Mode', '工程模式标记': 'Engineering Mode marker',
      'SolidWorks / CAD 机械设计工作流的专用设置': 'SolidWorks / CAD mechanical design workflow settings',
      '连接区': 'Connections', '连接外部设计工具，状态会自动刷新。': 'Connect external design tools. Status refreshes automatically.',
      '美化工程模式': 'Interface & display', '界面与显示': 'Interface & display',
      '使用工程模式自带的子代理显示页': 'Use the Engineering Mode sub-agent view',
      '右侧由工程模式接管（三栏布局），官方入口也指向本面板。': 'Engineering Mode controls the right panel with a three-column layout.',
      '已关闭：右侧交回 DSH 官方显示。': 'Disabled. The right panel is returned to the DSH built-in view.',
      '是否启用工程模式的会话视图': 'Show the Engineering Mode conversation view',
      '显示工程模式会话视图': 'Show the Engineering Mode conversation view',
      '在对话页头显示「工程模式」页签，可打开日常使用和开发者使用栏目。': 'Show the Engineering Mode tab in conversations with daily and developer views.',
      '已关闭：「工程模式」页签不出现（仅影响工程模式会话）。': 'Disabled. The Engineering Mode tab is hidden for Engineering Mode sessions.',
      'SOLIDWORKS连接': 'SOLIDWORKS connection', 'AutoCAD 连接': 'AutoCAD connection',
      'Abaqus连接': 'Abaqus connection', 'Webots连接': 'Webots connection',
      '连接': 'Connect', '启动': 'Start', '探测中…': 'Checking…', '启动中…': 'Starting…',
      '已连接': 'Connected', '未连接': 'Disconnected', '未检测': 'Not checked', '关闭': 'Close',
      '预留项：连接能力尚未接入（后续版本开放）。': 'Reserved item. Connection is not integrated yet.',
      '尚未检测过 —— 点「连接」探测，或点「启动」直接拉起': 'Not checked yet — press Connect to probe, or Start to launch',
      '连接状态（读取 connection_state.json）': 'Connection status (reads connection_state.json)',
      'Abaqus 连接（预留，暂未接入）': 'Abaqus connection (reserved, not integrated)',
      '启动日志': 'Startup log', '发给模型诊断': 'Send diagnostic to model', '发送中': 'Sending',
      '已发送 ✓': 'Sent ✓', '未知错误': 'Unknown error', '推荐': 'Recommended',
      '（无选项，请在主对话中直接回复）': 'No options. Reply in the main conversation.',
      '按顺序作答': 'Answer in order', '等待你的选择': 'Waiting for your choice', '多选': 'Multiple choice',
      '单选': 'Single choice', '加载中…': 'Loading…', '下一题 →': 'Next question →', '提交 ✓': 'Submit ✓',
      '思考': 'Thinking', '输出': 'Output', '结果': 'Result', '命令': 'Command', '报错': 'Error',
      '重试': 'Retry', '提示': 'Notice', '发给子代理': 'Sent to sub-agent', '需要你确认': 'Needs your confirmation',
      '点击收起这一段': 'Click to collapse this section', '点击展开这一段': 'Click to expand this section',
      '模式说明': 'Mode guide', '如何使用': 'How to use', '示例任务': 'Example task',
      '专属插件': 'Dedicated plugins', '可更改的': 'Editable', '引擎与工具链': 'Engines & tools', '工程技能': 'Engineering skills',
      '管理专家卡、优化设计过程、安排工程流程，查看专属插件、引擎与技能。': 'Manage expert cards, design settings and workflows. Browse dedicated plugins, engines and skills.',
      '设计过程优化': 'Design optimization', '工程人设': 'Engineering persona', '流程安排设计': 'Workflow design', '可更改': 'Editable',
      '查看原文，编辑草稿、归档或恢复卡片。': 'Read originals, edit drafts, archive or restore cards.',
      '模型自动接管、内存与并发、工程人设。': 'Model fallback, memory, concurrency and engineering persona.',
      '按任务类型设置仿真。': 'Set up simulation by task type.',
      '任务仿真': 'Task simulation', '已开启': 'On',
      '更改从下一个新任务生效，当前任务不受影响。': 'Changes apply to new tasks only. The current task is unaffected.',
      '直接画图型任务': 'Direct drafting', '将 CAD 三视图转为 CAD 图纸或 SOLIDWORKS 模型。': 'Convert three CAD views into a CAD drawing or SOLIDWORKS model.',
      'AI自主设计机械任务': 'AI mechanical design', '由 AI 设计机械结构，原称「多部件装配」。': 'Let AI design the mechanism. Formerly called Multi-part assembly.',
      '完备方案下的直接建模任务': 'Direct modeling from a complete design', '主会话按方案分工，子代理在 SOLIDWORKS 中建模。': 'The main session assigns work from the design. Subagents model in SOLIDWORKS.',
      '校核顺序': 'Simulation checks',
      '开启仿真后，先进行有限元分析（FEA）和疲劳校核。': 'Simulation starts with finite element analysis (FEA) and fatigue checks.',
      '只有仍需验证运动或碰撞，且任务记录允许时，才会考虑 Webots。其结果不能覆盖强度或疲劳校核失败的结论。': 'Webots is considered only if motion or collision checks are still needed and the task record permits it. It cannot override a failed strength or fatigue check.',
      '无法读取仿真设置。': 'Could not load simulation settings.',
      '请完全退出并重新打开 DSH，加载仿真设置。': 'Quit and reopen DSH to load simulation settings.',
      '保存失败，请重试或刷新确认。': 'Save failed. Try again or refresh to check the setting.',
      '设置工程模式使用的提示词。': 'Set the prompt for Engineering Mode.',
      '可直接在这里修改并保存': 'Edit and save here', '可更改的项目': 'Editable item',
      '同一页面只统计一次。': 'Pages shared across categories are counted once.',
      '目录': 'Directory', '目录概览': 'Catalog overview', '目录读取中…': 'Loading catalog…', '目录是空的': 'Catalog is empty',
      '共 ': 'Total ', ' 项': ' items', '已安装 ': 'Installed ', '可更改 ': 'Editable ', '仅在仓库 ': 'Source only ', '未找到 ': 'Missing ',
      '已安装': 'Installed', '仅在仓库': 'Source only', '安装状态：': 'Installation status: ',
      '正在刷新目录': 'Refreshing catalog', '刷新工程插件目录': 'Refresh engineering catalog', '刷新中…': 'Refreshing…',
      '按类型筛选': 'Category', '搜索当前分类': 'Search this category', '搜索名称、功能或入口…': 'Search by name, feature or entry point…',
      '没有匹配的条目': 'No matching entries', '此分类暂无条目': 'No entries in this category',
      '正在读取工程插件目录…': 'Loading engineering catalog…', '从宿主读取真实安装状态与版本号，请稍候。': 'Checking installation status and versions in DSH.',
      '工程插件目录读取失败': 'Could not load the engineering catalog', '工程插件目录读取失败：': 'Could not load the engineering catalog: ',
      '请完全退出并重新打开 DSH，加载工程插件目录。': 'Quit and reopen DSH to load the engineering catalog.',
      '仍可打开「可更改的」使用编辑功能。': 'You can still open Editable to make changes.',
      '左侧选一个插件，这里显示它干什么、在哪一步起作用。': 'Select an entry to see how it works.',
      '插件': 'Plugin', '引擎': 'Engine', '技能': 'Skill', '贯穿全程': 'All stages', '贯穿全程 · 七阶段都参与': 'All seven stages',
      '在流程里的位置': 'Workflow stage', '它做什么': 'What it does', '它守的门': 'Checks', '在哪能看到它': 'Where to find it',
      '技术信息': 'Technical details', '入口': 'Entry point', '路径': 'Path', '说明文档': 'Documentation', '复制': 'Copy',
      '复制入口': 'Copy entry point', '复制路径': 'Copy path', '复制说明文档路径': 'Copy documentation path',
      '只读目录 · 仅展示工程模式随附的插件、引擎与技能，不会安装、卸载或修改配置': 'Read-only view. Installation and settings are unchanged.',
      '模型自动接管': 'Model fallback', '内存与并发': 'Memory and concurrency', '设计过程优化可更改项': 'Design optimization settings',
      '工程流程': 'Engineering workflow', '交付资料': 'Deliverables', '栏目入口': 'Sections',
      '开发者使用': 'Developer', '开发者目录': 'Developer directory', '分析运行日志': 'Analysis run log',
      '外部监控插件（SW / COM）': 'External monitor plugin (SW / COM)', '← 栏目首页': '← Sections',
      '实时流程': 'Live workflow', '连接与执行状态': 'Connection and execution status',
      '外部监控插件诊断日志': 'External monitor diagnostic log', '子代理': 'Sub-agents',
      '子代理控制台': 'Sub-agent console', '子代理工作区': 'Sub-agent workspace',
      '展开子代理面板': 'Expand sub-agent panel', '折叠子代理面板': 'Collapse sub-agent panel', '折叠': 'Collapse',
      '运行中': 'Running', '已完成': 'Completed', '未运行': 'Not running', '等待输出…': 'Waiting for output…',
      '该子代理暂无输出': 'This sub-agent has no output yet', '停止': 'Stop', '停止中…': 'Stopping…',
      '发送': 'Send', '正在发送…': 'Sending…', '已发送给子代理，等待它接收并回复。': 'Sent to the sub-agent. Waiting for it to receive and reply.',
      '零件': 'Parts', '刷新零件进度': 'Refresh part progress', '暂无零件（总计子代理还没登记编制）': 'No parts yet (the coordinator has not registered the roster).',
      '读取中…': 'Reading…', '监控器': 'Monitor', '监控器不可用': 'Monitor unavailable',
      '正在识别当前会话…': 'Identifying the current session…', '正在载入运行日志…': 'Loading run log…',
      '正在读取…': 'Reading…', '诊断不可用': 'Diagnostics unavailable', '筛选诊断记录': 'Filter diagnostic records',
      '严重程度': 'Severity', '导出失败：': 'Export failed: ', '搜索故障码、房间或零件': 'Search error code, room or part',
      '专家卡': 'Expert cards', '专家卡概览': 'Expert card overview', '专家卡目录': 'Expert card catalog',
      '正在读取专家卡索引…': 'Reading expert card index…', '专家卡索引读取失败': 'Expert card index failed to load',
      '专家卡尚未下载': 'Expert cards have not been downloaded', '重新读取': 'Reload', '刷新': 'Refresh',
      '搜关键词、卡号或标题…': 'Search keyword, card ID or title…', '清空搜索': 'Clear search',
      '在库': 'Available', '已归档': 'Archived', '全部': 'All', '重置': 'Reset', '批量替换企业卡': 'Replace enterprise cards',
      '没有匹配的专家卡': 'No matching expert cards', '还没有归档的卡片': 'No archived cards', '重置筛选': 'Reset filters',
      '上一页': 'Previous', '下一页': 'Next', '取消': 'Cancel', '保存': 'Save', '保存修改': 'Save changes',
      '编辑': 'Edit', '已复制': 'Copied', '复制全文': 'Copy full text', '恢复': 'Restore', '归档': 'Archive',
      '还原原文': 'Restore original text', '编辑草稿': 'Edit draft', '保存中…': 'Saving…', '尚未修改': 'Not modified',
      '● 有未保存的修改': '● Unsaved changes', '全局停止': 'Stop all', '安全终止任务': 'Stop task safely',
      '强行终止任务': 'Force stop task', '任务暂停': 'Task paused', '签名': 'Signature',
      '请输入你的名字': 'Enter your name', '我已确认 / yes': 'I confirm / yes', '暂时关闭': 'Close for now',
      '重新检测': 'Check again', '下一步 →': 'Next →', '重试生成': 'Retry generation', '完成': 'Done',
      '工程环境检查': 'Engineering environment check', '下载专家卡': 'Download expert cards',
      '正在下载并解压专家卡…': 'Downloading and unpacking expert cards…', '✓ 专家卡已安装成功': '✓ Expert cards installed',
      '专家卡下载失败：': 'Expert card download failed: ', '失败阶段': 'Failed stage', '目标目录': 'Target directory',
      '镜像站': 'Mirror', '失败详细诊断': 'Failure diagnostics', '失败详情（可滚动查看）': 'Failure details (scrollable)',
      '生成提示词发给模型': 'Generate a repair prompt for the model', '重试下载': 'Retry download',
      '本页没有符合筛选条件的记录。': 'No records match the current filters.', '当前作用域暂无诊断记录。': 'No diagnostics in the current scope.',
      '读取失败：': 'Read failed: ', '保存失败：': 'Save failed: ', '操作失败：': 'Operation failed: ',
      '第 1 步 / 共 2 步': 'Step 1 / 2', '第 2 步 / 共 2 步': 'Step 2 / 2',
      '自动检测工程模式需要的内容；缺少时自动生成修复提示词。检查完成后请点击「下一步」继续': 'Checks the requirements for Engineering Mode and prepares a repair prompt when something is missing. Click Next when the check is complete.',
      '自动检测本机环境（Python / pywin32 / numpy / ezdxf / shapely / Pillow / 软件路径）…': 'Checking the local environment (Python / pywin32 / numpy / ezdxf / shapely / Pillow / software paths)…',
      '自检没有返回任何检查项': 'The environment check returned no items',
      '环境完整，可以直接建模；确认后点击「下一步」继续': 'The environment is ready for modeling. Click Next to continue.',
      '已发现缺少项，正在生成修复提示词…': 'Missing items found. Generating a repair prompt…',
      '发现缺少相关项，正在自动生成修复提示词…': 'Missing items found. Generating a repair prompt…',
      '准备下载专家卡…': 'Preparing to download expert cards…', '收尾中…': 'Finalizing…',
      '重试记录': 'Retry recording', '下载未完成': 'Download incomplete', '正在下载…': 'Downloading…',
      '安装目录': 'Install directory', '绑定关系': 'Binding', '专家卡尚未下载': 'Expert cards are not installed',
      '常见原因：无法访问 registry.npmmirror.com（代理/断网）、npm 不可用、磁盘空间不足或目标目录被占用。': 'Common causes include registry.npmmirror.com being unreachable, npm being unavailable, insufficient disk space, or the target directory being locked.',
      '目前为预览版，未完成所有的项目。如果可以，可以帮我点一个star吗：': 'This is a preview and some projects are still incomplete. If you can, please give it a star:',
      '点我点star': 'Star the project', '工程模式首次启动': 'Engineering Mode first launch',
      '怎么修：': 'How to fix: ', '（可选）': ' (optional)', '未找到': 'Not found', '正在检查本机环境…': 'Checking the local environment…',
      '检测失败': 'Check failed', '修复提示词生成失败': 'Repair prompt generation failed', '发现缺少相关项': 'Missing items found'
    };
    var ENG_LANGUAGE_KEY = 'dsh-engineering-ui/language/v1';
    var _engLanguageMode = 'host';
    function loadEngLanguageMode() {
      try {
        if (typeof localStorage === 'undefined') return;
        var mode = localStorage.getItem(ENG_LANGUAGE_KEY);
        if (mode === 'zh' || mode === 'en' || mode === 'host') _engLanguageMode = mode;
      } catch (e) { /* 读取失败 → 跟随宿主 */ }
    }
    function getEngLanguageMode() { return _engLanguageMode; }
    function engResolvedLanguage() {
      if (_engLanguageMode === 'en' || _engLanguageMode === 'zh') return _engLanguageMode;
      try { return _engLocale && _engLocale.t('nav') === ENG_EN.nav ? 'en' : 'zh'; }
      catch (e) { return 'zh'; }
    }
    function engIsEnglish() { return engResolvedLanguage() === 'en'; }
    function engTranslateRaw(value) {
      if (!engIsEnglish() || typeof value !== 'string') return value;
      if (Object.prototype.hasOwnProperty.call(ENG_RAW_EN, value)) return ENG_RAW_EN[value];
      var m = value.match(/^发送失败：(.*)$/); if (m) return 'Send failed: ' + m[1];
      m = value.match(/^探测失败：(.*)$/); if (m) return 'Check failed: ' + m[1];
      m = value.match(/^启动失败：(.*)$/); if (m) return 'Start failed: ' + m[1];
      m = value.match(/^连接(.+)$/); if (m) return 'Connect ' + engTranslateRaw(m[1]);
      m = value.match(/^启动(.+)$/); if (m) return 'Start ' + engTranslateRaw(m[1]);
      m = value.match(/^已连接(.*)$/); if (m) return 'Connected' + m[1];
      m = value.match(/^未连接(.*)$/); if (m) return 'Disconnected' + m[1];
      m = value.match(/^(.+) 连接为预留项，暂未接入实际探测$/);
      if (m) return engTranslateRaw(m[1]) + ' connection is reserved and not integrated for probing';
      m = value.match(/^无法读取连接状态（宿主端点不可用）$/); if (m) return 'Unable to read connection status (host endpoint unavailable)';
      m = value.match(/^读取失败：(.*)$/); if (m) return 'Read failed: ' + m[1];
      m = value.match(/^环境自检失败：(.*)$/); if (m) return 'Environment check failed: ' + m[1];
      m = value.match(/^修复提示词生成失败：(.*)$/); if (m) return 'Repair prompt generation failed: ' + m[1];
      m = value.match(/^专家卡下载失败：(.*)$/); if (m) return 'Expert card download failed: ' + m[1];
      m = value.match(/^读取下载进度失败：(.*)$/); if (m) return 'Failed to read download progress: ' + m[1];
      m = value.match(/^请求 \/first-run 失败：(.*)$/); if (m) return 'Request /first-run failed: ' + m[1];
      m = value.match(/^失败详情（可滚动查看）$/); if (m) return 'Failure details (scrollable)';
      return value;
    }
    function h(type, props) {
      var children = Array.prototype.slice.call(arguments, 2);
      if (!engIsEnglish()) return _reactCreateElement.apply(React, [type, props].concat(children));
      var nextProps = props;
      if (props && typeof props === 'object' && !Array.isArray(props)) {
        nextProps = Object.assign({}, props);
        ['aria-label', 'title', 'placeholder', 'Description'].forEach(function (key) {
          if (typeof nextProps[key] === 'string') nextProps[key] = engTranslateRaw(nextProps[key]);
        });
      }
      function translateChild(child) {
        if (Array.isArray(child)) return child.map(translateChild);
        return typeof child === 'string' ? engTranslateRaw(child) : child;
      }
      return _reactCreateElement.apply(React, [type, nextProps].concat(children.map(translateChild)));
    }
    var _engLocale = {
      t: function (key) { return ENG_ZH[key] || key; },
      listeners: [],
      dispose: null,
    };
    loadEngLanguageMode();
    function setEngLanguageMode(mode) {
      if (mode !== 'zh' && mode !== 'en' && mode !== 'host') mode = 'host';
      _engLanguageMode = mode;
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(ENG_LANGUAGE_KEY, mode);
      } catch (e) { /* 写入失败不影响本次切换 */ }
      for (var i = 0; i < _engLocale.listeners.length; i++) {
        try { _engLocale.listeners[i](); } catch (e2) {}
      }
    }
    function engFormat(value, args) {
      var text = String(value);
      if (!Array.isArray(args)) args = args === undefined ? [] : [args];
      return text.replace(/\{(\d+)\}/g, function (_, i) {
        return args[Number(i)] === undefined ? _ : String(args[Number(i)]);
      });
    }
    function engText(key) {
      var args = Array.prototype.slice.call(arguments, 1);
      var value;
      try {
        if (_engLanguageMode === 'en') value = ENG_EN[key];
        else if (_engLanguageMode === 'zh') value = ENG_ZH[key];
        else value = _engLocale.t(key);
      } catch (e) { value = ENG_ZH[key] || key; }
      if (value === undefined || value === null || value === key) value = ENG_ZH[key] || key;
      return engFormat(value, args);
    }
    function useEngLocale() {
      var state = useState(0);
      useEffect(function () {
        var listener = function () { state[1](function (n) { return n + 1; }); };
        _engLocale.listeners.push(listener);
        return function () {
          var i = _engLocale.listeners.indexOf(listener);
          if (i >= 0) _engLocale.listeners.splice(i, 1);
        };
      }, []);
      return engText;
    }
    function installEngineeringLocale(ctx) {
      var locale = ctx && ctx.locale;
      if (!locale || typeof locale.bind !== 'function') return;
      try {
        if (_engLocale.dispose) _engLocale.dispose();
        if (typeof locale.register === 'function') {
          var register = function () { return locale.register(ENG_LOCALE_NS, { zh: ENG_ZH, en: ENG_EN }); };
          if (ctx && typeof ctx.effect === 'function') ctx.effect(register, 'dsh-engineering-ui: dictionaries');
          else register();
        }
        var bound = locale.bind(ENG_LOCALE_NS);
        if (typeof bound === 'function') _engLocale.t = bound;
        if (typeof locale.subscribe === 'function') {
          _engLocale.dispose = locale.subscribe(function () {
            for (var i = 0; i < _engLocale.listeners.length; i++) {
              try { _engLocale.listeners[i](); } catch (e) {}
            }
          });
        }
      } catch (e) {
        _engLocale.t = function (key) { return ENG_ZH[key] || key; };
      }
    }
    // ── 原始事件 → 显示事件（字段映射层；host 下发原始 DSH 事件）──
    // 真实持久化字段：tool/call → data.name / data.arguments；
    //               tool/result → data.message.content / data.error；
    //               assistant/message → data.message.content（reasoning/text 块）
    function squashEvent(ev) {
      var d = ev.data || {};
      var base = { seq: ev.seq, time: ev.time };
      switch (ev.type) {
        case 'assistant/message': {
          var msg = d.message || {};
          var content = Array.isArray(msg.content) ? msg.content : (Array.isArray(d.content) ? d.content : []);
          var out = [];
          var texts = [];
          for (var i = 0; i < content.length; i++) {
            var b = content[i];
            if (!b || typeof b !== 'object') continue;
            if (b.type === 'reasoning' && typeof b.text === 'string') {
              if (b.text.trim()) out.push({ kind: 'thinking', text: b.text.trim().slice(0, 4000), seq: ev.seq });
            } else if (b.type === 'text' && typeof b.text === 'string') {
              texts.push(b.text);
            }
          }
          var t = texts.join('\n').trim();
          if (t) out.push({ kind: 'message', text: t.slice(0, 4000), seq: ev.seq });
          return out;
        }
        case 'user/message': {
          // ── 用户气泡 ─────────────────────────────────────────────────
          // 原实现没有这个分支，因此右侧面板只显示助手侧内容。
          // 子代理工作区必须成对显示「用户问 / 助手答」，故补上。
          // 事件形状：'user/message' 的 data 就是一个 UserMessage
          //   （dsh-session/src/types.ts:309），正文在 data.message.content[]
          //   —— 与 assistant/message 同构，故解析方式一致。
          // 兼容两种落地：整体就是 message，或 data.message 是 message。
          var um = (d.message && Array.isArray(d.message.content)) ? d.message : d;
          var uc = Array.isArray(um && um.content) ? um.content : [];
          var utexts = [];
          for (var ui = 0; ui < uc.length; ui++) {
            var ub = uc[ui];
            if (ub && typeof ub === 'object' && ub.type === 'text' && typeof ub.text === 'string') {
              utexts.push(ub.text);
            }
          }
          var ut = utexts.join('\n').trim();
          return ut ? [{ kind: 'user-message', text: ut.slice(0, 4000), seq: ev.seq }] : [];
        }
        // ══ 【2026-12-18 · 子代理面板报错消息显示】════════════════════════════
        // 用户要求：右侧子代理面板里要能像 DSH 主对话那样看到报错/重试消息。
        // 旧实现只处理 assistant/message、user/message、tool/call、tool/result，下面这些
        //   真实存在于子代理会话日志里的事件全被 default 丢弃：
        //     · turn/end { reason: { kind: 'error', error: { message, code } } }
        //     · llm/retry { retry, maxRetries, delayMs, failure: { message, code } }
        //     · assistant/attempt（流 finish reason 为 error 的尝试）
        //     · error（自定义错误事件）
        //     · turn/end { reason: { kind: 'aborted' | 'interrupted' | 'max-tokens' } }
        // 现在统一映射成 kind='error'（重试为 kind='retry'），由 formatMessage 渲染成醒目的报错卡。
        case 'turn/end': {
          var tr = d.reason || {};
          var tkind = String(tr.kind || '');
          if (tkind === 'error') {
            var f = tr.error || {};
            var emsg = String(f.message || '').trim() || '模型请求失败（未返回具体原因）';
            return [{ kind: 'error', raw: true, text: '本轮运行失败：' + emsg + (f.code ? '（' + f.code + '）' : ''), code: f.code || '', seq: ev.seq, time: ev.time }];
          }
          if (tkind === 'max-tokens') return [{ kind: 'notice', text: '已达到输出 token 上限，回答被截断。', seq: ev.seq }];
          if (tkind === 'aborted' || tkind === 'interrupted') {
            var why = tr.reason && (tr.reason.kind || tr.reason.message);
            return [{ kind: 'notice', text: '本轮已停止' + (why ? '（' + String(why) + '）' : '') + '。', seq: ev.seq }];
          }
          return [];
        }
        case 'llm/retry': {
          var rf = d.failure || {};
          var rmsg = String(rf.message || '').trim() || '未知原因';
          var retryNo = d.retry !== undefined ? d.retry : '?';
          var retryMax = d.maxRetries !== undefined ? d.maxRetries : '?';
          var delay = Number(d.delayMs);
          var delayTxt = isFinite(delay) && delay > 0 ? '，' + (delay >= 1000 ? (delay / 1000).toFixed(1) + ' 秒' : Math.round(delay) + ' 毫秒') + '后重试' : '';
          return [{ kind: 'retry', text: '模型请求失败（' + retryNo + '/' + retryMax + '）' + delayTxt + '：' + rmsg + (rf.code ? '（' + rf.code + '）' : ''), seq: ev.seq, time: ev.time }];
        }
        case 'assistant/attempt': {
          var stream = Array.isArray(d.stream) ? d.stream : [];
          var failMsg = '';
          for (var si = 0; si < stream.length; si++) {
            var ch = stream[si] && stream[si].chunk;
            if (ch && ch.type === 'finish' && ch.reason && ch.reason.kind === 'error') {
              failMsg = String((ch.reason.failure && ch.reason.failure.message) || '').trim() || '模型请求失败';
            }
          }
          return failMsg ? [{ kind: 'retry', text: '模型请求失败（将重试）：' + failMsg, seq: ev.seq, time: ev.time }] : [];
        }
        case 'error': {
          var eobj = d.error && typeof d.error === 'object' ? d.error : d;
          var em = String(eobj.message || d.message || '').trim();
          if (!em) return [];
          return [{ kind: 'error', raw: true, text: '错误：' + em + (eobj.code ? '（' + eobj.code + '）' : ''), seq: ev.seq, time: ev.time }];
        }
        case 'tool/call': {
          var rawArgs = d.arguments !== undefined ? d.arguments : d.args;
          var argsText;
          try { argsText = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs === undefined ? null : rawArgs); } catch (e) { argsText = ''; }
          return [{ kind: 'tool-call', tool: d.name || d.tool || 'tool', args: String(argsText || '').slice(0, 20000), callId: d.callId, seq: ev.seq }];
        }
        case 'tool/result': {
          var msg2 = d.message || {};
          var content2 = Array.isArray(msg2.content) ? msg2.content : [];
          var parts = [];
          for (var j = 0; j < content2.length; j++) {
            var b2 = content2[j];
            if (b2 && typeof b2 === 'object' && b2.type === 'text' && typeof b2.text === 'string') parts.push(b2.text);
          }
          var text = parts.join('\n').trim();
          var isErr = !!d.error || msg2.isError === true;
          if (!text && d.error) {
            try { text = typeof d.error === 'string' ? d.error : JSON.stringify(d.error); } catch (e2) { text = ''; }
          }
          return [{ kind: 'tool-result', text: String(text || '').slice(0, 8000), isError: isErr, callId: d.callId, seq: ev.seq }];
        }
        default:
          return [];
      }
    }
    // 兼容两种 host：已折叠事件（带 kind）直接透传；原始事件走 squashEvent
    function toDisplayEvents(ev) {
      if (ev && ev.kind) return [ev];
      try { return squashEvent(ev) || []; } catch (e) { return []; }
    }
    var STYLE_ID = 'dsh-engineering-ui-style';
    var DOCK_CLASS = 'dsh-eng-dock';
    // ── 【问题1 修复】独立的"工程模式会话"标记类 ─────────────────────────
    // 原设计只有 DOCK_CLASS，而它仅在【子代理面板展开时】才挂到 body。
    //   后果：没有子代理（或面板收起）时，主对话里的工程模式样式全部失效 ——
    //   这正是"主对话问答没变成表格"的深层原因之一。
    // 新增 ENG_MODE_CLASS：只要当前会话是 engineering 预设就挂上，
    //   与面板开合解耦，保证主对话样式始终生效；
    //   同时它天然具备【作用域隔离】——非工程模式绝不挂，样式不会外溢。
    var ENG_MODE_CLASS = 'dsh-eng-mode';
    // 【问题2 修复】SW单行模式权限预设及其配套横幅/图标已整体移除 ——
    //   权限只保留 DSH 标准三档（read-only / workspace-write / danger-full-access）。
    //   原先的 PRESET_LABEL / PRESET_KEY / PRESET_ICON 常量随之删除。
    var STYLE = [
      // ── 【布局重构】弹性尺寸变量 ──────────────────────────────────────
      // 原实现的两个致命问题：
      //   ① 用 !important 强改宿主的 grid-template-columns（固定 280px + 3fr + 2fr），
      //      窗口一变窄，中间对话区被压成 3/5，文字被挤成代码式断行；
      //   ② .eng-console 用 position:fixed + width:calc(...*0.4) 抢占视口，
      //      既不参与流式布局，又会覆盖/挤压主区域，长文本还溢出边框。
      // 现改为：不再改宿主 grid，改为【给主区域让出右侧空间】+ Flex 弹性分配。
      // ══ 【布局 v3 · 真正的 Flex 并排】════════════════════════════════
      // 上一版用 position:fixed + padding 让位，观感上像"补丁盖在主界面上"，
      // 且宽度上限 560px 过宽 —— 已废弃。
      //
      // 本版回归最简单可靠的方案：让面板成为宿主流式布局里的【普通子项】，
      // 与中间主区域并排；面板出现 → 主区域自动变窄（flex 收缩），绝不遮挡。
      //
      // 宽度策略（按用户要求 300~400px，且不超过视口 30%）：
      //   flex: 0 0 auto  —— 不参与放大，宽度由 width 决定
      //   width: clamp(300px, 26vw, 400px)
      //   max-width: 30vw —— 硬上限，绝不无限撑开
      ':root{' +
        '--eng-sb:280px;' +                                // 最左侧导航栏（宿主自带）
        // ── 【滚动区】设置页可用高度（与宿主设置面板同一公式）──────────
        // 宿主设置面板（SettingsRoot）的高度就是：
        //   min(800px, calc(100vh - 2 * max(24px, var(--dsh-frame-overlay-top,24px))))
        // 这里复用同一表达式，让本插件的滚动区【刚好装进】宿主面板，
        // 从而只出现【一条】滚动条（宿主的 .options 不会再有内容可滚）。
        // --dsh-frame-overlay-top 由宿主在 html 上按平台注入；缺失时回落 24px。
        '--eng-opts-h:min(800px, calc(100vh - 2 * max(24px, var(--dsh-frame-overlay-top, 24px))));' +
        // 展开宽度严格落在 350~450px（用户要求），不再随视口缩到 300
        // 【布局 v9 · 3:1 比例】主区 75% / 面板 25%（按用户要求）
        // 面板宽度 = (视口 - 左导航) × 25%，运行时由 JS 精确写入；
        // 这里给保守初值，JS 会覆盖。
        '--eng-pane:40%;' +
        '--eng-pane-max:40%;' +
        // 主区域最低阅读宽度：低于此值时优先保证主区可读
        '--eng-main-min:520px;' +
      '}',
      // 主内容容器：允许收缩（min-width:0 是 flex/grid 子项能收缩的前提）
      'body.' + DOCK_CLASS + ' div[style*="grid-template-columns"]{' +
        'min-width:0;' +
      '}',
      // ══ 【布局 v4】右侧面板：默认折叠 + 平滑展开 + 挤压主区域 ═════════
      // 用户明确要求的三条：
      //   ① 默认只在右边缘留一个漂亮的小标签，点击才展开；
      //   ② 展开时作为 Flex 侧边栏【挤压】主区域，绝不覆盖；
      //   ③ 展开/收起带平滑过渡动画。
      //
      // 【布局 v11 · 最终】面板 = 第 3 列的文档流子项（绝对无 fixed/absolute）。
      // grid-column:3 把面板钉进宿主 grid 的第三列，宽度由列宽（--eng-pane）
      // 决定 —— 列开则面板在，列合则面板随列宽 0 消失，物理上不可能覆盖中间列。
      '.eng-console{' +
        // 背景交给 DSH：面板本身不再绘制底色，直接透出宿主主题 / 壁纸。
        'background:transparent;' +
        'border-left:1px solid var(--dsw-alias-border-l2,#d8dee9);box-sizing:border-box;' +
        'color:var(--dsw-alias-label-primary,#0f172a);' +
        'display:flex;flex-direction:row;font-size:12px;' +
        'position:relative;' +                       // 文档流（无 fixed/absolute）
        'grid-column:3;grid-row:1;' +                // 钉进宿主 grid 第 3 列
        'width:100%;min-width:0;max-width:100%;' +   // 宽度=列宽
        'height:100%;overflow:hidden;' +
        'opacity:1;' +
        'transition:opacity .2s ease' +
      '}' +
      // 收起态：面板随第三列一起归零（列宽 0 + 自身透明）
      '.eng-console.collapsed{' +
        'opacity:0;pointer-events:none;' +
      '}' +
      // ── 【让位时隐藏面板本体】─────────────────────────────────────────
      // 用【元素自身的类】而不是 body 上的类来表达"让位"。
      //   原因：让位时我们已把 DOCK_CLASS 整个摘掉（避免污染宿主层叠），
      //   若这条规则仍写成 `body.dsh-eng-dock:not(.eng-pane-open) …`，
      //   摘掉类之后它就【不再匹配】→ 面板反而暴露出来覆盖主区域。
      //   用 .yielded（由 React 直接按 yieldToHost 打上）最可靠：
      //   状态与渲染同源，不依赖任何 body 类。
      '.eng-console.yielded{' +
        'display:none !important;' +
      '}' +
      // ── 【问题4·开启侧】嵌入模式（渲染在官方右列 tab 内）───────────────
      // 此时容器由官方提供，因此【取消 grid 定位】改为填满父容器，
      //   否则 grid-column:3 / grid-row:1 会把面板摆到宿主 grid 的错误位置。
      '.eng-console.embedded{' +
        'grid-column:auto;grid-row:auto;' +
        'height:100%;width:100%;' +
        'border-left:none;' +
      '}' +
      // （收起态样式见上方 .eng-console.collapsed：transform 位移出场）
      // 【布局 v3】不再需要 padding 让位 —— 面板已是流内子项，
      // 位置由宿主的 flex/grid 布局自然分配，主区域自动收缩。
      // 这里只保证主区域子项可收缩（min-width:0 是收缩的前提）。
      'body.' + DOCK_CLASS + ' div[style*="grid-template-columns"]>*{' +
        'min-width:0;' +
      '}',
      // ── 目录（次级导航）：浅底、窄、安静，不与正文抢视觉 ──────────────
      '.eng-tree{background:transparent;' +
        'border-right:1px solid var(--dsw-alias-border-l2,#e5e7eb);box-sizing:border-box;' +
        // ── 【自适应】频道列宽度不再写死 168px ──────────────────────────
        //   现场：168px 里要塞「状态点 + 折叠箭头 + 层级徽标 + 标签 + 状态」，
        //   连只有一级的「结构件房间：底盘/轮毂/…」都被截成「结构件房间：底..」，
        //   二级/三级更是只剩「总装干涉...」。
        //   改为：宽度 = clamp(190px, 面板宽 × 42%, 300px)，由 JS 写 --eng-tree-w；
        //   变量缺失时回落到 clamp() 自身的响应式值（纯 CSS 也能自适应）。
        'display:flex;flex:0 0 var(--eng-tree-w, clamp(190px, 42%, 300px));' +
        'flex-direction:column;height:100%;min-width:0;overflow:hidden;' +
        // ★ 容器查询的锚点：让内部 @container engtree (...) 按【本列宽度】生效
        'container-type:inline-size;container-name:engtree}',
      '.eng-tree-cap{' +
        'align-items:center;border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);' +
        'color:var(--dsw-alias-label-secondary,#475569);display:flex;flex:none;' +
        'font-size:11.5px;font-weight:700;gap:6px;justify-content:space-between;' +
        'letter-spacing:.04em;padding:11px 10px}' +
      '.eng-tree-cap-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.eng-tree-cap-n{' +
        'background:var(--dsw-alias-bg-layer-3,rgba(15,23,42,.08));border-radius:999px;' +
        'flex:none;font-size:10px;font-weight:700;padding:1px 6px' +
      '}' +
      // ── 子代理列表 = 左列【上半区】──────────────────────────────────
      // 用户要求：零件表/子代理表「要往下滑动，自适应」。
      // 现在左列拆成「列表(上) + 压缩历史(下)」，因此这里改成 flex:1 1 auto：
      //   列表吃掉剩余高度并在自己内部滚动，绝不会把下面的压缩历史挤出去。
      // 【布局 v12】左列 = 目录 50% / 零件表 50%（下方 .eng-lower 用 flex:1 1 50%）。
      '.eng-tree-list{display:flex;flex:1 1 50%;flex-direction:column;gap:4px;' +
        'min-height:0;overflow-y:auto;padding:7px}',
      // 目录条目：默认透明（不抢眼），选中才实心高亮 —— 一眼看出"当前在看谁"
      '.eng-node{align-items:center;background:transparent;border:1px solid transparent;' +
        'border-radius:8px;box-sizing:border-box;color:var(--dsw-alias-label-secondary,#475569);' +
        'cursor:pointer;display:flex;font-family:inherit;font-size:12px;font-weight:600;' +
        'gap:7px;padding:8px 9px;text-align:left;width:100%}' +
      '.eng-node:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.06))}' +
      '.eng-node.on{' +
        'background:var(--dsw-alias-state-business-tertiary,#eef2ff);' +
        'border-color:var(--dsw-alias-state-business-primary,#2563eb);' +
        'color:var(--dsw-alias-label-primary-bluish,#3730a3)}',
      // ── 【子代理层级】缩进 / 折叠三角 / 层级徽标 / 不可读分支 ─────────────
      '.eng-node-wrap{display:flex;align-items:center;gap:2px;width:100%;min-width:0}',
      // ── 【层级缩进自适应】每级 14px 太吃宽度（3 级就吃掉 42px）──────
      //   通道列只有 190~300px，缩进必须克制：第 2 级 10px，之后每级 6px。
      //   具体 padding 由 JS 按 depth 内联写（见 nodes 渲染），这里只兜底。
      '.eng-node-wrap>.eng-node{flex:1;min-width:0}',
      '.eng-node-wrap.lv{position:relative}',
      '.eng-node-wrap.lv::before{' +
        'content:"";position:absolute;left:6px;top:2px;bottom:2px;width:1px;' +
        'background:var(--dsw-alias-border-l2,#e5e7eb)' +
      '}',
      '.eng-node-tw{background:transparent;border:none;color:var(--dsw-alias-label-tertiary,#8b95a3);' +
        'cursor:pointer;flex:none;font-size:10px;line-height:1;padding:2px;width:14px;text-align:center}',
      '.eng-node-tw:hover{color:var(--dsw-alias-label-primary,#0f172a)}',
      '.eng-node-tw.ph{visibility:hidden}',
      '.eng-lv{background:var(--dsw-alias-bg-layer-3,rgba(15,23,42,.08));border-radius:4px;' +
        'flex:none;font-size:9px;font-weight:700;letter-spacing:.02em;padding:0 4px;opacity:.8}',
      '.eng-dot.diag{background:#f59e0b}',
      '.eng-node.diag{opacity:.75}',
      '.eng-dot{border-radius:50%;flex:none;height:8px;width:8px;background:#94a3b8}',
      '.eng-dot.run{background:#16a34a;animation:eng-pulse 1.3s ease-in-out infinite}',
      '.eng-dot.done{background:#0ea5e9}',
      '@keyframes eng-pulse{0%,100%{opacity:1}50%{opacity:.25}}',
      '.eng-node-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.eng-node-state{flex:none;font-size:10px;opacity:.75}',
      // ── 【真·自适应：容器查询】按【频道列自身宽度】收敛，不依赖 JS 计算 ──
      //   为什么用 @container 而不是 @media：
      //     · @media 看的是【窗口】宽度，而频道列宽度取决于面板占比（40→46%），
      //       窗口很宽但面板窄时它判断不出来；
      //     · @container 直接量 .eng-tree 自己的内容盒，拖窗口、缩放、
      //       换分辨率都自动重算，零 JS、零重排抖动。
      //   三档收敛（按需隐藏最不重要的信息，标签永远优先）：
      //     < 240px  → 隐藏「未运行/运行中」文字（圆点已表达同样语义）
      //     < 210px  → 再隐藏层级徽标 L2/L3
      //     < 180px  → 再压掉折叠箭头的占位宽度
      '@container engtree (max-width:240px){' +
        '.eng-node-state{display:none}' +
      '}',
      '@container engtree (max-width:210px){' +
        '.eng-lv{display:none}' +
      '}',
      '@container engtree (max-width:180px){' +
        '.eng-node-tw{width:10px;padding:0}' +
      '}',
      '.eng-detail{background:transparent;box-sizing:border-box;display:flex;flex:1 1 0;flex-direction:column;' +
        'height:100%;min-width:0;overflow:hidden}' +
      // ── 【右列页签】详情区 = 「实时流程」+「压缩历史」两页（布局 v12）─────
      // 用户要求：左列选中哪个子代理，右列就展示"那个子代理的流程"与
      //   "那个子代理的压缩历史"。因此两页共用同一个选中项，切换只换内容。
      // 页签条常驻（不随内容滚走），页签体自成一列滚动容器。
      '.eng-dtabs{background:transparent;' +
        'border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);' +
        'display:flex;flex:none;gap:2px;padding:6px 10px 0;overflow-x:auto}' +
      '.eng-dtab{background:transparent;border:1px solid transparent;border-bottom:none;' +
        'border-radius:7px 7px 0 0;color:var(--dsw-alias-label-tertiary,#8b95a3);' +
        'cursor:pointer;font-family:inherit;font-size:11.5px;font-weight:600;' +
        'line-height:1.5;padding:5px 11px;white-space:nowrap}' +
      '.eng-dtab:hover{color:var(--dsw-alias-label-secondary,#475569);' +
        'background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.05))}' +
      '.eng-dtab.on{background:var(--dsw-alias-state-business-tertiary,#eef2ff);' +
        'border-color:var(--dsw-alias-border-l2,#e5e7eb);' +
        'color:var(--dsw-alias-state-business-primary,#2563eb)}' +
      '.eng-dtab-n{background:var(--dsw-alias-bg-layer-3,rgba(15,23,42,.08));border-radius:999px;' +
        'font-size:9.5px;font-weight:700;margin-left:5px;padding:0 5px}' +
      '.eng-dtabs-body{display:flex;flex:1 1 auto;flex-direction:column;min-height:0;overflow:hidden}' +
      '.eng-dtabs-body>.eng-log{flex:1 1 auto;min-height:0;overflow-y:auto}' +
      // ── 【背景 · 2026-11-07】页签条不再自带深色底 ─────────────────────
      // 踩过的坑：这里原本【没包在 @media 里】，于是无论浅色还是深色主题，
      //   .eng-dtabs 都被钉成 #1b1e24 —— 用户截图里右列出现整块黑底、
      //   页签条和下面的内容全是黑的，正是这条造成的。
      // 现在：页签条一律透明（父容器 .eng-detail 的白底透上来），
      //   只保留"选中页签"的浅蓝底作为状态色。
      // ── 详情标题栏：两行结构（名称+状态 / 副标题摘要）───────────────
      '.eng-head{' +
        'background:transparent;' +
        'border-bottom:1px solid var(--dsw-alias-border-l2,#e5e7eb);' +
        'display:flex;flex:none;flex-direction:column;gap:3px;' +
        'padding:11px 12px 10px;position:relative' +
      '}' +
      // 右侧新增「停止」按钮（约 56px）+ 折叠按钮，标题与标签给它们让出位置。
      '.eng-head-main{align-items:center;display:flex;gap:7px;min-width:0;padding-right:128px}' +
      '.eng-name{' +
        'color:var(--dsw-alias-label-primary,#0f172a);flex:1;font-size:13.5px;' +
        'font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;' +
        'white-space:nowrap' +
      '}' +
      '.eng-head-sub{' +
        'color:var(--dsw-alias-label-tertiary,#94a3b8);font-size:11px;' +
        'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' +
      '}' +
      '.eng-head .eng-collapse{position:absolute;right:10px;top:12px}' +
      '.eng-tag{' +
        'background:var(--dsw-alias-bg-layer-3,rgba(15,23,42,.07));border-radius:5px;' +
        'color:var(--dsw-alias-label-secondary,#475569);flex:none;font-size:10px;' +
        'font-weight:700;padding:2px 7px;white-space:nowrap' +
      '}' +
      '.eng-tag.quiet{opacity:.72}' +
      '.eng-tag.run{background:#16a34a;color:#fff}' +
      '.eng-tag.done{background:#0ea5e9;color:#fff}',
      // ══ 【2026-12-18】子代理面板新增：报错/重试/提示/用户消息 + 停止键 + 输入框 ══
      // 报错与重试：红色左边条 + 淡红卡片（浅色主题），深色主题在下方 @media 里覆写。
      '.eng-evt-retry{border-left-color:#f59e0b}' +
      '.eng-evt-notice{border-left-color:#94a3b8}' +
      '.eng-evt-user{border-left-color:#8b5cf6}' +
      '.eng-notice-card{color:var(--dsw-alias-label-secondary,#475569);font-size:12px;' +
        'line-height:1.6;padding:4px 0}' +
      '.eng-user-msg{background:rgba(139,92,246,.10);border:1px solid rgba(139,92,246,.28);' +
        'border-radius:10px;color:var(--dsw-alias-label-primary,#1e293b);font-size:12.5px;' +
        'line-height:1.65;padding:7px 10px;white-space:pre-wrap;overflow-wrap:anywhere}' +
      // 停止按钮：放在标题栏右侧（折叠按钮左边），只在有选中子代理时出现；运行中红色高亮。
      '.eng-head-actions{align-items:center;display:flex;gap:6px;position:absolute;right:10px;top:10px}' +
      '.eng-head-actions .eng-collapse{position:static}' +
      '.eng-stop-btn{align-items:center;background:rgba(220,38,38,.10);border:1px solid rgba(220,38,38,.45);' +
        'border-radius:6px;color:#b91c1c;cursor:pointer;display:inline-flex;flex:none;font-size:11.5px;' +
        'font-weight:700;gap:3px;height:26px;padding:0 9px;white-space:nowrap}' +
      '.eng-stop-btn:hover:not(:disabled){background:rgba(220,38,38,.20);border-color:#dc2626}' +
      '.eng-stop-btn:disabled{opacity:.45;cursor:not-allowed}' +
      '.eng-stop-btn.stopping{opacity:.7}' +
      // 输入框区域：贴在右列底部，背景透明（沿用宿主背景）。
      '.eng-compose{display:flex;flex:none;flex-wrap:wrap;gap:6px;padding:8px 12px 10px;' +
        'border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb);align-items:flex-end}' +
      '.eng-compose-in{background:rgba(255,255,255,.72);border:1px solid var(--dsw-alias-border-l2,#cbd5e1);' +
        'border-radius:8px;box-sizing:border-box;color:var(--dsw-alias-label-primary,#0f172a);' +
        'flex:1 1 auto;font:inherit;font-size:12.5px;line-height:1.5;min-height:32px;max-height:120px;' +
        'min-width:0;padding:6px 9px;resize:vertical}' +
      '.eng-compose-in::placeholder{color:var(--dsw-alias-label-tertiary,#94a3b8)}' +
      '.eng-compose-in:focus{outline:2px solid rgba(99,102,241,.45);border-color:#6366f1}' +
      '.eng-compose-in:disabled{opacity:.55}' +
      '.eng-compose-send{background:#4f46e5;border:1px solid #4f46e5;border-radius:8px;color:#fff;' +
        'cursor:pointer;flex:none;font:inherit;font-size:12px;font-weight:700;height:32px;padding:0 12px;white-space:nowrap}' +
      '.eng-compose-send:hover:not(:disabled){background:#4338ca}' +
      '.eng-compose-send:disabled{background:#a5b4fc;border-color:#a5b4fc;cursor:default}' +
      '.eng-compose-msg{flex:1 1 100%;font-size:11px;line-height:1.45;min-width:0;overflow-wrap:anywhere}' +
      '.eng-compose-msg.ok{color:#15803d}' +
      '.eng-compose-msg.err{color:#b91c1c}' +
      '.eng-compose-msg.info{color:var(--dsw-alias-label-tertiary,#64748b)}' +
      '.eng-x{background:#fff;border:1px solid #cbd5e1;border-radius:6px;color:#475569;cursor:pointer;flex:none;font-size:13px;font-weight:700;height:24px;line-height:1;width:24px}',
      '.eng-x:hover{background:#e2e8f0}',
      // ── 【排版优化】日志区：舒适的行高/字号 + 强制换行，避免"堆砌代码块"感 ──
      // ── 【UI 美化】深色模式补齐 ─────────────────────────────────────
      // 原来只有少量规则带 --dsw-alias token，大量硬编码浅色值在暗色主题下
      //   会刺眼（纯白底 + 深灰字）。这里统一给出暗色覆盖。
      '@media(prefers-color-scheme:dark){' +
        '.eng-bubble.sys{background:rgba(255,255,255,.06);color:#cbd5e1}' +
        '.eng-tool-card{background:rgba(14,165,233,.10);border-color:rgba(14,165,233,.32)}' +
        '.eng-tool-card-h{color:#7dd3fc}' +
        '.eng-tool-card-b{background:#1c2128;border-top-color:rgba(14,165,233,.3);color:#cbd5e1}' +
        '.eng-err-card{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.42);color:#fca5a5}' +
        '.eng-notice-card{color:#94a3b8}' +
        '.eng-user-msg{background:rgba(139,92,246,.16);border-color:rgba(139,92,246,.38);color:#e5e7eb}' +
        '.eng-stop-btn{background:rgba(239,68,68,.16);border-color:rgba(239,68,68,.45);color:#fca5a5}' +
        '.eng-stop-btn:hover:not(:disabled){background:rgba(239,68,68,.28);border-color:#ef4444}' +
        '.eng-compose{border-top-color:#33383f}' +
        '.eng-compose-in{background:rgba(17,24,39,.55);border-color:#3a4048;color:#e5e7eb}' +
        '.eng-compose-in::placeholder{color:#8b95a3}' +
        '.eng-compose-msg.ok{color:#4ade80}' +
        '.eng-compose-msg.err{color:#fca5a5}' +
        '.eng-compose-msg.info{color:#94a3b8}' +
        '.eng-md-pre{background:rgba(255,255,255,.07)}' +
        '.eng-md-code{background:rgba(37,99,235,.22)}' +
      '}',
      // ══ 【UI 美化】子代理面板 · 阅读区 ══════════════════════════════════
      // 用户反馈：自带面板"很乱，根本看不来啥"。这里按"时间轴 + 卡片"重排：
      //   · 每条事件 = 一个 .eng-evt（左侧色条区分类型，标题行有图标+标签）；
      //   · 日志区加大留白与行高，长段落不再挤成一坨；
      //   · 全部改用 --dsw-alias-* 语义 token，自动跟随亮/暗主题。
      '.eng-log{' +
        // ── 【自适应·居中】详情内容限宽并居中（用户要求「其他的偏中间一点」）──
        //   面板变宽后，若正文仍从最左排到最右，长行会显得散。
        //   用 max-width + margin auto 让日志列在自己的栏里居中；
        //   窄屏时 max-width 不起作用，自动退回全宽。
        '--eng-log-max:min(100%, 900px);' +
        'display:flex;flex:1;flex-direction:column;gap:10px;' +
        'font-size:12.5px;letter-spacing:.01em;line-height:1.72;' +
        'min-height:0;overflow-wrap:break-word;overflow-x:hidden;' +
        'overflow-y:auto;padding:14px 14px 22px;word-break:break-word' +
      '}' +
      '.eng-log p,.eng-log div{overflow-wrap:break-word;word-break:break-word;max-width:100%}',
      // 详情正文居中：内容列限宽后左右留白，长行不会一路顶到面板边缘
      '.eng-log>*{width:100%;max-width:var(--eng-log-max);margin-left:auto;margin-right:auto}' +
      '.eng-log *{box-sizing:border-box}' +
      '.eng-note{' +
        'color:var(--dsw-alias-label-tertiary,#94a3b8);font-size:12px;' +
        'padding:22px 14px;text-align:center' +
      '}' +

      // ── 事件条目：时间轴卡片 ───────────────────────────────────────
      '.eng-evt{' +
        'border-left:3px solid var(--dsw-alias-border-l2,#e2e8f0);' +
        'display:flex;flex-direction:column;gap:4px;' +
        'min-width:0;padding:1px 0 1px 10px' +
      '}' +
      // 【本次改动】标题行变成折叠开关：鼠标手势 + 悬停反馈 + 箭头
      '.eng-evt-hd{align-items:center;cursor:pointer;display:flex;gap:5px;' +
        'min-height:16px;outline:none;user-select:none}' +
      '.eng-evt-hd:hover .eng-evt-label{color:var(--dsw-alias-state-business-primary,#3b82f6)}' +
      '.eng-evt-caret{color:var(--dsw-alias-label-tertiary,#94a3b8);flex:none;font-size:10px;opacity:.75}' +
      // 【本次改动】收起态的一行摘要：灰、单行、省略号，不抢标题
      '.eng-evt-peek{' +
        'color:var(--dsw-alias-label-tertiary,#94a3b8);flex:1 1 auto;font-size:10.5px;' +
        'font-weight:400;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' +
      '}' +
      // 折叠态：只留标题行，正文不渲染（DOM 也一起移除，长日志更省内存）
      '.eng-evt.collapsed{padding-bottom:0}' +
      '.eng-evt-ico{flex:none;font-size:11px;line-height:1;opacity:.9}' +
      '.eng-evt-label{' +
        'color:var(--dsw-alias-label-tertiary,#94a3b8);flex:none;' +
        'font-size:10.5px;font-weight:700;letter-spacing:.04em' +
      '}' +
      '.eng-evt-bd{min-width:0}' +
      // 颜色语义：思考=灰 / 输出=蓝 / 命令=青 / 结果=石板 / 报错=红 / 提问=紫
      '.eng-evt-think{border-left-color:var(--dsw-alias-border-l2,#cbd5e1)}' +
      '.eng-evt-text{border-left-color:var(--dsw-alias-state-business-primary,#3b82f6)}' +
      '.eng-evt-tool{border-left-color:#0ea5e9}' +
      '.eng-evt-result{border-left-color:#94a3b8}' +
      '.eng-evt-error{border-left-color:#ef4444}' +
      '.eng-evt-ask{border-left-color:#8b5cf6}' +

      // ── 输出气泡（助手正文）：不再是蓝底方块，改为干净的文档流 ───────
      // 大段正文套气泡只会显得闷；这里让它读起来像文档：无底色、大行高。
      '.eng-bubble{' +
        'color:var(--dsw-alias-label-primary,#1e293b);font-size:12.5px;' +
        'line-height:1.78;max-width:100%;overflow-wrap:anywhere;' +
        'padding:0;white-space:normal;word-break:break-word' +
      '}' +
      '.eng-bubble.sys{' +
        'background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.04));' +
        'border-radius:8px;color:var(--dsw-alias-label-secondary,#475569);' +
        'font-family:ui-monospace,SFMono-Regular,Consolas,monospace;' +
        'font-size:11.5px;line-height:1.6;overflow:auto;' +
        'padding:8px 10px;white-space:pre-wrap' +
      '}' +
      // 【本次改动】结果块默认收起时也可能很长；展开后给一个更宽松的上限，
      //   避免"点开了却只看到一小截"。超过仍在块内滚动，不撑破面板。
      '.eng-bubble.sys{max-height:min(52vh,520px)}' +

      // ── 思考框：弱化但不消失 ───────────────────────────────────────
      '.eng-think{' +
        'color:var(--dsw-alias-label-tertiary,#7a8699);font-size:12px;' +
        'font-style:normal;line-height:1.7;max-width:100%;' +
        'overflow-wrap:anywhere;text-align:left;white-space:pre-wrap;' +
        'word-break:break-word' +
      '}' +

      // ── 工具卡：一行标题 + 可展开参数 ─────────────────────────────
      '.eng-tool-card{' +
        'background:var(--dsw-alias-bg-layer-2,rgba(14,165,233,.06));' +
        'border:1px solid var(--dsw-alias-border-l2,#bae6fd);border-radius:8px;' +
        'max-width:100%;min-width:0;overflow:hidden' +
      '}' +
      '.eng-tool-card-h{' +
        'align-items:center;color:#0369a1;cursor:pointer;display:flex;' +
        'font-size:11.5px;font-weight:600;gap:6px;padding:7px 10px;' +
        'user-select:none' +
      '}' +
      '.eng-tool-card-h:hover{background:rgba(14,165,233,.10)}' +
      '.eng-tool-txt{' +
        'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' +
      '}' +
      '.eng-tool-caret{flex:none;font-size:10px;opacity:.55}' +
      '.eng-tool-card-b{' +
        'background:var(--dsw-alias-bg-layer-1,#fff);border-top:1px solid rgba(14,165,233,.25);' +
        'color:var(--dsw-alias-label-secondary,#334155);' +
        'font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;' +
        'max-height:220px;max-width:100%;overflow:auto;overflow-wrap:anywhere;' +
        'padding:8px 10px;white-space:pre-wrap;word-break:break-word' +
      '}' +

      // ── 错误卡 ────────────────────────────────────────────────────
      '.eng-err-card{' +
        'align-items:flex-start;background:var(--dsw-alias-state-error-tertiary,#fef2f2);' +
        'border:1px solid var(--dsw-alias-state-error-primary,#fca5a5);' +
        'border-radius:8px;color:#991b1b;display:flex;font-size:11.5px;gap:7px;' +
        'line-height:1.55;max-width:100%;min-width:0;overflow-wrap:anywhere;' +
        'padding:8px 10px;word-break:break-word' +
      '}' +
      '.eng-err-card>*{min-width:0;overflow-wrap:anywhere}' +
      '.eng-err-ico{flex:none}' +
      // ── 交互式提问卡（小弹窗） ───────────────────────────────
      '.eng-ask{background:#fff;border:1px solid #c7d2fe;border-radius:12px;box-shadow:0 2px 10px rgba(30,64,175,.10);margin:0 0 11px;overflow:hidden}',
      '.eng-ask-hd{align-items:center;background:linear-gradient(180deg,#eef2ff,#e0e7ff);border-bottom:1px solid #c7d2fe;color:#3730a3;display:flex;font-size:12px;font-weight:700;gap:6px;padding:8px 11px}',
      '.eng-ask-q{color:#334155;font-size:12px;line-height:1.55;padding:9px 11px 2px}',
      '.eng-ask-qh{color:#1e293b;font-weight:700}',
      '.eng-ask-opts{display:flex;flex-direction:column;gap:5px;padding:7px 11px 3px}',
      '.eng-opt{align-items:flex-start;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;cursor:pointer;display:flex;gap:8px;padding:7px 10px;text-align:left;width:100%;box-sizing:border-box}',
      '.eng-opt:hover{background:#eef2ff;border-color:#c7d2fe}',
      '.eng-opt.on{background:#eef2ff;border-color:#6366f1;box-shadow:inset 0 0 0 1px #6366f1}',
      '.eng-opt-mark{border:1.5px solid #94a3b8;flex:none;height:13px;margin-top:1px;width:13px;box-sizing:border-box;background:#fff}',
      '.eng-opt-mark.radio{border-radius:50%}',
      '.eng-opt-mark.box{border-radius:3px}',
      '.eng-opt.on .eng-opt-mark{background:#4f46e5;border-color:#4f46e5}',
      '.eng-opt-txt{flex:1;min-width:0}',
      '.eng-opt-label{color:#1e293b;font-size:11.5px;font-weight:600;line-height:1.4}',
      '.eng-opt-desc{color:#64748b;font-size:10.5px;line-height:1.4;margin-top:2px}',
      '.eng-ask-ft{align-items:center;border-top:1px solid #e2e8f0;display:flex;gap:8px;margin-top:8px;padding:8px 11px}',
      '.eng-ask-state{flex:1;font-size:11px;line-height:1.4;min-width:0}',
      '.eng-ask-state.ok{color:#15803d}',
      '.eng-ask-state.err{color:#b91c1c}',
      '.eng-ask-btn{background:#4f46e5;border:1px solid #4f46e5;border-radius:7px;color:#fff;cursor:pointer;flex:none;font-size:11.5px;font-weight:600;padding:5px 14px}',
      '.eng-ask-btn:hover{background:#4338ca}',
      '.eng-ask-btn:disabled{background:#c7d2fe;border-color:#c7d2fe;cursor:default}',
      // ══ 【PhaseB·第2项】确认卡片表格化 ═════════════════════════════════
      // 用户反馈：步步确认时选项密密麻麻，需要更清爽的排版。
      // 方案：选项改为【表格行】布局（序号 | 单选标记 | 文案 | 说明），
      //   行距与分隔线让信息分层。
      '.eng-ask-tbl{background:#fff;border:1px solid #e2e8f0;border-radius:8px;margin:7px 11px 3px;overflow:hidden}',
      '.eng-ask-tr{align-items:center;background:#fff;border-top:1px solid #f1f5f9;cursor:pointer;display:flex;gap:9px;padding:8px 10px;text-align:left;width:100%;box-sizing:border-box;transition:background .12s}',
      '.eng-ask-tr:first-child{border-top:none}',
      '.eng-ask-tr:hover{background:#f8fafc}',
      '.eng-ask-tr.on{background:#eef2ff;box-shadow:inset 3px 0 0 #6366f1}',
      '.eng-ask-td-no{color:#94a3b8;flex:none;font-size:10.5px;font-weight:700;min-width:15px;text-align:right}',
      '.eng-ask-td-mark{border:1.5px solid #94a3b8;flex:none;height:13px;width:13px;box-sizing:border-box;background:#fff}',
      '.eng-ask-td-mark.radio{border-radius:50%}',
      '.eng-ask-td-mark.box{border-radius:3px}',
      '.eng-ask-tr.on .eng-ask-td-mark{background:#4f46e5;border-color:#4f46e5}',
      '.eng-ask-td-txt{flex:1;min-width:0}',
      '.eng-ask-td-label{color:#1e293b;font-size:11.5px;font-weight:600;line-height:1.4}',
      '.eng-ask-td-desc{color:#64748b;font-size:10.5px;line-height:1.4;margin-top:2px}',
      '.eng-ask-td-tag{background:#e0e7ff;border-radius:5px;color:#4338ca;flex:none;font-size:9.5px;font-weight:700;padding:2px 6px}', +
      // 【本次改动】「推荐」徽标：比「默认」更醒目
      '.eng-ask-td-tag.rec{background:#dcfce7;color:#15803d;border:1px solid #86efac}',
      '.eng-ask-tr.on .eng-ask-td-tag{background:#4f46e5;color:#fff}',
                                    // ══ 【问题1 修复】主对话原生问答卡片 —— 表格化增强 ══════════════════
      // 背景：主对话的问答 UI 由 DSH 官方包 @deepseek-ai/dsh-client-ui-user-questions
      //   渲染在 conversation.composer 插槽，【不由本插件渲染】。
      //   它本身已有结构化 DOM（number/optionLabel/description/badge），
      //   但默认样式把 label 与 description 挤在同一行，视觉上"密密麻麻"。
      //
      // 方案：用【属性选择器】做样式增强 —— 而非改官方包代码。
      //   为什么用 [class*="_option"] 而不是硬编码类名：
      //     官方用的是 CSS Module 哈希类名（如 Mbwy4a_option），
      //     哈希随包版本变化，硬编码会在升级后失效；
      //     部分匹配（*="_option"）跨版本稳定。
      //   仅作用于【工程模式】会话（body.dsh-eng-dock / .eng-qc-scope）。
      '@keyframes eng-qc-pulse{0%,100%{opacity:1}50%{opacity:.45}}',
      // 卡片整体：更清晰的边框与留白
      'body.' + ENG_MODE_CLASS + ' [class*="_card"]:has([class*="_options"]){border-radius:12px}',
      // ═══ 选项表格化（真·表格布局）═══════════════════════════════════
      // 目标：把「序号 | 选项文字 | 说明」排成规整的表格三列，
      //   序号列固定宽度、选项名列左对齐、说明列独占第二行缩进。
      // 实现要点：原生 DOM 是 optionCopy > optionLine > (label, badge, desc)，
      //   label 与 description 是【同级 flex 子项】所以原本挤在一行；
      //   这里把 optionLine 改成【两行网格】，让说明强制换到第二行。

      // ① 表格外框：整体圆角 + 细边框，形成"表"的观感
      'body.' + ENG_MODE_CLASS + ' [class*="_options"]{' +
        'background:#fff!important;border:1px solid #e2e8f0!important;' +
        'border-radius:10px!important;display:flex!important;' +
        'flex-direction:column!important;gap:0!important;overflow:hidden!important}',

      // ② 每个选项 = 一个表格行（行间分隔线）
      'body.' + ENG_MODE_CLASS + ' [class*="_options"]>[class*="_option"]{' +
        'align-items:flex-start!important;background:transparent!important;' +
        'border:none!important;border-top:1px solid #eef2f7!important;' +
        'border-radius:0!important;display:flex!important;gap:10px!important;' +
        'min-height:40px!important;padding:10px 12px!important;' +
        'text-align:left!important;width:100%!important;box-sizing:border-box!important;' +
        'transition:background .12s ease!important}',
      'body.' + ENG_MODE_CLASS + ' [class*="_options"]>[class*="_option"]:first-child{border-top:none!important}',
      'body.' + ENG_MODE_CLASS + ' [class*="_options"]>[class*="_option"]:hover{background:#f8fafc!important}',

      // ③ 第一列：序号（固定宽度 + 等宽数字 + 垂直居中于首行）
      'body.' + ENG_MODE_CLASS + ' [class*="_option"]>[class*="_number"]{' +
        'color:#94a3b8!important;flex:0 0 20px!important;font-size:11px!important;' +
        'font-variant-numeric:tabular-nums!important;font-weight:700!important;' +
        'line-height:1.5!important;padding-top:1px!important;text-align:right!important}',
      // 多选时用勾选框占同一列宽，保证单选/多选两种模式列对齐
      'body.' + ENG_MODE_CLASS + ' [class*="_option"]>[class*="_checkbox"]{' +
        'align-items:center!important;display:inline-flex!important;' +
        'flex:0 0 20px!important;justify-content:center!important;margin-top:1px!important}',

      // ④ 第二列：内容区（占满剩余宽度）
      'body.' + ENG_MODE_CLASS + ' [class*="_option"] [class*="_optionCopy"]{' +
        'display:block!important;flex:1 1 auto!important;min-width:0!important}' +

      // ⑤ 关键：optionLine 改为【纵向两行】——
      //    第一行 = 选项名（+推荐徽标），第二行 = 说明文字。
      //    原先是 flex-row + wrap，所以 label 与 desc 会挤在一行。
      'body.' + ENG_MODE_CLASS + ' [class*="_option"] [class*="_optionLine"]{' +
        'display:flex!important;flex-direction:column!important;' +
        'align-items:flex-start!important;flex-wrap:nowrap!important;gap:2px!important}' +

      // ⑥ 选项名：加粗、深色，作为表格主内容
      'body.' + ENG_MODE_CLASS + ' [class*="_option"] [class*="_optionLabel"]{' +
        'color:#1e293b!important;font-weight:600!important;' +
        'font-size:12.5px!important;line-height:1.45!important;' +
        'display:block!important;width:100%!important}',
      // ⑦ 说明文字：独立第二行、灰色小字（表格的"副行"）
      'body.' + ENG_MODE_CLASS + ' [class*="_option"] [class*="_description"]{' +
        'color:#64748b!important;display:block!important;' +
        'flex:1 0 100%!important;font-size:11px!important;' +
        'line-height:1.5!important;margin-top:1px!important;width:100%!important}',
      // ⑧ 推荐徽标：跟在选项名后，不换行
      'body.' + ENG_MODE_CLASS + ' [class*="_option"] [class*="_badge"]{flex:none!important}',

      // ⑨ 选中态：左侧强调条 + 浅底，强化"当前行"
      'body.' + ENG_MODE_CLASS + ' [class*="_option"][aria-checked="true"]{' +
        'background:rgba(99,102,241,.08)!important;' +
        'box-shadow:inset 3px 0 0 #6366f1!important}' +
      'body.' + ENG_MODE_CLASS + ' [class*="_option"][aria-checked="true"] [class*="_number"]{color:#4f46e5!important}',
      // 进度指示（第 n / N 题）更醒目
      'body.' + ENG_MODE_CLASS + ' [class*="_progress"]{font-variant-numeric:tabular-nums!important;font-weight:600!important}',
      // ── 折叠开关（未闭合的工具结果等）────────────────────────
      '.eng-fold{color:#94a3b8;cursor:pointer;font-size:11px;margin:0 0 8px;padding:3px 0}',
      // ── 【问题4】设置页「工程模式」分区样式（浅色）──────────────
      '.eng-settings{background:transparent;color:var(--dsw-alias-label-primary,#1f2328);padding:8px 4px 12px}',
      '.eng-settings-hd{align-items:center;background:transparent;border:0;display:flex;gap:10px;margin-bottom:12px;padding:12px 14px}',
      '.eng-settings-ico{align-items:center;background:rgba(37,99,235,.12);border-radius:10px;display:flex;font-size:20px;height:36px;justify-content:center;line-height:1;width:36px}',
      '.eng-settings-title{font-size:16px;font-weight:700;letter-spacing:.01em}',
      '.eng-settings-sub{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:12px;margin-top:2px}',
      '.eng-settings-badge{background:rgba(37,99,235,.12);border:1px solid rgba(37,99,235,.18);border-radius:999px;color:#2563eb;font-size:10px;font-weight:700;letter-spacing:.06em;padding:4px 8px}',
      // ── 【需求1】头部右侧「模式说明 / 如何使用」按钮（同官方卡片脚部样式）──
      '.eng-settings-hd-txt{flex:1 1 auto;min-width:0}',
      '.eng-settings-hd-help{display:flex;gap:6px;flex:0 0 auto}',
      '.eng-help-btn{background:transparent;border:1px solid transparent;border-radius:6px;'
        + 'color:var(--dsw-alias-label-secondary,#5b6472);cursor:pointer;'
        + 'font-family:inherit;font-size:12px;line-height:1;padding:5px 8px;transition:background .12s}',
      '.eng-help-btn:hover{background:var(--dsw-alias-bg-hover,rgba(127,127,127,.12));'
        + 'color:var(--dsw-alias-label-primary,#1f2328)}',
      '.eng-help-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}',
      'dialog.eng-first-run{position:fixed;inset:0;margin:auto;padding:0;border:0;border-radius:14px;'
        + 'width:min(820px,94vw);height:min(580px,88vh);pointer-events:auto;'
        + 'background:var(--dsw-alias-bg-base,#fff);box-shadow:0 18px 64px rgba(0,0,0,.24);overflow:hidden}',
      '.dark dialog.eng-first-run{background:#1c1f24}',
      'dialog.eng-first-run::backdrop{background:rgba(15,23,42,.38)}',
      'dialog.eng-first-run .eng-guide-x{position:absolute;top:12px;right:12px;width:32px;height:32px}',
      // ── 【首次启动弹窗 · 两页向导】样式（沿用现有工程模式配色，深浅色均适配）──
      '.eng-fr{display:flex;flex-direction:column;height:100%;box-sizing:border-box;padding:18px 22px 14px;gap:10px;color:var(--dsw-alias-label-primary,#1f2328)}',
      '.eng-fr-hd{flex:none}',
      '.eng-fr-step{display:inline-block;font-size:11px;font-weight:600;letter-spacing:.04em;color:#2563eb;background:rgba(37,99,235,.1);border-radius:999px;padding:2px 10px;margin-bottom:6px}',
      '.eng-fr-title{font-size:18px;font-weight:700;line-height:1.35}',
      '.eng-fr-sub{font-size:12px;line-height:1.65;color:var(--dsw-alias-label-tertiary,#8b95a3);margin-top:4px}',
      '.eng-fr-body{flex:1 1 auto;min-height:0;overflow-y:auto;background:var(--dsw-alias-bg-layer-2,#f6f7f9);border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:10px;padding:12px 14px;font-size:12.5px;line-height:1.65}',
      '.eng-fr-list{display:flex;flex-direction:column;gap:4px}',
      '.eng-fr-item{align-items:flex-start;display:flex;gap:8px;padding:5px 0;border-top:1px dashed var(--dsw-alias-border-tertiary,rgba(148,163,184,.35))}',
      '.eng-fr-item:first-child{border-top:0;padding-top:0}',
      '.eng-fr-wait{align-items:center;display:flex;gap:8px;color:var(--dsw-alias-label-secondary,#5b6472);font-size:12.5px;line-height:1.7;padding:6px 2px}',
      '.eng-fr-err{color:#b91c1c;font-size:12.5px;line-height:1.7;padding:6px 2px;overflow-wrap:anywhere}',
      '.eng-fr-ok{color:#15803d;font-size:12.5px;font-weight:600;line-height:1.7;padding:6px 2px}',
      '.eng-fr-note{font-size:11.5px;line-height:1.65;color:#b45309;margin-top:8px}',
      '.eng-fr-note.err{color:#b91c1c}',
      '.eng-fr-spin{display:inline-block;width:14px;height:14px;flex:none;border-radius:50%;border:2px solid rgba(37,99,235,.25);border-top-color:#2563eb;animation:eng-fr-spin .8s linear infinite}',
      '@keyframes eng-fr-spin{to{transform:rotate(360deg)}}',
      '.eng-fr-card{display:flex;flex-direction:column;gap:4px;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:8px;padding:10px 12px;margin-bottom:10px}',
      '.eng-fr-card-name{font-size:13px;font-weight:700;margin-bottom:2px}',
      '.eng-fr-card-row{display:flex;gap:8px;font-size:11.5px;line-height:1.65}',
      '.eng-fr-card-row .k{flex:none;width:58px;color:var(--dsw-alias-label-tertiary,#8b95a3)}',
      '.eng-fr-card-row .v{flex:1;min-width:0;word-break:break-all}',
      '.eng-fr-ft{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:30px}',
      '.eng-fr-sum{flex:1;min-width:0;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8b95a3)}',
      '.eng-fr-acts{display:flex;gap:6px;flex:none;align-items:center}',
      // 弹窗内自绘按钮：宿主皮肤/暗色主题会覆盖 .eng-conn-btn 的底色（实测暗色下变白底白字），
      // 这里用独立类名 + 固定色 + !important，保证深浅色都清晰可读。
      '.eng-fr-btn{background:#2563eb!important;border:0!important;border-radius:7px!important;color:#fff!important;cursor:pointer;flex:none;font-family:inherit;font-size:12.5px;font-weight:600;line-height:1.4;padding:6px 16px!important;box-shadow:none!important;transition:opacity .15s ease}',
      '.eng-fr-btn:hover:not(:disabled){opacity:.88}',
      '.eng-fr-btn:disabled{opacity:.55;cursor:default}',
      '.eng-fr-btn.alt{background:#475569!important;color:#fff!important}',
      '.eng-fr-btn:disabled{opacity:.55;cursor:default}',
      // 失败详细诊断
      '.eng-fr-diag{margin-top:10px;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:8px;padding:9px 11px;font-size:11.5px;line-height:1.6}',
      '.eng-fr-diag-title{font-weight:700;font-size:12px;margin-bottom:4px;color:#b91c1c}',
      '.eng-fr-diag-detail{color:var(--dsw-alias-label-primary,#1f2328);word-break:break-word;white-space:pre-wrap;margin-bottom:6px}',
      '.eng-fr-diag-rows{display:flex;flex-direction:column;gap:2px}',
      '.eng-fr-diag-row{display:flex;gap:8px}',
      '.eng-fr-diag-row .k{flex:none;width:64px;color:var(--dsw-alias-label-tertiary,#8b95a3)}',
      '.eng-fr-diag-row .v{flex:1;min-width:0;word-break:break-all}',
      '.eng-fr-log{background:rgba(15,23,42,.06);border-radius:6px;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;line-height:1.55;margin:7px 0 0;max-height:150px;overflow:auto;padding:7px 9px;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary,#1f2328)}',
      '.eng-fr-diag-tip{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:11px;line-height:1.6;margin-top:6px}',
      '.eng-fr-sendmsg{font-size:11.5px;line-height:1.6;margin-top:8px;color:#15803d}',
      '.eng-fr-sendmsg.err{color:#b91c1c}',
      '.dark .eng-fr-diag{background:#1c1f24;border-color:#33383f}',
      '.dark .eng-fr-diag-detail,.dark .eng-fr-log{color:#e6e8eb}',
      '.dark .eng-fr-log{background:rgba(255,255,255,.07)}',
      '.dark .eng-fr-body{background:#24282e;border-color:#33383f}',
      '.dark .eng-fr-card{background:#1c1f24;border-color:#33383f}',
      '.dark .eng-fr-step{color:#93c5fd;background:rgba(59,130,246,.18)}',
      '.dark .eng-fr-wait{color:#9aa4b2}',
      '.eng-fr-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483001;max-width:min(560px,90vw);background:#1f2937;color:#fff;font-size:12.5px;line-height:1.6;border-radius:8px;padding:9px 14px;box-shadow:0 10px 30px rgba(0,0,0,.28);pointer-events:none}',
      // 弹窗底部预览版小字 + Star 链接
      '.eng-fr-preview{flex:none;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8b95a3);text-align:center;padding-top:2px}',
      '.eng-fr-star{color:#2563eb;text-decoration:underline;cursor:pointer}',
      '.eng-fr-star:hover{color:#1d4ed8}',
      '.dark .eng-fr-star{color:#93c5fd}',
      // ── 【需求1】说明弹窗（两 Tab，外观照抄官方 PresetGuideDialog）────────
      '.eng-guide-mask{background:rgba(0,0,0,.45);bottom:0;left:0;position:fixed;right:0;top:0;'
        + 'z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:24px}',
      '.eng-guide-dlg{background:var(--dsw-alias-bg-base,#fff);border-radius:12px;'
        + 'box-shadow:0 12px 48px rgba(0,0,0,.28);display:flex;flex-direction:column;'
        + 'max-height:min(78vh,720px);max-width:640px;width:100%;overflow:hidden}',
      '.eng-guide-hd{align-items:flex-start;display:flex;gap:12px;padding:20px 22px 12px}',
      '.eng-guide-title{font-size:17px;font-weight:600}',
      '.eng-guide-intro{color:var(--dsw-alias-label-secondary,#5b6472);font-size:12.5px;'
        + 'line-height:1.6;margin-top:6px}',
      '.eng-guide-x{background:transparent;border:0;border-radius:6px;color:#8b95a3;cursor:pointer;'
        + 'flex:0 0 auto;font-size:20px;line-height:1;padding:2px 8px}',
      '.eng-guide-x:hover{background:var(--dsw-alias-bg-hover,rgba(127,127,127,.12));color:#1f2328}',
      '.eng-guide-tabs{display:flex;gap:6px;margin:0 22px 4px;'
        + 'background:var(--dsw-alias-bg-sunken,#f2f4f7);border-radius:8px;padding:3px}',
      '.eng-guide-tab{background:transparent;border:0;border-radius:6px;color:#5b6472;cursor:pointer;'
        + 'flex:1 1 0;font-family:inherit;font-size:13px;padding:7px 10px;transition:background .12s}',
      '.eng-guide-tab.on{background:var(--dsw-alias-bg-base,#fff);color:#1f2328;font-weight:600;'
        + 'box-shadow:0 1px 3px rgba(0,0,0,.08)}',
      '.eng-guide-body{overflow-y:auto;padding:14px 22px 22px;font-size:13px;line-height:1.7}',
      '.eng-guide-h{font-size:14px;font-weight:600;margin:14px 0 8px}',
      '.eng-guide-h:first-child{margin-top:2px}',
      '.eng-guide-p{color:var(--dsw-alias-label-primary,#1f2328);margin:0 0 10px}',
      '.eng-guide-tag{background:var(--dsw-alias-bg-sunken,#f2f4f7);border-radius:5px;color:#5b6472;'
        + 'display:inline-block;font-size:11px;margin:0 0 8px;padding:2px 7px}',
      '.eng-guide-quote{background:var(--dsw-alias-bg-sunken,#f7f8fa);'
        + 'border-left:3px solid var(--dsw-alias-brand-primary,#3b82f6);border-radius:6px;'
        + 'color:var(--dsw-alias-label-primary,#1f2328);margin:0 0 10px;padding:10px 12px}',
      // 深色模式适配（宿主用 .dark 类切换）
      '.dark .eng-guide-dlg{background:#1c1f24}',
      '.dark .eng-guide-title,.dark .eng-guide-h,.dark .eng-guide-p,.dark .eng-guide-quote{color:#e6e8eb}',
      '.dark .eng-guide-intro{color:#9aa4b2}',
      '.dark .eng-guide-tabs{background:#24282e}',
      '.dark .eng-guide-tag{background:#24282e;color:#9aa4b2}',
      '.dark .eng-guide-quote{background:#24282e}',
      '.dark .eng-guide-tab.on{background:#31363d}',
      '.dark .eng-help-btn:hover{color:#e6e8eb}',
      // ── 【需求1】注入到【预设卡片】上的按钮（对齐官方 cardHelp/helpButton）──
      // 官方：.cardFoot 用 flex 两端对齐，左侧 cardHelp（两个 ghost 按钮），
      //   右侧 iconButton（查看图标）。工程模式卡片因无 help，左侧是空的 ——
      //   这里把同款按钮填进去，视觉位置与内置模式完全一致。
      '.eng-preset-help{display:flex;gap:2px;align-items:center;flex:1 1 auto;min-width:0}',
      '.eng-preset-help-btn{background:transparent;border:0;border-radius:6px;'
        + 'color:var(--dsw-alias-label-secondary,#5b6472);cursor:pointer;'
        + 'font-family:inherit;font-size:12px;line-height:1;padding:4px 8px;'
        + 'transition:background .12s,color .12s;white-space:nowrap}',
      '.eng-preset-help-btn:hover{background:var(--dsw-alias-bg-hover,rgba(127,127,127,.12));'
        + 'color:var(--dsw-alias-label-primary,#1f2328)}',
      '.eng-preset-help-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);'
        + 'outline-offset:1px}',
      '.dark .eng-preset-help-btn{color:#9aa4b2}',
      '.dark .eng-preset-help-btn:hover{color:#e6e8eb}',
      // ── 【滚动区】设置正文自成滚动容器（用户要求：能上下滑的滑块）──────
      // 背景：宿主设置面板的 .options 本身就有 overflow-y:auto，但内容不足时
      //   不会出现滑块（实测本分区约 690px < 可用约 720px），用户看不到滚动条。
      //   随设置项增多虽会自动出现，但用户明确要求"现在就调出来"。
      // 做法：给正文加【有上限的】滚动区。上限由 --eng-opts-h（= 宿主面板高度）
      //   减去本分区非正文部分的占用（宿主 header 54 + options 下内边距 24 +
      //   本区块标题区约 54 + 底部按钮区约 43 + 本区块内边距 8 ≈ 183，取 200
      //   留出余量）。余量取偏大值是刻意的：宁可正文区略矮，也不要让宿主
      //   .options 再溢出 —— 那会变成两条滚动条。
      // 滚动条外观不用自己画：宿主 ui-theme 的 scrollbar.css 用的是
      //   【无作用域】::-webkit-scrollbar 规则，任何滚动元素都自动套用；
      //   且面板已把 --dsh-scrollbar-thumb 重绑到本层级色板（深浅色自适应）。
      '.eng-settings-body{background:transparent;border:0;border-radius:10px;padding:14px;text-align:left;' +
        'max-height:max(180px, calc(var(--eng-opts-h, 800px) - 200px));' +
        'overflow-y:auto;' +
      '}',
      // ── 【版式 v2】主栏目 + 子项卡片（用户指定版式）──────────────────
      // 结构：主栏目大标题 → 卡片容器 → 若干子项行（左标题 + 右箭头 ›）
      '.eng-grp{margin:0 0 14px}',
      '.eng-grp:last-child{margin-bottom:0}',
      '.eng-grp-title{color:var(--dsw-alias-label-primary,#1f2328);font-size:14px;font-weight:700;letter-spacing:.01em;margin:0 0 7px;padding:0 2px}',
      '.eng-grp-card{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:12px;box-shadow:0 2px 8px rgba(15,23,42,.04);overflow:hidden}',
      // 子项行：整行可点区域 + 行间细分隔线（首行无线）
      '.eng-row{align-items:center;box-sizing:border-box;display:flex;gap:10px;min-height:46px;padding:10px 14px;transition:background .12s ease}',
      '.eng-row+.eng-row{border-top:1px solid var(--dsw-alias-border-l1,#f0f2f5)}',
      '.eng-row.clickable{cursor:pointer}',
      '.eng-row.clickable:hover{background:var(--dsw-alias-bg-layer-3,#f7f8fa)}',
      '.eng-row:focus-visible{background:var(--dsw-alias-bg-layer-3,#f7f8fa);outline:2px solid var(--dsw-alias-button-primary-fill,#2563eb);outline-offset:-2px}',
      '.eng-row-txt{flex:1;min-width:0}',
      '.eng-row-label{color:var(--dsw-alias-label-primary,#1f2328);font-size:13.5px;line-height:1.5;overflow-wrap:break-word}',
      '.eng-row-hint{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:11.5px;line-height:1.65;margin-top:3px}',
      '.eng-language-row{align-items:center}',
      '.eng-language-select{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,#d8dee9);border-radius:7px;color:var(--dsw-alias-label-primary,#1f2328);cursor:pointer;flex:none;font:inherit;min-width:132px;padding:6px 28px 6px 9px}',
      '.eng-language-select:focus{border-color:var(--dsw-alias-button-primary-fill,#2563eb);outline:2px solid rgba(37,99,235,.18);outline-offset:1px}',
      '.eng-settings-note{background:var(--dsw-alias-bg-layer-2,#f8fafc);border-bottom:1px solid var(--dsw-alias-border-l1,#eef1f5);color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:11px;line-height:1.5;padding:8px 14px}',
      // 右箭头：灰色、不换行、不参与拉伸
      '.eng-row-chev{color:#c0c4cc;flex:none;font-size:16px;line-height:1;transform:translateY(-1px)}',
      // ── 【子目录内联展开】embedded 版式 ────────────────────────────────
      // 用户要求：「"内存与并发"和"模型自动接替"统一放在"设计过程优化"的
      //   子目录下面」。
      // 这两个面板原来各自是一个主栏目（大标题 + 独立卡片）。收进子目录后，
      //   如果继续画卡片壳就会出现"卡片套卡片 + 两层标题"，所以 EngGroup 在
      //   embedded 模式下只输出内容；这里给展开区加一条左内缩 + 细分隔线，
      //   让它看起来确实是"这一行的子级"，而不是又一个平级栏目。
      '.eng-grp-embedded{border-top:1px solid var(--dsw-alias-border-l1,#f0f2f5);padding:2px 14px 12px 22px}',
      // ── 【模型自动接替】10 槽位表格（默认收起，展开后显示）────────────
      // 目标：紧凑。10 行必须能在一屏内看完，所以行高与字号都压到最小可用值。
      '.eng-mc-table{border-top:1px solid var(--dsw-alias-border-l1,#e5e7eb);margin-top:6px;padding-top:6px}',
      '.eng-mc-head,.eng-mc-row{align-items:center;display:flex;gap:6px;padding:3px 0}',
      '.eng-mc-head{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:10.5px;padding-bottom:2px}',
      '.eng-mc-head .eng-mc-cell{font-weight:600;letter-spacing:.02em}',
      '.eng-mc-idx{color:var(--dsw-alias-label-tertiary,#8b95a3);flex:none;font-size:11px;text-align:center;width:16px}',
      '.eng-mc-cell{flex:1 1 0;min-width:0}',
      // ⚠️ 颜色必须【显式】写死，绝不能用 color:inherit ——
      //    实测（2026-10-30 用户截图）输入框变成黑底黑字、完全看不见内容，
      //    根因就是 inherit 把容器的深色前景继承了下来。
      '.eng-mc-in{background:#fff;border:1px solid #d8dde5;border-radius:6px;color:#1f2328;flex:1 1 0;font-family:inherit;font-size:11.5px;min-width:0;padding:3px 7px}',
      '.eng-mc-in::placeholder{color:#a8b0bb}',
      '.eng-mc-in:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.15);outline:none}',
      // 下拉：原生 select（点开是系统列表，可按首字母跳转，最稳）
      '.eng-mc-sel{appearance:none;-webkit-appearance:none;background:#fff;border:1px solid #d8dde5;border-radius:6px;color:#1f2328;cursor:pointer;flex:1 1 0;font-family:inherit;font-size:11.5px;min-width:0;padding:3px 20px 3px 7px;text-overflow:ellipsis}',
      '.eng-mc-sel:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.15);outline:none}',
      '.eng-mc-selwrap{display:flex;flex:1 1 0;min-width:0;position:relative}',
      // 档位列窄一些（provider / model 才是主要信息）
      '.eng-mc-effort{flex:0 0 68px}',
      '.eng-mc-head .eng-mc-effort{flex:0 0 68px}',
      // 【2026-11-28】上下文窗口列：窄输入框，去掉下拉箭头（它是 number input）
      '.eng-mc-cw{flex:0 0 82px}',
      '.eng-mc-head .eng-mc-cw{flex:0 0 82px}',
      '.eng-mc-cw::after{content:none}',
      '.eng-mc-cw .eng-mc-sel{padding-right:7px;cursor:text}',
      '.eng-mc-selwrap::after{color:#8b95a3;content:"\u25be";font-size:9px;pointer-events:none;position:absolute;right:6px;top:50%;transform:translateY(-50%)}',
      '.eng-mc-ops{display:flex;flex:none;gap:3px;width:auto}',
      '.eng-mc-ops .eng-conn-btn.tiny{font-size:10.5px;padding:1px 6px}',
      '.eng-mc-ft{align-items:center;display:flex;flex-wrap:wrap;gap:8px;padding-top:8px}',
      '.eng-mc-status{align-items:center;display:flex;flex-wrap:wrap;gap:8px;margin:6px 0}',
      '.eng-mc-settings{align-items:center;display:flex;flex-wrap:wrap;gap:8px 16px;margin:10px 0;font-size:12px}',
      '.eng-mc-settings label{align-items:center;display:inline-flex;gap:5px;cursor:pointer}',
      '.eng-mc-settings input{accent-color:var(--dsw-alias-button-primary-fill,#2563eb)}',
      '.eng-mc-cover{min-width:0;overflow-x:auto}',
      '.eng-mc-controls{min-width:0;border:0;border-top:1px solid var(--dsw-alias-border-l1,#e5e7eb);padding:6px 0 0}',
      '.eng-mc-effort[aria-hidden=true]::after,.eng-mc-selwrap:has(>input)::after{content:none}',
      '.eng-mc-head,.eng-mc-row{min-width:465px}',
      '.eng-mc-ok{color:#15803d;font-size:11px}',
      '.eng-mc-err{color:#b91c1c;font-size:11px;overflow-wrap:anywhere}',
      '.eng-mc-empty{background:rgba(37,99,235,.06);border:1px dashed #b9cdf3;border-radius:6px;color:#3b5bdb;font-size:11px;line-height:1.55;margin-top:6px;padding:6px 9px}',
      // 行内"手动填写"切回链接
      '.eng-mc-manual{background:none;border:0;color:#2563eb;cursor:pointer;font-size:10.5px;padding:0 0 0 4px;text-decoration:underline}',
      // ── "+ 添加模型" 一行（用户要求：默认 3 个，+ 让他们自己加）──────────
      '.eng-mc-addrow{display:flex;justify-content:center;padding:4px 0 2px}',
      '.eng-mc-add{background:rgba(37,99,235,.08);border:1px dashed #9db8ee;border-radius:6px;color:#2563eb;cursor:pointer;font-family:inherit;font-size:11px;padding:3px 14px;transition:background .15s}',
      '.eng-mc-add:hover{background:rgba(37,99,235,.16)}',
      // 每行的删除按钮（配合 + 使用；只剩 1 行时置灰）
      '.eng-mc-del{background:none;border:0;color:#b91c1c;cursor:pointer;font-size:11px;line-height:1;padding:2px 4px}',
      '.eng-mc-del:disabled{color:#c8ccd4;cursor:default}',
      // ── 【连接区】状态徽标 + 连接按钮（当前仅 UI，真实连接后续接入）──────
      '.eng-chip{align-items:center;border-radius:999px;display:inline-flex;flex:none;font-size:11px;font-weight:600;gap:5px;padding:2px 9px;white-space:nowrap}',
      '.eng-chip-dot{border-radius:50%;flex:none;height:6px;width:6px}',
      '.eng-chip.on{background:rgba(22,163,74,.12);color:#15803d}',
      '.eng-chip.on .eng-chip-dot{background:#16a34a}',
      '.eng-chip.off{background:rgba(148,163,184,.16);color:#64748b}',
      '.eng-chip.off .eng-chip-dot{background:#94a3b8}',
      '.eng-chip.idle{background:rgba(148,163,184,.12);color:#8b95a3}',
      '.eng-chip.idle .eng-chip-dot{background:#cbd5e1}',
      '.eng-settings .eng-chip:is(.off,.idle){color:var(--dsw-alias-label-secondary,#536175)}',
      '[data-ds-dark-theme] .eng-settings .eng-chip.on{color:#67e8ab}',
      '[data-ds-dark-theme] .eng-settings .eng-settings-badge{color:#93c5fd}',
      '.eng-settings .eng-conn-block+.eng-conn-block{border-top:1px solid var(--dsw-alias-border-l1,#e5e7eb)}',
      '.eng-conn-btn{background:var(--dsw-alias-button-primary-fill,#2563eb);border:0;border-radius:7px;color:#fff;cursor:pointer;flex:none;font-size:11.5px;font-weight:600;padding:5px 14px;transition:opacity .15s ease}',
      '.eng-conn-btn:hover{opacity:.88}',
      '.eng-conn-btn:active{opacity:.76}',
      '.eng-conn-btn:disabled{opacity:.5;cursor:default}',
      // 【启动按钮】次级样式，与「连接」区分但同排
      '.eng-conn-btn.alt{background:var(--dsw-alias-button-secondary-fill,#475569);margin-left:6px}',
      '.eng-conn-btn.tiny{font-size:10.5px;padding:3px 9px;border-radius:6px}',
      // 连接行容器：按钮并排 + 日志区在下方
      '.eng-conn-block{display:flex;flex-direction:column;gap:6px}',
      '.eng-conn-block .eng-row.conn{align-items:center;display:flex;gap:8px}',
      '.eng-conn-block .eng-row.conn .eng-row-txt{min-width:150px}',
      '.eng-conn-log{background:rgba(15,23,42,.04);border-radius:8px;padding:6px 8px}',
      '.eng-conn-log-hd{align-items:center;display:flex;gap:8px;justify-content:space-between}',
      '.eng-conn-log-tg{cursor:pointer;font-size:11.5px;font-weight:600}',
      '.eng-conn-log-sent{color:#b91c1c;font-size:11px;margin-top:4px}',
      '.eng-conn-log-pre{background:rgba(15,23,42,.06);border-radius:6px;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;line-height:1.5;margin:6px 0 0;max-height:190px;overflow:auto;padding:7px 9px;white-space:pre-wrap;word-break:break-word}',
      // ── 【工程环境检查】连接区上方的新栏目（用户需求 3）───────────────
      '.eng-env{display:flex;flex-direction:column;gap:8px}',
      '.eng-env-top{align-items:center;display:flex;gap:8px;justify-content:space-between}',
      '.eng-env-sum{font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#8b95a3);flex:1;min-width:0}',
      '.eng-env-list{display:flex;flex-direction:column;gap:4px;margin-top:2px}',
      '.eng-env-item{align-items:flex-start;display:flex;gap:8px;padding:5px 0;border-top:1px dashed var(--dsw-alias-border-tertiary,rgba(148,163,184,.35))}',
      '.eng-env-item:first-child{border-top:0}',
      '.eng-env-dot{border-radius:50%;flex:none;height:7px;width:7px;margin-top:5px}',
      '.eng-env-dot.ok{background:#16a34a}',
      '.eng-env-dot.warn{background:#f59e0b}',
      '.eng-env-dot.missing{background:#dc2626}',
      '.eng-env-dot.unknown{background:#94a3b8}',
      '.eng-env-txt{flex:1;min-width:0}',
      '.eng-env-name{font-size:12.5px;font-weight:600}',
      '.eng-env-name .opt{font-size:10.5px;font-weight:500;opacity:.65;margin-left:5px}',
      '.eng-env-det{font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8b95a3);word-break:break-all;margin-top:1px}',
      '.eng-env-fix{font-size:11px;line-height:1.55;color:#b45309;margin-top:2px}',
      '.eng-env-prompt{background:rgba(15,23,42,.05);border-radius:8px;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;line-height:1.55;margin:6px 0 0;max-height:240px;overflow:auto;padding:8px 10px;white-space:pre-wrap;word-break:break-word}',
      '.eng-env-acts{display:flex;flex-wrap:wrap;gap:6px}',
      '.eng-env-note{font-size:11px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#8b95a3)}',
      '.eng-path-row{align-items:center;display:flex;gap:8px;margin-top:6px}',
      '.eng-path-in{background:var(--dsw-alias-bg-layer-2,#fff);border:1px solid var(--dsw-alias-border-secondary,#cbd5e1);border-radius:7px;flex:1;font-size:11.5px;min-width:0;padding:5px 9px;color:inherit}',
      // 开关行（行内只放开关本体，标签由 .eng-row 提供）
      '.eng-row.sw{align-items:center}',
      '.eng-row.sw .eng-sw{flex:none}',
      '@media (max-width:640px){.eng-settings-hd{padding:10px}.eng-settings-badge{display:none}.eng-row.conn{align-items:flex-start!important;flex-wrap:wrap}.eng-row.conn .eng-row-txt{flex-basis:100%;min-width:0!important}.eng-row.conn .eng-chip{margin-left:0}.eng-conn-btn.alt{margin-left:0}}',
      // 兼容旧类的样式（.eng-set-note 等仍被新版提示文案复用）
      '.eng-set-note{font-size:12px;line-height:1.75;margin:0 0 10px}',
      '.eng-set-note.dim{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:11.5px;margin:10px 0 0}',
      // 开关
      '.eng-sw-row{align-items:center;display:flex;gap:12px;justify-content:space-between}',
      '.eng-sw-txt{flex:1;min-width:0}',
      '.eng-sw-label{font-size:13px;font-weight:600}',
      '.eng-sw-hint{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:11.5px;line-height:1.65;margin-top:3px}',
      // ── 开关：颜色【自带 + !important】，不依赖皮肤变量 ────────────────
      // 用户反馈：「换了一个皮肤后，按键就不一样了」，并希望"颜色相反的自适配"。
      // 根因：原来 on 态用 var(--dsw-alias-button-primary-fill,#2563eb)。
      //   皮肤可以把这个名字定义成浅色，于是 **开/关两态看起来一模一样**
      //   （都是一个白胶囊），完全分不出状态 —— 正是截图里的样子。
      // 修法：
      //   ① 轨道/滑块改用【固定字面色】—— 中灰在浅底与深底上都可见，
      //      蓝色是饱和强调色；滑块加描边+阴影，落在浅轨道上也不"融进去"。
      //   ② 加 !important：本控件是第三方插件自有 class，皮肤样式表
      //      无法预料它，却可能通过宽泛选择器把颜色改掉。这是本文件里
      //      唯一使用 !important 的地方，范围严格限定在这个开关上。
      //   ③ 不再需要深色模式单独覆盖（中灰在两种底色上都成立）。
      '.eng-sw{background:rgba(118,128,144,.62)!important;border:0;border-radius:999px;' +
        'box-shadow:inset 0 0 0 1px rgba(15,23,42,.18);cursor:pointer;flex:none;' +
        'height:22px;padding:0;position:relative;transition:background .18s ease;width:40px}' +
      '.eng-sw.on{background:#2563eb!important;box-shadow:inset 0 0 0 1px rgba(37,99,235,.6)}' +
      '.eng-sw-knob{background:#fff!important;border-radius:50%;' +
        'box-shadow:0 1px 3px rgba(0,0,0,.35),0 0 0 1px rgba(15,23,42,.10);' +
        'height:18px;left:2px;position:absolute;top:2px;' +
        'transition:transform .18s ease;width:18px}' +
      '.eng-sw.on .eng-sw-knob{transform:translateX(18px)}',
      '.eng-settings-empty-t{font-size:13px;font-weight:600;margin-bottom:6px}',
      '.eng-settings-empty-d{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:12px;line-height:1.7}',
      '.eng-settings-ft{display:flex;justify-content:flex-end;margin-top:14px}',
      '.eng-settings-close{background:var(--dsw-alias-button-primary-fill,#2563eb);border:0;border-radius:6px;color:#fff;cursor:pointer;font-size:12px;padding:6px 16px}',
      '.eng-settings-close:hover{opacity:.88}',
      // ══ 【布局 v3】响应式断点 ════════════════════════════════════════
      // 设计原则（按用户要求）：
      //   · 面板永远是【流内并排】的侧边栏，绝不覆盖/悬浮在内容上；
      //   · 宽度 300~400px，且硬上限 30vw；
      //   · 视口不足以同时容纳时 → 自动折叠为悬浮按钮（需要时再展开），
      //     而不是硬挤成覆盖层。
      // 面板展开宽度恒在 350~450px（用户明确要求），不做断点性缩水；
      // 空间不足时由用户折叠，而不是把面板压得难以阅读。
      // 【3:1 比例】不再需要断点缩水 —— 面板宽度由 JS 按 25% 精确计算；
      // 空间不足时由 _calcPaneWidth 返回 0（自动折叠），主区永远 ≥600px。

      // ── 主区域（第 2 列）：最低阅读宽度 ──────────────────────────────
      // ── 【问题"左侧项目栏边框跳出来"根因修复·关键】────────────────────
      // 原选择器是 `div[style*="grid-template-columns"]>*` —— `>*` 命中
      //   【全部三个 grid 子项】，包括：
      //     · 第 1 列 = 左侧项目/导航栏（宿主固定 280px）
      //     · 第 2 列 = 主对话列（本规则真正想保的那一列）
      //     · 第 3 列 = 右列（官方预览，已被上一次修复限定）
      //   于是 `min-width:520px` 把【左侧项目栏从 280px 强行撑到 520px】，
      //   它的右边框就"跳"到了屏幕中间 —— 这正是用户说的
      //   「一点击子代理，旁边的项目的边框就又跳出来了」。
      // 正确做法：只给【第 2 列】设最低宽度，用 :nth-child(2) 精确定位。
      //   第 1 列保持宿主自己的 280px（由 --eng-sb 反映），第 3 列由
      //   我方的列宽变量控制，两者都不该被这条规则触碰。
      'body.' + DOCK_CLASS + '.eng-pane-open div[style*="grid-template-columns"]>:nth-child(2){' +
        'min-width:var(--eng-main-min)}' +

      // ══ 【布局 v11 · 真三列（文档流）】═══════════════════════════════
      // 用户的铁律：左/中/右三根柱子并排平铺，右柱绝不压中柱。
      //
      // 宿主真实结构（实测）：.pI_x6G_frame 是 3 列 grid，
      //   内联样式 grid-template-columns: 280px minmax(0px,1fr) 0px;
      //   第 3 列（detailsCol）默认 0px，插件面板渲染在 overlayLayer（覆盖层）。
      //
      // 方案：用【样式表 !important】覆盖宿主内联 grid ——
      //   CSS 层叠规则：作者 !important 声明 > 内联普通声明，
      //   且宿主自身的类规则特异性更低，所以稳定生效（已实测）。
      //   第 3 列从 0px 变为面板宽度 → 中间列被 grid 物理挤压，
      //   气泡文字自动换行适应，绝不重叠。
      //
      // 面板本体：改为渲染进第 3 列（见 SubagentConsole 的挂载点调整），
      //   但保守起见同时保留 overlay 渲染路径 + 将面板自身改为
      //   position:relative 并用 grid-column 定位到第 3 列。
      // ── 【问题3 修复·关键】两个条件缺一不可 ────────────────────────────
      // ① body.dsh-eng-dock      —— 本插件接管右列的会话
      // ② body.eng-pane-open     —— 且【当前确实由我方占列】（未给官方让位）
      // 只写 ① 会在"让位"期间仍然覆盖宿主的 grid，把官方右列（文件预览）
      //   的宽度写死成 var(--eng-pane) → 官方预览布局错乱、关闭按钮点不到。
      //   用户反馈的"代码展示页关也关不了"根因即此。
      // 让位时我方不输出任何 grid 规则 → 宿主的【内联】grid-template-columns
      //   自然生效，官方右列按自己的 openRightbar 逻辑拿到正确宽度。
      'body.' + DOCK_CLASS + '.eng-pane-open div[style*="grid-template-columns"]{' +
        'grid-template-columns:var(--eng-sb) minmax(0px,1fr) var(--eng-pane) !important;' +
        'transition:grid-template-columns .26s cubic-bezier(.4,0,.2,1) !important;' +
      '}' +
      // 让位期间：绝不能再写 0px 版本（那会把官方右列压扁）。
      //   这里刻意【没有】:not(.eng-pane-open) 的规则 —— 撤掉覆盖即可。
      // 【关键】overlayLayer 默认铺满整帧（绝对定位的覆盖层）。
      // 用 display:contents 把它"透明化"：其子元素（面板）直接提升为
      // frame 的 grid item，从而可以 grid-column:3 落进第三列 ——
      // 这就是面板从"覆盖层"进入"文档流三列"的通道。
      // 【问题3 修复】同样只在 eng-pane-open 时生效：
      //   让位期间若仍把 overlayLayer 改成 display:contents，
      //   官方右列里的覆盖层布局会被打乱（预览/弹层定位错乱）。
      //   撤掉覆盖 = 官方自己那套绝对定位语义完整恢复。
      'body.' + DOCK_CLASS + '.eng-pane-open div[class*="overlayLayer"]{' +
        'display:contents !important;' +
      '}' +
      // ── 【P0-4 修复·保护其他 overlay 住户】────────────────────────────
      // overlayLayer 是【共享】的列表槽：0.2.0 里除本插件外还有配额提示、
      //   插件刷新 toast、日程删除 toast 等住户（见官方 slot 目录的
      //   `shell.overlay` occupants）。display:contents 会让它们也变成
      //   frame 的 grid item，被自动排进三列 → toast 位置错乱。
      // 因此把【非本插件】的子项显式钉回"覆盖整帧"的语义。
      //   注意必须同时排除 .eng-fab（收起态小标签，也是本插件的子项，
      //   它自带 position:fixed 且靠右贴边，不能被拉伸成整帧）。
      // 原 `.overlayLayer > *{pointer-events:auto}` 仍匹配（display:contents
      //   只影响父盒子，不影响后代选择器），点击语义不变。
      'body.' + DOCK_CLASS + '.eng-pane-open div[class*="overlayLayer"] > *:not(.eng-console):not(.eng-fab){' +
        'grid-area:1 / 1 / -1 / -1 !important;' +
        'z-index:20;' +
      '}' +

      // ══ 【布局 v10 · 内容铺满主区】══════════════════════════════════
      // 问题：宿主给消息卡片/输入卡设了 max-width:688px 且居中。
      // 让位后内容根变 990px，卡片仍 688 居中 → 右侧空出一条 + 漏出背景装饰图，
      // 看起来"气泡缩在左边、像被挤压"。
      // 修复：让位态（body.dsh-eng-dock）下解除限宽并改为铺满，
      //       卡片自身有内边距，铺满后仍保持可读行宽。
      // ── 【问题3 修复】必须同时要求 eng-pane-open ──────────────────────
      // 这些"解除限宽、铺满"的规则是为【我方占列、主区被压窄】而设的。
      //   若在"给官方让位"期间仍然生效，会把主区内容按错误宽度铺满
      //   （官方右列同时占位时，行宽与留白都会错乱）。
      //   → 统一加 .eng-pane-open，让位时这些规则整体不生效。
      'body.' + DOCK_CLASS + '.eng-pane-open [class*="wSkVaW_root"] > *,' +
      'body.' + DOCK_CLASS + '.eng-pane-open [class*="wSkVaW_scrollBody"] > *{' +
        'max-width:100% !important;' +
        'width:100% !important;' +
      '}' +
      // 居中层（composerStack/composerHero）：取消水平居中的 margin/auto，
      // 改为撑满 + 保持内边距，让输入卡与气泡同宽对齐
      'body.' + DOCK_CLASS + '.eng-pane-open [class*="composerStack"],' +
      'body.' + DOCK_CLASS + '.eng-pane-open [class*="composerHero"],' +
      'body.' + DOCK_CLASS + '.eng-pane-open [class*="composerSeat"],' +
      'body.' + DOCK_CLASS + '.eng-pane-open [class*="uV2eYG_root"]{' +
        'max-width:100% !important;width:100% !important;' +
        'margin-left:0 !important;margin-right:0 !important;' +
        'padding-left:18px !important;padding-right:18px !important;' +
        'box-sizing:border-box !important;' +
      '}' +
      // hero 大标题区（首页）：同样铺满，避免缩在左边
      'body.' + DOCK_CLASS + '.eng-pane-open [class*="uV2eYG_hero"]{' +
        'max-width:100% !important;width:100% !important;' +
      '}' +
      // 输入卡（白底圆角）：撑满除 padding 外的全部宽度，与气泡对齐
      'body.' + DOCK_CLASS + '.eng-pane-open [class*="uV2eYG_card"],' +
      'body.' + DOCK_CLASS + '.eng-pane-open [class*="uV2eYG_grow"]{' +
        'max-width:100% !important;width:100% !important;' +
      '}' +

      // ── 右侧面板（25%）：内部自成滚动体系，绝不撑破宽度 ───────────
      // （换行/滚动的基础规则已在上方 .eng-log 与 .eng-tool-card-b 定义，
      //   这里只补"面板 25% 宽度下"的额外约束与目录列表）
      // 【布局 v12】这里原先把目录列【写死 190px】，把 .eng-tree 自己的
      //   flex-basis:var(--eng-tree-w, clamp(190px,42%,300px)) 完全覆盖掉了
      //   （选择器权重 0,2,0 > 0,1,0）—— 于是 JS 写的 --eng-tree-w 从来没生效，
      //   用户看到的就是"列宽不跟面板走、长中文名一律被截断"。
      //   现在改为同一条自适应表达式：面板变宽 → 目录列按 42% 长，上限 300px。
      '.eng-console>.eng-tree{min-width:0;' +
        'flex:0 0 var(--eng-tree-w, clamp(190px, 42%, 300px))}' +
      '.eng-console>.eng-detail{min-width:0;flex:1 1 0}' +
      '.eng-console>*{min-width:0;max-width:100%}' +
      '.eng-detail>*,.eng-tree>*{min-width:0;max-width:100%}' +
      '.eng-log,.eng-tool-card-b,.eng-tree-list{overscroll-behavior:contain}' +
      '.eng-tree-list{overflow-x:hidden}' +
      // 面板内横向永不滚动：任何内容都纵向消化（25% 宽的硬约束）
      '.eng-detail{overflow-x:hidden}' +
      // ── 【零件进度表】子代理列表下方（用户要求：红线下方放零件表）────────
      // 视觉上刻意比子代理列表"轻"：小字号、细分隔线、状态用色块分辨，
      //   避免和上面的子代理频道抢注意力。
      '.eng-pb-sep{background:var(--dsw-alias-border-l1,#e5e7eb);flex:none;height:1px;margin:6px 0 0}' +
      // ── 左列下半区容器（只放零件表）────────────────────────────────────
      // 【2026-11-07 · 布局 v12】用户要求：
      //   「把那个零件表扩大，扩大到 50% 的大小，然后那个子代理目录和模型表
      //     各占左边的 50%，自适应即可。然后那个压缩历史移到右边那个绿色的框」
      //   ⇒ 左列 = 子代理目录 50% + 零件表 50%，两块各自独立滚动；
      //      压缩历史整块搬到右列详情区（见 .eng-dtabs / EngCompactPage）。
      //   用 flex-basis:50% + min-height:0 实现"严格五五分且都能滚"，
      //   任何一块内容再多也不会把另一块挤没（两边都是 min-height:0 的滚动容器）。
      '.eng-lower{border-top:1px solid var(--dsw-alias-border-l1,#e5e7eb);display:flex;' +
        'flex:1 1 50%;flex-direction:column;min-height:0;overflow:hidden}' +
      '.eng-parts-board{display:flex;flex:1 1 auto;flex-direction:column;gap:2px;' +
        'max-height:none;min-height:0;overflow-y:auto;padding:6px 10px 8px}' +
      // 紧凑版（左列窄区）：省掉右侧留白，允许更长中文名
      '.eng-parts-board.compact{padding:6px 8px 4px;max-height:none}' +
      '.eng-parts-board.compact .eng-pb-name{font-size:11px}' +
      '.eng-parts-board.compact .eng-pb-row{padding:2px 3px;gap:4px}' +
      '.eng-pb-cap{align-items:center;display:flex;gap:6px;padding:0 1px 3px}' +
      '.eng-pb-cap-t{color:var(--dsw-alias-label-secondary,#475569);flex:1;font-size:11.5px;font-weight:600}' +
      '.eng-pb-cap-n{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:11px}' +
      '.eng-pb-refresh{background:transparent;border:0;border-radius:5px;color:var(--dsw-alias-label-tertiary,#8b95a3);cursor:pointer;font-size:12px;padding:2px 5px}' +
      '.eng-pb-refresh:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.05))}' +
      '.eng-pb-empty{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:11.5px;padding:6px 1px}' +
      '.eng-pb-list{display:flex;flex-direction:column;gap:1px;min-height:0}' +
      '.eng-pb-row{align-items:center;border-radius:6px;display:flex;gap:6px;padding:3px 4px}' +
      '.eng-pb-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.04))}' +
      '.eng-pb-name{color:var(--dsw-alias-label-primary,#1f2328);flex:1;font-size:11.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.eng-pb-room{color:var(--dsw-alias-label-tertiary,#94a3b8);flex:none;font-size:10.5px;max-width:38%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.eng-pb-badge{border-radius:9px;flex:none;font-size:10px;font-weight:600;padding:1px 6px}' +
      '.eng-pb-badge.idle{background:rgba(148,163,184,.16);color:#64748b}' +
      '.eng-pb-badge.run{background:rgba(37,99,235,.14);color:#2563eb}' +
      '.eng-pb-badge.ok{background:rgba(22,163,74,.15);color:#15803d}' +
      '.eng-pb-badge.warn{background:rgba(234,179,8,.18);color:#a16207}' +
      '.eng-pb-badge.bad{background:rgba(220,38,38,.15);color:#b91c1c}' +
      // 「等待 SW」用中性偏冷色，与"正在建"的蓝区分开：排队不是干活。
      '.eng-pb-badge.wait{background:rgba(14,116,144,.14);color:#0e7490}' +
      '.eng-pb-ft{align-items:center;border-top:1px solid var(--dsw-alias-border-l1,#f0f2f5);display:flex;flex-wrap:wrap;gap:8px;margin-top:4px;padding-top:4px}' +
      '.eng-pb-stat{font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b95a3)}' +
      '.eng-pb-stat.ok{color:#15803d}' +
      '.eng-pb-stat.run{color:#2563eb}' +
      '.eng-pb-stat.warn{color:#a16207}' +
      '.eng-pb-stat.bad{color:#b91c1c}' +
      '.eng-pb-stat.wait{color:#0e7490}' +
      '.eng-pb-alert{color:#b91c1c;font-size:10.5px;font-weight:600}' +
      // ── 【压缩历史】右列详情区的独立一页（用户截图里的「绿框」）─────────
      // 【布局 v12】用户要求：
      //   「那个压缩历史移到右边那个绿色的框（占 1/4）……左边的选择子代理的时候，
      //     右边会展示出来那个实际的流程，压缩历史也是同样的，左边选择了那个
      //     子代理，右边就有那个子代理展示页和对应的压缩历史。然后那个压缩历史
      //     那个页面要自适应」
      //   ⇒ 压缩历史从"左列底部固定小块"改成"右列的第二个页签"，
      //      它填满 .eng-detail（即官方右列宽度，约 1/4 屏），内部自适应。
      //   · 高度：flex:1 1 auto 填满 .eng-dtabs-body，绝不撑破父容器；
      //   · 字号：clamp(10px, 1.9cqw, 12.5px) 跟着【容器宽度】缩放（cqw）；
      //   · 宽度：.eng-cp 设 container-type:inline-size 作 cqw 锚点。
      '.eng-cp{background:transparent;box-sizing:border-box;' +
        'container-type:inline-size;container-name:engcp;' +
        'display:flex;flex:1 1 auto;flex-direction:column;' +
        'min-height:0;overflow:hidden;padding:4px 2px 6px}' +
      '.eng-cp-cap{align-items:center;display:flex;flex:none;gap:6px;padding:0 2px 6px}' +
      '.eng-cp-cap-t{color:var(--dsw-alias-label-secondary,#475569);flex:1;font-weight:600;' +
        'font-size:clamp(11px, 2.6cqw, 13px);' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.eng-cp-cap-n{color:var(--dsw-alias-label-tertiary,#8b95a3);' +
        'font-size:clamp(10px, 2.2cqw, 12px);flex:none}' +
      '.eng-cp-tabs{display:flex;flex:none;gap:3px}' +
      '.eng-cp-tab{background:transparent;border:1px solid transparent;border-radius:5px;' +
        'color:var(--dsw-alias-label-tertiary,#8b95a3);cursor:pointer;' +
        'font-size:clamp(10px, 2.2cqw, 12px);' +
        'line-height:1.4;padding:2px 7px}' +
      '.eng-cp-tab:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.06));' +
        'color:var(--dsw-alias-label-secondary,#475569)}' +
      '.eng-cp-tab.on{background:rgba(37,99,235,.12);border-color:rgba(37,99,235,.35);' +
        'color:#2563eb;font-weight:600}' +
      // ── 【自适应】摘要卡：一句话说完这次压缩救回了什么 ────────────────
      '.eng-cp-sum{display:flex;flex:none;flex-wrap:wrap;gap:4px 10px;' +
        'border-bottom:1px solid var(--dsw-alias-border-l1,#eef1f5);' +
        'margin-bottom:5px;padding:0 2px 7px}' +
      '.eng-cp-sum-i{color:var(--dsw-alias-label-tertiary,#8b95a3);' +
        'font-size:clamp(9.5px, 2.1cqw, 11.5px)}' +
      '.eng-cp-sum-i b{color:var(--dsw-alias-label-secondary,#475569);font-weight:600}' +
      '.eng-cp-list{display:flex;flex:1 1 auto;flex-direction:column;gap:1px;min-height:0;' +
        'overflow-y:auto;overscroll-behavior:contain;padding-right:2px}' +
      // 行：时间 / 名称 / L0 / 补回 / 省字数 —— 窄容器下自动折行，绝不横向溢出
      '.eng-cp-row{align-items:center;border-radius:6px;display:flex;flex-wrap:wrap;' +
        'gap:4px 6px;padding:4px 5px;font-size:clamp(10px, 2.1cqw, 12px);min-width:0}' +
      '.eng-cp-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.05))}' +
      '.eng-cp-row.clickable{cursor:pointer}' +
      '.eng-cp-time{color:var(--dsw-alias-label-tertiary,#94a3b8);flex:none;' +
        'font-variant-numeric:tabular-nums}' +
      '.eng-cp-name{color:var(--dsw-alias-label-primary,#1f2328);flex:1 1 60%;' +
        'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.eng-cp-num{background:rgba(22,163,74,.14);border-radius:9px;color:#15803d;flex:none;' +
        'font-size:clamp(9px, 1.9cqw, 10.5px);font-weight:600;padding:1px 6px}' +
      '.eng-cp-fix{background:rgba(234,179,8,.20);border-radius:9px;color:#a16207;flex:none;' +
        'font-size:clamp(9px, 1.9cqw, 10.5px);font-weight:600;padding:1px 5px}' +
      '.eng-cp-save{color:var(--dsw-alias-label-tertiary,#8b95a3);flex:none;' +
        'font-size:clamp(9px, 1.9cqw, 10.5px);font-variant-numeric:tabular-nums}' +
      // 摘要正文：点开行才显示（避免长文本把列表撑爆）
      '.eng-cp-body{box-sizing:border-box;color:var(--dsw-alias-label-secondary,#475569);' +
        'flex:1 1 100%;font-size:clamp(10px, 2.05cqw, 11.5px);line-height:1.55;' +
        'max-height:9.5em;overflow-y:auto;padding:4px 2px 2px;white-space:pre-wrap;' +
        'word-break:break-word}' +
      '.eng-cp-empty{color:var(--dsw-alias-label-tertiary,#8b95a3);' +
        'font-size:clamp(10.5px, 2.2cqw, 12px);padding:8px 2px}' +
      // ── 【背景 · 2026-11-07】压缩历史不再自带深色底 ────────────────────
      // 用户原话：「这压缩历史不要搞背景，你可以参考图二一样，白色背景」。
      // 根因：这里原先把 .eng-cp 钉成 #16181d（且 .eng-detail/.eng-log 在深色
      //   模式下也是 #16181d）—— 于是右列/会话视图里出现一大块"黑框"，
      //   和旁边白色的对话流完全脱节。
      // 现在：不再给 .eng-cp 任何自己的底色（透明 → 父容器白底透上来），
      //   深色模式下也只调文字层级色，【永不】出现黑色块。
      // 工程模式会话视图的首页与工作台。
      `
      .eng-sv {
        --sv-bg: #f6f5f3; --sv-paper: #fff; --sv-ink: #25211f;
        --sv-muted: #625a54; --sv-border: #e2dbd5; --sv-accent: #983e2a; --sv-tint: #f7ebe5;
        --sv-canvas: #faf9f7; --sv-grid: #f0ebe6; --sv-guide-line: #e8e1db;
        box-sizing: border-box; container-type: inline-size; color-scheme: light;
        flex: 1 1 auto; width: 100%; height: 100%; min-height: 0; overflow: auto;
        background: var(--sv-bg);
        color: var(--sv-ink); font-size: 14px; line-height: 1.65;
      }
      .eng-sv-home {
        box-sizing: border-box; display: grid; gap: 16px; width: min(100%, 1160px);
        margin-inline: auto; padding: clamp(16px, 3cqw, 36px);
      }
      .eng-sv .eng-sv-home-head h1 { font-size: clamp(23px, 4cqw, 31px); font-weight: 720; line-height: 1.25; }
      .eng-sv .eng-sv-home-head p { margin-top: 5px; color: var(--sv-muted); }
      .eng-sv-box { min-width: 0; background: var(--sv-paper); border: 1px solid var(--sv-border); border-radius: 12px; }
      .eng-sv .eng-sv-box > h2 { padding: 12px 16px; border-bottom: 1px solid var(--sv-border); font-size: 15px; font-weight: 680; }
      .eng-flow { padding: 14px 16px; }
      .eng-flow-meta { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 12px; margin-bottom: 12px; color: var(--sv-muted); font-size: 13px; }
      .eng-flow-meta strong { color: var(--sv-ink); overflow-wrap: anywhere; }
      .eng-flow-track { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 6px; padding: 0; margin: 0; list-style: none; }
      .eng-flow-stage { display: grid; gap: 4px; width: 100%; min-height: 66px; padding: 8px; text-align: start; font: inherit; color: var(--sv-muted); background: var(--sv-canvas); border: 1px solid var(--sv-border); border-radius: 8px; cursor: pointer; }
      .eng-flow-stage:hover, .eng-flow-stage:focus-visible { border-color: var(--sv-accent); }
      .eng-flow-stage strong { font-size: 13px; }
      .eng-flow-stage small { font-size: 11px; }
      .eng-flow-stage.is-active { background: var(--sv-tint); border-color: var(--sv-accent); color: var(--sv-accent); box-shadow: inset 0 2px 0 var(--sv-accent); }
      .eng-flow-stage.is-complete { background: var(--sv-paper); }
      .eng-flow-stage[aria-expanded='true'] { outline: 1px solid var(--sv-accent); outline-offset: -2px; }
      .eng-flow-steps { margin: 12px 0 0; padding: 0; list-style: none; }
      .eng-flow-steps > li { display: grid; grid-template-columns: 38px minmax(0, 1fr) auto; gap: 8px; align-items: baseline; padding: 6px 0; border-top: 1px solid var(--sv-border); color: var(--sv-muted); font-size: 12px; }
      .eng-flow-steps > li[aria-current='step'] { color: var(--sv-accent); font-weight: 650; }
      .eng-layer { margin-top: 10px; border: 1px solid var(--sv-border); border-radius: 8px; padding: 0 12px; }
      .eng-layer > summary, .eng-recall > summary { padding: 10px 0; cursor: pointer; color: var(--sv-ink); font-size: 13px; }
      .eng-layer > summary small { display: inline-block; color: var(--sv-muted); margin-left: 12px; }
      .eng-layer .eng-flow-steps { margin-top: 0; }
      .eng-recall { border-top: 1px solid var(--sv-border); }
      .eng-recall > summary { color: var(--sv-accent); font-size: 12px; }
      .eng-recall ul { max-height: 310px; overflow: auto; padding: 0; margin: 0 0 10px; list-style: none; }
      .eng-recall li { padding: 6px 0; border-top: 1px solid var(--sv-border); font-size: 12px; overflow-wrap: anywhere; }
      .eng-recall small, .eng-layer-note { display: block; color: var(--sv-muted); font-size: 12px; margin: 6px 0; }
      .eng-flow-section { min-width: 0; margin: 8px 0; border: 1px solid var(--sv-border); border-radius: 8px; }
      .eng-flow-section > summary { padding: 10px 12px; cursor: pointer; overflow-wrap: anywhere; }
      .eng-flow-section > summary:focus-visible, .eng-flow-procedure > summary:focus-visible { outline: 2px solid var(--sv-accent); }
      .eng-flow-summary { margin-inline-start: 8px; color: var(--sv-muted); }
      .eng-flow-content { padding: 0 12px 12px; }
      .eng-flow-content > .eng-flow-steps:first-child { margin-top: 0; }
      .eng-flow-output, .eng-flow-procedure { grid-column: 2 / -1; min-width: 0; overflow-wrap: anywhere; }
      .eng-flow-procedure { font-weight: 400; }
      .eng-flow-procedure summary { cursor: pointer; }
      .eng-flow-procedure p, .eng-flow-procedure ol { margin-block: 6px; }
      .eng-flow-procedure ol { padding-inline-start: 22px; list-style: decimal; }
      .eng-flow-records { margin-top: 8px; border-top: 1px solid var(--sv-border); font-size: 12px; }
      .eng-flow-records h4 { margin: 8px 0; }
      .eng-flow-records ul { margin: 0; padding: 0; list-style: none; }
      .eng-flow-records li { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 2px 8px; padding: 5px 0; }
      .eng-flow-records small { grid-column: 1 / -1; color: var(--sv-muted); overflow-wrap: anywhere; }
      .eng-flow-files { margin: 0; padding: 10px 16px 10px 34px; overflow-wrap: anywhere; }
      .eng-sv-cards, .eng-sv-home-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
      .eng-sv-cards { padding: 16px; }
      .eng-sv-cast {
        display: grid; place-items: center; min-height: 190px; max-height: 460px; aspect-ratio: 16 / 9;
        margin: 16px; border: 1px solid var(--sv-border); border-radius: 8px;
      }
      .eng-sv-home .eng-sv-slot { min-height: 64px; border-color: var(--sv-border); background: var(--sv-canvas); }
      .eng-sv-box > .eng-sv-slot { display: grid; margin: 16px; }
      .eng-sv-card {
        display: grid; align-content: start; gap: 6px; padding: clamp(12px, 2cqw, 18px);
        border: 1px solid #ead1c6; border-radius: 10px; background: var(--sv-tint);
        color: var(--sv-ink); font: inherit; text-align: start; cursor: pointer;
      }
      .eng-sv-card:hover { border-color: var(--sv-accent); }
      .eng-sv-card-arrow { color: var(--sv-accent); margin-inline-start: 6px; }
      .eng-sv-card strong { font-size: 16px; }
      .eng-sv-card-desc { color: var(--sv-muted); font-size: 13px; }
      .eng-sv h1, .eng-sv h2, .eng-sv p { margin: 0; }
      .eng-sv-subpage { display: flex; flex-direction: column; height: 100%; min-height: 240px; }
      .eng-sv-toolbar {
        display: flex; align-items: center; flex-wrap: wrap; gap: 10px;
      }
      .eng-sv-toolbar h1 { margin-inline-end: auto; font-size: 18px; font-weight: 670; }
      .eng-sv-back {
        border: 1px solid var(--sv-border); border-radius: 7px; padding: 4px 9px; background: var(--sv-paper);
        color: var(--sv-accent); font: inherit; font-size: 13px; cursor: pointer;
      }
      .eng-sv-back:hover { border-color: var(--sv-accent); }
      .eng-sv-slot {
        display: inline-grid; place-items: center; box-sizing: border-box;
        padding: 2px 9px; border: 1px dashed var(--sv-border); border-radius: 5px;
        color: var(--sv-muted); font-size: 12px; white-space: nowrap;
      }
      .eng-sv button:focus-visible { outline: 2px solid var(--sv-accent); outline-offset: 1px; }
      .eng-sv-cast {
        background-color: var(--sv-canvas);
        background-image: linear-gradient(var(--sv-guide-line) 1px, transparent 1px),
          linear-gradient(90deg, var(--sv-guide-line) 1px, transparent 1px),
          linear-gradient(var(--sv-grid) 1px, transparent 1px), linear-gradient(90deg, var(--sv-grid) 1px, transparent 1px);
        background-size: 100px 100px, 100px 100px, 20px 20px, 20px 20px;
        background-position: center;
      }
      .eng-sv-history { display: flex; flex-direction: column; min-height: 0; padding: 16px; }
      .eng-sv-history .eng-cp { padding: 0; }
      .eng-sv-history :is(.eng-cp-cap-t, .eng-cp-name, .eng-cp-sum-i b) { color: var(--sv-ink); font-size: 14px; }
      .eng-sv-history :is(.eng-cp-cap-n, .eng-cp-empty, .eng-cp-time, .eng-cp-save, .eng-cp-body, .eng-cp-sum-i) { color: var(--sv-muted); font-size: 13px; }
      .eng-sv-history .eng-cp-row:hover { background: var(--sv-tint); }
      // ── 【分组 2026-11-28】子代理压缩历史的分组头 ─────────────────────
      // 现场：十几个子代理的记录混在一张表里、label 全是 hash 前缀，
      //   用户原话「这里也要分子代理展示，不然太乱了」。
      // 组头做成可点折叠，视觉上比行略重（浅底色 + 粗体名），
      //   一眼看出"这几条属于同一个子代理"。
      .eng-cp-group {
        display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
        padding: 7px 10px; margin-top: 6px; border-radius: 7px;
        background: var(--sv-canvas); border: 1px solid var(--sv-border);
        cursor: pointer; font-size: 13px; position: sticky; top: 0; z-index: 1;
      }
      .eng-cp-group:hover { border-color: var(--sv-accent); }
      .eng-cp-group-arrow { color: var(--sv-accent); width: 12px; }
      .eng-cp-group-name {
        font-weight: 680; color: var(--sv-ink);
        font-family: ui-monospace, Consolas, monospace;
      }
      .eng-cp-group-n { color: var(--sv-ink); font-weight: 600; }
      .eng-cp-group-meta { color: var(--sv-muted); font-size: 12px; }
      @container (max-width: 600px) {
        .eng-sv-cards, .eng-sv-home-pair { grid-template-columns: 1fr; }
      }
      // ── 【分析运行日志】开发者使用页的容器 ─────────────────────────
      // 面板本体（.dsh-runlog）的样式来自 lib/run-log/view.css，由组件按固定
      //   同源地址 <link> 加载一次（见 EngRunLog）。这里只负责【容器】：
      //   与「压缩历史」同款白纸卡片 + 内边距，让两个子页视觉一致；
      //   overflow:auto 保证长事件列表在本页内滚动，而不是把整页顶长。
      .eng-sv-runlog { display: flex; flex-direction: column; min-height: 0; overflow: auto; }
      .eng-runlog { min-width: 0; padding: 0; }
      .eng-runlog .eng-cp-empty { padding: 16px; margin: 0; }
      .eng-runlog-host { min-width: 0; }
      .eng-sv-runlog > .eng-cp-empty { padding: 16px; margin: 0; color: var(--sv-muted); font-size: 13px; }
      // ── 【外部监控插件诊断日志】开发者使用页的第二块卡片 ─────────────
      // 与监控面板上下堆叠：先看分析流水线有没有走通，再看 SW/COM 侧有没有被拒。
      // 两块的高度都是 min-height:0 + 内部滚动，整页不跟着事件条数变长。
      // ── 【两级导航 · 2026-11-26】开发者目录 + 单面板页 ──────────────
      // 目录页复用首页的 .eng-sv-cards（一行两张卡片），只是外面多一条说明。
      // 面板页改成"整块撑满剩余高度 + 内部滚动"，这样事件表再长也只滚面板本身，
      //   不会把整页顶长（用户抱怨的就是"往下滑要滑半日"）。
      .eng-sv-devdir { display: flex; flex-direction: column; min-height: 0; }
      .eng-sv-devdir .eng-sv-cards { padding: 16px; }
      .eng-sv-devdir-note {
        margin: 0 16px 16px; padding: 9px 12px; border-radius: 8px;
        background: var(--sv-canvas); color: var(--sv-muted); font-size: 12px; line-height: 1.6;
      }
      .eng-sv-devpage { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
      .eng-sv-devpage > .eng-sv-box { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
      .eng-sv-monlog { display: flex; flex-direction: column; min-height: 0; overflow: auto; }
      .eng-mlog { display: flex; flex-direction: column; gap: 8px; padding: 12px 16px; min-width: 0; }
      .eng-mlog-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
      .eng-mlog-title { font-size: 14px; font-weight: 680; color: var(--sv-ink); }
      .eng-mlog-meta { color: var(--sv-muted); font-size: 12px; }
      .eng-mlog-spacer { flex: 1 1 auto; }
      .eng-mlog-detail { color: var(--sv-muted); font-size: 13px; }
      .eng-mlog-warn { display: grid; gap: 3px; padding: 7px 10px; border-radius: 7px;
        background: #fdf6ec; border: 1px solid #f0d9b5; color: #7a4b12; font-size: 12px; }
      .eng-mlog-empty { padding: 14px 16px; border-radius: 8px; background: var(--sv-canvas);
        color: var(--sv-muted); font-size: 13px; display: grid; gap: 4px; }
      .eng-mlog-empty.err { background: #fdf0ee; color: #a3231a; }
      .eng-mlog-empty.off { background: #f4f2f0; color: #6b625c; }
      .eng-mlog-empty.off strong { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
      .eng-mlog-dashboard { display: grid; gap: 12px; }
      .eng-mlog-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px),1fr)); gap: 8px; }
      .eng-mlog-metric { display: grid; align-content: start; gap: 3px; padding: 10px 12px; border: 1px solid var(--sv-border); border-radius: 8px; background: var(--sv-canvas); overflow-wrap: anywhere; }
      .eng-mlog-metric span, .eng-mlog-metric small { color: var(--sv-muted); font-size: 12px; }
      .eng-mlog-block { display: grid; gap: 8px; border-top: 1px solid var(--sv-border); padding-top: 12px; }
      .eng-mlog-head input, .eng-mlog-head select { border: 1px solid var(--sv-border); border-radius: 7px; padding: 5px 8px; color: var(--sv-ink); background: var(--sv-paper); font: inherit; max-width: 100%; }
      .eng-mlog-parts, .eng-mlog-events { margin: 0; padding: 0; list-style: none; border: 1px solid var(--sv-border); border-radius: 8px; max-height: 340px; overflow: auto; }
      .eng-mlog-parts li, .eng-mlog-events li { display: grid; grid-template-columns: minmax(0, 170px) minmax(0, 1fr); gap: 2px 14px; padding: 8px 10px; font-size: 12px; overflow-wrap: anywhere; }
      .eng-mlog-parts li + li, .eng-mlog-events li + li { border-top: 1px solid var(--sv-border); }
      .eng-mlog-parts small { grid-column: 1 / -1; }
      .eng-mlog-events code, .eng-mlog-events p, .eng-mlog-event-time, .eng-mlog-parts small { color: var(--sv-muted); }
      .eng-mlog-event-time { display: grid; align-content: start; }
      @container (max-width: 430px) { .eng-mlog-events li { grid-template-columns: minmax(0, 1fr); } .eng-mlog-event-time { display: flex; gap: 8px; } }
      ` +


      // ── 极窄屏(<900px)：面板内部纵向堆叠（目录在上、日志在下）──────
      // 注意：仍是【流内】布局，不做任何覆盖。
      '.eng-console.stacked{flex-direction:column;flex:0 0 auto;width:100%;max-width:100%}' +
      '.eng-console.stacked .eng-tree{' +
        'flex:0 0 auto;max-width:none;width:100%;max-height:34vh;' +
        'border-right:none;border-bottom:1px solid #cbd5e1}' +
      '.eng-console.stacked .eng-detail{flex:1 1 auto;min-height:0}' +

      // ── 【折叠态】右边缘的竖向小标签（优雅、轻量、不遮挡内容）────────
      // 这是面板收起时唯一的可见元素：贴右边缘垂直居中，
      // 圆角只圆左侧两角，像"抽屉拉手"，配色沿用主色调蓝色。
      '.eng-fab{' +
        'align-items:center;background:linear-gradient(180deg,#3b82f6,#2563eb);' +
        'border:1px solid #2563eb;border-right:none;' +
        'border-radius:10px 0 0 10px;' +
        'box-shadow:-2px 0 10px rgba(37,99,235,.22);' +
        'color:#fff;cursor:pointer;display:flex;flex-direction:column;gap:6px;' +
        'font-size:11px;font-weight:600;letter-spacing:.08em;' +
        'padding:12px 7px;' +
        'position:fixed;right:0;top:50%;z-index:25;' +
        // 动画：进出场都平滑
        'transform:translateY(-50%) translateX(0);' +
        'transition:transform .22s cubic-bezier(.4,0,.2,1),' +
                   'box-shadow .2s ease,background .2s ease' +
      '}' +
      '.eng-fab:hover{' +
        'background:linear-gradient(180deg,#2563eb,#1d4ed8);' +
        'box-shadow:-3px 0 16px rgba(37,99,235,.34);' +
        'transform:translateY(-50%) translateX(-2px)' +
      '}' +
      // ── 【本次改动·Bug4】可拖动 ───────────────────────────────────────
      // 拖动中：禁用过渡（否则会拖出"橡皮筋"延迟），并换成抓手光标。
      // 位置由 JS 写内联 left/top，此时 transform 已被内联样式清掉。
      '.eng-fab{draggable:false}' +
      '.eng-fab.dragging{' +
        'transition:none!important;cursor:grabbing!important;' +
        'box-shadow:-4px 0 22px rgba(37,99,235,.42);z-index:40' +
      '}' +
      '.eng-fab:active{cursor:grabbing}' +
      // 有子代理在运行时切换为绿色，一眼可辨
      '.eng-fab.run{background:linear-gradient(180deg,#22c55e,#16a34a);border-color:#16a34a}' +
      '.eng-fab.run:hover{background:linear-gradient(180deg,#16a34a,#15803d);box-shadow:-3px 0 16px rgba(22,163,74,.34)}' +
      // ── 【小标签吸附】贴左边时的视觉镜像（圆角/阴影/描边都要反过来）──────
      //   同一颗按钮要能在左/右两侧都像"抽屉拉手"，否则贴左会变成"断口朝外"。
      '.eng-fab.left{' +
        'border:1px solid #2563eb;border-left:none;' +
        'border-radius:0 10px 10px 0;' +
        'box-shadow:2px 0 10px rgba(37,99,235,.22)' +
      '}' +
      '.eng-fab.left:hover{' +
        'box-shadow:3px 0 16px rgba(37,99,235,.34);' +
        'transform:translateX(2px)' +
      '}' +
      '.eng-fab.left.run{background:linear-gradient(180deg,#22c55e,#16a34a);border-color:#16a34a}' +
      '.eng-fab.left.run:hover{background:linear-gradient(180deg,#16a34a,#15803d);box-shadow:3px 0 16px rgba(22,163,74,.34)}' +
      // 拖动中：吸附动画必须关掉，否则会拖出橡皮筋延迟
      '.eng-fab.dragging{transition:none!important}' +
      '.eng-fab-ico{font-size:12px;line-height:1;opacity:.85}' +
      '.eng-fab-txt{writing-mode:vertical-rl;text-orientation:mixed;line-height:1.15}' +
      '.eng-fab-badge{' +
        'background:rgba(255,255,255,.24);border-radius:9px;' +
        'font-size:10px;font-weight:700;padding:1.5px 5px;min-width:16px;text-align:center' +
      '}' +
      '.eng-fab-dot{' +
        'background:#fbbf24;border-radius:50%;height:7px;width:7px;' +
        'box-shadow:0 0 0 2px rgba(255,255,255,.35);' +
        'animation:eng-pulse 1.3s ease-in-out infinite' +
      '}' +

      // ── 面板顶部的折叠/关闭按钮（明显、易点）─────────────────────
      '.eng-collapse{' +
        'align-items:center;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:6px;' +
        'color:#475569;cursor:pointer;display:inline-flex;flex:none;' +
        'font-size:12px;font-weight:700;gap:3px;height:26px;padding:0 9px;white-space:nowrap' +
      '}' +
      '.eng-collapse:hover{background:#e2e8f0;color:#1e293b}' +

      // ── 底部输入框：严格随主区域宽度，不被侧栏挤压变形 ──────────────
      // 主区域子项允许收缩（min-width:0），输入框本身限制最大宽度，
      // 保证侧边栏展开时输入框跟着主区域一起变窄、而不是溢出或被压扁。
      'body.' + DOCK_CLASS + ' div[style*="grid-template-columns"]>*{min-width:0}' +
      'body.' + DOCK_CLASS + ' textarea,body.' + DOCK_CLASS + ' [contenteditable="true"]{' +
        'max-width:100%;box-sizing:border-box;overflow-wrap:break-word;word-break:break-word' +
      '}' +



      // ── Markdown 渲染后的排版（子代理面板与工具卡正文）────────
      '.eng-md-p{margin:0}' +
      '.eng-md-p + .eng-md-p{margin-top:6px}' +
      '.eng-md-h{font-weight:700;line-height:1.5;margin:8px 0 4px}' +
      '.eng-md-h1{font-size:14px}' +
      '.eng-md-h2{font-size:13.5px}' +
      '.eng-md-h3{font-size:13px}' +
      '.eng-md-h4,.eng-md-h5,.eng-md-h6{font-size:12.5px}' +
      '.eng-md-h:first-child{margin-top:0}' +
      '.eng-md-list{margin:4px 0;padding-left:18px}' +
      '.eng-md-list li{margin:2px 0}' +
      // 【本次改动】子代理面板里的 Markdown：紧凑一些，
      //   并与 .eng-think / .eng-bubble 的灰黑配色对齐（不抢正文）。
      '.eng-log .eng-md-p{margin:0}' +
      '.eng-log .eng-md-p + .eng-md-p{margin-top:5px}' +
      '.eng-log .eng-md-h{font-weight:700;line-height:1.45;margin:7px 0 3px}' +
      '.eng-log .eng-md-list{margin:3px 0;padding-left:16px}' +
      '.eng-log .eng-md-quote{margin:4px 0}' +
      '.eng-log strong{font-weight:700;color:var(--dsw-alias-label-primary,#0f172a)}' +
      '.eng-log em{font-style:italic;opacity:.92}' +
      '.eng-md-code{' +
        'background:rgba(37,99,235,.10);border-radius:4px;font-family:ui-monospace,' +
        'SFMono-Regular,Consolas,monospace;font-size:11.5px;padding:1px 4px' +
      '}' +
      '.eng-md-pre{' +
        'background:var(--dsw-alias-bg-layer-3,rgba(15,23,42,.06));border-radius:8px;' +
        'font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;' +
        'line-height:1.6;margin:6px 0;overflow-x:auto;padding:8px 10px;' +
        'white-space:pre' +
      '}' +
      '.eng-md-pre code{font-family:inherit}' +
      '.eng-md-quote{' +
        'border-left:3px solid var(--dsw-alias-border-l2,#cbd5e1);' +
        'color:var(--dsw-alias-label-secondary,#475569);margin:6px 0;padding:2px 0 2px 9px' +
      '}' +
      '.eng-md-hr{border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb);margin:8px 0}' +
      '.eng-md-link{color:var(--dsw-alias-state-business-primary,#2563eb);text-decoration:underline}' +

      // ══ 【工程人设】设置页填空 ══════════════════════════════════════════
      '.eng-persona{display:flex;flex-direction:column;gap:8px;padding:10px 2px 2px}' +
      '.eng-persona-in{' +
        'background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.03));' +
        'border:1px solid var(--dsw-alias-border-l2,#d0d5dd);border-radius:10px;' +
        'box-sizing:border-box;color:var(--dsw-alias-label-primary,#111827);' +
        'font-family:inherit;font-size:12.5px;line-height:1.7;' +
        'min-height:120px;outline:none;padding:9px 11px;resize:vertical;width:100%' +
      '}' +
      '.eng-persona-in:focus{border-color:var(--dsw-alias-state-business-primary,#2563eb)}' +
      '.eng-persona-ft{align-items:center;display:flex;gap:10px;justify-content:space-between}' +
      '.eng-persona-state{color:var(--dsw-alias-label-tertiary,#8b95a3);font-size:11.5px;min-width:0}' +
      '.eng-persona-save{' +
        'background:var(--dsw-alias-state-business-primary,#2563eb);border:0;border-radius:7px;' +
        'color:#fff;cursor:pointer;flex:none;font-family:inherit;font-size:12px;' +
        'font-weight:600;padding:6px 16px' +
      '}' +
      '.eng-persona-save:disabled{' +
        'background:var(--dsw-alias-border-l2,#cbd5e1);cursor:default' +
      '}' +
      '@media(prefers-color-scheme:dark){' +
        '.eng-persona-in{background:#22262e;border-color:#3a4048;color:#e5e7eb}' +
      '}',

      // ══ 【工程模式专属插件页 · v2 重设计】目录页 ═══════════════════════════════════
      // 设计目标：
      //   ① 可读性优先：页面自带不透明渐变底 + 完整设计令牌，不再让壁纸从文字底下透出；
      //   ② 信息架构：页头（标题 / 状态概览 / 刷新）→ 筛选工具栏（类型页签 + 搜索）
      //      → 主区（左侧目录 + 右侧详情）；
      //   ③ 详情层次：Hero（图标 / 名称 / 状态版本标签 / 摘要）→ 七阶段定位条
      //      → 「它做什么」「它守的门」「在哪能看到它」→ 技术信息（入口 / 路径 / 文档，可复制）。
      // 所有颜色只发生在 .eng-cat 作用域内；不依赖壁纸或玻璃插件的私有变量。
      // 只读：不装不卸不改 profile —— 这是目录，不是管理器。
      `/* ── 根容器与主题令牌（亮色默认） ─────────────────────────────────── */
      .eng-cat{
        --cat-font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
        --cat-panel:rgba(255,255,255,.82);
        --cat-input-bg:rgba(255,255,255,.78);
        --cat-inset:rgba(244,248,253,.62);
        --cat-raised:rgba(15,23,42,.055);
        --cat-raised-hover:rgba(15,23,42,.10);
        --cat-tabs-bg:rgba(233,239,247,.72);
        --cat-tab-active:#ffffff;
        --cat-tab-active-border:#cfdbeb;
        --cat-tab-active-text:#1d4ed8;
        --cat-tab-shadow:0 1px 2px rgba(15,23,42,.08);
        --cat-border:#dce5f0;
        --cat-border-strong:#c5d3e4;
        --cat-divider:#edf1f7;
        --cat-text:#122033;
        --cat-text-2:#3d5069;
        --cat-text-3:#667891;
        --cat-accent:#2563eb;
        --cat-accent-text:#1d4ed8;
        --cat-accent-soft:#eef4ff;
        --cat-accent-soft-strong:#e2edff;
        --cat-accent-border:#bdd4fb;
        --cat-item-hover:#f2f6fb;
        --cat-item-active:#eaf2ff;
        --cat-detail-glow:rgba(37,99,235,.07);
        --cat-shadow:0 12px 30px rgba(30,64,120,.08),0 1px 2px rgba(15,23,42,.04);
        --cat-scroll-thumb:rgba(100,116,139,.34);
        --cat-scroll-thumb-hover:rgba(100,116,139,.55);
        --cat-green:#15803d;
        --cat-green-dot:#16a34a;
        --cat-green-soft:#e9f9ef;
        --cat-green-border:#b5e4c6;
        --cat-amber:#a85307;
        --cat-amber-dot:#f59e0b;
        --cat-amber-soft:#fff5e2;
        --cat-amber-border:#f3d39c;
        --cat-gray:#4f6077;
        --cat-gray-dot:#94a3b8;
        --cat-gray-soft:#eef2f7;
        --cat-gray-border:#d2dce8;
        --cat-kind-plugin-text:#1d4ed8;
        --cat-kind-plugin-bg:#eaf2ff;
        --cat-kind-plugin-border:#c7dcff;
        --cat-kind-engine-text:#0e7490;
        --cat-kind-engine-bg:#e2f7fc;
        --cat-kind-engine-border:#b1e3ef;
        --cat-kind-skill-text:#6d28d9;
        --cat-kind-skill-bg:#f2ebff;
        --cat-kind-skill-border:#dccbff;
        --cat-gate-text:#0e7490;
        --cat-gate-border:#b4e2ee;
        --cat-red:#b42318;
        --cat-red-soft:#fef3f2;
        --cat-red-border:#fecdca;
        /* 背景留给 DSH 自己：透明根，直接透出宿主主题 / 壁纸。 */
        background:transparent;
        box-sizing:border-box;
        container-name:engcat;
        container-type:inline-size;
        color:var(--cat-text);
        font-family:inherit;
        height:100%;
        overflow-x:hidden;
        overflow-y:auto;
        /* 顶部只留 6px：宿主标题栏（Windows 40px）已把主面板压到标题栏下方，原 22px 会让整页
           （标题/工具栏/目录）偏下；底部与左右保持原值，只把整页整体上提。 */
        padding:6px 26px 24px;
        scrollbar-color:var(--cat-scroll-thumb) transparent;
        scrollbar-width:thin;
        -webkit-font-smoothing:antialiased;
      }
      body[data-ds-dark-theme] .eng-cat,
      html[data-ds-dark-theme] .eng-cat{
        --cat-panel:rgba(13,22,38,.76);
        --cat-input-bg:rgba(5,11,22,.44);
        --cat-inset:rgba(5,11,22,.32);
        --cat-raised:rgba(148,163,184,.10);
        --cat-raised-hover:rgba(148,163,184,.17);
        --cat-tabs-bg:rgba(5,11,22,.44);
        --cat-tab-active:rgba(91,157,255,.19);
        --cat-tab-active-border:rgba(108,165,255,.38);
        --cat-tab-active-text:#dbeaff;
        --cat-tab-shadow:inset 0 1px 0 rgba(255,255,255,.05);
        --cat-border:rgba(148,163,184,.16);
        --cat-border-strong:rgba(148,163,184,.28);
        --cat-divider:rgba(148,163,184,.11);
        --cat-text:#eef3fb;
        --cat-text-2:#b9c7db;
        --cat-text-3:#8797ae;
        --cat-accent:#5b9dff;
        --cat-accent-text:#8cc0ff;
        --cat-accent-soft:rgba(79,140,255,.13);
        --cat-accent-soft-strong:rgba(79,140,255,.22);
        --cat-accent-border:rgba(108,165,255,.38);
        --cat-item-hover:rgba(148,163,184,.075);
        --cat-item-active:rgba(91,157,255,.14);
        --cat-detail-glow:rgba(65,132,255,.13);
        --cat-shadow:0 22px 48px rgba(2,6,16,.42),inset 0 1px 0 rgba(255,255,255,.035);
        --cat-scroll-thumb:rgba(148,163,184,.26);
        --cat-scroll-thumb-hover:rgba(148,163,184,.45);
        --cat-green:#5fe0a6;
        --cat-green-dot:#3ddc97;
        --cat-green-soft:rgba(52,211,153,.11);
        --cat-green-border:rgba(52,211,153,.3);
        --cat-amber:#f8c56a;
        --cat-amber-dot:#f6b955;
        --cat-amber-soft:rgba(245,158,11,.12);
        --cat-amber-border:rgba(245,158,11,.32);
        --cat-gray:#a5b3c7;
        --cat-gray-dot:#96a5ba;
        --cat-gray-soft:rgba(148,163,184,.1);
        --cat-gray-border:rgba(148,163,184,.24);
        --cat-kind-plugin-text:#8fb8ff;
        --cat-kind-plugin-bg:rgba(81,137,255,.14);
        --cat-kind-plugin-border:rgba(109,158,255,.3);
        --cat-kind-engine-text:#67d9f2;
        --cat-kind-engine-bg:rgba(34,185,217,.12);
        --cat-kind-engine-border:rgba(70,200,230,.28);
        --cat-kind-skill-text:#bfa8ff;
        --cat-kind-skill-bg:rgba(155,124,255,.13);
        --cat-kind-skill-border:rgba(170,146,255,.28);
        --cat-gate-text:#73d8ef;
        --cat-gate-border:rgba(73,197,224,.26);
        --cat-red:#ff9b9b;
        --cat-red-soft:rgba(248,113,113,.11);
        --cat-red-border:rgba(248,113,113,.32);
      }
      .eng-cat *{box-sizing:border-box}
      .eng-cat ::selection{background:rgba(91,157,255,.3)}
      .eng-cat::-webkit-scrollbar,.eng-cat-list::-webkit-scrollbar,.eng-cat-detail::-webkit-scrollbar{width:10px;height:10px}
      .eng-cat::-webkit-scrollbar-thumb,.eng-cat-list::-webkit-scrollbar-thumb,.eng-cat-detail::-webkit-scrollbar-thumb{background:var(--cat-scroll-thumb);background-clip:padding-box;border:3px solid transparent;border-radius:999px}
      .eng-cat::-webkit-scrollbar-thumb:hover,.eng-cat-list::-webkit-scrollbar-thumb:hover,.eng-cat-detail::-webkit-scrollbar-thumb:hover{background:var(--cat-scroll-thumb-hover);background-clip:padding-box;border:3px solid transparent}
      /* 页头 / 工具栏 / 主区三段间距 14→10：工具栏（类型页签 + 搜索框）与右栏专家卡/详情整体再上提一截。 */
      .eng-cat-shell{display:flex;flex-direction:column;gap:10px;height:100%;margin:0 auto;max-width:1360px;min-height:0;width:100%}

      /* ── 页头 ─────────────────────────────────────────────────────────── */
      .eng-cat-top{align-items:flex-start;display:flex;flex:none;gap:18px;justify-content:space-between}
      .eng-cat-heading{min-width:0}
      .eng-cat-eyebrow{align-items:center;color:var(--cat-accent-text);display:flex;font-size:11px;font-weight:650;gap:7px;letter-spacing:.14em;line-height:16px;margin:0}
      .eng-cat-eyebrow::before{background:var(--cat-accent);border-radius:999px;box-shadow:0 0 0 3px var(--cat-accent-soft);content:"";flex:none;height:6px;width:6px}
      .eng-cat-hd-t{color:var(--cat-text);font-size:26px;font-weight:650;letter-spacing:-.01em;line-height:36px;margin:0}
      .eng-cat-hd-s{color:var(--cat-text-2);font-size:13.5px;line-height:21px;margin:2px 0 0;max-width:900px}
      .eng-cat-hd-b{align-items:center;display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
      .eng-cat-kpi{align-items:center;border:1px solid transparent;border-radius:999px;color:var(--cat-text-2);display:inline-flex;font-size:11.5px;gap:6px;height:26px;line-height:1;padding:0 11px;white-space:nowrap}
      .eng-cat-kpi b{font-variant-numeric:tabular-nums;font-weight:700}
      .eng-cat-kpi.total{background:var(--cat-raised);border-color:var(--cat-border)}
      .eng-cat-kpi.total b{color:var(--cat-text)}
      .eng-cat-kpi.installed{background:var(--cat-green-soft);border-color:var(--cat-green-border);color:var(--cat-green)}
      .eng-cat-kpi.source{background:var(--cat-amber-soft);border-color:var(--cat-amber-border);color:var(--cat-amber)}
      .eng-cat-kpi.missing{background:var(--cat-gray-soft);border-color:var(--cat-gray-border);color:var(--cat-gray)}
      .eng-cat-top-actions{align-items:center;display:flex;flex:none;gap:10px;padding-top:18px}
      .eng-cat-refresh{align-items:center;background:var(--cat-accent-soft);border:1px solid var(--cat-accent-border);border-radius:9px;color:var(--cat-accent-text);cursor:pointer;display:inline-flex;font:inherit;font-size:12.5px;font-weight:600;gap:6px;height:34px;line-height:1;padding:0 14px 0 11px;transition:background-color .14s ease,border-color .14s ease,opacity .14s ease;white-space:nowrap}
      .eng-cat-refresh:hover:not(:disabled){background:var(--cat-accent-soft-strong);border-color:var(--cat-accent)}
      .eng-cat-refresh:focus-visible{outline:2px solid var(--cat-accent);outline-offset:2px}
      .eng-cat-refresh:disabled{cursor:default;opacity:.72}
      .eng-cat-refresh-ico{align-items:center;display:inline-flex;flex:none;height:14px;justify-content:center;width:14px}
      .eng-cat-refresh-ico.spin{animation:eng-cat-spin .85s linear infinite}
      @keyframes eng-cat-spin{to{transform:rotate(360deg)}}

      /* ── 工具栏：类型分段 + 搜索 ──────────────────────────────────────── */
      .eng-cat-toolbar{align-items:center;display:flex;flex:none;flex-wrap:wrap;gap:10px 14px;justify-content:space-between}
      .eng-cat-tabs{align-items:center;background:var(--cat-tabs-bg);border:1px solid var(--cat-border);border-radius:11px;display:inline-flex;flex-wrap:wrap;gap:2px;max-width:100%;padding:3px}
      .eng-cat-tab{align-items:center;background:transparent;border:1px solid transparent;border-radius:8px;color:var(--cat-text-3);cursor:pointer;display:inline-flex;font:inherit;font-size:12.5px;font-weight:550;gap:6px;height:30px;line-height:1;padding:0 12px;transition:background-color .13s ease,color .13s ease,border-color .13s ease;white-space:nowrap}
      .eng-cat-tab:hover{color:var(--cat-text)}
      .eng-cat-tab:focus-visible{outline:2px solid var(--cat-accent);outline-offset:1px}
      .eng-cat-tab[aria-pressed="true"]{background:var(--cat-tab-active);border-color:var(--cat-tab-active-border);box-shadow:var(--cat-tab-shadow);color:var(--cat-tab-active-text);font-weight:600}
      .eng-cat-tab-n{border-radius:999px;font-size:10.5px;font-variant-numeric:tabular-nums;font-weight:650;line-height:17px;min-width:19px;opacity:.72;padding:0 5px;text-align:center}
      .eng-cat-tab[aria-pressed="true"] .eng-cat-tab-n{background:rgba(127,127,127,.13);opacity:1}
      .eng-cat-search{align-items:center;background:var(--cat-input-bg);border:1px solid var(--cat-border);border-radius:10px;display:flex;flex:0 1 300px;gap:7px;height:36px;min-width:210px;padding:0 6px 0 11px;transition:border-color .14s ease,box-shadow .14s ease}
      .eng-cat-search:focus-within{border-color:var(--cat-accent-border);box-shadow:0 0 0 3px var(--cat-accent-soft)}
      .eng-cat-search-ico{align-items:center;color:var(--cat-text-3);display:inline-flex;flex:none}
      .eng-cat-search-in{-webkit-appearance:none;appearance:none;background:transparent;border:0;color:var(--cat-text);flex:1;font:inherit;font-size:12.5px;height:100%;line-height:normal;min-width:0;outline:none;padding:0}
      .eng-cat-search-in::placeholder{color:var(--cat-text-3);opacity:.9}
      .eng-cat-search-in::-webkit-search-cancel-button,.eng-cat-search-in::-webkit-search-decoration{-webkit-appearance:none;appearance:none;display:none}
      .eng-cat-search-x{align-items:center;background:var(--cat-raised);border:0;border-radius:999px;color:var(--cat-text-2);cursor:pointer;display:inline-flex;flex:none;font:inherit;font-size:14px;height:20px;justify-content:center;line-height:1;padding:0;width:20px}
      .eng-cat-search-x:hover{background:var(--cat-raised-hover);color:var(--cat-text)}
      .eng-cat-search-x:focus-visible{outline:2px solid var(--cat-accent);outline-offset:1px}

      /* ── 主区：目录 + 详情 ────────────────────────────────────────────── */
      .eng-cat-main{display:grid;flex:1 1 auto;gap:14px;grid-template-columns:minmax(280px,348px) minmax(0,1fr);min-height:0}
      .eng-cat-list-panel{-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);background:var(--cat-panel);border:1px solid var(--cat-border);border-radius:16px;box-shadow:var(--cat-shadow);display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden}
      .eng-cat-list-head{align-items:center;border-bottom:1px solid var(--cat-divider);display:flex;flex:none;gap:8px;justify-content:space-between;min-height:43px;padding:0 16px}
      .eng-cat-list-title{color:var(--cat-text);font-size:12px;font-weight:650;letter-spacing:.04em;line-height:18px}
      .eng-cat-list-meta{color:var(--cat-text-3);font-size:11.5px;font-variant-numeric:tabular-nums;line-height:18px}
      .eng-cat-list{flex:1 1 auto;min-height:0;overflow-y:auto;padding:3px 8px 10px;scrollbar-color:var(--cat-scroll-thumb) transparent;scrollbar-width:thin}
      .eng-cat-grp{align-items:center;color:var(--cat-text-3);display:flex;font-size:11px;font-weight:650;gap:6px;letter-spacing:.055em;line-height:17px;padding:12px 9px 5px}
      .eng-cat-grp:first-child{padding-top:9px}
      .eng-cat-grp-mark{border-radius:2px;flex:none;height:8px;width:8px}
      .eng-cat-grp-mark.plugin{background:var(--cat-kind-plugin-text)}
      .eng-cat-grp-mark.engine{background:var(--cat-kind-engine-text)}
      .eng-cat-grp-mark.skill{background:var(--cat-kind-skill-text)}
      .eng-cat-grp-n{font-variant-numeric:tabular-nums;font-weight:550;letter-spacing:0;margin-left:auto;opacity:.78}
      .eng-cat-grp-mark.editable{background:var(--cat-accent)}
      .eng-cat-ico.editable{background:var(--cat-accent-soft);border-color:var(--cat-accent-border);color:var(--cat-accent-text)}
      .eng-cat-item{align-items:center;background:transparent;border:0;border-radius:10px;color:inherit;cursor:pointer;display:flex;font:inherit;gap:11px;min-width:0;padding:8px 10px;position:relative;text-align:left;transition:background-color .13s ease;width:100%}
      .eng-cat-item + .eng-cat-item{margin-top:1px}
      .eng-cat-item:hover{background:var(--cat-item-hover)}
      .eng-cat-item.on{background:var(--cat-item-active)}
      .eng-cat-item.on::before{background:var(--cat-accent);border-radius:0 3px 3px 0;content:"";height:22px;left:0;position:absolute;top:50%;transform:translateY(-50%);width:3px}
      .eng-cat-item:focus-visible{outline:2px solid var(--cat-accent);outline-offset:-2px}
      .eng-cat-ico{align-items:center;border:1px solid transparent;border-radius:10px;display:inline-flex;flex:none;height:34px;justify-content:center;width:34px}
      .eng-cat-ico.plugin{background:var(--cat-kind-plugin-bg);border-color:var(--cat-kind-plugin-border);color:var(--cat-kind-plugin-text)}
      .eng-cat-ico.engine{background:var(--cat-kind-engine-bg);border-color:var(--cat-kind-engine-border);color:var(--cat-kind-engine-text)}
      .eng-cat-ico.skill{background:var(--cat-kind-skill-bg);border-color:var(--cat-kind-skill-border);color:var(--cat-kind-skill-text)}
      .eng-cat-txt{display:flex;flex:1;flex-direction:column;gap:2px;min-width:0}
      .eng-cat-name{color:var(--cat-text);font-size:13px;font-weight:550;line-height:19px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .eng-cat-item.on .eng-cat-name{color:var(--cat-accent-text);font-weight:650}
      .eng-cat-sub{color:var(--cat-text-2);font-size:11.5px;line-height:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .eng-cat-item-end{align-items:center;display:flex;flex:none;padding-left:1px}
      .eng-cat-dot{border-radius:999px;display:inline-block;flex:none;height:7px;width:7px}
      .eng-cat-dot.installed{background:var(--cat-green-dot)}
      .eng-cat-dot.source{background:var(--cat-amber-dot)}
      .eng-cat-dot.missing{background:var(--cat-gray-dot)}
      .eng-cat-kpi .eng-cat-dot{box-shadow:0 0 0 2px rgba(127,127,127,.10)}

      /* ── 详情面板 ─────────────────────────────────────────────────────── */
      .eng-cat-detail{-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);background-color:var(--cat-panel);background-image:radial-gradient(560px 190px at 0% 0%,var(--cat-detail-glow),transparent 72%);background-repeat:no-repeat;border:1px solid var(--cat-border);border-radius:16px;box-shadow:var(--cat-shadow);display:flex;flex-direction:column;gap:16px;min-height:0;min-width:0;overflow-y:auto;padding:24px 26px 16px;position:relative;scrollbar-color:var(--cat-scroll-thumb) transparent;scrollbar-width:thin}
      .eng-cat-detail-wrap{container:engdetail / inline-size;display:flex;flex-direction:column;min-height:0;min-width:0}
      .eng-cat-detail-wrap>.eng-cat-detail{flex:1 1 auto;min-height:0}
      .eng-cat-detail-wrap.is-cards{overflow-y:auto;scrollbar-width:thin}
      .eng-cat-hero{align-items:flex-start;display:flex;flex:none;gap:16px;min-width:0}
      .eng-cat-hero-ico{align-items:center;border:1px solid transparent;border-radius:15px;display:inline-flex;flex:none;height:56px;justify-content:center;width:56px}
      .eng-cat-hero-ico.k-plugin{background:var(--cat-kind-plugin-bg);border-color:var(--cat-kind-plugin-border);color:var(--cat-kind-plugin-text)}
      .eng-cat-hero-ico.k-engine{background:var(--cat-kind-engine-bg);border-color:var(--cat-kind-engine-border);color:var(--cat-kind-engine-text)}
      .eng-cat-hero-ico.k-skill{background:var(--cat-kind-skill-bg);border-color:var(--cat-kind-skill-border);color:var(--cat-kind-skill-text)}
      .eng-cat-hero-body{flex:1;min-width:0}
      .eng-cat-title-row{align-items:center;display:flex;flex-wrap:wrap;gap:8px 11px;min-width:0}
      .eng-cat-dt{color:var(--cat-text);font-size:22px;font-weight:650;letter-spacing:-.01em;line-height:30px;margin:0;overflow-wrap:anywhere}
      .eng-cat-badges{align-items:center;display:inline-flex;flex-wrap:wrap;gap:6px}
      .eng-cat-tag{align-items:center;border:1px solid transparent;border-radius:6px;display:inline-flex;font-size:11px;font-weight:600;gap:5px;height:22px;line-height:1;padding:0 8px;white-space:nowrap}
      .eng-cat-tag.status-installed{background:var(--cat-green-soft);border-color:var(--cat-green-border);color:var(--cat-green)}
      .eng-cat-tag.status-source{background:var(--cat-amber-soft);border-color:var(--cat-amber-border);color:var(--cat-amber)}
      .eng-cat-tag.status-missing{background:var(--cat-gray-soft);border-color:var(--cat-gray-border);color:var(--cat-gray)}
      .eng-cat-tag.k-plugin{background:var(--cat-kind-plugin-bg);border-color:var(--cat-kind-plugin-border);color:var(--cat-kind-plugin-text)}
      .eng-cat-tag.k-engine{background:var(--cat-kind-engine-bg);border-color:var(--cat-kind-engine-border);color:var(--cat-kind-engine-text)}
      .eng-cat-tag.k-skill{background:var(--cat-kind-skill-bg);border-color:var(--cat-kind-skill-border);color:var(--cat-kind-skill-text)}
      .eng-cat-tag.stage{background:var(--cat-raised);border-color:var(--cat-border);color:var(--cat-text-2);font-weight:550}
      .eng-cat-tag .eng-cat-dot{box-shadow:none;height:6px;width:6px}
      .eng-cat-ds{color:var(--cat-text-2);font-size:14px;line-height:1.72;margin:8px 0 0;max-width:70ch;overflow-wrap:anywhere}

      /* 七阶段流程定位条 */
      .eng-cat-flow{background:var(--cat-inset);border:1px solid var(--cat-border);border-radius:12px;flex:none;padding:12px 14px 13px}
      .eng-cat-sec-row{align-items:baseline;display:flex;flex-wrap:wrap;gap:4px 10px;margin-bottom:9px}
      .eng-cat-sec-h{color:var(--cat-text);font-size:12.5px;font-weight:650;letter-spacing:.01em;line-height:20px;margin:0}
      .eng-cat-flow-note{color:var(--cat-text-3);font-size:11.5px;line-height:18px}
      .eng-cat-stages{display:grid;gap:6px;grid-template-columns:repeat(7,minmax(0,1fr));list-style:none;margin:0;padding:0}
      .eng-cat-stage{align-items:center;background:var(--cat-raised);border:1px solid var(--cat-border);border-radius:8px;color:var(--cat-text-3);display:flex;font-size:12px;gap:6px;height:34px;line-height:1;min-width:0;padding:0 9px;white-space:nowrap}
      .eng-cat-stage-idx{flex:none;font-family:var(--cat-font-mono);font-size:10px;font-weight:600;letter-spacing:.02em;opacity:.78}
      .eng-cat-stage-name{font-weight:inherit;overflow:hidden;text-overflow:ellipsis}
      .eng-cat-stage.on{background:var(--cat-accent-soft);border-color:var(--cat-accent-border);color:var(--cat-accent-text);font-weight:600}
      .eng-cat-stage.on:not(.all){background:var(--cat-accent-soft-strong);box-shadow:inset 0 0 0 1px var(--cat-accent-border)}

      /* 职责 / 门禁 / 落点 */
      .eng-cat-cols{align-items:start;display:grid;flex:none;gap:14px;grid-template-columns:minmax(0,1.32fr) minmax(220px,.68fr);min-width:0}
      .eng-cat-card{background:var(--cat-inset);border:1px solid var(--cat-border);border-radius:12px;min-width:0;padding:15px 16px}
      .eng-cat-card-head{align-items:center;display:flex;gap:7px;margin-bottom:10px}
      .eng-cat-card-ico{color:var(--cat-accent-text);display:inline-flex;flex:none}
      .eng-cat-role-list{display:flex;flex-direction:column;gap:9px}
      .eng-cat-role{align-items:flex-start;display:flex;gap:9px;min-width:0}
      .eng-cat-role-idx{background:var(--cat-accent-soft);border-radius:6px;color:var(--cat-accent-text);flex:none;font-family:var(--cat-font-mono);font-size:10px;font-weight:600;height:20px;line-height:20px;margin-top:1px;text-align:center;width:24px}
      .eng-cat-p{color:var(--cat-text-2);font-size:13px;line-height:1.78;margin:0;min-width:0;overflow-wrap:anywhere}
      .eng-cat-p + .eng-cat-p{margin-top:6px}
      .eng-cat-p strong{color:var(--cat-text);font-weight:650}
      .eng-cat-side{display:flex;flex-direction:column;gap:12px;min-width:0}
      .eng-cat-card-kicker{align-items:center;color:var(--cat-text-3);display:flex;gap:6px;margin-bottom:7px}
      .eng-cat-kicker-h{color:inherit;font-size:11.5px;font-weight:650;letter-spacing:.05em;line-height:16px;margin:0}
      .eng-cat-mini{align-items:center;display:inline-flex;flex:none}
      .eng-cat-gate.armed{border-color:var(--cat-gate-border)}
      .eng-cat-gate.armed .eng-cat-card-kicker{color:var(--cat-gate-text)}

      /* 技术信息 */
      .eng-cat-tech{background:var(--cat-inset);border:1px solid var(--cat-border);border-radius:12px;flex:none;padding:14px 16px 5px}
      .eng-cat-tech-list{display:flex;flex-direction:column;margin:0}
      .eng-cat-tech-row{align-items:center;border-top:1px solid var(--cat-divider);display:grid;gap:3px 14px;grid-template-columns:90px minmax(0,1fr) auto;min-height:40px;padding:8px 0}
      .eng-cat-tech-row dt{color:var(--cat-text-3);font-size:11.5px;font-weight:550;line-height:18px;margin:0}
      .eng-cat-tech-row dd{color:var(--cat-text-2);font-family:var(--cat-font-mono);font-size:12px;line-height:1.65;margin:0;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap;word-break:break-word}
      .eng-cat-copy{align-items:center;background:transparent;border:1px solid transparent;border-radius:7px;color:var(--cat-text-3);cursor:pointer;display:inline-flex;font:inherit;font-family:inherit;font-size:11px;font-weight:550;gap:4px;height:26px;line-height:1;padding:0 8px;transition:background-color .13s ease,color .13s ease,border-color .13s ease;white-space:nowrap}
      .eng-cat-copy:hover{background:var(--cat-raised);border-color:var(--cat-border);color:var(--cat-text)}
      .eng-cat-copy:focus-visible{outline:2px solid var(--cat-accent);outline-offset:1px}
      .eng-cat-copy.copied{background:var(--cat-green-soft);border-color:var(--cat-green-border);color:var(--cat-green)}
      .eng-cat-foot{align-items:center;color:var(--cat-text-3);display:flex;flex:none;font-size:11px;gap:6px;line-height:16px;margin-top:auto;padding-top:2px}
      .eng-cat-foot svg{flex:none;opacity:.85}

      /* 空状态 / 加载 / 失败 / 无匹配 */
      .eng-cat-state{-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);align-items:center;background:var(--cat-panel);border:1px solid var(--cat-border);border-radius:16px;box-shadow:var(--cat-shadow);display:flex;flex:1 1 auto;flex-direction:column;justify-content:center;min-height:260px;padding:32px 24px;text-align:center}
      .eng-cat-state-ico{align-items:center;border:1px solid transparent;border-radius:14px;display:inline-flex;height:48px;justify-content:center;margin-bottom:14px;width:48px}
      .eng-cat-state-error .eng-cat-state-ico{background:var(--cat-amber-soft);border-color:var(--cat-amber-border);color:var(--cat-amber)}
      .eng-cat-state-loading .eng-cat-state-ico{background:var(--cat-accent-soft);border-color:var(--cat-accent-border);color:var(--cat-accent-text)}
      .eng-cat-spinner{animation:eng-cat-spin .85s linear infinite;border:2px solid var(--cat-accent-border);border-radius:50%;border-top-color:var(--cat-accent);flex:none;height:22px;width:22px}
      .eng-cat-state-title{color:var(--cat-text);font-size:15px;font-weight:650;line-height:24px;margin:0}
      .eng-cat-state-text{color:var(--cat-text-2);font-size:12.5px;line-height:1.8;margin:6px 0 0;max-width:58ch;overflow-wrap:anywhere}
      .eng-cat-state-btn{align-items:center;background:var(--cat-accent-soft);border:1px solid var(--cat-accent-border);border-radius:9px;color:var(--cat-accent-text);cursor:pointer;display:inline-flex;font:inherit;font-size:12.5px;font-weight:600;gap:6px;height:34px;margin-top:16px;padding:0 14px;transition:background-color .14s ease,border-color .14s ease}
      .eng-cat-state-btn:hover{background:var(--cat-accent-soft-strong);border-color:var(--cat-accent)}
      .eng-cat-state-btn:focus-visible{outline:2px solid var(--cat-accent);outline-offset:2px}
      .eng-cat-detail-empty{align-items:center;justify-content:center;gap:10px;text-align:center}
      .eng-cat-empty-ico{align-items:center;background:var(--cat-raised);border:1px solid var(--cat-border);border-radius:13px;color:var(--cat-text-3);display:inline-flex;flex:none;height:44px;justify-content:center;width:44px}
      .eng-cat-empty{color:var(--cat-text-3);font-size:13px;line-height:1.78;margin:0;max-width:36ch}
      .eng-cat-noresult{align-items:center;display:flex;flex-direction:column;gap:5px;padding:38px 14px 30px;text-align:center}
      .eng-cat-noresult-ico{align-items:center;background:var(--cat-raised);border:1px solid var(--cat-border);border-radius:12px;color:var(--cat-text-3);display:inline-flex;height:38px;justify-content:center;margin-bottom:4px;width:38px}
      .eng-cat-noresult-t{color:var(--cat-text);font-size:13px;font-weight:650;line-height:20px}
      .eng-cat-linkbtn{background:transparent;border:1px solid var(--cat-accent-border);border-radius:8px;color:var(--cat-accent-text);cursor:pointer;font:inherit;font-size:12px;font-weight:550;height:28px;margin-top:8px;padding:0 12px;transition:background-color .13s ease}
      .eng-cat-linkbtn:hover{background:var(--cat-accent-soft)}
      .eng-cat-linkbtn:focus-visible{outline:2px solid var(--cat-accent);outline-offset:1px}

      /* ── 自适应（按主区自身宽度，不按视口）────────────────────────────── */
      @container engcat (max-width:900px){
        .eng-cat-shell{height:auto;min-height:100%}
        .eng-cat-main{display:flex;flex-direction:column;flex:0 0 auto}
        .eng-cat-list-panel{flex:none;max-height:310px}
        .eng-cat-detail-wrap>.eng-cat-detail{flex:none;min-height:280px;overflow:visible}
      }
      @container engdetail (max-width:870px){
        .eng-cat-stages{grid-template-columns:repeat(4,minmax(0,1fr))}
        .eng-cat-cols{grid-template-columns:minmax(0,1fr)}
      }
      @container engcat (max-width:560px){
        .eng-cat-top{flex-wrap:wrap}
        .eng-cat-top-actions{padding-top:0}
        .eng-cat-search{flex:1 1 100%;min-width:0}
        .eng-cat-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%}
        .eng-cat-tab{height:auto;justify-content:center;line-height:1.25;min-height:32px;padding:4px;white-space:normal}
        .eng-cat-manage .eng-row.sw{flex-wrap:wrap}
        .eng-cat-stages{grid-template-columns:repeat(2,minmax(0,1fr))}
        .eng-cat-detail{padding:18px 16px 14px}
        .eng-cat-hero-ico{border-radius:12px;height:46px;width:46px}
        .eng-cat-dt{font-size:19px;line-height:28px}
        .eng-cat-tech-row{gap:2px 10px;grid-template-columns:minmax(0,1fr) auto}
        .eng-cat-tech-row dt{grid-column:1/-1}
      }
      @media(prefers-reduced-motion:reduce){
        .eng-cat-refresh,.eng-cat-tab,.eng-cat-item,.eng-cat-copy,.eng-cat-search,.eng-cat-search-x,.eng-cat-state-btn,.eng-cat-linkbtn{transition:none}
        .eng-cat-spinner{animation-duration:2.4s}
        .eng-cat-refresh-ico.spin{animation:none}
      }

      /* 工程设计分析 → 子目录「专家卡」 */
      .eng-cat-subitem{margin-left:18px;position:relative;width:calc(100% - 18px)}
      .eng-cat-subitem::after{background:var(--cat-divider);content:"";height:22px;left:-10px;position:absolute;top:50%;transform:translateY(-50%);width:1px}
      .eng-cat-subitem-ico{align-items:center;background:var(--cat-accent-soft);border:1px solid var(--cat-accent-border);border-radius:8px;color:var(--cat-accent-text);display:inline-flex;flex:none;height:28px;justify-content:center;width:28px}
      .eng-cat-subitem-n{color:var(--cat-text-3);font-size:10.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
      .eng-cat-subitem.on .eng-cat-subitem-ico{background:var(--cat-accent);border-color:var(--cat-accent);color:#fff}
      .eng-cat-subitem.on .eng-cat-subitem-n{color:var(--cat-accent-text)}
      .eng-cat-subdir-card{align-items:center;background:var(--cat-inset);border:1px dashed var(--cat-accent-border);border-radius:12px;color:inherit;cursor:pointer;display:flex;flex:none;font:inherit;gap:11px;margin:0 0 12px;padding:10px 13px;text-align:left;transition:background-color .13s ease,border-color .13s ease;width:100%}
      .eng-cat-subdir-card:hover{background:var(--cat-accent-soft);border-style:solid}
      .eng-cat-subdir-card:focus-visible{outline:2px solid var(--cat-accent);outline-offset:2px}
      .eng-cat-subdir-ico{align-items:center;background:var(--cat-accent-soft);border:1px solid var(--cat-accent-border);border-radius:9px;color:var(--cat-accent-text);display:inline-flex;flex:none;height:36px;justify-content:center;width:36px}
      .eng-cat-subdir-txt{display:flex;flex:1 1 auto;flex-direction:column;gap:1px;min-width:0}
      .eng-cat-subdir-t{color:var(--cat-text);font-size:13px;font-weight:650;line-height:20px}
      .eng-cat-subdir-s{color:var(--cat-text-2);font-size:11.5px;line-height:18px;overflow-wrap:anywhere}
      .eng-cat-subdir-go{align-items:center;color:var(--cat-accent-text);display:inline-flex;flex:none;font-size:12px;font-weight:600;gap:3px;white-space:nowrap}
      .eng-cards-root{display:flex;flex:1 1 auto;flex-direction:column;gap:10px;min-height:0;min-width:0}
      .eng-cards-head{align-items:flex-start;display:flex;flex:none;flex-wrap:wrap;gap:8px 12px;justify-content:space-between;min-width:0}
      .eng-cards-head-main{min-width:0}
      .eng-cards-crumb{align-items:center;color:var(--cat-text-3);display:flex;flex-wrap:wrap;font-size:11.5px;gap:5px;line-height:18px}
      .eng-cards-crumb b{color:var(--cat-accent-text);font-weight:650}
      .eng-cards-crumb i{font-style:normal;opacity:.65}
      .eng-cards-h{color:var(--cat-text);font-size:19px;font-weight:650;letter-spacing:-.005em;line-height:28px;margin:2px 0 0}
      .eng-cards-sub{color:var(--cat-text-2);font-size:12px;line-height:19px;margin:2px 0 0;overflow-wrap:anywhere}
      .eng-cards-kpis{align-items:center;display:flex;flex-wrap:wrap;gap:6px;margin-top:7px}
      .eng-cards-kpi{align-items:center;background:var(--cat-raised);border:1px solid var(--cat-border);border-radius:999px;color:var(--cat-text-2);display:inline-flex;font-size:11px;gap:5px;line-height:1;padding:4px 9px;white-space:nowrap}
      .eng-cards-kpi b{color:var(--cat-text);font-variant-numeric:tabular-nums;font-weight:650}
      .eng-cards-kpi.arch{background:var(--cat-amber-soft);border-color:var(--cat-amber-border);color:var(--cat-amber)}
      .eng-cards-kpi.arch b{color:var(--cat-amber)}
      .eng-cards-kpi.src{background:var(--cat-green-soft);border-color:var(--cat-green-border);color:var(--cat-green)}
      .eng-cards-kpi.src b{color:var(--cat-green)}
      .eng-cards-kpi.warn{background:var(--cat-amber-soft);border-color:var(--cat-amber-border);color:var(--cat-amber)}
      .eng-cards-kpi.warn b{color:var(--cat-amber)}
      .eng-cards-head-actions{align-items:center;display:flex;flex-wrap:wrap;gap:6px}
      .eng-cards-select:has(select[aria-label="按层级筛选"]){max-width:260px}
      .eng-cards-quick button[aria-pressed=true]{background:#285cb0;color:white;border-color:#719ee4}
      .eng-cards-change{display:block;color:var(--cat-accent,var(--cat-text-2));font-size:12px;line-height:1.55;white-space:normal;overflow-wrap:anywhere}
      .eng-standard .es-result{display:block;padding:10px 0;border-top:1px solid #354460;overflow-wrap:anywhere}
      .eng-standard .es-result small{display:block;color:#aec2dc;font-size:12px;white-space:pre-wrap}

      .eng-cards-btn{align-items:center;background:var(--cat-raised);border:1px solid var(--cat-border);border-radius:8px;color:var(--cat-text-2);cursor:pointer;display:inline-flex;flex:none;font:inherit;font-size:12px;font-weight:550;gap:5px;height:30px;line-height:1;padding:0 10px;transition:background-color .12s ease,border-color .12s ease,color .12s ease;white-space:nowrap}
      .eng-cards-btn:hover:not(:disabled){background:var(--cat-raised-hover);color:var(--cat-text)}
      .eng-cards-btn:focus-visible{outline:2px solid var(--cat-accent);outline-offset:1px}
      .eng-cards-btn:disabled{cursor:default;opacity:.45}
      .eng-cards-btn.primary{background:var(--cat-accent-soft);border-color:var(--cat-accent-border);color:var(--cat-accent-text);font-weight:600}
      .eng-cards-btn.primary:hover:not(:disabled){background:var(--cat-accent-soft-strong);color:var(--cat-accent-text)}
      .eng-cards-btn.good{background:var(--cat-green-soft);border-color:var(--cat-green-border);color:var(--cat-green);font-weight:600}
      .eng-cards-btn.warn{background:var(--cat-amber-soft);border-color:var(--cat-amber-border);color:var(--cat-amber)}
      .eng-cards-btn.ghost{background:transparent;border-color:transparent;color:var(--cat-text-3);padding:0 7px}
      .eng-cards-btn.ghost:hover:not(:disabled){background:var(--cat-raised);color:var(--cat-text)}
      .eng-cards-btn svg{flex:none}

      .eng-cards-toolbar{align-items:center;display:flex;flex:none;flex-wrap:wrap;gap:7px 8px;min-width:0}
      .eng-cards-search{align-items:center;background:var(--cat-input-bg);border:1px solid var(--cat-border);border-radius:9px;display:flex;flex:1 1 230px;gap:6px;height:34px;max-width:380px;min-width:190px;padding:0 4px 0 10px;transition:border-color .14s ease,box-shadow .14s ease}
      .eng-cards-search:focus-within{border-color:var(--cat-accent-border);box-shadow:0 0 0 3px var(--cat-accent-soft)}
      .eng-cards-search .eng-cat-search-ico{color:var(--cat-text-3)}
      .eng-cards-search input{background:transparent;border:0;color:var(--cat-text);flex:1 1 auto;font:inherit;font-size:12.5px;height:100%;min-width:0;outline:0;padding:0}
      .eng-cards-search input::placeholder{color:var(--cat-text-3)}
      .eng-cards-search .eng-cat-search-x{flex:none}
      .eng-cards-select{align-items:center;background:var(--cat-input-bg);border:1px solid var(--cat-border);border-radius:9px;display:inline-flex;gap:5px;height:34px;max-width:190px;min-width:0;padding:0 4px 0 9px;transition:border-color .14s ease,box-shadow .14s ease}
      .eng-cards-select:focus-within{border-color:var(--cat-accent-border);box-shadow:0 0 0 3px var(--cat-accent-soft)}
      .eng-cards-select>span{color:var(--cat-text-3);flex:none;font-size:11.5px;line-height:1;white-space:nowrap}
      .eng-cards-select select{-webkit-appearance:none;appearance:none;background-color:transparent;background-image:linear-gradient(45deg,transparent 50%,var(--cat-text-3) 50%),linear-gradient(135deg,var(--cat-text-3) 50%,transparent 50%);background-position:calc(100% - 9px) 50%,calc(100% - 5px) 50%;background-repeat:no-repeat;background-size:4px 4px,4px 4px;border:0;border-radius:0 7px 7px 0;color:var(--cat-text);cursor:pointer;font:inherit;font-size:12px;font-weight:550;height:100%;min-width:0;outline:0;padding:0 20px 0 2px;text-overflow:ellipsis}
      .eng-cards-select select option{background-color:#101a2b;color:#eef3fb}
      body:not([data-ds-dark-theme]) .eng-cards-select select option{background-color:#ffffff;color:#122033}
      body[data-ds-dark-theme] .eng-cards-select select option{background-color:#101a2b;color:#eef3fb}
      .eng-cards-status{align-items:center;background:var(--cat-tabs-bg);border:1px solid var(--cat-border);border-radius:9px;display:inline-flex;flex:none;gap:2px;height:34px;padding:2px}
      .eng-cards-status button{align-items:center;background:transparent;border:0;border-radius:7px;color:var(--cat-text-2);cursor:pointer;display:inline-flex;font:inherit;font-size:11.5px;font-weight:550;gap:4px;height:28px;line-height:1;padding:0 9px;white-space:nowrap}
      .eng-cards-status button:hover{color:var(--cat-text)}
      .eng-cards-status button[aria-pressed="true"]{background:var(--cat-tab-active);box-shadow:var(--cat-tab-shadow);color:var(--cat-tab-active-text);font-weight:650}
      .eng-cards-status button:focus-visible{outline:2px solid var(--cat-accent);outline-offset:1px}
      .eng-cards-status .n{font-variant-numeric:tabular-nums;font-size:10.5px;opacity:.8}
      .eng-cards-quick{align-items:center;color:var(--cat-text-3);display:flex;flex:none;flex-wrap:wrap;font-size:11px;gap:5px 6px;line-height:18px}
      .eng-cards-quick button{background:var(--cat-raised);border:1px solid transparent;border-radius:999px;color:var(--cat-text-2);cursor:pointer;font:inherit;font-size:11px;line-height:1;padding:4px 9px;transition:background-color .12s ease,color .12s ease,border-color .12s ease;white-space:nowrap}
      .eng-cards-quick button:hover{background:var(--cat-accent-soft);border-color:var(--cat-accent-border);color:var(--cat-accent-text)}
      .eng-cards-quick button:focus-visible{outline:2px solid var(--cat-accent);outline-offset:1px}
      .eng-cards-flash{align-items:center;background:var(--cat-green-soft);border:1px solid var(--cat-green-border);border-radius:8px;color:var(--cat-green);display:inline-flex;flex:none;font-size:11.5px;gap:5px;line-height:17px;padding:4px 9px}
      .eng-cards-flash.warn{background:var(--cat-amber-soft);border-color:var(--cat-amber-border);color:var(--cat-amber)}
      .eng-cards-flash.bad{background:var(--cat-red-soft);border-color:var(--cat-red-border);color:var(--cat-red)}

      .eng-cards-main{display:grid;flex:1 1 auto;gap:12px;grid-template-columns:minmax(230px,296px) minmax(0,1fr);min-height:320px;min-width:0}
      .eng-cards-list-panel{-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);background:var(--cat-panel);border:1px solid var(--cat-border);border-radius:14px;box-shadow:var(--cat-shadow);display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden}
      .eng-cards-list-head{align-items:center;border-bottom:1px solid var(--cat-divider);display:flex;flex:none;gap:8px;justify-content:space-between;min-height:40px;padding:0 12px}
      .eng-cards-list-title{color:var(--cat-text);font-size:12px;font-weight:650;letter-spacing:.03em;line-height:18px;white-space:nowrap}
      .eng-cards-list-meta{color:var(--cat-text-3);font-size:11px;font-variant-numeric:tabular-nums;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .eng-cards-list{display:flex;flex:1 1 auto;flex-direction:column;gap:2px;min-height:0;overflow-y:auto;padding:6px 6px 8px;scrollbar-color:var(--cat-scroll-thumb) transparent;scrollbar-width:thin}
      .eng-cards-item{background:transparent;border:1px solid transparent;border-radius:10px;color:inherit;cursor:pointer;display:flex;flex:none;flex-direction:column;gap:3px;font:inherit;min-width:0;padding:7px 9px 8px;position:relative;text-align:left;transition:background-color .12s ease,border-color .12s ease;width:100%}
      .eng-cards-item:hover{background:var(--cat-item-hover)}
      .eng-cards-item.on{background:var(--cat-item-active);border-color:var(--cat-accent-border)}
      .eng-cards-item.on::before{background:var(--cat-accent);border-radius:0 3px 3px 0;content:"";height:22px;left:-1px;position:absolute;top:50%;transform:translateY(-50%);width:3px}
      .eng-cards-item:focus-visible{outline:2px solid var(--cat-accent);outline-offset:-2px}
      .eng-cards-item.arch{opacity:.72}
      .eng-cards-item-top{align-items:center;display:flex;flex-wrap:wrap;gap:4px 6px;min-width:0;width:100%}
      .eng-cards-item-id{color:var(--cat-accent-text);flex:0 1 auto;font-family:var(--cat-font-mono);font-size:11px;font-weight:650;letter-spacing:.01em;line-height:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .eng-cards-item.on .eng-cards-item-id{color:var(--cat-tab-active-text)}
      .eng-cards-item-vol{background:var(--cat-raised);border-radius:5px;color:var(--cat-text-3);flex:none;font-size:10px;font-weight:550;line-height:16px;padding:0 5px;white-space:nowrap}
      .eng-cards-tag{border-radius:5px;flex:none;font-size:10px;font-weight:600;line-height:16px;padding:0 5px;white-space:nowrap}
      .eng-cards-tag.edited{background:var(--cat-accent-soft);color:var(--cat-accent-text)}
      .eng-cards-tag.archived{background:var(--cat-amber-soft);color:var(--cat-amber)}
      .eng-cards-tag.recall{background:var(--cat-green-soft);color:var(--cat-green);font-variant-numeric:tabular-nums}
      .eng-cards-item-title{color:var(--cat-text);display:-webkit-box;font-size:12.5px;font-weight:550;line-height:19px;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow-wrap:anywhere}
      .eng-cards-item.on .eng-cards-item-title{font-weight:650}
      .eng-cards-item-sub{align-items:center;color:var(--cat-text-3);display:flex;flex-wrap:wrap;font-size:10.5px;gap:2px 6px;line-height:16px;min-width:0}
      .eng-cards-item-sub i{background:var(--cat-border-strong);border-radius:999px;flex:none;height:2px;width:2px}
      .eng-cards-item-sub .t{margin-left:auto;font-variant-numeric:tabular-nums;white-space:nowrap}
      .eng-cards-pager{align-items:center;border-top:1px solid var(--cat-divider);display:flex;flex:none;gap:6px;justify-content:space-between;min-height:42px;padding:0 8px}
      .eng-cards-pager-btn{align-items:center;background:var(--cat-raised);border:1px solid var(--cat-border);border-radius:8px;color:var(--cat-text-2);cursor:pointer;display:inline-flex;flex:none;font:inherit;font-size:11.5px;font-weight:550;gap:3px;height:27px;line-height:1;padding:0 8px;transition:background-color .12s ease,color .12s ease}
      .eng-cards-pager-btn:hover:not(:disabled){background:var(--cat-raised-hover);color:var(--cat-text)}
      .eng-cards-pager-btn:focus-visible{outline:2px solid var(--cat-accent);outline-offset:1px}
      .eng-cards-pager-btn:disabled{cursor:default;opacity:.4}
      .eng-cards-pager-info{color:var(--cat-text-3);font-size:11px;font-variant-numeric:tabular-nums;line-height:18px;text-align:center;white-space:nowrap}
      .eng-cards-pager-info b{color:var(--cat-text-2);font-weight:600}

      .eng-cards-screen-panel{-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);background:var(--cat-panel);border:1px solid var(--cat-border);border-radius:14px;box-shadow:var(--cat-shadow);display:flex;flex:1 1 auto;flex-direction:column;min-height:0;min-width:0;overflow:hidden}
      .eng-cards-screenbar{align-items:center;border-bottom:1px solid var(--cat-divider);display:flex;flex:none;flex-wrap:wrap;gap:5px 8px;min-height:42px;padding:6px 10px 6px 14px}
      .eng-cards-screenid{color:var(--cat-accent-text);font-family:var(--cat-font-mono);font-size:12px;font-weight:700;letter-spacing:.01em;line-height:20px;white-space:nowrap}
      .eng-cards-screenfile{color:var(--cat-text-3);font-size:11px;line-height:18px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .eng-cards-screentime{color:var(--cat-text-3);font-size:11px;font-variant-numeric:tabular-nums;line-height:18px;white-space:nowrap}
      .eng-cards-screenbar .grow{flex:1 1 auto;min-width:0}
      .eng-cards-screenbar .eng-standard-help{border-radius:50%;height:25px;width:25px;min-width:25px;padding:0;justify-content:center;font-size:14px;font-weight:750}
      dialog.eng-standard{color-scheme:dark;position:fixed;inset:0;margin:auto;background:#192134;color:#eaf1ff;border:1px solid #495975;border-radius:16px;box-shadow:0 24px 90px #060c1c99;padding:0;width:min(860px,94vw);max-width:94vw;max-height:91vh;font:13px/1.55 inherit;overflow:auto}
      dialog.eng-standard::backdrop{background:#080e1c99;backdrop-filter:blur(4px)}
      .eng-standard .es-body{padding:16px 22px;display:grid;gap:13px;font-size:13px;line-height:1.55;overflow-wrap:anywhere}
      .eng-standard .es-row{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
      .eng-standard .es-row b{font-size:17px;flex:1}
      .eng-standard .es-bar{padding:14px 22px;background:#1c273d;position:sticky;z-index:1;top:0;border-bottom:1px solid #354460}
      .eng-standard .es-actions{top:auto;bottom:0;border-top:1px solid #354460;border-bottom:none;justify-content:flex-end}
      .eng-standard .es-note{padding:12px 14px;background:#23314b;border-radius:10px;display:grid;grid-template-columns:max-content 1fr;gap:6px 14px}
      .eng-standard .es-key{color:#93c5fd;font-weight:600}
      .eng-standard .es-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
      .eng-standard .es-pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:12px}
      .eng-standard input:not([type=checkbox]),.eng-standard textarea,.eng-standard pre{box-sizing:border-box;display:block;max-width:100%;width:100%;margin:4px 0 0;border:1px solid #485878;border-radius:7px;font:inherit;padding:8px 10px;background:#10192b;color:#edf3ff}
      .eng-standard input:focus,.eng-standard textarea:focus{outline:2px solid #77b4ff}
      .eng-standard textarea,.eng-standard pre{height:148px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
      .eng-standard pre{color:#b6c5dc;background:#151d30}
      .eng-standard button{cursor:pointer;display:inline-flex;align-items:center;justify-content:center;min-height:32px;padding:6px 12px;font:inherit;font-size:13px;color:#dbeafe;background:#2c3a55;border:1px solid #475e83;border-radius:8px}
      .eng-standard button.es-go{background:#2468d5;color:white;border-color:#518ff4;font-weight:600}
      .eng-standard button:disabled{opacity:.5;cursor:not-allowed}
      .eng-standard .es-warning{color:#ffce85}
      .eng-standard small{font-size:12px;color:#a9bad5}
      .eng-cards-title-in{background:var(--cat-input-bg);border:1px solid var(--cat-accent-border);border-radius:7px;color:var(--cat-text);flex:1 1 200px;font:inherit;font-size:12.5px;font-weight:600;height:30px;min-width:120px;outline:0;padding:0 9px}
      .eng-cards-title-in:focus{border-color:var(--cat-accent);box-shadow:0 0 0 3px var(--cat-accent-soft)}
      .eng-cards-screen{color:var(--cat-text);flex:1 1 auto;font-family:inherit;font-size:13.5px;line-height:1.88;margin:0;min-height:0;overflow:auto;overflow-wrap:anywhere;padding:15px 20px 24px;scrollbar-color:var(--cat-scroll-thumb) transparent;scrollbar-width:thin;white-space:pre-wrap;word-break:break-word;tab-size:4}
      .eng-cards-screen::selection{background:var(--cat-accent-soft-strong)}
      /* ── 专家卡 · 排版后的文字展示屏（只改显示样式；原文/草稿数据一字不动）── */
      .eng-carddoc{color:var(--cat-text);flex:1 1 auto;font-family:inherit;font-size:13.5px;line-height:1.82;min-height:0;min-width:0;overflow:auto;overflow-wrap:anywhere;padding:16px 22px 26px;scrollbar-color:var(--cat-scroll-thumb) transparent;scrollbar-width:thin;word-break:break-word}
      .eng-carddoc ::selection{background:var(--cat-accent-soft-strong)}
      .eng-carddoc-title{align-items:baseline;border-bottom:1px solid var(--cat-divider);display:flex;flex-wrap:wrap;font-size:18px;font-weight:680;gap:4px 10px;letter-spacing:.005em;line-height:1.5;margin:0 0 12px;padding:0 0 12px}
      .eng-carddoc-title .k{color:var(--cat-accent-text);flex:none;font-family:var(--cat-font-mono);font-size:.8em;font-weight:650;letter-spacing:.01em}
      .eng-carddoc-title.is-card .t{font-weight:680}
      .eng-carddoc-title.is-main{margin-top:2px}
      .eng-carddoc-title.is-main .k{display:none}
      .eng-carddoc-h{color:var(--cat-text);font-weight:680;line-height:1.5;margin:19px 0 8px}
      .eng-carddoc-h.d1{font-size:19px}
      .eng-carddoc-h.d2{font-size:15.5px}
      .eng-carddoc-h.d3{font-size:14.2px}
      .eng-carddoc-h.d4{color:var(--cat-text-2);font-size:13.5px}
      .eng-carddoc-h.d5,.eng-carddoc-h.d6{color:var(--cat-text-2);font-size:13px}
      .eng-carddoc-p{color:var(--cat-text);margin:0 0 9px;white-space:pre-wrap}
      .eng-carddoc strong{color:var(--cat-text);font-weight:700}
      .eng-carddoc em{font-style:italic}
      .eng-carddoc del{opacity:.72;text-decoration:line-through}
      .eng-carddoc-a{color:var(--cat-accent-text);text-decoration:underline;text-underline-offset:2px}
      .eng-carddoc-code{background:var(--cat-raised);border:1px solid var(--cat-divider);border-radius:5px;font-family:ui-monospace,SFMono-Regular,Consolas,'Cascadia Mono',monospace;font-size:.88em;padding:1px 5px;white-space:pre-wrap}
      .eng-carddoc-pre{background:var(--cat-inset);border:1px solid var(--cat-divider);border-radius:10px;color:var(--cat-text);font-family:ui-monospace,SFMono-Regular,Consolas,'Cascadia Mono',monospace;font-size:12.5px;line-height:1.65;margin:9px 0 13px;overflow-x:auto;padding:11px 14px;tab-size:4;white-space:pre;word-break:normal}
      .eng-carddoc-pre code{font-family:inherit}
      .eng-carddoc-quote{border-left:3px solid var(--cat-accent-border);color:var(--cat-text-2);margin:9px 0 13px;padding:2px 0 2px 13px}
      .eng-carddoc-quote>.eng-carddoc-p:last-child{margin-bottom:0}
      .eng-carddoc-hr{border:0;border-top:1px solid var(--cat-divider);height:0;margin:16px 0}
      .eng-carddoc-list{margin:5px 0 10px;padding-left:24px}
      .eng-carddoc-list.ol{list-style:none;padding-left:0}
      .eng-carddoc-list.ul{list-style:disc}
      .eng-carddoc-list li{margin:3px 0;padding-left:0}
      .eng-carddoc-list.ol>li{display:grid;gap:0 7px;grid-template-columns:auto minmax(0,1fr)}
      .eng-carddoc-list.ol>li>.eng-carddoc-num{color:var(--cat-accent-text);font-variant-numeric:tabular-nums;font-weight:650;line-height:1.82;text-align:right;white-space:nowrap}
      .eng-carddoc-list .eng-carddoc-list{margin:3px 0 4px}
      .eng-carddoc-li{min-width:0}
      .eng-carddoc-li>.eng-carddoc-p:last-child,.eng-carddoc-li>.eng-carddoc-list:last-child,.eng-carddoc-qbody>.eng-carddoc-p:last-child{margin-bottom:0}
      .eng-carddoc-li-line{white-space:pre-wrap}
      .eng-carddoc-sub{min-width:0}
      .eng-carddoc-math{color:var(--cat-text);font-family:'Cambria Math','STIX Two Math','Times New Roman',serif;font-size:1.04em;letter-spacing:.01em}
      .eng-carddoc-formula{background:var(--cat-inset);border:1px solid var(--cat-divider);border-radius:10px;color:var(--cat-text);font-family:'Cambria Math','STIX Two Math','Times New Roman',serif;font-size:14.5px;line-height:1.9;margin:9px 0 13px;overflow-x:auto;padding:9px 14px;text-align:center;white-space:normal}
      .eng-carddoc-pre-table{font-size:12px;white-space:pre;max-width:100%;overflow-x:auto}
      .eng-carddoc-tablescroll{margin:10px 0 14px;max-width:100%;overflow-x:auto;scrollbar-color:var(--cat-scroll-thumb) transparent;scrollbar-width:thin}
      .eng-carddoc table{border-collapse:collapse;font-size:12.5px;line-height:1.68;table-layout:auto;width:auto;max-width:100%;white-space:normal}
      .eng-carddoc th,.eng-carddoc td{border:1px solid var(--cat-border);padding:6px 11px;text-align:left;vertical-align:top;overflow-wrap:anywhere;word-break:normal;white-space:normal;min-width:2.2em}
      .eng-carddoc thead th{background:var(--cat-raised);color:var(--cat-text);font-weight:650;white-space:nowrap}
      .eng-carddoc tbody tr:nth-child(even) td{background:color-mix(in srgb,var(--cat-raised) 42%,transparent)}
      .eng-carddoc td>.eng-carddoc-p:last-child{margin-bottom:0}
      .eng-carddoc-kv{border:1px solid var(--cat-divider);border-radius:10px;display:grid;grid-template-columns:max-content minmax(0,1fr);margin:9px 0 14px;overflow:hidden}
      .eng-carddoc-kv .k{align-items:center;background:var(--cat-raised);border-bottom:1px solid var(--cat-divider);color:var(--cat-text-2);display:flex;font-size:12.5px;font-weight:640;line-height:1.68;padding:6px 13px;white-space:nowrap}
      .eng-carddoc-kv .v{border-bottom:1px solid var(--cat-divider);color:var(--cat-text);font-size:13px;line-height:1.68;min-width:0;padding:6px 13px}
      .eng-carddoc-kv .k:nth-last-child(2),.eng-carddoc-kv .v:last-child{border-bottom:0}
      .eng-carddoc-kv .k .eng-carddoc-p,.eng-carddoc-kv .v .eng-carddoc-p{margin:0}
      .eng-carddoc-kv .v .eng-carddoc-list{margin:2px 0}
      .eng-carddoc-kv .eng-carddoc-tablescroll{margin:5px 0}
      .eng-carddoc-fallback{background:var(--cat-inset);border:1px dashed var(--cat-border);border-radius:10px;color:var(--cat-text-2);font-size:11.5px;line-height:17px;margin:0 0 10px;padding:6px 10px}
      .eng-carddoc-json{background:var(--cat-inset);border:1px solid var(--cat-divider);border-radius:10px;color:var(--cat-text);font-family:ui-monospace,SFMono-Regular,Consolas,'Cascadia Mono',monospace;font-size:12.5px;line-height:1.7;margin:0;overflow-x:auto;padding:12px 14px;white-space:pre-wrap;word-break:break-word}
      .eng-cards-screenfile{max-width:100%}
      .eng-cards-editor{background:transparent;border:0;color:var(--cat-text);flex:1 1 auto;font-family:inherit;font-size:13.5px;line-height:1.88;margin:0;min-height:0;outline:0;overflow:auto;overflow-wrap:anywhere;padding:15px 20px 24px;resize:none;scrollbar-color:var(--cat-scroll-thumb) transparent;scrollbar-width:thin;tab-size:4;white-space:pre-wrap;word-break:break-word;width:100%}
      .eng-cards-editor::selection{background:var(--cat-accent-soft-strong)}
      .eng-cards-editbar{align-items:center;background:var(--cat-inset);border-top:1px solid var(--cat-divider);color:var(--cat-text-3);display:flex;flex:none;flex-wrap:wrap;font-size:11px;gap:5px 10px;line-height:17px;min-height:36px;padding:5px 12px}
      .eng-cards-editbar .dirty{color:var(--cat-amber);font-weight:600}
      .eng-cards-editbar .ok{color:var(--cat-green)}
      .eng-cards-srcnote{background:var(--cat-inset);border-top:1px solid var(--cat-divider);color:var(--cat-text-3);flex:none;font-size:11px;line-height:17px;margin:0;padding:6px 14px}
      .eng-cards-detail-state{align-items:center;color:var(--cat-text-2);display:flex;flex:1 1 auto;flex-direction:column;gap:10px;justify-content:center;min-height:240px;padding:24px;text-align:center}
      .eng-cards-detail-state .eng-cat-spinner{height:26px;width:26px}
      .eng-cards-detail-state-title{color:var(--cat-text);font-size:14px;font-weight:650;line-height:22px;margin:0}
      .eng-cards-detail-state-text{color:var(--cat-text-2);font-size:12.5px;line-height:1.8;margin:0;max-width:52ch;overflow-wrap:anywhere}
      .eng-cards-state{min-height:200px}
      .eng-cards-empty{display:flex;flex:1 1 auto;flex-direction:column;min-height:240px}
      .eng-cards-noresult{align-items:center;display:flex;flex-direction:column;gap:5px;padding:34px 12px 26px;text-align:center}
      .eng-cards-noresult-t{color:var(--cat-text);font-size:13px;font-weight:650;line-height:20px}
      .eng-cards-noresult-s{color:var(--cat-text-3);font-size:11.5px;line-height:18px}

      /* 「可更改的」入口和编辑面板共用目录主题。 */
      .eng-cat-edit-tag{align-items:center;background:var(--cat-accent-soft);border:1px solid var(--cat-accent-border);border-radius:6px;color:var(--cat-accent-text);display:inline-flex;flex:none;font-size:10.5px;font-weight:650;gap:4px;height:19px;letter-spacing:.02em;line-height:1;padding:0 7px;white-space:nowrap}
      .eng-cat-edit-tag::before{background:var(--cat-accent);border-radius:999px;content:"";flex:none;height:5px;width:5px}
      .eng-cat-badges .eng-cat-edit-tag{font-size:11px;height:22px;padding:0 8px}
      .eng-cat-name-wrap{align-items:center;display:flex;gap:6px;min-width:0}
      .eng-cat-name-wrap .eng-cat-name{flex:0 1 auto;min-width:0}
      .eng-cat-item-end-edit{color:var(--cat-text-3)}
      .eng-cat-item.on .eng-cat-item-end-edit{color:var(--cat-accent-text)}

      /* 右栏外壳：沿用 .eng-cat-detail 的玻璃底 / 圆角 / 滚动，只加内部排版 */
      .eng-cat-manage{gap:14px}
      .eng-sim-row{align-items:center;display:flex;gap:12px;padding:16px 12px}
      .eng-sim-row + .eng-sim-row{border-top:1px solid var(--cat-divider)}
      .eng-sim-row .eng-sw:disabled{cursor:progress;opacity:.65}
      .eng-sim-row .eng-sw:focus-visible{outline:2px solid var(--cat-accent);outline-offset:3px}
      .eng-sim-state{color:var(--cat-text-2);font-size:12px;line-height:20px}
      .eng-sim-state.on{color:var(--cat-accent-text)}
      .eng-sim-state.saved{color:var(--cat-green)}
      .eng-sim-error{color:var(--cat-red);font-size:12px;line-height:1.6}
      @container engdetail (max-width:480px){
        .eng-sim-row{gap:8px;padding:12px 6px}
        .eng-sim-row .eng-cat-role-idx{display:none}
      }
      .eng-cat-manage-card{background:var(--cat-inset);border:1px solid var(--cat-border);border-radius:12px;min-width:0;padding:6px}
      .eng-cat-manage-sec + .eng-cat-manage-sec{border-top:1px solid var(--cat-divider);margin-top:2px;padding-top:2px}
      .eng-cat-manage-toggle{align-items:center;background:transparent;border:1px solid transparent;border-radius:10px;color:inherit;cursor:pointer;display:flex;font:inherit;gap:10px;padding:10px 10px;text-align:left;transition:background-color .13s ease;width:100%}
      .eng-cat-manage-toggle:hover{background:var(--cat-item-hover)}
      .eng-cat-manage-toggle:focus-visible{outline:2px solid var(--cat-accent);outline-offset:-2px}
      .eng-cat-manage-caret{align-items:center;color:var(--cat-text-3);display:inline-flex;flex:none;height:24px;justify-content:center;transition:transform .15s ease,color .13s ease;width:20px}
      .eng-cat-manage-sec.open .eng-cat-manage-caret{color:var(--cat-accent-text);transform:rotate(90deg)}
      .eng-cat-manage-txt{display:flex;flex:1;flex-direction:column;gap:2px;min-width:0}
      .eng-cat-manage-t{color:var(--cat-text);font-size:14px;font-weight:650;line-height:21px}
      .eng-cat-manage-s{color:var(--cat-text-2);font-size:12px;line-height:1.65}
      .eng-cat-manage-body{border-top:1px solid var(--cat-divider);margin:2px 2px 4px 15px;min-width:0;padding:12px 8px 10px 10px}

      /* 原设置面板（模型自动接管 / 内存与并发 / 工程人设）在本页里的主题化    */
      .eng-cat-manage .eng-grp-embedded{border-top:0;margin:0;padding:0}
      .eng-cat-manage .eng-row-hint{color:var(--cat-text-2);font-size:12px;line-height:1.7;margin-top:2px}
      .eng-cat-manage .eng-row-txt{flex:1 1 auto;min-width:0}
      .eng-cat-manage .eng-row-label{color:var(--cat-text);font-size:13px;font-weight:650;line-height:1.5}
      .eng-cat-manage .eng-row.sw{align-items:flex-start;display:flex;gap:12px;min-height:0;padding:0 0 2px}
      .eng-cat-manage .eng-chip{border:1px solid transparent;display:inline-flex;flex:none;font-size:11px;font-weight:600;gap:5px;line-height:1.5;padding:1px 9px;white-space:nowrap}
      .eng-cat-manage .eng-chip.on{background:var(--cat-green-soft);border-color:var(--cat-green-border);color:var(--cat-green)}
      .eng-cat-manage .eng-chip.on .eng-chip-dot{background:var(--cat-green-dot)}
      .eng-cat-manage .eng-chip.off{background:var(--cat-gray-soft);border-color:var(--cat-gray-border);color:var(--cat-gray)}
      .eng-cat-manage .eng-chip.off .eng-chip-dot{background:var(--cat-gray-dot)}
      .eng-cat-manage .eng-chip.idle{background:var(--cat-gray-soft);border-color:var(--cat-gray-border);color:var(--cat-gray)}
      .eng-cat-manage .eng-chip.idle .eng-chip-dot{background:var(--cat-gray-dot)}
      /* 皮肤会对原生 button / 变量着色，这里在作用域内用固定色强制可读（蓝底白字/灰底白字）。 */
      .eng-cat-manage .eng-conn-btn{background:#2563eb!important;border:0!important;border-radius:7px;box-shadow:none!important;color:#fff!important;cursor:pointer;display:inline-flex!important;align-items:center;font-family:inherit;font-size:11.5px;font-weight:600;justify-content:center;line-height:1.4;min-height:0!important;opacity:1;padding:5px 12px!important;text-shadow:none!important;transition:opacity .14s ease;white-space:nowrap}
      .eng-cat-manage .eng-conn-btn:hover:not(:disabled){background:#1d4ed8!important;opacity:1}
      .eng-cat-manage .eng-conn-btn.alt{background:#475569!important;color:#fff!important;margin-left:0}
      .eng-cat-manage .eng-conn-btn.alt:hover:not(:disabled){background:#334155!important}
      .eng-cat-manage .eng-conn-btn.tiny{font-size:11px!important;padding:3px 10px!important}
      .eng-cat-manage .eng-conn-btn:disabled{background:#94a3b8!important;color:#fff!important;cursor:default;opacity:.75!important}
      .eng-cat-manage .eng-mc-idx{font-size:11px!important;font-weight:500!important;line-height:29px!important}
      .eng-cat-manage .eng-mc-effort,.eng-cat-manage .eng-mc-head .eng-mc-effort{flex:0 0 96px}
      .eng-cat-manage .eng-mc-head .eng-mc-idx{line-height:17px!important}
      .eng-cat-manage .eng-mc-ops .eng-conn-btn.tiny{font-size:10.5px!important;padding:2px 7px!important}      .eng-cat-manage .eng-mc-status{align-items:center;display:flex;flex-wrap:wrap;gap:6px 9px;margin:0 0 10px}
      .eng-cat-manage .eng-mc-table{border-top-color:var(--cat-divider);margin-top:8px;padding-top:8px}
      .eng-cat-manage .eng-mc-table>.eng-mc-head,.eng-cat-manage .eng-mc-table>.eng-mc-row{min-width:0}
      .eng-cat-manage .eng-mc-cover .eng-mc-row,.eng-cat-manage .eng-mc-cover .eng-mc-head{min-width:600px}
      .eng-cat-manage .eng-mc-head{color:var(--cat-text-3);font-size:10.5px}
      .eng-cat-manage .eng-mc-idx{color:var(--cat-text-3)}
      .eng-cat-manage .eng-mc-settings{color:var(--cat-text-2);font-size:12px;gap:8px 16px}
      .eng-cat-manage .eng-mc-settings input{accent-color:#2563eb}
      .eng-cat-manage .eng-mc-in,.eng-cat-manage .eng-mc-sel,.eng-cat-manage .eng-mc-select{background:var(--cat-input-bg);border:1px solid var(--cat-border-strong);border-radius:6px;color:var(--cat-text);font-family:inherit;font-size:12px;height:29px;min-width:0;outline:none;padding:3px 7px;transition:border-color .13s ease,box-shadow .13s ease}
      .eng-cat-manage .eng-mc-sel,.eng-cat-manage .eng-mc-select{cursor:pointer;padding-right:20px}
      .eng-cat-manage .eng-mc-cw .eng-mc-sel{cursor:text;padding-right:7px}
      .eng-cat-manage .eng-mc-in::placeholder{color:var(--cat-text-3);opacity:.9}
      .eng-cat-manage .eng-mc-in:focus,.eng-cat-manage .eng-mc-sel:focus,.eng-cat-manage .eng-mc-select:focus{border-color:var(--cat-accent);box-shadow:0 0 0 3px var(--cat-accent-soft)}
      .eng-cat-manage .eng-mc-selwrap::after{color:var(--cat-text-3)}
      .eng-cat-manage .eng-mc-empty{background:var(--cat-accent-soft);border:1px dashed var(--cat-accent-border);border-radius:8px;color:var(--cat-text-2);font-size:11.5px;line-height:1.6;margin-top:8px;padding:7px 10px}
      .eng-cat-manage .eng-mc-add{background:var(--cat-accent-soft);border:1px dashed var(--cat-accent-border);border-radius:7px;color:var(--cat-accent-text);cursor:pointer;font:inherit;font-size:12px;font-weight:550;padding:4px 14px;transition:background-color .13s ease}
      .eng-cat-manage .eng-mc-add:hover:not(:disabled){background:var(--cat-accent-soft-strong)}
      .eng-cat-manage .eng-mc-add:disabled{cursor:default;opacity:.55}
      .eng-cat-manage .eng-mc-manual{color:var(--cat-accent-text)}
      .eng-cat-manage .eng-mc-del{color:var(--cat-red)}
      .eng-cat-manage .eng-mc-del:disabled{color:var(--cat-text-3);opacity:.45}
      .eng-cat-manage .eng-mc-ft{gap:7px 9px;padding-top:9px}
      .eng-cat-manage .eng-mc-ok{color:var(--cat-green);font-size:11.5px}
      .eng-cat-manage .eng-mc-err{color:var(--cat-red);font-size:11.5px;overflow-wrap:anywhere}
      .eng-cat-manage .eng-conn-btn.tiny{font-size:11px;padding:3px 10px}
      .eng-cat-manage .eng-conn-btn.alt{background:#475569;color:#fff}
      .eng-cat-manage .eng-persona{gap:10px;padding:0}
      .eng-cat-manage .eng-persona .eng-row-hint{color:var(--cat-text-2);font-size:12.5px;line-height:1.75;margin:0}
      .eng-cat-manage .eng-persona-in{background:var(--cat-input-bg);border:1px solid var(--cat-border-strong);border-radius:10px;box-sizing:border-box;color:var(--cat-text);font-family:inherit;font-size:13px;line-height:1.75;min-height:150px;outline:none;padding:11px 13px;resize:vertical;transition:border-color .14s ease,box-shadow .14s ease;width:100%}
      .eng-cat-manage .eng-persona-in::placeholder{color:var(--cat-text-3);opacity:.9}
      .eng-cat-manage .eng-persona-in:focus{border-color:var(--cat-accent);box-shadow:0 0 0 3px var(--cat-accent-soft)}
      .eng-cat-manage .eng-persona-in:disabled{cursor:default;opacity:.65}
      .eng-cat-manage .eng-persona-ft{align-items:center;display:flex;gap:10px;justify-content:space-between}
      .eng-cat-manage .eng-persona-state{color:var(--cat-text-3);font-size:12px;min-width:0}
      .eng-cat-manage .eng-persona-save{background:#2563eb;border:0;border-radius:8px;color:#fff;cursor:pointer;flex:none;font-family:inherit;font-size:12.5px;font-weight:600;line-height:1.4;padding:7px 18px;transition:opacity .14s ease}
      .eng-cat-manage .eng-persona-save:hover:not(:disabled){opacity:.9}
      .eng-cat-manage .eng-persona-save:disabled{background:var(--cat-gray-soft);border:1px solid var(--cat-border);color:var(--cat-text-3);cursor:default;opacity:.8}
      body[data-ds-dark-theme] .eng-cat .eng-cat-manage select,
      html[data-ds-dark-theme] .eng-cat .eng-cat-manage select{color-scheme:dark}

      @container engdetail (max-width:740px){
        .eng-cards-main{display:flex;flex:0 0 auto;flex-direction:column}
        .eng-cards-list-panel{flex:none;max-height:270px}
        .eng-cards-screen-panel{flex:none;min-height:360px;max-height:70vh}
      }
      @container engdetail (max-width:620px){
        .eng-cards-search{flex-basis:100%;max-width:none}
        .eng-cards-select{max-width:none}
        .eng-cards-screenbar{padding:6px 8px 6px 12px}
        .eng-cards-screen{padding:12px 14px 20px}
        .eng-carddoc{padding:12px 14px 22px}
        .eng-carddoc-title{font-size:16.5px}
        .eng-carddoc-kv{grid-template-columns:minmax(0,1fr)}
        .eng-carddoc-kv .k{border-bottom:0;padding-bottom:0}
        .eng-cards-editor{padding:12px 14px 20px}
      }
      }`
      ,
      '@media(prefers-color-scheme:dark){' +
        '.eng-mask{background:rgba(0,0,0,.45)}' +
        // 【背景 · 2026-12-18】深色模式同样不给面板铺底：只用宿主背景（主题 / 壁纸），
        //   这里只调文字、边框与状态色，不再写 #16181d / #1c1f26 这类实色底。
        '.eng-console{background:transparent;border-left-color:#33383f;color:#e5e7eb}' +
        '.eng-tree{background:transparent;border-right-color:#33383f}' +
        '.eng-tree-cap{border-bottom-color:#33383f;color:#cbd5e1}' +
        '.eng-node{background:transparent;border-color:#3a4048;color:#cbd5e1}' +
        '.eng-node:hover{background:rgba(148,163,184,.16)}' +
        '.eng-node.on{background:#2563eb;border-color:#2563eb;color:#fff}' +
        // 【背景 · 2026-11-07 / 2026-12-18】.eng-detail、.eng-log、.eng-head 一律透明，
        //   「实时流程」「压缩历史」两页都直接透出宿主背景；深色模式只换文字色。
        '.eng-log{background:transparent}' +
        '.eng-head{background:transparent;border-bottom-color:#33383f}' +
        '.eng-name{color:#e5e7eb}' +
        '.eng-tag{background:#2c313a;color:#cbd5e1}' +
        '.eng-x{background:#22262e;border-color:#3a4048;color:#cbd5e1}' +
        '.eng-bubble{background:transparent;border-color:#2c4a75;color:#cbd5e1}' +
        '.eng-bubble.sys{background:#22262e;border-color:#33383f;color:#94a3b8}' +
        '.eng-think{border-left-color:#3a4048;color:#8b95a3}' +
        '.eng-tool-card{background:#1a2436;border-color:#2c4a75}' +
        '.eng-tool-card-h{color:#93c5fd}' +
        '.eng-tool-card-b{background:#12151b;border-top-color:#2c4a75;color:#cbd5e1}' +
        '.eng-err-card{background:#3a1a1a;border-color:#7f1d1d;color:#fca5a5}' +
        '.eng-ask{background:#1c1f26;border-color:#3f3f8f}' +
        '.eng-ask-hd{background:#26294a;border-bottom-color:#3f3f8f;color:#c7d2fe}' +
        '.eng-ask-q,.eng-ask-qh{color:#e5e7eb}' +
        '.eng-opt{background:#22262e;border-color:#3a4048}' +
        '.eng-opt:hover,.eng-opt.on{background:#26294a;border-color:#6366f1}' +
        '.eng-opt-mark{background:#16181d;border-color:#4b5563}' +
        '.eng-opt-label{color:#e5e7eb}' +
        '.eng-opt-desc{color:#94a3b8}' +
        '.eng-ask-ft{border-top-color:#33383f}' +
        '.eng-note{color:#94a3b8}' +
        '.eng-fold{color:#64748b}' +
        '.eng-settings{color:#e5e7eb}' +
        '.eng-settings-hd{background:transparent;border-color:transparent}' +
        '.eng-settings-badge{background:rgba(96,165,250,.18);border-color:#315a9b;color:#93c5fd}' +
        '.eng-settings-body{background:transparent;border-color:transparent}' +
        // ── 【版式 v2】主栏目 + 子项行（深色）──
        '.eng-grp-title{color:#e5e7eb}' +
        '.eng-grp-card{background:#22252c;border-color:#33383f}' +
        '.eng-row+.eng-row{border-top-color:#2f333c}' +
        '.eng-row.clickable:hover,.eng-row:focus-visible{background:#2a2e37}' +
        '.eng-row-label{color:#e5e7eb}' +
        '.eng-row-hint{color:#8b95a3}' +
        '.eng-language-select{background:#1c1f26;border-color:#3a4048;color:#e5e7eb}' +
        '.eng-settings-note{background:#20242b;border-bottom-color:#33383f;color:#8b95a3}' +
        '.eng-row-chev{color:#5b6270}' +
        // 模型接替表格（深色）
        '.eng-mc-in{background:#15181d;border-color:#33383f;color:#e5e7eb}' +
        '.eng-mc-add{background:rgba(96,165,250,.12);border-color:#3b5bdb;color:#93c5fd}' +
        '.eng-mc-add:hover{background:rgba(96,165,250,.22)}' +
        '.eng-mc-del{color:#f87171}' +
        '.eng-mc-table{border-top-color:#2f333c}' +
        '.eng-mc-head{color:#8b95a3}' +
        // 连接区徽标（深色）
        '.eng-chip.on{background:rgba(22,163,74,.22);color:#4ade80}' +
        '.eng-chip.off{background:rgba(148,163,184,.18);color:#94a3b8}' +
        '.eng-chip.idle{background:rgba(148,163,184,.12);color:#8b95a3}' +
        '.eng-set-note.dim{color:#8b95a3}' +
        // 开关不再按深色模式覆盖：基础色是中灰，浅底/深底都成立；
        //   而且它带 !important，这里的覆盖也不会生效（留着只会误导）。
        '.eng-settings-empty-d,.eng-settings-sub{color:#8b95a3}' +
      '}',
    ].join('');
    function installStyle() {
      if (typeof document === 'undefined') return;
      var old = document.getElementById(STYLE_ID);
      if (old !== null) old.remove();
      var el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = STYLE;
      document.head.appendChild(el);
    }

    // ══════════════════════════════════════════════════════════════════════
    // 【需求1 · 落点修正】把「模式说明 / 如何使用」注入【预设卡片】本身
    // ──────────────────────────────────────────────────────────────────────
    // 用户明确要求：这两个入口要在【Agent 预设列表里工程模式那张卡片】上
    //   （与内置 mode 的卡片同一位置），而不是藏在设置页里。
    //
    // 为什么必须用 DOM 注入而不是 React 组件替换：
    //   预设卡片由宿主包 @deepseek-ai/dsh-client-ui-agent-preset 渲染，
    //   整包打进 app.asar，第三方插件【无法注册/包裹它的 React 组件】。
    //   它的 guides 是硬编码白名单（只含 standard/ptc/minimal/cordis），
    //   且 presetGuide() 只在"内置分组"时才查表 —— 工程模式属自定义分组，
    //   宿主【永远不会】给它渲染这两个按钮。
    //   因此只能：在自己的插件里往那张卡片的空位（cardFoot）注入同款按钮。
    //
    // 定位策略（不依赖哈希类名，抗宿主升级）：
    //   ① 找到工程模式卡片的「查看/浏览」按钮（aria-label 以"查看"开头，
    //      且 data-tip/key 含 view）—— 它是 cardFoot 里的稳定锚点；
    //   ② 从其父节点（= cardFoot）里找到【空的】那个子容器
    //      （宿主的 cardHelp 在无 help 时根本不渲染 → cardFoot 只剩一个
    //        iconButton，其"左侧空位"就是我们要占的位置）；
    //   ③ 把我们的按钮插到 iconButton 之前，视觉位置与内置卡片完全一致。
    //   ④ 用 MutationObserver 监听列表重渲染（切分组/切页会重建 DOM），
    //      幂等补注入（已注入则跳过）。
    // ══════════════════════════════════════════════════════════════════════
    var ENG_PRESET_ID = 'engineering';
    var INJECT_FLAG = 'data-eng-guide-injected';

    /** 在预设列表里找到【工程模式】那张卡片的 cardFoot。 */
    function findEngineeringCardFoot() {
      if (typeof document === 'undefined') return null;

      /** 从卡片主体元素推出 cardFoot（含按钮的那个兄弟 div）。 */
      function footOf(mainEl) {
        var root = mainEl ? mainEl.parentNode : null;
        if (!root || !root.children) return null;
        var kids = root.children;
        // ① 优先：含 <button> 的兄弟 div（= 宿主 cardFoot，里面是 iconButton）
        for (var i = 0; i < kids.length; i++) {
          var el = kids[i];
          if (el === mainEl) continue;
          if (el.tagName === 'DIV' && el.querySelector && el.querySelector('button')) {
            // 该 div 内的「查看」按钮作为插入锚点（把我们的按钮插到它之前）
            var ib = el.querySelector('button[data-tip]')
                  || el.querySelector('button');
            return { foot: el, anchor: ib };
          }
        }
        // ② 退化：最后一个 div（结构变化时仍尽量兜住）
        for (var j = kids.length - 1; j >= 0; j--) {
          if (kids[j].tagName === 'DIV') return { foot: kids[j], anchor: null };
        }
        return null;
      }

      // ── 锚点①【最稳】卡片 ID 元素 ────────────────────────────────────
      // 宿主把 preset id 渲染成 <code class="…cardId">engineering</code>。
      //   id 不随界面语言变化，比 aria-label / 文案都可靠。
      //   ⚠️ 曾经的 bug：用 aria-label 搜 "engineering"，而宿主填的是
      //   【显示名】"工程模式"（`${t("view")}: ${display.name}`），
      //   于是永远匹配不上 → 按钮从未注入（截图里那一栏始终是空的）。
      try {
        var codes = document.querySelectorAll('code');
        for (var i = 0; i < codes.length; i++) {
          var c = codes[i];
          if (String(c.textContent || '').trim() !== ENG_PRESET_ID) continue;
          // 向上找到卡片主体按钮（button.cardMain）
          var node = c, main = null;
          for (var d = 0; d < 8 && node; d++) {
            if (node.tagName === 'BUTTON') { main = node; break; }
            node = node.parentNode;
          }
          if (!main) continue;
          var f = footOf(main);
          if (f) return f;
        }
      } catch (e) {}

      // ── 锚点②兜底：aria-label 含【显示名】的卡片按钮 ─────────────────
      // 万一宿主改了 cardId 的渲染方式，用显示名再试一次。
      try {
        var btns = document.querySelectorAll('button[aria-label]');
        for (var j2 = 0; j2 < btns.length; j2++) {
          var b = btns[j2];
          var al = String(b.getAttribute('aria-label') || '');
          if (al.indexOf((engGuide().name)) < 0 && al.indexOf(ENG_PRESET_ID) < 0) continue;
          // 必须是卡片脚部的「查看」按钮（有 data-tip），而不是卡片主体按钮
          if (!b.hasAttribute('data-tip')) continue;
          var foot = b.parentNode;
          if (!foot || foot.nodeType !== 1) continue;
          return { foot: foot, anchor: b };
        }
      } catch (e) {}

      return null;
    }

    /** 注入「模式说明 / 如何使用」两个按钮（幂等）。 */
    function injectPresetGuideButtons(onOpen) {
      if (typeof document === 'undefined') return false;
      var hit = findEngineeringCardFoot();
      if (!hit) return false;
      var foot = hit.foot;

      // ── 幂等判据：直接看【按钮是否真的在这个 foot 里】──────────────────
      // 为什么不用 data-* 标记：宿主整体重渲染时会【重建 cardFoot 元素】，
      //   标记随之丢失；也可能复用元素但清掉我们的子节点。两种情况都会让
      //   标记与实际状态不一致。因此以"DOM 里确实有我们的按钮"为准。
      var exist = foot.querySelectorAll('.eng-preset-help-btn');
      if (exist && exist.length >= 2) return true;

      // 清理可能残留的不完整注入
      try {
        var olds = foot.querySelectorAll('.eng-preset-help');
        for (var q = 0; q < olds.length; q++) {
          if (olds[q].parentNode) olds[q].parentNode.removeChild(olds[q]);
        }
      } catch (e) {}

      // 造一个容器插到「查看」按钮之前（视觉位置与内置卡片一致）；
      //   没有 anchor 时直接追加到 foot 末尾。
      var host = document.createElement('div');
      host.className = 'eng-preset-help';
      try {
        if (hit.anchor && hit.anchor.parentNode === foot) {
          foot.insertBefore(host, hit.anchor);
        } else {
          foot.appendChild(host);
        }
      } catch (e) {
        try { foot.appendChild(host); } catch (e2) { return false; }
      }

      var mk = function (label, page) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'eng-preset-help-btn';
        b.textContent = label;
        b.setAttribute('aria-label', label + ': ' + engGuide().name);
        b.addEventListener('click', function (ev) {
          try { ev.preventDefault(); ev.stopPropagation(); } catch (e) {}
          onOpen(page);
        });
        return b;
      };
      host.appendChild(mk(engGuide().modeExplanation, 'explanation'));
      host.appendChild(mk(engGuide().howToUse, 'usage'));
      // 旧版静态检查标记：ENG_GUIDE.modeExplanation / ENG_GUIDE.howToUse
      // 标记仅作辅助（真正判据是按钮是否在 DOM 里）
      try { foot.setAttribute(INJECT_FLAG, '1'); } catch (e) {}
      return true;
    }

    /**
     * 【需求1】预设卡片按钮注入 + 弹窗承载。
     *
     * 打开流程（不依赖 ReactDOM 硬造 root）：
     *   DOM 注入的按钮 → 写一个"待打开"状态 → 通过自定义事件唤醒
     *   shell.overlay 里常驻的 EngPresetGuideHost 组件渲染弹窗。
     * 这样弹窗始终活在插件自己的 React 树里，与官方插槽机制一致。
     */
    var _presetGuideState = { mounted: false, observer: null };
    var ENG_GUIDE_EVT = 'eng-guide-open';

    function openPresetGuide(page) {
      if (typeof document === 'undefined') return;
      try {
        document.dispatchEvent(new CustomEvent(ENG_GUIDE_EVT, {
          detail: { page: page || 'explanation' }
        }));
      } catch (e) {
        try {
          var ev = document.createEvent('CustomEvent');
          ev.initCustomEvent(ENG_GUIDE_EVT, true, true, { page: page || 'explanation' });
          document.dispatchEvent(ev);
        } catch (e2) {}
      }
    }

    /** 常驻在 shell.overlay 的弹窗宿主：监听事件并按需渲染弹窗。 */
    function EngPresetGuideHost() {
      var _s = useState(null);
      var guide = _s[0], setGuide = _s[1];
      useEffect(function () {
        function onOpen(e) {
          var p = (e && e.detail && e.detail.page) || 'explanation';
          setGuide({ page: p });
        }
        try { document.addEventListener(ENG_GUIDE_EVT, onOpen); } catch (e) {}
        return function () {
          try { document.removeEventListener(ENG_GUIDE_EVT, onOpen); } catch (e) {}
        };
      }, []);
      if (!guide) return null;
      return h(EngGuideDialog, {
        initialPage: guide.page,
        onClose: function () { setGuide(null); }
      });
    }

    function startPresetGuideInjector() {
      if (typeof document === 'undefined') return;
      if (_presetGuideState.mounted) return;
      _presetGuideState.mounted = true;

      // ── 注入策略：定时轮询 + DOM 变化监听【双保险】─────────────────────
      // 踩过的坑：
      //   ① 只用 requestAnimationFrame 抖动：rAF 在【后台标签页/窗口最小化】
      //      时会被浏览器暂停，于是 20 次抖动可能一次都不跑 → 从不注入；
      //   ② 只监听一次：用户"先开 DSH、之后才打开设置页"时，预设列表是
      //      后续才挂载的，早期尝试必然落空。
      // 现在：setInterval 每 800ms 检查一次（rAF 暂停也不影响），
      //   配合 MutationObserver 即时响应；注入成功后自动降频为 5s 兜底。
      var _done = false;
      var _timer = null;

      function attempt(reason) {
        var ok = false;
        try { ok = injectPresetGuideButtons(openPresetGuide); } catch (e) { ok = false; }
        if (ok && !_done) {
          _done = true;
          _presetGuideState.injected = true;
          // 注入成功后降频：仍保留兜底轮询（宿主可能整体重渲染把按钮冲掉）
          if (_timer) { clearInterval(_timer); }
          _timer = setInterval(function () {
            try { injectPresetGuideButtons(openPresetGuide); } catch (e) {}
          }, 5000);
          try {
            if (window.console && console.log) {
              console.log('[dsh-engineering-ui] 预设卡片「模式说明/如何使用」已注入'
                          + (reason ? '（' + reason + '）' : ''));
            }
          } catch (e) {}
        }
        return ok;
      }

      // ① 立即试一次
      attempt('init');
      // ② 快速轮询（覆盖"设置页稍后才打开"的场景）
      _timer = setInterval(function () {
        if (_done) return;
        attempt('poll');
      }, 800);
      // ③ DOM 变化即时响应（切分组 / 列表重建）
      try {
        if (typeof MutationObserver !== 'undefined') {
          _presetGuideState.observer = new MutationObserver(function () {
            try { injectPresetGuideButtons(openPresetGuide); } catch (e) {}
          });
          _presetGuideState.observer.observe(document.body, {
            childList: true, subtree: true
          });
        }
      } catch (e) {}
      // ④ 页面可见性变化时补一次（切回标签页）
      try {
        document.addEventListener('visibilitychange', function () {
          if (!document.hidden) attempt('visible');
        });
      } catch (e) {}
    }

    /** 【诊断】报告注入器的当前状态（供排障；可 console 调用）。 */
    function presetGuideInjectorStatus() {
      var hit = null;
      try { hit = findEngineeringCardFoot(); } catch (e) {}
      return {
        mounted: !!_presetGuideState.mounted,
        injected: !!_presetGuideState.injected,
        card_found: !!hit,
        foot_children: hit && hit.foot ? hit.foot.children.length : null,
        has_anchor: !!(hit && hit.anchor),
        buttons_in_dom: (typeof document !== 'undefined')
          ? document.querySelectorAll('.eng-preset-help-btn').length : 0,
        preset_id: ENG_PRESET_ID,
        preset_name: engGuide().name,
      };
    }
    // ══ 【布局 v5 · 关键机制】驱动宿主第三列开合 ═══════════════════════
    // 经实测确认的宿主真实结构（DSH Web）：
    //
    //   .pI_x6G_frame  (display:grid)
    //     ├─ .pI_x6G_sidebarCol   (第1列) 左侧导航
    //     ├─ .pI_x6G_centerCol    (第2列) 中间对话区  ← 会被"挤压"的那个
    //     ├─ .pI_x6G_detailsCol   (第3列) 默认 0px   ← 我们要撑开的就是它
    //     ├─ .pI_x6G_overlayLayer          覆盖层（插件原本渲染在这 → 必然遮挡）
    //     └─ .pI_x6G_handle                拖拽手柄
    //
    // 宿主用【内联样式】写 grid-template-columns，并带 .3s 过渡：
    //     grid-template-columns: 280px minmax(0px, 1fr) 0px;
    //
    // 因此要让面板"挤压而非覆盖"，唯一正确的做法是：
    //   把第 3 列从 0px 改成面板宽度 —— 中间列 minmax(0px,1fr) 会自动收缩。
    //   实测：280px 1120px 0px  →  280px 720px 400px（主区被挤压，不重叠）。
    //
    // 注意：改内联样式后必须等 .3s 过渡结束再测量，否则读到的仍是旧值
    //      （这是之前误判"改了没效果"的原因）。

    // ══ 【布局 v11】面板宽度管理（已简化）═════════════════════════════
    // 三列布局由样式表 !important 规则 + body.eng-pane-open 类驱动，
    // 面板本体 grid-column:3 落进第三列。此处只保留：
    //   ① --eng-pane 的 3:1 宽度计算；
    //   ② 左侧导航宽度变量同步（沿用原 installFrameWidthSync 行为）。
    // 旧版 margin 让位 / --eng-push / eng-pushed 机制已整体废弃。

    /** 【3:1 比例】面板宽 = (视口 - 左导航) × 25%，主区最低 600px。
     *  空间不足以容纳面板（<240px）时返回 0（调用方应折叠面板）。 */
    function _calcPaneWidth() {
      try {
        var vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        var sb = 0;
        var sbEl = document.querySelector('[class*=' + String.fromCharCode(34) + 'sidebarCol' + String.fromCharCode(34) + ']');
        if (sbEl) sb = sbEl.getBoundingClientRect().width;
        else {
          var v = parseFloat(getComputedStyle(document.documentElement)
                    .getPropertyValue("--eng-sb")) || 280;
          sb = v;
        }
        var avail = vw - sb;
        // 【自适应·往左扩】用户反馈：右侧内容被挤得太窄（频道列 + 详情都断字）。
  //   40% → 46%，并保证主区仍有可读宽度（--eng-main-min 兜底）。
  var pane = Math.round(avail * 0.46);
        var mainMin = parseFloat(getComputedStyle(document.documentElement)
                       .getPropertyValue("--eng-main-min")) || 600;
        if (avail - pane < mainMin) {
          pane = Math.max(0, avail - mainMin);
        }
        if (pane < 240) return 0;
        return pane;
      } catch (e) { return 420; }
    }

    // ── 【自适应】频道列宽度随面板宽度联动 ──────────────────────────────
    //   频道列不再写死 168px：面板宽 380px 时 168px 够用；面板宽 640px 时
    //   需要约 269px 才能装下「结构件房间：底盘/轮毂/方向机」这类标签。
    //   这里按 --eng-pane 的像素值算频道列宽度并写 CSS 变量；
    //   CSS 侧另有 clamp(190px,42%,300px) 兜底，本函数失效也能自适应。
    function _syncTreeWidth(panePx) {
      try {
        var p = parseFloat(panePx);
        if (!isFinite(p) || p <= 0) return;
        var tw = Math.round(Math.max(190, Math.min(300, p * 0.42)));
        document.documentElement.style.setProperty("--eng-tree-w", tw + "px");
      } catch (e) { /* 写不进去就让 CSS clamp 兜底 */ }
    }
    /** 让位/收起时把频道列宽度变量摘掉，交回 CSS clamp() 兜底。 */
    function _resetTreeWidth() {
      try { document.documentElement.style.removeProperty("--eng-tree-w"); } catch (e) {}
    }


    /** 同步左侧导航宽度到 --eng-sb（宿主可能调整首列宽度）。 */
    function installFrameWidthSync() {
      if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return;
      var sync = function () {
        var frame = document.querySelector('div[style*="grid-template-columns"]');
        if (!frame) return;
        var raw = (frame.style.gridTemplateColumns || "").trim();
        var first = raw.split(/\s+/)[0] || "";
        if (/^[0-9.]+px$/.test(first)) {
          document.documentElement.style.setProperty("--eng-sb", first);
        }
      };
      sync();
      var obs = new MutationObserver(function () { sync(); });
      obs.observe(document.body, { attributes: true, attributeFilter: ['style'], childList: true, subtree: true });
      return function () { obs.disconnect(); };
    }

    // ══ 【本次改动·Bug1】主对话 DOM 层的哨兵清理 ═══════════════════════════
    // 上面的 stripProtocolSentinel 只覆盖【本插件自己渲染】的气泡（子代理面板等）。
    // 主对话正文由 DSH 官方组件渲染，插件拿不到它的 props，
    //   所以这里再加一层【非侵入的 DOM 清理】：扫描文本节点，把哨兵删掉。
    // 设计约束（很重要，否则会搞坏官方组件）：
    //   · 只改【文本节点的 data】，不替换节点、不动 DOM 结构 → React 不会错位；
    //   · 只在文本里确实含 '[System: Empty message content' 时才动；
    //   · 用 requestIdleCallback / 短节流合并，避免流式输出时每 token 扫一次；
    //   · 严格模式：只匹配这一条哨兵，绝不误删用户/模型的正常方括号文本。
    function installSentinelSweeper() {
      if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return;
      var pending = false;
      var sweep = function () {
        pending = false;
        try {
          if (typeof document.createTreeWalker !== 'function') return;
          var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
          var node;
          var changed = 0;
          while ((node = walker.nextNode())) {
            var v = node.nodeValue;
            if (!v || v.indexOf('[System: Empty message content') < 0) continue;
            var cleaned = stripProtocolSentinel(v);
            if (cleaned !== v) {
              node.nodeValue = cleaned;
              changed++;
              if (changed > 400) break;   // 单轮上限，剩下的下一轮再扫
            }
          }
        } catch (e) { /* 清理失败不影响任何功能 */ }
      };
      var schedule = function () {
        if (pending) return;
        pending = true;
        try {
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(sweep);
          else setTimeout(sweep, 16);
        } catch (e) { setTimeout(sweep, 16); }
      };
      schedule();
      var mo = new MutationObserver(schedule);
      try {
        mo.observe(document.body, { childList: true, subtree: true, characterData: true });
      } catch (e) { /* 观察失败就只扫一次 */ }
      return function () {
        try { mo.disconnect(); } catch (e) {}
      };
    }

    // ══ 【本次改动·Bug1】模型退化哨兵文本过滤 ═════════════════════════════
    // 现象：消息末尾偶发出现
    //     [System: Empty message content sanitised to satisfy protocol]
    // 取证结论（遍历 app.asar 182MB + unpacked + .dsh 全库 + 343 个会话日志）：
    //   · DSH 与任何插件里【根本不存在】这个字符串（0 处，UTF-8/UTF-16 双查）；
    //   · 它出现在 assistant/message 的 data.stream[].text-chunks（逐 token
    //     流式原文）里，且之前没有任何 system/message 注入事件；
    //   · 全库 201 条命中：assistant/message 155 条，system/message 0 条。
    // ⇒ 这是【模型自己吐出来的占位文本】（上游把空内容按协议替换成这句话），
    //   不是宿主注入。既无法在 DSH 包内改，也不能假装它能"根治"。
    //
    // 本插件的职责边界：只做【显示层】清理，不伪造正文、不吞掉真实内容 ——
    //   把这句话从气泡里去掉；如果清洗后整段为空，这一段就不渲染
    //   （返回 null），用户看到的是干净的回复，而不是一行噪声。
    var PROTOCOL_SENTINEL_RE = new RegExp(
      '\\[System:\\s*Empty message content[^\\]]*\\]', 'gi');
    function stripProtocolSentinel(s) {
      var t = String(s == null ? '' : s);
      if (t.indexOf('[System:') < 0) return t;
      t = t.replace(PROTOCOL_SENTINEL_RE, '');
      // 清掉因此留下的多余空行（最多三层）
      t = t.replace(/\n{3,}/g, '\n\n').replace(/^\s+|\s+$/g, '');
      return t;
    }

    // ══ 文本清洗与分类 ═══════════════════════════════════════════
    function isNoise(s) {
      return /^(null|undefined|\[\]|\{\}|""|'')$/.test(String(s).trim());
    }
    // 【需求4·防自导自演】识别模型自己伪造的"用户回答"。
    // 大模型只负责输出【问题和选项】，用户的选择必须由前端真实捕获并注入。
    // 若模型在文本里自造 [用户回答]/选择：确认 这类内容，一律标记为伪造，
    // 前端不渲染成正常气泡，而是显示醒目警告，从源头掐断"自问自答"幻觉。
    function isFabricatedUserTurn(s) {
      var t = String(s || '');
      // 典型伪造形态：模型在同一段输出里既给选项又"替用户作答"
      var hasUserAnswerTag = /【用户回答】|\[用户回答\]|【用户已确认|【用户已回复/.test(t);
      var hasChoiceLine = /^\s*选择\s*[:：]/m.test(t) || /\n\s*选择\s*[:：]/.test(t);
      var claimsUserSaid = /用户(已)?(回复|选择|确认|同意|答复)\s*[:：].{0,40}(继续|确认|可以|OK|是|好的)/i.test(t);
      return hasUserAnswerTag || (hasChoiceLine && claimsUserSaid) || claimsUserSaid;
    }
    function stripAnsi(s) {
      return String(s).replace(/\u001b\[[0-9;]*m/g, '');
    }
    function isErrorPayload(s) {
      var t = String(s);
      return /"code"\s*:\s*"[A-Z_]{3,}"/.test(t) ||
        /ToolOutcome[A-Za-z]*Error/.test(t) ||
        /DELEGATED_CALLER|TOOL_OUTCOME_UNKNOWN|ASK_CANCELLED|ASK_ABORTED|CALLER_NOT_LIVE/.test(t);
    }
    function friendlyError(s) {
      var t = String(s);
      if (/DELEGATED_CALLER|owned by another live agent/.test(t)) {
        // 【bug5 修复】旧文案说"可在下方卡片选择，答案会作为消息发给它" ——
        // 那是已废弃的 followup 路径，会误导子代理以为"列完选项就能结束回合"，
        // 于是出现"不调用提问、直接把选项写进文本然后结束"的现象。
        // 正确语义：子代理必须用 report 把问题上报主对话，由主对话（有提问权）代问；
        // 答案沿 ask() 返回路径成为 tool_result，不是"发一条消息给它"。
        return '子代理无权直接向用户提问（DSH 平台限制：子代理被主代理拥有）。'
             + '正确做法：子代理把问题和选项用 report 上报主对话，由主对话调用 '
             + 'ask_user_question 弹出选项卡；用户作答后答案作为 tool_result 回到主对话，'
             + '再由主对话转达子代理。不要因为无法提问就直接结束回合。';
      }
      if (/TOOL_OUTCOME_UNKNOWN/.test(t)) return '工具执行异常 —— 后端未返回结果，可重试。';
      if (/ASK_CANCELLED|ASK_ABORTED/.test(t)) return '提问已被取消。';
      return '工具执行异常 —— 已隐藏原始错误详情。';
    }
    // 解析 ask_user_question 的参数 JSON，失败返回 null（退化为普通工具卡）
    function parseQuestions(argsText) {
      var obj = null;
      try { obj = JSON.parse(String(argsText)); } catch (e) { return null; }
      if (!obj || !Array.isArray(obj.questions)) return null;
      var out = [];
      for (var i = 0; i < obj.questions.length; i++) {
        var q = obj.questions[i];
        if (!q || typeof q !== 'object') continue;
        var opts = [];
        if (Array.isArray(q.options)) {
          for (var j = 0; j < q.options.length; j++) {
            var o = q.options[j];
            if (o === null || o === undefined) continue;
            if (typeof o === 'string') opts.push({ label: o, description: '' });
            else opts.push({ label: String(o.label || ''), description: String(o.description || '') });
          }
        }
        out.push({
          id: String(q.id || ('q' + (i + 1))),
          header: String(q.header || ''),
          question: String(q.question || ''),
          multi: q.multi_select === true,
          options: opts
        });
      }
      return out.length > 0 ? out : null;
    }
    function toolIcon(name) {
      var n = String(name).toLowerCase();
      if (n.indexOf('pwsh') >= 0 || n.indexOf('bash') >= 0 || n.indexOf('shell') >= 0) return '🖥️';
      if (n.indexOf('ask_user') >= 0) return '❓';
      if (n.indexOf('subagent') >= 0 || n.indexOf('workflow') >= 0 || n.indexOf('ralph') >= 0) return '🤖';
      if (n.indexOf('read') >= 0) return '📖';
      if (n.indexOf('write') >= 0 || n.indexOf('edit') >= 0) return '✏️';
      if (n.indexOf('glob') >= 0 || n.indexOf('grep') >= 0 || n.indexOf('search') >= 0) return '🔎';
      return '🔧';
    }
    function summarizeArgs(o) {
      if (!o || typeof o !== 'object') return '';
      if (typeof o.command === 'string') return o.command.replace(/\s+/g, ' ').slice(0, 70);
      if (typeof o.file_path === 'string') return o.file_path.split(/[\\/]/).pop();
      if (typeof o.pattern === 'string') return o.pattern.slice(0, 50);
      if (typeof o.description === 'string') return o.description.slice(0, 60);
      var keys = [];
      for (var k in o) { if (Object.prototype.hasOwnProperty.call(o, k)) keys.push(k); }
      return keys.slice(0, 4).join(', ');
    }
    function prettyArgs(args) {
      try { return JSON.stringify(JSON.parse(String(args)), null, 2); } catch (e) { return String(args); }
    }
    // ══ 展示组件 ═════════════════════════════════════════════════
    // ── 【本次修复·用户截图 3】事件正文按 Markdown 渲染 ────────────────────
    // 现象：模型输出的 **加粗**、`代码`、- 列表、## 标题全部原样显示成
    //   一堆星号/反引号，长段落挤成一大坨（用户："太乱了，没有转化成功"）。
    // 根因：Bubble/ThinkBox 直接把 props.text 当纯文本塞进 div，
    //   而插件里【早就有】一个零依赖的 Markdown 渲染器 engRenderMarkdown()
    //   （原先只给侧边分析面板用，从没接到子代理面板这条渲染链上）。
    // 修法：接到这条链上。engRenderMarkdown 是函数声明（会提升），
    //   所以这里定义在前面也能直接调用；出错时回退为纯文本，绝不吞内容。
    function engSafeMarkdown(text, keyPrefix) {
      try {
        var s = String(text == null ? '' : text);
        if (!s) return null;
        // 没有 Markdown 迹象的短文本 → 保持纯文本（省开销、避免误解析）
        if (!/(^|\n)\s*(#{1,6}\s|[-*+]\s|\d{1,3}[.)]\s|>\s|```|\|)|\*\*|`[^`\n]+`/.test(s)) {
          return s;
        }
        var nodes = engRenderMarkdown(s, keyPrefix || 'md');
        return nodes && nodes.length ? nodes : s;
      } catch (e) {
        return String(text == null ? '' : text);
      }
    }
    // 【问问AI · 轻量 Markdown 渲染】
    // ──────────────────────────────────────────────────────────────────────
    // 为什么需要它：模型回答里大量使用 **加粗**、行内代码、- 列表、## 标题。
    //   过去面板直接把原文塞进气泡（white-space:pre-wrap），这些标记就原样
    //   显示成一串反引号和星号，看起来又乱又不像成品 —— 用户反馈
    //   "模型原本想要放大字体的符号没有正确"，说的正是这个。
    //
    // 设计约束（重要）：
    //   · 不引入任何新依赖：插件只 require('react')，必须零依赖；
    //   · 不用 dangerouslySetInnerHTML：模型输出不可信，绝不拼 HTML；
    //   · 因此这里做【行内解析 + React 节点】的极小子集渲染：
    //       代码围栏 / # 标题 / - * 列表 / > 引用 / --- 分隔线 /
    //       **粗体** / *斜体* / 行内代码 / 链接 [t](url)
    //     不认识的语法一律按纯文本输出，绝不吞字。
    var ENG_MD_INLINE = [
      // 行内代码优先级最高：内部的 ** / * 不应再被解析
      { re: /\x60([^\x60\n]+)\x60/g, kind: 'code' },
      { re: /\*\*([^*\n]+)\*\*/g, kind: 'bold' },
      { re: /(?<!\*)\*([^*\n]+)\*(?!\*)/g, kind: 'italic' },
      { re: /(?<![\w])_([^_\n]+)_(?![\w])/g, kind: 'italic' },
      { re: /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, kind: 'link' }
    ];

    /** 把一段行内文本渲染成 React 节点数组（递归下降，最多 3 层防炸）。 */
    function engRenderInline(text, keyPrefix, depth) {
      var s = String(text == null ? '' : text);
      if (!s) return [];
      var d = depth || 0;
      if (d > 3) return [s];
      var best = null;
      for (var i = 0; i < ENG_MD_INLINE.length; i++) {
        var rule = ENG_MD_INLINE[i];
        rule.re.lastIndex = 0;
        var m = rule.re.exec(s);
        if (!m) continue;
        if (!best || m.index < best.m.index ||
            (m.index === best.m.index && m[0].length > best.m[0].length)) {
          best = { rule: rule, m: m };
        }
      }
      if (!best) return [s];
      var m2 = best.m;
      var out = [];
      if (m2.index > 0) out.push(s.slice(0, m2.index));
      var inner = m2[1] != null ? m2[1] : m2[0];
      var tail = s.slice(m2.index + m2[0].length);
      var key = keyPrefix + '-' + best.rule.kind;
      if (best.rule.kind === 'code') {
        out.push(h('code', { className: 'eng-md-code', key: key }, inner));
      } else if (best.rule.kind === 'bold') {
        out.push(h('strong', { key: key }, engRenderInline(inner, key, d + 1)));
      } else if (best.rule.kind === 'italic') {
        out.push(h('em', { key: key }, engRenderInline(inner, key, d + 1)));
      } else if (best.rule.kind === 'link') {
        out.push(h('a', {
          className: 'eng-md-link', key: key,
          href: m2[2], target: '_blank', rel: 'noreferrer noopener'
        }, engRenderInline(inner, key, d + 1)));
      } else {
        out.push(inner);
      }
      var rest = engRenderInline(tail, key + 'r', d + 1);
      for (var j = 0; j < rest.length; j++) out.push(rest[j]);
      return out;
    }

    /** 把整段 Markdown 文本渲染成 React 节点数组（块级 + 行内）。 */
    function engRenderMarkdown(src, keyPrefix) {
      var text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
      var lines = text.split('\n');
      var out = [];
      var kp = keyPrefix || 'md';
      var i = 0;
      var seq = 0;
      function nextKey() { return kp + '-' + (seq++); }
      var FENCE_RE = /^\s*(\x60{3,}|~{3,})\s*([\w+-]*)\s*$/;
      var H_RE = /^\s*(#{1,6})\s+(.*)$/;
      var HR_RE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
      var Q_RE = /^\s*>\s?/;
      var LI_RE = /^\s*([-*+]|\d{1,3}[.)])\s+/;
      while (i < lines.length) {
        var ln = lines[i];
        // ① 代码围栏
        var fence = FENCE_RE.exec(ln);
        if (fence) {
          var ch = fence[1].charAt(0);
          var closeRe = new RegExp('^\\s*' + (ch === '~' ? '~' : '\\x60') + '{3,}\\s*$');
          var codeLines = [];
          i++;
          while (i < lines.length && !closeRe.test(lines[i])) {
            codeLines.push(lines[i]);
            i++;
          }
          i++;
          out.push(h('pre', { className: 'eng-md-pre', key: nextKey() },
            h('code', null, codeLines.join('\n'))));
          continue;
        }
        // ② 标题
        var hd = H_RE.exec(ln);
        if (hd) {
          var lv = Math.min(6, hd[1].length);
          out.push(h('div', { className: 'eng-md-h eng-md-h' + lv, key: nextKey() },
            engRenderInline(hd[2], nextKey(), 0)));
          i++;
          continue;
        }
        // ③ 分隔线
        if (HR_RE.test(ln)) {
          out.push(h('div', { className: 'eng-md-hr', key: nextKey() }));
          i++;
          continue;
        }
        // ④ 引用
        if (Q_RE.test(ln)) {
          var quote = [];
          while (i < lines.length && Q_RE.test(lines[i])) {
            quote.push(lines[i].replace(Q_RE, ''));
            i++;
          }
          out.push(h('div', { className: 'eng-md-quote', key: nextKey() },
            engRenderMarkdown(quote.join('\n'), nextKey())));
          continue;
        }
        // ⑤ 列表（有序 / 无序）
        if (LI_RE.test(ln)) {
          var ordered = /^\s*\d{1,3}[.)]\s+/.test(ln);
          var items = [];
          while (i < lines.length && LI_RE.test(lines[i])) {
            items.push(lines[i].replace(LI_RE, ''));
            i++;
            while (i < lines.length && /^\s{2,}\S/.test(lines[i])
                   && !LI_RE.test(lines[i])) {
              items[items.length - 1] += ' ' + lines[i].trim();
              i++;
            }
          }
          out.push(h(ordered ? 'ol' : 'ul', { className: 'eng-md-list', key: nextKey() },
            items.map(function (it, ii) {
              return h('li', { key: nextKey() + '-li' + ii },
                engRenderInline(it, nextKey() + '-li' + ii, 0));
            })));
          continue;
        }
        // ⑥ 空行
        if (!ln.trim()) { i++; continue; }
        // ⑦ 普通段落：连续非空行合并（行间用 <br> 保留换行）
        var para = [];
        while (i < lines.length && lines[i].trim()
               && !FENCE_RE.test(lines[i]) && !H_RE.test(lines[i])
               && !HR_RE.test(lines[i]) && !Q_RE.test(lines[i])
               && !LI_RE.test(lines[i])) {
          para.push(lines[i]);
          i++;
        }
        if (para.length) {
          var pk = nextKey();
          var nodes = [];
          for (var ci = 0; ci < para.length; ci++) {
            if (ci) nodes.push(h('br', { key: pk + '-br' + ci }));
            var inl = engRenderInline(para[ci], pk + '-c' + ci, 0);
            for (var q = 0; q < inl.length; q++) nodes.push(inl[q]);
          }
          out.push(h('div', { className: 'eng-md-p', key: pk }, nodes));
        } else {
          i++;   // 防御：避免死循环
        }
      }
      return out;
    }

    function Bubble(props) {
      var cls = 'eng-bubble' + (props.sys ? ' sys' : '') + (props.md === false ? ' plain' : '');
      // 结果类（sys）多为工具原始输出，保持等宽纯文本更好读；
      //   正文（非 sys）走 Markdown。
      if (props.sys) {
        return h('div', { className: cls }, props.text);
      }
      return h('div', { className: cls }, engSafeMarkdown(props.text, props.mdKey));
    }
    function ThinkBox(props) {
      return h('div', { className: 'eng-think' },
        engSafeMarkdown(props.text, props.mdKey || 'think'));
    }
    function ErrorCard(props) {
      return h('div', { className: 'eng-err-card' },
        h('span', { className: 'eng-err-ico' }, '⚠️'),
        h('span', null, props.text));
    }
    // 灰色提示条：只用于「本轮已停止 / 达到 token 上限」这类中性状态，不冒充报错。
    function NoticeCard(props) {
      return h('div', { className: 'eng-notice-card' }, String(props.text || ''));
    }
    function ToolCard(props) {
      var openSt = useState(false);
      var args = String(props.args || '');
      var preview = '';
      if (args) {
        try { preview = summarizeArgs(JSON.parse(args)); } catch (e) { preview = args.replace(/\s+/g, ' ').slice(0, 70); }
      }
      return h('div', { className: 'eng-tool-card' },
        h('div', { className: 'eng-tool-card-h', onClick: function () { openSt[1](!openSt[0]); } },
          h('span', null, toolIcon(props.name)),
          h('span', { className: 'eng-tool-txt' }, String(props.name) + (preview ? ' · ' + preview : '')),
          h('span', { className: 'eng-tool-caret' }, openSt[0] ? '\u25be' : '\u25b8')),
        openSt[0] ? h('div', { className: 'eng-tool-card-b' }, args ? prettyArgs(args) : '(无参数)') : null);
    }
    // 「推荐」选项判定：label 或 description 里带「推荐 / 建议 / recommended」
    function isRecommendedOption(o) {
      if (!o) return false;
      var t = String(o.label || '') + ' ' + String(o.description || '');
      return /推荐|建议|recommended/i.test(t);
    }

    // ══ 交互式提问卡 ═════════════════════════════════════════════
    // 【Bug1】答案必须绑定到一次具体提问（pendingId），经 /answer 端点
    // resolve 掉 host 侧挂起的 ask()，从而成为那次工具调用的 tool_result。
    // 不再把选择拼成文字 followup 投回去（那会变成"下一轮新指令"，导致错乱）。
    function AskCard(props) {
      var questions = props.questions || [];
      // 按seq从高到低排序（高序号先答）
      var sorted = questions.slice().sort(function (a, b) {
        return (Number(b.seq || 0) - Number(a.seq || 0));
      });
      var selSt = useState({});       // { [q.id]: [labels] }
      var stSt = useState('idle');    // idle|sending|ok|err
      var msgSt = useState('');
      var idxSt = useState(0);        // 当前展示第几题（0-indexed）
      var regSt = useState('idle');   // idle|registering|ready|err
      var pidSt = useState(null);     // host 侧挂起提问的 pendingId
      var sel = selSt[0];
      var state = stSt[0];
      var idx = idxSt[0];

      // 【用户诉求】挂载时向 host 登记本次提问，取得 pendingId。
      //
      // 两种场景分流到不同端点：
      //   · 子代理面板（props.asChild）→ /ask-child
      //       host 代表该子代理发起 ask()，并把 pendingId 绑定到这个子代理；
      //       用户在【右侧面板】选完提交 → resolve → 子代理直接拿到结果继续。
      //       这正是"在子代理里选完就生效"，无需结束回合、无需主对话转发。
      //   · 主对话（非 asChild）→ 交给 DSH 原生选项卡（ui-user-questions），
      //       本卡片不重复登记，避免出现两个选项卡、答案走错通道。
      useEffect(function () {
        if (pidSt[0]) return;
        if (!props.asChild) { regSt[1]('ready'); return; }

        var cid = props.childSessionId || props.sessionId || '';
        if (!cid) { regSt[1]('err'); msgSt[1]('缺少子代理会话ID，无法登记提问'); return; }
        regSt[1]('registering');
        fetch('/dsh-engineering-ui/ask-child', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            childSessionId: cid,
            questions: sorted.map(function (q) {
              return {
                id: q.id, question: q.question,
                header: q.header, options: q.options, multiSelect: q.multi
              };
            })
          })
        }).then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.ok && j.pendingId) {
              pidSt[1](j.pendingId); regSt[1]('ready');
            } else {
              regSt[1]('err');
              msgSt[1]('无法登记提问：' + String((j && j.error) || '未知错误'));
            }
          })
          .catch(function (e) {
            regSt[1]('err'); msgSt[1]('登记失败：' + String((e && e.message) || e));
          });
      }, [props.asChild, props.sessionId, props.parentSessionId, props.childSessionId]);
      var pick = function (q, label) {
        selSt[1](function (prev) {
          var next = {};
          for (var k in prev) { if (Object.prototype.hasOwnProperty.call(prev, k)) next[k] = prev[k]; }
          var cur = next[q.id] ? next[q.id].slice() : [];
          if (q.multi) {
            var ix = cur.indexOf(label);
            if (ix >= 0) cur.splice(ix, 1); else cur.push(label);
          } else {
            cur = (cur.length === 1 && cur[0] === label) ? [] : [label];
          }
          next[q.id] = cur;
          return next;
        });
      };
      // 判断当前题是否已选
      var curQ = sorted[idx];
      var curPicked = curQ ? (sel[curQ.id] || []) : [];
      var curDone = curQ ? curPicked.length > 0 : false;
      var allDone = sorted.length > 0 && sorted.every(function (q) { return (sel[q.id] || []).length > 0; });
      // 【需求3·前端自嗨修复】submit 只能由用户的真实点击触发。
      // 这里用 ref 标记"是否已由用户交互"，任何非点击路径（如 effect、
      // 定时器、渲染期调用）一律拒绝提交，杜绝"UI 一渲染就自动回继续"。
      var userTouched = useRef(false);
      // ── 【卡死修复 A】已结案标记：提交成功后禁止二次提交 / 重启计时器 ──
      //   问：「为什么需要它」—— 原实现提交成功后 stSt 变成 'ok'，但卡片仍然
      //   可点、倒计时仍在跑；用户在等待期间再点一次就会走到 /answer 拿到
      //   "该问题已作答，请勿重复提交"，看起来像"点了没反应"，进一步让人
      //   以为卡死。用一个 ref 一次性闭锁，语义最干净。
      var settledDoneRef = useRef(false);
      // 【PhaseB】供倒计时回调调用 submit（submit 定义在下方，用 ref 打通时序）
      var submitRef = useRef(null);

      var submit = function (cause) {
        // 唯一合法触发源：用户点按钮 / 倒计时超时。其余一律不提交。
        if (cause !== 'user-click') {
          try { console.warn('[eng-ui] 拒绝非用户触发的提交:', cause); } catch (e) {}
          return;
        }
        if (settledDoneRef.current) {
          // 已结案：静默忽略，不再发请求、不再报错（避免"看起来卡住"）
          return;
        }
        if (!userTouched.current) {
          stSt[1]('err'); msgSt[1]('请先点击选项后再提交'); return;
        }
        // 逐题收集（保持题目顺序；未作答的题不提交）
        var picked = [];
        var missing = [];
        for (var i = 0; i < sorted.length; i++) {
          var q = sorted[i];
          var arr = sel[q.id] || [];
          if (arr.length === 0) { missing.push(q.header || q.id); continue; }
          for (var j = 0; j < arr.length; j++) picked.push({ qid: q.id, label: arr[j] });
        }
        if (picked.length === 0) { stSt[1]('err'); msgSt[1]('请先选择后再提交'); return; }
        if (missing.length > 0) {
          stSt[1]('err'); msgSt[1]('还有未作答的问题：' + missing.join('、')); return;
        }

        // 【Bug1】答案必须绑定到具体提问（pendingId）→ resolve 挂起的 ask()
        // → 成为那次工具调用的 tool_result，而不是一条新的 user 消息。
        // 主对话场景下本卡不持有 pendingId（登记已交给原生），因此不会走到这里；
        // 子代理场景则由 /ask-child 登记回来的 pendingId 完成绑定。
        var pendingId = pidSt[0] || props.pendingId || null;
        if (!pendingId) {
          stSt[1]('err');
          msgSt[1]('无法绑定：该提问尚未登记成功（' + regSt[0] + '）。请稍候或改用主对话提问。');
          return;
        }

        stSt[1]('sending'); msgSt[1]('提交中…');
        fetch('/dsh-engineering-ui/answer', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pendingId: pendingId, selected: picked })
        }).then(function (r) { return r.text().then(function (t) { try { return JSON.parse(t); } catch (e) { return null; } }); })
          .then(function (j) {
            if (j === null) { stSt[1]('err'); msgSt[1]('提交端点未就绪 —— 需重启 DSH 使 host 半生效后再试'); return; }
            if (j && j.ok === true) {
              stSt[1]('ok');
              msgSt[1]('已提交 —— 答案已作为 tool_result 绑定到提问');
              if (typeof props.onAnswered === 'function') {
                try { props.onAnswered(props.childSessionId); } catch (e2) {}
              }
              // ══ 【卡死修复 A · 前端侧】提交成功后必须让卡片进入"已结案" ══
              //   现场（session-55a2009b）：用户点了提交、服务器也返回 ok，
              //   但界面仍停在选项页，且 DSH 整轮不再推进 —— 用户只能强关。
              //   原因不是"没提交成功"，而是**提交成功之后没有任何收尾动作**：
              //     · 卡片自身没有闭锁（仍可点、仍显示倒计时）；
              //     · 原生 uq.ask 的挂起此前也没被结掉（见 host 半卡死修复 A）。
              //   这里做两件事：① 锁死本卡（settled 标记，禁止二次提交）；
              //   ② 记下 pendingId 供面板做"已答清账"，并在 1.2s 后把卡片
              //      从待答队列里彻底移除（父组件靠 onAnswered 处理）。
              try { settledDoneRef.current = true; } catch (e3) {}
              try {
                if (typeof props.onAnswered === 'function') {
                  setTimeout(function () {
                    try { props.onAnswered(props.childSessionId); } catch (e4) {}
                  }, 1200);
                }
              } catch (e5) {}
            } else {
              stSt[1]('err');
              msgSt[1]('提交失败：' + String((j && j.error) || 'unknown'));
            }
          })
          .catch(function (e) { stSt[1]('err'); msgSt[1]('提交失败：' + String((e && e.message) || e)); });
      };
      // ── 【Bug#1 修复】nextQ 支持两种来源 ──────────────────────────────
      //   auto=false（手动点「下一题」）：标记人已接管，停【当前题】表。
      //   auto=true （倒计时自动推进）  ：不置 userTouched（否则会误导
      //     submit 的"必须由真实点击触发"校验），只切题并让 effect 重建表。
      var nextQ = function (auto) {
        var _isAuto = (auto === true);
        if (!_isAuto) {
          userTouched.current = true;
        }
        if (idx < sorted.length - 1) idxSt[1](idx + 1);
        else {
          stSt[1]('sending'); msgSt[1]('全部答完，提交中…'); submit('user-click');
        }
      };
      // ── 【已删除 · 2026-11-08】本题卡的倒计时 ──────────────────────────
      // 用户要求把倒计时整体删掉。原实现在 120 秒后自动选「推荐项」并提交，
      // 导致用户真实选择还没送出就被默认值顶掉（session-6e5c9b47）。
      // 现在：不挂任何计时器，每题都必须由用户自己点。

      // ── 【PhaseB·第2项】选项表格化渲染 ────────────────────────────────
      // 用户反馈：步步确认时选项密密麻麻。改为表格行（序号|标记|文案|说明），
      //   分层清晰；无 description 的行自动收窄留白，不再堆叠。
      var blocks = null;
      if (curQ) {
        var multi = !!curQ.multi;
        var opts = (curQ.options || []).map(function (o, oi) {
          var on = curPicked.indexOf(o.label) >= 0;
          // 【倒计时删除】标记只显示「推荐」（选项自身属性）；不再有「默认」
          var isRec = isRecommendedOption(o);
          return h('button', {
            key: curQ.id + ':' + oi,
            className: 'eng-ask-tr' + (on ? ' on' : ''),
            onClick: function () {
              userTouched.current = true;
              // 【倒计时已删除】这里不再需要停表 —— 已无任何计时器在跑。
              if (state !== 'sending' && state !== 'ok') pick(curQ, o.label);
            }
          },
            h('span', { className: 'eng-ask-td-no' }, String(oi + 1)),
            h('span', { className: 'eng-ask-td-mark ' + (multi ? 'box' : 'radio') }),
            h('div', { className: 'eng-ask-td-txt' },
              h('div', { className: 'eng-ask-td-label' }, o.label),
              o.description ? h('div', { className: 'eng-ask-td-desc' }, o.description) : null),
            isRec
              ? h('span', { className: 'eng-ask-td-tag rec' }, '推荐')
              : null);
        });
        blocks = h('div', null,
          h('div', { className: 'eng-ask-q' },
            curQ.header ? h('div', { className: 'eng-ask-qh' }, curQ.header) : null,
            curQ.question ? h('div', null, curQ.question) : null),
          opts.length > 0
            ? h('div', { className: 'eng-ask-tbl' }, opts)
            : h('div', { className: 'eng-note' }, '（无选项，请在主对话中直接回复）'));
      }
      var total = sorted.length;
      var seqInfo = total > 1
        ? h('span', { style: { marginLeft: '8px', fontSize: '10px', opacity: 0.65 } },
            '第 ' + (idx + 1) + ' / ' + total + ' 题') : null;
      return h('div', { className: 'eng-ask' },
        h('div', { className: 'eng-ask-hd' },
          h('span', null, '❓'),
          h('span', null, total > 1 ? '按顺序作答' : '等待你的选择'),
          seqInfo,
          h('span', { style: { fontSize: '10px', fontWeight: 400, opacity: 0.75, marginLeft: 'auto' } }, multi ? '多选' : '单选')),
        h('div', { style: { padding: '6px 0' } }, blocks || h('div', { className: 'eng-note' }, '加载中…')),
        state !== 'ok'
          ? h('div', { className: 'eng-ask-ft' },
              h('span', { className: 'eng-ask-state' + (state === 'ok' ? ' ok' : (state === 'err' ? ' err' : '')) }, msgSt[0]),
              h('button', {
                className: 'eng-ask-btn',
                disabled: !curDone || state === 'sending',
                onClick: function () { nextQ(false); }
              },
                idx < total - 1 ? '下一题 →' : '提交 ✓'))
          : null);
    }
    // ── 显示事件（kind）→ 渲染消息（t）──────────────────────────────
    // renderEvent 的入参是 toDisplayEvents 产出的显示事件；此处做 kind→t
    // 归一化，并顺带做错误富化（friendlyError）与交互提问识别（parseQuestions）。
    function formatMessage(ev) {
      if (!ev || typeof ev !== 'object') return null;
      var kind = ev.kind;
      if (kind === 'thinking' || kind === 'think') {
        // 【本次改动·Bug1】先摘掉模型退化哨兵，剩下的才有意义
        var think = stripProtocolSentinel(stripAnsi(ev.text || '')).trim();
        if (!think || isNoise(think)) return null;
        return { t: 'think', text: think };
      }
      if (kind === 'message' || kind === 'text') {
        var text = stripProtocolSentinel(stripAnsi(ev.text || '')).trim();
        if (!text || isNoise(text)) return null;
        if (isErrorPayload(text)) return { t: 'error', text: friendlyError(text) };
        // 【需求4】模型自行伪造"用户回答"→ 不放行成正常气泡，改为醒目警告，
        // 避免把幻觉当成真实用户输入继续往下传。
        if (isFabricatedUserTurn(text)) {
          return { t: 'error', text: '⚠️ 检测到模型自行编造"用户回答"（幻觉）。'
            + '用户的选择必须由前端选项卡真实捕获，模型不得自问自答。'
            + '此段内容已拦截，不作为用户输入。' };
        }
        return { t: 'text', text: text };
      }
      if (kind === 'tool-call' || kind === 'tool') {
        var name = String(ev.tool || ev.name || 'tool');
        if (name.indexOf('ask_user') >= 0) {
          var questions = parseQuestions(ev.args);
          if (questions) return { t: 'ask', questions: questions };
        }
        return { t: 'tool', name: name, args: String(ev.args == null ? '' : ev.args) };
      }
      if (kind === 'tool-result' || kind === 'result') {
        var rtext = stripProtocolSentinel(stripAnsi(ev.text || '')).trim();
        if (ev.isError) return { t: 'error', text: (rtext && isErrorPayload(rtext)) ? friendlyError(rtext) : (rtext || '工具执行异常') };
        if (!rtext || isNoise(rtext)) return null;
        if (isErrorPayload(rtext)) return { t: 'error', text: friendlyError(rtext) };
        return { t: 'result', text: rtext };
      }
      if (kind === 'error') {
        var etext = stripAnsi(ev.text || '').trim();
        // 【2026-12-18】来自 turn/end / error 事件的真实失败原因（ev.raw=true）必须原样显示，
        //   不能再走 friendlyError() 被折叠成"工具执行异常 —— 已隐藏原始错误详情。"。
        if (ev.raw === true && etext) return { t: 'error', text: etext };
        return { t: 'error', text: etext ? friendlyError(etext) : '工具执行异常' };
      }
      // ══ 【2026-12-18】子代理面板报错消息：区分「重试/警告」与「停止/截断提示」══
      // 旧 formatMessage 没有 retry / notice / user-message 分支 → 全部返回 null 被吞掉。
      //   · retry（模型请求失败后重试）：红色警告样式，但标签写「重试」；
      //   · notice（已停止 / 达到 token 上限）：灰色提示条，不抢报错视觉；
      //   · user-message（真人或面板输入发给子代理的话）：紫色用户气泡，成对显示「你问 / 它答」。
      if (kind === 'retry') {
        var rtext = stripAnsi(ev.text || '').trim();
        if (!rtext) return null;
        return { t: 'retry', text: rtext };
      }
      if (kind === 'notice') {
        var ntext = stripAnsi(ev.text || '').trim();
        if (!ntext) return null;
        return { t: 'notice', text: ntext };
      }
      if (kind === 'user-message') {
        var utext = stripAnsi(ev.text || '').trim();
        if (!utext) return null;
        return { t: 'user-message', text: utext };
      }
      if (kind === 'ask') {
        var qs = Array.isArray(ev.questions) ? ev.questions : null;
        return qs && qs.length ? { t: 'ask', questions: qs } : null;
      }
      return null;
    }
    // ── 【UI 美化】事件类型徽标表 ──────────────────────────────────────
    // 用户反馈面板"看不来啥"：所有事件长得一样，分不清哪段是思考、哪段是命令、
    //   哪段是结果。这里给每类事件一个固定图标 + 标签 + 色调，扫一眼即可识别。
    var ENG_EVENT_META = {
      think:  { ico: '💭', label: '思考',  cls: 'think' },
      text:   { ico: '🗨',  label: '输出',  cls: 'text' },
      result: { ico: '📄', label: '结果',  cls: 'result' },
      tool:   { ico: '⚙',  label: '命令',  cls: 'tool' },
      error:  { ico: '⚠',  label: '报错',  cls: 'error' },
      retry:  { ico: '🔁', label: '重试',  cls: 'retry' },
      notice: { ico: 'ℹ',  label: '提示',  cls: 'notice' },
      'user-message': { ico: '🙋', label: '发给子代理', cls: 'user' },
      ask:    { ico: '❓', label: '需要你确认', cls: 'ask' }
    };

    /** 把事件包进统一的"时间轴条目"：左侧色条 + 类型徽标 + 正文。
     *
     * ── 【本次改动】除「命令」（ToolCard 自带折叠）外，其余所有事件
     *    （思考 / 输出 / 结果 / 报错）都改成【可折叠】：
     *    · 点击标题行 → 展开/收起正文；
     *    · 默认【展开】，保持原有阅读习惯；
     *    · 折叠状态记在该事件自己的组件里（按 key 挂载，不会串题）。
     *   折叠时标题行右侧显示一行的内容摘要，方便扫读。
     */
    function engWrapEvent(kind, key, node, collapsible) {
      var meta = ENG_EVENT_META[kind] || ENG_EVENT_META.text;
      if (collapsible === false) {
        return h('div', { className: 'eng-evt eng-evt-' + meta.cls, key: key },
          h('div', { className: 'eng-evt-hd' },
            h('span', { className: 'eng-evt-ico' }, meta.ico),
            h('span', { className: 'eng-evt-label' }, meta.label)),
          h('div', { className: 'eng-evt-bd' }, node));
      }
      return h(EngCollapsibleEvent, {
        key: key, kind: meta.cls, ico: meta.ico, label: meta.label, node: node,
        // 收起态的摘要：优先取事件原文（纯文本），压成单行并截断
        peek: (function () {
          try {
            var t = String((node && node.props && node.props.text) || '');
            t = t.replace(/\s+/g, ' ').trim();
            return t.length > 60 ? t.slice(0, 60) + '…' : t;
          } catch (e) { return ''; }
        })()
      });
    }

    /** 可折叠的事件条目（思考 / 输出 / 结果 / 报错 共用）。
     *
     * ── 【本次改动·用户要求】默认展开/收起规则 ────────────────────────────
     * 用户原话：「默认可以收起的最好，然后"输出"就是默认展开的，
     *   其他都是默认收起的即可」。因此：
     *   · 🗨 输出（kind='text'）  → 默认【展开】（正文是主角，直接可读）；
     *   · 💭 思考 / 📄 结果 / ⚠ 报错 → 默认【收起】（标题行可见，点开再看）。
     * 展开状态记在组件自身，用户手动点过就以用户为准（不会被后续刷新重置）。
     */
    function EngCollapsibleEvent(props) {
      var openSt = useState(props.kind === 'text');
      var open = openSt[0];
      return h('div', { className: 'eng-evt eng-evt-' + props.kind + (open ? '' : ' collapsed') },
        h('div', {
          className: 'eng-evt-hd',
          onClick: function () { openSt[1](!open); },
          title: open ? '点击收起这一段' : '点击展开这一段',
          role: 'button',
          tabIndex: 0,
          onKeyDown: function (e) {
            if (e && (e.key === 'Enter' || e.key === ' ')) { openSt[1](!open); }
          }
        },
          h('span', { className: 'eng-evt-ico' }, props.ico),
          h('span', { className: 'eng-evt-label' }, props.label),
          // 收起时在标题行右侧显示一行摘要 —— 否则"默认收起"后完全看不出内容
          open ? null : h('span', { className: 'eng-evt-peek' }, String(props.peek || '')),
          h('span', { className: 'eng-evt-caret' }, open ? '▾' : '▸')),
        open ? h('div', { className: 'eng-evt-bd' }, props.node) : null);
    }

    // ── 【本次改动·Bug2】单个事件行的 memo 包装 ────────────────────────────
    // 轮询每 800ms 追加几条事件时，旧实现会把【整屏 400 条】全部重建一遍，
    //   配合"强制滚到底"就成了肉眼可见的闪烁。
    // 现在：事件对象引用不变 → memo 直接跳过重渲染，只有新事件会被创建。
    //   · React.memo 缺失（测试 shim）时降级为普通组件，行为不变。
    var EngEventRow = (typeof React.memo === 'function')
      ? React.memo(function EngEventRowImpl(props) {
          return renderEvent(props.ev, props.idx, props.info);
        }, function (a, b) {
          return a.ev === b.ev && a.info === b.info && a.idx === b.idx;
        })
      : function EngEventRowPlain(props) {
          return renderEvent(props.ev, props.idx, props.info);
        };

    function renderEvent(ev, idx, info) {
      var m = formatMessage(ev);
      if (!m) return null;
      var key = String(ev.sessionId || '') + ':' + String(ev.seq) + ':' + String(idx);
      // 【本次改动】传 mdKey：Markdown 渲染出的节点需要稳定 key 前缀，
      //   否则每次渲染 key 全变 → React 重建整棵子树（又变成闪烁）。
      if (m.t === 'think') return engWrapEvent('think', key, h(ThinkBox, { text: m.text, mdKey: key + '-t' }));
      if (m.t === 'text') return engWrapEvent('text', key, h(Bubble, { text: m.text, mdKey: key + '-m' }));
      if (m.t === 'result') return engWrapEvent('result', key, h(Bubble, { sys: true, text: m.text }));
      if (m.t === 'tool') return engWrapEvent('tool', key, h(ToolCard, { name: m.name, args: m.args }));
      if (m.t === 'error') return engWrapEvent('error', key, h(ErrorCard, { text: m.text }));
      if (m.t === 'retry') return engWrapEvent('retry', key, h(ErrorCard, { text: m.text }));
      if (m.t === 'notice') return engWrapEvent('notice', key, h(NoticeCard, { text: m.text }), false);
      if (m.t === 'user-message') return engWrapEvent('user-message', key, h('div', { className: 'eng-user-msg' }, m.text), false);
      if (m.t === 'ask') return h(AskCard, {
        key: key,
        questions: m.questions,
        // 【用户诉求】这是【子代理面板】的渲染点（renderEvent 仅被
        // SubagentConsole 调用），所以标 asChild=true：
        // 走 /ask-child 把提问绑到该子代理，用户在此面板选完即生效。
        asChild: true,
        sessionId: info.childSessionId,
        parentSessionId: info.parentSessionId,
        childSessionId: info.childSessionId
      });
      return null;
    }
    // ══ 【首次启动弹窗 · 两页向导】 ═══════════════════════════════════════════
    // 第一页：工程环境自检（复用 /env-check、/env-prompt）——
    //   · 发现缺少相关项：自动生成修复提示词；等整个弹窗流程（两页）走完后，
    //     自动新开一个工程会话并把提示词作为首轮发出去，让新对话去安装缺失项；
    //   · 环境完整：不生成任务，直接自动进入第二页。
    // 第二页：从 https://registry.npmmirror.com 下载专家卡 npm 包 dsh-sw-and-cad-card，
    //   直接解压到工程模式插件目录（<插件包根>/dsh-sw-and-cad-card）；删除
    //   dsh-sw-and-cad / dsh-engineering-ui 插件时，专家卡随插件目录一并被删。
    // 首次启动必须弹出；两页全部走完（专家卡安装成功并记录完成）前：
    //   · 没有关闭按钮；Esc 的 cancel 事件被 preventDefault；点击遮罩不关闭；
    //   · 完成状态写在 profile 的 .engineering-first-run.json，刷新/重启仍会再次弹出。
    var ENG_FR_URL = '/dsh-engineering-ui/first-run';
    function EngFirstRunDialog(props) {
      var ref = useRef(null);
      var mounted = useRef(true);
      var pollTimer = useRef(null);
      var advanceTimer = useRef(null);
      var toastTimer = useRef(null);
      var promptRef = useRef(null);
      var cardStarted = useRef(false);
      var pollFails = useRef(0);
      var pollStartedAt = useRef(0);
      var st = useState({
        show: false,          // 服务端确认「未完成」后才打开
        page: 1,              // 1 = 环境自检；2 = 下载专家卡
        envPhase: 'busy',     // busy | done | err
        envData: null,
        envErr: null,
        promptPhase: 'idle',  // idle | busy | done | err
        promptErr: null,
        cardPhase: 'idle',    // idle | busy | done | err
        cardMsg: '',
        cardVersion: null,
        cardDir: '',
        cardErr: null,
        cardDetail: '',       // 失败详细原因（多行文本）
        cardSteps: [],        // 后端记录的下载步骤日志
        cardStage: '',        // 失败阶段（resolve-root / downloading / fetch-meta / extracting / installing）
        cardDiag: null,       // 后端采集的环境诊断
        cardSending: false,   // 正在发送专家卡修复提示词
        cardSendMsg: '',
        cardCompleted: false, // 后端已记录完成状态（可以点「完成」关闭）
        cardCompleteErr: '',
        showDetail: false,
        toast: '',
      });
      var S = st[0];
      function patch(o) {
        if (!mounted.current) return;
        st[1](function (prev) {
          var n = {};
          for (var k in prev) if (Object.prototype.hasOwnProperty.call(prev, k)) n[k] = prev[k];
          for (var k2 in o) if (Object.prototype.hasOwnProperty.call(o, k2)) n[k2] = o[k2];
          return n;
        });
      }
      function showToast(text, ms) {
        patch({ toast: text });
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(function () {
          toastTimer.current = null;
          if (mounted.current) patch({ toast: '' });
        }, ms || 8000);
      }
      // ── 第一页：自动环境自检 ──────────────────────────────────────────
      function startEnvCheck() {
        patch({ envPhase: 'busy', envErr: null, envData: null, promptPhase: 'idle', promptErr: null });
        fetch('/dsh-engineering-ui/env-check')
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!mounted.current) return;
            if (!j || !j.items) {
              patch({ envPhase: 'err', envErr: (j && (j.error || j.hint)) || '环境自检没有返回结果' });
              return;
            }
            patch({ envPhase: 'done', envData: j });
            if (j.status === 'ok') {
              // 环境完整：不用做任何任务。停在本页，等用户点「下一步」才进入第二页。
            } else {
              // 发现缺少相关项：自动生成修复提示词，等弹窗流程结束后再发给新对话。
              makeRepairPrompt();
            }
          })
          .catch(function (e) {
            if (!mounted.current) return;
            patch({ envPhase: 'err', envErr: String((e && e.message) || e) });
          });
      }
      function makeRepairPrompt() {
        patch({ promptPhase: 'busy', promptErr: null });
        fetch('/dsh-engineering-ui/env-prompt')
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!mounted.current) return;
            if (j && j.prompt) {
              promptRef.current = j.prompt;
              patch({ promptPhase: 'done' });
              // 提示词生成后停在本页，等用户点「下一步」才进入第二页。
            } else {
              patch({ promptPhase: 'err', promptErr: (j && (j.error || j.hint)) || '没能生成修复提示词' });
            }
          })
          .catch(function (e) {
            if (!mounted.current) return;
            patch({ promptPhase: 'err', promptErr: String((e && e.message) || e) });
          });
      }
      function scheduleAdvance(ms) {
        // 已停用自动跳转：第一页检查/生成提示词完成后停留，必须由用户点击「下一步 →」才进入第二页。
        // 保留函数名以兼容旧调用点（不再设置任何定时器）。
        if (advanceTimer.current) { clearTimeout(advanceTimer.current); advanceTimer.current = null; }
      }
      // ── 第二页：下载专家卡到工程模式插件目录 ──────────────────────────
      function goPage2() {
        if (advanceTimer.current) { clearTimeout(advanceTimer.current); advanceTimer.current = null; }
        if (cardStarted.current) return;
        cardStarted.current = true;
        patch({ page: 2, cardPhase: 'busy', cardErr: null, cardMsg: '正在连接镜像站…' });
        startCardInstall();
      }
      function startCardInstall() {
        patch({ cardPhase: 'busy', cardErr: null, cardDetail: '', cardSteps: [], cardStage: '', cardDiag: null, cardSending: false, cardSendMsg: '', cardCompleted: false, cardCompleteErr: '', cardMsg: '正在从镜像站下载专家卡…' });
        pollFails.current = 0;
        pollStartedAt.current = Date.now();
        fetch(ENG_FR_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'install-card' }),
        })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!mounted.current) return;
            if (!j || j.ok === false) throw new Error((j && j.error) || '无法开始下载专家卡');
            if (j.job && j.job.message) patch({ cardMsg: j.job.message });
            if (j.job && Array.isArray(j.job.steps)) patch({ cardSteps: j.job.steps });
            pollCard();
          })
          .catch(function (e) {
            if (!mounted.current) return;
            var msg = String((e && e.message) || e);
            patch({ cardPhase: 'err', cardErr: msg, cardDetail: '请求 /first-run 失败：' + msg, cardMsg: '', showDetail: true });
          });
      }
      function failCard(job, fallback) {
        var err = (job && job.error) || fallback || '专家卡安装失败';
        var detail = (job && job.detail) || err;
        patch({
          cardPhase: 'err',
          cardErr: err,
          cardDetail: detail,
          cardSteps: (job && Array.isArray(job.steps)) ? job.steps : [],
          cardStage: (job && job.stage) || '',
          cardDiag: (job && job.diag) || null,
          cardMsg: '',
          showDetail: true,
        });
      }
      function pollCard() {
        fetch(ENG_FR_URL)
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!mounted.current) return;
            pollFails.current = 0;
            var job = (j && j.job) || {};
            if (job.phase === 'done' && j && j.cardInstalled) {
              patch({
                cardPhase: 'done',
                cardMsg: job.message || '专家卡安装完成',
                cardVersion: j.cardVersion || job.version || null,
                cardDir: j.cardDir || '',
                cardSteps: Array.isArray(job.steps) ? job.steps : [],
                showDetail: false,
              });
              // 安装完成：记录完成状态（写 .engineering-first-run.json），但【不自动关闭】。
              // 用户要先看清结果，再自己点击「完成」按钮才关闭弹窗。
              completeFlow();
              return;
            }
            if (job.phase === 'error') {
              failCard(job, '专家卡安装失败');
              return;
            }
            if (Date.now() - pollStartedAt.current > 20 * 60 * 1000) {
              patch({ cardPhase: 'err', cardErr: '下载超时（超过 20 分钟），请检查网络后重试', cardDetail: '等待安装完成超过 20 分钟，已停止轮询。可点击「重试下载」，或「暂时关闭」。', cardMsg: '' });
              return;
            }
            if (job.message) patch({ cardMsg: job.message });
            if (Array.isArray(job.steps) && job.steps.length) patch({ cardSteps: job.steps });
            pollTimer.current = setTimeout(pollCard, 700);
          })
          .catch(function (e) {
            if (!mounted.current) return;
            pollFails.current += 1;
            if (pollFails.current > 8) {
              var msg = String((e && e.message) || e);
              patch({ cardPhase: 'err', cardErr: '读取下载进度失败：' + msg, cardDetail: '连续 8 次无法从宿主读取 /first-run 进度：' + msg, cardMsg: '' });
              return;
            }
            pollTimer.current = setTimeout(pollCard, 1200);
          });
      }
      // 记录完成状态（写 .engineering-first-run.json）。完成后【不自动关闭弹窗】，
      // 由用户在完成态点击「完成」按钮（closeDone）才关闭；环境修复提示词也在此时才发。
      function completeFlow() {
        if (S.cardCompleted) return;
        fetch(ENG_FR_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'complete' }),
        })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!mounted.current) return;
            if (!j || !j.ok) throw new Error((j && j.error) || '记录完成状态失败');
            patch({ cardCompleted: true, cardCompleteErr: '' });
          })
          .catch(function (e) {
            if (!mounted.current) return;
            var msg = String((e && e.message) || e);
            patch({ cardCompleted: false, cardCompleteErr: '记录完成状态失败：' + msg + '。请点击「重试记录」再关闭。' });
          });
      }
      // 用户在完成态点击「完成」：此时才关闭弹窗，并发出流程结束后要发的提示词。
      function closeDone() {
        if (!S.cardCompleted) return;
        patch({ show: false });
        sendPendingPrompt();
      }
      // 完成态下若记录完成状态失败：重试 POST complete。
      function retryComplete() {
        patch({ cardCompleteErr: '' });
        completeFlow();
      }
      // 流程结束后的自动动作：有新对话要发的修复提示词才发；环境完整则什么都不做。
      function sendPendingPrompt() {
        var text = promptRef.current;
        if (!text) return;
        showToast('正在新开工程会话并发送环境修复提示词…', 20000);
        var head = '【工程环境修复】请照下面这份清单逐项处理，处理后把结果告诉我。\n\n';
        engSendToWorkSession(head + text)
          .then(function (res) {
            if (!mounted.current) return;
            showToast((res && res.sent) ? '已在新对话中发送环境修复提示词' : '已把环境修复提示词填入新对话输入框，按回车即可发送', 10000);
          })
          .catch(function (e) {
            if (!mounted.current) return;
            showToast('自动发送修复提示词失败：' + String((e && e.message) || e) + '。可在设置页「工程环境检查」手动生成并发送。', 20000);
          });
      }
      // 失败时把详细诊断整理成一段提示词，发给工程模式新对话让模型帮忙修。
      function cardRepairPrompt() {
        var lines = [];
        lines.push('【工程模式 · 首次启动专家卡安装失败修复任务】');
        lines.push('');
        lines.push('本机 DSH 工程模式的首次启动弹窗在第二页安装专家卡（npm 包 dsh-sw-and-cad-card）时失败。');
        lines.push('请先读取下面的失败诊断，定位原因并修复，修复后重新运行安装验证，最后把结果告诉我。');
        lines.push('');
        lines.push('## 一、失败摘要');
        lines.push('- 安装包：dsh-sw-and-cad-card（镜像站 https://registry.npmmirror.com）');
        lines.push('- 失败阶段：' + (S.cardStage || '未知'));
        lines.push('- 错误：' + (S.cardErr || '未知错误'));
        if (S.cardDetail && S.cardDetail !== S.cardErr) lines.push('- 详细：' + S.cardDetail);
        lines.push('- 安装目标目录：' + (S.cardDir || '<工程模式插件目录>/dsh-sw-and-cad-card'));
        if (S.cardDiag) {
          lines.push('');
          lines.push('## 二、环境诊断');
          lines.push('- 包：' + S.cardDiag.package + '；镜像站：' + S.cardDiag.registry);
          lines.push('- Node：' + (S.cardDiag.nodeExe || '未找到') + '（' + (S.cardDiag.nodeVersion || '?') + '）');
          lines.push('- npm-cli：' + (S.cardDiag.npmCli || '未找到'));
          lines.push('- 平台：' + (S.cardDiag.platform || '?'));
          if (S.cardDiag.tarball) lines.push('- tarball：' + S.cardDiag.tarball);
          if (S.cardDiag.npmError) lines.push('- npm 报错：' + S.cardDiag.npmError);
        }
        if (S.cardSteps && S.cardSteps.length) {
          lines.push('');
          lines.push('## 三、安装步骤日志（时间顺序）');
          for (var si = 0; si < S.cardSteps.length; si++) lines.push(String(S.cardSteps[si]));
        }
        lines.push('');
        lines.push('## 四、处理要求');
        lines.push('1. 先确认网络/代理能否访问 registry.npmmirror.com；若不能，想办法在本机用可用网络或离线方式取得 dsh-sw-and-cad-card 包。');
        lines.push('2. 也可手工下载并解压到目标目录：' + (S.cardDir || '<工程模式插件目录>/dsh-sw-and-cad-card') + '（目录内应有 package.json、逐卡/、数据与核对/ 等）。');
        lines.push('3. 修复后确认该目录存在且 package.json 的 name 为 dsh-sw-and-cad-card；然后告诉我在「首次启动弹窗 → 下载专家卡」点「重试下载」是否通过。');
        lines.push('4. 不要删除工程模式插件本身；专家卡必须放在插件目录内以便随插件卸载一起删除。');
        return lines.join('\n');
      }
      // 把专家卡安装失败的修复提示词发给新对话（独立于环境修复提示词）。
      function sendCardRepairPrompt() {
        if (S.cardSending) return;
        var text = cardRepairPrompt();
        patch({ cardSending: true, cardSendMsg: '正在新开工程会话并发送专家卡修复提示词…' });
        engSendToWorkSession(text)
          .then(function (res) {
            if (!mounted.current) return;
            patch({ cardSending: false, cardSendMsg: (res && res.sent) ? '✓ 已在新对话中发送专家卡修复提示词' : '✓ 已把专家卡修复提示词填入新对话输入框，按回车即可发送' });
          })
          .catch(function (e) {
            if (!mounted.current) return;
            patch({ cardSending: false, cardSendMsg: '发送失败：' + String((e && e.message) || e) });
          });
      }
      // ── 临时关闭（只给失败/卡住的兜底出口）──────────────────────────────
      // 不写完成标记；下次进入工程模式/刷新仍会再次弹出。
      function dismissForNow() {
        if (pollTimer.current) { clearTimeout(pollTimer.current); pollTimer.current = null; }
        if (advanceTimer.current) { clearTimeout(advanceTimer.current); advanceTimer.current = null; }
        patch({ show: false });
        try {
          fetch(ENG_FR_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'dismiss' }),
          }).catch(function () {});
        } catch (e) {}
        showToast('已暂时关闭（未标记完成）；下次进入工程模式仍会再次弹出', 7000);
      }
      // ── 生命周期 ──────────────────────────────────────────────────────
      useEffect(function () {
        mounted.current = true;
        fetch(ENG_FR_URL)
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!mounted.current) return;
            if (j && j.completed) { patch({ show: false }); return; }
            patch({ show: true, cardDir: (j && j.cardDir) || '' });
            startEnvCheck();
          })
          .catch(function (e) {
            if (!mounted.current) return;
            // 读不到状态：不写完成、不假装通过；展示可重试的错误页。
            patch({ show: true, envPhase: 'err', envErr: '无法读取首次启动状态：' + String((e && e.message) || e) });
          });
        return function () {
          mounted.current = false;
          if (pollTimer.current) { clearTimeout(pollTimer.current); pollTimer.current = null; }
          if (advanceTimer.current) { clearTimeout(advanceTimer.current); advanceTimer.current = null; }
          if (toastTimer.current) { clearTimeout(toastTimer.current); toastTimer.current = null; }
        };
      }, []);
      useEffect(function () {
        var dialog = ref.current;
        if (!dialog) return;
        try {
          if (S.show) { if (!dialog.open) dialog.showModal(); }
          else if (dialog.open) dialog.close();
        } catch (e) {}
      }, [S.show]);

      // ── 渲染：第一页 ──────────────────────────────────────────────────
      var envItems = (S.envData && S.envData.items) || [];
      var envOk = !!(S.envData && S.envData.status === 'ok');
      var rows = [];
      for (var i = 0; i < envItems.length; i++) {
        var it = envItems[i];
        var cls = (it.state === 'ok') ? 'ok'
          : (it.state === 'missing' ? 'missing'
            : (it.state === 'unknown' ? 'unknown' : 'warn'));
        rows.push(h('div', { className: 'eng-fr-item', key: 'fr-' + it.id },
          h('span', { className: 'eng-env-dot ' + cls }),
          h('div', { className: 'eng-env-txt' },
            h('div', { className: 'eng-env-name' }, it.name,
              it.optional ? h('span', { className: 'opt' }, '（可选）') : null),
            it.detail ? h('div', { className: 'eng-env-det' }, it.detail) : null,
            (it.fix && it.state !== 'ok')
              ? h('div', { className: 'eng-env-fix' }, '怎么修：' + it.fix) : null)));
      }
      var p1Body;
      if (S.envPhase === 'busy') {
        p1Body = h('div', { className: 'eng-fr-wait' },
          h('span', { className: 'eng-fr-spin' }), '正在自动检测本机环境（Python / pywin32 / numpy / ezdxf / shapely / Pillow / 软件路径）…');
      } else if (S.envPhase === 'err') {
        p1Body = h('div', { className: 'eng-fr-err' }, '环境自检失败：' + (S.envErr || '未知错误'));
      } else {
        p1Body = h(React.Fragment, null,
          rows.length ? h('div', { className: 'eng-fr-list' }, rows) : h('div', { className: 'eng-fr-wait' }, '自检没有返回任何检查项'),
          envOk ? null : h('div', { className: 'eng-fr-note' + (S.promptPhase === 'err' ? ' err' : '') },
            S.promptPhase === 'busy'
              ? '发现缺少相关项，正在自动生成修复提示词…'
              : (S.promptPhase === 'done'
                ? '发现缺少相关项：已自动生成修复提示词。专家卡安装完成、弹窗流程结束后，会自动新开一个工程对话并把提示词发给它去安装。'
                : (S.promptPhase === 'err'
                  ? ('修复提示词生成失败：' + (S.promptErr || '未知错误'))
                  : ''))));
      }
      var p1FootLeft;
      var p1FootRight = null;
      if (S.envPhase === 'busy') {
        p1FootLeft = '正在检查本机环境…';
      } else if (S.envPhase === 'err') {
        p1FootLeft = '检测失败';
        p1FootRight = h(React.Fragment, null,
          h('button', { type: 'button', className: 'eng-fr-btn alt', onClick: dismissForNow }, '暂时关闭'),
          h('button', { type: 'button', className: 'eng-fr-btn', onClick: startEnvCheck }, '重新检测'));
      } else if (envOk) {
        p1FootLeft = '环境完整，可以直接建模；确认后点击「下一步」继续';
        p1FootRight = h('button', { type: 'button', className: 'eng-fr-btn', onClick: goPage2 }, '下一步 →');
      } else if (S.promptPhase === 'busy') {
        p1FootLeft = '已发现缺少项，正在生成修复提示词…';
      } else if (S.promptPhase === 'done') {
        p1FootLeft = '已生成修复提示词；点击「下一步」继续，流程结束后会自动发给新对话';
        p1FootRight = h('button', { type: 'button', className: 'eng-fr-btn', onClick: goPage2 }, '下一步 →');
      } else if (S.promptPhase === 'err') {
        p1FootLeft = '修复提示词生成失败';
        p1FootRight = h(React.Fragment, null,
          h('button', { type: 'button', className: 'eng-fr-btn alt', onClick: dismissForNow }, '暂时关闭'),
          h('button', { type: 'button', className: 'eng-fr-btn', onClick: makeRepairPrompt }, '重试生成'),
          h('button', { type: 'button', className: 'eng-fr-btn alt', onClick: goPage2 }, '下一步 →'));
      } else {
        p1FootLeft = '发现缺少相关项';
      }
      var page1 = h(React.Fragment, null,
        h('div', { className: 'eng-fr-hd' },
          h('div', { className: 'eng-fr-step' }, '第 1 步 / 共 2 步'),
          h('div', { className: 'eng-fr-title' }, '工程环境检查'),
          h('div', { className: 'eng-fr-sub' }, '自动检测工程模式需要的内容；缺少时自动生成修复提示词。检查完成后请点击「下一步」继续')),
        h('div', { className: 'eng-fr-body' }, p1Body),
        h('div', { className: 'eng-fr-ft' },
          h('div', { className: 'eng-fr-sum' }, p1FootLeft),
          h('div', { className: 'eng-fr-acts' }, p1FootRight)));

      // ── 渲染：第二页 ──────────────────────────────────────────────────
      var STAGE_LABEL = {
        'resolve-root': '定位工程模式插件目录',
        'downloading': '下载专家卡压缩包',
        'fetch-meta': '读取镜像站元数据',
        'extracting': '解压压缩包',
        'installing': '写入插件目录',
      };
      var p2Status;
      if (S.cardPhase === 'busy') {
        p2Status = h('div', { className: 'eng-fr-wait' }, h('span', { className: 'eng-fr-spin' }), S.cardMsg || '正在下载并解压专家卡…');
      } else if (S.cardPhase === 'done') {
        p2Status = h('div', { className: 'eng-fr-ok' }, '✓ 专家卡已安装成功' + (S.cardVersion ? '（v' + S.cardVersion + '）' : '') + '。请确认安装结果后点击右下角「完成」关闭弹窗。');
      } else if (S.cardPhase === 'err') {
        p2Status = h('div', { className: 'eng-fr-err' }, '专家卡下载失败：' + (S.cardErr || '未知错误'));
      } else {
        p2Status = h('div', { className: 'eng-fr-wait' }, '准备下载专家卡…');
      }
      // 失败诊断面板：把原因、失败阶段、环境与步骤日志完整摊开，方便定位或交给模型。
      var p2Detail = null;
      if (S.cardPhase === 'err') {
        var diagRows = [];
        if (S.cardStage) diagRows.push(h('div', { className: 'eng-fr-diag-row', key: 'd-stage' }, h('span', { className: 'k' }, '失败阶段'), h('span', { className: 'v' }, (STAGE_LABEL[S.cardStage] || S.cardStage) + '（' + S.cardStage + '）')));
        diagRows.push(h('div', { className: 'eng-fr-diag-row', key: 'd-dir' }, h('span', { className: 'k' }, '目标目录'), h('span', { className: 'v' }, S.cardDir || '<工程模式插件目录>/dsh-sw-and-cad-card')));
        diagRows.push(h('div', { className: 'eng-fr-diag-row', key: 'd-mirror' }, h('span', { className: 'k' }, '镜像站'), h('span', { className: 'v' }, 'https://registry.npmmirror.com')));
        if (S.cardDiag) {
          diagRows.push(h('div', { className: 'eng-fr-diag-row', key: 'd-node' }, h('span', { className: 'k' }, 'Node'), h('span', { className: 'v' }, (S.cardDiag.nodeExe || '未找到') + '（' + (S.cardDiag.nodeVersion || '?') + '）')));
          diagRows.push(h('div', { className: 'eng-fr-diag-row', key: 'd-npm' }, h('span', { className: 'k' }, 'npm-cli'), h('span', { className: 'v' }, S.cardDiag.npmCli || '未找到')));
          if (S.cardDiag.npmError) diagRows.push(h('div', { className: 'eng-fr-diag-row', key: 'd-npmerr' }, h('span', { className: 'k' }, 'npm 报错'), h('span', { className: 'v' }, S.cardDiag.npmError)));
          if (S.cardDiag.tarball) diagRows.push(h('div', { className: 'eng-fr-diag-row', key: 'd-tb' }, h('span', { className: 'k' }, 'tarball'), h('span', { className: 'v' }, S.cardDiag.tarball)));
        }
        var stepsView = (S.cardSteps && S.cardSteps.length)
          ? h('pre', { className: 'eng-fr-log' }, S.cardSteps.join('\n'))
          : null;
        p2Detail = h('div', { className: 'eng-fr-diag', 'aria-label': '失败详细诊断' },
          h('div', { className: 'eng-fr-diag-title' }, '失败详情（可滚动查看）'),
          h('div', { className: 'eng-fr-diag-detail' }, S.cardDetail || S.cardErr || '未知错误'),
          diagRows.length ? h('div', { className: 'eng-fr-diag-rows' }, diagRows) : null,
          stepsView,
          h('div', { className: 'eng-fr-diag-tip' }, '常见原因：无法访问 registry.npmmirror.com（代理/断网）、npm 不可用、磁盘空间不足或目标目录被占用。'));
      }
      // 失败/卡住时的出口按钮：重试下载、发给模型修复、暂时关闭。
      var p2FailActs = h(React.Fragment, null,
        h('button', { type: 'button', className: 'eng-fr-btn alt', disabled: S.cardSending, onClick: dismissForNow }, '暂时关闭'),
        h('button', { type: 'button', className: 'eng-fr-btn alt', disabled: S.cardSending, onClick: sendCardRepairPrompt }, S.cardSending ? '发送中…' : '生成提示词发给模型'),
        h('button', { type: 'button', className: 'eng-fr-btn', disabled: S.cardSending, onClick: startCardInstall }, '重试下载'));
      var page2 = h(React.Fragment, null,
        h('div', { className: 'eng-fr-hd' },
          h('div', { className: 'eng-fr-step' }, '第 2 步 / 共 2 步'),
          h('div', { className: 'eng-fr-title' }, '下载专家卡'),
          h('div', { className: 'eng-fr-sub' }, '从 npmmirror 镜像站下载专家卡数据包 dsh-sw-and-cad-card，直接安装到工程模式插件目录下')),
        h('div', { className: 'eng-fr-body' },
          h('div', { className: 'eng-fr-card' },
            h('div', { className: 'eng-fr-card-name' }, 'dsh-sw-and-cad-card'),
            h('div', { className: 'eng-fr-card-row' }, h('span', { className: 'k' }, '镜像站'), h('span', { className: 'v' }, 'https://registry.npmmirror.com')),
            h('div', { className: 'eng-fr-card-row' }, h('span', { className: 'k' }, '安装目录'), h('span', { className: 'v' }, S.cardDir || '<工程模式插件目录>/dsh-sw-and-cad-card')),
            h('div', { className: 'eng-fr-card-row' }, h('span', { className: 'k' }, '绑定关系'), h('span', { className: 'v' }, '安装在 dsh-sw-and-cad / dsh-engineering-ui 插件目录内，删除插件时专家卡随目录一并删除'))),
          p2Status,
          p2Detail,
          S.cardPhase === 'err'
            ? h('div', { className: 'eng-fr-note' }, '可点击「重试下载」重新安装；也可以点「生成提示词发给模型」让工程模式新对话帮你修；或点「暂时关闭」先退出弹窗（不会标记完成，下次进入工程模式仍会再次弹出）。')
            : null,
          S.cardSendMsg ? h('div', { className: 'eng-fr-sendmsg' + (S.cardSendMsg.indexOf('失败') === 0 ? ' err' : '') }, S.cardSendMsg) : null),
        h('div', { className: 'eng-fr-ft' },
          h('div', { className: 'eng-fr-sum' },
            S.cardPhase === 'done'
              ? (S.cardCompleted ? '全部完成；请点击「完成」关闭弹窗' : (S.cardCompleteErr || '专家卡已安装，正在记录完成状态…'))
              : (S.cardPhase === 'err' ? '下载未完成' : (S.cardMsg || '正在下载…'))),
          h('div', { className: 'eng-fr-acts' },
            S.cardPhase === 'err'
              ? p2FailActs
              : (S.cardPhase === 'busy'
                ? h('button', { type: 'button', className: 'eng-fr-btn alt', onClick: dismissForNow }, '暂时关闭')
                : (S.cardPhase === 'done'
                  ? (S.cardCompleteErr
                      ? h(React.Fragment, null,
                          h('button', { type: 'button', className: 'eng-fr-btn alt', onClick: retryComplete }, '重试记录'),
                          h('button', { type: 'button', className: 'eng-fr-btn', disabled: true }, '完成'))
                      : h('button', { type: 'button', className: 'eng-fr-btn', disabled: !S.cardCompleted, onClick: closeDone }, S.cardCompleted ? '完成' : '收尾中…'))
                  : null)))));
      // 弹窗底部小字：预览版说明 + GitHub Star 链接（两页都显示）。
      var previewLine = h('div', { className: 'eng-fr-preview' },
        '目前为预览版，未完成所有的项目。如果可以，可以帮我点一个star吗：',
        h('a', { className: 'eng-fr-star', href: 'https://github.com/fyjgtddco/DSH-SW-and-CAD', target: '_blank', rel: 'noopener noreferrer' }, '点我点star'));

      var dialog = S.show ? h('dialog', {
        ref: ref,
        className: 'eng-first-run',
        'aria-label': '工程模式首次启动',
        // 正常流程：拦截 Esc / cancel；完成态也不自动关闭，必须用户点击「完成」。
        onCancel: function (ev) { if (ev && typeof ev.preventDefault === 'function') ev.preventDefault(); },
      }, h('div', { className: 'eng-fr' }, S.page === 1 ? page1 : page2, previewLine)) : null;
      return h(React.Fragment, null, dialog,
        S.toast ? h('div', { className: 'eng-fr-toast', role: 'status' }, S.toast) : null);
    }

    // ══ 【本次改动·Bug3 根因修复】常驻的「工程模式标记」组件 ═══════════════
    // 只在当前会话确实是工程模式时挂 body.dsh-eng-mode 并提供首次弹窗。
    //
    // 为什么要单独一个组件：
    //   之前这个类只在 SubagentConsole 里挂，而那个组件遇到
    //     · preset !== 'engineering'
    //     · 用户关掉「使用工程模式自带的子代理显示页」
    //     · entries.length === 0（还没有子代理）
    //   都会【提前 return】→ 它的 useEffect 根本不执行 → 类挂不上。
    //   而主对话排版样式以这个类为前提，
    //   于是表现为「倒计时没了」「样式时灵时不灵」。
    //
    // 现在：本组件常驻，判定与面板解耦：
    //   · 当前会话 preset === 'engineering' → 挂类（唯一判据）；
    function EngModeMarker(props) {
      var useSessions = props && props.useSessions;
      // 与 SubagentConsole 完全同一套「当前会话」解析（mainView 唯一权威）
      var mainViewId = typeof useSessions === 'function' ? useSessions(function (s) {
        var byId = (s && s.byId) || {};
        var idsn = Object.keys(byId);
        for (var i = 0; i < idsn.length; i++) {
          var r = byId[idsn[i]];
          if (r && r.retainedBy && (r.retainedBy.mainView || 0) > 0) return idsn[i];
        }
        return null;
      }) : null;
      var preset = typeof useSessions === 'function' ? useSessions(function (s) {
        var row = mainViewId && s.byId ? s.byId[mainViewId] : null;
        if (!row) return undefined;
        var pv = row.projectionValues;
        if (pv && typeof pv.agentPreset === 'string') return pv.agentPreset;
        return row.agentPreset;
      }) : undefined;
      // ── 【本次改动·Bug3】判定只看【会话预设】，不再受"自带显示页"开关牵连 ──
      // 为什么解耦：body.dsh-eng-mode 同时是
      //   ① 主对话问答卡片排版、② 选项倒计时 的前提。
      // 而「使用工程模式自带的子代理显示页」只是【右侧面板】的开关 ——
      // 用户关掉它只是想用官方右侧面板，并不等于"工程模式的所有增强都关掉"。
      // 旧实现把两者绑在一起，于是关掉面板 → 倒计时一起消失（用户实测）。
      // 现在：面板开关只由 SubagentConsole 自己尊重；
      //       本类只反映"这个会话是不是工程模式"。
      useEffect(function () {
        if (typeof document === 'undefined') return;
        if (preset === 'engineering') {
          document.body.classList.add(ENG_MODE_CLASS);
        } else if (preset !== undefined && preset !== null) {
          // 明确是别的预设 → 摘掉（保证样式零外溢）
          document.body.classList.remove(ENG_MODE_CLASS);
        }
        // preset 尚未加载（undefined/null）→ 保持现状，避免"进会话闪一下"。
        // 本组件不负责卸载清理：切到非工程会话时上面的分支会摘掉它，
        // 且组件本身常驻（不随会话卸载），清理反而会让类在会话切换瞬间闪烁。
      }, [preset]);
      return preset === 'engineering' ? h(EngFirstRunDialog) : null;
    }

    function SubagentConsole(props) {
      var useSessions = props.useSessions;
      // 【布局 v3 → P0-4 修复】默认【展开】，让三栏布局一进工程模式就出现。
      //   原实现是 useState(true)（默认收起）—— 即使面板成功挂载，用户看到的
      //   也只是右边缘一个小标签，主观感受仍是"三栏布局没有出现"。
      //   用户明确要求的是"三栏布局"，因此默认展开；仍可手动折叠。
      var closedSt = useState(false);
      // 【问题4】读取工程模式设置（含"是否使用自带子代理显示页"）。
      //   必须在这里（hooks 区）调用，且在任何 return 之前。
      var engSettings = useEngSettings();
      // ══ 【问题1/2 根因修复·当前会话 id】════════════════════════════════
      // 症状：
      //   ① 非工程模式的对话右侧出现"蓝边"（实为收起态蓝色小标签 .eng-fab）；
      //   ② 从 A 对话切到 B 对话，右侧面板仍显示 A 的子代理，不跟随。
      // 共同根因：**当前会话的解析方式是错的**。
      //
      // 原实现（两种都不可靠）：
      //   · `useSessions(s => s.current)` —— 0.2.0 的 SessionListState 没有该字段；
      //   · `uiSession.adapter.current` —— 该 adapter 是给【session 作用域】用的
      //     （见 ui-session/src/client/index.ts:681 `installScope('session', ...)`），
      //     root 作用域的 shell.overlay 组件并不是它的消费方；
      //   · 兜底"任一 preset==='engineering' 的会话" —— 这是最糟的一条：
      //     它【忽略用户当前在看哪个对话】，永远命中第一个工程会话，
      //     于是切到 B 对话时仍解析出 A → 问题②；而且只要列表里存在
      //     任何工程会话，非工程对话也会被判为"有会话"→ 问题①。
      //
      // 正确做法（0.2.0 官方一致用法）：当前显示在主对话区的会话，
      //   由 `byId[*].retainedBy.mainView > 0` 标记。官方多处这样取当前会话：
      //     · ui-layout/src/client/DocumentTitle.tsx:19-23
      //     · ui-agent-preset/src/client/index.ts:86,116,201
      //     · ui-open-in-app/src/client/index.ts:59
      //   在 `useSessions` 选择器里计算 → 天然随会话切换而重渲染（响应式）。
      // 同时仍优先采用宿主注入的 hook（若有），再回落 mainView。
      var currentId = undefined;
      try {
        if (typeof props.useEngCurrentSessionId === 'function') {
          currentId = props.useEngCurrentSessionId(function (v) { return v; });
        }
      } catch (e) { currentId = undefined; }
      if ((currentId === undefined || currentId === null) && props.sessionId) {
        currentId = props.sessionId;
      }
      // ══ 【P0-4 修复】DSH 0.2.0 子代理目录读法 ═══════════════════════════
      // 0.1.x：SessionListState 直接暴露 subagentsByParent[parentId].entries，
      //   条目形如 { id, kind:'child', label, activity }。
      // 0.2.0：【删除了 subagentsByParent】，改为按会话的投影表
      //     state.projectionsBySession[parentId].values.subagentCatalog
      //   条目形如 { id, createdAt, mode:'one-shot'|'continuable', label? }
      //   —— 没有 kind 字段，activity 也不再随条目下发。
      // 原实现只认旧形态 → 目录恒空 → 整个面板 return null（实测面板永不出现）。
      // 现在两种形态都读：优先新投影，缺失时回落旧字段。
      var projections = typeof useSessions === 'function'
        ? useSessions(function (s) { return s.projectionsBySession; }) : undefined;
      var catalogs = typeof useSessions === 'function' ? useSessions(function (s) { return s.subagentsByParent; }) : undefined;
      var summaries = typeof useSessions === 'function' ? useSessions(function (s) { return s.byId; }) : undefined;
      // ── 当前会话解析（唯一权威：mainView 保留者）──────────────────────
      var _presetOfRow = function (row) {
        if (!row) return undefined;
        // 0.2.0：预设名在 projectionValues 下；0.1.x：直接挂在 row 上
        var pv = row.projectionValues;
        if (pv && typeof pv.agentPreset === 'string') return pv.agentPreset;
        return row.agentPreset;
      };
      var mainViewId = typeof useSessions === 'function' ? useSessions(function (s) {
        var byId = (s && s.byId) || {};
        var ids = Object.keys(byId);
        for (var i = 0; i < ids.length; i++) {
          var r = byId[ids[i]];
          if (r && r.retainedBy && (r.retainedBy.mainView || 0) > 0) return ids[i];
        }
        return null;
      }) : null;
      // mainView 是最权威的"用户正在看的对话"，优先于 hook/兜底
      if (mainViewId) {
        currentId = mainViewId;
      } else if (currentId === undefined || currentId === null) {
        // 仅当 mainView 也不可用时，才退到"唯一会话"（**不再**退到"任一工程会话"：
        //   那正是问题①/②的根因 —— 它会让非工程对话也判定成功，且切对话不跟随）
        var _idsOnly = summaries ? Object.keys(summaries) : [];
        if (_idsOnly.length === 1) currentId = _idsOnly[0];
      }
      // 【React hooks 顺序铁律】这里【不能】提前 return：
      //   下面还有 useState/useRef/useEffect 等 hooks，提前返回会让 hooks 数量
      //   随渲染变化 → "Rendered fewer hooks than expected" 崩溃。
      //   currentId 取不到时，preset 自然为 undefined，由【所有 hooks 之后】的
      //   `if (preset !== 'engineering') return null` 统一兜住。
      var preset = typeof useSessions === 'function' ? useSessions(function (s) {
        return _presetOfRow(currentId !== undefined && currentId !== null && s.byId
          ? s.byId[currentId] : null);
      }) : undefined;
      // 子代理的 running 状态：0.2.0 由 byId 行的 running 字段推导
      // （旧版条目自带 activity，这里统一成同一个判据函数）
      var isRunning = function (id) {
        var row = summaries ? summaries[id] : null;
        if (row && row.running === true) return true;
        return false;
      };
      // ══ 【用户反馈 2】子代理的【子代理】（多级）必须能显示，且要区分层级 ══════
      // 现场（图二）：面板只列出【当前会话的直接子代理】（depth=1），
      //   "总装干涉检查"下面明明还挂着它自己的子代理，面板里完全看不到；
      //   于是用户看到的是一堆平铺、层级不明的条目。
      //
      // 数据来源（已核实 DSH 0.2.1 源码，dsh-subagent/lib）：
      //   ctx.subagents.listDescendants(rootSessionId)
      //     → 返回【整棵子树】的扁平列表，每条带：
      //         id / parentId / depth / kind('child'|'diagnostic') /
      //         activity('running'|'inactive') / hasChildren / mode / label
      //   也就是说宿主【本来就给了】完整层级，只是这里以前没去取。
      //
      // 为什么不用 projectionsBySession[parent].values.subagentCatalog：
      //   那个投影只覆盖【单个会话的直接子代理】（源码 listChildren → 一条
      //   observeSession(parentSessionId).subagentCatalog），拿不到孙辈。
      //
      // 策略（渐进增强，不破坏旧版）：
      //   ① 先按旧逻辑构建直接子代理（保证首屏立刻有东西）；
      //   ② 再异步请求 /agents?rootSessionId=<当前会话>，拿到整棵子树后
      //      升级为带 depth / parentId 的完整列表；
      //   ③ 接口不可用（旧版 DSH / 服务缺失）→ 保持 ①，零回归。
      var treeSt = useState(null);      // null = 尚未拿到；[] = 拿到但是空
      var tree = treeSt[0];
      useEffect(function () {
        if (typeof fetch !== 'function') return;
        if (!currentId) { treeSt[1](null); return; }
        var alive = true;
        var tick = function () {
          fetch('/dsh-engineering-ui/agents?rootSessionId=' + encodeURIComponent(currentId))
            .then(function (r) { return r.json(); })
            .then(function (j) {
              if (!alive) return;
              if (j && j.ok === true && Array.isArray(j.agents)) treeSt[1](j.agents);
            })
            .catch(function () { /* 拿不到就保持旧数据，不打断面板 */ });
        };
        tick();
        // 子代理会【在自己运行中新建孙代理】→ 必须持续刷新，否则新层不出现。
        //   5s 足够快（用户能看到新建的子代理），又不会打爆宿主。
        var timer = setInterval(tick, 5000);
        return function () { alive = false; clearInterval(timer); };
      }, [currentId]);

      var entries = [];
      var entryKind = {};       // id -> 'child' | 'diagnostic'
      var entryParent = {};     // id -> parentId
      var entryDepth = {};      // id -> depth（1 = 直接子代理）
      var entryHasKids = {};    // id -> 是否还有下一级
      // ── ① 旧逻辑：当前会话的【直接】子代理（首屏兜底）──────────────────
      var _proj = projections && currentId ? projections[currentId] : undefined;
      var _cat = _proj && _proj.values ? _proj.values.subagentCatalog : undefined;
      if (Array.isArray(_cat)) {
        for (var pi = 0; pi < _cat.length; pi++) {
          var pe = _cat[pi];
          if (!pe || pe.id === undefined || pe.id === null) continue;
          var _pid = String(pe.id);
          entries.push({
            id: _pid,
            label: pe.label,
            mode: pe.mode,
            createdAt: pe.createdAt,
            depth: 1,
            parentId: currentId,
            hasChildren: false,
            activity: isRunning(_pid) ? 'running' : 'inactive'
          });
          entryKind[_pid] = 'child';
          entryParent[_pid] = currentId;
          entryDepth[_pid] = 1;
        }
      }
      // ② 旧形态（DSH 0.1.x）：subagentsByParent[parent].entries，按 kind 过滤
      if (entries.length === 0) {
        var catalog = catalogs && currentId ? catalogs[currentId] : undefined;
        if (catalog && catalog.entries) {
          for (var i = 0; i < catalog.entries.length; i++) {
            var en = catalog.entries[i];
            if (!en || (en.kind !== undefined && en.kind !== 'child')) continue;
            entries.push({
              id: String(en.id), label: en.label, mode: en.mode,
              createdAt: en.createdAt, depth: 1, parentId: currentId,
              hasChildren: false, activity: en.activity || 'inactive'
            });
          }
        }
      }
      // ── ③ 升级：整棵子树（含孙辈），按前序展开成扁平表 ─────────────────
      //   宿主返回的顺序已是稳定前序（源码：stable pre-order），这里照抄即可，
      //   只补 UI 需要的字段（running 用 byId 快照再确认一次）。
      if (Array.isArray(tree) && tree.length > 0) {
        var up = [];
        for (var ti = 0; ti < tree.length; ti++) {
          var te = tree[ti];
          if (!te || te.id === undefined || te.id === null) continue;
          var tid = String(te.id);
          var kind = (te.kind === 'diagnostic') ? 'diagnostic' : 'child';
          var run2 = isRunning(tid) || te.activity === 'running';
          up.push({
            id: tid,
            label: te.label,
            mode: te.mode,
            createdAt: te.createdAt,
            depth: (typeof te.depth === 'number' && te.depth > 0) ? te.depth : 1,
            parentId: te.parentId || currentId,
            hasChildren: te.hasChildren === true,
            kind: kind,
            diagnostic: (kind === 'diagnostic') ? String(te.reason || '') : null,
            activity: run2 ? 'running' : 'inactive'
          });
          entryKind[tid] = kind;
          entryParent[tid] = te.parentId || currentId;
          entryDepth[tid] = up[up.length - 1].depth;
          entryHasKids[tid] = te.hasChildren === true;
        }
        if (up.length > 0) entries = up;
      } else {
        for (var ui = 0; ui < entries.length; ui++) {
          entryHasKids[entries[ui].id] = entries[ui].hasChildren === true;
        }
      }

      // 子代理 id 串（用作 effect 依赖：ID 集合变了才重算，避免每帧重跑）
      var ids = entries.map(function (e) { return e.id; }).join(',');
      var selSt = useState(entries.length > 0 ? entries[0].id : null);
      // ── 【布局 v12】右列两页：'flow'（实时流程）/ 'compact'（压缩历史）────
      // 用户要求：「左边的选择子代理的时候，右边会展示出来那个实际的流程，
      //   压缩历史也是同样的」。⇒ 两页共享同一个 selected，切换只换内容。
      //   必须声明在 hooks 区（早退之前），否则会破坏 hooks 顺序。
      var logSt = useState([]);
      var errSt = useState(null);
      var seqRef = useRef(0);
      var boxRef = useRef(null);
      var selected = selSt[0];
      // ══ 【2026-12-18】子代理面板控制：停止单个子代理 + 直接输入文字发给子代理 ══
      // 必须声明在 hooks 区（早退之前），否则会破坏 hooks 顺序。
      var stopBusySt = useState(false);        // 停止请求进行中
      var composeTextSt = useState('');         // 输入框草稿
      var sendBusySt = useState(false);         // 发送请求进行中
      var composeMsgSt = useState(null);        // { kind: 'ok'|'err'|'info', text }
      var sendSubagentControl = function (action, text) {
        var payload = {
          action: action,
          rootSessionId: currentId,
          childSessionId: selected,
          ...(text !== undefined ? { text: text } : {}),
        };
        return fetch('/dsh-engineering-ui/subagent-control', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-subagent-control': '1' },
          body: JSON.stringify(payload),
        }).then(function (r) {
          // 宿主半（lib/index.js）只有在 DSH 启动/重载时才重新注册路由；若尚未重启，
          //   POST 会落到宿主默认的 405/404（非 JSON），给出明确提示而不是让人干等。
          if (r.status === 405 || r.status === 404) {
            return { ok: false, error: '宿主尚未加载子代理控制端点（HTTP ' + r.status + '），请重启 DSH 后再试' };
          }
          return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; });
        }).then(function (j) {
          if (!j || j.ok !== true) throw new Error((j && j.error) || '请求失败');
          return j;
        });
      };
      // 【问题2】交互队列：记录"正在等待用户选择"的子代理，按 seq 升序排队。
      // 有提问的子代理自动顶替展示；答完自动切回，或切到下一个待答的。
      var waitRef = useRef({});        // childId -> { seq, hasAsk }
      var prevSelRef = useRef(null);   // 提问前的展示对象（答完切回）
      // 【问题3 修复】记录用户最后一次【手动点选】的时间戳。
      //   自动顶替逻辑在用户刚点过（2 秒内）时让路，避免"刚点开就被抢走"。
      var manualPickRef = useRef(0);
      // ══ 【本次改动·Bug2】用户手动选中的子代理 = 【钉住】══════════════════
      // 用户原话：「我在看已经完成的子代理的消息，但正在运行的子代理一刷新，
      //   就自己给我替换过去了……应该是用户不看的时候，再换到正在运行的」。
      // 旧实现只用 2 秒宽限期，2 秒后照样被抢走 → 体验极差。
      // 现在：只要用户【手动点过】某个子代理，就一直钉住它，
      //   · 不再被"运行中优先"自动顶替；
      //   · 只有【该子代理自己弹出提问】时才短暂切过去（否则看不见问题）；
      //   · 用户再点一次别的子代理 → 钉住目标随之改变。
      var pinnedRef = useRef(null);
      // ══ 【本次改动·Bug2】按子代理缓存日志 ══════════════════════════════
      // 旧实现每次切换都 logSt=[] → 先变空白再重新拉取 → 视觉上"闪一下"。
      // 现在切回去直接用缓存渲染（seq 也从缓存续上），首屏零空白；
      // 新事件仍按增量追加，滚动位置不再被重置。
      var logCacheRef = useRef({});   // childId -> { items: [], seq: number }
      // 记录"用户是否贴着底部"：只有贴底时才自动跟随滚动，否则不打扰阅读
      var stickBottomRef = useRef(true);
      // 【本次改动·Bug2】渲染用的稳定 info 容器（memo 依赖它保持引用一致）
      var infoRef = useRef(null);
      // ── 【本次改动·Bug4】收起态小标签的拖动状态 ────────────────────────
      //   fabPos: {x, y} —— 左上角相对视口坐标；null = 用默认位置（右侧居中）
      var fabPosSt = useState(function () { return loadFabPosition(); });
      var fabDragSt = useState({ dragging: false });
      // ── 【用户反馈 2】子代理树的逐分支折叠状态（id -> true 表示已收起）─────
      //   ⚠️ 必须放在【hooks 区】、任何 return 之前 —— 放在渲染阶段（早退之后）
      //      会让 hooks 数量随 entries 从 0 变非 0 而跳变，React 直接抛错 →
      //      整个子代理面板（含右侧小标签）消失。
      var collapsedSt = useState({});
      var fabMovedRef = useRef(false);          // 本次按下是否真的移动过
      var suppressClickRef = useRef(false);     // 拖动后的那次 click 要吞掉
      var fabSizeRef = useRef({ w: 0, h: 0 });  // 小标签实际尺寸（夹紧到视口用）
      // ── 【拖动丢失修复】拖动中的实时坐标必须放 ref，不能放 state ──────────
      //   现场：小标签只能左右动，上下完全拖不动。
      //   根因：onUp 里读的是 `fabDragSt[0]` —— 那是【本次渲染时捕获的快照】，
      //     React 的 setState 不会改写闭包里的那个旧元组，所以读到永远是
      //     {dragging:false}（没有 live）→ 回退到起点 originX/originY →
      //     松手瞬间又跳回原位，垂直位移 100% 丢失。
      //   修法：live 坐标写 ref（跨渲染稳定），onUp 从 ref 读。
      var fabLiveRef = useRef(null);
      var fabPos = fabPosSt[0];
      var fabDrag = fabDragSt[0];
      var askIdsSt = useState([]);     // 当前待答的 childId 列表（有序）
      var askIds = askIdsSt[0];
      useEffect(function () {
        if (entries.length === 0) { if (selected !== null) selSt[1](null); return; }
        var ok = false;
        for (var i = 0; i < entries.length; i++) { if (entries[i].id === selected) ok = true; }
        if (!ok) { selSt[1](entries[0].id); seqRef.current = 0; logSt[1]([]); errSt[1](null); }
      }, [ids, selected]);
      useEffect(function () {
        if (!selected || closedSt[0]) return;
        // ── 【本次改动·Bug2】切到某个子代理：命中缓存就直接渲染，绝不先清空 ──
        //   旧实现无条件 seqRef=0 + logSt=[] → 每次切换都白屏闪一下。
        var cached = logCacheRef.current[selected];
        if (cached && Array.isArray(cached.items)) {
          seqRef.current = cached.seq || 0;
          logSt[1](cached.items);
        } else {
          seqRef.current = 0;
          logSt[1]([]);
        }
        errSt[1](null);
        var alive = true;
        var pull = function () {
          // 【问题2 优化】limit 从 300 降到 120：
          //   增量拉取（since=seqRef）本身只取新事件，300 是纯浪费；
          //   首屏 120 条足够，后续每次通常只有几条。
          fetch('/dsh-engineering-ui/log?sessionId=' + encodeURIComponent(selected) + '&since=' + seqRef.current + '&limit=120')
            .then(function (r) { return r.json(); })
            .then(function (j) {
              if (!alive) return;
              if (!j || j.ok !== true) { errSt[1](String((j && j.error) || 'no data')); return; }
              errSt[1](null);
              if (j.latestSeq) seqRef.current = j.latestSeq;
              var _hasAsk = false;
              if (j.events && j.events.length) {
                var disp = [];
                for (var pi = 0; pi < j.events.length; pi++) {
                  var arr = toDisplayEvents(j.events[pi]);
                  for (var pk = 0; pk < arr.length; pk++) {
                    disp.push(arr[pk]);
                    if (arr[pk] && arr[pk].kind === 'tool-call' && arr[pk].tool === 'ask_user_question') _hasAsk = true;
                  }
                }
                // 【问题2】发现新提问 → 登记该子代理为"待答"
                if (_hasAsk) {
                  var _key = selected;
                  var _prev = waitRef.current[_key];
                  var _seq = j.latestSeq || 0;
                  if (!_prev || _seq > _prev.seq) {
                    waitRef.current[_key] = { seq: _seq, at: Date.now() };
                  }
                }
                // 【问题2 优化】渲染窗口 1000 -> 400：
                //   面板里同时渲染上千个 DOM 节点是卡顿主因；
                //   400 条已远超一屏可见范围，滚动查看历史仍够用。
                //   同时保持"只有真有新事件才 setState"，避免空轮询触发重渲染。
                if (disp.length > 0) {
                  logSt[1](function (prev) {
                    var next = prev.concat(disp);
                    return next.length > 400 ? next.slice(-400) : next;
                  });
                  // 【本次改动·Bug2】同步写缓存：切走再切回不用重新拉、不闪白
                  try {
                    var _c = logCacheRef.current[selected];
                    var _items = (_c && Array.isArray(_c.items) ? _c.items : []).concat(disp);
                    if (_items.length > 400) _items = _items.slice(-400);
                    logCacheRef.current[selected] = { items: _items, seq: seqRef.current };
                  } catch (e2) {}
                }
              }
            })
            .catch(function (e) { if (alive) errSt[1](String((e && e.message) || e)); });
        };
        // ── 【问题2 优化】自适应轮询（自调度，无多余定时器）──────────────
        // 原实现固定 1500ms 轮询：小屋在跑时够快，但空闲/已完成时仍在
        //   无谓地打接口，累积成"加载慢、响应迟"。
        // 现改为：本轮有新事件 → 800ms 快速跟进；连续空轮 → 退避到 3000ms。
        //   功能完全不变（仍是增量拉取 since=seqRef），只是请求节奏贴合活跃度。
        var idleRounds = 0;
        var timer = null;
        var schedule = function (ms) {
          if (!alive) return;
          timer = setTimeout(run, ms);
        };
        var run = function () {
          if (!alive) return;
          var before = seqRef.current;
          pull();
          // 用微任务后检查 seq 是否推进来决定下次间隔
          setTimeout(function () {
            if (!alive) return;
            if (seqRef.current !== before) {
              idleRounds = 0;
              schedule(800);
            } else {
              idleRounds++;
              schedule(idleRounds > 6 ? 3000 : (idleRounds > 3 ? 2000 : 1500));
            }
          }, 60);
        };
        run();
        return function () { alive = false; clearTimeout(timer); };
      }, [selected, closedSt[0]]);
      // ── 【本次改动·Bug2】滚动跟随：只在用户贴着底部时才自动滚到底 ──────
      //   旧实现每次都强制 scrollTop = scrollHeight，用户往上翻看历史时会被
      //   反复拽回底部，配合整块重渲染就成了"一闪一闪"的观感。
      //   现在：贴底 → 跟随；用户上翻 → 完全不动（不打断阅读）。
      useEffect(function () {
        var box = boxRef.current;
        if (!box) return;
        var onScroll = function () {
          var gap = box.scrollHeight - box.scrollTop - box.clientHeight;
          stickBottomRef.current = gap < 40;
        };
        onScroll();
        box.addEventListener('scroll', onScroll, { passive: true });
        return function () { box.removeEventListener('scroll', onScroll); };
      }, [selected]);
      useEffect(function () {
        var box = boxRef.current;
        if (!box) return;
        if (!stickBottomRef.current) return;
        box.scrollTop = box.scrollHeight;
      }, [logSt[0].length, selected]);
      // ── 【问题3 修复】自动顶替：让【正在干活】的子代理占据展示位 ──────
      // 用户诉求原文：小屋1 已完成不用干活了，小屋5 在干活，
      //   右边就应该展示小屋5，而不是用户不点就一直卡在小屋1。
      //
      // 优先级（从高到低）：
      //   1) 正在等待用户作答的子代理（最高，否则用户看不见提问）
      //   2) 正在运行(running)的子代理
      //   3) 保持用户手动选择（不打扰）
      //
      // 关键约束：用户【手动点选】过的子代理不会被抢走；
      //   只有当用户当前看的这个已经不在运行、且另有在跑的，才顶替。
      // 用 ref 记录用户最后一次手动点击，避免与自动逻辑打架。
      useEffect(function () {
        if (typeof setInterval !== 'function') return;
        var timer = setInterval(function () {
          try {
            var cur = selSt[0];
            var sums = summaries || {};
            var isRun = function (id) {
              var s = sums[id];
              if (s && s.running) return true;
              // 兜底：agent 条目自身的 activity
              for (var ai = 0; ai < entries.length; ai++) {
                if (entries[ai].id === id) return entries[ai].activity === 'running';
              }
              return false;
            };
            // (1) 待答优先（保持原逻辑）
            var waits = waitRef.current || {};
            var pending = [];
            for (var k in waits) {
              if (Object.prototype.hasOwnProperty.call(waits, k)) pending.push(k);
            }
            if (pending.length > 0) {
              pending.sort(function (a, b) { return (waits[a].seq || 0) - (waits[b].seq || 0); });
              var head = pending[0];
              if (cur !== head) {
                if (!prevSelRef.current) prevSelRef.current = cur;
                selSt[1](head);
              }
              return;
            }
            // (2) 【本次改动·Bug2】运行中优先 —— 但【用户钉住的子代理优先于它】
            //   用户明确要求："应该是我（用户）不看的时候，再换到正在运行的
            //   子代理去"。所以：
            //     · 用户手动点过某个子代理（pinnedRef）→ 永远不抢；
            //     · 只有用户没钉住、且当前看的这个已经停了，才让运行中的顶替。
            //   另外保留 3 秒宽限，避免"刚松手就被换走"的错愕感。
            var pinned = pinnedRef.current;
            if (pinned && pinned === cur) return;      // 钉住 → 不动
            var manualAt = manualPickRef.current || 0;
            if (Date.now() - manualAt < 3000) return;
            if (cur && isRun(cur)) return;          // 正在看的就在跑 → 不动
            var runId = null;
            for (var i = 0; i < entries.length; i++) {
              if (isRun(entries[i].id)) { runId = entries[i].id; break; }
            }
            if (runId && runId !== cur) {
              // 不在这里清日志：由 selected 变化的 effect 负责命中缓存
              selSt[1](runId);
            }
          } catch (e) {}
        }, 1000);
        return function () { clearInterval(timer); };
      }, [ids, summaries]);
      // 答完清账：当某子代理的 ask 卡已提交成功，从待答队列移除
      var clearWait = function (childId) {
        if (waitRef.current && waitRef.current[childId]) {
          delete waitRef.current[childId];
        }
      };
      // ── 【布局 v3】响应式：仅用于"面板内部堆叠"判断 ─────────────────
      // 面板本身始终是【流内并排】的侧边栏 —— 空间不足时由用户折叠，
      // 或由下面的 stacked 模式让目录/日志纵向排列，绝不覆盖主内容。
      var veryNarrowSt = useState(false);
      useEffect(function () {
        if (typeof window === 'undefined') return;
        var onResize = function () {
          veryNarrowSt[1]((window.innerWidth || 1200) < 900);
        };
        onResize();
        window.addEventListener('resize', onResize);
        return function () { window.removeEventListener('resize', onResize); };
      }, []);
      var veryNarrow = veryNarrowSt[0];

      // ══ 【布局 v11】展开/收起 → 切换 body.eng-pane-open ═════════════
      // 列宽的开合完全由样式表规则驱动（body.eng-pane-open），
      // JS 只负责：① 维护这个类；② 按视口计算 --eng-pane（3:1 比例）。
      // 不再触碰宿主元素的内联样式 —— 与 React 零冲突。
      // ── 【本次改动·Bug3 根因】ENG_MODE_CLASS 的维护已【移出本组件】────────
      // 旧实现在这里的 useEffect 里挂 body.dsh-eng-mode，但本组件会在
      //   · preset !== 'engineering'
      //   · 设置里关掉「使用工程模式自带的子代理显示页」
      //   · entries.length === 0
      // 时提前 return —— 一旦提前 return，这个 effect 根本不会执行，
      // body 上就没有 dsh-eng-mode，于是：
      //   · 主对话问答卡片样式不生效；
      //   （该函数已随倒计时删除。）
      // 现在改由常驻组件 EngModeMarker 独占维护（见文件上部），
      //   与面板是否渲染彻底解耦。本组件不再重复挂这个类（避免互相抢着摘）。

      // ══ 【问题4·开启侧】嵌入模式（渲染在官方右列 tab 内）═════════════════
      // 当本组件作为"官方 subagentchat tab 的正文"渲染时（engEmbedded=true），
      //   官方右列已经提供了容器与宽度，因此【绝不能】再去抢占第三列、
      //   也不能去改 grid-template-columns —— 否则会和官方右列打架。
      // 嵌入模式下：只渲染面板本体（.eng-console 用流内相对定位），
      //   并跳过所有"抢列"的副作用。
      var embedded = !!(props && props.engEmbedded);

      var active = entries.length > 0 && !closedSt[0];
      // ══ 【问题3 修复】官方右列（文件预览等）打开时，本面板必须让位 ══════
      // 症状：点击 AI 生成的文件后，官方文档预览要在右列显示，
      //   但本插件的面板强占了第三列（用 !important 覆盖 grid-template-columns），
      //   导致预览被挤掉 / 无法在右侧正常查看。
      //
      // 机制（已核对 0.2.0 源码）：
      //   · 右列是 ui-layout 的 `rightbar` track，官方住户是 ui-sidebar-right
      //     的 tab 系统（文件/文档预览注册进 `sidebar.right.tab.document`）。
      //   · 该 track 的开合由 layout store 的 `rightbarTrack` 决定，
      //     AppFrame 把它反映为 frame 元素上的属性：
      //       data-rightbar-collapsed  (track 关闭时存在)
      //       data-rightbar-fullscreen (全屏覆盖时存在)
      //     （ui-layout/src/client/AppFrame.tsx:268-271）
      //   · 本插件是 shell.overlay 的住户，官方并不知道我们占了第三列，
      //     所以必须【自己检测】官方右列是否已打开，并主动让位。
      //
      // 判据（任一成立即让位）：
      //   ① frame 上没有 data-rightbar-collapsed → 官方 track 已打开；
      //   ② frame 上有 data-rightbar-fullscreen → 官方全屏覆盖。
      // 让位动作：摘掉 eng-pane-open（列宽归 0、面板透明），
      //   但保留 DOCK_CLASS 与面板挂载，官方关闭后自动恢复。
      var yieldSt = useState(false);
      var yieldToHost = yieldSt[0];
      useEffect(function () {
        if (typeof document === 'undefined') return;
        var tick = function () {
          try {
            var shouldYield = hostRightbarBusy();
            yieldSt[1](function (prev) { return prev === shouldYield ? prev : shouldYield; });
          } catch (e) { /* 保持上一次判定 */ }
        };
        tick();
        var mo = null;
        try {
          if (typeof MutationObserver === 'function') {
            mo = new MutationObserver(tick);
            mo.observe(document.body, { childList: true, subtree: true,
                                        attributes: true,
                                        attributeFilter: ['data-rightbar-collapsed',
                                                          'data-rightbar-fullscreen',
                                                          'style'] });
          }
        } catch (e) { mo = null; }
        window.addEventListener('resize', tick);
        var iv = setInterval(tick, 700);
        return function () {
          try { if (mo) mo.disconnect(); } catch (e) {}
          window.removeEventListener('resize', tick);
          clearInterval(iv);
        };
      }, []);
      // 实际生效的"打开"状态：官方没占右列时才展开本面板。
      // 嵌入模式（在官方右列 tab 内）【永不】抢列 → paneOpen 恒 false。
      var paneOpen = active && !yieldToHost && !embedded;
      // ── 【问题1/4 根因修复·关键】把影响"是否该占列"的每个输入都放进依赖 ──
      // React 语义：effect 只在【依赖变化】时重跑/清理。
      //   原依赖是 [active, paneOpen, embedded]，而 active 定义在 preset/setting
      //   门禁【之前】，所以：
      //     · 关掉设置开关后本组件 `return null`（不再渲染），
      //       effect 依赖若未变化 → 【清理函数不执行】→
      //       body 上的 dsh-eng-dock / eng-pane-open【永久残留】→
      //       CSS 继续把第三列强行撑开 = 右侧那条空白蓝带，
      //       而且它连【左侧项目栏的边界】一起改（grid 三列比例被覆盖）。
      //   这就是"设置没有用""蓝边又来了"的真正原因：不是渲染没生效，
      //   而是【卸载时没把 body 类摘掉】。
      //   另外 engAllowed 显式表达"本会话是否允许我占列"，
      //   让「预设切换」和「设置开关」都能触发一次清理。
      var engAllowed = (preset === 'engineering') && !!engSettings.useOwnSubagentPane;
      // ── 【根因修复·让位时必须整体摘掉 DOCK_CLASS】──────────────────────
      // 之前"让位"只摘 eng-pane-open，却【故意保留】DOCK_CLASS 想"平滑恢复"。
      //   后果：body 上始终留着我方类名，而样式表里凡是 `body.dsh-eng-dock …`
      //   的规则仍在参与层叠 —— 用户点开子代理时列宽突变，看起来就是
      //   "旁边项目的边框又跳出来了"。
      // 正确语义：要么【完整占列】（两个类都在），要么【完全不介入】（两个类都无）。
      //   中间态（只有 DOCK_CLASS）没有任何规则依赖，纯粹是污染源。
      useEffect(function () {
        if (typeof document === 'undefined') return;
        if (engAllowed && active && !embedded) {
          document.body.classList.add(DOCK_CLASS);
          if (paneOpen) {
            document.body.classList.add("eng-pane-open");
            var px = _calcPaneWidth();
            if (px > 0) {
              _syncTreeWidth(px);
              document.documentElement.style.setProperty("--eng-pane", px + "px");
            }
          } else {
            // 让位给官方右列：两个类都摘掉 → 我方 grid 覆盖整条失效，
            //   宿主的【内联】grid-template-columns 自然生效。
        try { _resetTreeWidth(); } catch (e) {}
            document.body.classList.remove("eng-pane-open");
            document.body.classList.remove(DOCK_CLASS);
          }
        } else {
          document.body.classList.remove(DOCK_CLASS);
        try { _resetTreeWidth(); } catch (e) {}
          document.body.classList.remove("eng-pane-open");
        }
        return function () {
          document.body.classList.remove(DOCK_CLASS);
        try { _resetTreeWidth(); } catch (e) {}
          document.body.classList.remove("eng-pane-open");
        };
      }, [active, paneOpen, embedded, engAllowed]);
      // ══ 【布局 v11 · 自适应】════════════════════════════════════════
      // 三列布局由样式表规则驱动，无需再清理让位残留（旧 margin 机制已废弃）。
      // 这里只做一件事：视口/宿主结构变化时，重算 --eng-pane（3:1 比例），
      // 保证面板始终占 25%、主区不低于 600px。折叠态无需处理（列宽为 0）。
      useEffect(function () {
        if (typeof window === 'undefined') return;
        var t = null;
        var onRe = function () {
          if (t) clearTimeout(t);
          t = setTimeout(function () {
            if (!document.body.classList.contains('eng-pane-open')) return;
            var px = _calcPaneWidth();
            if (px > 0) {
              _syncTreeWidth(px);
              document.documentElement.style.setProperty("--eng-pane", px + "px");
            }
          }, 140);
        };
        window.addEventListener('resize', onRe);
        if (typeof MutationObserver === 'function') {
          var mo = new MutationObserver(onRe);
          mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
          return function () {
            window.removeEventListener('resize', onRe);
            try { mo.disconnect(); } catch (e) {}
            if (t) clearTimeout(t);
          };
        }
        return function () {
          window.removeEventListener('resize', onRe);
          if (t) clearTimeout(t);
        };
      }, []);

      // ── 【问题4 修复】非工程模式严禁渲染本面板 ──────────────────────────
      // 原条件: if (preset !== undefined && preset !== 'engineering') return null;
      //   漏洞：preset 为 undefined（会话数据尚未加载/字段缺失）时，
      //   第一个条件为 false → 整个判断被跳过 → 面板照样渲染。
      //   后果：在其他模式开子代理时，工程模式的面板会跳出来且一片空白，
      //   还会因为拿不到 catalog 而报错。
      // 修复：改为【白名单】——只有明确等于 'engineering' 才渲染，
      //   其余一律（含 undefined/null/其他预设）不渲染。
      //
      // 【P0-4 修复·判定顺序】预设门禁必须放在【最前面】。
      //   原顺序是先 `entries.length === 0` 再查 preset：虽然结果一样，
      //   但一旦将来 entries 的判定放宽，非工程模式就可能先走到后面的
      //   副作用（加 body class），造成样式外溢到其他模式。
      //   先判预设 = 从结构上保证"只在工程模式生效"。
      if (preset !== 'engineering') {
        // 复位：切到非工程模式后，官方 tab 接管必须立刻让位（见 canOpen）
        try { _engContextActive = false; } catch (e) {}
        return null;
      }
      // ── 【问题4】设置开关：关闭则隐藏本插件面板，右侧交回官方 ──────────
      //   注意：此判断必须在【所有 hooks 之后】，否则 hooks 数量会随设置变化，
      //   触发 "Rendered fewer hooks than expected"。useEngSettings 本身是 hook，
      //   已在 hooks 区调用，这里只读它的值。
      if (!engSettings.useOwnSubagentPane) {
        try { _engContextActive = false; } catch (e) {}
        return null;
      }
      if (entries.length === 0) {
        try { _engContextActive = false; } catch (e) {}
        return null;
      }
      // 【问题4】标记"当前上下文确为工程模式"，供官方 tab 接管的 canOpen 读取。
      //   canOpen 在 React 之外【同步】执行，读不到 hook，因此用一个模块级布尔；
      //   这里在两道门禁都通过之后置位，语义最准确。
      // 注意：必须在"非工程模式"时【复位】，否则一旦某次渲染置为 true，
      //   后续切到普通对话时 canOpen 仍返回 true 会误接管官方 tab。
      try { _engContextActive = true; } catch (e) {}

      // ── 【布局 v4】折叠态 = 边缘小标签；展开态 = Flex 侧边栏 ─────────
      // 关键：面板【始终挂载】，只用 .collapsed 类切换宽度，
      //       这样 width 过渡动画才能生效（条件 return 会直接闪现、无动画）。
      // 嵌入模式（官方右列 tab 内）：容器由官方提供，恒为展开、不渲染小标签。
      var isCollapsed = embedded ? false : closedSt[0];
      var anyRunning = entries.some(function (e3) {
        var s3 = summaries ? summaries[e3.id] : null;
        return e3.activity === 'running' || !!(s3 && s3.running);
      });

      // 收起时：仅渲染右边缘的竖向小标签（fixed 定位，不占布局宽度）
      // 【让位时也不渲染】官方占着右列时，我方小标签同样不该出现
      //   （否则又变成用户看到的"多出来的蓝色小边"）。
      // ── 【本次改动·Bug4】拖动逻辑（在早退之后定义，不新增 hooks）──────
      // ══ 【小标签吸附 · 用户反馈 1】拖到中间必须自动吸回边上 ══════════════════
      // 现场：小标签能拖动，但拖到屏幕中间就停在那儿"漂在空中"，很怪。
      // 期望（用户原话）：「在拖到非俩边的时候应该是要自动吸附到右边的」。
      //
      // 设计：
      //   · 拖动中 —— 完全跟随鼠标（自由位置），给足"我在拖它"的反馈；
      //   · 松手   —— 吸附到【最近的边】（左/右），并记住 side；
      //   · 竖向 —— 只在视口内夹紧，不吸附上下（贴顶部/底部更难看）。
      //   · 记住 side 而不是绝对 x：窗口变宽/变窄后仍按边重贴，不会跑到屏幕外。
      var FAB_W_FALLBACK = 44, FAB_H_FALLBACK = 92;
      /** 把 (x, y) 夹紧到视口内。 */
      var clampFab = function (x, y) {
        try {
          var vw = (typeof window !== 'undefined' ? window.innerWidth : 1200) || 1200;
          var vh = (typeof window !== 'undefined' ? window.innerHeight : 800) || 800;
          var w = fabSizeRef.current.w || FAB_W_FALLBACK;
          var h = fabSizeRef.current.h || FAB_H_FALLBACK;
          var nx = Math.max(0, Math.min(vw - w, x));
          var ny = Math.max(4, Math.min(vh - h - 4, y));
          return { x: nx, y: ny };
        } catch (e) { return { x: x, y: y }; }
      };
      /** 吸附：返回 { x, y, side }，x 为贴边后的左坐标。 */
      var snapFab = function (x, y) {
        try {
          var vw = (typeof window !== 'undefined' ? window.innerWidth : 1200) || 1200;
          var w = fabSizeRef.current.w || FAB_W_FALLBACK;
          var c = clampFab(x, y);
          // 以"离哪边更近"决定吸附方向（用中心点比较，比用左边界更符合直觉）
          var centerX = c.x + w / 2;
          var side = (centerX <= vw / 2) ? 'left' : 'right';
          var nx = (side === 'left') ? 0 : Math.max(0, vw - w);
          return { x: nx, y: c.y, side: side };
        } catch (e) { return { x: x, y: y, side: null }; }
      };
      /** 由已保存的 {x,y,side} 算出这次渲染的 left/top。 */
      var fabStyle = undefined;
      // ── 【小标签消失兜底】存下来的位置若已经完全在视口外（换显示器 / 缩放 /
      //    分辨率变化），不能死认它 —— 那会让标签跑到屏幕外，用户以为它被删了。
      //    这里判为「无效位置」并回落到右侧垂直居中的默认位。
      if (fabPos && fabPos !== null) {
        try {
          var _vh0 = (typeof window !== 'undefined' ? window.innerHeight : 800) || 800;
          var _vw0 = (typeof window !== 'undefined' ? window.innerWidth : 1200) || 1200;
          var _badY = !(fabPos.y >= 0 && fabPos.y <= _vh0 - 8);
          var _badX = (!fabPos.side && typeof fabPos.x === 'number' &&
                       (fabPos.x < 0 || fabPos.x > _vw0 - 8));
          if (_badY || _badX) fabPos = null;
        } catch (e) { /* 判定失败就照旧用存下来的值 */ }
      }
      if (fabPos && fabPos !== null) {
        try {
          var _vw = (typeof window !== 'undefined' ? window.innerWidth : 1200) || 1200;
          var _w = fabSizeRef.current.w || FAB_W_FALLBACK;
          var _x = fabPos.x;
          if (fabPos.side === 'left') _x = 0;
          else if (fabPos.side === 'right') _x = Math.max(0, _vw - _w);
          if (typeof _x === 'number' && isFinite(_x)) {
            var _c0 = clampFab(_x, fabPos.y);
            fabStyle = { left: _c0.x + 'px', top: _c0.y + 'px',
                        // ⚠️ 必须清掉基础规则里的 translateY(-50%)，否则贴边后
                        //    会被整体上移半个高度（看起来像"消失了"）。
                        right: 'auto', bottom: 'auto', transform: 'none' };
          }
        } catch (e) { fabStyle = undefined; }
      }
      // 拖动进行中：用临时坐标（跟随鼠标），不受已保存位置影响
      if (fabDrag && fabDrag.live && typeof fabDrag.live.x === 'number') {
        fabStyle = {
          left: fabDrag.live.x + 'px',
          top: fabDrag.live.y + 'px',
          right: 'auto', bottom: 'auto', transform: 'none'
        };
      }
      var fabOnMouseDown = function (ev) {
        try {
          if (!ev || (ev.button !== undefined && ev.button !== 0)) return;
          var el = ev.currentTarget;
          var rect = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          if (!rect) return;
          // 记住真实尺寸（夹紧 / 吸附都要用）
          fabSizeRef.current = { w: rect.width || FAB_W_FALLBACK, h: rect.height || FAB_H_FALLBACK };
          var startX = ev.clientX, startY = ev.clientY;
          var originX = rect.left, originY = rect.top;
          var moved = false;
          fabMovedRef.current = false;
          suppressClickRef.current = false;
            fabLiveRef.current = null;   // 每次按下重置实时坐标
          try { el.setPointerCapture && el.setPointerCapture(ev.pointerId); } catch (e0) {}
          try { document.body.style.userSelect = 'none'; } catch (e0) {}

          var onMove = function (mv) {
            var dx = mv.clientX - startX, dy = mv.clientY - startY;
            if (!moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
              moved = true;
              fabMovedRef.current = true;
            }
            if (!moved) return;
            var next = clampFab(originX + dx, originY + dy);
            // ★ 实时坐标【同时】写 ref（onUp 从 ref 读，闭包里的 state 是旧快照）
            fabLiveRef.current = next;
            // 拖动中自由跟随（live），松手才吸附
            fabDragSt[1]({ dragging: true, live: next });
            if (mv.preventDefault) mv.preventDefault();
          };
          var onUp = function () {
            try { document.removeEventListener('mousemove', onMove, true); } catch (e1) {}
            try { document.removeEventListener('mouseup', onUp, true); } catch (e1) {}
            try { document.body.style.userSelect = ''; } catch (e1) {}
            if (moved) {
              // ★ 松手 → 吸附到最近的边（用户要求：非两边时回右边）
              // ★ 必须从 ref 读：闭包里的 fabDragSt[0] 是旧快照（没有 live），
              //   那样会让垂直位移全部丢失、松手后弹回原点。
              var live = fabLiveRef.current || clampFab(originX, originY);
              var snapped = snapFab(live.x, live.y);
              fabPosSt[1](snapped);
              fabDragSt[1]({ dragging: false });
              // 吞掉随后那次 click（否则一拖就展开面板）
              suppressClickRef.current = true;
              try { saveFabPosition(snapped); } catch (e2) {}
              fabLiveRef.current = null;
              setTimeout(function () { fabMovedRef.current = false; }, 0);
            } else {
              fabDragSt[1]({ dragging: false });
            }
          };
          document.addEventListener('mousemove', onMove, true);
          document.addEventListener('mouseup', onUp, true);
        } catch (e) {}
      };
      var fabResetPos = function (ev) {
        try { if (ev && ev.preventDefault) ev.preventDefault(); } catch (e0) {}
        try {
          fabSizeRef.current = { w: 0, h: 0 };
          fabPosSt[1](null);
          saveFabPosition(null);
        } catch (e) {}
      };
      // 视口变化（缩放窗口 / 换分辨率）：按【记住的边】重新贴，竖向夹紧。
      //   ⚠️ 只改这次渲染用的 style，不回写 state —— 渲染期禁止 setState。
      if (fabPos && !(fabDrag && fabDrag.live)) {
        try {
          var _vw2 = (typeof window !== 'undefined' ? window.innerWidth : 1200) || 1200;
          var _w2 = fabSizeRef.current.w || FAB_W_FALLBACK;
          var _want = (fabPos.side === 'left') ? 0
                    : (fabPos.side === 'right') ? Math.max(0, _vw2 - _w2)
                    : fabPos.x;
          var _c2 = clampFab(_want, fabPos.y);
          if (_c2 && (Math.abs(_c2.x - _want) > 1 || Math.abs(_c2.y - fabPos.y) > 1)) {
            fabStyle = {
              left: _c2.x + 'px', top: _c2.y + 'px', right: 'auto', bottom: 'auto'
            };
          }
        } catch (e) {}
      }


      // ── 【本次改动·Bug4】收起态小标签支持【拖动】──────────────────────
      // 用户反馈：这个"子代理"小按钮拖不动。旧实现是固定的
      //   position:fixed; right:0; top:50% —— 没有任何拖动逻辑。
      // 现在：
      //   · 拖 → 松手后移动到新位置（限制在视口内）；
      //   · 没拖动（位移 < 4px）→ 视为点击，照常展开面板；
      //   · 位置存 localStorage，刷新/重启后仍在用户放的地方；
      //   · 双击 → 复位到右侧垂直居中。
      var fabSide = (fabPos && fabPos.side) ? fabPos.side : 'right';
      var fab = (isCollapsed && !yieldToHost) ? h('button', {
        className: 'eng-fab' + (fabSide === 'left' ? ' left' : '') +
                   (anyRunning ? ' run' : '') + (fabDrag.dragging ? ' dragging' : ''),
        style: fabStyle,
        title: '展开子代理面板（' + entries.length + ' 个子代理' +
               (anyRunning ? '，有运行中' : '') + '）；可拖动（松手自动贴边），双击复位到右侧',
        onMouseDown: fabOnMouseDown,
        onDoubleClick: fabResetPos,
        onClick: function (ev) {
          // 拖动结束时浏览器也会补一个 click —— 必须吞掉，否则一拖就展开
          try {
            if (fabMovedRef.current || suppressClickRef.current) {
              fabMovedRef.current = false;
              suppressClickRef.current = false;
              if (ev && ev.preventDefault) ev.preventDefault();
              return;
            }
          } catch (e) {}
          closedSt[1](false);
        }
      },
        h('span', { className: 'eng-fab-ico' }, '‹'),
        h('span', { className: 'eng-fab-txt' }, '子代理'),
        h('span', { className: 'eng-fab-badge' }, treeCountText),
        anyRunning ? h('span', { className: 'eng-fab-dot' }) : null) : null;

      var current = null;
      for (var k = 0; k < entries.length; k++) { if (entries[k].id === selected) current = entries[k]; }
      var sum = summaries && current ? summaries[current.id] : null;
      var running = !!(current && (current.activity === 'running' || (sum && sum.running)));
      var done = !!(sum && sum.completed);
      var title = current ? String(current.label || (sum && sum.displayTitle) || current.id) : '子代理详情';
      // ── 【用户反馈 2】层级化渲染：缩进 + 折叠 + 层级徽标 ────────────────────
      // 只把整棵子树拍平成一行行还不够 —— 用户要的是"分得出等级"。
      // 这里做三件事：
      //   ① 按 depth 缩进（每级 14px），并用竖线把父子连起来；
      //   ② 有下级的条目给一个折叠三角（默认展开，收起后整条分支隐藏）；
      //   ③ 徽标区分身份：直接子代理不显示，二级显示 L2，依次类推；
      //      diagnostic（宿主报"读不到该分支"）单独标成灰色"不可读"。
      //
      // 折叠状态用 state 存（用户手动收起的分支在轮询刷新后仍然保持收起）。
      var collapsed = collapsedSt[0];
      // 计算"因祖先被收起而应隐藏"的 id 集合（扁平表 → 可见子集）
      var visibleIds = {};
      var depthOfId = {};
      var parentOfId = {};
      for (var vi = 0; vi < entries.length; vi++) {
        var ve = entries[vi];
        depthOfId[ve.id] = (typeof ve.depth === 'number' && ve.depth > 0) ? ve.depth : 1;
        parentOfId[ve.id] = ve.parentId || null;
      }
      for (var wi = 0; wi < entries.length; wi++) {
        var we = entries[wi];
        // 向上找祖先链，只要有一个被收起就隐藏
        var hidden = false;
        var cursor = parentOfId[we.id];
        var guard = 0;
        while (cursor && guard < 32) {
          if (collapsed[cursor] === true) { hidden = true; break; }
          cursor = parentOfId[cursor];
          guard++;
        }
        if (!hidden) visibleIds[we.id] = true;
      }
      var visibleEntries = [];
      for (var wj = 0; wj < entries.length; wj++) {
        if (visibleIds[entries[wj].id]) visibleEntries.push(entries[wj]);
      }
      var hasKidsInList = function (id) {
        // 只有在【可见列表】里真有下级时才给折叠三角，否则是空三角
        for (var hk = 0; hk < entries.length; hk++) {
          if ((entries[hk].parentId || null) === id) return true;
        }
        return false;
      };
      var nodes = visibleEntries.map(function (e2) {
        var s2 = summaries ? summaries[e2.id] : null;
        var run = e2.activity === 'running' || !!(s2 && s2.running);
        var fin = !!(s2 && s2.completed);
        var isDiag = e2.kind === 'diagnostic';
        var cls = isDiag ? ' diag' : (run ? ' run' : (fin ? ' done' : ''));
        var state = isDiag ? '不可读'
                  : (run ? '运行中' : (fin ? '已完成' : '未运行'));
        var lb = String(e2.label || (s2 && s2.displayTitle) || e2.id);
        var dep = depthOfId[e2.id] || 1;
        var kids = (!isDiag) && hasKidsInList(e2.id);
        var isCollapsed = collapsed[e2.id] === true;
        // 【自适应缩进】每级 14px 在 190~300px 的频道列里太奢侈（3 级吃掉 42px）。
        var pad = (dep >= 2 ? 10 : 0) + (dep >= 3 ? 6 : 0) + (dep >= 4 ? 6 : 0);
        return h('div', {
          key: e2.id,
          className: 'eng-node-wrap' + (dep > 1 ? ' lv' : '') + (isDiag ? ' diag' : ''),
          style: pad > 0 ? { paddingLeft: pad + 'px' } : undefined
        },
          // 折叠三角（只有真有下级才出现；无下级时占位保持对齐）
          kids
            ? h('button', {
                className: 'eng-node-tw' + (isCollapsed ? ' off' : ''),
                type: 'button',
                title: isCollapsed ? '展开该子代理的下级' : '收起该子代理的下级',
                onClick: function (ev) {
                  try { ev.preventDefault(); ev.stopPropagation(); } catch (e0) {}
                  var next = {};
                  for (var k2 in collapsed) {
                    if (Object.prototype.hasOwnProperty.call(collapsed, k2)) next[k2] = collapsed[k2];
                  }
                  next[e2.id] = !isCollapsed;
                  collapsedSt[1](next);
                }
              }, isCollapsed ? '▸' : '▾')
            : h('span', { className: 'eng-node-tw ph' }),
          h('button', {
            className: 'eng-node' + (e2.id === selected ? ' on' : '') + (isDiag ? ' diag' : ''),
            type: 'button',
            title: lb + ' — ' + state + (dep > 1 ? ('（第 ' + dep + ' 级）') : ''),
            onClick: function () {
              try { manualPickRef.current = Date.now(); } catch (e) {}
              try { pinnedRef.current = e2.id; } catch (e) {}
              selSt[1](e2.id);
            }
          },
            h('span', { className: 'eng-dot' + cls }),
            // 层级徽标：1 级不显示（避免整列都是 L1 的噪音）
            dep > 1 ? h('span', { className: 'eng-lv' }, 'L' + dep) : null,
            h('span', { className: 'eng-node-label' }, lb),
            h('span', { className: 'eng-node-state' }, state)));
      });
      // 目录条目数徽标用【可见数/总数】—— 收起后用户能看出"还有几个没展开"
      var treeCountText = (visibleEntries.length === entries.length)
        ? String(entries.length)
        : (visibleEntries.length + '/' + entries.length);

      // ── 【本次改动·Bug2】info 必须【引用稳定】，否则 memo 永远失效 ──────
      //   旧实现每次渲染都新建对象 → EngEventRow 的浅比较必然不等 →
      //   整屏重建（这就是闪烁的另一半原因）。
      //   ⚠️ infoRef 的 useRef 声明在【上方 hooks 区】—— 这里只改字段，
      //      绝不能在"早退之后"新增 hook（会破坏 hooks 顺序）。
      if (!infoRef.current) infoRef.current = {};
      infoRef.current.parentSessionId = currentId;
      infoRef.current.childSessionId = selected;
      infoRef.current.onAnswered = clearWait;
      var info = infoRef.current;
      var body;
      if (errSt[0]) body = h(ErrorCard, { text: '无法读取子代理日志：' + errSt[0] });
      else if (logSt[0].length === 0) body = h('div', { className: 'eng-note' }, running ? '子代理正在运行，等待输出…' : '该子代理暂无输出');
      else body = logSt[0].map(function (ev, idx) {
        var _k = String(ev.sessionId || '') + ':' + String(ev.seq) + ':' + String(idx);
        return h(EngEventRow, { key: _k, ev: ev, idx: idx, info: info });
      });
      // ── 展开态：标准 Flex 侧边栏（挤压主区域，绝不覆盖）─────────────
      // 极窄屏（<900px）时目录与详情纵向堆叠，仍在流内。
      // 注意：面板始终挂载，用 .collapsed 类切换宽度以驱动过渡动画；
      //       收起时 width:0 + pointer-events:none，等价于完全不占位。
      var stackTree = veryNarrow;
      // 右列当前页（'flow' | 'compact'）：只是取值，不新增 hook。
      // ── 【UI 美化】面板主体 ────────────────────────────────────────────
      // 用户反馈（对照 DSH 官方子代理界面）：自带的这套面板"很乱，看不来啥"。
      // 主要毛病与对应改法：
      //   ① 目录/详情/日志三层全是同等视觉重量 → 用【分区 + 层级】拉开：
      //      目录是次级导航（浅底、窄），详情是主角（白底、留白大）。
      //   ② 每个事件块长得一模一样 → 给每个事件加【类型徽标 + 图标】
      //      （思考/输出/命令/结果/报错），扫一眼就知道这一段是什么。
      //   ③ 事件之间没有分隔，密密麻麻 → 加时间轴竖线 + 卡片间距。
      //   ④ 标题栏信息挤成一行 → 拆成「名称 + 状态」与「副标题摘要」两行。
      // ══ 【2026-12-18】标题栏右侧：停止当前子代理 + 折叠（嵌入模式下仍可停止）════
      var stopCurrent = function () {
        if (stopBusySt[0] || !selected) return;
        stopBusySt[1](true);
        composeMsgSt[1]({ kind: 'info', text: '正在请求停止…' });
        sendSubagentControl('stop').then(function () {
          stopBusySt[1](false);
          composeMsgSt[1]({ kind: 'ok', text: '已向子代理发送停止请求（只停止当前回合，已保留历史）。' });
        }).catch(function (e) {
          stopBusySt[1](false);
          composeMsgSt[1]({ kind: 'err', text: '停止失败：' + String((e && e.message) || e) });
        });
      };
      var sendToSubagent = function () {
        var text = String(composeTextSt[0] || '').trim();
        if (sendBusySt[0] || !selected || !text) return;
        sendBusySt[1](true);
        composeMsgSt[1]({ kind: 'info', text: '正在发送…' });
        sendSubagentControl('send', text).then(function () {
          sendBusySt[1](false);
          composeTextSt[1]('');
          composeMsgSt[1]({ kind: 'ok', text: '已发送给子代理，等待它接收并回复。' });
        }).catch(function (e) {
          sendBusySt[1](false);
          composeMsgSt[1]({ kind: 'err', text: '发送失败：' + String((e && e.message) || e) });
        });
      };
      var headActions = h('div', { className: 'eng-head-actions' },
        h('button', {
          type: 'button',
          className: 'eng-stop-btn' + (stopBusySt[0] ? ' stopping' : ''),
          title: '停止当前子代理的这一回合（不影响主对话和其他子代理）',
          disabled: stopBusySt[0] || !selected,
          onClick: stopCurrent,
        }, stopBusySt[0] ? '停止中…' : '■ 停止'),
        embedded ? null : h('button', {
          className: 'eng-collapse',
          title: '折叠子代理面板',
          onClick: function () { closedSt[1](true); }
        }, '折叠'));
      var consoleEl = h('div', {
        className: 'eng-console' + (stackTree ? ' stacked' : '') +
                   (isCollapsed ? ' collapsed' : '') +
                   (embedded ? ' embedded' : '') +
                   (!embedded && yieldToHost ? ' yielded' : '')
      },
        h('div', { className: 'eng-tree' },
          h('div', { className: 'eng-tree-cap' },
            h('span', { className: 'eng-tree-cap-t' }, '子代理'),
            h('span', { className: 'eng-tree-cap-n' }, treeCountText),
            embedded ? null : h('button', {
              className: 'eng-collapse',
              title: '折叠子代理面板，让对话区占满全宽',
              onClick: function () { closedSt[1](true); }
            }, '›')),
          // ── 子代理频道列表：上半区，超出时自己滚动 ──────────────────────
          h('div', { className: 'eng-tree-list' }, nodes),
          // ── 【布局 v12 · 2026-11-07】左列下半区 = 零件表（占 50%）──────────
          // 用户要求（逐条落实）：
          //   ① 「把那个零件表扩大，扩大到 50% 的大小」→ 目录/零件表严格五五分；
          //   ② 「子代理目录和模型表(零件表)各占左边的 50%，自适应即可」
          //      → 两块都 flex:1 1 50% + min-height:0，各自内部滚动；
          //   ③ 「压缩历史移到右边那个绿色的框」→ 已搬到右列详情区（.eng-dtabs）。
          // ⚠️ 这里【只】放零件表；压缩历史在右列，绝不能再挂回来，
          //    否则同一个组件会出现两份（左窄+右宽），用户看到的还是"乱"。
          h('div', { className: 'eng-lower' },
            h(EngPartsBoard, { compact: true }))),
        h('div', { className: 'eng-detail' },
          h('div', { className: 'eng-head' },
            h('div', { className: 'eng-head-main' },
              h('span', { className: 'eng-name' }, title),
              h('span', { className: 'eng-tag' + (running ? ' run' : (done ? ' done' : '')) },
                running ? '运行中' : (done ? '已完成' : '未运行')),
              h('span', { className: 'eng-tag quiet' },
                current && current.mode === 'one-shot' ? '一次性' : '可持续')),
            h('div', { className: 'eng-head-sub' },
              String(logSt[0].length) + ' 条输出 · '
              + (running ? '正在实时接收' : (done ? '已结束' : '等待启动'))),
            headActions),
          // 【2026-12-22】压缩历史已随受约束压缩器一并删除；右列只保留实时流程正文。
          h('div', { className: 'eng-log', ref: boxRef }, body),
          // ══ 【2026-12-18】直接给当前子代理发消息的输入口（两页都显示，随选中项切换）══
          h('div', { className: 'eng-compose' },
            h('textarea', {
              className: 'eng-compose-in',
              rows: 1,
              placeholder: '输入要发给「' + title + '」的话，Ctrl+Enter 发送…',
              value: composeTextSt[0],
              disabled: sendBusySt[0] || !selected,
              onChange: function (ev) {
                composeTextSt[1](ev && ev.target ? ev.target.value : '');
                if (composeMsgSt[0] && composeMsgSt[0].kind !== 'info') composeMsgSt[1](null);
              },
              onKeyDown: function (ev) {
                if (!ev) return;
                if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
                  try { ev.preventDefault(); } catch (e0) {}
                  sendToSubagent();
                }
              },
            }),
            h('button', {
              type: 'button',
              className: 'eng-compose-send',
              title: '把输入的文字以用户消息发给当前子代理（steer：下一轮/下一步即收到）',
              disabled: sendBusySt[0] || !selected || !String(composeTextSt[0] || '').trim(),
              onClick: sendToSubagent,
            }, sendBusySt[0] ? '发送中…' : '发送'),
            composeMsgSt[0] ? h('div', { className: 'eng-compose-msg ' + composeMsgSt[0].kind }, composeMsgSt[0].text) : null)));
      // 用 Fragment 同时输出：收起态的小标签 + 面板本体
      // 嵌入模式不输出小标签（官方右列自己管开合）
      return embedded ? consoleEl : h(React.Fragment, null, consoleEl, fab);
    }


    // ══ 【Bug1】主对话内的交互提问节点 ═══════════════════════════════════════
    // 旧版 AskCard 只挂在 SubagentConsole（右侧子代理面板）里 —— 用户必须跑到
    // 子代理面板才能点选项，而答案又靠 followup 当"新消息"发回，属于伪交互。
    // 这里把同一个 AskCard 通过 conversation.chat.node 插槽挂进【主对话】，
    // 用户在主对话直接点选项即可；答案走 /answer 的权威确认通道投递。
    //
    // ChatNode 结构容错：不同 DSH 版本节点字段略有差异，这里做多路探测，
    // 拿不到就返回 null（不渲染），绝不抛错影响主对话。
    function MainAskNode(props) {
      var node = props && props.node;
      if (!node) return null;
      // 1) 取工具名
      var toolName = '';
      var call = node.call || node.toolCall || node.tool || null;
      if (call) toolName = String(call.name || call.tool || '');
      if (!toolName && node.toolName) toolName = String(node.toolName);
      if (!toolName && node.kind) toolName = String(node.kind);
      if (toolName.indexOf('ask_user') < 0) return null;
      // 2) 取参数（不同版本：arguments / args / input / params）
      var raw = null;
      if (call) raw = call.arguments !== undefined ? call.arguments : call.args;
      if (raw === undefined || raw === null) {
        raw = node.arguments !== undefined ? node.arguments : (node.args !== undefined ? node.args : node.input);
      }
      if (raw === undefined || raw === null) return null;
      var argsText = typeof raw === 'string' ? raw : (function () {
        try { return JSON.stringify(raw); } catch (e) { return ''; }
      })();
      var questions = parseQuestions(argsText);
      if (!questions) return null;
      // 3) 主对话自身的 sessionId 就是 parent（子代理提问已被平台禁止，
      //    真到这一步说明是主对话在提问 → 直接把答案留在主对话即可）
      var sid = node.sessionId || props.sessionId || '';
      return h(AskCard, {
        questions: questions,
        // 主对话自身是运行时根代理 → 只有它能通过 ask() 的所有权校验。
        sessionId: sid,
        parentSessionId: sid,
        childSessionId: sid,
        mainInline: true
      });
    }

    /* ══════════════════════════════════════════════════════════════════
     * 【零件进度表】EngPartsBoard
     * ══════════════════════════════════════════════════════════════════
     * 用户要求（2026-11-07，图二）：
     *   「红线上面是子代理，下面是要造的零件的表……总计子代理分析完成之后，
     *     把所有的零件都给放在那个展示表中……交给总理子代理去看零件完成度，
     *     正在建就同步成『正在建 xx 零件』，同理『未开始、完成』都一样，
     *     还有需要『重建』；假设状态是正在建模，那么假设 DSH 断了，比如直接
     *     关了 DSH 这种情况，那就显示『失败』」。
     *
     * 数据源：GET /parts-board（转发 mode2_flow.py parts-board）。
     *   ⚠️ 状态判定【一律在 Python 侧】——UI 只负责画。历史上 UI 自己猜状态
     *      与门禁打架，带来过"看板说活着、门禁说已死"的扯皮。
     */
    // 状态 → 徽标样式。教程 4.3 要求补齐 queued/validating/blocked/
    // disconnected/stale 这几档，因为监控器的零件状态机比旧的
    // 「未开始/正在建/完成」多出"等待 SW / 待验收 / 验收受阻 / 宿主失联 /
    // 文件已变更"。少了映射就会退化成灰色 idle，把"验收受阻"画成"未开始"。
    var ENG_PART_STATE_CLS = {
      done: 'ok',
      building: 'run',
      validating: 'run',
      queued: 'wait',
      rebuilding: 'warn',
      blocked: 'warn',
      stale: 'warn',
      failed: 'bad',
      disconnected: 'bad',
      not_started: 'idle',
    };
    function EngPartsBoard(props) {
      // 紧凑模式：渲染在左列窄区（用户把零件表从右侧详情区搬到了左列下方），
      //   房间列会被省略、状态徽标收窄，保证长中文零件名不被挤没。
      var compact = !!(props && props.compact);
      var boardCls = 'eng-parts-board' + (compact ? ' compact' : '');
      var useState = React.useState;
      var useEffect = React.useEffect;
      var st = useState({ data: null, err: null, busy: false });
      var S = st[0];
      var refresh = function () {
        st[1](function (p) {
          var n = {}; for (var k in p) if (Object.prototype.hasOwnProperty.call(p, k)) n[k] = p[k];
          n.busy = true; return n;
        });
        fetch('/dsh-engineering-ui/parts-board')
          .then(function (r) { return r.json(); })
          .then(function (j) {
            st[1](function (p) {
              var n = {}; for (var k in p) if (Object.prototype.hasOwnProperty.call(p, k)) n[k] = p[k];
              n.busy = false;
              if (j && j.ok !== false) { n.data = j; n.err = null; }
              else { n.err = String((j && j.error) || '读取失败'); }
              return n;
            });
          })
          .catch(function (e) {
            st[1](function (p) {
              var n = {}; for (var k in p) if (Object.prototype.hasOwnProperty.call(p, k)) n[k] = p[k];
              n.busy = false; n.err = String((e && e.message) || e); return n;
            });
          });
      };
      // 挂载即拉一次；面板开着时每 6s 刷一次（看板要跟得上建模节奏）
      useEffect(function () {
        refresh();
        var iv = setInterval(refresh, 6000);
        return function () { clearInterval(iv); };
      }, []);
      var data = S.data || {};
      var parts = Array.isArray(data.parts) ? data.parts : [];
      var sum = data.summary || {};
      var counts = sum.counts || {};
      // 徽标文案：优先用服务端给的 label（监控器是唯一的判定方，
      //   它的中文标签就是权威），本地表只在缺 label 时兜底。
      var label = function (k, serverLabel) {
        if (serverLabel) return String(serverLabel);
        return ({ done: '完成', building: '正在建', validating: '待验收',
                  queued: '等待 SW', rebuilding: '需要重建', blocked: '验收受阻',
                  stale: '文件已变更', failed: '失败', disconnected: '宿主失联',
                  not_started: '未开始' })[k] || k;
      };
      var head = h('div', { className: 'eng-pb-cap' },
        h('span', { className: 'eng-pb-cap-t' }, '零件'),
        h('span', { className: 'eng-pb-cap-n' },
          (parts.length ? (String(counts.done || 0) + '/' + parts.length) : '—')),
        h('button', {
          className: 'eng-pb-refresh', type: 'button', title: '刷新零件进度',
          onClick: function (ev) { ev.stopPropagation(); refresh(); },
        }, S.busy ? '…' : '↻'));
      if (S.err) {
        return h('div', { className: boardCls }, head,
          h('div', { className: 'eng-pb-empty' }, '读取失败：' + S.err));
      }
      if (!parts.length) {
        return h('div', { className: boardCls }, head,
          h('div', { className: 'eng-pb-empty' },
            data.generated_at ? '暂无零件（总计子代理还没登记编制）' : '读取中…'));
      }
      var rows = parts.map(function (p, i) {
        var cls = ENG_PART_STATE_CLS[p.state] || 'idle';
        // 验收明细（材料/物理/领域/仿真/登记）逐条进 tooltip：
        //   「差在哪一条证据」是使用者最常问的问题，不该藏在日志里。
        var checks = p.checks && typeof p.checks === 'object' ? p.checks : null;
        var checkLines = '';
        if (checks) {
          var ks = Object.keys(checks);
          if (ks.length) {
            checkLines = '\n验收：' + ks.map(function (k) {
              var v = checks[k] || {};
              return k + '=' + String(v.status || '?');
            }).join(' / ');
          }
        }
        return h('div', {
          className: 'eng-pb-row', key: 'pb' + i,
          title: (p.room ? ('房间：' + p.room + '\n') : '') + (p.detail || '')
            + (p.generation ? ('\n第 ' + p.generation + ' 代') : '')
            + (p.file ? ('\n文件：' + p.file) : '')
            + checkLines
            + (p.next_action ? ('\n下一步：' + p.next_action) : ''),
        },
          h('span', { className: 'eng-pb-name' }, String(p.name || '')),
          h('span', { className: 'eng-pb-badge ' + cls }, label(p.state, p.label)),
          compact ? null : h('span', { className: 'eng-pb-room' }, String(p.room || '')));
      });
      var foot = h('div', { className: 'eng-pb-ft' },
        ['done', 'building', 'validating', 'queued', 'rebuilding', 'blocked',
         'stale', 'failed', 'disconnected', 'not_started'].map(function (k) {
          if (!counts[k]) return null;
          return h('span', { className: 'eng-pb-stat ' + (ENG_PART_STATE_CLS[k] || 'idle'), key: 's' + k },
            label(k) + ' ' + counts[k]);
        }),
        // 来源与新鲜度：监控器不可达时必须让使用者看到"这是不可用"而不是
        // "零件列表是空的"（教程 4.3「后台断开时展示不可用或缓存时间」）。
        data.source === 'sw_monitor'
          ? h('span', { className: 'eng-pb-stat idle', key: 'src' }, '监控器')
          : null,
        data.pulse_alive === false
          ? h('span', { className: 'eng-pb-alert' },
              data.quarantined ? '监控器隔离中' : '宿主失联') : null,
        data.degraded
          ? h('span', { className: 'eng-pb-alert' }, '监控器不可用') : null);
      return h('div', { className: boardCls }, head,
        h('div', { className: 'eng-pb-list' }, rows), foot);
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 【分析运行日志】EngRunLog — 「开发者使用」页的正文
     * ══════════════════════════════════════════════════════════════════════
     * 它做什么：把这个根会话（含子代理）的宿主事件 + 专家卡插件的任务状态
     *   整理成一份摘要，回答「做到第几步 / 谁在等谁 / 哪儿花时间 / 为什么停住」，
     *   并能把完整结构化 JSON 下载下来交给 AI 排查。
     *
     * 为什么浏览器半单独成一个同源模块（lib/run-log/view.mjs）：
     *   · 渲染逻辑与独立预览版（outputs/DSH-分析运行日志）是同一份代码，
     *     宿主只负责给数据，展示口径只有一处，不会出现"预览能看到、装进 DSH 看不到"；
     *   · 这份客户端 bundle 已有 440KB，面板的 DOM 逻辑没必要再挤进来。
     *   宿主按固定同源地址 /dsh-engineering-ui/run-log/view.mjs 发布它，
     *   CSS 由同一个目录的 view.css 按地址加载一次。
     *
     * 只读：不写会话、不调工具、不向被观测会话注入任何提示词 ——
     *   观测本身不能变成被观测会话的额外排队与上下文开销。
     * ══════════════════════════════════════════════════════════════════════ */
    var RUN_LOG_MODULE = '/dsh-engineering-ui/run-log/view.mjs';
    var RUN_LOG_STYLE = '/dsh-engineering-ui/run-log/view.css';
    var RUN_LOG_STYLE_ID = 'dsh-engineering-runlog-style';

    /** 载入面板样式表（全局只挂一次；多处挂载不会重复插入）。 */
    function ensureRunLogStyle() {
      try {
        if (typeof document === 'undefined') return;
        if (document.getElementById(RUN_LOG_STYLE_ID)) return;
        var el = document.createElement('link');
        el.id = RUN_LOG_STYLE_ID;
        el.rel = 'stylesheet';
        el.href = RUN_LOG_STYLE;
        (document.head || document.documentElement).appendChild(el);
      } catch (e) { /* 样式挂了不该影响数据 */ }
    }

    /**
     * 拉一次摘要。
     * 单独成函数是为了让 view.mjs 的 load 契约（signal / limit / download）
     * 只在这一处落地，面板里不再拼 URL。
     */
    function loadRunLog(params) {
      var opts = params || {};
      var query = new URLSearchParams();
      query.set('rootSessionId', String(opts.rootSessionId || ''));
      if (opts.workflow) {
        query.set('view', 'workflow');
        if (opts.recall) {
          query.set('recall', '1');
          query.set('taskId', opts.taskId);
          query.set('revision', String(opts.revision));
        }
      }
      else if (opts.download === true) query.set('download', '1');
      else query.set('limit', String(opts.limit || 300));
      return fetch('/dsh-engineering-ui/run-log?' + query.toString(), {
        method: 'GET',
        signal: opts.signal,
        credentials: 'same-origin',
        cache: 'no-store',
      }).then(function (response) {
        if (response.ok) return response.json();
        // ══ 【BUG-N10 修复 · 2026-11-29】失败原因必须原样回显 ══════════════
        // 现场：面板只显示「加载失败」，用户无从判断是"会话日志读不到""ID 不匹配"
        //   "不是根会话"还是"版本不符"——这四种的处置方式完全不同，笼统提示
        //   等于把排查成本全推给用户（BUG-N10 建议④点名的就是这条）。
        // 服务端本来就把具体原因写在响应体的 error 里（见 run-log-route.mjs 的
        //   fail(404,{error:'会话日志不可读'}) 等三处），只是浏览器半把它丢了：
        //   旧写法只看 response.ok，从不读 body。
        // 口径：**先读 body 取 error，取不到才退回 HTTP 码**；读 body 本身失败
        //   （非 JSON / 空体 / 已被 abort）绝不能盖掉原始错误，否则又变成
        //   "网络错"顶替"业务错"。
        return response.text().then(function (text) {
          var detail = '';
          try {
            var body = JSON.parse(text);
            if (body && typeof body.error === 'string') detail = body.error;
            else if (body && typeof body.code === 'string') detail = body.code;
          } catch (e) { /* 非 JSON：保留原文，下面截断展示 */ }
          if (!detail && text) detail = String(text).slice(0, 120);
          throw new Error('运行日志读取失败（HTTP ' + response.status + '）'
            + (detail ? '：' + detail : ''));
        }, function () {
          throw new Error('运行日志读取失败（HTTP ' + response.status + '）');
        });
      });
    }

    function EngRunLog(props) {
      var rootSessionId = (props && props.rootSessionId) ? String(props.rootSessionId) : '';
      // ⚠️ 红线：hooks 必须写在所有早退分支【之前】。
      //   下面「没有会话 ID」的分支直接 return 一段提示，若 hooks 写在它后面，
      //   会话 ID 由空变有时会触发 hooks 数量变化 → React 直接报错。
      var hostRef = useRef(null);
      // 初值就是 'mounting'：有会话 ID 时首屏直接显示"正在载入"，
      //   不会先白一帧再变文字（effect 要等到 commit 之后才跑）。
      var stageState = useState('mounting');   // 'mounting' | 'ready' | 'failed'
      var stage = stageState[0];
      var setStage = stageState[1];
      var errorState = useState('');
      var error = errorState[0];
      var setError = errorState[1];
      // 依赖数组里放 rootSessionId：切会话必须重建面板（旧请求 abort、定时器清掉）。
      // ⚠️ props 的变化只走这一条路径，不要在其他地方再读 props 做判断。
      useEffect(function () {
        var target = hostRef.current;
        if (!rootSessionId || !target) return;
        ensureRunLogStyle();
        var disposed = false;
        var unmount = null;
        setStage('mounting');
        setError('');
        // 加时间戳防宿主/浏览器缓存旧模块（面板是开发期热改的）。
        var url = RUN_LOG_MODULE + '?t=' + Date.now();
        import(url).then(function (mod) {
          // 卸载/切会话后模块才回来 → 直接丢弃，别在已经清空的节点上挂载。
          if (disposed || !target) return;
          if (!mod || typeof mod.mountLogPanel !== 'function') {
            throw new Error('面板模块缺少 mountLogPanel');
          }
          unmount = mod.mountLogPanel(target, {
            intervalMs: 2500,
            load: function (params) {
              return loadRunLog({
                rootSessionId: rootSessionId,
                signal: params && params.signal,
                limit: params && params.limit,
                download: params && params.download === true,
              });
            },
          });
          setStage('ready');
        }).catch(function (err) {
          if (disposed) return;
          // 模块加载失败 ≠ 没有日志：必须如实说"面板加载失败"，
          //   否则用户会以为这个任务什么都没发生（历史教训）。
          setStage('failed');
          setError('运行日志面板加载失败：' + ((err && err.message) || '模块不可用'));
        });
        return function () {
          disposed = true;
          // view.mjs 的卸载函数自己会 abort 轮询请求、清掉定时器、摘掉 visibilitychange；
          //   这里再兜一层，确保组件卸载后没有任何请求或计时器存活。
          try { if (typeof unmount === 'function') unmount(); } catch (e) {}
          try { if (target) target.replaceChildren(); } catch (e) {}
        };
      }, [rootSessionId]);

      if (!rootSessionId) {
        return h('p', { className: 'eng-cp-empty', role: 'status' }, '正在识别当前会话…');
      }
      return h('div', { className: 'eng-runlog' },
        error
          ? h('p', { className: 'eng-cp-empty', role: 'alert' }, error)
          : (stage === 'mounting'
              ? h('p', { className: 'eng-cp-empty', role: 'status' }, '正在载入运行日志…')
              : null),
        h('div', { className: 'eng-runlog-host', ref: hostRef }));
    }


    /* ══════════════════════════════════════════════════════════════════
     * 【外部监控插件运行日志】EngMonitorLog — 开发者使用页的第二块
     * ══════════════════════════════════════════════════════════════════
     * 数据源：GET /dsh-engineering-ui/monitor-log
     *   → MonitorBridge.readDiagnostics() → 监控器 POST /v1/diagnostics
     *   也就是 monitor_diagnostics 表里那些【监控器自己判定过的失败】：
     *   接管被拒（UNMANAGED_SW_RUNNING / COM_WORKER_STILL_RUNNING …）、
     *   COM 作业失败（含阶段/步号/HRESULT）、验收阻断、清理失败。
     *
     * 为什么不像运行日志那块那样挂外部模块：
     *   这块面板要展示的是"状态 + 事件表"，逻辑比时间线简单得多，而且
     *   必须能在 status.level === 'unavailable' 时把 code 与 detail
     *   原样显示出来（历史上最容易犯的错：把"监控器没开"渲染成"没有日志"）。
     *   所以直接在本文件里画，归一化仍走 run-log/monitor-model.mjs 的纯函数，
     *   宿主与面板的判定口径只有一份。
     * ══════════════════════════════════════════════════════════════════ */
    var MONITOR_LOG_ROUTE = '/dsh-engineering-ui/monitor-log';

    /** 拉一次监控器诊断。降级时后端同样返回 200 + ok:false，故此处不抛。 */
    function loadMonitorLog(params) {
      var opts = params || {};
      var query = new URLSearchParams();
      query.set('limit', String(opts.limit || 100));
      if (opts.sinceSeq) query.set('since_seq', String(opts.sinceSeq));
      if (opts.rootSessionId) query.set('rootSessionId', opts.rootSessionId);
      if (opts.download === true) query.set('download', '1');
      return fetch(MONITOR_LOG_ROUTE + '?' + query.toString(), {
        method: 'GET',
        signal: opts.signal,
        credentials: 'same-origin',
        cache: 'no-store',
      }).then(function (response) {
        if (!response.ok) throw new Error('监控器日志读取失败（HTTP ' + response.status + '）');
        return response.json();
      });
    }

    var monitorPartLabel = {
      not_started: '未开始', queued: '排队', building: '建模中', validating: '待核验',
      done: '通过', failed: '失败', blocked: '受阻', stale: '待复核', disconnected: '连接中断',
    };
    var monitorCheckLabel = { PASS: '通过', BLOCK: '未通过', UNSUPPORTED: '不支持', NOT_REQUIRED: '不要求', NOT_APPLICABLE: '不适用' };
    var monitorEventTitles = {
      MONITOR_STARTED_COM: 'COM 监控服务已启动', MONITOR_STARTED_COORDINATOR: '协调服务已启动',
      COM_WORKER_START_FAILED: 'COM 工作进程未能启动', COM_WORKER_BUSY: 'COM 工作进程正忙',
      HOST_ATTACHED: 'DSH 已接管监控器', HOST_RECOVERED: '宿主连接已恢复',
      HOST_HEARTBEAT_RESUMED: '宿主心跳已恢复', HOST_HEARTBEAT_EXPIRED: '宿主心跳超时',
      HOST_ATTACH_QUARANTINED: '接管进入隔离', REVIEW_BLOCKED: '验收被拦截',
      COM_CALL_FAILED: 'SolidWorks COM 调用失败', COM_TIMEOUT: 'COM 命令执行超时',
      SAVE_NOT_CONFIRMED: '未取得保存确认', COM_BUILD_FAILED: 'COM 建模失败',
    };

    function monitorTime(value) {
      var date = new Date(value);
      return value && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '—';
    }

    function EngMonitorLog(props) {
      var interval = props.intervalMs || 5000;
      var sid = props.rootSessionId;
      var data = useState(null);
      var loading = useState(false);
      var refresh = useState(0);
      var filter = useState('all');
      var search = useState('');
      var cursor = useState(0);
      var exporting = useState(false);
      var exportError = useState('');
      useEffect(function () {
        var alive = true, timer;
        var control = new AbortController();
        function pull() {
          if (document.hidden) { timer = setTimeout(pull, interval); return; }
          loading[1](true);
          loadMonitorLog({ rootSessionId: sid, sinceSeq: cursor[0], limit: 100, signal: control.signal })
            .then(function (value) { if (alive) data[1](value); })
            .catch(function (error) {
              if (alive) data[1]({ ok: false, error: error.message });
            }).finally(function () {
              if (!alive) return;
              loading[1](false);
              timer = setTimeout(pull, interval);
            });
        }
        pull();
        return function () { alive = false; clearTimeout(timer); control.abort(); };
      }, [sid, cursor[0], refresh[0], interval]);

      var D = data[0];
      var board = D && D.board;
      var code = D && D.code;
      var taskLabel = D && D.task ? (D.scope === 'task' ? D.task : D.task + ' · 仅全局日志') : '无本会话任务绑定';
      function commandButton(text, onClick, disabled) {
        return h('button', { type: 'button', className: 'eng-sv-back', onClick: onClick, disabled: disabled }, text);
      }
      function download() {
        exporting[1](true);
        exportError[1]('');
        loadMonitorLog({ rootSessionId: sid, download: true }).then(function (json) {
          if (!json.ok) throw new Error(json.error || json.code || '日志不可用');
          var blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json;charset=utf-8' });
          var url = URL.createObjectURL(blob), a = document.createElement('a');
          a.href = url;
          a.download = 'DSH-SW-COM-' + (json.scope === 'task' ? json.task : 'global') + '-' + Date.now() + '.json';
          document.body.appendChild(a);
          a.click();
          setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 0);
        }).catch(function (error) { exportError[1](error.message); }).finally(function () { exporting[1](false); });
      }

      var hint = !D ? '正在读取服务和本会话的任务状态。'
        : !D.ok ? D.hint || D.error || '诊断日志暂不可读。'
        : D.taskCode === 'TASK_UNKNOWN' ? '监控器尚未登记本任务。请核对方案交接与房间编制。'
        : D.taskCode === 'HOST_EPOCH' ? '监控器进程已更换，请检查 DSH 接管状态。'
        : !D.attached ? '监控器服务可达，DSH 尚未接管。确认没有旧 SolidWorks 命令在运行后，到工程模式设置检查接管。'
        : !D.task ? '当前会话没有可关联的工程任务。这里显示监控器的全局事件。'
        : board && board.isolated ? '监控器处于隔离状态。先检查失败或告警记录及 SolidWorks 是否仍占用。'
        : board && !board.pulse ? '未收到有效宿主心跳。请检查 DSH 与监控器连接。'
        : !board ? '逐件看板暂不可读。请核对任务登记和监控器连接。'
          + (D.boardCode ? '（' + D.boardCode + '）' : '') : '';
      var reach = !D ? '读取中' : D.ok ? '可达' : code === 'MONITOR_NOT_ENABLED' ? '未配置' : code === 'MONITOR_UNAVAILABLE' ? '不可达' : '诊断不可读';
      var owner = !board ? '暂无数据' : !board.owner ? '空闲' : board.owner.other ? '其他任务占用' : board.owner.room || '当前任务占用';
      var events = D && Array.isArray(D.events) ? D.events : [];
      var word = search[0].trim().toLowerCase();
      var rows = events.slice().reverse().filter(function (e) {
        return (filter[0] === 'all' || e.severity === filter[0]) &&
          (!word || [e.code, e.room, e.part, e.stage, e.op, monitorEventTitles[e.code]].join(' ').toLowerCase().includes(word));
      });
      var diagnostics = D && D.cursor;
      function metric(label, value, note) {
        return h('div', { className: 'eng-mlog-metric', key: label }, h('span', null, label),
          h('strong', null, value), note ? h('small', null, note) : null);
      }
      function timestamp(value) { return h('time', { dateTime: value || undefined }, monitorTime(value)); }
      function listPart(part, i) {
        return h('li', { key: i }, h('strong', null, part.name || '未命名'),
          h('span', null, (part.room ? part.room + ' · ' : '') + monitorPartLabel[part.state]),
          Object.keys(part.checks).length ? h('small', null, Object.keys(part.checks).map(function (key) {
            return key + '：' + monitorCheckLabel[part.checks[key]];
          }).join(' · ')) : null);
      }

      return h('div', { className: 'eng-mlog eng-mlog-dashboard' },
        h('div', { className: 'eng-mlog-head' },
          h('h2', { className: 'eng-mlog-title' }, '连接与执行状态'),
          h('div', { className: 'eng-mlog-spacer' }),
          commandButton(loading[0] ? '正在刷新…' : '刷新', function () { refresh[1](refresh[0] + 1); }, loading[0]),
          commandButton(exporting[0] ? '正在导出…' : '下载日志 JSON', download, exporting[0] || !D || !D.ok)),
        h('div', { className: 'eng-mlog-metrics' },
          metric('监控服务', reach, D && D.observed_at ? '读于 ' + monitorTime(D.observed_at) : ''),
          metric('DSH 接管', !D || !D.ok ? '待确认' : D.attached ? '已接管' : '未接管',
            board ? (board.isolated ? '已隔离' : board.pulse ? '心跳正常' : '心跳不可用') : ''),
          metric('SolidWorks 使用权', owner, board && board.owner && board.owner.command),
          metric('逐件验收', board ? (board.counts.done || 0) + ' / ' + board.total + ' 件通过' : '暂无数据',
            board ? '排队 ' + (board.counts.queued || 0) + ' · 建模 ' + (board.counts.building || 0) + ' · 待验 ' + (board.counts.validating || 0)
              + ' · 待处理 ' + ((board.counts.blocked || 0) + (board.counts.failed || 0) + (board.counts.stale || 0)) : '接管并登记任务后显示')),
        h('p', { className: 'eng-mlog-detail' }, taskLabel),
        hint ? h('p', { className: 'eng-mlog-warn', role: 'status' }, hint) : null,
        exportError[0] ? h('p', { className: 'eng-mlog-warn', role: 'alert' }, '导出失败：' + exportError[0]) : null,
        board ? h('section', { className: 'eng-mlog-block' }, h('h3', null, '当前任务队列与零件'),
          h('p', null, board.queue.length ? board.queue.map(function (item) { return '#' + (item.position || '—') + ' ' + item.room; }).join(' · ') : '本任务暂无排队房间'),
          h('ul', { className: 'eng-mlog-parts' }, board.parts.map(listPart)),
          board.total > board.parts.length ? h('p', null, '已展示前 ' + board.parts.length + ' 个零件。') : null) : null,
        h('section', { className: 'eng-mlog-block' },
          h('div', { className: 'eng-mlog-head' }, h('h3', null, 'SW / COM 诊断记录'),
            D && D.scope ? h('span', { className: 'eng-mlog-meta' }, D.scope === 'task' ? '当前任务及全局事件' : '全局事件') : null,
            h('div', { className: 'eng-mlog-spacer' }),
            h('input', { type: 'search', value: search[0], 'aria-label': '筛选诊断记录', placeholder: '搜索故障码、房间或零件',
              onChange: function (event) { search[1](event.target.value); } }),
            h('select', { value: filter[0], 'aria-label': '严重程度', onChange: function (event) { filter[1](event.target.value); } },
              [['all', '全部级别'], ['error', '失败'], ['warn', '告警'], ['info', '信息']].map(function (entry) {
                return h('option', { key: entry[0], value: entry[0] }, entry[1]);
              }))),
          h('p', { className: 'eng-mlog-detail' }, D && D.ok ? '本页 ' + rows.length + ' / ' + events.length + ' 条'
            + (D.counts ? ' · 失败 ' + D.counts.error + ' · 告警 ' + D.counts.warn : '') : '等待可用的诊断数据'),
          D && D.status && D.status.incomplete ? h('p', { className: 'eng-mlog-warn' }, '监控器诊断有写入失败，记录可能不全。') : null,
          rows.length ? h('ul', { className: 'eng-mlog-events' }, rows.map(function (e) {
            var fields = [e.room && '房间 ' + e.room, e.part && '零件 ' + e.part, e.stage && 'COM 阶段 ' + e.stage,
              e.step && '步骤 ' + e.step, e.hresult && 'HRESULT ' + e.hresult, e.command && '命令 ' + e.command].filter(Boolean);
            var checks = Object.keys(e.checks || {}).map(function (key) { return key + '：' + monitorCheckLabel[e.checks[key]]; });
            return h('li', { key: e.seq },
              h('div', { className: 'eng-mlog-event-time' }, timestamp(e.at), h('small', null,
                e.severity === 'error' ? '失败' : e.severity === 'warn' ? '告警' : '信息')),
              h('div', null, h('strong', null, monitorEventTitles[e.code] || e.code),
                h('p', null, h('code', null, e.code), ' · ', e.op),
                fields.length ? h('p', null, fields.join(' · ')) : null, checks.length ? h('p', null, checks.join(' · ')) : null));
          })) : h('p', { className: 'eng-mlog-empty' }, !D ? '正在读取…' : !D.ok ? '诊断不可用' : events.length ? '本页没有符合筛选条件的记录。' : '当前作用域暂无诊断记录。'),
          h('div', { className: 'eng-mlog-head' },
            cursor[0] ? commandButton('回第一页', function () { cursor[1](0); }, loading[0]) : null,
            diagnostics && diagnostics.has_more && diagnostics.next_since_seq > cursor[0]
              ? commandButton('下一页记录', function () { cursor[1](diagnostics.next_since_seq); }, loading[0]) : null)));
    }

    /* ══════════════════════════════════════════════════════════════════
     * 【会话视图】EngSessionViewPage — 官方 conversation.view 页签的正文
     * ══════════════════════════════════════════════════════════════════
     * 为什么用官方 conversation.view，而不是自己在对话区上方塞一排假页签：
     *   官方把「聊天 / 轨迹」那排页签声明为 conversation.view（list, session
     *   作用域；Chat 是 order=0 的 chat，Trajectory 是 order=10 的 trajectory）。
     *   通过 ctx.slots.inject('conversation.view', …) 注册同款条目，本页就会
     *   作为一个【真正的会话视图页签】出现在那排里，并且官方负责：
     *     · 页签条显隐（≥2 个视图才显示）、宽度自适应、折叠进"更多会话视图"；
     *     · 每个会话的选中状态与偏好持久化；
     *     · 渲染容器（填满对话区）。
     *   自己造页签则要复刻以上全部行为，且换 DSH 版本就会错位。
     */
    var workflowLabels = { active: '进行中', waiting: '等待确认', complete: '已完成', revisit: '待复核',
      pending: '未开始', partial: '部分完成', blocked: '待处理', skipped: '不要求', unknown: '暂无结论' };

    function EngWorkflowProgress(props) {
      var sid = props.sessionId;
      var snapshot = useState(null);
      var selection = useState(null);
      var analysisOpen = useState(true);
      var recalled = useState(null);
      var state = snapshot[0] && snapshot[0].sid === sid ? snapshot[0] : null;
      useEffect(function () {
        if (!sid) return;
        var alive = true;
        var controller = new AbortController();
        var timer;
        function poll() {
          if (document.hidden) { timer = setTimeout(poll, 2500); return; }
          loadRunLog({ rootSessionId: sid, workflow: true, signal: controller.signal })
            .then(function (data) {
              if (!data.ok) throw new Error(data.error || '读取失败');
              if (alive) snapshot[1]({ sid: sid, data: data });
            }).catch(function (err) {
              if (alive) snapshot[1](function (prev) {
                return { sid: sid, data: prev && prev.sid === sid ? prev.data : null, error: err.message };
              });
            }).finally(function () { if (alive) timer = setTimeout(poll, 5000); });
        }
        poll();
        return function () { alive = false; clearTimeout(timer); controller.abort(); };
      }, [sid]);

      var data = state && state.data;
      var current = data && data.current;
      var selected = selection[0];
      var stages = data && data.stages || [];
      var expert = data && data.expert;
      var execution = data && data.execution;
      var showSteps = execution && (execution.hasWorkflow || expert);
      var active = execution && execution.stages.filter(function (stage) {
        return ['active', 'waiting', 'blocked', 'revisit'].includes(stage.status);
      });
      var EXPERT_PHASE_LABEL = {
        startup_review: '等待开工审核', solving: '正在求解工程问题', closing: '正在保存分析记录',
        independent_review: '系统工程师正在独立复核',
        ready_for_review: '待发起人工审核', final_review: '等待人工审核', approved: '人工审核已通过',
        returned: '分析结果已退回', blocked: '等待补充工程条件', dispatch_failed: '工程分析派题失败',
        paused: (current ? current.id + ' · ' : '') + '已暂停，等待手动继续'
      };
      var status = state && state.error ? '流程更新失败 · ' + state.error
        : execution && execution.finished ? '工程任务已归档'
        : expert && current && data.phase==='solving' ? current.id+' · '+current.title+(current.limit?' · 往返 '+current.round+'/'+current.limit:'')
        : expert ? (EXPERT_PHASE_LABEL[data.phase] ||
            (current ? '正在处理 · ' + current.id + ' ' + current.title : '工程设计分析'))
        : current ? (current.waiting ? '等待补充 · ' : '正在分析 · ') + current.id + ' ' + current.title
        : active && active.length ? active.map(function (stage) { return stage.title + ' · ' + workflowLabels[stage.status]; }).join(' / ')
        : data ? (execution && execution.hasWorkflow ? '工程任务已登记' : '可发送 CAD 三视图、完整方案或机械设计需求。')
          : '正在读取工程流程…';

      function executionStage(stage, number) {
        return h('details', { className: 'eng-flow-section', key: data.taskId + '/' + stage.id },
          h('summary', null, h('strong', null, number + ' · ' + stage.title),
            h('small', { className: 'eng-flow-summary' }, workflowLabels[stage.status] + ' · ' + stage.detail)),
          h('div', { className: 'eng-flow-content' },
            h('ol', { className: 'eng-flow-steps', 'aria-label': stage.title }, stage.guide.map(function (step, i) {
              return h('li', { key: step.title },
                h('span', null, number + '.' + (i + 1)), h('strong', null, step.title), h('span', null),
                h('small', { className: 'eng-flow-output' }, '产出：' + step.output),
                h('details', { className: 'eng-flow-procedure' }, h('summary', null, '查看输入、操作与核对要点'),
                  h('p', null, '输入：' + step.input),
                  h('ol', null, step.actions.map(function (action) { return h('li', { key: action }, action); })),
                  h('p', null, '核对与推进：' + step.gate)));
            })),
            stage.rows.length ? h('section', { className: 'eng-flow-records' },
              h('h4', null, '本任务执行记录'), h('ul', null, stage.rows.map(function (row, i) {
                return h('li', { key: i }, h('strong', null, row.name), h('span', null, workflowLabels[row.status]),
                  row.detail ? h('small', null, row.detail) : null);
              }))) : null));
      }

      function cardGroups(stage, drawStep) {
        var key = JSON.stringify([sid,data.taskId,data.revision,stage.recall.map(function(g){return g.count;})]);
        var cache = recalled[0] && recalled[0].key === key ? recalled[0] : null;
        function loadCandidates(event) {
          if (!event.currentTarget.open || (cache && !cache.error)) return;
          recalled[1]({key:key,loading:true});
          loadRunLog({rootSessionId:sid, workflow:true, recall:true, taskId:data.taskId, revision:data.revision})
            .then(function (result) { recalled[1]({key:key,groups:result.groups}); })
            .catch(function () { recalled[1]({key:key,error:true}); });
        }
        var groups = cache && cache.groups || stage.recall;
        var chosen = new Set(stage.picks.map(function (c) { return c.cardId; }));
        var excluded = new Set(stage.excluded.map(function (c) { return c.id; }));
        var pending = new Set(stage.pending.map(function (c) { return c.id; }));
        var label = stage.previous ? '上版已选' : '已选';
        function decisions(title, rows) {
          return !rows.length ? null : h('details',{className:'eng-recall'},
            h('summary',null,title+' · '+rows.length+' 张'),
            h('ul',null,rows.map(function (c) {
              return h('li',{key:c.id},h('strong',null,c.id),h('small',null,c.why||'未记录理由'));
            })));
        }
        return h('div',{key:key},
          h('ol',{className:'eng-flow-steps'},drawStep(stage.steps[0])),
          decisions('已排除',stage.excluded),decisions('待核实',stage.pending),
          stage.layers.map(function (layer,i) {
            var rows=stage.picks.filter(function (c) {
              return i===2 ? !['基础原则','按需设计'].includes(c.layer) : c.layer===layer;
            });
            var group=groups.find(function (g) { return g.layer===layer; });
            var mandatory=rows.filter(function (c) { return c.mandatory; }).length;
            return h('details',{key:layer,className:'eng-layer'},
              h('summary',null,h('strong',null,i===2?layer:stage.steps[i+1].id+' · '+stage.steps[i+1].title),
                h('small',null,label+' '+rows.length+' 张 · 必选 '+mandatory+' 张')),
              rows.length ? h('ol',{className:'eng-flow-steps','aria-label':layer+label},rows.map(function(c){
                return h('li',{key:c.cardId},h('span',null,c.tag),h('strong',null,c.cardId+' · '+c.title),
                  h('span',null,label),h('small',{className:'eng-flow-output'},[c.source,c.why].filter(Boolean).join(' · ')));
              })) : h('p',{className:'eng-layer-note'},'这一层暂无已选卡。'),
              group && group.count ? h('details',{className:'eng-recall',onToggle:loadCandidates},
                h('summary',null,'查看召回候选（'+group.count+' 张）'),
                h('p',{className:'eng-layer-note'},cache && cache.loading ? '正在核对候选清单…'
                  : group.examples.length < group.count ? '仅展示原记录保留的 '+group.examples.length+' 张样例，完整清单未能核对。'
                  : (group.replayed ? '按当前卡包复算，数量及存档样例相符。' : '')+'召回只表示命中，可能与已选卡重叠。'),
                h('ul',{'aria-label':layer+'召回候选'},group.examples.map(function (c) {
                  return h('li',{key:c.id},h('strong',null,c.id+' · '+c.title),
                    h('small',null,chosen.has(c.id)?label:excluded.has(c.id)?'已排除':pending.has(c.id)?'待核实':'候选 · '+(c.reason||'仅召回')));
                }))) : null);
          }),
          h('ol',{className:'eng-flow-steps'},stage.steps.slice(3).map(drawStep)));
      }
      var analysis = h('details', { className: 'eng-flow-section', open: analysisOpen[0],
        onToggle: function (event) { analysisOpen[1](event.currentTarget.open); } },
        h('summary', null, h('strong', null, expert && data.analysisKind !== 'project' ? '2 · 历史分析记录' : '2 · 工程设计分析'),
          stages.length ? h('small', { className: 'eng-flow-summary' },
            '已完成 ' + data.completed + ' / ' + data.total + ' 个工程问题') : null),
        h('div', { className: 'eng-flow-content' },
          data && data.analysisError ? h('p', null, data.analysisError) : null,
          stages.length ? h('ol', { className: 'eng-flow-track' }, stages.map(function (stage) {
            var running = stage.steps.some(function (step) { return step.status === 'active' || step.status === 'waiting'; });
            var done = stage.steps.filter(function (step) { return step.status === 'complete'; }).length;
            var stageStatus = running ? (current && current.waiting ? 'waiting' : 'active')
              : done && done === stage.steps.length ? 'complete' : stage.steps.some(function (step) { return step.status === 'revisit'; }) ? 'revisit'
              : done ? 'partial' : 'pending';
            var expanded = !!(selected && selected.taskId === data.taskId && selected.stage === stage.id);
            return h('li', { key: stage.id },
              h('button', { type: 'button', className: 'eng-flow-stage' + (running ? ' is-active' : ''),
                'aria-expanded': expanded, 'aria-current': running ? 'step' : undefined,
                onClick: function () { selection[1](expanded ? null : { taskId: data.taskId, stage: stage.id }); },
              }, h('strong', null, stage.id + ' · ' + stage.title),
              h('small', null, stage.summary || (!stage.steps.length && stage.emptyText ? '待核定执行计划' : workflowLabels[stageStatus] + ' · ' + done + '/' + stage.steps.length))));
          })) : null,
          selected && data && selected.taskId === data.taskId ? stages.filter(function (stage) { return stage.id === selected.stage; }).map(function (stage) {
            function drawStep(step) {
              return h('li', { key: step.id, 'aria-current': current && current.id === step.id ? 'step' : undefined },
                h('span', null, step.id), h('strong', { style: { overflowWrap: 'anywhere' } }, step.title),
                h('span', null, step.status === 'waiting' ? (data.phase==='returned'?'已退回':'等待处理') : workflowLabels[step.status]),
                step.detail ? h('small', { className: 'eng-flow-output' }, step.detail) : null,
                step.outputs && step.outputs.length ? h('small', { className: 'eng-flow-output' }, '产出：' + step.outputs.join('、')) : null,
                step.procedure ? h('details', { className: 'eng-flow-procedure' }, h('summary', null, '查看操作与核对要点'),
                  h('div', { className: 'eng-md' }, engSafeMarkdown(step.procedure, 'flow-' + step.id))) : null);
            }
            if (stage.id===2 && stage.picks) return cardGroups(stage,drawStep);
            if (!stage.steps.length && stage.emptyText) return h('p', {key:stage.id,className:'eng-flow-summary'}, stage.emptyText);
            return h('ol', { key: stage.id, className:'eng-flow-steps','aria-label':stage.title }, stage.steps.map(drawStep));
          }) : null));

      return h(React.Fragment, null,
        h('section', { className: 'eng-sv-box', 'aria-label': '工程流程' },
          h('h2', null, '工程流程', execution && execution.modeName ? ' · ' + execution.modeName : null),
          h('div', { className: 'eng-flow' }, h('div', { className: 'eng-flow-meta', role: 'status' }, h('strong', null, status)),
            showSteps ? executionStage(execution.stages[0], 1) : null,
            showSteps && !execution.direct ? analysis : null,
            showSteps ? execution.stages.slice(1).map(function (stage, i) { return executionStage(stage, i + (execution.direct ? 2 : 3)); }) : null,
            execution && execution.monitor ? h('p', null, execution.monitor) : null)),
        h('section', { className: 'eng-sv-box', 'aria-label': '交付资料' }, h('h2', null, '交付资料'),
          execution && execution.files.length ? h('ul', { className: 'eng-flow-files' }, execution.files.map(function (name) {
            return h('li', { key: name }, name);
          })) : h('p', { className: 'eng-flow-files' }, data ? '暂无本会话已登记的交付资料。' : '正在读取交付登记…')));
    }

    function EngSessionViewPage(props) {
      // 会话 id：conversation.view 的 inject(sessionId) 会把它作为 prop 注入；
      //   取不到时退回 DOM/列表兜底（engCurrentSessionId）。
      var sid = (props && props.sessionId) ? String(props.sessionId) : '';
      if (!sid) {
        try { sid = engCurrentSessionId(null) || ''; } catch (e) { sid = ''; }
      }
      var navigation = useState(null);
      var active = navigation[0] && navigation[0].sid === sid ? navigation[0] : null;
      var page = active ? active.page : 'home';
      var titleRef = useRef(null);
      var pendingFocus = useRef(false);

      function go(nextPage) {
        if (page === nextPage) return;
        pendingFocus.current = true;
        navigation[1]({ sid: sid, page: nextPage });
      }

      useEffect(function () {
        if (!pendingFocus.current || !titleRef.current) return;
        pendingFocus.current = false;
        titleRef.current.focus();
      }, [page]);

      function entry(id, title, description) {
        return h('button', { className: 'eng-sv-card', type: 'button', onClick: function () { go(id); } },
          h('strong', null, title, h('span', { className: 'eng-sv-card-arrow', 'aria-hidden': 'true' }, '→')),
          h('span', { className: 'eng-sv-card-desc' }, description));
      }

      if (page === 'home') {
        return h('div', { className: 'eng-sv' },
          h('div', { className: 'eng-sv-home' },
            h('header', { className: 'eng-sv-home-head' },
              h('h1', { tabIndex: -1, ref: titleRef }, '工程模式'),
              h('p', null, '当前会话的设计工作台')),
            h('section', { className: 'eng-sv-box', 'aria-label': '栏目入口' },
              h('h2', null, '栏目入口'),
              h('div', { className: 'eng-sv-cards' },
                // 【2026-11-28】两个栏目现在都是"先目录再面板"，描述也要如实说清
                //   里面有几项，否则用户点进去才发现还有一层，会觉得点错了。
                entry('developer', '开发者使用', '分析运行日志与外部监控插件诊断，可下载 JSON'))),
            h(EngWorkflowProgress, { key: sid, sessionId: sid })));
      }

      // ── 【两级导航 · 2026-11-26】开发者使用改成「目录 → 面板」两层 ──────
      // 用户原话：「点进去那个开发者模式的时候，我们也搞一个子目录让选的，
      //   不然一个板块占了太多了，往下滑要滑半日」。
      // 现场：运行日志那块自己就有「子步骤 / 流程阶段 / Agent 状态 / 事件时间线」
      //   四段，下面再压一块监控器日志 —— 一屏根本看不完，定位任何一个面板都要滚。
      // 现在：'developer' = 目录页（卡片列表）；点进去只有【那一个】面板，
      //   顶部工具条给「← 开发者目录」，返回再选另一个。
      //   注意：两个面板仍然【同时存在】于代码里，只是不同时渲染。
      var DEV_TABS = [
        { id: 'dev-seven', title: '分析运行日志',
          desc: '做到第几张卡、谁在等谁、哪儿花时间、为什么停住；可下载完整 JSON' },
        { id: 'dev-monitor', title: '外部监控插件（SW / COM）',
          desc: 'SW 使用权接管、COM 作业失败、验收阻断等诊断记录；可下载 JSON' }
      ];
      var devTab = null;
      for (var di = 0; di < DEV_TABS.length; di++) {
        if (DEV_TABS[di].id === page) { devTab = DEV_TABS[di]; break; }
      }

      // ── 开发者使用 · 目录页 ────────────────────────────────────────────
      // 与首页「栏目入口」同一套卡片视觉（entry() / .eng-sv-cards），
      //   用户不用学第二套交互：看到卡片就知道"点进去还有一层"。
      if (page === 'developer') {
        return h('div', { className: 'eng-sv' },
          h('div', { className: 'eng-sv-home eng-sv-subpage' },
            h('header', { className: 'eng-sv-toolbar' },
              h('button', { className: 'eng-sv-back', type: 'button', onClick: function () { go('home'); } }, '← 栏目首页'),
              h('h1', { tabIndex: -1, ref: titleRef }, '开发者使用'),
              h('button', { className: 'eng-sv-back', type: 'button', onClick: function () { go('home'); } },
                '← 栏目首页')),
            h('section', { className: 'eng-sv-box eng-sv-devdir', 'aria-label': '开发者目录' },
              h('h2', null, '开发者目录'),
              h('div', { className: 'eng-sv-cards' },
                DEV_TABS.map(function (t) {
                  return h('button', {
                    className: 'eng-sv-card', type: 'button', key: t.id,
                    onClick: function () { go(t.id); },
                  },
                    h('strong', null, t.title,
                      h('span', { className: 'eng-sv-card-arrow', 'aria-hidden': 'true' }, '→')),
                    h('span', { className: 'eng-sv-card-desc' }, t.desc));
                })),
              // 一句"这里能干什么"，避免用户点进去发现是日志又退回来。
              h('p', { className: 'eng-sv-devdir-note' },
                '这两块都是【只读】观测：不写会话、不调工具、不向被观测会话注入提示词。'
                + '面板里的「下载日志 JSON」会把当前可读的全部结构化记录导出，可直接交给 AI 排查。'))));
      }

      // ── 面板页：开发者子面板，共用同一个工具条 ────────────
      // 【2026-12-22】压缩历史（原「日常使用」栏目）已随受约束压缩器一并删除，
      //   这里只剩「开发者使用」下的两个诊断子面板。
      var panelTitle = page === 'dev-monitor' ? '外部监控插件（SW / COM）' : devTab ? devTab.title : '开发者使用';
      var backTo = 'developer';
      var backLabel = '← 开发者目录';

      var panelBody;
      if (page === 'dev-seven') {
        panelBody = h('section', { className: 'eng-sv-box eng-sv-runlog', 'aria-label': '分析运行日志' },
          sid ? h(EngRunLog, { key: 'seven:' + sid, rootSessionId: sid })
            : h('p', { className: 'eng-cp-empty', role: 'status' }, '正在识别当前会话…'));
      } else if (page === 'dev-monitor') {
        panelBody = h('section', { className: 'eng-sv-box eng-sv-monlog', 'aria-label': '外部监控插件诊断日志' },
          sid ? h(EngMonitorLog, { key: 'monitor:' + sid, rootSessionId: sid })
            : h('p', { className: 'eng-cp-empty' }, '正在识别当前会话…'));
      }

      return h('div', { className: 'eng-sv' },
        h('div', { className: 'eng-sv-home eng-sv-subpage eng-sv-devpage' },
          h('header', { className: 'eng-sv-toolbar' },
            h('button', { className: 'eng-sv-back', type: 'button', onClick: function () { go(backTo); } }, backLabel),
            h('h1', { tabIndex: -1, ref: titleRef }, panelTitle),
            // 同级子面板之间直接互相跳（省一次"返回目录再点"）。
            //   日常与开发者各自成对，跳转只在【同一栏目内】——
            //   跨栏目跳会让人失去"我从哪个目录进来的"这条线索。
            h('button', {
              className: 'eng-sv-back', type: 'button',
              onClick: function () {
                go(page === 'dev-seven' ? 'dev-monitor' : 'dev-seven');
              },
            }, page === 'dev-seven' ? '看外部监控插件' : '看分析日志')),
          panelBody));
    }


    // ══ 【问题4·开启侧】官方右列子代理 tab 的正文（本插件自有实现）═════════
    // 用户要求："所有官方的子代理在右侧显示的都指向我们现在搞的"。
    // 本组件就是"指向的去处"：当工程模式 + 开关开启时，官方右列的
    //   subagentchat tab 由本组件渲染（接管见 apply()）。
    //
    // 【不使用官方组件】这里完全自绘：直接复用本插件自己的
    //   SubagentConsole（三栏工作区本体），因此观感与插件面板一致，
    //   官方只是提供了"容器/入口"。
    //
    // 为什么直接渲染 SubagentConsole 而不写一套新 UI：
    //   · 用户的诉求就是"官方入口 → 指向我们的界面"，用同一个组件最忠实；
    //   · SubagentConsole 自己会算当前会话（mainView）、读子代理目录、
    //     拉日志、按 preset 门禁自渲染，语义完全适用。
    // 传给它的 props：useSessions 由渲染器按 session 作用域注入（该 seat 是
    //   scope:'session'，所以这里能拿到 useSessions 标准 prop）。
    function EngSubagentTabBody(props) {
      // 开关关闭 / 非工程模式 → 不接管，交回官方（配合 canOpen 双保险）
      if (!_engSettings.useOwnSubagentPane || !_isEngineeringContext()) return null;
      return h(SubagentConsole, Object.assign({}, props, { engEmbedded: true }));
    }

    // ══ 设置页「工程模式」分区：主栏目 + 子项行 ═══════════════════════════
    //
    // 契约来源：@deepseek-ai/dsh-client-ui-settings 的 slots 声明
    //   'settings.section': { kind: 'list', scope: 'root',
    //                          owner: SettingsSectionOwnerProps }
    //   SettingsSectionOwnerProps = { close: () => void }
    //
    // ── 【版式 v2 · 用户指定】────────────────────────────────────────────
    // 版式（对照用户给的示意图）：
    //   · 主栏目 = 大标题 + 一张圆角卡片；
    //   · 卡片内每个子项 = 一行「左侧名称 + 右侧箭头 ›」，行间一条细分隔线；
    //   · 三个主栏目依次为：主栏目1 / 主栏目2 / 美化工程模式。
    //
    // 硬性约束（用户明确要求）：
    //   · 「使用工程模式自带的子代理显示页」开关【必须保留】，且行为与
    //     持久化逻辑【完全不变】（仍写 localStorage 的 useOwnSubagentPane）；
    //   · 它固定放在【美化工程模式】的【第 1 行】。
    //
    // 其余行暂用示意图里的占位文案「子栏目选项设置N」，后续按需替换 ——
    //   占位行只渲染视觉，不带点击行为（不可点，避免"点了没反应"的错觉）。
    // ══════════════════════════════════════════════════════════════════════
    // 【需求1】工程模式「模式说明 / 如何使用」弹窗
    // ──────────────────────────────────────────────────────────────────────
    // 为什么在插件里自建，而不是像内置模式那样由宿主渲染：
    //   宿主 @deepseek-ai/dsh-client-ui-agent-preset 的说明弹窗是【硬编码
    //   白名单】—— guides Map 只含 standard / ptc / minimal / cordis 四项，
    //   且 presetGuide() 只在 trust === "system"（内置分组）时才查表；
    //   工程模式自己发布了 name → 属"自定义"分组 → 直接返回 undefined →
    //   两个按钮根本不渲染。宿主 schema 也没有 guide/docs 一类字段可填。
    //   因此只能在插件内自建同款弹窗（外观与官方保持一致）。
    // 结构照抄官方：
    //   Tab1「模式说明」= "### 工作方式" + 一段；"### 什么时候选" + 一段
    //   Tab2「如何使用」= 若干 "### 标题" 段，每段含 "> 提示词" 与"预期产出："
    // ══════════════════════════════════════════════════════════════════════
    var ENG_GUIDE = {
      name: '工程模式',
      intro: '发送 CAD 三视图、完整设计方案，或描述要解决的机械设计问题。Agent 会据此选择工具。',
      explanation: [
        '### 工作方式',
        '只发一张 CAD 三视图也可以。Agent 根据视图和尺寸直接绘图。'
        + '已有完整设计方案时，主会话按方案分工，由各房间的子代理用 SolidWorks 建模，无需重新设计。'
        + '需要 AI 确定结构或推导设计参数时，先分析工况、设计和复核，待你批准后再分工建模。',
        '### 什么时候选',
        '需要真正产出三维模型与工程图（.sldprt / .slddrw / DWG / DXF）时选它；'
        + '需要三维建模、二维制图或强度校核时选它。'
        + '如果只是写代码、处理文件或整理资料，用「标准模式」即可。'
      ].join('\n\n'),
      usage: [
        '### 直接画图型任务',
        '> 按这张 CAD 三视图画出二维图和 SolidWorks 模型。',
        '预期产出为可编辑的 CAD 图纸和与三视图尺寸一致的三维模型。',
        '### AI自主设计机械任务',
        '> 帮我设计一个三自由度机械臂，负载 5kg，臂展 400mm。',
        '预期产出包括设计方案、经复核的关键参数、装配模型和校核报告。',
        '### 完备方案下的直接建模任务',
        '> 按附件中的零件尺寸、材料表和装配关系，用 SolidWorks 建好这套夹具。',
        '预期产出为按方案建立的零件、装配体和配合检查结果。'
      ].join('\n\n'),
      modeExplanation: '模式说明',
      howToUse: '如何使用',
      guideExampleTask: '示例任务'
    };
    var ENG_GUIDE_EN = {
      name: 'Engineering Mode',
      intro: 'Send a three-view CAD drawing, a complete design, or a mechanical design brief. The agent selects tools based on your input.',
      explanation: [
        '### How it works',
        'A three-view CAD drawing alone is enough to start drafting. If you supply a complete design, the main session assigns rooms and their subagents model the design in SolidWorks. If you need a new design, the agent analyzes the requirements and calculates and reviews the design parameters before asking for your approval to start modeling.',
        '### When to choose it',
        'Choose it when you need a real 3D model and engineering drawings (.sldprt / .slddrw / DWG / DXF), 3D modeling, 2D drafting, or strength verification. Use Standard Mode for code, file handling, or document organization.'
      ].join('\n\n'),
      usage: [
        '### Direct drawing',
        '> Reproduce this three-view drawing in CAD and build the matching SolidWorks model.',
        'You get an editable CAD drawing and a 3D model matching the supplied dimensions.',
        '### AI-led mechanical design',
        '> Design a three-degree-of-freedom robotic arm with a 5 kg payload and a 400 mm reach.',
        'You get a design, reviewed parameters, an assembly model, and a verification report.',
        '### Direct modeling from a complete design',
        '> Model this fixture in SolidWorks using the attached part dimensions, material list, and assembly constraints.',
        'You get the parts, assembly, and mating checks for the supplied design.'
      ].join('\n\n'),
      modeExplanation: 'Mode guide',
      howToUse: 'How to use',
      guideExampleTask: 'Example task'
    };
    function engGuide() { return engIsEnglish() ? ENG_GUIDE_EN : ENG_GUIDE; }

    /** 把一段 Markdown 子集渲染成 React 节点（标题 / 引用 / 正文）。

    只支持本插件实际用到的三种形态（与官方 guide 文案结构一致）：
      · "### X"   → 小标题
      · "> X"     → 提示词气泡（示例任务的输入）
      · 其余       → 普通段落
    不引入 Markdown 依赖：插件只 require('react')，保持零新增依赖。
    */
    function engRenderMd(md, keyPrefix) {
      var blocks = String(md || '').split(/\n\n+/);
      var out = [];
      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i].trim();
        if (!b) continue;
        var k = keyPrefix + '-' + i;
        if (b.indexOf('### ') === 0) {
          out.push(h('div', { className: 'eng-guide-h', key: k },
            b.slice(4).trim()));
        } else if (b.charAt(0) === '>') {
          out.push(h('div', { className: 'eng-guide-quote', key: k },
            b.replace(/^>\s?/gm, '').trim()));
        } else {
          out.push(h('div', { className: 'eng-guide-p', key: k }, b));
        }
      }
      return out;
    }

    /** 「如何使用」页：按 "### 标题" 切段，每段 = 标题 + 示例任务标签 + 正文。 */
    function engRenderUsage(md) {
      var parts = String(md || '').split(/^### /m).filter(function (s) {
        return s.trim();
      });
      var out = [];
      for (var i = 0; i < parts.length; i++) {
        var seg = parts[i];
        var nl = seg.indexOf('\n');
        var title = (nl >= 0 ? seg.slice(0, nl) : seg).trim();
        var body = (nl >= 0 ? seg.slice(nl + 1) : '').trim();
        out.push(h('div', { className: 'eng-guide-sec', key: 'u-' + i },
          h('div', { className: 'eng-guide-h' }, title),
          h('div', { className: 'eng-guide-tag' }, engGuide().guideExampleTask),
          engRenderMd(body, 'ub-' + i)));
      }
      return out;
    }

    /** 【需求1】模式说明 / 如何使用弹窗（两 Tab，外观照抄官方）。 */
    function EngGuideDialog(props) {
      var _st = useState(props.initialPage || 'explanation');
      var page = _st[0], setPage = _st[1];
      var onClose = props.onClose;
      // Esc 关闭（与宿主弹窗一致的键盘习惯）
      useEffect(function () {
        function onKey(e) {
          if (e && e.key === 'Escape' && typeof onClose === 'function') onClose();
        }
        try { document.addEventListener('keydown', onKey); } catch (e) {}
        return function () {
          try { document.removeEventListener('keydown', onKey); } catch (e) {}
        };
      }, [onClose]);
      return h('div', {
        className: 'eng-guide-mask',
        onClick: function (e) {
          // 点遮罩关闭；点弹窗内部不关
          if (e && e.target === e.currentTarget && typeof onClose === 'function') {
            onClose();
          }
        }
      },
        h('div', { className: 'eng-guide-dlg', role: 'dialog', 'aria-modal': 'true' },
          h('div', { className: 'eng-guide-hd' },
            h('div', null,
              h('div', { className: 'eng-guide-title' }, engGuide().name),
              h('div', { className: 'eng-guide-intro' }, engGuide().intro)),
            h('button', {
              className: 'eng-guide-x', type: 'button',
              'aria-label': '关闭', onClick: onClose
            }, '×')),
          h('div', { className: 'eng-guide-tabs' },
            h('button', {
              className: 'eng-guide-tab' + (page === 'explanation' ? ' on' : ''),
              type: 'button',
              onClick: function () { setPage('explanation'); }
            }, engGuide().modeExplanation),
            h('button', {
              className: 'eng-guide-tab' + (page === 'usage' ? ' on' : ''),
              type: 'button',
              onClick: function () { setPage('usage'); }
            }, engGuide().howToUse)),
          h('div', { className: 'eng-guide-body' },
            page === 'usage'
              ? engRenderUsage(engGuide().usage)
              : engRenderMd(engGuide().explanation, 'ex'))));
    }

    /** 一个主栏目：大标题 + 卡片容器。
     *
     * props.embedded=true 时【不画大标题、不画卡片壳】，只把 children 原样
     *   返回 —— 供「设计过程优化」里的子栏目（模型自动接替 / 内存与并发）
     *   复用同一套内部版式，又不会出现"卡片套卡片 + 重复标题"。
     */
    function EngGroup(props) {
      if (props && props.embedded) {
        return h('div', { className: 'eng-grp-embedded' }, props.children);
      }
      return h('div', { className: 'eng-grp' },
        h('div', { className: 'eng-grp-title' }, props.title),
        h('div', { className: 'eng-grp-card' }, props.children));
    }

    /** 一个子项行：左侧名称 + 右侧箭头。未传 onClick 时是不可点的纯展示行。 */
    function EngRow(props) {
      var clickable = typeof props.onClick === 'function';
      return h('div', {
        className: 'eng-row' + (clickable ? ' clickable' : ''),
        role: clickable ? 'button' : undefined,
        tabIndex: clickable ? 0 : undefined,
        title: props.title || props.label,
        onClick: clickable ? props.onClick : undefined
      },
        h('div', { className: 'eng-row-txt' },
          h('div', { className: 'eng-row-label' }, props.label),
          props.hint ? h('div', { className: 'eng-row-hint' }, props.hint) : null),
        h('span', { className: 'eng-row-chev' }, '\u203a'));
    }

    /** 连接状态徽标（展示）。
     *
     * state: 'on'（已连接）/ 'off'（未连接）/ 'idle'（未检测）/ 'busy'（探测中）
     */
    function EngStatusChip(props) {
      var t = useEngLocale();
      var st = props.state || 'idle';
      var _MAP = {
        on:   { cls: 'on',   text: '已连接' },
        off:  { cls: 'off',  text: '未连接' },
        idle: { cls: 'idle', text: '未检测' },
        busy: { cls: 'idle', text: '探测中…' },
      };
      var it = _MAP[st] || _MAP.idle;
      it.text = t(st === 'on' ? 'connected' : st === 'off' ? 'disconnected' : st === 'busy' ? 'probing' : 'unchecked');
      return h('span', {
        className: 'eng-chip ' + it.cls,
        title: props.title || it.text
      },
        h('span', { className: 'eng-chip-dot' }),
        props.label || it.text);
    }

    /** 【连接区】SW / CAD 连接状态的共享读取（模块级，供 UI 多处复用）。
     *
     * ── 为什么状态放【JSON 文件】而不是 localStorage ────────────────────
     *   用户需求："在流程中搞一个代码判断：如果设置那边 SW 连接成功了，
     *   AI 就直接启动 SW 开始建模；没连接就走原来的启动流程。"
     *   那个"代码判断"在 Python/Agent 侧执行，而 localStorage 是浏览器私有，
     *   AI【完全读不到】。所以状态必须落在双方都能读的文件里：
     *     <tools>/connection_state.json   （由 conn_state.py 维护）
     *   本函数只【读】该文件（经宿主 /conn-state 端点），零副作用。
     */
    function EngWebotsSnapshot(props) {
      var s = props.snapshot;
      if (!s) return h('p', null, '仿真未执行 / 状态 unknown；安装与进程检测不能证明仿真就绪。');
      return h('div', { role: 'status' },
        h('p', null, '来源：', String(s.provenance || 'unknown'), '；核心：',
          s.core_ready === true ? '宿主报告可用（仍需核验握手与身份）' : '未实现 / 未确认',
          '；执行：', String(s.execution_state || 'unknown'), '；作业原始状态：', String(s.job_state || 'UNKNOWN')),
        h('p', null, '快照：', String(s.snapshot_at || 'unknown'), '；stale：', s.stale === false ? 'false' : 'true / unknown'),
        h('p', null, 'unsupported：', s.unsupported === undefined ? 'unknown' : JSON.stringify(s.unsupported)),
        s.execution_state === 'unknown' ? h('p', { role: 'alert' }, '结果 unknown：动作可能已经执行，禁止盲重发。') : null);
    }

    function EngWebotsReport(props) {
      var report = props.report;
      if (!report) return h('p', null, '尚无已读取报告（未执行 / unknown）。');
      var evidence = Array.isArray(report.evidence) ? report.evidence : [];
      var last = Math.max(0, Math.ceil(evidence.length / 20) - 1);
      var page = Math.min(last, Math.max(0, props.page || 0));
      var origin = typeof report.provenance === 'object' ? report.provenance.kind : report.provenance;
      var preStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '260px', overflow: 'auto' };
      return h('div', { 'aria-label': 'Webots报告' },
        h('p', null, String(report.report_type), ' · ', String(report.run_id), ' · 来源 ', String(origin || 'unknown'),
          ' · 支持状态 ', String(report.status || 'unknown')),
        h('p', null, '源版本：', String(report.source_revision || 'unknown'), '；生成时间：', String(report.created_at || 'unknown')),
        h('p', null, '支持状态与原始判定不等于物理验收通过；fake / synthetic / fixture 仅为夹具证据。'),
        h('p', null, '缺失信息：', JSON.stringify(report.missing_information || [])),
        h('details', null, h('summary', null, '候选零件与证据等级（不代表根因）、原始报告数据'),
          h('pre', { style: preStyle }, JSON.stringify(report.data, null, 2))),
        h('p', null, '证据 ', evidence.length ? (page * 20 + 1) + '–' + Math.min((page + 1) * 20, evidence.length) : '0', ' / ', evidence.length),
        evidence.slice(page * 20, (page + 1) * 20).map(function (item, index) {
          return h('pre', { key: page * 20 + index, 'data-webots-evidence': true, style: preStyle }, JSON.stringify(item, null, 2));
        }),
        h('button', { type: 'button', disabled: page === 0, onClick: function () { props.onPage(page - 1); } }, '上一页证据'),
        h('button', { type: 'button', disabled: page === last, onClick: function () { props.onPage(page + 1); } }, '下一页证据'));
    }

    function currentWebotsSession() {
      var sessions = engService('sessions');
      var list = sessions && sessions.list;
      var snapshot = list && typeof list.getSnapshot === 'function' ? list.getSnapshot() : null;
      var rows = snapshot && snapshot.byId || {};
      var ids = Object.keys(rows).filter(function (id) {
        return rows[id] && rows[id].retainedBy && rows[id].retainedBy.mainView > 0;
      });
      return ids.length === 1 ? ids[0] : '';
    }

    function EngWebotsPanel(props) {
      var sessionId = props.sessionId || currentWebotsSession();
      var pair = useState({ sessionId: '', context: null, run: '', type: 'experiment_report', report: null,
        page: 0, log: null, busy: false, error: null });
      var s = pair[0], set = pair[1];
      var request = useRef(0);
      var tick = useState(0), rerender = tick[1];
      function patch(values) { set(function (prev) { return Object.assign({}, prev, values); }); }
      useEffect(function () {
        var service = engService('sessions');
        var list = service && service.list;
        return list && typeof list.subscribe === 'function' ? list.subscribe(function () { rerender(function (n) { return n + 1; }); }) : undefined;
      }, []);
      useEffect(function () {
        request.current++;
        patch({ sessionId: sessionId, context: null, report: null, log: null, page: 0, error: null, busy: false });
        return function () { request.current++; };
      }, [sessionId]);
      var owned = s.sessionId === sessionId && s.context;
      async function read(kind, next) {
        var token = ++request.current;
        var query = 'sessionId=' + encodeURIComponent(sessionId);
        if (kind !== 'context') query += '&run_id=' + encodeURIComponent(s.run);
        if (kind === 'report') query += '&report_type=' + encodeURIComponent(s.type);
        if (kind === 'evidence') {
          query += '&offset=' + (next && s.log ? s.log.next_offset : 0) + '&limit=16384';
          if (next && s.log) query += '&expected_sha256=' + encodeURIComponent(s.log.sha256);
        }
        patch({ busy: true, error: null });
        try {
          var response = await fetch('/dsh-engineering-ui/webots-' + kind + '?' + query);
          var result = await response.json();
          if (token !== request.current) return;
          if (!response.ok || !result || result.ok !== true) throw new Error(
            String(result && result.error_code || 'READ_FAILED') + ': ' + String(result && (result.error || result.hint) || '读取失败'));
          if (kind === 'context') patch({ sessionId: sessionId, context: result, report: null, log: null, page: 0 });
          else if (kind === 'report') patch({ report: result.data, page: 0 });
          else patch({ log: result.data });
        } catch (error) {
          if (token !== request.current) return;
          patch({ error: String(error.message || error) + '；日志或证据变更时请从头读取。', report: null, log: null,
            context: kind === 'context' || response && response.status === 403 || result && result.error_code === 'CONTEXT_UNAVAILABLE' ? null : s.context });
        } finally { if (token === request.current) patch({ busy: false }); }
      }
      return h('details', { className: 'eng-conn-log' },
        h('summary', null, 'Webots 仿真报告与证据（只读）'),
        h('p', null, '当前会话：', sessionId || 'unknown', '；须在绑定活跃房间的工程会话中读取。'),
        h('button', { type: 'button', disabled: !sessionId || s.busy, onClick: function () { return read('context'); } }, '读取仿真上下文'),
        h(EngWebotsSnapshot, { snapshot: owned || null }),
        owned ? h('p', null, '任务：', owned.task_id, '；房间：', owned.room_label || owned.room_id) : h('p', null, '未授权 / 未读取上下文；不会按输入猜测任务或房间。'),
        h('label', null, '运行ID ', h('input', { 'aria-label': '运行ID', value: s.run, maxLength: 96,
          onChange: function (event) { request.current++; patch({ run: event.target.value, report: null, log: null, page: 0, busy: false, error: null }); } })),
        h('label', null, '报告类型 ', h('select', { 'aria-label': '报告类型', value: s.type,
          onChange: function (event) { request.current++; patch({ type: event.target.value, report: null, page: 0, busy: false, error: null }); } },
          ['model_manifest', 'conversion_report', 'experiment_report'].map(function (type) { return h('option', { key: type, value: type }, type); }))),
        h('button', { type: 'button', disabled: !owned || !s.run || s.busy, onClick: function () { return read('report'); } }, '读取报告'),
        s.error ? h('p', { role: 'alert' }, s.error) : null,
        h(EngWebotsReport, { report: owned ? s.report : null, page: s.page, onPage: function (page) { patch({ page: page }); } }),
        h('p', null, 'worker 日志（UTF-8 字节分页，每页最多 16 KiB）'),
        h('button', { type: 'button', disabled: !owned || !s.run || s.busy, onClick: function () { return read('evidence', false); } }, '从头读取日志'),
        h('button', { type: 'button', disabled: !owned || !s.log || s.log.eof || s.busy, onClick: function () { return read('evidence', true); } }, '下一页日志'),
        owned && s.log ? h('div', null,
          h('p', { style: { overflowWrap: 'anywhere' } }, s.log.offset, '–', s.log.next_offset, ' / ', s.log.size_bytes, ' bytes；SHA-256 ', s.log.sha256),
          h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '260px', overflow: 'auto' } }, s.log.text)) : null);
    }

    function fetchConnState(cb) {
      try {
        fetch('/dsh-engineering-ui/conn-state')
          .then(function (r) { return r.json(); })
          .then(function (j) { cb(j || null); })
          .catch(function () { cb(null); });
      } catch (e) { cb(null); }
    }

    /** 触发一次真实探测（POST，会让 Python 去连 SW/CAD）。 */
    function probeConn(target, cb) {
      try {
        fetch('/dsh-engineering-ui/conn-probe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ target: target })
        })
          .then(function (r) { return r.json(); })
          .then(function (j) { cb(j || null); })
          .catch(function (e) { cb({ ok: false, error: String(e && e.message || e) }); });
      } catch (e) { cb({ ok: false, error: String(e && e.message || e) }); }
    }

    /** 【10 分钟自动刷新】只做【进程层】检测（POST，绝不发 COM）。
     *
     * ── 用户诉求原文 ──────────────────────────────────────────────────
     *   "10 分钟自动探测就是看是不是在运行的，没有的话那个 UI 就熄灭，
     *    让用户到时候自己选择去设置连接啥的，就是只做检测就行了，
     *    关了 UI 就更新就行了，其他不用搞。"
     *
     * ── 为什么不能复用 probeConn ──────────────────────────────────────
     *   probeConn → /conn-probe 会发 COM Dispatch：SW 没开时可能把它
     *   【拉起来】，还会把窗口置前/最大化 —— 每 10 分钟打断用户一次。
     *   本函数走 /conn-probe-process-only（纯 tasklist），
     *   进程没了就把状态置为未连接（灯熄灭），用户想重连时自己点「连接」。
     */
    function probeConnProcessOnly(cb) {
      try {
        fetch('/dsh-engineering-ui/conn-probe-process-only', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({})
        })
          .then(function (r) { return r.json(); })
          .then(function (j) { cb(j || null); })
          .catch(function (e) { cb({ ok: false, error: String(e && e.message || e) }); });
      } catch (e) { cb({ ok: false, error: String(e && e.message || e) }); }
    }

    /** 【启动按钮】显式启动 SW / CAD（用户主动点击才走这里）。 */
    function launchConn(target, cb) {
      try {
        fetch('/dsh-engineering-ui/conn-launch', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ target: target })
        })
          .then(function (r) { return r.json(); })
          .then(function (j) { cb(j || null); })
          .catch(function (e) { cb({ ok: false, error: String(e && e.message || e) }); });
      } catch (e) { cb({ ok: false, error: String(e && e.message || e) }); }
    }

    /** 【发给模型】把启动日志作为一条用户消息投递给当前会话的模型。 */
    function sendLogToModel(target, logText, sessionId, cb) {
      try {
        fetch('/dsh-engineering-ui/conn-diagnose', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            target: target, log_text: logText, sessionId: sessionId
          })
        })
          .then(function (r) { return r.json(); })
          .then(function (j) { cb(j || null); })
          .catch(function (e) { cb({ ok: false, error: String(e && e.message || e) }); });
      } catch (e) { cb({ ok: false, error: String(e && e.message || e) }); }
    }

    /** 连接行：名称 + 状态徽标 + 「连接」/「启动」按钮 + 错误日志 + 「发给模型」。
     *
     * 用户确定的行为：
     *   · 「连接」→ 只探测（安全，不启动软件）；
     *   · 「启动」→ 真的把软件拉起来（用户主动点击才走），
     *      启动后自动隐藏欢迎页并最大化主窗口（"不需要 SW 自己跳出来"）；
     *   · 启动失败 → 行内贴出错误日志；
     *   · 「发给模型」→ 把日志作为用户消息投给当前会话，让 DSH 判断根因。
     *
     * 轮询：进入设置页读一次，之后每 15s 刷新（外部改了状态也能反映）。
     */
    function EngConnRow(props) {
      var t = useEngLocale();
      // target: 'sw' | 'cad'（真实连接）；'abaqus' | 'nx' 当前为占位
      var target = props.target || 'sw';
      // ── 【占位模式】外观与真实行完全一致，但不触发任何探测/启动 ──────────
      // 现状（【NX → Webots 改造】后）：
      //   · Abaqus —— 用户明确说"另外一个 A 开头的先不管它了"，保持占位；
      //   · Webots —— 用户要求"做实际连接"，已从占位【升级为真实目标】
      //     （有后端 target，能探测、能启动、能诊断）。
      // 占位行仅把 onClick 换成"未接入"的说明，避免误触发。
      var isPlaceholder = props.placeholder === true || target === 'abaqus';
      // 各目标的显示名（用于默认 label 与状态文案，避免"SolidWorks/CAD"二选一写死）
      var TARGET_DISPLAY = {
        sw: { label: t('sw'), name: 'SolidWorks' },
        cad: { label: t('cad'), name: 'AutoCAD' },
        abaqus: { label: t('abaqus'), name: 'Abaqus' },
        webots: { label: t('webots'), name: 'Webots' },
        // 旧名兼容：旧配置里若还写着 nx，按 Webots 渲染（Python 侧同样映射）
        nx: { label: t('webots'), name: 'Webots' }
      };
      // 归一化：旧 target 'nx' → 'webots'（与后端 _norm_target 一致）
      var reqTarget = (target === 'nx') ? 'webots' : target;
      var _td = TARGET_DISPLAY[target] || TARGET_DISPLAY.sw;
      var label = props.label || _td.label;
      var sessionId = props.sessionId || '';
      var _st0 = useState({
        phase: 'idle', data: null, note: null,
        logText: null, logOpen: false, sent: null
      });
      var S = _st0[0], setS = _st0[1];
      var mounted = useRef(true);

      function patch(o) {
        if (!mounted.current) return;
        setS(function (prev) {
          var n = {}; for (var k in prev) n[k] = prev[k];
          for (var k2 in o) n[k2] = o[k2];
          return n;
        });
      }

      function apply(state) {
        patch({ phase: 'idle', data: { snapshot: state }, note: null });
      }

      // 保留原始连接快照，切换语言时重新生成提示，无需发起探测。
      function connectionData(state) {
        var entry = state && state[reqTarget] ? state[reqTarget] : null;
        var connected = !!(entry && entry.connected);
        var running = entry ? entry.running : null;
        var n = null;
        if (entry && entry.error) {
          n = String(entry.error);
        } else if (connected) {
          n = t('connected') + (entry && entry.revision ? ' (' + entry.revision + ')' : '')
              + (entry && entry.pid ? ' PID ' + entry.pid : '');
        } else if (running === false) {
          n = t('targetNotRunning', _td.name);
        } else if (running === true) {
          n = t('processCom');
        } else if (entry && entry.checked_at) {
          n = t('notConnectedAt', entry.checked_at);
        } else {
          n = t('notCheckedHint');
        }
        // Abaqus 无 COM：把"未连上 COM"的措辞换成符合其能力边界的说明
        if (target === 'abaqus' && running === true && !connected) {
          n = t('noComAbaqus');
        }
        // ── 【NX → Webots 改造】Webots 也没有 COM，措辞必须如实 ──────────
        //   connected 的语义是"进程在跑 或 安装可验证"，不是"COM 会话已建立"；
        //   若沿用 SW/CAD 的"COM 未连上"文案会误导用户以为连接失败。
        if (reqTarget === 'webots') {
          if (connected) {
            n = t('webotsAvailable');
          } else if (running === true) {
            n = t('webotsRunning');
          } else if (entry && entry.checked_at) {
            n = t('webotsMissing', entry.checked_at);
          }
        }
        // 自动检测写入的说明（例如"进程已重启，请点连接重建会话"）优先透出
        if (entry && entry.auto_note && !connected) {
          n = String(entry.auto_note);
        }
        if (state && state.stale && connected) {
          n = (n || '') + t('stale');
        }
        return { state: connected ? 'on' : (entry && entry.checked_at ? 'off' : 'idle'), title: n };
      }

      function refresh() {
        if (isPlaceholder) return;
        fetchConnState(function (s) {
          if (!mounted.current) return;
          if (!s) { patch({ phase: 'idle', data: { errorKey: 'cannotRead' }, note: null }); return; }
          apply(s);
        });
      }

      useEffect(function () {
        mounted.current = true;
        refresh();
        // ── 【10 分钟自动刷新】只检测"进程在不在"，不发 COM、不弹窗 ────────
        // 用户诉求原文："10 分钟自动探测就是看是不是在运行的，没有的话那个
        //   UI 就熄灭，让用户到时候自己选择去设置连接啥的，就是只做检测就行
        //   了，关了 UI 就更新就行了，其他不用搞。"
        //
        // 两条定时器，职责严格分开：
        //   ① 15s / 读文件（refresh）—— 纯读 connection_state.json，零副作用，
        //      让"点了连接/启动"的结果尽快反映到所有行；
        //   ② 10min / 重探进程（probeConnProcessOnly）—— 真正去查进程是否还在，
        //      进程没了或换了实例就把状态置为未连接，灯随之熄灭。
        //      刻意【不】用 /conn-probe（那会发 COM，可能把软件拉起来）。
        var tFile = isPlaceholder ? null : setInterval(refresh, 15000);
        var tProc = isPlaceholder ? null : setInterval(function () {
          probeConnProcessOnly(function (r) {
            if (!mounted.current) return;
            // 检测失败不打扰用户（自动检测是后台行为，不该弹错误）
            if (r && r.ok && r.state) apply(r.state);
          });
        }, 10 * 60 * 1000);
        return function () {
          mounted.current = false;
          if (tFile) clearInterval(tFile);
          if (tProc) clearInterval(tProc);
        };
      }, [target]);

      var busy = (S.phase === 'busy');
      var busyLaunch = (S.phase === 'launching');
      var info = S.data && S.data.snapshot ? connectionData(S.data.snapshot) : S.data;
      var note = S.note || (info && info.title);
      if (isPlaceholder) {
        info = { state: 'idle', title: t(S.manual ? 'launchReserved' : 'placeholder', _td.name) };
        note = S.manual ? t('manualLaunch', _td.name) : t('placeholderHint');
      } else if (busy || busyLaunch) {
        note = busy ? t('probing') : t('starting', _td.name);
      } else if (info && info.errorKey) {
        note = t(info.errorKey, info.error || t('unknownError'));
        info = { state: info.errorKey === 'cannotRead' ? 'idle' : 'off', title: note };
      }

      return h('div', { className: 'eng-conn-block' },
        h('div', { className: 'eng-row conn' },
          h('div', { className: 'eng-row-txt' },
            h('div', { className: 'eng-row-label' }, label),
            note ? h('div', { className: 'eng-row-hint' }, note) : null),
          h(EngStatusChip, {
            state: (busy || busyLaunch) ? 'busy' : ((info && info.state) || 'idle'),
            label: reqTarget === 'webots' && !busy && !busyLaunch && info && info.state === 'on' ? t('webotsOnLabel') : undefined,
            title: (info && info.title) || '连接状态（读取 connection_state.json）',
          }),
          h('button', {
            className: 'eng-conn-btn',
            type: 'button',
            disabled: busy || busyLaunch,
            'aria-label': '连接' + label,
            title: isPlaceholder
              ? (_td.name + ' 连接为预留项，暂未接入实际探测') : undefined,
            onClick: function () {
              if (busy || busyLaunch) return;
              // 占位项：只更新说明文字，绝不发探测请求
              if (isPlaceholder) {
                patch({ manual: false });
                return;
              }
              patch({ phase: 'busy', note: null, sent: null });
              probeConn(reqTarget, function (r) {
                if (!mounted.current) return;
                if (r && r.ok && r.state) {
                  apply(r.state);
                } else {
                  patch({
                    phase: 'idle',
                    data: { errorKey: 'probeFailed', error: r && r.error }
                  });
                }
              });
            }
          }, busy ? t('probing') : t('connect')),
          h('button', {
            className: 'eng-conn-btn alt',
            type: 'button',
            disabled: busy || busyLaunch,
            'aria-label': '启动' + label,
            // ── 【NX → Webots 改造】提示文案不能只提 SW 的窗口行为 ────────
            //   原文案对所有目标都说"会自动隐藏欢迎页并最大化主窗口"，
            //   那只对 SolidWorks 成立；CAD/Webots 没有这套窗口处理。
            title: isPlaceholder
              ? t('launchReserved', _td.name)
              : t('starting', _td.name),
            onClick: function () {
              if (busy || busyLaunch) return;
              // 占位项：不拉起任何进程，只给出说明
              if (isPlaceholder) {
                patch({ manual: true });
                return;
              }
              patch({ phase: 'launching', sent: null, logOpen: true, note: null });
              launchConn(reqTarget, function (r) {
                if (!mounted.current) return;
                var txt = (r && r.log_text) || null;
                if (r && r.ok) {
                  patch({
                    phase: 'idle',
                    logText: txt,
                     note: reqTarget === 'webots' ? t('launchRequestDone') : t('launchReady', r.connected ? '，' + t('connected') : t('processReady'))
                  });
                  if (r.state) apply(r.state); else refresh();
                } else {
                  patch({
                    phase: 'idle',
                    logText: txt,
                    logOpen: true,
                    data: { errorKey: 'startFailed', error: r && r.error }
                  });
                }
              });
            }
           }, busyLaunch ? t('launching') : t('launch'))),

        // ── 启动日志区（可折叠）+「发给模型」──────────────────────────
        //   ⚠️ 标题用「启动日志」而不是「错误日志」：启动成功时这里同样会
        //   兼容旧检查：+ '启动日志'
        //   展示完整步骤日志（find path → spawn → wait → connect），
        //   全部 OK 的记录不叫错误日志，否则用户会误以为出了问题。
        S.logText ? h('div', { className: 'eng-conn-log' },
          h('div', { className: 'eng-conn-log-hd' },
            h('span', {
              className: 'eng-conn-log-tg',
              onClick: function () { patch({ logOpen: !S.logOpen }); }
             }, (S.logOpen ? '▾ ' : '▸ ') + t('startupLog')),
            h('button', {
              className: 'eng-conn-btn tiny',
              type: 'button',
              title: t('diagnosticTitle'),
              onClick: function () {
                if (S.sent === 'sending') return;
                patch({ sent: 'sending' });
                sendLogToModel(reqTarget, S.logText, sessionId, function (r2) {
                  if (!mounted.current) return;
                  if (r2 && r2.ok) patch({ sent: 'ok' });
                  else patch({ sent: 'err:' + ((r2 && r2.error) || '未知错误') });
                });
              }
             }, S.sent === 'sending' ? t('sending')
                : (S.sent === 'ok' ? t('sent') : t('sendDiagnostic')))),
          S.sent && S.sent.indexOf('err:') === 0
             ? h('div', { className: 'eng-conn-log-sent' }, t('sendFailed', S.sent.slice(4)))
            : null,
          S.logOpen ? h('pre', { className: 'eng-conn-log-pre' }, S.logText) : null)
          : null);
    }

    // ══ 【工程环境检查】栏目（用户需求 3）══════════════════════════════════
    // 用户原话：
    //   「在设置 → 工程模式中，连接区上面再加一个『检查电脑是否有对应的环境』，
    //    然后写一段提示词自己发给新的对话，新的 Agent 对话就自己去查看看少啥，
    //    自己安装。」
    //
    // 设计要点（对着用户的三条现场问题逐条落地）：
    //   ① 为什么必须有这个栏目 —— 用户说「当电脑缺少一些该插件需要的内容的时候，
    //      一些设置将失效」。缺 pywin32 / 缺 numpy / python 是 3.5，界面上都看不出
    //      区别，只表现为「某些设置没反应」。这里把每一项都摊开：绿/黄/红三色 +
    //      「怎么修」一行命令。
    //   ② 「自己发给新的对话」—— 提示词由后端（tools/env_check.py）现场生成，
    //      内含本机实测结论、正确的解释器路径、逐条 pip 命令与验收标准；
    //      前端只负责把它塞进一个新工程会话（复用既有 engSendToWorkSession）。
    //   ③ 判定逻辑【一行都不写在 JS】：/env-check 与 /env-prompt 都转调 env_check.py，
    //      保证「设置页看到的」与「Agent 跑出来的」是同一套结论。
    function EngEnvPanel() {
      var st = useState({
        phase: 'idle',      // idle | busy | done | err
        data: null,
        err: null,
        prompt: null,
        promptBusy: false,
        sent: null,
        promptOpen: false,
        root: '',
        rootSaving: false,
        rootMsg: null,
        // ── 【用户反馈 3】可放可收：默认收起，只在【有问题】时自动展开 ──────
        // 用户原话：「一般来说，应该是没问题就默认收起来，有问题就弹出来的，
        //   不然人家本来是正常的，然后你设置跳出来一大堆的」。
        // 规则：首次检查完 status!=='ok' 才展开；用户手动点过之后一律以用户为准。
        expanded: null,
        userToggled: false,
      });
      var S = st[0];
      var mounted = useRef(true);
      function patch(o) {
        if (!mounted.current) return;
        st[1](function (prev) {
          var n = {};
          for (var k in prev) if (Object.prototype.hasOwnProperty.call(prev, k)) n[k] = prev[k];
          for (var k2 in o) if (Object.prototype.hasOwnProperty.call(o, k2)) n[k2] = o[k2];
          return n;
        });
      }
      function runCheck() {
        patch({ phase: 'busy', err: null });
        try {
          fetch('/dsh-engineering-ui/env-check')
            .then(function (r) { return r.json(); })
            .then(function (j) {
              if (!mounted.current) return;
              if (j && j.items) {
                // 【用户反馈 3】自动开合：只有「不 ok」才自动展开；
                //   userToggled=true 表示用户亲手点过，之后以用户为准。
                var _autoExpand = (j.status !== 'ok');
                patch({ phase: 'done', data: j, err: null });
                if (!S.userToggled) patch({ expanded: _autoExpand });
                // 顺带把交付目录回填到输入框（只填一次，用户改过就不覆盖）
                var dr = null;
                for (var i = 0; i < j.items.length; i++) {
                  if (j.items[i].id === 'delivery_root') { dr = j.items[i].detail || ''; break; }
                }
                if (dr && !S.root) {
                  var m = /^(.+?)（来源：/.exec(dr);
                  patch({ root: m ? m[1] : dr });
                }
              } else {
                patch({ phase: 'err', data: j || null,
                        err: (j && (j.error || j.hint)) || '自检没有返回结果' });
              }
            })
            .catch(function (e) {
              patch({ phase: 'err', err: String((e && e.message) || e) });
            });
        } catch (e) {
          patch({ phase: 'err', err: String((e && e.message) || e) });
        }
      }
      useEffect(function () {
        mounted.current = true;
        runCheck();
        return function () { mounted.current = false; };
      }, []);
      function makePrompt() {
        patch({ promptBusy: true, sent: null });
        try {
          fetch('/dsh-engineering-ui/env-prompt')
            .then(function (r) { return r.json(); })
            .then(function (j) {
              if (!mounted.current) return;
              if (j && j.prompt) patch({ promptBusy: false, prompt: j.prompt, promptOpen: true });
              else patch({ promptBusy: false,
                           err: (j && (j.error || j.hint)) || '没能生成提示词' });
            })
            .catch(function (e) {
              patch({ promptBusy: false, err: String((e && e.message) || e) });
            });
        } catch (e) { patch({ promptBusy: false, err: String((e && e.message) || e) }); }
      }
      function sendPrompt() {
        if (!S.prompt || S.sent === 'sending') return;
        patch({ sent: 'sending' });
        var head = '【工程环境修复】请照下面这份清单逐项处理，处理后把结果告诉我。\n\n';
        engSendToWorkSession(head + S.prompt)
          .then(function (res) {
            patch({ sent: (res && res.sent) ? 'ok' : (res && res.drafted ? 'drafted' : 'ok') });
          })
          .catch(function (e) {
            patch({ sent: 'err:' + String((e && e.message) || e) });
          });
      }
      function saveRoot() {
        if (S.rootSaving) return;
        patch({ rootSaving: true, rootMsg: null });
        try {
          fetch('/dsh-engineering-ui/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key: 'delivery_root', value: S.root })
          })
            .then(function (r) { return r.json(); })
            .then(function (j) {
              if (!mounted.current) return;
              patch({ rootSaving: false,
                      rootMsg: (j && j.ok) ? '已保存（换电脑会自动忽略，不会误用）'
                                           : ('保存失败：' + ((j && j.error) || '未知')) });
            })
            .catch(function (e) {
              patch({ rootSaving: false, rootMsg: '保存失败：' + String((e && e.message) || e) });
            });
        } catch (e) { patch({ rootSaving: false, rootMsg: String((e && e.message) || e) }); }
      }

      var D = S.data;
      var items = (D && D.items) || [];
      var chipState = !D ? 'idle' : (D.status === 'ok' ? 'on' : (D.status === 'bad' ? 'off' : 'idle'));
      var chipText = !D ? '未检测'
        : (D.status === 'ok' ? '环境完整'
          : (D.status === 'warn' ? '部分可选缺失' : '缺必需项'));
      var rows = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var cls = (it.state === 'ok') ? 'ok'
          : (it.state === 'missing' ? 'missing'
            : (it.state === 'unknown' ? 'unknown' : 'warn'));
        rows.push(h('div', { className: 'eng-env-item', key: 'env-' + it.id },
          h('span', { className: 'eng-env-dot ' + cls }),
          h('div', { className: 'eng-env-txt' },
            h('div', { className: 'eng-env-name' }, it.name,
              it.optional ? h('span', { className: 'opt' }, '（可选）') : null),
            it.detail ? h('div', { className: 'eng-env-det' }, it.detail) : null,
            (it.fix && it.state !== 'ok')
              ? h('div', { className: 'eng-env-fix' }, '怎么修：' + it.fix) : null)));
      }
      return h('div', { className: 'eng-env' },
        h('div', { className: 'eng-env-top' },
          h('div', { className: 'eng-env-sum' },
            S.phase === 'busy' ? '正在检查本机环境…'
              : (S.err ? ('检查失败：' + S.err)
                : (D ? (D.summary || chipText)
                     : '点右侧按钮检查本机是否装了工程模式需要的东西'))),
          h(EngStatusChip, { state: S.phase === 'busy' ? 'busy' : chipState, title: chipText }),
          // 【用户反馈 3】可放可收：默认收起，只有"有问题"才自动展开
          h('button', {
            className: 'eng-conn-btn tiny',
            type: 'button',
            title: S.expanded ? '收起明细' : '展开明细',
            onClick: function () { patch({ expanded: !S.expanded, userToggled: true }); }
          }, S.expanded ? '收起' : '展开'),
          h('button', {
            className: 'eng-conn-btn',
            type: 'button',
            disabled: S.phase === 'busy',
            title: '重新检查本机环境（Python / pywin32 / numpy / ezdxf / SW / CAD / 交付目录）',
            onClick: runCheck
          }, S.phase === 'busy' ? '检查中' : '重新检查')),

        (S.expanded === true) ? h('div', { className: 'eng-env-body' },
          // ── 交付目录（不再写死 桌面\test）─────────────────────────────
          h('div', { className: 'eng-env-note' },
            '交付目录：以前固定落在桌面 test，换台电脑就会在那台桌面凭空建一个 test。'
            + '现在可在这里指定；设置只在本机生效，换电脑自动忽略。'),
          h('div', { className: 'eng-path-row' },
            h('input', {
              className: 'eng-path-in',
              type: 'text',
              value: S.root,
              placeholder: 'C:\Users\你的用户名\Documents\dsh-out',
              onChange: function (ev) { patch({ root: ev.target.value, rootMsg: null }); }
            }),
            h('button', {
              className: 'eng-conn-btn tiny',
              type: 'button',
              disabled: S.rootSaving,
              onClick: saveRoot
            }, S.rootSaving ? '保存中' : '保存到本机')),
          S.rootMsg ? h('div', { className: 'eng-env-note' }, S.rootMsg) : null,

          rows.length ? h('div', { className: 'eng-env-list' }, rows) : null,

          h('div', { className: 'eng-env-acts' },
            h('button', {
              className: 'eng-conn-btn',
              type: 'button',
              disabled: S.promptBusy,
              title: '把本机实测结果写进一段提示词，交给一个新的工程模式对话去修',
              onClick: makePrompt
            }, S.promptBusy ? '生成中…' : '生成修复提示词'),
            // 【弹窗修复】给「设置提醒弹窗」一条确定性手动入口
            h('button', {
              className: 'eng-conn-btn tiny',
              type: 'button',
              title: '把「把最大递进深度与子智能体并行上限设为 999」的提醒弹出来',
              onClick: function () { showEngLimitReminder(); }
            }, '立即查看提醒')),

          S.prompt ? h('div', null,
            h('div', { className: 'eng-conn-log-hd' },
              h('span', {
                className: 'eng-conn-log-tg',
                onClick: function () { patch({ promptOpen: !S.promptOpen }); }
              }, (S.promptOpen ? '▾ ' : '▸ ') + '修复提示词（可原样发给新对话）'),
              h('button', {
                className: 'eng-conn-btn tiny',
                type: 'button',
                disabled: S.sent === 'sending',
                title: '新建一个「工程模式」会话，把这段提示词作为首轮发出去',
                onClick: sendPrompt
              }, S.sent === 'sending' ? '发送中'
                 : (S.sent === 'drafted' ? '✓ 已填入新会话'
                   : (S.sent === 'ok' ? '✓ 已发送' : '发给新对话')))),
            S.sent && S.sent.indexOf('err:') === 0
              ? h('div', { className: 'eng-conn-log-sent' }, '发送失败：' + S.sent.slice(4))
              : null,
            S.promptOpen ? h('pre', { className: 'eng-env-prompt' }, S.prompt) : null) : null
        ) : null
      );

    }

    /** 一个开关（自绘，不依赖官方组件库）。
     *
     * bare=true 时【只渲染开关本体】，标签由外层 .eng-row 提供 ——
     *   新版版式把开关放进子项行里，若仍渲染自带标签会出现重复文案。
     */
    function EngSwitch(props) {
      var on = !!props.checked;
      var toggle = h('button', {
        className: 'eng-sw' + (on ? ' on' : ''),
        type: 'button',
        role: 'switch',
        disabled: !!props.disabled,
        'aria-checked': on ? 'true' : 'false',
        'aria-label': props.label,
        title: props.label,
        onClick: function () { props.onChange(!on); }
      },
        h('span', { className: 'eng-sw-knob' }));
      if (props.bare) return toggle;
      return h('div', { className: 'eng-sw-row' },
        h('div', { className: 'eng-sw-txt' },
          h('div', { className: 'eng-sw-label' }, props.label),
          props.hint ? h('div', { className: 'eng-sw-hint' }, props.hint) : null),
        toggle);
    }



    /* ══════════════════════════════════════════════════════════════════
     * 【内存守卫】设置面板（并发上限 + 手动回收）
     * ══════════════════════════════════════════════════════════════════
     * 用户需求（原文）：
     *   「在多子代理并行中，会出现一堆子代理都在猛猛开的情况，导致出现"给
     *     测试者的电脑内存给干爆了"，这样子改，只能最多三个子代理开启，然后
     *     要避免内存干爆的情况，你看看可不可以搞一下啥类似的只清理系统运行
     *     内存但是不影响流程的正常使用的」。
     *
     * 这里只暴露两件事：
     *   · 并发上限（默认 3）：写 tools/mem_guard.json，宿主【当场】更新运行期
     *     覆盖，不必重启；范围 1..12（再大就等于没有闸门）。
     *   · 「立刻回收一次」：调 POST /mem-guard，走 EmptyWorkingSet ——
     *     只把工作集里的干净页换出，不杀进程、不中断任何屋子。
     * 阈值与间隔仍由 DSH_ENG_MEM_RECLAIM_PCT / _MS 控制，面板只读展示。
     */
    function EngMemGuardPanel(props) {
      var useState = React.useState;
      var useEffect = React.useEffect;
      // embedded（挂在「设计过程优化」子目录里）→ 默认展开明细，见上条注释。
      var st = useState({ open: !!props && props.embedded === true, loading: false, saving: false, err: null, saved: null, data: null, limit: 3 });
      var S = st[0];
      function patch(o) {
        st[1](function (p) {
          var n = {};
          for (var k in p) if (Object.prototype.hasOwnProperty.call(p, k)) n[k] = p[k];
          for (var k2 in o) if (Object.prototype.hasOwnProperty.call(o, k2)) n[k2] = o[k2];
          return n;
        });
      }
      var load = function () {
        patch({ loading: true, err: null });
        fetch('/dsh-engineering-ui/mem-guard')
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.ok) patch({ loading: false, data: j, limit: j.max_subagents });
            else patch({ loading: false, err: String((j && j.error) || '读取失败') });
          })
          .catch(function (e) { patch({ loading: false, err: String((e && e.message) || e) }); });
      };
      useEffect(function () { if (S.open && !S.data) load(); }, [S.open]);
      var save = function (next) {
        if (S.saving) return;
        patch({ saving: true, err: null, saved: null, limit: next });
        fetch('/dsh-engineering-ui/mem-guard', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ max_subagents: next }),
        })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.ok) patch({ saving: false, saved: '已保存（立刻生效）', limit: j.max_subagents });
            else patch({ saving: false, err: String((j && j.error) || '保存失败') });
          })
          .catch(function (e) { patch({ saving: false, err: String((e && e.message) || e) }); });
      };
      var reclaim = function () {
        patch({ loading: true, err: null, saved: null });
        fetch('/dsh-engineering-ui/mem-guard', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ force: true }),
        })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            var res = (j && j.result) || {};
            var what = res && res.skipped ? ('已跳过：' + res.skipped)
              : (res && res.ok ? ('回收完成：处理 ' + (res.reclaimed || 0) + ' 个进程')
                : ('回收失败：' + String((res && res.error) || (j && j.error) || '未知')));
            patch({ loading: false, saved: what });
            load();
          })
          .catch(function (e) { patch({ loading: false, err: String((e && e.message) || e) }); });
      };
      var mem = (S.data && S.data.memory) || null;
      var memText = (mem && mem.ok && typeof mem.load === 'number')
        ? (engIsEnglish() ? mem.load + '% (' + mem.free_mb + ' MB free of ' + mem.total_mb + ' MB)'
          : mem.load + '%（可用 ' + mem.free_mb + ' MB / 共 ' + mem.total_mb + ' MB）')
        : '读取中…';
      // ── 回收时机（用户要求原文）────────────────────────────────────────
      // 「这个清理内存是每三个子代理都干完了，然后主对话自己清理的」
      //   ⇒ 宿主侧只在【整批收工】后回收一次；这里如实显示"这批还在跑"，
      //     避免用户以为"刚 fork 就该清一次"。
      var batches = (S.data && Array.isArray(S.data.pending_batches)) ? S.data.pending_batches : [];
      var timing = batches.length
        ? (engIsEnglish() ? 'Active batches: ' + batches.length + '. Memory is reclaimed after each batch.'
          : '当前有 ' + batches.length + ' 批子代理在跑；整批收工后自动回收一次')
        : '当前没有待观察批次；整批收工后自动回收一次';
      var head = h('div', { className: 'eng-row sw' },
        h('div', { className: 'eng-row-txt' },
          h('div', { className: 'eng-row-label' }, '并行子代理上限'),
          h('div', { className: 'eng-row-hint' },
            engIsEnglish()
              ? 'Current limit: ' + S.limit + ' (default 3). Wait for a sub-agent to finish before starting another at the limit. DSH trims working sets when the batch ends and keeps processes running.'
              : '当前上限 ' + S.limit + ' 个（默认 3）。达到上限后，请等一个子代理完成再启动新的子代理。整批完成后自动回收工作集，保留进程。')),
        h('div', { className: 'eng-mc-ft' },
          h('button', {
            className: 'eng-conn-btn tiny', type: 'button',
            title: '内存占用超阈值时只调用 EmptyWorkingSet 回收工作集，不杀进程',
            onClick: function () { if (!S.loading) reclaim(); },
          }, S.loading ? '处理中…' : '立刻回收内存'),
          // embedded（挂在子目录里）时不再给「展开/收起」——
          //   外层子项行已经负责开合，这里再来一个按钮会让人以为有两层折叠。
          (props && props.embedded) ? null : h('button', {
            className: 'eng-conn-btn tiny', type: 'button',
            onClick: function () { patch({ open: !S.open }); },
          }, S.open ? '收起' : '展开')));
      var body = S.open ? h('div', null,
        h('div', { className: 'eng-mc-table' },
          h('div', { className: 'eng-mc-head' },
            h('span', { className: 'eng-mc-idx' }, '#'),
            h('span', { className: 'eng-mc-cell' }, '设定'),
            h('span', { className: 'eng-mc-cell' }, '说明')),
          h('div', { className: 'eng-mc-row' },
            h('span', { className: 'eng-mc-idx' }, '1'),
            h('span', { className: 'eng-mc-cell' }, '最多同时'),
            h('span', { className: 'eng-mc-cell' },
              h('select', {
                className: 'eng-mc-select',
                value: String(S.limit),
                disabled: S.saving,
                onChange: function (ev) { save(Number(ev.target.value) || 3); },
              }, [1, 2, 3, 4, 5, 6, 8, 10, 12].map(function (n) {
                return h('option', { key: 'n' + n, value: String(n) }, engIsEnglish() ? String(n) : n + ' 个');
              }))))),
        h('div', { className: 'eng-mc-ft' },
          h('span', { className: 'eng-row-hint' }, '内存：', memText),
          h('span', { className: 'eng-row-hint' },
            '回收阈值 ', (S.data && S.data.reclaim_threshold_pct) || '-', '% · ',
            '最小间隔 ', Math.round(((S.data && S.data.reclaim_interval_ms) || 0) / 1000) + 's'),
          h('span', { className: 'eng-row-hint' }, timing),
          S.saved ? h('span', { className: 'eng-mc-ok' }, '\u2713 ' + S.saved) : null,
          S.err ? h('span', { className: 'eng-mc-err' }, S.err) : null)) : null;
      return h(EngGroup, { title: '内存与并发', embedded: props && props.embedded }, head, body);
    }

    /* ══════════════════════════════════════════════════════════════════
     * 【模型自动接替】设置面板
     * ══════════════════════════════════════════════════════════════════
     * 用户需求：
     *   「第一个模型额度不够嘎了，第二个就立马接上，可以直接指定10个模型，
     *     但是一般是收起来那个表」
     *   「这我也看不到是啥模型啊，而且你起码给我一个可以有模型表的模型让我选择吧」
     *
     * 因此版式与交互：
     *   · 默认【收起】—— 一行摘要「A → B → C」+ 开关；
     *   · 点摘要行展开 10 行表格；
     *   · 每行 provider / model 都是【下拉选择】，选项来自宿主真实模型目录
     *     （/model-catalog → ctx.llm.listProviders + adapter.listModels），
     *     不再需要手打字符串；
     *   · 目录里没有的模型仍可切「手填」兜底；
     *   · 下拉的值是真实 provider/model，显示的是友好名。
     */
    function EngModelChainPanel(props) {
      var useState = React.useState;
      var st = useState({
        // ── 【2026-11-06 结构调整】embedded 模式下默认【展开】 ───────────────
        //   原来它自己是一个主栏目，"默认收起 + 点摘要行展开"是为了省版面；
        //   现在它挂在「设计过程优化」的子目录里，用户点开子项才挂载这个组件，
        //   再让它默认收起就成了"点两次才看得到内容"（实测体验很差）。
        loaded: false, enabled: false, autoResume: true, saving: false, dirty: false,
        models: [], open: !!props && props.embedded === true, saved: '', error: '',
        cat: null, catLoading: true, catError: '',
        manual: {},
        hostDefault: null, savedEnabled: false, savedCount: 0
      });
      var S = st[0], setS = st[1];
      function patch(part) {
        setS(function (prev) {
          var n = {};
          for (var k in prev) n[k] = prev[k];
          for (var k2 in part) n[k2] = part[k2];
          return n;
        });
      }
      // ── 【2026-10-30 改版】默认 3 个槽位，且【不限个数】 ─────────────────
      // 用户要求：「默认3个，然后后面给一个"+"，让他们自己加模型，
      //            不限制他们应该加多少个」。
      // 所以这里不再 slice(0,10)，只保证至少有 3 行可用。
      var MIN_SLOTS = 3;
      function padSlots(ms) {
        var a = Array.isArray(ms) ? ms.slice() : [];
        while (a.length < MIN_SLOTS) a.push({ provider: '', model: '' });
        return a;
      }
      function load() {
        fetch('/dsh-engineering-ui/model-chain')
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.ok) {
              patch({
                loaded: true, enabled: !!j.enabled, autoResume: j.autoResume !== false,
                models: padSlots(j.models), error: '', savedEnabled: !!j.enabled, savedCount: (j.models || []).length,
                hostDefault: j.host_default || null,
              });
            } else {
              patch({ models: padSlots([]), error: (j && j.error) || '读取失败' });
            }
          })
          .catch(function (e) {
            patch({ models: padSlots([]), error: String((e && e.message) || e) });
          });
      }
      function loadCatalog() {
        fetch('/dsh-engineering-ui/model-catalog')
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.ok) patch({ cat: j, catLoading: false, catError: '' });
            else patch({ catLoading: false, catError: (j && j.error) || '模型目录为空', cat: j || null });
          })
          .catch(function (e) {
            patch({ catLoading: false, catError: String((e && e.message) || e) });
          });
      }
      React.useEffect(function () { load(); loadCatalog(); }, []);
      function save(next) {
        if (!S.loaded || S.saving) return;
        var models = [];
        var seen = new Set();
        for (var i = 0; i < next.models.length; i++) {
          var row = next.models[i];
          var provider = String(row.provider || '').trim();
          var model = String(row.model || '').trim();
          if (!provider && !model) continue;
          if (!provider || !model) { patch({ error: '请补齐第 ' + (i + 1) + ' 行的提供商和模型。' }); return; }
          var key = provider + '\u0000' + model;
          if (seen.has(key)) { patch({ error: '第 ' + (i + 1) + ' 行与前面的备用模型重复。' }); return; }
          seen.add(key);
          models.push(Object.assign({}, row, { provider: provider, model: model }));
        }
        patch({ saving: true, saved: '', error: '' });
        fetch('/dsh-engineering-ui/model-chain', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: next.enabled, autoResume: next.autoResume, models: models })
        }).then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.ok) patch({ saved: '已保存', error: '', dirty: false, saving: false,
              enabled: !!j.enabled, autoResume: j.autoResume !== false,
              models: next.models.length ? S.models : padSlots([]), manual: next.models.length ? S.manual : {},
              savedEnabled: !!j.enabled, savedCount: j.models.length });
            else patch({ saving: false, saved: '', error: (j && j.error) || '保存失败' });
          })
          .catch(function (e) { patch({ saving: false, saved: '', error: String((e && e.message) || e) }); });
      }
      function setSlot(i, field, val) {
        var ms = S.models.slice();
        var cur = {};
        for (var k in (ms[i] || {})) cur[k] = ms[i][k];
        cur[field] = val;
        // 换 provider 后清空 model，避免出现"provider 与 model 不匹配"的脏组合
        if (field === 'provider') cur.model = '';
        if (field === 'provider' || field === 'model') {
          delete cur.reasoningEffort;
          delete cur.contextWindow;
        }
        var info = field === 'model' ? infoOf(cur.provider, cur.model) : null;
        if (info && info.contextWindow) cur.contextWindow = info.contextWindow;
        ms[i] = cur;
        patch({ models: ms, dirty: true, saved: '', error: '' });
      }
      function move(i, dir) {
        var j = i + dir;
        if (j < 0 || j >= S.models.length) return;
        var ms = S.models.slice();
        var t = ms[i]; ms[i] = ms[j]; ms[j] = t;
        var manual = Object.assign({}, S.manual);
        manual[i] = S.manual[j];
        manual[j] = S.manual[i];
        patch({ models: ms, manual: manual, dirty: true, saved: '', error: '' });
      }
      function toggleManual(i) {
        var m = {};
        for (var k in S.manual) m[k] = S.manual[k];
        m[i] = !m[i];
        patch({ manual: m });
      }
      /** 追加一个空槽位（"+" 按钮）。不限个数。 */
      function addSlot() {
        var ms = S.models.slice();
        ms.push({ provider: '', model: '' });
        patch({ models: ms, saved: '' });
      }
      /** 删除某一槽位（至少保留 1 行，避免界面空掉）。 */
      function removeSlot(i) {
        var ms = S.models.slice();
        if (ms.length <= 1) { ms[0] = { provider: '', model: '' }; }
        else { ms.splice(i, 1); }
        // 手动标记是按下标存的，删除后要整体重映射
        var nm = {};
        var k2 = 0;
        for (var k in S.manual) {
          var idx = parseInt(k, 10);
          if (idx === i) continue;
          nm[idx > i ? idx - 1 : idx] = S.manual[k];
        }
        patch({ models: ms, manual: nm, dirty: true, saved: '', error: '' });
      }
      /**
       * 清空全部备用模型。
       * 用户要求：「加一个清空，没填模型就是使用默认的，用户自己选择的模型即可」。
       * 清空后只留 3 个空槽位，保存即等于"关闭兜底"。
       */
      function clearAll() {
        save({ enabled: false, autoResume: S.autoResume, models: [] });
      }

      var groups = (S.cat && S.cat.groups) || [];
      var totalModels = (S.cat && S.cat.total) || 0;
      function modelsOf(pid) {
        for (var i = 0; i < groups.length; i++) {
          if (groups[i].id === pid) return groups[i].models || [];
        }
        return [];
      }
      /** 找某个 provider/model 在目录里的元信息（名字 / reasoning 档位）。 */
      function infoOf(pid, mid) {
        var ms = modelsOf(pid);
        for (var i = 0; i < ms.length; i++) {
          if (ms[i].id === mid) return ms[i];
        }
        return null;
      }
      /**
       * 显示名：与官方选择器口径一致 —— 优先用模型 name（如
       * "DeepSeek-V4.1-Flash"），拿不到才退回 id。
       * 用户反馈就是"看不到是啥模型"，所以这里绝不直接甩 id。
       */
      function displayName(pid, mid) {
        var it = infoOf(pid, mid);
        if (it && it.name) return String(it.name);
        // 目录里没有（链外/手填）→ 把 id 做轻度美化：连字符转驼峰首字母
        var s = String(mid || '');
        return s || '（未填）';
      }
      /** 思考档位显示名（×低/×中/×高 这类，取决于 provider 的 efforts）。 */
      function effortName(pid, mid, effortId) {
        if (!effortId) return '';
        var it = infoOf(pid, mid);
        var rs = it && it.reasoning;
        if (rs && Array.isArray(rs.efforts)) {
          for (var i = 0; i < rs.efforts.length; i++) {
            if (rs.efforts[i].id === effortId) return rs.efforts[i].name || effortId;
          }
        }
        return String(effortId);
      }
      function shortName(s, max) {
        var v = String(s || '');
        var n = max || 18;
        if (v.length > n) v = v.slice(0, n - 1) + '\u2026';
        return v;
      }
      var filled = S.models.filter(function (m) { return m && m.provider && m.model; });
      // 摘要：显示友好名（+ 档位），与图二那种"模型名 · 档位"一致
      var summary = filled.length
        ? filled.map(function (m) {
            var nm = shortName(displayName(m.provider, m.model), 20);
            var ef = effortName(m.provider, m.model, m.reasoningEffort);
            return ef ? (nm + ' \u00b7 ' + shortName(ef, 6)) : nm;
          }).join('  \u2192  ')
        : '请添加备用模型';

      var rows = S.models.map(function (m, i) {
        var isManual = !!S.manual[i];
        var pid = m.provider || '';
        var mids = modelsOf(pid);
        var knownPids = groups.map(function (g) { return g.id; });

        var provOpts = [];
        provOpts.push(h('option', { value: '', key: 'p' + i + '-empty' }, '— 选择 provider —'));
        if (pid && knownPids.indexOf(pid) < 0) {
          provOpts.push(h('option', { value: pid, key: 'p' + i + '-cur' }, pid + '（目录外）'));
        }
        groups.forEach(function (g) {
          // 显示 "CodeBuddy (腾讯) · 12" —— 让用户一眼看出是哪家、有几个模型
          var cnt = (g.models || []).length;
          var txt = (g.label || g.id) + (cnt ? (' \u00b7 ' + cnt) : '');
          provOpts.push(h('option', { value: g.id, key: 'p' + i + '-' + g.id }, txt));
        });

        var knownMids = mids.map(function (x) { return x.id; });
        var modelOpts = [];
        var noModelHint = !pid
          ? '— 先选 provider —'
          : (mids.length ? '— 选择模型 —' : '— 该 provider 无广告模型，请「手填」—');
        modelOpts.push(h('option', { value: '', key: 'm' + i + '-empty' }, noModelHint));
        if (m.model && knownMids.indexOf(m.model) < 0) {
          modelOpts.push(h('option', { value: m.model, key: 'm' + i + '-cur' }, m.model + '（目录外）'));
        }
        mids.forEach(function (mm) {
          // 与官方选择器一致：显示 model.name（没有 name 才退回 id）
          modelOpts.push(h('option', {
            value: mm.id, key: 'm' + i + '-' + mm.id, title: mm.id
          }, mm.name || mm.label || mm.id));
        });

        var provCell = isManual
          ? h('input', {
              className: 'eng-mc-in', value: pid,
              placeholder: i === 0 ? '如 raccoon' : '',
              onChange: function (e) { setSlot(i, 'provider', e.target.value); }
            })
          : h('select', {
              className: 'eng-mc-sel', value: pid,
              title: pid || '选择 provider',
              onChange: function (e) { setSlot(i, 'provider', e.target.value); }
            }, provOpts);

        var modelCell = isManual
          ? h('input', {
              className: 'eng-mc-in', value: m.model || '',
              placeholder: i === 0 ? '如 sn-sensenova-6-8-flash' : '',
              onChange: function (e) { setSlot(i, 'model', e.target.value); }
            })
          : h('select', {
              className: 'eng-mc-sel', value: m.model || '',
              disabled: !pid,
              title: m.model || '选择模型',
              onChange: function (e) { setSlot(i, 'model', e.target.value); }
            }, modelOpts);

        // ── 思考档位（对应官方选择器里的 "· Hi / · x0.11" 那一段）──────
        // 只有当该模型真的广告了 reasoning.efforts 才显示，否则留空。
        var minfo = infoOf(pid, m.model);
        var efforts = (minfo && minfo.reasoning && Array.isArray(minfo.reasoning.efforts))
          ? minfo.reasoning.efforts : [];
        var effortCell = h('span', { className: 'eng-mc-selwrap eng-mc-effort', 'aria-hidden': 'true' });
        if (!isManual && efforts.length) {
          var eOpts = [h('option', { value: '', key: 'e' + i + '-auto' },
            '默认' + (minfo.reasoning.defaultEffort ? ('(' + effortName(pid, m.model, minfo.reasoning.defaultEffort) + ')') : ''))];
          efforts.forEach(function (ef) {
            eOpts.push(h('option', { value: ef.id, key: 'e' + i + '-' + ef.id },
              ef.name || ef.id));
          });
          effortCell = h('span', { className: 'eng-mc-selwrap eng-mc-effort' },
            h('select', {
              className: 'eng-mc-sel', value: m.reasoningEffort || '',
              title: '思考档位（留空=模型默认）',
              onChange: function (e) { setSlot(i, 'reasoningEffort', e.target.value); }
            }, eOpts));
        }

        // -- 【2026-11-28】上下文窗口（可选）---------------------------------
        // 为什么要给用户填：换模型时若新模型窗口比当前会话还小，切过去必然
        //   报 "compaction still above threshold"（现场 trae/mimo-v2.6-flash
        //   40K vs 会话 50K+ 就是这样撞的）。填了这个数，插件会在切换【前】
        //   就跳过装不下的候选，而不是撞一次错再退回来。
        // 留空 = 未知，插件仍会尝试（保守但可用），只是可能白撞一次。
        var cwCell = h('span', { className: 'eng-mc-selwrap eng-mc-cw' },
          h('input', {
            className: 'eng-mc-sel', type: 'number', min: '1', step: '1',
            value: (m.contextWindow != null ? String(m.contextWindow) : ''),
            placeholder: '窗口',
            title: '上下文窗口（token）。留空=未知。填了就能避免切到装不下的小窗口模型',
            onChange: function (e) {
              var v = String(e.target.value || '').trim();
              setSlot(i, 'contextWindow', v === '' ? undefined : Number(v));
            },
          }));

        return h('div', { className: 'eng-mc-row', key: 'mc' + i },
          h('span', { className: 'eng-mc-idx' }, String(i + 1)),
          h('span', { className: 'eng-mc-selwrap' }, provCell),
          h('span', { className: 'eng-mc-selwrap' }, modelCell),
          effortCell,
          cwCell,
          h('span', { className: 'eng-mc-ops' },
            h('button', {
              className: 'eng-conn-btn tiny', type: 'button', disabled: i === 0,
              title: '上移', onClick: function () { move(i, -1); }
            }, '\u2191'),
            h('button', {
              className: 'eng-conn-btn tiny', type: 'button',
              disabled: i === S.models.length - 1,
              title: '下移', onClick: function () { move(i, 1); }
            }, '\u2193'),
            h('button', {
              className: 'eng-mc-manual', type: 'button',
              title: isManual ? '改回下拉选择' : '目录里没有？手动填写',
              onClick: function () { toggleManual(i); }
            }, isManual ? '下拉' : '手填'),
            // 删除本行（与"+"配对，形成自由增删；只有 1 行时置灰）
            h('button', {
              className: 'eng-mc-del', type: 'button',
              disabled: S.models.length <= 1,
              title: '删除这一行',
              onClick: function () { removeSlot(i); }
            }, '\u2715')));
      });

      var embedded = !!(props && props.embedded);
      var enabled = S.savedEnabled && S.savedCount > 0;
      return h(EngGroup, { title: '模型自动接管', embedded: embedded },
        h('div', { className: 'eng-mc-status' },
          h('span', { className: 'eng-chip ' + (enabled ? 'on' : 'off'), role: 'status' },
            !S.loaded ? (S.error ? '配置读取失败' : '正在读取配置…')
              : enabled ? (engIsEnglish() ? 'Enabled · Fallback models: ' + S.savedCount : '已启用 · ' + S.savedCount + ' 个备用模型')
              : S.savedEnabled ? '待配置备用模型' : '已关闭'),
          h('span', { className: 'eng-row-hint' }, '工程会话先使用所选模型，遇到限流、额度耗尽等故障时按优先级接管。'),
          !S.loaded && S.error ? h('button', { className: 'eng-conn-btn tiny', type: 'button', onClick: load }, '重新读取') : null),
        !embedded ? h('button', {
          className: 'eng-row clickable', type: 'button', 'aria-expanded': S.open,
          onClick: function () { patch({ open: !S.open }); }
        }, (S.open ? '▾ ' : '▸ ') + '备用模型 · ' + summary) : null,
        S.hostDefault ? h('div', { className: 'eng-mc-empty' },
          '宿主默认模型 · ', S.hostDefault.provider + ' / ' + S.hostDefault.model
            + (S.hostDefault.reasoningEffort ? ' · ' + S.hostDefault.reasoningEffort : '')) : null,
        S.open && S.catError ? h('div', { className: 'eng-mc-empty' },
          '模型目录读取失败 · 可手动填写提供商和模型') : null,
        S.open && S.loaded ? h('fieldset', {
          className: 'eng-mc-table eng-mc-controls', disabled: S.saving, 'aria-label': '自动接管配置',
        },
          h('div', { className: 'eng-mc-settings' },
            h('label', null, h('input', { type: 'checkbox', checked: S.enabled,
              onChange: function (e) { patch({ enabled: e.target.checked, dirty: true, saved: '' }); } }), '启用自动接管'),
            h('label', null, h('input', { type: 'checkbox', checked: S.autoResume, disabled: !S.enabled,
              onChange: function (e) { patch({ autoResume: e.target.checked, dirty: true, saved: '' }); } }), '接管后自动续跑')),
          h('div', { className: 'eng-mc-cover' },
            h('div', { className: 'eng-mc-head' },
              h('span', { className: 'eng-mc-idx', title: '优先级' }, '#'),
              h('span', { className: 'eng-mc-cell' }, '提供商'),
              h('span', { className: 'eng-mc-cell' }, '备用模型'),
              h('span', { className: 'eng-mc-cell eng-mc-effort' }, '思考档位'),
              h('span', { className: 'eng-mc-cell eng-mc-cw' }, '窗口 / tokens'),
              h('span', { className: 'eng-mc-ops' }, '')),
            rows),
          h('div', { className: 'eng-mc-addrow' },
            h('button', { className: 'eng-mc-add', type: 'button', disabled: S.models.length >= 100,
              onClick: addSlot }, '＋ 添加模型')),
          h('div', { className: 'eng-mc-ft' },
            h('button', { className: 'eng-conn-btn tiny', type: 'button', disabled: !S.dirty,
              onClick: function () { save(S); } }, S.saving ? '保存中…' : '保存配置'),
            h('button', { className: 'eng-conn-btn tiny', type: 'button', disabled: S.catLoading,
              onClick: function () { patch({ catLoading: true }); loadCatalog(); } },
            S.catLoading ? '读取中…' : '刷新目录'),
            h('button', { className: 'eng-conn-btn tiny alt', type: 'button',
              disabled: !S.savedCount && !S.dirty, onClick: clearAll }, '清空并关闭'),
            h('span', { className: 'eng-row-hint' },
              S.catLoading ? '正在读取模型目录…' : engIsEnglish() ? 'Available models: ' + totalModels : totalModels + ' 个可选模型'),
            S.saved ? h('span', { className: 'eng-mc-ok', role: 'status' }, '✓ ' + S.saved) : null,
            S.dirty ? h('span', { className: 'eng-row-hint' }, '有未保存的更改') : null)) : null,
        S.error ? h('p', { className: 'eng-mc-err', role: 'alert' }, S.error) : null);
    }
    /* ══════════════════════════════════════════════════════════════════
     * 工程模式专属插件页。页签、列表和计数共用同一组分类。
     * 数据：GET /dsh-engineering-ui/engineering-plugins（只读）。
     *   目录条目 + 磁盘上的真实安装态由宿主算好下发；浏览器不猜路径。
     *   ⚠️ 失败时必须说「目录读取失败」，绝不渲染空表假装「没有插件」
     *      —— 这是本仓库反复强调的那条：不可用 ≠ 没有。
     */
    var ENG_CATALOG_URL = '/dsh-engineering-ui/engineering-plugins';

    /** 目录里每条的分组标题（kind → 中文）。 */
    var ENG_CATALOG_GROUPS = [
      ['editable', '可更改的'],
      ['plugin', '专属插件'],
      ['engine', '引擎与工具链'],
      ['skill', '工程技能'],
    ];
    /** 安装态 → 文案（与服务端 status 一一对应）。 */
    var ENG_CATALOG_STATUS = {
      installed: '已安装',
      source: '仅在仓库',
      missing: '未找到',
    };
    var ENG_CATALOG_KIND = { plugin: '插件', engine: '引擎', skill: '技能' };

    // 本地编辑入口独立于只读安装目录，目录请求失败时也能打开。
    var ENG_CATALOG_EDIT = [
      {
        id: 'edit-workflow', kind: 'editable', alsoIn: 'engine', editable: true, key: 'workflow', icon: 'workflow',
        name: '流程安排设计',
        summary: '按任务类型设置仿真。',
        keywords: '直接画图 三视图 AI自主设计机械 多部件装配 直接建模 强度 疲劳 FEA Webots simulation CAD SW SOLIDWORKS drafting modeling fatigue',
      },
      {
        id: 'edit-process', kind: 'editable', editable: true, key: 'process', icon: 'sliders',
        name: '设计过程优化',
        summary: '模型自动接管、内存与并发、工程人设。',
        keywords: '备用模型 限流 工作集回收 并行上限 提示词 fallback prompt concurrency',
      },
    ];

    /** 搜索索引：名称 + 摘要 + 职责 + 落点 + 门禁 + 入口（全小写）。 */
    function engCatalogHaystack(e) {
      var parts = [e.name, e.summary, e.where, e.gate, e.entry, e.id, e.skill, e.pkg];
      if (Array.isArray(e.role)) parts = parts.concat(e.role);
      if (e.editable) parts.push(e.keywords, '可更改的');
      if (e.id === 'seven-stage') parts.push('专家卡');
      if (engIsEnglish()) parts = parts.concat(parts.map(engTranslateRaw));
      return parts.filter(function (x) { return x !== null && x !== undefined; })
        .join('\n').toLowerCase();
    }

    /**
     * 角色文本里的 **强调** 渲染为 <strong>。目录数据由宿主只读端点下发、
     * 可信；这里只做极简 token 化，不解析 HTML、不执行任何脚本。
     */
    function engCatalogInline(text) {
      var s = String(text == null ? '' : text);
      if (s.indexOf('**') < 0) return s;
      var parts = s.split('**');
      return parts.map(function (part, i) {
        return i % 2 === 1 ? h('strong', { key: 'em-' + i }, part) : part;
      });
    }

    /** 写剪贴板：优先 navigator.clipboard，失败回退 execCommand('copy')。 */
    function engCatalogCopy(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return engCatalogCopyFallback(text); });
        }
      } catch (e) { /* fallthrough */ }
      return Promise.resolve(engCatalogCopyFallback(text));
    }
    function engCatalogCopyFallback(text) {
      try {
        if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') return false;
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try { ok = typeof document.execCommand === 'function' && document.execCommand('copy'); } catch (e2) { ok = false; }
        if (ta.parentNode && typeof ta.parentNode.removeChild === 'function') ta.parentNode.removeChild(ta);
        return ok;
      } catch (e) { return false; }
    }

    /**
     * 左栏「工程模式专属插件页」行的图标。
     * 官方 PanelIcon 把这个渲染结果【直接】放进 glyph 槽，所以必须返回 svg
     *   本身，不能再包 span（包了会变成行盒基线，图标被抬高一截 ——
     *   见 ui-schedule/TaskManagerIcon.tsx 的注释）。
     * @param props 侧栏给的 { size, active }
     */
    function EngCatalogPanelIcon(props) {
      var size = props && typeof props.size === 'number' && props.size > 0 ? props.size : 16;
      // 拼图块：一眼能和「插件」区分开（那边也是拼图/方块系），所以这里用
      //   「方块 + 中心齿轮」的组合，读作「工程件」。
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size,
        'aria-hidden': true, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.35, strokeLinejoin: 'round', strokeLinecap: 'round',
      },
        h('path', { d: 'M2.4 4.6 8 1.8l5.6 2.8v6.8L8 14.2l-5.6-2.8z' }),
        h('circle', { cx: 8, cy: 8, r: 1.9 }),
        h('path', { d: 'M8 5.1v1.2M8 9.7v1.2M5.2 6.6l1 .6M9.8 8.8l1 .6M10.8 6.6l-1 .6M6.2 8.8l-1 .6' }));
    }

    /** 条目图标：用 SVG 画，避免依赖任何未声明的图标包。 */
    function EngCatalogGlyph(props) {
      var kind = props && props.kind ? String(props.kind) : 'plugin';
      var gs = props && typeof props.size === 'number' && props.size > 0 ? props.size : 16;
      var common = { viewBox: '0 0 16 16', width: gs, height: gs, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
        strokeLinejoin: 'round', strokeLinecap: 'round' };
      if (kind === 'sliders' || kind === 'workflow' || kind === 'caret') {
        return EngCatalogIcon({ name: kind, size: gs });
      }
      if (kind === 'skill') {
        return h('svg', common,
          h('path', { d: 'M3 3.2h4.2c.7 0 1.3.6 1.3 1.3v8.3c0-.7-.6-1.3-1.3-1.3H3z' }),
          h('path', { d: 'M13 3.2H8.8c-.7 0-1.3.6-1.3 1.3v8.3c0-.7.6-1.3 1.3-1.3H13z' }));
      }
      if (kind === 'engine') {
        return h('svg', common,
          h('circle', { cx: 8, cy: 8, r: 2.2 }),
          h('path', { d: 'M8 1.9v1.9M8 12.2v1.9M1.9 8h1.9M12.2 8h1.9M3.7 3.7l1.3 1.3M11 11l1.3 1.3M12.3 3.7L11 5M5 11l-1.3 1.3' }));
      }
      return h('svg', common,
        h('path', { d: 'M6.2 2.6h3.6v1.9a1.2 1.2 0 0 0 2.4 0V2.6h1.2v3.6h-1.9a1.2 1.2 0 0 0 0 2.4h1.9v4.8H8.6v-1.9a1.2 1.2 0 0 0-2.4 0v1.9H2.6V8.6h1.9a1.2 1.2 0 0 0 0-2.4H2.6V2.6z' }));
    }

    /** 小型内联图标集（16px 线框，跟随 currentColor）。 */
    function EngCatalogIcon(props) {
      var name = props && props.name ? String(props.name) : '';
      var size = props && props.size ? Number(props.size) : 16;
      var common = { viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.45,
        strokeLinejoin: 'round', strokeLinecap: 'round' };
      switch (name) {
        case 'refresh':
          return h('svg', common,
            h('path', { d: 'M13.4 8a5.4 5.4 0 1 1-1.58-3.82' }),
            h('path', { d: 'M13.5 2.6v2.9h-2.9' }));
        case 'search':
          return h('svg', common, h('circle', { cx: 7, cy: 7, r: 3.9 }), h('path', { d: 'm10.2 10.2 3 3' }));
        case 'gate':
          return h('svg', common,
            h('path', { d: 'M8 1.8 13 3.8v4c0 3.1-2.05 5.25-5 6.4-2.95-1.15-5-3.3-5-6.4v-4z' }),
            h('path', { d: 'm5.7 8 1.6 1.6 3-3.1' }));
        case 'pin':
          return h('svg', common,
            h('path', { d: 'M8 14s4.2-3.7 4.2-7.1a4.2 4.2 0 1 0-8.4 0C3.8 10.3 8 14 8 14z' }),
            h('circle', { cx: 8, cy: 6.9, r: 1.45 }));
        case 'bolt':
          return h('svg', common, h('path', { d: 'M8.9 1.8 3.6 9h3.7l-.5 5.2L12.4 7H8.6z' }));
        case 'copy':
          return h('svg', common,
            h('rect', { x: 5.4, y: 5.4, width: 7.6, height: 7.6, rx: 1.6 }),
            h('path', { d: 'M10.6 5.4V4.2a1.4 1.4 0 0 0-1.4-1.4H4.2a1.4 1.4 0 0 0-1.4 1.4v5a1.4 1.4 0 0 0 1.4 1.4h1.2' }));
        case 'check':
          return h('svg', common, h('path', { d: 'm3.2 8.3 3.1 3.1 6.5-6.8' }));
        case 'lock':
          return h('svg', common,
            h('rect', { x: 3.2, y: 7, width: 9.6, height: 6.8, rx: 1.6 }),
            h('path', { d: 'M5.3 7V5.1a2.7 2.7 0 0 1 5.4 0V7' }));
        case 'arrow':
          return h('svg', common, h('path', { d: 'M3 8h10M9.2 4.2 13 8l-3.8 3.8' }));
        case 'left':
          return h('svg', common, h('path', { d: 'M9.5 3.5 5 8l4.5 4.5' }));
        case 'right':
          return h('svg', common, h('path', { d: 'M6.5 3.5 11 8l-4.5 4.5' }));
        case 'inbox':
          return h('svg', common,
            h('path', { d: 'M2 9.2 3.8 3.5h8.4L14 9.2v3.3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z' }),
            h('path', { d: 'M2 9.2h3.4l.7 1.5h3.8l.7-1.5H14' }));
        case 'layers':
          return h('svg', common,
            h('path', { d: 'm8 2.2 5.6 2.9L8 8 2.4 5.1z' }),
            h('path', { d: 'm2.6 7.9 5.4 2.8 5.4-2.8M2.6 10.6 8 13.4l5.4-2.8' }));
        case 'book':
          return h('svg', common,
            h('path', { d: 'M2.4 3.2c1.9-.5 3.8-.2 5.6.9 1.8-1.1 3.7-1.4 5.6-.9v9.3c-1.9-.5-3.8-.2-5.6.9-1.8-1.1-3.7-1.4-5.6-.9z' }),
            h('path', { d: 'M8 4.1v9.3' }));
        // 可更改项目的图标
        case 'sliders':
          return h('svg', common,
            h('path', { d: 'M2.4 4.6h6.2M11.4 4.6h2.2M2.4 8h1.8M6.8 8h6.8M2.4 11.4h6.8M11.8 11.4h1.8' }),
            h('circle', { cx: 10, cy: 4.6, r: 1.4 }),
            h('circle', { cx: 5.4, cy: 8, r: 1.4 }),
            h('circle', { cx: 10.4, cy: 11.4, r: 1.4 }));
        case 'workflow':
          return h('svg', common,
            h('rect', { x: 1.5, y: 2, width: 5, height: 4, rx: 1 }),
            h('rect', { x: 9.5, y: 10, width: 5, height: 4, rx: 1 }),
            h('path', { d: 'M4 6v4a2 2 0 0 0 2 2h3.5M8 4h2a2 2 0 0 1 2 2v2' }));
        case 'caret':
          return h('svg', common, h('path', { d: 'M6 3.4 10.8 8 6 12.6' }));
        default:
          return null;
      }
    }

    /** 匹配条目图标名：可更改设置项按 key 取专属图标，其余按 kind。 */
    function engCatalogEntryGlyphName(e) {
      return e && e.editable ? String(e.icon || e.key || 'engine') : String((e && e.kind) || 'plugin');
    }

    /** 蓝色「可更改」标：目录左栏名字后面与右栏标题后面共用同一个渲染。 */
    function EngCatalogEditableTag(props) {
      return h('span', {
        className: 'eng-cat-edit-tag' + (props && props.badge ? ' as-badge' : ''),
        title: (props && props.title) || '可更改的项目',
      }, '可更改');
    }

    var ENG_SIMULATION_MODES = [
      { id: '1', name: '直接画图型任务', hint: '将 CAD 三视图转为 CAD 图纸或 SOLIDWORKS 模型。' },
      { id: '2', name: 'AI自主设计机械任务', hint: '由 AI 设计机械结构，原称「多部件装配」。' },
      { id: '3', name: '完备方案下的直接建模任务', hint: '主会话按方案分工，子代理在 SOLIDWORKS 中建模。' },
    ];
    // 两个目录入口和刷新后的页面都要等上次保存完成，再读取宿主的实际值。
    var simulationWrite = Promise.resolve();
    async function simulationSettings(id, enabled) {
      var error = id ? '保存失败，请重试或刷新确认。' : '无法读取仿真设置。';
      try {
        var res = await fetch('/dsh-engineering-ui/settings', id ? {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: 'simulation_by_mode', value: { [id]: enabled } }),
        } : { cache: 'no-store' });
        var data = await res.json();
        var modes = data && data.simulation_by_mode;
        if (res.ok && data && data.ok === true && modes && !Array.isArray(modes) &&
            ENG_SIMULATION_MODES.every(function (mode) { return typeof modes[mode.id] === 'boolean'; }) &&
            (!id || modes[id] === enabled)) return { modes: modes };
        if (data && ((data.ok && !modes) || (Array.isArray(data.allowed) && !data.allowed.includes('simulation_by_mode')))) {
          error = '请完全退出并重新打开 DSH，加载仿真设置。';
        }
      } catch (_) { /* 连接中断或响应无效，保留上次确认的值。 */ }
      return { error: error };
    }

    function EngSimulationSettings(props) {
      var state = useState(null);
      var report = state[0], setReport = state[1];
      var status = useState({});
      useEffect(function () {
        var alive = true;
        simulationWrite.then(function () { return simulationSettings(); }).then(function (result) {
          if (alive) setReport(result);
        });
        return function () { alive = false; };
      }, []);
      function save(id, enabled) {
        function mark(value) {
          status[1](function (prev) { return Object.assign({}, prev, { [id]: value }); });
        }
        mark({ saving: true });
        simulationWrite = simulationWrite.then(function () { return simulationSettings(id, enabled); }).then(function (result) {
          if (result.modes) setReport(result);
          mark(result.error ? { error: result.error } : { saved: true });
        });
      }
      if (!report) return h('div', { className: 'eng-cat-manage-s', role: 'status' }, '加载中…');
      if (report.error) return h('div', { className: 'eng-cat-card' },
        h('div', { className: 'eng-sim-error', role: 'alert' }, report.error),
        h('button', { type: 'button', className: 'eng-cat-state-btn', onClick: props.onReload }, '重试'));
      return h(React.Fragment, null,
        h('div', null,
          h('h3', { className: 'eng-cat-sec-h' }, '任务仿真'),
          h('div', { className: 'eng-cat-manage-s' }, '更改从下一个新任务生效，当前任务不受影响。')),
        h('div', { className: 'eng-cat-manage-card', role: 'group', 'aria-label': '任务仿真' },
          ENG_SIMULATION_MODES.map(function (mode) {
            var id = mode.id, on = report.modes[id], row = status[0][id] || {};
            return h('div', { className: 'eng-sim-row', key: id, 'data-mode': id },
              h('span', { className: 'eng-cat-role-idx', 'aria-hidden': true }, '0' + id),
              h('div', { className: 'eng-cat-manage-txt' },
                h('span', { className: 'eng-cat-manage-t' }, mode.name),
                h('span', { className: 'eng-cat-manage-s' }, mode.hint),
                row.error ? h('span', { className: 'eng-sim-error', role: 'alert' }, row.error) : null),
              h('span', { className: 'eng-sim-state' + (row.saved ? ' saved' : on ? ' on' : ''), role: 'status' },
                row.saving ? '保存中…' : row.saved ? '已保存' : on ? '已开启' : '已关闭'),
              h(EngSwitch, { bare: true, checked: on, disabled: row.saving, label: mode.name,
                onChange: function (next) { save(id, next); } }));
          })),
        h('div', { className: 'eng-cat-card' },
          h('div', { className: 'eng-cat-card-head' },
            h('span', { className: 'eng-cat-card-ico', 'aria-hidden': true }, h(EngCatalogIcon, { name: 'gate', size: 15 })),
            h('h3', { className: 'eng-cat-sec-h' }, '校核顺序')),
          h('div', { className: 'eng-cat-manage-s' }, '开启仿真后，先进行有限元分析（FEA）和疲劳校核。'),
          h('div', { className: 'eng-cat-manage-s' }, '只有仍需验证运动或碰撞，且任务记录允许时，才会考虑 Webots。其结果不能覆盖强度或疲劳校核失败的结论。')));
    }

    /** 流程安排设计在两个分类中复用同一页，设计过程优化包含工程人设。 */
    function EngCatalogEditableDetail(props) {
      var e = props.entry;
      var openSt = useState({ model: true, mem: true, persona: true });
      // 折叠时保留组件和未保存的输入。
      function section(id, title, summary, panel) {
        var open = openSt[0][id];
        return h('section', { className: 'eng-cat-manage-sec' + (open ? ' open' : ''), 'aria-label': title },
          h('button', {
            type: 'button', className: 'eng-cat-manage-toggle', 'aria-expanded': open ? 'true' : 'false',
            onClick: function () {
              openSt[1](function (prev) { return Object.assign({}, prev, { [id]: !prev[id] }); });
            },
          },
            h('span', { className: 'eng-cat-manage-caret', 'aria-hidden': true }, h(EngCatalogIcon, { name: 'caret', size: 14 })),
            h('span', { className: 'eng-cat-manage-txt' },
              h('span', { className: 'eng-cat-manage-t' }, title),
              open ? null : h('span', { className: 'eng-cat-manage-s' }, summary))),
          h('div', { className: 'eng-cat-manage-body', hidden: !open }, panel));
      }
      return h('div', { className: 'eng-cat-detail eng-cat-manage', 'data-entry': e.id },
        h('div', { className: 'eng-cat-title-row' },
          h('h2', { className: 'eng-cat-dt' }, e.name),
          h(EngCatalogEditableTag, { badge: true, title: '可直接在这里修改并保存' })),
        e.key === 'workflow' ? h(EngSimulationSettings, { key: props.reloadSeq, onReload: props.onReload }) :
        h('div', { className: 'eng-cat-manage-card', role: 'group', 'aria-label': '设计过程优化可更改项' },
          section('model', '模型自动接管', '额度/限流耗尽时按列表顺序换下一个模型（含子代理）。', h(EngModelChainPanel, { embedded: true })),
          section('mem', '内存与并发', '并行子代理上限（默认 3）+ 只回收工作集、不杀进程。', h(EngMemGuardPanel, { embedded: true })),
          section('persona', '工程人设', '设置工程模式使用的提示词。', h(EngPersonaEditor, {}))));
    }
    /**
     * 一条目录的详情（右侧）。
     * entry 为目录条目（含服务端补的 installed/version/path）。
     * 纯展示组件，可在测试 / 外部复用里不带 hooks 直接调用。
     */
    function EngCatalogDetail(props) {
      var e = props && props.entry ? props.entry : null;
      var stages = Array.isArray(props && props.stages) ? props.stages : [];
      var copiedKey = props && typeof props.copiedKey === 'string' ? props.copiedKey : '';
      var onCopy = props && typeof props.onCopy === 'function' ? props.onCopy : null;
      if (!e) {
        return h('div', { className: 'eng-cat-detail' },
          h('div', { className: 'eng-cat-detail-empty' },
            h('span', { className: 'eng-cat-empty-ico' }, h(EngCatalogIcon, { name: 'inbox', size: 20 })),
            h('p', { className: 'eng-cat-empty' }, '左侧选一个插件，这里显示它干什么、在哪一步起作用。')));
      }
      var kind = e.kind ? String(e.kind) : 'plugin';
      var kindLabel = ENG_CATALOG_KIND[kind] || kind;
      var status = String(e.status || 'missing');
      var statusLabel = ENG_CATALOG_STATUS[status] || status;
      var stageId = e.stage ? String(e.stage) : '';
      var stageLabel = '';
      for (var si = 0; si < stages.length; si++) {
        if (String(stages[si].id) === stageId) stageLabel = String(stages[si].label || stageId);
      }
      var isAll = stageId === 'all';
      var stageChips = e.stepRange ? h('p', { className: 'eng-cat-p' }, e.stepDescription) : stages.length
        ? h('ol', { className: 'eng-cat-stages', 'aria-label': '七阶段流程定位' }, stages.map(function (s, idx) {
            var on = isAll || stageId === String(s.id);
            return h('li', {
              key: 'st-' + s.id,
              className: 'eng-cat-stage' + (on ? ' on' : '') + (isAll ? ' all' : ''),
              title: s.hint || '',
              'aria-current': (on && !isAll) ? 'step' : undefined,
              'data-stage': String(s.id),
            },
              h('span', { className: 'eng-cat-stage-idx', 'aria-hidden': true }, '0' + (idx + 1)),
              h('span', { className: 'eng-cat-stage-name' }, String(s.label || s.id)));
          }))
        : h('p', { className: 'eng-cat-p' }, '贯穿全程');
      var flowNote = e.stepRange ? '工程设计分析' : isAll
        ? '贯穿全程 · 七阶段都参与'
        : (stageLabel ? engTranslateRaw('本项主要作用于 ') + engTranslateRaw(stageLabel) : '');
      var role = Array.isArray(e.role) ? e.role : (e.role ? [String(e.role)] : []);
      var gateText = String(e.gate || '—');
      var gateLabel = gateText.replace(/^—+$/, '');
      var hasGate = gateLabel !== '' && gateLabel.indexOf('—') !== 0;
      var whereText = String(e.where || '—');
      var entryText = String(e.entry || '—');
      var pathText = String(e.path || e.sourcePath || '—');
      var docsText = e.docsPath ? String(e.docsPath) : '';
      var copyBtn = function (key, label) {
        if (!onCopy) return null;
        var done = copiedKey === key;
        return h('button', {
          key: 'cp-' + key,
          type: 'button',
          className: 'eng-cat-copy' + (done ? ' copied' : ''),
          onClick: function () { onCopy(key, label); },
          'aria-label': '复制' + label,
        },
          h(EngCatalogIcon, { name: done ? 'check' : 'copy', size: 12 }),
          done ? '已复制' : '复制');
      };
      return h('div', { className: 'eng-cat-detail', 'data-entry': String(e.id || '') },
        h('div', { className: 'eng-cat-hero' },
          h('span', { className: 'eng-cat-hero-ico k-' + kind }, h(EngCatalogGlyph, { kind: kind, size: 24 })),
          h('div', { className: 'eng-cat-hero-body' },
            h('div', { className: 'eng-cat-title-row' },
              h('h2', { className: 'eng-cat-dt' }, String(e.name || e.id || '')),
              h('span', { className: 'eng-cat-badges' },
                h('span', { className: 'eng-cat-tag status-' + status },
                  h('span', { className: 'eng-cat-dot ' + status, 'aria-hidden': true }),
                  engTranslateRaw(statusLabel) + (e.version ? ' · v' + e.version : '')),
                h('span', { className: 'eng-cat-tag k-' + kind }, kindLabel),
                stageId
                  ? h('span', { className: 'eng-cat-tag stage' }, e.stepRange || (isAll ? '贯穿全程' : engTranslateRaw('阶段：') + engTranslateRaw(stageLabel || stageId)))
                  : null)),
            e.summary ? h('p', { className: 'eng-cat-ds' }, String(e.summary)) : null)),

        h('section', { className: 'eng-cat-flow', 'aria-label': '在流程里的位置' },
          h('div', { className: 'eng-cat-sec-row' },
            h('h3', { className: 'eng-cat-sec-h' }, '在流程里的位置'),
            flowNote ? h('span', { className: 'eng-cat-flow-note' }, flowNote) : null),
          stageChips),

        h('div', { className: 'eng-cat-cols' },
          h('section', { className: 'eng-cat-card eng-cat-role-card', 'aria-label': '它做什么' },
            h('div', { className: 'eng-cat-card-head' },
              h('span', { className: 'eng-cat-card-ico' }, h(EngCatalogIcon, { name: 'bolt', size: 15 })),
              h('h3', { className: 'eng-cat-sec-h' }, '它做什么')),
            role.length
              ? h('div', { className: 'eng-cat-role-list' }, role.map(function (line, i) {
                  return h('div', { key: 'r-' + i, className: 'eng-cat-role' },
                    h('span', { className: 'eng-cat-role-idx', 'aria-hidden': true }, '0' + (i + 1)),
                    h('p', { className: 'eng-cat-p' }, engCatalogInline(line)));
                }))
              : h('p', { className: 'eng-cat-p' }, '（暂无说明）')),

          h('div', { className: 'eng-cat-side' },
            h('section', { className: 'eng-cat-card eng-cat-gate' + (hasGate ? ' armed' : ''), 'aria-label': '它守的门' },
              h('div', { className: 'eng-cat-card-kicker' },
                h('span', { className: 'eng-cat-mini' }, h(EngCatalogIcon, { name: hasGate ? 'gate' : 'arrow', size: 14 })),
                h('h3', { className: 'eng-cat-kicker-h' }, '它守的门')),
              h('p', { className: 'eng-cat-p' }, gateText)),
            h('section', { className: 'eng-cat-card eng-cat-where', 'aria-label': '在哪能看到它' },
              h('div', { className: 'eng-cat-card-kicker' },
                h('span', { className: 'eng-cat-mini' }, h(EngCatalogIcon, { name: 'pin', size: 14 })),
                h('h3', { className: 'eng-cat-kicker-h' }, '在哪能看到它')),
              h('p', { className: 'eng-cat-p' }, whereText)))),

        h('section', { className: 'eng-cat-tech', 'aria-label': '技术信息' },
          h('div', { className: 'eng-cat-sec-row' },
            h('span', { className: 'eng-cat-mini', style: { color: 'var(--cat-text-3)' } }, h(EngCatalogIcon, { name: 'layers', size: 14 })),
            h('h3', { className: 'eng-cat-sec-h' }, '技术信息')),
          h('dl', { className: 'eng-cat-tech-list' },
            h('div', { className: 'eng-cat-tech-row' },
              h('dt', null, '入口'), h('dd', null, entryText), copyBtn('entry', '入口')),
            h('div', { className: 'eng-cat-tech-row' },
              h('dt', null, '路径'), h('dd', null, pathText), copyBtn('path', '路径')),
            docsText
              ? h('div', { className: 'eng-cat-tech-row' },
                  h('dt', null, '说明文档'), h('dd', null, docsText), copyBtn('docs', '说明文档路径'))
              : null)),

        h('div', { className: 'eng-cat-foot' },
          h(EngCatalogIcon, { name: 'lock', size: 13 }),
          h('span', null, '只读目录 · 仅展示工程模式随附的插件、引擎与技能，不会安装、卸载或修改配置')));
    }

    // 预取和挂载共享请求。只缓存成功的目录，刷新期间保留上一份完整快照。
    var engCatalogCache = { data: null, fetchedAt: 0 };
    var engCatalogInflight = null;

    /** 拉取目录（只读端点）：成功才写入模块缓存，失败不污染旧快照。 */
    function fetchEngineeringCatalog() {
      if (engCatalogInflight) return engCatalogInflight;
      if (typeof fetch !== 'function') {
        return Promise.reject(new Error('当前环境没有 fetch，无法读取插件目录'));
      }
      var p = fetch(ENG_CATALOG_URL, { cache: 'no-store' })
        .then(function (r) {
          // ⚠️ 404 必须单独说清楚：宿主半是【进程级】的，插件代码更新后
          //   没重启 DSH 就是这个症状。若在这里直接 r.json()，会抛
          //   "Unexpected token '<'"（404 返回的是 HTML），用户根本看不懂。
          if (r.status === 404) {
            var e404 = new Error('宿主未加载该端点（404）');
            e404.code = 'HOST_NOT_RELOADED';
            throw e404;
          }
          if (!r.ok) {
            var eHttp = new Error('宿主返回 HTTP ' + r.status);
            eHttp.code = 'HTTP_' + r.status;
            throw eHttp;
          }
          return r.json();
        })
        .then(function (j) {
          if (j && j.ok === true && Array.isArray(j.entries)) {
            engCatalogCache = { data: j, fetchedAt: Date.now() };
            return j;
          }
          // 宿主如实降级：绝不把「读不到」渲染成「没有插件」。
          var eBad = new Error(String((j && (j.error || j.code)) || '插件目录不可用'));
          eBad.code = (j && j.code) || '';
          throw eBad;
        })
        .then(function (j) { engCatalogInflight = null; return j; },
          function (err) { engCatalogInflight = null; throw err; });
      engCatalogInflight = p;
      return p;
    }

    /** 后台预取：不阻塞、不抛错（无 fetch 的测试环境/离线时静默失败）。 */
    function prefetchEngineeringCatalog() {
      try {
        var p = fetchEngineeringCatalog();
        if (p && typeof p.catch === 'function') p.catch(function () {});
        return p;
      } catch (e) { /* 预取失败不影响其他功能，点开面板时会重试并显示失败原因 */ }
      return null;
    }

    /**
     * 左栏「工程模式专属插件页」整页（v2）。
     * hooks 必须写在任何早退分支之前（本仓库踩过两次：hook 数量跳变 →
     *   整个面板被 React 卸掉）。
     * 交互：类型筛选 + 搜索（标题/摘要/职责/落点/门禁/入口），纯前端过滤；
     *   选中条目被筛掉时自动展示当前可见的第一条（不写回 picked，
     *   清空搜索后仍回到用户原来选中的那条）。数据只来自只读端点。
     */
    function EngPluginCatalog(props) {
      // 初始 state 优先取模块级缓存快照：预取已完成时首帧就是完整目录；
      //   没有缓存才是 loading（首次打开），有缓存后的刷新保留旧快照不闪回。
      var st = useState(function () {
        var c = engCatalogCache.data;
        return c
          ? { stage: 'ready', data: c, err: '', code: '', refreshing: true }
          : { stage: 'loading', data: null, err: '', code: '', refreshing: false };
      });
      var S = st[0];
      var setS = st[1];
      var pickSt = useState('');
      var picked = pickSt[0];
      var setPicked = pickSt[1];
      var selSt = useState(0);
      var reloadSeq = selSt[0];
      function reload() { selSt[1](function (n) { return n + 1; }); }
      var fSt = useState(ENG_CATALOG_GROUPS[0][0]);
      var filter = fSt[0];
      var setFilter = fSt[1];
      var qSt = useState('');
      var query = qSt[0];
      var setQuery = qSt[1];
      var cpSt = useState('');
      var copiedKey = cpSt[0];
      var setCopiedKey = cpSt[1];
      var detailRef = useRef(null);
      var listRef = useRef(null);
      var copyTimer = useRef(null);
      var t = useEngLocale();
      useEffect(function () {
        return function () { if (copyTimer.current) clearTimeout(copyTimer.current); };
      }, []);
      // 列表回到顶部：首次数据到达、切换类型筛选或改搜索词时（选中项变化不重置，
      //   避免用户滚动目录点击某条时列表突然跳回顶部）。
      useEffect(function () {
        if (listRef.current) listRef.current.scrollTop = 0;
      }, [S.stage, filter, query]);

      useEffect(function () {
        var alive = true;
        // 刷新期间保留已有快照（缓存或上次成功的数据），只把 refreshing 置真。
        setS(function (prev) {
          var keep = prev.data || engCatalogCache.data || null;
          return { stage: keep ? 'ready' : 'loading', data: keep, err: '', code: '', refreshing: !!keep };
        });
        fetchEngineeringCatalog()
          .then(function (j) {
            if (!alive) return;
            setS({ stage: 'ready', data: j, err: '', code: '', refreshing: false });
          })
          .catch(function (err) {
            if (!alive) return;
            var code = (err && err.code) || '';
            var msg = String((err && err.message) || err);
            // 有旧快照时后台刷新失败不把整页打成失败态（继续显示上次完整目录，
            //   由刷新按钮可重试）；只有从未拿到过目录才显示失败页与降级说明。
            setS(function (prev) {
              if (prev.data) return { stage: 'ready', data: prev.data, err: msg, code: code, refreshing: false };
              return { stage: 'failed', data: null, err: msg, code: code, refreshing: false };
            });
          });
        return function () { alive = false; };
      }, [reloadSeq]);

      var data = S.data || {};
      var serverEntries = Array.isArray(data.entries) ? data.entries : [];
      var stages = Array.isArray(data.stages) ? data.stages : [];
      var sum = data.summary || {};
      var catalogReady = S.stage === 'ready';
      // 同一条目可以有多个入口。总数按条目计，页签按各自可见的入口计。
      var entries = ENG_CATALOG_EDIT.concat(serverEntries);
      var groups = ENG_CATALOG_GROUPS.map(function (pair) {
        return { key: pair[0], name: pair[1], items: entries.filter(function (e) {
          return e.kind === pair[0] || e.alsoIn === pair[0];
        }) };
      });
      var category = groups.find(function (g) { return g.key === filter; });
      var installedCount = Number(sum.installed) || 0;
      var terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      var visible = category.items.filter(function (e) {
        if (!terms.length) return true;
        var hay = engCatalogHaystack(e);
        return terms.every(function (term) { return hay.indexOf(term) !== -1; });
      });
      var cardsId = 'seven-stage/expert-cards';
      var selectedId = picked === cardsId ? 'seven-stage' : picked;
      var current = visible.find(function (e) { return e.id === selectedId; }) || visible[0];
      var showCards = picked === cardsId && current && current.id === 'seven-stage';
      var loading = S.stage === 'loading' || !!S.refreshing;

      var doCopy = function (key, label, text) {
        engCatalogCopy(text).then(function (ok) {
          if (!ok) return;
          setCopiedKey(key);
          if (copyTimer.current) clearTimeout(copyTimer.current);
          copyTimer.current = setTimeout(function () { setCopiedKey(''); }, 1600);
        });
      };
      var onCopy = function (key, label) {
        var text = key === 'entry' ? engTranslateRaw(String((current && current.entry) || '—'))
          : key === 'path' ? String((current && (current.path || current.sourcePath)) || '—')
          : key === 'docs' ? String((current && current.docsPath) || '') : '';
        if (text) doCopy(key, label, text);
      };
      var pickEntry = function (id) {
        setPicked(String(id));
        // 窄屏堆叠布局下，详情在目录下方：选中后把它滚进视野（宽屏时无操作）。
        try {
          if (detailRef.current && detailRef.current.scrollIntoView) {
            detailRef.current.scrollIntoView({ block: 'nearest' });
          }
        } catch (e) { /* 忽略：滚动只是增强 */ }
      };

      var listRows = visible.map(function (row) {
        var on = !showCards && current === row;
        var stKey = String(row.status || 'missing');
        var editable = !!row.editable;
        // 可更改设置项：名字后面紧跟蓝色「可更改」标，右端是「可改 ›」；
        // 其余只读条目保持原样（安装状态圆点）。
        var item = h('button', {
          key: 'i-' + row.id, type: 'button',
          className: 'eng-cat-item' + (on ? ' on' : '') + (editable ? ' is-editable' : ''),
          'aria-pressed': on ? 'true' : 'false',
          'data-id': String(row.id),
          'data-editable': editable ? 'true' : undefined,
          title: editable ? engTranslateRaw(row.name) + ' · ' + engTranslateRaw(row.summary) : undefined,
          onClick: function () { pickEntry(row.id); },
        },
          h('span', { className: 'eng-cat-ico ' + String(row.kind || 'plugin') }, h(EngCatalogGlyph, { kind: engCatalogEntryGlyphName(row), size: 17 })),
          h('span', { className: 'eng-cat-txt' },
            editable
              ? h('span', { className: 'eng-cat-name-wrap' },
                  h('span', { className: 'eng-cat-name' }, String(row.name || row.id)),
                  h(EngCatalogEditableTag, {}))
              : h('span', { className: 'eng-cat-name' }, String(row.name || row.id)),
            h('span', { className: 'eng-cat-sub' }, String(row.summary || ''))),
          h('span', { className: 'eng-cat-item-end' },
            editable
              ? h('span', { className: 'eng-cat-item-end-edit', 'aria-hidden': true }, h(EngCatalogIcon, { name: 'caret', size: 13 }))
              : h('span', {
                  className: 'eng-cat-dot ' + stKey,
                  role: 'img',
                  'aria-label': engTranslateRaw('安装状态：') + engTranslateRaw(ENG_CATALOG_STATUS[stKey] || stKey),
                  title: ENG_CATALOG_STATUS[stKey] || stKey,
                })));
        if (row.id !== 'seven-stage') return item;
        return [item, h('button', {
          key: cardsId, type: 'button',
          className: 'eng-cat-item eng-cat-subitem' + (showCards ? ' on' : ''),
          'aria-pressed': showCards ? 'true' : 'false', 'data-id': cardsId,
          title: '查看原文，编辑草稿、归档或恢复卡片。',
          onClick: function () { pickEntry(cardsId); },
        },
          h('span', { className: 'eng-cat-subitem-ico', 'aria-hidden': true }, h(EngCatalogIcon, { name: 'book', size: 15 })),
          h('span', { className: 'eng-cat-txt' },
            h('span', { className: 'eng-cat-name' }, '专家卡'),
            h('span', { className: 'eng-cat-sub' }, '七卷分类总表 · 原文投屏 · 可改可归档')),
          h('span', { className: 'eng-cat-item-end' },
            h('span', { className: 'eng-cat-subitem-n' }, '7,781')))];
      });

      /* 页头：标题 + 一句话说明 + 概览（只在有数据时出现）。
         刷新按钮始终存在（失败状态下也可重试）。 */
      var header = h('header', { className: 'eng-cat-top' },
        h('div', { className: 'eng-cat-heading' },
          h('div', { className: 'eng-cat-eyebrow' }, 'ENGINEERING · CATALOG'),
          h('h1', { className: 'eng-cat-hd-t' }, t('catalogNav')),
          h('p', { className: 'eng-cat-hd-s' },
            '管理专家卡、优化设计过程、安排工程流程，查看专属插件、引擎与技能。'),
          h('div', { className: 'eng-cat-hd-b', 'aria-label': '目录概览' },
            catalogReady
              ? h('span', { className: 'eng-cat-kpi total', title: '同一页面只统计一次。' }, '共 ', h('b', null, String(entries.length)), ' 项')
              : h('span', { className: 'eng-cat-kpi total loading', role: 'status', 'aria-live': 'polite' }, S.stage === 'failed' ? '工程插件目录读取失败' : '目录读取中…'),
            catalogReady
              ? h('span', { className: 'eng-cat-kpi installed' },
                  h('span', { className: 'eng-cat-dot installed', 'aria-hidden': true }), '已安装 ', h('b', null, String(installedCount)))
              : null,
            h('span', { className: 'eng-cat-kpi editable', title: ENG_CATALOG_EDIT.map(function (e) { return engTranslateRaw(e.name); }).join(' · ') }, '可更改 ', h('b', null, String(ENG_CATALOG_EDIT.length))),
            catalogReady && sum.source
              ? h('span', { className: 'eng-cat-kpi source' },
                  h('span', { className: 'eng-cat-dot source', 'aria-hidden': true }), '仅在仓库 ', h('b', null, String(sum.source))) : null,
            catalogReady && sum.missing
              ? h('span', { className: 'eng-cat-kpi missing' },
                  h('span', { className: 'eng-cat-dot missing', 'aria-hidden': true }), '未找到 ', h('b', null, String(sum.missing))) : null),
        ),
        h('div', { className: 'eng-cat-top-actions' },
          h('button', {
            type: 'button', className: 'eng-cat-refresh', disabled: loading,
            'aria-label': loading ? '正在刷新目录' : '刷新工程插件目录',
            onClick: reload,
          },
            h('span', { className: 'eng-cat-refresh-ico' + (loading ? ' spin' : ''), 'aria-hidden': true }, h(EngCatalogIcon, { name: 'refresh', size: 14 })),
            h('span', null, loading && S.data ? '刷新中…' : '刷新'))));

      // 本地编辑入口始终可用，服务端返回前不显示只读分类的数量。
      var toolbar = h('div', { className: 'eng-cat-toolbar' },
        h('div', { className: 'eng-cat-tabs', role: 'group', 'aria-label': '按类型筛选' },
          groups.map(function (group) {
            var fk = group.key;
            var on = filter === fk;
            return h('button', {
              key: 'tab-' + fk, type: 'button', className: 'eng-cat-tab',
              'aria-pressed': on ? 'true' : 'false',
              'data-filter': fk,
              onClick: function () {
                if (on) return;
                setFilter(fk);
                setQuery('');
                setPicked('');
                setCopiedKey('');
              },
            },
              group.name,
              h('span', { className: 'eng-cat-tab-n' }, catalogReady || fk === 'editable' ? String(group.items.length) : '—'));
          })),
        h('label', { className: 'eng-cat-search' },
          h('span', { className: 'eng-cat-search-ico', 'aria-hidden': true }, h(EngCatalogIcon, { name: 'search', size: 15 })),
          h('input', {
            type: 'search', className: 'eng-cat-search-in',
            value: query, 'aria-label': '搜索当前分类',
            placeholder: '搜索名称、功能或入口…',
            autoComplete: 'off', spellCheck: false,
            onChange: function (ev) { setQuery(String((ev && ev.target && ev.target.value) || '')); },
          }),
          query
            ? h('button', {
                type: 'button', className: 'eng-cat-search-x', 'aria-label': '清空搜索', title: '清空搜索',
                onClick: function () { setQuery(''); },
              }, '×')
            : null));

      var listHead = h('div', { className: 'eng-cat-list-head' },
        h('span', { className: 'eng-cat-list-title' }, '目录'),
        h('span', { className: 'eng-cat-list-meta', 'aria-live': 'polite' },
          terms.length ? visible.length + ' / ' + category.items.length : String(category.items.length), ' 项'));
      var groupHead = h('div', { className: 'eng-cat-grp', role: 'presentation' },
        h('span', { className: 'eng-cat-grp-mark ' + filter, 'aria-hidden': true }),
        h('span', null, category.name),
        h('span', { className: 'eng-cat-grp-n' }, String(visible.length)));
      var listInner = visible.length ? listRows
        : h('div', { className: 'eng-cat-noresult', role: 'status' },
            h('span', { className: 'eng-cat-noresult-ico' }, h(EngCatalogIcon, { name: 'search', size: 18 })),
            h('span', { className: 'eng-cat-noresult-t' }, terms.length ? '没有匹配的条目' : '此分类暂无条目'),
            terms.length ? h('button', { type: 'button', className: 'eng-cat-linkbtn', onClick: function () { setQuery(''); } }, '清空搜索') : null);
      var stateBox = null;
      if (S.stage === 'loading') {
        stateBox = h('div', { className: 'eng-cat-state eng-cat-state-loading', role: 'status', 'aria-live': 'polite' },
          h('span', { className: 'eng-cat-state-ico' }, h('span', { className: 'eng-cat-spinner', 'aria-hidden': true })),
          h('p', { className: 'eng-cat-state-title' }, '正在读取工程插件目录…'),
          h('p', { className: 'eng-cat-state-text' }, '从宿主读取真实安装状态与版本号，请稍候。'));
      } else if (S.stage === 'failed') {
        stateBox = h('div', { className: 'eng-cat-state eng-cat-state-error', role: 'alert' },
          h('span', { className: 'eng-cat-state-ico' }, h(EngCatalogIcon, { name: 'layers', size: 22 })),
          h('p', { className: 'eng-cat-state-title' }, '工程插件目录读取失败'),
          h('p', { className: 'eng-cat-state-text' },
            S.code === 'HOST_NOT_RELOADED'
              ? '请完全退出并重新打开 DSH，加载工程插件目录。'
              : engTranslateRaw('工程插件目录读取失败：') + (S.err || '未知原因')),
          h('p', { className: 'eng-cat-state-text' }, '仍可打开「可更改的」使用编辑功能。'),
          h('button', { type: 'button', className: 'eng-cat-state-btn', onClick: reload },
            h(EngCatalogIcon, { name: 'refresh', size: 14 }), '重新读取'));
      } else if (serverEntries.length === 0) {
        stateBox = h('div', { className: 'eng-cat-state', role: 'status' },
          h('span', { className: 'eng-cat-state-ico' }, h(EngCatalogIcon, { name: 'inbox', size: 22 })),
          h('p', { className: 'eng-cat-state-title' }, '目录是空的'),
          h('p', { className: 'eng-cat-state-text' }, '仍可打开「可更改的」使用编辑功能。'));
      }
      var cardLink = current && current.id === 'seven-stage' && !showCards
        ? h('button', { type: 'button', className: 'eng-cat-subdir-card', onClick: function () { pickEntry(cardsId); } },
            h('span', { className: 'eng-cat-subdir-ico', 'aria-hidden': true }, h(EngCatalogIcon, { name: 'book', size: 18 })),
            h('span', { className: 'eng-cat-subdir-txt' },
              h('span', { className: 'eng-cat-subdir-t' }, '子目录 · 专家卡'),
              h('span', { className: 'eng-cat-subdir-s' }, '按七卷分类总表检索，查看原文，编辑草稿、归档或恢复卡片。')),
            h('span', { className: 'eng-cat-subdir-go', 'aria-hidden': true }, '打开 ', h(EngCatalogIcon, { name: 'right', size: 13 })))
        : null;
      var detailNode;
      if (showCards) {
        detailNode = h(EngExpertCards, { active: true });
      } else if (current && current.editable) {
        detailNode = h(EngCatalogEditableDetail, { key: current.id, entry: current, reloadSeq: reloadSeq, onReload: reload });
      } else {
        detailNode = h(EngCatalogDetail, { entry: current, stages: stages, copiedKey: copiedKey, onCopy: onCopy });
      }
      var body = !category.items.length && stateBox ? stateBox
        : h('div', { className: 'eng-cat-main' },
            h('div', { className: 'eng-cat-list-panel' },
              listHead,
              h('div', { className: 'eng-cat-list', role: 'group', 'aria-label': category.name, ref: listRef }, groupHead, listInner)),
            h('div', { className: 'eng-cat-detail-wrap' + (showCards ? ' is-cards' : ''), ref: detailRef }, cardLink, detailNode));

      return h('div', { className: 'eng-cat' },
        h('div', { className: 'eng-cat-shell' }, header, toolbar, body));
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 专家卡（专属插件 → 工程设计分析 → 专家卡）
     * 数据：只读端点 GET /dsh-engineering-ui/expert-cards（宿主侧读桌面
     *   「机械设计专家卡_7781张_分类与依赖/数据与核对」的 全卡.jsonl + 关系.jsonl，
     *   原文只读 Z:/可）。浏览器不猜路径，也绝不把「读不到」渲染成「没有卡」。
     *
     * 性能：7781 张卡只经宿主分页下发（每页 30 张），浏览器只保留当前页；
     *   单卡详情按需再取 view=card，原文摘录按需取 view=source。
     * ⚠️ hooks 全部写在早退 return 之前，数量恒定。
     */
    var ENG_CARDS_URL = '/dsh-engineering-ui/expert-cards';
    var ENG_CARDS_PAGE = 30;

    /** 本地时间格式：YYYY-MM-DD HH:mm（Asia 本地时区，24 小时制）。 */
    function engCardFmtTime(ms) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '—';
      try {
        var d = new Date(ms);
        if (isNaN(d.getTime())) return '—';
        var p = function (n) { return (n < 10 ? '0' : '') + n; };
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
      } catch (e) { return '—'; }
    }
    /** 列表用紧凑时间：同年 → MM-DD HH:mm，跨年 → YYYY-MM-DD。 */
    function engCardFmtShort(ms) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '';
      try {
        var d = new Date(ms);
        if (isNaN(d.getTime())) return '';
        var p = function (n) { return (n < 10 ? '0' : '') + n; };
        return d.getFullYear() === new Date().getFullYear()
          ? p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
          : d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
      } catch (e) { return ''; }
    }
    /** 读取只读专家卡端点；统一把网络 / HTTP / 业务错误变成 { ok:false, code, error }。 */
    function engCardsFetch(url) {
      if (typeof fetch !== 'function') return Promise.resolve({ ok: false, code: 'NO_FETCH', error: '当前环境没有 fetch，无法读取专家卡索引' });
      return fetch(url, { cache: 'no-store' }).then(function (r) {
        if (r.status === 404) return { ok: false, code: 'HOST_NOT_RELOADED', error: '宿主未加载专家卡端点（404）' };
        if (!r.ok) return { ok: false, code: 'HTTP_' + r.status, error: '宿主返回 HTTP ' + r.status };
        return r.json().then(function (j) {
          if (j && j.ok === true) return j;
          return { ok: false, code: String((j && j.code) || ''), error: String((j && (j.error || j.code)) || '专家卡索引不可用'), hint: (j && j.hint) || '' };
        }, function () { return { ok: false, code: 'BAD_JSON', error: '宿主返回的专家卡数据不是合法 JSON' }; });
      }, function (err) {
        return { ok: false, code: 'NETWORK', error: String((err && err.message) || err || '网络错误') };
      });
    }

    /** POST JSON 到专家卡端点（保存/归档/恢复/还原）；统一把网络/HTTP/业务错误变成 { ok:false, code, error }。 */
    function engCardsPost(body) {
      if (typeof fetch !== 'function') return Promise.resolve({ ok: false, code: 'NO_FETCH', error: '当前环境没有 fetch' });
      return fetch(ENG_CARDS_URL, {
        method: 'POST', cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then(function (r) {
        if (r.status === 404) return { ok: false, code: 'HOST_NOT_RELOADED', error: '宿主未加载专家卡端点（404）' };
        if (!r.ok) return { ok: false, code: 'HTTP_' + r.status, error: '宿主返回 HTTP ' + r.status };
        return r.json().then(function (j) {
          if (j && j.ok === true) return j;
          return { ok: false, code: String((j && j.code) || ''), error: String((j && (j.error || j.code)) || '操作失败') };
        }, function () { return { ok: false, code: 'BAD_JSON', error: '宿主返回的不是合法 JSON' }; });
      }, function (err) { return { ok: false, code: 'NETWORK', error: String((err && err.message) || err || '网络错误') }; });
    }

    /* ── 专家卡 · 原文排版（纯展示层，零依赖，React 节点输出，不拼 HTML）────────
     * 用户口径（2026-12-17）：「在不改变卡片内容的情况下，改一下显示逻辑」。
     *   · 原文（Z:/可）与草稿（cards/<id>.json）一字不改；这里只决定「怎么显示」。
     *   · 支持卡片里实际存在的写法：##/### 标题、加粗、斜体、删除线、行内代码、
     *     围栏代码块、Markdown 表格（含对齐、\| 转义、单元格内加粗）、有序/无序列表与嵌套、
     *     引用、分隔线、<br>/<sub>/<sup>、[文字](http链接)；
     *   · 字段表（| 字段 | 内容 |）→ 键值卡；表「调度索引/设计动作/…」这类字段式行 → 键值卡；
     *   · 缺少分隔行、只用 | 对齐的手写表 → 等宽预排版（不猜列）；
     *   · 行间 $$…$$ / $…$ 公式：不假装成 MathJax 渲染，转成可读的 Unicode 数学文本
     *     （上下标、分数、根号、求和等常见写法），不认识的命令原文保留；
     *   · 任何不认识的结构一律退回纯文本节点，绝不吞字、不执行原文里的任何 HTML。
     */
    var ENG_CARD_GREEK = {
      alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
      theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
      pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
      Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
      pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷', ast: '∗', neq: '≠', ne: '≠', leq: '≤', le: '≤', geq: '≥', ge: '≥',
      approx: '≈', sim: '∼', equiv: '≡', propto: '∝', infty: '∞', partial: '∂', nabla: '∇', to: '→', rightarrow: '→',
      Rightarrow: '⇒', leftarrow: '←', Leftarrow: '⇐', leftrightarrow: '↔', mapsto: '↦', sum: 'Σ', prod: '∏', int: '∫',
      oint: '∮', cdots: '⋯', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱', forall: '∀', exists: '∃', in: '∈', notin: '∉',
      subset: '⊂', angle: '∠', perp: '⊥', parallel: '∥', langle: '⟨', rangle: '⟩', quad: ' ', qquad: '  ', '%': '%', degree: '°',
      circ: '∘', triangle: '△', square: '□', prime: '′', therefore: '∴', because: '∵', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ',
    };
    var ENG_CARD_SUP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', 'n': 'ⁿ', 'i': 'ⁱ', 'a': 'ᵃ', 'b': 'ᵇ', 'c': 'ᶜ', 'd': 'ᵈ', 'e': 'ᵉ', 'f': 'ᶠ', 'g': 'ᵍ', 'h': 'ʰ', 'j': 'ʲ', 'k': 'ᵏ', 'l': 'ˡ', 'm': 'ᵐ', 'o': 'ᵒ', 'p': 'ᵖ', 'r': 'ʳ', 's': 'ˢ', 't': 'ᵗ', 'u': 'ᵘ', 'v': 'ᵛ', 'w': 'ʷ', 'x': 'ˣ', 'y': 'ʸ', 'z': 'ᶻ', 'T': 'ᵀ', 'k': 'ᵏ' };
    var ENG_CARD_SUB = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎', 'a': 'ₐ', 'e': 'ₑ', 'h': 'ₕ', 'i': 'ᵢ', 'j': 'ⱼ', 'k': 'ₖ', 'l': 'ₗ', 'm': 'ₘ', 'n': 'ₙ', 'o': 'ₒ', 'p': 'ₚ', 'r': 'ᵣ', 's': 'ₛ', 't': 'ₜ', 'u': 'ᵤ', 'v': 'ᵥ', 'x': 'ₓ' };
    /** 行内 LaTeX 子集 → Unicode 文本；未知写法保留原文（不丢信息）。 */
    function engCardTex(math) {
      var s = String(math == null ? '' : math);
      // 先把 \text{..}/\mathrm{..}/\operatorname{..} 等提取出来占位，内容原样保留。
      var stash = [];
      s = s.replace(/\\(text|textrm|textbf|mathrm|mathit|mathbf|mathsf|operatorname|mathcal)\s*\{([^{}]*)\}/g, function (m0, cmd, inner) {
        stash.push(inner);
        return '\u0001' + (stash.length - 1) + '\u0002';
      });
      var style = { display: '', text: '', rm: '', it: '', bf: '', sf: '' };
      function brace(arg) {
        arg = String(arg == null ? '' : arg).trim();
        if (arg.charAt(0) === '{' && arg.charAt(arg.length - 1) === '}') return arg.slice(1, -1);
        return arg;
      }
      function toMapped(arg, table) {
        var a = brace(arg);
        var ok = true;
        var out = '';
        for (var i = 0; i < a.length; i++) {
          var c = a.charAt(i);
          if (c === '\\' && a.substr(i, 5) === '\\circ') { out += table === ENG_CARD_SUP ? '°' : '∘'; i += 4; continue; }
          var t = table[c];
          if (t === undefined) { ok = false; break; }
          out += t;
        }
        return ok ? out : null;
      }
      function parse(str) {
        var out = '';
        var i = 0;
        function readArg() {
          // 跳过空白后读一个 {...} 或单个 token
          while (i < str.length && str.charAt(i) === ' ') i++;
          if (str.charAt(i) === '{') {
            var depth = 1; var j = i + 1; var start = j;
            while (j < str.length && depth > 0) {
              var cc = str.charAt(j);
              if (cc === '\\') { j += 2; continue; }
              if (cc === '{') depth++;
              else if (cc === '}') depth--;
              j++;
            }
            var innerS = str.slice(start, j - 1);
            i = j;
            return parse(innerS);
          }
          if (str.charAt(i) === '\\') {
            var mm = /^\\([A-Za-z]+|.)/.exec(str.slice(i));
            i += mm ? mm[0].length : 1;
            return mm ? cmd(mm[1]) : '';
          }
          var ch = str.charAt(i); i++;
          return ch === undefined ? '' : ch;
        }
        function cmd(name) {
          if ((name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') ) {
            var num = readArg(); var den = readArg();
            var simple = function (x) { return /^[0-9A-Za-z.]+$/.test(x) || (/^[⁰¹²³⁴⁵⁶⁷⁸⁹ⁿⁱᵃᵇᶜᵈᵉᶠᵍʰʲᵏˡᵐᵒᵖʳˢᵗᵘᵛʷˣʸᶻᵀ₀₁₂₃₄₅₆₇₈₉ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ]+$/.test(x)); };
            if (simple(num) && simple(den)) return num + '/\u200b' + den;
            if (simple(num)) return num + '/(' + den + ')';
            if (simple(den)) return '(' + num + ')/' + den;
            return '[' + num + ']/[' + den + ']';
          }
          if (name === 'sqrt') {
            var idx = '';
            if (str.charAt(i) === '[') { var k = str.indexOf(']', i); if (k > i) { idx = str.slice(i + 1, k); i = k + 1; } }
            var rad = readArg();
            var prettyIdx = idx ? toMapped('{' + idx + '}', ENG_CARD_SUP) || idx : '';
            var needParen = rad.length > 1 && !/^[⁰¹²³⁴⁵⁶⁷⁸⁹]+$/.test(rad) && !/^\u221A/.test(rad);
            return prettyIdx + '√' + (needParen ? '(' + rad + ')' : rad);
          }
          if (name === 'left' || name === 'right') {
            while (i < str.length && str.charAt(i) === ' ') i++;
            var d = str.charAt(i);
            if (d === '.') { i++; return ''; }
            if (d === '\\') { var m2 = /^\\([A-Za-z]+|.)/.exec(str.slice(i)); i += m2 ? m2[0].length : 1; return m2 ? cmd(m2[1]) : ''; }
            i++;
            return d === undefined ? '' : d;
          }
          if (name === 'big' || name === 'Big' || name === 'bigg' || name === 'Bigg') { return ''; }
          if (name === 'overline' || name === 'bar') {
            var ov = readArg();
            return ov.normalize('NFC').split('').map(function (c) { var map = { a: 'ā', e: 'ē', i: 'ī', o: 'ō', u: 'ū', A: 'Ā', E: 'Ē', I: 'Ī', O: 'Ō', U: 'Ū', n: 'ñ', N: 'Ñ', y: 'ȳ', c: 'c̄', x: 'x̄', z: 'z̄', F: 'F̄', v: 'v̄', T: 'T̄', r: 'r̄', p: 'p̄' }; return map[c] || c; }).join('') + '';
          }
          if (name === 'hat') { var hv = readArg(); var hm = { a: 'â', e: 'ê', i: 'î', o: 'ô', u: 'û', A: 'Â', E: 'Ê', I: 'Î', O: 'Ô', U: 'Û', n: 'ñ', y: 'ŷ', w: 'ŵ', x: 'x̂' }; return hv.split('').map(function (c) { return hm[c] || c; }).join(''); }
          if (name === 'vec') { var vv = readArg(); return vv + '\u20d7'; }
          if (name === 'dot') { var dv = readArg(); var dm = { a: 'ȧ', e: 'ė', i: 'İ', o: 'ȯ', u: 'u̇', A: 'Ȧ', E: 'Ė', I: 'İ', O: 'Ȯ', U: 'U̇' }; return dv.split('').map(function (c) { return dm[c] || c; }).join(''); }
          if (name === 'quad') return ' '; if (name === 'qquad') return '  ';
          if (name === 'text' || name === 'mathrm' || name === 'mathbf' || name === 'operatorname') { return readArg(); }
          if (ENG_CARD_GREEK[name] !== undefined) return ENG_CARD_GREEK[name];
          return '\\' + name;
        }
        while (i < str.length) {
          var ch = str.charAt(i);
          if (ch === '\\') {
            var m = /^\\([A-Za-z]+|.)/.exec(str.slice(i));
            i += m ? m[0].length : 1;
            if (!m) continue;
            var nm = m[1];
            if (nm === '\\') { out += ' '; continue; }
            if (nm === ',' || nm === ';' || nm === ':' || nm === '!' || nm === ' ' || nm === '>' ) { out += ' '; continue; }
            if (/^[A-Za-z]+$/.test(nm)) { out += cmd(nm); }
            else { out += ENG_CARD_GREEK[nm] !== undefined ? ENG_CARD_GREEK[nm] : nm; }
            continue;
          }
          if (ch === '{' || ch === '}') { i++; continue; }
          if (ch === '^' || ch === '_') {
            i++;
            var argText = readArg();
            var mapped = toMapped('{' + argText + '}', ch === '^' ? ENG_CARD_SUP : ENG_CARD_SUB);
            if (mapped !== null) out += mapped;
            else if (ch === '^') out += '^' + (/^[A-Za-z0-9]$/.test(argText) ? argText : '(' + argText + ')');
            else out += '_' + (/^[A-Za-z0-9]+$/.test(argText) ? argText : '(' + argText + ')');
            continue;
          }
          if (ch === '&') { i++; continue; }
          if (ch === '~') { i++; out += '\u00a0'; continue; }
          if (ch === ' ') { i++; continue; }
          // 字母与数字/运算符之间留一点空隙，避免 a+b 挤成 ab（只在字母→字母以外不处理）
          out += ch;
          i++;
        }
        return out;
      }
      var res = parse(s);
      res = res.replace(/\u0001(\d+)\u0002/g, function (m0, k) { return stash[Number(k)] !== undefined ? stash[Number(k)] : ''; });
      return res.replace(/\s{2,}/g, ' ').trim();
    }

    /** 行内渲染：先切出 `代码`、$公式$ 作为原子，再在普通片段里处理粗体/斜体/删除线/行内小标签。 */
    function engCardInline(text, keyPrefix, depth) {
      // 专家卡正文是资料，语言切换只影响界面。
      var h = _reactCreateElement;
      var s = String(text == null ? '' : text);
      if (!s) return [];
      var out = [];
      var kp = keyPrefix || 'ci';
      var seq = 0;
      var d = depth || 0;
      function pushText(str) {
        if (!str) return;
        if (d > 4) { out.push(str); return; }
        // 手工扫描（不用 lookbehind，兼容旧运行时），***粗斜体*** 这类嵌套可降级。
        var i = 0;
        var plain = '';
        function flush() { if (plain) { out.push(plain); plain = ''; } }
        while (i < str.length) {
          var rest = str.slice(i);
          var ch = str.charAt(i);
          if (ch === '`') {
            var km = /^(`+)([^`]+?)\1/.exec(rest);
            if (km) { flush(); out.push(h('code', { key: kp + '-c' + (seq++), className: 'eng-carddoc-code' }, km[2])); i += km[0].length; continue; }
          }
          if (ch === '\\' && str.charAt(i + 1) === '$') { plain += '$'; i += 2; continue; }
          if (ch === '\\' && /[\\`*_{}\[\]()#+\-.!~|]/.test(str.charAt(i + 1))) { plain += str.charAt(i + 1); i += 2; continue; }
          if (ch === '$') {
            var dm = /^\$([^$\n]+?)\$/.exec(rest);
            if (dm && !/^\s|\s$/.test(dm[1].slice(0, 1) + dm[1].slice(-1))) { flush(); out.push(h('span', { key: kp + '-m' + (seq++), className: 'eng-carddoc-math' }, engCardTex(dm[1]))); i += dm[0].length; continue; }
          }
          if (ch === '*' && rest.slice(0, 3) === '***') {
            var bm = /^\*\*\*([^\s*][^*\n]*?)\*\*\*/.exec(rest);
            if (bm) { flush(); out.push(h('strong', { key: kp + '-b' + (seq++) }, h('em', null, bm[1]))); i += bm[0].length; continue; }
          }
          if (ch === '*' && rest.slice(0, 2) === '**') {
            // ** 后不能紧跟空白；结束 ** 前不能是空白；也允许紧贴字母数字（如 "为**任意正整数**，恒有"）
            var b2 = /^\*\*([^*\n]*?\S)\*\*(?!\*)/.exec(rest);
            var b3 = b2 && b2[1].indexOf('\n') < 0 && b2[1].trim() ? b2 : null;
            if (b3 && /^[^\s*]/.test(b3[1])) { flush(); out.push(h('strong', { key: kp + '-b' + (seq++) }, engCardInline(b3[1], kp + '-b' + seq, d + 1))); i += b3[0].length; continue; }
          }
          if (ch === '_' && rest.slice(0, 2) === '__') {
            var u2 = /^__([^_\n]*?\S)__(?!_)/.exec(rest);
            if (u2 && /^[^\s_]/.test(u2[1]) && !/[A-Za-z0-9]$/.test(str.charAt(i - 1))) { flush(); out.push(h('strong', { key: kp + '-b' + (seq++) }, engCardInline(u2[1], kp + '-b' + seq, d + 1))); i += u2[0].length; continue; }
          }
          if (ch === '~' && rest.slice(0, 2) === '~~') {
            var sm = /^~~([^~\n]+?)~~/.exec(rest);
            if (sm) { flush(); out.push(h('del', { key: kp + '-s' + (seq++) }, engCardInline(sm[1], kp + '-s' + seq, d + 1))); i += sm[0].length; continue; }
          }
          if (ch === '*') {
            var im = /^\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)/.exec(rest);
            var prev = str.charAt(i - 1);
            if (im && im[1] && !/[A-Za-z0-9]/.test(prev) && !/^\s/.test(im[1])) { flush(); out.push(h('em', { key: kp + '-i' + (seq++) }, engCardInline(im[1], kp + '-i' + seq, d + 1))); i += im[0].length; continue; }
          }
          if (ch === '[') {
            var lm = /^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/.exec(rest);
            if (lm) { flush(); out.push(h('a', { key: kp + '-a' + (seq++), className: 'eng-carddoc-a', href: lm[2], target: '_blank', rel: 'noreferrer noopener' }, lm[1])); i += lm[0].length; continue; }
          }
          if (ch === '<') {
            var tm = /^<(br|sub|sup)\s*\/?>/i.exec(rest);
            if (tm) {
              var tag = tm[1].toLowerCase();
              if (tag === 'br') { flush(); out.push(h('br', { key: kp + '-br' + (seq++) })); i += tm[0].length; continue; }
              var close = new RegExp('^<(' + tag + ')(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>', 'i').exec(rest);
              if (close) { flush(); out.push(h(tag, { key: kp + '-t' + (seq++) }, engCardInline(close[2], kp + '-t' + seq, d + 1))); i += close[0].length; continue; }
            }
          }
          // 普通字符
          if (ch === '\\' && /[\\`*_{}\[\]()#+\-.!~|<>]/.test(str.charAt(i + 1))) { plain += str.charAt(i + 1); i += 2; continue; }
          plain += ch; i++;
        }
        flush();
      }
      pushText(s);
      return out;
    }

    /** 拆表格行：忽略反引号里的 |，支持 \| 转义；保留单元格原文（去首尾空白）。 */
    function engCardSplitRow(line) {
      var s = String(line || '').trim();
      if (!s) return [];
      // 找出所有未被反引号包裹的竖线位置。
          var ticks = /(`+)/g;
      var ranges = [];
      var tm;
      while ((tm = ticks.exec(s))) {
        var n = tm[1].length;
        var closeRe = new RegExp('`{' + n + '}');
        var rest = s.slice(ticks.lastIndex);
        var cm = closeRe.exec(rest);
        if (cm) { ranges.push([tm.index, ticks.lastIndex + cm.index + n]); ticks.lastIndex += cm.index + n; }
      }
      var inCode = function (pos) { for (var r = 0; r < ranges.length; r++) if (pos >= ranges[r][0] && pos < ranges[r][1]) return true; return false; };
      var trimmed = s;
      var start = s.charAt(0) === '|';
      var end = s.length > 1 && s.charAt(s.length - 1) === '|' && s.charAt(s.length - 2) !== '\\' && !inCode(s.length - 1);
      var body = s.slice(start ? 1 : 0, end ? s.length - 1 : s.length);
      var cells = [];
      var cur = '';
      var offset = start ? 1 : 0;
      for (var i = 0; i < body.length; i++) {
        var c = body.charAt(i);
        if (c === '\\' && body.charAt(i + 1) === '|') { cur += '\\|'; i++; continue; }
        if (c === '|' && !inCode(offset + i)) { cells.push(cur.trim()); cur = ''; continue; }
        cur += c;
      }
      cells.push(cur.trim());
      return cells;
    }
    var ENG_CARD_SEP_CELL = /^\s*:?-{1,}:?\s*$/;
    function engCardIsSep(line) {
      if (!/^[\s|:\-]+$/.test(line) || !line.includes('-')) return false;
      var cells = engCardSplitRow(line);
      return cells.length > 0 && cells.every(function (c) { return ENG_CARD_SEP_CELL.test(c); });
    }
    function engCardAligns(line) {
      return engCardSplitRow(line).map(function (c) {
        var l = c.charAt(0) === ':';
        var r = c.charAt(c.length - 1) === ':';
        return l && r ? 'center' : r ? 'right' : l ? 'left' : '';
      });
    }
    function engCardPlainInline(text) {
      // 单元格/键名等嵌在文字块里的纯文本：去掉行内标记字符只用于判断，不用于输出。
      return String(text == null ? '' : text);
    }

    /** 解析专家卡 Markdown → React 节点树。blocks 只描述显示结构，不修改输入字符串。 */
    function engRenderCardDoc(src, keyPrefix, opts) {
      var h = _reactCreateElement;
      var text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
      var kp = keyPrefix || 'carddoc';
      var seq = 0;
      function nextKey() { return kp + '-' + (seq++); }
      var lines = text.split('\n');
      var FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
      var ATX_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
      var HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
      var Q_RE = /^\s{0,3}>\s?(.*)$/;
      var LI_RE = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
      function inlineNodes(s, key) { return engCardInline(s, key, 0); }
      function paragraphFromLines(arr, key) {
        var nodes = [];
        for (var j = 0; j < arr.length; j++) {
          if (j) nodes.push(h('br', { key: key + '-br' + j }));
          var pieces = inlineNodes(arr[j], key + '-p' + j);
          for (var q = 0; q < pieces.length; q++) nodes.push(pieces[q]);
        }
        return nodes;
      }
      function isBlockStart(line) {
        return FENCE_RE.test(line) || ATX_RE.test(line) || HR_RE.test(line) || Q_RE.test(line) || LI_RE.test(line)
          || /^\s*\$\$/.test(line) || /^\s*\|/.test(line);
      }

      // 2) 顶层块解析。
      function parseBlocks(arr, depth) {
        var out = [];
        var i = 0;
        var n = arr.length;
        var safeDepth = depth || 0;
        if (safeDepth > 12) return [h('p', { key: nextKey(), className: 'eng-carddoc-p' }, arr.join('\n'))];
        while (i < n) {
          var ln = arr[i];
          if (!ln.trim()) { i++; continue; }
          // 围栏代码块
          var fm = FENCE_RE.exec(ln);
          if (fm && (fm[1].charAt(0) === '`' || fm[1].charAt(0) === '~')) {
            var fch = fm[1].charAt(0);
            var fNeed = fm[1].length;
            var closeRe = new RegExp('^\\s*' + (fch === '~' ? '~' : '\\x60') + '{' + fNeed + ',}\\s*$');
            var codeLines = [];
            i++;
            while (i < n && !closeRe.test(arr[i])) { codeLines.push(arr[i]); i++; }
            if (i < n) i++;
            out.push(h('pre', { className: 'eng-carddoc-pre', key: nextKey() }, h('code', null, codeLines.join('\n'))));
            continue;
          }
          // 行间公式 $$...$$（可跨行）
          if (/^\s*\$\$/.test(ln)) {
            var first = ln.replace(/^\s*\$\$/, '');
            var formula = '';
            if (first.indexOf('$$') >= 0) { formula = first.slice(0, first.indexOf('$$')); i++; }
            else {
              var acc = first;
              i++;
              while (i < n && arr[i].indexOf('$$') < 0) { acc += ' ' + arr[i]; i++; }
              if (i < n) { acc += ' ' + arr[i].slice(0, arr[i].indexOf('$$')); i++; }
              formula = acc;
            }
            out.push(h('div', { className: 'eng-carddoc-formula', key: nextKey() }, engCardTex(formula)));
            continue;
          }
          // 标题
          var hm = ATX_RE.exec(ln);
          if (hm) {
            var lvl = Math.min(6, hm[1].length);
            var content = hm[2];
            // 卡片自身的 ## A01-C06　标题 → 卡号加粗 + 标题；其它 ##/### 作为小节标题
            var idm = /^([A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+)\s*[\/—–:：\-]?\s*(.*)$/.exec(content);
            if (lvl <= 2 && idm) {
              out.push(h('div', { className: 'eng-carddoc-title ' + (lvl === 1 ? 'is-main' : 'is-card'), key: nextKey() },
                h('span', { className: 'k' }, idm[1]),
                idm[2] ? h('span', { className: 't' }, inlineNodes(idm[2], nextKey())) : null));
            } else {
              out.push(h('div', { className: 'eng-carddoc-h d' + lvl, key: nextKey() }, inlineNodes(content, nextKey())));
            }
            i++;
            continue;
          }
          // 分隔线
          if (HR_RE.test(ln)) { out.push(h('hr', { className: 'eng-carddoc-hr', key: nextKey() })); i++; continue; }
          // 孤立表格分隔行（原卡手写表缺表头行，如「**输出字段…**」后直接 |---|---|）：是表线，不是正文，跳过。
          if (engCardIsSep(ln)) { i++; continue; }
          // 表格（GFM 风格：| 表头 | ... 下一行分隔）
          if (/^\s*\|/.test(ln) && i + 1 < n && engCardIsSep(arr[i + 1])) {
            // 找到连续以 | 开头的行（跳过围栏等）。原卡里少量单元格含集合写法（如 a_mm|none、X|Y），
            // 这样的行竖线比表头多：多出的竖线属于最后一列内容，合并回最后一列，全部字符原样保留。
            var tj = i + 2;
            var colN = engCardSplitRow(arr[i]).length;
            var rowsRaw = [];
            while (tj < n && /^\s*\|/.test(arr[tj]) && arr[tj].trim() !== '') {
              var cs = engCardSplitRow(arr[tj]);
              if (cs.length > colN) {
                var merged = cs.slice(0, colN - 1);
                merged.push(cs.slice(colN - 1).join(' | '));
                cs = merged;
              }
              while (cs.length < colN) cs.push('');
              rowsRaw.push(cs);
              tj++;
            }
            {
              var headCells = engCardSplitRow(arr[i]);
              while (headCells.length < colN) headCells.push('');
              var aligns = engCardAligns(arr[i + 1]);
              // 只有表头是「字段 | 内容」「字段组 | 内容」「层次 | 内容」这类通用字段名的两列表，才渲染成键值卡（隐藏通用列名）；
              // 其它表头（如「比较类型 | 不同占比」）哪怕只有两列也是数据表，表头必须完整保留。
              var isFieldTable = colN === 2 && headCells[0] === '字段' && headCells[1] === '内容';
              var isFieldGroup = colN === 2 && headCells[0] === '字段组' && headCells[1] === '内容';
              var isScheduleTable = colN === 2 && headCells[0] === '层次' && headCells[1] === '内容';
              var isAllKeyValue = isFieldTable || isFieldGroup || isScheduleTable;
              if (isFieldTable || isAllKeyValue) {
                var kvNodes = [];
                for (var ri = 0; ri < rowsRaw.length; ri++) {
                  kvNodes.push(h('div', { className: 'k', key: nextKey() }, inlineNodes(rowsRaw[ri][0], nextKey())));
                  kvNodes.push(h('div', { className: 'v', key: nextKey() }, renderCellBlocks(rowsRaw[ri][1])));
                }
                out.push(h('div', { className: 'eng-carddoc-kv' + (isScheduleTable ? ' is-schedule' : ''), key: nextKey() }, kvNodes));
              } else {
                var ths = headCells.map(function (c, ci) { return h('th', { key: 'h' + ci, style: aligns[ci] ? { textAlign: aligns[ci] } : undefined }, inlineNodes(c, nextKey())); });
                var trs = rowsRaw.map(function (r) {
                  return h('tr', { key: nextKey() }, r.map(function (c, ci) {
                    var cellNodes = renderCellBlocks(c);
                    return h('td', { key: 'd' + ci, style: aligns[ci] ? { textAlign: aligns[ci] } : undefined }, cellNodes);
                  }));
                });
                out.push(h('div', { className: 'eng-carddoc-tablescroll', key: nextKey(), tabIndex: 0, role: 'region', 'aria-label': '原表（列 ' + colN + '）' },
                  h('table', null, h('thead', null, h('tr', null, ths)), h('tbody', null, trs))));
              }
            }
            i = tj;
            continue;
          }
          // 引用
          if (/^\s{0,3}>/.test(ln)) {
            var qlines = [];
            while (i < n && /^\s{0,3}>/.test(arr[i])) {
              qlines.push(arr[i].replace(/^\s{0,3}>\s?/, ''));
              i++;
            }
            out.push(h('div', { className: 'eng-carddoc-quote', key: nextKey() }, parseBlocks(qlines, safeDepth + 1)));
            continue;
          }
          // 列表（有序/无序，含缩进嵌套；续行与子块按缩进归属到当前项）
          var lm = LI_RE.exec(ln);
          if (lm) {
            var baseIndent = lm[1].replace(/\t/g, '    ').length;
            var ordered = /^\d/.test(lm[2]);
            var startNum = ordered ? parseInt(lm[2], 10) || 1 : 1;
            var items = [];
            var startIdx = ordered ? lm[2] : null;
            while (i < n) {
              var curLn = arr[i];
              var cm = LI_RE.exec(curLn);
              if (!cm) break;
              var ind = cm[1].replace(/\t/g, '    ').length;
              if (ind < baseIndent) break;
              if (ind > baseIndent) {
                // 更深缩进的列表项：收集整段更深的块交给递归
                if (!items.length) break;
                var sub = [];
                while (i < n) {
                  var sm = LI_RE.exec(arr[i]);
                  var si = /^\s*/.exec(arr[i])[0].replace(/\t/g, '    ').length;
                  var blankOk = !arr[i].trim();
                  if (sm && sm[1].replace(/\t/g, '    ').length > baseIndent) { sub.push(arr[i].replace(new RegExp('^' + '\\s{0,' + (baseIndent + 2) + '}'), '')); i++; continue; }
                  if (blankOk && i + 1 < n && /^\s+/.test(arr[i + 1]) && /^\s*/.exec(arr[i + 1])[0].length > baseIndent) { sub.push(''); i++; continue; }
                  if (!sm && /^\s+/.test(arr[i]) && !isBlockStart(arr[i].replace(/^\s+/, '')) ) { sub.push(arr[i].replace(new RegExp('^\\s{0,' + (baseIndent + 2) + '}'), '')); i++; continue; }
                  if (!sm && /^\s+/.test(arr[i]) && isBlockStart(arr[i].replace(/^\s+/, ''))) { sub.push(arr[i].replace(new RegExp('^\\s{0,' + (baseIndent + 2) + '}'), '')); i++; continue; }
                  break;
                }
                if (sub.length) items[items.length - 1].children.push({ kind: 'sub', lines: sub });
                continue;
              }
              var itemIndent = ind;
              var mIndent = cm[1].length + cm[2].length + 1; // 内容起点（列单位）
              var itemLines = [cm[3]];
              i++;
              while (i < n) {
                var next = arr[i];
                var nm = LI_RE.exec(next);
                if (nm) {
                  var ni = nm[1].replace(/\t/g, '    ').length;
                  if (ni < itemIndent + 2) break; // 新条目或回到上层
                  // 子列表：留给外层循环处理（继续保持 i 不动）
                  break;
                }
                if (!next.trim()) {
                  // 空行后若仍是本条的缩进续行 → 继续；否则列表结束
                  if (i + 1 < n && /^\s+/.test(arr[i + 1]) && /^\s+/.exec(arr[i + 1])[0].replace(/\t/g, '    ').length >= itemIndent + 2) { itemLines.push(''); i++; continue; }
                  break;
                }
                var lead = /^\s*/.exec(next)[0].replace(/\t/g, '    ').length;
                if (lead >= itemIndent + 2) { itemLines.push(next.replace(/^\s+/, '')); i++; continue; }
                break;
              }
              items.push({ inline: itemLines.join('\n'), children: [] });
              // 如果下一个是更深的列表项，由循环顶部收集为 children
            }
            var rendered = items.map(function (it, idx) {
              // 首行是条目的行内正文；同一项下缩进的续行可能是表格/公式/代码块/子段落，交给 parseBlocks 递归渲染。
              var ilines = it.inline.split('\n');
              var bodyNodes = [h('div', { key: keyOr(ilines[0], 0), className: 'eng-carddoc-li-line' }, inlineNodes(ilines[0], nextKey()))];
              if (ilines.length > 1) {
                var cont = parseBlocks(ilines.slice(1), safeDepth + 1);
                for (var cq = 0; cq < cont.length; cq++) bodyNodes.push(cont[cq]);
              }
              for (var cc = 0; cc < it.children.length; cc++) bodyNodes.push(parseBlocks(it.children[cc].lines, safeDepth + 1));
              return h('li', { key: nextKey() + '-li' + idx },
                ordered ? h('span', { className: 'eng-carddoc-num', key: 'n' + idx }, String(idx === 0 ? startNum : (startNum + idx)) + '.') : null,
                h('div', { className: 'eng-carddoc-li', key: 'b' + idx }, bodyNodes));
            });
            out.push(h(ordered ? 'ol' : 'ul', { className: 'eng-carddoc-list ' + (ordered ? 'ol' : 'ul'), key: nextKey(), start: ordered ? startNum : undefined }, rendered));
            continue;
          }
          // 普通段落：连续到下一个块边界
          var para = [ln];
          i++;
          while (i < n && arr[i].trim() && !isBlockStart(arr[i])) { para.push(arr[i]); i++; }
          out.push(h('p', { className: 'eng-carddoc-p', key: nextKey() }, paragraphFromLines(para, nextKey())));
        }
        return out;
      }
      function keyOr(line, li) { return kp + '-l' + (seq++) + '-' + li; }
      /** 渲染表格单元格：支持内联标记；若单元格内有 <br> 拆行，保持全部内容。 */
      function renderCellBlocks(cell) {
        var c = String(cell == null ? '' : cell);
        if (!c) return '';
        // `<br>` 只是单元格内换行，这里拆成行；其它内容走行内渲染。
        var segs = c.split(/<br\s*\/?>/i);
        if (segs.length === 1) return inlineNodes(c, nextKey());
        var outNodes = [];
        for (var k = 0; k < segs.length; k++) {
          if (k) outNodes.push(h('br', { key: nextKey() }));
          var ps = inlineNodes(segs[k], nextKey());
          for (var q = 0; q < ps.length; q++) outNodes.push(ps[q]);
        }
        return outNodes;
      }
      return parseBlocks(lines, 0);
    }

    /** 专家卡页头里的「专家卡图鉴」标题区；列表状态（loading/失败/空）在面板体内分别呈现。 */
    /**
     * 专家卡图鉴：列表（宿主分页）+ 卡片详情 + 原文摘录 + 关联关系。
     * 注意：所有 hooks 必须在任何 return 之前调用，且数量恒定（旧测试会真跑首渲染）。
     */
    /**
     * 专家卡 · 文字展示屏（v4，遵循 2026-12-17 用户口径：直接读卡投屏，不做重 UI）。
     *   · 只保留：搜索 / 卷别下拉 / 目录翻页 / 原文逐字展示；
     *   · 额外信息只留一行「修改时间」（来自源文件 mtime，不额外请求）；
     *   · 数据：列表按页向宿主取（默认 30 张/页），选中后才取该卡原文；
     *     浏览器不常驻 15MB 索引，也不缓存已看过的卡片。
     * ⚠️ hooks 全部写在早退之前，且数量恒定（旧测试会真跑首渲染）。
     */
    /**
     * 专家卡 · 文字展示屏（v4，2026-12-17 用户口径：直接读卡投屏，不做重 UI）。
     *   · 只有：搜索 / 卷别下拉 / 目录翻页 / 原文逐字展示；
     *   · 原文上方一行：卡号 · 文件与行号 · 修改时间（源文件 mtime）· 复制；
     *   · 数据：目录按页向宿主取（30 张/页），选中后才取这一张卡的原文；
     *     浏览器不常驻索引，不保存旧卡正文，也不请求关系表。
     * ⚠️ hooks 全部写在早退之前，数量恒定（旧测试会真跑首渲染）。
     */
    /**
     * 专家卡 · 工程设计分析的子目录（嵌在目录右栏，2026-12-17 用户口径）。
     *   · 文字展示屏：直接读原文；点「编辑」可改文字，保存到用户草稿层（原始索引/原文只读）。
     *   · 归档 / 恢复 / 还原原文：草稿层支持，归档不删文字，可随时恢复。
     *   · 检索：按七卷分类总表（xlsx 全卡分类）筛选：卷别 / 主层级 / 领域 / 任务性质 / 约束建议；
     *     关键词走工作流 recall() 口径（卡号精确100、关键词精确4、标题包含2），默认相关度优先，
     *     同时保留全文命中兜底。召回只是候选，不代表放行或签发。
     *   · 性能：列表每页 30 张；浏览器只保留当前页与当前卡文字。
     * ⚠️ hooks 全部写在早退之前，数量恒定（旧测试会真跑首渲染）。
     */
    function EnterpriseCard(props) {
      var sd=props.source,info=sd.standard||{lock:'当前宿主未提供企标分类。'},applied=info.card;
      var ref=useRef(null),upload=useRef(null),busy=useState(false),error=useState(''),checked=useState(false);
      var help=props.mode==='help',initial={id:sd.id,field:info.candidate,issuer:'本企业',title:sd.title,text:'',
        doc:'',version:'',clause:'',scope:'',until:'',evidence:'',change:''};
      var form=useState(applied||initial),v=form[0];
      var lock=info.lock || (sd.draft&&sd.draft.archivedAt?'此卡已归档，请先恢复。':'');
      useEffect(function(){
        var node=ref.current;
        if(node&&!node.open)node.showModal();
        return function(){if(node&&node.open)node.close();};
      },[]);
      function change(next){form[1](next);checked[1](false);error[1]('');}
      function field(key,label,placeholder){
        return h('label',{key:key},label,h('input',{type:key==='until'?'date':'text',value:v[key],placeholder:placeholder||'',
          maxLength:key==='change'?1500:300,onChange:function(e){change(Object.assign({},v,{[key]:e.target.value}));}}));
      }
      function btn(label,click,css,disabled){return h('button',{type:'button',className:css||'',disabled:busy[0]||disabled,onClick:click},label);}
      function ingest(e){
        var f=e.target.files[0];e.target.value='';
        if(!f)return;
        if(f.size>600000)return error[1]('文件过大，请导入单张卡。');
        busy[1](true);checked[1](false);
        f.text().then(function(raw){
          raw=raw.replace(/^\uFEFF/,'');
          var doc=/\.json$/i.test(f.name)?JSON.parse(raw):{text:raw};
          if(!doc || typeof doc.text!=='string'||!doc.text.trim()||doc.text.length>48000||doc.text.includes('\0'))
            throw Error('请提供 UTF-8 单卡正文，最多 48,000 字。JSON 的正文字段为 text。');
          if(doc.id&&doc.id!==sd.id)throw Error('文件卡号 '+String(doc.id)+' 与当前卡 '+sd.id+' 不同，请切换到对应卡。');
          if(doc.field&&doc.field!==info.candidate)throw Error('文件的可改项与当前卡不一致。');
          if(doc.issuer&&doc.issuer!=='本企业')throw Error('外厂标准须先由本企业核验采用。');
          var next=Object.assign({},initial);
          Object.keys(next).forEach(function(k){if(typeof doc[k]==='string'&&k!=='id'&&k!=='field')next[k]=doc[k];});
          change(next);
        }).catch(function(err){error[1]('导入失败。'+err.message);}).finally(function(){busy[1](false);});
      }
      function download(){
        var a=document.createElement('a');
        a.href=URL.createObjectURL(new Blob([JSON.stringify(applied||Object.assign({},initial,{text:sd.text}),null,2)],{type:'application/json'}));
        a.download=sd.id+(applied?'-企业卡':'-企业卡模板')+'.json';a.click();
        setTimeout(function(){URL.revokeObjectURL(a.href);},1500);
      }
      function save(revert){
        if(revert&&!window.confirm('撤销 '+sd.id+' 的企业版，恢复此前使用的卡片？相关分析需要重新核对。'))return;
        busy[1](true);
        engCardsPost({action:revert?'enterprise-reset':'enterprise-apply',id:sd.id,baseRevision:info.revision,
          card:revert?undefined:v,confirmed:checked[0]}).then(function(r){
            busy[1](false);
            if(!r.ok){error[1](r.error);return;}
            props.done(revert?'已撤销企业版，恢复原有卡片':'已替换工作卡，工程采用前将核对适用性');
          });
      }
      var old=sd.draft&&sd.draft.hasText?'原有草稿':'原卡正文';
      return h('dialog',{className:'eng-standard',ref:ref,'aria-label':help?'企业卡说明':'替换企业卡',
        onCancel:function(e){e.preventDefault();if(!busy[0])props.close();}},
        h('div',{className:'es-row es-bar'},h('b',null,help?'企业卡怎么用？':'替换企业卡'),h('span',{className:'es-key'},sd.id),btn('关闭',props.close)),
        h('div',{className:'es-body'},
          h('div',{className:'es-note'},
            h('span',{className:'es-key'},'变更范围'),h('strong',null,(info.decision||'待核')+
              (lock?'':info.routed?' · 命中设计题后需确认采用':' · 仅替换资料库工作卡，尚未接入自动派题')),
            h('span',{className:'es-key'},'可以改'),h('span',null,info.lock?'暂不可改':info.candidate),
            h('span',{className:'es-key'},'必须保留'),h('span',null,info.retain||'原卡与原标准'),
            h('span',{className:'es-key'},'核对要求'),h('span',null,[info.review,info.enterprise_context].filter(Boolean).join(' · ')),
            h('span',{className:'es-key'},'来源线索'),h('span',null,(info.codes||[]).join('、')||(info.sources||[]).join('、')||'无明确编号，需另核'),
            h('span',{className:'es-key'},'下游候选'),h('span',null,(info.consumers||[]).join('、')||'根据任务依赖核对')),
          lock?h('div',{className:'es-warning'},lock):null,
          info.expired?h('div',{className:'es-warning'},'企业版已过期，请更新或撤销。'):null,
          help?h('div',null,
            h('strong',null,'拿到同事的卡片后'),
            h('p',null,'选中对应卡号，点“替换企业卡”。可导入 JSON、Markdown 或 TXT，也能直接粘贴。下载模板后保留卡号和可改项，JSON 里用 text 存正文。'),
            h('strong',null,'哪些内容会生效？'),
            h('p',null,'工作副本展示导入的全文。仅已接入选卡规则的设计题会收到相应企业卡，采用范围限上方可改项。正文不能改变公式、实测值、角色权限或审批步骤。普通编辑只改展示草稿。'),
            h('strong',null,'怎样撤回？'),
            h('p',null,'点“管理企业卡”再点“撤销企业版”。原卡和已有草稿保留。改版后受影响任务要重算，旧签核不能继续登记。')):null,
          !help&&!lock?h(React.Fragment,null,
            h('div',{className:'es-row'},btn('选择卡片文件',function(){upload.current.click();},'es-go'),
              h('input',{hidden:true,style:{display:'none'},ref:upload,type:'file',accept:'.json,.md,.txt,.markdown',onChange:ingest}),
              btn(applied?'导出企业卡':'下载当前卡模板',download),h('small',null,'支持 JSON、MD、TXT，或直接粘贴正文')),
            h('div',{className:'es-pair'},h('div',null,old,h('pre',null,sd.text)),
              h('label',null,'企业卡正文',h('textarea',{value:v.text,maxLength:48000,placeholder:'在这里粘贴同事提供的单张卡片',
                onChange:function(e){change(Object.assign({},v,{text:e.target.value}));}}))),
            applied?h('small',null,'当前企业版 · '+applied.doc+' / '+applied.version+' · '+applied.change):null,
            field('change','本次变更值或规则',sd.id==='V2-H01-003'?'优先模数，例如 2.5, 2，单位 mm':info.candidate),
            h('div',{className:'es-fields'},field('title','工作卡标题'),field('doc','企业文件号'),field('version','版次'),
              field('clause','条款'),field('scope','适用对象'),field('until','有效期至')),
            field('evidence','审批凭据','已批准文件的记录号或可核验位置'),
            h('label',null,h('input',{type:'checkbox',checked:checked[0],onChange:function(e){checked[1](e.target.checked);}}),
              ' 我已核对本企业采用依据、适用范围、强制要求和合同，确认仅在可改范围内替换。')):null),
        h('div',{className:'es-row es-bar es-actions'},
          error[0]?h('span',{role:'alert',className:'es-warning',style:{flex:1}},error[0]):null,
          applied&&!help?btn('撤销企业版',function(){save(true);}):null,
          help&&!lock?btn(applied?'管理企业卡':'替换企业卡',props.open,'es-go'):null,
          !help&&!lock?btn(busy[0]?'处理中…':'确认替换',function(){save(false);},'es-go',!checked[0]||!v.text.trim()):null));
    }
    function saveCardJSON(name,value){
      var a=document.createElement('a');
      a.download=name;
      a.href=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
      a.click();
      setTimeout(function(){URL.revokeObjectURL(a.href);},10000);
    }

    async function readCompanyFiles(files,common){
      var index=await engCardsFetch(ENG_CARDS_URL+'?action=enterprise-map');
      if(!index.ok||!index.items)throw Error(index.error||'请重启桌面端，加载批量接口');
      var ids=new Map(), titles=new Map(), rows=[], seen=new Map();
      index.items.forEach(function(r){
        ids.set(r.id.toUpperCase(),r);
        titles.set(r.title,titles.has(r.title)?null:r);
      });
      function hints(s){
        var found=[];
        (s.toUpperCase().match(/[A-Z0-9]+(?:-[A-Z0-9]+)+/g)||[]).forEach(function(token){
          if(ids.has(token)){found.push(token);return;}
          var words=token.split('-');
          for(var i=0;i<words.length-1;i++){
            for(var j=Math.min(words.length,i+5);j>i+1;j--){
              var k=words.slice(i,j).join('-');
              if(ids.has(k)){found.push(k);break;}
            }
          }
        });
        return found;
      }
      for(const file of files){
        var path=file.webkitRelativePath||file.name, stem=file.name.replace(/\.[^.]+$/,'');
        function add(data,defaults,source,heading){
          var row={source:source};
          rows.push(row);
          try{
            if(!data||typeof data!=='object'||Array.isArray(data))throw Error('需要卡片对象');
            var keys=new Set(hints(stem).concat(hints(heading||'')));
            if(titles.get(stem))keys.add(titles.get(stem).id.toUpperCase());
            if(titles.get(data.title))keys.add(titles.get(data.title).id.toUpperCase());
            if(data.id!=null){
              if(typeof data.id!=='string'||!ids.has(data.id.trim().toUpperCase()))throw Error('未收录的卡号 '+data.id);
              keys.add(data.id.trim().toUpperCase());
            }
            if(keys.size>1)throw Error('卡号冲突 '+Array.from(keys).join('、'));
            var target=ids.get(Array.from(keys)[0]);
            if(!target)throw Error('无法唯一匹配，请在文件名或卡片中标注卡号');
            row.id=target.id;
            row.title=target.title;
            if(target.lock)throw Error(target.lock);
            if(seen.has(row.id)){
              seen.get(row.id).error='同批卡号重复，未采用';
              throw Error('同批卡号重复，未采用');
            }
            seen.set(row.id,row);
            var card={id:row.id,title:target.title,field:target.field,issuer:'本企业',...defaults,...data};
            card.id=row.id;
            if(card.decision!=null&&card.decision!==target.decision)throw Error('可改类别已变，请更新模板');
            delete card.decision; delete card.retain; delete card.codes;
            Object.keys(common).forEach(function(k){if(card[k]==null||card[k]==='')card[k]=common[k];});
            var labels={doc:'企业文件号',version:'版本',clause:'条款',scope:'适用对象',until:'有效期',evidence:'审批凭据',text:'正文 text',change:'变更值 change',title:'标题'};
            var missing=Object.keys(labels).filter(function(k){return typeof card[k]!=='string'||!card[k].trim();});
            if(missing.length)throw Error('缺少或格式错误 · '+missing.map(function(k){return labels[k];}).join('、'));
            row.decision=target.decision;
            row.routed=target.routed;
            row.card=card;
          }catch(e){row.error=e.message;}
        }
        try{
          if(!/\.(jsonl?|md|txt)$/i.test(file.name))throw Error('不支持此格式');
          if(file.size>32*1024*1024)throw Error('单个文件超过 32 MB，请拆分');
          var raw=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).trim();
          if(!raw)throw Error('空文件');
          if(/\.jsonl$/i.test(file.name)){
            raw.split(/\r?\n/).forEach(function(line,i){
              if(!line.trim())return;
              try{add(JSON.parse(line),{},path+' L'+(i+1));}
              catch(e){rows.push({source:path+' L'+(i+1),error:e.message});}
            });
          }else if(/\.json$/i.test(file.name)){
            var pack=JSON.parse(raw), many=Array.isArray(pack)||Array.isArray(pack?.cards);
            var list=Array.isArray(pack)?pack:many?pack.cards:[pack], defaults=pack?.defaults||{};
            if(many&&Object.keys(defaults).some(function(k){return !Object.hasOwn(common,k)&&k!=='issuer';}))throw Error('公共字段仅允许文件资料与签发方');
            var before=rows.length;
            list.forEach(function(c,i){
              if(many&&c?.text===''&&c.change==='')return;
              add(c,many?defaults:{},many?path+' #'+(i+1):path);
            });
            if(rows.length===before)throw Error('没有已填写的卡片');
          }else{
            if(raw.length>48000)throw Error('单卡正文最多 48,000 字，请按卡拆分');
            var first=raw.split('\n',1)[0], change=raw.match(/^[ \t]*变更值[：:][ \t]*(.+)$/m);
            var headings=raw.match(/^#{1,6}\s+[^\r\n]+/gm)||[];
            if(headings.some(function(line){return line!==first&&hints(line).length;}))throw Error('发现其他卡号标题，请按卡拆分');
            if(!change&&raw.length>1500)throw Error('长正文请单列一行「变更值：…」');
            add({text:raw,change:change?change[1].trim():raw},{},path,first);
          }
        }catch(e){rows.push({source:path,error:e.message});}
      }
      return rows;
    }

    // 同一批先全量查重，再按宿主请求体上限分段。每张卡独立结算。
    async function runCompanyBatch(rows,apply,progress){
      var pending=rows.filter(function(r){return !r.error&&(!apply||r.selected);});
      for(var i=0;i<pending.length;){
        var start=i, items=[], bytes=0;
        while(i<pending.length&&items.length<100){
          var r=pending[i], item={card:r.card,baseRevision:r.baseRevision};
          var size=new Blob([JSON.stringify(item)]).size;
          if(size>1800000){
            if(items.length)break;
            r.error='卡片超过传输上限';i++;start=i;continue;
          }
          if(bytes+size>1800000)break;
          items.push(item);bytes+=size;i++;
        }
        if(!items.length)continue;
        progress((apply?'正在替换 ':'正在检查 ')+i+' / '+pending.length);
        var reply=await engCardsPost({action:apply?'enterprise-batch':'enterprise-preview',confirmed:apply,items:items});
        if(!reply.ok||reply.results?.length!==items.length){
          pending.slice(start).forEach(function(row,k){
            row.error=k>=items.length?'未提交':(reply.error||'未收到完整回执')+(apply?'，请重新检查写入状态':'');
          });
          break;
        }
        reply.results.forEach(function(result,k){
          var row=pending[start+k];
          if(!result.ok||result.id!==row.id)row.error=result.error||'返回卡号不匹配';
          else if(apply){row.applied=!result.unchanged;row.unchanged=result.unchanged;}
          else{
            row.previous=result.previous;row.baseRevision=result.baseRevision;
            row.unchanged=result.unchanged;row.selected=!result.unchanged;
          }
        });
      }
      return rows;
    }

    function EnterpriseBatch(props){
      var dialog=useRef(null), folder=useRef(null), picker=useRef(null);
      var [files,setFiles]=useState([]),[rows,setRows]=useState([]),[page,setPage]=useState(0);
      var [busy,setBusy]=useState(''),[error,setError]=useState(''),[done,setDone]=useState(false);
      var [confirm,setConfirm]=useState(false),[onlyIssues,setIssues]=useState(false);
      var fields={doc:'企业文件号',version:'版本',clause:'条款',scope:'适用对象',until:'有效期至',evidence:'审批凭据'};
      var [common,setCommon]=useState({doc:'',version:'',clause:'',scope:'',until:'',evidence:''});
      useEffect(function(){folder.current.setAttribute('webkitdirectory','');dialog.current.showModal();},[]);
      function reset(){
        setRows([]);setPage(0);setConfirm(false);setDone(false);setIssues(false);setError('');
      }
      function choose(e){
        if(!e.target.files.length)return;
        reset();setFiles(Array.from(e.target.files));e.target.value='';
      }
      async function run(apply){
        if(busy||(apply&&(!confirm||!selected||done)))return;
        if(!apply)reset();
        setBusy('正在读取…');
        try{
          var data=apply?rows.map(function(r){return {...r};}):await readCompanyFiles(files,common);
          setRows(await runCompanyBatch(data,apply,setBusy));
          setDone(apply);setPage(0);setIssues(false);
        }catch(e){setError(e.message);}
        finally{if(apply)props.reload();setBusy('');setConfirm(false);}
      }
      var issues=rows.filter(function(r){return r.error;});
      var ready=rows.filter(function(r){return !r.error&&!r.unchanged;});
      var selected=ready.filter(function(r){return r.selected;}).length;
      var visible=onlyIssues?issues:rows;
      function btn(name,click,disabled,primary){
        return h('button',{type:'button',disabled:!!busy||disabled,onClick:click,className:primary?'es-go':''},name);
      }
      function toggle(target,value){
        setConfirm(false);
        setRows(rows.map(function(r){return (!target||r===target)&&!r.error&&!r.unchanged?{...r,selected:value}:r;}));
      }
      return h('dialog',{className:'eng-standard',ref:dialog,'aria-label':'批量替换企业卡',
        onCancel:function(e){e.preventDefault();if(!busy)props.close();}},
        h('div',{className:'es-row es-bar'},h('b',null,'批量替换企业卡'),btn('关闭',props.close)),
        h('div',{className:'es-body'},
          h('div',null,'可选整个文件夹（含子目录）或多个文件。支持 UTF-8 的 JSON、JSONL、MD、TXT。按卡号或唯一同名标题匹配，重复和冲突项跳过。'),
          h('details',null,h('summary',null,'如何准备文件？'),
            '层级 → 企业可替换的标准卡 → 导出筛选清单。填写 change（变更值）和 text（正文），未填的模板行自动跳过。JSON 支持单卡、数组或模板包，JSONL 每行一卡。MD / TXT 每个文件一张，文件名或首行写卡号，长正文请单列「变更值：…」，短文未注明时采用全文。只更新企业工作副本，未接入分析流程的卡仅入库。'),
          h('input',{type:'file',ref:folder,multiple:true,onChange:choose,style:{display:'none'}}),
          h('input',{type:'file',ref:picker,multiple:true,accept:'.md,.txt,.json,.jsonl',onChange:choose,style:{display:'none'}}),
          h('div',{className:'es-row'},btn('选择文件夹',function(){folder.current.click();}),btn('选择多个文件',function(){picker.current.click();}),
            files.length?'已选 '+files.length+' 个文件':'尚未选择文件'),
          h('details',{open:!rows.length},h('summary',null,'共用资料 · 仅补空项，已填内容优先'),
            h('div',{className:'es-fields'},Object.keys(fields).map(function(k){
              return h('label',{key:k},fields[k],h('input',{type:k==='until'?'date':'text',disabled:!!busy,value:common[k],maxLength:300,
                onChange:function(e){reset();setCommon({...common,[k]:e.target.value});}}));
            }))),
          h('div',{className:'es-row'},btn('检查匹配',function(){run(false);},!files.length,!rows.length),
            h('span',{role:'status'},busy||(rows.length?'共 '+rows.length+' 项 · '+(done?'已替换 '+rows.filter(function(r){return r.applied;}).length:'可采用 '+ready.length)+' · 未变化 '+(rows.length-ready.length-issues.length)+' · 异常 '+issues.length:''))),
          error?h('div',{role:'alert',className:'es-warning'},error):null,
          rows.length?h('div',{className:'es-row'},
            !done?btn(selected===ready.length?'取消全选':'全选可用项',function(){toggle(null,selected!==ready.length);},!ready.length):null,
            issues.length?btn(onlyIssues?'显示全部':'只看异常',function(){setIssues(!onlyIssues);setPage(0);}):null,
            btn('下载处理结果',function(){saveCardJSON('企业卡处理结果.json',rows);}),
            visible.length>25?h('div',{className:'es-row'},btn('上一页',function(){setPage(page-1);},page===0),page+1+' / '+Math.ceil(visible.length/25),
              btn('下一页',function(){setPage(page+1);},(page+1)*25>=visible.length)):null):null,
          h('div',null,visible.slice(page*25,page*25+25).map(function(r,i){
            var c=r.card;
            return h('div',{className:'es-result',key:page+'-'+i+'-'+r.source},
              h('label',null,!done&&!r.error&&!r.unchanged?h('input',{type:'checkbox',disabled:!!busy,checked:!!r.selected,onChange:function(e){toggle(r,e.target.checked);}}):null,
                h('strong',{className:r.error?'es-warning':'es-key'},r.error|| (r.applied?'已替换':r.unchanged?'未变化':done?'未勾选':'可采用')),' · ',r.source),
              r.id?h('small',null,r.id,' ',r.title):null,
              c&&!r.error?h('div',null,r.decision,' · ',String(c.field),r.routed?' · 分析已接入':' · 仅入库',
                h('small',null,r.previous?r.previous.doc+' '+r.previous.version+' · '+r.previous.change:'原卡',' → ',c.doc,' ',c.version,' · ',c.change),
                h('details',null,h('summary',null,'查看正文与凭据'),h('small',null,c.clause,' · ',c.scope,' · ',c.evidence,' · 有效至 ',c.until,'\n',c.text))):null);
          }))),
        !done&&ready.length?h('div',{className:'es-row es-bar es-actions'},
          h('label',null,h('input',{type:'checkbox',checked:confirm,disabled:!!busy||!selected,onChange:function(e){setConfirm(e.target.checked);}}),' 已核对本企业审批、适用要求、合同和变更范围'),
          btn('确认替换 '+selected+' 张',function(){run(true);},!confirm||!selected,true)):null);
    }

    function EngExpertCards(props) {
      var enterpriseMode=useState(null);
      var batch=useState(false), group=useState(''), listQuery=useRef('');
      var listSt = useState({ stage: 'loading', data: null, err: '', code: '', hint: '' });
      var LS = listSt[0];
      var setLS = listSt[1];
      var qSt = useState('');
      var query = qSt[0];
      var setQuery = qSt[1];
      var dqSt = useState('');
      var dq = dqSt[0];
      var setDq = dqSt[1];
      var volSt = useState('');
      var vol = volSt[0];
      var setVol = volSt[1];
      var layerSt = useState('');
      var layer = layerSt[0];
      var setLayer = layerSt[1];
      var domainSt = useState('');
      var domain = domainSt[0];
      var setDomain = domainSt[1];
      var kindSt = useState('');
      var kind = kindSt[0];
      var setKind = kindSt[1];
      var forceSt = useState('');
      var force = forceSt[0];
      var setForce = forceSt[1];
      var statusSt = useState('active');
      var status = statusSt[0];
      var setStatus = statusSt[1];
      var sortSt = useState('auto');
      var sort = sortSt[0];
      var setSort = sortSt[1];
      var pageSt = useState(0);
      var page = pageSt[0];
      var setPage = pageSt[1];
      var reloadSt = useState(0);
      var reload = reloadSt[0];
      var setReload = reloadSt[1];
      var pickSt = useState('');
      var picked = pickSt[0];
      var setPicked = pickSt[1];
      var textSt = useState({ stage: 'idle', id: '', data: null, err: '' });
      var TX = textSt[0];
      var setTX = textSt[1];
      var editSt = useState({ on: false, text: '', title: '', dirty: false });
      var ED = editSt[0];
      var setED = editSt[1];
      var savingSt = useState(false);
      var saving = savingSt[0];
      var setSaving = savingSt[1];
      var copiedSt = useState('');
      var copied = copiedSt[0];
      var setCopied = copiedSt[1];
      var flashSt = useState(null);
      var flash = flashSt[0];
      var setFlash = flashSt[1];
      var seqRef = useRef({ list: 0, text: 0 });
      var aliveRef = useRef(true);
      var debounceRef = useRef(null);
      var copyTimerRef = useRef(null);
      var flashTimerRef = useRef(null);
      var active = !props || props.active !== false;

      var showFlash = function (tone, text) {
        if (!aliveRef.current) return;
        setFlash({ tone: tone, text: text });
        if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
        flashTimerRef.current = setTimeout(function () { if (aliveRef.current) setFlash(null); }, 4500);
      };
      var bumpReload = function () { setReload(function (n) { return n + 1; }); };

      // 搜索防抖（220ms）。
      useEffect(function () {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(function () { if (aliveRef.current) setDq(query); }, 220);
        return function () { if (debounceRef.current) clearTimeout(debounceRef.current); };
      }, [query]);
      useEffect(function () {
        aliveRef.current = true;
        return function () {
          aliveRef.current = false;
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
          if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
        };
      }, []);
      // 目录：仅在激活时取数。所有筛选变化由事件处理函数同步 setPage(0)。
      useEffect(function () {
        if (!active) return undefined;
        var seq = ++seqRef.current.list;
        var params = ['action=list', 'limit=' + ENG_CARDS_PAGE, 'offset=' + (page * ENG_CARDS_PAGE)];
        if (dq) params.push('q=' + encodeURIComponent(dq));
        if (vol) params.push('vol=' + encodeURIComponent(vol));
        if (layer) params.push('layer=' + encodeURIComponent(layer));
        if (layer==='enterprise' && group[0]) params.push('scope='+encodeURIComponent(group[0]));
        if (domain) params.push('domain=' + encodeURIComponent(domain));
        if (kind) params.push('kind=' + encodeURIComponent(kind));
        if (force) params.push('force=' + encodeURIComponent(force));
        if (status && status !== 'active') params.push('status=' + encodeURIComponent(status));
        if (sort && sort !== 'auto') params.push('sort=' + encodeURIComponent(sort));
        engCardsFetch(ENG_CARDS_URL + '?' + params.join('&')).then(function (j) {
          if (!aliveRef.current || seq !== seqRef.current.list) return;
          if (!j || j.ok !== true) {
            setLS({ stage: 'failed', data: null, err: (j && j.error) || '专家卡索引不可用', code: (j && j.code) || '', hint: (j && j.hint) || '' });
            return;
          }
          listQuery.current=ENG_CARDS_URL+'?'+params.join('&');
          setLS({ stage: 'ready', data: j, err: '', code: '', hint: '' });
        });
        return undefined;
      }, [active, reload, page, dq, vol, layer, group[0], domain, kind, force, status, sort]);

      var listData = LS.data || null;
      var items = listData && Array.isArray(listData.items) ? listData.items : [];
      var selectedId = '';
      if (items.length) {
        selectedId = String(picked || '');
        var onPage = false;
        for (var i = 0; i < items.length; i++) if (String(items[i].id) === selectedId) { onPage = true; break; }
        if (!onPage) selectedId = String(items[0].id);
      }
      var focusId = selectedId;

      // 当前卡文字：一次只取这一张；切卡立即丢弃上一张。
      useEffect(function () {
        if (!active || !focusId) return undefined;
        var seq = ++seqRef.current.text;
        setTX({ stage: 'loading', id: focusId, data: null, err: '' });
        engCardsFetch(ENG_CARDS_URL + '?action=source&id=' + encodeURIComponent(focusId)).then(function (j) {
          if (!aliveRef.current || seq !== seqRef.current.text) return;
          if (!j || j.ok !== true) {
            setTX({ stage: 'failed', id: focusId, data: null, err: (j && j.error) || '原文不可读取' });
            return;
          }
          setTX({ stage: 'ready', id: focusId, data: j, err: '' });
        });
        return undefined;
      }, [active, focusId, reload]);

      var meta = (listData && listData.meta) || {};
      var facets = (listData && listData.facets) || { vols: [], layers: [], domains: [], kinds: [], forces: [] };
      var total = listData && typeof listData.total === 'number' ? listData.total : 0;
      var pageCount = Math.max(1, Math.ceil(total / ENG_CARDS_PAGE));
      var hasFilter = !!(dq || vol || layer || domain || kind || force || status !== 'active' || sort !== 'auto');
      var loading = LS.stage === 'loading';
      var txReady = TX.stage === 'ready' && TX.data && TX.id === selectedId;
      var txDraft = txReady ? TX.data.draft : null;
      var editedNow = !!(txDraft && txDraft.hasText);
      var archivedNow = !!(txDraft && txDraft.archivedAt);

      var onQuery = function (ev) { setQuery(String((ev && ev.target && ev.target.value) || '')); setPage(0); setPicked(''); };
      var quickSearch = function (term) { setQuery(term); setDq(term); setPage(0); setPicked(''); };
      var makeSelect = function (setter) { return function (ev) { setter(String((ev && ev.target && ev.target.value) || '')); setPage(0); setPicked(''); }; };
      var onVol = makeSelect(setVol);
      var onLayer = function(e){
        group[1]('');
        if(e.target.value==='enterprise')setStatus('active');
        makeSelect(setLayer)(e);
      };
      var downloadCards=async function(){
        var j=await engCardsFetch(listQuery.current+'&template=1');
        if(!j.ok||!j.cards)return showFlash('bad',j.error||'导出失败，请刷新重试');
        saveCardJSON('企标可改清单-'+j.cards.length+'.json',{defaults:{doc:'',version:'',clause:'',scope:'',until:'',evidence:''},cards:j.cards});
      };
      var onDomain = makeSelect(setDomain);
      var onKind = makeSelect(setKind);
      var onForce = makeSelect(setForce);
      var onSort = makeSelect(setSort);
      var onStatus = function (st) {
        if(st==='archived' && layer==='enterprise'){setLayer('');group[1]('');}
        setStatus(st); setPage(0); setPicked('');
      };
      var resetAll = function () {
        group[1]('');
        setQuery(''); setDq(''); setVol(''); setLayer(''); setDomain(''); setKind(''); setForce('');
        setStatus('active'); setSort('auto'); setPage(0); setPicked('');
      };
      var turnPage = function (next) { setPage(Math.max(0, Math.min(pageCount - 1, next))); setPicked(''); };
      var pickCard = function (id) { setPicked(String(id)); setED({ on: false, text: '', title: '', dirty: false }); };

      var startEdit = function () {
        if (!txReady) return;
        setFlash(null);
        setED({ on: true, text: String(TX.data.text || ''), title: String(TX.data.title || ''), dirty: false });
      };
      var cancelEdit = function () { setED({ on: false, text: '', title: '', dirty: false }); };
      var saveEdit = function () {
        if (saving || !txReady || !ED.on) return;
        if (ED.text.length > 200000) { showFlash('bad', '文字过长（上限 200000 字符）'); return; }
        setSaving(true);
        engCardsPost({ action: 'save', id: selectedId, text: ED.text, title: ED.title, baseUpdatedAt: txDraft ? (txDraft.updatedAt || null) : null }).then(function (j) {
          if (!aliveRef.current) return;
          setSaving(false);
          if (!j || j.ok !== true) {
            if (j && j.code === 'VERSION_CONFLICT') showFlash('bad', '这张卡已被另一个窗口或上一次保存更新：请复制你的文字，取消后重新编辑再保存。');
            else showFlash('bad', '保存失败：' + ((j && j.error) || '未知原因'));
            return;
          }
          setED({ on: false, text: '', title: '', dirty: false });
          showFlash('ok', '已保存到草稿（原始索引与原文没有改动）');
          bumpReload();
        });
      };
      var cardAction = function (action, okText) {
        if (saving) return;
        setSaving(true);
        engCardsPost({ action: action, id: selectedId }).then(function (j) {
          if (!aliveRef.current) return;
          setSaving(false);
          if (!j || j.ok !== true) { showFlash('bad', '操作失败：' + ((j && j.error) || '未知原因')); return; }
          setED({ on: false, text: '', title: '', dirty: false });
          showFlash('ok', okText);
          bumpReload();
        });
      };
      var doCopy = function (text) {
        if (!text) return;
        engCatalogCopy(text).then(function (ok) {
          if (!ok || !aliveRef.current) return;
          setCopied('src');
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = setTimeout(function () { if (aliveRef.current) setCopied(''); }, 1500);
        });
      };

      var selectHtml = function (label, value, onChange, options, numeric, withAll) {
        var opts = (options || []).map(function (f) {
          var caption = numeric ? (engIsEnglish() ? 'Volume ' + f.value : '第 ' + f.value + ' 卷') : engTranslateRaw(String(f.value));
          return [String(f.value), f.label ? String(f.label) : caption + (engIsEnglish() ? ' (' + f.count + ')' : '（' + f.count + '）')];
        });
        if (withAll !== false) opts = [['', '全部']].concat(opts);
        return h('label', { className: 'eng-cards-select' },
          h('span', null, label),
          h('select', { value: value, 'aria-label': engIsEnglish() ? engTranslateRaw(label) : '按' + label + '筛选', onChange: onChange },
            opts.map(function (o) { return h('option', { key: label + '-' + o[0], value: o[0] }, o[1]); })));
      };

      // ── 头部：标题 + 说明 + KPI + 刷新 ──
      var header = h('div', { className: 'eng-cards-head' },
        h('div', { className: 'eng-cards-head-main' },
          h('div', { className: 'eng-cards-crumb' }, h('span', null, '工程设计分析'), h('i', { 'aria-hidden': true }, '/'), h('b', null, '专家卡子目录')),
          h('h3', { className: 'eng-cards-h' }, '专家卡'),
          h('p', { className: 'eng-cards-sub' }, meta.standardError||'在「层级」筛选企业可替换的标准卡，查看可改项并导出清单。原卡只读。'),
          listData
            ? h('div', { className: 'eng-cards-kpis', 'aria-label': '专家卡概览' },
                h('span', { className: 'eng-cards-kpi' }, '共 ', h('b', null, Number(meta.cards || total).toLocaleString('en-US')), ' 张'),
                h('span', { className: 'eng-cards-kpi' }, '当前列表 ', h('b', null, Number(total).toLocaleString('en-US')), ' 张'),
                meta.catalogSource === 'xlsx'
                  ? h('span', { className: 'eng-cards-kpi src' }, '分类：七卷分类总表')
                  : h('span', { className: 'eng-cards-kpi warn', title: meta.catalogError || '已回退到索引同名字段' }, '分类：索引字段（未用总表）'),
                Number(meta.archived) > 0
                  ? h('span', { className: 'eng-cards-kpi arch' }, '已归档 ', h('b', null, String(meta.archived)), ' 张')
                  : null)
            : null),
        h('div', { className: 'eng-cards-head-actions' },
          h('button',{type:'button',className:'eng-cards-btn primary',disabled:!!meta.standardError,onClick:function(){batch[1](true);}},'批量替换企业卡'),
          h('button', {
            type: 'button', className: 'eng-cards-btn', disabled: loading,
            'aria-label': loading ? '正在刷新专家卡' : '刷新专家卡', title: '重新读取列表与当前卡',
            onClick: bumpReload,
          }, h(EngCatalogIcon, { name: 'refresh', size: 13 }), loading ? '读取中…' : '刷新')));

      var body = null;
      if (loading && !listData) {
        body = h('div', { className: 'eng-cards-empty' },
          h('div', { className: 'eng-cat-state eng-cards-state', role: 'status', 'aria-live': 'polite' },
            h('span', { className: 'eng-cat-state-ico' }, h('span', { className: 'eng-cat-spinner', 'aria-hidden': true })),
            h('p', { className: 'eng-cat-state-title' }, '正在读取专家卡索引…')));
      } else if (LS.stage === 'failed' && !listData) {
        body = h('div', { className: 'eng-cards-empty' },
          h('div', { className: 'eng-cat-state eng-cards-state eng-cat-state-error', role: 'alert' },
            h('span', { className: 'eng-cat-state-ico' }, h(EngCatalogIcon, { name: 'layers', size: 22 })),
            h('p', { className: 'eng-cat-state-title' }, '专家卡索引读取失败'),
            h('p', { className: 'eng-cat-state-text' },
              LS.code === 'HOST_NOT_RELOADED'
                ? '专家卡目录暂时读不到：宿主还没有加载 /expert-cards 端点。请完全退出并重开 DSH 后再试。'
                : (LS.err || '未知原因') + (LS.hint ? ' ' + LS.hint : '')),
            h('button', { type: 'button', className: 'eng-cards-btn primary', onClick: bumpReload }, h(EngCatalogIcon, { name: 'refresh', size: 13 }), '重新读取')));
      } else if (listData && listData.installed === false) {
        // 【2026-12-19】专家卡包尚未下载：显示空白态，不伪造卡片，也不去别处找数据。
        body = h('div', { className: 'eng-cards-empty' },
          h('div', { className: 'eng-cat-state eng-cards-state', role: 'status', 'aria-live': 'polite' },
            h('span', { className: 'eng-cat-state-ico' }, h(EngCatalogIcon, { name: 'layers', size: 22 })),
            h('p', { className: 'eng-cat-state-title' }, '专家卡尚未下载'),
            h('p', { className: 'eng-cat-state-text' }, '请在工程模式首次启动弹窗第 2 步下载专家卡；下载完成后这里才会显示卡片。'),
            h('button', { type: 'button', className: 'eng-cards-btn primary', onClick: bumpReload }, h(EngCatalogIcon, { name: 'refresh', size: 13 }), '重新读取')));
      } else if (listData) {
        var toolbar = h('div', { key: 'toolbar', className: 'eng-cards-toolbar' },
          h('label', { className: 'eng-cards-search' },
            h('span', { className: 'eng-cat-search-ico', 'aria-hidden': true }, h(EngCatalogIcon, { name: 'search', size: 14 })),
            h('input', {
              type: 'text', role: 'searchbox', value: query,
              'aria-label': '搜索专家卡：关键词、卡号、标题', placeholder: '搜关键词、卡号或标题…',
              autoComplete: 'off', spellCheck: false, onChange: onQuery,
            }),
            query ? h('button', { type: 'button', className: 'eng-cat-search-x', 'aria-label': '清空搜索', title: '清空搜索', onClick: function () { setQuery(''); setDq(''); setPage(0); setPicked(''); } }, '×') : null),
          selectHtml('卷别', vol, onVol, facets.vols, true),
          selectHtml('层级', layer, onLayer, (facets.layers||[]).concat([{value:'enterprise',label:engIsEnglish() ? 'Company replacements (' + (meta.eligible || 0) + ')' : '企业可替换的标准卡（'+(meta.eligible||0)+'）'}]), false),
          selectHtml('领域', domain, onDomain, facets.domains, false),
          selectHtml('性质', kind, onKind, facets.kinds, false),
          selectHtml('约束', force, onForce, facets.forces, false),
          selectHtml('排序', sort, onSort, [
            { value: 'auto', label: '自动（有关键词按召回）' },
            { value: 'recall', label: '召回相关度优先' },
            { value: 'index', label: '索引原顺序' },
          ], false, false),
          h('div', { className: 'eng-cards-status', role: 'group', 'aria-label': '按归档状态筛选' },
            h('button', { type: 'button', 'aria-pressed': status === 'active' ? 'true' : 'false', onClick: function () { onStatus('active'); } }, '在库 ', h('span', { className: 'n' }, String(meta.active == null ? meta.cards || 0 : meta.active))),
            h('button', { type: 'button', 'aria-pressed': status === 'archived' ? 'true' : 'false', onClick: function () { onStatus('archived'); } }, '已归档 ', h('span', { className: 'n' }, String(meta.archived || 0))),
            h('button', { type: 'button', 'aria-pressed': status === 'all' ? 'true' : 'false', onClick: function () { onStatus('all'); } }, '全部')),
          hasFilter ? h('button', { type: 'button', className: 'eng-cards-btn ghost', onClick: resetAll }, '重置') : null);

        var quick = layer==='enterprise'?h('div',{className:'eng-cards-quick',role:'group','aria-label':'企业可改范围'},
          ['','可对标替换','可设企业默认','仅补充或收严','仅换核实数据'].map(function(k){
            return h('button',{key:k,type:'button','aria-pressed':group[0]===k,onClick:function(){group[1](k);setPage(0);setPicked('');}},
              k?k+' '+((meta.groups||{})[k]||0):'全部可改');
          }),
          h('button',{type:'button',disabled:loading||!total||dq!==query,onClick:downloadCards},'导出筛选清单 / 模板（'+total+'）')
        ):h('div', { className: 'eng-cards-quick', 'aria-label': '快捷检索词' },
          h('span', null, '流程试查'),
          ['齿轮怎么放', '轴毂连接', '外啮合', '硬度换算', '密封', '轴承 寿命'].map(function (term) {
            return h('button', { key: 'qk-' + term, type: 'button', onClick: function () { quickSearch(term); } }, term);
          }),
          h('span', { style: { opacity: .75 } }, '· 关键词召回候选，不替代签发/放行'));

        // ── 左列：卡片目录 ──
        var listInner;
        if (!items.length) {
          listInner = h('div', { className: 'eng-cards-noresult' },
            h('span', { className: 'eng-cat-noresult-ico' }, h(EngCatalogIcon, { name: 'search', size: 18 })),
            h('span', { className: 'eng-cards-noresult-t' }, status === 'archived' ? '还没有归档的卡片' : '没有匹配的专家卡'),
            h('span', { className: 'eng-cards-noresult-s' }, status === 'archived' ? '在库卡片点「归档」后会出现在这里' : '换个关键词，或清空筛选再试'),
            hasFilter ? h('button', { type: 'button', className: 'eng-cat-linkbtn', onClick: resetAll }, '重置筛选') : null);
        } else {
          listInner = items.map(function (it) {
            var on = String(it.id) === selectedId;
            return h('button', {
              key: 'card-' + it.id, type: 'button', className: 'eng-cards-item' + (on ? ' on' : '') + (it.archived ? ' arch' : ''),
              'aria-pressed': on ? 'true' : 'false', 'aria-current': on ? 'true' : undefined, 'data-id': String(it.id),
              onClick: function () { pickCard(it.id); },
            },
              h('span', { className: 'eng-cards-item-top' },
                h('span', { className: 'eng-cards-item-id' }, String(it.id)),
                it.vol ? h('span', { className: 'eng-cards-item-vol' }, engIsEnglish() ? 'Vol. ' + it.vol : '第' + it.vol + '卷') : null,
                it.edited ? h('span', { className: 'eng-cards-tag edited' }, '已改') : null,
                it.archived ? h('span', { className: 'eng-cards-tag archived' }, '已归档') : null,
                (dq && it.recall) ? h('span', { className: 'eng-cards-tag recall', title: '关键词召回命中：' + it.recall.matches.join('、') + '（' + it.recall.reason + '）' }, '召回 ' + it.recall.score) : null),
              _reactCreateElement('span', { className: 'eng-cards-item-title' }, String(it.title || it.id)),
              it.standard?h('span',{className:'eng-cards-change'},h('strong',null,it.standard.decision),' · ',it.standard.candidate,
                layer==='enterprise'&&it.standard.codes.length?h('span',{title:it.standard.codes.join('、')},' · ',it.standard.codes.slice(0,2).join('、'),
                  it.standard.codes.length>2?' 等 '+it.standard.codes.length+' 项':''):null):null,
              h('span', { className: 'eng-cards-item-sub' },
                it.layer ? h('span', null, String(it.layer)) : null,
                it.layer && it.domain ? h('i', { 'aria-hidden': true }) : null,
                it.domain ? h('span', null, String(it.domain)) : null,
                it.mtime ? h('span', { className: 't', title: engTranslateRaw('原文修改时间 ') + engCardFmtTime(it.mtime) }, engCardFmtShort(it.mtime) || engCardFmtTime(it.mtime)) : null));
          });
        }
        var listMetaText = engIsEnglish()
          ? Number(total).toLocaleString('en-US') + ' cards' + (dq && meta.recallCount ? ' · Matched ' + meta.recallCount : '') + (total ? ' · ' + Math.min(page + 1, pageCount) + '/' + pageCount : '')
          : total
          ? '共 ' + Number(total).toLocaleString('en-US') + ' 张' + (dq && meta.recallCount ? ' · 召回 ' + meta.recallCount : '') + ' · ' + Math.min(page + 1, pageCount) + '/' + pageCount + ' 页'
          : '0 张';
        var listPanel = h('div', { className: 'eng-cards-list-panel' },
          h('div', { className: 'eng-cards-list-head' },
            h('span', { className: 'eng-cards-list-title' }, status === 'archived' ? '已归档卡片' : (hasFilter ? '检索结果' : '卡片目录')),
            h('span', { className: 'eng-cards-list-meta', 'aria-live': 'polite' }, listMetaText)),
          h('div', { className: 'eng-cards-list', role: 'group', 'aria-label': '专家卡目录' }, listInner),
          h('div', { className: 'eng-cards-pager' },
            h('button', { type: 'button', className: 'eng-cards-pager-btn', disabled: page <= 0, 'aria-label': '上一页专家卡', onClick: function () { turnPage(page - 1); } },
              h(EngCatalogIcon, { name: 'left', size: 13 }), '上一页'),
            h('span', { className: 'eng-cards-pager-info' }, h('b', null, String(Math.min(page + 1, pageCount))), ' / ' + pageCount),
            h('button', { type: 'button', className: 'eng-cards-pager-btn', disabled: page >= pageCount - 1 || !items.length, 'aria-label': '下一页专家卡', onClick: function () { turnPage(page + 1); } },
              '下一页', h(EngCatalogIcon, { name: 'right', size: 13 }))));

        // ── 右列：文字展示屏 / 编辑器 ──
        var screenBody = null;
        if (!items.length) {
          screenBody = h('div', { className: 'eng-cards-detail-state' },
            h('p', { className: 'eng-cards-detail-state-title' }, status === 'archived' && !hasFilter ? '还没有归档的卡片' : '没有可显示的卡片'),
            h('p', { className: 'eng-cards-detail-state-text' }, status === 'archived' && !hasFilter ? '选中一张在库卡片，点「归档」后可以在「已归档」里恢复。' : '调整搜索词或筛选条件后再试。'));
        } else if (TX.stage === 'failed' && TX.id === selectedId) {
          screenBody = h('div', { className: 'eng-cards-detail-state', role: 'alert' },
            h('p', { className: 'eng-cards-detail-state-title' }, '这张卡的原文暂时读不到'),
            h('p', { className: 'eng-cards-detail-state-text' }, TX.err || '未知原因'),
            h('button', { type: 'button', className: 'eng-cards-btn primary', onClick: bumpReload }, '重试'));
        } else if (!txReady) {
          screenBody = h('div', { className: 'eng-cards-detail-state', role: 'status', 'aria-live': 'polite' },
            h('span', { className: 'eng-cat-spinner', 'aria-hidden': true }),
            h('p', { className: 'eng-cards-detail-state-title' }, '正在读取原文…'));
        } else if (ED.on) {
          screenBody = [
            h('div', { key: 'bar', className: 'eng-cards-screenbar' },
              h('span', { className: 'eng-cards-screenid' }, String(TX.data.id)),
              h('input', {
                type: 'text', className: 'eng-cards-title-in', value: ED.title, maxLength: 300,
                'aria-label': '卡片标题', placeholder: '卡片标题',
                onChange: function (ev) { setED(function (prev) { return Object.assign({}, prev, { title: String((ev && ev.target && ev.target.value) || ''), dirty: true }); }); },
              }),
              h('span', { className: 'eng-cards-screentime' }, '编辑草稿')),
            h('textarea', {
              key: 'edit', className: 'eng-cards-editor', value: ED.text, spellCheck: false,
              'aria-label': '编辑专家卡文字', placeholder: '在这里修改卡片文字…',
              onChange: function (ev) { setED(function (prev) { return Object.assign({}, prev, { text: String((ev && ev.target && ev.target.value) || ''), dirty: true }); }); },
            }),
            h('div', { key: 'bar2', className: 'eng-cards-editbar' },
              h('span', null, engIsEnglish() ? 'Editing · ' + ED.text.length.toLocaleString('en-US') + ' / 200,000 characters' : '编辑中 · ' + ED.text.length.toLocaleString('en-US') + ' / 200,000 字符'),
              ED.dirty ? h('span', { className: 'dirty' }, '● 有未保存的修改') : h('span', null, '尚未修改'),
              h('span', { style: { flex: '1 1 auto' } }),
              h('button', { type: 'button', className: 'eng-cards-btn', disabled: saving, onClick: cancelEdit }, '取消'),
              h('button', { type: 'button', className: 'eng-cards-btn primary', disabled: saving || !ED.dirty, onClick: saveEdit }, h(EngCatalogIcon, { name: 'check', size: 13 }), saving ? '保存中…' : '保存修改')),
          ];
        } else {
          var sd = TX.data;
          var isDraftText = sd.format === 'draft';
          // 展示文字：Markdown（原文或用户草稿）走排版渲染；JSON/纯文本保持等宽预排版。
          // ⚠️ 必须在这里（展示分支）计算 docNode；编辑分支不渲染它。
          var company=sd.standard&&sd.standard.card;
          var docText = String(company?company.text:sd.text || '');
          var docMarkup = !!company || sd.format === 'markdown' || sd.format === 'draft';
          var docNode = !docText
            ? h('p', { key: 'empty', className: 'eng-cards-detail-state-text' }, '（原文为空）')
            : docMarkup
              ? h('div', { key: 'txt', className: 'eng-carddoc', tabIndex: 0, role: 'article', 'aria-label': isDraftText ? '专家卡草稿文字' : '专家卡原文排版' }, engRenderCardDoc(docText, 'card-' + sd.id))
              : h('pre', { key: 'txt', className: 'eng-carddoc-json', tabIndex: 0, 'aria-label': '专家卡原文' }, docText);
          var timeText = engTranslateRaw(isDraftText ? '保存于 ' : '原文修改 ') + engCardFmtTime(sd.source.mtimeMs);
          var fileText = isDraftText
            ? '你的草稿' + (sd.source.fileName ? ' · 原位置 ' + sd.source.fileName + (sd.source.line ? ' L' + sd.source.line : '') : '')
            : sd.source.fileName + ' · L' + sd.startLine + (sd.endLine !== sd.startLine ? '–' + sd.endLine : '');
          screenBody = [
            h('div', { key: 'bar', className: 'eng-cards-screenbar' },
              h('span', { className: 'eng-cards-screenid' }, String(sd.id)),
              h('span', { className: 'eng-cards-screenfile', title: sd.source.relPath ? sd.source.relPath + (sd.source.line ? ' #L' + sd.source.line : '') : '' }, fileText),
              h('span', { className: 'eng-cards-screentime', title: isDraftText ? '草稿保存时间' : '原文文件修改时间' }, timeText),
              editedNow ? h('span', { className: 'eng-cards-tag edited' }, '已改') : null,
              archivedNow ? h('span', { className: 'eng-cards-tag archived' }, '已归档') : null,
              h('span', { className: 'grow' }),
              h('button',{type:'button',className:'eng-cards-btn primary',onClick:function(){enterpriseMode[1]('edit');}},company?'管理企业卡':'替换企业卡'),
              h('button',{type:'button',className:'eng-cards-btn eng-standard-help',title:'企业卡说明与可改范围','aria-label':'企业卡说明与可改范围',onClick:function(){enterpriseMode[1]('help');}},'?'),
              !company?h('button', { type: 'button', className: 'eng-cards-btn', disabled: saving, onClick: startEdit, title: '修改这张卡的文字（保存到草稿层，不改原始文件）' }, h(EngCatalogIcon, { name: 'copy', size: 12 }), '编辑'):null,
              h('button', { type: 'button', className: 'eng-cards-btn', onClick: function () { doCopy(docText); } }, h(EngCatalogIcon, { name: copied === 'src' ? 'check' : 'copy', size: 12 }), copied === 'src' ? '已复制' : '复制全文'),
              company?null:archivedNow
                ? h('button', { type: 'button', className: 'eng-cards-btn good', disabled: saving, onClick: function () { cardAction('restore', '已恢复到在库卡片'); } }, h(EngCatalogIcon, { name: 'refresh', size: 12 }), '恢复')
                : h('button', { type: 'button', className: 'eng-cards-btn warn', disabled: saving, onClick: function () { cardAction('archive', '已归档，可在「已归档」里恢复'); } }, h(EngCatalogIcon, { name: 'inbox', size: 12 }), '归档'),
              editedNow&&!company
                ? h('button', { type: 'button', className: 'eng-cards-btn ghost', disabled: saving, title: '丢弃草稿里的修改，恢复为索引原文', onClick: function () { cardAction('reset', '已还原为索引原文'); } }, '还原原文')
                : null),
            sd.standard?h('div',{key:'scope',className:'eng-cards-srcnote',style:{padding:'8px 14px',margin:0,overflowWrap:'anywhere',maxHeight:'86px',overflow:'auto'}},
              company?h('strong',null,(sd.standard.expired?'已过期 · ':'企业版 · ')+company.title+' · '+company.doc+' / '+company.version+' · '+company.change+'　'):null,
              sd.standard.lock||[sd.standard.decision,sd.standard.candidate,sd.standard.routed?'派题时核对':'仅资料库'].map(engTranslateRaw).join(' · ')):null,
            enterpriseMode[0]?h(EnterpriseCard,{key:sd.id+enterpriseMode[0],source:sd,mode:enterpriseMode[0],
              close:function(){enterpriseMode[1](null);},open:function(){enterpriseMode[1]('edit');},
              done:function(message){enterpriseMode[1](null);showFlash('ok',message);bumpReload();}}):null,
            docNode,
            isDraftText&&!company
              ? h('p', { key: 'draftnote', className: 'eng-cards-srcnote' }, '这是你修改后的草稿文字（' + engCardFmtTime(sd.source.mtimeMs) + ' 保存）；原始索引与原文未改动，可随时「还原原文」。')
              : (sd.truncated ? h('p', { key: 'trunc', className: 'eng-cards-srcnote' }, '内容较长，已截取到显示上限；完整内容请查看原文件。') : null),
          ];
        }

        body = [
          toolbar,
          h('div', { key: 'quick', style: { display: 'contents' } }, quick),
          h('div', { key: 'main', className: 'eng-cards-main' },
            listPanel,
            h('div', { className: 'eng-cards-screen-panel', 'aria-label': '专家卡文字展示屏' }, screenBody)),
        ];
      }

      return h('div', { className: 'eng-cards-root', 'data-cards-stage': LS.stage }, header,
        batch[0]?h(EnterpriseBatch,{close:function(){batch[1](false);},reload:bumpReload}):null,
        flash ? h('div', { className: 'eng-cards-flash ' + flash.tone, role: 'status', 'aria-live': 'polite' }, h(EngCatalogIcon, { name: flash.tone === 'ok' ? 'check' : 'gate', size: 12 }), h('span', null, flash.text)) : null,
        body);
    }

    function EngineeringSettingsSection(props) {
      var close = props && props.close;
      var t = useEngLocale();
      var settings = useEngSettings();
      var useOwn = settings.useOwnSubagentPane;
      var languageMode = getEngLanguageMode();
      // ── 「是否启用工程模式的会话视图」（2026-11-07）─────────────────────
      // 控制官方 conversation.view 里那个「工程模式」页签。
      //   · 与「子代理显示页」解耦：那个开关管右列三栏，这个只管对话页头页签；
      //   · 只影响工程模式会话；非工程模式会话无论开关如何都没有该页签。
      // 默认 true：装上就能看见，不需要用户先去找开关。
      var showEngView = settings.showEngConversationView !== false;
      // 工程人设位于「工程模式专属插件页 → 可更改的 → 设计过程优化」。
      // 【2026-12-19 迁移】原红框内容（「打开首次启动弹窗」按钮 + 「工程环境检查」栏目）
      //   已按用户要求从设置页移除：环境自检现在在首次启动弹窗第一页自动执行，
      //   弹窗首次启动自动弹出，不走完流程不能关闭。EngEnvPanel 组件仍保留导出，
      //   供回归测试与其它入口复用。
      return h('div', { className: 'eng-settings', 'data-eng-section': 'engineering' },
        h('div', { className: 'eng-settings-hd' },
          h('span', { className: 'eng-settings-ico' }, '🛠️'),
          h('div', { className: 'eng-settings-hd-txt' },
            h('div', { className: 'eng-settings-title' }, t('title')),
            h('div', { className: 'eng-settings-sub' },
              t('subtitle'))),
          h('span', { className: 'eng-settings-badge' }, 'DSH')),

        h('div', { className: 'eng-settings-body' },
          // ── 主栏目1：连接区 ──────────────────────────────────────────
          // 每行两个按钮：
          //   「连接」→ /conn-probe：只探测（不启动软件，安全默认）
          //   「启动」→ /conn-launch：真的拉起软件，并自动隐藏欢迎页、
          //             最大化主窗口（用户要求"不需要 SW 自己跳出来"）
          // 启动失败 → 行内展示错误日志，并可用「发给模型诊断」把日志
          //   作为消息投给当前会话，由 DSH 模型判断根因。
          // 结果统一落盘 connection_state.json（UI 与 AI 流程共读）。
          // 旧版标题：h(EngGroup, { title: '连接区' })
          h(EngGroup, { title: t('connectionGroup') },
            h('div', { className: 'eng-settings-note' }, t('connectionHint')),
            h(EngConnRow, { target: 'sw' }),
            h(EngConnRow, { target: 'cad' }),
            // ── 【连接区扩展】Abaqus 占位 / Webots 真实连接 ────────────────
            //   · Abaqus：用户明确"另外一个 A 开头的先不管它了" → 保持占位；
            //   · Webots：用户要求"做实际连接，我已经下载了" → 真实目标，
            //     探测走 WEBOTS_HOME + msys64 布局定位，启动走 webots.exe。
            //     两者都没有 COM；Webots 的外部控制走 webots-controller
            //     （TCP 控制器协议），后续 MCP 会话就接在这一层之上。
            h(EngConnRow, { target: 'abaqus' }),
            h(EngConnRow, { target: 'webots' }),
            // ── 【按用户要求移除】这里原先挂的是 h(EngWebotsPanel, {})，
            //   即设置页「连接区」下方那行「▶ Webots 仿真报告与证据（只读）」。
            //   用户明确要求删掉这个入口（2026-11-05）。
            //   ⚠️ 只删入口，不删组件：EngWebotsPanel / EngWebotsSnapshot /
            //      EngWebotsReport 仍在下方定义并已导出，测试与将来的
            //      子代理工作区可以直接复用；接回设置页只需恢复这一行。
            // 旧版占位文案「子栏目选项设置3」已移除，避免给用户留下不可用入口。
            null),

          // ── 主栏目2：界面与语言 ──────────────────────────────────────
          h(EngGroup, { title: t('languageGroup') },
            h('div', { className: 'eng-row eng-language-row' },
              h('div', { className: 'eng-row-txt' },
                h('div', { className: 'eng-row-label' }, t('languageLabel')),
                h('div', { className: 'eng-row-hint' }, t('languageHint'))),
              h('select', {
                className: 'eng-language-select',
                value: languageMode,
                'aria-label': t('languageLabel'),
                onChange: function (ev) { setEngLanguageMode(ev.target.value); }
              },
                h('option', { value: 'host' }, t('languageFollowHost')),
                h('option', { value: 'zh' }, t('languageChinese')),
                h('option', { value: 'en' }, t('languageEnglish'))))),

          // ── 主栏目3：美化工程模式（第 1 行 = 子代理显示页开关）────────
          // 旧版标题：h(EngGroup, { title: '美化工程模式' })
          h(EngGroup, { title: t('visualGroup') },
            h('div', { className: 'eng-row sw' },
              h('div', { className: 'eng-row-txt' },
                h('div', { className: 'eng-row-label' },
                  t('useOwnSubagent')),
                h('div', { className: 'eng-row-hint' }, useOwn
                  ? t('useOwnOn')
                  : t('useOwnOff'))),
              h(EngSwitch, {
                bare: true,
                checked: useOwn,
                label: t('useOwnSubagent'),
                onChange: function (next) {
                  setEngSetting('useOwnSubagentPane', next);
                }
              })),
            // ── 【会话视图开关 · 2026-11-07】原来的占位行「子栏目选项设置3」────────
            // 用户要求（原文）：「图四那里改为"是否启用工程模式的会话视图"，
            //   小一点，和旁边的一样」。⇒ 与上一行同款紧凑样式（.eng-row.sw），
            //   不换行、不占额外高度，标签与提示字号完全一致。
            //
            // 语义（用户另一条要求）：「那个会话视图哪怕开了，都是只能在工程模式
            //   运行，不能在其他模式运行」。因此这里【只控制工程模式会话】里的
            //   那个页签；非工程模式会话无论开关如何都不会出现（见 register 处
            //   的 _sessionPresetIsEngineering 判定）。
            h('div', { className: 'eng-row sw' },
              h('div', { className: 'eng-row-txt' },
                // 旧版文案：'是否启用工程模式的会话视图'
                h('div', { className: 'eng-row-label' }, t('showConversation')),
                h('div', { className: 'eng-row-hint' }, showEngView
                  ? t('showConversationOn')
                  : t('showConversationOff'))),
              h(EngSwitch, {
                bare: true,
                checked: showEngView,
                label: t('showConversation'),
                onChange: function (next) {
                  setEngSetting('showEngConversationView', next);
                }
              })))),

        close ? h('div', { className: 'eng-settings-ft' },
          h('button', { className: 'eng-settings-close', onClick: close }, t('close'))) : null
      );
    }
    /**
     * 工程人设编辑器：一个多行填空 + 保存。
     *
     * 与设置页其它行不同，这里需要【读写 Host 文件】（tools/persona.json），
     *   因此走 /persona 端点（GET 读 / POST 写）。
     * 保存后由 Host 的 per-agent systemPrompt.section() 在每轮装配时现场求值，
     *   所以下一轮对话立刻生效 —— 不需要重启 DSH、也不需要新建会话。
     */
    function EngPersonaEditor() {
      var st = useState({ text: '', loaded: false, saving: false, saved: null, err: null });
      var S = st[0];
      function patch(o) {
        st[1](function (p) {
          var n = {};
          for (var k in p) if (Object.prototype.hasOwnProperty.call(p, k)) n[k] = p[k];
          for (var k2 in o) if (Object.prototype.hasOwnProperty.call(o, k2)) n[k2] = o[k2];
          return n;
        });
      }
      useEffect(function () {
        fetch('/dsh-engineering-ui/persona')
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.ok) patch({ text: String(j.text || ''), loaded: true });
            else patch({ loaded: true, err: String((j && j.error) || '读取失败') });
          })
          .catch(function (e) { patch({ loaded: true, err: String((e && e.message) || e) }); });
      }, []);
      var save = function () {
        if (S.saving) return;
        patch({ saving: true, saved: null, err: null });
        fetch('/dsh-engineering-ui/persona', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: S.text }),
        })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.ok) patch({ saving: false, saved: '已保存' });
            else patch({ saving: false, err: String((j && j.error) || '保存失败') });
          })
          .catch(function (e) { patch({ saving: false, err: String((e && e.message) || e) }); });
      };
      return h('div', { className: 'eng-persona' },
        h('div', { className: 'eng-row-hint' },
          '这段文字会在【工程模式】的新一轮请求开始时作为提示词发给模型。' +
          '留空则不发送。修改后从下一轮对话起生效，无需重启。'),
        h('textarea', {
          className: 'eng-persona-in',
          rows: 6,
          placeholder: '例如：\n你是一位资深机械结构工程师，沟通简洁、先给结论再给依据。\n所有尺寸默认单位 mm；不确定的参数必须先问我，不要自行假设。',
          value: S.text,
          disabled: !S.loaded || S.saving,
          onChange: function (ev) { patch({ text: ev.target.value, saved: null }); },
        }),
        h('div', { className: 'eng-persona-ft' },
          h('span', { className: 'eng-persona-state' },
            !S.loaded ? '读取中…'
              : (S.err ? S.err
                : (S.saved ? S.saved
                  : (S.text.trim() ? (engIsEnglish() ? 'Characters: ' + S.text.trim().length : '当前 ' + S.text.trim().length + ' 字') : '当前为空（不发送人设）')))),
          h('button', {
            className: 'eng-persona-save',
            type: 'button',
            disabled: !S.loaded || S.saving,
            onClick: save,
          }, S.saving ? '保存中…' : '保存')));
    }
    // ══ 【问题4】工程模式设置：持久化开关 + 三层结构 ═════════════════════
    // 用户需求：
    //   · 在设置页「工程模式」里加一个选项：**是否使用工程模式自带的子代理显示页**。
    //     开 → 右侧子代理显示由本插件接管（官方子代理入口也指向这里）；
    //     关 → 隐藏本插件面板。
    //   · 设置分【三层】，该开关放在【第三层】。
    //
    // 持久化：用 localStorage（官方 packages/client/store 与 shortcuts 都这么做）。
    //   键名带插件前缀，避免与其他插件冲突。读取失败一律回落默认值 true
    //   （默认"使用自带显示页"= 保持用户此前看到的行为，不静默改变现状）。
    var ENG_SETTINGS_KEY = 'dsh-engineering-ui/settings/v1';
    // ── 【本次改动·Bug4】收起态小标签的落点（可拖动）───────────────────────
    // 单独一个键，避免和设置对象混在一起；读写失败一律回落默认位置。
    var ENG_FAB_POS_KEY = 'dsh-engineering-ui/fab-position/v1';
    // ── 【小标签吸附】位置记录 = { x, y, side } ──────────────────────────────
    // 用户反馈（图一）：小标签能拖动，但拖到屏幕中间就【漂在空中】。
    //   期望：松手时若不在左右边缘，自动吸附到【最近的边】（像悬浮球那样）。
    // 存 side 是为了记住「贴哪一边」：窗口宽度变化后按边重新贴，
    //   而不是死记一个绝对 x（那会随视口变化跑到中间或屏幕外）。
    function loadFabPosition() {
      try {
        if (typeof localStorage === 'undefined') return null;
        var raw = localStorage.getItem(ENG_FAB_POS_KEY);
        if (!raw) return null;
        var j = JSON.parse(raw);
        if (j && typeof j.y === 'number' && isFinite(j.y)) {
          var okSide = (j.side === 'left' || j.side === 'right') ? j.side : null;
          var okX = (typeof j.x === 'number' && isFinite(j.x)) ? j.x : null;
          if (okSide || okX !== null) return { x: okX, y: j.y, side: okSide };
        }
      } catch (e) { /* 读取失败 → 用默认位置 */ }
      return null;
    }
    function saveFabPosition(pos) {
      try {
        if (typeof localStorage === 'undefined') return;
        if (!pos) { localStorage.removeItem(ENG_FAB_POS_KEY); return; }
        localStorage.setItem(ENG_FAB_POS_KEY, JSON.stringify({
          x: (typeof pos.x === 'number' ? pos.x : null),
          y: pos.y,
          side: pos.side || null
        }));
      } catch (e) { /* 写入失败不影响本次会话 */ }
    }
    var _engSettings = {
      useOwnSubagentPane: true,
      // ── 【新增·设置页「美化工程模式」→「是否启用工程模式的会话视图」】─────
      // 控制官方 conversation.view 页签「工程模式」。
      // 默认 true：装上就能看见；关掉只是不出现这个页签，不影响其它任何功能。
      // ⚠️ 它【只】对工程模式会话有效 —— 别的预设里该页签永远不存在。
      showEngConversationView: true,
    };
    var _engSettingsSubs = [];
    // ══ 【问题3】官方右列占用探针（可选服务，缺失时回落 DOM）══════════════
    // 研究结论（已核对 0.2.0 源码）：
    //   · 官方读面是 `ctx.sidebarRight`：isExpanded() / active() / openTabs
    //     （ui-sidebar-right/src/client/service.ts:231 / :226 / :264）
    //   · DOM 属性 `data-rightbar-collapsed` 【只反映 track】，且窄屏
    //     （<768px）autoFullscreen 为真时 track=false → 属性仍在，会误判
    //     （SidebarRight.tsx:362,369 + AppFrame.tsx:174,269）
    //     所以 DOM 只能当兜底。
    // 这里把官方服务存成模块级引用，供组件内的探测器使用。
    var _hostRightbar = null;
    // ── 【一键发送给工作模式建模】所需服务的模块级引用 ──────────────────
    // 为什么不用插槽的 inject：shell.overlay 的声明是
    //   { kind:'list'; scope:'root' }，【没有 inject 面】
    //   （ui-layout/src/client/index.ts:98）。
    //   往这种槽注册时传 inject 属于超出声明的用法，风险不值得冒。
    // 本文件既有的同类需求（_hostRightbar）就是用模块级引用的方式解决的，
    //   这里沿用同一套做法，行为确定、不依赖未承诺的插槽能力。
    var _engCtx = null;
    // ── 【能力获取】remote.agentPresets.select（给新会话设预设）────────────
    // 为什么不能直接写 ctx.remote.agentPresets：
    //   Cordis 对【未在 inject 里声明】的服务属性会抛
    //   "cannot get property ... without inject"。官方 ui-agent-preset 的
    //   inject 里就明确列了 'remote.agentPresets'
    //   （ui-agent-preset/src/client/index.ts:62-63）。这正是之前点击报
    //   "cannot get property remote.agentPresets" 的原因。
    //
    // 为什么【不能】把它加进本插件顶层的 inject：
    //   inject 是【硬依赖】：一旦该命名空间在某个部署/版本下不存在，
    //   本插件会永久停在 PENDING —— 守卫、三大防线、整个工程模式 UI 全失效。
    //   这与"别人 clone 下来就能用"的要求直接冲突。
    //
    // 因此用【嵌套 inject】获取能力（官方同款写法，见同一文件 :153 的
    //   ctx.inject([...], scope => ...)）：父子 fiber 独立，依赖缺失时
    //   只有这个子 fiber 不激活，插件本体照常加载。
    var _agentPresetSelect = null;
    /** 设置某会话的预设；能力不可用时返回 null（由调用方决定降级方式）。 */
    function engSelectPreset(sessionId, presetId) {
      if (typeof _agentPresetSelect !== 'function') return null;
      try { return _agentPresetSelect(sessionId, presetId); } catch (e) { return null; }
    }
    /** 惰性读取一个客户端服务；缺失时返回 null 而不是抛错。 */
    function engService(name) {
      try {
        if (_engCtx && typeof _engCtx.get === 'function') {
          var s = _engCtx.get(name);
          if (s) return s;
        }
      } catch (e) { /* 落到下面的属性兜底 */ }
      try { return (_engCtx && _engCtx[name]) || null; } catch (e) { return null; }
    }

    // ══════════════════════════════════════════════════════════════════════
    // 【一键发送给 Agent 建模】—— 共用实现
    // ══════════════════════════════════════════════════════════════════════
    // 用户需求：「新开一个『工程模式的工作』的 Agent，那个 Agent 就可以根据
    //   聊天分析的数据去指导和分析开始建模了」。
    //
    // 全部走官方 API，不碰官方存储：
    //   ① sessions.create({ cwd })     新建空会话（尚未发过消息）
    //   ② remote.agentPresets.select(newId, 'engineering')
    //      —— 必须在【第一条消息之前】：官方在会话开始后锁定预设
    //         （agent-registry 检查 turnBoundary 后抛
    //          'This session has already started'）
    //   ③ sessions.using(newId, ...) → binding.session.prompt([...], 'queue')
    //      —— 走官方 prompt 通道，这条消息【就是】该会话的首轮，
    //         与手动输入完全同链路（同模型、同持久化、同工具面）
    //   ④ uiWorkspace.openSession(newId)  跳过去，立刻看到工作区在干活
    //
    // @param text 首轮任务内容（调用方组装）
    // @returns Promise<void>；失败时 reject，由调用方展示
    function engSendToWorkSession(text) {
      var body = String(text || '').trim();
      if (!body) return Promise.reject(new Error('没有可发送的内容'));

      var sessionsSvc = engService('sessions');
      var wsNav = engService('uiWorkspace');
      // 注：预设选择不在这里读 remote —— 见 engSelectPreset（嵌套 inject 获取）

      // ── 必须落在【同一个工作区】里 ──────────────────────────────────
      // ⚠️ 这里踩过一个坑，务必不要改回 sessions.create({cwd})：
      //   用 cwd 建出来的会话【没有工作区归属】，UI 会显示"选择工作区"、
      //   输入框被禁用 —— 用户看到的就是"跳过去了却发不出去"。
      //   官方建会话用的是 workspaceId（ui-workspace/src/client/navigation.ts:188
      //     this.sessions.create({ workspaceId: workspace.workspaceId })），
      //   并且有现成的 connectWorkspace() 会在该工作区里复用/新建空会话。
      var wsId = engCurrentWorkspaceId();
      if (!wsId) {
        return Promise.reject(new Error(
          '当前会话不在任何工作区里：请先在上方选择一个工作区，再使用该功能'));
      }

      var created;
      if (wsNav && typeof wsNav.connectWorkspace === 'function') {
        // 官方路径：复用该工作区的空会话，没有就新建 —— 天然带工作区归属
        created = Promise.resolve().then(function () { return wsNav.connectWorkspace(wsId); });
      } else if (sessionsSvc && typeof sessionsSvc.create === 'function') {
        created = sessionsSvc.create({ workspaceId: wsId });
      } else {
        return Promise.reject(new Error('无法新建会话：sessions / uiWorkspace 服务均不可用'));
      }

      return created.then(function (newId) {
        if (!newId) throw new Error('新建会话未返回会话 id');

        // ── 顺序很重要：先设预设，再跳转，最后发首轮 ────────────────────
        // 预设必须在【任何可能让会话开始的动作】之前设好：
        //   官方在会话开始后锁定预设（turnBoundary 检查），一旦开始就设不进去。
        //   导航本身不发消息，但把它放在最前面没有好处、只有风险。
        var sel = engSelectPreset(newId, 'engineering');
        if (sel === null && typeof _agentPresetSelect !== 'function') {
          // 能力不可用（本机 DSH 没有该 remote 命名空间）
          throw new Error('本机 DSH 未提供预设选择能力，无法把新会话设为工程模式');
        }
        var afterPreset = (sel && typeof sel.then === 'function')
          ? sel : Promise.resolve({ ok: true });
        return afterPreset.then(function (res) {
          if (res && res.ok === false) {
            var why = (res.error && (res.error.message || res.error.code)) || '未知原因';
            throw new Error('设置工程模式预设失败：' + String(why));
          }
          // 预设已定 → 跳过去（用户立刻看到新会话；也是"填入输入框"退化的前提）
          try {
            if (wsNav && typeof wsNav.openSession === 'function') wsNav.openSession(newId);
          } catch (e0b) { /* 跳转失败不阻断发送 */ }
          return sessionsSvc.using(newId, { source: 'gateway' }, function (reference) {
            return reference.binding.session.prompt([{ type: 'text', text: body }], 'queue');
          });
        }).then(function (pres) {
          if (pres && pres.ok === false) {
            var why2 = (pres.error && (pres.error.message || pres.error.code)) || '未知原因';
            throw new Error(String(why2));
          }
          return { sessionId: newId, sent: true };
        }).catch(function (err) {
          // ── 退化路径：自动发送失败 → 把任务【填进新会话的输入框】 ──────
          // 为什么要有这条路：自动发送依赖会话创建/预设选择/首轮提交三跳，
          //   任何一跳在具体环境里被拒（预设被锁、准入被拒、服务未就绪），
          //   功能就整个不可用 —— 用户白点一次。而"新会话 + 输入框里已备好
          //   任务"仍然完整达成目的，用户只需按一次回车。
          return engDraftIntoComposer(body).then(function (ok) {
            if (ok) return { sessionId: newId, sent: false, drafted: true };
            throw err;   // 连输入框都够不到 → 如实上报
          });
        });
      });
    }

    /**
     * 把文本填进当前会话的输入框（退化路径）。
     *
     * 会话切换后 composer 需要一帧才挂载，因此这里轮询重试而不是只试一次。
     * 用 execCommand('insertText') 走原生输入路径，React/Lexical 才能收到。
     * @param text - 要填入的文本
     * @returns 是否填入成功
     */
    function engDraftIntoComposer(text) {
      var body = String(text || '');
      if (!body) return Promise.resolve(false);
      var tries = 0;
      return new Promise(function (resolve) {
        var attempt = function () {
          tries += 1;
          try {
            var el = document.querySelector(
              '[data-conversation-region="composer"] [contenteditable="true"]');
            if (el) {
              el.focus();
              // 已有草稿时先换行，避免粘连
              var pre = String(el.textContent || '').trim() ? '\n\n' : '';
              document.execCommand('insertText', false, pre + body);
              resolve(true);
              return;
            }
          } catch (e) { /* 继续重试 */ }
          if (tries >= 20) { resolve(false); return; }
          setTimeout(attempt, 150);
        };
        attempt();
      });
    }

    /** 组装交给工作会话的首轮任务文本（面板按钮与操作行按钮共用格式）。 */
    function engComposeWorkPrompt(parts) {
      var lines = [];
      lines.push('以下内容来自历史会话的分析记录，请在工程模式下继续推进。');
      lines.push('');
      if (parts.source) {
        lines.push('【引用的原文】');
        lines.push(String(parts.source).slice(0, 8000));
        lines.push('');
      }
      if (parts.transcript) {
        lines.push('【聊天分析记录】');
        lines.push(String(parts.transcript).slice(0, 20000));
        lines.push('');
      }
      if (parts.analysis) {
        lines.push('【已有的分析结论】');
        lines.push(String(parts.analysis).slice(0, 12000));
        lines.push('');
      }
      lines.push('请按 mode-selection 核对以上资料并选择建模工具。');
      lines.push('按三视图直接绘图，有完整方案就按方案分工，由房间子代理用 SolidWorks 建模。需要自主设计时再进入工程分析。');
      lines.push('仅在关键输入缺失或冲突时向我确认，每一步给出可核对的中间结果。');
      return lines.join('\n');
    }

    /**
     * 找当前主会话所在的【工作区 id】。
     *
     * 为什么需要它：新建工作会话必须带 workspaceId，否则新会话不属于任何
     *   工作区，UI 显示"选择工作区"、输入框禁用，任务发不出去。
     *
     * 数据来源：workspaces 服务（@deepseek-ai/dsh-api-workspace-controller/client，
     *   服务名 'workspaces'，见其 service.ts:126 `super(ctx, 'workspaces')`）——
     *   其 list 快照的 items 是 WorkspaceView[]，含 workspaceId / path / sessionIds。
     *   ui-workspace 的 connectWorkspace 内部也正是用 sessionIds.includes 归属。
     * @returns 工作区 id，找不到时 null
     */
    function engCurrentWorkspaceId() {
      try {
        var wsSvc = engService('workspaces');
        var snap = wsSvc && wsSvc.list && typeof wsSvc.list.getSnapshot === 'function'
          ? wsSvc.list.getSnapshot() : null;
        var items = (snap && snap.items) || [];
        if (!items.length) return null;
        var cur = engCurrentSessionId(null);
        if (cur) {
          for (var i = 0; i < items.length; i++) {
            var it = items[i];
            if (it && it.sessionIds && it.sessionIds.indexOf(cur) >= 0) {
              return it.workspaceId;
            }
          }
        }
        // 当前会话还没归属（例如刚新建）→ 只有一个工作区时直接用它
        if (items.length === 1) return items[0].workspaceId;
      } catch (e) { /* 落空 → null */ }
      return null;
    }

    /** 从会话日志取「聊天分析记录」纯文本（供操作行按钮使用）。 */
    function engFetchTranscript(sessionId) {
      if (!sessionId) return Promise.resolve('');
      return fetch('/dsh-engineering-ui/log?sessionId=' + encodeURIComponent(sessionId) + '&limit=200')
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j || j.ok !== true) return '';
          var out = [];
          var evs = j.events || [];
          for (var i = 0; i < evs.length; i++) {
            var arr = toDisplayEvents(evs[i]);
            for (var k = 0; k < arr.length; k++) {
              var d = arr[k];
              if (!d) continue;
              if (d.kind === 'message' || d.kind === 'text') {
                var t1 = String(d.text || '').trim();
                if (t1) out.push('助手：' + t1);
              } else if (d.kind === 'user-message') {
                var t2 = String(d.text || '').trim();
                if (t2) out.push('我：' + t2);
              }
            }
          }
          return out.join('\n\n');
        })
        .catch(function () { return ''; });
    }

    /**
     * 解析"当前主会话"的 id，props 缺失时逐级兜底。
     *
     * 为什么需要兜底：操作行按钮点击失败最常见的原因就是拿不到 sessionId
     *   （随后 /log 查空 → 报"没有可用的对话内容"）。三种来源依次尝试：
     *     ① 插槽标准 prop（session 作用域正常都有）
     *     ② DOM 上对话区标记的会话 id（官方 ConversationContent 会写）
     *     ③ 会话列表中 mainView 保留者（官方 root 侧取法）
     * @param preferred - 插槽传入的 sessionId，优先使用
     * @returns 会话 id，或 null
     */
    function engCurrentSessionId(preferred) {
      if (preferred) return String(preferred);
      try {
        var el = document.querySelector('[data-conversation-session]');
        if (el) {
          var v = el.getAttribute('data-conversation-session');
          if (v) return String(v);
        }
      } catch (e) { /* 落到列表兜底 */ }
      try {
        var s = engService('sessions');
        var snap = s && s.list && s.list.getSnapshot ? s.list.getSnapshot() : null;
        var ids = (snap && snap.ids) || [];
        for (var i = 0; i < ids.length; i++) {
          var r = snap.byId[ids[i]];
          if (r && r.retainedBy && r.retainedBy.mainView > 0) return String(ids[i]);
        }
      } catch (e2) { /* 全部失败 → null */ }
      return null;
    }
    // ── 【问题4】"当前上下文是否工程模式"（供官方 tab 接管的 canOpen 用）────
    // canOpen 是同步谓词、且在 React 之外执行，所以不能读 hook。
    // 这里用一个模块级布尔：由 SubagentConsole 每次渲染时更新
    //   （它已经可靠地算出了 preset === 'engineering'）。
    // 初始 false = 不接管，宁可不接管也不要污染非工程模式。
    var _engContextActive = false;
    function _isEngineeringContext() { return _engContextActive === true; }
    // ── 当前主会话的预设（模块级同步快照）────────────────────────────────
    // ⚠️ 官方 resolveSlotLabel 的实现是「是函数就调用」，**一个参数都不传**
    //   （app.asar 里逐字核对：function EI(e){return typeof e=="function"?e():e}）。
    //   所以 label 回调拿不到 sessionId，只能读模块级的"当前会话"。
    //   这没问题：页签条本来也只画当前这条会话。
    //
    // ⚠️ 也不能沿用 _isEngineeringContext()：那个标记在「工程模式但还没有
    //   子代理」时会被置成 false（SubagentConsole 里 entries.length===0 就早退
    //   复位）—— 于是新开会话、子代理还没建时页签就一片空白。
    //   这就是「工程模式四个字不见了」的根因。
    //   这里单独维护一份只看【会话预设】的快照，与子代理数量无关。
    var _engMainPresetId = '';
    var _engMainSessionId = '';
    function refreshEngMainPreset() {
      try {
        var s = engService('sessions');
        var snap = s && s.list && s.list.getSnapshot ? s.list.getSnapshot() : null;
        var byId = (snap && snap.byId) || {};
        var ids = (snap && snap.ids) || Object.keys(byId);
        var mainId = '';
        for (var i = 0; i < ids.length; i++) {
          var r = byId[ids[i]];
          if (r && r.retainedBy && (r.retainedBy.mainView || 0) > 0) { mainId = String(ids[i]); break; }
        }
        var preset = '';
        if (mainId && byId[mainId]) {
          var row = byId[mainId];
          var pv = row.projectionValues;
          preset = (pv && typeof pv.agentPreset === 'string')
            ? pv.agentPreset
            : (typeof row.agentPreset === 'string' ? row.agentPreset : '');
        }
        var wasEng = (_engMainPresetId === 'engineering');
        _engMainSessionId = mainId;
        _engMainPresetId = preset;
        // 预设一从"非工程"变成"工程"（或反过来），页签该出现/消失。
        //   官方只在 slots 变动或 locale revision 变化时重算 viewTabs()，
        //   所以这里主动碰一下槽强制重算 —— 否则用户得刷新页面才看得到。
        if ((preset === 'engineering') !== wasEng) reinstallSessionView();
      } catch (e) { /* 拿不到就保持上次结果 */ }
    }
    /** 当前主会话是不是工程模式（读上面的模块级快照）。 */
    function _sessionPresetIsEngineering() {
      if (_engMainPresetId) return _engMainPresetId === 'engineering';
      // 快照还没建立（刚启动、会话列表未就绪）→ 退回渲染上下文标记
      return _isEngineeringContext();
    }
    /** 探测官方右列是否正在占用（true = 本面板应让位）。
     *
     * ── 【根因修复·只认 isExpanded】────────────────────────────────────────
     * 之前同时用了三个判据（isExpanded / active / openTabs），其中两个有害：
     *
     * ① `openTabs` —— 官方该快照是【跨全部会话 + localStorage 持久化】的
     *    （ui-sidebar-right/src/client/tab-inventory.ts:22-47 启动即扫 localStorage）。
     *    于是"历史上开过任何一个 tab"就让它永远非空 →
     *    hostRightbarBusy() 恒为 true → 本插件【永远让位】→
     *    用户看到"该出没出"（面板该显示时却不显示）。已删除该判据。
     *
     * ② `active()` —— 只表示"当前 pane 的活动 tab 是谁"，即使右列【没有展开】
     *    也可能有活动记录。把它当"占用"会误判。已删除。
     *
     * 唯一可靠的语义 = 【官方右列是否展开】（isExpanded）。
     *    展开 = 官方正在用第三列 → 我让位；
     *    未展开 = 第三列空闲 → 我方占列（三栏布局）。
     *    这正是官方 service 的公开读面（service.ts:472-474）。
     */
    function hostRightbarBusy() {
      try {
        var sr = _hostRightbar;
        if (sr && typeof sr.isExpanded === 'function') {
          return !!sr.isExpanded();
        }
      } catch (e) { /* 服务异常 → 走 DOM 兜底 */ }
      // ── DOM 兜底（仅在拿不到官方服务时）────────────────────────────
      // 注意：data-rightbar-collapsed 只反映 track，窄屏全屏时仍存在，
      //   故这里只在"未 collapsed"或"全屏"时判占用（保守，宁可让位）。
      try {
        if (typeof document === 'undefined') return false;
        var frame = document.querySelector('div[style*="grid-template-columns"]');
        if (!frame) return false;
        var collapsed = frame.hasAttribute('data-rightbar-collapsed');
        var fullscreen = frame.hasAttribute('data-rightbar-fullscreen');
        return !collapsed || fullscreen;
      } catch (e2) { return false; }
    }
    function loadEngSettings() {
      try {
        if (typeof localStorage === 'undefined') return;
        var raw = localStorage.getItem(ENG_SETTINGS_KEY);
        if (!raw) return;
        var j = JSON.parse(raw);
        if (j && typeof j === 'object') {
          if (typeof j.useOwnSubagentPane === 'boolean') {
            _engSettings.useOwnSubagentPane = j.useOwnSubagentPane;
          }
          if (typeof j.showEngConversationView === 'boolean') {
            _engSettings.showEngConversationView = j.showEngConversationView;
          }
        }
      } catch (e) { /* 读取失败 → 保持默认 */ }
    }
    function saveEngSettings() {
      try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(ENG_SETTINGS_KEY, JSON.stringify(_engSettings));
      } catch (e) { /* 写入失败不影响本次会话 */ }
    }
    // ── 【会话视图页签】重装钩子（apply() 里装配，这里只留占位）──────────
    // 为什么需要：官方 viewTabs() 只在 slots 变动时重算，而我们的 label 是
    //   函数、不订阅设置变化 —— 开关改了必须"注销再注册"才能让页签立刻出现/
    //   消失。留下这个模块级钩子，设置页与 apply() 之间就不必互相 import。
    var _reinstallSessionView = null;
    function reinstallSessionView() {
      try {
        if (typeof _reinstallSessionView === 'function') _reinstallSessionView();
      } catch (e) { /* 忽略：重装失败最多是页签晚一步刷新 */ }
    }
    function setEngSetting(key, value) {
      _engSettings[key] = value;
      saveEngSettings();
      for (var i = 0; i < _engSettingsSubs.length; i++) {
        try { _engSettingsSubs[i](); } catch (e) {}
      }
      // ── 【会话视图页签】开关变化后必须让官方重新问一遍 label ────────────
      // 官方在 slots 发生变化时重算 viewTabs()；label 是函数、不订阅设置，
      //   所以这里主动"碰一下"槽：注销后立刻重注册，等于强制重算一次。
      //   不做的话，用户得刷新页面才能看到页签出现/消失。
      try {
        if (key === 'showEngConversationView' || key === 'useOwnSubagentPane') {
          reinstallSessionView();
        }
      } catch (e) { /* 重装失败不影响设置本身 */ }
    }
    // 跨标签页/跨窗口同步（官方 shortcuts/storage.ts 同思路）
    try {
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('storage', function (ev) {
          if (ev && ev.key === ENG_LANGUAGE_KEY) {
            loadEngLanguageMode();
            for (var j = 0; j < _engLocale.listeners.length; j++) {
              try { _engLocale.listeners[j](); } catch (e0) {}
            }
          }
          if (ev && ev.key === ENG_SETTINGS_KEY) {
            loadEngSettings();
            for (var i = 0; i < _engSettingsSubs.length; i++) {
              try { _engSettingsSubs[i](); } catch (e) {}
            }
          }
        });
      }
    } catch (e) {}
    loadEngSettings();
    /** 供组件订阅设置变化（返回取消订阅函数）。 */
    function subscribeEngSettings(fn) {
      _engSettingsSubs.push(fn);
      return function () {
        var i = _engSettingsSubs.indexOf(fn);
        if (i >= 0) _engSettingsSubs.splice(i, 1);
      };
    }
    /** 在组件里以 state 形式读取设置（随变化重渲染）。 */
    function useEngSettings() {
      var st = useState(function () {
        return {
          useOwnSubagentPane: _engSettings.useOwnSubagentPane,
          showEngConversationView: _engSettings.showEngConversationView,
        };
      });
      useEffect(function () {
        return subscribeEngSettings(function () {
          // ⚠️ 这里必须把【全部字段】都带上，一个都不能漏。
          //   bug 现场（2026-11-08）：「是否启用工程模式的会话视图」怎么按都是开的，
          //   关掉设置页再打开又自己变开 —— 根因就是这个回调只回填了两个字段，
          //   showEngConversationView 被丢掉 → 组件读到 undefined
          //   → 判定 `!== false` 恒为真 → 开关永远显示"开"。
          st[1]({
            useOwnSubagentPane: _engSettings.useOwnSubagentPane,
            showEngConversationView: _engSettings.showEngConversationView,
          });
        });
      }, []);
      return st[0];
    }


    /** 读某个会话挂在会话列表行上的 preset（会话列表是唯一权威来源）。 */



    var RUN_CONTROL_URL = '/dsh-engineering-ui/run-control';
    var RUN_CONTROL_CSS = `
      .dsh-run-trigger {
        display: inline-grid; place-items: center; box-sizing: border-box; min-block-size: 36px;
        padding-inline: 10px; border: 1px solid color-mix(in srgb, currentColor 30%, transparent);
        border-radius: 999px; background: transparent; color: inherit; font: inherit; cursor: pointer;
      }
      .dsh-run-trigger { inline-size: 36px; padding: 0; }
      .dsh-run-trigger:hover, .dsh-run-trigger[aria-expanded=true] { background: #8882; }
      .dsh-run-trigger:disabled { opacity: .6; cursor: wait; }
      .dsh-run-stop { position: relative; flex: none; }
      .dsh-run-menu, .dsh-run-feedback {
        position: absolute; z-index: 25; inset-inline-start: 0; inset-block-end: calc(100% + 8px);
        min-inline-size: 160px; box-sizing: border-box; margin: 0; padding: 6px;
        border: 1px solid #8885; border-radius: 10px; background: var(--surface-elevated, #232d41);
        color: var(--fg-primary, #edf2ff); box-shadow: 0 8px 24px #0004;
      }
      .dsh-run-menu button {
        display: block; width: 100%; padding: 9px 10px; text-align: start; border: 0;
        border-radius: 6px; background: transparent; color: inherit; font: inherit; cursor: pointer;
      }
      .dsh-run-menu button:hover, .dsh-run-menu button:focus-visible { background: #8883; }
      .dsh-run-menu button[data-immediate] { color: #ffabab; }
      .dsh-run-feedback { padding: 8px 11px; width: max-content; max-width: min(320px, 65vw); font-size: 13px; }
      [data-conversation-content]:has(> .dsh-run-pause) > :not(.dsh-run-pause) { visibility: hidden; }
      .dsh-run-pause {
        --review-paper: #fbf2e4;
        --review-ink: #2e211c;
        --review-muted: #6a4537;
        --review-line: #dac8b1;
        --review-red: #a02517;
        position: absolute; z-index: 50; inset: 0; display: grid; padding: clamp(8px, 1vw, 20px);
        overflow: auto; box-sizing: border-box; color: var(--review-ink);
        background: #f1e6d5; color-scheme: light;
      }
      .dsh-run-pause form {
        display: grid; grid-template-rows: auto minmax(0, 1fr) auto;
        box-sizing: border-box; min-inline-size: 0; min-block-size: 300px; margin: 0;
        border: 1px solid var(--review-line); border-radius: 14px; background: var(--review-paper);
        container-type: inline-size;
      }
      .dsh-run-pause header {
        display: grid; grid-template-columns: minmax(0, 1fr) auto;
        align-items: center; gap: clamp(8px, 1.5cqi, 24px);
        padding: clamp(12px, 1.8cqi, 30px); border-bottom: 1px solid var(--review-line);
      }
      .dsh-run-title { min-inline-size: 0; container-type: inline-size; }
      .dsh-run-title h2 {
        margin: 0; color: var(--review-red); font-size: min(40px, 2.95cqi);
        font-weight: 800; line-height: 1.25; white-space: nowrap;
      }
      .dsh-run-pause .dsh-run-stop { color: var(--review-muted); }
      .dsh-run-pause .dsh-run-menu, .dsh-run-pause .dsh-run-feedback {
        inset-inline: auto 0; inset-block: calc(100% + 8px) auto;
        border-color: var(--review-line); background: var(--review-paper); color: var(--review-ink);
      }
      .dsh-run-pause .dsh-run-menu button[data-immediate] { color: var(--review-red); }
      .dsh-run-content {
        display: flex; flex-direction: column; min-block-size: 0; gap: 8px;
        padding: clamp(12px, 1.8cqi, 28px);
      }
      .dsh-run-pause label { color: var(--review-muted); font-size: 15px; font-weight: 600; }
      .dsh-run-pause form .dsh-run-content textarea,
      .dsh-run-pause form .dsh-run-signature {
        box-sizing: border-box; display: block; width: 100%; min-width: 0;
        border: 1px solid var(--review-line); border-radius: 9px;
        padding: clamp(10px, 1.2cqi, 18px); background: #f6ead8 !important;
        color: var(--review-ink) !important; -webkit-text-fill-color: var(--review-ink) !important;
        font: inherit; font-size: clamp(16px, 1.3vw, 22px); line-height: 1.65;
      }
      .dsh-run-pause form .dsh-run-content textarea { flex: 1; min-height: 0; resize: none; }
      .dsh-run-pause form .dsh-run-signature { background: var(--review-paper) !important; }
      .dsh-run-signature::placeholder { color: var(--review-muted); -webkit-text-fill-color: var(--review-muted); }
      .dsh-run-pause :is(textarea, input, button):focus-visible { outline: 2px solid var(--review-red); outline-offset: 3px; }
      .dsh-run-pause footer {
        display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end;
        gap: clamp(8px, 1.5cqi, 22px); padding: 0 clamp(12px, 1.8cqi, 28px) clamp(12px, 1.8cqi, 28px);
      }
      .dsh-run-pause footer label { display: block; margin-block-end: 6px; }
      .dsh-run-pause footer button {
        border: 1px solid #a02517; border-radius: 8px; padding: 10px clamp(8px, 1.3cqi, 20px); background: #a02517;
        min-height: 44px; align-self: end;
        color: #fffdfa; font: inherit; font-weight: 700; cursor: pointer;
      }
      .dsh-run-pause footer button:hover:enabled { background: #832015; }
      .dsh-run-pause footer button:disabled {
        background: #e8ded2; color: #75665f;
        border-color: var(--review-line); cursor: not-allowed;
      }
      .dsh-run-pause [role=alert] { margin: 0; color: var(--review-red); }
    `;

    async function postRunControl(action, sessionId, id, signature) {
      var res = await fetch(RUN_CONTROL_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-run-control': '1' },
        body: JSON.stringify({ action: action, sessionId: sessionId, id: id, signature: signature }),
      });
      var result = await res.json();
      if (!res.ok || !result.ok) throw new Error(result.error || '运行控制请求失败');
      return result;
    }

    function useRunControlSession(scopedId) {
      var list = engService('sessions')?.list;
      var subscribe = React.useCallback(listener => list?.subscribe?.(listener) ?? (() => {}), [list]);
      return React.useSyncExternalStore(subscribe, () => {
        var rows = list?.getSnapshot?.()?.byId ?? {};
        var id = scopedId || Object.keys(rows).find(key => rows[key]?.retainedBy?.mainView > 0) || engCurrentSessionId();
        var row = rows[id];
        return (row?.projectionValues?.agentPreset ?? row?.agentPreset) === 'engineering' ? id : null;
      }, () => null);
    }

    function RunStopButton({ sessionId }) {
      var [open, setOpen] = useState(false);
      var [busy, setBusy] = useState(false);
      var [status, setStatus] = useState('');
      var menu = useRef(null);
      var trigger = useRef(null);
      var feedbackVisible = useRef(false);
      var hasPopup = open || !!status;

      useEffect(function () {
        if (!hasPopup || !menu.current) return;
        var doc = menu.current.ownerDocument;
        function dismiss() {
          feedbackVisible.current = false;
          setOpen(false);
          setStatus('');
        }
        function closeOutside(event) {
          if (!menu.current?.contains(event.target)) dismiss();
        }
        function escape(event) {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          dismiss();
          if (open) trigger.current?.focus();
        }
        doc.addEventListener('pointerdown', closeOutside, true);
        doc.addEventListener('focusin', closeOutside, true);
        doc.addEventListener('keydown', escape, true);
        return function () {
          doc.removeEventListener('pointerdown', closeOutside, true);
          doc.removeEventListener('focusin', closeOutside, true);
          doc.removeEventListener('keydown', escape, true);
        };
      }, [hasPopup, open]);

      useEffect(function () {
        if (busy || !status) return;
        var timer = setTimeout(() => setStatus(''), 4000);
        return function () { clearTimeout(timer); };
      }, [status, busy]);

      async function stop(action) {
        if (busy) return;
        setOpen(false);
        setBusy(true);
        feedbackVisible.current = true;
        setStatus(action === 'immediate' ? '正在强行终止任务…' : '正在发送收尾通知…');
        try {
          var result = await postRunControl(action, sessionId);
          if (!feedbackVisible.current) return;
          if (action === 'immediate') {
            setStatus(result.failed ? '强行终止已下发，部分会话未能确认结束' : '强行终止任务已完成（首次终止时有 ' + result.active + ' 个运行中的会话）');
          } else {
            var message = result.sent ? '已向 ' + result.sent + ' 个会话发送收尾通知'
              : result.alreadySent ? '运行中的会话已收到收尾通知' : '没有可通知的运行中会话';
            if (result.failed) message += '，' + result.failed + ' 个投递失败';
            if (result.external) message += '，' + result.external + ' 个外部代理不支持收尾通知';
            setStatus(message);
          }
        } catch (error) {
          if (feedbackVisible.current) setStatus(error.message || '运行控制请求失败');
        } finally {
          setBusy(false);
        }
      }

      return h('div', { className: 'dsh-run-stop', ref: menu },
        h('button', {
          type: 'button', className: 'dsh-run-trigger', ref: trigger, disabled: busy,
          title: '全局停止', 'aria-label': '全局停止', 'aria-expanded': open,
          onClick: () => { setStatus(''); setOpen(value => !value); },
        },
          h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': true },
            h('rect', { x: 3, y: 3, width: 10, height: 10, rx: 2, fill: 'currentColor' }))),
        open ? h('div', { className: 'dsh-run-menu' },
          h('button', { type: 'button', onClick: () => stop('safe') }, '安全终止任务'),
          h('button', { type: 'button', 'data-immediate': '', onClick: () => stop('immediate') }, '强行终止任务')) : null,
        !open && status ? h('p', { className: 'dsh-run-feedback', role: 'status' }, status) : null);
    }

    function RunControlButtons(props) {
      var sessionId = useRunControlSession(props.sessionId);
      return sessionId ? h(RunStopButton, { key: sessionId, sessionId: sessionId }) : null;
    }

    function RunPauseForm({ pause, sessionId, onConfirmed }) {
      var [text, setText] = useState(pause.text);
      var [signature, setSignature] = useState('');
      var [busy, setBusy] = useState(false);
      var [error, setError] = useState('');
      var name = signature.trim();
      // Match the host check so the button only enables for a usable signature.
      var valid = name.length <= 80 && /^\p{L}[\p{L}\p{M}]*(?:[ .·'’-]+\p{L}[\p{L}\p{M}]*)*\.?$/u.test(name);
      var heading = useRef(null);
      useEffect(function () { heading.current?.focus({ preventScroll: true }); }, []);

      async function confirm(event) {
        event.preventDefault();
        if (!valid || busy) return;
        setBusy(true);
        setError('');
        try {
          await postRunControl('confirm', sessionId, pause.id, name);
          onConfirmed(pause.id);
        } catch (failure) {
          setError(failure.message || '确认失败，请重试');
        } finally {
          setBusy(false);
        }
      }

      return h('section', { className: 'dsh-run-pause', role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'dsh-run-pause-title' },
        h('form', { onSubmit: confirm },
          h('header', null,
            h('div', { className: 'dsh-run-title' },
              h('h2', { id: 'dsh-run-pause-title', ref: heading, tabIndex: -1 }, pause.title)),
            h(RunStopButton, { sessionId: sessionId })),
          h('div', { className: 'dsh-run-content' },
            h('label', { htmlFor: 'dsh-run-pause-text' }, '任务已暂停 · 可编辑说明'),
            h('textarea', { id: 'dsh-run-pause-text', value: text, onChange: event => setText(event.target.value) }),
            error ? h('p', { role: 'alert' }, error) : null),
          h('footer', null,
            h('div', null,
              h('label', { htmlFor: 'dsh-run-signature' }, '签名'),
              h('input', {
                id: 'dsh-run-signature', className: 'dsh-run-signature', type: 'text', maxLength: 80,
                placeholder: '请输入你的名字', autoComplete: 'off', required: true, value: signature,
                onChange: event => setSignature(event.target.value),
              })),
            h('button', { type: 'submit', disabled: !valid || busy }, '我已确认 / yes'))));
    }

    function RunPauseOverlay() {
      var sessionId = useRunControlSession();
      var [pending, setPending] = useState(null);
      var confirmed = useRef(null);
      useEffect(function () {
        if (!sessionId) {
          setPending(null);
          return;
        }
        var controller = new AbortController();
        var timeout;
        async function poll() {
          try {
            var body = Array.from(document.querySelectorAll('[data-conversation-content][data-conversation-session]'))
              .find(element => element.getAttribute('data-conversation-session') === sessionId && element.getClientRects().length);
            if (!body) {
              setPending(null);
              return;
            }
            var res = await fetch(RUN_CONTROL_URL + '?sessionId=' + encodeURIComponent(sessionId), {
              signal: controller.signal, cache: 'no-store',
            });
            if (!res.ok) return;
            var { pause } = await res.json();
            if (controller.signal.aborted || !body.isConnected) return;
            setPending(current => !pause || pause.id === confirmed.current ? null
              : current?.pause.id === pause.id && current.body === body ? current : { pause, body, sessionId });
          } catch (error) {
            // Preserve the current panel when the connection briefly drops.
          } finally {
            if (!controller.signal.aborted) timeout = setTimeout(poll, 550);
          }
        }
        poll();
        return function () { controller.abort(); clearTimeout(timeout); };
      }, [sessionId]);

      return h(React.Fragment, null, h('style', null, RUN_CONTROL_CSS),
        sessionId && pending?.sessionId === sessionId && pending.body.isConnected
          ? require('react-dom').createPortal(h(RunPauseForm, {
            key: pending.pause.id,
            pause: pending.pause,
            sessionId: sessionId,
            onConfirmed: function (id) {
              confirmed.current = id;
              setPending(current => current?.pause.id === id ? null : current);
            },
          }), pending.body)
          : null);
    }

    function apply(ctx) {
      installEngineeringLocale(ctx);
      installStyle();
      // 供「一键发送给工作模式建模」读取 sessions / remote / uiWorkspace
      _engCtx = ctx;
      ctx.slots.inject('conversation.input.left', function () {
        return ctx.slots.register(
          { name: 'conversation.input.left', id: 'dsh-global-stop', order: 0, label: '全局停止' },
          RunControlButtons,
        );
      });
      ctx.slots.inject('shell.overlay', function () {
        return ctx.slots.register(
          { name: 'shell.overlay', id: 'dsh-run-pause', order: 50, label: '任务暂停' },
          RunPauseOverlay,
        );
      });
      // ── 用嵌套 inject 拿 remote.agentPresets（不阻塞本插件加载）──────────
      // 依赖缺失时这个子 fiber 不激活，_agentPresetSelect 保持 null，
      //   点击时走"无预设"降级路径，而不是让整个插件挂掉。
      try {
        if (typeof ctx.inject === 'function') {
          ctx.inject(['remote', 'remote.agentPresets'], function (scope) {
            try {
              var ns = scope.remote.agentPresets;
              if (ns && typeof ns.select === 'function') {
                _agentPresetSelect = function (sessionId, presetId) {
                  return ns.select(sessionId, presetId);
                };
              }
            } catch (e) { _agentPresetSelect = null; }
          });
        }
      } catch (e) { /* 不支持嵌套 inject：保持 null，功能降级 */ }
      // ── 【问题3】抓取官方右列服务（可选，缺失不影响加载）────────────────
      // ctx.get 是可选服务读取法：服务不在时返回 undefined，不会让插件失败。
      try {
        if (ctx && typeof ctx.get === 'function') {
          _hostRightbar = ctx.get('sidebarRight') || null;
        }
      } catch (e) { _hostRightbar = null; }
      try { ctx.effect(function () { installStyle(); }, 'dsh-engineering-ui: styles'); } catch (e) { installStyle(); }
      try { ctx.effect(function () { return installFrameWidthSync(); }, 'dsh-engineering-ui: frame sync'); } catch (e) { installFrameWidthSync(); }
      // ── 【已删除 · 2026-11-08】主对话问答卡片的倒计时 ───────────────────
      // 用户要求整体删除（原话：「算了算了，你帮我把倒计时给删了吧」）。
      // 原实现在 120 秒后自动选「推荐项」并提交，用户真实选择还没送出
      // 就被默认值顶掉（session-6e5c9b47 现场）。现不再装配任何计时器。
      // 【本次改动·Bug1】清理模型退化哨兵文本（只影响显示，不改任何数据）
      try {
        ctx.effect(function () { return installSentinelSweeper(); },
                   'dsh-engineering-ui: protocol sentinel sweeper');
      } catch (e) { try { installSentinelSweeper(); } catch (e2) {} }
      // ══ 【问题1/2】当前会话解析：以 mainView 为唯一权威 ═════════════════
      // 结论（已核对 0.2.0 源码 + 官方多处用法）：
      //   本面板挂在 root 作用域的 shell.overlay 上，而 root 作用域的 slot
      //   【不会】收到 `sessionId` 标准 prop（那是 session 作用域才有）；
      //   SessionListState 也【没有】`current` 字段。
      //   官方 root 侧取"当前会话"的标准做法是
      //     useSessions(s => Object.values(s.byId).find(x => x.retainedBy.mainView > 0))
      //   —— 见 ui-layout/DocumentTitle.tsx:19-23、ui-settings-general/
      //   SettingsRoot.tsx:134-138、ui-workspace/tree.ts:40。
      //   本插件即在 SubagentConsole 内用这一条（响应式，切换会话自动跟随），
      //   因此这里【不再需要】自己注入当前会话 hook。
      //
      // 历史说明：曾尝试用 `uiSession.adapter.current` 注入 hook。该 adapter 是
      //   ui-session 为【session 作用域】安装的默认绑定，并非第三方稳定契约
      //   （README 未承诺），且实测在本组合下未生效。已移除，改用 mainView。
      // ══ 【本次改动·Bug3 根因】把 body.dsh-eng-mode 的挂载【移出面板组件】══
      // 旧实现：ENG_MODE_CLASS 只在 SubagentConsole 的 useEffect 里挂，
      //   而该组件在 preset !== 'engineering' 或「设置关闭」时会【提前 return】
      //   → effect 不执行 → body 上没有 dsh-eng-mode →
      //   （该函数已随倒计时删除。）
      //   直接 stopAll() 不挂表 → 用户看到「倒计时没了」。
      //   （同时还会让主对话排版样式一起失效，属于同一个根因。）
      // 现在：由常驻的 EngModeMarker 独立维护这个类，与面板是否渲染解耦。
      try {
        ctx.slots.inject('shell.overlay', function () {
          return ctx.slots.register(
            { name: 'shell.overlay', id: 'eng-mode-marker', order: 30, label: '工程模式标记' },
            EngModeMarker,
          );
        });
      } catch (e) { console.error('[dsh-engineering-ui] mode marker slot', e); }

      try {
        ctx.slots.inject('shell.overlay', function () {
          return ctx.slots.register({ name: 'shell.overlay', id: 'eng-subagent-console', order: 31, label: '子代理控制台' }, SubagentConsole);
        });
      } catch (e) { console.error('[dsh-engineering-ui] console slot', e); }

      // ══ 【需求1】模式说明 / 如何使用弹窗（预设卡片上的入口）═════════════
      // 落点：shell.overlay（root 作用域全帧覆盖层），常驻但默认渲染 null，
      //   只有卡片按钮派发事件时才显示 —— 因此不影响任何既有布局。
      // 卡片按钮本身由 injectPresetGuideButtons() 用 DOM 注入（宿主卡片由
      //   asar 内的包渲染，第三方无法注册其 React 组件；详见该函数注释）。
      try {
        ctx.slots.inject('shell.overlay', function () {
          return ctx.slots.register(
            { name: 'shell.overlay', id: 'eng-preset-guide', order: 45,
              label: '模式说明' },
            EngPresetGuideHost,
          );
        });
      } catch (e) { console.error('[dsh-engineering-ui] preset guide slot', e); }
      // 启动卡片按钮注入器（幂等；不依赖任何插槽是否已声明）
      try { startPresetGuideInjector(); } catch (e) {
        console.error('[dsh-engineering-ui] preset guide injector', e);
      }

      // ══ 【会话视图 · 页签名「工程模式」】官方 conversation.view 页签 ═══════
      // 用户要求（2026-11-07）：
      //   ① 「在黑框那里，加一个文字，官方叫"会话视图"」→ 已实现为官方页签；
      //   ② 「上面那个应该是把"会话视图"改为"工程模式"」→ 页签显示名改成「工程模式」；
      //   ③ 「那个会话视图哪怕开了，都是只能在工程模式运行，不能在其他模式运行」
      //      → 非工程模式会话里【这个页签根本不出现】（不是进去看空页）。
      //
      // 官方契约（0.2.2-rc.1，已从 app.asar 逐字核对，别再凭猜）：
      //   · resolveSlotLabel 的实现是：function EI(e){return typeof e=="function"?e():e}
      //     —— 是函数就【空参调用】，不是函数就原样返回。没有 sessionId 可拿。
      //   · viewTabs() 的过滤条件只有两条：id 必须存在；Trajectory 受开发工具开关
      //     控制。**没有"label 为空就跳过"这回事**。
      //   ⇒ 所以：想让页签"只在工程模式出现"，**不能**靠 label 返回空串
      //     （那会得到一个没有文字的空白页签 —— 这正是上一轮的现象）。
      //     唯一正确的做法是【真的注销注册】：非工程模式时根本不注册。
      //   本函数的职责就是"按当前状态装或卸"，由 reinstallSessionView() 驱动。
      var disposeSessionView = null;
      var _sessionViewDisposer = null;
      var _presetWatchDisposer = null;
      /** 当前是否【应该】有「工程模式」页签（唯一判据，装卸都用它）。 */
      function sessionViewWanted() {
        // ① 设置页自己的开关（与右列三栏面板开关【解耦】）
        if (_engSettings.showEngConversationView === false) return false;
        // ② 只看会话预设：非工程模式会话一律不注册这个页签
        return _sessionPresetIsEngineering();
      }
      var installSessionView = function () {
        // 幂等：已经装着就不重复注册（同一 id 二次注册会被 SlotCore 拒绝）
        if (typeof disposeSessionView === 'function') return;
        if (!sessionViewWanted()) return;
        try {
          disposeSessionView = ctx.slots.inject('conversation.view', function () {
            return ctx.slots.register({
              name: 'conversation.view',
              id: 'engineering-session',
              order: 20,
              // label 是【零参】函数（见上方契约说明）：返回固定文案即可。
              //   出现/消失由"装不装"决定，不由返回值决定 —— 返回空串会得到
              //   一个空白页签，而不是让它消失。
              // 兼容旧宿主固定标签：label: function () { return '工程模式'; }
              label: function () { return engText('modeTitle'); },
              locale: ENG_LOCALE_NS,
              inject: function (sessionId) {
                return { sessionId: String(sessionId || '') };
              },
            }, EngSessionViewPage);
          });
        } catch (e) {
          disposeSessionView = null;
          console.error('[dsh-engineering-ui] conversation.view slot', e);
        }
      };
      var uninstallSessionView = function () {
        try { if (typeof disposeSessionView === 'function') disposeSessionView(); } catch (e) {}
        disposeSessionView = null;
      };
      // 先把"当前主会话预设"快照建起来，再装页签 —— 否则首次渲染时
      //   label() 只能退回 _isEngineeringContext()（那条在无子代理时为 false），
      //   用户看到的就是一个【没有文字】的空白页签。
      refreshEngMainPreset();
      installSessionView();
      // 会话列表一变（切换会话 / 预设改完 / 新建会话）就刷新快照，
      //   并按需重装页签 —— 这样"工程模式"四个字不会因为会话状态变动而消失。
      // ⚠️ 同样不能直接 disposers.push（此刻它还没赋值，见下方说明）
      try {
        var _engListSvc = engService('sessions');
        var _engList = _engListSvc && _engListSvc.list;
        if (_engList && typeof _engList.subscribe === 'function') {
          var _d = _engList.subscribe(function () { refreshEngMainPreset(); });
          if (typeof _d === 'function') _presetWatchDisposer = _d;
        }
      } catch (e) { console.error('[dsh-engineering-ui] preset watch', e); }
      // 状态（开关 / 会话预设）一变就【重装】：不想要就真注销，想要就真注册。
      //   这是"只在工程模式出现"的唯一实现方式 —— label 返回空串只能得到一个
      //   空白页签，官方不会替你跳过（见上面契约说明）。
      _reinstallSessionView = function () {
        if (sessionViewWanted()) installSessionView();
        else uninstallSessionView();
      };
      // ⚠️ 这里【不能】直接 disposers.push：apply() 里的 `var disposers = []`
      //   声明在下方（var 提升只提升声明不提升赋值），此刻 disposers 还是
      //   undefined → push 抛 TypeError → 整个 apply 中断（实测会让
      //   eng-limit-popup 的两组真执行用例全红）。
      //   因此先存到一个本作用域变量，等下面声明好再一并挂进 disposers。
      _sessionViewDisposer = function () {
        _reinstallSessionView = null;
        uninstallSessionView();
      };

      // 工程模式专属插件页 · 左栏导航入口 + 整页正文
      // 落点（对照 asar 里 ui-plugin-manager / ui-schedule，两条都是官方一等机制）：
      //   ① ctx.slots.inject('sidebar.panellist') → 左栏那行图标按钮；
      //      register 的 id 就是面板标识，官方 SidebarRoot 点击即 selectPanel(id)。
      //   ② ctx.slots.inject('main') + key 与①同一个 id → 点开后的整页正文。
      //      main 是 keyed/root 槽，宿主 AppFrame 按 activePanelId 派发 entryKey。
      //   ⚠️ id 必须两边完全一致，否则左栏点了会抛
      //      layout.selectPanel: main panel "X" is not registered（selectPanel
      //      先查 hasMainPanel，见 ui-layout/service.ts:74-80）。
      //
      // 图标：sidebar.panellist 的渲染函数收到 { size, active }，必须【直接】
      //   返回 svg 本身（官方 PanelIcon 把它当行内图标塞进 glyph 槽，包一层
      //   span 会让它变成行盒基线，图标被抬高一截 —— 官方 TaskManagerIcon
      //   注释里写明了这一点）。
      //
      // 与「工程模式」预设解耦：这是工程模式自带插件的目录，任何会话都能看，
      //   与 _isEngineeringContext() 无关；否则非工程会话点不到它。
      var ENG_CATALOG_PANEL_ID = 'engineering-plugins';
      // 【2026-12-22】预取完整目录：apply 启动时就后台拉一次（不阻塞、失败静默），
      //   用户点开左栏时通常已命中缓存，首帧直接是完整 24 项而不是先闪 2 项。
      prefetchEngineeringCatalog();
      try {
        ctx.slots.inject('main', function () {
          prefetchEngineeringCatalog();
          return ctx.slots.register({
            name: 'main',
            key: ENG_CATALOG_PANEL_ID,
          }, EngPluginCatalog);
        });
      } catch (e) { console.error('[dsh-engineering-ui] catalog main panel', e); }
      try {
        ctx.slots.inject('sidebar.panellist', function () {
          prefetchEngineeringCatalog();
          return ctx.slots.register({
            name: 'sidebar.panellist',
            id: ENG_CATALOG_PANEL_ID,
            // 排在官方「插件」页附近：工程模式这一组跟在面板类入口之后。
            order: 30,
            label: function () { return engText('catalogNav'); },
            locale: ENG_LOCALE_NS,
          }, EngCatalogPanelIcon);
        });
      } catch (e) { console.error('[dsh-engineering-ui] catalog sidebar entry', e); }

      // ── 【问题4】设置页「工程模式」分区 ──────────────────────────────
      // order=25：紧跟「Agent 预设」(order=20) 之后。
      // label 用中文字面量（注册方自带文案，shell 不订阅 locale）。
      try {
        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register({ name: 'settings.section', id: 'engineering', order: 25, label: function () { return engText('nav'); }, locale: ENG_LOCALE_NS }, EngineeringSettingsSection);
        });
      } catch (e) { console.error('[dsh-engineering-ui] settings.section slot', e); }
      // 【重要】主对话的提问选项卡【不由本插件渲染】。
      // DSH 原生包 @deepseek-ai/dsh-client-ui-user-questions 已注册
      // （dsh-web-app/cordis.patch.yml 的 ui-user-questions 行），它：
      //   - 挂在 conversation.composer（chain/session），有提问挂起时接管输入区
      //   - 用 selectQuestion({interactions}) 判定，只显示当前会话的待答问题
      //   - 点击选项 → pending.answer() → wait.respond() → 标准 RPC → **tool_result**
      //   - 未作答时给 error.unanswered，绝不自动提交
      // 因此这里**不再注册** conversation.chat.node，避免同一个提问出现两个选项卡。
      // 本插件只负责子代理侧的三栏工作区展示（原生不覆盖那里）。
      void MainAskNode;

      // ══ 【问题4·开启侧】"官方右侧子代理显示指向本插件" ═══════════════════
      // 用户需求原话：
      //   「如果选择是的话，那么所有官方的子代理在右侧显示的都指向我们现在搞的。」
      //
      // 官方机制（已核对 0.2.0 源码，ui-subagent/src/client/sidebar-chat/index.tsx）：
      //   官方右侧显示子代理的【唯一】通道是一个 tab 类型：
      //     id       = '@deepseek-ai/dsh-client-ui-subagent'
      //     kind     = 'subagentchat'
      //     priority = 'builtin'          ← 关键：可被 'extension' 档合法接管
      //   它的正文注册在 `sidebar.right.pane.tab`，key = 该 id。
      //   官方 tab-registry 的 band 规则：
      //     extension(3) > builtin(2) > fallback(1)；
      //     同 kind 下更高档位接管；接管者注销后 builtin 自动恢复
      //     （tab-registry.ts:36-59, 253-281, 291-310）。
      //
      // 因此"让官方指向我们"= 用【同一个 kind】+【priority:'extension'】+
      // 【我们自己的新 id】注册一个类型，再用该 id 注册我们的正文。
      //   · 这不是 hack，是官方的一等机制（官方测试 tab-registry.client.spec.ts
      //     就用 extension 接管 builtin 来验证）；
      //   · 用新 id 而非复用官方 id：官方禁止同 id 二次注册（:258），
      //     且新 id 让"关闭开关"时能干净注销、官方自动恢复。
      //   · 我们【不使用】任何官方组件：正文渲染的是本插件自有的 SubagentConsole
      //     同款信息（三栏工作区），只是被挂进了官方的右列 tab。
      var ENG_SUBAGENT_TAB_ID = 'dsh-engineering-ui/subagentchat';
      var disposers = [];
      // 会话视图页签的卸载器（在上一节就已装配好，这里补挂进统一回收列表）
      if (typeof _sessionViewDisposer === 'function') disposers.push(_sessionViewDisposer);
      if (typeof _presetWatchDisposer === 'function') disposers.push(_presetWatchDisposer);
      // ══ 三条独立的 disposer 列表（互不干扰，这是 bug 的根治点）══════════
      // 教训（踩过两次）：
      //   · disposers     —— 插件【卸载】时统一回收，设置变化绝不碰它
      //   · tabDisposers  —— 【tab 接管】专用，设置变化时清空并重装
      //   · dockDisposers —— 【聊天切换器】专用，注册一次常驻，设置变化绝不碰
      //
      // 之前的错误：把切换器的清理函数 push 进 disposers，而设置回调会
      //   遍历并执行 disposers 全部条目 → 切换器被销毁且从不重建
      //   → 表现就是"开关关了又开，除非重启 DSH，UI 再也不出来"。
      //   根因不是"列表没分开"，而是【清理函数本身仍在被清空的列表里】。
      var tabDisposers = [];

      function installOfficialTabTakeover() {
        // 关闭开关时：不注册 → 官方 builtin 生效
        if (!_engSettings.useOwnSubagentPane) return;
        var tabs = null;
        try { tabs = ctx.get ? ctx.get('sidebarRightTabs') : null; } catch (e) { tabs = null; }
        if (!tabs || typeof tabs.register !== 'function') {
          // 服务不在（旧版 DSH / 非 web）→ 静默跳过，不影响其他功能
          return;
        }
        try {
          // ① 注册 tab 类型：接管 'subagentchat' kind（extension 档 > builtin）
          var disposeType = tabs.register({
            id: ENG_SUBAGENT_TAB_ID,
            kind: 'subagentchat',           // ← 同 kind 才能接管官方子代理会话
            patterns: ['dsh-resource://subagentchat/session/**'],
            priority: 'extension',          // ← 高于 builtin，构成接管
            // ── 只在工程模式接管 ────────────────────────────────────────
            // tab-registry 的路由：globs 先筛候选，canOpen 是否决票，
            //   幸存者按 priority band 排序（tab-registry.ts:11 注释）。
            //   因此 canOpen 返回 false 时本类型【退出竞争】，
            //   官方 builtin 自动生效 —— 这正是"限定工程模式"的正确落点：
            //   普通对话点开子代理，看到的仍是官方原生界面。
            canOpen: function () { return _isEngineeringContext(); },
            title: function () { return '子代理工作区'; },
          });
          tabDisposers.push(disposeType);
          // ② 注册正文：key 必须是上面那个 id（tab-registry 用 definition.id 派发）
          //    ⚠️ 这个 inject 的 disposer 也要收进 tabDisposers：
          //    否则每次设置变化都新增一条 inject，累积后同 key 重复注册会抛错。
          var disposePane = ctx.slots.inject('sidebar.right.pane.tab', function () {
            return ctx.slots.register({
              name: 'sidebar.right.pane.tab',
              key: ENG_SUBAGENT_TAB_ID,
            }, EngSubagentTabBody);
          });
          if (typeof disposePane === 'function') tabDisposers.push(disposePane);
        } catch (e) {
          console.error('[dsh-engineering-ui] official subagent tab takeover', e);
        }
      }
      // 设置变化时【只重建 tab 接管】，绝不触碰切换器
      try {
        installOfficialTabTakeover();
        subscribeEngSettings(function () {
          for (var i = tabDisposers.length - 1; i >= 0; i--) {
            try { tabDisposers[i](); } catch (e) {}
          }
          tabDisposers.length = 0;
          installOfficialTabTakeover();
        });
      } catch (e) { console.error('[dsh-engineering-ui] tab takeover setup', e); }
      // 插件卸载时回收 tab 接管
      disposers.push(function () {
        for (var i = tabDisposers.length - 1; i >= 0; i--) {
          try { tabDisposers[i](); } catch (e) {}
        }
        tabDisposers.length = 0;
      });


      // ══ 【第5项】进入工程模式时的强制设置提醒弹窗 ═══════════════════════
      // 注册一个 command contribution（走官方弹窗外壳，不自绘 UI）。
      // 常驻注册：触发与否完全由 available 里的工程模式变量决定，
      //   **不绑定设置页**（用户明确要求"必须是强制触发的"）。
      try {
        var disposeLimit = installEngLimitPopup();
        if (typeof disposeLimit === 'function') disposers.push(disposeLimit);
      } catch (e) { console.error('[dsh-engineering-ui] eng limit popup registration', e); }
      // ★【缺陷1 修复】把【自动弹出的触发源】接上。
      //   原先只调了 installEngLimitPopup()（仅注册），
      //   tryAutoOpenEngLimitPopup 全文零调用点 → 弹窗永不自动出现。
      //   这里订阅会话列表，会话变化即尝试弹出（内部有按会话的防轰炸）。
      try {
        var disposeAuto = startEngLimitAutoTrigger();
        if (typeof disposeAuto === 'function') disposers.push(disposeAuto);
      } catch (e) { console.error('[dsh-engineering-ui] eng limit auto trigger', e); }
    }
    // ══════════════════════════════════════════════════════════════════════
    // 【第5项】进入工程模式时的【强制】设置提醒弹窗
    // ══════════════════════════════════════════════════════════════════════
    // 用户需求原文：
    //   「搞一个弹窗，当用户点击"工程模式"的时候，自动跳出这个弹窗，弹窗的文字是
    //     '注意：请在使用工程模式的时候，将左边的"插件"页面中的"子智能体"，
    //      将最大递进深度和子智能体并行上限均设置为999，否则，
    //      **预设模式将无法正常生效**！！！！'
    //     然后设置弹窗的俩个按键为：'稍后提醒'和'不再提醒'。
    //     稍后提醒就是不注销那个弹窗，只要选择那个工程模式，就会弹出那个弹窗。
    //     '不再提醒'就是按了一次之后，再弹出一个小弹窗：'请一定要修改，否则预设
    //      模式将根本无法发挥正常作用'，第一个选项是'好的，我回去修改'，然后就
    //      跳转到上一个弹窗。第二个是'我确认'。按下了，我确认就直接注销这个弹窗，
    //      不再跳出
    //     方法是：通过 ctx.commandUi 注册一个 command contribution，带上
    //     popupSelect spec。……在 contribution 的 available 钩子里判断你的预设变量。
    //     变量为真时返回可用，弹窗就可以被触发；变量为假时不可用，弹窗不会出现。
    //     不能将这个弹窗绑定在设置中，必须是强制触发的」
    //
    // ── 与官方 API 的差距（实据见 NOTES-commandUi-api.md）──────────────────
    //   ① popupSelect 是【严格单选列表】，没有"多按钮"这回事（402159 单飞、
    //      402237 成功后无条件关闭）。因此"两个按键"实现为**两个选项行**。
    //   ② 二级小弹窗用 `option.confirmation`（官方唯一的嵌套确认框 402991）。
    //      注意它的语义：cancelLabel → 回到仍打开的上一层选择器
    //      （正是用户要的"跳转到上一个弹窗"）；confirmLabel 才真正选中。
    //      它强制带一个 acknowledge 勾选框（452918），无法去掉。
    //   ③ **官方没有公开的命令式 open()**（NOTES §5）。文档认可的打开方式
    //      只有"用户输入 /命令"或从 / 菜单选。这里尝试内部通道
    //      popupFor(actx).open(...)，失败则优雅降级为引导提示。
    var ENG_LIMIT_CMD = 'eng-subagent-limits';
    var ENG_LIMIT_DISMISS_KEY = 'dsh-engineering-ui/limit-popup/v1';
    var _engLimitTried = {};        // sessionId → 已尝试过自动弹出（防轰炸）

    /** 读取"不再提醒"的持久标记。与设置页【无关】（用户要求不得绑设置）。 */
    function _engLimitState() {
      try {
        if (typeof localStorage === 'undefined') return {};
        var raw = localStorage.getItem(ENG_LIMIT_DISMISS_KEY);
        var j = raw ? JSON.parse(raw) : null;
        return (j && typeof j === 'object') ? j : {};
      } catch (e) { return {}; }
    }
    function _engLimitNeverShow() {
      return _engLimitState().never === true;
    }
    function _engLimitSetNever(v) {
      try {
        if (typeof localStorage === 'undefined') return;
        var j = _engLimitState();
        j.never = !!v;
        j.at = new Date().toISOString();
        localStorage.setItem(ENG_LIMIT_DISMISS_KEY, JSON.stringify(j));
      } catch (e) { /* 写入失败只影响持久性，不影响本次 */ }
    }

    /** 弹窗正文（用户给的原话，一字不改）。 */
    var ENG_LIMIT_TITLE = '注意：请在使用工程模式的时候，将左边的「插件」页面中的'
      + '「子智能体」，将最大递进深度和子智能体并行上限均设置为 999，'
      + '否则，预设模式将无法正常生效！！！！';
    var ENG_LIMIT_TITLE_EN = 'Attention: before using Engineering Mode, open the Plugins page and set the maximum sub-agent depth and parallel sub-agent limit to 999. Otherwise the preset cannot work correctly.';
    function engLimitText() { return engIsEnglish() ? ENG_LIMIT_TITLE_EN : ENG_LIMIT_TITLE; }

    /**
     * ★【缺陷2 修复】工程模式判据 —— 用【官方会话身份投影】，而不是 _engContextActive。
     *
     * 为什么必须换掉 _isEngineeringContext()（vm 实测暴露的真实缺陷）：
     *   它的唯一置位点在 SubagentConsole 内（L2731），而前面 L2722 有一道闸门
     *   `if (entries.length === 0) { _engContextActive = false; return null; }`
     *   —— 即**只有该会话已经存在子代理时它才为真**。
     *   而"刚点进工程模式、还没建任何子代理"恰恰是本提醒【最该出现】的时刻，
     *   此时它恒为 false → available() 为假 → 弹窗永不出现。
     *
     * 改用会话身份的原因是它更贴合用户原话：
     *   「这个触发点是和切换工程模式时出现的『聊天』和『工作』这两个特殊UI的
     *     变量是一样的」—— 与会话行的 agentPreset 同一口径，
     *   而 preset 来自会话行的 agentPreset（见 L4197-4205），不是 _engContextActive。
     *
     * 取值方式与官方 /permission 一致（projections.faceOf(...).getSnapshot()，
     * 见 NOTES-commandUi-api.md §3）。
     * 注意：传给 available 的是【触发管线会话】，projection 在【已物化 binding
     *   会话】上，因此两级都尝试（与官方 sessionFor 的间接取法同理）。
     */
    function _sessionIsEngineering(session) {
      try {
        if (!session) return false;
        // ① 直接读会话身份投影（不同版本键名可能是 agentPreset / preset）
        var proj = session.projections;
        if (proj && typeof proj.faceOf === 'function') {
          var keys = ['agentPreset', 'preset', 'agentPresetId'];
          for (var i = 0; i < keys.length; i++) {
            try {
              var face = proj.faceOf(keys[i]);
              var v = face && typeof face.getSnapshot === 'function'
                ? face.getSnapshot() : null;
              if (v === ENG_PRESET_ID) return true;
              if (v && v.id === ENG_PRESET_ID) return true;
            } catch (e) { /* 该键不存在 → 试下一个 */ }
          }
        }
        // ② 退回会话行（会话行的取法：projectionValues.agentPreset）
        if (session.sessionId) {
          var pv = session.projectionValues;
          if (pv && pv.agentPreset === ENG_PRESET_ID) return true;
          if (session.agentPreset === ENG_PRESET_ID) return true;
          // ③ 再退回会话列表（权威来源）
          var listSrc = engService('sessions');
          var row = _engSessionRow(listSrc && listSrc.list, session.sessionId);
          var p = row
            ? ((row.projectionValues && row.projectionValues.agentPreset)
               || row.agentPreset || null)
            : null;
          if (p === ENG_PRESET_ID) return true;
        }
        // ④ 最后退回旧的模块级判据（作为兜底，不放弃已生效的路径）
        return _isEngineeringContext();
      } catch (e) {
        return false;
      }
    }

    /** 从会话列表快照里取某会话行（与会话行 agentPreset 同口径）。 */
    function _engSessionRow(listSvc, sessionId) {
      try {
        if (!listSvc || !sessionId) return null;
        var snap = typeof listSvc.getSnapshot === 'function' ? listSvc.getSnapshot() : null;
        if (!snap) return null;
        if (snap.byId && snap.byId[sessionId]) return snap.byId[sessionId];
        var items = snap.items || snap.rows || [];
        for (var i = 0; i < items.length; i++) {
          if (items[i] && items[i].sessionId === sessionId) return items[i];
        }
        return null;
      } catch (e) { return null; }
    }

    /** 选项行（= 用户说的"两个按键"）。 */
    function _engLimitOptions() {
      return [
        {
          id: 'later',
          label: '稍后提醒',
          // ★【缺陷3 修复】官方 popupSelect 没有自由正文区（渲染词汇表只有
          //   label / badge / detail / active，见 NOTES §10-5），`detail` 是唯一
          //   能承载整段文字的渲染位（asar 402924：常驻渲染，不依赖高亮）。
          //   原先这里是短句，导致用户【看不到】那段完整警告 —— 等于提醒没生效。
          detail: engLimitText() + (engIsEnglish() ? ' (If you skip it now, Engineering Mode will remind you next time.)' : '（本次先不修改；下次进入工程模式时仍会提醒。）'),
        },
        {
          id: 'never',
          label: '不再提醒',
          detail: engLimitText() + (engIsEnglish() ? ' (It will not appear again after confirmation.)' : '（确认后不再弹出。）'),
          // ── 二级小弹窗：官方唯一的嵌套确认框 ──────────────────────────
          // cancelLabel（"好的，我回去修改"）→ 回到上面那个选择器（= 上一层弹窗）
          // confirmLabel（"我确认"）        → 真正选中 never，写入永久标记
          confirmation: {
            title: engIsEnglish() ? 'Please make this change so the preset can work correctly' : '请一定要修改，否则预设模式将根本无法发挥正常作用',
            description: engIsEnglish() ? 'Open the Plugins page, find Sub-agents, and set Maximum sub-agent depth and Parallel sub-agent limit to 999. Return here when finished. The current session is not affected.' : '在左侧「插件」页面找到「子智能体」，把「最大递进深度」与「子智能体并行上限」都改成 999。改完再回来即可，不影响当前会话。',
            acknowledgeLabel: engIsEnglish() ? 'I understand these two settings must be changed' : '我已了解需要修改这两项设置',
            cancelLabel: engIsEnglish() ? 'Go back and change it' : '好的，我回去修改',
            confirmLabel: engIsEnglish() ? 'I confirm' : '我确认',
          },
        },
      ];
    }

    /**
     * 注册"设置提醒"命令。
     *
     * available 是【纯同步、不可抛】的判定（NOTES §3：每次候选求值都会调用）：
     *   · 非工程模式        → false（不出现）
     *   · 已选"不再提醒"    → false（永久消失）
     *   · 其余（工程模式）  → true
     */
    function installEngLimitPopup() {
      var cmdUi = null;
      // ★【BUG 修复】本函数定义在 apply(ctx) 之外，**没有 ctx 在作用域里**。
      //   原先写 `ctx.get('commandUi')` 会抛 ReferenceError，被下面的
      //   try/catch 吞掉 → cmdUi=null → 直接 return null →
      //   commandUi.register **从未被调用**，弹窗永远不出现
      //   （用 vm 真加载实测：registered 数 = 0）。
      //   正确做法：走文件里本就为此准备的 engService()（读模块级 _engCtx）。
      try { cmdUi = engService('commandUi'); } catch (e) { cmdUi = null; }
      if (!cmdUi || typeof cmdUi.register !== 'function') {
        // 该 profile 没有命令服务 → 静默跳过，绝不影响其他功能
        return null;
      }
      var dispose = cmdUi.register({
        name: ENG_LIMIT_CMD,
        label: function () { return engIsEnglish() ? 'Engineering Mode settings reminder' : '工程模式设置提醒'; },
        description: function () { return engIsEnglish() ? 'Reminder to set the sub-agent limits to 999' : '提醒把子智能体上限设为 999'; },
        // ★ 触发变量：改用【会话身份】判据 _sessionIsEngineering（缺陷2 修复）。
        //   原先用 _isEngineeringContext()，它在"还没建任何子代理"时恒为 false
        //   —— 而那正是本提醒最该出现的时刻，导致弹窗永不出现。
        //   官方签名是 available(session)（不是 projection，见 NOTES §3）。
        available: function (session) {
          try {
            if (_engLimitNeverShow()) return false;
            return _sessionIsEngineering(session);
          } catch (e) {
            // available 不可抛（抛了会打断整个候选求值）→ 保守返回 false
            return false;
          }
        },
        ui: {
          kind: 'popupSelect',
          searchMode: 'substring',
          searchLabels: function () {
            return {
              placeholder: engIsEnglish() ? 'Choose: remind me later / do not remind again' : '选择：稍后提醒 / 不再提醒',
              empty: engIsEnglish() ? 'No options' : '没有可选项',
              noResults: engIsEnglish() ? 'No matching options' : '没有匹配的选项',
            };
          },
          options: function () {
            // 每次打开只取一次（官方语义）；本弹窗是静态两行
            return Promise.resolve(_engLimitOptions());
          },
          onSelect: function (option) {
            var id = option && option.id;
            if (id === 'never') {
              // 走到这里说明用户在二级弹窗点了"我确认"（cancel 不会触发 onSelect）
              _engLimitSetNever(true);
            }
            // 'later'：不写任何持久标记 → 下次进工程模式仍会提醒（用户要求）
            return Promise.resolve();
          },
        },
      });
      return dispose;
    }

    /**
     * 尝试【自动】弹出（用户要求"当用户点击工程模式的时候自动跳出"）。
     *
     * ⚠️ 官方没有公开的命令式 open()（NOTES §5 已确证）。这里走内部通道
     *    `commandUi.popupFor(actx).open(...)`：
     *      · 需要"已保留的 Session scope"，拿不到就抛
     *        `command.popupFor requires a retained Session scope`；
     *      · 属内部机制，官方文档只承诺"输入 /命令"。
     *    因此全程 try/catch，失败则**优雅降级**：不抛到插件外、不白屏，
     *    改为在控制台留一条可操作提示（用户可手动输入 /命令 打开）。
     *
     * 防轰炸：每个 sessionId 只自动尝试一次（available 每次求值都会调用，
     *   若不设闸门会在关掉后被立刻重新弹出）。
     */
    /**
     * 自绘降级卡片 —— 自动弹出失败时，用户仍能【看得见】提醒。
     *
     * 为什么必须有它（子代理指出的缺口）：
     *   官方没有公开的命令式 open()，自动弹出可能失败。若只写 console.info，
     *   **用户什么都看不到** —— 等于这个强制提醒压根没生效。
     *   因此这里用自有 DOM 渲染一张最小卡片（不走官方弹窗外壳），
     *   提供与 popupSelect 相同的两个动作。
     *
     * ⚠️ 不能 import @deepseek-ai/dsh-client-ui-primitives（授权规则禁止），
     *    所以自带标记与 CSS，类名统一用 eng-limits-* 前缀，样式只用
     *    --dsw-alias-* 设计 token，避免与官方样式冲突。
     */
    /**
     * 自绘降级卡片 —— 自动弹出失败时，用户仍能【看得见】提醒。
     *
     * @param session 会话对象（可选）
     * @param preChecked 调用方【已经】确认过"当前是工程模式"（可选）。
     *   ★ 为什么需要它：`tryAutoOpenEngLimitPopup` 在入口就已经用
     *     `_sessionIsEngineering()` 把过关（非工程模式会直接 return false），
     *     因此它走到任何一个降级分支时，"是不是工程模式"已经有了结论。
     *     此时若在卡片里【再查一次】，而那次查询因会话列表查不到该 id 而失败，
     *     就会返回 false → 卡片被自己挡掉 → 用户什么都看不到
     *     （这正是缺陷4 的完整形态：判据换了，但"二次自检"把结论又推翻）。
     *     传 preChecked=true 表示"结论已成立，别再自检"。
     */
    function showEngLimitFallbackCard(session, preChecked) {
      try {
        if (typeof document === 'undefined' || !document.body) return false;
        // ★【缺陷4 修复】原先这里仍用旧的 _isEngineeringContext() ——
        //   它的置位点在 SubagentConsole 内，且要求 entries.length > 0，
        //   即"只有该会话已有子代理时才为真"。
        //   后果正是缺陷2 的翻版：**刚进工程模式、还没建子代理**时它 = false，
        //   而此时恰恰是最容易需要降级的时刻（新会话 scope 往往还没保留 →
        //   popupFor 抛 → 走降级）→ 降级卡片自己也被挡住 → 用户什么都看不到。
        if (!preChecked) {
          var _sess = session && typeof session === 'object'
            ? session : { sessionId: _engLimitCurrentSessionId() };
          if (!_sessionIsEngineering(_sess)) return false;
        }
        if (_engLimitNeverShow()) return false;
        // 已存在就不重复插入
        if (document.getElementById('eng-limits-mask')) return true;

        var mask = document.createElement('div');
        mask.id = 'eng-limits-mask';
        mask.setAttribute('data-eng-limits', '1');
        mask.style.cssText = [
          'position:fixed', 'inset:0', 'z-index:2147483000',
          'background:rgba(15,23,42,.45)',
          'display:flex', 'align-items:center', 'justify-content:center',
          'padding:24px',
        ].join(';');

        var card = document.createElement('div');
        card.style.cssText = [
          'max-width:560px', 'width:100%',
          'background:var(--dsw-alias-bg-layer-2,#fff)',
          'color:var(--dsw-alias-label-primary,#0f172a)',
          'border-radius:12px', 'padding:20px 22px',
          'box-shadow:0 12px 40px rgba(0,0,0,.28)',
          'font-size:14px', 'line-height:1.7',
        ].join(';');

        var title = document.createElement('div');
        title.style.cssText = 'font-weight:600;font-size:15px;margin-bottom:10px;';
        title.textContent = engLimitText();

        var tip = document.createElement('div');
        tip.style.cssText = 'opacity:.75;margin-bottom:16px;';
        tip.textContent = engIsEnglish()
          ? '(The automatic popup was unavailable, so this reminder is shown here. You can also type /' + ENG_LIMIT_CMD + ' in the input box to open it again.)'
          : '（自动弹窗不可用，已改用本提示。也可在输入框输入 /' + ENG_LIMIT_CMD + ' 再次打开。）';

        var row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;';

        var btnLater = document.createElement('button');
        btnLater.textContent = engIsEnglish() ? 'Remind me later' : '稍后提醒';
        btnLater.style.cssText = 'padding:6px 14px;border-radius:8px;cursor:pointer;'
          + 'border:1px solid var(--dsw-alias-border-secondary,#cbd5e1);'
          + 'background:transparent;color:inherit;';
        btnLater.onclick = function () {
          // 不写永久标记 → 下次进工程模式仍会提醒（与 popupSelect 的 later 一致）
          try { mask.remove(); } catch (e) {}
        };

        var btnNever = document.createElement('button');
        btnNever.textContent = engIsEnglish() ? 'Do not remind again' : '不再提醒';
        btnNever.style.cssText = 'padding:6px 14px;border-radius:8px;cursor:pointer;'
          + 'border:none;background:var(--dsw-alias-interactive-bg-primary,#2563eb);'
          + 'color:#fff;';
        btnNever.onclick = function () {
          // 二级确认：与 popupSelect 的 confirmation 等价（两个动作）
          if (!window.confirm(engIsEnglish()
            ? 'Please make this change so the preset can work correctly.\n\nClick OK to confirm and stop reminders.\nClick Cancel to go back and change it.'
            : '请一定要修改，否则预设模式将根本无法发挥正常作用\n\n点「确定」= 我确认（不再提醒）\n点「取消」= 好的，我回去修改')) {
            try { mask.remove(); } catch (e) {}
            return;
          }
          _engLimitSetNever(true);
          try { mask.remove(); } catch (e) {}
        };

        row.appendChild(btnLater);
        row.appendChild(btnNever);
        card.appendChild(title);
        card.appendChild(tip);
        card.appendChild(row);
        mask.appendChild(card);
        document.body.appendChild(mask);
        return true;
      } catch (e) {
        // 连降级 UI 都失败：不再抛，保持控制台提示即可
        console.info('[dsh-engineering-ui] 降级提示渲染失败：%s', (e && e.message) || e);
        return false;
      }
    }

    function tryAutoOpenEngLimitPopup(sessionId, session) {
      try {
        if (!sessionId) return false;
        if (_engLimitTried[sessionId]) return false;
        // ★【缺陷2 修复】判据改用会话身份（原先 _isEngineeringContext() 在
        //   "还没建任何子代理"时恒为 false，而那正是最该提醒的时刻）。
        if (!_sessionIsEngineering(session || { sessionId: sessionId })) return false;
        if (_engLimitNeverShow()) return false;
        // ⚠️【记账点后移】_engLimitTried 必须等到"确实即将 open"时才置位。
        //   原先在函数开头就置位，导致首次因 scope 未保留而失败时
        //   **一次性机会被白白烧掉**，此后再不重试（vm 实测踩到）。
        var cmdUi = null;
        // ★【BUG 修复】同样不能用 ctx.get —— 本函数在 apply 之外。
        try { cmdUi = engService('commandUi'); } catch (e) { cmdUi = null; }
        if (!cmdUi || typeof cmdUi.popupFor !== 'function') {
          _engLimitTried[sessionId] = true;
          return showEngLimitFallbackCard(session || { sessionId: sessionId }, true);
        }
        // 取会话 scope：不同版本服务名不同，逐个尝试，全失败就放弃（降级）
        var sessionsSvc = null;
        try { sessionsSvc = engService('sessions'); } catch (e) { sessionsSvc = null; }
        var scope = null;
        try {
          if (sessionsSvc && typeof sessionsSvc.scope === 'function') {
            scope = sessionsSvc.scope(sessionId);
          }
        } catch (e) { scope = null; }
        if (!scope) {
          // ★【缺陷4 附带修复】此处原先【没有】置位 _engLimitTried，
          //   与另外两处降级分支语义不一致：scope 一时拿不到时，
          //   每个 tick（会话列表每次变更）都会重跑一遍并反复尝试插卡片。
          //   卡片内部虽有 getElementById 幂等保护不会重复弹，
          //   但仍应与其他分支一致地记账，避免无谓重试。
          _engLimitTried[sessionId] = true;
          console.info('[dsh-engineering-ui] 自动弹出不可用（拿不到会话 scope），改用降级提示。');
          return showEngLimitFallbackCard(session || { sessionId: sessionId }, true);
        }
        var ctl = cmdUi.popupFor(scope);
        if (!ctl || typeof ctl.open !== 'function') {
          _engLimitTried[sessionId] = true;
          console.info('[dsh-engineering-ui] 自动弹出不可用（无 popupFor 控制器），改用降级提示。');
          return showEngLimitFallbackCard(session || { sessionId: sessionId }, true);
        }
        // ★ 到这里才记账：确实拿到了控制器、马上要 open（机会没被浪费）
        _engLimitTried[sessionId] = true;
        ctl.open(ENG_LIMIT_CMD, {
          kind: 'popupSelect',
          searchMode: 'substring',
          searchLabels: function () {
            return { placeholder: '选择：稍后提醒 / 不再提醒',
                     empty: '没有可选项', noResults: '没有匹配的选项' };
          },
          options: function () { return Promise.resolve(_engLimitOptions()); },
          onSelect: function (option) {
            if (option && option.id === 'never') _engLimitSetNever(true);
            return Promise.resolve();
          },
        }, { sessionId: sessionId }, { via: 'enter', token: '/' + ENG_LIMIT_CMD });
        return true;
      } catch (e) {
        // ★ 降级：官方弹窗通道整体不可用 → 至少让用户看得见提醒
        console.info('[dsh-engineering-ui] 自动弹出设置提醒失败（%s），改用降级提示。',
          (e && e.message) || e);
        try { _engLimitTried[sessionId] = true; } catch (e2) {}
        return showEngLimitFallbackCard(session ? { sessionId: sessionId } : undefined, true);
      }
    }
    exports._engLimitCurrentSessionId = _engLimitCurrentSessionId;

    /**
     * ★【缺陷1 修复】自动弹出的【触发源】—— 原先整条链是死的。
     *
     * 实测（子代理与我都确认）：`tryAutoOpenEngLimitPopup` 全文只有"定义"和
     * "导出"两处，**零调用点**。于是即便 register 成功，用户不手动输入
     * `/eng-subagent-limits` 就永远看不到弹窗 —— "点击工程模式自动跳出"
     * 这条核心需求当时是 0% 实现。
     *
     * 这里的做法：由 apply() 订阅会话列表，每当"当前会话"变化就 tick 一次；
     * tick 里按会话身份判定，命中则尝试自动弹出（内部自带防轰炸）。
     */
    var _engLimitLastSession = null;
    var _engLimitTickCount = 0;

    /**
     * 【缺陷4 修复】取"当前工程模式会话 id"。
     *
     * 降级卡片没有现成的 session 对象（它是从 catch 分支直接调用的），
     * 因此需要一个能从模块态回查当前会话的入口：
     *   ① 优先用 tick 记录的最后一次会话（会话列表订阅时写入）；
     *   ② 退回宿主右栏/mainView 的当前会话；
     *   ③ 都取不到则返回 null（_sessionIsEngineering 会安全返回 false）。
     *
     * 为什么不让降级卡片直接读 _isEngineeringContext()：
     *   那个判据要求"该会话已有子代理"，而"刚进工程模式还没建子代理"
     *   恰恰是最需要降级的时刻 —— 用它会把降级卡片一起挡掉。
     */
    function _engLimitCurrentSessionId() {
      try {
        if (_engLimitLastSession) return _engLimitLastSession;
      } catch (e) { /* ignore */ }
      // ② 从会话列表快照里找 active 会话（与 startEngLimitAutoTrigger 同口径）
      try {
        var listSvc = engService('sessions');
        var list = listSvc && listSvc.list ? listSvc.list : null;
        var snap = list && typeof list.getSnapshot === 'function'
          ? list.getSnapshot() : null;
        if (snap) {
          if (snap.activeId) return snap.activeId;
          if (snap.activeSessionId) return snap.activeSessionId;
          if (snap.byId) {
            var ids = Object.keys(snap.byId);
            for (var i = 0; i < ids.length; i++) {
              var r = snap.byId[ids[i]];
              if (r && (r.active || r.isActive)) return ids[i];
            }
          }
        }
      } catch (e) { /* ignore */ }
      return null;
    }

    // ── 【弹窗修复 · 第2轮】同一会话允许【失败后重试】，成功后才封顶 ────────
    // 现场问题：「我记得里面搞了一个弹窗的，但是没搞出来」。
    // 根因：旧实现一 tick 就写 _engLimitLastSession，无论成败 →
    //   apply() 那一刻会话往往【还没被保留】（sessions.scope 拿不到）、
    //   document.body 也可能还没就绪 → 第一次注定失败，
    //   而这一次失败就把该会话的【唯一机会】烧掉了，之后再也不弹。
    // 现在：失败计入 _engLimitTries，最多重试 3 次（仍是防轰炸）；
    //   成功一次即封顶（值为 3），后续 tick 一律放行不再弹。
    var _engLimitTries = {};
    function engLimitAutoTick(sessionId) {
      try {
        _engLimitTickCount++;
        if (!sessionId) return false;
        if (_engLimitNeverShow()) return false;
        var tried = _engLimitTries[sessionId] || 0;
        if (tried >= 3) return false;          // 成功过 或 已用完重试额度
        var same = (_engLimitLastSession === sessionId);
        if (same && tried === 0) return false; // 已弹过，不再打扰
        var ok = tryAutoOpenEngLimitPopup(sessionId);
        _engLimitTries[sessionId] = ok ? 3 : (tried + 1);
        if (!same) _engLimitLastSession = sessionId;
        return ok;
      } catch (e) {
        return false;
      }
    }

    /**
     * 【弹窗修复 · 手动入口】用户要求「弹窗必须能出来」。
     *
     * 自动弹出依赖会话列表订阅 + 保留 scope，任一时序不巧就静默失效。
     * 这里给一条【永远可用】的确定性路径：设置页里一个按钮 →
     *   ① 先试官方弹窗外壳（popupFor().open）；
     *   ② 失败则直接渲染自绘降级卡片（同一套两按钮语义）。
     * 返回 true 表示用户至少【看得见】这个提醒。
     */
    function showEngLimitReminder(session) {
      try {
        var sid = (session && session.sessionId) || _engLimitCurrentSessionId();
        // 先给一次自动通道的机会（会写 _engLimitTried/_engLimitTries）
        try { if (tryAutoOpenEngLimitPopup(sid, session)) return true; } catch (e) {}
        return showEngLimitFallbackCard(session || { sessionId: sid }, true);
      } catch (e) {
        return false;
      }
    }

    /**
     * 订阅会话列表，把触发源接上。返回 disposer。
     * 用 subscribe（若可用）+ 立即取一次快照，兼容两种服务形态。
     */
    function startEngLimitAutoTrigger() {
      var listSvc = null;
      try { listSvc = engService('sessions'); } catch (e) { listSvc = null; }
      var list = listSvc && listSvc.list ? listSvc.list : null;
      if (!list) return null;

      var pickActive = function () {
        try {
          var snap = typeof list.getSnapshot === 'function' ? list.getSnapshot() : null;
          if (!snap) return null;
          // 优先官方 active 标记；否则退回"最后一个会话"
          if (snap.activeId) return snap.activeId;
          if (snap.activeSessionId) return snap.activeSessionId;
          if (snap.byId) {
            var ids = Object.keys(snap.byId);
            for (var i = 0; i < ids.length; i++) {
              var r = snap.byId[ids[i]];
              if (r && (r.active || r.isActive)) return ids[i];
            }
            return ids.length ? ids[ids.length - 1] : null;
          }
          return null;
        } catch (e) { return null; }
      };

      var fire = function () { engLimitAutoTick(pickActive()); };

      var dispose = null;
      try {
        if (typeof list.subscribe === 'function') {
          dispose = list.subscribe(fire);
        } else if (typeof list.watch === 'function') {
          dispose = list.watch(fire);
        }
      } catch (e) { dispose = null; }
      // 无论如何先跑一次（会话已经打开的情况下也要能触发）
      fire();
      return function () { try { if (typeof dispose === 'function') dispose(); } catch (e) {} };
    }
    exports.engLimitAutoTick = engLimitAutoTick;
    exports.startEngLimitAutoTrigger = startEngLimitAutoTrigger;
    // 【弹窗修复】手动入口（设置页「工程环境检查」里的「立即查看」按钮用它）
    exports.showEngLimitReminder = showEngLimitReminder;
    exports._sessionIsEngineering = _sessionIsEngineering;
    exports.showEngLimitFallbackCard = showEngLimitFallbackCard;
    exports.installEngLimitPopup = installEngLimitPopup;
    exports.tryAutoOpenEngLimitPopup = tryAutoOpenEngLimitPopup;
    exports.ENG_LIMIT_CMD = ENG_LIMIT_CMD;
    exports.ENG_LIMIT_TITLE = ENG_LIMIT_TITLE;
    exports.ENG_LIMIT_DISMISS_KEY = ENG_LIMIT_DISMISS_KEY;
    exports._engLimitOptions = _engLimitOptions;
    exports._engLimitNeverShow = _engLimitNeverShow;
    exports._engLimitSetNever = _engLimitSetNever;

    exports.apply = apply;
    // ⚠️ 'commandUi' 必须列进 inject：没有该服务的 profile 里插件保持不激活，
    //    而不是在注册时抛错（官方插件授权规则；见 NOTES-commandUi-api.md §9）。
    exports.inject = ['sessions', 'slots', 'commandUi', 'locale'];
    exports.SubagentConsole = SubagentConsole;
    exports.EngineeringSettingsSection = EngineeringSettingsSection;
    exports.EngGroup = EngGroup;
    exports.EngRow = EngRow;
    exports.EngConnRow = EngConnRow;
    exports.EngWebotsSnapshot = EngWebotsSnapshot;
    exports.EngWebotsReport = EngWebotsReport;
    exports.EngWebotsPanel = EngWebotsPanel;
    // 【工程环境检查】栏目（设置页「连接区」上方）
    exports.EngEnvPanel = EngEnvPanel;
    exports.EngStatusChip = EngStatusChip;
    // 【需求1】模式说明 / 如何使用弹窗（供回归测试与外部复用）
    exports.EngGuideDialog = EngGuideDialog;
    exports.ENG_GUIDE = ENG_GUIDE;
    // 【需求1】预设卡片入口：弹窗宿主 + DOM 注入器（测试可单独调用）
    exports.EngPresetGuideHost = EngPresetGuideHost;
    // 【诊断】注入器状态（可在浏览器 console 里调：
    //   window.__dshEngPresetGuide() 查看锚点是否找到、按钮是否注入）
    exports.presetGuideInjectorStatus = presetGuideInjectorStatus;
    exports.injectPresetGuideButtons = injectPresetGuideButtons;
    exports.startPresetGuideInjector = startPresetGuideInjector;
    exports.EngSwitch = EngSwitch;
    // 【2026-11-07】零件进度表（子代理面板红线下方）—— 导出便于单测直接渲染
    // 【布局 v12】EngCompactPanel → EngCompactPage（右列整页）；旧名保留别名，
    //   避免外部/测试还在按老名字取；真正的渲染入口只认 EngCompactPage。
    // 【工程模式专属插件页】左栏目录页（导出便于单测直接渲染 / 外部复用）
    exports.EngPluginCatalog = EngPluginCatalog;
    exports.EngExpertCards = EngExpertCards;
    exports.EngCatalogIcon = EngCatalogIcon;
    exports.ENG_CARDS_URL = ENG_CARDS_URL;
    // 纯函数导出：仅用于无浏览器环境的排版自测（专家卡展示层，不依赖 React 运行时）。
    exports._engRenderCardDoc = engRenderCardDoc;
    exports._engCardTex = engCardTex;
    exports._engCardInline = engCardInline;
    exports._engCardSplitRow = engCardSplitRow;
    exports.EngCatalogDetail = EngCatalogDetail;
    exports.EngCatalogEditableDetail = EngCatalogEditableDetail;
    exports.EngCatalogEditableTag = EngCatalogEditableTag;
    exports.ENG_CATALOG_EDIT = ENG_CATALOG_EDIT;
    exports.engCatalogEntryGlyphName = engCatalogEntryGlyphName;
    exports.EngCatalogPanelIcon = EngCatalogPanelIcon;
    exports.ENG_CATALOG_URL = ENG_CATALOG_URL;
    exports.fetchEngineeringCatalog = fetchEngineeringCatalog;
    exports.prefetchEngineeringCatalog = prefetchEngineeringCatalog;
    exports.EngSessionViewPage = EngSessionViewPage;
    // 【分析运行日志】开发者使用页正文（导出便于单测直接渲染 / 外部复用）
    exports.EngRunLog = EngRunLog;
    // 【外部监控插件诊断日志】与运行日志面板并列的第二块（同样导出供单测）
    exports.EngMonitorLog = EngMonitorLog;
    exports.EngPartsBoard = EngPartsBoard;
    exports.SubagentDock = SubagentConsole;
    exports.formatMessage = formatMessage;
    exports.renderEvent = renderEvent;
    exports.AskCard = AskCard;
    exports.parseQuestions = parseQuestions;
    return module.exports;
  }
});
