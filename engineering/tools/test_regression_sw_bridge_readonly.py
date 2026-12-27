"""离线检查 SW 诊断不启动实例、不申请许可、不触发工作流状态对齐。"""
import io
import json
import sys
from contextlib import redirect_stdout
from types import SimpleNamespace
from unittest.mock import Mock, patch


def test_readonly():
    client = Mock()
    modules = {name: Mock() for name in (
        'pythoncom', 'ac_bridge', 'ac_validate', 'physics_bridge', 'swapi', '_stop', 'mode_checker')}
    modules.update({'win32com': SimpleNamespace(client=client), 'win32com.client': client})
    modules['_stop'].guard.return_value = None
    api = modules['swapi']
    api.get_part_template.return_value = 'template'
    api.find_sldworks_exe.return_value = 'example'
    api._all_drive_letters.return_value = []
    api.from_active.return_value.screenshot.return_value = {'ok': True}
    with patch.dict(sys.modules, modules), patch.object(sys, 'path', sys.path[:]):
        sys.modules.pop('sw_bridge', None)
        import sw_bridge as bridge
        import conn_state as connections

        def run(*args):
            with patch.object(sys, 'argv', ['sw_bridge.py', *args]), redirect_stdout(io.StringIO()) as out:
                bridge.main()
            return json.loads(out.getvalue())

        with patch.object(bridge, '_get_mode_gate_path', return_value=None) as gate, \
                patch.object(bridge, '_sw_processes', return_value=([], None)) as processes, \
                patch.object(bridge, '_monitor_client') as monitor, \
                patch.object(connections, '_sw_process_list', processes), \
                patch.object(connections, 'load', return_value={'paths': {'sldworks_exe': 'example'}}) as load, \
                patch.object(connections, 'summary', return_value=load.return_value), \
                patch.object(connections, 'save') as save, \
                patch.object(bridge, 'get_sw') as launch:
            assert run('ping')['pong']
            processes.assert_not_called()
            status = run('status')
            assert status['running'] is False and not status['connected']
            for cmd in ('info', 'list', 'show'):
                assert not run(cmd)['connected']
            assert not run('doctor')['solidworks']['connected']
            api.from_active.assert_not_called()
            save.assert_not_called()
            processes.return_value = ([], '探测失败')
            assert run('status')['running'] is None
            processes.return_value = ([{'pid': 23}], None)
            assert not run('conn-probe', '--target', 'sw', '--no-com')['sw']['connected']
            client.GetActiveObject.assert_not_called()
            client.GetActiveObject.side_effect = RuntimeError('ROT unavailable')
            status = run('status')
            assert status['running'] and not status['connected'] and 'ROT unavailable' in status['error']
            assert not run('conn-probe', '--target', 'sw')['sw']['connected']
            client.GetActiveObject.side_effect = None
            doc = SimpleNamespace(GetTitle=lambda: '底板', GetPathName='', GetType=1)
            client.GetActiveObject.return_value = SimpleNamespace(
                GetProcessID=lambda: 23, RevisionNumber=lambda: '33.5', Visible=False,
                ActiveDoc=doc, GetDocumentCount=1, GetDocuments=lambda: (doc,))
            status = run('status', '--room', '结构件')
            assert status['connected'] and status['pid'] == 23 and status['visible'] is False
            assert status['revision'] == '33.5' and status['docs'][0]['title'] == '底板'
            assert run('info')['title'] == '底板'
            assert run('list')['docs'] == status['docs']
            doctor = run('doctor')
            assert doctor['solidworks']['revision'] == doctor['early_binding']['revision'] == '33.5'
            assert doctor['solidworks']['version_major'] == 33
            assert run('show')['ok']
            api.from_active.assert_called_once_with(client.GetActiveObject.return_value)
            assert run('conn-probe', '--target=sw')['sw']['revision'] == '33.5'
            with patch.object(connections, 'probe_cad', return_value={}), \
                    patch.object(connections, 'probe_cae', side_effect=lambda target: {}), \
                    patch.object(connections, 'discover_paths', return_value={}):
                assert run('conn-probe')['sw']['revision'] == '33.5'
            assert save.call_count == 4
            gate.assert_not_called()
            monitor.assert_not_called()
            launch.assert_not_called()
            client.Dispatch.assert_not_called()
            client.dynamic.Dispatch.assert_not_called()
            api._disable_snapping.assert_not_called()
            api.get_sw.assert_not_called()
            api.get_sw.return_value = client.GetActiveObject.return_value
            assert connections.probe_sw(after_launch=True)['connected']
            api.get_sw.assert_called_once()
            with patch.object(bridge, 'cmd_conn_launch', return_value={'ok': True}) as explicit:
                assert run('conn-launch', '--target', 'sw')['ok']
                explicit.assert_called_once()


if __name__ == '__main__':
    test_readonly()
    print('PASS: status / ping / doctor / info / list / show / conn-probe / conn-launch')
