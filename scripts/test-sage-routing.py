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
        self.close('v,b,q',' --gap designer=user',ok=False)
        self.counts(self.close('v,b,q',' --gap designer=user --review-gap b=unverified'),reviewsDue=1,reviewed=0,local=1)
        self.assertEqual(self.call('mastery --role builder')['openReviews'][0]['event'],'b')

    def review_pair(self):
        self.start(extra=' --work build')
        self.finish()
        self.start('builder','b',risk='high')
        reviewer=self.start('inquisitor','q')
        self.assertEqual(reviewer['reviewTargets'],['b'])

    def test_verdict_links_after_target_and_replays(self):
        self.review_pair()
        self.finish('builder','b',' --delegate worker-b'+BOTH)
        self.assertEqual(self.call('ledger reviews --goal g')['checks'][0]['state'],'missing')
        self.finish('inquisitor','q',' --delegate worker-q --reviews b=pass'+BOTH)
        self.assertTrue(self.finish('inquisitor','q',' --delegate worker-q --reviews b=pass'+BOTH)['replayed'])
        self.assertTrue(self.finish('builder','b',' --delegate worker-b'+BOTH)['replayed'])
        self.finish('inquisitor','q',' --delegate worker-q --reviews b=fail'+BOTH,ok=False)
        self.assertEqual(self.call('mastery --role builder')['openReviews'],[])
        self.assertEqual(self.call('ledger reviews --goal g')['checks'][0]['state'],'pass')
        self.close('v,b,q',' --review-gap b=missed',ok=False)
        self.counts(self.close('v,b,q'),reviewsDue=1,reviewed=1,routingPassed=1)

    def test_review_before_subject_and_one_receipt_per_task(self):
        self.review_pair()
        self.finish('inquisitor','q',' --delegate worker-q --reviews b=pass'+BOTH)
        self.assertEqual(self.call('ledger reviews --goal g')['checks'][0]['state'],'pass')
        self.finish('builder','b',' --delegate worker-b'+BOTH+REVIEW,ok=False)
        self.assertNotIn('peer-review',[a['kind'] for a in
            self.finish('builder','b',' --delegate worker-b'+BOTH)['alerts']])
        self.start('builder','c',risk='high')
        self.finish('builder','c',' --delegate worker-c'+BOTH+REVIEW,ok=False)
        self.finish('builder','c',' --delegate worker-c'+BOTH)
        self.close('v,b,c,q',ok=False)
        self.close('v,b,c,q',' --review-gap c=missed --review-gap c=missed',ok=False)
        self.counts(self.close('v,b,c,q',' --review-gap c=unavailable'),reviewsDue=2,reviewed=1,routingPassed=0)

    def test_failed_verdict_does_not_become_approval(self):
        self.review_pair()
        self.finish('builder','b',' --delegate worker-b'+BOTH)
        self.finish('inquisitor','q',' --delegate worker-q --reviews b=fail'+BOTH)
        self.assertTrue(self.call('mastery --role builder')['openReviews'])
        self.assertEqual(self.call('history --event b')[0]['first_pass'],1)
        self.counts(self.close('v,b,q'),reviewsDue=1,reviewed=1,routingPassed=0)

    def test_reject_review_by_ineligible_task(self):
        self.review_pair()
        self.start('builder','elsewhere',goal='different',risk='high')
        self.start('watchman','w')
        self.finish('watchman','w',' --delegate w --reviews b=pass'+BOTH,ok=False)
        self.finish('inquisitor','q',' --delegate reviewer --reviews='+BOTH,ok=False)
        for claim in ('elsewhere=pass','q=pass','v=pass','b=skip','b=pass=pass'):
            self.finish('inquisitor','q',' --delegate reviewer --reviews '+claim+BOTH,ok=False)
        self.finish('inquisitor','q',' --local-pass small --reviews b=pass'+BOTH,ok=False)
        self.call('checkpoint --trigger task --role inquisitor --task coordination --id q '
                  '--evidence unknown-q --first-check unknown --reason unavailable '
                  '--delegate worker-q --reviews b=pass'+BOTH,ok=False)
        self.assertEqual(self.call('ledger reviews --goal g')['checks'][0]['state'],'missing')

    def test_failed_reviewer_assignment_cannot_supply_legacy_credit(self):
        self.review_pair()
        self.call('checkpoint --trigger task --role inquisitor --task coordination --id q '
                  '--evidence check-q --first-check fail --verification test --delegate worker-q'+BOTH)
        self.finish('builder','b',' --delegate worker-b'+BOTH+REVIEW)
        self.assertEqual(self.call('ledger reviews --goal g')['checks'][0]['state'],'missing')
        self.close('v,b,q',ok=False)

    def test_task_only_peer_does_not_supply_shared_evidence(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        self.call('register-main')
        self.review_pair()
        self.finish('builder','b',' --delegate worker-b'+BOTH)
        self.finish('inquisitor','q',' --delegate worker-q --scope task --reviews b=pass'+BOTH)
        self.assertFalse(self.call('mastery --role builder')['openReviews'])
        import sqlite3
        from contextlib import closing
        with closing(sqlite3.connect(Path(self.env['HOME'])/'.thoth-sage/journal.sqlite')) as db:
            local=db.execute('SELECT project FROM authority').fetchone()[0]
            raw=api['observations'](db,local,False)
            self.assertFalse(any(r.get('review_ref') for r in raw))
            summary=json.loads(db.execute('SELECT data FROM rollups WHERE project=?',(local,)).fetchone()[0])
            self.assertEqual(summary['roles']['developer']['openReviews'],1)

    def test_first_cause_and_routing_are_independent(self):
        self.start(extra=' --work test')
        self.delegate('inquisitor','q')
        self.call('ledger check --assignment v --result revise --verification test --cause integration --evidence first')
        self.call('ledger check --assignment v --result pass --verification test --evidence final')
        self.call('checkpoint --trigger task --id v --role vizier --task coordination --evidence final')
        self.counts(self.close('v,q'),routingPassed=1)
        summary=self.call('ledger status')['vizierRevisions']
        self.assertEqual(summary,dict(firstMisses=1,recovered=1,sameGoalAsPeer=0,firstCauses={'integration':1}))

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
