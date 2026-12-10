"""七阶段凭证的只读读闸（DSH 宿主是唯一写入方）。

════════════════════════════════════════════════════════════════════════════
它是什么
════════════════════════════════════════════════════════════════════════════
七阶段插件 `dsh-engineering-seven-stage`（宿主进程里的 Cordis 插件）把每个任务的
分析状态写进 `DSH_SEVEN_STAGE_STATE_DIR/<task_id>.json`。那份文件由宿主写、由
ACL 保护，模型工具碰不到 —— 这就是凭证的信任根。

Python 侧（门禁 / 建模 / 交付）要判断「这次设计能不能开工」，只能读这份文件，
**不能**采信模型自报的任何字段（ticket / revision / 分析者会话 ID 都一样）。

════════════════════════════════════════════════════════════════════════════
调用约定（合并交接文档「关键读闸调用」）
════════════════════════════════════════════════════════════════════════════
登记编制（真实根会话，只调一次）：

    from seven_stage_gate import read_design
    draft = read_design(current_task_id, trusted_root_session_id)
    draft["ok"] 才允许把 draft["rooms"] 交给编制校验；把 draft["ticket"] 存下来。

重查（select / 恢复开工 / 建模放权 / 交付前）：

    current = read_design(current_task_id, trusted_root_session_id, saved_ticket)
    # saved_ticket 非空，current["ok"] 才能继续调用原本的下游门禁。
    # 需要完整设计记录时传 include_records=True，写进受控交付目录。

════════════════════════════════════════════════════════════════════════════
【2026-11-18 本仓库改动】
════════════════════════════════════════════════════════════════════════════
① 状态目录默认值必须与 Node 侧【逐字一致】，否则会出现"插件写了、门禁读不到"
   的错配（这是本仓库踩过多次的坑：同一份状态被两套路径劈成两半）。
   两边同一条规则：
       ① DSH_SEVEN_STAGE_STATE_DIR（绝对路径，显式配置时优先）
       ② <workflow_state.json 所在目录>/seven_stage
   其中 ② 的 Node 侧由 `dirname(config.workflowFile) + '/seven_stage'` 推出，
   Python 侧由 `dirname(_store.state_path('workflow_state.json'))` 推出 ——
   两者指向同一个目录，无需任何额外配置。
   任务隔离靠文件名 `<task_id>.json`（task_id 全局唯一）。

② 判据严格度不变（这是文档要求的，不许放宽）：
   · phase 必须 ready，且没有待答问题 / 待办 job / 失败角色；
   · 63 个小步必须按序齐全（缺一即拒，乱序即拒）；
   · 每步必须有本版本的知识、设计、复审三件套，且复审 verdict ∈ {pass, conditional}；
   · 末步复审必须 pass（"最终设计规格没有独立审查通过"直接拒）；
   · 四个角色（knowledge/design/review/planner/root）必须是四个不同的真实会话，
     且各自登记了 kind=complete 的结束理由；
   · 房间草案必须属于当前 revision。
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import re

#: steps.json 的版本指纹。改 steps.json 必须同步改这里 ——
#: 否则「设计依据版本不匹配」会让所有存量任务失效（这是有意的硬约束）。
# 【2026-11-19 · BUG-7-B】规范哈希，可复现 —— 不要再手填。
#   算法（与 lib/flow.js 的 specHash 完全一致，两边必须同源）：
#     sha256( json.dumps({opening, crossCutting, version, steps},
#                        ensure_ascii=False, separators=(",", ":")) )
#   为什么改：旧值 65d8374b… 无法用任何可复现公式重算（是手填的），
#   导致"改了 steps.json 就再也对不上"，只能连蒙带猜。现在任何人拿到
#   文件都能三行算出同一个值，改模板时不需要再沟通。
#   校验：python -c "import seven_stage_gate as g; print(g._SPEC_HASH)"
_SPEC_HASH = "9f68011877d0c8f74971de4ad837d227ba71da2e3076b02268712e4e8ebdfdae"
_ROLES = ("knowledge", "design", "review", "planner", "root")
_STEPS = [f"{stage}.{n}" for stage, count in enumerate((6, 6, 8, 10, 9, 12, 12), 1)
          for n in range(1, count + 1)]
_INPUT_KEYS = ("use", "load", "space", "acceptance")


def _has_confirmed_input(facts, key, item):
    answer = facts.get(item["answerId"]) or {}
    if answer.get("source") == "user":
        return bool(item["value"].strip()) and item["value"] in answer["text"]
    question = answer.get("question") or {}
    prefix = re.escape(f"[{item['questionId']}] ")
    value = re.escape(item["value"])
    return (answer.get("source") == "user-question" and bool(item["value"].strip())
            and question.get("designIntake") is True
            and any(q["key"] == key and q["id"] == item["questionId"] for q in question["items"])
            and bool(re.search(r"(?:^|\n)" + prefix + r"(?:[^\n]+ / )?" + value + r"(?:\n|$)", answer["text"])))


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
    """解析七阶段状态目录。**必须与 Node 侧逐字一致**（见模块头 ①）。

    优先级：
      ① DSH_SEVEN_STAGE_STATE_DIR（部署方显式配置，必须是绝对路径）
      ② <workflow_state.json 所在目录>/seven_stage
      ③ None（调用方 fail-closed）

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


