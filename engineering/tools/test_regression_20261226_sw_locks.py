# -*- coding: utf-8 -*-
"""2026-12-26 机械臂测试 BUG-05 回归：workflow_gate init 的 SW 临时锁文件 ~$* 扫描（只提示不删除）。

用法：python test_regression_20261226_sw_locks.py
"""
import os
import sys
import tempfile
from unittest.mock import patch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

FAIL = []


def check(name, cond, detail=""):
    print(("  [PASS] " if cond else "  [FAIL] ") + name + ("" if cond else " -> " + str(detail)))
    if not cond:
        FAIL.append(name)


def main():
    import workflow_gate as wg

    # 源文本确认 init 返回包含 sw_lock_files / sw_locks_note，且旧问题有注释锚点
    src = open(os.path.join(HERE, "workflow_gate.py"), encoding="utf-8-sig").read()
    check("init 返回包含 sw_lock_files 字段", '"sw_lock_files"' in src)
    check("init 返回包含 sw_locks_note 字段", '"sw_locks_note"' in src)
    check("存在 _scan_sw_lock_files 定义", "def _scan_sw_lock_files(" in src)

    with tempfile.TemporaryDirectory(prefix="dsh-swlock-") as d:
        # 交付根下：一个任务目录 + parts 子目录，混入 ~$ 锁文件与正常文件
        os.makedirs(os.path.join(d, "job", "parts"), exist_ok=True)
        lock1 = os.path.join(d, "job", "parts", "~$DSH_大臂.SLDPRT")
        lock2 = os.path.join(d, "job", "~$DSH_总装.SLDASM")
        normal = os.path.join(d, "job", "parts", "DSH_大臂.SLDPRT")
        office = os.path.join(d, "~$报价.docx")
        for p in (lock1, lock2, normal, office):
            with open(p, "w", encoding="utf-8") as f:
                f.write("x")

        r = wg._scan_sw_lock_files(d)
        check("扫描命中 2 个 ~$ 锁文件", r.get("ok") and r.get("count") == 2, r)
        check("返回相对路径列表", sorted(r.get("files") or []) == sorted(
            [os.path.join("job", "parts", "~$DSH_大臂.SLDPRT"), os.path.join("job", "~$DSH_总装.SLDASM")]), r.get("files"))
        check("正常文件不被计入", not any("DSH_大臂.SLDPRT" == os.path.basename(x) for x in (r.get("files") or [])))
        check("只提示不删除：锁文件仍存在", os.path.exists(lock1) and os.path.exists(lock2))
        check("正常文件未被删除", os.path.exists(normal))
        current_dir = os.path.join(d, "new")
        os.makedirs(current_dir)
        other = wg._init_sw_lock_report(d, current_dir)
        check("其他任务的锁不触发本轮占用或全局隔离", other["sw_task_lock_files"]["count"] == 0 and
              other["sw_lock_files"]["count"] == 2 and "可继续" in other["sw_locks_note"] and not other["sw_locks_apply"])
        mixed = wg._init_sw_lock_report(d, os.path.join(d, "job", "parts"))
        check("同时存在两类锁时只提示本目录，保留全局只读预览", mixed["sw_task_lock_files"]["count"] == 1 and
              mixed["sw_locks_preview"] and not mixed["sw_locks_apply"])
        with patch.object(wg, "_default_delivery_root", return_value=d), patch.object(wg, "_require_root_session", return_value=None):
            preview = wg.cmd_clean_sw_locks()
            check("默认只预览，排除 Office 锁", preview["dry_run"] and preview["count"] == 2 and os.path.isfile(lock1))
            with patch("subprocess.check_output", return_value=b'"SLDWORKS.exe","42"'):
                check("进程仍在时拒绝", wg.cmd_clean_sw_locks(True).get("gate") == "SW_RUNNING_OR_UNKNOWN")
            with patch("subprocess.check_output", side_effect=OSError("probe failed")):
                check("探测失败时拒绝", not wg.cmd_clean_sw_locks(True)["ok"] and os.path.isfile(lock2))
            with patch("subprocess.check_output", return_value=b'"system","4"'):
                moved = wg.cmd_clean_sw_locks(True)
            check("隔离可逆且不再重复扫描", moved["ok"] and len(moved["moved"]) == 2 and not wg.cmd_clean_sw_locks()["count"], moved)
            for entry in moved["moved"]:
                os.rename(os.path.join(d, entry["to"]), os.path.join(d, entry["from"]))
            check("原锁可恢复，其他文件未动", all(os.path.isfile(p) for p in (lock1, lock2, normal, office)))

        # 干净目录 → count=0
        clean = os.path.join(d, "clean")
        os.makedirs(clean, exist_ok=True)
        r2 = wg._scan_sw_lock_files(clean)
        check("干净目录 count=0", r2.get("ok") and r2.get("count") == 0, r2)

        # 不存在目录 → 不报错
        r3 = wg._scan_sw_lock_files(os.path.join(d, "no-such"))
        check("不存在目录返回 ok/count=0", r3.get("ok") and r3.get("count") == 0, r3)

    print("=" * 60)
    if FAIL:
        print("FAILED %d: %s" % (len(FAIL), FAIL))
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
