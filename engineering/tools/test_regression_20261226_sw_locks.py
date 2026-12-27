# -*- coding: utf-8 -*-
"""2026-12-26 机械臂测试 BUG-05 回归：workflow_gate init 的 SW 临时锁文件 ~$* 扫描（只提示不删除）。

用法：python test_regression_20261226_sw_locks.py
"""
import os
import sys
import tempfile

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
        for p in (lock1, lock2, normal):
            with open(p, "w", encoding="utf-8") as f:
                f.write("x")

        r = wg._scan_sw_lock_files(d)
        check("扫描命中 2 个 ~$ 锁文件", r.get("ok") and r.get("count") == 2, r)
        check("返回相对路径列表", sorted(r.get("files") or []) == sorted(
            [os.path.join("job", "parts", "~$DSH_大臂.SLDPRT"), os.path.join("job", "~$DSH_总装.SLDASM")]), r.get("files"))
        check("正常文件不被计入", not any("DSH_大臂.SLDPRT" == os.path.basename(x) for x in (r.get("files") or [])))
        check("只提示不删除：锁文件仍存在", os.path.exists(lock1) and os.path.exists(lock2))
        check("正常文件未被删除", os.path.exists(normal))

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
