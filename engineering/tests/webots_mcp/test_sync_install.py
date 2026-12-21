"""Real sync script with isolated source/profile/state; no installed DSH paths."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
REPO=Path(__file__).resolve().parents[3]
class SyncTests(unittest.TestCase):
    def test_profile_metadata_and_downloaded_cards_survive_install_and_prune(self):
        with tempfile.TemporaryDirectory(prefix='profile-sync-') as tmp:
            root = Path(tmp)
            dsh = root / 'home'
            profile = dsh / 'profiles' / 'sample'
            ui = 'dsh-engineering-ui'
            card = profile / 'node_modules' / ui / 'dsh-sw-and-cad-card' / '逐卡' / 'R1.md'
            card.parent.mkdir(parents=True)
            card.write_text('keep')
            downloaded = card.with_name('R2.md')
            downloaded.write_text('download only')
            pkg = profile / 'package.json'
            original = {'name': 'sample', 'version': '1.0.0', 'private': False,
                        'scripts': {'test': 'local'}, 'dsh': {'profile': {'custom': [1, 2],
                        'bundles': ['@deepseek-ai/dsh-web-app', 'existing']}},
                        'dependencies': {ui: '1.2.3', 'other': 'latest'}}
            for script in ['sync-to-dsh.ps1', 'install.ps1']:
                shutil.copy2(REPO / script, root / script)
            for name in ['agent.cordis.yml', 'preset.yml', 'install-plugin.ps1', 'tools/swapi.py',
                         'tools/sw_bridge.py', 'tools/physics/material_db.py', 'tools/physics/gb_materials.json',
                         'tools/trace/private.jsonl', 'tools/run-log-archive/sample.json', 'skills/demo/SKILL.md',
                         'plugins/' + ui + '/lib/index.js', 'plugins/' + ui + '/dsh-sw-and-cad-card/逐卡/R1.md']:
                path = root / 'engineering' / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('source')
            env = {k: v for k, v in os.environ.items() if k.upper() != 'PSMODULEPATH'}
            env['DSH_HOME'] = str(dsh)
            def run(script, *args):
                p = subprocess.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                                    str(root / script), '-Profile', 'sample', *args],
                                   env=env, capture_output=True, timeout=45)
                self.assertEqual(p.returncode, 0, (p.stdout + p.stderr).decode(errors='replace'))
            pkg.write_text(json.dumps(original))
            run('install.ps1', '-DryRun')
            self.assertFalse((dsh / '.agent-presets').exists())
            self.assertEqual(json.loads(pkg.read_text()), original)
            run('sync-to-dsh.ps1', '-Prune')
            self.assertIn('dsh-engineering-seven-stage', json.loads(pkg.read_text())['dependencies'])
            self.assertFalse((dsh / '.agent-presets/engineering/tools/trace').exists())
            self.assertFalse((dsh / '.agent-presets/engineering/tools/run-log-archive').exists())
            self.assertEqual(json.loads(next(profile.glob('package.json.bak-sync-*')).read_text()), original)
            run('install.ps1')
            installed = json.loads(pkg.read_text(encoding='utf8'))
            for key in ('scripts', 'version', 'private'):
                self.assertEqual(installed[key], original[key])
            self.assertEqual(installed['dependencies'][ui], '1.2.3')
            self.assertEqual(installed['dsh']['profile']['custom'], [1, 2])
            self.assertEqual(installed['dsh']['profile']['bundles'], ['@deepseek-ai/dsh-web-app', ui, 'existing'])
            run('sync-to-dsh.ps1', '-Register', '-Prune')
            self.assertEqual(json.loads(pkg.read_text(encoding='utf8')), installed)
            self.assertEqual(card.read_text(), 'keep')
            self.assertEqual(downloaded.read_text(), 'download only')
            self.assertEqual(len(list(profile.glob('package.json.bak-sync-*'))), 2)

    def test_runtime_exclusion_dryrun_backups_hash_and_rollback(self):
        with tempfile.TemporaryDirectory(prefix='s07-sync-') as tmp:
            root=Path(tmp);source=root/'source';source.mkdir(); dsh=root/'dsh';state=dsh/'.agent-presets'/'engineering'/'tools';state.mkdir(parents=True)
            profile=dsh/'profiles'/'webots-test';profile.mkdir(parents=True);(profile/'package.json').write_text('{"dependencies":{"dsh-engineering-ui":"file:./node_modules/dsh-engineering-ui"}}')
            shutil.copy2(REPO/'sync-to-dsh.ps1',source/'sync-to-dsh.ps1')
            tools=source/'engineering'/'tools';tools.mkdir(parents=True)
            (tools/'code.py').write_text('new code')
            (state/'code.py').write_text('old code')
            runtime=['webots_state.json','webots_jobs.sqlite3','webots_jobs.sqlite3-wal','webots_jobs.sqlite3-shm','webots_instance.lock','mode_state.json']
            for name in runtime: (tools/name).write_text('source runtime');(state/name).write_text('live runtime')
            for parent in ('webots_runs','nested/webots_runs'):
                folder=tools/parent;folder.mkdir(parents=True);(folder/'keep.txt').write_text('must not sync')
            own=state/'webots_runs'/'own';own.mkdir(parents=True);(own/'result.json').write_text('live report')
            env={**os.environ,'DSH_HOME':str(dsh),'DSH_STATE_DIR':str(state),'DSH_ENGINEERING_ROOT':str(source/'engineering')}
            # PowerShell 7's module path cannot be reused by Windows PowerShell 5.1.
            env = {key:value for key,value in env.items() if key.upper() != 'PSMODULEPATH'}
            def run(*args):
                result=subprocess.run(['powershell.exe','-NoProfile','-ExecutionPolicy','Bypass','-File',str(source/'sync-to-dsh.ps1'),'-Profile','webots-test',*args],env=env,capture_output=True,timeout=30)
                self.assertEqual(result.returncode,0,result.stderr.decode(errors='replace'))
            run('-DryRun');self.assertEqual((state/'code.py').read_text(),'old code');self.assertFalse(list(state.rglob('*.bak-sync-*')))
            run();self.assertEqual((state/'code.py').read_bytes(),(tools/'code.py').read_bytes())
            for name in runtime: self.assertEqual((state/name).read_text(),'live runtime',name)
            self.assertFalse((state/'nested'/'webots_runs').exists());self.assertFalse((state/'webots_runs'/'keep.txt').exists());self.assertEqual((own/'result.json').read_text(),'live report')
            backups=list(state.glob('code.py.bak-sync-*'));self.assertEqual(len(backups),1);self.assertEqual(backups[0].read_text(),'old code')
            run();self.assertEqual(len(list(state.glob('code.py.bak-sync-*'))),1)
            shutil.copy2(backups[0],state/'code.py');self.assertEqual((state/'code.py').read_text(),'old code')
if __name__=='__main__':unittest.main()
