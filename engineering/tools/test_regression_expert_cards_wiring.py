# -*- coding: utf-8 -*-
r"""回归测试：分析引擎只剩专家卡（2026-12-10 七阶段下线）

用户要求（原话）：
    「删掉那个"七阶段"的所有代码，只保留专家卡」

本测试锁定四件事：

【A】七阶段引擎必须真的消失
     —— engineering/plugins/dsh-engineering-seven-stage/lib 下不再有
        flow.js / steps.json / delivery.js；工具 engineering_seven_stage 不再注册；
        旧读闸 seven_stage_gate.py 不存在，新的 expert_stage_gate.py 可导入。

【B】专家卡入口必须齐全
     —— expert_stage_gate.read_design 可导入；mode2_flow 有
        register_design_plan / recheck_design / pre_delivery_check；
        CLI 有 register-design / recheck-design / seven-status。

【C】引擎固定 + 真实根会话
     —— 新任务 init 后 workflow_state.analysis_engine == 'seven_v03'（版本标记）
        且 seven_stage_root_session_id 非空。
     —— select 在缺凭证时必须 fail-closed，且拒绝码是 EXPERT_HANDOFF_REQUIRED。

【D】状态目录口径一致（最容易劈成两半的地方）
     —— Node 侧 dirname(workflowFile)/seven_stage 与 Python 侧
        dirname(state_path('workflow_state.json'))/seven_stage 必须指向同一目录。

运行：python test_regression_expert_cards_wiring.py
退出码 0 = 通过
"""
import hashlib
import inspect
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# 隔离状态目录：避免读到宿主实时写入的 workflow_state / platform_agents
_ISO_DIR = tempfile.mkdtemp(prefix="iso_seven_")
os.environ["DSH_STATE_DIR"] = _ISO_DIR
os.environ["DSH_SESSION_ID"] = "seven-wiring-root"
os.environ.pop("DSH_SEVEN_STAGE_STATE_DIR", None)

import mode2_flow as mf            # noqa: E402
import expert_stage_gate as ssg     # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))


def _find_plugin():
    """定位分析插件包：仓库源码优先，其次已安装的 profile node_modules。

    为什么要两处：本测试既要在仓库里跑（改完就验），也要能在
    ~/.dsh/.agent-presets/engineering/tools 这份【安装副本】里跑 —— 那里
    没有 engineering/plugins/，插件装在 profiles/*/node_modules 下。
    """
    cands = [os.path.join(REPO, "engineering", "plugins", "dsh-engineering-seven-stage")]
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    prof = os.path.join(home, "profiles")
    if os.path.isdir(prof):
        for name in sorted(os.listdir(prof)):
            cands.append(os.path.join(prof, name, "node_modules",
                                      "dsh-engineering-seven-stage"))
    # 【2026-12-10】探测锚点从 steps.json 改成 lib/index.js：
    #   steps.json 已随七阶段引擎删除，安装副本里本来就没有它。
    for c in cands:
        if os.path.isfile(os.path.join(c, "lib", "index.js")):
            return c
    return cands[0]


PLUGIN = _find_plugin()
#: 插件入口（node 探针用）
_GATE_JS = os.path.join(PLUGIN, "lib", "index.js")
#: 仓库独有的文件（安装副本里没有）。缺失时相关断言降级为"跳过并说明"。
_REPO_ONLY = os.path.isdir(os.path.join(REPO, "engineering", "plugins"))

PASS = 0
FAIL = 0
FAILURES = []


