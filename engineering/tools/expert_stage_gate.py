"""专家卡凭证的只读读闸（DSH 宿主是唯一写入方）。

════════════════════════════════════════════════════════════════════════════
它是什么
════════════════════════════════════════════════════════════════════════════
专家卡插件（宿主进程里的 Cordis 插件 `dsh-engineering-seven-stage`，只注册工具
`engineering_analysis_step`）把每个任务的分析状态写进
`<stateDir>/<task_id>.expert.json`，逐卡的结果与计算记录另存进
`<stateDir>/<task_id>.expert-records/`。这些文件由宿主写、由 ACL 保护，
模型工具碰不到 —— 这就是凭证的信任根。

Python 侧（门禁 / 建模 / 交付）要判断「这次设计能不能开工」，只能读这些文件，
**不能**采信模型自报的任何字段（ticket / revision / 分析者会话 ID 都一样）。

════════════════════════════════════════════════════════════════════════════
【2026-12-10 · 七阶段下线】
════════════════════════════════════════════════════════════════════════════
现场：门禁第 3 步同时给出两条分析路径（七阶段 63 小步 / 专家卡），模型会两边都试。
用户要求删掉七阶段、只保留专家卡。本文件是原 `seven_stage_gate.py` 的替代：

  · 删掉了 `_STEPS` / `_SPEC_HASH` / `steps.json` 指纹与 63 小步的全部判据；
  · `read_design()` 只剩专家卡一条读法（人工批准 + 存档哈希 + CAD 规格 + 房间覆盖）；
  · `state_dir_for()` 口径【一个字都没改】—— 状态目录仍是
    `<workflow_state 所在目录>/seven_stage`，专家卡侧车就落在那里。

判据一条都不放宽：
  · 必须是本任务、本真实根会话的 `dsh-expert-cards@1` 状态；
  · 必须有真人批准（approval.actor=真实根会话、有 messageId / question / digest）；
  · 批准时的 digest 必须与当前 handoff 一致，baselineVersion 也必须一致；
  · 没有在途步骤（active）、没有待确认关闭（pendingClose）、没有待答问题；
  · 每张卡的 result / calculations 存档必须仍在任务目录内、哈希未变、
    身份与台账一致，且与人工审核时的索引逐项相同；
  · CAD 规格必须通过零件/尺寸/定位校验，且房间零件完整覆盖这些零件。

调用约定（未变）：

    登记编制（真实根会话，只调一次）：

        from expert_stage_gate import read_design
        draft = read_design(current_task_id, trusted_root_session_id)
        draft["ok"] 才允许把 draft["rooms"] 交给编制校验；把 draft["ticket"] 存下来。

    重查（select / 恢复开工 / 建模放权 / 交付前）：

        current = read_design(current_task_id, trusted_root_session_id, saved_ticket)
        # saved_ticket 非空，current["ok"] 才能继续调用原本的下游门禁。
"""
from __future__ import annotations

import hashlib
from datetime import date
import json
import math
import os
from pathlib import Path
import re

#: 专家卡状态文件的 schema（宿主侧 expert-cards.js 的 `schema` 常量）
_SCHEMA = "dsh-expert-cards@1"


def _cad_part_ids(cad):
    parts, placement = cad["parts"], cad["placement"]
    ids = {p["id"] for p in parts}
    if not ids or len(ids) != len(parts) or len(placement) != len(parts):
        return set()
    def number(value):
        return type(value) in (int, float) and math.isfinite(value)
    for part in parts:
        dimensions = part["dimensions"]
        if (not part["geometry"].strip() or not part["materialOrModel"].strip()
                or not any(d["unit"] == "mm" for d in dimensions)
                or not all(d["name"].strip() and d["basis"].strip()
                           and number(d["value"]) and d["value"] > 0
                           and d["unit"] in ("mm", "deg") for d in dimensions)):
            return set()
    if {p["part"] for p in placement} != ids:
        return set()
    for pos in placement:
        if (pos["to"] not in ids | {"ground"} or not pos["datum"].strip()
                or not all(len(pos[key]) == 3 and all(number(v) for v in pos[key])
                           for key in ("position_mm", "rotation_deg"))):
            return set()
    links = {p["part"]: p["to"] for p in placement}
    for part in ids:
        for _ in ids:
            part = links.get(part, part)
        if part != "ground":
            return set()
    return ids


def _binding_part_ids(part, ids):
    """【2026-12-28 · 机械臂任务 20261228_171302_DF3A139E · BUG-019 修复】
    绑定 part 允许：'assembly'（装配级通配），单一真实零件 id，或装配级复合标签
    （如 basePedestal/waistBearing(J1)、link1Arm,link2Arm——由已声明零件 id 以 / , ， 、 + & 及
    连接词 and/和/及/与 连接，可带括注）。返回 None 表示 assembly 通配；返回命中的零件 id 集合；
    返回空集合表示非法标签（含未知零件或单段未知）。与 lib/cad-contract.js 的 bindingPartIds 同口径。
    """
    raw = part.strip() if isinstance(part, str) else ""
    if not raw:
        return set()
    if raw == "assembly":
        return None
    known = {x for x in (ids or ()) if isinstance(x, str) and x}
    if raw in known:
        return {raw}
    segments = [s.strip() for s in re.split(r"[/,，、+&]|\s+(?:and|和|及|与)\s+", raw, flags=re.I) if s.strip()]
    if len(segments) < 2:
        return set()
    matched = set()
    for seg in segments:
        bare = re.sub(r"\s*[（(][^（）()]*[）)]\s*$", "", seg).strip()
        hit = seg if seg in known else (bare if bare in known else None)
        if hit is None:
            return set()
        matched.add(hit)
    return matched


