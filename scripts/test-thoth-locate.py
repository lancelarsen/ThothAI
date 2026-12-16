"""Read-only routing checks using disposable project markers."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'skills/thoth/scripts/locate.py'


class Locate(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.origin = self.base / 'origin'
        self.origin.mkdir()
        (self.origin / '.git').mkdir()
        self.project = self.base / 'target'
        self.meta = self.project / '.thoth'
        self.meta.mkdir(parents=True)
        self.manifest = self.meta / 'render-manifest.json'
        self.authority = self.project / 'AGENTS.md'
        self.authority.write_text('Private instructions')
        self.config = dict(schemaVersion=7, recordType='codex-render-manifest', projectRoot=str(self.project),
                           roles=[dict(role='coordinator',status='selected'),dict(role='sage',status='not-needed')],
                           learning=dict(roles=[dict(role='coordinator')]))
        self.manifest.write_text(json.dumps(self.config))

    def route(self, *paths, ok=True):
        proc = subprocess.run([sys.executable,'-I',SCRIPT,*paths], cwd=self.origin, capture_output=True)
        self.assertEqual(proc.returncode==0,ok,proc.stderr)
        self.assertNotIn(b'Private',proc.stdout)
        return json.loads(proc.stdout)

    def test_targets(self):
        nested = self.project / 'src'
        nested.mkdir()
        rules = nested / 'AGENTS.md'
        rules.touch()
        child = nested / 'child'
        child.mkdir()
        (child / '.git').write_text('gitdir: unrelated')
        answer = self.route(self.origin/'new.py',self.authority,nested/'future'/'file',child)
        self.assertTrue(answer['multipleRoots'])
        same,other,sub,repo = answer['targets']
        self.assertFalse(same['crossing'])
        self.assertTrue(other['crossing'])
        self.assertEqual(other['roles'],['coordinator'])
        self.assertEqual(other['status'],'managed')
        self.assertEqual(sub['authority'],str(rules))
        self.assertEqual(repo['root'],str(child))
        self.assertEqual(repo['status'],'unmanaged')
        self.assertIsNone(repo['authority'])
        self.assertFalse((nested/'future').exists())

    def test_invalid_manifest_never_inherits(self):
        for raw in ('{','{}','{"recordType":"x","recordType":"y"}',
                    json.dumps(self.config|dict(projectRoot=str(self.origin))),
                    json.dumps(self.config|dict(learning=dict(roles=[dict(role='sage')]))),
                    json.dumps(self.config|dict(schemaVersion=99))):
            self.manifest.write_text(raw)
            item = self.route(self.project)['targets'][0]
            self.assertEqual(item['status'],'unavailable')
            self.assertEqual(item['roles'],[])

    def test_limits(self):
        self.route(ok=False)
        self.route(*([self.origin]*9),ok=False)
        for item in self.route('relative',self.origin/'..'/'target',self.authority/'child')['targets']:
            self.assertEqual(item['status'],'unavailable')

    def test_links(self):
        alias = self.origin/'alias'
        if os.name=='nt':
            subprocess.run(['cmd.exe','/d','/c','mklink','/J',alias,self.project],check=True,capture_output=True)
        else:
            alias.symlink_to(self.project,target_is_directory=True)
        os.link(self.manifest,self.origin/'alias.json')
        for item in self.route(alias/'new',self.project)['targets']:
            self.assertEqual(item['status'],'unavailable')

    def test_main(self):
        self.assertFalse(self.route(self.origin)['targets'][0]['main'])
        for name in ['PROJECT.md','skills/thoth/SKILL.md','skills/thoth-sage/scripts/sage.py',
                     *(f'agents/{role}/ROLE.md' for role in
                       'coordinator architect designer developer qa documentation scribe researcher security gatekeeper sage'.split())]:
            target=self.origin/name
            target.parent.mkdir(parents=True,exist_ok=True)
            target.touch()
        main = self.route(self.origin)['targets'][0]
        self.assertTrue(main['main'])
        self.assertEqual(len(main['roles']),11)


if __name__=='__main__':
    unittest.main()
