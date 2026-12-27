"""在隔离目录验证主会话选工具、续跑及收尾，不启动 SW。"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch


def main():
    with tempfile.TemporaryDirectory() as tmp:
        env = dict(os.environ, DSH_STATE_DIR=tmp, DSH_DELIVERY_ROOT=tmp,
                   DSH_ROOT_SESSION_ID="main", DSH_SESSION_ID="main",
                   DSH_SEVEN_STAGE_STATE_DIR=str(Path(tmp, "analysis")))

        def run(*args, script="workflow_gate", session="main"):
            result = subprocess.run([sys.executable, str(Path(__file__).with_name(script + ".py")), *args],
                                    env=dict(env, DSH_SESSION_ID=session), cwd=tmp,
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
            assert start["step"] == "direct_modeling" and "first_step" not in start
            enabled = mode == "3"
            assert start["simulation_enabled"] is enabled
            assert ("physics-in-loop" in start["skills"]) == enabled
            assert "FEA" in start["simulation_instruction"]
            assert change({mode: not enabled})[mode] != enabled
            assert run("status")["simulation_enabled"] is enabled
            assert run("declare", mode, script="mode_gate")["simulation_enabled"] is enabled
            if not enabled:
                assert run("fatigue", "absent.json", script="physics_bridge")["gate"] == "SIMULATION_DISABLED"
            assert "engineering_direct_part" in start["tools"] and not start.get("next_tool")
            assert ("cad-workflow" in start["skills"]) == (mode == "1")
            assert run("status", script="mode_gate")["mode_name"] == name
            assert run("init", task, "--mode", mode)["task_id"] == start["task_id"]
            assert not run("init", task)["ok"] and not run("select")["ok"]
            assert run("check")["ok"] and run("status")["ready"]
            assert "finish-direct" in run("gate-summary")["next_action"]
            assert not run("finish-direct")["ok"]
            drawing = Path(start["drawings_dir"], "三视图.dxf")
            drawing.write_text("0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n")
            if mode == "3":
                Path(start["parts_dir"], "~$临时.SLDPRT").write_bytes(b"lock")
                assert not run("finish-direct")["ok"]
                Path(start["parts_dir"], "测试.SLDASM").write_bytes(b"test fixture")
            assert not run("finish-direct", session="child")["ok"]
            if enabled:
                assert run("finish-direct")["gate"] == "SIMULATION_PENDING"
                end = run("finish-direct", "--simulation-unavailable", "缺少载荷")
                assert end["simulation_result"] == {"status": "unavailable", "reason": "缺少载荷"}
            else:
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
        print("PASS: direct drawing, supplied design, autonomous design")


if __name__ == "__main__":
    main()