def _binding_part_allowed(part, ids):
    """与 lib/cad-contract.js 的 bindingPartAllowed 同口径：assembly、单一真实 id、或至少含一个真实 id 的
    复合标签（由 / , ， 、 + & 或连接词分隔，至少两段）放行；单一未知 id、空标签、仅括注的标签拒绝。"""
    matched = _binding_part_ids(part, ids)
    if matched is None or matched:
        return True
    raw = part.strip() if isinstance(part, str) else ""
    if not raw:
        return False
    segments = [s.strip() for s in re.split(r"[/,，、+&]|\s+(?:and|和|及|与)\s+", raw, flags=re.I) if s.strip()]
    if len(segments) < 2:
        return False
    known = {x for x in (ids or ()) if isinstance(x, str) and x}
    for seg in segments:
        bare = re.sub(r"\s*[（(][^（）()]*[）)]\s*$", "", seg).strip()
        if seg in known or bare in known:
            return True
    return False


def _workflow_state_path():
    """权威 workflow_state.json 的绝对路径（读不到返回 None）。

    只读、失败即 None —— 绝不猜路径。与 mode2_flow / workflow_gate 同源，
    都走 _store.state_dir()。
    """
    try:
        import _store as _st
        _sd = _st.state_dir()
    except Exception:
        return None
    if not _sd:
        return None
    return os.path.join(_sd, "workflow_state.json")


def state_dir_for(task_id=None):
    """解析分析状态目录。**必须与 Node 侧逐字一致**。

    优先级：
      ① DSH_SEVEN_STAGE_STATE_DIR（部署方显式配置，必须是绝对路径）
      ② <workflow_state.json 所在目录>/seven_stage
      ③ None（调用方 fail-closed）

    ⚠️ 环境变量名保留 `DSH_SEVEN_STAGE_STATE_DIR`：它是【部署契约】的一部分
       （preset / sync 脚本 / 已装机器都用这个名字），改名会让现有部署读不到
       自己的状态目录。目录里的内容早已只有专家卡侧车，与七阶段无关。

    Returns: (path_or_None, source)
    """
    raw = os.environ.get("DSH_SEVEN_STAGE_STATE_DIR", "")
    if raw and Path(raw).is_absolute():
        return raw, "env:DSH_SEVEN_STAGE_STATE_DIR"
    wf = _workflow_state_path()
    if wf:
        _d = os.path.join(os.path.dirname(wf), "seven_stage")
        if Path(_d).is_absolute():
            return _d, "sibling-of-workflow_state/seven_stage"
    return None, "unconfigured"


def expert_state_path(task_id, state_dir=None):
    """该任务的专家卡状态文件绝对路径（不保证存在）。"""
    base = state_dir or state_dir_for(task_id)[0]
    if not base:
        return None
    return os.path.join(base, "%s.expert.json" % task_id)


def _handoff_mismatch(state, handoff):
    """签核 handoff 与实际求解记录是否不一致。

    常规路径：dsh-cad-handoff 必须已完成，且 results 里的 rooms 与 handoff.rooms 逐项一致。
    纯仿真路径（【2026-12-20 · BUG-003】总控整卡排除 dsh-cad-handoff）：该卡不得出现在
    results 中，handoff.rooms 必须为空；由 read_design 的纯仿真分支继续核对排除记录。
    """
    if handoff.get("delivery") in ("simulation-only", "analysis-only"):
        return "dsh-cad-handoff" in state.get("results", {}) or handoff.get("rooms") != []
    return state["results"]["dsh-cad-handoff"]["parameters"]["rooms"]["value"] != handoff["rooms"]


def progress_snapshot(state):
    """磁盘快照只报告已结算的结果，在线状态由宿主 status 核实。"""
    phase = state["phase"]
    coding = state.get("codingJob") or {}
    items = (state.get("question") or {}).get("items") or []
    closing = set((state.get("parallel") or {}).get("closing") or {})
    pending = state.get("pendingClose") or {}
    if pending:
        closing.add(pending["identity"]["cardId"])
    action = "status"
    if phase == "approved" and coding:
        if coding.get("stepLimit"):
            action = "replan"
        elif coding.get("phase") == "dispatch_failed" or (coding.get("active") or {}).get("userStopped"):
            action = "dispatch"
    elif phase == "approved":
        action = "none"
    elif state.get("stepLimit"):
        action = "replan"
    elif items:
        action = "capture"
    elif phase == "returned":
        action = "replan"
        if state.get("evidenceUnavailable"):
            action = "reaudit" if (state.get("evidencePolicy") or {}).get("pending") else "decide_evidence"
    elif phase == "dispatch_failed":
        action = "dispatch"
    return {"phaseLabel": "awaiting_user_input" if items and phase == "blocked" else phase,
            "pendingQuestions": len(items), "open_question": items[0]["id"] if items else None,
            "steps_done": sum(c["id"] in state["results"] and c["id"] not in closing for c in state["cards"]),
            "steps_total": len(state["cards"]), "nextAction": action,
            "current": (state.get("active") or pending).get("identity"),
            **({"codingProgress": {"phase": coding.get("phase"), "independent": True,
                                   "worker": (coding.get("active") or coding.get("pendingClose") or {}).get("worker")}}
               if coding else {}),
            "pendingFixes": (state.get("stepLimit") or {}).get("pendingFixes", [])}


