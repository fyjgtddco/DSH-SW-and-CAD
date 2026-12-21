"""仅在临时任务目录验证登记、收尾、纯仿真验收。"""
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path
from unittest.mock import patch


def seed_room(state_dir, name):
    """给只测看板或结束行为的脚本准备活动房间，不依赖真正的专家卡审批。"""
    file = Path(state_dir) / 'mode_state.json'
    state = json.loads(file.read_text('utf-8-sig'))
    assert state['mode'] == '2'
    state.setdefault('rooms', {})[name] = {'active': True, 'started_at': time.time()}
    file.write_text(json.dumps(state), encoding='utf8')


def exercise(work):
    import mode_gate as mg
    import mode2_flow as flow
    import workflow_gate as wg
    import sw_monitor_client as monitor
    import defense_gate
    assert Path(mg.STATE_DIR).resolve() == work == Path(wg.STATE_DIR).resolve()
    with patch.object(mg, 'STATE_DIR', str(work / 'new-state')):
        mg._save_build_windows([{'room': 'R'}])
        assert mg._load_build_windows() == [{'room': 'R'}]
    wf = dict(task_id='T1', step='user_selected', work_dir=str(work),
              subagent_config={'rooms': [['R', 'structural']]})
    wg.save_state(wf)
    mg.save_state({'mode':'2', 'rooms':{}, 'parallel_mode':'parallel'})
    design = dict(ok=True, task_id='T1', ticket='valid', revision=1, rationale='rationale',
                  rooms=[dict(name='R', type='structural', parts=['plate'], why='support')])
    rooms = flow._normalize_rooms_from_design(design['rooms'], design['rationale'])['rooms']
    plan = dict(decided_by=flow.SUBPLAN_AUTHORITY, task_id='T1', seven_stage_ticket='valid',
                seven_stage_revision=1, rooms=rooms, count=len(rooms))
    flow.save_plan({'task_id':'T1','seven_stage':{'revision':1}, 'subagent_plan':plan}, str(work))
    with patch.object(flow, 'recheck_design', return_value=design), \
            patch.object(monitor, 'call', return_value={'passed': False}) as verify, \
            patch.object(defense_gate, 'check_task_defense', return_value={'ok':True}), \
            patch.object(wg, '_pre_finish_residue_guard', return_value=(True, {})):
        assert mg.cmd_room_start('other')['gate'] == 'ROOM_NOT_IN_PLAN'
        assert mg.cmd_room_start('R')['ok']
        assert mg.cmd_subagent_assign('R','one')['ok']
        assert mg.cmd_room_start('R')['gate'] == 'ROOM_ALREADY_ACTIVE'
        assert mg.cmd_subagent_assign('R','two')['gate'] == 'SUBAGENT_BINDING_CONFLICT'
        assert mg.cmd_subagent_assign('R','two',force=True)['ok']
        assert mg.load_state()['subagent_rebind_log'][-1]['from'] == 'one'
        with patch.object(mg,'_visual_gate_for_room',return_value={'ok':True}), \
                patch.object(mg,'is_purchased_room',return_value=True), \
                patch.object(mg,'_purchased_bom_gate',return_value={'ok':True,'count':1}):
            before = mg.load_state()
            assert mg.cmd_room_end('R',dry_run=True)['dry_run']
            assert mg.load_state() == before
        state = mg.load_state()
        state['rooms']['R'].update(active=False,ended_at=time.time())
        mg.save_state(state)
        mg.idempotent_remember('room-end','R',[],{'ok':True})
        assert mg.idempotent_check('room-end','R')[0]
        wg.save_state(dict(wf,task_id='T2'))
        assert not mg.idempotent_check('room-end','R')[0]
        wg.save_state(wf)
        marker = work/'TASK_FINISHED.json'
        with patch.object(mg, '_room_completion_evidence',return_value={'completed':True, 'evidence':['done']}):
            auto = mg._maybe_advance_workflow_finished()
            assert auto.get('gate') == 'MODE2_PRE_DELIVERY_BLOCKED', auto
            assert wg._archive_finished(wf,1,1,'test')['gate'] == auto['gate']
            assert not marker.exists() and wg.load_state()['step'] != 'finished'
            verify.return_value = {'passed':True}
            with patch.object(flow,'_check_docx_deliverable',return_value={'ok':True}):
                assert mg._maybe_advance_workflow_finished()['advanced']
            assert marker.exists()
        marker.unlink()
        design.update(simulation_only=True,delivery='simulation-only',rooms=[])
        plan.update(simulation_only=True,rooms=[],count=0)
        flow.save_plan({'task_id':'T1','seven_stage':{'revision':1},'subagent_plan':plan},str(work))
        wg.save_state(dict(wf,step='simulation_only'))
        verify.reset_mock()
        with patch.object(wg,'_require_root_session',return_value=None):
            assert wg.cmd_select('')['gate'] == 'MODE2_PRE_DELIVERY_BLOCKED'
            script = work/'scripts/main.py'
            script.parent.mkdir(exist_ok=True)
            script.write_text('print(1)', encoding='utf8')
            (work/'reports').mkdir(exist_ok=True)
            receipt = work/'reports/simulation_acceptance.json'
            record = dict(task_id='T1',ticket='valid',passed=True,entry='scripts/main.py',
                          sha256='old',summary='运行通过')
            receipt.write_text(json.dumps(record), encoding='utf8')
            assert not wg.cmd_select('')['ok']
            record['sha256'] = hashlib.sha256(script.read_bytes()).hexdigest()
            receipt.write_text(json.dumps(record), encoding='utf8')
            assert wg.cmd_select('')['finished'] and marker.exists() and script.exists()
            verify.assert_not_called()
        assert mg._monitor_cleanup_status()['skipped']


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp:
        os.environ.update(DSH_STATE_DIR=tmp,DSH_SW_GUARD_OFF='1',DSH_HOME=tmp)
        exercise(Path(tmp).resolve())
        print('room delivery OK')
