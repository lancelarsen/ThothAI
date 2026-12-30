"""Isolated skill review and comparison checks. No live journal or model calls."""
import json
from pathlib import Path
import runpy
from contextlib import closing
import sqlite3
from types import SimpleNamespace
import unittest

SCRIPT=Path(__file__).resolve().parents[1]/'skills/thoth-sage/scripts/sage.py'


def task(*skills,**changes):
    uses=[dict(name=s,outcome='neutral',tokens=None) for s in skills]
    row=dict(trigger='task',role='developer',task='private-task',risk='standard',model='model',
             instruction_version='rev',release='build',first_pass=1,correct=1,redo=0,tokens=100,
             seconds=20,skill=uses,no_skills=not uses)
    return dict(row,**changes)


class SkillEvidence(unittest.TestCase):
    def setUp(self):
        self.api=runpy.run_path(str(SCRIPT))
        self.db=sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.api['skill_schema'](self.db)
        self.db.execute('CREATE TABLE events(project,at,data)')
        self.db.execute('CREATE TABLE attempts(project,receipt)')
        self.trials={}
        self.passed=dict(rounds=2,wins=2,losses=0,ties=0,eligible=True,blocked=False,tokens=400)
        env=self.api['skill_performance'].__globals__
        env['skill_trials']=lambda db,p,r:self.trials if (p,r)==('local','developer') else {}
        env['SKILL_KITS']={'developer':dict(preferred=['core'],optional=[],experimental=['probe'])}

    def stats(self,rows):
        return self.api['skill_performance'](self.db,'local','developer',rows)

    def review(self,decision,receipt,**changes):
        opts=dict(skill='probe@1',role='developer',reviewer='qa',decision=decision,evidence=receipt)
        return self.api['skill_review'](self.db,'local',SimpleNamespace(**dict(opts,**changes)))

    def test_coverage_and_attribution(self):
        known=task('core@1','probe@1',first_pass=None,seconds=None)
        known['skill'][0]['tokens']=0
        known['skill'][1]['outcome']='unknown'
        data=self.stats([known,task(),task(no_skills=False),task('other',scope='personal'),
                         task('other',role='qa'),task('other',trigger='failure')])
        self.assertEqual(data['coverage'],dict(tasks=3,used=1,none=1,unknown=1,bundles=1))
        items={s['name']:s for s in data['items']}
        self.assertEqual(set(items),{'core@1','probe@1'})
        self.assertEqual(items['core@1']['tokenSamples'],1)
        probe=items['probe@1']
        self.assertEqual(probe['state'],'experimental')
        for k in ('tokens','tokenSamples','firstChecked','checked','secondSamples'):
            self.assertEqual(probe[k],0,k)

    def test_model_coverage_matches_comparisons(self):
        api=self.api
        baseline=[task(scope='project',level=None)]*5
        decline=[task('probe@1',scope='project',level=None,first_pass=0)]*5
        for model in ('Unknown','Auto','Default','unavailable','Unspecified',None,'m-2.4'):
            with self.subTest(model=model):
                rows=[dict(r,id=str(i),model=model) for i,r in enumerate(baseline+decline)]
                expected=10 if model=='m-2.4' else 0
                self.assertEqual(api['delegation'].comparison(rows)['modelSamples'],expected)
                self.assertEqual(api['delegation'].impact(rows)['developer']['modeled'],expected)
                self.assertEqual(api['coverage'](rows)['model'],expected)
                self.assertEqual(api['measurement'](rows)['measured'],expected)
                self.assertEqual(api['report'](rows,5)[0]['investigate'],['first_pass'] if expected else [])
                self.assertEqual(bool(api['collective_counts'](rows)),bool(expected))
                self.assertEqual(bool(api['collective_counts'](baseline+rows[5:])),bool(expected))
                self.assertEqual(api['changes'](rows[0],baseline),['model'] if expected else [])
                self.assertEqual(api['changes'](baseline[0],rows),['model'] if expected else [])
                self.assertEqual(rows[0]['model'],model)

    def test_bundle_matching_and_privacy(self):
        a=[task('core@1','extra@2') for i in range(5)]
        b=[task('probe@1','extra@2','core@1',tokens=120,first_pass=0) for i in range(5)]
        counts=self.api['collective_counts']
        summary=counts(a+b)
        self.assertEqual(summary['Skill.developer.tokens.worse'],1)
        self.assertNotIn('probe',str(summary))
        self.assertNotIn('private',str(summary))
        self.assertIn('probe@1',str(self.api['collective'](a+b)))
        for diff in (dict(model='unknown'),dict(risk='low'),dict(release='next'),
                     dict(instruction_version='new'),dict(scope='personal'),dict(task='other')):
            self.assertNotIn('Skill',str(counts(a+b[:-1]+[dict(b[-1],**diff)])))
        self.assertFalse(counts(a+b[:-1]+[task('core@2','extra@2','probe@1')]))
        self.assertFalse(counts([task(no_skills=False)]*5+[task('core@1')]*5))
        self.assertFalse(counts([task()]*5+b))
        items={s['name']:s for s in self.stats(a+b)['items']}
        self.assertEqual(set(items['probe@1']['flags']),{'Expensive','Deteriorating','Redundant'})
        self.assertNotIn('Expensive',items['core@1']['flags'])
        b[0]['tokens']=None
        self.assertNotIn('tokens',str(counts(a+b)))
        self.assertNotIn('Expensive',next(s for s in self.stats(a+b)['items'] if s['name']=='probe@1')['flags'])

    def test_deterioration_and_conflicting_versions(self):
        rows=[task('probe@1') for i in range(9)]+[task('probe@1',correct=0,first_pass=0)]
        self.assertNotIn('Deteriorating',self.stats(rows[1:])['items'][0]['flags'])
        self.assertIn('Deteriorating',self.stats(rows)['items'][0]['flags'])
        mixed=[task('probe@1','probe@2')]
        self.assertTrue(all('Conflicting' in i['flags'] for i in self.stats(mixed)['items']))
        self.assertFalse(list(self.api['skill_comparisons']([task('probe@1')]*5+mixed*5)))

    def test_review_history_and_reversal(self):
        self.trials['probe@1']=self.passed
        self.assertEqual(self.review('graduate','r1')['state'],'graduated')
        self.assertEqual(self.review('retire','r2')['state'],'retired')
        self.trials['probe@1']=dict(self.passed,blocked=True)
        with self.assertRaises(ValueError):
            self.review('reverse','r3')
        self.assertEqual(self.stats([])['items'][0]['state'],'retired')
        self.trials['probe@1']=self.passed
        self.assertEqual(self.review('reverse','r3')['state'],'graduated')
        with self.assertRaises(ValueError):
            self.review('reverse','r4')
        with self.assertRaises(ValueError):
            self.review('retire','r1')
        self.trials['probe@2']=self.passed
        self.assertIn('Conflicting',next(s for s in self.stats([])['items'] if s['name']=='probe@2')['flags'])
        with self.assertRaises(ValueError):
            self.review('graduate','r4',skill='probe@2')
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM skill_reviews').fetchone()[0],3)
        self.assertFalse(self.api['skill_performance'](self.db,'other','developer',[])['items'])
        self.assertNotIn('r3',str(self.stats([])))

    def test_rated_warnings_and_graduation_hold(self):
        rows=[task('probe@1',evidence='task-reference') for i in range(5)]
        for row,rating in zip(rows,['helped','hindered','hindered','neutral','hindered']):
            row['skill'][0]['outcome']=rating
            self.db.execute('INSERT INTO events VALUES(?,?,?)',('local','today',json.dumps(row)))
        self.assertEqual(self.stats(rows[:-1])['items'][0]['flags'],[])
        self.assertEqual(set(self.stats(rows)['items'][0]['flags']),{'Conflicting','Deteriorating'})
        self.trials['probe@1']=self.passed
        with self.assertRaises(ValueError):
            self.review('graduate','r1')
        with self.assertRaises(ValueError):
            self.review('retire','task-reference')

    def test_review_requires_bound_evidence(self):
        for s in ('probe','probe@unknown','probe@1','../secret'):
            with self.assertRaises(ValueError):
                self.review('retire','r1',skill=s)
        self.db.execute('INSERT INTO events VALUES(?,?,?)',('local','today',json.dumps(task('probe@1'))))
        with self.assertRaises(ValueError):
            self.review('graduate','r1')
        self.trials['probe@1']=dict(self.passed,eligible=False)
        with self.assertRaises(ValueError):
            self.review('graduate','r1')
        self.trials['probe@1']=dict(self.passed,tokens=None)
        with self.assertRaises(ValueError):
            self.review('graduate','r1')
        self.trials['probe@1']=self.passed
        for change in (dict(reviewer='developer'),dict(reviewer='other'),dict(skill='probe@2')):
            with self.assertRaises(ValueError):
                self.review('graduate','r1',**change)
        with self.assertRaises(ValueError):
            self.review('graduate','../receipt')
        self.assertEqual(self.review('retire','r1')['state'],'retired')
        self.assertEqual(self.review('reverse','r2')['state'],'experimental')


