/**
 * catalog.js — 工程模式「插件目录」的唯一权威数据源
 * ==========================================================================
 * 为什么单独成文件：
 *   ① 这份数据是**产品事实**（每个插件干什么、在哪一步起作用），不是界面
 *      排版。宿主路由 /dsh-engineering-ui/engineering-plugins 与浏览器面板
 *      必须读同一份，避免"面板说一套、代码做一套"；
 *   ② 目录里要标注**真实安装状态**（装没装、版本、入口文件在不在），
 *      那是宿主侧文件系统的事，浏览器不能自己猜；
 *   ③ 可脱离宿主单测（见 test/engineering-catalog.test.mjs）。
 *
 * 数据口径（改之前先看）：
 *   · kind: 'plugin'   —— 有独立包（package.json）的运行时插件
 *           'skill'    —— 工程技能（<DSH_HOME>/skills/<name>/SKILL.md）
 *           'engine'   —— 以模块形式挂进插件/预设的引擎（没有独立客户端半）
 *   · stage: 归属在七阶段流程的哪一环（phase 见 STAGES）；'all' = 贯穿全程
 *   · where: 用户能看见的落点（设置页 / 左栏 / 会话页签 / 右列 / 终端）
 *   · gate:  它守的那道门（没有就留空串）
 *
 * ⚠️ 这里只写"确有其事"的东西：
 *   · 路径必须是真实存在的文件（detect() 会去磁盘核对，对不上就报 missing）；
 *   · 版本必须从 package.json 读，不在这里硬编码。
 */

/** 七阶段（与 engineering/README.md 的阶段表同序，勿改顺序）。 */
export const STAGES = [
  { id: 'site', label: '现场与边界', hint: '设备装在哪、跟什么对接' },
  { id: 'workpiece', label: '工件与工艺', hint: '实际处理什么对象' },
  { id: 'requirement', label: '需求与验收', hint: '哪些指标必须达到' },
  { id: 'route', label: '功能与路线', hint: '需要哪些功能、有哪些方案' },
  { id: 'skeleton', label: '骨架与接口', hint: '载荷、运动、基准与接口' },
  { id: 'part', label: '零件与连接', hint: '零件怎么实现功能' },
  { id: 'integration', label: '整机集成', hint: '装配、制造、维护怎么配合' },
];

/**
 * 工程模式自带的插件 / 技能 / 引擎目录。
 *
 * 字段说明：
 *   id        稳定标识（面板用它做 key，勿改）
 *   kind      'plugin' | 'skill' | 'engine'
 *   name      显示名（中文优先，用户就是这么叫的）
 *   pkg       插件包名（kind='plugin' 时用于读版本）
 *   skill     技能目录名（kind='skill'）
 *   repo      仓库内相对路径（相对【仓库根】engineering/，不是插件包根：
 *             兄弟插件在 plugins/、脚本在 tools/、技能在 skills/）
 *   install   安装态探测：{ under: 'profile' | 'dshHome', rel: '<相对路径>' }
 *   summary   一句话说清它是什么
 *   role      它到底在流程里干什么（可以多句，面板按段落渲染）
 *   where     在界面的哪里能看到它
 *   stage     归属阶段 id（见 STAGES）或 'all'
 *   gate      它守的门（可空）
 *   entry     入口命令 / 关键文件（面板显示为代码片段，可空）
 *   docs      仓库内可读的说明文档（相对仓库根；null = 没有）
 */
