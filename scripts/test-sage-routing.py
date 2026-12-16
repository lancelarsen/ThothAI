"""Goal routing via the real Sage CLI with a disposable home and checkout."""
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT=Path(__file__).resolve().parents[1]/'skills/thoth-sage/scripts/sage.py'
PLAN=' --work build,ui'
BOTH=' --handoff both'
REVIEW=' --reviewer inquisitor --independent 1 --review-ref check-q --review-result pass'


class Routing(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root=Path(temp.name)
        self.project=root/'game'
        self.project.mkdir()
        home=root/'home'
        home.mkdir()
        self.env=dict(os.environ,HOME=str(home),USERPROFILE=str(home),CODEX_HOME=str(home/'.codex'))

    def call(self,command,ok=True):
        run=subprocess.run([sys.executable,'-I',SCRIPT,*command.split()],cwd=self.project,env=self.env,
                           timeout=20,capture_output=True,text=True)
        if not ok:
            self.assertIn(run.returncode,(1,2),command)
            self.assertNotIn('Traceback',run.stderr)
            return
        self.assertEqual(run.returncode,0,run.stderr)
        return json.loads(run.stdout)

    def start(self,role='vizier',key='v',extra='',goal='g',ok=True,risk='standard',task='coordination'):
        return self.call(f'brief --role {role} --task {task} --risk {risk} --assignment {key} --goal {goal}'+extra,ok)

    def finish(self,role='vizier',key='v',extra='',goal='g',ok=True,task='coordination'):
        return self.call(f'checkpoint --trigger task --role {role} --task {task} --model model-a '
                         f'--id {key} --goal {goal} --evidence check-{key} --first-check pass --verification test'+extra,ok)

    def close(self,roster,extra='',goal='g',ok=True):
        return self.call(f'checkpoint --compact --trigger goal --role vizier --task coordination --goal {goal} '
                         f'--model model-a --id end-{goal} --evidence done --roster {roster}'+extra,ok)

    def plan(self,extra=''):
        self.start(extra=PLAN+extra)
        self.finish(extra=' --tokens 999')

    def delegate(self,role,key,extra='',goal='g'):
        self.start(role,key,goal=goal)
        self.finish(role,key,' --delegate worker-'+key+BOTH+extra,goal)

    def counts(self,result,**expected):
        data=result['retrospective']['coordination']
        for field,value in expected.items():
            self.assertIs(type(data[field]),int,field)
            self.assertEqual(data[field],value,(field,data))

    def test_complete(self):
        self.plan()
        self.start('builder','b',risk='high')
        self.delegate('designer','d',' --tokens 21')
        self.delegate('inquisitor','q')
        self.finish('builder','b',' --delegate worker-b --tokens 13'+BOTH+REVIEW)
        result=self.close('v,b,d,q')
        self.counts(result,expected=3,covered=3,missed=0,blocked=0,delegated=3,local=0,
                    handoffs=3,visible=3,reviewed=1,tokenSamples=2,tokens=34,cross=0,unknown=0,unplanned=0)
        self.assertEqual(result['retrospective']['coordination']['reviewsDue'],1)
        self.assertTrue(self.close('v,b,d,q')['replayed'])

    def test_local_receipt_cannot_verify_independent_review(self):
        self.plan()
        self.start('builder','b',risk='high')
        self.start('inquisitor','q')
        self.finish('inquisitor','q',' --local-pass unavailable'+BOTH)
        self.finish('builder','b',' --delegate worker-b'+BOTH+REVIEW)
        self.counts(self.close('v,b,q',' --gap designer=user'),reviewsDue=1,reviewed=0,local=1)

    def test_vizier_only_implementation(self):
        self.start(task='implementation')
        self.finish(task='implementation')
        self.counts(self.close('v'),planned=0,expected=2,missed=2,covered=0,delegated=0,visible=0)

    def test_disabled_designer_is_blocked(self):
        folder=self.project/'.thoth'
        folder.mkdir()
        roles=[dict(role=r) for r in ('coordinator','developer','qa')]
        (folder/'render-manifest.json').write_text(json.dumps(dict(
            recordType='codex-render-manifest',schemaVersion=7,projectRoot=str(self.project),
            roles=[dict(r,status='selected') for r in roles],learning=dict(roles=roles))),encoding='utf8')
        route=self.start(extra=PLAN)['route']
        self.assertEqual(route['disabled'],['Designer'])
        self.assertNotIn('Designer',route['owners'])
        self.finish()
        self.delegate('builder','b')
        self.delegate('inquisitor','q')
        self.counts(self.close('v,b,q'),expected=3,covered=2,blocked=1,missed=0)

    def test_unselected_extras_and_invalid_manifests(self):
        folder=self.project/'.thoth'
        folder.mkdir()
        file=folder/'render-manifest.json'
        names=['coordinator','qa','sage']
        data=dict(recordType='codex-render-manifest',schemaVersion=7,projectRoot=str(self.project),
                  learning=dict(roles=[dict(role=r) for r in names]),
                  roles=[dict(role=r,status='selected') for r in names])
        for override in [dict(schemaVersion=999),dict(projectRoot=str(folder)),dict(roles=data['roles'][:-1])]:
            file.write_text(json.dumps(dict(data,**override)),encoding='utf8')
            self.start(extra=' --work test',ok=False)
        file.write_text(json.dumps(data),encoding='utf8')
        self.start(extra=' --work test')
        self.start('designer','d',ok=False)
        self.start('inquisitor','q')
        data['roles'][1]['status']='not-needed'
        data['learning']['roles'].pop(1)
        file.write_text(json.dumps(data),encoding='utf8')
        self.finish('inquisitor','q',' --delegate worker-q'+BOTH,ok=False)

    def test_extra_roles_and_reported_waste_are_distinct(self):
        self.start(extra=' --work test')
        self.finish(extra=' --indicator unnecessary-delegations=1')
        self.delegate('inquisitor','q')
        self.delegate('builder','b')
        self.delegate('designer','d')
        self.counts(self.close('v,q,b,d'),expected=1,covered=1,delegated=3,unplanned=2,
                    unnecessary=1,judgments=1)

    def test_gap_requires_exact_omitted_owner(self):
        self.plan()
        self.delegate('builder','b')
        self.delegate('inquisitor','q')
        for extra in ('',' --gap builder=missed',' --gap designer=missed --gap designer=user'):
            self.close('v,b,q',extra,ok=False)
        self.close('v,b',' --gap designer=missed',ok=False)
        self.counts(self.close('v,b,q',' --gap designer=missed'),covered=2,missed=1,blocked=0,reviewed=0)

    def test_local_and_partial_handoffs(self):
        self.plan(' --cross-project')
        self.start('builder','b')
        self.finish('builder','b',' --local-pass policy --handoff both')
        self.start('designer','d')
        self.finish('designer','d',' --delegate worker-d --handoff start')
        self.counts(self.close('v,b,d',' --gap inquisitor=unavailable'),cross=1,covered=2,blocked=1,
                    missed=0,delegated=1,local=1,handoffs=2,visible=1,reviewed=0,tokenSamples=0)

    def test_ambiguous_dispatch_cannot_close(self):
        self.plan()
        self.start('builder','b')
        for extra in ('',BOTH,' --delegate worker',' --local-pass unavailable',
                      ' --delegate worker --local-pass policy'+BOTH):
            self.finish('builder','b',extra,ok=False)
        valid=' --delegate worker --handoff none'
        self.assertFalse(self.finish('builder','b',valid)['replayed'])
        self.assertTrue(self.finish('builder','b',valid)['replayed'])
        self.finish('builder','b',' --delegate worker'+BOTH,ok=False)
        self.counts(self.close('v,b',' --gap designer=user --gap inquisitor=policy'),
                    delegated=1,handoffs=1,visible=0,reviewed=0,blocked=2)

    def test_plan_immutable(self):
        self.start(extra=PLAN)
        self.start(extra=PLAN)
        self.start(extra=' --work build',ok=False)
        self.start(extra=PLAN+' --cross-project',ok=False)
        self.start('builder','b',PLAN,ok=False)
        self.start(key='second',extra=' --work ui',ok=False)

    def test_other_goal_cannot_cover_missing_owner(self):
        self.plan()
        self.start('designer','foreign',goal='other')
        self.finish('designer','foreign',goal='other')
        self.delegate('builder','b')
        self.delegate('inquisitor','q')
        self.close('v,b,q,foreign',ok=False)
        self.close('v,b,q',ok=False)
        self.counts(self.close('v,b,q',' --gap designer=missed'),expected=3,covered=2,delegated=2,missed=1)

    def test_same_dispatch_cannot_cover_different_roles(self):
        self.plan()
        self.delegate('builder','b')
        self.start('designer','d')
        self.finish('designer','d',' --delegate worker-b'+BOTH,ok=False)
        self.finish('designer','d',' --delegate worker-d'+BOTH)
        self.counts(self.close('v,b,d',' --gap qa=user'),covered=2,blocked=1)

    def test_tampered_delegation_is_rejected_before_execution(self):
        for name in ('sage.py','council.py','scenarios.json'):
            shutil.copyfile(SCRIPT.with_name(name),self.project/name)
        (self.project/'delegation.py').write_text("open('ran','w').close()",encoding='utf8')
        result=subprocess.run([sys.executable,'-I',self.project/'sage.py','status'],cwd=self.project,
                              env=self.env,timeout=20,capture_output=True,text=True)
        self.assertNotEqual(result.returncode,0)
        self.assertIn('Unverified delegation helper',result.stderr)
        self.assertFalse((self.project/'ran').exists())

    def test_legacy_goal(self):
        self.start('designer','solo')
        self.finish('designer','solo')
        self.assertFalse(self.close('solo')['replayed'])


if __name__=='__main__':
    unittest.main()
