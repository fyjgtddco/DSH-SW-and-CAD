// 专业领域只贡献检索方向、边界问题和待核项，不把设备名称映射为卡号。
// Additional public engineering nouns for sources outside the card index.
// These never grant a card, imply a design condition or supply a parameter.
// Keep a search slot for an explicit condition even when three longer
// equipment names would otherwise push it out of the query.
// 资料情况三选一：流程开始前先问，答案写入基线 scopeMaterials。
// 选项原文固定，不能改写或增删；用于决定主对话是否获准联网搜索。
export const MATERIAL_OPTIONS=['我有，但是部分需要你联网搜索','我没有，都需要你联网搜索','我有，无需你联网搜索'];
export const MATERIAL_PARTIAL=MATERIAL_OPTIONS[0], MATERIAL_NONE=MATERIAL_OPTIONS[1], MATERIAL_OWNED=MATERIAL_OPTIONS[2];
export function materialStatus(inputs){
  const v=inputs?.scopeMaterials;
  if(!v?.source?.messageId||typeof v.value!=='string')return null;
  if(v.value===MATERIAL_PARTIAL)return 'partial';
  if(v.value===MATERIAL_NONE)return 'none';
  if(v.value===MATERIAL_OWNED)return 'owned';
  return null;
}
export const onlineSearchAllowed=inputs=>['partial','none'].includes(materialStatus(inputs));

export const publicContext=new Set((
  '超高压 高压 低压 超低温 低温 高温 真空 防爆 辐照 腐蚀 洁净 深海 水下 海底 极地 高空 月面 月球 深空 火山 '+
  '雨雪 降雨 降雪 防雨 防雪 防水 防尘 高湿 结冰 防冰 载人 续航 航程 '+
  '多足 双足 四足 六足 八足 足式 履带式 轮式 多级 行星 分度 失电 自锁 远程维护 远程操作 无人值守'
).split(' '));
export const publicEquipment=new Set([...publicContext,...(
  'CNC PLC CAD CAM MEMS HVAC LNG FPSO AGV 机床 工件台 主轴 机械臂 真空室 低温储罐 压力容器 换热器 锅炉 '+
  '核聚变 超导磁体 反应堆 核电站 超临界 二氧化碳 真空泵 离心泵 离心压缩机 压气机 发电机组 水轮机 '+
  '水轮发电机组 汽轮机 燃气轮机 电动机 柴油机 航空发动机 配气机构 电力推进 推进器 反推装置 '+
  '驱动轴 凸轮 齿轮箱 液压站 伺服电机 轴承座 转鼓 斗轮 刀盘 管片 破碎机 振动筛 叉车 卷扬机 '+
  '集装箱 装卸桥 输送机 压力机 注塑机 锁模 注射机构 自动换刀 送料机构 管道连接 起升机构 '+
  '工装夹具 车床 铣床 磨床 激光器 光刻机 晶圆 光学平台 复合材料 铺丝 铺层 焊接 切割机 '+
  '卫星 天线 太阳翼 太阳能电池 航天器 舱外 空间站 磁悬浮 磁轴承 密封件 冷却塔 热泵 '+
  '飞行器 无人机 多旋翼无人机 直升机 旋翼 螺旋桨 起落架 电池 锂电池 动力电池 蓄电池 储能系统 '+
  '离心机 压缩机 起重机 减速器 变速器 变速箱 传动轴 驱动器 联轴器 传动装置 混合动力 动力源 推进装置 '+
  '机器人 机械手 多足机器人 移动机器人 服务机器人 假肢 外骨骼 关节模组 夹具 末端执行器 电主轴 分拣机 '+
  '模具 换模 冲压 冲床 工装 焊装 托盘 生产线 分拣 包装机 输送设备 破碎 分选 废料回收 水产养殖 '+
  '钻机 钻探 采样装置 采样器 管路 管道 阀门 软管 法兰 密封圈 转向架 轨道车辆 车轴 轮轨 车体 '+
  '海洋平台 浮式平台 油气平台 核设施 风电 叶片 盾构机 展开机构 维护设备 巡检机器人'
).split(' ')]);
const nonSpecific=/^(?:机械系统|操作系统|机械装置|工业设备|外部|内部|关键|综合|可调|控制|转动|安装|支撑|临界|露天|采集|加工|调节|结构|组件|矿用|制造|条件|材料|设计|连接|载荷|运动|功能|工艺|处理|位置|某种|任务|移动式|自动化|自主|智能|无人|多模式|维护|状态|远程|核心|其他|一般)$/;
// Mask the first character of a neighbouring noun only for a suspected
// truncated match. Independent occurrences in the same request still count.
export function wholeTerm(text,term){
  if(term.endsWith('机'))return text.replace(/机(?=器人|械手|械臂|床|构)/g,' ').includes(term);
  if(term.endsWith('管'))return text.replace(/管(?=路|道|线|件)/g,' ').includes(term);
  return true;
}
export function modelSearchTerms(text,terms,fields){
  text=text.replace(/下雨|(?<!降)雨天/g,'降雨').replace(/下雪|(?<![降雨])雪天/g,'降雪');
  if(text.includes('降雨')&&text.includes('降雪'))text=text.replace(/降雨|降雪/g,'雨雪');
  const codes=new Set(text.toUpperCase().match(/[A-Z0-9]+/g));
  const names=[...publicEquipment].filter(t=>/^[A-Z]+$/.test(t)?codes.has(t):text.includes(t)&&wholeTerm(text,t));
  const candidates=[...new Set([...names,...terms,...fields.map(f=>f.subject)])].filter(t=>
    /^(?:[\p{Script=Han}]{2,12}|[A-Z]{2,10})$/u.test(t)&&!nonSpecific.test(t));
  const weight=t=>(/^[A-Z]+$/.test(t)?7:0)+(publicEquipment.has(t)?3:0)+
    (/(?:机|器|轮|装置|机构|轴|台|阀|泵|臂|箱|架|罐|座|模|盘|缸)$/.test(t)?3:0)+Math.min(6,t.length);
  const ranked=candidates.filter(t=>!candidates.some(w=>w!==t&&w.includes(t))&&
    (publicEquipment.has(t)||!names.some(w=>w.length>=3&&w.startsWith(t.slice(0,2))&&!text.replaceAll(w,'').includes(t))))
    .sort((a,b)=>weight(b)-weight(a));
  const [object,...others]=ranked.filter(t=>!publicContext.has(t));
  const [condition,...extra]=[...publicContext].filter(t=>ranked.includes(t));
  if(!object)return [];
  if(!condition)return ranked.slice(0,3);
  return [object,condition,...others,...extra].slice(0,3);
}