export const CATALOG = [
  {
    id: 'seven-stage',
    kind: 'plugin',
    name: '七阶段分析引擎',
    pkg: 'dsh-engineering-seven-stage',
    repo: 'plugins/dsh-engineering-seven-stage',
    install: { under: 'profile', rel: 'node_modules/dsh-engineering-seven-stage' },
    summary: '模式 2（多零件 / 机构）的分析主引擎：把需求拆成七阶段，逐阶段收证据。',
    role: [
      '主对话在「模式 2」下把任务交给它：现场 → 工件 → 需求 → 路线 → 骨架 → 零件 → 整机。',
      '每个阶段都要交出「专家卡」要求的输入，缺证据就停在原地，不允许跳到建模。',
      '它只产出分析结论与建模输入，不直接驱动 SolidWorks —— 建模仍由各建模小屋执行。',
    ],
    where: '会话页签「工程模式」→ 工程流程；运行日志面板（阶段/证据）；子代理工作区。',
    stage: 'all',
    gate: '七阶段证据门（缺输入不放行到下一阶段）',
    entry: 'preset 行：- id: engineering-seven-stage',
    docs: 'plugins/dsh-engineering-seven-stage/EXPERT-CARDS.md',
  },
  {
    id: 'expert-cards',
    kind: 'engine',
    name: '专家卡库',
    pkg: 'dsh-engineering-seven-stage',
    repo: 'tools/expert-cards.json',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/expert-cards.json' },
    summary: '每张卡定义「这一步必须回答的问题、要交付的字段、谁来复核」。',
    role: [
      '七阶段的每一步都挂在一张专家卡上：输入字段（带单位）、输出字段、检查项、复核状态。',
      '卡片是**数据**不是提示词：问题、单位、依赖关系都由 JSON 给定，模型不能自己改写题面。',
      '下游卡可以声明依赖（cardId + field），上游一改就级联失效，避免「旧尺寸继续往下用」。',
    ],
    where: '七阶段流程页的阶段详情；运行日志的「证据」列。',
    stage: 'all',
    gate: '卡片复核（review.status 必须 approved 才算通过）',
    entry: 'tools/expert-cards.json · tools/import-handbook.mjs',
    docs: 'plugins/dsh-engineering-seven-stage/EXPERT-CARDS.md',
  },
  {
    id: 'memory-guarded',
    kind: 'plugin',
    name: '受约束记忆压缩',
    pkg: 'dsh-engineering-memory-guarded',
    repo: 'plugins/dsh-engineering-memory-guarded',
    install: { under: 'profile', rel: 'node_modules/dsh-engineering-memory-guarded' },
    summary: '压缩上下文时不许丢机械数值：尺寸依赖图 + 审核提交 + 断点恢复。',
    role: [
      '长任务一定会触发上下文压缩。默认压缩器会把「Φ40×120，45 钢，调质」压成一句话，尺寸就没了。',
      '这个压缩器维护一张尺寸依赖图：派生尺寸登记 parents，上游一改就级联撤下。',
      '每次压缩提交前重新读回已落盘的会话核对真实替换事件，过不了审核就不提交。',
      '断点可恢复：agent.previous.json + pending 重做，压缩失败不会让任务从头再来。',
    ],
    where: '设置页「设计过程优化」；运行日志的压缩历史（compaction_history_v2.jsonl）。',
    stage: 'all',
    gate: '记忆契约（memory_gate.py compaction-prep 的保真红线）',
    entry: 'preset 行：- id: compaction-engineering',
    docs: 'plugins/dsh-engineering-memory-guarded/STEP-MEMORY.md',
  },
  {
    id: 'compaction-l0l3',
    kind: 'plugin',
    name: '分层压缩 L0–L3',
    pkg: 'dsh-engineering-compaction',
    repo: 'plugins/dsh-engineering-compaction',
    install: { under: 'profile', rel: 'node_modules/dsh-engineering-compaction' },
    summary: '上一代压缩后端：按 L0–L3 分层，机械数值零丢失。',
    role: [
      '把会话切成 L0（原始）/L1（摘要）/L2（要点）/L3（结论）四层，越往下越省 token。',
      '与「受约束记忆压缩」是**同一个位置的两代实现**：preset 里只能有一个 ctx.compaction。',
      '现在由 memory-guarded 接替；它作为回退路径保留，换后端不会让压缩历史面板变空。',
    ],
    where: '设置页「设计过程优化」（间接）；压缩历史面板（两代账本合并展示）。',
    stage: 'all',
    gate: '—',
    entry: 'preset 行：- id: compaction-engineering（当前指向 memory-guarded）',
    docs: 'plugins/dsh-engineering-compaction/README.md',
  },
  {
    id: 'engineering-ui',
    kind: 'plugin',
    name: '工程工作台 UI',
    pkg: 'dsh-engineering-ui',
    repo: 'plugins/dsh-engineering-ui',
    install: { under: 'profile', rel: 'node_modules/dsh-engineering-ui' },
    summary: '把上面这些全部接成看得见的界面：三栏工作区、运行日志、零件进度、设置页。',
    role: [
      '子代理三栏工作区（主对话 / 频道列表 / 实时工作区），右侧接管官方子代理页。',
      '会话页签「工程模式」：工程流程、日常使用、开发者使用（运行日志 + 诊断日志）。',
      '零件进度看板、压缩历史、连接区、工程环境检查、模型自动接管 —— 都在设置页与面板里。',
      '同时是宿主半：所有 /dsh-engineering-ui/* 端点（门禁、连接、防线签名、日志）都由它注册。',
    ],
    where: '左栏面板入口；会话页签「工程模式」；设置 → 工程模式；右列子代理工作区。',
    stage: 'all',
    gate: '—（它是通道，不是门）',
    entry: 'lib/index.js（宿主） · lib/client.js（浏览器）',
    docs: 'plugins/dsh-engineering-ui/README.md',
  },
  {
    id: 'sw-bridge',
    kind: 'engine',
    name: 'SolidWorks 桥接',
    pkg: null,
    repo: 'tools/sw_bridge.py',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/sw_bridge.py' },
    summary: 'Python win32com 驱动 SolidWorks 2018~2025，单位统一 mm。',
    role: [
      '建模脚本只能通过它落到 SW：run / save / show / status / doctor。',
      '连接只用 Dispatch（SW 不注册 ROT），失败按「常见SW启动失败问题.md」逐条排查。',
      'SW 是进程级单实例：并发驱动会串写，所以谁在用由外部监控器发许可、FIFO 排队。',
    ],
    where: '终端（python sw_bridge.py …）；设置页「连接区」的 SOLIDWORKS 连接状态。',
    stage: 'part',
    gate: 'sw_guard（房间锁 / 单实例复用 / 命令许可）',
    entry: 'python "<根>\\tools\\sw_bridge.py" run <脚本>',
    // tools/README.md 与 RUNNING_WORKFLOW.md 在【仓库根】，不在 engineering/ 下。
    docs: '../tools/README.md',
  },
  {
    id: 'sw-api',
    kind: 'engine',
    name: '建模 API 层（swapi）',
    pkg: null,
    repo: 'tools/swapi.py',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/swapi.py' },
    summary: '建模脚本真正调用的一层：草图、拉伸、切除、圆角、阵列、装配配合。',
    role: [
      '把 SW COM 的细碎调用封成「一步一件事」，脚本出错能定位到具体特征。',
      '统一的单位与容差在这里，脚本里不再出现英寸/毫米换算。',
    ],
    where: '终端；建模脚本内部。',
    stage: 'part',
    gate: '—',
    entry: '见 tools/solidworks-modeling.md',
    docs: 'tools/solidworks-modeling.md',
  },
  {
    id: 'part-registry',
    kind: 'engine',
    name: '零件台账',
    pkg: null,
    repo: 'tools/part_registry.py',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/part_registry.py' },
    summary: '「这个零件是不是已经建过了」的唯一判据，带任务归属与 SHA-256 指纹。',
    role: [
      '建模前查重：台账有记录 + 文件真在磁盘 + 尺寸/材料一致 → 判 reuse，禁止再建同名件。',
      '建模后自动登记：每个 .sldprt 取 sha256，材料与包围盒从旁挂文件读。',
      '缺可比字段一律判 unknown，绝不折叠成「已建好」；审计时重算指纹，不一致即 tampered。',
    ],
    where: '零件进度看板（左栏红线下方 / 开发者使用页）。',
    stage: 'part',
    gate: '查重闸（同名同规格不得重建）',
    entry: 'python "<根>\\tools\\part_registry.py" …',
    docs: 'README.md',
  },
  {
    id: 'defense-gate',
    kind: 'engine',
    name: '三大防线',
    pkg: null,
    repo: 'tools/defense_gate.py',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/defense_gate.py' },
    summary: '材料 / 物理 / 领域三道代码级硬门禁，凭据必须宿主签名（HMAC 仅内存）。',
    role: [
      '① 材料：.sldprt 必须带 <零件>.material.json，禁缺失、禁密度 1000（水）、禁跨标准替代。',
      '② 物理：每个房间必须出 reports/<房间>.physics.json，FAIL 或寿命不足直接拒 room-end。',
      '③ 领域：每个房间必须出 reports/<房间>.domain.json，有 CRITICAL 拒绝 room-end。',
      '改报告文件必验签失败并进 .defense/quarantine —— 这就是「不许自己写合格证」。',
    ],
    where: '设置页「工程环境检查」；房间结束时的阻断信息；reports/ 下的凭据文件。',
    stage: 'part',
    gate: '材料 / 物理 / 领域（fail-closed：宿主不可用即不通过）',
    entry: 'python "<根>\\tools\\defense_gate.py" check-room <房间>',
    docs: null,
  },
  {
    id: 'physics',
    kind: 'engine',
    name: '物理仿真（FEA / 疲劳）',
    pkg: null,
    repo: 'tools/physics',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/physics' },
    summary: '纯 Python + numpy 的有限元（2D CST / 3D CTE）与 Basquin+Miner 疲劳校核。',
    role: [
      '从载荷工况 JSON 出发：网格 → 求解 → 应力/位移 → 安全系数 → 迭代。',
      '材料取 GB 库（E-ν-σy-σb-ρ），疲劳按 Marin 修正 + Miner 累积损伤，默认 30 年寿命。',
      '可选接 Gmsh / CalculiX / Code_Aster / SW Simulation，没有也能跑纯 Python 那条路。',
    ],
    where: 'reports/<房间>.physics.json；运行日志的物理校核记录。',
    stage: 'part',
    gate: '物理防线（安全系数 / 位移 / 寿命）',
    entry: 'physics-in-loop 技能 · load_cases/*.json',
    docs: 'tools/physics/',
  },
  {
    id: 'cadx',
    kind: 'engine',
    name: 'CAD 出图与几何校验（CADX）',
    pkg: null,
    repo: 'tools/ac_validate.py',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/ac_validate.py' },
    summary: 'AutoCAD 侧出图（DWG/DXF/PDF）+ CADX 七项几何检查。',
    role: [
      '三视图 + 等轴测 → .SLDDRW / .DWG / .DXF / .PDF，按 GB/T 排版规范。',
      'CADX 七项：图层、图幅、线型、重叠、尺寸链、标注完整性、视图一致性。',
      '几何对不上就不算交付 —— 这是「出图」与「真出图」的分界线。',
    ],
    where: '交付目录 output/；运行日志的图纸校验记录。',
    stage: 'integration',
    gate: 'CADX 七项几何检查',
    entry: 'python "<根>\\tools\\ac_validate.py" …',
    docs: 'tools/ac_rules.json',
  },
  {
    id: 'sw-monitor',
    kind: 'engine',
    name: 'SW 外部监控器',
    pkg: null,
    repo: 'tools/sw_monitor',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/sw_monitor' },
    summary: '进程外的独立服务：谁拿到 SolidWorks、排第几、建到哪一步，都由它裁决。',
    role: [
      'SW 是单实例，多小屋同时建模会串写。监控器发许可、FIFO 排队，等待的房间是 waiting_sw。',
      '逐零件看板：part-saved 对同一路径做 FILE_ALREADY_ASSIGNED 互斥认领。',
      '诊断日志（monitor_diagnostics）记录接管被拒、COM 失败、验收阻断，面板直接读它。',
    ],
    where: '设置页「连接区」下方状态；开发者使用页的「诊断日志」；零件进度看板。',
    stage: 'part',
    gate: 'SW 使用权（房间锁 + 命令许可）',
    entry: 'python "<根>\\tools\\sw_monitor\\monitor.py"',
    docs: 'tools/sw_monitor/README.md',
  },
  {
    id: 'workflow-gate',
    kind: 'engine',
    name: '工作流门禁',
    pkg: null,
    repo: 'tools/workflow_gate.py',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/workflow_gate.py' },
    summary: '流程总闸：init / select / recover / restart / reset 都在这里，只有根会话能调。',
    role: [
      '启动第一件事是两道固定题（并行策略 D/E、搭建方式 A/B/C），题面由 choice_contract 给定。',
      'select 当场写进 workflow_state.json 并与 mode_state.json 对齐，不会两个命令读到相反结论。',
      '编排命令只许根会话调用；子代理调用一律拒绝（ROOT_SESSION_REQUIRED）。',
    ],
    where: '会话页签「工程模式」→ 工程流程（当前阶段高亮）。',
    stage: 'site',
    gate: '流程闸（没有 select 就不能建模）',
    entry: 'python "<根>\\tools\\workflow_gate.py" select C,E',
    docs: '../RUNNING_WORKFLOW.md',
  },
  {
    id: 'mode-gate',
    kind: 'engine',
    name: '房间门禁（多屋协作）',
    pkg: null,
    repo: 'tools/mode_gate.py',
    install: { under: 'dshHome', rel: '.agent-presets/engineering/tools/mode_gate.py' },
    summary: '多零件任务拆成「房间」，每间小屋独立建模、独立验收、独立下线。',
    role: [
      'room-start / room-end / room-fail 记录房间生命周期；外购件房间走 purchased 类型豁免建模。',
      'C 模式（步步确认）是代码强制的：每个零件单独提问、单独答复、单独发授权令牌。',
      '看板九态：只有 done/failed/dead 允许重启；waiting_sw（排队等 SW）严禁判死。',
    ],
    where: '左栏子代理列表；零件进度看板；运行日志的房间记录。',
    stage: 'part',
    gate: '房间验收（缺报告不许 room-end）',
    entry: 'python "<根>\\tools\\mode_gate.py" room-start <房间>',
    docs: 'skills/assembly-orchestration/SKILL.md',
  },
  {
    id: 'skill-sw-design',
    kind: 'skill',
    name: 'sw-design（SolidWorks 设计）',
    skill: 'sw-design',
    repo: 'skills/sw-design',
    install: { under: 'dshHome', rel: 'skills/sw-design' },
    summary: '三维建模、装配、出图、GB/T 规范、CADX 校验的总技能。',
    role: ['进入建模阶段先加载它：它给出这一步的建模顺序、检查项与出图要求。'],
    where: '技能目录 <DSH_HOME>/skills/sw-design/SKILL.md',
    stage: 'part',
    gate: '—',
    entry: 'skill: sw-design',
    docs: 'skills/sw-design/SKILL.md',
  },
  {
    id: 'skill-cad-workflow',
    kind: 'skill',
    name: 'cad-workflow（CAD 工作流）',
    skill: 'cad-workflow',
    repo: 'skills/cad-workflow',
    install: { under: 'dshHome', rel: 'skills/cad-workflow' },
    summary: 'AutoCAD 二维图纸设计与 DXF 几何验证。',
    role: ['需要出 AutoCAD 图纸或做 DXF 几何验证时加载。'],
    where: '技能目录 <DSH_HOME>/skills/cad-workflow/SKILL.md',
    stage: 'integration',
    gate: '—',
    entry: 'skill: cad-workflow',
    docs: 'skills/cad-workflow/SKILL.md',
  },
  {
    id: 'skill-solidworks-bridge',
    kind: 'skill',
    name: 'solidworks-bridge（桥接用法）',
    skill: 'solidworks-bridge',
    repo: 'skills/solidworks-bridge',
    install: { under: 'dshHome', rel: 'skills/solidworks-bridge' },
    summary: 'sw_bridge.py 的命令、返回码与排障。',
    role: ['连接失败、脚本报错、SW 起不来时先看它。'],
    where: '技能目录 <DSH_HOME>/skills/solidworks-bridge/SKILL.md',
    stage: 'part',
    gate: '—',
    entry: 'skill: solidworks-bridge',
    docs: 'skills/solidworks-bridge/SKILL.md',
  },
  {
    id: 'skill-sw-to-cad',
    kind: 'skill',
    name: 'sw-to-cad（零件转工程图）',
    skill: 'sw-to-cad',
    repo: 'skills/sw-to-cad',
    install: { under: 'dshHome', rel: 'skills/sw-to-cad' },
    summary: '从 .sldprt 一键生成标准三视图并导出 DWG/PDF。',
    role: ['单件出图的标准路径，出图前会走 CADX 校验。'],
    where: '技能目录 <DSH_HOME>/skills/sw-to-cad/SKILL.md',
    stage: 'integration',
    gate: 'CADX',
    entry: 'skill: sw-to-cad',
    docs: 'skills/sw-to-cad/SKILL.md',
  },
  {
    id: 'skill-physics-in-loop',
    kind: 'skill',
    name: 'physics-in-loop（物理闭环）',
    skill: 'physics-in-loop',
    repo: 'skills/physics-in-loop',
    install: { under: 'dshHome', rel: 'skills/physics-in-loop' },
    summary: '从载荷工况到 FEA 验证、迭代优化，直到满足安全系数。',
    role: ['要做强度/寿命校核、拓扑优化时加载。'],
    where: '技能目录 <DSH_HOME>/skills/physics-in-loop/SKILL.md',
    stage: 'part',
    gate: '物理防线',
    entry: 'skill: physics-in-loop',
    docs: 'skills/physics-in-loop/SKILL.md',
  },
  {
    id: 'skill-assembly-orchestration',
    kind: 'skill',
    name: 'assembly-orchestration（多屋协作）',
    skill: 'assembly-orchestration',
    repo: 'skills/assembly-orchestration',
    install: { under: 'dshHome', rel: 'skills/assembly-orchestration' },
    summary: '主对话编排多个子代理（小屋）串行/并行，结果压缩传递。',
    role: ['多零件 / 机构 / 传动系统的总装编排。'],
    where: '技能目录 <DSH_HOME>/skills/assembly-orchestration/SKILL.md',
    stage: 'integration',
    gate: '—',
    entry: 'skill: assembly-orchestration',
    docs: 'skills/assembly-orchestration/SKILL.md',
  },
  {
    id: 'skill-mode-selection',
    kind: 'skill',
    name: 'mode-selection（模式选择）',
    skill: 'mode-selection',
    repo: 'skills/mode-selection',
    install: { under: 'dshHome', rel: 'skills/mode-selection' },
    summary: '任务开工前的第一道关：判定模式 1 / 2 / 3 并声明。',
    role: ['每个设计任务都必须先过它，漏做算失败。'],
    where: '技能目录 <DSH_HOME>/skills/mode-selection/SKILL.md',
    stage: 'site',
    gate: '模式声明（[MODE SELECTED]）',
    entry: 'skill: mode-selection',
    docs: 'skills/mode-selection/SKILL.md',
  },
  {
    id: 'skill-webots-simulation',
    kind: 'skill',
    name: 'webots-simulation（仿真）',
    skill: 'webots-simulation',
    repo: 'skills/webots-simulation',
    install: { under: 'dshHome', rel: 'skills/webots-simulation' },
    summary: 'Webots 场景、机器人驱动、传感器实验与碰撞证据。',
    role: ['需要运动学/碰撞验证，或要把 SW 装配体放进 Webots 时加载。'],
    where: '技能目录 <DSH_HOME>/skills/webots-simulation/SKILL.md',
    stage: 'integration',
    gate: '物理门（physical_gate）',
    entry: 'skill: webots-simulation',
    docs: 'skills/webots-simulation/SKILL.md',
  },
];

