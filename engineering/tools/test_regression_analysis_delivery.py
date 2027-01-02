"""方案级交付走真实凭证读取与登记，在临时目录复核报告版本。"""
import hashlib
import json
import unittest
from pathlib import Path
from unittest.mock import patch

import mode2_flow as flow
import workflow_gate as gate
import test_regression_question_contract as harness
from expert_stage_gate import read_design


class AnalysisDelivery(unittest.TestCase):
    setUp = harness.DirectEntry.setUp

    def test_signed_report(self):
        self.design.side_effect = read_design
        task = self.start["task_id"]
        root = gate.load_state()["seven_stage_root_session_id"]
        archive = self.root / (task + ".expert-records")
        archive.mkdir()

        def row(role, card, step, parameters):
            identity = dict(taskId=task, cardId=card, stepId=step, baselineVersion="3")
            data = dict(identity=identity, worker=role, role=role, parameters=parameters)
            proof = {}
            for name in ("result", "calculations"):
                path = archive / (card + "." + name)
                path.write_text(json.dumps(data), encoding="utf8")
                proof[name] = dict(path=str(path), sha256=hashlib.sha256(path.read_bytes()).hexdigest())
            return dict(data, receipt=proof)

        depth = "仅方案分析，排除完整 CAD 规格"
        decision = dict(depth=depth, humanConfirmed=True, verified=False, messageId="scope", scope=["CAD 待核"],
                        excludedOutputs=["dsh-cad-handoff.cadSpec"], excludedChecks=[])
        base = dict(depthDecision=decision, depth=depth, functions=["运输"], operatingConditions=["低温"],
                    boundaries=["载荷"], inputs={}, acceptance=["方案"])
        initial = row("planner", "baseline", "1.1", base)
        cards = [dict(id="load", role="design", outputs=[dict(key="case", unit="text")], dependencies=[])]
        route = row("planner", "route", "2.1", dict(problems=cards))
        result = row("design", "load", "3.1", {"case": "低温"})
        index = {"id": "load", **{k: v["sha256"] for k, v in result["receipt"].items()}}
        spec = dict(delivery="analysis-only", excludedCards=["dsh-cad-handoff"], parts=[], placement=[])
        handoff = dict(delivery="analysis-only", cadSpec=spec, rooms=[], index=[index], digest="signed",
                       baselineVersion="3", excludedCards=[dict(cardId="dsh-cad-handoff", decision="排除")],
                       route=route["receipt"]["result"]["sha256"], baseline=initial["receipt"]["result"]["sha256"])
        findings = dict.fromkeys(("function", "performance", "risk", "interfaces"), "复核完成")
        final = row("review", "final-review", "4.1", dict(approvedVersion=handoff, findings=findings,
                    verdict="pass", issues=[], digest="signed"))
        frozen = dict(base, requirement="运输")
        state = dict(schema="dsh-expert-cards@1", taskId=task, root=root, phase="approved", baselineVersion="3",
                     analysisKind="project", routingVersion=2, flowVersion=3, scopeFirst=True, analysisOnly=True,
                     baseline=dict(frozen=frozen, **frozen), baselineAssessment=initial, independentReview=final,
                     workers=dict(planner="planner", design="design", review="review"),
                     route=route, cards=cards, results={"load": result}, handoff=handoff,
                     startupApproval=dict(planner="planner", actor=root, question="q", messageId="a", result=handoff["baseline"]),
                     approval=dict(actor=root, question="q2", messageId="a2", digest="signed"))
        path = self.root / (task + ".expert.json")
        for invalid in (dict(approval={}), dict(analysisOnly=False), dict(baseline=dict(frozen, frozen={}, depthDecision=None))):
            path.write_text(json.dumps(dict(state, **invalid)), encoding="utf8")
            self.assertFalse(flow.register_design_plan(self.wd)["ok"])
        path.write_text(json.dumps(state), encoding="utf8")
        reg = flow.register_design_plan(self.wd)
        self.assertTrue(reg.get("analysis_only"), reg)
        gate.cmd_provide_context("载荷 100 N")
        out = gate.cmd_select()
        self.assertEqual(out.get("step"), "analysis_only", out)
        report = Path(self.wd) / "reports/analysis.md"
        report.parent.mkdir(exist_ok=True)
        for text in ("过期报告", out["report_header"]):
            report.write_text(text, encoding="utf8")
            self.assertEqual(gate.cmd_select()["gate"], "MODE2_PRE_DELIVERY_BLOCKED")
        report.write_text(out["report_header"] + "运输采用低温工况，制造级 CAD 仍待核。", encoding="utf8")
        with patch.object(gate, "_pre_finish_residue_guard", return_value=(True, {})):
            finished = gate.cmd_select()
        self.assertTrue(finished.get("finished"), finished)
        self.monitor.call.assert_not_called()


if __name__ == "__main__":
    unittest.main()
