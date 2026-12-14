"""End-to-end isolated Sage CLI checks. No user journal or model access."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

SCRIPT=Path(__file__).resolve().parents[1]/'skills/thoth-sage/scripts/sage.py'
PROPOSAL='--event a --context maps --problem inconsistent-design --change reuse-reference --destination charter --exception accessibility'
CHECKPOINT='checkpoint --role designer --model model-a --task map --evidence local-evidence'
CANDIDATE=CHECKPOINT+' --trigger approval --level validated --lesson private-key --correct 1 --scope universal '+PROPOSAL.split(' ',2)[2]


class Sage(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        for name in ['main','game','other','home']:
            (self.root/name).mkdir()
        self.env=dict(os.environ,HOME=str(self.root/'home'),USERPROFILE=str(self.root/'home'))
        self.record='record --role designer --model model-a --task map --evidence private-project --lesson private-key --correct 1'

    def call(self,command,project='game',ok=True,data=None,code=1):
        result=subprocess.run([sys.executable,'-I',SCRIPT,*command.split()],cwd=self.root/project,env=self.env,
                              capture_output=True,text=True,input=json.dumps(data) if data else None,timeout=20)
        self.assertEqual(result.returncode,0 if ok else code,result.stderr)
        if ok:
            return json.loads(result.stdout)

    def test_effective_model(self):
        import datetime
        import runpy
        import uuid
        from unittest.mock import patch
        read = runpy.run_path(str(SCRIPT))['effective_model']
        now = datetime.datetime.now(datetime.timezone.utc)
        thread = str(uuid.UUID(int=(int(now.timestamp()*1000) << 80) | (7 << 76) | (2 << 62)))
        session = str(uuid.uuid4())
        env = dict(self.env,CODEX_THREAD_ID=thread,CODEX_SESSION_ID=session,
                   CODEX_TOOL_CALL_ID='exec-'+str(uuid.uuid4()),CODEX_HOME=str(self.root/'home/.codex'))
        day = Path(env['CODEX_HOME'])/'sessions'/now.strftime('%Y/%m/%d')
        day.mkdir(parents=True)
        path = day/('rollout-test-'+thread+'.jsonl')
        def record(kind, **payload):
            return json.dumps(dict(timestamp=now.isoformat(),type=kind,payload=payload),separators=(',',':'))+'\n'
        meta = record('session_meta',id=thread,session_id=session,cwd=str(Path.cwd()))
        ctx = record('turn_context',turn_id='abc',cwd=str(Path.cwd()),model='example-1')
        call = record('response_item',type='custom_tool_call',name='exec')
        usage = record('token_usage_record',session_id=session,thread_id=thread,turn_id='abc',model='example-1')
        base = meta + meta.replace(thread,'parent') + ctx + call + usage
        with patch.dict(os.environ,env):
            path.write_text(base)
            self.assertEqual(read(),'example-1')
            for bad in [meta+ctx+call, base+ctx, base+usage.replace('example-1','other'),
                        base.replace(session,'unrelated'),base.replace(thread,'unrelated'),
                        base.replace('example-1','bad/model'),base.replace(call,''),
                        base.replace(now.isoformat(),(now-datetime.timedelta(hours=1)).isoformat()),
                        base + record('response_item',type='custom_tool_call_output'),base[:-2]]:
                path.write_text(bad)
                self.assertEqual(read(),'unknown')
            path.write_text(base)
            with patch.dict(os.environ,{'CODEX_TOOL_CALL_ID':'missing'}):
                self.assertEqual(read(),'unknown')
            duplicate = day/('rollout-dup-'+thread+'.jsonl')
            duplicate.write_text(base)
            self.assertEqual(read(),'unknown')
            duplicate.unlink()
            try:
                os.link(path,day/'other')
            except OSError:
                return
            self.assertEqual(read(),'unknown')


    def test_academy(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        root=self.root/'main'
        for name in api['ROLES']:
            charter=root/'agents'/('coordinator' if name=='chief' else name)/'ROLE.md'
            charter.parent.mkdir(parents=True)
            charter.write_text('Follow the active guide.')
        self.call('register-main','main')
        due=self.call('academy','main')['due']
        self.assertEqual(len(due),11)
        for row in due:
            role=row['role']
            answers=[]
            for case in row['cases']:
                self.assertNotIn('answer',case)
                grades=[letter for letter in 'ABCD' if api['grade_case'](role,case['variant'],letter)['passed']]
                self.assertEqual(len(grades),1)
                answers.extend(grades)
            self.assertNotEqual(*answers)
        item=due[0]
        role=item['role']
        answer=''.join(api['academy_key'](role,c['variant']) for c in item['cases'])
        cmd=f"academy --role {role} --ticket {item['ticket']} --model model-v1 --session "+'a'*64+' --answers '
        self.assertTrue(self.call(cmd+answer,'main')['passed'])
        self.assertTrue(self.call(cmd+answer,'main')['replayed'])
        self.call(cmd+'XX','main',False)
        self.assertEqual(len(self.call('academy','main')['due']),10)
        self.assertEqual(self.call('history','main'),[])
        self.call('academy --role chief','game',False)
        (root/'agents/coordinator/ROLE.md').write_text('Different four word guide.')
        self.assertEqual(len(self.call('academy','main')['due']),11)
        self.call(cmd+answer,'main',False)
        updated=self.call('academy --next','main')['due'][0]
        self.assertEqual(updated['level'],'assessment')
        reserve='b'*64
        self.assertTrue(self.call('academy --reserve '+updated['ticket']+' --role chief --session '+reserve,'main')['reserved'])
        trial='academy --role chief --ticket '+updated['ticket']+' --answers XX --session '+'c'*64+' --model m1 --tokens 7710 --reservation '+reserve
        self.assertFalse(self.call(trial,'main')['passed'])
        self.assertTrue(self.call(trial,'main')['replayed'])
        self.call('automation off','main')
        self.call('academy','main',False)

    def test_mentoring(self):
        root=self.root/'main'
        local=root/'.thoth/local'
        local.mkdir(parents=True)
        (local/'.gitignore').write_bytes(b'*\n')
        for role in ('designer','qa','researcher'):
            charter=root/'agents'/role/'ROLE.md'
            charter.parent.mkdir(parents=True)
            charter.write_text('Check the guide.')
        self.call('register-main','main')
        def report(role):
            return (local/'agents'/role/'PERFORMANCE.md').read_text(encoding='utf8')
        def stage(name):
            self.assertIn('private-key ('+name+')',report('designer'))
        cmd=CHECKPOINT+' --lesson private-key --trigger '
        self.call(cmd+'task --id o --correct 1','main')
        stage('observed')
        self.call(cmd+'task --id p --level recorded','main')
        stage('proposed')
        self.call(cmd+'task --id a --level applied','main')
        stage('practicing')
        self.call(cmd+'approval --id bad --stage established --correct 1','main',False)
        self.call(CANDIDATE+' --id v','main')
        stage('validated')
        self.assertIn('inconsistent-design',report('qa'))
        self.assertNotIn('private-key',report('qa'))
        self.assertNotIn('inconsistent-design',report('researcher'))
        self.call(cmd+'approval --id conflict --stage established --correct 1 --repeat 1','main',False)
        self.call(cmd+'approval --id missed --stage established --correct 1 --missed 1','main',False)
        self.call(cmd+'approval --id ok --stage established --correct 1','main')
        stage('established')
        self.call(cmd+'repeat --id again --repeat 1','main')
        stage('under-review')
        self.assertNotIn('inconsistent-design',report('qa'))
        self.assertEqual(self.call('sweep --period weekly','main')['attention']['pending'],[])
        self.call('collect '+PROPOSAL.replace('--event a','--event v'),'main',False)
        self.call(cmd+'approval --id end --stage retired','main')
        stage('retired')
        self.call(CANDIDATE+' --id revive','main',False)
        self.assertIn('again',report('designer'))
        self.assertIn('Individual Development Plan',report('qa'))

    def test_measurement_coverage(self):
        cmd=CHECKPOINT+' --trigger task --id '
        self.call(cmd.replace('model-a','auto')+'auto --correct 1')
        self.assertEqual(self.call('history')[0]['model'],'unknown')
        for i in range(10):
            result=self.call(cmd+str(i)+f' --collaboration 1 --judgment {int(i<5)} --adaptability 0')
        self.assertEqual(result['comparison']['investigate'],['judgment'])
        self.assertEqual(result['comparison']['delta']['collaboration'],0)
        self.assertEqual(result['comparison']['delta']['adaptability'],0)
        self.assertNotIn('correct',result['comparison']['delta'])
        self.call(cmd+'invalid --collaboration 2',ok=False,code=2)

    def test_simplification(self):
        base=dict(model='test',effort='low',words=400)
        base['pass']=True
        pairs=[dict(case=k,kind=k,original=base,draft=dict(base,words=300)) for k in ('target','control')]
        self.assertTrue(self.call('compare-guides',data=pairs)['eligibleForReview'])
        self.call('compare-guides',data=pairs[:1],ok=False)
        pairs[1]['draft']['pass']=False
        blocked=self.call('compare-guides',data=pairs)
        self.assertEqual(blocked,dict(pairs=2,regressions=1,eligibleForReview=False))
        pairs[1]['draft']['model']='unknown'
        self.call('compare-guides',data=pairs,ok=False)

    def test_short_goal(self):
        first=CHECKPOINT+' --goal short --trigger correction --lesson style --focus inconsistent-design --diagnosis skipped --id fix1'
        item=self.call(first)
        self.assertFalse(item['development']['priorLesson'])
        self.assertTrue(self.call(first+' --compact')['replayed'])
        self.assertTrue(self.call(first.replace('fix1','fix2').replace('local-evidence','other'))['development']['repeated'])
        self.call(CHECKPOINT+' --goal other --id alt --trigger task --correct 1')
        self.call(CHECKPOINT+' --goal short --id personal --scope personal --trigger task --tokens 10000')
        cmd=CHECKPOINT+' --goal short --id done --trigger task --tokens 45 --redo 1 --correct 1'
        self.assertEqual(self.call(cmd+' --compact')['phase'],'monitor')
        milestone=self.call(CHECKPOINT+' --goal short --id m --trigger milestone')
        self.assertEqual(milestone['development']['practice']['designer']['level'],'assessment')
        self.call(CHECKPOINT+' --goal short --id wrong --trigger goal',ok=False)
        goal=CHECKPOINT.replace('designer','vizier')+' --goal short --trigger goal --id close'
        saved=self.call(goal)['development']
        self.assertEqual(saved,self.call('retrospective --id close'))
        metrics=saved['retrospective']['roles']['designer']
        self.assertEqual((metrics['tasks'],metrics['tokensReported'],metrics['corrections']),(1,45,2))
        self.assertTrue(self.call(goal)['replayed'])
        self.call(goal+'2',ok=False)
        self.assertNotIn('local-evidence',json.dumps(saved))

    def test_early_coaching(self):
        for i in range(10):
            event=self.call(CHECKPOINT+f' --id t{i} --trigger task --correct 1')
            review=event['development']
            if i+1 in (1,3,5,10):
                self.assertEqual(review['phase'],{1:'observe',3:'preliminary',5:'baseline',10:'formal'}[i+1])
            self.assertEqual(review['comparableTasks'],i+1)
        self.assertIsNone(self.call(CHECKPOINT.replace('model-a','unknown')+' --id u --trigger task --correct 1')['development']['comparableTasks'])

    def test_activity(self):
        import runpy, datetime
        from unittest.mock import patch
        api=runpy.run_path(str(SCRIPT))
        start=datetime.datetime(2026,1,1,8,tzinfo=datetime.timezone.utc)
        with patch.dict(os.environ,self.env):
            db=api['journal']()
            self.addCleanup(db.close)
            def tick(minute):
                at=(start+datetime.timedelta(minutes=minute)).isoformat()
                event=dict(id=str(minute),role='designer',scope='project',model='unknown',task='design',trigger='task')
                db.execute('INSERT INTO events VALUES(?,?,?,?)',('p',event['id'],at,json.dumps(event)))
                return api['continuous'](db,'p',event,at,None)
            for n in (0,120,150,180):
                self.assertEqual(tick(n)['checks'],[])
            self.assertEqual(tick(210)['checks'],['active-90m'])
            self.assertEqual(tick(1440)['checks'],['daily'])
            self.assertEqual(tick(1441)['checks'],[])

    def test_reserved_practice(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        for project in ('game','other','main'):
            meta=self.root/project/'.thoth'
            folder=meta/'agents/designer'
            folder.mkdir(parents=True)
            (folder/'ROLE.md').write_text('Read policy')
            (meta/'render-manifest.json').write_text(json.dumps(dict(recordType='codex-render-manifest',
                learning=dict(roles=[dict(role='designer')]))))
            self.assertFalse(self.call('academy --next',project)['due'])
            self.call(CHECKPOINT+' --id lost --trigger correction --focus missed-recall',project)
        for index,project in enumerate(('game','other')):
            q=self.call('academy --next',project)['due'][0]
            self.assertEqual((q['focus'],q['level']),('missed-recall','practice'))
            ticket=q['ticket']
            key='a'*64
            cmd='academy --role designer --reserve '+ticket+' --session '
            self.assertTrue(self.call(cmd+key,project)['reserved'])
            self.assertFalse(self.call(cmd+'b'*64,project)['reserved'])
            self.assertFalse(self.call('academy --next',project)['due'])
            if index:
                self.call('academy --abandon '+key+' --tokens 3999',project)
                self.assertEqual(self.call('academy --next',project)['budget']['incomplete'],1)
            else:
                answers=''.join(api['academy_key']('designer',c['variant'],q['focus']) for c in q['cases'])
                submit='academy --role designer --ticket '+ticket+' --answers '+answers+' --session '+'c'*64+' --model m1'
                self.call(submit,project,False)
                receipt=submit+' --tokens 7900 --reservation '+key
                self.assertTrue(self.call(receipt,project)['passed'])
                self.assertTrue(self.call(receipt,project)['replayed'])
                self.assertEqual(self.call('academy --next',project)['budget']['projectTokens'],7900)
        self.assertFalse(self.call('academy --next','main')['due'])
        self.assertEqual(len(self.call('academy','main')['due']),1)
        self.call('automation off','main')
        self.call('academy --next','main',False)


    def test_main_profiles(self):
        root=self.root/'main'
        local=root/'.thoth/local'
        local.mkdir(parents=True)
        (local/'.gitignore').write_bytes(b'*\n')
        roles='coordinator architect designer developer documentation gatekeeper qa researcher scribe security sage'.split()
        for role in roles:
            charter=root/'agents'/role/'ROLE.md'
            charter.parent.mkdir(parents=True)
            charter.write_text('Follow project policy.')
        self.call('register-main','main')
        self.assertEqual(self.call('refresh-status','main')['performanceProfiles'],11)
        agents=local/'agents'
        self.assertEqual(sorted(p.name for p in agents.iterdir()),sorted(roles))
        for role in roles:
            self.assertTrue((agents/role/'LESSONS').is_dir())
            self.assertIn(f'.thoth/agents/{role}/LEARNINGS.md',(agents/role/'LEARNINGS.md').read_text())
            self.assertIn(f'.thoth/memory/lessons/{role}/',(agents/role/'LEARNINGS.md').read_text())
        report=agents/'coordinator/PERFORMANCE.md'
        self.assertIn('nearby passing control',(agents/'qa/PERFORMANCE.md').read_text())
        self.assertIn('backward compatibility',(agents/'architect/PERFORMANCE.md').read_text())
        self.assertEqual(len({(agents/role/'PERFORMANCE.md').read_text().split('## Coaching and Reassessment\n\n')[1].splitlines()[0] for role in roles}),11)
        self.assertIn('# Vizier Performance',report.read_text())
        legacy=b'# Chief Performance\n'
        report.write_bytes(b'<!-- thoth-sage-v1 '+hashlib.sha256(legacy).hexdigest().encode()+b' -->\n'+legacy)
        for name in ('MEMORY.md','LEARNINGS.md','LESSONS/old.md'):
            (report.parent/name).write_text('Chief working notes')
        self.assertEqual(self.call('refresh-status','main')['performanceProfiles'],11)
        self.assertIn('# Vizier Performance',report.read_text())
        self.assertFalse((agents/'vizier').exists())
        for name in ('MEMORY.md','LEARNINGS.md','LESSONS/old.md'):
            self.assertEqual((report.parent/name).read_text(),'Chief working notes')
        before=report.read_bytes()
        self.call('automation off','main')
        self.call(self.record.replace('designer','chief')+' --id a','main')
        self.assertEqual(self.call('refresh-status','main')['status'],'skipped')
        self.assertEqual(report.read_bytes(),before)
        self.call('automation on','main')
        self.assertIn('known models total 1.',report.read_text())
        report.write_text('Owner edits')
        self.assertEqual(self.call('refresh-status','main')['status'],'skipped')
        self.assertEqual(report.read_text(),'Owner edits')

    def test_git_protected_profiles(self):
        root=self.root/'main'
        local=root/'.thoth/local'
        local.mkdir(parents=True)
        (local/'.gitignore').write_bytes(b'*\n')
        charter=root/'agents/qa/ROLE.md'
        charter.parent.mkdir(parents=True)
        charter.write_text('Verify results.')
        env={k:v for k,v in self.env.items() if not k.upper().startswith('GIT_')}
        def git(*args):
            return subprocess.run(['git','-c','core.fsmonitor=false',*args],cwd=root,env=env,
                                  capture_output=True,check=True).stdout
        git('init','--quiet')
        self.call('register-main','main')
        report=local/'agents/qa/PERFORMANCE.md'
        self.assertTrue(report.is_file())
        self.assertFalse(git('ls-files','--others','--exclude-standard','--','.thoth/local'))
        git('add','-f','--',str(report.relative_to(root)))
        before=report.read_bytes()
        self.call(self.record.replace('designer','qa')+' --id blocked','main')
        self.assertEqual(self.call('refresh-status','main')['status'],'skipped')
        self.assertEqual(before,report.read_bytes())

    def test_managed_performance(self):
        meta=self.root/'game/.thoth'
        local=meta/'local'
        local.mkdir(parents=True)
        (local/'.gitignore').write_bytes(b'*\n')
        (meta/'helper-pin.json').write_text(json.dumps(dict(schemaVersion=1,recordType='helper-pin',
            package=dict(name='thoth-workspace',version='2026.1213.1'))))
        (meta/'render-manifest.json').write_text(json.dumps(dict(recordType='codex-render-manifest',
            learning=dict(roles=[dict(role='designer')]))))
        for role in ('qa','designer'):
            folder=meta/'agents'/role
            folder.mkdir(parents=True)
            (folder/'ROLE.md').write_text('Always check the active policy before approval.')
        for name in ('GUIDANCE.md','CHECKLISTS.md','SKILLS.md'):
            (folder/name).write_text('Never check the active policy before approval.')
        (folder/'LEARNINGS.md').write_text('Original authority')
        self.assertEqual(self.call('refresh-status')['performanceProfiles'],1)
        profile=local/'agents/designer'
        report=profile/'PERFORMANCE.md'
        self.assertFalse((local/'agents/qa').exists())
        self.assertIn('No comparable outcomes',report.read_text())
        self.assertIn('3 possible conflicts',report.read_text())
        for name in ('MEMORY.md','LEARNINGS.md','LESSONS/one.md'):
            (profile/name).write_text('Private note')
        for i in range(10):
            self.call(CHECKPOINT+f' --trigger task --id t{i} --correct {int(i<5)}')
        text=report.read_text()
        self.assertIn('Correctness mean went from 1 to 0 (worse)',text)
        self.assertIn('at task 15',text)
        self.assertIn('Reproduce the failed case',text)
        self.assertNotIn('model-a',text)
        self.assertNotIn('local-evidence',text)
        self.call(CHECKPOINT+' --trigger task --id private --scope personal --correct 1')
        self.assertEqual(text,report.read_text())
        self.call(CHECKPOINT+' --trigger correction --id miss --missed 1')
        self.call(CHECKPOINT+' --trigger task --correct 1 --id no-check')
        self.call(CHECKPOINT.replace('model-a','unknown')+' --trigger task --correct 1 --missed 0 --id unknown')
        self.call(CHECKPOINT.replace('map','other')+' --trigger task --correct 1 --missed 0 --id unrelated')
        self.call(CHECKPOINT+' --trigger task --correct 1 --missed 0 --id verified')
        text=report.read_text()
        self.assertIn('Turn the missed requirement',text)
        self.assertIn('without a known model (1)',text)
        self.assertIn('1 matching task reported',text)
        self.assertIn('before crediting learning',text)
        self.assertIn('at task 15',text)
        self.assertEqual((folder/'LEARNINGS.md').read_text(),'Original authority')
        for name in ('MEMORY.md','LEARNINGS.md','LESSONS/one.md'):
            self.assertEqual((profile/name).read_text(),'Private note')
        result=self.call('sweep --period weekly')
        self.assertEqual(result['health']['designer']['possible_conflicts'],3)
        report.unlink()
        os.link(folder/'LEARNINGS.md',report)
        self.assertEqual(self.call('refresh-status')['status'],'skipped')
        self.assertEqual((folder/'LEARNINGS.md').read_text(),'Original authority')

    def test_local_status(self):
        local=self.root/'game/.thoth/local'
        local.mkdir(parents=True)
        file=local/'status.json'
        (local.parent/'helper-pin.json').write_text(json.dumps(dict(schemaVersion=1,recordType='helper-pin',
            package=dict(name='thoth-workspace',version='2026.1213.1'))))
        self.assertEqual(self.call('refresh-status')['status'],'skipped')
        (local/'.gitignore').write_bytes(b'*\n')
        self.call('status')
        self.assertFalse(file.exists())
        self.call(self.record+' --id a')
        self.call('sweep --period monthly')
        self.call('sweep --period weekly')
        self.call(CHECKPOINT+' --trigger task --id b')
        self.call(CHECKPOINT.replace('designer','chief')+' --trigger task --id c')
        self.assertEqual(json.loads(file.read_bytes())['specialistOutcomesSinceEvaluation'],1)
        self.assertEqual(json.loads(file.read_bytes())['tasksSinceEvaluation'],1)
        self.assertNotIn('private',file.read_text())
        self.call('sweep --period weekly')
        data=json.loads(file.read_bytes())
        self.assertEqual(data['tasksSinceEvaluation'],0)
        self.assertTrue(data['lastWeeklyReview'])
        self.assertTrue(data['lastMonthlyReview'])
        stamp=file.stat().st_mtime_ns
        self.assertEqual(self.call('refresh-status')['status'],'refreshed')
        self.assertEqual(file.stat().st_mtime_ns,stamp)
        file.write_bytes(b'{}')
        self.assertEqual(self.call('refresh-status')['status'],'skipped')
        self.assertEqual(file.read_bytes(),b'{}')

    def test_order_aliases(self):
        names={'chief':'Vizier','developer':'Builder','qa':'Inquisitor','documentation':'Archivist','security':'Watchman'}
        for role,title in names.items():
            action=CHECKPOINT.replace('designer',role)+f' --trigger task --correct 1 --id {role}-old'
            self.call(action)
            alias=action.replace('--role '+role,'--role '+title)
            self.assertTrue(self.call(alias)['replayed'])
            self.call(alias.replace('-old','-new'))
            rows=self.call('history --role '+title.lower())
            self.assertEqual(rows,self.call('history --role '+role))
            self.assertEqual([r['id'] for r in rows],[role+'-old',role+'-new'])
            self.assertTrue(all(r['role']==role for r in rows))
            group,=self.call('report --role '+title)
            self.assertEqual((group['roleLabel'],group['current']['samples']),(title,2))
        self.assertEqual(self.call('history --role coordinator'),self.call('history --role vizier'))
        for role in ('developer','builder'):
            self.call(self.record.replace('designer',role)+' --id '+role)
        group,=self.call('benchmark --role builder --window 2')
        self.assertTrue(group['comparable'])
        f=self.root/'game/guide.md'
        f.write_text('Previous guide')
        self.call('health --role qa --save guide.md')
        f.write_text('Updated guide content')
        result=self.call('health --role inquisitor guide.md')
        self.assertEqual(result['previous_words'][f.name],2)
        self.assertEqual(result['roleLabel'],'Inquisitor')

    def test_privacy(self):
        self.assertEqual(self.call('status')['mode'],'suggest')
        self.call(self.record+' --id a --scope personal --level validated')
        self.call('collect '+PROPOSAL,ok=False)
        self.call(self.record+' --id a --scope universal --level adapted',ok=False)
        self.call('review',ok=False)
        self.assertEqual(self.call('history','other'),[])
        self.assertEqual(list((self.root/'game').iterdir()),[])

    def test_cycle(self):
        self.call('register-main','main')
        self.call('register-main',ok=False)
        for project,role in [('game','developer'),('other','builder')]:
            self.call(self.record.replace('designer',role)+' --id a --scope universal --level validated',project)
        result=self.call('collect '+PROPOSAL)
        key=result['digest']
        self.call('contribute '+PROPOSAL,ok=False)
        consent=' --approve '+key
        self.call('contribute '+PROPOSAL.replace('maps','ui')+consent,ok=False)
        for _ in range(2):
            self.call('contribute '+PROPOSAL+consent)
        self.call('configure isolated','other')
        for op in ('collect','contribute','export'):
            self.call(op+' '+PROPOSAL,'other',False)
        self.call('configure manual','other')
        self.call('contribute '+PROPOSAL+consent,'other',False)
        item=self.call('export '+PROPOSAL+consent,'other')
        self.call('import'+consent,'main',False,dict(item,project='secret'))
        self.call('import'+consent,'main',True,item)
        self.call('configure private','other')
        self.call('contribute '+PROPOSAL,'other')
        reviews=self.call('review','main')
        self.assertEqual(len(reviews),1)
        self.assertEqual(reviews[0]['projects'],2)
        self.assertEqual(reviews[0]['proposal']['role'],'developer')
        self.assertEqual(reviews[0]['roleLabel'],'Builder')
        self.assertEqual(reviews[0]['id'],key)
        self.assertNotIn('private',json.dumps(reviews))
        command='decide '+key+' '
        self.call(command+'published --evidence unverified','main',False)
        for state in ['review','experiment','accepted','published','superseded']:
            arg=command+state+' --evidence fixture'
            if state=='accepted':
                self.call(arg,'main',False)
            flags=' --inquisitor test-run --vizier signed-review' if state=='accepted' else ' --qa test-run --chief signed-review'
            self.call(arg+flags,'main')
        self.assertEqual(len(self.call('review','main')[0]['history']),5)

    def test_performance(self):
        for i in range(4):
            self.call(self.record+f' --id e{i} --first-pass {int(i<2)} --level applied --tokens {100+i}')
        self.call(self.record.replace('model-a','model-b')+' --id fifth')
        a,b=self.call('report --window 2')
        self.assertEqual(a['investigate'],['first_pass','tokens'])
        self.assertIsNone(a['current']['seconds']['mean'])
        self.assertIsNone(a['current']['seconds']['sum'])
        self.assertFalse(b['comparable'])
        self.assertEqual(self.call('benchmark --window 2'),[a,b])
        self.call(self.record+' --id bad --seconds nan',ok=False)

    def test_incomplete(self):
        for i in range(4):
            self.call('record --role sage --model test --task report --evidence run --level unrecorded --id r'+str(i))
        self.assertFalse(self.call('benchmark --window 2')[0]['comparable'])
        for extra in ('--redo 2','--correct 0'):
            self.call(self.record+' --id bad --first-pass 1 '+extra,ok=False)
        self.call('register-main','main')
        self.call('configure isolated','main')
        self.call('import --approve digest','main',False,{'x':1})

    def test_health(self):
        f=self.root/'game'/'instructions.md'
        line='Always verify the current release before publishing.'
        f.write_text(line)
        self.call('health --role sage --save ../game/instructions.md','other',False)
        self.call('health --role sage --save instructions.md')
        f.write_text(line+'\n'+line+'\n'+line.replace('Always','Never'))
        result=self.call('health --role sage instructions.md')
        self.assertEqual(len(result['possible_conflicts']),1)
        self.assertEqual(len(result['repeated']),1)
        self.assertEqual(result['previous_words'][f.name],7)

    def test_checkpoint_privacy_and_replay(self):
        for value in ('../private','case:detail','source/project'):
            self.call(CHECKPOINT.replace('local-evidence', value)+' --trigger task --id rejected',ok=False)
        self.assertEqual(self.call('history'),[])
        self.call('register-main','main')
        first=self.call(CANDIDATE+' --id a')
        self.assertEqual(first['routing']['state'],'pending')
        self.assertEqual(first['sweeps'],['weekly','monthly'])
        self.assertEqual(len(first['attention']['pending']),1)
        self.assertTrue(self.call(CANDIDATE+' --id a')['replayed'])
        self.call(CANDIDATE.replace('private-key','altered')+' --id a',ok=False)
        self.assertEqual(len(self.call('history')),1)
        self.assertEqual(self.call('review','main'),[])
        week=self.call('sweep --period weekly')
        self.assertEqual(week['alerts'],[])
        self.assertEqual(len(week['attention']['pending']),1)
        self.call('contribute '+PROPOSAL+' --approve '+first['routing']['digest'])
        self.assertEqual(self.call('sweep --period weekly')['attention']['pending'],[])
        main=self.call('sweep --period weekly','main')
        self.assertEqual([a['kind'] for a in main['alerts']],['main-inbox'])
        self.assertEqual(len(main['attention']['inbox']),1)
        self.assertEqual(self.call('sweep --period monthly','main')['alerts'],[])
        self.assertNotIn('private-key',json.dumps(main))
        self.assertNotIn('local-evidence',json.dumps(main))
        self.call('configure private','other')
        self.assertEqual(self.call(CANDIDATE+' --id p','other')['routing']['state'],'submitted')
        self.assertEqual(self.call(CANDIDATE+' --id p2','other')['routing']['state'],'already-submitted')
        self.assertEqual(self.call('review','main')[0]['projects'],2)
        self.assertEqual(self.call(CANDIDATE.replace('universal','personal')+' --id person','other')['routing']['state'],'local')
        self.assertEqual(self.call(CANDIDATE.replace('validated','applied')+' --id untested','other')['routing']['state'],'local')
        self.call(CHECKPOINT+' --trigger task --context ui --id incomplete',ok=False)

    def test_automation_modes_and_active_counts(self):
        self.call('register-main','main')
        for mode,state in [('isolated','local'),('manual','manual')]:
            self.call('configure '+mode)
            self.assertEqual(self.call(CANDIDATE+' --id '+mode)['routing']['state'],state)
        self.assertEqual(self.call('review','main'),[])
        self.call('configure isolated','main')
        self.call('configure private','other')
        self.call('configure private')
        self.assertTrue(self.call(CANDIDATE+' --id isolated')['replayed'])
        self.assertEqual(self.call(CANDIDATE+' --id p','other')['routing']['state'],'main-unavailable')
        self.call('sweep --period weekly --active-projects','main',False)
        self.call('sweep --period weekly --active-projects','other',False)
        self.call('configure suggest','main')
        self.call(CHECKPOINT+' --trigger task --scope personal --id me','other')
        counts='sweep --period weekly --active-projects'
        result=self.call(counts,'main')
        self.assertEqual(result['active_projects'],{'days':30,'projects':1,'checkpoints':1})
        self.assertNotIn('model-a',json.dumps(result))
        self.assertEqual(result['attention']['inbox'],[])
        self.call('automation off','other')
        self.assertEqual(self.call('status','other'),{'main':False,'mode':'private','automation':'off'})
        self.call(CANDIDATE+' --id ignored','other',False)
        self.call('sweep --period monthly','other',False)
        self.assertEqual(self.call(counts,'main')['active_projects']['projects'],0)
        self.call(self.record+' --id manual','other')
        self.assertEqual(len(self.call('history','other')),3)
        self.call('automation on','other')
        self.call('configure isolated','other')
        self.assertEqual(self.call(counts,'main')['active_projects']['projects'],0)

    def test_automatic_changes(self):
        task=CHECKPOINT+' --trigger task --correct 1'
        for command in (task+' --release v1 --id first',
                        task.replace('model-a','unknown')+' --release unknown --id gap',
                        task.replace('map','other')+' --release v2 --id other'):
            self.assertEqual(self.call(command)['signals'],['task'])
        changed=task.replace('model-a','model-b')+' --release v2'
        result=self.call(changed+' --id change')
        self.assertEqual(result['signals'],['model','release','task'])
        self.assertEqual({a['kind'] for a in result['alerts']},{'model','release'})
        self.assertTrue(self.call(changed+' --id change')['replayed'])
        self.assertEqual(self.call(changed+' --id same')['signals'],['task'])
        review=self.call('sweep --period weekly')
        self.assertEqual(review['benchmark_needs'],[dict(model='model-b',release='v2')])
        self.assertEqual(review['alerts'],[])

    def test_comparable_tasks_and_alerts(self):
        correction=self.call(CHECKPOINT+' --trigger correction --id c --correct 0 --repeat 1 --missed 1')
        self.assertEqual(set(correction['signals']),{'correction','failure','missed','repeat'})
        self.assertEqual(self.call(CHECKPOINT+' --trigger correction --id c --correct 0 --repeat 1 --missed 1')['alerts'],[])
        for field in ('--model','--role','--task'):
            x=CHECKPOINT.split()
            x[x.index(field)+1]={'--model':'unknown','--role':'qa','--task':'other'}[field]
            self.assertIsNone(self.call(' '.join(x)+' --trigger task --correct 0 --id '+field[2:])['comparison'])
        self.call(CHECKPOINT+' --trigger task --id missing')
        for i in range(10):
            r=self.call(CHECKPOINT+f' --trigger task --id t{i} --correct {int(i<5)} --tokens {100+i}')
            self.assertEqual(r['sweeps'],[])
            if i<9:
                self.assertIsNone(r['comparison'])
        self.assertEqual(r['comparison']['delta'],{'correct':-1.0,'tokens':5.0})
        self.assertIn('comparison',r['signals'])
        self.assertIn('regression',[a['kind'] for a in r['alerts']])
        self.call(CHECKPOINT+' --trigger model --id new-model')
        self.call(CHECKPOINT+' --trigger release --release v2 --id rel')
        result=self.call('sweep --period monthly')
        self.assertEqual(len(result['regressions']),1)
        self.assertEqual(result['alerts'],[])
        self.assertFalse(result['benchmark_run'])
        self.assertIn(dict(model='model-a',release='v2'),result['benchmark_needs'])
        self.assertEqual(result['recent_30_days']['correction'],1)
        self.assertTrue(result['actions'])

    def test_due_reviews_and_charter_boundaries(self):
        charter=self.root/'game'/'.thoth/agents/coordinator/ROLE.md'
        charter.parent.mkdir(parents=True)
        charter.write_text('Always check the active policy before approval.\nNever check the active policy before approval.')
        unsafe=self.root/'game'/'agents/qa/ROLE.md'
        unsafe.parent.mkdir(parents=True)
        other=self.root/'other'/'rules.md'
        other.write_text('outside charter')
        os.link(other,unsafe)
        result=self.call(CHECKPOINT+' --trigger instructions --id change')
        self.assertEqual(result['summary']['health']['chief']['possible_conflicts'],1)
        self.assertEqual(result['summary']['health']['qa']['status'],'unavailable')
        self.assertNotIn('outside charter',json.dumps(result))
        self.assertEqual(self.call('sweep --period monthly')['alerts'],[])
        db=sqlite3.connect(self.root/'home/.thoth-sage/journal.sqlite')
        try:
            with db:
                db.execute("UPDATE sweeps SET at='2000-01-01T00:00:00+00:00' WHERE period='weekly'")
        finally:
            db.close()
        week=self.call(CHECKPOINT+' --trigger milestone --id check')
        self.assertEqual(week['sweeps'],['weekly'])
        self.assertEqual(week['alerts'],[])
        self.assertEqual(self.call(CHECKPOINT+' --trigger milestone --id check2')['sweeps'],[])


if __name__=='__main__':
    unittest.main()