/**
 * 从插件包根向上找【仓库根】（engineering/）。
 *
 * 为什么需要它：本包在 <repo>/engineering/plugins/dsh-engineering-ui，
 *   而目录条目里的兄弟插件（plugins/*）、脚本（tools/*）、技能（skills/*）
 *   都在仓库根下，不在本包根下。用包根拼路径会把每一条都拼成不存在，
 *   面板就会满屏"未找到"——比不显示更误导。
 *
 * 判据：某个祖先目录同时含 plugins/ 与 tools/。找不到就返回包根本身
 *   （安装副本布局里没有兄弟目录，此时 source 态一律为 missing，符合事实）。
 *
 * @param {string|null} packageRoot
 * @param {object} fs
 * @param {string} path
 * @returns {string|null}
 */
export function findRepoRoot(packageRoot, fs, path) {
  if (!packageRoot) return null;
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } };
  let dir = packageRoot;
  for (let i = 0; i < 6; i++) {
    if (isDir(path.join(dir, 'plugins')) && isDir(path.join(dir, 'tools'))) return dir;
    const up = path.dirname(dir);
    if (!up || up === dir) break;
    dir = up;
  }
  return packageRoot;
}

/**
 * 读取 package.json 的版本号（失败返回 null，绝不抛）。
 * @param {string} dir 包目录
 * @param {object} fs node:fs
 * @param {string} path node:path
 */
