#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import json, os, sys, time
import math

if sys.stdout.encoding != 'utf-8':
    sys.stdout.reconfigure(encoding='utf-8')
if sys.stderr.encoding != 'utf-8':
    sys.stderr.reconfigure(encoding='utf-8')

STATE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "workflow_state.json")
BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# ── 【P0-3 写侧修复】状态目录必须来自【单一事实源】────────────────────────
# 原实现把 workflow_state.json 写到本脚本所在目录。但工程模式有两份副本
#   （工作区 + ~/.dsh 安装目录），从哪份调用就写哪份 —— 于是
#   mode_gate 写安装副本、workflow_gate 写工作区，状态被劈成两半：
#     workflow_state.json：工作区 step=user_selected vs 安装 step=depth_asked
#   宿主守卫读安装副本 → 把"已完成"判成"未完成"，反复 steer 拦住对话结束。
# 现在所有状态/凭据统一由 _store.state_dir() 决定落点。
# STATE_DIR 用于【读写状态】；BASE_DIR 仍表示【脚本所在目录】
#   （用于定位 mode_gate.py / choice_contract.py 等同目录模块）。
try:
    import _store as _store_mod
    STATE_DIR = _store_mod.state_dir()
except Exception:
    STATE_DIR = BASE_DIR
STATE_PATH = os.path.join(STATE_DIR, "workflow_state.json")


# ── 【本次修复·双副本遮蔽】脚本目录必须【优先】于状态目录 ──────────────
# 缺陷（fix-physics 实测）：原顺序是先把 STATE_DIR 插到 sys.path[0]，
#   再"如果 BASE_DIR 不在 sys.path 才插入"。而 BASE_DIR 通常已在 sys.path
#   （由 Python 启动时按脚本所在目录自动放入），于是条件不成立、
#   也不会被提升到最前面 —— 最终 STATE_DIR（安装副本）排在 BASE_DIR 之前。
# 后果：从工作区运行 workflow_gate.py 时，它内部 "import defense_gate"
#   命中的是【安装副本里的旧 defense_gate】—— 同一进程里"门禁新、防线旧"，
#   正是 Bug⑥/Bug⑤ 想消灭的"两套口径"再次出现，而且极难察觉。
#
# 正确语义：谁在执行我的代码，就以谁的目录为准（BASE_DIR 优先）；
#   STATE_DIR 只用于读取状态文件/旁路模块，必须排在后面。
if BASE_DIR in sys.path:
    try:
        sys.path.remove(BASE_DIR)
    except ValueError:
        pass
sys.path.insert(0, BASE_DIR)
if STATE_DIR and os.path.isdir(STATE_DIR) and STATE_DIR != BASE_DIR:
    if STATE_DIR in sys.path:
        try:
            sys.path.remove(STATE_DIR)
        except ValueError:
            pass
    sys.path.insert(1, STATE_DIR)
MODE_GATE_PATH = os.path.join(BASE_DIR, "mode_gate.py")
# ── 【固定两问】搭建方式(A/B/C) 与 并行策略(D/E) 的代码级强制 ──────────
# 这两问是【两个独立问题】：本模块只核对"各自是否被系统问题问过"，
#   不再使用旧的"分批/单次题数"规则 —— 那种规则把
#   "连着问两次"或"一次问两题"误判成违规，已按用户要求移除。
try:
    import choice_contract as _cc
except Exception:  # 模块缺失时降级为"不强制"，绝不锁死流程
    _cc = None

# ══════════════════════════════════════════════════════════════════════════
# 【2026-12-10 · 只保留专家卡】分析引擎固定为 seven_v03（版本标记，不是七阶段引擎）
# ══════════════════════════════════════════════════════════════════════════
# 用户要求：「删掉七阶段的所有代码，只保留专家卡」。
# 分析路径现在只有一条：宿主工具 engineering_analysis_step（专家卡）。
#
# 已【删除】的十阶段强制契约（不再是"禁用"，是删除）：
#   · 十阶段按序推进（begin-stage / mark-stage-done / stage-status / refresh-stage）
#   · 题数硬约束（强 10~50 / 弱 5~10）与按需提问台账（ask / answer-question）
#   · 总计子代理自报身份（analyst-bind / analyst-guard / analyst-heartbeat）
#   · set-subagent-plan 这个"由模型自己登记编制"的入口
#
# 取而代之（代码级，不靠提示词）：
#   · 每个新任务在 init 时【由服务端配置】固定 analysis_engine=seven_v03；
#   · 同时记录 seven_stage_root_session_id（真实根会话 ID）——
#     专家卡插件只认它作为 start / capture / review 的调用者；
#   · 房间草案只能来自 expert_stage_gate.read_design()（宿主写的凭证文件），
#     模型无法自报 ticket / revision / 分析者会话 ID；
#   · select / 恢复开工 / 交付前一律用【已保存 ticket】重查，设计一变即失效。
#
# 注意：模块导入失败时 **不降级为"不强制"** —— 而是让门禁明确报错。
#   理由：这些是用户点名要强制的东西，静默降级等于没做。
ANALYSIS_ENGINE = "seven_v03"

#: workflow_state 里记录真实根会话 ID 的键（专家卡 start 的唯一入口凭据）
SEVEN_STAGE_ROOT_KEY = "seven_stage_root_session_id"

_m2 = None
_m2_error = None
try:
    import mode2_flow as _m2  # noqa: F401
except Exception as _e:  # pragma: no cover
    _m2 = None
    _m2_error = repr(_e)


def _m2_require():
    """取 mode2_flow 模块；不可用时返回 (None, 错误说明)。

    为什么不像 _cc 那样降级：choice_contract 只提供题面，缺了还能走；
    而 mode2_flow 是用户要求的【下游强制约束本体】（工程分析凭证复核 /
    房间编制 / 交付总闸），缺了必须显式暴露。
    """
    if _m2 is None:
        return None, ("模式二强制契约模块 mode2_flow 不可用（%s）—— "
                      "流程约束无法强制执行，禁止继续。请确认 "
                      "tools/mode2_flow.py 存在且可导入。" % _m2_error)
    return _m2, None


def _m2_work_dir(state=None):
    """把模式二计划文件放到【本任务的交付目录】，与零件/报告同生共死。"""
    try:
        st = state if isinstance(state, dict) else load_state()
        wd = st.get(WORKDIR_STATE_KEY)
        if wd:
            return wd
    except Exception:
        pass
    return None


# ══════════════════════════════════════════════════════════════════════════
# 【2026-12-10 · 专家卡】真实根会话 ID + 引擎固定
# ══════════════════════════════════════════════════════════════════════════
def _trusted_root_session_id():
    """取【由宿主取得的】真实根会话 ID。

    优先级（前两个可信，后两个只用于兼容老宿主）：
      ① DSH_ROOT_SESSION_ID   —— 宿主注入的真实根会话 id（首选）
      ② DSH_SESSION_ID        —— 当前会话 id；在根会话里它就等于根
      ③ DSH_PARENT_SESSION_ID —— 当前处在子代理里时，用它回溯一级
      ④ 读不到 → None（调用方 fail-closed，绝不猜）

    为什么不能用模型自报：见 expert_stage_gate.py 顶部「信任根」一节 ——
    模型自报的 planner / root 一律不采信，凭证只认宿主写的那份状态文件。
    """
    for _k in ("DSH_ROOT_SESSION_ID", "DSH_SESSION_ID", "DSH_PARENT_SESSION_ID"):
        try:
            _v = str(os.environ.get(_k) or "").strip()
        except Exception:
            _v = ""
        if _v:
            return _v
    return None


def _ensure_seven_stage_root(state):
    """把真实根会话 ID 钉进任务状态；返回其值（取不到 → None）。

    只在 init 调用一次。后续 attach 时插件会核对「调用者 == 这个 id」，
    因此这里写错就等于整个工程分析无法启动 —— 失败必须显式暴露，
    不能像旧 analyst-bind 那样由模型自己报一个 id。
    """
    sid = _trusted_root_session_id()
    if not sid:
        state["seven_stage_root_missing"] = True
        state[SEVEN_STAGE_ROOT_KEY] = None
        return None
    state["seven_stage_root_missing"] = False
    state[SEVEN_STAGE_ROOT_KEY] = sid
    return sid


def _engine_gate():
    """select / 恢复开工 / 交付前的引擎闸门。

    旧引擎已删除，因此只接受 analysis_engine == seven_v03。
    返回 {"ok": True} 或 {"ok": False, "gate": ..., "error": ...}。
    """
    st = load_state()
    eng = str(st.get("analysis_engine") or "").strip()
    if not eng:
        return {"ok": False, "gate": "ANALYSIS_ENGINE_UNSET",
                "error": ("当前任务没有登记 analysis_engine —— "
                          "请先重新执行 init（新任务一律固定为 %s）。"
                          % ANALYSIS_ENGINE)}
    if eng != ANALYSIS_ENGINE:
        return {"ok": False, "gate": "ANALYSIS_ENGINE_MISMATCH",
                "error": ("当前任务的 analysis_engine=%r，本版只支持 %r；"
                          "十阶段与七阶段引擎均已删除（现只有工程分析），旧任务请用旧版本工具链收尾。"
                          % (eng, ANALYSIS_ENGINE)),
                "expected": ANALYSIS_ENGINE}
    if not str(st.get(SEVEN_STAGE_ROOT_KEY) or "").strip():
        return {"ok": False, "gate": "SEVEN_STAGE_ROOT_SESSION_MISSING",
                "error": ("任务状态里没有 %s —— 工程分析插件无法核对真实根会话，"
                          "分析流程无法启动。请重新 init（宿主须注入 DSH_SESSION_ID）。"
                          % SEVEN_STAGE_ROOT_KEY),
                "how": ["确认宿主注入了 DSH_SESSION_ID / DSH_ROOT_SESSION_ID；",
                        "在【根会话】里重新执行 init，再走两段 provide_context。"]}
    return {"ok": True, "engine": eng, "task_id": st.get("task_id"),
            "root_session_id": st.get(SEVEN_STAGE_ROOT_KEY)}


def state_engine():
    """当前任务登记的引擎（读不到返回 None）。只读。"""
    try:
        return load_state().get("analysis_engine") or None
    except Exception:
        return None


def _seven_stage_state():
    """只读：当前任务的工程分析状态（宿主写的状态文件）。读不到返回 {}。

    用于把"分析到哪一步 / 还有没有待办 / 是否已结束"如实转给门禁，
    而不是让模型口头声称"分析完了"。
    """
    try:
        _wf = load_state()
        _tid = _wf.get("task_id")
        if not _tid:
            return {}
        # ══ 【2026-11-19 · 会话 c9c2fd56 现场】这里以前只认环境变量 ══════════
        # 现场：环境里没设 DSH_SEVEN_STAGE_STATE_DIR（插件走的是"同级 seven_stage/"
        #   回落），于是 seven-status 恒返回 seven_progress:{}，
        #   而状态文件其实好好躺在 tools/seven_stage/<taskId>.expert.json。
        #   后果：主对话 11:44:29 查进度 → 看到"什么都没有"，误判分析没启动。
        # 现在：统一走 expert_stage_gate.state_dir_for()（env → 同级 seven_stage），
        #   与 Node 侧 resolvePaths()、与 read_design() 三处逐字一致。
        _sd = None
        try:
            import expert_stage_gate as _ssg
            _sd, _src = _ssg.state_dir_for(_tid)
        except Exception:
            _sd = None
        if not _sd:
            _sd = os.environ.get("DSH_SEVEN_STAGE_STATE_DIR") or ""
        if not _sd or not os.path.isabs(_sd):
            return {}
        # 【2026-12-10 · BUG-002】本文件没有模块级 import re（历史上每处都写
        #   `import re as _re` 就地导入）。这里原来写裸 `re.fullmatch`，于是
        #   seven-status 读专家卡进度时抛 NameError，被吞成 read_error ——
        #   面板上看就是"进度读不到"。改成与全文一致的就地导入。
        import re as _re
        if _re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}", _tid):
            _expert = os.path.join(_sd, f"{_tid}.expert.json")
            if os.path.isfile(_expert):
                with open(_expert, encoding="utf-8") as _f:
                    _s = json.load(_f)
                if _s.get("schema") == "dsh-expert-cards@1" and _s.get("root") == _wf.get(SEVEN_STAGE_ROOT_KEY):
                    _q = (_s.get("question") or {}).get("items") or []
                    return {"engine": "expert-cards", "phase": "ready" if _s["phase"] == "approved" else _s["phase"],
                            "revision": int(_s["baselineVersion"]), "steps_done": len(_s["results"]),
                            "steps_total": len(_s["cards"]), "open_question": _q[0]["id"] if _q else None,
                            "current": (_s.get("active") or {}).get("identity"), "failures": []}
        # 【2026-12-10 · 七阶段下线】这里不再回退读 <taskId>.json。
        #   那份文件是七阶段引擎的状态，引擎已删除；继续读它会让门禁把
        #   "上一轮七阶段任务跑到一半"误当成"本任务分析有进度"。
        return {}
    except Exception as _e:
        return {"read_error": repr(_e)}


# ══════════════════════════════════════════════════════════════════════════
# 【2026-10-28 重构】根会话校验：编排命令禁止在【子代理】里执行
# ══════════════════════════════════════════════════════════════════════════
# 实测缺陷（会话 session-31c56a28）：三个建模小屋加载 mode-selection 后，
#   各自又跑了一遍 init / provide_context / begin-stage / ask —— 把主对话
#   的门禁状态反复覆盖，十个阶段被四份会话各写一通。
# 根因：skill 说"每个设计任务都必须先过门禁"，但没有任何代码区分
#   "主对话（root）"与"子代理（delegated）"。
# 现在：init / provide_context / select / confirm-assembly / reset / recover /
#   restart 一律要求【root 会话】；子代理调用返回 ROOT_SESSION_REQUIRED。
# 判定来源（任一命中即视为子代理）：
#   ① 插件自动登记 <STATE_DIR>/platform_agents.json 里出现本会话 id；
#   ② mode_state.subagents 里某个房间绑定的 id == 本会话 id。
# 注意：总计子代理不受影响 —— 它只调 mode2_flow 的阶段命令（workflow_gate
#   mode2 透传），不调这些编排命令。
def _current_session_id():
    try:
        return str(os.environ.get("DSH_SESSION_ID") or "").strip() or None
    except Exception:
        return None


def _subagent_identity():
    """当前进程若运行在子代理会话里，返回身份信息；否则 None。"""
    cur = _current_session_id()
    if not cur:
        return None
    try:
        _p = os.path.join(STATE_DIR, "platform_agents.json")
        if os.path.exists(_p):
            with open(_p, "r", encoding="utf-8") as _f:
                _d = json.load(_f) or {}
            for _a in (_d.get("agents") or []):
                if str(_a.get("id") or "") == cur:
                    return {"session_id": cur, "label": _a.get("label"),
                            "status": _a.get("status"),
                            "source": "platform_agents.json"}
    except Exception:
        pass
    try:
        _p = os.path.join(STATE_DIR, "mode_state.json")
        if os.path.exists(_p):
            with open(_p, "r", encoding="utf-8") as _f:
                _d = json.load(_f) or {}
            for _room, _rec in (_d.get("subagents") or {}).items():
                if isinstance(_rec, dict) and str(_rec.get("id") or "") == cur:
                    return {"session_id": cur, "label": _room,
                            "source": "mode_state.subagents"}
    except Exception:
        pass
    return None


def _require_root_session(op):
    """编排命令的根会话闸门。返回错误 dict 或 None。"""
    who = _subagent_identity()
    if not who:
        return None
    return {
        "ok": False,
        "gate": "ROOT_SESSION_REQUIRED",
        "op": op,
        "session_id": who.get("session_id"),
        "identity": who,
        "error": ("【越权】%s 是【编排命令】，只能在主对话（root 会话）执行；"
                  "检测到当前是子代理会话（%s）。" % (op, who.get("label") or "未命名")),
        "how": [
            "建模小屋只做本房间建模/验证 + room-report / room-artifact；",
            "总计子代理只调 mode2_flow 的阶段命令（python workflow_gate.py mode2 ...）；",
            "init / provide_context / select / confirm-assembly 一律回主对话执行。",
        ],
        "note": ("这正是 2026-10-28 会话里出错的地方：三个建模小屋各自重跑了一遍门禁，"
                 "把主对话的状态覆盖掉了。"),
    }


# 任务交付目录在 state 里的键名（work_dir）。
# 这个常量被 _m2_work_dir / prepare_task_workdir / select 等多处引用，
# 一旦缺失会 NameError，并导致 mode2 计划文件落到错误目录、
# 编制 task_id 取不到、room-start 被 SUBAGENT_PLAN_STALE 误拦。
WORKDIR_STATE_KEY = "work_dir"

CHOICES = {
    "A": {"label": "完全自主搭建", "strategy": "parallel", "detail": "full", "desc": "AI自主决策"},
    "B": {"label": "部分自主搭建", "strategy": "hybrid", "detail": "key_points", "desc": "关键节点询问"},
    "C": {"label": "步步确认", "strategy": "sequential", "detail": "every_step", "desc": "每步确认"},
}
PARALLEL_CHOICES = {
    "D": {"label": "部分小屋并行", "mode": "parallel", "desc": "按波次分批启动小屋"},
    "E": {"label": "单小屋串联", "mode": "sequential", "desc": "一次一个房间，完成后开下一个"},
}

# 第一波 = 全部"建模类"房间类型。总装（assembly）必须在它们全部 room-end 之后才能开启。
WAVE1_TYPES = ("structural", "transmission", "housing", "support", "spring", "thermal", "corrosion")

# ── 【Bug⑥ 修复】房间类型别名映射（与 defense_gate.ROOM_TYPE_ALIAS 同源）────
# 为什么需要：门禁（本文件）用规范名 transmission/housing/drafting，而
#   mode_state.json / mode2_plan.json 的【快照】里可能仍是历史遗留名
#   drivetrain/sensor/drawing（Bug③：set-subagent-plan 不刷新 rooms 快照）。
#   若门禁与防线各按自己的一套名字判定，就会出现"同一房间：
#     门禁按 transmission 放行、防线按 drivetrain 豁免物理校核"的互相矛盾。
#   实测：传动房实际是 transmission，但 defense_gate 读到 drivetrain →
#   require_physics=false → 含 2 项 CRITICAL 的领域凭据被静默放行（Bug⑥）。
# 修复：两处共用同一张别名表，判定前先归一化，保证口径一致。
ROOM_TYPE_ALIAS = {
    "drivetrain": "transmission",
    "drive_train": "transmission",
    "transmission_system": "transmission",
    "sensor": "housing",
    "sensors": "housing",
    "electronics": "housing",
    "drawing": "drafting",
    "drawings": "drafting",
    "draft": "drafting",
    "assembly_verify": "assembly",
    # "prime" 已随总理子代理一起删除；历史状态里的 prime 若还出现，
    # normalize_room_type 会原样返回，由房间类型自检报"非规范类型"。
}

# 纯出图 / 协调类房间类型：不产出零件级 FEA，豁免物理校核（与 defense_gate 同源）
NON_PART_ROOM_TYPES = ("drafting", "drawing_export", "assembly",
                       "assembly_verify", "coordination")


def normalize_room_type(rtype):
    """把房间类型别名归一化为规范名（未知类型小写后原样返回）。"""
    _t = str(rtype or "").strip().lower()
    if not _t:
        return ""
    return ROOM_TYPE_ALIAS.get(_t, _t)


def room_type_is_modeling(rtype):
    """房间类型是否属【建模类】（含零件 → 第一波 / 需物理校核）。

    Bug⑥：所有含零件的类型（含 drivetrain/sensor 等历史别名）都算建模类；
      只对纯出图/协调类（drafting/assembly）豁免。
      空类型按"建模类"处理（fail-closed，legacy 快照不得被静默豁免）。
    """
    _t = normalize_room_type(rtype)
    if not _t:
        return True
    if _t in NON_PART_ROOM_TYPES:
        return False
    return True

# C模式（步步确认）参数确认协议 —— 强制注入每个建模小屋的 prompt
#
# 【B2修复】明确区分两类 mode_gate.py 调用，消除与"小屋禁止调用 mode_gate.py"铁律的矛盾：
#   ✅ 允许（进度上报通道，只写心跳/报告文件，不碰锁与房间状态机）：
#        room-report / room-heartbeat / room-report-read
#   ❌ 禁止（编排命令，会夺舍主流程）：
#        room-start / room-end / room-fail / sw-request / sw-wait / sw-release / declare / check
CONFIRMATION_PROTOCOL_C = [
    "=== C模式·步步确认协议（每个零件独立走一遍完整循环，不得合并或跳过） ===",
    "",
    "【本小屋允许调用的 mode_gate.py 命令（仅进度上报通道）】",
    "  ✅ 允许: room-report（进度上报）、room-heartbeat（心跳保活）",
    "  ❌ 禁止: room-start / room-end / room-fail / sw-request / sw-wait / sw-release / declare / check",
    "     以上编排命令由大屋（主对话）独占，小屋调用=夺舍，主流程会被劫持。",
    "  说明: room-report / room-heartbeat 只写入 reports/ 与 heartbeats/ 文件，",
    "        不修改 mode_state.json 的房间与锁状态，因此不属于编排命令，可安全调用。",
    "",
    "【每个零件的确认循环 —— 对房间内的每一个零件重复执行以下步骤，直到所有零件都走完】",
    "第零步（自查身份 · 必须先做，否则后续步骤全废）：",
    "  ⚠️ 小屋开工第一件事：调 mode_gate.py whoami <房间名> 拿到自己的 subagent_id。",
    "     【问题3 修复】该命令支持自报身份 + 回写登记，彻底消除时序竞态。",
    "     首选（最可靠 · 自报自己的 sessionId，命令会立即登记并返回）：",
    "       python \"<工程模式根目录>\\tools\\mode_gate.py\" whoami \"<房间名>\" --session-id \"<你的sessionId>\"",
    "     次选（环境变量）：设 DSH_SUBAGENT_SESSION_ID=<你的sessionId> 后再调 whoami \"<房间名>\"",
    "     兜底（等待主对话登记，轮询最多 30 秒）：",
    "       python \"<工程模式根目录>\\tools\\mode_gate.py\" whoami \"<房间名>\" --wait 30",
    "     返回的 subagent_id 就是后面 ask_user.py 的 --child 参数。",
    "     ⚠️ 注意：你自己的 sessionId 通常由 DSH 平台在创建你时给出（见你的运行上下文 /",
    "        prompt 中的 session 标识）。若确实无从获取，用 --wait 30 等主对话写入",
    "        subagent-assign 后再取；仍失败则上报 report failed 并说明原因，",
    "        禁止在不知道 sessionId 的情况下盲目往下做（v1 小屋正是死在这一步）。",
    "",
    "第一步（输出参数表 · 必须有量化设计依据）：",
    "  输出结构化【零件参数表】，字段与要求如下（缺任一项视为不合格）：",
    "    · 零件名",
    "    · 材料（含牌号，如 Q235 / 45# / 6061-T6）",
    "    · 关键尺寸（长×宽×厚 / 直径 / 孔径，全部带 mm 单位）",
    "    · 配合公差：【必须写标准配合代号】，如 H7/g6、H8/f7、k6；",
    "      严禁写「0.1mm(ISO 286-1)」这类没有配合性质的模糊说法。",
    "      依据 GB/T 1800；自由尺寸明确写「未注公差按 GB/T 1804-m」。",
    "    · 【设计依据 · 必须量化】至少包含：",
    "        a) 载荷来源与数值（引用门禁力学估算的实际值，如 750N / 300N）",
    "        b) 危险截面与校核公式（如悬臂弯矩 M=F·L，截面模量 W，σ=M/W）",
    "        c) 计算结果与许用值对比（如 σ=9.7MPa ≤ [σ]=94MPa，安全系数 n=9.7）",
    "        d) 尺寸与载荷的匹配性自检 ——",
    "           反例（真实发生）：门禁估算等效负载 750N、臂长约 300mm，",
    "           小屋却给出 长100×宽30×厚5mm 的大臂 —— 臂长与估算严重不符、",
    "           厚度过薄，属设计依据薄弱，必须重做参数。",
    "      ⚠️ 若尺寸与门禁给出的臂长/负载不匹配，必须在参数表中显式说明理由，",
    "         或修正尺寸后再提交确认。禁止不经校核直接给「看起来差不多」的尺寸。",
    "第二步（用户确认 · 必须交由主代理代问，小屋自己问不到用户）：",
    "  ⚠️【平台硬限制】子代理无权向用户提问。DSH 的 userQuestions.ask() 会校验",
    "     agents.roots().includes(agent)，而子代理不在 roots 中 → 必然抛",
    "     DELEGATED_CALLER。所以【严禁】小屋直接调 ask_user_question，调了必失败。",
    "",
    "  ✅ 正确做法：用【ask_user.py】直接在子代理面板提问（阻塞等待，不结束回合）",
    "     命令（任意工作目录都可，用绝对路径）：",
    "       python \"<工程模式根目录>\\tools\\ask_user.py\" --room \"<房间名>\" --child \"<本子代理sessionId>\" ",
    "              --header \"零件确认\" --question \"以下参数将用于建模<零件名>，要用吗？\" ",
    "              --option \"确认，开始建模\" --option \"需要修改\"",
    "     （复杂问题建议写 questions.json 再传 --spec questions.json，避免转义问题）",
    "     该脚本会：",
    "       1) 把问题登记到本子代理名下 → 选项卡片出现在【右侧子代理面板】",
    "       2) 【原地阻塞轮询】，直到用户在面板里点选并提交",
    "       3) 拿到答案后以 JSON 打印到 stdout 并退出",
    "     小屋读到 stdout 的答案即为『用户已确认』，据此继续建模 —— 全程不结束回合。",
    "",
    "  说明（为何要经过这个脚本）：DSH 平台限制子代理不能直接调 ask_user_question",
    "  （会抛 DELEGATED_CALLER）。ask_user.py 由宿主插件代为发起原生提问，",
    "  再把答案交回本小屋，等价于一次普通工具调用的返回值。",
    "",
    "  🚫【严禁自导自演】小屋（以及任何模型）不得在自己的输出里编造：",
    "     『【用户回答】』『选择：确认』『用户已回复继续』等「用户已经作答」的内容。",
    "     模型只负责输出【问题 + 选项】；用户的选择必须由前端真实捕获并注入。",
    "     自行编造用户答复 = 严重违规 = 该零件作废重做，并记为幻觉错误。",
    "",
    "  🚫【严禁越权确认 · Bug1 已由代码强制拦截】",
    "     绝不允许『沿用上一个零件的确认』——每个零件必须单独向用户提问、单独得到答复。",
    "     反面案例（真实发生）：大臂确认后，小屋对『小臂』直接上报",
    "       room-report <房间> params_confirmed '小臂 已确认(沿用大臂已确认基础)'",
    "     并且 params_shown → params_confirmed 间隔仅 0.05 秒（远短于人工确认）——",
    "     这属于代用户签字，零件即使建成也【程序上无效，必须作废重做】。",
    "     代码已强制：params_confirmed 需要用户授权令牌（由主对话在用户答复后调用",
    "       mode_gate.py confirm-part <房间名> <零件名>",
    "     写入）。未授权的 params_confirmed 会被拒绝并记入 violations.json。",
    "     ✅ 正确节奏：小臂 → 弹卡片 → 等用户答复 → 收到答复 → 上报 params_confirmed。",
    "        然后再处理下一个零件，绝不允许批量或沿用。",
    "",
    "  等待期间小屋调 mode_gate.py room-report <房间名> params_shown '<零件名> 待确认' 并保持心跳；",
    "  未收到主对话转达的确认前，禁止调用 sw_bridge 建模该零件。",
    "第三步（建模执行）：",
    "  用户确认后，用 sw_bridge.py 建模该零件；完成后调 mode_gate.py room-report <房间名> part_done '<零件名> 已建模完毕'",
    "",
    "【用户要求修改时的分支】",
    "  用户提出修改意见 → 修改参数后重新回到第二步（必须再问一次用户确认），禁止用户没说 OK 就直接改完建模",
    "",
    "【违规判定】",
    "  - 未等用户确认就调 sw_bridge = 该零件作废，重做该零件全程",
    "  - 把多个零件的确认合并成一次问 = 违规，拆回每个零件单独问",
    "  - 跳过一个零件直接建模 = 违规，补做完所有被跳过零件的确认循环",
    "",
    "【进度旁路上报（与确认循环并行，不阻断流程）】",
    "  ⚠️【问题7 修复 · 第一次上报是硬性要求】",
    "     小屋开工后【第一件事】必须上报 registered，否则主对话侧永远看到",
    "     「report=null」，会误判小屋从未启动，进而触发无谓的 recover/重启。",
    "     命令：python \"<工程模式根目录>\\tools\\mode_gate.py\" room-report \"<房间名>\" registered \"小屋已启动, 开始处理 <零件列表>\"",
    "     之后每个节点都必须上报，顺序如下：",
    "  - registered      ：小屋启动（必做，且必须最先做）",
    "  - params_shown    ：已展示参数表等用户确认",
    "  - params_confirmed：用户已确认，开始建模（需先有 confirm-part 授权）",
    "  - modeling        ：建模脚本执行中",
    "  - part_done       ：单零件完成",
    "  - validating      ：FEA/CADX 验证中",
    "  - done            ：本房间全部零件完成",
    "  - failed          ：失败，<原因>（必须写清卡在哪一步）",
    "",
    "  ⚠️【问题9 修复 · 卡住时必须先上报再退出】",
    "     任何异常（拿不到 sessionId / 建模脚本报错 / SW 调用失败 / 答复交接异常）",
    "     都必须【先 room-report <房间名> failed '<具体原因>' 再结束】，",
    "     禁止静默停摆——静默停摆会导致主对话无法判断卡点，只能盲目重启。",
]

def _fresh_state():
    return {"step": "idle", "task": "", "context": None, "mechanics_result": None,
            "user_choice": None, "choice_detail": None, "parallel_mode": None,
            "subagent_config": None, "created_at": None}

def load_state():
    if not os.path.exists(STATE_PATH):
        return _fresh_state()
    try:
        with open(STATE_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except:
        return _fresh_state()

def save_state(state):
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)

def _extract_load_n(text):
    """【BUG-01 修复】从用户输入中提取【明确给出】的载荷数值（统一换算为 N）。

    原缺陷：estimate_mechanics 只做关键词匹配，从不读用户写的数值 ——
      用户明明写了「100N」，函数却从默认 500 起算，再被「冲击」关键词 ×2
      → 报出 1000N，把真实载荷放大 10 倍（实测 bug）。
    修复：先扫数字+单位，命中即作为【额定/工作载荷】基准，关键词只用于
      给"动载系数"，绝不再改动用户给出的绝对值。

    支持写法（大小写/中英文）：
      100N / 100 N / 100牛顿 / 0.1kN / 100千牛
      10kg / 10 kg / 10公斤 / 10千克 / 1t / 1吨
      220lbf / 220磅

    Returns:
        (value_n, matched_text) —— 未识别到则 (None, None)
    """
    import re as _re
    s = str(text or "")
    # 单位 → N 的换算系数；长单位排前面，避免 "kn" 被 "n" 抢先匹配
    # ── 【P1 修复·量纲误读】排除力矩/能量/应力单位 ──────────────────────
    # 原缺陷：`20N.m`（扭矩）会被 "n" 模式命中并当成 20N 的【力】载荷，
    #   扭矩被静默降维成力，载荷量级与物理含义全错；
    #   同理 20N·m / 50 N*m / 100N/mm² 也一样被误读。
    # 修复：匹配到数值后，检查其后紧邻的单位串是否含力矩/能量/压强标记，
    #   命中则【跳过该次命中】（不把它当载荷）。
    _NEGATIVE_AFTER = _re.compile(
        r"^\s*(?:[·*x×.]?\s*(?:m|mm|cm|m2|mm2|米|毫米)|/\s*(?:mm2|mm²|m2|米))",
        flags=_re.IGNORECASE)
    # ── 【2026-11-12 修复·BUG-6】公式符号不得当成单位 ────────────────────
    # 现场（减速器任务 20261111_224045_56A62E32）：
    #   confirm-load "按 3kW / 1000rpm（扭矩 T=9550×3/1000=28.65 N·m；
    #                  小齿轮 d1=50mm 切向力 Ft=2T/d1=1146 N）"
    #   → 解析出 19613.3 N（= 2 × 9806.65，正好是 **2 吨**）。
    #   与 3kW 工况完全对不上（差了 17 倍），须改写成 "1146N（...）" 才对。
    #
    # 根因：吨的模式 `(\d+)\s*(?:t|吨)` 里的 `t` 是**大小写不敏感**的，
    #   于是工程公式里最常见的符号 `2T`（2 倍扭矩）、`1t`（时间变量）、
    #   `3T`（3 倍转矩）全被当成"吨"。这类误读极其危险：
    #   它把 1146N 的真实切向力替换成 19613N（≈2000kgf），
    #   后续所有强度校核都按错量级算，报告看起来还很"专业"。
    #
    # 修复（两道闸）：
    #   ① 吨单位必须严格小写 `t`，且后面不能紧跟 `/`、`*`、`·`、`=`、字母
    #      —— 这些符号说明它是公式里的变量而不是单位；
    #   ② 逐条命中后再做「公式语境」排除：命中位置前后若出现 `=`、`/`、`×`、
    #      `*`、`d`、`D` 等运算/符号特征，或命中串是"数字+单字母且该字母在
    #      同一段里作为变量出现过"，则丢弃该命中。
    _TON_PAT = r"(\d+(?:\.\d+)?)\s*(?:(?-i:t)|吨)(?![a-z0-9/\*·×=\u4e00-\u9fa5])"
    # 公式语境：命中串紧邻的前/后一段里出现运算符号，或命中串形如 "2T" 这种
    # "数字+大写单字母"（工程里 T=扭矩、t=时间、F=力），一律不认。
    _FORMULA_AROUND = _re.compile(r"[=/×*·+\-]")
    _PATTERNS = (
        (r"(\d+(?:\.\d+)?)\s*(?:kn|千牛)", 1000.0),
        (r"(\d+(?:\.\d+)?)\s*(?:kgf|千克力|公斤力)", 9.80665),
        (r"(\d+(?:\.\d+)?)\s*(?:lbf|磅)", 4.4482216152605),
        # (?![a-z0-9]) 保证 "n" 后面不是字母/数字；但 ".m" 这类符号需另行排除
        (r"(\d+(?:\.\d+)?)\s*(?:n|牛顿)(?![a-z0-9])", 1.0),
        (r"(\d+(?:\.\d+)?)\s*(?:kg|公斤|千克)", 9.80665),
        (_TON_PAT, 9806.65),
    )
    best = None
    for pat, k in _PATTERNS:
        for m in _re.finditer(pat, s, flags=_re.IGNORECASE):
            # 量纲排除：紧邻其后若出现力矩/压强记号，则不是纯力载荷
            if _NEGATIVE_AFTER.match(s[m.end():m.end() + 6]):
                continue
            # ── 【BUG-6】公式语境排除：**只对"吨"生效** ────────────────────
            # 为什么只对吨：只有 "t/T" 在工程文本里有双重身份
            #   （吨 = 单位；T/t = 扭矩/时间的变量符号），`2T` 才会被误读成 2 吨。
            #   N / kN / kg / lbf 没有这种歧义，不该被"前面是 = 就丢"的规则
            #   误伤 —— 实测 `力=1146N`、`Ft=2T/d1=1146 N` 里的 1146N 正是
            #   【结果值】，丢它等于把唯一正确的答案扔了（修复时踩过这个坑）。
            if k == 9806.65:
                _unit = _re.sub(r"^[\d.\s]+", "", m.group(0)).strip()
                _unit = _unit.strip("（）()，,。.；;、：: \t")
                if _unit in ("t", "T", "吨", ""):
                    _ctx = s[max(0, m.start() - 8):m.end() + 8]
                    _sym_before = s[max(0, m.start() - 1):m.start()]
                    # 数字紧跟大写字母 + 上下文有运算符 → 扭矩变量，不是吨
                    if (m.group(0).strip()[-1:].isupper()
                            and _FORMULA_AROUND.search(_ctx)):
                        continue
                    if _sym_before in ("=", "/", "×", "*", "·", "+", "-"):
                        continue
                    # 后面紧跟 "/" 或字母（如 "2t/d1"、"2t·m"）→ 变量
                    if s[m.end():m.end() + 1] in ("/", "*", "·", "×"):
                        continue
            try:
                v = float(m.group(1)) * k
            except Exception:
                continue
            if v <= 0:
                continue
            # 取【最靠前】的一次命中作为额定载荷（用户通常先写主要工况）
            if best is None or m.start() < best[2]:
                best = (v, m.group(0).strip(), m.start())
    if best is None:
        return None, None
    return best[0], best[1]


def _extract_mass_kg(text):
    """【BUG-09 新增】从用户输入中提取【被设计对象自身】的质量（kg）。

    为什么需要它：载荷估算在用户没写载荷时只能靠关键词分档（默认 500N），
    对小尺度对象严重失真 —— 650g 的小车被估成 500N（≈76 倍自重），
    于是零件被强行加厚，越做越重，与"要跑得快"直接冲突。

    有了"自重"这一手信息，额定载荷就可以按自重推导（再乘动载系数），
    比固定基准值贴近现实得多；但仍会标注为估算值、要求 confirm-load 复核。

    支持写法：650g / 650 g / 0.65kg / 650克 / 1.2公斤 / 约650g / 650g左右
    Returns:
        float | None —— 识别不到返回 None（绝不瞎猜）
    """
    import re as _re
    s = str(text or "")
    # 先找 kg（含"公斤/千克"），再找 g；kg 优先避免 "0.65kg" 被 g 模式截成 "65"
    _PATTERNS = (
        (r"(\d+(?:\.\d+)?)\s*(?:kg|公斤|千克|KG|Kg)(?![a-z])", 1.0),
        (r"(\d+(?:\.\d+)?)\s*(?:g|克|G)(?![a-z])", 0.001),
    )
    for pat, k in _PATTERNS:
        m = _re.search(pat, s)
        if not m:
            continue
        try:
            v = float(m.group(1)) * k
        except Exception:
            continue
        # 合理性闸门：0.001kg(1g) ~ 100t。超出范围说明误读了别的数字
        # （例如把"300mm"里的 300 当克、"150N"的 150 当克）。
        if 0.001 <= v <= 100000.0:
            return v
    return None


#: 加工工艺 → 相对【工件重力】的典型载荷放大系数（工程经验量级）。
#: 用途：任务只写「工件 5kg、钻孔加工」时，门禁不应停在 5kg×g≈49N，
#:   而要反映"钻削轴向力远大于重力"这一事实（实测 5kg 钢件钻削可达 1~2kN）。
#: 取值刻意保守（宁可略低，也要让 confirm-load 去修正）：
#:   钻孔/铣削 30、车削 15、冲压 40、夹紧 20、起重/搬运 3。
_PROCESS_LOAD_FACTORS = (
    (("钻孔", "钻削", "drill", "镗孔", "铰孔"), 30.0),
    (("铣削", "milling"), 25.0),          # 不用单字"铣"：会误命中"铣床型号"等无关串无妨，但"铣削"更准
    (("车削", "车床", "turning"), 15.0),  # ⚠️ 不能用单字"车"：实测"轨迹小车/小车"会被判成车削工艺，
                                          #    把 650g 小车的载荷从 6.4N 抬到 95.6N（15 倍虚高）。
    (("冲压", "冲裁", "stamp"), 40.0),
    (("磨削", "grinding"), 10.0),
    (("夹紧", "clamp", "装夹"), 20.0),
    (("起重", "吊装", "搬运", "lifting"), 3.0),
    (("压装", "压入", "press-fit"), 20.0),
)
_PROCESS_LABELS = {
    30.0: "钻孔/钻削", 25.0: "铣削", 15.0: "车削", 40.0: "冲压",
    10.0: "磨削", 20.0: "夹紧/压装", 3.0: "起重/搬运",
}


def _extract_process_load_factor(text):
    """从任务描述里识别加工工艺，返回相对工件重力的载荷放大系数。

    【BUG-06/08 修复】为什么需要它：
      门禁旧逻辑只在用户【显式写出载荷】时才采信，否则一律用固定基准值
      500N。但真实工程任务常以"工件 5kg + 钻孔"这种【间接但确定】的方式
      给出依据。若仍按 500N 校核，而实际钻削轴向力约 1500N，强度结论会
      系统性偏乐观 —— 这正是转台任务里发生的事。

    Returns:
        float | None —— 未识别到工艺返回 None（不臆造）
    """
    t = str(text or "")
    t = t.lower()
    for kws, k in _PROCESS_LOAD_FACTORS:
        for kw in kws:
            if kw.lower() in t:
                return k
    return None


def _extract_life_years(text):
    """【BUG-02 修复】从用户输入中提取设计寿命（年）。找不到返回 None。"""
    import re as _re
    s = str(text or "")
    m = _re.search(r"(\d+(?:\.\d+)?)\s*(?:年|years?|yrs?)", s, flags=_re.IGNORECASE)
    if m:
        try:
            v = float(m.group(1))
            if 0 < v <= 200:
                return v
        except Exception:
            pass
    # 选项文本兜底
    if "20~30年" in s or "20-30年" in s:
        return 30.0
    if "10年" in s:
        return 10.0
    if "3~5年" in s or "3-5年" in s:
        return 5.0
    if "1年以内" in s:
        return 1.0
    return None


# ══ 【REV08 修复】连续回转件的动作频次必须由转速推导 ═══════════════════════════
# 详见 estimate_mechanics 里 cycles_per_year 那段的长注释。这里只放两个提取器。

def _extract_work_hours_per_year(text):
    """从用户输入里提取【年工作小时数】。找不到就按班制给合理值，绝不返回错量级。

    单班 8h × 250 天 = 2000h；双班 = 4000h；连续生产 = 6000h（留检修）。
    """
    import re as _re
    s = str(text or "")
    # ① 用户直接写了工作小时
    m = _re.search(r"(\d{2,5})\s*(?:小时|h|hours?)\s*/\s*(?:年|year)", s, flags=_re.IGNORECASE)
    if m:
        try:
            v = float(m.group(1))
            if 100 <= v <= 8760:
                return v
        except Exception:
            pass
    # ② 按班制推断
    if any(k in s for k in ["三班", "连续生产", "24/7", "不间断"]):
        return 6000.0
    if any(k in s for k in ["双班", "两班"]):
        return 4000.0
    if any(k in s for k in ["单班", "一班", "8小时"]):
        return 2000.0
    # ③ 什么都没说 → 按最常见的单班制给一个【明确标注为估计】的值
    return 2000.0


def _extract_rpm_for_cycles(text, context=""):
    """从任务/回答里提取【转速 r/min】。提不到返回 None（下游据此留空，不猜）。

    识别顺序：
      ① 明确带单位：1450 r/min、1450rpm、1450 转/分
      ② n1=1450 / 输入转速 1450 / 输出转速 362.5
      ③ 由「电机极数 × 50Hz」推同步转速（1440/1450 这一档最常见）
    注意：这里【不】去算传动比 —— 减速器输出转速不等于输入转速，
      猜错方向会让循环次数也错。拿不准就返回 None。
    """
    import re as _re
    s = str(text or "") + " " + str(context or "")
    # 注意匹配顺序：先匹配【带单位】的写法，再匹配裸数字。
    #   否则 "n2=362.5" 里 n 后的 2 会被 d+ 吃掉，抓出 2 r/min 这种荒谬值。
    pats = [
        r"(\d+(?:\.\d+)?)\s*(?:r\s*/\s*min|rpm|转\s*/\s*分|转每分)",
        r"n[0-9]?\s*[=:：]\s*(\d+(?:\.\d+)?)",
        r"(?:输入|输出|额定|工作)\s*转速\s*[=:：]?\s*(\d+(?:\.\d+)?)",
    ]
    for p in pats:
        m = _re.search(p, s, flags=_re.IGNORECASE)
        if m:
            try:
                v = float(m.group(1))
                if 1.0 <= v <= 100_000.0:
                    return v
            except Exception:
                pass
    # ④ 有电机功率但没给转速：四极电机同步转速常见档
    if _re.search(r"(?:电机|马达|motor)", s, flags=_re.IGNORECASE):
        if any(k in s for k in ["四级", "4极", "四极"]):
            return 1450.0
        if any(k in s for k in ["二级", "2极", "两极"]):
            return 2900.0
        if any(k in s for k in ["六级", "6极", "六极"]):
            return 960.0
    return None


# ══ 【Bug-03/04/05/11 修复】任务类型模板 + 材料推断 ═══════════════════════════
# 原缺陷：
#     （Q1 机构类型=6轴关节臂 / Q2 臂长=大臂300+小臂250 / Q4 末端执行器=夹爪，
#      房间零件范围=大臂/小臂/关节/齿条）。实测做"竞速小车"时 17 题与零件范围
#     语义完全错位，必须人工把 17 题与 4 个房间的零件范围全部改写。
#   · estimate_mechanics 的材料推荐是硬编码关键词链（轻量→6061 铝），
#     完全不读用户 Q13「材料倾向」与 Q14「加工方式」的回答 ——
#     用户明确"3D打印 / PETG+ABS+Nylon"，门禁却回 6061-T6 铝，
#     并把它写进 load_case，进而被 swapi 当成默认材料赋给每个零件。
#
# 修复：按任务关键词选【模板】，模板自带 questions / lite_ids / room_scope；
#      材料推断改为"先读用户回答里的材料与工艺，再退回关键词"。

# 3D 打印常用材料 → physics material_db 的 id（Bug-13/29 同步补齐 material_db）
_PRINT_MATERIALS = {
    "petg": {"id": "PETG", "name": "PETG", "youngs_modulus_mpa": 2000.0,
             "poissons_ratio": 0.37, "yield_strength_mpa": 40.0,
             "uts_mpa": 50.0, "density_kg_m3": 1270.0},
    "pla": {"id": "PLA", "name": "PLA", "youngs_modulus_mpa": 3500.0,
            "poissons_ratio": 0.36, "yield_strength_mpa": 55.0,
            "uts_mpa": 60.0, "density_kg_m3": 1240.0},
    "nylon": {"id": "NYLON_PA12", "name": "Nylon PA12 (SLS/MJF)",
              "youngs_modulus_mpa": 1700.0, "poissons_ratio": 0.39,
              "yield_strength_mpa": 48.0, "uts_mpa": 50.0,
              "density_kg_m3": 1010.0},
    "pa12": {"id": "NYLON_PA12", "name": "Nylon PA12 (SLS/MJF)",
             "youngs_modulus_mpa": 1700.0, "poissons_ratio": 0.39,
             "yield_strength_mpa": 48.0, "uts_mpa": 50.0,
             "density_kg_m3": 1010.0},
    "pa66": {"id": "NYLON_6_6", "name": "Nylon 6/6 (dry)",
             "youngs_modulus_mpa": 2800.0, "poissons_ratio": 0.39,
             "yield_strength_mpa": 80.0, "uts_mpa": 85.0,
             "density_kg_m3": 1140.0},
    "tpu": {"id": "TPU", "name": "TPU (flexible)", "youngs_modulus_mpa": 50.0,
            "poissons_ratio": 0.48, "yield_strength_mpa": 30.0,
            "uts_mpa": 40.0, "density_kg_m3": 1210.0},
    "abs": {"id": "ABS", "name": "ABS Plastic", "youngs_modulus_mpa": 2400.0,
            "poissons_ratio": 0.40, "yield_strength_mpa": 45.0,
            "uts_mpa": 50.0, "density_kg_m3": 1050.0},
    "pc": {"id": "PC_POLYCARBONATE", "name": "Polycarbonate (PC)",
           "youngs_modulus_mpa": 2400.0, "poissons_ratio": 0.37,
           "yield_strength_mpa": 65.0, "uts_mpa": 70.0,
           "density_kg_m3": 1200.0},
    "pom": {"id": "POM", "name": "POM (Delrin)",
            "youngs_modulus_mpa": 3100.0, "poissons_ratio": 0.35,
            "yield_strength_mpa": 70.0, "uts_mpa": 75.0,
            "density_kg_m3": 1410.0},
}

# 工艺关键词 → 是否属于"3D 打印"路线
_PRINT_PROCESS_KW = ("3d打印", "3d 打印", "fdm", "sls", "mjf", "光固化",
                     "sla", "dlp", "增材", "打印件", "打印")


# ── 【Bug-03/05 修复】任务类型模板表 ────────────────────────────────────────
# 每个模板自带：关键词权重 / 背景问题集 / 精简题 id / 房间零件范围。
# 这样"竞速小车"任务拿到的是轮距/轴距/舵机/电机/轮胎题目与车架/车轮零件范围，
# 而不是机械臂的"大臂/小臂/夹爪"。未命中任何模板 → generic（沿用通用问题）。
TASK_TYPE_TEMPLATES = {
    "vehicle": {
        "label": "轮式车辆 / 小车",
        "keywords": (
            ("竞速小车", 5), ("小车", 4), ("赛车", 4), ("车辆", 3), ("车架", 3),
            ("阿克曼", 5), ("转向节", 4), ("舵机", 3), ("轮距", 5), ("轴距", 5),
            ("轮胎", 4), ("车轮", 4), ("差速", 4), ("悬挂", 3), ("悬架", 3),
            ("底盘", 3), ("四轮", 4), ("前轮", 3), ("后轮", 3), ("赛道", 2),
            ("vehicle", 3), ("car", 2), ("wheel", 2), ("ackermann", 4),
        ),
        "questions": [
            {"id": "mech_type", "group": "A 结构形态", "title": "车辆/机构类型",
             "hint": "几轮？什么转向与驱动形式？",
             "options": ["阿克曼转向4轮", "差速转向(左右轮速差)", "履带式",
                         "三轮/倒三轮", "四轮独立转向", "其他(请说明)"],
             "mech": True},
            {"id": "arm_lengths", "group": "A 结构形态", "title": "整车尺寸与轴距轮距",
             "hint": "长×宽×高、轴距、轮距，带单位（如 长300×宽180×高120，轴距200 轮距150）",
             "options": ["你决定", "其他(请说明)"],
             "mech": True},
            {"id": "base_form", "group": "A 结构形态", "title": "车架形式",
             "hint": "底板/骨架/管架？材料与层数？",
             "options": ["单片底板", "底板+横梁骨架", "双层板", "管架/桁架",
                         "一体成型车身", "你决定"],
             "mech": True},
            {"id": "end_effector", "group": "A 结构形态", "title": "功能附件与安装",
             "hint": "摄像头/传感器/电池仓/电机座的安装要求",
             "options": ["前置摄像头座", "电池仓", "电机座", "云台/传感器支架",
                         "暂无(仅作结构验证)", "你决定"],
             "mech": True},
            {"id": "envelope", "group": "A 结构形态", "title": "赛道约束与包络",
             "hint": "赛道尺寸/窄段/限高，以及整车外形上限",
             "options": ["无严格限制", "你决定", "其他(请说明)"],
             "mech": True},
            {"id": "load_magnitude", "group": "B 工况载荷", "title": "整车重量与载荷",
             "hint": "整车目标重量(含电池) / 碰撞冲击载荷（N 或 kg，注明单位）",
             "options": ["你决定", "其他(请说明)"],
             "mech": True},
            {"id": "load_type", "group": "B 工况载荷", "title": "负载类型",
             "hint": "动载荷性质，直接影响安全系数与疲劳校核",
             "options": ["静态保持", "平稳行驶", "频繁启停/冲击", "过弯侧向力",
                         "振动环境", "你决定"],
             "mech": True},
            {"id": "environment", "group": "B 工况载荷", "title": "使用场合",
             "hint": "环境条件决定材料与防护等级",
             "options": ["普通室内赛道", "户外(日晒雨淋)", "潮湿/水坑", "高温(>150℃)",
                         "低温(<-20℃)", "粉尘环境", "你决定"],
             "mech": True},
            {"id": "lifespan", "group": "B 工况载荷", "title": "设计寿命",
             "hint": "目标使用寿命（年）或跑动圈数",
             "options": ["1年以内(短周期)", "3~5年", "10年", "20~30年(长期)", "你决定"],
             "mech": True},
            {"id": "drive", "group": "C 驱动与运行", "title": "驱动方式",
             "hint": "动力来源与传动形式",
             "options": ["后轮双无刷电机+减速箱直驱", "单电机+传动轴", "有刷电机+齿轮箱",
                         "步进电机", "舵机驱动", "手动", "你决定"],
             "mech": False},
            {"id": "duty", "group": "C 驱动与运行", "title": "工作制度",
             "hint": "运行频率与占空比",
             "options": ["连续运行(24/7)", "间歇运行(单圈数分钟)", "偶尔使用",
                         "单次动作", "你决定"],
             "mech": False},
            {"id": "precision", "group": "C 驱动与运行", "title": "精度要求",
             "hint": "转向精度/直线度，决定配合公差与加工等级",
             "options": ["一般(±1mm)", "较高(转向±0.5°、直线偏差<20mm/5m)",
                         "精密(±0.01mm)", "无要求(仅结构验证)", "你决定"],
             "mech": False},
            {"id": "material_pref", "group": "D 制造条件", "title": "材料倾向",
             "hint": "材料偏好或限制（可指定不同零件用不同材料）",
             "options": ["PETG", "PLA", "ABS", "Nylon/PA12", "TPU",
                         "碳纤维/玻纤增强", "Q235碳钢", "6061-T6铝",
                         "无偏好(由你选)", "你决定"],
             "mech": False},
            {"id": "manufacturing", "group": "D 制造条件", "title": "加工方式",
             "hint": "打算怎么造，影响结构工艺性",
             "options": ["3D打印(FDM)", "3D打印(SLS/MJF)", "数控加工(CNC)",
                         "激光切割+组装", "外购标准件为主", "你决定"],
             "mech": False},
            {"id": "budget", "group": "D 制造条件", "title": "成本/重量倾向",
             "hint": "在成本、重量、强度之间的取舍",
             "options": ["成本优先(经济方案)", "重量优先(轻量化)",
                         "强度/可靠性优先", "均衡", "你决定"],
             "mech": False},
            {"id": "special", "group": "E 特殊要求", "title": "特殊要求",
             "hint": "抗跌落/防水/防尘/竞赛规则等硬性要求",
             "options": ["无特殊要求", "抗跌落", "防水防尘(IP等级)",
                         "需符合竞赛规则", "需符合某国标", "你决定"],
             "mech": False},
            {"id": "open_extra", "group": "Z 开放补充", "title": "其他补充（开放式）",
             "hint": "以上没覆盖到的任何要求、约束、参考案例或偏好，请自由填写；"
                     "没有可写「无」",
             "options": [], "mech": False, "open": True},
        ],
        "lite_ids": ("mech_type", "arm_lengths", "load_magnitude",
                     "load_type", "open_extra"),
        "room_scope": {
            "structural": "车架底板、横梁、悬架臂、舵机连杆、电池仓等结构件",
            "transmission": "车轮、车轴、电机座、减速齿轮、小齿轮、转向节、轴承座等传动件",
            "housing": "底壳、上罩、摄像头座、电池托架、横梁护罩等壳体/外观件",
            "support": "转向支撑座、舵机支架、加强筋等辅助支撑件",
            "assembly": "总装以上全部零件 + 干涉检查 + 整体验证",
            "drafting": "对总装体出工程图（三视图+标注+DWG/PDF）",
            "spring": "悬挂弹簧等弹性元件",
            "thermal": "电机/电调散热件",
            "corrosion": "防腐蚀处理件",
        },
    },
    "robot_arm": {
        "label": "机械臂 / 关节机器人",
        "keywords": (
            ("机械臂", 5), ("机器人", 4), ("关节臂", 5), ("大臂", 5), ("小臂", 5),
            ("夹爪", 4), ("末端执行器", 4), ("云台", 3), ("直角坐标", 3),
            ("臂长", 5), ("法兰盘", 3), ("六轴", 4), ("robot arm", 5),
        ),
        "questions": None,
        "lite_ids": ("mech_type", "arm_lengths", "load_magnitude",
                     "load_type", "open_extra"),
        "room_scope": {
            "structural": "大臂、小臂、连杆、立柱、横梁等臂部/骨架结构件",
            "transmission": "关节、齿轮、齿条、轴、轴承座、电机座、联轴器等传动件",
            "housing": "底座、外壳、护罩、机架、安装板等支撑/壳体件",
            "assembly": "总装以上全部零件 + 干涉检查 + 整体验证",
            "drafting": "对总装体出工程图（三视图+标注+DWG/PDF）",
            "support": "轴承座、支撑架等辅助支撑件",
            "spring": "弹簧等弹性元件",
            "thermal": "耐热/隔热部件",
            "corrosion": "防腐处理件",
        },
    },
    "transmission": {
        "label": "传动机构 / 减速器",
        "keywords": (
            ("减速器", 5), ("减速机", 5), ("齿轮箱", 5), ("传动", 3),
            ("行星", 4), ("蜗轮", 4), ("蜗杆", 4), ("同步带", 3), ("链传动", 3),
            ("齿轮", 3), ("齿条", 3), ("联轴器", 3), ("gearbox", 4),
        ),
        "questions": None,
        "lite_ids": ("mech_type", "arm_lengths", "load_magnitude",
                     "load_type", "open_extra"),
        "room_scope": {
            "structural": "箱体、端盖、支座、安装底板等结构件",
            "transmission": "各级齿轮、轴、键、轴承、联轴器、齿条等传动件",
            "housing": "箱体、外壳、护罩、油封盖等壳体件",
            "assembly": "总装以上全部零件 + 干涉检查 + 整体验证",
            "drafting": "对总装体出工程图（三视图+标注+DWG/PDF）",
            "support": "轴承座、支撑架等辅助支撑件",
            "spring": "弹簧等弹性元件",
            "thermal": "散热/耐热部件",
            "corrosion": "防腐处理件",
        },
    },
    "generic": {
        "label": "通用机械结构",
        "keywords": (),
        "questions": None,
        "lite_ids": ("mech_type", "arm_lengths", "load_magnitude",
                     "load_type", "open_extra"),
        "room_scope": None,   # None = 用原 _room_parts_scope 的通用表
    },
}


def task_template(task, context=None):
    """取当前任务对应的模板（未命中返回 generic 模板）。"""
    key = detect_task_type(task, context)
    return key, TASK_TYPE_TEMPLATES.get(key) or TASK_TYPE_TEMPLATES["generic"]


def resolve_depth(context_text):
    """从用户对第0题的回答里判断"参数需求强度"。

    返回 "full"（强需求：题数区间 10~50）或 "lite"（弱需求：5~10）。
    判定规则（从严到宽）：
      1) 显式出现"强需求"字样 → full
      2) 显式出现"不强/精简"字样 → lite
      3) 其余（含未答/含糊）→ 默认 lite（宁可少问，可随时补问；
         门禁给出的默认值都会在零件参数表中标注，供后续复核）
    """
    t = str(context_text or "")
    if "强需求" in t or "严格校核" in t:
        return "full"
    if "不强" in t or "精简" in t:
        return "lite"
    return "lite"



# ── 【题库已删除】问题不再由代码预先枚举 ──────────────────────────────────
#
# 历史：这里原本是一张 17 题的固定题库（QUESTION_SPEC），门禁按它的长度
#   算出"要问几题"，于是模型照字面把整张表一股脑问完 —— 与"分析到哪
#   问到哪"直接冲突。用户明确要求："把那个 17 题题库找出来，删了"。
#
# 现在：问题由【总计子代理】在十阶段分析中现场生成，门禁只做三件事：
#   ① 校验题数落在区间内（强 10~50 / 弱 5~10）；
#   ② 校验每题都挂在已推进的阶段上、且写了理由（mode2_flow.record_question）；
#   ③ 校验真的用 ask_user_question 问了（而不是在正文里自问自答）。
#
# 没有任何"标准题面"可以照抄 —— 想提问就必须先分析。




def _room_parts_scope(task, context=None):
    """根据任务给每个房间划分明确的零件范围（防止小屋越界做别的房间的活）。

    【Bug-05 修复】原实现是硬编码的机械臂口径（大臂/小臂/关节/齿条），
    做竞速小车时 4 个房间的零件范围全部语义错位，必须人工改写。
    现在按任务类型模板取零件范围；车辆任务得到
    车架底板/车轮/车轴/舵机连杆/底壳/上罩…，不再是"大臂/小臂"。
    """
    _key, tpl = task_template(task, context)
    scope = tpl.get("room_scope")
    if isinstance(scope, dict):
        # 补齐模板未覆盖的房间类型（用通用表兜底）
        merged = dict(_GENERIC_ROOM_SCOPE)
        merged.update(scope)
        return merged
    return dict(_GENERIC_ROOM_SCOPE)


# 通用（机械臂/其它）房间零件范围 —— 模板未覆盖时的兜底表
_GENERIC_ROOM_SCOPE = {
    "structural": "大臂、小臂、连杆、立柱、横梁等臂部/骨架结构件",
    "transmission": "关节、齿轮、齿条、轴、轴承座、电机座、联轴器等传动件",
    "housing": "底座、外壳、护罩、机架、安装板等支撑/壳体件",
    "assembly": "总装以上全部零件 + 干涉检查 + 整体验证",
    "drafting": "对总装体出工程图（三视图+标注+DWG/PDF）",
    "support": "轴承座、支撑架等辅助支撑件",
    "spring": "弹簧等弹性元件",
    "thermal": "耐热/隔热部件",
    "corrosion": "防腐处理件",
}


def _default_rooms():
    return [("结构件","structural"),("传动机构","transmission"),
            ("壳体机架","housing"),("总装与验证","assembly"),("工程图输出","drafting")]

def generate_subagent_config(choice, parallel_mode, task, context=None):
    t = (task + " " + (context or "")).lower()
    rooms = list(_default_rooms())
    if any(k in t for k in ["轴承","支撑","bearing","support"]):
        rooms.append(("支撑结构","support"))
    if any(k in t for k in ["弹簧","spring","弹性"]):
        rooms.append(("弹性元件","spring"))
    if any(k in t for k in ["高温","heat"]):
        rooms.append(("耐热部件","thermal"))
    if any(k in t for k in ["腐蚀","corrosion","锈蚀"]):
        rooms.append(("防腐处理","corrosion"))
    # ══ 【Bug-08 修复】A 模式（完全自主）的确认协议必须显式声明 ═══════════
    # 台账待观察项：A 模式 ask_user_at=[]，但没人说清"是否彻底跳过确认"，
    #   以及 mode_gate 的 confirm-part 在 A 模式下是否仍被强制调用导致卡住。
    # 明确规则（代码即契约）：
    #   · A 模式【不要求】逐零件人工确认 —— 小屋可直接建模；
    #   · confirm-part 授权令牌【仅 C 模式强制】，A/B 模式下 params_confirmed
    #     不校验令牌（避免 A 模式被令牌机制卡死）；
    #   · 但【参数表仍必须输出】并写入报告，供用户事后复核（自主 ≠ 无据）。
    strategies = {
        "A": {"parallel": True, "ask_user_at": [], "detail_level": "full",
              "confirmation_required": False,
              "confirm_part_token_required": False,
              "note": ("完全自主：小屋可直接建模，无需逐零件人工确认；"
                       "但必须在报告里输出带量化设计依据的【零件参数表】。")},
        "B": {"parallel": True, "ask_user_at": ["material_selection"],
              "detail_level": "key_points",
              "confirmation_required": False,
              "confirm_part_token_required": False,
              "note": ("部分自主：关键节点（材料选择）询问，其余自主；"
                       "同样需输出零件参数表。")},
        "C": {"parallel": False, "ask_user_at": ["every_part"], "detail_level": "every_step",
              "confirmation_required": True,
              "confirm_part_token_required": True,
              "confirmation_protocol": CONFIRMATION_PROTOCOL_C,
              "note": ("步步确认：每个零件必须单独向用户提问并取得授权令牌"
                       "（mode_gate.py confirm-part）后才能上报 params_confirmed。")},
    }
    # 【用户明确要求：不要回退】C 模式 + 并行策略 D 必须被尊重，不得自动降级为 E。
    # 旧版（B3）认为"C 要逐零件阻塞确认"与"并行多小屋"冲突，于是强制改成 sequential。
    # 但实际机制已经支持该组合：
    #   · 每个小屋的提问彼此独立，各自持有自己的 pendingId
    #   · 前端选项卡按 seq 排队，用户逐个作答即可（不存在"无法串行提问"）
    #   · SW 使用权由 mode_gate 的 FIFO 进程级锁自动排队，不会互抢
    # 因此这里只按用户原始选择设置策略，不做任何隐式改写。
    if parallel_mode == "sequential":
        strategies[choice]["parallel"] = False
    result = {"rooms": rooms, "strategy": strategies[choice],
              "parallel_mode": parallel_mode, "total_rooms": len(rooms),
              # ══ 【Bug-19 修复】小屋重试上限（防止单零件卡死拖住整波）══════
              # 台账现象：结构件房间某零件反复失败重试，room-status 仍是 running，
              #   没有"失败 N 次就跳过/降级/上报"的策略，单个零件卡死会拖住整波，
              #   波 1 永远无法 room-end → 总装/出图全部卡住。
              # 明确策略（写进小屋 prompt，可被代码检查）：
              #   · 单零件最多重试 3 次（retry_limit_per_part）；
              #   · 超过后：① 跳过该零件继续下一个；② 或降级为简化几何；
              #             ③ 必须 room-report <房间> failed '<零件名> 重试3次失败'；
              #   · 房间级软超时 room_timeout_min：超过后必须上报 failed 交主对话决策，
              #     由主对话决定 room-fail 回退还是换新小屋重做。
              "retry_policy": {
                  "retry_limit_per_part": 3,
                  "on_exceed": ["跳过该零件并 room-report failed",
                                "降级为简化几何（如圆角代替复杂曲面）",
                                "上报主对话请求人工介入"],
                  "room_timeout_min": 45,
                  "note": ("【Bug-19】单零件重试上限 3 次；房间软超时 45 分钟。"
                           "超限必须 room-report failed 并交主对话决策，"
                           "禁止无限重试拖死整波。"),
              }}
    return result

def _sync_mode_gate(choice, parallel_mode):
    """把门禁状态同步到 mode_gate.py（模式 + 并行策略）。

    ── 【Bug1 修复】原实现只调 declare 2，【完全丢掉了 parallel_mode 参数】──
    后果：select 返回 parallel 后 mode_state.json 里 parallel_mode 恒为 None，
      sw-status 只能实时读 workflow_state 推断 → 两个文件口径不一致，
      锁判定（_lock_needed / _detect_gate_room / --room 强制）随之不稳。
    修复：declare 之后显式调用 set-parallel-mode，把 D/E 落盘为权威值。
    """
    _cnw = 0x08000000 if sys.platform == "win32" else 0
    try:
        import subprocess as _sp
        _sp.run([sys.executable, MODE_GATE_PATH, "declare", "2"],
                capture_output=True, text=True, encoding="utf-8",
                timeout=15, creationflags=_cnw)
    except Exception:
        pass
    # ── 【Bug1 修复】并行策略落盘（D→parallel / E→sequential）──
    if parallel_mode:
        _strict = PARALLEL_CHOICES.get(parallel_mode, {}).get("mode", parallel_mode)
        try:
            import subprocess as _sp
            _sp.run([sys.executable, MODE_GATE_PATH, "set-parallel-mode", str(_strict)],
                    capture_output=True, text=True, encoding="utf-8",
                    timeout=15, creationflags=_cnw)
        except Exception:
            pass

def _reset_mode_rooms():
    """【bug5修复】新任务开始时清空上一任务的房间残留。

    否则 mode_state.json 里旧任务的 ended_at 会让 _get_done_rooms() 把旧房间
    误判为已完成，select 直接返回 finished=true 但实际一个房间都没创建。
    """
    try:
        import subprocess as _sp
        _sp.run([sys.executable, MODE_GATE_PATH, "rooms-reset"],
                capture_output=True, text=True, encoding="utf-8", timeout=15,
                creationflags=0x08000000 if sys.platform == "win32" else 0)
    except Exception:
        pass


# ══ 【残留检测】子对话残留体检（开始前 / 结束前各跑一次）═══════════════════
#
# 【用户要求 · 本次新增】"上个对话的小屋还是有东西留下来干扰这个新的对话。
#   加个检测：在开始之前和结束之前，都要自己测一场是否有子对话在项目栏中的。"
#
# ── 为什么必须做（测试部 Bug#1 / Bug#6 的同源根因）──────────────────────
#   上一轮对话残留的 mode_state（房间/subagent）与 workflow_state
#   （step=user_selected）会跨对话存活，造成：
#     · 新任务 init 被 IN_PROGRESS 拦截，无法重开门禁（Bug#1）；
#     · select 把上一轮的 ended_at 误判为本轮完成 → 假 finished（Bug#6）；
#     · whoami 拿到上一波的死 subagent_id → 提问投递给死会话（Bug#5）。
#
# ── 设计原则 ───────────────────────────────────────────────────────────
#   · 【开始前】init 调用：auto_clean=True —— 残留会直接挡住新任务，
#     必须自动清掉才能开工（用户已确认"自动清理，仅打印日志"）。
#   · 【结束前】归档前调用：auto_clean=False —— 此时只做体检与报告，
#     若有活着的房间则明确拒绝归档（防止"还有子对话在跑就宣告完成"）。
#   · 一律【不杀活着的子代理】；force 仅由用户显式要求时使用。
def _residue_check(auto_clean=False, force=False):
    """调用 mode_gate.py residue-check，返回其 JSON 结果（失败时给降级结果）。"""
    if not os.path.exists(MODE_GATE_PATH):
        return {"ok": False, "error": "mode_gate.py 缺失：%s" % MODE_GATE_PATH,
                "has_residue": False, "alive": [], "counts": {}}
    args = [sys.executable, MODE_GATE_PATH, "residue-check"]
    if auto_clean:
        args.append("--clean")
    if force:
        args.append("--force")
    try:
        import subprocess as _sp
        out = _sp.run(args, capture_output=True, text=True, encoding="utf-8",
                      timeout=30,
                      creationflags=0x08000000 if sys.platform == "win32" else 0)
        try:
            return json.loads(out.stdout or "{}")
        except Exception:
            return {"ok": False,
                    "error": "residue-check 输出非 JSON（exit=%s）：%s" % (
                        out.returncode, (out.stderr or out.stdout or "").strip()[:300]),
                    "has_residue": False, "alive": [], "counts": {}}
    except Exception as e:
        return {"ok": False, "error": "residue-check 调用失败: %r" % (e,),
                "has_residue": False, "alive": [], "counts": {}}


def _image_ref_hint(task_desc, state=None):
    """任务描述引用了图片（"如图所示"）时给出索取附件的提示（观察点 7）。

    ── 为什么需要 ──────────────────────────────────────────────────────
    实测（2026-10-03）：用户任务写「比赛路线如图所示」，但对话中并没有图片
    附件。门禁当时**毫无提示**，主对话也没主动索取，于是设计按默认赛道进行，
    出图后才发现与真实比赛场地不符 —— 属于"信息缺失未被暴露"造成的返工。

    本函数只做**关键词探测并返回提示**，不阻断流程、不猜测内容：
    是否真的有附件、要不要继续，由主对话向用户确认。

    Args:
        task_desc: 任务描述原文。
        state: 可选的门禁状态（保留参数位，便于将来接入附件清单）。
    Returns:
        dict，含 ok / hint / keywords / advice；未命中时为 {"ok": False}。
    """
    _ = state  # 目前无需读状态；保留参数以兼容后续扩展
    _t = str(task_desc or "")
    if not _t:
        return {"ok": False}
    _KEYWORDS = ["如图所示", "如下图所示", "见图", "见附图", "见附件", "如下图",
                 "参考图", "上图", "下图", "附图", "图纸见", "照片见",
                 "see image", "see the image", "as shown", "see figure",
                 "attached image", "refer to the image"]
    _hit = [k for k in _KEYWORDS if k in _t]
    if not _hit:
        return {"ok": False}
    return {
        "ok": True,
        "keywords": _hit,
        "hint": ("任务描述引用了图片（命中：%s），但【无法从文本确认】对话里"
                 "是否真的带了图片附件。" % "、".join(_hit[:3])),
        "advice": ("请在发【第 0 题】之前先向用户确认并索取图片："
                   "若用户尚未上传，明确请他补发；"
                   "若只是口头引用而确实没有图，请让用户确认可以按默认/通用尺寸设计。"
                   "⚠️ 不要自行假设图片内容 —— 基于臆测的赛道/结构会让后续全部设计返工。"),
        "blocking": False,
    }


def _mode_confirm_message(task_desc, state=None):
    r"""【模式二新流程】第一步的题面：确认模式 + 并行策略 + 是否 AI 自主。

    ══ 为什么必须有这一步（用户需求原文）════════════════════════════════════
    用户要求：
      「第一步是变成 AI 在收到用户指令的时候，流程大概变为确认模式
        （模式二：大型机械组装），先问是并行还是单行，问是是否为 AI 自主设计
        （即前期三大问题中的后俩个问题），然后确认之后，直接开一个子代理
        去通过这个步骤（称为总计子代理）」

    也就是说：**原流程的"第一步"（多子代理并行建零件）及其后面全部后移一位**，
    新的第一步就是本函数返回的内容 —— 确认模式 + 固定两问。

    ⚠️ 历史教训：本模块曾只把"题数校验"接进 provide_context，却**没有改 init**
    —— 于是 init 仍返回"第 0 题参数需求强度"，用户看到的行为与改造前完全一样
    （实测反馈："问需求也是和之前的一模一样"）。因此这里必须是 init 的返回内容。
    """
    nl = chr(10)
    return nl.join([
        "=== 设计任务确认（第 1 步 / 共 3 步：模式与策略）===",
        "任务描述: %s" % (task_desc or ""),
        "",
        "【模式确认】",
        "  本次按【模式二 · 大型复杂器械/多零件装配体】流程执行：",
        "  主对话（大屋）编排多个子代理（小屋），每个小屋独立建模；",
        "  先走工程分析（engineering_analysis_step），再按结论登记本轮子代理编制。",
        "  （零件数量不再固定为 3 个 —— 由工程分析结论决定。）",
        "",
        "请依次用系统问题询问用户以下【两项固定问题】（题面由代码固定，不可改写）：",
        "  ① 的 ask_user_question 问题 ID 必须为 engineering_startup_parallel。先问 ①，再问 ②。",
        "  ① 并行策略（D / E）",
        "       D = 部分小屋并行（按波次分批启动）",
        "       E = 单小屋串联（一次一个房间，完成后开下一个）",
        "  ② 搭建方式（A / B / C）—— 即『是否 AI 自主设计』",
        "       A = 完全自主搭建（AI 自主决策，按门禁波次调度）",
        "       B = 部分自主搭建（关键节点询问）",
        "       C = 步步确认（每个零件参数表逐件确认后再建模）",
        "",
        "⚠️ 两问分别调用 ask_user_question，收到并行策略答案后再问搭建方式。",
    ])


def _extract_choice_parallel(text):
    r"""从用户对第一步的自由回答里解析出 (搭建方式 A/B/C, 并行策略 D/E)。

    宽松匹配（用户在自然语言里写了 A/D 等字母即可），解析不出就返回 None，
    由调用方决定是"继续（后续 select 再兜底校验）"还是提示。
    注意：**不在此处 fail-closed** —— 真正的强制点在 select 的参数校验，
    这里只做"尽量预填"，避免把流程卡死。
    """
    import re as _re
    t = str(text or "")
    choice = None
    parallel = None
    # 搭建方式：A/B/C（避免误匹配英文单词里的字母，要求独立出现）
    for m in _re.finditer(r"(?:^|[^A-Za-z0-9])([ABCabc])(?![A-Za-z0-9])", t):
        c = m.group(1).upper()
        if c in ("A", "B", "C"):
            choice = c
            break
    # 并行策略：D/E
    for m in _re.finditer(r"(?:^|[^A-Za-z0-9])([DEde])(?![A-Za-z0-9])", t):
        c = m.group(1).upper()
        if c in ("D", "E"):
            parallel = c
            break
    # 中文兜底
    if parallel is None:
        if "并行" in t and "串" not in t:
            parallel = "D"
        elif "串行" in t or "单小屋" in t or "串联" in t:
            parallel = "E"
    if choice is None:
        if "完全自主" in t:
            choice = "A"
        elif "部分自主" in t:
            choice = "B"
        elif "步步确认" in t or "逐件确认" in t:
            choice = "C"
    return choice, parallel


def _ask_depth_question(task_desc):
    r"""第 2 步：强需求 / 弱需求（原第 0 题，但在新流程里排到模式确认之后）。"""
    nl = chr(10)
    return nl.join([
        "=== 设计任务确认（第 2 步 / 共 3 步：参数需求强度）===",
        "任务描述: %s" % (task_desc or ""),
        "",
        "【参数需求强度】本次设计是否需要严格把关参数"
        "（载荷/尺寸/公差/材料都要有据可依）？",
        "  可选：",
        "    · 强需求（详细范围）：需要严格校核，参数要有设计依据",
        "    · 不强（精简范围）：先出大致结构即可，细节由你按经验定",
        "",
        "⚠️ 【2026-12-10 工程分析】本题只决定【设计范围】的详略，**不再决定题数**：",
        "   旧引擎的「强 10~50 / 弱 5~10」题数硬约束已随十阶段引擎一起删除。",
        "   现在的真人澄清由工程分析按【工程输入与审核节点】触发（question→capture）。",
    ])



def detect_task_type(task, context=None):
    """【Bug-03/05 修复】按关键词给任务分类，决定题目模板与房间零件范围。

    Returns: 模板键（"vehicle" / "robot_arm" / "transmission" / "generic"）
    """
    t = ((str(task or "") + " " + str(context or ""))).lower()
    scores = {}
    for key, spec in TASK_TYPE_TEMPLATES.items():
        if key == "generic":
            continue
        s = 0
        for kw, w in spec.get("keywords", ()):
            if kw.lower() in t:
                s += w
        scores[key] = s
    if not scores:
        return "generic"
    best_key, best_score = max(scores.items(), key=lambda kv: kv[1])
    return best_key if best_score > 0 else "generic"


def estimate_mechanics(task, context=None):
    """力学估算（v2 · BUG-01/02/07 修复）。

    ── BUG-01 修复：先读用户数值，再做关键词修正 ─────────────────────────
      额定载荷 load_n 的取值优先级：
        ① 用户输入里【明确写出】的数值（100N / 10kg …）—— 最高优先级
        ② 无明确数值时，才用关键词粗估（默认 500N，大/重型 2000N）
      动载系数 impact_factor 单独记录，只对基准载荷乘【一次】，
      绝不改变"用户给出的额定值"本身。

    ── BUG-07 修复：同时给出 nominal / design 两个口径 ──────────────────
      nominal_load_n ：额定（工作）载荷 —— 与 physics 载荷工况必须一致
      design_load_n  ：设计（等效）载荷 = nominal × impact_factor
      两者一起返回，并由 write_load_case_file() 落盘成 physics 直接可读的
      载荷工况，从根上消除"门禁说 1000N、physics 算 100N"的口径分裂。

    ── BUG-02 修复：输出疲劳/寿命校核所需的工况参数 ─────────────────────
      load_type / design_life_years / cycles_per_year 一并给出，
      供 physics 的 fatigue 模块做 S-N + Miner 累积损伤校核。
    """
    t = (task + " " + (context or "")).lower()
    raw = (task or "") + " " + (context or "")

    # ── 1) 额定载荷：用户数值优先 ──────────────────────────────────────
    user_load, matched = _extract_load_n(raw)
    # ── 【BUG-06 修复】"5kg 工件 + 钻孔"被误当成"用户已给出载荷" ───────────
    # 缺陷（2026-10-30 转台任务实测）：任务写的是「每工位额定工件 5kg、钻孔加工」。
    #   _extract_load_n 把 "5kg" 解析成 49N 并标记为 "用户输入"，
    #   于是既不追问、也不叠加加工力 —— 而钻削轴向力实测约 1500N。
    #   结果：门禁按 49N 校核，比真实值低 30 倍，强度结论完全失真。
    # 修复：若命中的数值【带质量单位】且任务里同时出现加工工艺关键词，
    #   判定这是"工件质量"而非"工作载荷"，改用 质量×g×工艺系数 推导，
    #   并在 load_source 里如实写明口径（仍需 confirm-load 复核）。
    _proc_k_user = _extract_process_load_factor(t)
    _is_mass_hit = bool(matched) and any(
        u in matched for u in ("kg", "公斤", "千克", "t", "吨", "g", "克"))
    # == [A-37 修复] load_is_estimate 必须反映【真实的推导状态】=======
    # 原实现写成 `user_load is None`：只要解析出一个数值就报"不是估算"。
    #   而"工件 5kg × 加工工艺系数 20"这条分支拿到的 user_load 只是【质量】,
    #   真正的额定载荷是推导出来的 —— 却被标记成 load_is_estimate=false，
    #   于是"必须先向用户复核"的强制闸完全不触发。
    # 实测（2026-11-01）：门禁落盘 nominal_load_n=980.665 /
    #   user_load_n=null / load_is_estimate=false，而用户原话是"按额定
    #   100N 口径校核" —— 差 9.8 倍的估算值被当成用户确认值直接下发全流程，
    #   十阶段分析与门禁载荷差 9.8 倍（BUG-PRIME-1）。
    # 现在：只要载荷不是【用户直接给出的工作载荷】，就一律标 estimate。
    _load_is_estimate = (user_load is None)
    if user_load is not None and _is_mass_hit and _proc_k_user:
        _grav_u = float(user_load)          # _extract_load_n 已把质量换成 N
        nominal_load = _grav_u * _proc_k_user
        # 质量 → 载荷 是推导，不是用户给定的工作载荷
        _load_is_estimate = True
        load_source = ("按「工件质量 %s（%.1f N 重力）× %s工艺系数 %.0f」推导"
                       "（%.1f N）—— 质量不是工作载荷，加工力远大于重力；"
                       "请用 confirm-load 复核"
                       % (matched, _grav_u, _PROCESS_LABELS.get(_proc_k_user, "加工"),
                          _proc_k_user, nominal_load))
    elif user_load is not None:
        nominal_load = float(user_load)
        load_source = "用户输入: %s" % (matched or "")
    else:
        _load_is_estimate = True
        # ── 【BUG-09 修复】小尺度对象不再被固定 500N 严重高估 ───────────────
        # 缺陷（2026-10-29 竞速小车实测）：650g 的小车被估成 500N
        #   （≈76 倍自重），动载系数又默认 1.0，寿命默认 30 年 / 20 万次/年。
        #   用户不复核就会按 500N 做强度校核 → 零件被强行加厚加筋，
        #   车又重又慢 —— 与"比赛要快"的目标直接冲突。
        # 修复：在没有用户数值时，优先用【能识别出的自重】推导载荷
        #   （额定载荷取自重的 1 倍，设计载荷再乘动载系数），
        #   并明确标注这是"按自重推导"，仍要求用户复核。
        #   识别不出自重时才退回原来的关键词分档。
        # ── 【BUG-06/08 修复】加工工艺力优先于自重 ───────────────────────
        # 实测（2026-10-30 四工位转台）：任务写明「每工位额定工件 5kg、
        #   钻孔加工」，门禁却取默认 500N；而总计子代理在物理推理阶段算出
        #   钻孔轴向力约 1500N、夹紧力 2000N/侧 —— 门禁值比真实值低 3 倍，
        #   按 500N 校核等于严重低估，强度结论不可信。
        # 根因：旧逻辑只认「显式写的载荷数值」，对「工件质量 + 工艺」这类
        #   间接但确定的依据视而不见，一律退回固定基准值。
        # 修复：先看工艺关键字，按【工件质量 × 工艺系数】推导一个量级正确的
        #   额定载荷，并把口径如实写进 load_source（仍然要求复核）。
        _mass_kg = _extract_mass_kg(raw)
        _proc_k = _extract_process_load_factor(t)
        _proc_label = _PROCESS_LABELS.get(_proc_k)
        if _mass_kg and _mass_kg > 0 and _proc_k:
            _grav = _mass_kg * 9.80665
            nominal_load = _grav * _proc_k
            load_source = ("按「工件 %.3g kg × %s工艺系数 %.0f」推导（%.1f N）；"
                           "比纯自重大，因为加工力远高于重力 —— 请用 confirm-load 复核"
                           % (_mass_kg, _proc_label, _proc_k, nominal_load))
        elif _mass_kg and _mass_kg > 0:
            nominal_load = _mass_kg * 9.80665
            load_source = ("按识别到的自重 %.3g kg 推导（%.1f N）；"
                           "请用 confirm-load 复核" % (_mass_kg, nominal_load))
        elif any(k in t for k in ["大型", "重型", "large"]):
            nominal_load = 2000.0
            load_source = "关键词粗估（大型/重型）"
        elif any(k in t for k in ["小型", "轻型", "微小", "桌面", "small"]):
            # 小尺度（桌面级/模型级）真实载荷常在个位数牛顿量级
            nominal_load = 50.0
            load_source = "关键词粗估（小型/桌面级，50N；请务必复核）"
        else:
            nominal_load = 500.0
            load_source = "默认基准值（用户未给出载荷，请务必复核）"

    # ── 2) 动载系数（只乘一次，不放大用户给的额定值）──────────────────
    if any(k in t for k in ["冲击", "impact", "shock", "频繁启停"]):
        impact_factor, load_type = 2.0, "impact"
    elif any(k in t for k in ["动态", "dynamic", "循环", "疲劳", "往复", "振动"]):
        impact_factor, load_type = 1.3, "cyclic"
    else:
        impact_factor, load_type = 1.0, "static"

    design_load = nominal_load * impact_factor

    # ── 3) 安全系数按负载性质取值（GB/T 3811 工程惯例量级）────────────
    if load_type == "impact":
        sf = 3.0
    elif load_type == "cyclic":
        sf = 2.5
    else:
        sf = 2.0
    if any(k in t for k in ["传动", "齿轮", "轴", "gear"]):
        sf = max(sf, 2.5)
    elif any(k in t for k in ["壳体", "机架", "housing", "frame", "承载", "support", "bearing"]):
        sf = max(sf, 2.5)

    # ── 【观察点 21 修复】FDM 打印件必须计入【各向异性折减】──────────────
    # 原实现的安全系数只按负载性质取（静载 2.0），**完全忽略制造工艺**。
    # 但 FDM 熔融沉积件是各向异性的：层间（Z 向）结合强度显著低于层内
    #   （实测通常只有 50%~80%），而受力方向往往正好跨层。
    # 若仍按各向同性材料的 2.0 判合格，实际零件在层间先开裂 ——
    #   校核结论偏乐观，属于"看起来过了、实际会断"。
    # 修复：识别 FDM 工艺后，把要求的安全系数除以折减系数（等价于把
    #   许用强度乘 0.8）。折减系数显式落盘，便于复核与覆盖。
    _is_fdm = any(k in t for k in
                  ["3d打印", "3D打印", "3d 打印", "fdm", "FDM", "熔融沉积",
                   "打印件", "增材", "pla", "PLA", "petg", "PETG", "abs", "ABS"])
    anisotropy_factor = 0.8 if _is_fdm else 1.0
    sf_base = sf
    if _is_fdm:
        # 除以折减系数即"提高要求的安全系数"；向上取整到 0.5 的倍数便于阅读
        sf = math.ceil((sf / anisotropy_factor) * 2) / 2

    # ── 4) 材料推荐（【Bug-04/11 修复】先读用户回答，再退回关键词）──────
    # 原缺陷：这里是一条硬编码关键词链，"轻量/6061" 命中就给铝，完全不读
    #   用户 Q13「材料倾向」/Q14「加工方式」的回答。实测任务写明
    #   "3D打印 + PETG车架/ABS外壳/Nylon齿轮"，门禁却回 6061-T6 铝，
    #   并把它写进 gate_load_case.json → swapi 再据此给每个零件赋铝。
    # 修复：infer_material() 以【用户显式材料】为最高优先，其次识别 3D 打印
    #   工艺（默认 PETG），最后才退回旧关键词链。material_spec 一并带出，
    #   供 write_load_case_file 直接落盘（不再二次解析）。
    mat, mat_source, material_spec = infer_material(task, context)
    task_type = detect_task_type(task, context)
    task_type_label = (TASK_TYPE_TEMPLATES.get(task_type) or {}).get("label", task_type)

    # ── 5) 疲劳/寿命参数（BUG-02 支撑）────────────────────────────────
    life_years = _extract_life_years(raw)
    if life_years is None:
        # 【BUG-02 一致性】默认寿命必须与 load_case.DEFAULT_ACCEPTANCE 一致（30 年），
        #   否则门禁落盘的工况与 physics 默认口径不同 → 又是一处数值分裂。
        life_years = 30.0
        life_source = "默认 30 年（用户未给出寿命，请复核）"
    else:
        life_source = "用户输入"
    # ══ 【REV08 修复】动作频次必须按【机构类型】区分，不能一律 200000 次/年 ══
    # 现场（减速器任务，review 在 preflight 抓到的 hard 异议）：
    #   cycles_per_year = 200000，n2 = 362.5 r/min
    #   → 200000/(362.5×60) = 9.2 小时/年 → 30 年合计 275.9 小时
    #   而 frame 里写的是「10 年单班 ≈ 20000 h」，**差了两个数量级**。
    #   后果最恶劣：疲劳校核会因为"循环次数太少"而**平凡通过（虚假通过）**，
    #   结论写着"寿命充裕"，实际远超。这比报错危险得多 —— 报错会停，假通过不会。
    #
    # 根因：默认值 200000 次/年 是按【间歇动作机构】（气缸/夹爪/机械臂每次动作算一次）
    #   的口径给的，套到**连续回转**的传动件上直接错两个数量级。
    #
    # 修法：
    #   ① transmission（齿轮/轴/轴承等连续回转件）→ 必须由【转速】推：
    #        cycles/year = n_rpm × 60 × 年工作小时
    #      转速从任务描述/上下文里提取；提不到就【留空并显式标记未知】，
    #      绝不填一个错两个数量级的默认值。留空会让疲劳校核跳过并报"未执行"，
    #      而不是给出一个假的"通过"。
    #   ② 其它机构类型维持原口径（间歇动作，200000 次/年确实是合理量级）。
    _work_hours = _extract_work_hours_per_year(t)   # 单班 2000h / 双班 4000h / 连续 6000h
    _rpm = _extract_rpm_for_cycles(t, context)
    cycles_unknown_reason = None
    if task_type == "transmission":
        if _rpm and _rpm > 0 and _work_hours:
            cycles_per_year = float(round(_rpm * 60.0 * _work_hours))
            duty_note = ("连续回转：转速 %.1f r/min × 60 × 年工作 %.0f h = %.0f 次/年"
                         "（REV08：不再套用间歇机构的 200000 默认值）"
                         % (_rpm, _work_hours, cycles_per_year))
        else:
            # 关键：宁可不给，也不给错。下游 physics 看到 None 会跳过疲劳并报"未执行"。
            cycles_per_year = None
            cycles_unknown_reason = (
                "传动类任务（连续回转）无法从任务/回答中取得%s，"
                "不采用「200000 次/年」这一间歇机构默认值 —— "
                "套用会让疲劳校核平凡通过（虚假通过）。"
                "请补充转速与年工作小时，或由 review 在 3.x 阶段登记缺口。"
                % ("转速" if not _rpm else "年工作小时数"))
            duty_note = cycles_unknown_reason
    elif any(k in t for k in ["连续运行", "24/7"]):
        cycles_per_year = 2_000_000.0
        duty_note = "连续运行(24/7) 估算"
    elif any(k in t for k in ["间歇", "每天数小时"]):
        cycles_per_year = 200_000.0
        duty_note = "间歇运行(每天数小时) 估算"
    elif any(k in t for k in ["偶尔"]):
        cycles_per_year = 20_000.0
        duty_note = "偶尔使用 估算"
    elif any(k in t for k in ["单次动作", "静态保持"]):
        cycles_per_year = 1_000.0
        duty_note = "单次动作/静态保持 估算"
    else:
        cycles_per_year = 200_000.0
        duty_note = "默认按间歇运行估算（请复核）"

    # 【REV08】cycles_per_year 可能是 None（传动件拿不到转速），不能再用 %.0f 硬格式化。
    _cycles_txt = ("%.0f 次/年" % cycles_per_year) if cycles_per_year is not None else "未知（拒绝套用默认值）"
    notes = ("额定载荷来源: %s；动载系数 ×%.1f（%s）；设计寿命 %.0f 年（%s）；"
             "动作频次 %s（%s）"
             % (load_source, impact_factor, load_type, life_years, life_source,
                _cycles_txt, duty_note))

    return {
        # ── 兼容旧字段（字符串形式，供旧文案直接引用）──
        "load_estimate": "%d N" % round(design_load),
        "safety_factor": sf,
        # ── 【观察点 21 修复】把工艺折减如实落盘，便于复核与覆盖 ──────────
        "safety_factor_base": sf_base,
        "process": ("FDM 增材制造" if _is_fdm else "未指定（按各向同性）"),
        "anisotropy_factor": anisotropy_factor,
        "safety_factor_note": (
            ("FDM 各向异性折减系数 %.2f：层间强度按层内的 %.0f%% 计入，"
             "故要求安全系数由 %.1f 提高到 %.1f。"
             % (anisotropy_factor, anisotropy_factor * 100, sf_base, sf))
            if _is_fdm else
            "未识别为 FDM 打印件，按各向同性材料取安全系数 %.1f。" % sf_base),
        "material_recommend": mat,
        "scenario": "通用工业场景",
        "notes": notes,
        # ── BUG-07 新增：机器可读的双口径数值（physics 必须用同名数值）──
        "nominal_load_n": round(nominal_load, 3),
        "design_load_n": round(design_load, 3),
        "impact_factor": impact_factor,
        "load_type": load_type,
        "load_source": load_source,
        "user_load_n": (round(user_load, 3) if user_load is not None else None),
        # ── BUG-02 新增：疲劳/寿命校核输入 ──
        "design_life_years": life_years,
        "cycles_per_year": cycles_per_year,
        # 【REV08】为 None 表示"传动件拿不到转速、拒绝套用间歇默认值"。
        #   physics 的疲劳模块看到它 None 会跳过并报"未执行"，
        #   而不是用一个错两个数量级的值给出"寿命充裕"的假结论。
        "cycles_per_year_unknown": cycles_unknown_reason,
        # ── 【BUG-07】口径警告：粗估时必须让调用方与用户都看得见 ──
        # == [A-37 修复] 用真实推导状态（见上方 _load_is_estimate 的说明）==
        "load_is_estimate": bool(_load_is_estimate),
        "load_estimate_reason": (
            (load_source or "") if _load_is_estimate else "用户直接给出额定载荷"),
        # ── 【Bug-04/11 新增】材料来源与可落盘的完整材料规格 ──
        "material_source": mat_source,
        "material_spec": material_spec,
        # ── 【Bug-03/05 新增】任务类型（决定题目模板与房间零件范围）──
        "task_type": task_type,
        "task_type_label": task_type_label,
        "consistency_contract": (
            "physics 载荷工况的 magnitude_n 必须等于 nominal_load_n"
            "（设计校核另乘 impact_factor，不得直接写 design_load_n 当额定值）"),
    }

# ══ 【BUG-07 修复】门禁 → physics 载荷工况的【单一数值来源】══════════════════
# 原缺陷：门禁自己算一套（estimate_mechanics 结果只写进 workflow_state.txt 文案），
#   physics 那边由小屋/模型另写一份 load_case.json，两边各写各的 ——
#   实测出现"门禁口径 1000N / physics 实际 100N"的数据分裂，校核结论不可信。
# 修复：门禁在 mechanics_done 阶段【直接把载荷工况落盘】成 physics 可读文件，
#   并把路径一并返回。physics 侧必须用该文件（或用相同的 nominal_load_n），
#   从此两边共用同一份数值，物理上不可能再打架。
#
# 疲劳/寿命（BUG-02）：同一文件里带 acceptance.design_life_years 与
#   operating_cycles_per_year，physics 的疲劳模块直接读它做 S-N + Miner 校核。

# ── 材料名 → load_case 材料字段（与 physics/material_db.py 的 id 对齐）──────
# 【原有数据，已恢复】：这些条目是本项目原有的映射（关键词 → material_id +
#   等效力学属性），用于把用户说的牌号落到 physics 能识别的 id 上。
# 注意：这些数值是【等效欧美标】的通用值（S235JR/AISI 4140/6061-T6…），
#   并非国标原文数值；若需要严格按 GB/T 校核，请导入 gb_materials.json ——
#   导入后 _gb_grade_props() 会优先用外部国标数据（见 _material_for）。
# ⚠️ 定义必须在使用它的 _material_for 之前（否则运行期拿到旧值/未定义）。
_MATERIAL_LOOKUP = (
    # (关键词, material_id, E_mpa, nu, yield_mpa, density_kg_m3, 显示名)
    (("cr12mov", "模具钢", "耐热"), "ST_API_4140", 205000.0, 0.29, 655.0, 7850.0, "Cr12MoV (等效 AISI 4140)"),
    (("6061", "铝"), "AL_6061_T6", 68900.0, 0.33, 276.0, 2700.0, "Aluminum 6061-T6"),
    (("7075",), "AL_7075", 72000.0, 0.33, 503.0, 2810.0, "Aluminum 7075-T6"),
    (("304", "不锈钢", "腐蚀"), "ST_STAINLESS_304", 193000.0, 0.30, 205.0, 8000.0, "Stainless Steel 304"),
    (("316",), "ST_STAINLESS_316", 193000.0, 0.30, 170.0, 8000.0, "Stainless Steel 316"),
    (("40cr", "45#", "传动", "齿轮"), "ST_API_4140", 205000.0, 0.29, 655.0, 7850.0, "40Cr / AISI 4140"),
    (("q235", "碳钢"), "ST_API_S235", 210000.0, 0.30, 235.0, 7850.0, "Q235 (等效 S235JR)"),
)


# ── 【Bug-12 修复】零件包络 vs 赛道/整机尺寸的语境判别 ──────────────────────
# 原缺陷：write_load_case_file 用无差别正则抓所有"数字+mm"，再取最大的三个
#   作为设计域。实测"竞速小车"任务的赛道尺寸（4500×2100×1600mm）被当成
#   设计域落盘 → physics 在 4.5m 的巨型域上把 fixed_end 放 x=0、load_face 放
#   x=4500，而实际零件只有 300×180×120 —— 空间选择器匹配不到任何面，FEA 无意义。
#
# 修复：① 建立"赛道/场地/整机"语境词表，命中即排除该数字；
#      ② 建立"零件"语境词表，命中则优先采纳；
#      ③ 按任务类型给典型零件包络兜底；
#      ④ 若最终包络仍明显是"整机量级"（超过任务典型零件 6 倍），
#         退回任务典型包络并在 meta 里写明原因，绝不把赛道当零件。
_TRACK_CONTEXT_KW = (
    "赛道", "方框", "圆弧", "窄段", "入口", "场地", "跑道", "直线段",
    "全长", "外形", "占地面积", "工作范围", "行程范围", "臂展", "reach",
)
_PART_CONTEXT_KW = (
    "零件", "底板", "车轮", "车轴", "齿轮", "横梁", "悬架", "舵机", "电池仓",
    "上罩", "底壳", "电机座", "转向节", "连杆", "轴承座", "支架", "加强筋",
    "摄像头", "托架", "护罩", "厚", "壁厚", "孔径", "外径", "内孔", "Ø", "φ",
)
# 各任务类型的"典型零件包络"（mm），用于兜底与合理性护栏
_TASK_DEFAULT_ENVELOPE = {
    "vehicle": (300.0, 180.0, 120.0),
    "robot_arm": (350.0, 300.0, 200.0),
    "transmission": (200.0, 200.0, 100.0),
    "generic": (200.0, 60.0, 60.0),
}


# ── 【国标材料 · 外部数据源】关键词 → 牌号名（只描述"怎么找"，不含数值）────
# 国标数值不再写死在本文件：这些条目只负责"从用户的话里认出想用什么牌号"，
#   具体 E/ν/σy/ρ 由 _gb_grade_props() 从导入的 gb_materials.json 读取。
# 未导入数据时查不到 → 由调用方按"未收录"处理（绝不猜数值）。
#
# ⚠️ 【匹配分两级，牌号精确匹配优先】────────────────────────────────────
# 实测缺陷（本轮发现）：`_material_for('45# 齿轮')` 被解析成 **40Cr** ——
#   因为 40Cr 的关键词里含"齿轮"，而它排在 45# 之前，于是"首个命中"抢走了。
#   后果：用户明确写 45#，系统却按 40Cr（σy 785 而非 355）校核，
#   安全系数差 2.2 倍，且报告里显示的是 40Cr —— 材料被静默替换。
# 根因：把【具体牌号】与【用途/泛化词】（齿轮、传动、铝、不锈钢…）
#   混在同一优先级里，靠书写顺序决胜负。
# 修复：分两级匹配 ——
#   ① 先按【牌号 token】精确匹配（45#、40Cr、ZL104、Q235…）—— 用户明确点名
#   ② 再按【用途/泛化词】匹配（齿轮→40Cr、铝→6061-T6…）—— 用户只说了用途
# 这样"45# 齿轮"命中 ① 的 45#，"齿轮"单独出现才落到 ②。
_GB_GRADE_TOKENS = (
    # (牌号 token 元组, 牌号名) —— 用户【明确点名】的牌号，优先级最高
    (("zl104",), "ZL104"),
    (("2a12", "ly12"), "2A12"),
    (("7075",), "7075"),
    (("6061",), "6061-T6"),
    (("022cr17ni12mo2",), "022Cr17Ni12Mo2"),
    (("06cr19ni10",), "06Cr19Ni10"),
    (("316",), "022Cr17Ni12Mo2"),
    (("304",), "06Cr19Ni10"),
    (("cr12mov",), "Cr12MoV"),
    (("gcr15",), "GCr15"),
    (("20crmnti",), "20CrMnTi"),
    (("65mn",), "65Mn"),
    (("40cr",), "40Cr"),
    (("45#", "45钢"), "45#"),
    (("q355", "q345"), "Q355"),
    (("q235",), "Q235"),
    (("ht200",), "HT200"),
    (("qt500",), "QT500-7"),
    (("zcusn10p1", "zcusn"), "ZCuSn10P1"),
    (("h62",), "H62"),
)

_GB_KEYWORD_TO_GRADE = (
    # ── ① 牌号精确匹配（用户明确点名）──────────────────────────────────
    #    注意：这里同样保持"具体牌号在前"，但不会再被用途词抢走，
    #    因为用途词统一放到下面的 _GB_USAGE_TO_GRADE。
    # ── ② 用途 / 泛化词（用户只说了用途或材料大类）────────────────────
    #    仅在 ① 完全没命中时才生效。
    (("铝", "aluminum", "aluminium"), "6061-T6"),
    (("不锈钢", "腐蚀"), "06Cr19Ni10"),
    (("模具钢", "耐热"), "Cr12MoV"),
    (("轴承钢",), "GCr15"),
    (("渗碳",), "20CrMnTi"),
    (("弹簧钢",), "65Mn"),
    (("传动", "齿轮"), "40Cr"),
    (("低合金",), "Q355"),
    (("碳钢", "碳素钢"), "Q235"),
    (("灰铸铁",), "HT200"),
    (("球墨铸铁",), "QT500-7"),
    (("锡青铜",), "ZCuSn10P1"),
    (("黄铜",), "H62"),
    (("铸铝", "铸造铝合金", "zl1"), "ZL104"),
    (("硬铝",), "2A12"),
)


def write_load_case_file(state, mechanics, work_dir=None):
    """【BUG-07 修复】把门禁力学估算落盘为 physics 可直接用的载荷工况 JSON。

    【Bug-04/11】材料：优先用 infer_material 的 material_spec（尊重用户选择）。
    【Bug-12】设计域：取【零件包络】，绝不沿用赛道/整机尺寸。
    【Bug-15】problem_id：真实短哈希，不再把任务描述里的尺寸硬塞进去。
    【观察点4】载荷：除重力 -Z 外，追加侧向(X)与纵向(Y)工况，覆盖过弯/驱动失效模式。

    Returns: {"ok", "path", "load_case"} 或 {"ok": False, "error"}
    """
    try:
        task = state.get("task") or ""
        import hashlib as _hashlib

        mat = _material_for(mechanics.get("material_recommend"), task,
                            mechanics.get("material_spec"))
        task_type = mechanics.get("task_type") or detect_task_type(
            task, state.get("context"))
        spec_text = (task + " " + str(state.get("context") or ""))
        L, W, H, _dim_note = _extract_part_envelope(spec_text, task_type)

        nominal = float(mechanics.get("nominal_load_n") or 500.0)

        # ── 【Bug-15 修复】problem_id 用真实短哈希，可复现且不泄露尺寸 ──
        _seed = "%s|%s|%s" % (task, state.get("created_at") or "",
                              mechanics.get("nominal_load_n"))
        _pid = "GATE_" + _hashlib.sha1(_seed.encode("utf-8")).hexdigest()[:12].upper()

        # ── 【观察点4 修复】多工况载荷 ────────────────────────────────
        # 竞速小车的主要失效模式是过弯侧向力与纵向驱动力，纯 -Z 重力覆盖不到。
        # 保持 load_rated（重力，magnitude_n = 额定载荷，与门禁口径一致），
        # 追加侧向/纵向两个工况，供 physics 做多工况校核。
        _impact = float(mechanics.get("impact_factor") or 1.0)
        # ── 【Bug-D 修复】推导零件载荷分担系数 ────────────────────────────
        # 任务类型 → 预估的"主要承力路径数"（并联分担整机载荷的分件数）。
        #   依据：轮式小车的主要承力件是 4 个车轮/悬架；机械臂主要是各关节
        #   与臂段；传动件按齿面/轴系成对；单体零件任务不折算。
        #   ⚠️ 这是【保守的工程默认值】，只用于把整机载荷折算到单件量级，
        #      避免小零件被整机载荷压出失真结论；实际份额应由小屋按结构
        #      显式覆盖（acceptance.part_load_share）。
        _PATHS_BY_TASK = {
            "vehicle": 4,        # 四轮/四悬架分担
            "robot_arm": 4,      # 多关节/多臂段
            "transmission": 2,   # 成对啮合/双支撑轴系
            "generic": 1,        # 单体零件：整机载荷即零件载荷
        }
        _parallel_paths = int(_PATHS_BY_TASK.get(task_type, 1) or 1)
        _mspec = mechanics.get("part_load_share")
        if _mspec:
            try:
                _part_load_share = float(_mspec)
            except Exception:
                _part_load_share = 1.0 / _parallel_paths
        else:
            _part_load_share = 1.0 / _parallel_paths
        if not (_part_load_share > 0):
            _part_load_share = 1.0
        # ── 【P0-BUG-动载系数二次施加】载荷文件只存【额定（未乘系数）】值 ────
        # 原缺陷：侧向工况写成 `_lat = nominal * _impact`（预乘一次），
        #   而 physics 的 governing_design_force() 会按 acceptance.impact_factor
        #   再乘一次 → 动载系数被施加两次，载荷被放大 impact² 倍。
        #   实测（nominal=1224.745N, impact=2.0）：
        #     侧向 magnitude=2449.49 → governing=2449.49×2=4898.98N
        #   这与本文件 load_rated 的注释「magnitude_n 必须等于门禁 nominal_load_n」
        #   以及 load_case.py:769「动载系数只施加一次」的口径直接矛盾。
        # 修复：三个工况一律写【额定载荷】，动载系数只由 physics 施加一次；
        #   侧向/纵向工况的意义是【覆盖失效方向】（过弯侧倾、启停驱动），
        #   不是第二次放大。combined 工况按矢量合成后自然会给出最恶劣结果
        #   （√3×nominal × impact），无需在此预乘。
        _lat = round(nominal, 3)
        _lon = round(nominal, 3)
        case = {
            "schema_version": "1.0",
            "meta": {
                "problem_id": _pid,
                "title": task[:120] or "门禁自动生成工况",
                "revision": "A",
                "generated_by": "workflow_gate.estimate_mechanics",
                "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                "task_type": task_type,
                "task_type_label": mechanics.get("task_type_label"),
                "design_domain_mm": [round(L, 1), round(W, 1), round(H, 1)],
                "design_domain_note": _dim_note,
                "design_domain_basis": "零件包络（Bug-12：不再沿用赛道/整机尺寸）",
            },
            "units": {"length": "mm", "force": "N", "stress": "MPa", "mass": "kg"},
            "design_domain": {
                "bounds": {"x_min": 0.0, "x_max": float(L),
                           "y_min": 0.0, "y_max": float(W),
                           "z_min": 0.0, "z_max": float(H)},
                "keep_in_regions": [], "keep_out_regions": [],
            },
            "material": mat,
            "spatial_selectors": [
                {"id": "fixed_end", "type": "box",
                 "bounds": {"x_min": 0.0, "x_max": max(L * 0.05, 10.0),
                            "y_min": -10.0, "y_max": W + 10.0,
                            "z_min": -10.0, "z_max": H + 10.0},
                 "selection_rule": "faces_intersecting_region"},
                {"id": "load_face", "type": "box",
                 "bounds": {"x_min": max(L * 0.95, L - 10.0), "x_max": L,
                            "y_min": -10.0, "y_max": W + 10.0,
                            "z_min": -10.0, "z_max": H + 10.0},
                 "selection_rule": "faces_intersecting_region"},
            ],
            "boundary_conditions": [
                {"id": "bc_fixed", "spatial_selector_id": "fixed_end",
                 "type": "fixed_displacement",
                 "dof_lock": {"x": True, "y": True, "z": True,
                              "rx": True, "ry": True, "rz": True}},
            ],
            "loads": [
                {"id": "load_rated", "spatial_selector_id": "load_face",
                 "type": "distributed_force",
                 "magnitude_n": nominal,          # ← 额定载荷，与门禁口径一致
                 "direction": [0.0, 0.0, -1.0],
                 "case_name": "额定重力工况",
                 "note": "主工况：magnitude_n 必须等于门禁 nominal_load_n"},
                {"id": "load_lateral", "spatial_selector_id": "load_face",
                 "type": "distributed_force",
                 "magnitude_n": _lat,
                 "direction": [1.0, 0.0, 0.0],
                 "case_name": "侧向工况（过弯侧倾/转向拉杆受拉）",
                 "note": ("侧向力 = 额定载荷（【P0 修复】不再预乘动载系数 —— "
                          "动载系数由 physics 的 governing_design_force 统一施加一次，"
                          "避免二次放大）")},
                {"id": "load_longitudinal", "spatial_selector_id": "load_face",
                 "type": "distributed_force",
                 "magnitude_n": _lon,
                 "direction": [0.0, 1.0, 0.0],
                 "case_name": "纵向工况（启停驱动力/制动）",
                 "note": "纵向力 = 额定载荷"},
            ],
            "load_cases": [
                {"id": "rated", "load_ids": ["load_rated"],
                 "description": "额定重力工况（主工况）"},
                {"id": "lateral", "load_ids": ["load_lateral"],
                 "description": "侧向工况：过弯侧倾、转向拉杆受拉"},
                {"id": "longitudinal", "load_ids": ["load_longitudinal"],
                 "description": "纵向工况：频繁启停/制动"},
                {"id": "combined",
                 "load_ids": ["load_rated", "load_lateral", "load_longitudinal"],
                 "description": "组合工况：全部载荷同时作用（最恶劣）"},
            ],
            "acceptance": {
                "analysis_type": "linear_static",
                "min_safety_factor": float(mechanics.get("safety_factor") or 2.0),
                "target_safety_factor_max": 5.0,
                # ── 【观察点 21 修复】FDM 各向异性折减（物理校核据此判合格）──
                # anisotropy_factor < 1 表示"层间强度只按层内的该比例计入"，
                #   要求的安全系数已在上游相应提高（见 estimate_mechanics）。
                "anisotropy_factor": float(mechanics.get("anisotropy_factor") or 1.0),
                "process": mechanics.get("process"),
                "max_displacement_mm": None,
                "min_wall_thickness_mm": None,
                "max_mass_kg": None,
                "must_remain_in_design_domain": True,
                "mesh_quality_min": 0.1,
                # ── 【BUG-02】疲劳/寿命校核输入（physics 疲劳模块读这两项）──
                "design_life_years": float(mechanics.get("design_life_years") or 10.0),
                # ══ 【REV08 修复】这里绝不能写 or 200000.0 ═══════════════════════
                # 原写法：拿不到 cycles_per_year 就静默填 200000 —— 对连续回转的
                #   传动件而言这个数错两个数量级，会把疲劳校核变成"平凡通过"，
                #   给出"寿命充裕"的假结论（详见 estimate_mechanics 的长注释）。
                # 现在：拿不到就是 None。physics 侧看到 None 会跳过疲劳并报"未执行"，
                #   这是【诚实的失败】，比"虚假的通过"安全得多。
                "operating_cycles_per_year": (
                    float(mechanics["cycles_per_year"])
                    if mechanics.get("cycles_per_year") is not None else None),
                "operating_cycles_unknown_reason": mechanics.get("cycles_per_year_unknown"),
                "load_type": mechanics.get("load_type") or "static",
                "impact_factor": _impact,
                # 疲劳是否必需：声明 cyclic/impact 就要查；但如果循环次数未知，
                #   标记成"要求但无法执行"，让上游显式看到这个窟窿。
                "fatigue_check_required": (mechanics.get("load_type") in ("cyclic", "impact")),
                "fatigue_check_blocked": (
                    mechanics.get("cycles_per_year") is None
                    and mechanics.get("load_type") in ("cyclic", "impact")),
                "required_load_cases": ["rated", "lateral", "longitudinal"],
                # ── 【Bug-D 修复】零件载荷分担系数 ──────────────────────────
                # 工况里的 magnitude_n 是【整机】载荷；单件校核若原样施加，
                #   小零件会被压出 SF=0.2 这类失真结论（实测 30×20×10 小块
                #   加整机 1224.7N）。
                # 这里给出【默认分担口径】：按任务预估的承力路径数折算。
                #   多零件装配（模式②）默认按主要承力件数分担；单零件任务
                #   保持 1.0（整机载荷即零件载荷），不改变既有结论。
                # 小屋/主对话可按实际结构显式覆盖（acceptance.part_load_share）。
                "part_load_share": _part_load_share,
                "parallel_load_paths": _parallel_paths,
                "load_share_basis": (
                    "单件按 %d 条并联承力路径折算（=%.4f）；若该零件实际承担"
                    "更大/更小份额，请在工况 acceptance.part_load_share 显式覆盖"
                    % (_parallel_paths, _part_load_share)),
            },
            "optimization": {"primary": "minimize_mass",
                             "secondary": ["minimize_max_displacement"]},
        }
        out_dir = work_dir or os.path.join(BASE_DIR, "load_cases")
        try:
            os.makedirs(out_dir, exist_ok=True)
        except Exception:
            out_dir = BASE_DIR
        path = os.path.join(out_dir, "gate_load_case.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(case, f, ensure_ascii=False, indent=2)
        return {"ok": True, "path": path, "load_case": case}
    except Exception as e:
        return {"ok": False, "error": "写入载荷工况失败: %r" % (e,)}


# ══ 【观察点1/5 修复】交付目录按任务隔离 ═══════════════════════════════════
# 原缺陷：历史任务与新任务共用同一交付目录（实测 C:\Users\j1877\Desktop\test），
#   新任务的同名零件会【直接覆盖】旧任务成果，且无任何提示/备份 ——
#   本轮 DSH_车架底板.SLDPRT(106KB) 覆盖了上一轮同名文件(81KB)，若本次失败，
#   上一轮成果已丢（观察点5）。
# 修复：
#   ① init 时按"任务 ID/时间戳"生成独立交付子目录；
#   ② 目录里写 TASK_INFO.json（任务描述/时间/ID），便于追溯；
#   ③ 同名文件已存在时自动备份 .bak（双保险）；
#   ④ 提供 work-dir 命令查询/设置当前任务目录。
WORKDIR_STATE_KEY = "work_dir"


def _task_id(task, created_at=None):
    """按任务描述 + 创建时间生成稳定的任务 ID（可读 + 唯一）。"""
    import hashlib as _hashlib
    _seed = "%s|%s" % (str(task or ""), str(created_at or ""))
    _h = _hashlib.sha1(_seed.encode("utf-8")).hexdigest()[:8].upper()
    _ts = time.strftime("%Y%m%d_%H%M%S",
                        time.localtime(time.time()))
    return "%s_%s" % (_ts, _h)


def _default_delivery_root():
    """交付根目录 —— 统一由 tools/settings.py 决定（不再写死桌面 test）。

    ── 【换机事故修复】─────────────────────────────────────────────────────
    旧实现：只要 <用户桌面> 存在，就返回 desktop\test，并在首次建任务时
      【创建它】。于是任何一台电脑第一次用工程模式，桌面上都会凭空多出
      一个 test 文件夹 —— 用户在学校微机房实测到"莫名出现 test"。
    且目录不可配置：用户想改也改不了。

    新实现（优先级从高到低，全部可解释）：
      ① 环境变量 DSH_DELIVERY_ROOT
      ② settings.json 的 delivery_root（设置页「工程环境检查」里可改，本机有效）
      ③ 桌面 test —— 仅当它【本来就存在】时沿用（老用户不丢历史成果）
      ④ <工程模式根>/output
    详细语义与跨机指纹校验见 tools/settings.py 的 delivery_root()。
    """
    try:
        import settings as _settings
        root, _src = _settings.delivery_root()
        if root:
            return root
    except Exception:
        pass
    # settings 模块不可用（旧副本 / 半拷贝）→ 保守回退，但仍【不创建】桌面 test
    try:
        env = (os.environ.get("DSH_DELIVERY_ROOT") or "").strip()
        if env:
            return env
    except Exception:
        pass
    home = os.environ.get("USERPROFILE") or os.environ.get("HOME") or ""
    if home:
        cand = os.path.join(home, "Desktop", "test")
        try:
            if os.path.isdir(cand):
                return cand
        except Exception:
            pass
    return os.path.join(BASE_DIR, "output")


def cmd_work_dir(new_dir=None):
    """查询 / 设置当前任务的交付目录（观察点1/5）。"""
    state = load_state()
    if new_dir:
        _wd = os.path.abspath(str(new_dir))
        try:
            os.makedirs(_wd, exist_ok=True)
        except Exception as e:
            return {"ok": False, "error": "无法创建目录: %r" % (e,)}
        state[WORKDIR_STATE_KEY] = _wd
        save_state(state)
        return {"ok": True, "work_dir": _wd, "action": "set"}
    _cur = state.get(WORKDIR_STATE_KEY)
    return {"ok": True, "work_dir": _cur,
            "task_id": state.get("task_id"),
            "task": state.get("task"),
            "default_root": _default_delivery_root(),
            "note": ("每个任务应有独立目录（观察点1/5）。"
                     "设置: workflow_gate.py work-dir <绝对路径>")}


def _get_done_rooms():
    """【C8 修复】"已完成房间"集合：只认 ended_at，绝不把 failed_at 当完成。

    ── 现场（2026-11-07 会话 :4650）─────────────────────────────────────
      room-fail 之后 select 仍没有回收那个失败房间：它被算进"已完成"，
      于是波次判定直接放行，失败房间从没被重做，交付里少了该有的零件。

    ── 根因 ─────────────────────────────────────────────────────────────
      select 的波次判定有两处：
        ① `_finished = (_rn in done) or bool(_info.get("ended_at")) or
                       bool(_info.get("failed_at"))`  ← 失败=完成
        ② `_all_done = all((r[0] in done) or bool(ended_at))` ← 这条是对的
      两处口径不一致：① 把失败当完成，② 只认 ended_at。
      因为 ① 把失败房间从 pending 里剔除，失败房间永远不会被要求重做。

    ── 现在的口径（单一事实源）──────────────────────────────────────────
      · 本函数只收 ended_at 的房间；
      · failed_at 且未重开的房间【不算完成】——它必须被再次 room-start
        （重开时会清掉 failed_at），或被明确放弃；
      · 同时给出 `_failed_rooms()` 供报错文案引用，让调用方知道"是谁失败了"。
    """
    ms_path = os.path.join(STATE_DIR, "mode_state.json")
    done = set()
    if os.path.exists(ms_path):
        try:
            with open(ms_path, "r", encoding="utf-8") as f:
                ms = json.load(f)
            for rn, rv in (ms.get("rooms", {}) or {}).items():
                if not isinstance(rv, dict):
                    continue
                if rv.get("ended_at"):
                    done.add(rn)
        except Exception:
            pass
    return done


def _get_failed_rooms():
    """【C8】失败待重做的房间（failed_at 有值且没有被重新 room-start）。

    重开房间时 mode_gate.room-start 会整体替换 rooms[name]（failed_at 变 None），
    因此"重开过"的房间不会出现在这里 —— 只有【真的还欠着重做】的才会。
    """
    ms_path = os.path.join(STATE_DIR, "mode_state.json")
    failed = set()
    if os.path.exists(ms_path):
        try:
            with open(ms_path, "r", encoding="utf-8") as f:
                ms = json.load(f)
            for rn, rv in (ms.get("rooms", {}) or {}).items():
                if not isinstance(rv, dict):
                    continue
                if rv.get("failed_at") and not rv.get("ended_at"):
                    failed.add(rn)
        except Exception:
            pass
    return failed


def _rooms_detail():
    """读取 mode_state.json 的 rooms 原始记录（含 ended_at/failed_at/active）。"""
    ms_path = os.path.join(STATE_DIR, "mode_state.json")
    detail = {}
    if os.path.exists(ms_path):
        try:
            with open(ms_path, "r", encoding="utf-8") as f:
                ms = json.load(f)
            detail = ms.get("rooms", {}) or {}
        except Exception:
            pass
    return detail


def _cross_file_sync():
    """【BUG-观察-5 修复】调用 _store.sync_report() 做真正的跨文件一致性检查。

    原 `in_sync` 是假校验（两侧同源、恒为 True）。这里委托给 _store 里
    权威的跨文件比对（parallel_mode / task_id / 房间表与 step 相容性 / 完成态分歧）。
    任何异常都不得影响主流程 —— 失败时返回 ok=False 并说明原因，而不是抛错。
    """
    try:
        import _store
        return _store.sync_report()
    except Exception as e:
        return {"ok": False, "checked": False, "in_sync": None,
                "error": "跨文件同步检查不可用: %r" % (e,),
                "warning": ("无法执行跨文件一致性检查；"
                            "注意 select 里原有的 in_sync 是自指校验，不能作为同步证据。")}


def bypass_requested():
    """是否显式要求绕开三大防线（唯一合法绕行，必定留痕）。"""
    import os as _os
    return str(_os.environ.get("DSH_DEFENSE_BYPASS") or "").strip() in ("1", "true", "yes")


def cmd_confirm_assembly(parts_payload):
    """【三大防线】开总装前强制：第一波各房间必须已通过三防线。

    为什么挂在这里：总装会把所有零件固化成一个装配体，一旦开总装，
      再回头改单个零件就要重做总装 —— 所以这是"最后一个能便宜地拦下
      材料/强度/领域问题"的时刻，必须在这里把三道防线全部卡住。
    """
    # == [A-20 修复] 总装前确认"判定逻辑未被静默改动" ==================
    # 实测（2026-11-01）：门禁源码在一轮任务里被改了 33 次（fea_solver 21、
    #   swapi 5、domain_validator 2、physics_bridge 2、mode_gate 1、
    #   sw_bridge 2），其中一次改完 domain_validator 后同一条 check-room
    #   从 ok=false → ok=true，磁盘零件没变。
    # 这里不阻断（避免把正常迭代锁死），但把结论如实挂进返回体并留痕，
    #   让"判定逻辑被动过"这件事无法静默。
    _gi_report = None
    try:
        import gate_integrity as _gi2
        _clean2, _gi_report = _gi2.assert_clean(where="confirm-assembly")
    except Exception as _e_gi2:
        _gi_report = {"ok": None, "note": "完整性自检不可用: %r" % (_e_gi2,)}
    _root_guard = _require_root_session("confirm-assembly")
    if _root_guard:
        return _root_guard
    if not bypass_requested():
        try:
            import defense_gate as _dg
            _bad = []
            _rooms = _wave1_room_names()
            for _r in _rooms:
                _d = _dg.check_room_defense(_r)
                if not _d["ok"]:
                    _bad.append((_r, _d["blockers"]))
            if _bad:
                _nl = chr(10)
                _lines = ["=== 【三大防线】拦截：第一波房间未通过校验，禁止开启总装 ===", ""]
                for _r, _bs in _bad:
                    _lines.append("房间 [%s]:" % _r)
                    for _b in _bs:
                        _lines.append("   ✗ " + _b)
                _lines += [
                    "",
                    "处理：让对应小屋补齐材料凭据 / 跑 physics-optimize / 跑",
                    "physics-validate-domain 后，重新 room-end 该房间，再调 confirm-assembly。",
                    "（确需放行：设 DSH_DEFENSE_BYPASS=1，会留痕。）",
                ]
                return {
                    "ok": False,
                    "gate": "DEFENSE_REQUIRED",
                    "phase": "confirm-assembly",
                    "blocked_rooms": [x[0] for x in _bad],
                    "error": "【三大防线】第一波房间未通过强制校验，禁止开启总装。",
                    "message": _nl.join(_lines),
                }
        except ImportError as _e_imp:
            # ── 【P0-BUG-防线 fail-open】不再静默放行 ──────────────────────
            # 原实现 `except ImportError: pass` → 直接进入总装流程。
            #   defense_gate.py 一旦不可导入，三道防线全部不执行且无留痕。
            #   与 fail-closed 语义矛盾，改为显式拒绝并给出排查指引。
            return {
                "ok": False,
                "gate": "DEFENSE_ERROR",
                "phase": "confirm-assembly",
                "error": ("【三大防线】defense_gate.py 不可导入，按[失效关闭]"
                          "拒绝开启总装。"),
                "detail": repr(_e_imp),
                "message": ("=== 三大防线不可用（拒绝开启总装）===\n"
                            "原因: defense_gate.py 导入失败 %r\n\n"
                            "请先修复：python defense_gate.py status\n"
                            "确需放行：DSH_DEFENSE_BYPASS=1（会留痕）。" % (_e_imp,)),
            }
        except Exception as _e_other:
            return {
                "ok": False,
                "gate": "DEFENSE_ERROR",
                "phase": "confirm-assembly",
                "error": "【三大防线】校验链路异常，按[失效关闭]拒绝开启总装。",
                "detail": repr(_e_other),
                "message": ("=== 三大防线链路异常（拒绝开启总装）===\n"
                            "异常: %r\n\n"
                            "确需放行：DSH_DEFENSE_BYPASS=1（会留痕）。" % (_e_other,)),
            }
    elif bypass_requested():
        # 【合法绕行留痕】DSH_DEFENSE_BYPASS=1 跳过防线，但必须记账（绝不静默）
        try:
            import defense_gate as _dg
            _dg.log_bypass("workflow_gate.confirm-assembly",
                           reason="DSH_DEFENSE_BYPASS=1", by="env")
        except Exception:
            pass
    """【总装确认门禁】主对话开『总装与验证』房间前必须调用，代码级强制。

    parts_payload: 主对话汇总的第一波产出零件清单（文件路径+零件名）。
    拒绝条件（任一满足即拒绝，禁止开总装）：
      1. 门禁流程未走完（step != user_selected）
      2. 第一波建模房间未全部 room-end（含仍在运行/未登记/失败待重做）
      3. 未提供零件清单
    """
    state = load_state()
    _step = str(state.get("step") or "")
    # ── 【C2 修复】前置条件放宽：不再死认 step == "user_selected" ──────────
    # 测试反馈：Wave1 三房间都 completed，select 返回 ASSEMBLY_CONFIRM_REQUIRED，
    #   但调用 confirm-assembly 却因 step 不等于 user_selected 被拒 → 流程卡死。
    #   根因是 init 曾把 step 打回 depth_asked（见 C4），而这里的前置判断
    #   只看这一个字段，没有结合"任务实际是否已推进"来判断。
    # 现改为：只要【已选过搭建方式】或【已有房间记录】，即视为门禁已走过
    #   select 阶段，允许进入总装确认（真正的把关交给下面的 _check_wave1_done）。
    # ── 【P2 修复】state["rooms"] 是【幽灵键】：全文件无任何写入点，
    #   故 `bool(state.get("rooms"))` 恒为 False，这个"或"条件永远不生效。
    #   真正有房间记录的地方是 subagent_config.rooms（由 select 写入），
    #   以及 mode_state.json。这里改读真实来源，让该判据恢复作用。
    _rooms_cfg = []
    try:
        _rooms_cfg = ((state.get("subagent_config") or {}).get("rooms") or [])
    except Exception:
        _rooms_cfg = []
    _advanced = (_step == "user_selected"
                 or bool(state.get("user_choice"))
                 or bool(_rooms_cfg)
                 or bool(state.get("subagent_config")))
    if not _advanced:
        return {"ok": False, "gate": "ASSEMBLY_CONFIRM_REJECTED",
                "step": _step,
                "error": "门禁流程未完成（先走完 init→provide_context→select），不能确认总装",
                "hint": ("当前 step=%s，且未检测到已选搭建方式/房间记录。"
                         "请先按顺序完成：init → provide_context → select。" % _step)}
    # 若 step 明显不一致（例如被 init 打回），顺手校正回来，避免后续 select 再卡
    if _step != "user_selected":
        state["step"] = "user_selected"
        state["step_repaired_from"] = _step
        state["step_repaired_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
        save_state(state)
    chk = _check_wave1_done()
    if not chk["all_done"]:
        return {"ok": False, "gate": "ASSEMBLY_CONFIRM_REJECTED",
                "not_ended": chk["not_ended"], "active": chk["active"], "failed": chk["failed"],
                "message": ("第一波建模房间尚未全部完成，禁止开启总装。"
                            "未完成: %s | 仍在运行: %s | 失败待重做: %s。"
                            "用 mode_gate.py room-status 核对状态，等全部 room-end 后再确认。"
                            % (chk["not_ended"], chk["active"], chk["failed"]))}
    payload = (parts_payload or "").strip()
    if not payload:
        return {"ok": False, "gate": "ASSEMBLY_CONFIRM_REJECTED",
                "message": "零件清单为空。必须汇总第一波全部产出零件（文件路径+零件名）后再确认。"}
    state["assembly_confirmed"] = True
    state["assembly_inputs"] = payload
    state["assembly_confirmed_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    save_state(state)
    _out_ca = {"ok": True, "gate": "ASSEMBLY_CONFIRMED",
               "assembly_inputs": payload,
               "message": ("总装确认通过（全部建模房间已完成 + 零件清单已登记）。"
                           "现在调用 select 获取『总装与验证』房间；总装小屋 prompt 必须原样包含"
                           "零件清单，只做装配+干涉检查+整体验证，禁止重新建模/简化任何零件。")}
    # 【A-20】把判定逻辑完整性结论如实挂上（不阻断，但绝不静默）
    if isinstance(_gi_report, dict):
        _out_ca["gate_integrity"] = _gi_report
        if _gi_report.get("ok") is False:
            _out_ca["gate_integrity_warning"] = (
                "⚠️ 门禁判定逻辑相对基线发生过改动 —— 本房间的防线结论可信度取决于"
                "该改动是否经人工审阅；请核对 .defense/gate_integrity_log.jsonl。")
    return _out_ca




def infer_material(task, context=None):
    """【Bug-04/11 修复】推断本次设计的材料。

    优先级（从高到低）：
      ① 用户回答里【显式写出】的 3D 打印材料（PETG/PLA/Nylon/TPU/ABS/PC/POM）
         —— 这是用户的真实选择，必须尊重；
      ② 识别到"3D打印/增材/FDM…"工艺，但没点名材料 → 默认 PETG
         （最通用的结构件打印材料）；
      ③ 用户点名了金属牌号（Q235/45#/40Cr/304/316/6061/7075…）；
      ④ 退回原来的关键词链（高温/轻量/腐蚀/传动）。

    Returns:
        (display_name, source, material_dict) —— material_dict 与 load_case 的
        material 字段同形，可直接写入 physics 工况。

    ⚠️ 所有分支【必须】返回 3 元组。历史缺陷：③④ 分支曾直接 return dict，
       而唯一调用点（estimate_mechanics）按 3 元组解包 → 凡任务里出现
       Q235/45#/6061/40Cr/304/316/GCr15/HT200/Q355/Cr12MoV/碳钢/轻量 等
       任一 token 即抛 ValueError，provide_context 第二次直接崩溃，
       state 永久停在 context_asked，整个工作流无法走完。
    """
    import re as _re
    raw = (str(task or "") + " " + str(context or ""))
    low = raw.lower()
    pref = _user_material_pref(task, context).lower()
    # 用户回答优先，其次全文
    hay = (pref + " " + low) if pref.strip() else low

    # ① 显式打印材料（按出现顺序，取最先提到的作为"主材料"）
    _order = ("petg", "pa12", "pa66", "nylon", "尼龙", "pla", "tpu",
              "abs", "pc", "pom")
    best = None
    for key in _order:
        idx = hay.find(key)
        if idx < 0:
            continue
        if best is None or idx < best[0]:
            best = (idx, key)
    if best is not None:
        key = best[1]
        # 尼龙的中文别名归一到 pa66 表项
        if key in ("尼龙",):
            key = "nylon"
        info = _PRINT_MATERIALS.get(key)
        if info:
            return (info["name"], "用户回答/任务描述中的材料选择（3D 打印材料库）",
                    dict(info, source="workflow_gate.infer_material"))

    # ② 只写了工艺没写材料 → 默认 PETG
    if any(k in hay for k in _PRINT_PROCESS_KW):
        info = _PRINT_MATERIALS["petg"]
        return (info["name"],
                "识别到 3D 打印工艺但未指定材料 → 默认 PETG（可显式覆盖）",
                dict(info, source="workflow_gate.infer_material.default_print"))

    # ③ 金属牌号
    # ── 两级匹配：① 牌号精确 token 优先 → ② 用途/泛化词 → ③ 等效映射兜底 ──
    # 为什么必须分级：实测缺陷 —— `'45# 齿轮'` 曾因 40Cr 的关键词含"齿轮"
    #   且排在前面，被解析成 40Cr（σy 785 而非 355），材料被静默替换。
    #   用户【明确点名】牌号时，用途词不得抢走。
    _hit_grade = False
    for keys, disp in _GB_GRADE_TOKENS:          # ① 牌号精确 token
        if any(k in hay for k in keys):
            _hit_grade = True
            _g = _gb_grade_props(disp)
            if _g:
                return (_g.get("name") or disp,
                        "用户点名的国标牌号（外部国标材料库）",
                        dict(_g, source="workflow_gate.infer_material(GB_GRADE)"))
            break
    if not _hit_grade:
        for keys, disp in _GB_KEYWORD_TO_GRADE:  # ② 用途/泛化词
            if any(k in hay for k in keys):
                _hit_grade = True
                _g = _gb_grade_props(disp)
                if _g:
                    return (_g.get("name") or disp,
                            "用途/泛化词映射到国标牌号（外部国标材料库）",
                            dict(_g, source="workflow_gate.infer_material(GB_KEYWORD)"))
                break
    _ = _hit_grade
    # ② 原有等效映射兜底（关键词是【元组】，不是正则 —— 用 in 判定）
    for keys, mid, E, nu, sy, rho, disp in _MATERIAL_LOOKUP:
        _ks = keys if isinstance(keys, (tuple, list)) else (str(keys),)
        if any(str(k) in hay for k in _ks):
            return (disp, "用户回答/任务描述中的金属牌号（等效欧美标映射）",
                    {"id": mid, "name": disp, "youngs_modulus_mpa": E,
                     "poissons_ratio": nu, "yield_strength_mpa": sy,
                     "uts_mpa": round(sy * 1.2, 1), "density_kg_m3": rho,
                     "source": "workflow_gate.estimate_mechanics(等效映射)"})

    # ④ 关键词兜底（保持与旧行为兼容）
    t = low
    if any(k in t for k in ["高温", "heat"]):
        disp = "Cr12MoV"
    elif any(k in t for k in ["轻量", "aluminum", "6061"]):
        disp = "6061-T6 Aluminum"
    elif any(k in t for k in ["腐蚀", "rust", "不锈钢"]):
        disp = "304 Stainless"
    elif any(k in t for k in ["传动", "齿轮"]):
        disp = "45# Steel / 40Cr"
    else:
        disp = "Q235 Carbon Steel"
    return (disp, "关键词兜底（用户未给出材料，请复核）", None)


def _material_for(mat_name, task_text="", material_spec=None):
    """把"推荐材料"解析成 physics load_case 需要的材料字典。

    【Bug-04/11 修复】若 mechanics 里已带 material_spec（infer_material 的产物），
    直接采用 —— 它已经尊重了用户的材料选择（PETG/ABS/Nylon…），
    不再经过"显示名 → 关键词 → 金属"这条会把塑料误判成铝的链路。
    """
    if isinstance(material_spec, dict) and material_spec.get("id"):
        return dict(material_spec)
    hay = (str(mat_name or "") + " " + str(task_text or "")).lower()
    # 打印材料优先（Bug-04/11）：显示名里带 PETG/PLA/Nylon 等要能正确落盘
    for _pkey, info in _PRINT_MATERIALS.items():
        if _pkey in hay:
            return dict(info, source="workflow_gate._material_for(print)")
    # 国标牌号：属性来自外部 JSON（见 _gb_grade_props）
    # 两级匹配：① 牌号精确 token 优先 → ② 用途/泛化词（避免"45# 齿轮"被 40Cr 抢走）
    for keys, disp in _GB_GRADE_TOKENS:
        if any(k in hay for k in keys):
            _g = _gb_grade_props(disp)
            if _g:
                return _g
            break
    else:
        for keys, disp in _GB_KEYWORD_TO_GRADE:
            if any(k in hay for k in keys):
                _g = _gb_grade_props(disp)
                if _g:
                    return _g
                break
    # ── 原有等效映射兜底（【原有数据】关键词 → 欧美标 id + 等效属性）────────
    #   国标数据未导入时，用这套既有映射保证系统仍然可用；
    #   导入后上面的 _gb_grade_props 会优先返回（按国标校核）。
    for _keys, _mid, _E, _nu, _sy, _rho, _disp in _MATERIAL_LOOKUP:
        _ks = _keys if isinstance(_keys, (tuple, list)) else (str(_keys),)
        if any(str(_k) in hay for _k in _ks):
            # 注意：本函数返回【材料字典】（load_case.material 的形状），
            #   不是 (显示名, 依据, spec) 三元组 —— 后者是 infer_material 的契约。
            return {"id": _mid, "name": _disp,
                    "youngs_modulus_mpa": _E, "poissons_ratio": _nu,
                    "yield_strength_mpa": _sy, "uts_mpa": round(_sy * 1.2, 1),
                    "density_kg_m3": _rho,
                    "source": "workflow_gate._material_for(等效欧美标映射)"}
    # ── 兜底：优先用【当前真的可用】的材料，绝不返回未收录的编造属性 ────────
    # 国标数据未导入时，"Q235" 可能不在库中；此时退回仍可用的等效牌号，
    #   并把原因写进返回体，让调用方知道"为什么拿到的不是 Q235"。
    _st = _gb_data_status()
    try:
        import sys as _sys
        _t = os.path.dirname(os.path.abspath(__file__))
        for _d in (os.path.join(_t, "physics"), _t):
            if _d not in _sys.path:
                _sys.path.insert(0, _d)
        import swapi as _sw
        _nm = _sw.default_part_material_name()
        _ok, _info, _ = _sw.is_valid_material(_nm)
        if _ok and _info:
            _sy = _info.get("yield_mpa") or _info.get("yield_strength_mpa")
            return {
                "id": _info.get("canonical") or _nm,
                "name": _nm,
                "youngs_modulus_mpa": _info.get("e_mpa") or _info.get("youngs_modulus_mpa"),
                "poissons_ratio": _info.get("poissons_ratio"),
                "yield_strength_mpa": _sy,
                "uts_mpa": _info.get("uts_mpa") or (round(_sy * 1.2, 1) if _sy else None),
                "density_kg_m3": _info.get("density") or _info.get("density_kg_m3"),
                "source": "workflow_gate.default(可用材料兜底)",
                "gb_data_loaded": bool(_st.get("loaded")),
                "gb_data_note": (None if _st.get("loaded")
                                 else ("国标材料数据尚未导入（%s）；已退回内置可用牌号。"
                                       "导入后即按国标牌号取值。"
                                       % (_st.get("error") or "未找到数据文件"))),
            }
    except Exception:
        pass
    # 最后兜底：如实返回"无可用材料"，不编造数值
    return {
        "id": None, "name": None,
        "error": ("无可用材料：国标材料数据未导入，且内置材料库为空。"
                  "请把 gb_materials.json 放到 tools/physics/ 下后重试。"),
        "source": "workflow_gate.default(无可用材料)",
    }


def _extract_design_domain_override(text):
    """【BUG-09】从回答里读取显式的三向设计域覆盖。找不到返回 None。

    为什么需要它：自动推算的 design_domain 来自"零件包络"提取，
      它分不清【平面尺寸】与【轴向/高度尺寸】—— 实测把减速器算成
      [420,300,160]，160 是中心距/齿宽那一档的平面值，而箱体总高实际 340。
      域给小的直接后果是物理校核判"零件出域"，而零件其实是对的。

    支持的写法（都要求三个数，拒绝只给一个方向 —— 部分覆盖更容易出错）：
      · 设计域 420x300x340 mm / 设计域 420×300×340
      · 包络 L=420 W=300 H=340 / 包络 420 300 340
      · design domain 420x300x340
    返回 {"mm": [L,W,H], "raw": <命中的原文>, "source": ...}
    """
    import re as _re
    s = str(text or "")
    if not s.strip():
        return None
    # 三组数字之间的分隔符：x / × / X / * / 逗号 / 顿号 / 空格
    _SEP = r"(?:\s*(?:[x×X*]|,|、|\s)\s*)"
    _NUM = r"(\d+(?:\.\d+)?)"
    _pat = (
        r"(?:设计域|设计空间|包络|外廓|最大轮廓|design\s*domain|envelope)"
        r"\s*[:：=]?\s*"
        + _NUM + _SEP + _NUM + _SEP + _NUM
        + r"(?:\s*mm)?"
    )
    m = _re.search(_pat, s, flags=_re.IGNORECASE)
    if not m:
        # 兜底：L= / W= / H= 三个都写了才算
        _l = _re.search(r"\bL\s*[=:：]\s*(\d+(?:\.\d+)?)", s, flags=_re.IGNORECASE)
        _w = _re.search(r"\bW\s*[=:：]\s*(\d+(?:\.\d+)?)", s, flags=_re.IGNORECASE)
        _h = _re.search(r"\bH\s*[=:：]\s*(\d+(?:\.\d+)?)", s, flags=_re.IGNORECASE)
        if _l and _w and _h:
            try:
                dims = [float(_l.group(1)), float(_w.group(1)), float(_h.group(1))]
            except Exception:
                return None
            if all(0.1 <= d <= 1_000_000 for d in dims):
                return {"mm": dims, "source": "L/W/H 显式指定",
                        "raw": (_l.group(0) + " " + _w.group(0) + " " + _h.group(0))[:120]}
        return None
    try:
        dims = [float(m.group(1)), float(m.group(2)), float(m.group(3))]
    except Exception:
        return None
    if not all(0.1 <= d <= 1_000_000 for d in dims):
        return None
    return {"mm": dims, "source": "三向包络显式指定", "raw": m.group(0)[:120]}

def _extract_part_envelope(spec_text, task_type="generic"):
    """【Bug-12 修复】从任务/背景回答里提取【零件】包络（排除赛道/整机尺寸）。

    算法（三步，全部双向检查语境）：
      ① 显式带标签的零件尺寸：长/宽/高/厚/直径/轴距/轮距/孔径/外径 + 数字
         —— 这是最强的"零件"证据，直接采纳；
      ② 尺寸三元组 a×b×c（可选带 mm）—— 若语境是赛道/场地则排除；
      ③ 其余 数字+mm —— 仅当左右各 12 字窗口内【没有】赛道/场地词，
         且量级不超过任务典型零件包络的 6 倍时才采纳。

    关键修正（对照实测）：赛道尺寸的"赛道词"常在数字【之后】
    （如「1000mm窄段」「4500x4500mm方框赛道」「2100mm直线」），
    只检查前文会漏掉 → 这里左右都查。

    Returns: (L, W, H, note) —— note 说明取值来源或兜底原因。
    """
    import re as _re
    text = str(spec_text or "")
    typ = _TASK_DEFAULT_ENVELOPE.get(task_type, _TASK_DEFAULT_ENVELOPE["generic"])
    _limit = max(typ) * 6.0
    part_dims = []

    def _win(pos, n=12):
        """数字左右各 n 字的语境窗口（双向）。"""
        return text[max(0, pos - n):pos + n]

    def _is_track(pos, n=12):
        return any(k in _win(pos, n) for k in _TRACK_CONTEXT_KW)

    # ── ① 显式带标签的零件尺寸（最强证据）────────────────────────────
    # 标签后紧跟数字；排除"精度/公差"语境与赛道语境。
    # 注意：不含"轴距/轮距" —— 它们是整车布置参数，不是【零件】包络，
    #   纳入会把 300×180×120 的包络撑成 300×200×180（实机实测）。
    _LABELS = (r"长|宽|高|厚|壁厚|直径|外径|内径|孔径|"
               r"底板|车架|车轮|车板|齿轮|横梁|连杆|支架|齿宽")
    for m in _re.finditer(r"(?:%s)\s*[:：=]?\s*(\d+(?:\.\d+)?)" % _LABELS, text):
        try:
            v = float(m.group(1))
        except Exception:
            continue
        if not (1.0 <= v <= 100000.0):
            continue
        if _is_track(m.start()):
            continue
        if v not in part_dims:
            part_dims.append(v)

    # ── ② 尺寸三元组 a×b×c（可带 mm）────────────────────────────────
    for m in _re.finditer(
            r"(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)"
            r"(?:\s*[x×*]\s*(\d+(?:\.\d+)?))?\s*(?:mm|毫米)?", text):
        if _is_track(m.start()):
            continue
        for gi in (1, 2, 3):
            try:
                g = m.group(gi)
            except Exception:
                g = None
            if not g:
                continue
            v = float(g)
            if 1.0 <= v <= _limit and v not in part_dims:
                part_dims.append(v)

    # ── ③ 其余 数字+mm / 数字+米 / 数字+cm ──────────────────────────
    for pat, k in ((r"([±+\-~]?)\s*(\d+(?:\.\d+)?)\s*(?:mm|毫米)", 1.0),
                   (r"(\d+(?:\.\d+)?)\s*(?:cm|厘米)", 10.0),
                   (r"(\d+(?:\.\d+)?)\s*(?:m|米)(?![m米a-z])", 1000.0)):
        for m in _re.finditer(pat, text):
            # 公差/精度语境（前文）
            pre = text[max(0, m.start() - 10):m.start()]
            if any(kw in pre for kw in ("精度", "公差", "偏差", "误差", "±", "+-")):
                continue
            # 显式公差符号前缀（仅 mm 模式有第 1 组）
            if m.lastindex and m.lastindex >= 1:
                try:
                    if m.group(1) in ("±", "+", "~"):
                        continue
                except Exception:
                    pass
            try:
                v = float(m.group(2) if m.lastindex and m.lastindex >= 2
                          else m.group(1)) * k
            except Exception:
                continue
            if not (1.0 <= v <= 100000.0):
                continue
            # 赛道/场地语境（双向）→ 排除
            if _is_track(m.start()):
                continue
            # 量级护栏：明显是整机/赛道量级的不采纳
            if v > _limit:
                continue
            if v not in part_dims:
                part_dims.append(v)

    dims = sorted(set(part_dims), reverse=True)[:3]
    if not dims:
        note = ("未从任务/回答中提取到【零件】包络尺寸（赛道/整机尺寸不计入），"
                "已按任务类型取典型零件包络 %s mm；请在小屋 prompt 中明确零件长宽高。"
                % (tuple(int(x) for x in typ),))
        return typ[0], typ[1], typ[2], note

    while len(dims) < 3:
        dims.append(dims[-1])
    L, W, H = float(dims[0]), float(dims[1]), float(dims[2])

    # ── ④ 合理性护栏：仍像整机/赛道量级 → 退回任务典型包络 ──────────
    if max(L, W, H) > _limit or max(L, W, H) < 1.0:
        note = ("提取到的尺寸 %s 属【整机/赛道量级】而非零件包络，已退回任务典型"
                "零件包络 %s mm（原实现会把赛道当设计域，导致 FEA 空间选择器失配）。"
                % ([round(x, 1) for x in dims], tuple(int(x) for x in typ)))
        return typ[0], typ[1], typ[2], note

    note = ("零件包络取自任务/回答中的零件语境尺寸 %s"
            % ([round(x, 1) for x in dims],))
    return L, W, H, note


def _wave1_room_names():
    """第一波【建模类】房间名列表（用于开总装前的三防线强制校验）。"""
    state = load_state()
    cfg = state.get("subagent_config") or {}
    out = []
    # ── 【Bug⑥ 修复】判定前先归一化类型别名（drivetrain→transmission、
    #   sensor→housing、drawing→drafting），否则快照里的历史名会被判"非建模类"
    #   → 房间被排除出第一波 → 总装门禁根本不去校验它的三防线（与防线互相矛盾）。
    for row in (cfg.get("rooms") or []):
        if isinstance(row, (list, tuple)) and len(row) >= 2:
            if room_type_is_modeling(row[1]):
                out.append(str(row[0]))
        elif isinstance(row, dict):
            if room_type_is_modeling(row.get("type") or ""):
                out.append(str(row.get("name") or row.get("room")))
    # 兜底：退化为 mode_state 里已登记的房间（排除总装/出图）
    # ── 【P1 修复】兜底必须真的排除非建模房间 ──────────────────────────
    # 原缺陷：注释写"排除总装/出图"，代码却是
    #   out = [所有房间名] —— 把 assembly/drafting 房间也塞进第一波清单。
    #   随后 check_room_defense 对这些房间按"rtype 未知 → require_physics=True"
    #   判定（defense_gate.py 的 room_type 为空即强制要物理凭据），
    #   而总装/出图房间本就不该有零件级 FEA →
    #   实测 legacy 状态下 confirm-assembly 永久 DEFENSE_REQUIRED，流程卡死。
    # 修复：兜底时按房间类型过滤，只保留建模类（WAVE1_TYPES）。
    if not out:
        try:
            import json as _json
            _mp = os.path.join(STATE_DIR, "mode_state.json")
            if os.path.exists(_mp):
                with open(_mp, "r", encoding="utf-8") as _f:
                    _ms = _json.load(_f)
                _rt = {}
                try:
                    import defense_gate as _dg_rt
                    _rt = _dg_rt._room_types() or {}
                except Exception:
                    _rt = {}
                _all_names = [str(n) for n in (_ms.get("rooms") or {})]
                if _rt:
                    # 有类型信息：只保留建模类房间（【Bug⑥】同样先归一化别名）
                    out = [n for n in _all_names
                           if room_type_is_modeling(_rt.get(n) or "")]
                    # 类型全为空（legacy）时退回"排除已知非建模名"的保守过滤
                    if not out:
                        _non_model = ("总装与验证", "工程图输出")
                        out = [n for n in _all_names if n not in _non_model]
                else:
                    _non_model = ("总装与验证", "工程图输出")
                    out = [n for n in _all_names if n not in _non_model]
        except Exception:
            out = []
    return out


def _check_wave1_done():
    """【总装门禁核心】检查第一波（全部建模类房间）是否全部完成。

    完成定义：每个建模房间 ended_at 有值且没有 failed_at。
    返回 dict：all_done / not_ended / active / failed —— 任一非空即不允许开总装。
    """
    state = load_state()
    rooms = (state.get("subagent_config") or {}).get("rooms") or _default_rooms()
    detail = _rooms_detail()
    not_ended, active, failed = [], [], []
    for name, rtype in rooms:
        # 【Bug⑥】先归一化类型别名，避免 drivetrain/sensor 房间被跳过不校验
        if not room_type_is_modeling(rtype):
            continue
        info = detail.get(name) or {}
        if info.get("failed_at"):
            failed.append(name)
        elif not info.get("ended_at"):
            (active if info.get("active") else not_ended).append(name)
    return {"all_done": not (not_ended or active or failed),
            "not_ended": not_ended, "active": active, "failed": failed}


def _user_material_pref(task, context):
    """从用户回答里提取"材料倾向"与"加工方式"两题的原文片段。

    门禁的 Q13（材料倾向）/ Q14（加工方式）在第二段回答里通常写作
    「⑬PETG车架车轮ABS外壳Nylon齿轮」「⑭全部3D打印+外购轴承螺丝电机」，
    这里按常见编号/关键词定位，拿不到就返回空串。
    """
    import re as _re
    txt = str(context or "")
    hits = []
    # ① 带圈数字编号 ⑬/⑭ 或 13./14.
    for pat in (r"[⑬⒀]\s*([^\n⑭⒁]{0,120})", r"[⑭⒁]\s*([^\n⑮⒂]{0,120})",
                r"(?:^|\n)\s*13[\.、:：]\s*([^\n]{0,120})",
                r"(?:^|\n)\s*14[\.、:：]\s*([^\n]{0,120})"):
        for m in _re.finditer(pat, txt):
            hits.append(m.group(1))
    # ② 直接含"材料/加工/工艺"字样的句子
    for m in _re.finditer(r"[^\n。；;]{0,40}(?:材料|加工方式|工艺)[^\n。；;]{0,80}", txt):
        hits.append(m.group(0))
    return " ".join(hits)


def _equivalent_fallback(grade):
    """【数值兜底】为"只有国标身份、力学数值待补全"的牌号找一组可算的数值。

    数据来源（按可信度排序，均为【项目原有数据】，不新建任何数值）：
      ① 项目原有的 material_db 内置材料表（ST_STAINLESS_316 / ST_API_4140…）
         —— 这些是项目自带、长期在用的等效欧美标数据；
      ② 项目原有的 _MATERIAL_LOOKUP 等效映射表。
    用途：保证 FEA 在国标数值补全前仍能运行；调用方会把来源标注为
      "等效映射"，报告里不会冒充国标数值。
    Returns: dict 或 None。
    """
    _raw = str(grade or "").strip()
    if not _raw:
        return None

    # 归一化候选写法：原样 / 斜杠两侧 / 去中文括号 / 去符号
    _variants = [_raw]
    if "/" in _raw:
        _variants += [p.strip() for p in _raw.split("/") if p.strip()]
    if "（" in _raw:
        _variants.append(_raw.split("（")[0].strip())
    for _v in list(_variants):
        _clean = "".join(ch for ch in _v if ch.isalnum() or ch in "#-")
        if _clean and _clean not in _variants:
            _variants.append(_clean)

    # ① 项目原有 material_db 内置表（按别名索引匹配）
    try:
        import sys as _sys
        _t = os.path.dirname(os.path.abspath(__file__))
        _pd = os.path.join(_t, "physics")
        if _pd not in _sys.path:
            _sys.path.insert(0, _pd)
        import material_db as _mdb
        _want = set()
        for _v in _variants:
            _k = _mdb._norm_key(_v)
            if _k:
                _want.add(_k)
        for _mid, _info in _mdb.ALL_MATERIALS.items():
            if not isinstance(_info, dict):
                continue
            if _mid in _mdb.GB_MATERIALS:      # 跳过国标表本身（正是待补全的）
                continue
            _names = {_mdb._norm_key(_mid), _mdb._norm_key(_info.get("name", ""))}
            for _a in (_info.get("aliases") or []):
                _names.add(_mdb._norm_key(_a))
            if _want & _names:
                _sy = _info.get("yield_mpa")
                if _sy and _info.get("E_mpa"):
                    return {
                        "id": _mid, "name": _info.get("name") or _mid,
                        "youngs_modulus_mpa": _info.get("E_mpa"),
                        "poissons_ratio": _info.get("nu"),
                        "yield_strength_mpa": _sy,
                        "uts_mpa": _info.get("uts_mpa"),
                        "density_kg_m3": _info.get("density_kg_m3"),
                        "equivalent_to": _info.get("name") or _mid,
                    }
    except Exception:
        pass

    # ② 项目原有等效映射表
    for _keys, _mid, _E, _nu, _sy, _rho, _disp in _MATERIAL_LOOKUP:
        _ks = _keys if isinstance(_keys, (tuple, list)) else (str(_keys),)
        for _k in _ks:
            _kl = str(_k).lower()
            for _v in _variants:
                if _kl == _v.lower() or _kl in _v.lower():
                    return {"id": _mid, "name": _disp,
                            "youngs_modulus_mpa": _E, "poissons_ratio": _nu,
                            "yield_strength_mpa": _sy,
                            "uts_mpa": round(_sy * 1.2, 1),
                            "density_kg_m3": _rho,
                            "equivalent_to": _disp}
    return None


def _gb_grade_props(grade):
    """【国标材料 · 外部数据源】按牌号从导入的 JSON 取材料属性。

    Returns: 可直接用于 load_case.material 的 dict；未收录返回 None。
      返回体带 gb_source 字段，如实标注数据出处（便于审计）。
    """
    _g = str(grade or "").strip()
    if not _g:
        return None
    try:
        import sys as _sys
        _t = os.path.dirname(os.path.abspath(__file__))
        _p = os.path.join(_t, "physics")
        for _d in (_p, _t):
            if _d not in _sys.path:
                _sys.path.insert(0, _d)
        import material_db as _mdb
        # 先试 GB_ 前缀 id，再试裸牌号
        _m = None
        for _cand in ("GB_" + _g.replace("-", "_").upper(), _g):
            try:
                _m = _mdb.get_material(_cand)
            except Exception:
                _m = None
            if _m:
                break
        if not _m:
            return None
        # ── 【分层降级】数值未补全时，用等效映射补齐并明确标注 ────────────
        # 背景：外部 JSON 现阶段可能只有【标准身份】（牌号/标准号/密度），
        #   力学数值待从标准原文抄录。此时若直接返回 None，FEA 会因缺
        #   E/ν/σy 而无法计算 —— 系统等于不可用。
        # 因此：身份按【国标】给出（报告里体现的是国标牌号），
        #   数值暂用项目原有的【等效欧美标】映射，并在返回体里写明
        #   "数值来源=等效映射，待国标数值补全"，保证结论可审计、不误导。
        # ── 数值来源判定 ────────────────────────────────────────────────
        # material_db.get_material 已按 equivalent_id 做过【只填空、不覆盖】的
        #   兜底填充，并给出【逐字段】台账 field_provenance / gb_sourced_fields。
        #
        # ⚠️ 【BUG 修复·身份冒充】不能用 values_pending 反推 values_from_gb！
        #   values_pending 的语义是"兜底后【仍缺】字段"：
        #     40Cr 经兜底后字段齐了 → values_pending=False，
        #   但它的 gb_sourced_fields=[]（【没有任何字段来自 GB 原文】）。
        #   旧代码写 `values_from_gb = not _pending` → 对 40Cr 得出 True，
        #   于是报告判为 level=GB_NATIVE / claimable_as_gb=True，原文写
        #   "力学数值来自 GB 标准原文（GB/T 3077-2015）" ——
        #   而实际用的是 AISI 4140 的 655/760，属【拿兜底值冒充国标值】。
        #   这正是本系统最不该犯的错误，必须按【字段级证据】判定。
        _sy = _m.get("yield_mpa")
        _E = _m.get("E_mpa")
        _nu = _m.get("nu")
        _rho = _m.get("density_kg_m3")
        _vsrc = _m.get("values_source")
        _pending = _m.get("values_pending")
        _gb_fields = list(_m.get("gb_sourced_fields") or [])
        _fp = _m.get("field_provenance") if isinstance(
            _m.get("field_provenance"), dict) else {}
        if not _gb_fields and _fp:
            # 老数据没给 gb_sourced_fields → 从逐字段台账里推
            _gb_fields = [k for k, v in _fp.items()
                          if isinstance(v, dict) and v.get("source") == "GB_STANDARD"]
        _fallback_used = False
        if _vsrc is None:
            if not (_E and _sy and _rho):
                _fb = _equivalent_fallback(_g)
                if _fb:
                    _fallback_used = True
                    _E = _E or _fb.get("youngs_modulus_mpa")
                    _nu = _nu if _nu is not None else _fb.get("poissons_ratio")
                    _sy = _sy or _fb.get("yield_strength_mpa")
                    _rho = _rho or _fb.get("density_kg_m3")
            _vsrc = ("等效兜底（国标数值待补全）" if _fallback_used
                     else "GB 标准数值")
            _pending = _fallback_used
            if _fallback_used:
                _gb_fields = []
        # 【判据】只有"每个已填字段都来自 GB 原文"才可宣称 values_from_gb=True
        _filled = [f for f in ("E_mpa", "nu", "yield_mpa", "uts_mpa",
                               "density_kg_m3") if _m.get(f) is not None]
        _all_from_gb = bool(_filled) and set(_filled) <= set(_gb_fields)
        return {
            "id": _m.get("id") or _g,
            "name": _m.get("name") or _g,
            "youngs_modulus_mpa": _E,
            "poissons_ratio": _nu,
            "yield_strength_mpa": _sy,
            "uts_mpa": _m.get("uts_mpa") or (round(_sy * 1.2, 1) if _sy else None),
            "density_kg_m3": _rho,
            "standard": _m.get("standard"),
            "gb_source": _mdb.GB_MATERIALS_SOURCE or _mdb.GB_MATERIALS_FILE,
            "source": ("workflow_gate._gb_grade_props(外部国标材料库)"
                       if _all_from_gb else
                       "workflow_gate._gb_grade_props(国标身份 + 等效数值兜底)"),
            # 【可审计性】明确区分"身份来自国标"与"数值是否已来自国标"
            "identity_source": "GB（标准身份已确认）",
            "values_source": _vsrc,
            # 只有全字段来自 GB 才算"数值来自国标"；混合/兜底一律 False
            "values_from_gb": _all_from_gb,
            "values_pending": bool(_pending),
            "gb_sourced_fields": _gb_fields,
            "field_provenance": _fp or None,
            "equivalent_name": _m.get("equivalent_name"),
            "consistency_guard": _m.get("consistency_guard"),
        }
    except Exception:
        return None


def _gb_data_status():
    """国标材料数据源状态（供门禁在报告/提示里说明"数值从哪来"）。"""
    try:
        import sys as _sys
        _t = os.path.dirname(os.path.abspath(__file__))
        _p = os.path.join(_t, "physics")
        if _p not in _sys.path:
            _sys.path.insert(0, _p)
        import material_db as _mdb
        return _mdb.gb_materials_status()
    except Exception as _e:
        return {"loaded": False, "count": 0, "error": repr(_e)}


def _purge_old_credentials():
    """【强制清空】新任务开始前，把所有旧凭证/旧登记移出读取路径。

    用户要求原文：
      "你最好要保证凭证每一个对话都是不一样的，或者你可以加一个代码流程，
       是强制执行是直接先清空之前的凭证，然后再继续进行下面的操作"

    因此这里不是"只归档部分文件"，而是【全量清空】三类跨任务残留：
      ① reports/ 下的凭据类文件（*.physics.json / *.domain.json /
         *.report.json / defense_bypass.json）
      ② 全局 artifacts_registry.json（无 task 后缀的旧登记表）
      ③ 全局 heartbeats/ 下的旧心跳（会让新房间"看起来还活着"）

    清空方式：移动到 reports/_purged_<时间戳>/ 下（不物理删除，保留审计）。
    三处清完才算通过；任何一处失败都返回 ok=False，由 init 明确报出。
    """
    import shutil as _shutil
    _stamp = time.strftime("%Y%m%d-%H%M%S")
    _purged_to = os.path.join(STATE_DIR, "reports", "_purged_" + _stamp)
    _moved = []
    _errors = []

    def _move(src, name):
        try:
            os.makedirs(_purged_to, exist_ok=True)
            dst = os.path.join(_purged_to, name)
            if os.path.exists(dst):
                dst = dst + "." + str(int(time.time() * 1000) % 100000)
            _shutil.move(src, dst)
            _moved.append(name)
        except Exception as ex:
            _errors.append("%s: %r" % (name, ex))

    _rep = os.path.join(STATE_DIR, "reports")
    # ① reports/ 下的凭据与报告（只清文件，任务子目录原样保留）
    if os.path.isdir(_rep):
        for _name in os.listdir(_rep):
            _full = os.path.join(_rep, _name)
            if os.path.isdir(_full):
                continue
            if (_name.endswith(".physics.json")
                    or _name.endswith(".domain.json")
                    or _name.endswith(".report.json")
                    or _name == "defense_bypass.json"):
                _move(_full, _name)
    # ② 全局产物登记表（带 task 后缀的保留，那是按局隔离后的正常存放）
    for _reg in ("artifacts_registry.json",):
        _p = os.path.join(STATE_DIR, _reg)
        if os.path.exists(_p):
            _move(_p, _reg)
    # ③ 全局心跳文件（heartbeats/ 根下散落的，不含任务子目录）
    _hb = os.path.join(STATE_DIR, "heartbeats")
    if os.path.isdir(_hb):
        for _name in os.listdir(_hb):
            _full = os.path.join(_hb, _name)
            if os.path.isdir(_full):
                continue
            if _name.endswith(".heartbeat"):
                _move(_full, "hb_" + _name)

    return {
        "ok": not _errors,
        "purged": _moved,
        "count": len(_moved),
        "purged_to": (_purged_to if _moved else None),
        "errors": _errors,
        "note": ("已强制清空 %d 项旧凭证/登记，新任务从干净状态开始。"
                 % len(_moved)) if _moved else "无旧凭证需要清空。",
    }


def prepare_task_workdir(task, state=None):
    """【观察点1/5】为新任务创建隔离的交付目录。

    ── 【BUG-观察-1 修复】消除"交付目录双轨" ────────────────────────────────
    现场问题（竞速小车任务）：三处路径互相打架
      · init 返回 work_dir    = ...\\Desktop\\test\\20261007_153308_673CC22C（子目录）
      · TASK_INFO.delivery_root = ...\\Desktop\\test                  （父目录）
      · 零件实际落盘            = ...\\Desktop\\test                  （父目录根）
    根因：work_dir（子）与 delivery_root（父）**同以"交付"命名却语义不同**，
      并列回传且没有任何"零件到底存哪"的字段；`sw_bridge.cmd_save()` 对相对
      路径零决策，直落进程 cwd → 于是零件跑到父目录，总装/出图按 work_dir 找
      零件必然找不到。

    修复：
      ① 明确目录分工并【实际创建】：parts/（零件）、drawings/（工程图）、
         scripts/（建模脚本）—— 从机制上保证产物有唯一归宿；
      ② 返回里新增 `save_dir_hint`（给模型的**唯一权威**保存目录）与
         `parts_dir`，并在 `work_dir_note` 里用一句话讲清"零件存 parts_dir"；
      ③ `delivery_root` 保留（仍是有用的"本轮所有任务的上层"概念），
         但语义在 TASK_INFO 里写明，不再与 work_dir 混淆。

    Returns: {ok, work_dir, task_id, created, backed_up, info_path,
              delivery_root, parts_dir, drawings_dir, scripts_dir,
              save_dir_hint, dir_semantics, error?}
    """
    out = {"ok": False}
    try:
        _tid = _task_id(task)
        root = _default_delivery_root()
        wd = os.path.join(root, _tid)
        _created = not os.path.isdir(wd)
        os.makedirs(wd, exist_ok=True)
        # ── 【BUG-观察-1 修复】建立产物子目录，给产物唯一归宿 ──────────────
        parts_dir = os.path.join(wd, "parts")
        drawings_dir = os.path.join(wd, "drawings")
        scripts_dir = os.path.join(wd, "scripts")
        # ── 【2026-11-07 · 目录分层】用户要求（原文）：
        #   「一堆奇奇怪怪的文件夹，包含一些奇奇怪怪的 py 文档、json 文档……
        #     根本就找不到你需要的文件在哪里。我的建议是：两个文件夹，
        #     第一个放那种类似于 py 文档、json 文档等等和建模没有关系的，
        #     第二个是放零件」。
        #   因此骨架统一由 task_workspace.ensure_layout() 建立：
        #     parts/ drawings/ reports/  ← 交付物（收尾永不清）
        #     intermediate/ parts_rejects/ scripts/  ← 收尾清理/归档
        #   任何散落在根目录的文件，init 时先 tidy 一次归位。
        try:
            import task_workspace as _tw
            _tw.ensure_layout(wd)
        except Exception:
            for _d in (parts_dir, drawings_dir, scripts_dir):
                try:
                    os.makedirs(_d, exist_ok=True)
                except Exception:
                    pass
        # 写任务信息（可追溯：哪个目录属于哪个任务）
        _info = {
            "task_id": _tid,
            "task": str(task or "")[:2000],
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "delivery_root": root,
            # ── 【BUG-观察-1 修复】把"零件存哪"写成显式字段 ────────────────
            "work_dir": wd,
            "parts_dir": parts_dir,
            "drawings_dir": drawings_dir,
            "scripts_dir": scripts_dir,
            "dir_semantics": {
                "delivery_root": "本机所有任务的【上层】交付根目录，不要往这里直接存零件",
                "work_dir": "【本任务】的隔离目录，所有产物都应在此之下",
                "parts_dir": "★ 零件(.sldprt/.sldasm)唯一保存目录（交付物，永不清）",
                "drawings_dir": "★ 工程图(.slddrw/.dwg/.dxf/.pdf)唯一保存目录（交付物，永不清）",
                "reports_dir": "防线凭据 / 房间报告 / 清理清单（交付证据，永不清）",
                "scripts_dir": "建模脚本(.py)保存目录（收尾归档到 reports/scripts_archive/）",
                "intermediate_dir": "中间产物（json/txt/log/pyc…）—— 收尾整目录删除",
                "parts_rejects_dir": "建模失败/废弃的零件 —— 收尾整目录删除",
            },
            "intermediate_dir": os.path.join(wd, "intermediate"),
            "parts_rejects_dir": os.path.join(wd, "parts_rejects"),
            "reports_dir": os.path.join(wd, "reports"),
            "note": ("【观察点1/5 修复】每个任务独立交付目录，避免同名零件覆盖上一轮成果。"
                     "上一轮成果保留在同级其它目录中。"
                     "【BUG-观察-1 修复】零件请存 parts_dir，工程图存 drawings_dir —— "
                     "不要存到 delivery_root（那是所有任务的上层根目录）。"
                     "【2026-11-07 目录分层】与建模无关的脚本/中间文件放 intermediate/，"
                     "失败零件放 parts_rejects/ —— 收尾时这两类会被整体清掉，"
                     "所以任务目录最后只剩 parts/ drawings/ reports/ 三个文件夹。"),
        }
        info_path = os.path.join(wd, "TASK_INFO.json")
        try:
            with open(info_path, "w", encoding="utf-8") as f:
                json.dump(_info, f, ensure_ascii=False, indent=2)
        except Exception:
            pass
        out.update({"ok": True, "work_dir": wd, "task_id": _tid,
                    "created": _created, "info_path": info_path,
                    "delivery_root": root,
                    "parts_dir": parts_dir,
                    "drawings_dir": drawings_dir,
                    "scripts_dir": scripts_dir,
                    "intermediate_dir": os.path.join(wd, "intermediate"),
                    "parts_rejects_dir": os.path.join(wd, "parts_rejects"),
                    "reports_dir": os.path.join(wd, "reports"),
                    # 给模型的唯一权威保存目录（相对路径解析基准）
                    "save_dir_hint": parts_dir,
                "dir_semantics": _info["dir_semantics"]})
        return out
    except Exception as e:
        out["error"] = "创建任务交付目录失败: %r" % (e,)
        return out


def _scan_sw_lock_files(delivery_root):
    """【2026-12-26 · BUG-05 修复】扫描交付根目录下的 SolidWorks 临时锁文件 ~$*。

    背景（机械臂任务 20261225_223517_73ABF890）：任务开始前交付根下残留 14 个
    ~$*.SLDPRT / ~$*.SLDASM —— 这是 SolidWorks 崩溃或异常退出留下的锁文件，会导致
    后续 save 失败或误报“文件被占用”。旧 init 的残留检测只查房间/子代理，不查
    SW 锁文件，residue_note 报“未检出残留”。

    只提示、不删除：锁文件可能属于正在运行的 SolidWorks 实例，由用户/主对话确认后再清理。
    返回 {"ok": True, "count": N, "files": ["相对路径", ...]}（限制最多 200 条）。
    """
    import fnmatch as _fnmatch
    found = []
    try:
        if not delivery_root or not os.path.isdir(delivery_root):
            return {"ok": True, "count": 0, "files": []}
        base = os.path.abspath(delivery_root)
        for dp, dns, fns in os.walk(base):
            dns[:] = [d for d in dns if d not in
                      ("node_modules", ".git", "__pycache__", "venv", ".venv")]
            for fn in fns:
                if fn.startswith("~$") and _fnmatch.fnmatch(fn.lower(), "~$*"):
                    found.append(os.path.relpath(os.path.join(dp, fn), base))
                    if len(found) >= 200:
                        break
            if len(found) >= 200:
                break
        return {"ok": True, "count": len(found), "files": sorted(found)}
    except Exception as e:
        return {"ok": False, "count": 0, "files": [], "error": repr(e)}


def cmd_init(task_desc):
    r"""【模式二新流程 · 第一步】确认模式 + 固定两问（并行策略 / 是否 AI 自主）。

    ══ 流程已重排（用户需求）════════════════════════════════════════════════
    旧的「第一步」= 多子代理并行建零件 —— 现在**后移一位**成为第二步。
    新的第一步 = 本函数返回的内容：
        ① 确认模式（模式二 · 大型机械组装）
        ② 问「并行还是串行」（D/E）
        ③ 问「是否 AI 自主设计」（A/B/C）—— 即"前期三大问题"的后两个

    随后：
        第 2 步 → 强需求 / 弱需求（题数区间 10~50 / 5~10）
        第 3 步 → 走工程分析（engineering_analysis_step），AI 按需提问
        第二步（原第一步）→ 多子代理并行建零件（数量由总计子代理决定）

    ⚠️ 实测教训：只把题数校验接进 provide_context、却没改 init，
       用户看到的『第一步』仍是"参数需求强度"，反馈"和之前一模一样"。
       所以**第一步必须在 init 的返回值里**，不能只写文档。

    ── 【C4 修复】对"进行中的任务"加保护，防止误调 init 把流程打回起点 ──
    测试反馈原文：误调一次 init 把 step 打回起点，
      导致问题被重复问、且再也回不到总装确认态（因为 confirm-assembly
      要求 step==user_selected，而 step 已被改成提问态）→ 流程卡死。
    修复策略：
      · 若当前任务已走过 select（step 属于 user_selected/mechanics_done 等
        "已推进"状态），或已有房间记录 → 判定为"进行中"。
      · 此时【拒绝】init，除非显式传 --force（或调用方明确要重来）。
      · 拒绝时返回当前状态与正确的前进方式，让调用方知道该调什么。
    """
    _root_guard = _require_root_session("init")
    if _root_guard:
        return _root_guard
    state = load_state()
    _step_now = str(state.get("step") or "")
    # ── 【僵尸门禁修复】区分"真进行中"与"僵尸残留" ────────────────────────
    # 测试反馈：init 被 INIT_BLOCKED_IN_PROGRESS 挡住，但 rooms 为空、零产出，
    #   卡在"既不能续跑也不能重开"。
    # 根因有二：
    #   ① 原判定查的是 workflow_state 里的 rooms（通常恒空），
    #      而僵尸房间其实记在【mode_state.json】里 —— 判断依据错位；
    #   ② 没有任何"僵尸特征"识别：房间标 active 但 subagents 为空、
    #      且长时间无心跳/无产出，显然不是真在跑，却被当成进行中。
    #
    # 新判定：
    #   · 真进行中 = 门禁处于推进态 + 确实有【活跃证据】
    #   · 僵尸残留 = 只有 step 残留，或房间 active 但无子代理/无心跳/无产出
    #   僵尸一律【允许】init 重开（这才是它该走的路），并顺带清理。
    _ADVANCED = ("providing", "mechanics_done", "user_selected", "finished")

    # 读取 mode_state 的真实房间情况（这才是权威来源）
    _ms_rooms = {}
    try:
        _ms_path = os.path.join(STATE_DIR, "mode_state.json")
        if os.path.exists(_ms_path):
            with open(_ms_path, "r", encoding="utf-8") as _mf:
                _ms_rooms = (json.load(_mf) or {}).get("rooms") or {}
    except Exception:
        _ms_rooms = {}
    _ms_subs = {}
    try:
        _ms_path2 = os.path.join(STATE_DIR, "mode_state.json")
        if os.path.exists(_ms_path2):
            with open(_ms_path2, "r", encoding="utf-8") as _mf2:
                _ms_subs = (json.load(_mf2) or {}).get("subagents") or {}
    except Exception:
        _ms_subs = {}

    _active_rooms = [r for r, v in _ms_rooms.items() if v.get("active")]
    # 僵尸特征：有活动房间，但【没有任何子代理登记】→ 根本没拉起子代理
    _zombie = bool(_active_rooms) and not _ms_subs

    _has_choice = bool(state.get("user_choice"))
    _has_asm = bool(state.get("assembly_confirmed"))
    _step_advanced = _step_now in _ADVANCED

    # ── 【残留检测 · 开始前】Bug#1 根因修复 ──────────────────────────────
    # 【用户要求】"在开始之前……都要自己测一场是否有子对话在项目栏中的"。
    #
    # 原缺陷：新对话发起任务时，上一轮残留的 step=user_selected 会让
    #   _in_progress 判定为真 → 返回 INIT_BLOCKED_IN_PROGRESS →
    #   用户被卡在"既不能续跑也不能重开"，只能手改 json（Bug#1 实测现象）。
    #
    # 修复：在"进行中"判定【之前】先跑一次残留体检并自动清理。
    #   · 若残留里【没有任何活着的房间】→ 判定为上一轮遗留，自动清掉
    #     （清 rooms/subagents/锁/门禁推进态），新任务得以正常 init；
    #   · 若确实【有活着的子对话】→ 不清理、不误杀，仍按"进行中"拦截，
    #     并在返回里明确告知是哪个房间在跑，避免误伤正在干活的任务。
    _residue = None
    _residue_cleaned = False
    # 【2026-10-29 G01】本行必须早于下面所有清理路径初始化 ——
    #   否则"先被 residue 清掉"时 zombies_cleaned 会引用未定义变量。
    _auto_cleaned_zombies = []
    _alive_live = []          # 【残留检测】当前确实活着的子对话（任何情况下都不得无视）
    _force_now = ("--force" in sys.argv)
    try:
        _pre = _residue_check(auto_clean=False)
        _alive_pre = _pre.get("alive") or []
        _alive_live = _alive_pre
        # ══ 【2026-12-25 第二轮 · BUG-01 修复】旧代码只在「有残留要清理 / 有活房间 / 检测失败」
        #   时才给 _residue 赋值；检测成功且一切干净的常见路径反而让 _residue 保持 None，
        #   于是 residue_note 落入「mode_gate 不可用，已跳过」分支 —— 两轮实测都复现的误报。
        #   现在无论结果如何都保留 _pre，让 residue_note 能如实区分「通过 / 失败 / 已跳过」。
        _residue = _pre
        _needs_clean = bool(_pre.get("has_residue")) or bool(
            _pre.get("gate_residue"))
        # 只在"无活房间"时自动清 —— 有活房间说明真在进行中，不能动
        if _needs_clean and not _alive_pre and not _force_now:
            # 【2026-10-29 G01 补强】把"这次清掉了哪些房间"记下来，
            #   否则这条更早的清理路径会把 G01 的僵尸分支抢先走完，
            #   返回里 zombies_cleaned 恒为空 → 调用方不知道发生过清理。
            try:
                _pre_rooms = sorted(
                    (json.load(open(os.path.join(STATE_DIR, "mode_state.json"),
                                    encoding="utf-8")) or {}).get("rooms", {}).keys())
            except Exception:
                _pre_rooms = []
            _residue = _residue_check(auto_clean=True)
            _residue_cleaned = True
            if _pre_rooms:
                try:
                    _auto_cleaned_zombies = _pre_rooms
                except Exception:
                    pass
            # 清理后重新载入门禁状态，避免用过期的内存副本继续判定
            state = load_state()
            _step_now = str(state.get("step") or "")
            _has_choice = bool(state.get("user_choice"))
            _has_asm = bool(state.get("assembly_confirmed"))
            _step_advanced = _step_now in _ADVANCED
            # mode_state 已被清空，僵尸判定依据随之失效
            _ms_rooms = {}
            _ms_subs = {}
            _active_rooms = []
            _zombie = False
        elif _needs_clean and _alive_pre:
            # 有活着的子对话 → 记录但不清理，交由下面的判定拦截
            _residue = _pre
    except Exception:
        _residue = None

    # ── 【Bug#1 补强 · 活子对话硬拦】────────────────────────────────────
    # 上一步只在"有残留"时才清理；但如果上一轮的房间【确实还活着】
    #   （心跳新鲜/平台侧刚登记），has_residue 为 False、step 可能还是 idle，
    #   此时 _in_progress 判定不成立 → 新任务被放行 → 两个任务同时抢 SW API。
    # 这是一条真实的缺口（测试用例 TEST4 暴露）。
    # 修复：只要有活着的房间且未加 --force，一律拒绝 init，并明确告知是谁在跑。
    #
    # ══ ★【实测缺陷 · 2026-10-13】僵尸房间会把新流程永久挡在门外 ═══════════
    # 现场：安装副本里残留 4 个旧流程房间（结构件/传动机构/壳体机架/支撑结构），
    #   心跳约 486s、**无任何产物、无子代理**，却因 SW_STALE_GRACE=600（10 分钟
    #   宽限期）仍被 residue-check 判为 running_unverified → _alive_live 非空
    #   → init 被 INIT_BLOCKED_ALIVE_SUBAGENTS 拒绝。
    # 后果（用户实测反馈）："总计子代理没用出来"，AI 无法进入新流程，
    #   只能退回旧路径 —— 表现得"改造完全没生效"。
    #
    # 判定修正：只有【真的可能还在干活】的房间才算活。判据（三选一即算活）：
    #   ① 有子代理登记（subagents 里能查到该房间）；
    #   ② 有产物落盘（该房间最近有 DSH_* 文件）；
    #   ③ 心跳非常新鲜（< 60s，说明刚刚还在上报）。
    # 三者都不满足 → 判为僵尸，允许自动清理并放行 init（这正是它该走的路）。
    def _room_maybe_working(x):
        try:
            room = x.get("room") or ""
            detail = str(x.get("detail") or "")
            # ① 有子代理登记
            _subs = state.get("subagents") or {}
            if room and room in _subs:
                return True
            # ② 有产物（detail 里会写 产物=True/False）
            if "产物=True" in detail:
                return True
            # ③ 心跳非常新鲜（detail 形如 心跳=12.3s）
            import re as _re
            _m = _re.search(r"心跳=([\d.]+)s", detail)
            if _m:
                try:
                    if float(_m.group(1)) < 60.0:
                        return True
                except Exception:
                    pass
            return False
        except Exception:
            return True      # 判定异常时保守认为"可能在工作"，不误杀

    _alive_real = [x for x in _alive_live if _room_maybe_working(x)]
    _zombies = [x for x in _alive_live if x not in _alive_real]

    if _zombies and not _force_now:
        # 全是僵尸 → 自动清理后放行；混合 → 只清僵尸、保留真活的
        try:
            _residue_check(auto_clean=True)
            _residue_cleaned = True
            state = load_state()
            _step_now = str(state.get("step") or "")
        except Exception:
            pass
        _alive_live = _alive_real

    if _alive_live and not _force_now:
        return {
            "ok": False,
            "gate": "INIT_BLOCKED_ALIVE_SUBAGENTS",
            "step": _step_now,
            "alive_subagents": [x.get("detail") or x.get("room") for x in _alive_live],
            "alive_count": len(_alive_live),
            "zombies_cleaned": ([x.get("room") for x in _zombies]
                                if _zombies else []),
            "error": ("【开始前残留检测】检测到 %d 个仍在活动的子对话/房间，"
                      "拒绝为同一工作区开启新任务。" % len(_alive_live)),
            "message": ("上一轮任务的房间仍在运行（有新鲜心跳/登记），"
                        "若此时 init 会与它们抢占 SolidWorks 与门禁状态。"),
            "hint": ("· 等它们跑完 → mode_gate.py room-status 核对后 room-end；"
                     "· 确认它们已无响应 → 用 interrupt_agent 停掉小屋，"
                     "再调 mode_gate.py residue-check --clean 清理；"
                     "· 确实要强行重开 → workflow_gate.py init \"<任务\" --force"),
        }

    # ══ 【Bug-02 修复】上一轮已 finished 且无残留 → 自动重置，不再拒绝 ══════
    # 原缺陷：上一轮任务走完收尾后，workflow_state 仍保留 step=finished 与
    #   user_choice/parallel_mode；用户想做【下一个任务】时首次 init 被
    #   INIT_BLOCKED_IN_PROGRESS 拒绝，提示"任务已在推进中" ——
    #   但上一轮其实已经彻底结束（无活房间、无残留子代理）。
    #   用户只能靠手改 json 或猜出 reset 才能继续（实测 Bug-02 现象）。
    #
    # 修复：finished 是【明确的终态】——它本身就表示"上一轮已结束"。
    #   只要 finished 且【没有活着的子对话】，init 直接把它当作"新任务开始"，
    #   自动完成任务级状态清理（等价于自动 reset + residue-check），
    #   并在返回里透明告知"已自动归档上一轮"。这样用户无需知道 reset 的存在。
    _prev_finished = (_step_now == "finished")
    _auto_new_task = False
    if _prev_finished and not _alive_live and not _force_now:
        _auto_new_task = True
        # 归档上一轮的可审计信息（清理前快照）
        _prev_archive = {
            "prev_step": _step_now,
            "prev_task": state.get("task"),
            "prev_finished_at": state.get("finished_at"),
            "prev_user_choice": state.get("user_choice"),
            "prev_parallel_mode": state.get("parallel_mode"),
            "prev_rooms": sorted(_ms_rooms.keys()),
        }
        # 清任务级状态：房间/子代理/锁/心跳/报告 + TASK_FINISHED 标记
        try:
            _reset_mode_rooms()
        except Exception:
            pass
        try:
            _mk = os.path.join(STATE_DIR, "TASK_FINISHED.json")
            if os.path.exists(_mk):
                os.remove(_mk)
        except Exception:
            pass
        # ── 重新载入并刷新全部判定变量（清理后状态已变）─────────────────
        # 【Bug-02 修复·关键】必须把 workflow_state 里的【任务级字段】也清掉，
        #   否则 _step_now 仍为 finished、_has_choice 仍为 True，
        #   下面的 _in_progress 判定照样成立 → 依旧返回 INIT_BLOCKED_IN_PROGRESS
        #   （这正是首次实现没生效的原因：只清了 mode_state，没清 workflow_state）。
        state = load_state()
        for _k in ("user_choice", "choice_detail", "parallel_mode",
                   "subagent_config", "finished_at", "assembly_confirmed",
                   "assembly_inputs", "assembly_confirmed_at", "param_depth",
                   "depth_answer", "mechanics_result", "context", "load_case_file"):
            state.pop(_k, None)
        save_state(state)
        state = load_state()
        _step_now = str(state.get("step") or "")
        _has_choice = bool(state.get("user_choice"))
        _has_asm = bool(state.get("assembly_confirmed"))
        _step_advanced = _step_now in _ADVANCED
        _ms_rooms = {}
        _ms_subs = {}
        _active_rooms = []
        _zombie = False
        _prev_finished = False

    # 只有"推进态 + 有真实进度痕迹"才算进行中；纯僵尸不算
    _in_progress = (_step_advanced and (_has_choice or _has_asm or bool(_ms_rooms))) \
                   and not _zombie
    _force = _force_now

    # ── 【2026-10-29 G01 修复】僵尸房间自动清理，不再拒绝 init ──────────
    # 实测：新任务第一次 init 就返回 gate=ZOMBIE_DETECTED（active_rooms=[结构件]，
    #   无任何子代理登记），用户/模型必须自己发现并先跑 reset 才能继续。
    #   这等于把"清残留"的活推给调用方 —— 而僵尸房间本来就【零产出、不可能在干活】，
    #   留着只会有害（挡住新任务、让看板显示幽灵房间）。
    # 现在：僵尸一律【自动清理后继续 init】，并把清理结果回传（zombies_cleaned
    #   + auto_cleaned=true），让调用方知道发生了什么。
    if _zombie and not _force:
        _auto_cleaned_zombies = sorted(_active_rooms)
        try:
            _rc = _residue_check(auto_clean=True) or {}
        except Exception:
            _rc = {}
        try:
            _reset_mode_rooms()
        except Exception:
            pass
        # 清理后重新载入判断依据（房间/子代理/推进态都已变）
        try:
            state = load_state()
        except Exception:
            pass
        _ms_rooms, _ms_subs, _active_rooms = {}, {}, []
        _zombie = False
        _step_now = str(state.get("step") or "")
        _has_choice = bool(state.get("user_choice"))
        _has_asm = bool(state.get("assembly_confirmed"))
        _step_advanced = _step_now in _ADVANCED
        _in_progress = False

    if (_in_progress or _zombie) and not _force:
        if _zombie:
            # 走到这里说明上面自动清理没生效（例如 _residue_check 抛异常）
            return {
                "ok": False,
                "gate": "ZOMBIE_DETECTED",
                "step": _step_now,
                "active_rooms": sorted(_active_rooms),
                "subagents": sorted(_ms_subs.keys()),
                "user_choice": state.get("user_choice"),
                "error": ("检测到【僵尸任务残留】：房间标记 active 但没有任何子代理登记，"
                          "说明上一轮的房间从未真正拉起子代理（零产出）。"),
                "message": ("这不是进行中的任务，可以安全重开。"
                            "直接执行 workflow_gate.py reset 清空残留，"
                            "或加 --force 强制重开: workflow_gate.py init \"<任务\" --force"),
                "hint": ("· 推荐：先 reset（清房间/僵尸记录/锁），再 init 重新开始；"
                         "· 或：init --force 由本命令自动完成清理。"),
            }
        _alive_detail = [x.get("detail") or x.get("room")
                         for x in ((_residue or {}).get("alive") or [])]
        return {
            "ok": False,
            "gate": "INIT_BLOCKED_IN_PROGRESS",
            "step": _step_now,
            "user_choice": state.get("user_choice"),
            "parallel_mode": state.get("parallel_mode"),
            "assembly_confirmed": bool(state.get("assembly_confirmed")),
            "active_rooms": sorted(_active_rooms),
            # 【残留检测】把"到底是谁在跑"讲清楚，便于判断该等还是该清
            "alive_subagents": _alive_detail,
            "error": ("检测到【进行中的任务】，已拒绝 init 以免把流程打回起点。"),
            "message": ("当前 step=%s，任务已在推进中（有活动房间与子代理）。"
                        "init 会重置 step 为 depth_asked，导致重复提问且无法回到总装确认态。"
                        % _step_now),
            "hint": ("· 想继续原任务 → 调 workflow_gate.py status 查看进度，"
                     "或 workflow_gate.py select 继续下一波；"
                     "· 若确认上一轮已结束（子对话都停了）→ 调 "
                     "mode_gate.py residue-check --clean 清残留后再 init；"
                     "· 确实要推翻重开 → 调 workflow_gate.py reset（先清空），"
                     "或显式加 --force: workflow_gate.py init \"<任务\" --force")
        }

    # ── 【BUG-12 修复】不再【无条件】强清残留 ────────────────────────────
    # 原缺陷：无论什么情况，init 末尾都硬调 _reset_mode_rooms()，
    #   把上一轮的房间/subagent/锁/心跳/报告全部抹掉。后果：
    #     · 用户只是想"重新走一遍门禁"（或误调 init），上一轮的完成记录被毁，
    #       造成"数据凭空消失"、无法审计、也无法 resume；
    #     · 与前面精心设计的 IN_PROGRESS / ALIVE 保护自相矛盾 ——
    #       前面刚判定"可以重开"，后面又把一切清空，保护形同虚设。
    # 修复策略（最小破坏）：
    #   · 【先】抓取清理前快照（必须在任何 reset 之前，否则审计信息失真）；
    #   · 没有残留 → 完全不动 mode_state（纯新任务，零副作用）；
    #   · 有残留且【无活房间】→ 才清理，并把"清了什么"透明回传；
    #   · 有活房间 → 前面已拦截返回，根本走不到这里。
    _pre_reset_snapshot = {}
    _need_reset = False
    try:
        _ms_now = {}
        _msp = os.path.join(STATE_DIR, "mode_state.json")
        if os.path.exists(_msp):
            with open(_msp, "r", encoding="utf-8") as _mrf:
                _ms_now = json.load(_mrf) or {}
        _rooms_now = _ms_now.get("rooms") or {}
        _subs_now = _ms_now.get("subagents") or {}
        _lk_now = _ms_now.get("sw_lock") or {}
        _hist_now = _ms_now.get("subagent_history") or []
        _pre_reset_snapshot = {
            "rooms": sorted(_rooms_now.keys()),
            "subagents": sorted(_subs_now.keys()),
            "has_lock_owner": bool(_lk_now.get("owner")),
            "queue": _lk_now.get("queue") or [],
            "history_count": len(_hist_now),
        }
        # 只要还有房间/子代理/历史/锁残留，才需要清
        _need_reset = bool(_rooms_now or _subs_now or _hist_now
                           or _lk_now.get("owner") or (_lk_now.get("queue") or []))
    except Exception:
        _need_reset = False
    # ── 僵尸态 + --force：也纳入统一清理（快照已在上面抓取）──────────────
    if _zombie and _force:
        _need_reset = True
    if _need_reset:
        try:
            _reset_mode_rooms()
        except Exception:
            pass
    # ── 【旧局残留清理】新任务开始时，把"上一局的全局凭据"归档，
    #    避免新对话被旧产物误导（用户反馈：删了旧对话，新对话仍显示旧产物）。
    #    注意：只动【全局老路径】，不动 reports/<task_id>/ 下任何东西
    #    （那是按任务隔离后的正常存放处，按局保留以便审计）。
    try:
        _archived = _purge_old_credentials()
        state["legacy_state_purged"] = _archived
    except Exception as _e:
        state["legacy_state_archived"] = {"ok": False, "error": repr(_e)}

    # ══ 【BUG-08 修复】载荷工况必须按任务隔离，绝不能让上一局的静默沿用 ══════
    # 现场：本任务 init 之后，tools/load_cases/gate_load_case.json 里躺着的仍是
    #   上一轮"分析接线回归：小型压装机"的内容 —— Q235 / 50000N / [100,100,100] /
    #   汽车语义的三向工况。若不手动重跑 provide_context，减速器就会被按
    #   50kN 压装力、100mm 立方域、Q235 去校核，**强度与寿命结论全错，而且门禁不报错**。
    #   "静默的错误基准"比报错危险得多 —— 报错会停，错基准会一路跑到底。
    #
    # 修法：init 时检查该文件 meta 里有没有"属于别的任务"的证据，有就归档到
    #   .stale/ 并记录到 state。为什么归档而不是删除：它是上一局的校核基准，
    #   出问题时要能追溯；但本任务绝不能再用。
    try:
        _lc_dir = os.path.join(STATE_DIR, "load_cases")
        _lc_file = os.path.join(_lc_dir, "gate_load_case.json")
        _lc_stale = None
        if os.path.exists(_lc_file):
            _old_lc = None
            try:
                with open(_lc_file, "r", encoding="utf-8-sig") as _lf:
                    _old_lc = json.load(_lf) or {}
            except Exception as _e:
                _old_lc = {"_unreadable": repr(_e)}
            _old_meta = (_old_lc or {}).get("meta") or {}
            _old_tid = _old_meta.get("task_id")
            _old_title = str(_old_meta.get("title") or "")[:120]
            _old_gen = str(_old_meta.get("generated_at") or "")
            # ══ 判据（任一命中即视为上一局残留）═══════════════════════════
            #   ① meta 明确带 task_id 且不等于本任务；
            #   ② 有 task_id 且【等于】本任务 → 就是本任务的载荷，绝不归档；
            #   ③ 没有 task_id（老格式）→ **用生成时间判**，不用标题。
            #
            # ══ 【2026-11-19 · 现场 20261119_173044】标题判据把本任务自己杀掉 ══
            # 现场：本任务描述 "设计一台单级圆柱齿轮减速器（含箱体、齿轮轴…）"，
            #   而载荷文件 title = "建造一个单级圆柱齿轮减速器（含箱体、箱盖…）"
            #   —— 同一个东西，一个说"建造"一个说"设计"。
            #   旧判据 _old_title[:20] not in task_desc 直接判成"其它任务"，归档进 .stale/。
            #   后果：17:32-19:23 全程 gate_load_case.json **不存在**，
            #   review 每一轮都登记同一条 blocking 异议 rv11-loadcase-unreadable，
            #   而 commit 的硬规则是"有 blocking gap 就不许 commit" —— 永远走不过去，
            #   step 1.1 白跑 5 轮、126 分钟、0/63。
            #
            # 为什么标题判据天生不可靠：
            #   载荷文件的 title 来自**上一次任务**的描述文本，两次任务只要措辞不同
            #   （"设计一台…" vs "建造一个…"），前 20 字就必然不匹配。
            #   而"是不是本任务的残留"这件事，时间戳能给出**确定性**答案，标题只能猜。
            #
            # 现在的口径：
            #   · 有 task_id → 只认 task_id 相等，相等即本任务（不归档）；
            #   · 无 task_id → 看 generated_at / 文件 mtime：只有比现在早超过
            #     STALE_MIN_AGE_SEC 才可能是上一局的残留；刚生成的一律不归档；
            #   · 时间也拿不到 → **不归档**（宁可让旧基准过关一次，
            #     也不能把本任务自己的载荷杀掉 —— 后者是必死，前者只是可能偏）。
            _is_stale = False
            _why = ""
            _this_task_id = str(state.get("task_id") or "")
            if _old_tid:
                if str(_old_tid) != _this_task_id:
                    _is_stale, _why = True, "meta.task_id=%s 属于其它任务" % _old_tid
            else:
                _STALE_MIN_AGE_SEC = 3600
                _age = None
                if _old_gen:
                    for _fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
                        try:
                            _age = time.time() - time.mktime(
                                time.strptime(str(_old_gen).strip(), _fmt))
                            break
                        except Exception:
                            continue
                if _age is None:
                    try:
                        _age = time.time() - os.path.getmtime(_lc_file)
                    except Exception:
                        _age = None
                if _age is None:
                    _why = "无 task_id 且无法判定生成时间 —— 保守起见不归档"
                elif _age > _STALE_MIN_AGE_SEC:
                    _is_stale, _why = True, (
                        "无 task_id，且生成于 %.0f 分钟前（超过 %d 秒残留阈值）"
                        % (_age / 60.0, _STALE_MIN_AGE_SEC))
            if _is_stale:
                _stale_dir = os.path.join(_lc_dir, ".stale")
                os.makedirs(_stale_dir, exist_ok=True)
                _stamp = time.strftime("%Y%m%d-%H%M%S")
                _dest = os.path.join(_stale_dir, _stamp + "-gate_load_case.json")
                try:
                    os.replace(_lc_file, _dest)
                    _lc_stale = {"from": _lc_file, "to": _dest, "why": _why,
                                 "old_title": _old_title, "old_generated_at": _old_gen}
                except Exception as _e:
                    _lc_stale = {"ok": False, "error": repr(_e), "why": _why}
        state["load_case_stale_archived"] = _lc_stale
    except Exception as _e:
        state["load_case_stale_archived"] = {"ok": False, "error": repr(_e)}

    state["step"] = "mode_confirm_asked"
    state["task"] = task_desc
    state["created_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    # ══ 【2026-12-10 · 专家卡】新任务一律固定分析引擎 ══════════════════
    # 用户要求：「给每个新任务固定分析引擎」。这里由**服务端配置**决定，
    # 不是模型参数，也不接受命令行覆盖 —— 否则模型可以自己"退回旧引擎"。
    # 旧任务（升级前建立）按它们已记录的引擎收尾，新任务一律 seven_v03。
    state["analysis_engine"] = ANALYSIS_ENGINE
    state.pop("engine_override", None)
    _root_sid = _ensure_seven_stage_root(state)
    if not _root_sid:
        # 宿主没注入会话 id → 专家卡 start 无法核对，整个分析流程起不来。
        # fail-closed：把原因写进状态，init 的返回体会显式告警。
        state["seven_stage_blocked"] = ("SEVEN_STAGE_ROOT_SESSION_MISSING: "
                                        "宿主未注入 DSH_SESSION_ID / DSH_ROOT_SESSION_ID，"
                                        "工程分析插件无法核对真实根会话。")
    # ── 【FL-02 修复】记录本次流程的起始时刻，供 select 做时序校验 ────────
    # 实测缺陷：workflow_state.json 里的残留状态（上一次正常流程留下的
    #   step=mechanics_done）可让新的 select 直接通过，跳过 init 与两段提问。
    # 修复思路：init 时写 session_started_ts（单调时间戳），
    #   provide_context 每推进一步写对应的 *_ts；
    #   select 校验"这些阶段时间戳都存在且不早于 session_started_ts"，
    #   从而拒绝"只靠残留状态推进"的调用。
    state["session_started_ts"] = time.time()
    state["depth_asked_ts"] = None
    state["context_asked_ts"] = None
    state["mechanics_done_ts"] = None
    # ══ 【BUG-12/五修复 · 现场 2026-11-29 / 2026-12-01】载荷字段必须整组清空 ══
    # 现场：分析全部跑完，但 gate_load_case.json 始终没有落盘，
    #   12 字段设计规格全被"值留空、标缺口"占位，分析实质是空壳框架。
    #
    # 根因（两处叠加，第二处以前没人查过）：
    #   ① 本函数只把 mechanics_done_ts 置空，却【保留】了上一任务的
    #      mechanics_result / load_case_file / load_is_estimate。
    #      于是新任务一开始就"看起来已经有载荷结论"，而 select 的
    #      FL-02 时序校验只看 mechanics_done_ts —— 这一层能过；
    #   ② 更糟的是 load_case_file 仍指向上一任务的文件路径，
    #      专家卡插件把这个路径原样带进任务包（index.js 只判断
    #      isAbsolute，不校验存在），于是读到的是
    #      **上一局残留的基准**，或者读不到却因为"路径存在"而不报 pending。
    #   "静默的错误基准"比报错危险得多：报错会停，错基准会一路跑到底
    #   —— 这正是 BUG-08 当初归档文件想解决的问题，但归档了文件却没清状态。
    #
    # 修法：新任务把【与载荷有关的一整组字段】全部回到初始值。
    #   只清 mechanics_done_ts 是不够的（那就是这次的现场）。
    #   注意 mechanics_result 置 None 而不是 pop：保持键存在、语义明确，
    #   下游 .get() 的行为一致，且状态文件里能看出"本任务尚无载荷"。
    state["mechanics_result"] = None
    state["load_case_file"] = None
    state["load_is_estimate"] = None
    state["load_confirmed_at"] = None
    state["load_confirmed_value"] = None
    state["load_confirmed_answer"] = None
    # 上下文与已选方案同理：新任务不许沿用上一局的分析文本。
    state["context"] = None
    state["user_choice"] = None
    state["choice_detail"] = None
    state["parallel_mode"] = None
    # ── 【观察点1/5 修复】为新任务创建隔离的交付目录 ─────────────────────
    # 原缺陷：新旧任务共用同一交付目录 → 同名零件直接覆盖上一轮成果且无提示。
    _wd_info = prepare_task_workdir(task_desc, state)
    if _wd_info.get("ok"):
        state["task_id"] = _wd_info.get("task_id")
        state[WORKDIR_STATE_KEY] = _wd_info.get("work_dir")
    state["assembly_confirmed"] = False
    state["assembly_inputs"] = None
    state["finished_at"] = None
    state["param_depth"] = None
    # ══ 【BUG-12 修复】上一局的房间草案 / 编制不得带进新任务 ═══════════════
    # 现场：新任务 init 后 roomProposal 仍是上一轮的 7 房间（总装验证/工程图
    #   因 parts 为空被 DUPLICATE_OR_EMPTY_ROOM_OWNERSHIP 拒）—— 说明草案
    #   跟着任务一起"继承"了。新任务必须从"没有编制"开始。
    for _k in ("roomProposal", "room_proposal", "rooms_planned", "waves"):
        state.pop(_k, None)
    save_state(state)
    # ── 【未记录 BUG 修复】新任务开始时，把 task_id 同步进 mode_state ───────
    # 目的：让 mode_state 里的房间能按"归属任务"被识别。
    #   否则上一轮遗留的 active 房间（实测有 3 个）无法判定归属，
    #   会被守卫当成"本轮仍在进行"，导致任何新会话都结束不了。
    #   同时【归档】上一轮遗留的 active 房间：它们既不是本轮任务，
    #   也不该继续占用 active 标志。
    try:
        import mode_gate as _mg_init
        _ms = _mg_init.load_state()
        _tid_new = state.get("task_id") or ""
        _archived = []
        for _n, _v in list((_ms.get("rooms") or {}).items()):
            if not isinstance(_v, dict):
                continue
            _rt = _v.get("task_id")
            if _v.get("active") and _tid_new and _rt and str(_rt) != str(_tid_new):
                _v["active"] = False
                _v["failed_at"] = _v.get("failed_at") or time.time()
                _v["archived_reason"] = "属于上一轮任务 %s，新任务开始自动归档" % _rt
                _archived.append(_n)
        if _tid_new:
            _ms["task_id"] = _tid_new
        _mg_init.save_state(_ms)
        if _archived:
            state["mode_state_stale_rooms_archived"] = _archived
            save_state(state)
    except Exception:
        pass
    # 【Bug3】新任务开始 → 清除"任务已完成"标记，
    # 否则上一任务的完成标记会让守卫在本任务中错误放行。
    try:
        _mk = os.path.join(STATE_DIR, "TASK_FINISHED.json")
        if os.path.exists(_mk):
            os.remove(_mk)
    except Exception:
        pass
    return {"ok": True, "step": "mode_confirm_asked", "task": task_desc,
            "analysis_engine": state.get("analysis_engine"),
            "seven_stage_root_session_id": state.get(SEVEN_STAGE_ROOT_KEY),
            "seven_stage_blocked": state.get("seven_stage_blocked"),
            # ── 【模式二新流程 · 第一步】确认模式 + 并行策略 + 是否 AI 自主 ──
            # 这是"流程重排"的落点：init 直接给出**新的第一步**，
            # 而不是旧的"第 0 题参数需求强度"（那已后移到第 2 步）。
            "first_step": "mode_confirm",
            "message": _mode_confirm_message(task_desc, state),
            "flow_order": [
                "1. 确认模式（模式二）+ 并行策略 D/E + 是否 AI 自主 A/B/C  ← 本次",
                # 【BUG-2 修复 · 2026-11-28】这里原先还写着「题数区间：强 10~50、弱 5~10」，
                #   而题数配额早在分析引擎换代时就删掉了（见下面 provide_context 返回的
                #   question_budget.note：「分析引擎不设题数配额」）。两处自相矛盾，
                #   会让模型以为仍有 10~50 的硬约束，凭空凑题或不敢提问。
                "2. 强需求/弱需求（决定设计范围详略；工程分析不设题数配额）",
                "3. 按实际条件缺口提问",
                "4. 多子代理并行建零件（数量由工程分析结论决定）",
                "5. 总装与验证 → 出图",
            ],
            # ── 【残留检测】把"开始前清掉了什么"透明地报给用户 ──────────
            # ★ 新任务开始前【强制清空】旧凭证的结果（用户要求：每局凭证必须干净）
            "legacy_state_purged": state.get("legacy_state_purged"),
            # ── 【2026-10-29 G01 修复】僵尸房间已自动清理（不再拒绝 init）────
            "auto_cleaned": bool(_auto_cleaned_zombies),
            "zombies_cleaned": list(_auto_cleaned_zombies),
            "auto_clean_note": (
                ("【G01 修复】上一轮僵尸房间已自动清理（%s）——房间标记 active 但从未"
                 "拉起子代理、零产出。直接继续即可，无需手动 reset。"
                 % "、".join(_auto_cleaned_zombies))
                if _auto_cleaned_zombies else None),
            "residue_cleaned": bool(_residue_cleaned or _need_reset or _auto_cleaned_zombies),
            "residue_actions": ((_residue or {}).get("actions") or []) if _residue_cleaned else (
                (["【BUG-12】init 清理上一轮 mode_state 残留"] if _need_reset else [])),
            # 【BUG-12】把清理前快照回传，做到"清可审计、没清也可确认"
            "mode_state_reset": bool(_need_reset or _auto_new_task),
            "mode_state_snapshot_before_reset": _pre_reset_snapshot,
            # ── 【观察点1/5 修复】新任务的隔离交付目录 ────────────────────
            "work_dir": state.get(WORKDIR_STATE_KEY),
            "task_id": state.get("task_id"),
            # ── 【BUG-观察-1 修复】把"零件/图纸到底存哪"明确回传 ───────────
            # 原缺陷：只回传 work_dir 一个候选落点，且它与 delivery_root（父目录）
            #   同以"交付"命名却语义不同 → 小屋据 cwd 存零件、总装按 work_dir 找
            #   零件，两处对不上（竞速小车任务现场）。
            # 现在：显式给出 parts_dir / drawings_dir / save_dir_hint，
            #   小屋 prompt 必须原样使用 save_dir_hint 作为保存目录。
            "parts_dir": _wd_info.get("parts_dir"),
            "drawings_dir": _wd_info.get("drawings_dir"),
            "scripts_dir": _wd_info.get("scripts_dir"),
            "save_dir_hint": _wd_info.get("save_dir_hint"),
            "dir_semantics": _wd_info.get("dir_semantics"),
            "work_dir_note": (
                ("【观察点1/5 修复】已为本任务创建独立交付目录 %s —— "
                 "同名零件不会覆盖上一轮成果；如需改到别处，用 "
                 "workflow_gate.py work-dir <绝对路径>。"
                 "【BUG-观察-1 修复】★零件一律存 parts_dir=%s，"
                 "工程图存 drawings_dir=%s；"
                 "不要存到 work_dir 之外、更不要存到 delivery_root（所有任务的上层根）。"
                 % (state.get(WORKDIR_STATE_KEY) or "（创建失败，沿用默认）",
                    _wd_info.get("parts_dir") or "（未创建）",
                    _wd_info.get("drawings_dir") or "（未创建）"))
                if _wd_info.get("ok") else
                ("⚠️ 交付目录创建失败（%s），将沿用默认目录 —— "
                 "注意同名零件可能覆盖上一轮成果。" % _wd_info.get("error"))),
            # ── 【观察点 7 修复】任务描述提到"如图"却没有图片附件时主动提示 ──
            # 实测：用户写"比赛路线如图所示"，但对话里没有实际附件。
            #   门禁当时毫无提示，主对话也没主动索取 → 设计基于默认赛道，
            #   最终成果与真实比赛场地不符（发现时已出完图）。
            # 这里只做【关键词探测 + 提示字段】，不阻断流程：
            #   真正的判断（"确实没附件"）只有主对话/用户知道，
            #   门禁的职责是把这件事【显式摆到台面上】。
            "image_missing_hint": _image_ref_hint(task_desc, state),
            # ── 【Bug-02 修复】上一轮 finished 后自动开新任务（无需手动 reset）──
            "previous_task_archived": bool(_auto_new_task),
            "previous_task_snapshot": (_prev_archive if _auto_new_task else None),
            "auto_new_task_note": (
                "上一轮任务已处于 finished 终态，已【自动归档】其任务级状态"
                "（房间/子代理/锁/心跳/报告 + TASK_FINISHED 标记），本次 init "
                "直接作为新任务开始 —— 无需手动 reset（Bug-02）。"
                if _auto_new_task else None),
            "mode_state_note": (
                ("已清理上一轮残留：房间 %s / 子代理 %s / 锁持有者 %s"
                 % (_pre_reset_snapshot.get("rooms"),
                    _pre_reset_snapshot.get("subagents"),
                    _pre_reset_snapshot.get("has_lock_owner")))
                if _need_reset else
                "无上一轮残留，未改动 mode_state（本次 init 零副作用）"),
            # ── 【BUG-观察-5 修复】init 也给出跨文件一致性结论 ────────────
            #   报告曾以为 init 返回里有 sync 字段，实际【没有】（只有
            #   mode_state_reset / mode_state_snapshot_before_reset）。
            #   这里补上权威的跨文件检查，让 init 阶段就能发现残留分裂。
            "sync": _cross_file_sync(),
            # ── 【2026-12-26 · BUG-05 修复】交付根下 SolidWorks 临时锁文件 ~$* 提示 ──
            #   只提示、不删除（锁文件可能属于仍存活的 SW 实例）。旧残留检测只查
            #   房间/子代理，导致残留 14 个 ~$*.SLDPRT 时仍报“未检出残留”。
            "sw_lock_files": (_sw_locks := (
                _scan_sw_lock_files(_wd_info.get("delivery_root") or _default_delivery_root())
                if _wd_info.get("ok") else {"ok": True, "count": 0, "files": []})),
            "sw_locks_note": (
                ("⚠️ 交付根目录检出 %d 个 SolidWorks 临时锁文件（~$*），可能导致后续保存失败或"
                 "误报“文件被占用”：%s（仅提示，未删除；请确认无 SolidWorks 占用后手动清理）"
                 % (_sw_locks.get("count", 0),
                    "、".join((_sw_locks.get("files") or [])[:8])
                    + (" 等" if _sw_locks.get("count", 0) > 8 else "")))
                if _sw_locks.get("count", 0) > 0 else None),
            "residue_note": (
                ("⚠️ 开始前残留检测失败（%s）—— 未能确认是否存在上一轮残留，"
                 "请检查 mode_gate.py residue-check 是否可用。"
                 % ((_residue or {}).get("error") or "未知错误"))
                if (_residue is not None and _residue.get("ok") is False)
                else
                ("⚠️ 开始前检出并清理了上一轮对话残留（%d 项操作）：%s。"
                 "这原本会导致 init 被 IN_PROGRESS 拦截（Bug#1）。"
                 % (len((_residue or {}).get("actions") or []),
                    "；".join(((_residue or {}).get("actions") or [])[:6])))
                if _residue_cleaned else
                ("开始前残留检测通过：未检出上一轮子对话/任务残留。"
                 if _residue is not None else
                 "开始前残留检测未执行（mode_gate 不可用，已跳过）。")),
            # 【BUG-1 修复 · 2026-11-28】这里原先写的是「请先把第 0 题（参数需求强度）问给用户」，
            #   与同一份返回里的 message「第 1 步 / 共 3 步：模式与策略」直接矛盾 ——
            #   按 next_command 字面执行会跳过模式确认两问、先问参数强度，流程错乱。
            #   参数需求强度是【第 2 步】（见 depth_asked），第 1 步就是把模式确认两问的
            #   答案回填给 provide_context。
            "next_command": ("请先把上面【模式确认】的两项固定问题（① 并行策略 D/E、"
                             "② 搭建方式 A/B/C）问给用户；拿到答案后调用：\n"
                             "  python \"<工程模式根目录>\\tools\\workflow_gate.py\" "
                             "provide_context \"<两项答案原文>\"\n"
                             "⚠️ 第一个 provide_context 回填的是【模式与策略】，"
                             "不是参数需求强度（那是第 2 步）。\n"
                             "⚠️ 本环境没有 workflow-gate-* 这类 DSH 工具，"
                             "真实入口就是上面这条命令行（BUG-03）。")}

def _choice_qs_fallback():
    """choice_contract 不可用时的兜底题面（与固定两问保持一致）。"""
    return [
        {"id": "build_mode", "question": "请选择搭建方式（A/B/C）",
         "options": [{"label": "A"}, {"label": "B"}, {"label": "C"}]},
        {"id": "parallel_mode", "question": "请选择并行策略（D/E）",
         "options": [{"label": "D"}, {"label": "E"}]},
    ]


def cmd_provide_context(context_text):
    """【问题2 修复】两段式状态机。

    第一段：step=depth_asked，收到的是对【第 0 题】的回答
        → 判定 depth（full/lite）→ step=context_asked → 返回第二段问题
    第二段：step=context_asked，收到的是对【第二段全部问题】的回答
        → 力学估算 → step=mechanics_done → 返回 A/B/C + D/E 选项

    ── 【观察点 5 修复】`context_text` 支持的【回答格式】────────────────
    必须【原样透传】用户/主对话给出的回答原文（不要自己改写、概括或翻译），
    因为解析依赖用户写下的数字与关键词。按题号识别，以下格式均受支持：

      ✅ 逐题一行（推荐，最稳）：
           1. 轴承支架
           2. 你决定
           3. 10kg
      ✅ 自然语言分段 / 带编号的连续文本：
           "不强：先出大致结构即可 1.轴承支架;2.你决定;3.10kg;4.静态保持;5.无"
      ✅ Markdown 列表（`- 10kg`）或有序列表（`1. 10kg`）
      ✅ JSON 对象（`{"3": "10kg"}`）—— 键为题号

      ⚠️ 解析是"按题号/关键词"的宽松匹配，因此：
        · Markdown 表格（`| 3 | 10kg |`）**不保证**正确解析；
        · 多行自由文本若没有题号，可能被当成同一题的答案；
        · 数字请与单位一起写（`10kg` / `100N`），否则会被当成无载荷信息。

    载荷数值只认用户明确写出的量（`100N` / `10kg` / `0.1kN`）；
      "冲击/动态"这类关键词**只决定动载系数**，不会放大用户给的额定值。
    """
    _root_guard = _require_root_session("provide_context")
    if _root_guard:
        return _root_guard
    state = load_state()
    step = state.get("step")
    nl = chr(10)

    # ── 第 1 段（模式二新流程的第一步）：收模式确认 + 并行策略 + 是否 AI 自主 ──
    # 用户要求的第一步：确认模式 → 问并行/串行 → 问是否 AI 自主。
    # 收到回答后，再进入第 2 步（强/弱需求），因此这里只做"记录 + 追问"。
    if step == "mode_confirm_asked":
        _choice_pre, _parallel_pre = _extract_choice_parallel(context_text)
        state["mode_confirmed_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
        state["mode_confirm_answer"] = context_text or ""
        state["mode2_confirmed"] = True
        if _choice_pre:
            state["prefill_choice"] = _choice_pre
        if _parallel_pre:
            state["prefill_parallel"] = _parallel_pre
        # 第 1 步的提问时刻 → 满足 select 的 FL-02 时序校验（depth_asked_ts）
        state["depth_asked_ts"] = time.time()
        state["step"] = "depth_asked"
        save_state(state)
        return {
            "ok": True,
            "step": "depth_asked",
            "mode_confirmed": True,
            "parsed": {"choice": _choice_pre, "parallel": _parallel_pre},
            "message": _ask_depth_question(state.get("task")),
            "next_command": ("请把上面的【参数需求强度】问给用户；用户回答后再次调用：\n"
                             "  python \"<工程模式根目录>\\tools\\workflow_gate.py\" "
                             "provide_context \"<强需求/弱需求的回答原文>\"\n"
                             "⚠️ 是命令行脚本，不是 DSH 工具（BUG-03）。"),
            "note": ("已确认模式二。解析到的预选项："
                     "搭建方式=%s、并行策略=%s（若未解析出，select 时再显式给出即可）。"
                     % (_choice_pre or "未识别", _parallel_pre or "未识别")),
        }

    # ── 第 2 段：判定参数需求深度，给出题数预算 + 按需提问指引 ──────────
    if step == "depth_asked":
        # ── 【问题1 修复】第0题由模型用系统问题问；此处据其回答定深度 ──
        depth = resolve_depth(context_text)
        state["param_depth"] = depth
        state["depth_answer"] = context_text
        # 用第0题答案一并参与力学估算的关键词匹配（"大型/重型"等可能写在这里）
        state["context"] = context_text or ""
        state["step"] = "context_asked"
        # 【FL-02】记录"第二段提问已推进"的时刻（供 select 时序校验）
        state["depth_asked_ts"] = time.time()
        state["context_asked_ts"] = time.time()
        save_state(state)
        total = 0
        # ── ★【已移除 · 流程重排】────────────────────────────────────────
        # 原代码在此处产 `_fixed_qs`（A/B/C 搭建方式 + D/E 并行策略），
        # 与 init 的 `_mode_confirm_message` **重复** → 用户被问了两遍
        #   （实测反馈："A，B，C，D，E这俩个问题合集问了俩次，疑似是旧问题
        #     没有删完"）。A/B/C + D/E 现在是【第 1 步 init 的职责】，
        # 本段（第 3 步）不得再输出它们。故删除该行，保留说明以防回归。
        #   _fixed_qs = _cc.questions_payload() if _cc is not None else _choice_qs_fallback()

        # ══ 【模式二新流程】把"题数"从写死的份数改为【区间 + 按需提问】══════
        # 用户口径：
        #   「强需求的18题限制取消，但是最少不能少于10但是可以等于10，
        #     不能超过50题；弱需求取消5题，但不能少于5题或者可以等于5题，
        #     但不能超过10题。所有的问题都要交给AI自己分析。」
        #
        # 因此：
        # ══ 【2026-12-10 · 专家卡】不再有题数配额 ══════════════════════
        # 旧实现这里调 mode2_flow.set_depth 登记"强 10~50 / 弱 5~10"的题数区间，
        # 并要求每题挂到某个阶段上。专家卡把真人澄清
        # （question → capture → interpret）整体交给了宿主插件：
        #   · 何时问，由插件登记的**明确决策缺口**决定，不看配额；
        #   · 原话必须来自宿主消息（模型自己写的文本无法冒充真人原话）；
        #   · 答完后由总计子代理 interpret 分类并回退到受影响的最早小步。
        # 因此这里只保留"设计范围（详细/精简）"的选择，题数校验整段删除。
        _m2mod, _m2err = _m2_require()
        _budget = None
        if _m2mod is not None:
            _budget = {
                "engine": ANALYSIS_ENGINE,
                "label": ("详细设计范围（强需求）" if depth == "full"
                          else "精简设计范围（弱需求）"),
                "asked": None, "min": None, "max": None,
                "note": ("工程分析不设题数配额：真人澄清由插件的 "
                         "question → capture → interpret 三段接管，"
                         "以插件登记的明确决策缺口为准。"),
            }

        # ══ 【BUG-8 修复】环境体检前置到"开工之前" ═════════════════════════════
        # 现场：用户/模型一路顺畅走到 attach → launch → bind → frame，
        #   才在 search 那一步撞墙，前面全部白做。
        # 分析真正的硬性环境依赖现在只剩两条（联网 key 依赖已随 BUG-1 移除，
        #   搜索改由插件发工单、真实主对话用宿主 web_search 执行）：
        #     ① 分析状态目录（DSH_SEVEN_STAGE_STATE_DIR 或 <workflow 目录>/seven_stage）
        #     ② 插件已加载（内嵌在 engineering preset 里，无需单独配置）
        # 这里的体检是【只读探测 + 显式披露】，不阻断流程（避免误报把新用户卡死），
        # 但只要有问题，就在 message 最前面打 ⚠️ 大标题并给出修法。
        _env_checks = []
        _sd_env = os.environ.get("DSH_SEVEN_STAGE_STATE_DIR") or ""
        if _sd_env and not os.path.isabs(_sd_env):
            _env_checks.append({
                "id": "seven_stage_state_dir_not_absolute",
                "level": "error",
                "detail": "DSH_SEVEN_STAGE_STATE_DIR 不是绝对路径：%r" % _sd_env,
                "fix": "改成绝对路径，例如 C:\\Users\\<你>\\.dsh\\.agent-presets\\engineering\\tools\\seven_stage",
            })
        else:
            try:
                # 直接复用 Python 闸门的解析函数 —— 保证体检读的和 attach 写的是同一口径，
                # 不能另起一套推导（那正是"Node 写 A 目录、Python 读 B 目录"的老坑）。
                # 延迟导入：workflow_gate 顶层不依赖 expert_stage_gate，避免循环引用。
                sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
                import expert_stage_gate as _ssg
                _sd_probe, _sd_src = _ssg.state_dir_for(None)
            except Exception as _e:
                _sd_probe, _sd_src = None, "probe_failed:%r" % (_e,)
            if _sd_probe and not os.path.isdir(os.path.dirname(_sd_probe)):
                _env_checks.append({
                    "id": "seven_stage_state_dir_missing",
                    "level": "warn",
                    "detail": "分析状态目录的父目录不存在（首次运行会自动创建）：%s"
                              % os.path.dirname(_sd_probe),
                    "fix": "正常可忽略；若 start 报 STATE_DIR 相关错误，检查 DSH_SEVEN_STAGE_STATE_DIR。",
                })
        # 载荷工况文件：分析角色要靠它拿额定载荷/材料/安全系数（插件会注入任务包）
        _lc_probe = state.get("load_case_file")
        if _lc_probe and not os.path.exists(_lc_probe):
            _env_checks.append({
                "id": "load_case_missing",
                "level": "warn",
                "detail": "载荷工况文件不存在：%s" % _lc_probe,
                "fix": "力学估算那一步（provide_context 第 3 次）会重新落盘；若仍缺失，"
                       "分析角色会拿到 loadCase=null，届时需人工补载荷。",
            })
        return {
            "ok": True,
            "step": "context_asked",
            "env_check": {
                "ok": not any(x["level"] == "error" for x in _env_checks),
                "checked": ["seven_stage_state_dir", "plugin_loaded", "load_case_file"],
                "issues": _env_checks,
                "note": ("联网不再需要任何 key：分析阶段只读手册索引，"
                         "需要外部事实时由主对话用宿主内置 web_search 执行。"),
            },
            "param_depth": depth,
            "param_depth_label": "强需求(全量)" if depth == "full" else "不强(精简)",
            "question_count": total,
            # ── 【2026-12-10 · 专家卡】不再有题数配额 ───────────────────────
            # 旧字段 question_budget / budget_enforced_by / budget_error 保留键名，
            # 但内容改为专家卡语义（engine + 澄清链路），且**不再有 min/max**。
            "question_budget": _budget,
            "budget_enforced_by": None,     # 十阶段的题数校验已删除
            "budget_error": _m2err,
            "analysis_engine": ANALYSIS_ENGINE,
            "mandatory_contract": {
                "enforced": bool(_cc is not None),
                "stage": "context",
                "mode": "on_demand",
                "required_questions": None,   # 工程分析没有固定题数
                "clarify_contract": ("status.question → ask_user_question → capture"),
                "must_use": "ask_user_question",
                "rule": (
                    "工程分析不设题数区间：真人澄清由插件按【工程输入与审核节点】触发。"
                    "插件把问题写进 status.question，真实主对话用 ask_user_question "
                    "原样问用户，再用 action=capture 回填【宿主答复的消息 ID】。"
                    "禁止用正文文字代替提问，禁止模型自己编写「用户答复」。"
                    "★ 现场输入变化时用 action=revise：受影响的任务及其下游结果、"
                    "人工批准全部作废，已登记的建模编制也随之失效，必须重新 register-design。"),
            },
            # ── 【2026-12-10 · 只保留专家卡一条路径】────────────────────────
            # 现场：这里原来按"有没有配卡库"分叉，同时给出七阶段与专家卡两条路径，
            #   模型两边都试、用户看到两条互相矛盾的下一步。
            # 现在只有一条：专家卡（engineering_analysis_step）。七阶段代码已删除。
            "message": nl.join([
                "已识别设计范围: 【%s】（分析不设题数配额，澄清按决策缺口触发）"
                % ("详细" if depth == "full" else "精简"),
                "",
                "─" * 62,
                "【模式二 · 第 3 步：工程分析与建模编制】",
                "─" * 62,
                "",
                "★ 主对话通过宿主工具 engineering_analysis_step 接入工程分析。",
                "",
                "  1) action=start 开工。可传 requirementMessageId 和 depth；",
                "     消息 ID 省略时采集最近一条真人原文。2.1 总控按需求召回专家卡，只澄清影响选卡的范围和工况。",
                "  2) status.question 出现时，展示待确认的基线或本版复核结论，原样调用 ask_user_question，",
                "     再用 action=capture 回填【宿主答复的消息 ID】；",
                "  3) 总控按选定专家卡编排任务，AI 计算设计值，不向用户索要设计参数。设计完成后交系统工程师独立复核。",
                "     复核退回时用 action=retry_cards，dataJson.cardIds 列出退回的问题编号。",
                "  4) 真人批准之后，在【真实根会话】执行：",
                "       python \"<工程模式根目录>\\tools\\mode2_flow.py\" register-design",
                "",
                "查看进度：python workflow_gate.py seven-status",
                "查看凭证：python mode2_flow.py recheck-design",
            ]),
            "question_budget": _budget,
            "next_command": (
                "人工批准工程分析版本后，用 mode2_flow.py register-design 登记建模编制，"
                "再用 workflow_gate.py provide_context 提交用户已确认的工况。"),
            # ── 把下一步（力学估算 + select 前置）也一并交代清楚 ────────────
            "next_after_mechanics": (
                "力学估算通过后，**第一步改为确认模式 + 固定两问（并行/单行、是否AI自主）**；"
                "在 select 之前必须已完成：工程分析 approved + 真实根会话执行过 "
                "mode2_flow.py register-design（房间草案来自 roomProposal）。"),
        }

    # ── 第二段：收齐背景信息，做力学估算 ─────────────────────────────
    if step != "context_asked":
        return {"ok": False, "error": "请先调用 init 命令！（当前 step=%s）" % step}
    # ══ 【BUG-7 修复】进入 mechanics_done 之前，必须确认"按需提问"真的走过 ═══
    # 现场：用户照文档只调两次 provide_context，第三次就直接拿到了力学估算 +
    #   A/B/C 选项 —— 而"按需提问"（强 10~50 / 弱 5~10）根本没发生：
    #   题数在 FunctionalDecomposition 阶段被一次性登记后就算"已回答"，
    #   于是"已回答"状态不真实，门禁也没拦住。
    # 处理：这里做一次【软校验】——
    #   · 若 mode2_flow 的题数不达标（低于区间下限），不阻断（否则首次用会卡死），
    #     但把 warn 字段与"必须先按需提问"的说明一并回传，让主对话看见；
    #   · 若已达到区间，正常放行。
    # 这样既保留了"不因门禁细节卡死新用户"，又把"跳过按需提问"这件事显式化，
    # 避免"以为问了 10 题、实际只问了 1 题"的错觉。
    # ══ 【2026-12-10 · 专家卡】题数校验整体删除 ══════════════════════════
    # 旧实现这里用 mode2_flow.question_report 比对"强 ≥10 / 弱 ≥5"的下界，
    # 没达标就挂一条 question_budget_warning。专家卡没有题数概念
    # （真人澄清按决策缺口触发），这条校验已不再有意义，改为只回传
    # 插件的真实进展，供上游判断"分析到哪一步"。
    _budget_warn = None
    _seven_progress = _seven_stage_state() or None
    if _seven_progress and _seven_progress.get("read_error"):
        _budget_warn = ("工程分析状态读取失败（%s）—— 无法确认分析进度，"
                        "请检查 DSH_SEVEN_STAGE_STATE_DIR。"
                        % _seven_progress.get("read_error"))
    # 第0题答案 + 第二段答案拼在一起，保证力学估算能看到全部关键词
    merged = ((state.get("depth_answer") or "") + " " + (context_text or "")).strip()
    state["context"] = merged
    state["mechanics_result"] = estimate_mechanics(state["task"], merged)
    # ══ 【BUG-09 修复】设计域支持显式人工覆盖 ═══════════════════════════════
    # 现场：力学估算给出 design_domain_mm=[420,300,160]，160 来自平面尺寸
    #   （齿轮宽 b=64 / 中心距 a=160），但减速器箱体总高（底座+箱盖+凸台）
    #   按 δ=0.025a+1、H≈0.5da+(30~50) 算明显超过 160。
    #   后果：must_remain_in_design_domain=true 时物理校核会因为【零件出域】失败，
    #   而根因是域本身给错了 —— 不是零件建错了，排查方向会被彻底带偏。
    #
    # 修法：调用方可以在回答文本里显式写三向包络，格式
    #   「设计域 420x300x340 mm」或「包络 L=420 W=300 H=340」
    # 命中就覆盖自动推算值，并在 state 里留痕（谁覆盖的、原值是什么）。
    _override = _extract_design_domain_override(context_text)
    if _override:
        state["design_domain_override"] = _override
        state["mechanics_result"]["design_domain_mm"] = _override["mm"]
        state["mechanics_result"]["design_domain_from_override"] = True
        state["mechanics_result"]["design_domain_auto"] = (
            state["mechanics_result"].get("design_domain_mm_auto")
            or state["mechanics_result"].get("design_domain_mm"))
    state["step"] = "mechanics_done"
    # 【FL-02】记录"力学估算已完成"的时刻（select 时序校验的关键凭据）
    state["mechanics_done_ts"] = time.time()
    # ── 【BUG-07 修复】把力学估算落盘为 physics 可直接读取的载荷工况 ──────
    # 门禁与 physics 从此共用同一份数值（额定载荷 nominal_load_n 写进
    # magnitude_n），彻底消除"门禁 1000N / physics 100N"的口径分裂。
    _lc = write_load_case_file(state, state["mechanics_result"])
    state["load_case_file"] = _lc.get("path") if _lc.get("ok") else None
    if _budget_warn:
        state["question_budget_warning"] = _budget_warn
    save_state(state)
    m = state["mechanics_result"]
    depth = state.get("param_depth")
    msg = nl.join([
        "力学估算完成（参数需求: %s）:" % ("强需求" if depth == "full" else "不强/精简"),
        "  额定载荷: %s N   （来源: %s）"
        % (m.get("nominal_load_n"), m.get("load_source")),
        "  动载系数: ×%.1f（负载性质: %s） → 设计等效载荷: %s N"
        % (m.get("impact_factor", 1.0), m.get("load_type"),
           m.get("design_load_n")),
        "  安全系数: %.1f   材料: %s" % (m["safety_factor"], m["material_recommend"]),
        "  设计寿命: %.0f 年   动作频次: %.0f 次/年"
        % (m.get("design_life_years") or 0, m.get("cycles_per_year") or 0),
        "",
        "请选择搭建方式 A/B/C 和并行策略 D/E：",
        "  A = 完全自主搭建    B = 部分自主（关键节点询问）    C = 步步确认（逐零件确认）",
        "  D = 部分小屋并行（按波次分批启动）",
        "  E = 单小屋串联（一次一个房间，完成后开下一个）",
        "输入示例：C, D",
    ])
    # ── 【BUG-07】口径一致性声明：让调用方明确知道"用哪个数" ────────────
    if _lc.get("ok"):
        msg += nl + nl + nl.join([
            "【载荷工况已落盘 · 门禁与 physics 共用同一数值】",
            "  文件: %s" % _lc["path"],
            "  physics 校核必须用该文件（或 magnitude_n = %s N），"
            % m.get("nominal_load_n"),
            "  严禁另起一套数值 —— 这正是 BUG-07『门禁 1000N / physics 100N』的根因。",
            "  疲劳/寿命参数（%d 年 / %.0f 次/年）已写入 acceptance 字段，"
            % (m.get("design_life_years") or 0, m.get("cycles_per_year") or 0),
            "  physics 疲劳模块会据此做 S-N + Miner 累积损伤校核。",
        ])
    else:
        msg += nl + nl + "⚠️ 载荷工况落盘失败: %s（请手工确保 physics 使用额定载荷 %s N）" % (
            _lc.get("error"), m.get("nominal_load_n"))
    # ── 【BUG-7】把"按需提问未达标"显式写进回传正文，不能只藏在 state 里 ──
    if _budget_warn:
        msg += nl + nl + nl.join([
            "⚠️【按需提问未达标 · 已放行但需补】",
            "  %s" % _budget_warn,
            "  正确时序：mode2_flow.py begin-stage <阶段> → 分析到缺信息时 ask "
            "→ 用户回答 → answer-question。",
            "  跳过 ask 直接 provide_context 会被记为『虚假已回答』。",
        ])
    # ── 【BUG-01 修复】粗估必须显著提示，避免把估算值当用户给定值 ────────
    if m.get("load_is_estimate"):
        msg += nl + nl + nl.join([
            "⚠️【载荷为估算值 · 必须复核】",
            "  用户输入中未检出明确载荷数值，门禁按关键词取了基准值 %s N。"
            % m.get("nominal_load_n"),
            "  请务必向用户确认实际载荷，再以确认值重算（否则强度校核基准不可信）。",
        ])
    if depth != "full":
        msg += nl + nl + nl.join([
            "提示：本次为【精简参数模式】，未问到的维度由门禁按任务描述取默认值，",
            "      并会在每个零件的参数表中标注。若后续发现参数不够，可随时补充，",
            "      C 模式（步步确认）下每个零件的参数表都会重新展示供你复核。",
        ])
    # ── ★【已移除 · 流程重排】────────────────────────────────────────────
    # 原代码在此处再次产出 A/B/C + D/E（mandatory_questions）。
    # 但流程重排后，这两问已是【第 1 步 init】的职责：
    #     init → _mode_confirm_message() 已问 A/B/C + D/E
    #     provide_context #1 → 收答案
    #     provide_context #2 → 强/弱需求
    #     provide_context #3 → 总计子代理 + 按需提问（本段）
    # 若此处再问一遍，用户会被问【两次】——
    #   实测反馈："A，B，C，D，E这俩个问题合集问了俩次，疑似是旧问题没有删完"。
    # 因此不再输出 mandatory_questions；改为回传"已收集到的选择"，
    # 供调用方核对（若第 1 步没解析出来，这里提示用 select 显式给出）。
    _collected_choice = state.get("prefill_choice")
    _collected_parallel = state.get("prefill_parallel")
    # ★ 把"载荷是否为估算值"落进 state —— select 会据此强制要求复核，
    #   否则模型嘴上说"复核"、实际照旧往下走（截图第 5 条实测违规）。
    state["load_is_estimate"] = bool(m.get("load_is_estimate"))
    state["load_confirmed_at"] = None
    save_state(state)
    return {"ok": True, "step": "mechanics_done", "task": state["task"],
            "param_depth": depth, "mechanics": m,
            # ── 【流程重排】A/B/C + D/E 已在第 1 步问过，此处只回传已收集值 ──
            "choice_already_asked": True,
            "collected_choice": _collected_choice,
            "collected_parallel": _collected_parallel,
            "choice_contract": {
                "enforced": bool(_cc is not None),
                "asked_at": "step1_mode_confirm",
                "note": ("搭建方式 A/B/C 与并行策略 D/E 已在第 1 步（init）询问并收集；"
                         "本步【不再重复提问】。若上一步未解析出，"
                         "请在 select 时显式给出（如 select B,D）。"),
            },
            # 【BUG-07】把落盘路径与数值契约显式回传，便于自动化校验一致性
            "load_case_file": state.get("load_case_file"),
            "load_case_written": bool(_lc.get("ok")),
            "load_case_error": (None if _lc.get("ok") else _lc.get("error")),
            "numeric_contract": {
                "nominal_load_n": m.get("nominal_load_n"),
                "design_load_n": m.get("design_load_n"),
                "impact_factor": m.get("impact_factor"),
                "design_life_years": m.get("design_life_years"),
                "cycles_per_year": m.get("cycles_per_year"),
            },
            "message": msg}

def _pre_finish_residue_guard():
    """【残留检测 · 结束前】归档 finished 之前的最后一道体检。

    【用户要求】"在……结束之前，都要自己测一场是否有子对话在项目栏中的"。

    ── 为什么必须在归档前查 ─────────────────────────────────────────────
      `_archive_finished` 会写 step=finished + TASK_FINISHED.json，
      此后守卫放行、select 拒绝再调用 —— 是【不可逆】的终态。
      若此刻磁盘上还有子对话登记/房间标着 active，说明"任务其实没完"，
      一旦归档就会：
        · 让仍在跑的小屋失去门禁跟踪（它再上报也无人接收）；
        · 让守卫误放行，用户看到"活干完了"但实际零件缺失。
      因此归档前必须确认：没有任何活着的房间。

    Returns:
        (ok: bool, info: dict)  ok=False 表示【禁止归档】。
    """
    res = _residue_check(auto_clean=False)
    if not res.get("ok"):
        # 体检本身失败（mode_gate 不可用）→ 不阻断归档，避免把流程卡死
        return True, {"checked": False, "reason": "residue-check 不可用，已跳过"}
    alive = res.get("alive") or []
    if alive:
        return False, {
            "checked": True,
            "alive": [x.get("detail") or x.get("room") for x in alive],
            "count": len(alive),
        }
    return True, {"checked": True, "alive": [], "count": 0}


def _archive_finished(state, done_count, total, message, *, automatic=False):
    """房间自动收尾和根会话 select 走同一交付总闸。防线绕行不替代交付凭证。"""
    try:
        _m2g, _m2gerr = _m2_require()
        if _m2g is None:
            raise RuntimeError(_m2gerr)
        _pd = _m2g.pre_delivery_check(_m2_work_dir(state))
    except Exception as exc:
        return {"ok": False, "gate": "MODE2_PRE_DELIVERY_ERROR",
                "error": "交付前总闸执行异常: %r" % (exc,),
                "message": "交付检查不可用，拒绝归档。请检查 tools/mode2_flow.py。"}
    simulation = state.get("step") == "simulation_only"
    if not _pd.get("ok"):
        blockers = _pd.get("blockers") or []
        return {"ok": False, "gate": "MODE2_PRE_DELIVERY_BLOCKED",
                "step": state.get("step"), "blockers": blockers, "check_detail": _pd,
                "message": "交付检查未通过。补齐下列各项后重试 workflow_gate.py select。\n"
                           + "\n".join(str(item) for item in blockers[:20])}
    if simulation != bool(_pd.get("simulation_only")) or (simulation and (automatic or total)):
        return {"ok": False, "gate": "MODE2_DELIVERY_MISMATCH",
                "error": "当前流程与已批准的交付类型不符，请复核并重新登记编制。"}

    if not simulation and not bypass_requested():
        try:
            import defense_gate as _dg
            _dt = _dg.check_task_defense()
            if not _dt["ok"]:
                _nl2 = chr(10)
                _ls = ["=== 【三大防线】交付前总闸拦截：任务未通过强制校验 ===", ""]
                for _b in _dt["blockers"][:24]:
                    _ls.append("  ✗ " + _b)
                if len(_dt["blockers"]) > 24:
                    _ls.append("  …（其余 %d 项见 defense_gate.py check-task）"
                               % (len(_dt["blockers"]) - 24))
                _ls += [
                    "",
                    "任务【不得】宣告完成。请先补齐：",
                    "  ① 材料：零件重新赋材并 save()（生成 .material.json 凭据）；",
                    "  ② 物理：对每个建模房间跑 physics-optimize --room <房间>；",
                    "  ③ 领域：对每个建模房间跑 physics-validate-domain --room <房间>；",
                    "然后用 mode_gate.py room-end 重新收尾各房间，再调 select。",
                    "",
                    "（确需放行：设 DSH_DEFENSE_BYPASS=1，会留痕到 reports/defense_bypass.json）",
                ]
                return {
                    "ok": False,
                    "gate": "DEFENSE_REQUIRED",
                    "phase": "finish",
                    "defense": {"blockers": _dt["blockers"][:24],
                                "warnings": _dt["warnings"][:12],
                                "room_count": _dt["room_count"]},
                    "error": "【三大防线】交付前总闸未通过，拒绝宣告完成。",
                    "message": _nl2.join(_ls),
                }
        except ImportError as _e_imp:
            # ── 【P0-BUG-防线 fail-open】交付前总闸同样不得静默放行 ─────────
            # 归档是不可逆终态（写 TASK_FINISHED.json 后守卫即放行、对话结束），
            #   原先 `except ImportError: pass` 会让"防线缺失"直接变成"任务完成"。
            return {
                "ok": False,
                "gate": "DEFENSE_ERROR",
                "phase": "finish",
                "error": ("【三大防线】defense_gate.py 不可导入，按[失效关闭]"
                          "拒绝宣告完成。"),
                "detail": repr(_e_imp),
                "message": ("=== 三大防线不可用（拒绝宣告完成）===\n"
                            "原因: defense_gate.py 导入失败 %r\n\n"
                            "请先修复：python defense_gate.py status\n"
                            "确需放行：DSH_DEFENSE_BYPASS=1（会留痕）。" % (_e_imp,)),
            }
        except Exception as _e_other:
            return {
                "ok": False,
                "gate": "DEFENSE_ERROR",
                "phase": "finish",
                "error": "【三大防线】交付前总闸链路异常，按[失效关闭]拒绝宣告完成。",
                "detail": repr(_e_other),
                "message": ("=== 三大防线链路异常（拒绝宣告完成）===\n"
                            "异常: %r\n\n"
                            "确需放行：DSH_DEFENSE_BYPASS=1（会留痕）。" % (_e_other,)),
            }
    elif not simulation:
        # 【合法绕行留痕】DSH_DEFENSE_BYPASS=1 跳过三防线，但必须记账（绝不静默）
        try:
            import defense_gate as _dg
            _dg.log_bypass("mode_gate.auto-finish" if automatic else "workflow_gate.finish",
                           reason="DSH_DEFENSE_BYPASS=1", by="env")
        except Exception:
            pass
    # ── 【残留检测 · 结束前】归档是不可逆终态，先确认没有活着的子对话 ────
    _nl = chr(10)
    _ok_fin, _fin_info = _pre_finish_residue_guard()
    if not _ok_fin:
        return {"ok": False, "gate": "RESIDUE_ACTIVE_ON_FINISH",
                "step": state.get("step"),
                "alive_subagents": _fin_info.get("alive"),
                "alive_count": _fin_info.get("count"),
                "error": ("【禁止归档】结束前残留检测发现仍有 %d 个子对话/房间处于活动状态，"
                          "任务并未真正结束。" % _fin_info.get("count", 0)),
                "message": _nl.join([
                    "=== 结束前残留检测：仍有子对话在跑，拒绝宣告完成 ===", "",
                    "仍在活动的房间/子对话:",
                ] + ["  · " + str(x) for x in (_fin_info.get("alive") or [])] + [
                    "",
                    "处理方式（二选一）:",
                    "  1) 等它跑完 → 调 mode_gate.py room-status 核对，"
                    "完成后 room-end 该房间，再调 select；",
                    "  2) 确认它已无响应 → 调 mode_gate.py room-status 看是否 stale，"
                    "必要时 interrupt_agent 停掉小屋后 room-fail 该房间。",
                    "",
                    "⚠️ 若确认这些只是残留登记（小屋其实已停），可执行 "
                    "mode_gate.py residue-check --clean 清理后再调 select。",
                ]),
                }
    state["step"] = "finished"
    state["finished_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    state["assembly_confirmed"] = False
    save_state(state)
    # ── 【Bug3 修复】写一个显式的"任务已完成"标记文件 ──────────────────
    # 用途：dsh-engineering-ui 的 turn-stopping 守卫读它来决定【是否放行结束】。
    # 原缺陷：守卫只判断"是不是工程模式会话"，不看任务是否完成 → AI 已经交付
    #   工件、走完收尾，仍被反复 steer 拉回来继续干，用户看到"活干完了还自说自话"。
    # 现在守卫一旦看到这个标记就立即放行，彻底解决"该结束却结束不了"。
    try:
        marker = os.path.join(STATE_DIR, "TASK_FINISHED.json")
        with open(marker, "w", encoding="utf-8") as f:
            json.dump({
                "finished": True,
                "finished_at": state["finished_at"],
                "completed_count": done_count,
                "total_rooms": total,
                "message": message,
            }, f, ensure_ascii=False, indent=2)
    except Exception:
        pass
    if automatic or simulation:
        # room-end 不清理任务文件，仿真交付的 scripts/ 也必须保留。
        return {"ok": True, "step": "finished", "finished": True, "message": message}
    # ══ 【2026-11-07 · 收尾清理】把中间产物与失败零件清掉，只留交付物 ══════
    # 用户要求（原文）：「让主对话最后收尾的时候，直接删去那些奇奇怪怪的文件
    #   和失败的建模文档」。
    # 为什么写在【代码】里而不是提示词里：用户明确要求"写进代码里面"——
    #   模型忘一次就白干，而这是每次收尾都要发生的事。
    # 只删 intermediate/ 与 parts_rejects/，parts/ drawings/ reports/ 原样保留；
    # 清完写 reports/cleanup_manifest.json 留痕（删了什么、省了多少 MB）。
    _cleanup = None
    try:
        _m2g, _ = _m2_require()
        _wd = _m2_work_dir(state)
        if _wd:
            import task_workspace as _tw
            _cleanup = _tw.cleanup(_wd)
    except Exception as _ce:
        _cleanup = {"ok": False, "error": repr(_ce)}
    _clean_line = ""
    if isinstance(_cleanup, dict) and _cleanup.get("ok"):
        _clean_line = ("清理完成：删掉 %d 项，释放 %.2f MB；任务目录现在只剩 parts/ drawings/ reports/。"
                       % (len(_cleanup.get("removed") or []), _cleanup.get("saved_mb") or 0))
    elif isinstance(_cleanup, dict) and _cleanup.get("error"):
        _clean_line = ("清理未执行（%s）—— 可手动跑 task_workspace.py cleanup <任务目录>。"
                       % str(_cleanup.get("error"))[:120])
    return {"ok": True, "step": "finished", "finished": True,
            "pending_rooms": [],
            "completed_count": done_count, "total_rooms": total,
            "cleanup": _cleanup,
            "final_directives": [
                "收尾协议（只做一遍，做完就停）：",
                "1) mode_gate.py room-status 确认全部房间 completed；配合 list_agents 对照，残余小屋 interrupt_agent 清理",
                "2) todo_write 把全部任务标 completed",
                "3) update_goal(action=complete) 结束『完成工图』目标（不做这步会导致 goal 自动续轮、反复交代）",
                "4) 向用户做一次性总结：零件清单/图纸文件/验证结果/文件路径",
                "5) 停止输出。禁止再调用 select，禁止重复交代结果。",
                "   注意：之后的『上下文注入/压缩』是系统压缩历史消息的提示，不是让你重新汇报的信号，忽略即可。",
            ] + ([("6) " + _clean_line)] if _clean_line else []),
            "message": message}


def _parse_choice_args(raw_args):
    """【BUG-03 修复】解析 select 的搭建方式(A/B/C)与并行策略(D/E)。

    原缺陷：文档示例写 `select "C, E"`（一个参数含逗号），
      而实现只认 `sys.argv[2]='C'`、`sys.argv[3]='E'` 两个独立参数，
      照文档执行必然报 "选择必须是 A, B, 或 C！" —— 文档与实现打架。

    修复：接受以下【全部】写法（兼容历史文档与自然输入）：
        select C E          select C, E        select "C, E"
        select C,E          select C ；E       select C;E
        select --choice C --parallel E
        select c e          （大小写不敏感）

    Returns: (choice, parallel) —— 未给出时 parallel 为 None
    """
    import re as _re
    toks = []
    i = 0
    while i < len(raw_args):
        a = str(raw_args[i])
        # --choice/--parallel 显式命名
        if a in ("--choice", "-c") and i + 1 < len(raw_args):
            toks.append(("choice", str(raw_args[i + 1])))
            i += 2
            continue
        if a in ("--parallel", "--pmode", "-p") and i + 1 < len(raw_args):
            toks.append(("parallel", str(raw_args[i + 1])))
            i += 2
            continue
        if a.startswith("--choice="):
            toks.append(("choice", a.split("=", 1)[1]))
            i += 1
            continue
        if a.startswith("--parallel="):
            toks.append(("parallel", a.split("=", 1)[1]))
            i += 1
            continue
        # ── 【F-03】--brief 是【开关型】参数，不带值 ────────────────────────
        # 必须在"按分隔符切分"之前拦下，否则会被切成 unknown token
        # 从而触发 FL-06 的"无法识别的参数"拒绝。
        if a in ("--brief", "-b"):
            i += 1
            continue
        # 一个 token 里可能塞了 "C, E" / "C/E" / "C E"
        for piece in _re.split(r"[,;，；/\s]+", a):
            piece = piece.strip()
            if piece:
                toks.append((None, piece))
        i += 1

    choice, parallel = None, None
    _unknown = []          # 【FL-06】收集无法识别的 token，用于显式拒绝
    for kind, val in toks:
        up = val.strip().upper()
        if kind == "choice":
            # ── 【FL-06 修复】显式参数必须严格白名单 ──────────────────────
            # 实测：`select --choice="C;DROP"` 之类的注入被拒（不在 CHOICES），
            #   但语义异常的额外参数（如 `select C X`）会被静默忽略并放行。
            #   现在：显式参数值一旦不在白名单就记入 unknown，由调用方报错。
            if up not in CHOICES:
                _unknown.append("--choice=%s" % val)
                continue
            choice = up
        elif kind == "parallel":
            if up not in PARALLEL_CHOICES:
                _unknown.append("--parallel=%s" % val)
                continue
            parallel = up
        elif up in CHOICES:
            if choice is None:
                choice = up
            elif parallel is None and up not in CHOICES:
                parallel = up
        elif up in PARALLEL_CHOICES:
            if parallel is None:
                parallel = up
        else:
            # 字母 A~E 之外的 token：全部记为未知（不再"当 choice 塞进去"）
            _unknown.append(val)
    return choice, parallel, _unknown


# ══ 【F-03 修复 · 2026-10-31】select --brief：大配置改文件引用 ═══════════
# 实测缺陷：select 回包把 subagent_config / subagent_plan / part_ownership /
#   monitor_contract 等【全量内联】，主体十几 KB（实测 grep brief 零匹配，
#   即根本没有 brief 通道）。后果：
#     · 每次 select 都把十几 KB 灌进主对话上下文，多波次时上下文被反复挤占；
#     · 其中绝大部分是"配置详情"，主对话真正需要的只是
#       "本波开哪些房间 / 门禁结论 / 下一步做什么"。
# 修复：新增 --brief —— 把大对象写成文件并返回路径引用，其余关键结论字段全保留。
#   默认（不加 --brief）行为**完全不变**，避免破坏既有调用方。
_BRIEF_KEEP_KEYS = (
    # 门禁结论 / 流程位置
    "ok", "step", "choice", "choice_label", "parallel_mode", "parallel_label",
    "subagent_strategy", "ready_to_build", "message", "conflict_warning",
    # 房间调度（主对话真正要用的）
    "pending_rooms", "wave_rooms", "all_pending_rooms", "all_pending_count",
    "pending_rooms_note", "completed_count", "total_rooms", "wave", "wave_name",
    # 一致性 / 门禁自检结论
    "sync", "assembly_confirmed", "subagent_plan_required",
    "workflow_advanced", "unproven_rooms", "note",
)
# 这些键在 brief 模式下【改成文件引用】
_BRIEF_TO_FILE = {
    "subagent_config": "select_subagent_config.json",
    "subagent_plan": "select_subagent_plan.json",
    "part_ownership": "select_part_ownership.json",
    "monitor_contract": "select_monitor_contract.json",
}


def _brief_file_path(name):
    """brief 引用文件的落盘路径（优先交付目录，退回 load_cases）。"""
    base = None
    try:
        st = load_state()
        base = st.get(WORKDIR_STATE_KEY)
    except Exception:
        base = None
    if not base:
        base = os.path.join(BASE_DIR, "load_cases")
    try:
        os.makedirs(base, exist_ok=True)
    except Exception:
        base = BASE_DIR
    return os.path.join(base, name)


def _select_brief(full):
    """【F-03】把全量 select 回包瘦身成 brief（大对象 → 文件引用）。

    保留：门禁结论 / 房间调度 / 一致性自检 / 下一步提示（见 _BRIEF_KEEP_KEYS）。
    转文件：subagent_config、subagent_plan、part_ownership、monitor_contract
            —— 这四个是体积大头，且主对话通常只需知道"去哪读"。

    设计约束：
      · 默认行为不变（只有显式 --brief 才走这里）；
      · **关键结论字段必须齐全** —— 缺了会让主对话无法判断能否开工，
        所以是"白名单保留 + 显式列出被外置的键"，而不是"删掉几个键"；
      · 写文件失败时【回退成全量内联】并标注，绝不因瘦身而丢信息。
    """
    out = {}
    for k in _BRIEF_KEEP_KEYS:
        if k in full:
            out[k] = full[k]
    out["brief"] = True
    _external = {}
    _failed = []
    for k, fname in _BRIEF_TO_FILE.items():
        if k not in full or full.get(k) is None:
            continue
        try:
            p = _brief_file_path(fname)
            with open(p, "w", encoding="utf-8") as f:
                json.dump(full[k], f, ensure_ascii=False, indent=2)
            _external[k] = p
            out[k + "_file"] = p
        except Exception as e:
            # 写不出去 → 该键回退成全量内联（宁可大，绝不丢）
            out[k] = full[k]
            _failed.append({"key": k, "error": repr(e)})
    # 未在保留名单、也没被外置的键：一并保留（避免"瘦身"变成"悄悄丢字段"）
    for k, v in full.items():
        if k in out or k in _BRIEF_TO_FILE:
            continue
        out[k] = v
    out["brief_externalized"] = _external
    out["brief_note"] = (
        "【F-03 brief 模式】大对象已写入文件，按 *_file 路径读取：%s。"
        "门禁结论/房间调度/一致性自检字段已全量保留。"
        "需要全量内联时去掉 --brief 重新调用。"
        % ("、".join(sorted(_external)) if _external else "（本次无大对象）"))
    if _failed:
        out["brief_write_errors"] = _failed
    return out


def cmd_select(choice, parallel=None, unknown=None, brief=False):
    _root_guard = _require_root_session("select")
    if _root_guard:
        return _root_guard
    state = load_state()
    # ── 【FL-06 修复】无法识别的参数必须显式拒绝，不得静默忽略 ──────────────
    # 实测：`select C X`（多余参数）原本被静默丢弃并放行 —— 调用方以为自己的
    #   参数被采纳了，实际语义已被更改。这里 fail-closed 要求重新调用。
    if unknown:
        return {
            "ok": False,
            "gate": "INVALID_SELECT_ARGS",
            "unknown_args": list(unknown),
            "error": ("【FL-06】select 含无法识别的参数：%s。"
                      "合法写法：select C,E / select C E / select \"C, E\" / "
                      "select --choice C --parallel E（A/B/C 与 D/E 各一）。"
                      % "、".join(repr(str(x)) for x in unknown)),
            "message": "请修正参数后重新调用（不接受多余或拼错的参数）。",
        }
    # 【bug4修复】已收尾的任务再次调用 select = 循环交代的源头，代码级拦截
    if state.get("step") == "simulation_only":
        return _archive_finished(state, 0, 0, "纯仿真交付验收记录已核对，保留脚本和报告。")
    if state.get("step") == "finished":
        return {"ok": False, "gate": "ALREADY_FINISHED", "step": "finished",
                "finished_at": state.get("finished_at"),
                "message": ("任务已于 %s 收尾归档。禁止再次调用 select、禁止重复交代结果——"
                            "这是防循环铁闸。若确要开始新任务，先调 workflow_gate.py reset 再走门禁。"
                            % state.get("finished_at", "未知时间"))}
    # 串行模式允许重复调用 select 获取下一个房间
    # ── 【P1 修复·parallel_mode 口径分裂导致 select 死锁】───────────────
    # 原缺陷：本行用 PARALLEL_CHOICES.get(值) 取 mode，而该表的【键是 D/E】。
    #   但 mode_gate.set_parallel_mode 会把 state["parallel_mode"] 归一化成
    #   "sequential"/"parallel" 并双写（mode_gate.py:2714/2723）。
    #   于是【一旦归一化】：
    #     PARALLEL_CHOICES.get("sequential") → {} → _pmode_val = ""
    #   → 下面 3371 的 `_pmode_val in ("sequential","parallel")` 恒假
    #   → 只要 step 不是 mechanics_done，select 就永远返回
    #     「请先完成力学估算！」—— 流程彻底卡死（实测复现）。
    # 修复：D/E 与已归一化的 mode 值【都能解析出 mode】。
    #   这是纯读取侧兼容，不改变 select 的对外契约。
    def _mode_of(v):
        _v = str(v or "").strip()
        if not _v:
            return ""
        if _v in PARALLEL_CHOICES:
            return PARALLEL_CHOICES[_v].get("mode", "")
        _lv = _v.lower()
        if _lv in ("parallel", "sequential"):
            return _lv
        # 兼容大小写与中文别名
        if _lv in ("d", "部分小屋并行", "并行"):
            return "parallel"
        if _lv in ("e", "单小屋串联", "串联", "串行"):
            return "sequential"
        return ""

    _pmode_val = _mode_of(state.get("parallel_mode", ""))
    # ── 【FL-02 修复】首次 select 必须校验"本次会话真的走过提问流程" ────────
    # 实测缺陷：workflow_state.json 里【上一次正常流程的残留状态】
    #   （step=mechanics_done）能让直接 `select C E` 返回 gate=True，
    #   第0题与按需提问被整体绕过 —— 门禁形同虚设。
    # 判据（只对"首次 select"生效，波次推进不受影响）：
    #   step 必须是 mechanics_done，且本次会话的三个阶段时间戳
    #   （depth_asked_ts / context_asked_ts / mechanics_done_ts）都存在，
    #   且都不早于 session_started_ts。
    #   缺时间戳 = 状态来自旧版本或被手工改写 → fail-closed 要求重走流程。
    _is_first = (state.get("step") == "mechanics_done")
    if _is_first:
        _sess_ts = state.get("session_started_ts")
        _phases = (("depth_asked_ts", "第0题（参数需求强度）"),
                   ("context_asked_ts", "第二段问题"),
                   ("mechanics_done_ts", "力学估算"))
        _missing = [nm for k, nm in _phases if not state.get(k)]
        if _missing:
            return {
                "ok": False,
                "gate": "QUESTION_FLOW_INCOMPLETE",
                "step": state.get("step"),
                "missing_phases": _missing,
                "error": ("【FL-02】select 前必须真正走完提问流程，当前缺少阶段记录：%s。"
                          "这通常意味着状态来自上一次任务的残留（或被人为改写）。"
                          % "、".join(_missing)),
                "message": ("请按顺序重走门禁：\n"
                            "  1) workflow_gate.py init \"<任务>\"\n"
                            "  2) 用 ask_user_question 问第 0 题\n"
                            "  3) workflow_gate.py provide_context \"<第0题回答>\"\n"
                            "  4) 问第二段问题\n"
                            "  5) workflow_gate.py provide_context \"<第二段回答>\"\n"
                            "  6) 再 select C,E\n"
                            "确需从零开始：workflow_gate.py reset"),
            }
        # 时间戳必须不早于会话起点（防止把旧时间戳抄过来）
        if _sess_ts:
            try:
                _stale = [nm for k, nm in _phases
                          if float(state.get(k) or 0) < float(_sess_ts)]
                if _stale:
                    return {
                        "ok": False,
                        "gate": "QUESTION_FLOW_STALE",
                        "step": state.get("step"),
                        "stale_phases": _stale,
                        "error": ("【FL-02】以下阶段记录早于本次会话起点（疑似沿用上一任务的"
                                  "残留状态）：%s。请重新走 init → 提问 → provide_context。"
                                  % "、".join(_stale)),
                        "message": "workflow_gate.py reset 可清空状态后重走。",
                    }
            except Exception:
                pass
    if state.get("step") == "user_selected" and _pmode_val in ("sequential", "parallel"):
        pass
    elif state.get("step") != "mechanics_done":
        return {"ok": False, "error": "请先完成力学估算！",
                # ══ 【BUG-12/五修复 · 现场 2026-11-29】把"为什么被拦、怎么走"说清 ══
                # 现场：任务停在 step=context_asked，调用方直接 select，
                #   只拿到一句「请先完成力学估算！」——没有说是哪一次调用缺的，
                #   也没有说载荷文件因此不存在。于是流程带着"无载荷"一路跑到
                #   分析全部跑完，交付的却是空壳框架（这是本次最贵的 bug）。
                # 口径：拦是必须的（没有载荷就没有设计基准），但必须【可操作】。
                "gate": "MECHANICS_NOT_DONE",
                "step": state.get("step"),
                "mechanics_done_ts": state.get("mechanics_done_ts"),
                "load_case_file": state.get("load_case_file"),
                "load_case_exists": bool(state.get("load_case_file")
                                         and os.path.exists(state.get("load_case_file"))),
                "message": ("当前 step=%s，力学估算尚未执行，载荷工况未落盘。\n"
                            "必须先补这一步：\n"
                            "  python \"<工程模式根目录>\\tools\\workflow_gate.py\" "
                            "provide_context \"<第二段问题（载荷/材料/工况）的回答原文>\"\n"
                            "它会调用 estimate_mechanics + write_load_case_file，"
                            "落盘 load_cases/gate_load_case.json 并把 step 推到 mechanics_done。\n"
                            "⚠️ 没有载荷就开始分析，设计取值会全是空壳框架"
                            "（载荷/材料/安全系数全标缺口），无法建模。"
                            % state.get("step"))}
    # ══ 【BUG-12 修复 · 第二道闸】step 对了，但载荷文件其实不存在/为空 ══════
    # 为什么还要查这道：step=mechanics_done 只证明"曾经跑过估算"，
    #   而载荷文件可能被 init 的残留归档挪走、被人工删掉、或落盘失败
    #   （write_load_case_file 返回 ok=False 时 state 里仍会记 load_case_file）。
    #   实测现场：load_case_file 指向一个**不存在的路径**，而 step 校验能过。
    #   口径：载荷是设计的唯一基准，宁可在这里停住，也不能带着空基准往下跑。
    # ⚠️ 只在【首次 select】校验：波次推进（user_selected）时载荷早已消费过，
    #   此时再要求文件存在，只会把"文件被清理后无法推进波次"变成新死锁。
    if _is_first:
        _lc_path = state.get("load_case_file")
        _lc_ok = False
        if _lc_path and os.path.exists(_lc_path):
            try:
                with open(_lc_path, "r", encoding="utf-8-sig") as _lf:
                    _lc_obj = json.load(_lf) or {}
                _lc_ok = bool(_lc_obj.get("loads") or _lc_obj.get("load")
                              or _lc_obj.get("nominal_load_n"))
            except Exception:
                _lc_ok = False
        if not _lc_ok:
            return {"ok": False,
                    "gate": "LOAD_CASE_NOT_PERSISTED",
                    "step": state.get("step"),
                    "load_case_file": _lc_path,
                    "load_case_exists": bool(_lc_path and os.path.exists(_lc_path)),
                    "error": ("力学估算记录存在，但载荷工况文件【不存在或没有载荷数值】"
                              "（%s）。载荷是设计的唯一基准，不能带着空基准进入建模。"
                              % (_lc_path or "load_case_file 未记录")),
                    "message": ("请重跑一次力学估算以重新落盘：\n"
                                "  python \"<工程模式根目录>\\tools\\workflow_gate.py\" "
                                "provide_context \"<第二段问题的回答原文>\"\n"
                                "落盘后确认 load_cases/gate_load_case.json 里有 "
                                "loads.nominal_load_n / material 等字段，再 select。")}
    if state.get("step") == "user_selected" and _pmode_val in ("sequential", "parallel"):
        pass
    elif state.get("step") != "mechanics_done":
        # 注意：这条 elif 必须保留 —— 它是"波次推进"路径的放行条件。
        # 上面那条 MECHANICS_NOT_DONE 已经拦住了真正没走估算的情况，
        # 这里再判一次是为了兼容 step=user_selected 的后续波次（它们不回 mechanics_done）。
        return {"ok": False, "error": "请先完成力学估算！",
                "gate": "MECHANICS_NOT_DONE", "step": state.get("step")}
    # ── 【固定两问】不再校验"系统提问账本" ──────────────────────────────
    # 用户反馈：账本机制实用价值低且反复造成流程卡顿（记录不全就被判定"没问"），
    #   已整体移除 —— 包括宿主侧的写入（tools/post-execute）与这里的核对。
    # 现在两个固定问题（搭建方式 A/B/C、并行策略 D/E）仍是代码固定题面，
    #   但强制点落在【select 参数必须合法】：A/B/C 与 D/E 由下方校验把关。
    # 【bug5修复】仅本次是该任务的第一条 select（mechanics_done → user_selected）时
    # 兜底清房间残留；后续波次推进的 select 绝不能再清，否则 room-end 记录被抹掉、
    # 波次永远卡在第1波
    _first_select = (state.get("step") == "mechanics_done")
    choice = (choice or "").upper().strip()
    parallel = (parallel or "").upper().strip()

    # == [A-02 修复] select 不带参数时沿用上次已确认的选择 ==================
    # 原实现：无参 -> choice 为空串 -> 直接命中 CHOICES 校验 -> 报
    #   "缺少搭建方式 A/B/C"，且【不提示当前已选是什么】。实测（2026-11-01）：
    #   父代理想"推进到波2"时调了 select（把 select 当成推进命令用），
    #   拿到 usage 后【自己编了参数】，于是有了下面的 A-01。
    # 现在：首次 select（step==mechanics_done）必须显式给参数（此时确实还没有
    #   任何选择）；波次推进时（step==user_selected）允许省略，沿用既有值。
    _prev_choice = str(state.get("user_choice") or "").strip().upper()
    _prev_pmode = str(state.get("parallel_mode") or "").strip().upper()
    _is_advance = (state.get("step") == "user_selected")
    if not choice and _is_advance and _prev_choice in CHOICES:
        choice = _prev_choice
    if not parallel and _is_advance and _prev_pmode in PARALLEL_CHOICES:
        parallel = _prev_pmode
    if choice not in CHOICES:
        return {
            "ok": False,
            "error": "选择必须是 A, B, 或 C！",
            "current": {"user_choice": _prev_choice or None,
                        "parallel_mode": _prev_pmode or None,
                        "step": state.get("step")},
            "usage": "python workflow_gate.py select <A|B|C> <D|E>",
            "note": ("若只是想【推进波次】，同一任务再次 select 可省略参数沿用"
                     "既有选择：python workflow_gate.py select"
                     if _is_advance else
                     "本次是首次 select，必须显式给出搭建方式与并行策略。"),
        }
    if not parallel:
        parallel = "D"
    if parallel not in PARALLEL_CHOICES:
        return {"ok": False, "error": "并行模式必须是 D 或 E！"}

    # == [A-01 修复] 禁止【静默】改写已确认的策略 =========================
    # 原实现无条件写 state["user_choice"] / ["parallel_mode"]，只在
    #   step=="finished" 与参数非法两处拦截。实测（2026-11-01，全案枢纽）：
    #   首次 select 返回 choice="A" / parallel_mode="D"（8 房并行）；
    #   父代理误把 select 当"推进阶段"命令，无参调用拿到 usage 提示后
    #   【自己补了 C,E】，第二次 select 返回 ok=true —— 策略被静默改写成
    #   C（步步确认）+ E（单小屋串联），此后所有 room-start 都被串行锁挡住，
    #   全案无法自愈。返回体里【没有任何"你在覆盖既有策略"的警告】。
    # 现在：已选过且本次取值不同 -> 必须显式加 --force-override 才改写，
    #   否则拒绝并回显"当前是什么、你想改成什么"。
    if (not _first_select and _prev_choice in CHOICES
            and (_prev_choice != choice
                 or (_prev_pmode in PARALLEL_CHOICES
                     and _prev_pmode != parallel))):
        if "--force-override" not in sys.argv:
            return {
                "ok": False,
                "gate": "STRATEGY_ALREADY_CONFIRMED",
                "error": ("【A-01】本任务的搭建方式/并行策略已确认过，"
                          "本次 select 想改写它，但未加 --force-override。"
                          "改写会作废已登记的波次与房间，因此默认拒绝。"),
                "current": {"user_choice": _prev_choice,
                            "parallel_mode": _prev_pmode},
                "requested": {"user_choice": choice,
                              "parallel_mode": parallel},
                "how_to": ("(1) 只想推进波次 -> 直接 python workflow_gate.py "
                           "select（不带参数，沿用既有选择）； "
                           "(2) 确实要改写 -> python workflow_gate.py select "
                           "%s %s --force-override； "
                           "(3) 要重来 -> python workflow_gate.py reset"
                           % (choice, parallel)),
            }
    config = CHOICES[choice]
    pconfig = PARALLEL_CHOICES[parallel]
    if _first_select:
        _reset_mode_rooms()
    state["step"] = "user_selected"
    state["user_choice"] = choice
    state["choice_detail"] = config
    state["parallel_mode"] = parallel
    # 【修复值体系混用】state["parallel_mode"] 存的是用户选项 'D'/'E'，
    # 而 subagent_config 里是 'parallel'/'sequential'。旧代码只查 PARALLEL_CHOICES
    # （键为 D/E），当值是 'parallel' 时查不到，仅靠兜底参数侥幸正确。
    # 这里显式同时接受两种写法，避免任何一条路径解析错。
    _raw_pmode = state.get("parallel_mode", "parallel")
    if _raw_pmode in ("parallel", "sequential"):
        _pmode = _raw_pmode
    else:
        _pmode = PARALLEL_CHOICES.get(_raw_pmode, {}).get("mode", _raw_pmode)
    # ⚠️ subagent_config 必须按【解析后的模式】重建：上面那次生成用的是
    #    可能未定义的 _pmode（P1-24 验收用例抓到的 NameError）。
    state["subagent_config"] = generate_subagent_config(
        choice, _pmode, state["task"], state.get("context"))

    # ══ 【模式二新流程 · 第一步重排】确认模式 + 固定两问 + 总计子代理 ══════
    # 用户要求：流程第一步改为「确认模式（模式二：大型机械组装）→ 问并行/单行
    #           → 问是否 AI 自主设计 → 然后开【总计子代理】分析」。
    #
    # 代码强制点（不是提示词）：
    #   ① A/B/C（是否 AI 自主）与 D/E（并行/单行）必须先被登记过 —— 这里把它们
    #      写进 state 并回传"已确认"凭据；
    #   ② 【总计子代理】必须先按十阶段分析、并由它给出子代理编制；
    #      未给出编制时，**不允许**创建任何建模小屋（下面会拦）。
    _m2mod, _m2err = _m2_require()
    _m2_block = None
    # ══ 【2026-12-10 · 专家卡】引擎闸门（先于任何下游动作）══════════════
    # 用户要求：「在 select 实际写所有权、房间启动、监控器登记等动作之前先校验引擎」。
    # 旧引擎已删除，因此这里只认 seven_v03 + 真实根会话 ID 已登记；
    # 不通过时【不改任何状态】，直接返回可操作的拒绝体。
    _eng = _engine_gate()
    if not _eng.get("ok"):
        return {"ok": False, "gate": _eng.get("gate"), "step": "mechanics_done",
                "error": _eng.get("error"),
                "analysis_engine": state.get("analysis_engine"),
                "expected_engine": ANALYSIS_ENGINE,
                "how": _eng.get("how") or [
                    "python \"<根>\\tools\\workflow_gate.py\" init \"<任务>\"  （会固定引擎）",
                    "确认宿主注入了 DSH_SESSION_ID / DSH_ROOT_SESSION_ID。",
                ]}
    if _m2mod is not None:
        _wd3 = _m2_work_dir(state)
        state["mode2_flow"] = {
            "confirmed_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "mode": "② 大型复杂器械/多零件装配体",
            "analysis_engine": ANALYSIS_ENGINE,
            "ai_autonomy": choice,           # A/B/C = 是否 AI 自主设计
            "parallel": parallel,            # D/E   = 并行 / 单行
            "plan_file": _m2mod.plan_path(_wd3),
            "seven_stage_root_session_id": state.get(SEVEN_STAGE_ROOT_KEY),
        }
        # 编制是否已登记（由【真实根会话】调 register-design 写入）—— 决定能否开小屋
        _sp = _m2mod.get_subagent_plan(_wd3)
        _task_now3 = state.get("task_id")
        _sp_ok = bool(_sp.get("ok"))
        _sp_stale = False
        if _sp_ok and _task_now3:
            _sp_task = _sp.get("task_id")
            if not _sp_task or str(_sp_task) != str(_task_now3):
                _sp_stale = True
                _sp_ok = False
        # ── 专家卡凭证重查（比对已保存 ticket）──────────────────────────
        # 这是"设计被用户改答后必须重做"的唯一机器判据：
        #   · 插件 revision+1 → read_design 算出的 ticket 变化 → 这里对不上；
        #   · 凭证本身失效（缺步、缺复审、有未解释原话）也会在这里暴露。
        _seven = {}
        try:
            _seven = _m2mod.recheck_design(_wd3)
        except Exception as _sve:
            _seven = {"ok": False,
                      "gate": "EXPERT_RECHECK_ERROR",
                      "error": repr(_sve)}
        _seven_ok = bool(_seven.get("ok"))
        _seven_rev = _seven.get("revision")
        _seven_ticket = _seven.get("ticket")
        _sp_ticket = (_sp or {}).get("seven_stage_ticket")
        _seven_ticket_match = (not _seven_ok) or (not _sp_ok) or (
            str(_sp_ticket or "") == str(_seven_ticket or ""))
        # ══ 【2026-12-20 · BUG-003】纯仿真交付（已整卡排除 dsh-cad-handoff）══════
        # 工程分析批准凭证明确为 simulation-only 时，本任务没有建模房间：不登记监控器、
        # 不开建模小屋、不进入波次循环，select 直接返回「可运行仿真程序」交付指令。
        _sim_delivery = bool(_seven_ok and (_seven.get("simulation_only") is True
                                             or _seven.get("delivery") == "simulation-only"))
        _m2_block = {
            "plan_file": _m2mod.plan_path(_wd3),
            "analysis_engine": ANALYSIS_ENGINE,
            "seven_stage_ok": _seven_ok,
            "seven_stage_error": (None if _seven_ok else _seven.get("error")),
            "seven_stage_revision": _seven_rev,
            "seven_stage_ticket": _seven_ticket,
            "seven_stage_analyst": _seven.get("analyst_session_id"),
            "seven_progress": _seven_stage_state(),
            "subagent_plan_ready": _sp_ok,
            "subagent_plan_stale": _sp_stale,
            "subagent_plan_error": (None if _sp.get("ok") else _sp.get("error")),
            "plan_ticket": _sp_ticket,
            "ticket_matches_plan": bool(_seven_ticket_match),
            "simulation_only": bool(_sim_delivery),
            **({"delivery": "simulation-only"} if _sim_delivery else {}),
            "authority": _m2mod.SUBPLAN_AUTHORITY,
            "rule": ("子代理数量不固定 —— 必须由【真实根会话】先让工程分析交出"
                     "房间草案（engineering_analysis_step review + 真人批准），"
                     "再调 mode2_flow.py register-design 登记编制。"
                     "零件验收由外部监控器按 part-saved 事件 + 三大防线逐件核验；"
                     "工程分析凭证未通过或编制未登记前，不得创建任何建模小屋。"),
        }
    save_state(state)
    _sync_mode_gate(choice, parallel)
    # ══ 把本轮任务与编制【登记进外部监控器】（教程第 2 步）══════════════════
    # 为什么放在 select：这是"房间表最终定型"的唯一时刻 —— 编制已由总计子代理
    #   登记，收尾房间也已补齐。放在别处（比如 init）会登记到不完整/不存在的编制。
    # 为什么必须自动化：监控器对未知 task 一律 TASK_UNKNOWN，不登记就什么都做不了。
    #   2026-11-12 真机测试的现场就是：装好了、attach 成功了，但因为没有登记，
    #   逐零件看板与许可全被 fail-closed 拒绝，看起来像"没导入成功"。
    # 失败【不阻断】select：监控器没接入时本就要能走完门禁；结果如实回传，
    #   让调用方知道"这一轮没有监控器权威"。
    _monitor_plan = None
    if _m2_block and _m2_block.get("simulation_only"):
        if not _m2mod.plan_matches_design(_sp, _seven, state.get("task_id")):
            return {"ok": False, "gate": "SUBAGENT_PLAN_STALE", "error": "纯仿真编制已失效，请重新登记。"}
        state["monitor_plan"] = {"ok": True, "skipped": True,
                                 "reason": "simulation-only：无建模房间，无需 SW 监控"}
        state["step"] = "simulation_only"
        save_state(state)
        return {
            "acceptance_template": {"task_id": state["task_id"], "ticket": _seven["ticket"],
                                    "entry": "scripts/main.py", "sha256": "", "passed": False, "summary": ""},
            "ok": True, "step": "simulation_only", "simulation_only": True,
            "delivery": "simulation-only", "skip_modeling": True,
            "choice": choice, "parallel_mode": parallel,
            "pending_rooms": [], "wave_rooms": [], "all_pending_rooms": [], "all_pending_count": 0,
            "wave": 0, "wave_name": "纯仿真交付（无建模房间）",
            "subagent_config": state.get("subagent_config"),
            "subagent_plan": _m2_block,
            "message": ("=== 纯仿真交付 | 无需建模房间 ===\n"
                        "工程总控已在路线中整卡排除 dsh-cad-handoff（制造级 CAD 交接），"
                        "经真人批准的交付物是可运行的归一化运动学仿真程序。\n"
                        "本任务 0 个建模房间：不调用 room-start、不派生建模小屋、不调用 sw_bridge 建模、不导出工程图。\n"
                        "请直接按已批准的仿真规格在任务目录 scripts/ 下编写并运行可运行仿真程序，"
                        "按 acceptance_template 把任务编号、票据、入口相对路径、入口文件 SHA256 小写值、实测是否通过和中文验收说明写入 reports/simulation_acceptance.json。再次调用 workflow_gate.py select 完成核对，问题写入 .md。"),
            "monitor_plan": {"ok": True, "skipped": True, "reason": "simulation-only"},
        }
    try:
        import sw_monitor_client as _mc_sel
        if _mc_sel.enabled():
            _mc_sel.require_ready()
            _sp_rooms = None
            try:
                _sp = (_m2mod.get_subagent_plan(_m2_work_dir(state))
                       if _m2mod is not None else {}) or {}
                _sp_rooms = _sp.get("rooms") or None
            except Exception:
                _sp_rooms = None
            if not _sp_rooms:
                _sp_rooms = [{"name": n, "type": t, "parts": []}
                             for n, t in (state["subagent_config"].get("rooms") or [])]
            _monitor_plan = _mc_sel.call("plan", {
                "task": state.get("task_id"),
                "root": _m2_work_dir(state) or state.get(WORKDIR_STATE_KEY),
                "simulation_required": False,
                "rooms": _sp_rooms,
            })
            _monitor_plan = {"ok": True, "rooms": len(_sp_rooms)}
        else:
            _monitor_plan = {"ok": False, "code": "MONITOR_NOT_CONFIGURED",
                             "hint": "未接入外部监控器：本轮没有 SW 使用权权威，"
                                     "建模命令会被拒绝。"}
    except Exception as _e_mp:
        _monitor_plan = {"ok": False, "code": getattr(_e_mp, "code", "MONITOR_ERROR"),
                         "error": str(_e_mp)}
    # ══ 【2026-12-25 第二轮 · BUG-10 修复】监控器未就绪时给出可执行的拉起/接管指引 ══
    #   旧实现只把异常转成 code/error 写进 monitor_plan，既没有告诉主对话监控器服务没启动，
    #   也没有指出可以用 sw-monitor start 自动拉起；于是直到第一条 sw_bridge 建模命令才逐条失败。
    if isinstance(_monitor_plan, dict) and not _monitor_plan.get("ok") and not _monitor_plan.get("skipped"):
        _mp_code = str(_monitor_plan.get("code") or "")
        _mp_msg = str(_monitor_plan.get("error") or "")
        _down = ("ENOENT" in _mp_msg) or ("host.token" in _mp_msg) or (_mp_code == "MONITOR_NOT_CONFIGURED")
        _monitor_plan["serviceDown"] = bool(_down)
        _monitor_plan["hint"] = (
            "监控器服务未启动或未配置（%s）。下一步：在工程模式根目录执行 "
            "python tools/mode_gate.py sw-monitor start 自动拉起 monitor.py（按 sw_monitor.json 与 "
            "connection_state.json 解析参数），再执行 python tools/mode_gate.py sw-monitor attach --drained 接管；"
            "之后重新执行 select。" % (_mp_msg or _mp_code or "未知原因"))
    try:
        state["monitor_plan"] = _monitor_plan
        save_state(state)
    except Exception:
        pass
    # ── 【BUG-观察-1 修复】把【权威保存目录】注入 subagent_config ──────────
    # 这样生成小屋 prompt 时能拿到绝对路径，不必让模型自己猜"工作目录"。
    # 竞速小车任务的教训：门禁给的 work_dir 与零件实际落盘处不一致，
    # 总装/出图按 work_dir 找零件找不到。
    try:
        _wd = state.get(WORKDIR_STATE_KEY)
        if _wd:
            _parts = os.path.join(_wd, "parts")
            _draw = os.path.join(_wd, "drawings")
            try:
                os.makedirs(_parts, exist_ok=True)
                os.makedirs(_draw, exist_ok=True)
            except Exception:
                pass
            state["subagent_config"]["save_dirs"] = {
                "work_dir": _wd,
                "parts_dir": _parts,
                "drawings_dir": _draw,
                "instruction": ("★ 零件(.sldprt/.sldasm)一律保存到 parts_dir=%s；"
                                "工程图保存到 drawings_dir=%s。"
                                "必须用这里的【绝对路径】，不要用相对路径、"
                                "也不要存到 work_dir 之外。" % (_parts, _draw)),
            }
            state["subagent_config"]["save_dir_hint"] = _parts
        else:
            state["subagent_config"]["save_dirs"] = None
            state["subagent_config"]["save_dir_note"] = (
                "⚠️ 未取到任务 work_dir，无法给出权威保存目录 —— "
                "请用 workflow_gate.py work-dir <绝对路径> 指定后重试。")
    except Exception as _e:
        state["subagent_config"]["save_dir_note"] = ("保存目录注入失败: %r" % (_e,))
    save_state(state)
    _sync_mode_gate(choice, parallel)

    # 并行模式：不再启动"SW 后台监控进程"。
    #   旧实现为每个并行任务 spawn 一个常驻 python 进程写 sw_state.json
    #   （只记录 SLDWORKS.EXE 在不在），实测跨任务累积到 4 个泄漏进程。
    #   "谁在用 SW"现在由监控器票据状态机回答，"SW 在不在跑"由 sw-status
    #   现查 tasklist —— 都不需要常驻进程。

    rooms = state["subagent_config"]["rooms"]
    # ══ 【模式二新流程 · 取消固定 3 个子代理】══════════════════════════════
    # 用户要求：「取消在第二段多个子代理固定三个，第二次该建多少个子代理
    #           交由总计子代理分析应该开多少个。」（总理子代理已删除）
    #
    # 代码强制点：
    #   · 若【总计子代理】已登记编制 → **用编制里的房间表覆盖**代码默认表；
    #     数量完全由它决定（1~24 都合法），不再固定 3 个。
    #   · 不再追加任何固定角色：房间表完全等于编制。
    #   · 未登记编制时 → 下面的返回值会带 `subagent_plan_required`，
    #     由主对话先跑总计子代理（十阶段分析）再回来 select。
    _prime_room = None
    if _m2mod is not None:
        try:
            _sp_ok = _m2mod.get_subagent_plan(_m2_work_dir(state))
            if _sp_ok.get("ok"):
                _planned = _sp_ok.get("rooms") or []
                if _planned:
                    # 用总计子代理的编制替换固定房间表（保留 type 语义供波次路由用）
                    rooms = [(r["name"], r.get("type") or "structural") for r in _planned]
                    state["subagent_config"]["rooms"] = rooms
                    state["subagent_config"]["total_rooms"] = len(rooms)
                    state["subagent_config"]["rooms_source"] = ("工程分析 read_design"
                                                               "（roomProposal）")
                    state["subagent_config"]["rooms_rationale"] = _sp_ok.get("rationale")
                    # 每个房间的零件范围也以编制为准（覆盖硬编码的 _room_parts_scope）
                    state["subagent_config"]["room_parts"] = {
                        r["name"]: r.get("parts") or [] for r in _planned}
                # ── 总理子代理：已整体移除 ──────────────────────────────
                # 原实现无论编制如何都固定追加一个"总理子代理"，理由是"建模小屋
                # 要向它上报三道防线凭据/尺寸/相邻件，再由它统一核实"。
                # 用户要求取消：零件级的验收已由外部监控器的 part-saved 事件 +
                # 三大防线逐件核验承担，台账/邻接/冲突由 verify-task 一次算完。
                # 追加一个只会重复轮询看板的模型角色，既慢又让"做完了吗"多一个
                # 可以自说自话的判定点。
                _prime_room = None
                # ── 【Bug③ 修复】把【最终生效的】房间表回写 plan 快照 ────────
                # 说明：set-subagent-plan 写的是"编制"快照；select 落盘后必须把
                #   最终表回写，否则 mode2_plan 快照与 workflow_state 可能差房间，
                #   三处一致性自检会给出假告警、掩盖真不一致。
                #   同时把本任务 task_id 写进 plan，避免跨任务污染。
                try:
                    _sync = _m2mod.sync_rooms_snapshot(
                        rooms, _m2_work_dir(state),
                        source="workflow_gate.select", task_id=state.get("task_id"))
                    if _sync.get("ok"):
                        state["subagent_config"]["rooms_synced_to_plan"] = True
                        state["subagent_config"]["rooms_sync_changes"] = (
                            _sync.get("changes") or [])
                        state["subagent_config"]["plan_snapshot_file"] = (
                            _sync.get("path"))
                    else:
                        # 同步失败必须显式暴露（不能"看起来对齐了"）
                        state["subagent_config"]["rooms_synced_to_plan"] = False
                        state["subagent_config"]["rooms_sync_error"] = (
                            _sync.get("error") or "未知原因")
                except Exception as _se:
                    state["subagent_config"]["rooms_synced_to_plan"] = False
                    state["subagent_config"]["rooms_sync_error"] = repr(_se)
        except Exception as _e:
            state["subagent_config"]["rooms_source"] = (
                "总计子代理编制应用失败（%r）—— 已回退代码默认表" % (_e,))
    save_state(state)

    # 【修复值体系混用】state["parallel_mode"] 存的是用户选项 'D'/'E'，
    # 而 subagent_config 里是 'parallel'/'sequential'。旧代码只查 PARALLEL_CHOICES
    # （键为 D/E），当值是 'parallel' 时查不到，仅靠兜底参数侥幸正确。
    # 这里显式同时接受两种写法，避免任何一条路径解析错。
    _raw_pmode = state.get("parallel_mode", "parallel")
    if _raw_pmode in ("parallel", "sequential"):
        pmode = _raw_pmode
    else:
        pmode = PARALLEL_CHOICES.get(_raw_pmode, {}).get("mode", _raw_pmode)
    nl = chr(10)

    if pmode == "sequential":
        done = _get_done_rooms()
        # ── 串行顺序：建模 → 总装 → 出图 ────────────────────────────────────
        # 零件验收发生在房间收尾时（监控器），不占一个串行位次。
        _SEQ_ORDER = {"structural": 0, "transmission": 0, "housing": 0,
                      "support": 0, "spring": 0, "thermal": 0, "corrosion": 0,
                      "assembly": 2, "drafting": 3}
        pending = sorted([r for r in rooms if r[0] not in done],
                         key=lambda r: _SEQ_ORDER.get(r[1], 4))
        if not pending:
            return _archive_finished(state, len(done), len(rooms),
                                     "所有 %d 个房间已全部完成！执行收尾协议（只做一遍）。" % len(rooms))
        next_room = pending[0]
        # 【总装确认门禁】串行模式同样强制：轮到总装房间时必须先提交确认
        if next_room[1] == "assembly" and not state.get("assembly_confirmed"):
            return {"ok": False, "gate": "ASSEMBLY_CONFIRM_REQUIRED",
                    "pending_rooms": [{"name": next_room[0], "type": next_room[1]}],
                    "ready_to_build": False,
                    "message": nl.join([
                        "=== 【总装确认门禁】拦截：下一个房间是『总装与验证』，禁止直接开启 ===", "",
                        "强制流程（不可跳过）:",
                        "  步骤1: 调 mode_gate.py room-status 核对——全部建模房间必须为 completed；",
                        "         配合 list_agents 对照小屋真实状态，已停止的小屋用 interrupt_agent 清理",
                        "  步骤2: 汇总全部产出零件清单（文件路径+零件名）",
                        '  步骤3: 调 workflow_gate.py confirm-assembly "<零件清单>" 提交确认',
                        "  步骤4: 确认通过（gate=ASSEMBLY_CONFIRMED）后再调 select 获取总装房间", "",
                        "⚠️ 未确认前创建总装小屋 = 违规；代码已拦截。",
                    ])}
        done_count = len(done)
        total = len(rooms)
        msg = nl.join([
            "=== 门禁确认 | 串行模式 ===", "",
            "搭建方式: %s | 并行: 单小屋串行" % config["label"],
            "进度: %d/%d 个房间" % (done_count, total), "",
            "--- 当前待处理房间 ---",
            "房间名: [%s]" % next_room[0],
            "房间类型: %s" % next_room[1], "",
            "--- 执行步骤（严格按顺序）---",
            '  步骤1: python mode_gate.py room-start "%s"' % next_room[0],
            '  步骤2: subagent_fork(description="%s")' % next_room[0],
            "        prompt 必须写：只做本房间零件；禁止调 mode-selection 技能、"
            "禁止 workflow_gate.py init/provide_context/select（门禁已在主对话完成）",
            "  步骤3: 等待该小屋完成",
            '  步骤4: python mode_gate.py room-end "%s"' % next_room[0],
            '  步骤5: 重新调用 workflow_gate.py select %s %s 获取下一个房间' % (choice, parallel),
            "",
            "严禁一次性创建所有小屋！必须逐个完成。",
            "步骤1~4 全部完成后，再调用 select 获取下一个房间。",
        ])
        pending_rooms = [{"name": next_room[0], "type": next_room[1]}]
        wave_num, wave_name = 0, "串行逐个"
    else:
        # ===== 并行模式：三波式推进（波内同时启动，波间必须等上一波全部完成）=====
        done = _get_done_rooms()
        waves = [
            (1, "独立爆发期", ["structural", "transmission", "housing", "support",
                               "spring", "thermal", "corrosion"]),
            (2, "收敛汇合期", ["assembly"]),
            (3, "出图期", ["drafting"]),
        ]
        # 长生命周期房间类型（总理子代理已删除，此集合不再有成员）。
        # 保留变量名是因为下面多处引用；清空它等价于"所有房间都要等本波完成"。
        _LONG_LIVED_TYPES = ()
        # ── 【Bug#19 修复】判 finished 前必须确认总装/出图波次"确实存在且已完成" ──
        # 测试反馈：三房间 completed 后门禁直接 step=finished，跳过总装与出图，
        #   导致磁盘总装仍是上一轮的遗留（带未修正 K=0.24 FAIL）、本轮 0 张新图纸。
        # 根因：原实现在"找不到 pending 波次"时【无条件】判 finished，
        #   没有区分两种情况：
        #     (a) 所有波次（含总装/出图）都真的做完了 → 应当 finished；
        #     (b) subagent_config 里【压根没有】总装/出图房间 → 不应 finished，
        #         而应报错提示配置缺失（否则任务在"没交付工图"的情况下被宣告完成）。
        # 修复：先算出"配置里应该有哪些波次"，再看它们是否都在 done 里；
        #   有缺失则明确报错并给出修复指引，绝不静默 finished。
        _configured_waves = []
        for _wn, _wname, _wtypes in waves:
            if any(r[1] in _wtypes and r[1] not in _LONG_LIVED_TYPES for r in rooms):
                _configured_waves.append((_wn, _wname, _wtypes))
        _missing_waves = []
        for _wn, _wname, _wtypes in _configured_waves:
            _wr = [r for r in rooms
                   if r[1] in _wtypes and r[1] not in _LONG_LIVED_TYPES]
            if not _wr:
                continue
            _all_done = all(
                ((r[0] in done) or bool((_rooms_detail().get(r[0]) or {}).get("ended_at")))
                for r in _wr)
            if not _all_done:
                _missing_waves.append((_wn, _wname, [r[0] for r in _wr]))
        # 若配置里【缺少总装或出图房间】，这是配置缺陷，必须拦住
        _has_asm = any(r[1] == "assembly" for r in rooms)
        _has_dft = any(r[1] == "drafting" for r in rooms)
        if not _has_asm or not _has_dft:
            return {
                "ok": False,
                "gate": "CONFIG_MISSING_FINAL_WAVES",
                "has_assembly": _has_asm,
                "has_drafting": _has_dft,
                "configured_rooms": [r[0] for r in rooms],
                "error": ("门禁配置缺少【总装】或【出图】房间，禁止判为完成。"
                          "任务必须走到工图交付才算结束。"),
                "hint": ("当前 subagent_config.rooms = %s。"
                         "正常应包含「总装与验证」(assembly) 与「工程图输出」(drafting)。"
                         "请重新执行 select 以重建配置，或检查 subagent_config 是否被误清空。"
                         % ([r[0] for r in rooms],)),
            }
        cur = None
        _failed_pending = []
        for wnum, wname, wtypes in waves:
            wave_rooms = [r for r in rooms if r[1] in wtypes]
            # ── 【C3 修复】pending 判定必须"以房间名与 mode_state 对账" ──────
            # 原条件: (r[0] not in done and r[1] not in done)
            #   done 集合装的是【房间名】(如 结构件)，而 r[1] 是【类型名】
            #   (如 structural)。类型名永远不可能出现在房间名集合里，
            #   所以 "r[1] not in done" 恒为 True —— 这是一个无效条件，
            #   掩盖了真正的判定，也让"已完成房间"的过滤变得脆弱。
            # 现改为：只看房间名是否已完成，并额外核对 mode_state 的
            #   active/ended 实况，双源一致才认定"该房间已完成"。
            pending = []
            for r in wave_rooms:
                _rn = r[0]
                _info = _rooms_detail().get(_rn) or {}
                # 长生命周期房间（总理子代理）已删除，这里不再有"参加启动但不
                # 阻塞完成"的特例：每个房间都必须真正 room-end 才算本波完成。
                # ══ 【C8 修复】failed_at 不算完成 ══════════════════════════════
                # 原实现把 failed_at 也当成"波次已完成"，于是 room-fail 之后
                #   select 不回收失败房间：它被跳过、从没重做，交付里少了该有的零件。
                # 现在只有 ended_at（且不 active）才算完成；
                #   失败的房间留在 pending 里，select 会明确要求重开它。
                _finished = (_rn in done) or bool(_info.get("ended_at"))
                _still_active = bool(_info.get("active")) and not _info.get("ended_at")
                _failed_here = bool(_info.get("failed_at")) and not _info.get("ended_at")
                if _failed_here:
                    _failed_pending.append(_rn)
                if (not _finished) or _still_active:
                    pending.append(r)
            if pending:
                cur = (wnum, wname, pending)
                break
        if cur is None:
            # ── 【Bug#19 修复】判 finished 前做最后一道校验 ──────────────────
            # 只有【所有已配置波次】都确实完成，才允许归档为 finished。
            # _missing_waves 非空说明还有波次没做完（如总装未 room-end），
            #   此时不能 finished，必须给出明确指引。
            if _missing_waves:
                _mv = []
                for _wn, _wname, _names in _missing_waves:
                    _mv.append("第%d波[%s]: %s" % (_wn, _wname, "、".join(_names)))
                return {
                    "ok": False,
                    "gate": "WAVE_INCOMPLETE",
                    "missing_waves": _missing_waves,
                    "completed_rooms": sorted(done),
                    "error": "仍有波次未完成，禁止归档为 finished。",
                    "message": nl.join([
                        "以下波次尚未完成（可能磁盘已有旧产物，但门禁未登记 room-end）:",
                    ] + ["  · " + x for x in _mv] + [
                        "",
                        "必须依次做完：Wave1 建模 → Wave2 总装(需 confirm-assembly) → Wave3 出图。",
                        "每一步完成后都要调 mode_gate.py room-end <房间名>。",
                    ]),
                }
            # ── 监控器总核实（原"总理子代理必须收尾"的位置）──────────────
            # 旧实现在这里拦截"还有总理子代理没 room-end"。该角色删除后，
            # 同一件事由监控器 verify-task 判定：所有建模/外购房间必须已验收
            # 并 close-room，逐件凭据哈希与台账必须仍然一致。
            # 判据直接问监控器（不读本地缓存），避免"验收过但文件后来被改"仍放行。
            try:
                import sw_monitor_client as _mc_wg
                _vt = _mc_wg.call("verify-task", {})
            except Exception as _e_vt:
                _vt = {"passed": False, "blockers": [str(_e_vt)]}
            if _vt.get("passed") is not True:
                return {
                    "ok": False,
                    "gate": "MONITOR_NOT_VERIFIED",
                    "completed_rooms": sorted(done),
                    "blockers": _vt.get("blockers"),
                    "error": "监控器统一核实未通过 —— 不允许收尾归档。",
                    "message": nl.join([
                        "=== 收尾前拦截：监控器还没通过 verify-task ===", "",
                        "  1) 确认每个建模房间的零件都已 part-saved 并通过 review-part",
                        "  2) 外购房间调 review-room（BOM 清单）",
                        "  3) 房间正常收尾后调 close-room",
                        "  4) 再调 select 收尾（或 python mode_gate.py sw-monitor status 看缺口）",
                    ] + ["  · " + str(b) for b in (_vt.get("blockers") or [])[:8]]),
                }
            return _archive_finished(state, len(done), len(rooms),
                                     "所有 %d 个房间已全部完成！汇总交付，执行收尾协议（只做一遍）。"
                                     "（只有看到本消息才能宣告任务完成，其他任何情况都禁止说已完成）" % len(rooms))
        wnum, wname, pending = cur
        pending_rooms = [{"name": r[0], "type": r[1]} for r in pending]
        wave_num, wave_name = wnum, wname
        if wnum == 1:
            msg = nl.join([
                "=== 门禁确认 | 部分小屋并行 · 第%d波【%s】===" % (wnum, wname), "",
                "本波 %d 个房间【同时启动】: %s" % (len(pending), " ".join("[%s]" % r[0] for r in pending)), "",
                "--- 每个房间的零件范围（小屋 prompt 必须写明，严禁越界）---",
            ] + [("  [%s] 只做: %s" % (
                    r[0],
                    _room_parts_scope(state.get("task", ""), state.get("context")).get(r[1], "按房间名含义判断")
                 )) for r in pending] + [
                "--- 执行步骤 ---",
                "  步骤1: 对每个房间分别调用 mode_gate.py room-start <房间名>",
                "  步骤2: 在同一条回复里连续调用 subagent_fork 一次性创建本波全部小屋"
                "（本波房间一个都不能少，禁止只建一个）！",
                "  ★ 步骤2.5【必做】每 fork 一个就立刻绑定，否则平台侧无法把 id 对到房间：",
                "       python mode_gate.py subagent-assign <房间名> <subagent_fork 返回的 id>",
                "       漏做 = room-status 显示 unbound（不是死），但会挡住一切状态核对。",
                "       每个小屋的 prompt 必须包含: 房间名 + 上面写明的零件范围 + "
                "『只做本房间零件，禁止做其他房间的零件』"
                " + 『你是建模小屋：禁止调 mode-selection 技能、禁止 workflow_gate.py "
                "init/provide_context/select、禁止 mode2 阶段命令；门禁已在主对话完成』",
                "       + 进度上报协议: 关键节点调 mode_gate.py room-report <房间名> <阶段> <详情>",
                "         (阶段: registered/params_shown/params_confirmed/modeling/part_done/validating/done/failed)",
                "  ★ 小屋 prompt 必须写明：your room 的零件清单 + 禁止越界 + 进度上报协议；",
                "     state=waiting_sw/running/idle/starting 都算活着，严禁判死；",
                "     只有 dead 才上报父代理走 recover/restart；unbound 让父代理补 assign。",
                "  ⚠️ 严禁只创建一个小屋！本波房间一个都不能少，必须同时启动！",
                "  ⚠️ 各小屋的 SW 调用由外部监控器发许可（FIFO 先到先用）；排队时命令返回 job_id，",
                "     用 job_output 等它自然结束即可，禁止 sleep 轮询",
                "  ⚠️ 小屋允许调用的 mode_gate.py 命令仅限: room-report / room-heartbeat（进度上报通道）；",
                "     room-start / room-end / sw-* / declare / check 等编排命令由大屋独占，小屋禁止调用。",
                "  🚫 禁止用 parts 目录有没有文件、或 tasklist 里 SW 是否在跑来判断小屋死活；",
                "     唯一判据是 mode_gate.py room-board 的 state / safe_to_restart / next_action。",

                "  ⚠️ 小屋内建模必须写单个脚本用 sw_bridge.py run 一次性执行多步操作（一次调用规划多步）",
                "  步骤3: 每个小屋完成后调用 mode_gate.py room-end <房间名>（断开时自动归还 SW 使用权）",
                "  步骤4: 本波全部 room-end 后，重新调用 select %s %s 获取下一波" % (choice, parallel),
            ])
        elif wnum == 2:
            # 【总装确认门禁】代码级强制：主对话未提交确认前，绝不放行总装房间
            if not state.get("assembly_confirmed"):
                return {"ok": False, "gate": "ASSEMBLY_CONFIRM_REQUIRED",
                        "wave": 2, "wave_name": wname,
                        "pending_rooms": pending_rooms,
                        "ready_to_build": False,
                        "message": nl.join([
                            "=== 【总装确认门禁】拦截：禁止直接开启『总装与验证』 ===", "",
                            "第一波建模房间已全部 room-end，但主对话尚未完成『开总装前确认』。", "",
                            "强制流程（不可跳过）:",
                            "  步骤1: 调 mode_gate.py room-board --json 核对——全部建模房间 state 必须为 done；",
                            "         （waiting_sw/running/idle/starting 都算活着，禁止判死；unbound 补 assign）",
                            "         已 done 的小屋用 interrupt_agent 清理",
                            "  步骤2: 汇总全部产出零件清单（文件路径+零件名）",
                            '  步骤3: 调 workflow_gate.py confirm-assembly "<零件清单>" 提交确认',
                            "  步骤4: 确认通过（gate=ASSEMBLY_CONFIRMED）后再调 select 获取总装房间", "",
                            "⚠️ 未确认前创建总装小屋 = 违规；代码已拦截。",
                        ])}
            msg = nl.join([
                "=== 门禁确认 | 部分小屋并行 · 第%d波【%s】===" % (wnum, wname), "",
                "前置检查通过: 上一波房间已全部完成 + 总装确认已提交（%s）" % state.get("assembly_confirmed_at", ""),
                "本波房间: [%s]（总装与验证，单独创建）" % pending[0][0], "",
                "--- 总装输入（必须原样写进总装小屋 prompt）---",
                "  零件清单: %s" % (state.get("assembly_inputs") or "（未提供！回去重新 confirm-assembly）"),
                "  ⚠️ 总装小屋只做：装配+干涉检查+整体验证。",
                "  ⚠️ 禁止重新建模/简化任何零件——所有零件已在第一波建完！",
                "",
                "--- 执行步骤 ---",
                '  步骤1: mode_gate.py room-start "%s"' % pending[0][0],
                "  步骤2: subagent_fork 创建总装小屋",
                "  步骤3: 总装 + 干涉检查 + 整体验证",
                '  步骤4: mode_gate.py room-end "%s"' % pending[0][0], "",
                "--- 报错回退规则 ---",
                "  若总装失败: 定位出错源房间（结构件/传动机构/壳体机架）",
                "  调用 mode_gate.py room-fail <源房间名> 将其回退到待处理状态",
                "  重新调用 select %s %s 重做该房间，完成后再次进入本波" % (choice, parallel),
            ])
        else:
            msg = nl.join([
                "=== 门禁确认 | 部分小屋并行 · 第%d波【%s】===" % (wnum, wname), "",
                "前置检查通过: 总装已完成（装配体已验证）",
                "本波房间: [%s]（工程图输出）" % pending[0][0], "",
                "  ⚠️ 出图小屋只做：三视图+标注+DWG/PDF 导出，禁止改动/重建装配体。", ""  ,
                "--- 执行步骤 ---",
                "--- 执行步骤 ---",
                '  步骤1: mode_gate.py room-start "%s"' % pending[0][0],
                "  步骤2: subagent_fork 创建出图小屋",
                "  步骤3: 工程图 + GB/T 检查 + DWG/PDF 导出",
                '  步骤4: mode_gate.py room-end "%s"' % pending[0][0],
                "  步骤5: select %s %s 确认全部完成" % (choice, parallel),
            ])

    # C模式（步步确认）：参数确认协议强制注入本次 select 输出，
    # 主对话必须把协议原样写进每个建模小屋的 prompt
    if choice == "C":
        msg = (msg + nl + nl +
               nl.join(["=== C模式·步步确认协议（强制注入每个建模小屋 prompt，一个字不能少）==="]
                       + CONFIRMATION_PROTOCOL_C))

    # ── 【Bug-38 修复】生成并落盘"零件归属清单"（machine-readable）─────────
    _po_written = write_part_ownership(state)
    _po_manifest = _po_written.get("manifest") if _po_written.get("ok") else None

    # ══ ★【强制点】未登记子代理编制 → 拒绝放行创建小屋 ═══════════════════════
    # 用户要求：「取消在第二段多个子代理固定三个，第二次该建多少个子代理
    #           交由总计子代理分析应该开多少个」。（总理子代理已删除）
    # 若此处放行，就会用**代码默认房间表**（旧的 5 房间）继续，
    #   总计子代理永远不启动 —— 实测就是"总计子代理没用出来"。
    # 因此编制必须成为【前置条件】：没登记就拒绝，并给出可执行的下一步。
    # ★ 编制属于上一轮任务 → 同样不放行（残留编制不能用来开工）
    if _m2_block and _m2_block.get("subagent_plan_stale"):
        return {
            "ok": False,
            "gate": "MODE2_SUBAGENT_PLAN_STALE",
            "step": "mechanics_done",
            "error": "子代理编制属于上一轮任务（或缺少 task_id），拒绝放行。",
            "subagent_plan": _m2_block,
            "how": ["让真实根会话为本任务重新登记编制：",
                    "  python mode2_flow.py register-design",
                    "（编制只能来自工程分析 read_design 的房间草案；"
                    "旧的 set-subagent-plan 已删除）"],
        }

    # ★ 提问台账属于上一轮任务 → 同样不放行
    # 【2026-12-10】分析的"台账"就是宿主写的专家卡状态文件（真人口径）。
    #   残留的旧计划文件若带着 question_ledger_stale，说明这是十阶段遗留现场，
    #   直接按"本任务未开始分析"处理。
    if _m2_block and _m2_block.get("question_ledger_stale"):
        return {
            "ok": False,
            "gate": "EXPERT_ANALYSIS_PENDING",
            "step": "mechanics_done",
            "error": ("本任务的工程分析尚未开始（残留的是上一轮的旧提问台账）。"),
            "question_report": _m2_block.get("question_report"),
            "how": ["按工程分析流程重新分析本任务：",
                    "  主对话 engineering_analysis_step action=start →",
                    "  按状态处理真人问题，完成独立复核和人工批准后 register-design"],
        }

    # ★ 【截图第 5 条】载荷为估算值却未经用户复核 → 拒绝开工。
    #   实测：门禁明确回了 load_is_estimate=true / 500N（而实际约 9N），
    #   模型嘴上说"复核"，实际照旧按 500N 往下走，零件被强行加厚。
    #   代码级做法：没有 confirm-load 记录就不放行。
    if state.get("load_is_estimate") and not state.get("load_confirmed_at"):
        # 算出"建议命令"里的数值：优先用载荷工况文件里的真实额定值，
        # 取不到就退回门禁记忆里的 nominal_load_n（两者应当一致）。
        _suggest_load = None
        try:
            _mres = state.get("mechanics_result") or {}
            _suggest_load = _mres.get("nominal_load_n")
            if _suggest_load is None:
                # 载荷工况文件在工作目录的 load_cases/ 下（见 write_load_case_file）
                _wd = state.get(WORKDIR_STATE_KEY) or os.path.join(BASE_DIR, "load_cases")
                _lc_path = os.path.join(_wd, "gate_load_case.json")
                if os.path.exists(_lc_path):
                    with open(_lc_path, "r", encoding="utf-8") as _lcf:
                        _lc = json.load(_lcf) or {}
                    for _ld in (_lc.get("loads") or []):
                        if isinstance(_ld, dict) and _ld.get("id") == "load_rated":
                            _suggest_load = _ld.get("magnitude_n")
                            break
            if _suggest_load is not None:
                _suggest_load = ("%g" % float(_suggest_load))
        except Exception:
            _suggest_load = None
        return {
            "ok": False,
            "gate": "LOAD_REVIEW_REQUIRED",
            "step": "mechanics_done",
            "mechanics": state.get("mechanics_result"),
            "error": ("【载荷未经复核】当前额定载荷 %s N 是门禁按关键词估算的，"
                      "不是用户确认值 —— 拒绝开工。"
                      % (state.get("mechanics_result") or {}).get("nominal_load_n")),
            # ── 【BUG-08 修复】直接把建议值与命令给出来 ────────────────────
            # 实测：模型改 gate_load_case.json 为 25N 后仍被本闸拦住
            #   （因为门禁状态里记的还是 500N），必须专门调 confirm-load 才过。
            #   多绕一步不说，还容易让人以为"改 JSON 就能生效"。
            #   这里把"该改成多少"和"具体命令"直接算好给出，减少一次试错。
            "how": [
                "1) 用 ask_user_question 把载荷问给用户，拿到明确数值（带单位）；",
                "2) 把用户答复写回门禁：",
                "     python workflow_gate.py confirm-load \"<用户原话>\"",
                "3) 再调 select。",
            ],
            "suggested_value": (
                "请把【用户确认的实际载荷】告诉 confirm-load；"
                "当前估算值 %s N 仅供参考。" % (
                    (state.get("mechanics_result") or {}).get("nominal_load_n"))),
            "suggested_command": (
                'python workflow_gate.py confirm-load "%sN"'
                % (_suggest_load or "")).strip(),
            "why_json_edit_does_not_work": (
                "直接改 tools/load_cases/gate_load_case.json【不会】解除本闸："
                "本闸校验的是门禁状态文件里的 load_is_estimate / load_confirmed_at，"
                "这两个字段只有 confirm-load 命令会写。"),
        }
    # ── 【2026-12-10 · 专家卡】真人澄清未清 → 拒绝开工 ────────────────────
    # 等价判据（读的都是宿主写的专家卡状态文件，不是模型自报）：
    #   · 还有未作答的 question（startup_review / input / final_review）；
    #   · 仍有未完成的卡（active 非空）；
    #   · 有卡片被判失败（failures 非空）。
    # 任何一项存在 → 编制所依据的输入仍可能变，据此开工就是拿过期结论建模。
    if _m2_block and _m2_block.get("subagent_plan_ready"):
        _pr = _m2_block.get("seven_progress") or {}
        _pend = []
        if _pr.get("open_question"):
            _pend.append("待真人作答的决策缺口 %s" % _pr.get("open_question"))
        if _pr.get("jobs"):
            _pend.append("未完成岗位任务 %s" % "、".join(_pr.get("jobs") or []))
        if _pr.get("failures"):
            _pend.append("角色故障 %s" % "、".join(_pr.get("failures") or []))
        if _pend:
            return {
                "ok": False,
                "gate": "EXPERT_ANALYSIS_PENDING",
                "step": "mechanics_done",
                "error": ("【模式二强制】工程分析仍有未完成项（%s）—— "
                          "禁止据此开工。" % "；".join(_pend)),
                "analysis_progress": _pr,
                "how": ["1) 真实根会话：engineering_analysis_step action=status 看当前步骤与问题；",
                        "2) 有待答问题时：主对话用 ask_user_question 提问，再 action=capture 回填消息 ID；",
                        "3) 退回时用 action=retry_cards 指定需复算的问题编号；",
                        "4) 全部清空后再 select。"],
                "plan_file": _m2_block.get("plan_file"),
            }

    # ══ 【2026-12-10 · 专家卡】分析凭证未通过 → 拒绝开小屋 ═══════════════
    if _m2_block and not _m2_block.get("seven_stage_ok"):
        return {
            "ok": False,
            "gate": "EXPERT_HANDOFF_REQUIRED",
            "step": "mechanics_done",
            "error": ("【模式二强制】工程分析凭证未通过 —— 拒绝放行创建建模小屋："
                      + str(_m2_block.get("seven_stage_error") or "")),
            "why": ("房间草案只能来自工程分析的 read_design（宿主写的凭证文件）。"
                    "各项问题完成求解、两份存档哈希未变、CAD 规格通过校验、"
                    "真人批准当前版本 —— 缺一不可；模型口头声称「分析完了」不算。"),
            "analysis_progress": _m2_block.get("seven_progress"),
            "how": [
                "1) 真实根会话：engineering_analysis_step action=start，绑定真人原始需求；",
                "2) 按 status.question 用 ask_user_question 提问，再 action=capture 回填消息 ID；",
                "3) 依次完成开工确认、按依赖求解、系统工程师复核；",
                "4) 独立复核通过后，请真人批准当前建模版本；",
                "5) 批准后回到根会话：python mode2_flow.py register-design 登记编制再 select。",
            ],
            "plan_file": _m2_block.get("plan_file"),
        }

    if _m2_block and not _m2_block.get("ticket_matches_plan"):
        return {
            "ok": False,
            "gate": "EXPERT_DESIGN_CHANGED",
            "step": "mechanics_done",
            "error": ("工程分析设计版本与已登记编制不一致（登记 %r → 当前 %r）—— "
                      "用户改答后下游结论已作废，必须重新登记编制。"
                      % (_m2_block.get("plan_ticket"), _m2_block.get("seven_stage_ticket"))),
            "why": ("插件在用户改答（action=revise）后 revision+1，"
                    "受影响的任务及其下游结果、人工批准全部作废。"
                    "继续按旧编制开房间 = 拿过期结论建模。"),
            "how": ["真实根会话：python mode2_flow.py register-design 重新登记；",
                    "然后重新执行 select（房间表会按最新草案重建）。"],
            "subagent_plan": _m2_block,
        }

    if _m2_block and not _m2_block.get("subagent_plan_ready"):
        return {
            "ok": False,
            "gate": "MODE2_SUBAGENT_PLAN_REQUIRED",
            "step": "mechanics_done",
            "error": ("【模式二强制】尚未登记子代理编制 —— 拒绝放行创建建模小屋。"),
            "why": ("房间数量与零件范围须依据已批准的工程分析结果，"
                    "不能退回代码默认房间表，也不能由模型自己写 --decided-by 冒充。"),
            "subagent_plan": _m2_block,
            "how": [
                "1) 让工程分析跑到 approved（求解、独立复核和真人批准当前版本）；",
                "2) 在【真实根会话】里执行：",
                "     python mode2_flow.py register-design",
                "3) 再回来执行 select（房间表完全按草案生成，不再追加固定角色）。",
            ],
            "plan_file": _m2_block.get("plan_file"),
            "next_command": ("完成上述步骤后，重新执行：\n"
                             "  python \"<工程模式根目录>\\tools\\workflow_gate.py\" "
                             "select %s,%s" % (choice, parallel)),
        }

    # ── 【BUG-07 修复】pending_rooms 语义歧义 ───────────────────────────────
    # 实测：select A,D 返回的 pending_rooms 只有 3 项（本波房间），
    #   而 subagent_config.rooms 有 5 项（全局编制）。主对话据此以为
    #   "这波只有 3 个房间"，后续波次调度容易漏房间。
    # 修复：保留 pending_rooms（向后兼容 = 本波房间），
    #   另加两个语义明确的字段：
    #     wave_rooms         —— 本波要开的房间（与 pending_rooms 相同）
    #     all_pending_rooms  —— 全局尚未完成的房间（含后续波次）
    _all_rooms = [r for r in (state.get("subagent_config") or {}).get("rooms", [])]
    _done_rooms = set(_get_done_rooms())
    _all_pending = [{"name": str(r[0]), "type": str(r[1]) if len(r) > 1 else None}
                    for r in _all_rooms
                    if isinstance(r, (list, tuple)) and len(r) >= 1
                    and str(r[0]) not in _done_rooms]
    # 【F-03】先赋给变量，末尾统一做 brief 瘦身（默认全量不变）
    _sel_out = {
        "ok": True, "step": "user_selected", "choice": choice,
        "choice_label": config["label"], "parallel_mode": parallel,
        "parallel_label": pconfig["label"],
        "subagent_strategy": config["strategy"],
        "subagent_config": state["subagent_config"],
        "assembly_confirmed": bool(state.get("assembly_confirmed")),
        "pending_rooms": pending_rooms,
        # 【BUG-07】明确的波次/全局语义（新调用方请用这两个）
        "wave_rooms": pending_rooms,
        "all_pending_rooms": _all_pending,
        "all_pending_count": len(_all_pending),
        "pending_rooms_note": ("pending_rooms / wave_rooms = 本波要开的房间；"
                               "all_pending_rooms = 全局尚未完成的房间。"
                               "只看 pending_rooms 会漏掉后续波次。"),
        "completed_count": len(_get_done_rooms()),
        # ── 【C8 修复】失败的房间必须显式列出，不能被"已完成数"吞掉 ────────
        # 现场：room-fail 之后 select 直接放行，失败房间从没重做。
        # 现在 select 的返回体里带 failed_rooms / failed_rooms_note，
        #   pending_rooms 也会把它们算作"待办"（见上方波次判定的 C8 修复）。
        "failed_rooms": sorted(_get_failed_rooms()),
        "failed_rooms_note": ("这些房间 failed_at 有值且未被重新 room-start，"
                              "【不算完成】。必须先 mode_gate.py room-start <房间> "
                              "重做（重开会自动清掉 failed_at），再 room-end。"),
        # ── 【C3 修复】一致性自检：把"门禁认为的完成数"与
        #    "mode_state 实际 ended 数"并排给出，一眼可辨是否不同步。
        #    若两者不一致，说明 room-end 尚未落盘或有房间被回收，
        #    调用方应先 mode_gate.py room-status 对账再继续。
        # ── 【BUG-观察-5 修复】并补【真正的跨文件一致性检查】─────────────
        #   上面 in_sync 的两侧同源（都读 mode_state.json 的 rooms[*].ended_at），
        #   除极端竞态外恒为 True —— 保留它是为了兼容既有读者，但**不能当证据**。
        #   真正需要比对的 workflow_state ↔ mode_state 由 _store.sync_report() 负责。
        "sync": {
            "done_rooms": sorted(_get_done_rooms()),
            "all_rooms": sorted([r[0] for r in rooms]),
            "mode_state_ended": sorted([
                k for k, v in (_rooms_detail() or {}).items() if v.get("ended_at")]),
            "mode_state_active": sorted([
                k for k, v in (_rooms_detail() or {}).items() if v.get("active")]),
            # ⚠️ 同源自检（恒真，仅作展示，勿据此判断同步）
            "in_sync": (sorted(_get_done_rooms()) ==
                        sorted([k for k, v in (_rooms_detail() or {}).items()
                                if v.get("ended_at")])),
            "in_sync_self_referential": True,
            # ★ 跨文件一致性的权威结论（BUG-观察-5 修复）
            "cross_file": _cross_file_sync(),
        },
        "total_rooms": len(rooms),
        "wave": wave_num, "wave_name": wave_name,
        "message": ((state.get("subagent_config") or {}).get("conflict_warning", "") + nl + nl
                    if (state.get("subagent_config") or {}).get("conflict_warning") else "") + msg,
        "conflict_warning": (state.get("subagent_config") or {}).get("conflict_warning"),
        # ── 【Bug-38 修复】零件归属清单（machine-readable，随 select 一并下发）──
        # 台账建议①：除写 prompt 外，还应写入 machine-readable 的零件归属清单。
        # 小屋可据此在保存前自检（sw_bridge.py check-part），
        # 主对话可在总装前用 verify-ownership 去重/核对。
        "part_ownership": _po_manifest,
        "part_ownership_file": (_po_written.get("path") if _po_written.get("ok")
                                else None),
        "part_ownership_note": (
            "【Bug-38】每个小屋只允许产出本房间 keywords 命中的零件；"
            "保存前用 sw_bridge.py check-part <文件> --room <房间名> 自检；"
            "总装前用 workflow_gate.py verify-ownership 去重核对。"),
        # ══ 【模式二新流程】编制来源 + 验收职责（代码强制，非提示词）══════════
        # 用户要求：
        #   · 子代理数量不再固定 3 个 → 由总计子代理决定；
        #   · 零件验收与邻接尺寸校验由外部监控器完成（无汇总代理）；
        #     汇总 docx；不一致交父代理干涉；
        #   · 建模小屋保存后由 sw_bridge 自动向监控器报 part-saved（含文件路径）。
        "subagent_plan": _m2_block,
        # ══ ★【实测缺陷修复 · 2026-10-13】未登记编制必须【真正拒绝】═══════
        # 原实现只把 subagent_plan_required 置 true，注释写着"不阻断第一波，
        #   但交付总闸会拦住" —— 这是**错的设计**，实测后果：
        #     用户走完 init→provide_context×3 后直接 select，
        #     select 返回 ok=true 并生成**旧的 5 个房间**
        #     （结构件/传动机构/壳体机架/总装与验证/工程图输出），
        #     流程当场跳到"建零件"阶段 → 总计子代理**永远不会被启动**，
        #     十阶段分析、按需提问、编制登记全部落空。
        #     用户实测反馈："总计子代理没用出来…其他的步骤都没有生效"。
        # 正确做法：编制是**前置条件**，未登记就不得放行创建小屋
        #   （fail-closed）。这样 AI 只能先跑总计子代理，
        #   强制路径才真正成立。交付总闸的检查保留为第二道保险。
        "subagent_plan_required": bool(
            _m2_block and not _m2_block.get("subagent_plan_ready")),
        # 本轮任务/编制是否已登记进监控器（失败时看 code：MONITOR_NOT_CONFIGURED
        #   = 没接入；TASK_UNKNOWN = 没登记成功。别把它当成"导入失败"）。
        "monitor_plan": _monitor_plan,
        "monitor_contract": ({
            "parts": ("零件是否建成由监控器判定：sw_bridge 在保存后自动发 part-saved，"
                      "不需要任何代理「上报」。"),
            "review": ("验收 = 监控器 review-part（材料/物理/领域凭据逐件核验）；"
                       "房间收尾后调用 review-room / close-room。"),
            "task_verify": "全部房间收尾后由监控器 verify-task 做总核实（台账+邻接+冲突）。",
            "final_docx": ("全部完成后导出 docx 交主对话"
                           "（part_registry.py export-docx）。"),
        }) if (_m2_block and _m2mod is not None) else None,
        "ready_to_build": True
    }
    return _select_brief(_sel_out) if brief else _sel_out

# ══ 【Bug-38 修复】零件归属清单（machine-readable）══════════════════════════
# 台账现象：多房间并行时，小屋在"自主设计"时会按自己的理解补建相邻房间的
#   零件（结构件小屋误产"电机座"、传动机构小屋误产"转向支撑座"），
#   产出目录混入别房间零件；若小屋不自纠，总装时会出现重复或缺失零件。
# 台账建议：
#   ① select 返回的零件范围除写 prompt 外，还应写入 machine-readable 的
#      "零件归属清单"(JSON)；
#   ② 小屋保存零件前，校验文件名是否落在本房间归属清单内，否则拒绝保存
#      并 room-report 警告；
#   ③ 总装确认阶段增加"零件清单去重/归属校验"步骤。
# 本模块实现 ①③，② 由 sw_bridge save 侧配合（见 check_part_ownership）。

PART_OWNERSHIP_FILE = "part_ownership.json"


def _part_ownership_path(work_dir=None):
    """零件归属清单文件路径（放交付目录，便于小屋读取）。"""
    wd = work_dir
    if not wd:
        try:
            st = load_state()
            wd = st.get(WORKDIR_STATE_KEY)
        except Exception:
            wd = None
    base = wd or os.path.join(BASE_DIR, "load_cases")
    try:
        os.makedirs(base, exist_ok=True)
    except Exception:
        base = BASE_DIR
    return os.path.join(base, PART_OWNERSHIP_FILE)


def build_part_ownership(task, context=None, rooms=None):
    """【Bug-38】按房间生成"零件归属清单"（machine-readable）。

    Returns: {"schema": "...", "task_type": ..., "rooms": {房间名: {...}},
              "part_to_room": {零件关键词: 房间名}}
    """
    _key, tpl = task_template(task, context)
    scope = _room_parts_scope(task, context)
    _rooms = rooms or [r[0] for r in _default_rooms()]
    # 每个房间的"关键词集合"：从零件范围文本里按分隔符切分
    rooms_map = {}
    part_to_room = {}
    for rn, rtype in (rooms if rooms and isinstance(rooms[0], (list, tuple))
                      else [(r, None) for r in _rooms]):
        _scope_text = scope.get(rtype) if rtype else None
        if not _scope_text:
            # 按房间名反查类型
            for _n, _t in _default_rooms():
                if _n == rn:
                    _scope_text = scope.get(_t)
                    rtype = _t
                    break
        _scope_text = _scope_text or ""
        # 切分出零件关键词（、，/ 等分隔）
        import re as _re
        kws = [k.strip() for k in _re.split(r"[、,，/；;\s]+", _scope_text)
               if k.strip() and len(k.strip()) >= 2]
        # 去掉描述性尾缀（"等结构件"之类）
        kws = [k for k in kws if not k.startswith("总装") and not k.startswith("对总装")]
        rooms_map[rn] = {"type": rtype, "scope": _scope_text, "keywords": kws}
        for k in kws:
            part_to_room.setdefault(k, rn)
    return {"schema": "dsh-engineering/part-ownership@1",
            "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "task_type": _key,
            "task_type_label": (tpl or {}).get("label"),
            "rooms": rooms_map,
            "part_to_room": part_to_room,
            "rules": [
                "每个小屋【只允许】产出本房间 keywords 命中的零件；",
                "保存前用 sw_bridge.py check-part <文件名> --room <房间名> 校验；",
                "越界零件会被拒绝保存并记录到 reports/<房间>.violations.json；",
                "总装前主对话应调用 verify-ownership 做去重/归属核对。",
            ]}


def write_part_ownership(state=None, work_dir=None):
    """把零件归属清单落盘到交付目录（Bug-38 建议①）。"""
    st = state if state is not None else load_state()
    task = st.get("task") or ""
    ctx = st.get("context")
    _rooms = (st.get("subagent_config") or {}).get("rooms") or _default_rooms()
    manifest = build_part_ownership(task, ctx, _rooms)
    p = _part_ownership_path(work_dir)
    try:
        with open(p, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
        return {"ok": True, "path": p, "manifest": manifest}
    except Exception as e:
        return {"ok": False, "error": "写入零件归属清单失败: %r" % (e,)}


def _norm_part_probe(part_name):
    """把零件文件名规范成用于关键词比对的"裸名"（去目录、去扩展名、去 DSH_ 前缀）。"""
    _stem = os.path.splitext(os.path.basename(str(part_name or "")))[0]
    _probe = _stem
    for _pfx in ("DSH_", "dsh_"):
        if _probe.startswith(_pfx):
            _probe = _probe[len(_pfx):]
    return _stem, _probe


def _match_rooms_for(probe, manifest):
    """【Bug-38 修复·歧义检测】返回该零件命中的【所有】房间（而非"第一个"）。

    ── 为什么必须返回全部命中 ────────────────────────────────────────────
    台账现象：结构件房间越界建了"加强筋"（本属支撑结构），check-part 未拦截，
      文件已保存，只能靠支撑房间事后重建覆盖。
    根因：关键词唯一性没有被保证 —— 车辆模板里 "加强筋" 同时出现在
      structural 与 support 两个房间的 scope 文本中，于是 part_to_room 的
      `setdefault` 只留下第一个，而 check_part_ownership 又是
      "本房间命中即放行"，两个房间就都顺利通过了。
    修复：显式收集【所有】命中房间；命中数 > 1 即判歧义，必须显式报错，
      而不是静默选边站。

    Returns: [(room, keyword), ...]
    """
    _rooms = manifest.get("rooms") or {}
    _hits = []
    for _rn, _info in _rooms.items():
        for _k in ((_info or {}).get("keywords") or []):
            if _k and (_k in probe or probe in _k):
                _hits.append((_rn, _k))
                break
    return _hits


def _existing_owner_of(part_name):
    """【Bug-38 修复】查"该零件文件当前是否已由某房间登记产出"。

    数据源：mode_gate 的 artifacts_registry.json（room-artifact 显式登记，最权威）。
    Returns: 房间名 或 None
    """
    try:
        _stem, _probe = _norm_part_probe(part_name)
        # ── 【A-22 修复】登记表按【当前任务】隔离读取 ────────────────────
        # 原实现硬编码裸名 artifacts_registry.json，而写端（mode_gate
        # _registry_file / defense_gate artifact_registry_file）在存在
        # workflow_state.task_id 时一律写 artifacts_registry.<task_id>.json。
        # 结果：磁盘里只有带任务后缀的那份，这里读裸名永远读到"不存在" →
        #   verify-ownership / check-part 判"零件无人认领" → 归属门形同虚设。
        # 现在：带任务后缀优先；裸名作为【历史回退】（老任务/未 declare 时）。
        _reg_paths = []
        try:
            _wf = os.path.join(STATE_DIR, "workflow_state.json")
            if os.path.exists(_wf):
                with open(_wf, "r", encoding="utf-8") as _f:
                    _tid = (json.load(_f) or {}).get("task_id")
                if _tid:
                    _reg_paths.append(
                        os.path.join(STATE_DIR, "artifacts_registry.%s.json" % _tid))
        except Exception:
            pass
        _reg_paths.append(os.path.join(STATE_DIR, "artifacts_registry.json"))
        for _reg_path in _reg_paths:
            if not os.path.exists(_reg_path):
                continue
            with open(_reg_path, "r", encoding="utf-8") as f:
                _reg = json.load(f) or {}
            if isinstance(_reg, dict):
                for _rn, _items in _reg.items():
                    for _it in (_items or []):
                        if not isinstance(_it, dict):
                            continue
                        _nm = str(_it.get("name") or "")
                        _p = str(_it.get("path") or "")
                        if (_norm_part_probe(_nm)[1] == _probe
                                or _norm_part_probe(_p)[1] == _probe):
                            return _rn
    except Exception:
        pass
    return None


def check_part_ownership(part_name, room, work_dir=None):
    """【Bug-38 建议②】校验某零件是否属于该房间。

    Returns: {ok, allowed, room, part, matched_keyword, owner_room?, hint?}

    ── 【Bug-38 修复】三条新判据 ───────────────────────────────────────
    1) 歧义关键词（同一零件命中 ≥2 个房间）→ 直接拒绝，要求补齐归属定义；
    2) 文件【已存在】且已由其它房间登记 → 直接拒绝（原实现静默允许覆盖）；
    3) 未命中任何关键词 → 仍允许，但附明确提示（避免误拦新零件）。
    """
    try:
        st = load_state()
        manifest = build_part_ownership(st.get("task") or "", st.get("context"),
                                        (st.get("subagent_config") or {}).get("rooms"))
    except Exception:
        manifest = build_part_ownership("")
    p2r = manifest.get("part_to_room") or {}
    rooms = manifest.get("rooms") or {}
    _room_info = rooms.get(room) or {}
    _kws = _room_info.get("keywords") or []
    _part = str(part_name or "")
    _stem, _probe = _norm_part_probe(_part)
    _local_matched = None
    for k in _kws:
        if k and (k in _probe or _probe in k):
            _local_matched = k
            break
    # ── 判据 1：歧义检测（必须先于"本房间命中即放行"）────────────────
    _hits = _match_rooms_for(_probe, manifest)
    if len(_hits) > 1:
        _names = [h[0] for h in _hits]
        return {"ok": True, "allowed": False, "room": room, "part": _stem,
                "ambiguous_rooms": _names,
                "matched_keyword": _local_matched,
                "gate": "PART_OWNERSHIP_AMBIGUOUS",
                "error": ("【Bug-38】零件 '%s' 的归属【有歧义】：同时命中房间 %s。"
                          "歧义归属会让越界产出被静默放行"
                          "（台账：结构件越界建加强筋未被拦截）。"
                          % (_stem, _names)),
                "hint": ("· 由大屋在 workflow_gate 的房间零件范围里【去重关键词】，"
                         "让该零件只归属唯一房间；"
                         "· 或在本房间确实需要该零件时，显式补充更具体的关键词"
                         "（如 '舵机加强筋'）避免与其它房间重叠。")}
    if _local_matched:
        # ── 判据 2：文件已存在且已有"他房间"的登记产物 ──────────────
        _conflict = _existing_owner_of(_part)
        if _conflict and _conflict != room:
            return {"ok": True, "allowed": False, "room": room, "part": _stem,
                    "matched_keyword": _local_matched,
                    "owner_room": _conflict,
                    "gate": "PART_OWNERSHIP_CONFLICT",
                    "error": ("【Bug-38】文件 '%s' 已存在，且已由房间 [%s] 登记产出。"
                              "本房间 [%s] 不得静默覆盖他房间的成果。"
                              % (_stem, _conflict, room)),
                    "hint": ("· 由归属房间 [%s] 重新产出/修正该零件；"
                             "· 若确需本房间接管，请先由大屋确认并清理旧登记。"
                             % _conflict)}
        return {"ok": True, "allowed": True, "room": room, "part": _stem,
                "matched_keyword": _local_matched}
    # 找它实际属于哪个房间（单命中场景）
    _owner = None
    _owner_kw = None
    if _hits:
        _owner, _owner_kw = _hits[0][0], _hits[0][1]
    if _owner and _owner != room:
        return {"ok": True, "allowed": False, "room": room, "part": _stem,
                "owner_room": _owner, "matched_keyword": _owner_kw,
                "hint": ("零件 '%s' 属于房间 [%s]（关键词 '%s'），不属于 [%s]。"
                         "越界产出会导致总装重复/缺失（Bug-38）。"
                         % (_stem, _owner, _owner_kw, room))}
    # ── 判据 3：未命中任何关键词 → 允许；但已存在于他房间时仍拦截 ────
    _conflict3 = _existing_owner_of(_part)
    if _conflict3 and _conflict3 != room:
        return {"ok": True, "allowed": False, "room": room, "part": _stem,
                "owner_room": _conflict3, "matched_keyword": None,
                "gate": "PART_OWNERSHIP_CONFLICT",
                "error": ("【Bug-38】文件 '%s' 已存在且由房间 [%s] 登记产出，"
                          "本房间 [%s] 不得覆盖（即便零件名未命中本房间关键词）。"
                          % (_stem, _conflict3, room)),
                "hint": "若确属本房间新零件，请换一个不冲突的零件名。"}
    return {"ok": True, "allowed": True, "room": room, "part": _stem,
            "matched_keyword": None,
            "note": ("未匹配到任何房间关键词，按【允许】处理（避免误拦新零件）；"
                     "若确认越界，请 room-report 警告。")}

def verify_ownership(work_dir=None):
    """【Bug-38 建议③】总装前核对交付目录里的零件归属与去重。

    扫描交付目录的 .SLDPRT，按归属清单分类，报告：
      · 归属明确的零件（按房间分组）；
      · 越界零件（实际归属与所在房间不符）；
      · 重复零件（同名多份）。
    Returns: {ok, by_room, unowned, duplicates, total}
    """
    import glob as _glob
    st = load_state()
    wd = work_dir or st.get(WORKDIR_STATE_KEY)
    out = {"ok": True, "by_room": {}, "unowned": [], "duplicates": [],
           "total": 0, "work_dir": wd}
    if not wd or not os.path.isdir(wd):
        out["ok"] = False
        out["error"] = "交付目录不存在: %s" % wd
        return out
    manifest = build_part_ownership(st.get("task") or "", st.get("context"),
                                    (st.get("subagent_config") or {}).get("rooms"))
    p2r = manifest.get("part_to_room") or {}
    # ── 注意1：Windows 的文件 glob 是【大小写不敏感】的，同时匹配
    #   "*.SLDPRT" 与 "*.sldprt" 会把每个文件算两次（实测：4 个零件报成 6 个，
    #   且全部被误判为"重复"）。这里只匹配一次，再用集合去重兜底。
    # ── 注意2：必须【递归】扫描 —— 实测重复零件最常见于各小屋的子目录
    #   （结构件小屋/DSH_车架底板.SLDPRT 与根目录同名），
    #   只扫根目录会漏掉真正的重复（Bug-38 的核心风险）。
    _raw_files = _glob.glob(os.path.join(wd, "**", "*.SLDPRT"), recursive=True)
    if not _raw_files:
        _raw_files = _glob.glob(os.path.join(wd, "**", "*.sldprt"), recursive=True)
    _seen_paths = set()
    files = []
    for _f in _raw_files:
        _k = os.path.normcase(os.path.abspath(_f))
        if _k in _seen_paths:
            continue
        _seen_paths.add(_k)
        files.append(os.path.abspath(_f))
    files.sort()
    out["total"] = len(files)
    _seen = {}
    for fp in files:
        stem = os.path.splitext(os.path.basename(fp))[0]
        _probe = stem
        for _pfx in ("DSH_", "dsh_"):
            if _probe.startswith(_pfx):
                _probe = _probe[len(_pfx):]
        _seen.setdefault(_probe, []).append(fp)
        _owner = None
        for k, rn in p2r.items():
            if k and (k in _probe or _probe in k):
                _owner = rn
                break
        if _owner:
            out["by_room"].setdefault(_owner, []).append(stem)
        else:
            out["unowned"].append(stem)
    for stem, lst in _seen.items():
        if len(lst) > 1:
            out["duplicates"].append({"part": stem, "files": lst})
    out["summary"] = ("共 %d 个零件；归属明确 %d 个房间；未归类 %d 个；重复 %d 组"
                      % (out["total"], len(out["by_room"]),
                         len(out["unowned"]), len(out["duplicates"])))
    if out["duplicates"]:
        out["warning"] = ("存在重复零件，总装前必须去重（Bug-38）：%s"
                          % [d["part"] for d in out["duplicates"]])
    return out


def cmd_verify_ownership(work_dir=None):
    return verify_ownership(work_dir)


def cmd_confirm_load(answer_text):
    """【载荷复核】把用户对载荷的明确答复写回门禁，解除 LOAD_REVIEW_REQUIRED。

    必须能从答复里解析出数值（带单位），否则拒绝 —— 空口头"已复核"无效。
    """
    state = load_state()
    m = state.get("mechanics_result") or {}
    if not m:
        return {"ok": False,
                "error": "尚无力学估算结果，请先 provide_context 完成估算。"}
    raw = str(answer_text or "").strip()
    if not raw:
        return {"ok": False, "error": "必须提供用户的答复原文。"}
    n, _matched = _extract_load_n(raw)
    if not n:
        return {"ok": False,
                "gate": "LOAD_VALUE_REQUIRED",
                "error": ("无法从答复中解析出载荷数值（需带单位，如 9N / 0.9kg）。"
                          "拒绝把\"已复核\"这种空话当作确认。"),
                "answer": raw}
    old_n = m.get("nominal_load_n")
    # ── 【2026-11-12 修复·BUG-6】解析结果必须与文本里其他数值自洽 ──────────
    # 现场：从 "…Ft=2T/d1=1146 N）" 里解析出 19613.3 N（= 2 吨），
    #   量级差 17 倍，但命令照样 ok=true 写回了门禁 —— 后续全部校核都按错
    #   量级算，报告还很"专业"。单位误读（2T 当 2 吨）已在 _extract_load_n
    #   里修掉，但【同类误读会以别的形式再来】，所以这里再加一道自洽校验：
    #   · 文本里另外给了明确的 N 值时，解析结果与其数量级差 >5 倍 → 告警；
    #   · 解析值偏离力学估算超过 100 倍 → 告警（多半是把别的量当载荷了）；
    #   · 告警不阻断（避免把正常的大载荷任务卡死），但会写进返回体
    #     与 load_case 备注，让主对话必须复核，而不是默默接受。
    _warn = []
    try:
        import re as _re2
        _explicit_n = [float(x) for x in
                       _re2.findall(r"(\d+(?:\.\d+)?)\s*(?:n|牛顿)(?![a-z0-9])",
                                    raw, flags=_re2.IGNORECASE)]
        _others = [x for x in _explicit_n if abs(x - n) > 1e-6 and x > 0]
        if _others:
            _near = min(_others, key=lambda x: abs(x - n))
            if abs(_near - n) > 5.0 * max(1.0, min(abs(_near), abs(n))):
                _warn.append(
                    "答复里还写着 %s N，与解析出的 %.1f N 数量级对不上（差 %.1f 倍）；"
                    "请确认哪个才是额定载荷，必要时直接写 \"<数值>N\" 重跑。"
                    % (_near, n, max(abs(_near), n) / max(1.0, min(abs(_near), n))))
    except Exception:
        pass
    try:
        if old_n and float(old_n) > 0:
            _ratio = n / float(old_n)
            if _ratio > 100.0 or _ratio < 0.01:
                _warn.append(
                    "解析值 %.1f N 是门禁估算值 %.1f N 的 %.1f 倍，偏离过大 —— "
                    "常见原因是把扭矩/转速/功率当成了载荷，或单位写错。"
                    % (n, float(old_n), _ratio))
    except Exception:
        pass
    state["load_confirmed_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    state["load_confirmed_answer"] = raw
    state["load_is_estimate"] = False
    # 用户给的数值替换门禁估算值；动载系数沿用原判定
    m["nominal_load_n"] = n
    m["design_load_n"] = round(n * float(m.get("impact_factor") or 1.0), 3)
    m["load_source"] = "用户复核: %s" % raw[:60]
    if _warn:
        m["load_parse_warnings"] = list(_warn)
    state["mechanics_result"] = m
    save_state(state)
    # 同步刷新落盘的载荷工况文件，保证 physics 与门禁同源
    try:
        _lc = write_load_case_file(state, m)
    except Exception as e:
        _lc = {"ok": False, "error": repr(e)}
    _out = {"ok": True,
            "confirmed_nominal_load_n": n,
            "previous_estimate_n": old_n,
            "design_load_n": m["design_load_n"],
            "load_case_file": _lc.get("path"),
            "message": ("载荷已按用户答复复核为 %s N（原估算 %s N）。"
                        "现在可以继续 select。" % (n, old_n))}
    if _warn:
        _out["warn"] = "；".join(_warn)
        _out["load_parse_warnings"] = list(_warn)
        _out["message"] += ("\n⚠️ 解析结果可疑：" + "；".join(_warn)
                            + "\n  → 复核无误可忽略；若不对，用 "
                              "confirm-load \"<数值>N\" 重跑覆盖。")
    return _out


def cmd_check_part(part_name, room):
    return check_part_ownership(part_name, room)


def _mg_const(name, default):
    """从 mode_gate.py 动态读取常量，保证两个模块口径【单一来源】。

    【僵尸复活修复】原 workflow_gate 把心跳阈值硬编码成 180，
      而 mode_gate 已放宽到 600 —— 两套口径打架会让 recover 误判 stale
      并触发重启（"僵尸任务自动复活"的推手）。
      改为动态读取后，阈值只在 mode_gate 里定义一次。
    """
    try:
        import importlib.util as _ilu
        _p = os.path.join(BASE_DIR, "mode_gate.py")
        _spec = _ilu.spec_from_file_location("_mg_for_const", _p)
        _m = _ilu.module_from_spec(_spec)
        _spec.loader.exec_module(_m)
        return getattr(_m, name, default)
    except Exception:
        return default


def _mg_call(name, default=None, *args, **kwargs):
    """调用 mode_gate 里的函数（同一份源码），用于复用权威判定。

    与 _mg_const 同理：口径只允许在 mode_gate 定义一次。
    失败返回 default，绝不把 recover 弄崩。
    """
    try:
        import importlib.util as _ilu
        _p = os.path.join(BASE_DIR, "mode_gate.py")
        _spec = _ilu.spec_from_file_location("_mg_for_call", _p)
        _m = _ilu.module_from_spec(_spec)
        _spec.loader.exec_module(_m)
        _fn = getattr(_m, name, None)
        if not callable(_fn):
            return default
        return _fn(*args, **kwargs)
    except Exception:
        return default


def _recover_from_board(board):
    """把 room-board 的 state 映射成 recover 的六态 + unbound（2026-10-28 重构）。"""
    buckets = {"running": [], "starting": [], "stale": [], "no_heartbeat": [],
               "completed": [], "failed": [], "unbound": [], "waiting_sw": []}
    for row in (board.get("rooms") or []):
        room = row.get("room")
        st = str(row.get("state") or "")
        item = {"room": room, "state": st, "detail": row.get("detail"),
                "next_action": row.get("next_action"),
                "safe_to_restart": row.get("safe_to_restart")}
        if st == "done":
            buckets["completed"].append({"room": room})
        elif st == "failed":
            buckets["failed"].append(dict(item, reason="曾 room-fail，待重做"))
        elif st == "dead":
            buckets["stale"].append(dict(item, reason=row.get("restart_block_reason")
                                          or "平台确认已停止且无近期证据"))
        elif st == "unbound":
            buckets["unbound"].append(dict(item, reason=(
                "平台侧仍存活，但没有 subagent-assign 绑定 —— 不是僵尸，"
                "补 python mode_gate.py subagent-assign <房间> <id> 即可，禁止 reset")))
        elif st == "waiting_sw":
            buckets["waiting_sw"].append(dict(item, note=(
                "正在排队等 SolidWorks 锁（正常等待），严禁判死/重启")))
        elif st == "starting":
            buckets["starting"].append(dict(item, note="刚登记正在启动，等待即可"))
        elif st in ("running", "idle"):
            buckets["running"].append(dict(item, note=(
                "活着" if st == "running" else "活着，当前没有动作")))
        else:
            buckets["starting"].append(dict(item, note="状态未知但不算死亡"))
    rooms_to_restart = buckets["stale"]
    parts = ["running=%d waiting_sw=%d starting=%d stale=%d unbound=%d "
             "completed=%d failed=%d"
             % (len(buckets["running"]), len(buckets["waiting_sw"]),
                len(buckets["starting"]), len(buckets["stale"]),
                len(buckets["unbound"]), len(buckets["completed"]),
                len(buckets["failed"]))]
    if buckets["stale"]:
        parts.append("发现 %d 个房间确认死亡，可 restart：%s"
                     % (len(buckets["stale"]),
                        ", ".join(x["room"] for x in buckets["stale"])))
    else:
        parts.append("没有确认死亡的房间 —— 禁止 recover/restart，禁止说它们没反应。")
    if buckets["waiting_sw"]:
        parts.append("排队等 SW 锁（正常）: " + ", ".join(
            x["room"] for x in buckets["waiting_sw"]))
    if buckets["unbound"]:
        parts.append("★ unbound（平台活着但没绑定，补 subagent-assign，禁止 reset）: "
                     + ", ".join(x["room"] for x in buckets["unbound"]))
    return {"ok": True, **buckets, "zombie": [],
            "rooms_to_restart": rooms_to_restart,
            "count": len(rooms_to_restart),
            "source": "mode_gate.cmd_room_board",
            "board_summary": board.get("summary"),
            "message": " | ".join(parts)}


def _heartbeat_timeout():
    return _mg_const("SW_HEARTBEAT_TIMEOUT", 180)


def _start_grace():
    return _mg_const("SW_START_GRACE", 120)


def _stale_grace():
    return _mg_const("SW_STALE_GRACE", 600)


def cmd_recover():
    """检查所有房间的真实状态，按六态分类返回（防止误判）。

    running / starting : 正常 —— 严禁说'没反应'，严禁重启；
    stale              : 心跳超时已判死 —— 才允许走重启流程；
    no_heartbeat       : 登记超宽限期仍无心跳 —— 可疑，先 list_agents 核对再决定；
    completed / failed : 非活动状态，不在重启范围。
    """
    _root_guard = _require_root_session("recover")
    if _root_guard:
        return _root_guard
    # ── 【2026-10-28 重构】优先用 mode_gate 的权威看板 ──────────────────
    # 原实现自己维护一套僵尸判定：active 且无 subagent 登记 → zombie → 建议 reset。
    # 实测后果：主对话漏调 subagent-assign（三个小屋全漏），recover 把仍在跑
    #   的屋子判成僵尸，主对话照做 reset → 三个正在建模的子代理被清掉。
    # 现在：存活/死亡只认 room-board（合并了插件平台注册表 + SW 锁 + 产物证据）；
    #   unbound（平台活着但没绑定）单独列出，明确禁止 reset。
    _board = _mg_call("cmd_room_board", None, as_json=True)
    if isinstance(_board, dict) and _board.get("ok") and isinstance(_board.get("rooms"), list):
        return _recover_from_board(_board)
    hb_dir = os.path.join(STATE_DIR, "heartbeats")
    ms_path = os.path.join(STATE_DIR, "mode_state.json")
    empty = {"ok": True, "running": [], "starting": [], "stale": [], "no_heartbeat": [],
             "completed": [], "failed": [], "rooms_to_restart": [], "message": ""}
    if not os.path.exists(ms_path):
        empty["message"] = "无模式状态"
        return empty
    try:
        with open(ms_path, "r", encoding="utf-8") as f:
            ms = json.load(f)
    except Exception:
        empty["message"] = "读取模式状态失败"
        return empty
    rooms = ms.get("rooms", {}) or {}
    if not rooms:
        empty["message"] = "没有房间记录"
        return empty
    import time as _time
    now = _time.time()
    running, starting, stale, no_hb, completed, failed = [], [], [], [], [], []
    zombie = []   # 【僵尸复活修复】登记了房间却没拉起子代理的残留
    for room, info in rooms.items():
        if info.get("failed_at"):
            failed.append({"room": room, "reason": "曾 room-fail，待重做"})
            continue
        if info.get("ended_at") or not info.get("active"):
            completed.append({"room": room})
            continue
        hb_path = os.path.join(hb_dir, room + ".heartbeat")
        hb_age = None
        try:
            if os.path.exists(hb_path):
                hb_age = now - os.path.getmtime(hb_path)
        except Exception:
            pass
        started = info.get("started_at")
        # ── 【僵尸复活修复】阈值必须与 mode_gate 统一，且先识别僵尸 ────────
        # 测试反馈：上一轮的僵尸任务在本次会话被自动复活（recover/重启误触发），
        #   重新登记了房间却没真正拉起子代理。
        # 根因有二：
        #   ① 此处硬编码 hb_age > 180 判死，而 mode_gate 已放宽到 600s —— 两套口径
        #      打架，recover 把"建模中没空跳心跳"的正常房间误判 stale，
        #      进而触发 restart，这就是"自动复活"的直接推手；
        #   ② 完全没有"僵尸"概念：房间 active 但没有对应 subagent 登记，
        #      说明它根本没有子代理在跑，那种房间不该进入 restart 队列。
        _HB_TIMEOUT = _heartbeat_timeout()
        _START_GRACE = _start_grace()
        _subs_all = (ms.get("subagents") or {})
        _has_sub = room in _subs_all
        # 僵尸判定：active 但没有子代理登记 → 不是"死掉需要重启"，
        #   而是"登记了却没拉起"，应当走 reset/清理，而非 restart。
        if not _has_sub and info.get("active") and not info.get("ended_at"):
            # 先问平台：若平台侧仍存活 → unbound（补 assign），严禁 reset
            # 【2026-10-29】改用脉冲判据（_plugin_liveness 已删除）
            _plat = _mg_call("_platform_liveness", None, room, None)
            _alive = bool(_plat and _plat[0] == "running")
            if _alive:
                no_hb.append({
                    "room": room,
                    "reason": "平台侧仍存活，但房间没有 subagent-assign 绑定",
                    "note": ("unbound：补 python mode_gate.py subagent-assign <房间> <id>；"
                             "【严禁 reset】—— 会杀掉正在建模的小屋"),
                    "state": "unbound",
                })
            else:
                zombie.append({
                    "room": room,
                    "reason": "房间登记为 active，但没有 subagent 记录，且平台侧无存活证据",
                    "note": "疑似僵尸残留 —— 先核对 list_agents / room-board，再决定；不要直接 restart",
                })
            continue
        if hb_age is not None:
            if hb_age > _HB_TIMEOUT:
                # 滞后宽限：刚超时先观察，不立即判死
                if hb_age - _HB_TIMEOUT > _stale_grace():
                    stale.append({"room": room,
                                  "reason": "心跳超时 %d 秒（阈值 %d）已超观察期，判定为死亡"
                                            % (int(hb_age), _HB_TIMEOUT)})
                else:
                    running.append({"room": room, "heartbeat_age_sec": round(hb_age, 1),
                                    "note": "心跳刚过期，处于观察期，禁止判死/重启"})
            else:
                running.append({"room": room, "heartbeat_age_sec": round(hb_age, 1),
                                "note": "正在运行，禁止说没反应"})
        elif started and (now - started) <= _START_GRACE:
            starting.append({"room": room, "age_sec": int(now - started),
                             "note": "刚登记正在启动（宽限期内），等待即可"})
        elif started:
            no_hb.append({"room": room, "reason": "启动 %d 秒仍无心跳" % int(now - started),
                          "note": "可疑：先用 list_agents 核对平台侧状态，再决定重启"})
        else:
            starting.append({"room": room, "age_sec": None, "note": "无启动时间，按启动中处理"})
    rooms_to_restart = stale
    parts = ["running=%d starting=%d stale=%d no_heartbeat=%d completed=%d failed=%d"
             % (len(running), len(starting), len(stale), len(no_hb), len(completed), len(failed))]
    if stale:
        parts.append("发现 %d 个房间心跳死亡，需重启：workflow_gate.py restart <房间名>" % len(stale))
        parts.append("注意：running/starting 房间必须等待，严禁误判'没反应'、严禁误杀。")
    else:
        parts.append("所有活动房间状态正常（running/starting），无需重启，禁止说它们没反应。")
    if no_hb:
        parts.append("可疑房间（先核对后处理）: " + ", ".join(x["room"] for x in no_hb))
    # 【僵尸复活修复】僵尸房间绝不进入 restart 队列
    if zombie:
        parts.append("★ 发现 %d 个疑似僵尸房间（登记了房间但既无 subagent 记录、"
                     "平台侧也无存活证据）: %s"
                     % (len(zombie), ", ".join(x["room"] for x in zombie)))
        parts.append("处理方式：先用 mode_gate.py room-board --json 核对；"
                     "确认平台侧也没这个子代理后再清；"
                     "【严禁】对它调 restart —— 那只会让空房间反复复活。"
                     "若平台侧仍存活（unbound），补 subagent-assign，禁止 reset。")
    return {"ok": True, "running": running, "starting": starting, "stale": stale,
            "no_heartbeat": no_hb, "completed": completed, "failed": failed,
            "zombie": zombie,
            "rooms_to_restart": rooms_to_restart,
            "count": len(rooms_to_restart), "message": " | ".join(parts)}


def cmd_restart(room):
    """一键重启房间：释放旧 subagent 记录 + 将房间重新加入待处理队列。"""
    _root_guard = _require_root_session("restart")
    if _root_guard:
        return _root_guard
    import subprocess as _sp
    mg_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mode_gate.py")
    try:
        _sp.run([sys.executable, mg_path, "subagent-free", room],
                capture_output=True, text=True, encoding="utf-8", timeout=15)
    except Exception:
        pass
    try:
        out = _sp.run([sys.executable, mg_path, "room-restart", room],
                      capture_output=True, text=True, encoding="utf-8", timeout=30)
        result = json.loads(out.stdout or "{}")
    except Exception as e:
        result = {"ok": False, "error": str(e)}
    return {"ok": result.get("ok", False), "room": room, "restart_result": result}


def cmd_status():
    state = load_state()
    return {"ok": True, "step": state.get("step"), "task": state.get("task",""),
            "user_choice": state.get("user_choice"), "parallel_mode": state.get("parallel_mode"),
            "assembly_confirmed": bool(state.get("assembly_confirmed")),
            "finished_at": state.get("finished_at"),
            "ready": state.get("step") == "user_selected"}

def cmd_reset():
    r"""清空本轮流程状态。

    ══ ★【实测缺陷修复 · 2026-10-13】reset 必须连 mode_state 的房间一起清 ══
    原实现只重置 workflow_state（step/choice/…），**完全没碰 mode_state.json**。
    实测后果（用户现场）：
      · mode_state 里残留 9 个旧房间（结构件/验证房/物理深挖房/流程深挖房…），
        其中若干标 active 但无子代理登记 → 被判定为【僵尸任务残留】；
      · 于是 `reset` 之后 `init` **仍然被 ZOMBIE_DETECTED 拒绝**，
        用户以为"重置了"，实际房间还在，新流程永远进不去；
      · 这正是"旧问题没有删完"的根源。
    修复：reset 同步调 mode_gate.py rooms-reset 清空房间/子代理/锁，
      让 reset 真正回到"干净可开新任务"的状态。
    """
    _root_guard = _require_root_session("reset")
    if _root_guard:
        return _root_guard
    state = _fresh_state()
    save_state(state)
    _rooms_cleared = None
    try:
        import subprocess as _sp
        _p = _sp.run([sys.executable, MODE_GATE_PATH, "rooms-reset"],
                     capture_output=True, text=True, encoding="utf-8",
                     errors="replace", timeout=20,
                     creationflags=0x08000000 if sys.platform == "win32" else 0)
        try:
            _rooms_cleared = json.loads(_p.stdout or "{}").get("cleared_before")
        except Exception:
            _rooms_cleared = None
    except Exception as _e:
        _rooms_cleared = {"error": repr(_e)}
    return {"ok": True, "step": "idle",
            "mode_state_cleared": _rooms_cleared,
            "note": ("已同时清空 mode_state 的房间/子代理/锁（原先只清 workflow_state，"
                     "导致 reset 后仍被僵尸房间挡住 init）。")}

def cmd_check():
    state = load_state()
    if state.get("step") != "user_selected":
        return {"ok": False, "gate": "BLOCKED", "error": "设计门禁拦截！"}
    return {"ok": True, "gate": "OPEN"}


# ══ 【A3 修复】重复调用检测必须做【语义归一化】，不能逐字比对 ═══════════════
# 现场（缺陷清单 A3 / P1）：
#   同一件事重复调用时，只要把提示里的一个数字改掉就能绕过检测：
#       "近8分钟:"  →  "intermediate 最新10:"
#   检测器按【原始参数字符串】建链，改一个字符 = 一条新链 → 计数永远从 1 开始，
#   重复提醒永远不触发。
#
# 根因：链路键用的是"完整参数原样 JSON"（宿主 @deepseek-ai/dsh-repeat-tool-reminder
#   的 canonicalize() 只做深排序，不做任何语义归一化）。凡是参数里带
#   数字 / 时间戳 / 路径 / 房间名的调用，改一个字符就绕过。
#
# 修复（本文件只做【可复用的后端判定】，不改宿主插件）：
#   ① 把参数按语义归一化 —— 剥离【数字、时间戳、时间窗、"N 分钟"、绝对路径、
#      UUID/长 hex、纯序号】等"每次都会变但语义相同"的噪声；
#   ② 用归一化后的文本算指纹，作为"这是不是同一个调用"的判据；
#   ③ 保留【真正有语义的差异】（房间名、命令名、选项字母 A/B/C…），
#      所以"select C" 与 "select D" 仍是两次不同的调用。
# 宿主要接的话，把 repeat-tool-reminder 的链键换成本函数的 signature 即可
#   （该模块在 DSH 安装体内，不在本仓库，详见交付报告）。
_A3_NOISE_PATTERNS = (
    # ① 时间戳（ISO / 中文 / 只有日期）
    (r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?", "<TS>"),
    (r"\d{4}/\d{2}/\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?", "<TS>"),
    (r"\b\d{2}:\d{2}:\d{2}\b", "<TS>"),
    # ② "近 8 分钟" / "最近 10 条" / "最新 10" 这类时间窗与窗口大小
    #    单元可有可无（"最新10:" 后面直接是冒号），因此用边界断言收口，
    #    避免把 "第10阶段" 里的数字也当成窗口。
    #    这里【不能】在末尾加 (?![\w])：中文"分钟"后面紧跟"的/内"时
    #    ？号会把单位留在文本里（实测 "近 8 分钟的心跳" → "<WINDOW> 分钟的心跳"），
    #    这样"分钟→小时"就变成新指纹，绕过又回来了。
    (r"(?:近|最近|前|最新|latest|last)\s*\d+(?:\.\d+)?"
     r"(?:\s*(?:秒钟|秒|分钟|小时|天|条|个|次|minutes?|mins?|seconds?|secs?"
     r"|hours?|days?))?", "<WINDOW>"),
    # ③ 绝对路径（Windows 盘符 / UNC / POSIX）
    #    注意必须把【每一段】都吃掉：旧写法在 "C:\a\b" 上只吃了 "C:\a"，
    #    剩下的 "\b" 会进入指纹 → 换个文件名就变成"新调用"。
    (r"[A-Za-z]:(?:\\[^\\\s\"'\[\]{},]*)+", "<PATH>"),
    (r"\\\\[^\s\"',]+", "<PATH>"),
    (r"(?<![\w])/(?:[\w.\-]+/)+[\w.\-]+", "<PATH>"),
    # ④ UUID / 长 hex（session id、nonce、run id 的常见形态）
    (r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
     r"[0-9a-fA-F]{12}\b", "<UUID>"),
    (r"\b[0-9a-fA-F]{16,}\b", "<HEX>"),
    # ⑤ 剩下的纯数字（尺寸/计数/序号）—— 最后做，避免误伤前面的模式
    (r"(?<![\w.])-?\d+(?:\.\d+)?(?![\w.])", "<N>"),
)

#: 【A3】任务目录分层里的【结构性容器名】—— 它们只说明"看的是哪个目录"，
#:   不构成"这次调用想干什么"的差异。实测绕过样例正是这一类：
#:     "近8分钟:"  ↔  "intermediate 最新10:"
#:   两条说的都是"看 intermediate/ 最近的记录"，只是窗口数字和目录名写法不同。
#:   只收【本仓库自己定义的目录名】（见 task_workspace.py 的分层规则），
#:   不把普通业务词收进来，避免把"不同房间/不同零件"误合并。
_A3_CONTAINER_TOKENS = (
    "intermediate", "parts_rejects", "scripts_archive",
    "parts", "drawings", "reports", "load_cases",
)

#: 归一化后允许保留的最短长度（太短说明参数几乎全是噪声，比指纹没意义）
_A3_MIN_TEXT = 4


def _json_canonical(args):
    """把工具参数转成【稳定】文本：dict/list 深排序，字符串原样。"""
    if args is None:
        return ""
    if isinstance(args, str):
        return args
    try:
        return json.dumps(args, ensure_ascii=False, sort_keys=True,
                          separators=(",", ":"))
    except Exception:
        return str(args)


def _text_tokens(text):
    """把归一化后的文本切成 token（占位标签 / 标点 / 实义词），供指纹去重。"""
    import re as _re
    out = []
    try:
        for _m in _re.finditer(r"<[A-Z]+>|[^\s<:：,，;；|]+|[:：,，;；|\-]", str(text or "")):
            out.append(_m.group(0))
    except Exception:
        return []
    return out


def normalize_tool_signature(tool, args=None):
    """【A3】把一次工具调用归一化成"语义指纹"（剥离每次都会变的噪声）。

    Args:
        tool: 工具名（保留原样，参与指纹）
        args: 参数字符串 / dict / list（dict 会深排序后再归一化）

    Returns:
        {"ok", "tool", "signature", "normalized", "noise_removed": [...],
         "rule": ...}

    判据（这是"同一个调用"的定义，测试锁定）：
      · 数字、时间戳、"近 N 分钟"这类窗口、绝对路径、UUID/长 hex → 一律剥离；
      · 其它文本（房间名、命令名、选项字母、错误串）→ 原样保留；
      · 因此 "近8分钟:" 与 "intermediate 最新10:" 归一化后相同 → 同一次调用；
        而 "select C" 与 "select D" 仍然不同 → 不会被误合并。
    """
    import hashlib as _hl
    import re as _re          # 【A3】本文件没有模块级 re，必须在此显式导入
    raw = _json_canonical(args)
    text = str(raw or "")
    noise = []
    for pat, repl in _A3_NOISE_PATTERNS:
        try:
            _hits = _re.findall(pat, text)
            if _hits:
                noise.extend(str(x)[:40] for x in _hits[:8])
            text = _re.sub(pat, repl, text)
        except Exception:
            continue
    # ⑥ 结构性容器名（目录分层里定义的那些）→ 也当噪声
    for _tok in _A3_CONTAINER_TOKENS:
        try:
            _pat = r"(?<![\w\-])" + _re.escape(_tok) + r"(?![\w\-])"
            if _re.search(_pat, text, flags=_re.IGNORECASE):
                noise.append(_tok)
            # 直接删掉（不换成 <DIR> 占位）：它只是"看哪个目录"，
            #   换成占位会让"有没有写目录名"仍然产生不同指纹 ——
            #   正是绕过的那个口子（"近8分钟:" ↔ "intermediate 最新10:"）。
            text = _re.sub(_pat, " ", text, flags=_re.IGNORECASE)
        except Exception:
            continue
    # 折叠空白（含换行），保证"多打一个空格"不产生新链；并去掉纯分隔残留
    try:
        text = _re.sub(r"\s+", " ", text).strip()
        text = _re.sub(r"\s*([:：,，;；])\s*", r"\1", text).strip()
    except Exception:
        text = " ".join(str(text).split())
    # ── 标签规范化（让"顺序不同/多一个目录名"不产生新指纹）─────────────
    # 归一化后往往只剩几个占位标签（<DIR> <WINDOW> <PATH> <N>），此时
    #   "谁在前谁在后"已经没有语义：说的都是"看某个目录某段时间的记录"。
    # 因此：当【整串只由占位标签 + 标点】构成时，把标签去重并按固定顺序重排。
    # 只要还残留任何实义词（房间名/命令名/选项字母），就原样保留 ——
    #   这样 "select C" vs "select D"、"room-end 结构件" vs "room-end 传动件"
    #   仍然算两次不同的调用。
    _ORDER = ("<PATH>", "<TS>", "<UUID>", "<HEX>", "<WINDOW>", "<DIR>", "<N>")
    try:
        _toks = [x for x in _text_tokens(text) if x]
        _only_placeholders = bool(_toks) and all(
            (t in _ORDER) or (t in (":", "：", ",", "，", ";", "；", "|", "-"))
            for t in _toks)
        if _only_placeholders:
            _uniq = sorted({t for t in _toks if t in _ORDER},
                           key=lambda x: _ORDER.index(x))
            text = " ".join(_uniq)
    except Exception:
        pass
    base = "%s\u0001%s" % (str(tool or ""), text)
    try:
        sig = _hl.sha1(base.encode("utf-8", "replace")).hexdigest()[:16]
    except Exception:
        sig = None
    return {
        "ok": True,
        "tool": str(tool or ""),
        "signature": sig,
        "normalized": text,
        "normalized_len": len(text),
        "noise_removed": noise,
        "short": len(text) < _A3_MIN_TEXT,
        "rule": ("数字/时间戳/'近N分钟'类窗口/绝对路径/UUID 全部剥离后再算指纹；"
                 "房间名、命令名、选项字母等语义内容保留。"),
    }


def same_call(tool_a, args_a, tool_b, args_b):
    """【A3】两次工具调用是否【语义相同】（重复检测的唯一判据）。"""
    a = normalize_tool_signature(tool_a, args_a)
    b = normalize_tool_signature(tool_b, args_b)
    return bool(a.get("signature") and a.get("signature") == b.get("signature"))


# ══ 【A9 修复】状态行由【脚本读盘】生成，模型只写叙述 ═══════════════════════
# 现场（缺陷清单 A9 / P1）：
#   压缩摘要把"状态"写成了模型自己的叙述 —— 而模型对"文件在不在、多久没动"
#   只能靠回忆。实测摘要里出现"已生成 xxx.SLDPRT"（文件根本不存在）、
#   "刚刚更新"（mtime 已是两小时前）这类【错误事实】，压缩后下一轮把它当
#   权威前提继续干活。
#
# 根因：状态行是"让模型写"的 —— 只要模型写，就会有记错的那一天。
#
# 修复：所有与"存在性/时间"有关的状态一律由脚本用 os.stat 读盘生成，
#   模型只负责写叙述（做了什么、为什么这么做）。判据只有三个，全部可复算：
#     ① 文件是否存在（os.path.exists）
#     ② mtime（os.path.getmtime）+ 距现在多少秒
#     ③ 门禁/模式状态文件里的枚举值（step / 房间计数）
#   任何一项取不到 → 明确写 unknown，绝不猜。
def _disk_fact(path, label=""):
    """单个文件的事实（存在性 + mtime + age），取不到就是 unknown（不猜）。"""
    import time as _t
    p = str(path or "")
    out = {"label": label or None, "path": p, "exists": False,
           "mtime": None, "mtime_text": None, "age_sec": None}
    try:
        if p and os.path.exists(p):
            out["exists"] = True
            _m = os.path.getmtime(p)
            out["mtime"] = _m
            out["mtime_text"] = _t.strftime("%Y-%m-%d %H:%M:%S", _t.localtime(_m))
            out["age_sec"] = round(max(0.0, _t.time() - _m), 1)
    except Exception:
        out["error"] = "stat 失败"
    return out


def build_state_line(state=None, work_dir=None):
    """【A9 修复】生成一行【可复算】的状态行（模型必须原样引用，不得自己写）。

    返回 {"text": "...", "facts": {...}}：
      text 只由 facts 拼出来 —— facts 全部来自磁盘（os.stat / 状态文件枚举），
      不含任何"刚刚/已经/N 分钟前"这类需要模型判断的措辞（时间一律给秒数）。
    这样即便模型记错，摘要里那行状态也仍然是盘上的真实情况。
    """
    st = state if isinstance(state, dict) else load_state()
    wd = work_dir or st.get(WORKDIR_STATE_KEY)
    files = []
    try:
        files.append(_disk_fact(STATE_PATH, "workflow_state.json"))
    except Exception:
        pass
    try:
        files.append(_disk_fact(os.path.join(STATE_DIR, "mode_state.json"),
                                "mode_state.json"))
    except Exception:
        pass
    if wd:
        try:
            files.append(_disk_fact(os.path.join(str(wd), "parts"), "parts/"))
        except Exception:
            pass
        try:
            files.append(_disk_fact(os.path.join(str(wd), "drawings"), "drawings/"))
        except Exception:
            pass
    # 房间计数（来自 mode_state 的枚举值，不是推断）
    _rooms = {}
    try:
        _ms = os.path.join(STATE_DIR, "mode_state.json")
        if os.path.exists(_ms):
            with open(_ms, "r", encoding="utf-8") as _f:
                _rooms = (json.load(_f) or {}).get("rooms") or {}
    except Exception:
        _rooms = {}
    _active = sorted([r for r, v in _rooms.items() if (v or {}).get("active")])
    _ended = sorted([r for r, v in _rooms.items() if (v or {}).get("ended_at")])
    _failed = sorted([r for r, v in _rooms.items() if (v or {}).get("failed_at")])

    def _f(name):
        for x in files:
            if x.get("label") == name:
                return x
        return {"exists": False, "mtime_text": None, "age_sec": None, "path": None}

    _wf = _f("workflow_state.json")
    _parts = _f("parts/")
    _draw = _f("drawings/")

    def _fmt(x):
        if not x.get("exists"):
            return "不存在"
        if x.get("mtime_text") is None:
            return "存在(mtime unknown)"
        return "%s(age=%ss)" % (x.get("mtime_text"), x.get("age_sec"))

    text = ("[STATE] step=%s | task_id=%s | rooms: active=%d ended=%d failed=%d"
            " | workflow_state=%s | parts=%s | drawings=%s"
            % (str(st.get("step") or "idle"),
               str(st.get("task_id") or "unknown"),
               len(_active), len(_ended), len(_failed),
               _fmt(_wf), _fmt(_parts), _fmt(_draw)))
    return {
        "text": text,
        "facts": {
            "step": str(st.get("step") or "idle"),
            "task_id": str(st.get("task_id") or None),
            "work_dir": wd,
            "rooms": {"active": _active, "ended": _ended, "failed": _failed},
            "files": files,
        },
        "rule": ("这一行由脚本读盘生成（os.stat + 存在性 + 状态文件枚举）。"
                 "摘要/进度汇报必须【原样引用】，禁止模型自己改写其中的"
                 "存在性、时间、计数；叙述部分只写'做了什么、为什么'。"),
    }


def cmd_gate_summary():
    """【Bug-06 修复】单一事实来源的"门禁总览"。

    原缺陷：mode_gate residue-check 说 has_residue=false（干净），
    workflow_gate status 说 step=finished 且 ready=false ——
    两者对"任务是否完成/能否开新任务"的口径不一致，用户无法从单条命令判断。

    本命令把三个来源（workflow_state / mode_state / residue-check）汇总成
    一个结论，明确回答三个问题：
      ① 当前任务处于什么阶段（phase）
      ② 有没有活着的子对话（alive）
      ③ 能不能直接开新任务（can_start_new_task）以及该调什么命令
    """
    state = load_state()
    step = str(state.get("step") or "idle")
    ms_path = os.path.join(STATE_DIR, "mode_state.json")
    ms = {}
    try:
        if os.path.exists(ms_path):
            with open(ms_path, "r", encoding="utf-8") as f:
                ms = json.load(f) or {}
    except Exception:
        ms = {}
    rooms = ms.get("rooms") or {}
    active = sorted([r for r, v in rooms.items() if (v or {}).get("active")])
    failed = sorted([r for r, v in rooms.items() if (v or {}).get("failed_at")])
    ended = sorted([r for r, v in rooms.items() if (v or {}).get("ended_at")])
    _expect = [r[0] for r in ((state.get("subagent_config") or {}).get("rooms") or []) if r]
    pending_rooms = [r for r in _expect if r not in ended]

    res = _residue_check(auto_clean=False)
    alive = res.get("alive") or []

    # 阶段判定（单一结论）
    if step == "finished":
        phase = "finished(已完成)"
    elif active:
        phase = "running(有房间在跑)"
    elif step in ("idle", ""):
        phase = "idle(未开始)"
    elif failed:
        phase = "failed(有失败房间待重做)"
    elif pending_rooms:
        phase = "in_progress(还有房间未完成)"
    else:
        phase = "ready_to_archive(可收尾)"

    # 能否开新任务：终态 + 无活子对话
    can_new = (step in ("finished", "idle", "")) and not alive and not active
    if step == "finished" and not alive:
        next_action = ("可直接 workflow_gate.py init \"<新任务>\" —— "
                       "Bug-02 修复后 init 会自动归档上一轮，无需手动 reset")
    elif active or alive:
        next_action = ("等待/处理在跑的房间：mode_gate.py room-status 核对，"
                       "room-end 或 room-fail；再 workflow_gate.py recover 复查")
    elif step in ("idle", ""):
        next_action = "workflow_gate.py init \"<任务描述>\""
    else:
        next_action = "workflow_gate.py select <A|B|C>,<D|E> 继续推进"

    return {
        "ok": True,
        "phase": phase,
        # ── 【A9 修复】把"读盘生成的状态行"一并返回 ────────────────────────
        # 压缩摘要 / 阶段性汇报必须引用这一行，而不是让模型凭记忆写
        # "已生成/刚刚更新"。里面的存在性与时间全部来自 os.stat，可复算。
        "state_line": build_state_line(state, work_dir=state.get(WORKDIR_STATE_KEY)),
        "workflow": {"step": step, "task": state.get("task"),
                     "user_choice": state.get("user_choice"),
                     "parallel_mode": state.get("parallel_mode"),
                     "assembly_confirmed": bool(state.get("assembly_confirmed")),
                     "finished_at": state.get("finished_at")},
        "rooms": {"expected": _expect, "ended": ended, "active": active,
                  "failed": failed, "pending": pending_rooms,
                  "state_file": ms_path},
        "residue": {"has_residue": bool(res.get("has_residue")),
                    "alive": [x.get("detail") or x.get("room") for x in alive],
                    "alive_count": len(alive)},
        "consistent": (not (not rooms and (state.get("subagent_config") or {}).get("rooms"))),
        "can_start_new_task": can_new,
        "next_action": next_action,
        "note": ("【Bug-06】本命令是判断「能否开新任务」的唯一权威入口："
                 "workflow=任务阶段，rooms=mode_state 房间实况，residue=残留体检。"
                 "三者口径不一致时以本命令的 phase/can_start_new_task 为准。"),
    }

def _run_main_with_defense_exit():
    """[门禁] 包装 __main__：三大防线拦截时以非零码退出。

    为什么不改每个分支：workflow_gate 的每个子命令各自 print 结果，逐个
      改动易漏且易破坏既有输出格式。这里统一把 stdout 捕获、解析出 JSON，
      只在 gate 属于防线拦截时设置退出码，输出内容与顺序保持不变。

    ── 【P1-5 修复 · 所有 sys.exit 路径静默丢失输出】──────────────────────
    原实现把 stdout 换成 StringIO，在 finally 里恢复，【之后】才把缓冲写回
    （第 3529-3531 行）。但 _main_body() 内部有三处 sys.exit()：
        · 无参数/--help（用法提示）
        · select 缺参数（用法提示）
        · 未知命令（错误提示）
    SystemExit 会【穿透】finally 直接终止进程，那三行写回代码永远不会执行 →
    实测这些路径 stdout 恒为 0 字节。调用方（主对话/小屋）看不到任何提示，
    只拿到退出码，于是被逼去手改 workflow_state.json 绕过流程。

    修复：把 SystemExit 在包装层【捕获】，先无条件写回捕获的输出，
    再用原始退出码退出。help / 用法 / 未知命令 / 缺参数四类提示全部恢复。
    """
    import io as _io
    _buf = _io.StringIO()
    _old = sys.stdout
    _exit_code = 0
    _pending_exc = None
    sys.stdout = _buf
    try:
        _main_body()
    except SystemExit as _e:
        # 记录退出码，稍后写回输出再退出（不能让它跳过下面的写回）
        _code = getattr(_e, "code", 0)
        if _code is None:
            _exit_code = 0
        elif isinstance(_code, int):
            _exit_code = _code
        else:
            # sys.exit("字符串") 语义：打印该串到 stderr 并以 1 退出
            try:
                sys.stderr.write(str(_code) + "\n")
            except Exception:
                pass
            _exit_code = 1
    except BaseException as _e2:
        # 其它异常同样不能吞掉输出：先写回，再原样抛出
        _pending_exc = _e2
    finally:
        sys.stdout = _old
    # ── 无条件写回捕获的输出（这正是原实现漏掉的步骤）──
    _text = _buf.getvalue()
    if _text:
        try:
            _old.write(_text)
            _old.flush()
        except Exception:
            pass
    if _pending_exc is not None:
        raise _pending_exc
    if _exit_code:
        sys.exit(_exit_code)
    # 输出是【多行 pretty JSON】，必须整体解析（不是取最后一行）。
    _j = {}
    _t = _text.strip()
    if _t:
        try:
            _j = json.loads(_t)
        except Exception:
            try:
                _j = json.loads(_t.splitlines()[-1])
            except Exception:
                _j = {}
    try:
        if isinstance(_j, dict) and _j.get("ok") is False:
            _g = str(_j.get("gate") or "")
            if _g in ("DEFENSE_REQUIRED", "DEFENSE_ERROR"):
                sys.exit(1)
    except SystemExit:
        raise
    except Exception:
        pass


def _main_body():
    if len(sys.argv) < 2 or sys.argv[1].lower() in ("-h", "--help", "help"):
        # ── 【C2 修复】用法提示必须列全命令 ─────────────────────────────
        # 原提示漏了 confirm-assembly（以及 recover/restart），
        #   导致调用方看到帮助后以为"命令不存在"，转而去手改 workflow_state.json
        #   绕过流程 —— 这正是测试反馈"流程无法合法推进"的直接原因。
        #
        # ── 【BUG-03/04 修复】明确"本环境真实入口是 CLI，不是 DSH 工具名" ──
        # 旧文档写 workflow-gate-init / workflow-gate-select 等"工具名"，
        #   但本环境并未注册这些 DSH 工具，照文档调用必然失败。
        #   现于帮助里给出可直接复制的命令行形式，并显式说明这一点。
        _me = os.path.basename(os.path.abspath(__file__))
        print(json.dumps({"ok": True,
                          "command": "help",
                          "entry_point": "命令行脚本（本环境没有 workflow-gate-* 这些 DSH 工具）",
                          "error": "用法: python %s "
                                   "{init|provide_context|select|confirm-assembly|"
                                   "status|check|recover|restart|reset} [args]" % _me,
                          "commands": {
                              "init": "初始化任务：python %s init \"<任务描述>\" [--force]" % _me,
                              "provide_context": "提交背景→返回问题集/力学估算："
                                                 "python %s provide_context \"<回答原文>\"" % _me,
                              "select": "选择搭建方式与并行策略："
                                        "python %s select C,E   （等价写法：select C E / "
                                        "select \"C, E\" / --choice C --parallel E）" % _me,
                              "confirm-assembly": "Wave1 完成后确认总装（缺此步流程会卡死）："
                                                  "python %s confirm-assembly \"<零件清单>\"" % _me,
                              "status": "查看当前门禁状态：python %s status" % _me,
                              "gate-summary": "【推荐】门禁总览（能否开新任务）："
                                              "python %s gate-summary" % _me,
                              "state-line": "【A9】脚本读盘生成的状态行"
                                            "（摘要必须原样引用）："
                                            "python %s state-line" % _me,
                              "call-signature": "【A3】工具调用的语义指纹"
                                                "（重复检测，剥离数字/路径/时间窗）："
                                                "python %s call-signature \"<工具名>\" "
                                                "\"<参数\"" % _me,
                              "check": "检查是否允许建模：python %s check" % _me,
                              "work-dir [新目录]": "查询/设置本任务交付目录"
                                                   "（观察点1/5 隔离）：python %s work-dir" % _me,
                              "check-part <文件> --room <房间>": "【Bug-38】校验零件归属："
                                                   "python %s check-part <文件> --room <房间>" % _me,
                              "verify-ownership [目录]": "【Bug-38】总装前核对零件归属与去重："
                                                   "python %s verify-ownership" % _me,
                              "recover": "恢复卡住的任务状态：python %s recover" % _me,
                              "restart": "重做指定房间：python %s restart <房间名>" % _me,
                              "reset": "清空并重新开始：python %s reset" % _me,
                              # ── 【模式二新流程】强制契约命令 ──────────────
                              "mode2 <子命令>": "【模式二强制契约】透传 mode2_flow.py："
                                                "register-design / recheck-design / seven-status / "
                                                "subagent-plan / rooms-template / room-types / "
                                                "parts-board / export-docx / pre-delivery"
                                                "（旧十阶段/七阶段子命令已删除，现为工程分析）；"
                                                "python %s mode2 --help 查看全部" % _me,
                              "register-design": "【工程分析】真实根会话登记房间编制（唯一入口）："
                                                 "python %s register-design" % _me,
                              "seven-status": "【工程分析】查看分析凭证 + 编制是否就绪"
                                              "（stage-status 为旧别名）："
                                              "python %s seven-status" % _me,
                              "pre-delivery": "【模式二】交付前总闸自检（缺项会列出）："
                                              "python %s pre-delivery" % _me,
                              "workspace": "【目录】看本任务目录的分层与可清理体积："
                                           "python %s workspace" % _me,
                              "tidy": "【目录】把根目录散落文件归位到 parts/ drawings/ intermediate/："
                                      "python %s tidy [--dry-run]" % _me,
                              "cleanup": "【目录】删中间产物与失败零件（收尾自动跑一次）："
                                         "python %s cleanup [--dry-run] [--drop-scripts]" % _me,
                          },
                          "note": ("【BUG-03/04】历史文档中的 workflow-gate-init / "
                                   "workflow-gate-provide-context / workflow-gate-select "
                                   "在本环境【不存在】；真实入口就是上述命令行脚本。"
                                   "select 的并行策略以 workflow_state.json（本轮 select "
                                   "当场写入）为权威，并与 mode_state.json 自动对齐。")},
                         ensure_ascii=False, indent=2))
        # ── 【A-09 修复·CLI 契约统一】--help 是"成功请求帮助"，退出码必须为 0 ─
        # 实测不一致：defense_gate / mode_gate 的 --help 都是 0，唯独本脚本给 1。
        #   AI 按提示探路时会把 exit=1 读成"命令失败/脚本坏了"，转而手改状态文件
        #   或改门禁源码（正是 A-20 那条"裁判被被告改写"的入口）。
        # 现在三道门禁统一：帮助=0，用法错误=2，业务失败=1。
        sys.exit(0)
    cmd = sys.argv[1].lower()
    # ══ 【P2/S2 修复】全局停机开关：编排命令入口检查（_stop.py）══════════
    # 回溯报告 §7 P2：停止令下达后，子代理仍可能跑 init/provide_context/select
    #   等编排命令，把门禁状态继续往前推。这里与 mode_gate / sw_bridge 同源拦截。
    # 只放行只读与恢复类命令，避免"停机后连状态都看不了"。
    try:
        import _stop as _stop_mod
        _stop_hit = _stop_mod.guard(cmd, allow={
            "status", "check", "help", "-h", "--help",
            "resume", "stop-all", "stop",
        })
        if _stop_hit:
            print(json.dumps(_stop_hit, ensure_ascii=False, indent=2))
            sys.exit(4)
    except SystemExit:
        raise
    except Exception:
        pass
    if cmd == "init":
        print(json.dumps(cmd_init(sys.argv[2]) if len(sys.argv) > 2 else {"ok":False,"error":"need task"}, ensure_ascii=False, indent=2))
    elif cmd == "provide_context":
        print(json.dumps(cmd_provide_context(sys.argv[2]) if len(sys.argv) > 2 else {"ok":False,"error":"need context"}, ensure_ascii=False, indent=2))
    elif cmd == "select":
        # 【BUG-03 修复】用一个参数解析器统一吃掉 "C, E" / "C E" / --choice 等写法
        # 【FL-06 修复】解析器现在还会回传"无法识别的参数"，由 cmd_select 显式拒绝
        # == [A-01 修复] --force-override 是【标志】不是取值 ==============
        # 原实现把全部 sys.argv[2:] 交给 _parse_choice_args，未知标志会被
        #   当成 unknown 参数拒绝（FL-06），所以 --force-override 必须在这里
        #   先摘出来，再解析 A/B/C 与 D/E。
        _sel_args = [a for a in sys.argv[2:]
                     if a not in ("--force-override",)]
        _choice, _parallel, _unknown = _parse_choice_args(_sel_args)
        # == [A-02 修复] 无参 select 不再直接拒绝 ============================
        # 波次推进时（step==user_selected）允许省略参数、沿用既有选择；
        #   是否允许由 cmd_select 自行判定（那里能读到 state），这里只把
        #   choice="" 传下去，由 cmd_select 决定放行还是回显当前选择。
        # 首次 select（step==mechanics_done）仍必须显式给参数 —— cmd_select
        #   的 STRATEGY_ALREADY_CONFIRMED / 选择校验会给出可操作提示。
        # ── 【F-03】--brief：大配置改文件引用（默认不加 = 全量，行为不变）──
        _sel_brief = ("--brief" in sys.argv[2:]) or ("-b" in sys.argv[2:])
        _sel_out = cmd_select(_choice, _parallel, _unknown, brief=_sel_brief)
        print(json.dumps(_sel_out, ensure_ascii=False, indent=2))
        # 门禁类失败用非零退出码，便于调用方用 $? 判定（原先一律 exit 0）
        if isinstance(_sel_out, dict) and _sel_out.get("ok") is False:
            sys.exit(1)
    elif cmd == "confirm-load":
        print(json.dumps(cmd_confirm_load(sys.argv[2] if len(sys.argv) > 2 else ""),
                         ensure_ascii=False, indent=2))
    elif cmd == "confirm-assembly":
        print(json.dumps(cmd_confirm_assembly(sys.argv[2] if len(sys.argv) > 2 else ""), ensure_ascii=False, indent=2))
    elif cmd == "status":
        print(json.dumps(cmd_status(), ensure_ascii=False, indent=2))
    elif cmd in ("verify-ownership", "verify_ownership"):
        print(json.dumps(cmd_verify_ownership(sys.argv[2] if len(sys.argv) > 2 else None),
                         ensure_ascii=False, indent=2))
    elif cmd in ("check-part", "check_part"):
        # 用法: check-part <文件名> <房间名>  或  check-part <文件名> --room <房间名>
        _cp_args = [a for a in sys.argv[2:] if not a.startswith("--")]
        _cp_room = None
        for _i, _a in enumerate(sys.argv):
            if _a == "--room" and _i + 1 < len(sys.argv):
                _cp_room = sys.argv[_i + 1]
        print(json.dumps(cmd_check_part(_cp_args[0] if _cp_args else "",
                                        _cp_room or (_cp_args[1] if len(_cp_args) > 1 else "")),
                         ensure_ascii=False, indent=2))
    elif cmd in ("work-dir", "workdir", "work_dir"):
        print(json.dumps(cmd_work_dir(sys.argv[2] if len(sys.argv) > 2 else None),
                         ensure_ascii=False, indent=2))
    elif cmd in ("gate-summary", "gate_summary", "summary"):
        import argparse as _argparse
        _ap = _argparse.ArgumentParser()
        _ap.add_argument("--fidelity", choices=("full", "compressed", "structured", "pointer"))
        _ns = _ap.parse_args(sys.argv[2:])
        # 【2026-12-22】受约束记忆压缩器与 memory_gate.py 已删除；gate-summary 仍支持
        #   四档保真视图（与原 memory_gate.fidelity_view 同构），在本地内联实现。
        _view = cmd_gate_summary()
        _level = (_ns.fidelity or "full").title()
        if _level == "Full":
            _out = _view
        else:
            import hashlib as _hashlib
            _canon = json.dumps(_view, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            _base = {"fidelity": _level, "source": "workflow_gate.py gate-summary",
                     "sha256": _hashlib.sha256(_canon.encode()).hexdigest()}
            if _level == "Compressed":
                _base["json"] = _canon
            elif _level == "Structured":
                _base["fields"] = {k: v for k, v in _view.items()
                                   if isinstance(v, (str, int, float, bool, type(None)))}
                for k in ("stages", "steps", "blockers", "missing", "issues", "next"):
                    if k in _view:
                        _base["fields"][k] = _view[k]
            elif _level != "Pointer":
                raise ValueError("PAGE_FIDELITY_INVALID")
            _out = {"ok": _view.get("ok", True), **_base}
        print(json.dumps(_out, ensure_ascii=False, indent=2))
    # ── 【A9 修复】只读：输出【脚本读盘生成】的状态行 ──────────────────────
    # 摘要/压缩前跑一次，把它原样贴进摘要；模型只写叙述，不写事实。
    elif cmd in ("state-line", "state_line"):
        _sl = build_state_line()
        print(json.dumps({"ok": True, **(_sl or {})}, ensure_ascii=False, indent=2))
    # ── 【A3 修复】只读：把工具调用归一化成语义指纹 ────────────────────────
    # 用法：workflow_gate.py call-signature "<工具名>" "<参数 JSON 或原文>"
    # 判据与宿主重复提醒对齐：改数字/时间窗/路径不会产生新指纹。
    elif cmd in ("call-signature", "call_signature"):
        _tool = sys.argv[2] if len(sys.argv) > 2 else ""
        _args = sys.argv[3] if len(sys.argv) > 3 else ""
        print(json.dumps(normalize_tool_signature(_tool, _args),
                         ensure_ascii=False, indent=2))
    # ══ 【2026-11-07 · 目录分层】任务目录整理 / 清理 / 概览 ═══════════════
    # 用户要求：「写进代码里面，让主对话最后收尾的时候，直接删去那些奇奇怪怪
    #   的文件和失败的建模文档」。收尾时 _archive_finished 会自动清理，
    #   这两个命令供【手动/中途】使用（比如任务跑了一半想先看看目录有多乱）。
    elif cmd in ("tidy", "cleanup", "workspace"):
        try:
            import task_workspace as _tw2
        except Exception as _e_tw:
            print(json.dumps({"ok": False, "error": "task_workspace 不可用: %r" % (_e_tw,)},
                             ensure_ascii=False, indent=2))
            sys.exit(1)
        _wd2 = cmd_work_dir(None).get("work_dir")
        if not _wd2:
            # 允许显式给目录：workflow_gate.py cleanup "D:\some\task"
            _wd2 = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("-") else None
        if not _wd2:
            print(json.dumps({"ok": False, "error": "没有当前任务目录（先 init，或显式传目录）"},
                             ensure_ascii=False, indent=2))
            sys.exit(1)
        _dry = ("--dry-run" in sys.argv) or ("--dryrun" in sys.argv)
        _keep_scripts = not (("--drop-scripts" in sys.argv) or ("--no-scripts" in sys.argv))
        if cmd == "tidy":
            _r2 = _tw2.tidy(_wd2, dry_run=_dry)
        elif cmd == "workspace":
            _r2 = _tw2.survey(_wd2)
        else:
            _r2 = _tw2.cleanup(_wd2, keep_scripts=_keep_scripts, dry_run=_dry)
        print(json.dumps(_r2, ensure_ascii=False, indent=2))
        sys.exit(0 if _r2.get("ok") else 1)
    elif cmd == "reset":
        print(json.dumps(cmd_reset(), ensure_ascii=False, indent=2))
    elif cmd == "recover":
        print(json.dumps(cmd_recover(), ensure_ascii=False, indent=2))
    elif cmd == "restart":
        room_name = sys.argv[2] if len(sys.argv) > 2 else ""
        print(json.dumps(cmd_restart(room_name) if room_name else {"ok":False,"error":"need room name"}, ensure_ascii=False, indent=2))
    elif cmd == "check":
        print(json.dumps(cmd_check(), ensure_ascii=False, indent=2))
    # ══ 【模式二新流程】把 mode2_flow 的强制契约命令透传出来 ══════════════
    # 这样调用方只需记住一个入口（workflow_gate.py），不必再去记第二个脚本，
    # 降低"忘了跑强制检查"的概率。
    elif cmd in ("mode2", "m2"):
        _m2c, _m2e = _m2_require()
        if _m2c is None:
            print(json.dumps({"ok": False, "error": _m2e}, ensure_ascii=False, indent=2))
            sys.exit(1)
        _rc = _m2c.main(sys.argv[2:])
        sys.exit(_rc)
    elif cmd in ("seven-status", "stage-status", "stages"):
        # 【2026-11-18】stage-status 旧名保留为别名（外部脚本还在调），
        # 但返回体换成了分析证据：引擎、根会话、凭证、编制、进度。
        _m2c, _m2e = _m2_require()
        if _m2c is None:
            print(json.dumps({"ok": False, "error": _m2e}, ensure_ascii=False, indent=2))
            sys.exit(1)
        _eng = _engine_gate()
        _plan = {}
        try:
            _plan = _m2c.load_plan(_m2_work_dir()) or {}
        except Exception:
            _plan = {}
        _r = {
            "ok": True,
            "analysis_engine": state_engine(),
            "expected_engine": ANALYSIS_ENGINE,
            "engine_gate": _eng,
            "seven_progress": _seven_stage_state(),
            "registered": _plan.get("seven_stage"),
            "subagent_plan": {
                "ready": bool(_plan.get("subagent_plan")),
                "count": (_plan.get("subagent_plan") or {}).get("count"),
                "ticket": (_plan.get("subagent_plan") or {}).get("seven_stage_ticket"),
                "revision": (_plan.get("subagent_plan") or {}).get("seven_stage_revision"),
            },
            "plan_file": _plan and _m2c.plan_path(_m2_work_dir()),
        }
        print(json.dumps(_r, ensure_ascii=False, indent=2))
        sys.exit(0 if _eng.get("ok") else 1)
    elif cmd in ("register-design", "register_design"):
        # 【2026-12-10 · 专家卡】真实根会话把 read_design 的房间草案登记为编制。
        _m2c, _m2e = _m2_require()
        if _m2c is None:
            print(json.dumps({"ok": False, "error": _m2e}, ensure_ascii=False, indent=2))
            sys.exit(1)
        _inc = ("--include-records" in sys.argv[2:])
        _r = _m2c.register_design_plan(
            _m2_work_dir(), include_records=_inc,
            actor=os.environ.get("DSH_SESSION_ID"))
        print(json.dumps(_r, ensure_ascii=False, indent=2))
        sys.exit(0 if _r.get("ok") else 1)
    elif cmd in ("pre-delivery", "predelivery"):
        _m2c, _m2e = _m2_require()
        if _m2c is None:
            print(json.dumps({"ok": False, "error": _m2e}, ensure_ascii=False, indent=2))
            sys.exit(1)
        _r = _m2c.pre_delivery_check(_m2_work_dir())
        print(json.dumps(_r, ensure_ascii=False, indent=2))
        sys.exit(0 if _r.get("ok") else 1)
    else:
        print(json.dumps({"ok": False, "error": "未知命令: " + cmd,
                          "hint": "运行 `python workflow_gate.py --help` 查看全部命令"},
                         ensure_ascii=False))
        # ── 【A-09 修复】用法错误统一退出码 2（与 defense_gate / mode_gate 一致）──
        # 原为 1，与"业务失败"混同：调用方无法区分"命令写错了"和"门禁真的拒绝"。
        sys.exit(2)


if __name__ == "__main__":
    _run_main_with_defense_exit()