def _valid_schedule(schedule, cards):
    """2.5 波次只能改变独立题的先后，不能漏题、重题或跨过前置。"""
    if not isinstance(schedule, dict) or schedule.get("errors") != [] or schedule.get("unscheduled") != []:
        return False
    by_id = {c["id"]: c for c in cards}
    order, done = [], set()
    waves = schedule.get("waves")
    if not isinstance(waves, list) or not waves:
        return False
    for i, wave in enumerate(waves):
        if not isinstance(wave, list) or not wave:
            return False
        for row in wave:
            card = by_id.get(row.get("id")) if isinstance(row, dict) else None
            if not card or row.get("role") != card["role"] or row.get("wave") != i:
                return False
            deps = list(dict.fromkeys(d["cardId"] for d in card["dependencies"]))
            if row.get("dependencies") != deps or not done.issuperset(deps):
                return False
            order.append(card["id"])
        done.update(row["id"] for row in wave)
    return (len(order) == len(cards) == len(done) and order == schedule.get("order")
            and schedule.get("width") == max(map(len, waves)))


def _controller_signer(state, row, field):
    """只沿本任务的接替链追溯原件签发人，仍逐份校验归档中的 worker 和摘要。"""
    current = state["workers"]["planner"]
    signer = current
    seen = {state["root"], *state["workers"].values()}
    for t in reversed(state.get("controllerTransfers", [])):
        if (not state.get("nestedWorkers") or t["to"] != current or t["from"] in seen
                or t["root"] != state["root"] or t["taskId"] != state["taskId"]
                or state["workerProviders"][current] != "spawn"
                or state["workerSessions"][current]["parentSession"] != state["root"]):
            return None
        current = t["from"]
        seen.add(current)
        if row["worker"] == current and t.get(field) == row["receipt"]["result"]["sha256"]:
            signer = current
    return signer if signer == row["worker"] else None


def _registered_worker(state, role, worker):
    """核对同一总控下的真实岗位，跨总控时还必须有该岗位的移交记录。"""
    meta = state.get("workerSessions", {}).get(worker, {})
    if (not worker or not state.get("nestedWorkers") or meta.get("id") != worker
            or meta.get("role") != role or state.get("workerProviders", {}).get(worker) != "spawn"
            or worker in (state["root"], state["workers"]["planner"], state["workers"]["review"])):
        return False
    parent = meta.get("parentSession")
    # _controller_signer 在读取各岗位之前已逐任核对接替链、任务、根会话和路线签发记录。
    return parent == state["workers"]["planner"] or any(
        t["from"] == parent and t["root"] == state["root"] and t["taskId"] == state["taskId"]
        and (t["kept"].get(worker) == role or t.get("archived", {}).get(worker) == role)
        for t in state.get("controllerTransfers", []))


def _assigned_worker(state, role, row, target=None):
    """按本步派工及双份回执核对签发人，换岗后不拿最新会话代替历史签发人。"""
    parallel = state.get("parallel") or {}
    slot = parallel.get("tasks", {}).get(target)
    if not slot:
        current = state["workers"].get(role)
        worker = row.get("worker")
        if current == worker:
            return current
        if (not current or not worker or worker in state["workers"].values()
                or row.get("role") != role or row["identity"]["taskId"] != state["taskId"]):
            return None
        sessions = state.get("workerSessions", {})
        if "role" in sessions.get(worker, {}):
            if not all(_registered_worker(state, role, w) for w in (current, worker)):
                return None
        else:
            # 老任务未登记岗位，仅沿用原有的总控移交规则，不能据此放宽同父换岗。
            transfers = state.get("controllerTransfers", [])
            if (not transfers or state["workerProviders"].get(current) != "spawn"
                    or sessions[current]["parentSession"] not in {t["to"] for t in transfers}
                    or not any(t["from"] == sessions[worker]["parentSession"]
                               and t["kept"].get(worker) == role for t in transfers)):
                return None
        # 此处只匹配回执，随后由 _read_expert_design 核验两份文件的路径、摘要、身份和签发人。
        return worker if any(not h.get("parallelTaskId") and h["worker"] == worker and h.get("role") == role
                             and h["identity"] == row["identity"] and h["receipt"] == row["receipt"]
                             for h in state.get("history", [])) else None
    if slot.get("status") != "committed" or parallel.get("closing") or row["role"] != role:
        return None
    if row["identity"]["cardId"] == target and (slot["identity"] != row["identity"]
            or slot["worker"] != row["worker"] or slot["role"] != role):
        return None
    for entry in state.get("history", []):
        if (entry.get("parallelTaskId") == target and entry.get("role") == role
                and entry["identity"] == row["identity"] and entry["receipt"] == row["receipt"]
                and entry["worker"] not in (state["root"], state["workers"]["planner"], state["workers"]["review"])):
            return entry["worker"]
    return None


