"""离线验证工程分析直达 1.1、无参派工和旧任务兼容。"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import choice_contract
import expert_stage_gate
import mode2_flow
import mode_gate as rooms_gate
import workflow_gate as gate


class DirectEntry(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.mode = Mock()
        self.mode.load_state.return_value = {"parallel_mode": "sequential", "rooms": {}}
        self.monitor = Mock()
        self.monitor.enabled.return_value = True
        self.monitor.call.return_value = {"ok": True}
        self.progress = Mock(return_value={})
        self.design = Mock(return_value={"ok": False, "error": "尚未批准"})
        for stub in (
            patch.dict(os.environ, DSH_SESSION_ID="root", DSH_ROOT_SESSION_ID="root",
                       DSH_SEVEN_STAGE_STATE_DIR=tmp.name, DSH_STATE_DIR=tmp.name,
                       DSH_DELIVERY_ROOT=tmp.name, DSH_ENGINEERING_ROOT=tmp.name, DSH_ENG_MAX_SUBAGENTS="3"),
            patch.dict(sys.modules, mode_gate=self.mode, sw_monitor_client=self.monitor),
            patch.object(mode2_flow, "_state_dir", return_value=tmp.name),
            patch.multiple(rooms_gate, STATE_DIR=tmp.name, STATE_PATH=str(self.root / "mode_state.json"),
                           WORKFLOW_STATE_PATH=str(self.root / "workflow_state.json"),
                           get_parallel_mode=Mock(return_value="parallel")),
            patch.object(expert_stage_gate, "read_design", self.design),
            patch.multiple(gate, BASE_DIR=tmp.name, STATE_DIR=tmp.name, STATE_PATH=str(self.root / "workflow_state.json"),
                           _default_delivery_root=Mock(return_value=tmp.name), _residue_check=Mock(return_value={}),
                           _purge_old_credentials=Mock(return_value={}), _cross_file_sync=Mock(return_value={}),
                           _reset_mode_rooms=Mock(), _sync_mode_gate=Mock(), _seven_stage_state=self.progress),
        ):
            stub.start()
            self.addCleanup(stub.stop)
        gate.save_state(dict(gate._fresh_state(), param_depth="lite", depth_answer="弱",
                             prefill_parallel="E", prefill_choice="A", parallel_mode="sequential"))
        self.start = gate.cmd_init("测试机械臂")
        self.assertTrue(self.start["ok"], self.start)
        self.wd = self.start["work_dir"]
        self.assertEqual(Path(self.wd).parent, self.root)

    def approve(self, simulation=False):
        rooms = [{"name": "基座组", "type": "housing", "parts": ["底座板"], "why": "独立基座"},
                 {"name": "机械臂组", "type": "structural", "parts": ["臂杆"], "why": "独立机构"},
                 {"name": "接口组", "type": "support", "parts": ["法兰"], "why": "接口定位",
                  "depends_on": ["机械臂组"]}]
        self.design.return_value = dict(ok=True, task_id=self.start["task_id"], revision=1, ticket="approved",
                                        rationale="按机构分工", design_inputs={}, cad_spec={}, simulation_only=simulation,
                                        delivery="simulation-only" if simulation else "cad", rooms=[] if simulation else rooms)
        reg = mode2_flow.register_design_plan(self.wd)
        self.assertTrue(reg["ok"], reg)

    def test_start_and_resume(self):
        self.assertEqual(choice_contract.questions_payload(), [])
        self.assertEqual(self.start["first_step"], "1.1")
        self.assertEqual(self.start["next_tool"], {"name": "engineering_analysis_step",
                         "action": "start", "taskId": self.start["task_id"]})
        self.assertFalse({"questions", "question", "param_depth", "prefill_choice"} & self.start.keys())
        state = gate.load_state()
        self.assertFalse({"prefill_parallel", "param_depth", "depth_answer", "prefill_choice",
                          "depth_asked_ts", "context_asked_ts"} & state.keys())
        self.assertIsNone(state["user_choice"])
        self.assertEqual(state["parallel_mode"], "parallel")
        self.assertEqual(state["max_subagents"], 3)
        self.assertEqual(self.mode.save_state.call_args.args[0]["parallel_mode"], "parallel")
        self.assertEqual(gate.cmd_init("测试机械臂")["next_tool"]["action"], "start")
        self.progress.return_value = {"phase": "solving"}
        self.assertEqual(gate.cmd_init("测试机械臂")["next_tool"]["action"], "status")
        self.assertEqual(gate.load_state(), state)
        self.assertEqual(gate.cmd_select()["gate"], "MECHANICS_NOT_DONE")
        self.assertTrue(mode2_flow.can_delete_without_asking()["must_ask"])

    def test_reject_before_dispatch(self):
        result = gate.cmd_provide_context("额定载荷 100 N，平稳运行")
        self.assertTrue(result["load_case_written"], result)
        self.assertNotIn("param_depth", result)
        before = gate.load_state()
        self.assertEqual(gate.cmd_select()["gate"], "EXPERT_HANDOFF_REQUIRED")
        self.approve()
        plan = mode2_flow.load_plan(self.wd)
        plan["subagent_plan"]["rooms"][0]["parts"] = ["串入其他房间"]
        mode2_flow.save_plan(plan, self.wd)
        self.assertEqual(gate.cmd_select()["gate"], "SUBAGENT_PLAN_STALE")
        self.assertEqual(gate.load_state(), before)
        gate._reset_mode_rooms.assert_not_called()
        gate._sync_mode_gate.assert_not_called()
        self.monitor.call.assert_not_called()

    def test_blocked_dispatch_is_not_a_commit(self):
        self.approve()
        gate.cmd_provide_context("额定载荷 100 N")
        rooms_gate.save_state({"mode": "2", "rooms": {}})
        self.assertEqual(rooms_gate.cmd_room_start("基座组")["gate"], "SELECT_REQUIRED")
        self.monitor.enabled.return_value = False
        self.assertEqual(gate.cmd_select()["gate"], "MONITOR_NOT_READY")
        self.assertEqual(gate.load_state()["step"], "mechanics_done")
        gate._reset_mode_rooms.assert_not_called()
        self.monitor.enabled.return_value = True
        self.assertTrue(gate.cmd_select()["ok"])
        self.assertEqual(rooms_gate.cmd_room_start("接口组")["gate"], "ROOM_DEPENDENCIES_PENDING")
        with patch("os.replace", side_effect=PermissionError("replace refused")):
            with self.assertRaises(PermissionError):
                rooms_gate.save_state({"mode": "1"})
        self.assertEqual(rooms_gate.load_state()["mode"], "2")
        self.assertFalse(list(self.root.glob("*.tmp")))

    def test_limit_cycles_and_waiting(self):
        self.approve()
        cyclic = self.design.return_value["rooms"]
        cyclic[1]["depends_on"] = ["接口组"]
        self.assertEqual(mode2_flow.register_design_plan(self.wd)["gate"], "ROOM_DEPENDENCY_CYCLE")
        self.approve()
        gate.cmd_provide_context("100 N")
        (self.root / "mem_guard.json").write_text('{"max_subagents":1}', encoding="utf-8")
        self.assertEqual([r["name"] for r in gate.cmd_select()["wave_rooms"]], ["基座组"])
        rooms_gate.save_state({"mode": "2", "rooms": {"基座组": {"active": True}}})
        self.assertEqual(rooms_gate.cmd_room_start("机械臂组")["gate"], "ROOM_CAPACITY_FULL")
        self.assertTrue(gate.cmd_select()["waiting"])
        (self.root / "mem_guard.json").write_text('{"max_subagents":2}', encoding="utf-8")
        self.assertEqual([r["name"] for r in gate.cmd_select()["wave_rooms"]], ["机械臂组"])

    def test_parallel_and_legacy_arguments(self):
        self.approve()
        gate.cmd_provide_context("100 N，室内")
        for args in ((), ("A", "D"), ("C", "E")):
            result = gate.cmd_select(*args)
            self.assertTrue(result.get("ok"), result)
            self.assertIsNone(result["choice"])
            self.assertEqual(result["parallel_mode"], "parallel")
            self.assertIsNone(gate.load_state()["user_choice"])
            self.assertFalse(mode2_flow.can_delete_without_asking()["may_delete_silently"])
            self.assertTrue(result["subagent_config"]["strategy"]["parallel"])
            self.assertNotIn("detail_level", result["subagent_config"]["strategy"])
            self.assertEqual([r["name"] for r in result["wave_rooms"]], ["基座组", "机械臂组"])
            self.assertEqual(result["part_ownership"]["rooms"]["机械臂组"]["keywords"], ["臂杆"])
        gate._reset_mode_rooms.assert_called_once()
        self.assertEqual(gate.cmd_init("测试机械臂")["gate"], "INIT_BLOCKED_IN_PROGRESS")
        (self.root / "mode_state.json").write_text(json.dumps({"rooms": {
            "机械臂组": {"ended_at": 1}, "基座组": {"active": True}}}), encoding="utf-8")
        self.assertEqual([r["name"] for r in gate.cmd_select()["wave_rooms"]], ["接口组"])

    def test_simulation_and_load_review(self):
        self.approve(simulation=True)
        gate.cmd_provide_context("室内平稳运行")
        self.assertEqual(gate.cmd_select()["gate"], "LOAD_REVIEW_REQUIRED")
        self.assertEqual(gate.load_state()["step"], "mechanics_done")
        self.assertTrue(gate.cmd_confirm_load("额定载荷 100 N")["ok"])
        result = gate.cmd_select()
        self.assertTrue(result.get("simulation_only"), result)
        self.assertEqual(result["subagent_config"]["rooms"], [])
        self.assertEqual(result["subagent_config"]["total_rooms"], 0)
        self.monitor.call.assert_not_called()


if __name__ == "__main__":
    unittest.main()
