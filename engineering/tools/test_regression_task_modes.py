"""在隔离目录验证主会话选工具、续跑及收尾，不启动 SW。"""
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch


def main():
    with tempfile.TemporaryDirectory() as tmp:
        env = dict(os.environ, DSH_STATE_DIR=tmp, DSH_DELIVERY_ROOT=tmp,
                   DSH_ROOT_SESSION_ID="main", DSH_SESSION_ID="main",
                   DSH_SEVEN_STAGE_STATE_DIR=str(Path(tmp, "analysis")))

        def run(*args, script="workflow_gate", session="main", root="main"):
            result = subprocess.run([sys.executable, str(Path(__file__).with_name(script + ".py")), *args],
                                    env=dict(env, DSH_SESSION_ID=session, DSH_ROOT_SESSION_ID=root), cwd=tmp,
                                    capture_output=True, encoding="utf-8")
            assert result.stdout, result.stderr
            return json.loads(result.stdout)

        def change(values):
            return run("set-simulation", json.dumps(values), script="settings")["simulation_by_mode"]

        assert not run("init", "错误模式", "--mode", "4")["ok"]
        assert not run("init", "子会话", "--mode", "1", session="child")["ok"]
        for mode, name, task in [("1", "直接画图型任务", "附图中的 CAD 三视图"),
                                 ("3", "完备方案下的直接建模任务", "按齐全的装配设计方案建模")]:
            start = run("init", task, "--mode", mode)
            assert start["ok"] and start["mode_name"] == name, start
            enabled = mode == "3"
            assert start["step"] == ("direct_planning" if enabled else "direct_modeling") and "first_step" not in start
            assert start["simulation_enabled"] is enabled
            assert ("physics-in-loop" in start["skills"]) == enabled
            assert "FEA" in start["simulation_instruction"]
            assert change({mode: not enabled})[mode] != enabled
            assert run("status")["simulation_enabled"] is enabled
            assert run("declare", mode, script="mode_gate")["simulation_enabled"] is enabled
            if not enabled:
                assert run("fatigue", "absent.json", script="physics_bridge")["gate"] == "SIMULATION_DISABLED"
            assert not start.get("next_tool")
            assert ("cad-workflow" in start["skills"]) == (mode == "1")
            assert run("status", script="mode_gate")["mode_name"] == name
            assert run("init", task, "--mode", mode)["task_id"] == start["task_id"]
            assert not run("init", task)["ok"] and not run("select")["ok"]
            if mode == "3":
                assert start["requires_subagent"] and "subagent_fork" in start["tools"]
                assert not run("check")["ok"] and not run("status")["ready"]
                assert "plan-direct" in run("gate-summary")["next_action"]
                assert not run("finish-direct")["ok"]
                path = Path(tmp, "分工.json")
                rooms = [
                    dict(name="机架", type="structural", parts=["底座"], why="安装", depends_on=[]),
                    dict(name="传动", type="transmission", parts=["曲柄"], why="传动", depends_on=["机架"]),
                    dict(name="总装", type="assembly", parts=["整机"], why="配合", depends_on=[])]
                def register(parts, session="main"):
                    path.write_text(json.dumps(dict(task_id=start["task_id"], parts=parts, rooms=rooms)), encoding="utf8")
                    return run("plan-direct", str(path), session=session)
                parts = ["底座", "曲柄"]
                assert not register(parts, "child")["ok"]
                assert not register(parts + ["漏分"])["ok"]
                assert not register(["CON", "曲柄"])["ok"]
                rooms[1]["parts"].append("底座")
                assert not register(parts)["ok"]
                rooms[1]["parts"].pop()
                rooms[0]["depends_on"] = ["传动"]
                assert not register(parts)["ok"]
                rooms[0]["depends_on"] = []
                assert register(parts)["ok"]
                assert not run("room-start", "机架", script="mode_gate")["ok"]
                with patch.dict(os.environ, env), patch("sw_monitor_client.enabled", return_value=True), \
                        patch("sw_monitor_client.require_ready"), patch("sw_monitor_client.call", return_value={"ok": True}):
                    import workflow_gate as wg
                    import mode_gate as mg
                    import mode2_flow as flow
                    import sw_monitor_client as mc
                    from sw_monitor.monitor import Coordinator
                    with patch.dict(os.environ, DSH_SESSION_ID="other", DSH_ROOT_SESSION_ID="other"):
                        assert wg.cmd_reset()["gate"] == "TASK_OWNED_BY_OTHER_SESSION"
                        assert mg.cmd_rooms_reset()["gate"] == "TASK_OWNED_BY_OTHER_SESSION"
                        assert wg.cmd_init("其他任务")["gate"] == "TASK_OWNED_BY_OTHER_SESSION"
                    with patch.object(mc, "call", side_effect=mc.MonitorError("MONITOR_NOT_ATTACHED", "尚未接管")):
                        blocked = wg.cmd_select()
                        assert not blocked["ok"] and "attach --drained" in blocked["message"] and "start" not in blocked["message"]
                        assert wg.cmd_status()["step"] == "direct_planning"
                    first = wg.cmd_select()
                    assert first["ok"] and [r["name"] for r in first["wave_rooms"]] == ["机架"], first
                    assert "engineering_direct_part" in first["message"] and "sw_bridge.py run" not in first["message"]
                    assert not wg.cmd_plan_direct(path)["ok"]
                    assert mg.cmd_room_start("传动")["gate"] == "ROOM_DEPENDENCIES_PENDING"
                    assert mg.cmd_room_start("机架")["ok"]
                    assert not mg.cmd_subagent_assign("机架", "main")["ok"]
                    with patch.dict(os.environ, DSH_SESSION_ID="child"):
                        assert not mg.cmd_whoami("机架", session_id="child")["ok"]
                        assert not mg.cmd_subagent_assign("机架", "child")["ok"]
                        assert not mg.direct_room_access("机架")["ok"]
                    assert mg.cmd_subagent_assign("机架", "child")["ok"]
                    assert not wg.cmd_check()["ok"]
                    with patch.dict(os.environ, DSH_SESSION_ID="child"):
                        assert mg.direct_room_access("机架")["ok"]
                        assert mg.cmd_whoami("机架", session_id="other")["subagent_id"] == "child"
                        assert mg.cmd_room_end("机架")["gate"] == "TASK_OWNED_BY_OTHER_SESSION"
                        assert mg.cmd_room_fail("机架")["gate"] == "TASK_OWNED_BY_OTHER_SESSION"
                        assert not mg.direct_room_access("传动")["ok"]
                    plan = flow.load_plan(start["work_dir"])
                    assert plan["seven_stage"] is None
                    assert wg.cmd_select()["waiting"]
                    for room in ("机架", "传动"):
                        state = mg.load_state()
                        state["rooms"][room].update(active=False, ended_at=1)
                        mg.save_state(state)
                        if room == "机架":
                            assert [r["name"] for r in wg.cmd_select()["wave_rooms"]] == ["传动"]
                            assert mg.cmd_room_start("传动")["ok"]
                    assert wg.cmd_select()["gate"] == "ASSEMBLY_CONFIRM_REQUIRED"
                    with patch.object(mc, "call", return_value={"ok": True, "passed": True}):
                        for p in parts:
                            Path(start["parts_dir"], p + ".SLDPRT").write_bytes(b"fixture")
                        assert any("整机" in b for b in flow.pre_delivery_check()["blockers"])
                        Path(start["parts_dir"], "整机.SLDASM").write_bytes(b"fixture")
                        assert flow.pre_delivery_check()["ok"], flow.pre_delivery_check()
                    plan["subagent_plan"]["rooms"][0]["parts"] = ["他件"]
                    flow.save_plan(plan, start["work_dir"])
                    assert wg.cmd_select()["gate"] == "SUBAGENT_PLAN_STALE"
                # 只替换 HTTP 传输，把实际序列化的请求交给监控器自身的计划校验。
                coordinator = Coordinator(":memory:", tmp)
                def accept(req, timeout):
                    data = json.loads(req.data)["payload"]
                    assert [r["type"] for r in data["rooms"]] == ["model", "model", "other"]
                    return io.BytesIO(json.dumps({"ok": True, **coordinator._plan(coordinator.state, data)}).encode())
                with patch.object(mc, "_origin", return_value=("http://127.0.0.1", None)), \
                        patch.object(mc.urllib.request, "urlopen", side_effect=accept):
                    assert mc.call("plan", dict(rooms=rooms, root=start["work_dir"], task=start["task_id"]))["ok"]
                coordinator.db.close()
                assert rooms[0]["type"] == "structural"
                with patch.dict(os.environ, env):
                    legacy = wg.load_state()
                    legacy.pop("requires_subagent")
                    legacy.update(step="direct_modeling")
                    wg.save_state(legacy)
                    old = wg.cmd_status()
                    assert not old["requires_subagent"] and "subagent_fork" not in old["tools"]
                    assert "finish-direct" in old["simulation_instruction"]
                    assert wg.cmd_finish_direct()["gate"] == "SIMULATION_PENDING"
                    assert wg.cmd_finish_direct("缺少工况")["simulation_result"]["status"] == "unavailable"
                assert run("reset")["ok"]
                continue
            assert "engineering_direct_part" in start["tools"]
            assert run("check")["ok"] and run("status")["ready"]
            assert "finish-direct" in run("gate-summary")["next_action"]
            assert not run("finish-direct")["ok"]
            drawing = Path(start["drawings_dir"], "三视图.dxf")
            drawing.write_text("0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n")
            assert not run("finish-direct", session="child")["ok"]
            end = run("finish-direct")
            assert end["simulation_result"]["status"] == "disabled"
            assert str(drawing) in end["deliverables"]
            assert run("status")["step"] == "finished"
        assert change({"1": True}) == {"1": True, "2": True, "3": False}
        start = run("init", "按三视图建模并检查运动学", "--mode", "1")
        assert start["simulation_enabled"] and run("status").get("simulation_result") is None
        part = Path(start["parts_dir"], "试件.SLDPRT")
        part.write_bytes(b"fixture")
        with patch.dict(os.environ, env):
            import physics_bridge as pb
            import sw_bridge
            assert sw_bridge._mode2_preflight_for_run("assembly.py")["via"] == "direct_modeling"
            with patch.dict(os.environ, DSH_SESSION_ID="child"):
                assert not sw_bridge._mode2_preflight_for_run("assembly.py")["ok"]
            case = Path(tmp, "case.json")
            case.write_text(json.dumps(pb.load_case.default_load_case("BEAM", "测试")), encoding="utf8")
            geom = dict(ok=True, part_path=str(part), bbox_mm=[100, 40, 20], volume_mm3=80000,
                        surface_area_mm2=13600, density_kg_m3=7850, source="fixture", mass_kg=.628)
            # 真实求解器，隔离输出并用固定几何替代 SolidWorks COM 读数。
            with patch.object(pb, "_HERE", str(Path(tmp, "engineering/tools"))), \
                    patch.object(pb, "_extract_real_geometry", return_value=geom):
                result = pb.cmd_optimize(str(case), 1, part_path=str(part))
            record = result["simulation_result"]
            assert record["task_id"] == start["task_id"] and record["fatigue"] == "PASS"
            assert Path(record["report_path"]).is_file()
            report = dict(run_id="run", real_geometry=geom, overall_status="PASS",
                          fea_result={"overall": "PASS"}, fatigue={"verdict": "PASS"})
            def save(**changes):
                return pb._simulation_record(start, "主会话建模", {**report, **changes})
            assert save(real_geometry={"part_path": str(case)}) is None
            assert save(fea_result={"code": "BACKEND_UNAVAILABLE"})["webots_eligible"]
            assert not save(fatigue={"verdict": "FAIL"})["webots_eligible"]
            other = part.with_name("第二件.SLDPRT")
            other.write_bytes(b"fixture")
            second = save(real_geometry={"part_path": str(other)})
            assert not second["webots_eligible"] and str(part) in second["failed_parts"]
            assert run("finish-direct", "--simulation-unavailable", "不能覆盖失败")["gate"] == "SIMULATION_FAILED"
            assert save()["webots_eligible"]
            os.utime(part, (1000000000, 1000000000))
            assert run("finish-direct")["gate"] == "SIMULATION_RECORD_INVALID"
            save()
        assert run("finish-direct")["simulation_result"]["status"] == "PASS"
        design = run("init", "设计一套减速机构")
        assert design["simulation_enabled"] is True and run("status")["simulation_result"] is None
        assert design["mode_name"] == "AI自主设计机械任务" and design["first_step"] == "1.1"
        assert design["next_tool"]["name"] == "engineering_analysis_step"
        assert not run("finish-direct")["ok"] and not run("init", "设计一套减速机构", "--mode", "3")["ok"]
        assert run("init", "设计一套减速机构", "--mode", "2")["task_id"] == design["task_id"]
        assert not change({"2": False})["2"] and run("status")["simulation_enabled"]
        no_sim = run("2", script="mode_checker")
        assert "physics_bridge.py validate-domain" in no_sim["tools"] and "physics-in-loop" not in no_sim["skills"]
        # 跨会话默认保护进度，显式放弃后才切换。只向原主会话报告旧分析岗位。
        other = dict(session="other", root="other")
        wf = Path(tmp, "workflow_state.json")
        mode_file = Path(tmp, "mode_state.json")
        analysis = Path(env["DSH_SEVEN_STAGE_STATE_DIR"], design["task_id"] + ".expert.json")
        analysis.parent.mkdir(exist_ok=True)
        analysis.write_text(json.dumps({"schema": "dsh-expert-cards@1", "taskId": design["task_id"],
                                        "root": "main", "active": {"worker": "old-planner"}}))
        previous = wf.read_bytes()
        view = run("status", **other)
        assert view["gate"] == "TASK_OWNED_BY_OTHER_SESSION" and "gate-summary" in view["next_action"], view
        assert not view["ready"] and not view["can_resume_automatically"]
        assert not {"task_id", "task", "owner", "deliverables", "work_dir"}.intersection(view)
        assert wf.read_bytes() == previous and run("status")["task_id"] == design["task_id"]
        for command in (("init", "新任务"), ("reset",)):
            denied = run(*command, **other)
            assert denied["gate"] == "TASK_OWNED_BY_OTHER_SESSION" and "reset --force" in denied["error"]
            assert run(*command, "--force", session="child")["gate"] == "ROOT_SESSION_REQUIRED"
            assert run(*command, "--force", session="", root="")["gate"] == "ROOT_SESSION_REQUIRED"
            assert wf.read_bytes() == previous
        with patch.dict(os.environ, env, DSH_SESSION_ID="other", DSH_ROOT_SESSION_ID="other"):
            with patch.dict(os.environ, DSH_PARENT_SESSION_ID="main"):
                assert wg.cmd_reset(force=True)["gate"] == "ROOT_SESSION_REQUIRED"
            with patch("shutil.copy2", side_effect=OSError("backup unavailable")):
                assert wg.cmd_reset(force=True)["gate"] == "RESET_ARCHIVE_FAILED"
            assert wf.read_bytes() == previous
        reset = run("reset")
        assert reset["analysis_workers_to_stop"] == ["old-planner"]
        assert reset["previous_task_id"] == design["task_id"] and "task_id" not in json.loads(wf.read_bytes())
        old = run("init", "旧方案", "--mode", "3")
        stale = json.loads(mode_file.read_bytes())
        stale["subagents"] = {"旧房间": {"id": "old-child"}}
        mode_file.write_text(json.dumps(stale))
        fresh = run("init", "新机械臂", "--mode", "2", "--force", **other)
        assert fresh["ok"] and fresh["previous_task_id"] == old["task_id"] != fresh["task_id"], fresh
        assert json.loads(wf.read_bytes())["seven_stage_root_session_id"] == "other"
        assert json.loads(mode_file.read_bytes())["subagents"] == {}
        assert json.loads(Path(fresh["archived_to"], wf.name).read_bytes())["task_id"] == old["task_id"]
        assert json.loads(Path(fresh["archived_to"], mode_file.name).read_bytes())["subagents"] == stale["subagents"]
        assert "old-child" not in json.dumps(fresh) and "analysis_workers_to_stop" not in fresh
        reset = run("reset", "--force")
        assert reset["ok"] and reset["previous_task_id"] == fresh["task_id"] and "analysis_workers_to_stop" not in reset
        assert json.loads(wf.read_bytes())["step"] == "idle"

        # 兼容没有运行会话快照的宿主。只认本轮停止回执，旧成果保留，同任务仍可续跑。
        stopped = run("init", "机械臂")
        old_part = Path(stopped["parts_dir"], "旧零件.SLDPRT")
        old_part.write_bytes(b"fixture")
        marker = analysis.with_name(stopped["task_id"] + ".stopped.json")
        receipt = dict(taskId=stopped["task_id"], root="main", at=time.time_ns() // 1_000_000,
                       reason="user", workers=["planner"])
        for invalid in (dict(taskId="other"), dict(root="other"), dict(reason="completed"), dict(at=1)):
            marker.write_text(json.dumps({**receipt, **invalid}))
            assert run("init", "滑块", **other)["gate"] == "TASK_OWNED_BY_OTHER_SESSION"
        marker.write_text(json.dumps(receipt))
        paused = run("status", **other)
        assert paused["stoppedByUser"] and paused["next_action"] == "stop" and "gate-summary" in paused["message"]
        assert run("init", "机械臂")["task_id"] == stopped["task_id"]
        assert run("init", "滑块", session="child")["gate"] == "ROOT_SESSION_REQUIRED"
        clean_mode = mode_file.read_bytes()
        for busy in (dict(sw_lock={"owner": "机架"}), dict(sw_lock={"queue": ["机架"]}),
                     dict(rooms={"机架": {"active": True}})):
            mode_file.write_text(json.dumps({**json.loads(clean_mode), **busy}))
            assert not run("gate-summary", **other)["can_start_new_task"]
            assert run("init", "滑块", **other)["gate"] == "STOPPED_TASK_NOT_DRAINED"
        mode_file.write_bytes(clean_mode)
        assert run("gate-summary", **other)["can_start_new_task"]
        with patch.dict(os.environ, env, DSH_SESSION_ID="other", DSH_ROOT_SESSION_ID="other"):
            monitored = dict(wg.load_state(), monitor_plan={"ok": True})
            board = dict(task=stopped["task_id"], sw={"owner": {"room": "机架"}, "queue": []})
            with patch.object(mc, "enabled", return_value=True), patch.object(mc, "board", return_value=board):
                assert wg._stopped_task_blocker(monitored, {"ok": True})
                board["sw"]["owner"] = None
                assert not wg._stopped_task_blocker(monitored, {"ok": True})
            with patch.object(wg, "_user_stop_at", side_effect=[receipt["at"], None]):
                assert wg.cmd_init("并发恢复")["gate"] == "TASK_CHANGED"
            assert wg.load_state()["task_id"] == stopped["task_id"]
        new = run("init", "滑块", **other)
        assert new["ok"] and new["previous_task_user_stopped"] and new["previous_task_archived"], new
        assert new["previous_task_id"] == stopped["task_id"] != new["task_id"]
        assert json.loads(Path(new["archived_to"], wf.name).read_bytes())["task_id"] == stopped["task_id"]
        assert old_part.read_bytes() == b"fixture" and "analysis_workers_to_stop" not in new
        marker = marker.with_name(new["task_id"] + ".stopped.json")
        receipt.update(root="other", taskId=new["task_id"], at=time.time_ns() // 1_000_000)
        marker.write_text(json.dumps(receipt))
        changed = run("init", "其他需求", "--mode", "3", **other)
        assert changed["previous_task_user_stopped"] and changed["task_id"] != new["task_id"]

        # 没有停止回执：用户强停或宿主崩溃。必须先做启动检查，不能被旧 owner 挡住。
        registry = Path(tmp, "platform_agents.json")

        def pulse(*running, age=0):
            now = time.time_ns() // 1_000_000
            registry.write_text(json.dumps(dict(
                pulse={"atMs": now - age}, runningSessionIds=list(running),
                agents=[{"id": "orphan", "parentId": "other", "status": "disposed"}])))

        pulse("other")
        first = run("init", "机械臂", **other)
        assert first["ok"] and first["auto_cleaned"] and not first["previous_task_user_stopped"], first
        assert first["previous_task_id"] == changed["task_id"]
        part = Path(first["parts_dir"], "底座.SLDPRT")
        part.write_bytes(b"keep")
        expert = analysis.with_name(first["task_id"] + ".expert.json")
        prior = dict(schema="dsh-expert-cards@1", taskId=first["task_id"], root="other",
                     phase="dispatch_failed", active={"worker": "design"},
                     parallel={"tasks": {"3.22": {"status": "running", "worker": "parallel"}}})
        expert.write_text(json.dumps(prior))
        previous, clean_mode = wf.read_bytes(), mode_file.read_bytes()
        pulse("other", "main")
        denial = run("init", "机械臂")
        assert denial["gate"] == "TASK_OWNED_BY_OTHER_SESSION" and denial["owner_alive"] is True
        assert denial["deliverables"] == [] and not run("gate-summary")["can_start_new_task"]
        pulse("main", age=60_000)
        assert run("init", "机械臂")["owner_alive"] is None
        for busy_worker in ("orphan", "design", "parallel"):
            pulse("main", busy_worker)
            assert not run("gate-summary")["can_start_new_task"]
            denial = run("init", "机械臂")
            assert denial["workers_alive"] == 1 and not denial["ok"]
        pulse("main")
        for busy in (dict(sw_lock={"owner": "机架"}), dict(sw_lock={"queue": ["机架"]}),
                     dict(rooms={"机架": {"active": True}}), dict(task_id="wrong"),
                     dict(subagents={"机架": {"id": "main"}})):
            mode_file.write_text(json.dumps({**json.loads(clean_mode), **busy}))
            assert not run("gate-summary")["can_start_new_task"]
            assert not run("init", "机械臂")["ok"]
        mode_file.write_bytes(clean_mode)
        sw_file = part.with_name("~$" + part.name)
        sw_file.write_bytes(b"open")
        assert not run("init", "机械臂")["ok"] and sw_file.is_file()
        sw_file.unlink()
        expert.write_text(json.dumps({**prior, "root": "wrong"}))
        assert not run("init", "机械臂")["ok"]
        expert.write_text(json.dumps(prior))
        pulse("other")
        assert run("init", "机械臂", **other)["task_id"] == first["task_id"]
        pulse("main")
        assert run("gate-summary")["can_start_new_task"]
        with patch.dict(os.environ, env):
            with patch.object(mg, "running_session_ids", side_effect=[{"main"}, {"main", "design"}]):
                assert wg.cmd_init("机械臂")["gate"] == "TASK_CHANGED"
            with patch("shutil.copy2", side_effect=OSError("backup unavailable")):
                assert wg.cmd_init("机械臂")["gate"] == "RESET_ARCHIVE_FAILED"
        assert wf.read_bytes() == previous and mode_file.read_bytes() == clean_mode
        fresh = run("init", "机械臂")
        assert fresh["ok"] and fresh["auto_cleaned"] and fresh["previous_task_archived"], fresh
        assert fresh["mode_state_reset"] and fresh["residue_actions"] == ["已归档旧任务并重置调度状态"], fresh
        assert fresh["task_id"] != first["task_id"] == fresh["previous_task_id"]
        assert Path(fresh["archived_to"], wf.name).read_bytes() == previous
        assert part.read_bytes() == b"keep" and json.loads(expert.read_bytes()) == prior
        assert json.loads(wf.read_bytes())["seven_stage_root_session_id"] == "main"
        assert json.loads(mode_file.read_bytes())["task_id"] == fresh["task_id"]
        pulse("main")
        assert run("init", "机械臂")["resumed"]
        direct = run("init", "三视图", "--mode", "1")
        assert direct["ok"] and direct["auto_cleaned"] and direct["previous_task_id"] == fresh["task_id"]
        print("PASS: direct drawing, supplied design, autonomous design")


if __name__ == "__main__":
    main()