def _delivery_scripts(state, handoff, pending):
    """只提取本版使用的脚本。调用方仍须验证所有批次的原始双档、身份及最终审核。"""
    cad = {p["id"]: p for p in handoff["cadSpec"]["parts"]}
    model = state["route"]["parameters"].get("model") or {}
    planned = {p["id"]: p for p in model.get("parts", [])}
    if not pending.issubset(cad):
        return None
    scripts = []
    for batch in state.get("coding", []):
        data = batch["parameters"]
        selected = data["scripts"]
        reused = "retainedParts" in batch
        if reused:
            keep = batch["retainedParts"]
            if not isinstance(keep, list) or not keep or len(set(keep)) != len(keep):
                return None
            selected = [d for d in selected if d["part"] in keep]
            if [d["part"] for d in selected] != keep or pending.intersection(keep):
                return None
        inputs = {p["id"]: p for p in data.get("partInputs", [])}
        for script in selected:
            part = script["part"]
            if part in pending and batch["identity"]["baselineVersion"] != state["baselineVersion"]:
                return None
            if reused or part in pending or "partInputs" in data or "sourceResults" in data:
                item = inputs.get(part)
                if not item or not item.get("dimensions") or part not in cad:
                    return None
                actual = {d["name"]: (d["basis"], d["value"]) for d in cad[part]["dimensions"] if d["unit"] == "mm"}
                refs = {d["name"]: d["basis"] for d in item["dimensions"]}
                if (len(refs) != len(item["dimensions"]) or planned.get(part) != {**item, "dimensions": refs}):
                    return None
                for d in item["dimensions"]:
                    origin, key = d["basis"].split(".", 1)
                    source = state["results"][origin]
                    value = source["parameters"][key]
                    if (origin not in data["sources"] or actual.get(d["name"]) != (d["basis"], d["mm"])
                            or int(source["identity"]["baselineVersion"]) > int(batch["identity"]["baselineVersion"])
                            or value["value"] != d["mm"] or value["unit"] != "mm"
                            or ("sourceResults" in data and data["sourceResults"].get(origin) != source["receipt"]["result"]["sha256"])):
                        return None
            scripts.append(script)
    return scripts


def _legacy_pending_checks(cards, scope):
    """旧基线只存缺证原文。只恢复明确题号的检查，不从数值或裸字段反推验收范围。"""
    checks = {c["id"] + "." + k["id"] for c in cards for k in c.get("checks", [])}
    outputs = {c["id"] + "." + k["key"] for c in cards for k in c.get("outputs", [])}
    pending = {}
    token = re.compile(r"(?<![\w.-])(?:([a-zA-Z][\w-]*)\.(?:(outputs|checks)\.)?)?([a-zA-Z][\w-]*)(?![\w.-])", re.ASCII)
    for gap in scope:
        listed = re.match(r"^【验收缺证】([^：:\n]+)", gap.strip())
        if not listed:
            continue
        text, owner, end = listed[1], None, 0
        for ref in token.finditer(text):
            explicit, kind, key = ref.groups()
            if explicit or not re.fullmatch(r"\s*[/／、,，]\s*", text[end:ref.start()]):
                owner = explicit
            end = ref.end()
            if not owner or kind == "outputs":
                continue
            name = owner + "." + key
            if name in checks and (name not in outputs or kind == "checks"):
                pending[name] = None
    return list(pending)


def _signed_field_matches(source, current, key):
    # Python 比较时 True == 1。检查状态与批准标记还必须保留原来的 JSON 类型。
    return json.dumps(source.get(key), sort_keys=True) == json.dumps(current.get(key), sort_keys=True)


def _depth_metadata(state, handoff):
    """只读投影。初审和终审的原档与哈希仍由 _read_expert_design 分别核实。"""
    baseline = state["baseline"]
    frozen = baseline["frozen"]
    initial = state["baselineAssessment"]["parameters"]
    decision = initial.get("depthDecision")
    if not all(_signed_field_matches(initial, copy, "depthDecision") for copy in (frozen, baseline)):
        return None
    if decision is None:
        return {} if not handoff.get("pendingAcceptance") else None
    if (not isinstance(decision, dict) or decision.get("humanConfirmed") is not True
            or decision.get("verified") is not False or not decision.get("messageId")
            or not decision.get("depth") or decision["depth"] != frozen.get("depth")
            or decision["depth"] != baseline.get("depth") or not isinstance(decision.get("scope"), list)
            or not decision["scope"] or not all(isinstance(g, str) and g.strip() for g in decision["scope"])):
        return None
    pending = (decision["excludedChecks"] if "excludedChecks" in decision
               else _legacy_pending_checks(state["cards"], decision["scope"]))
    if (not isinstance(pending, list) or not all(isinstance(k, str) and k for k in pending)
            or handoff.get("pendingAcceptance", pending) != pending):
        return None
    return {"depth_decision": decision, "pending_acceptance": pending}