def _read_expert_design(path, task_id, root_session_id, sealed_ticket, include_records, denied):
    state = json.loads(path.read_text(encoding="utf-8"))
    handoff = state.get("handoff") or {}
    approval = state.get("approval") or {}
    if (state.get("schema") != "dsh-expert-cards@1" or state.get("taskId") != task_id
            or state.get("root") != root_session_id or approval.get("actor") != root_session_id
            or state.get("phase") != "approved" or not approval.get("messageId") or not approval.get("question")
            or not approval.get("digest") or approval["digest"] != handoff.get("digest")
            or state.get("baselineVersion") != handoff.get("baselineVersion")
            or state.get("active") or state.get("pendingClose") or state.get("question")):
        return denied("专家卡结果须由真人批准对应版本后才能登记。", code="EXPERT_HUMAN_APPROVAL_REQUIRED")
    archive = path.parent / f"{task_id}.expert-records"
    record_list = []
    reviewed_index = []
    if not state["cards"] or not state["startupApproval"]["messageId"]:
        return denied("专家卡缺开工确认或已选卡片。", code="EXPERT_RECORD_INVALID")
    for card in state["cards"]:
        row = state["results"][card["id"]]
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
            if name == "result" and any(body.get(k) != row.get(k) for k in
                                        ("parameters", "basis", "checks", "unresolved")):
                return denied("专家卡结果和存档不一致。", code="EXPERT_RECORD_INVALID")
        reviewed_index.append({"id": card["id"], "result": row["receipt"]["result"]["sha256"],
                               "calculations": row["receipt"]["calculations"]["sha256"]})
        record_list.append(row)
    if reviewed_index != handoff["index"]:
        return denied("人工审核后专家卡结果发生变更。", code="EXPERT_REVIEW_STALE")
    specs = [row["parameters"]["cadSpec"]["value"] for row in record_list if "cadSpec" in row["parameters"]]
    cad = handoff["cadSpec"]
    ids = _cad_part_ids(cad)
    parts = [p for room in handoff["rooms"] for p in room["parts"]]
    if specs != [cad] or not ids or len(parts) != len(ids) or set(parts) != ids:
        return denied("专家卡 CAD 规格或房间零件与已审结果不一致。", code="EXPERT_CAD_SPEC_INVALID")
    ticket = hashlib.sha256(json.dumps(state, sort_keys=True, ensure_ascii=False,
                                      separators=(",", ":")).encode("utf-8")).hexdigest()
    if sealed_ticket is not None and ticket != sealed_ticket:
        return denied("专家卡已审版本变更，必须重新登记。", code="EXPERT_REVIEW_STALE")
    result = {"ok": True, "task_id": task_id, "ticket": ticket, "revision": int(state["baselineVersion"]),
              "analyst_session_id": state["workers"]["design"], "rooms": handoff["rooms"],
              "rationale": "按人工批准的专家卡结果分配建模零件", "scope": state["baseline"]["depth"],
              "design_inputs": state["baseline"]["inputs"], "cad_spec": cad}
    if include_records:
        result["design_record"] = state
        result["end_reasons"] = {"human": approval}
    return result