export const spaceEnvironment=/深空|航天|在轨|月面|月球|星载|空间站|卫星平台|舱外活动/;
export const serviceTool=/(?:维护|维修|检修|保养|巡检|清洗|抢修|修复)(?=(?:机械|作业|辅助|自动|专用|用的?)?(?:装置|设备|机具|工装|机器人|机械臂|机械手|系统|平台|工具|机构))/;
// 刀盘也用于机床，齿轮对、车轮对中不表示铁路轮对。
const excavation=/掘进|采煤|截割|开挖|\bTBM\b|(?:盾构|隧道|矿山)(?=[^。，；\n]{0,20}刀盘)/i;
export const wheelRail=/(?<![齿蜗链带滑棘凸飞叶滚涡桨])轮对(?!话|中|准|齐|称|比|接)|轮轨|转向架|轮式走行/;
const propulsion=/推进器|船桨|螺旋桨|舵桨|艉轴|(?:船舶|船用|舰船|船载)(?=.{0,16}推进)/;
const fields=[
  [serviceTool,'维修性 可达性 拆装 作业空间','维护工具、接近路线、作业载荷与原设备接口','维护作业需要设计哪些部分，是否涉及被维护设备本身？','仅作业工具与接口 完整维护设备含工具 还要改造被维护设备'],
  [/涡扇|涡喷|航空发动机|燃气轮机|汽轮机|透平/,'转子 轴系 振动 热变形','转动部件、热环境与整机接口','要覆盖动力装置的哪部分？','整机机械接口 转子与支承 外部安装'],
  [/涡轮泵|离心泵|泵组|轴流泵/,'旋转支承 轴封 轴系 振动','泵送介质边界、转动部件及密封','这次要覆盖哪部分？','泵组机械接口 轴系与支承 仅外围配套'],
  [/直升机|旋翼|航空传动/,'传动比 齿轮传动 轴系 载荷谱','航空传动载荷与失效边界','哪些传动接口属于本次范围？','主传动总成 单一传动级 仅安装接口'],
  [spaceEnvironment,'空间机构 关节 可靠性 热变形','空间环境、任务边界和失效处置','主要任务场景是哪种？','在轨作业 星体表面作业 地面模拟验证'],
  [/深海|潜水器|水下|潜航|潜艇/,'水下 外压 密封 腐蚀 可靠性','水下环境、承压边界与失效状态','哪些部分接触水下环境？','整机及承压舱 外部作业机构 仅舱内设备'],
  [/状态监测|状态维护|视情维护|预测性维护/,'状态监测 故障诊断','监测量、测点接口和维护触发条件','本次负责监测还是执行维护？','只做监测和判定 只执行维护 监测与维护执行均需设计'],
  [excavation,'冲击载荷 动载荷 传动链 磨损 物料流','地质工况、切削冲击与出料边界','这次覆盖哪些作业机构？','整机含出料 截割与推进 仅输送配套'],
  [/起重|吊装|起吊|吊运/,'起重机 起升 载荷谱 制动','吊运工况、承载路径及失能状态','设计范围是否包含起重机械本体？','起重机整机 单个起升机构 仅承载平台'],
  [/液压系统|液压站|液压挖掘|液压机械|液压机|液压装置/,'液压系统 液压油 动载荷 控制回路','执行动作、负载与液压系统边界','要覆盖哪些液压动作？','完整液压系统 单一执行机构 既有系统局部改造'],
  [/连铸|连续铸|冶炼|轧制|高温浇注/,'物料流 热变形 冷却 热负荷','连续工序、高温介质与设备隔离','这次覆盖哪一段生产过程？','整线工艺接口 高温成形工位 仅后段输送'],
  [/工件台|精密平台|定位台|位移台|精密滑台|光刻/,'精度设计 误差源 导向支承 定位精度','定位、导向与环境扰动','平台执行什么运动？','平面定位 多轴调姿 固定支承'],
  [/数控加工|数控机床|加工中心|车床|铣床|磨床/,'主轴 进给 机床 精度设计','加工对象、运动链与精度验收','本次要设计哪些部分？','整机布局与进给 主轴单元 仅工装夹具'],
  [/坐标测量|三坐标|测量机|精密测量|测量仪/,'测量误差 精度设计 误差源 测量基准','测量基准、误差预算与计量核验','需要什么测量方式？','接触式测量 非接触式测量 复合测量'],
  [/人形|仿人|双足/,'机器人 自由度 关节 驱动 稳定性','支承状态、整机平衡和关节协同','需要哪种支承和运动能力？','固定基座上身 站立平衡 行走与操作'],
  [/多足|四足|六足|八足|足式/,'机器人 关节 驱动 稳定性 支承','足端接触、支承变化与关节载荷','足端支承和步态需要核对到什么范围？','仅足端接触与防滑 单腿关节与驱动 整机步态与载荷传递',/人形|仿人|双足/],
  [/手术|腔镜|医疗机器人|介入机器人/,'主从式 医疗机器人 力反馈 人机接口','医疗用途、操控责任和安全边界','机械部分的任务边界是什么？','被动持镜定位 主从式操作 仅体外实验平台'],
  [/假肢|义肢/,'关节 驱动 接口 载荷','肢段、承载路径和驱动接口','上肢、下肢或单个驱动单元，设计要覆盖哪一部分？','上肢整体 下肢整体 单个关节驱动单元',/上肢|下肢|假肢臂|膝关节|踝关节|肘关节|单个关节/],
  [/风电|风力发电|风力机/,'风电 发电机轴承 偏航 载荷谱','风况、传动路线与维护边界','本次涵盖哪一部分？','整机含发电机 传动支承 仅基础与安装'],
  [wheelRail,'轮对 载荷谱 弹性支承 减振 疲劳','轮轨载荷、悬挂与运行稳定性','车辆走行部要覆盖什么范围？','完整走行部 悬挂与构架 仅轮对支承'],
  [propulsion,'回转支承 轴系 密封 腐蚀','水动力、推进及转向接口','推进系统中要覆盖哪部分？','完整推进单元 回转与支承 仅船体安装接口'],
  // Scene labels follow the work object. They cannot imply a specific motion or load path.
  [/隧道|盾构|矿山/,'安装空间 载荷 防护','现场空间、作业载荷与设备接口','本次负责哪部分现场设备？','完整设备 工作机构 安装与配套接口',excavation],
  [/晶圆|半导体|无尘|洁净室/,'洁净 定位 精度设计','污染控制、工艺边界与定位基准','本次负责哪个环节？','工艺执行机构 物料搬运与定位 整机与洁净接口'],
  [/轨道交通|动车组|列车|轨道车辆/,'载荷谱 导向 减振 疲劳','车辆载荷、支承导向与运行稳定性','本次覆盖哪些车辆接口？','支承与导向 车体安装接口 整车机械系统',wheelRail],
  [/船舶|船用|舰船|船载/,'安装 振动 腐蚀','船上环境、振动与安装接口','船上设备需要覆盖哪些部分？','设备本体 仅安装接口 设备及配套系统',propulsion],
  [/海上|海洋|海水|海工|海岸/,'腐蚀 密封 动载荷','海洋腐蚀与动态环境','设备安装在什么环境？','固定海上设施 浮动平台 岸基设备']
];

