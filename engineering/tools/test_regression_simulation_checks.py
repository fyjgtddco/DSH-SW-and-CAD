"""交叉验证房间与逐件核验。仅分房任务显式关闭仿真时免交缺失的 FEA 凭据。"""
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from unittest.mock import patch


def main():
    with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, DSH_STATE_DIR=tmp):
        import defense_gate as dg
        sys.path.insert(0, str(Path(__file__).resolve().parent / "sw_monitor"))
        from dsh_evidence import Review
        from monitor import file_stamp

        tools = Path(tmp)
        work = tools / "work"
        (work / "load_cases").mkdir(parents=True)
        part = work / "P.SLDPRT"
        part.write_bytes(b"synthetic")
        Path(dg.attestation_path(str(part))).write_text("{}")
        state = dict(task_id="T", work_dir=str(work), task_mode="2", simulation_enabled=False)
        meta = dict(file=str(part), stamp=file_stamp(part), saved_at=time.time() - 5)
        request = dict(op="review-part", task="T", root=str(work), part="P", receipts={}, required=False,
                       rooms={"R": {"type": "model", "parts": {"P": meta}}})
        (work / "load_cases" / "part_registry.json").write_text(json.dumps(
            {"task_id": "T", "parts": {"P": {"room": "R", "file": str(part)}}}))
        receipt = dict(room="R", domain="structural", score=100, violations=[], checked_at="now",
                       _ts=time.time() * 1000)
        reports = tools / "reports" / "T"
        reports.mkdir(parents=True)
        domain = reports / "R.domain.json"
        domain.write_text(json.dumps(receipt))

        def check(allowed, **options):
            (tools / "workflow_state.json").write_text(json.dumps(state | options))
            room = dg.check_room_defense("R")
            review = Review(request, tools, None).run()
            assert room["ok"] is allowed, room
            assert review["passed"] is allowed, review
            if allowed:
                assert room["details"]["physics"]["status"] == review["checks"]["物理"]["status"] == "NOT_REQUIRED"
                assert review["checks"]["领域"]["status"] == "PASS"

        with patch.object(dg, "_read_runtime", return_value={}), \
             patch.object(dg, "_modeling_parts", return_value=[{"path": str(part)}]), \
             patch.object(dg, "check_material_attestation", return_value={"ok": True, "level": "PASS"}) as material, \
             patch.object(dg, "credential_is_signed_and_valid", return_value={"ok": True}):
            check(True)
            for value in (True, None, "false", 0):
                check(False, simulation_enabled=value)
            check(False, task_mode="1")
            check(False, task_mode=2)
            check(False, task_mode="3")
            check(False, task_mode="3", requires_subagent=1)
            check(True, task_mode="3", requires_subagent=True)
            check(False, task_mode="3", requires_subagent=True, simulation_enabled=True)
            material.return_value = {"ok": False, "level": "BLOCK", "reasons": ["material"]}
            check(False)
            material.return_value = {"ok": True, "level": "PASS"}
            domain.write_text(json.dumps(receipt | {"violations": [{"severity": "CRITICAL"}]}))
            check(False)
            domain.write_text(json.dumps(receipt))
            (reports / "R.physics.json").write_text(json.dumps(receipt | {"overall": "FAIL"}))
            check(False)
            check(False, task_mode="3", requires_subagent=True)


if __name__ == "__main__":
    main()