class CliTests(unittest.TestCase):
    def setUp(self):
        import os, tempfile
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base=Path(tmp.name)
        self.root=self.base/'site'
        self.home=self.base/'account'
        self.home.mkdir()
        self.env=dict(os.environ, HOME=str(self.home), USERPROFILE=str(self.home))
        self.local=self.root/'.thoth/local'
        self.local.mkdir(parents=True)
        (self.local/'.gitignore').write_bytes(b'*\n')
        for role in ('developer','qa','scribe'):
            p=self.root/'agents'/role/'ROLE.md'
            p.parent.mkdir(parents=True)
            p.write_text('Use the current policy.')
        self.call('register-main')
        self.journal=self.home/'.thoth-sage/journal.sqlite'

    def call(self,command,ok=True,data=None):
        import subprocess,sys
        r=subprocess.run([sys.executable,'-I',SCRIPT,*command.split()],cwd=self.root,env=self.env,
                         capture_output=True,timeout=30,input=data.encode() if data else None)
        self.assertEqual(r.returncode,0 if ok else 1,r.stderr)
        if ok:
            return json.loads(r.stdout)

    def test_owner_and_withdrawal(self):
        for name in ('one','two','three'):
            self.call(f'brief --role builder --assignment {name} --task parser')
        used='ledger skills --assignment one --skill example-private@1=helped,30'
        self.assertEqual(self.call(used),self.call(used))
        self.call(used.replace('30','31'),False)
        self.call('ledger skills --assignment two --no-skills')
        cmd='checkpoint --compact --trigger task --role builder --task parser --model experiment --evidence check --verification test --first-check pass --id '
        self.call(cmd+'one --tokens 12',False)
        self.call(cmd+'one --no-skills',False)
        self.call(cmd+'one --skill second=neutral')
        self.assertTrue(self.call(cmd+'one --skill second=neutral')['replayed'])
        self.call(used,False)
        self.call(cmd+'two --skill third=helped',False)
        self.call(cmd+'two')
        self.assertIn('skills',self.call(cmd+'three')['unmeasured'])
        view=self.call('skills status --role builder')['performance']
        self.assertEqual(view['coverage'],dict(tasks=3,used=1,none=1,unknown=1,bundles=1))
        self.assertEqual(len(view['items']),2)
        self.assertEqual(self.call('skills status --role qa')['performance']['items'],[])
        html=(self.local/'mastery.html').read_text(encoding='utf8')
        self.assertIn('Skill Performance',html)
        self.assertIn('example-private@1',html)
        with closing(sqlite3.connect(self.journal)) as db, db:
            data=db.execute('select data from rollups').fetchone()[0]
            self.assertNotIn('example-private',data)
            self.assertEqual(json.loads(data)['roles']['developer']['usage.bundles'],1)
        self.call('automation off')
        self.call('skills status --role builder',False)
        self.call('ledger skills --assignment one --no-skills',False)
        with closing(sqlite3.connect(self.journal)) as db, db:
            self.assertEqual(db.execute('select count(*) from rollups').fetchone()[0],0)

    def round(self,n,excess=False):
        cmd='skills screen --role builder'
        plan=self.call(cmd)['plan']
        with closing(sqlite3.connect(self.journal)) as db, db:
            project=db.execute('SELECT project FROM authority').fetchone()[0]
            key=runpy.run_path(str(SCRIPT))['skill_screen'](db,project,'developer')[1]
        # Synthetic first answers with one improvement. A new round reverses arm order.
        self.assertEqual(plan['cases'][0]['arm'],'baseline' if n==1 else 'candidate')
        miss=('A' if key[0]=='B' else 'B')+key[1:]
        answers=miss+key if n==1 else key+miss
        res=str(n)*64
        ticket=plan['ticket']
        reserve=f'{cmd} --reserve {ticket} --session {res}'
        self.assertTrue(self.call(reserve)['reserved'])
        self.assertFalse(self.call(reserve)['reserved'])
        second=121 if excess else 110
        result=f'{cmd} --reservation {res} --ticket {ticket} --answers {answers} --model stable --effort medium --ms 1200,1100 --session '+str(n+2)*64+','+str(n+4)*64+f' --costs 100,{second} --tokens {100+second}'
        self.call(result.replace(str(n+4)*64,str(n+2)*64),False)
        self.assertEqual(self.call(result)['passed'],not excess)
        self.assertTrue(self.call(result)['replayed'])
        self.call(result.replace('1200','1500'),False)

    def work(self,n,invalid=False):
        cmd='skills exam --role builder --skill l2-invariant-check@1'
        plan=self.call(cmd)['plan']
        with closing(sqlite3.connect(self.journal)) as db, db:
            project=db.execute('SELECT project FROM authority').fetchone()[0]
            seed=runpy.run_path(str(SCRIPT))['skill_screen'](db,project,'developer',plan['skill'])[1]
        example=runpy.run_path(str(Path(__file__).with_name('test-sage-exams.py')))['example']
        correct=example('developer',seed)
        body=dict(candidate=json.dumps(correct),baseline='bad private text' if invalid else json.dumps(correct[:-1]))
        self.assertEqual(plan['cases'][0]['arm'],'baseline' if n==1 else 'candidate')
        res=str(n)*64
        ticket=plan['ticket']
        self.assertTrue(self.call(f'{cmd} --reserve {ticket} --session {res}')['reserved'])
        submit=f'{cmd} --reservation {res} --ticket {ticket} --model stable --effort medium --ms 1100,1200 --session '+str(n+2)*64+','+str(n+4)*64+' --costs 100,100 --tokens 200'
        self.call(submit,False,data='{"candidate":"","candidate":"","baseline":""}')
        self.call(submit,False,data=json.dumps({'baseline':body['baseline']}))
        result=self.call(submit,data=json.dumps(body))
        self.assertEqual(result['passed'],not invalid)
        self.assertEqual(result['blocked'],invalid)
        self.assertNotIn(body['candidate'],json.dumps(result))
        self.assertTrue(self.call(submit,data=json.dumps(body))['replayed'])
        self.call(submit,False,data=json.dumps(dict(body,candidate='[]')))
        if invalid:
            self.assertEqual(result['wins'],0)
            self.assertNotIn(body['baseline'],self.call('skills status --role builder').__str__())

    def test_invalid_work(self):
        self.work(1,True)

    def test_activation(self):
        self.call('brief --role qa --assignment q --task regression --stack web')
        skill='l2-regression-hunter@1'
        use='skills use --assignment q --skill '+skill
        self.call(use.replace('hunter','bad'),False)
        self.call('skills distill --role qa --skill '+skill)
        self.assertIn('q',self.call('ledger status')['pendingSkills'])
        self.assertEqual(self.call(use),self.call(use))
        self.assertFalse(self.call('ledger status')['pendingSkills'])
        self.call('ledger skills --assignment q --no-skills',False)
        close='checkpoint --trigger task --role qa --task regression --id q --first-check pass --verification test --model exact --evidence test'
        self.call(close+' --skill '+skill+'=helped')
        self.call(use,False)
        history=self.call('history')[-1]
        self.assertEqual(history['stack'],'web')
        self.assertEqual(history['skill'],[dict(name=skill,outcome='helped',tokens=None,source='method')])

    def test_minimal_adapter(self):
        self.env.update(CODEX_SESSION_ID='session',CODEX_THREAD_ID='thread')
        self.call('model-source on')
        self.call('brief --role qa --assignment z --task verify --direct')
        event=dict(session='session',thread='thread',assignment='z',skill='example@v2',completed=True,event='a'*64)
        def send(ok=True,**patch):
            return self.call('ledger invocation',ok,data=json.dumps(dict(event,**patch)))
        self.assertFalse(send())
        self.call('skills adapter on')
        send(False,extra='private')
        send(False,skill='example@unknown')
        send(False,completed=False)
        send(False,skill='L2-invariant-check@1')
        send(False,skill='owner-receipts@1')
        self.assertFalse(send(thread='other')['attached'])
        self.assertTrue(send()['attached'])
        self.assertTrue(send()['replayed'])
        self.call('brief --role builder --assignment y --task verify --direct')
        self.assertFalse(send(assignment='y')['attached'])
        self.call('checkpoint --trigger task --role qa --id z --task verify --first-check pass --verification test --model exact --evidence test')
        self.assertEqual(self.call('history')[-1]['skill'][0]['source'],'adapter')
        send(False,assignment='y')
        self.call('model-source off')
        self.assertFalse(send())
        self.assertEqual(self.call('skills adapter status')['adapter'],'off')

    def test_context_and_health(self):
        for role in ('architect','designer','gatekeeper','researcher','security','coordinator','documentation','sage'):
            p=self.root/'agents'/role/'ROLE.md'
            p.parent.mkdir(parents=True)
            p.write_text('Consult the current contract.')
        self.assertFalse(self.call('skills health')['issues'])
        for role,task,expected in [('architect','migration','l2-design-challenge'),('designer','visual','l2-visual-fidelity'),
                                   ('qa','regression','l2-regression-hunter'),('qa','testing','l2-invariant-check')]:
            result=self.call('brief --risk high --stack web --role '+role+' --task '+task)
            self.assertLessEqual(len(json.dumps(result,separators=(',',':')).encode()),2450)
            self.assertEqual(result['kit']['experimental'][0],expected+'@1')
            card=self.call('skills distill --role '+role+' --skill '+expected+'@1')
            self.assertLess(card['words'],card['fullWords'])
        for stack,expected in [('microsoft','microsoft-docs'),('openai','openai-docs')]:
            self.assertEqual(self.call('brief --role researcher --task discovery --stack '+stack)['kit']['optional'][0],expected)
        self.call('skills distill --role qa --skill l2-design-challenge@1',False)

    def test_trial_gates(self):
        self.call('brief --role builder --task parser --assignment a')
        self.call('checkpoint --compact --trigger task --role builder --id a --task parser --model stable --first-check pass --verification test --skill l2-invariant-check@1=helped --evidence private-note')
        preview=self.call('academy --next --with-skills')['due'][0]
        self.assertEqual(preview['level'],'exam')
        self.assertFalse(self.call('academy --next --with-skills --role scribe')['due'])
        self.assertNotIn('private-note',str(preview))
        decision='skills review --role builder --skill l2-invariant-check@1 --reviewer qa --decision '
        self.work(1)
        self.call(decision+'graduate --evidence review1',False)
        with closing(sqlite3.connect(self.journal)) as db, db:
            db.execute("UPDATE practice_cost SET at='2020-01-01'")
        self.work(2)
        self.call(decision.replace('reviewer qa','reviewer developer')+'graduate --evidence review1',False)
        self.call(decision.replace('reviewer qa','reviewer watchman')+'graduate --evidence review1',False)
        self.call('brief --role qa --assignment check1 --task audit')
        self.call('ledger check --assignment check1 --result pass --evidence shared --verification test')
        self.call(decision+'graduate --evidence shared',False)
        self.call(decision+'graduate --evidence review1')
        def kit():
            return self.call('brief --role builder --task parser')['kit']
        self.assertIn('l2-invariant-check@1',kit()['recommended'])
        self.call(decision+'retire --evidence review1',False)
        self.call(decision+'retire --evidence review2')
        self.assertNotIn('recommended',kit())
        self.call(decision+'reverse --evidence review3')
        self.assertTrue(kit()['recommended'])
        self.assertEqual(len(self.call('skills status --role builder')['history']),3)

    def test_cost_veto(self):
        self.round(1,True)
        data=self.call('skills status --role developer')
        self.assertTrue(data['performance']['items'][0]['trial']['blocked'])
        self.assertFalse(data['kit']['recommended'])
        self.call('skills screen --role developer',False)


if __name__=='__main__':
    unittest.main()