// 范围先于实现方式。下一批只补会改变分支的使用条件。
function interfaceScope(raw,inputs){
  return [raw,...Object.entries(inputs??{}).filter(([key,v])=>key.startsWith('scope')&&key!=='scopeInterfaceData'&&
    v.source?.messageId&&v.unit==='text').map(([,v])=>v.value)].map(scopeText).join('，');
}

export function retainedInterface(raw,inputs){
  const answer=inputs?.scopeInterface,confirmed=answer?.source?.messageId;
  const text=confirmed?scopeText(String(answer.value??'')):interfaceScope(raw,inputs);
  return text.split(/[，。；,;\n]/).some(t=>
    !/无需|不再|不必|不沿用|不用|不保留|取消|可自定|不要|不能|不想|不复用|别沿用|不需要|是否|[?？]/.test(t)&&
    (confirmed&&/沿用|保留|复用|原位替换/.test(t)||
     /(?:沿用|保留|复用|原位替换).{0,16}(?:安装面|孔位|安装孔|接口|工位|交接位置)|(?:安装面|孔位|安装孔|接口|交接位置).{0,8}(?:已定|不变)|原位替换/.test(t)));
}

// 明确为独立整机时不预设旧安装条件。只写“设计一台”或有配套关系仍需确认。
function needsInterface(text){
  if(/接口不限|接口可自定|无外部接口/.test(text))return false;
  if(/改造|改型|替换|更换|现有|已有|既有|原有|配套|适配|兼容|对接|工位|交接|安装到|安装在|装到|装在|接口/.test(text))return true;
  if(/安装空间|外部安装|安装面|安装孔/.test(text))return false;
  if(/全新设计|独立设计|新整机|整机设计|独立运行|完整设备/.test(text))return false;
  const target=text.match(/(?:设计|建造|制造|开发|做)一[台个套辆款][^，。；,;\n]{1,48}(?:设备|机器人|机|车)(?=[，。；,;\s]|$)/)?.[0];
  return !target||/传动|增速|减速|主轴|联轴|驱动|执行机构|单个机构/.test(target)||
    !/用于|用来|面向|便携|自带电源|独立供电/.test(text);
}

