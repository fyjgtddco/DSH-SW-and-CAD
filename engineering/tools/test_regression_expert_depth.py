"""签核范围与待核检查在建模登记时仍与工程分析原档一致。"""
from copy import deepcopy
import unittest

from expert_stage_gate import _depth_metadata, _signed_field_matches


def project(**changes):
    decision = {
        "humanConfirmed": True, "verified": False, "messageId": "depth-approval",
        "depth": "泵组布置，性能待核",
        "scope": ["【验收缺证】pump-A.c-flow-1/c-flow-2、pump-B.c-noise：缺厂家样本",
                  "【验收缺证】pump-A.head、c-heat：额定工况缺少实测记录"],
        **changes,
    }
    baseline = {"depth": decision["depth"], "depthDecision": decision}
    return {
        "baseline": {**deepcopy(baseline), "frozen": deepcopy(baseline)},
        "baselineAssessment": {"parameters": baseline},
        "cards": [
            {"id": "pump-A", "checks": [{"id": "c-flow-1"}, {"id": "c-flow-2"}, {"id": "head"}],
             "outputs": [{"key": "head"}]},
            {"id": "pump-B", "checks": [{"id": "c-noise"}, {"id": "c-heat"}]},
        ],
    }


class ExpertDepthTests(unittest.TestCase):
    def test_legacy_scope_and_ambiguous_names(self):
        state = project()
        original = deepcopy(state)
        expected = ["pump-A.c-flow-1", "pump-A.c-flow-2", "pump-B.c-noise"]
        for handoff in ({}, {"pendingAcceptance": expected}):
            result = _depth_metadata(state, handoff)
            self.assertEqual(result["pending_acceptance"], expected)
            self.assertIs(result["depth_decision"]["verified"], False)
        self.assertEqual(state, original)
        self.assertIsNone(_depth_metadata(state, {"pendingAcceptance": expected[:1]}))

    def test_signed_list_overrides_text_even_when_empty(self):
        for keys in ([], ["pump-B.c-heat"]):
            state = project(excludedChecks=keys)
            self.assertEqual(_depth_metadata(state, {"pendingAcceptance": keys})["pending_acceptance"], keys)
            self.assertIsNone(_depth_metadata(state, {"pendingAcceptance": ["pump-A.head"]}))

    def test_no_depth_decision_keeps_original_shape(self):
        state = project()
        for record in (state["baseline"], state["baseline"]["frozen"], state["baselineAssessment"]["parameters"]):
            del record["depthDecision"]
        self.assertEqual(_depth_metadata(state, {}), {})
        self.assertIsNone(_depth_metadata(state, {"pendingAcceptance": ["pump-A.head"]}))

    def test_unapproved_and_changed_scope_rejected(self):
        for change in ({"humanConfirmed": False}, {"verified": True}, {"messageId": ""}, {"scope": []}):
            self.assertIsNone(_depth_metadata(project(**change), {}))
        state = project()
        state["baseline"]["frozen"]["depthDecision"]["humanConfirmed"] = 1
        self.assertIsNone(_depth_metadata(state, {}))
        state = project()
        state["baseline"]["depthDecision"]["scope"].append("新的验收例外")
        self.assertIsNone(_depth_metadata(state, {}))

    def test_math_and_design_checks_keep_signed_status_and_evidence(self):
        record = {"checks": [{"id": "test-1", "passed": False, "status": "unverified", "evidence": "待取报告"}]}
        self.assertTrue(_signed_field_matches(record, deepcopy(record), "checks"))
        for change in ({"passed": True}, {"passed": 0}, {"status": "passed"}, {"evidence": "试验达标"}):
            current = deepcopy(record)
            current["checks"][0].update(change)
            self.assertFalse(_signed_field_matches(record, current, "checks"))


if __name__ == "__main__":
    unittest.main()