def _read_expert_design(path, task_id, root_session_id, sealed_ticket, include_records, denied):
    state = json.loads(path.read_text(encoding="utf-8"))
    verified_drafts = {}
    handoff = state.get("handoff") or {}
    approval = state.get("approval") or {}
    if (state.get("schema") != _SCHEMA or state.get("taskId") != task_id
            or state.get("root") != root_session_id or approval.get("actor") != root_session_id
            or state.get("phase") != "approved" or not approval.get("messageId") or not approval.get("question")
            or not approval.get("digest") or approval["digest"] != handoff.get("digest")
            or state.get("baselineVersion") != handoff.get("baselineVersion")
            or state.get("active") or state.get("pendingClose") or state.get("question")
            or (state.get("parallel") or {}).get("closing")
            or any(t.get("status") in ("running", "closing", "staged")
                   for t in (state.get("parallel") or {}).get("tasks", {}).values())):
        return denied("工程分析结果须由真人批准对应版本后才能登记。", code="EXPERT_HUMAN_APPROVAL_REQUIRED")
    archive = path.parent / f"{task_id}.expert-records"
    project = state.get("analysisKind") == "project"
    depth_metadata = {}
    if project:
        startup = state["startupApproval"]
        initial, final = state["baselineAssessment"], state["independentReview"]
        reviewer = state["workers"]["review"]
        frozen = state["baseline"]["frozen"]
        depth_metadata = _depth_metadata(state, handoff)
        if depth_metadata is None:
            return denied("交付范围或待核检查与已批准的基线不一致。", code="PROJECT_REVIEW_STALE")
        routed = state.get("routingVersion") == 2
        owner = state["workers"]["planner"] if routed else reviewer
        merged = state.get("flowVersion") == 3
        records = [(initial, "baseline", "2.1" if state.get("scopeFirst") and not merged else "1.1", startup.get("originalPlanner", owner)), (final, "final-review", "4.1" if state.get("scopeFirst") else "3.1", reviewer)]
        if routed:
            route_owner = _controller_signer(state, state["route"], "route")
            if (not route_owner or len(set(state["workers"].values())) != len(state["workers"])
                    or final["parameters"]["approvedVersion"] != handoff
                    or handoff["route"] != state["route"]["receipt"]["result"]["sha256"]
                    or handoff["baseline"] != startup["result"]
                    or startup["planner"] != owner or state.get("pendingRoute") or state.get("pendingSupply")
                    or any(not final["parameters"]["findings"].get(area)
                           for area in ("function", "performance", "risk", "interfaces"))
                    or state["route"]["parameters"]["problems"] != state["cards"]
                    or _handoff_mismatch(state, handoff)):
                return denied("总控路线、岗位身份或独立复核与签核版本不一致。", code="PROJECT_ROUTE_STALE")
            records.append((state["route"], "route", "2.1", route_owner))
            if state.get("fourRoles"):
                audit = state["designAudit"]
                math = state.get("mathResults", {})
                coding = state.get("coding", [])
                if state.get("codingJob"):
                    return denied("工程审核已完成，SW 初版脚本仍在独立编写或归档。", code="EXPERT_CODING_PENDING")
                pending = set(handoff.get("pendingDraftParts", []))
                scripts = _delivery_scripts(state, handoff, pending)
                if scripts is None:
                    return denied("复用或后交脚本与审核版本的零件、尺寸或来源不一致。", code="PROJECT_REVIEW_STALE")
                verified_drafts = {d["part"]: d for d in scripts}
                reviewed = {k: v for k, v in verified_drafts.items() if k not in pending}
                numeric = {c["id"]: {f["key"] for f in c["outputs"] if f["unit"] not in ("text", "yes-no")}
                           for c in state["cards"] if c["role"] == "design" and c["id"] != "dsh-cad-handoff"}
                reused = merged and state["route"]["parameters"].get("reusedAudit") == audit["receipt"]["result"]["sha256"]
                if merged:
                    order = [c["id"] for c in state["cards"]]
                    plan = {"stepId": "2.5", "baselineVersion": state["baselineVersion"], "planner": route_owner,
                            "route": handoff["route"], "audit": audit["receipt"]["result"]["sha256"], "order": order}
                    if "parallelPlan" in (state.get("executionPlan") or {}):
                        schedule = state["executionPlan"]["parallelPlan"]
                        if not _valid_schedule(schedule, state["cards"]):
                            return denied("2.5 并行波次与题目或依赖不一致。", code="PROJECT_ROUTE_STALE")
                        plan["parallelPlan"] = schedule
                    if (state.get("executionPlan") != plan or handoff.get("executionPlan") != plan
                            or state.get("stepLimit") or state.get("resumeLimited")
                            or audit["parameters"]["selected"] != [c["id"] for c in state["chosenCards"]]
                            or any(d["cardId"] not in order[:i] for i, c in enumerate(state["cards"]) for d in c["dependencies"])):
                        return denied("2.5 执行计划、选卡或依赖与签核版本不一致。", code="PROJECT_ROUTE_STALE")
                if (handoff.get("designAudit") != audit["parameters"] or audit["parameters"]["verdict"] != "pass"
                        or (not reused and audit["parameters"]["route"] != handoff["route"])
                        or handoff.get("mathResults") != [r["parameters"] for r in math.values()]
                        or {k for k, fields in numeric.items() if fields} != set(math)
                        or len(scripts) != len(handoff["cadSpec"]["parts"])
                        or {d["part"] for d in scripts} != {p["id"] for p in handoff["cadSpec"]["parts"]}
                        or handoff.get("drafts") != reviewed):
                    return denied("岗位记录与复核版本不一致。", code="PROJECT_REVIEW_STALE")
                records.append((audit, "dsh-design-audit", "2.4" if merged else "2.1", _assigned_worker(state, "design", audit)))
                for target, calc in math.items():
                    values = calc["parameters"]["values"]
                    if (calc["parameters"]["target"] != target or set(values) != numeric[target]
                            or any(v != state["results"][target]["parameters"][k] for k, v in values.items())):
                        return denied("Math 数值无法追溯到交付参数。", code="PROJECT_REVIEW_STALE")
                    records.append((calc, "dsh-math", calc["identity"]["stepId"], _assigned_worker(state, "math", calc, target)))
                for batch in coding:
                    records.append((batch, "dsh-coding", batch["identity"]["stepId"], _assigned_worker(state, "coding", batch)))
            if state.get("libraryVersion"):
                selection = state["route"]["parameters"]
                store = Path(os.environ.get("DSH_CARD_STORE_DIR") or Path.home() / ".dsh" / "engineering-ui" / "expert-cards")
                for task in state["cards"]:
                    if not task.get("expertCard"):
                        continue
                    card_id = task["id"]
                    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", card_id):
                        return denied("企业卡号不合法。", code="ENTERPRISE_CARD_INVALID")
                    file = store / "enterprise" / (card_id + ".json")
                    raw = file.read_bytes() if file.is_file() else None
                    current = hashlib.sha256(raw).hexdigest() if raw is not None else None
                    if task["expertCard"].get("enterpriseRevision") != current:
                        return denied(card_id + " 企业版已变更，需重新核对受影响步骤。", code="ENTERPRISE_REVISION_STALE")
                    if raw is None:
                        continue
                    card = json.loads(raw)["card"]
                    if card is None:
                        continue
                    proof = handoff.get("enterpriseChecks", {}).get(card_id, {})
                    if (proof.get("revision") != current or proof.get("actor") != root_session_id
                            or not proof.get("messageId") or not proof.get("question") or proof.get("card") != card
                            or proof.get("choice") not in ("采用企业卡", "沿用原卡")
                            or date.fromisoformat(card["until"]) < date.today()):
                        return denied(card_id + " 缺有效的项目适用性回执。", code="ENTERPRISE_RECEIPT_REQUIRED")
                if (state.get("waitingForBranch") or selection["pending"]
                        or selection["selected"] != state["chosenCards"]
                        or frozen.get("profile") != initial["parameters"].get("profile")
                        or not frozen.get("profile")):
                    return denied("专家卡分支仍待确认或基线已变动。", code="CARD_BRANCH_UNRESOLVED")
                if selection.get("screen"):
                    screen = state["routeScreen"]
                    if (screen["receipt"]["result"]["sha256"] != selection["screen"]
                            or not any(row["id"] == selection["choice"]["id"] and row["verdict"] == "可行"
                                       for row in screen["parameters"]["assessments"])):
                        return denied("多路线设计审查与定案不一致。", code="CARD_SCREEN_STALE")
                    records.extend([(screen, "route-screen", "2.1.screen", _assigned_worker(state, "design", screen)),
                                    (state["routeOptions"], "route-options", "2.1.options",
                                     _controller_signer(state, state["routeOptions"], "options"))])
        if (startup["actor"] != root_session_id or not startup["question"]
                or (not routed and startup["reviewer"] != reviewer) or reviewer == state["workers"]["design"]
                or startup["result"] != initial["receipt"]["result"]["sha256"]
                or frozen["requirement"] != state["baseline"]["requirement"]
                or any(initial["parameters"][key] != frozen[key] for key in
                       ("functions", "boundaries", "operatingConditions", "acceptance", "depth", "inputs"))
                or final["parameters"]["verdict"] != "pass" or final["parameters"]["issues"]
                or final["parameters"]["digest"] != handoff["digest"]):
            return denied("开工基线或独立复核与当前交付版本不一致。", code="PROJECT_REVIEW_STALE")
        for row, card_id, step_id, expected_worker in records:
            identity = row["identity"]
            if (not expected_worker or row["worker"] != expected_worker or identity["taskId"] != task_id
                    or identity["cardId"] != card_id or identity["stepId"] != step_id
                    or (card_id == "final-review" and identity["baselineVersion"] != state["baselineVersion"])):
                return denied("独立复核的会话或步骤不符。", code="PROJECT_REVIEW_STALE")
            for name in ("result", "calculations"):
                proof = row["receipt"][name]
                recorded = Path(proof["path"]).resolve()
                if recorded.parent != archive.resolve():
                    return denied("审核存档路径不属于当前任务。", code="PROJECT_REVIEW_STALE")
                raw = recorded.read_bytes()
                body = json.loads(raw)
                if (hashlib.sha256(raw).hexdigest() != proof["sha256"]
                        or body["identity"] != identity or body["worker"] != expected_worker
                        or (name == "result" and (body["parameters"] != row["parameters"]
                                                  or body.get("role") != row.get("role")
                                                  or not _signed_field_matches(body, row, "checks")
                                                  or (card_id == "baseline" and not _signed_field_matches(
                                                      body["parameters"], row["parameters"], "depthDecision"))))):
                    return denied("审核证据缺失或已改动。", code="PROJECT_REVIEW_STALE")
    record_list = []
    reviewed_index = []
    if not state["cards"] or not state["startupApproval"]["messageId"]:
        return denied("缺少开工确认或求解任务。", code="EXPERT_RECORD_INVALID")
    for card in state["cards"]:
        row = state["results"][card["id"]]
        if project and routed and merged and not re.fullmatch(r"3\.[1-9]\d*", row["identity"]["stepId"]):
            return denied("该题不属于第三阶段。", code="PROJECT_ROUTE_STALE")
        if project and routed and (row["role"] != card["role"] or not row["worker"]
                                   or row["worker"] != _assigned_worker(state, card["role"], row, card["id"])
                                   or row["identity"]["cardId"] != card["id"]):
            return denied("求解记录与总控派工不符。", code="PROJECT_ROUTE_STALE")
        for name in ("result", "calculations"):
            proof = row["receipt"][name]
            archived = Path(proof["path"]).resolve()
            if archived.parent != archive.resolve():
                return denied("专家卡记录路径不属于当前任务。", code="EXPERT_RECORD_INVALID")
            raw = archived.read_bytes()
            if hashlib.sha256(raw).hexdigest() != proof["sha256"]:
                return denied("专家卡证据读取失败或已改动。", code="EXPERT_RECORD_INVALID")
            body = json.loads(raw)
            if body["identity"] != row["identity"] or body["identity"]["taskId"] != task_id:
                return denied("专家卡记录身份与任务不符。", code="EXPERT_RECORD_INVALID")
            if project and routed and (body["worker"] != row["worker"] or
                                       (name == "result" and any(body.get(key) != row.get(key)
                                        for key in ("role", "recommendation", "sensitivity", "boundParameters")))):
                return denied("执行岗位或结论与存档不符。", code="PROJECT_ROUTE_STALE")
            if name == "result" and (not _signed_field_matches(body, row, "checks") or any(
                    body.get(k) != row.get(k) for k in ("parameters", "basis", "unresolved"))):
                return denied("专家卡结果和存档不一致。", code="EXPERT_RECORD_INVALID")
        reviewed_index.append({"id": card["id"], "result": row["receipt"]["result"]["sha256"],
                               "calculations": row["receipt"]["calculations"]["sha256"]})
        record_list.append(row)
    if reviewed_index != handoff["index"]:
        return denied("人工审核后专家卡结果发生变更。", code="EXPERT_REVIEW_STALE")
    bindings = []
    if project and state.get("libraryVersion"):
        selected = {row["id"] for row in state["chosenCards"]}
        if selected != {c["id"] for c in state["cards"] if c.get("expertCard")}:
            return denied("选卡与归档任务不一致。", code="CARD_SELECTION_STALE")
        for selected_card in state["chosenCards"]:
            row = state["results"][selected_card["id"]]
            if not row.get("boundParameters") or set(row["boundParameters"]) != set(row["parameters"]):
                return denied("缺少零件参数回填。", code="CARD_BINDING_REQUIRED")
            for key, binding in row["boundParameters"].items():
                evidence = binding["receipt"]
                if evidence.get("kind") == "calculation":
                    valid = (evidence["sha256"] == row["receipt"]["calculations"]["sha256"]
                             and binding["sourceVersion"] == selected_card["sha256"] and bool(binding["source"]))
                else:
                    valid = evidence.get("messageId") and any(
                        source.get("source") == evidence and source["value"] == binding["source"]
                        for source in state["baseline"]["inputs"].values())
                if (binding["identity"] != row["identity"] or not valid
                        or binding["value"] != row["parameters"][key]["value"]
                        or binding["unit"] != row["parameters"][key]["unit"]):
                    return denied("参数与已审输入版本不符。", code="CARD_BINDING_STALE")
                bindings.append(binding)
        if bindings != handoff.get("parameterBindings", []):
            return denied("参数与签核版本不符。", code="CARD_BINDING_STALE")
    # ══ 【2026-12-20 · BUG-003】纯仿真交付（总控整卡排除 dsh-cad-handoff）═══════════
    # 现场：真人确认「仅交付归一化运动学仿真程序，排除制造级 CAD 交接」。插件按总控在
    #   route 中的结构化排除决定进入纯仿真复核/批准，handoff 没有制造级 cadSpec / rooms，
    #   而是 delivery="simulation-only"、excludedCards=[dsh-cad-handoff]、rooms=[]。
    # 处理：这类凭证不走制造 CAD 规格校验（没有零件、没有房间是它的正确形态），但以下
    #   门槛一项不放宽：批准真实且 digest 一致、已排出的卡确实不在 cards/results 中、
    #   所有保留题的存档哈希与复核索引逐项一致、独立复核通过。
    #   ★ 纯仿真凭证不得被当作可建模凭证：返回 simulation_only=True 且 rooms=[]，
    #     register-design 只登记为「无建模房间」；
    delivery = handoff.get("delivery")
    analysis = delivery == "analysis-only"
    if analysis:
        waived = depth_metadata.get("depth_decision", {}).get("excludedOutputs")
        if (not project or not routed or state.get("analysisOnly") is not True
                or not isinstance(waived, list) or "dsh-cad-handoff.cadSpec" not in waived):
            return denied("方案报告须由真人确认排除制造级 CAD 交接。", code="PROJECT_REVIEW_STALE")
    if analysis or delivery == "simulation-only":
        excluded = handoff.get("excludedCards") or []
        expected_spec = {"delivery": delivery,
                         "excludedCards": [row.get("cardId") for row in excluded],
                         "parts": [], "placement": []}
        if (not any(row.get("cardId") == "dsh-cad-handoff" for row in excluded)
                or any(card.get("id") == "dsh-cad-handoff" for card in state["cards"])
                or "dsh-cad-handoff" in state["results"]
                or handoff.get("rooms") != []
                or any(row["parameters"].get("cadSpec") is not None for row in record_list)
                or {k: handoff["cadSpec"].get(k) for k in ("delivery", "excludedCards", "parts", "placement")}
                   != expected_spec):
            return denied("免建模交付的排除决定或签核规格不一致。", code="EXPERT_CAD_SPEC_INVALID")
        if any(b["part"] != "assembly" for b in bindings):
            return denied("免建模交付没有制造零件，参数不得绑定到实体零件。", code="CARD_BINDING_PART_UNKNOWN")
        result = {"ok": True, "task_id": task_id, "delivery": delivery,
                  delivery.replace("-", "_"): True, "skip_modeling": True, "rooms": [],
                  "excluded_cards": [{"cardId": row.get("cardId"), "decision": row.get("decision")}
                                     for row in excluded],
                  "ticket": hashlib.sha256(json.dumps(state, sort_keys=True, ensure_ascii=False,
                                      separators=(",", ":")).encode("utf-8")).hexdigest(),
                  "revision": int(state["baselineVersion"]),
                  "analyst_session_id": state["workers"]["design"],
                  "rationale": ("按已批准范围交付方案分析报告，列明待核项目，不进行制造级 CAD 交接。" if analysis else
                                "纯仿真交付：总控已整卡排除制造级 CAD 交接，不建建模房间；按已批准的仿真规格直接生成可运行仿真程序"),
                  "scope": state["baseline"]["depth"], "cad_spec": handoff["cadSpec"],
                  "design_inputs": state["baseline"]["inputs"], **depth_metadata}
        if sealed_ticket is not None and result["ticket"] != sealed_ticket:
            return denied("专家卡已审版本变更，必须重新登记。", code="EXPERT_REVIEW_STALE")
        if include_records:
            result["design_record"] = state
            result["end_reasons"] = {"human": approval}
        return result
    specs = [row["parameters"]["cadSpec"]["value"] for row in record_list if "cadSpec" in row["parameters"]]
    cad = handoff["cadSpec"]
    ids = _cad_part_ids(cad)
    # 【BUG-019】装配级复合标签（如 basePedestal/waistBearing(J1)）只要每段都落到真实零件 id 即放行；
    # 单一未知零件、含未知零件的标签或空标签仍拒绝。
    for b in bindings:
        if not _binding_part_allowed(b.get("part"), ids):
            return denied("参数绑定的零件不在本版规格中。", code="CARD_BINDING_PART_UNKNOWN")
    parts = [p for room in handoff["rooms"] for p in room["parts"]]
    if specs != [cad] or not ids or len(parts) != len(ids) or set(parts) != ids:
        return denied("专家卡 CAD 规格或房间零件与已审结果不一致。", code="EXPERT_CAD_SPEC_INVALID")
    ticket = hashlib.sha256(json.dumps(state, sort_keys=True, ensure_ascii=False,
                                      separators=(",", ":")).encode("utf-8")).hexdigest()
    if sealed_ticket is not None and ticket != sealed_ticket:
        return denied("专家卡已审版本变更，必须重新登记。", code="EXPERT_REVIEW_STALE")
    result = {"ok": True, "task_id": task_id, "ticket": ticket, "revision": int(state["baselineVersion"]),
              "analyst_session_id": state["workers"]["design"], "rooms": handoff["rooms"],
              "rationale": "按人工批准的工程分析结果分配建模零件", "scope": state["baseline"]["depth"],
              "design_inputs": state["baseline"]["inputs"], "cad_spec": cad, **depth_metadata}
    if verified_drafts:
        result["drafts"] = verified_drafts
    if bindings:
        result["parameter_bindings"] = [dict(b, status="当前版本已签核") for b in bindings]
    if include_records:
        result["design_record"] = state
        result["end_reasons"] = {"human": approval}
    return result