// 选项里的例子不是实际工况。保留带单位、型号、方向等限定的括号及原始选择回执。
export const scopeText=value=>typeof value==='string'?value.replace(/[（(](?:(?:例如|比如|举例|例[：:]|如(?=[^()（）]*[、，,]))[^()（）]*|[^()（）]*等)[)）]/g,' ').trim():value;

// 只确认用户的任务边界。具体环境限值、防护方案和能量核算留给后续专业岗位。
function outdoorScope(known,add){
  const active=known.replace(/(?:不要求|不需(?:要)?|不考虑|不涉及|不允许|不在|无需|禁止|严禁|排除|取消|避开|无|非|模拟)(?:在)?(?:下雨|下雪|降雨|降雪|雨雪|雨|雪|续航里程|续航|航程|里程)(?:天?[和或及、](?:下雨|下雪|降雨|降雪|雨雪|雨|雪))*/g,' ')
    .replace(/(?:下雨|下雪|降雨|降雪|雨雪|雨|雪)[天时中气下则就]*(?:停用|停运|停驶|停飞|禁用|禁止|不作业|不运行|不使用|不得|不能)/g,' ');
  // 通信范围、管线长度、维护周期及车速都不是一次任务的行驶里程。
  const distance=/航程|续航里程|行驶里程|任务里程/.test(active)||
    /(?:飞行|航行|行驶|行走|巡航|巡检|航渡|运送|骑行|续航|跑)(?:距离|里程|至少|超过|不小于|大于|达|约|可|能|需|[≥>：:\s])*\d+(?:\.\d+)?\s*(?:公里|千米|海里|km)(?!\s*(?:\/|每小时))/i.test(active);
  const mobile=distance||/无人机|飞行器|直升机|船|艇|小车|车辆|汽车|巡检车|运输车|巡检机器人|移动机器人|飞行|航行|行驶/.test(active);
  const rain=/雨雪|下雨|降雨|雨天|雨中|[小中大暴]雨/.test(active);
  const snow=/雨雪|下雪|降雪|雪天|雪中|[小中大暴]雪/.test(active);
  if(snow||rain&&(mobile||/续航/.test(active))){
    const missing=[];
    if(rain&&!/[小中大暴]雨|[强弱]降雨|雨[量强][^，]{0,10}\d|降雨[^，]{0,10}\d+\s*(?:mm|毫米)/i.test(active))missing.push('雨');
    if(snow&&!/[小中大暴]雪|[强弱]降雪|雪[量强][^，]{0,10}\d|降雪[^，]{0,10}\d+\s*(?:mm|毫米)/i.test(active))missing.push('雪');
    if(missing.length)
      add('scopeWeather','正常作业时，'+missing.join('和')+'要覆盖多大强度？不同强度可分别填写。',
        ['小','中','大'].map(level=>'需覆盖'+missing.map(type=>level+type).join('和')));
    if((snow||/低温|零下|[-−]\s*\d+\s*℃/.test(known))&&!/结冰|积冰|覆冰|冰冻|防冰|除冰/.test(known)){
      if(/低温|零下|气温|环境温度|\d\s*(?:℃|°C|摄氏度)/i.test(known))
        add('scopeIcing','作业是否需要覆盖可能结冰的环境？',['需覆盖可能结冰的环境','排除结冰条件下作业']);
      else
        add('scopeIcing','作业是否需要覆盖低温或结冰环境？',['仅限常温，排除结冰','低温作业，排除结冰','低温及可能结冰时均需作业']);
    }
  }
  if(distance&&!/单程|往返|来回|去程|返程|返航|全程|总里程|任务半径|作业半径/.test(known))
    add('scopeRange','里程要求覆盖哪一段路程？这决定是否还需另计返程。',['单程距离，返程另计','往返合计距离','单向任务，不需返程']);
  const endurance=distance||/续航/.test(active)&&(mobile||rain||snow||/户外|野外|露天/.test(active));
  const reserve=/(?:^|[，。；,;\n]|已含|不含|另留|预留|保留|另计|无需|应急|安全|能量|电量|燃料|续航|航程|里程|\d%)\s*(?:余量|裕量)/.test(known)||
    /(?:预留|储备|备用|保留|剩余)[^，。；,;\n]{0,10}(?:电量|能量|燃料|燃油|航程)|(?:电量|能量|燃料|燃油|航程)(?:储备|预留)/.test(known);
  if(endurance&&!reserve)
    add('scopeReserve','续航要求与应急余量怎样核对？这决定可用能量的计算口径。',['完成任务后另留应急余量','给出的续航已含应急余量','余量按适用要求另行核定']);
}