def read_design(task_id, root_session_id, sealed_ticket=None, *, include_records=False):
    """重查七阶段凭证。任何一项不满足都返回 ok=False（fail-closed）。"""
    def denied(reason, **extra):
        out = {"ok": False, "gate": "SEVEN_STAGE_HANDOFF_REQUIRED", "error": reason}
        out.update(extra)
        return out

    if not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}", task_id):
        return denied("任务 ID 不合法。")
    if not root_session_id:
        return denied("缺少由 DSH 宿主取得的真实根会话 ID。")
    state_dir, source = state_dir_for(task_id)
    if not state_dir:
        return denied("七阶段状态目录未配置：请设置绝对路径 DSH_SEVEN_STAGE_STATE_DIR，"
                      "或确保本任务交付目录可用（会回落到 <交付目录>/seven_stage）。",
                      state_dir_source=source)
    _dir = Path(state_dir)
    if not _dir.is_absolute():
        return denied("必须配置绝对路径 DSH_SEVEN_STAGE_STATE_DIR 并与 DSH 宿主一致。")
    try:
        expert_path = _dir / f"{task_id}.expert.json"
        if expert_path.is_file():
            return _read_expert_design(expert_path, task_id, root_session_id, sealed_ticket, include_records, denied)
        state = json.loads((_dir / f"{task_id}.json").read_text(encoding="utf-8"))
        if (state["schema"] != "dsh-engineering/seven-stage-state@1"
                or state["taskId"] != task_id or state["root"] != root_session_id
                or state["specHash"] != _SPEC_HASH):
            return denied("任务、根会话或设计依据版本不匹配。",
                          state_dir_source=source)
        if (state["phase"] != "ready" or state["question"] or state["jobs"] or state["failures"]
                or any(not x.get("interpretation") for x in state["facts"])):
            return denied("分析仍在运行、缺证或只有部分规格。",
                          phase=state.get("phase"),
                          steps_done=len(state.get("records") or []),
                          open_question=(state.get("question") or {}).get("id"),
                          pending_jobs=sorted((state.get("jobs") or {}).keys()),
                          failures=sorted((state.get("failures") or {}).keys()),
                          state_dir_source=source)
        records = state["records"]
        if [x["step"] for x in records] != _STEPS or state["cursor"] != len(_STEPS):
            return denied("七阶段小步记录缺失或无序。",
                          steps_done=len(records), steps_total=len(_STEPS),
                          state_dir_source=source)
        if state.get("cadContract") != 1:
            return denied("旧七阶段凭证缺工程输入和实体建模规格，不能登记 SolidWorks 编制。",
                          code="ENGINEERING_PARAMETERS_REQUIRED")
        inputs = state.get("designInputs") or {}
        facts = {f["id"]: f for f in state["facts"]}
        missing = [key for key in _INPUT_KEYS if key not in inputs
                   or not _has_confirmed_input(facts, key, inputs[key])]
        if missing:
            return denied("缺少从主对话问卷采集的工程输入。", code="ENGINEERING_PARAMETERS_REQUIRED",
                          missing_inputs=missing)
        for row in records:
            step_check = (row.get("frame") or {}).get("humanCheck") or {}
            refs = step_check.get("refs")
            if (not refs or not str(step_check.get("why") or "").strip()
                    or any((facts.get(ref, {}).get("interpretation") or {}).get("classification")
                           not in ("fact", "preference", "estimate", "authorization") for ref in refs)):
                return denied(f"步骤 {row['step']} 未核对适用的真人输入。",
                              code="STEP_HUMAN_EVIDENCE_REQUIRED", step=row["step"])
            review, design, knowledge = row["review"], row["design"], row["knowledge"]
            # ══ 【BUG-13 修复 · 现场 2026-11-29 · 任务 20261129_145340_2462AEBA】══
            # 现场：63/63 ready、五角色全部 end(complete)、房间草案已落盘，
            #   但 register-design 返回 SEVEN_STAGE_HANDOFF_REQUIRED
            #   「步骤 1.2 缺当前版知识、设计或复审证据」。
            #
            # 根因（不是 recover 把证据弄丢了，是判据本身与引擎规则冲突）：
            #   Node 侧 flow.js 的 submit 门禁允许 frame 声明「无需检索」的小步
            #   用 sources:[] 提交，代价是必须写 noSearchReason（≥8 字），
            #   理由归档进 slot.knowledge.noSearchReason（**不占 gaps、不算缺证**）。
            #   而这里仍然要求 `knowledge["searches"]` 与 `knowledge["sources"]`
            #   都非空 —— 对纯汇总/决策类小步这是**不可能满足**的条件。
            #   实测该任务 63 步里 62 步走的是无检索豁免（1.1 才有真实检索），
            #   于是从 1.2 起必然报「缺证据」，且与恢复次数无关。
            #
            # 修法（不放宽证据要求，只让读闸认同一件事）：
            #   · 有真实来源 → 与原来完全一致（这条仍是硬要求）；
            #   · 无来源但其一）本步 knowledge 带合法 noSearchReason，
            #           其二）本步有真实检索记录（searches 非空）——
            #     视为"证据面已闭合"，与 Node 侧 submit 放行口径逐字对齐。
            #   ⚠️ 判据必须与 flow.js 一致，否则就是"插件放行、读闸拒收"
            #      这种最难查的双口径分裂（本仓库踩过多次）。
            no_search_reason = str(knowledge.get("noSearchReason") or "").strip()
            # 证据面闭合 = 有真实来源 ∪ 有合法的无检索声明（≥8 字，与 Node 侧同阈值）。
            # ⚠️ 这里【不再】硬性要求 searches 非空：无检索豁免的小步本来就没有
            #   检索记录（sources:[] + searches:[] 是它的合法终态）。
            evidence_ok = bool(knowledge["sources"]) or len(no_search_reason) >= 8
            if (not row["outputs"] or not evidence_ok
                    or review["verdict"] not in ("pass", "conditional") or review["kind"] != "review"
                    or review["revision"] != row["revision"] or review["designId"] != design["id"]
                    or review["knowledgeId"] != knowledge["id"]
                    or any(x["blocking"] for x in design["gaps"] + knowledge["gaps"])
                    or any(x["kind"] in ("hard", "unknown") for x in review["issues"])):
                return denied(f"步骤 {row['step']} 缺当前版知识、设计或复审证据。",
                              step=row["step"], state_dir_source=source)
        if records[-1]["review"]["verdict"] != "pass":
            return denied("最终设计规格没有独立审查通过。",
                          final_verdict=records[-1]["review"]["verdict"])
        design = records[-1]["design"]
        cad = design.get("cadSpec") or {}
        cad_parts = _cad_part_ids(cad) if "parts" in cad and "placement" in cad else set()
        spec_hash = design.get("cadSpecHash")
        if not cad_parts or not spec_hash or spec_hash != records[-1]["review"].get("cadSpecHash"):
            return denied("最终规格缺实体、尺寸、装配定位或对应版本的独立复审。",
                          code="CAD_SPEC_NOT_REVIEWED")
        members = state["members"] | {"planner": state["planner"], "root": state["root"]}
        if set(members) != set(_ROLES) or len(set(members.values())) != len(_ROLES):
            return denied("会话身份链不完整。", members=sorted(members))
        for role in _ROLES:
            row = state["ended"][role]
            if row["actor"] != members[role] or row["kind"] != "complete" or not row["reason"].strip():
                return denied(f"{role} 缺本会话的完成理由。", role=role)
        proposal = state["roomProposal"]
        if (proposal["actor"] != members["planner"] or proposal["revision"] != state["revision"]
                or not proposal["rooms"]):
            return denied("房间草案不属于当前已审设计版本。")
        room_parts = [p for room in proposal["rooms"] for p in room["parts"]]
        if len(room_parts) != len(cad_parts) or set(room_parts) != cad_parts:
            return denied("房间零件未完整覆盖通过复审的实体规格。", code="CAD_ROOM_PARTS_MISMATCH")
        proof = {
            "task_id": task_id, "root": members["root"], "analyst": members["planner"],
            "revision": state["revision"], "spec_hash": _SPEC_HASH, "members": members,
            "requirements": state["requirements"], "facts": state["facts"],
            "records": records, "proposal": proposal, "design_inputs": inputs,
        }
        ticket = hashlib.sha256(json.dumps(
            proof, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        ).encode("utf-8")).hexdigest()
        if sealed_ticket is not None and ticket != sealed_ticket:
            return denied("已登记的分析凭证与当前设计不同，必须重新登记建模编制。",
                          current_ticket=ticket, saved_ticket=sealed_ticket,
                          revision=state["revision"])
        result = {
            "ok": True, "task_id": task_id, "ticket": ticket, "revision": state["revision"],
            "analyst_session_id": members["planner"], "rooms": proposal["rooms"],
            "rationale": proposal["rationale"], "scope": proposal["scope"],
            "final_spec": records[-1]["outputs"],
            "design_inputs": inputs, "cad_spec": cad,
            "state_dir_source": source,
        }
        if include_records:
            result["design_record"] = proof
            result["end_reasons"] = state["ended"]
        return result
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as err:
        return denied(f"当前七阶段凭证不可读取或不完整（{type(err).__name__}）。",
                      state_dir=state_dir, state_dir_source=source, detail=str(err)[:200])
