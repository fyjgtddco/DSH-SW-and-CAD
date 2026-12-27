#!/usr/bin/env python3
"""工程任务模式与工具建议。主会话用 workflow_gate.py init 登记实际任务。"""

import sys
import json
import os
from datetime import datetime
from settings import simulation_by_mode

MODE_NAMES = {
    '1': '直接画图型任务',
    '2': 'AI自主设计机械任务',
    '3': '完备方案下的直接建模任务',
}
MODE_MAP = {name: key for key, name in MODE_NAMES.items()}
MODE_MAP.update(direct_drawing='1', complex_assembly='2', direct_modeling='3')


def uses_rooms(state):
    mode = state.get("task_mode", state.get("mode"))
    return mode == "2" or (mode == "3" and state.get("requires_subagent") is True)


def task_owner_guard(state, *, force=False):
    """避免另一个会话（含子代理）清空尚在使用的共享工作流。"""
    current = os.environ.get("DSH_SESSION_ID", "").strip()
    root = os.environ.get("DSH_ROOT_SESSION_ID") or current
    if force:
        if not current or root != current or os.environ.get("DSH_PARENT_SESSION_ID"):
            return {"ok": False, "gate": "ROOT_SESSION_REQUIRED",
                    "error": "强制重开或重置需要在 DSH 主会话明确执行。"}
        return None
    owner = state.get("seven_stage_root_session_id")
    if not owner or state.get("step") in (None, "idle", "finished"):
        return None
    if root != owner or os.environ.get("DSH_SESSION_ID", root) != owner:
        return {"ok": False, "gate": "TASK_OWNED_BY_OTHER_SESSION", "task_id": state.get("task_id"),
                "step": state.get("step"), "owner": owner,
                "deliverables": state.get("deliverables") or [],
                "error": "当前工程属于其他主会话。请用 workflow_gate.py gate-summary 核对运行状态。"
                         "确认放弃旧任务后，主会话可执行 workflow_gate.py reset --force 或 "
                         'workflow_gate.py init "<新任务>" --force，会归档并清空共享进度，保留原交付目录。'}


def tool_plan(mode, simulation_enabled=None, *, legacy_direct=False):
    if simulation_enabled is None:
        simulation_enabled = simulation_by_mode()[mode]
    plan = {'simulation_enabled': simulation_enabled}
    if mode == '2':
        plan.update(skills=['assembly-orchestration'], tools=['engineering_analysis_step'])
    elif mode == '3' and not legacy_direct:
        plan.update(skills=['assembly-orchestration', 'sw-design', 'solidworks-bridge'],
                    tools=['workflow_gate.py plan-direct', 'workflow_gate.py select',
                           'mode_gate.py room-start', 'subagent_fork', 'mode_gate.py subagent-assign'],
                    message='主会话先按已有方案划分零件和依赖，执行 workflow_gate.py plan-direct <JSON文件>，'
                            '再用 workflow_gate.py select 获取可派工房间。每个房间分派一个子代理，主会话不建模。'
                            '建模子代理绑定房间后用 engineering_direct_part 提交本房间零件。')
    else:
        drawing = mode == '1'
        plan.update(
            skills=(['cad-workflow'] if drawing else []) + ['sw-design', 'solidworks-bridge'],
            tools=(['ac_bridge.py', 'sw_bridge.py cad-validate'] if drawing else [])
                  + ['engineering_direct_part', 'job_output'],
            message=('主对话核对三视图的投影、尺寸和标注，按要求绘制可编辑 CAD 图和/或 SW 模型。'
                     if drawing else '主对话按已有方案直接用 SW 建零件，按指定基准与配合装配并查干涉。')
                    + '只追问影响复现的缺项。按 simulation_instruction 核验后执行 workflow_gate.py finish-direct。')
    if simulation_enabled:
        plan['skills'].append('physics-in-loop')
        plan['tools'].extend(['sw_bridge.py physics-validate-case', 'sw_bridge.py physics-optimize',
                              'sw_bridge.py physics-fatigue'])
        plan['simulation_instruction'] = (
            '建模后先用实际工况和真实零件做 FEA 与疲劳校核。只有本轮记录 webots_eligible=true 且仍需运动或碰撞验证时，'
            '才用 webots-simulation。缺少载荷、材料或模型时报告缺项。强度或寿命失败不能转为通过。')
        if mode == '1' or legacy_direct:
            plan['simulation_instruction'] += ('主会话用 finish-direct 检查仿真记录，无需 room-end。'
                                               '确实缺少条件时用 finish-direct --simulation-unavailable "<原因>" 记录未验证项。')
        elif mode == '3':
            plan['simulation_instruction'] += '由子代理按 --room <房间> 分别校核并提交 room-end 所需凭据。'
    else:
        plan['simulation_instruction'] = '本任务不运行 FEA、疲劳或 Webots，保留材料、几何、配合、领域及出图检查。'
        if mode == '2' or (mode == '3' and not legacy_direct):
            plan['tools'].append('physics_bridge.py validate-domain')
            plan['simulation_instruction'] += '领域校验用 physics_bridge.py validate-domain <域> --room <房间> --params-file <设计参数.json>。'
    return plan


def simulation_path(work_dir, room='主会话建模'):
    import hashlib
    room_id = 'room-' + hashlib.sha256(room.encode('utf-8')).hexdigest()
    return room_id, os.path.join(work_dir, 'reports', room_id + '.simulation.json')


def check_mode(mode: str) -> dict:
    """Validate mode selection and return execution config."""
    mode_id = MODE_MAP.get(mode, mode)
    if mode_id not in MODE_NAMES:
        return {
            'success': False,
            'error': f'Invalid mode: {mode}. Must be 1, 2, or 3'
        }
    
    requires_subagent = mode_id in ('2', '3')
    return {
        'success': True,
        'mode': mode_id,
        'mode_name': MODE_NAMES[mode_id],
        **tool_plan(mode_id),
        'requires_subagent': requires_subagent,
        'architecture': 'subagent_rooms' if requires_subagent else 'single_thread',
        'timestamp': datetime.now().isoformat()
    }

def main():
    if len(sys.argv) < 2:
        print(json.dumps({
            'success': False,
            'error': 'Usage: mode_checker.py <mode>',
            'modes': MODE_NAMES
        }, indent=2))
        sys.exit(1)
    
    mode = sys.argv[1]
    result = check_mode(mode)
    if not result['success']:
        print(json.dumps(result))
        sys.exit(2)
    
    # Log to file for audit trail
    from _store import state_dir
    log_dir = os.path.join(state_dir(), 'mode_logs')
    os.makedirs(log_dir, exist_ok=True)
    
    log_file = os.path.join(log_dir, f'{result["timestamp"].replace(":", "-")}_{result["mode"]}.json')
    with open(log_file, 'w', encoding='utf-8') as f:
        json.dump(result, f, indent=2, ensure_ascii=False)
    
    print(json.dumps(result, indent=2, ensure_ascii=False))

if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