export function refineScope(raw,inputs,add){
  const known=[raw,...Object.values(inputs).filter(v=>v.source?.messageId && v.unit==='text' && v.group!=='materials').map(v=>scopeText(v.value))].join('，');
  if(/仅仿真|只做仿真|纯仿真|无需建模|仅计算|仅校核|仅选购|只查|只做程序/.test(known))return;
  const partOnly=/仅.*(?:安装|支承|夹具|接口|平台)|单个零件|单件建模|只做.*零件/.test(known);
  if(retainedInterface(raw,inputs))
    add('scopeInterfaceData','沿用条件是否已有原图、规格或实测记录？只确认资料状态，后续按来源核对，不需要现在计算尺寸。',['已有资料，可按原始记录核对','暂无资料，保留沿用要求并待测']);
  else if(needsInterface(interfaceScope(raw,inputs)))
    add('scopeInterface','安装和交接处有哪些必须沿用的条件？这决定要核对哪些装配基准和配合。',['全新设计，接口可自定','沿用现有安装面和孔位',...(/传动|轴系|转轴|减速|联轴|增速|主轴|动力总成/.test(known)?['沿用现有输入输出轴接口']:[]),...(/上下料|输送|分拣|搬运|抓取|装盒|生产线|加工中心/.test(known)?['沿用既有工位交接位置']:[])]);
  if(partOnly)return;
  // 载人和运货的额定条件不能互相套用。只问原文中确有歧义的任务边界。
  const service=known.replace(/(?:不(?:用|需|需要|允许)?|禁止|无需|排除|严禁)(?:搭载人员|载人|载客|运人|载货|运货|客运|货运)/g,'');
  const mixed=/载人|运人|载客|乘员|乘客|客运|人员(?:运输|转运)|人货|客货/.test(service)&&
    /物资|物品|物料|物质(?:运|转|投)|货物|载货|运货|货运|人货|客货/.test(service);
  if(mixed){
    if(!/分别(?:运输|运送|载运|执行)|分开(?:运输|运送|执行)|分次|不同时|切换模式|二选一|(?:人货|客货)(?:混|同|分)|同时.{0,12}(?:载人|载货|搭载|运送)|(?:载人|载客).{0,10}同时.{0,8}(?:货|物资)/.test(known))
      add('scopeDuty','人员和货物怎样运送？这会影响需要核对的载荷组合和安全要求。',['分次运送，分别核对两种工况','需要同时运送人员和货物','既要分次运送，也要同时运送人员和货物']);
    if(/\d\s*(?:kg|千克|公斤|吨)/i.test(known)&&!/(?:总载荷|总载重|合计|总和|净载货|仅指货物|含人|包括人员|人员质量|人员重量|人货共|自重|整机质量)/.test(known))
      add('scopeLoad','需求中给出的载重按什么口径计算？这决定用哪些额定数据做比较。',['人员和随行物资合计','只指货物，人员另计','载人和载货各按独立限值核对']);
  }
  outdoorScope(known,add);
  if(/空调|制冷|热泵|供暖|换热/.test(known)&& !/温度监测|温度控制|温度闭环|外部温控|仅换热|仅外壳|温控器/.test(known))
    add('scopeThermal','温度检测和调节由谁负责？这决定是否设计传感器与控制接口。',['本机温度闭环控制','本机负责温度监测，外部调节','沿用外部温控，只承担换热']);
  if(/分拣|分选|分流/.test(known)&& !/到位检测|位置检测|扫码|识别|视觉|人工分流|既有产线接口|上游指令/.test(known))
    add('scopeSignal','分流动作依据什么信号？这决定检测与执行机构之间的接口。',['上游指令和到位位置检测','本机视觉检测识别','扫码识别','人工分流']);
  if(/车辆|汽车|移动平台/.test(known)&& !/转向架|整车|动力总成|底盘|制动|仅.*(?:电机|车身)|驱动单元|仅.*齿轮|非汽车/.test(known))
    add('scopeSubsystem','这次车辆机械设计负责哪一段？',['整车机械布局与行驶制动','动力总成与机械传动','底盘转向与制动','仅车身及安装接口']);
  if(/分拣|搬运|上下料|取放|码垛/.test(known) && !/既有工位|仅.*(?:工位|机构)|抓取搬运工件|料盒|托盘|散件|整包|整箱|成批|单片|单件/.test(known))
    add('scopeObject','物料以什么状态交接？这决定要核对的接触面、载具和定位接口。',['逐件或单片交接','整箱或整包交接','随托盘或料盒交接','散料连续输送']);
  if(/连铸|连续铸|高温成形|加热炉|热处理线/.test(known)&& !/仅后段|温度监测|测温|热区外|温度反馈|温度闭环/.test(known))
    add('scopeThermal','设备需承担哪项温度相关功能？',['温度监测与报警','温度闭环控制','只处理热区外的机械接口']);
  if(/进给|加工中心|机床|精密滑台|工作台|工件台/.test(known)&&
     !/仅工装|主轴单元|固定支承|滚珠丝|直线电机|导轨已定|进给方式|已有驱动|全新进给/.test(known))
    add('scopeFeed','现场有没有必须保留的进给装置？这决定是否需要复用现有接口。',['全新进给，方案不限','已有滚珠丝杠直线进给','已有直线电机驱动','只做固定支承']);
  if(/搬运|上料|上下料|分拣|抓取|吸取|取放|装盒|码垛/.test(known) && !/夹持|吸盘|非接触|边缘接触|背面接触|抓取面|接触限制|接触方式|不可接触|允许接触/.test(known))
    add('scopeContact','工件允许怎样接触？这会排除不合适的夹持和吸附路线。',['只能接触边缘','可接触表面，不能夹压','必须非接触搬运','接触方式不限']);
  if(/精密|精度|定位台|测量机|工件台|数控加工/.test(known)&& !/重复定位|绝对定位|轨迹精度|轮廓精度|尺寸测量|计量精度|精度目标已定/.test(known))
    add('scopeAccuracy','验收最看重哪种精度？这决定误差链和检测方法。',['重复定位精度','绝对定位精度','连续轨迹轮廓精度','尺寸测量精度']);
  if(/传动|增速|减速|起重|升降|主轴|掘进|截割|采煤|挖掘|运输|输送|卷绕|驱动|搬运|抓取|机械臂|转向架|回转|泵组|涡轮|发动机|发电机|液压|推进器|往复|生产线/.test(known) &&
     !/负载谱|载荷谱|工况已定|冲击|突变|反复启停|连续稳定|间歇|空载|空运行|周期性|重载|连续式|频繁换向|稳定连续/.test(known))
    add('scopeDuty','实际工作时负荷怎样变化？这决定载荷、驱动和寿命校核路线。',['连续稳定运转','反复启停或频繁换向','有冲击载荷或突变','仅空载演示']);
  if(/减速|传动|起重|升降|下放|上运|垂直轴/.test(known)&& !/制动|失电|断电|自锁|回退|防坠|逆转|逆止|不需保持|停机保持/.test(known))
    add('scopeHold','动力中断时，负载是否必须保持位置？这会改变制动和防回驱检查。',['失电必须保持','允许自由停转','由外部设备负责保持']);
  if((/采煤|掘进|截割|挖掘|破碎/.test(known)||/启停|冲击/.test(known)&&/寿命|耐久|转向架/.test(known)) && !/仅输送/.test(known)&& !/磨损寿命|疲劳寿命|检查周期|仅验功能/.test(known))
    add('scopeWear','现场重点验收哪种耐久风险？',['磨损寿命','疲劳寿命','磨损寿命与疲劳寿命','本次仅验功能']);
}

export function fieldNeeds(text){
  return fields.filter(([pattern,,,,,unless])=>pattern.test(text)&&!unless?.test(text)).map(([pattern,words,topic,question,options])=>({
    subject:text.match(pattern)[0],terms:words.split(' '),topic,question,options:options.split(' ')
  }));
}