function versionOf(dir, fs, path) {
  try {
    const raw = fs.readFileSync(path.join(dir, 'package.json'), 'utf8');
    const j = JSON.parse(raw);
    return typeof j.version === 'string' ? j.version : null;
  } catch (e) {
    return null;
  }
}

/**
 * 把目录条目解析成"磁盘上到底有没有"的事实。
 *
 * 三种状态：
 *   installed  —— 安装副本存在（用户机器上真正在跑的那份）
 *   source     —— 仓库里有，但没装到 DSH_HOME（开发期常见）
 *   missing    —— 两边都没有（数据写错了，或用户删了）
 *
 * @param {object} deps
 * @param {object} deps.fs
 * @param {string} deps.path
 * @param {string|null} deps.packageRoot 本插件包根（lib/ 的上一级）
 * @param {string|null} deps.dshHome
 * @param {string|null} deps.profileDir 当前 profile 目录（<DSH_HOME>/profiles/<name>）
 * @returns {Array<object>} 目录条目 + { installed, version, path, sourcePath, docsPath, status }
 */
export function resolveCatalog({ fs, path, packageRoot, dshHome, profileDir, repoRoot }) {
  const exists = (p) => {
    try { return !!p && fs.existsSync(p); } catch (e) { return false; }
  };
  const join = (...parts) => {
    try { return path.join(...parts); } catch (e) { return null; }
  };
  // repo 路径相对【仓库根】；调用方没给就用包根向上推导（见 findRepoRoot）。
  const base = repoRoot || findRepoRoot(packageRoot, fs, path) || packageRoot;
  return CATALOG.map((entry) => {
    const sourcePath = base ? join(base, entry.repo) : null;
    let installPath = null;
    if (entry.install && entry.install.under === 'profile' && profileDir) {
      installPath = join(profileDir, entry.install.rel);
    } else if (entry.install && entry.install.under === 'dshHome' && dshHome) {
      installPath = join(dshHome, entry.install.rel);
    }
    const installed = exists(installPath);
    const inSource = exists(sourcePath);
    const live = installed ? installPath : (inSource ? sourcePath : null);
    let version = null;
    if (entry.kind === 'plugin' && live) version = versionOf(live, fs, path);
    const docsPath = entry.docs && base ? join(base, entry.docs) : null;
    return {
      ...entry,
      installed,
      inSource,
      status: installed ? 'installed' : (inSource ? 'source' : 'missing'),
      version,
      path: live,
      sourcePath,
      installPath,
      docsPath: exists(docsPath) ? docsPath : null,
    };
  });
}

/**
 * 汇总统计（面板顶部的三块数字）。
 * @param {Array<object>} rows resolveCatalog() 的结果
 */
export function summarize(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const by = (k) => list.filter((r) => r.kind === k).length;
  return {
    total: list.length,
    plugins: by('plugin'),
    engines: by('engine'),
    skills: by('skill'),
    installed: list.filter((r) => r.status === 'installed').length,
    source: list.filter((r) => r.status === 'source').length,
    missing: list.filter((r) => r.status === 'missing').length,
  };
}
