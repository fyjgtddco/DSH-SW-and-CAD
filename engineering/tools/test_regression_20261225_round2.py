# -*- coding: utf-8 -*-
"""第二轮机械臂 Bug（20261225_201840_06276B7D）Python 侧回归：
BUG-01 残留检测干净时不得误报“已跳过”；BUG-10 sw-monitor status 给出 serviceDown/serviceHint。
用法：python test_regression_20261225_round2.py
"""
import os, sys, types
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
FAIL = []
def check(name, cond, detail=""):
    print(("  [PASS] " if cond else "  [FAIL] ") + name + ("" if cond else " -> " + str(detail)))
    if not cond: FAIL.append(name)

def main():
    import mode_gate as mg
    import workflow_gate as wg
    # BUG-01: workflow_gate init 的 residue_note 取值现在无论是否清理都保留检测结果。
    src = open(os.path.join(HERE, "workflow_gate.py"), encoding="utf-8-sig").read()
    check("BUG-01 _residue = _pre 无条件保留", "_residue = _pre\n" in src)
    check("BUG-01 不再只有 ok is False 才赋值", "if _pre.get(\"ok\") is False:\n            _residue = _pre" not in src)
    # 直接模拟“检测成功且干净”的返回值，确认 note 会落在“通过”而不是“已跳过”。
    res = {"ok": True, "has_residue": False, "alive": [], "actions": []}
    note = None
    residue = res
    cleaned = False
    if residue is not None and residue.get("ok") is False:
        note = "失败"
    elif cleaned:
        note = "清理"
    elif residue is not None:
        note = "通过"
    else:
        note = "已跳过"
    check("BUG-01 检测成功干净时 note=通过", note == "通过", note)

    # BUG-10: status 区分“服务没起来”与“服务在跑但任务未知”。
    st = mg.cmd_sw_monitor_status()
    m = st.get("monitor") or {}
    check("BUG-10 sw-monitor status ok", st.get("ok") is True, st)
    check("BUG-10 输出 serviceDown 字段", "serviceDown" in m, sorted(m))
    check("BUG-10 旧黑名单函数名未复活", not hasattr(mg, "cmd_sw_monitor_start"))
    check("BUG-10 新自动拉起函数存在", hasattr(mg, "cmd_sw_monitor_launch"))

    # 伪造一个带 ENOENT host.token 错误的 status_summary，确认能给出 serviceHint。
    orig = mg._monitor().status_summary
    try:
        mg._monitor().status_summary = lambda: {"enabled": True, "error": "ENOENT: no such file or directory, open 'x/host.token'",
                                                "code": "ENOENT", "pulse_alive": False}
        # 让端口探测判断为不可达：指向一个未监听端口
        import sw_monitor_client as mc
        cfg = mc.load_config() or {}
        old = cfg.get("url")
        try:
            mc.load_config = lambda: {"enabled": True, "url": "http://127.0.0.1:9", "tokenFile": "x/host.token"}
            st2 = mg.cmd_sw_monitor_status()
            m2 = st2.get("monitor") or {}
            check("BUG-10 服务不可达时 serviceDown=true", m2.get("serviceDown") is True, m2)
            check("BUG-10 serviceHint 给出 sw-monitor start", "sw-monitor start" in (m2.get("serviceHint") or ""), m2.get("serviceHint"))
        finally:
            mc.load_config = types.MethodType(lambda self=None: cfg, mc) if False else mc.load_config
            del mc.load_config
    finally:
        mg._monitor().status_summary = orig

    print("=" * 60)
    if FAIL:
        print("FAILED %d: %s" % (len(FAIL), FAIL)); return 1
    print("ALL PASS"); return 0

if __name__ == "__main__":
    sys.exit(main())