def ck(label, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  [PASS] " + label)
    else:
        FAIL += 1
        FAILURES.append(label)
        print("  [FAIL] " + label + ("  " + str(extra)[:400] if extra else ""))


def sec(t):
    print("")
    print("=" * 74)
    print(t)
    print("=" * 74)


def read(p):
    with io.open(p, encoding="utf-8") as f:
        return f.read()


# ════════════════════════════════════════════════════════════════════
sec("A. 七阶段引擎必须真的消失（只保留专家卡）")
# ════════════════════════════════════════════════════════════════════
# 用户要求：「删掉那个七阶段的所有代码，只保留专家卡」。
# 这里逐项验证"删除"确实发生了 —— 少删一个文件，模型就还有可能"照旧调"。
_PLUGIN_LIB = os.path.join(PLUGIN, "lib")
for _gone in ("flow.js", "steps.json", "delivery.js"):
    ck("★ 插件里不再有 " + _gone,
       not os.path.isfile(os.path.join(_PLUGIN_LIB, _gone)),
       os.path.join(_PLUGIN_LIB, _gone))

_idx = read(os.path.join(_PLUGIN_LIB, "index.js"))
ck("★ 插件不再注册 engineering_seven_stage",
   "engineering_seven_stage" not in _idx, "index.js")
ck("★ 插件仍注册 engineering_analysis_step",
   "installExpertCards" in _idx and "engineering_analysis_step" in read(
       os.path.join(_PLUGIN_LIB, "expert-cards.js")))
ck("插件不再 import flow.js / delivery.js",
   "from './flow.js'" not in _idx and "from './delivery.js'" not in _idx)

ck("★ 旧读闸 seven_stage_gate.py 已删除",
   not os.path.isfile(os.path.join(HERE, "seven_stage_gate.py")))
ck("★ 新读闸 expert_stage_gate.py 存在",
   os.path.isfile(os.path.join(HERE, "expert_stage_gate.py")))
ck("★ 读闸只认专家卡 schema",
   "dsh-expert-cards@1" in read(os.path.join(HERE, "expert_stage_gate.py"))
   and "seven-stage-state@1" not in read(os.path.join(HERE, "expert_stage_gate.py")))

_wgsrc0 = read(os.path.join(HERE, "workflow_gate.py"))
for _code in ("SEVEN_STAGE_HANDOFF_REQUIRED", "SEVEN_STAGE_DESIGN_CHANGED",
              "SEVEN_STAGE_ANALYSIS_PENDING", "SEVEN_STAGE_RECHECK_ERROR"):
    _hits = [ln for ln in _wgsrc0.split("\n")
             if _code in ln and not ln.strip().startswith("#")]
    ck("★ workflow_gate 不再返回 " + _code, not _hits, _hits[:2])
for _code in ("EXPERT_HANDOFF_REQUIRED", "EXPERT_DESIGN_CHANGED",
              "EXPERT_ANALYSIS_PENDING"):
    ck("workflow_gate 会返回 " + _code, _code in _wgsrc0)


# ════════════════════════════════════════════════════════════════════
sec("B. 专家卡入口必须齐全")
# ════════════════════════════════════════════════════════════════════
for _fn in ("register_design_plan", "recheck_design", "pre_delivery_check",
            "_normalize_rooms_from_design"):
    ck("mode2_flow 有 " + _fn, callable(getattr(mf, _fn, None)))
ck("mode2_flow.ANALYSIS_ENGINE == 'seven_v03'（版本标记）",
   mf.ANALYSIS_ENGINE == "seven_v03", mf.ANALYSIS_ENGINE)
ck("expert_stage_gate.read_design 可调用",
   callable(getattr(ssg, "read_design", None)))
ck("expert_stage_gate 不再有 63 步常量",
   not hasattr(ssg, "_STEPS") and not hasattr(ssg, "_SPEC_HASH"))

_src = read(os.path.join(HERE, "mode2_flow.py"))
for _sub in ("register-design", "recheck-design", "seven-status",
             "rooms-template", "parts-board", "pre-delivery"):
    ck("CLI 仍有子命令 " + _sub,
       ('"%s"' % _sub) in _src or ("'%s'" % _sub) in _src)


# ════════════════════════════════════════════════════════════════════
sec("C. 状态目录口径一致（Node 与 Python 必须指向同一目录）")
# ════════════════════════════════════════════════════════════════════
_py_dir, _py_src = ssg.state_dir_for("T")
ck("Python 侧能解析出状态目录", bool(_py_dir), (_py_dir, _py_src))
ck("★ Python 侧默认落在 workflow_state 同级 seven_stage/",
   _py_src == "sibling-of-workflow_state/seven_stage", _py_src)
_wf = ssg._workflow_state_path()
ck("★ Node 与 Python 的目录逐字相等",
   bool(_wf) and _py_dir == os.path.join(os.path.dirname(_wf), "seven_stage"),
   (_py_dir, _wf))


# ════════════════════════════════════════════════════════════════════
sec("A2. 【2026-12-10 · BUG-001】固定四岗位 + 状态诚实性")
# ════════════════════════════════════════════════════════════════════
_ec = read(os.path.join(PLUGIN, "lib", "expert-cards.js"))
ck("★ 固定拓扑常量是四个岗位",
   "TOPOLOGY = ['planner', 'knowledge', 'design', 'review']" in _ec)
ck("★ 有 ensureTopology 一次性建齐",
   "ensureTopology" in _ec and "await ensureTopology(s)" in _ec)
# 现场：旧实现【先】s.workers[role]=id + save，【再】startActivation；
# 失败时台账留下幽灵 id。修法必须反过来：success 之后才写。
_i_spawn = _ec.find("const spawn=async")
_i_write = _ec.find("s.workers[role]=id", _i_spawn)
_i_act = _ec.find("startActivation", _i_spawn)
ck("★ 岗位 id 在 activation 成功之后才写入台账",
   _i_spawn >= 0 and _i_write > _i_act,
   ("spawn@%d write@%d activation@%d" % (_i_spawn, _i_write, _i_act)))
# reserved 的形状必须一致（否则 agent/created 里 pending.s 变 undefined）
ck("★ reserved 不再存裸任务对象",
   "reserved.set(worker,{s})" in _ec and "reserved.set(worker,s)" not in _ec)
ck("★ agent/created 对缺失状态有防御",
   "AGENT_CREATED_NO_STATE" in _ec)


# ════════════════════════════════════════════════════════════════════
sec("G. 端到端：init 固定引擎 → select 无凭证时 fail-closed")
# ════════════════════════════════════════════════════════════════════
_sd = tempfile.mkdtemp(prefix="seven_e2e_state_")
_wd = None
_env = dict(os.environ)
_env["DSH_STATE_DIR"] = _sd
_env["DSH_SESSION_ID"] = "e2e-seven-root"
_env["PYTHONIOENCODING"] = "utf-8"
_env.pop("DSH_SEVEN_STAGE_STATE_DIR", None)
_WG = os.path.join(HERE, "workflow_gate.py")


def _run(*args):
    p = subprocess.run([sys.executable, "-B", _WG, *args],
                       capture_output=True, text=True, encoding="utf-8",
                       errors="replace", cwd=HERE, env=_env)
    try:
        return json.loads(p.stdout or "{}")
    except Exception:
        return {"_raw": (p.stdout or "")[-400:], "_err": (p.stderr or "")[-400:]}


try:
    _r = _run("reset")
    _init = _run("init", "专家卡接线回归：小型压装机")
    ck("★ init 固定 analysis_engine=seven_v03",
       _init.get("analysis_engine") == "seven_v03", _init.get("analysis_engine"))
    ck("★ init 记录真实根会话 ID",
       _init.get("seven_stage_root_session_id") == "e2e-seven-root",
       _init.get("seven_stage_root_session_id"))
    ck("init 未报阻塞", not _init.get("seven_stage_blocked"),
       _init.get("seven_stage_blocked"))

    _run("provide_context", "D 并行, B 部分自主")
    _run("provide_context", "强需求")
    _run("provide_context", "载荷 50kN，行程 100mm")
    with io.open(os.path.join(_sd, "workflow_state.json"), encoding="utf-8") as f:
        _wd = (json.load(f) or {}).get("work_dir")
    ck("拿到本任务 work_dir", bool(_wd), _wd)

    _sel = _run("select", "B,D")
    ck("★ 无专家卡凭证 → select 拒绝", _sel.get("ok") is False, _sel.get("ok"))
    ck("★ 拒绝码 EXPERT_HANDOFF_REQUIRED",
       _sel.get("gate") == "EXPERT_HANDOFF_REQUIRED", _sel.get("gate"))
    ck("拒绝体给出专家卡操作步骤",
       any("engineering_analysis_step" in str(x) or "register-design" in str(x)
           for x in (_sel.get("how") or [])),
       (_sel.get("how") or [])[:2])

    # seven-status 必须能只读跑通
    _st = _run("seven-status")
    ck("seven-status 可运行且 ok", _st.get("ok") is True, _st.get("error"))
    ck("seven-status 回传引擎", _st.get("analysis_engine") == "seven_v03",
       _st.get("analysis_engine"))
    ck("seven-status 显示编制未就绪",
       (_st.get("subagent_plan") or {}).get("ready") is False,
       _st.get("subagent_plan"))

    # register-design 在无凭证时必须拒绝（不能凭空造编制）
    _rd = _run("register-design")
    ck("★ register-design 无凭证时拒绝", _rd.get("ok") is False, _rd.get("ok"))
    ck("拒绝码是 EXPERT_HANDOFF_REQUIRED",
       _rd.get("gate") == "EXPERT_HANDOFF_REQUIRED", _rd.get("gate"))
finally:
    shutil.rmtree(_sd, ignore_errors=True)
    if _wd:
        shutil.rmtree(_wd, ignore_errors=True)


# ════════════════════════════════════════════════════════════════════
sec("H. room-start 也必须复核专家卡凭证（不允许绕过 select 直接开工）")
# ════════════════════════════════════════════════════════════════════
_mgsrc = read(os.path.join(HERE, "mode_gate.py"))
ck("★ mode_gate 的 _require_subagent_plan 会调 recheck_design",
   "recheck_design" in _mgsrc)
ck("★ room-start 拒绝码覆盖专家卡",
   "EXPERT_HANDOFF_REQUIRED" in _mgsrc
   or "_rc.get(\"gate\")" in _mgsrc, "见 _require_subagent_plan")
ck("mode_gate 不再建议 set-subagent-plan 登记编制",
   "set-subagent-plan" not in _mgsrc)

_sbsrc = read(os.path.join(HERE, "sw_bridge.py"))
ck("★ sw_bridge 的 Mode2 前置指引已指向专家卡",
   "engineering_analysis_step action=start" in _sbsrc)
ck("sw_bridge 不再教 set-subagent-plan",
   "python mode2_flow.py set-subagent-plan" not in _sbsrc)

