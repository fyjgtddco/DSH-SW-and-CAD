"""在已签核的建模房间执行 Coding 工序。只新建初版，不保存或替换正式零件。"""
import math
import sys


def draw(sw, room, part):
    import mode_gate
    import mode2_flow
    import swapi

    if not room or not mode_gate._room_active(room):
        raise ValueError("DRAFT_ACTIVE_ROOM_REQUIRED")
    design = mode2_flow.recheck_design()
    if not design.get("ok"):
        raise ValueError("DRAFT_APPROVAL_REQUIRED: " + str(design.get("error")))
    if not any(r["name"] == room and part in r["parts"] for r in design.get("rooms", [])):
        raise ValueError("DRAFT_ROOM_PART_MISMATCH")
    draft = design.get("drafts", {}).get(part)
    if not draft or not draft["program"]:
        raise ValueError("DRAFT_MANUAL_FEATURE_REQUIRED")
    spec = next(p for p in design["cad_spec"]["parts"] if p["id"] == part)
    ops = {"begin_sketch": 1, "rect": 4, "circle": 3, "end_sketch": 0, "extrude": 1, "create_sphere": 4}
    for name, *args in draft["program"]:
        if ops.get(name) != len(args):
            raise ValueError("DRAFT_COMMAND_DENIED")
        if name == "begin_sketch":
            if args[0] not in ("Front Plane", "Top Plane", "Right Plane"):
                raise ValueError("DRAFT_PLANE_INVALID")
        elif not all(type(x) in (int, float) and math.isfinite(x) for x in args):
            raise ValueError("DRAFT_ARGUMENT_INVALID")
    model = swapi.new_part(sw, material=spec["materialOrModel"])
    for name, *args in draft["program"]:
        if getattr(model, name)(*args) is False:
            raise RuntimeError("DRAFT_COM_FAILED: " + name)
    if not model._has_solid_body():
        raise RuntimeError("DRAFT_NO_SOLID")
    title = model.title
    return {"ok": True, "part": part, "title": str(title() if callable(title) else title), "revision": design["revision"],
            "saved": False, "note": draft["note"]}


if __name__ == "__main__":
    if len(sys.argv) != 2 or not globals().get("__dsh_room__"):
        raise ValueError("通过 sw_bridge.py run expert_draft.py 零件ID --room 房间名 执行")
    __RESULT__ = draw(sw, __dsh_room__, sys.argv[1])