def read_design(task_id, root_session_id, sealed_ticket=None, *, include_records=False):
    """重查专家卡凭证。任何一项不满足都返回 ok=False（fail-closed）。

    没有专家卡状态文件时不再回退任何其它引擎 —— 七阶段读闸已随引擎一起删除，
    这里必须报"尚未开始"，而不是让调用方以为"还能走另一条路"。
    """
    def denied(reason, **extra):
        out = {"ok": False, "gate": "EXPERT_HANDOFF_REQUIRED", "error": reason}
        out.update(extra)
        return out

    if not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}", task_id):
        return denied("任务 ID 不合法。")
    if not root_session_id:
        return denied("缺少由 DSH 宿主取得的真实根会话 ID。")
    state_dir, source = state_dir_for(task_id)
    if not state_dir:
        return denied("专家卡状态目录未配置：请设置绝对路径 DSH_SEVEN_STAGE_STATE_DIR，"
                      "或确保本任务交付目录可用（会回落到 <交付目录>/seven_stage）。",
                      state_dir_source=source)
    _dir = Path(state_dir)
    if not _dir.is_absolute():
        return denied("必须配置绝对路径 DSH_SEVEN_STAGE_STATE_DIR 并与 DSH 宿主一致。")
    try:
        expert_path = _dir / f"{task_id}.expert.json"
        if not expert_path.is_file():
            return denied("本任务还没有工程分析记录。请让主对话调用 "
                          "engineering_analysis_step action=start 开工，"
                          "完成参数求解、独立复核和人工批准后再登记建模编制。",
                          code="EXPERT_ANALYSIS_NOT_STARTED", state_dir_source=source)
        return _read_expert_design(expert_path, task_id, root_session_id,
                                   sealed_ticket, include_records, denied)
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as err:
        return denied(f"当前专家卡凭证不可读取或不完整（{type(err).__name__}）。",
                      state_dir=state_dir, state_dir_source=source, detail=str(err)[:200])
