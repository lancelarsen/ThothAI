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
        # Adapt older scenario fixtures to the required start and reasoned outcome.
        # Gate tests below deliberately call raw() with no fixture defaults.
        parts=command.split()
        def arg(key,default=None):
            return parts[parts.index(key)+1] if key in parts else default
        if parts[0]=='checkpoint' and arg('--trigger')=='task' and arg('--scope')!='personal' and arg('--task')!='testing':
            key=arg('--id')
            if key and ok and not any(row['id']==key for row in self.raw('history',project)) and key not in self.raw('ledger status',project)['open']:
                start=f"brief --role {arg('--role')} --task {arg('--task')} --risk {arg('--risk','low')} --assignment {key}"
                self.raw(start+(' --goal '+arg('--goal') if arg('--goal') else ''),project)
            if not arg('--first-check'):
                if arg('--first-pass') is None:
                    command+=' --first-check unknown --reason legacy'
                else:
                    command+=' --first-check '+('pass' if arg('--first-pass')=='1' else 'fail')
                    if '--verification' not in parts:
                        command+=' --verification test'
        return self.raw(command,project,ok,data,code)

    def raw(self,command,project='game',ok=True,data=None,code=1):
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
            # Current Desktop puts a long opaque field before the tool name.
            # No tool input, output or message body can establish an active exec.
            for kind,name in [('custom_tool_call','exec'),('function_call','exec_command')]:
                current=record('response_item',type=kind,encrypted_content='X'*524,id='opaque',
                               status='completed',call_id='call',name=name,input='private')
                path.write_text(base.replace(call,current))
                self.assertEqual(read(),'example-1')
                mark=read(snapshot=True)
                self.assertEqual((mark['model'],mark['total']),('example-1',None))
                for invalid in (record('response_item',type=kind,name='other',input=dict(name=name)),
                                record('response_item',type=kind,input=dict(name=name)),
                                record('response_item',type='message',content=current)):
                    path.write_text(base.replace(call,invalid))
                    self.assertEqual(read(),'unknown')
            for bad in [meta+ctx+call, base+ctx, base+usage.replace('example-1','other'),
                        base.replace(session,'unrelated'),base.replace(thread,'unrelated'),
                        base.replace('example-1','bad/model'),base.replace('example-1','Unavailable'),base.replace(call,''),
                        base+usage.replace('abc','wrong-turn'),
                        base+usage.replace('example-1','other')+ctx+call+usage,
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
        goal=CHECKPOINT.replace('designer','vizier')+' --goal short --trigger goal --roster done --id close'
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


    def test_library_permissions(self):
        put='library put --scope personal --key style --role builder --task map'
        note={'text':'Prefer a small example with a matching control.'}
        brief='brief --role developer --task map'
        preview=self.call(put,data=note)
        self.assertFalse(preview['saved'])
        self.assertFalse(self.call(brief)['personal'])
        commit=put+' --approve '+preview['digest']
        self.call(commit,data={'text':'Replacement.'},ok=False)
        self.call(commit,project='other',data=note,ok=False)
        self.call(commit.replace('personal','project'),data=note,ok=False)
        self.assertTrue(self.call(commit,data=note)['saved'])
        self.call(commit,data=note,ok=False)
        self.assertFalse(self.call(brief.replace('developer','qa'))['personal'])
        self.assertFalse(self.call(brief.replace('map','form'))['personal'])
        self.assertEqual(self.call(brief,'other')['personal'][0]['text'],note['text'])
        self.call('configure isolated','other')
        self.assertFalse(self.call(brief,'other')['personal'])
        self.call('library history --scope personal --key style','other',ok=False)
        self.call(put,'other',data=note,ok=False)
        self.call('library off')
        self.assertEqual(self.call(brief),{'enabled':False})
        self.call(put,data=note,ok=False)
        self.assertEqual(self.call('library on')['counts']['personal'],1)
        revoke='library revoke --scope personal --key style'
        stale=self.call(revoke)['digest']
        change=put.replace('map','form')
        self.call(change+' --approve '+self.call(change,data=note)['digest'],data=note)
        self.assertFalse(self.call(brief)['personal'])
        self.call(revoke+' --approve '+stale,ok=False)
        self.call(revoke+' --approve '+self.call(revoke)['digest'])
        self.assertFalse(self.call(brief.replace('map','form'))['personal'])
        history=self.call('library history --scope personal --key style')
        self.assertEqual([h['revoked'] for h in history['history']],[True,False,False])
        self.assertNotIn(note['text'],json.dumps(history))

    def test_library_bounds(self):
        put='library put --scope project --key ui'
        brief='brief --role designer --task map'
        for invalid in [{'text':' '},{'text':'a\nb'},{'text':'x'*241},{'text':['x']},
                        {'text':'x','scope':'personal'},{'text':'x'*5000}]:
            self.call(put,data=invalid,ok=False)
        self.call('configure isolated')
        data={'text':'Example under local project policy.'}
        self.call(put+' --approve '+self.call(put,data=data)['digest'],data=data)
        self.assertFalse(self.call(brief,'other')['project'])
        self.call(CANDIDATE+' --id a')
        self.call(CHECKPOINT+' --trigger correction --id b --focus missing-test')
        self.call(CHECKPOINT+' --trigger task --id c --correct 1')
        self.call(CHECKPOINT+' --trigger milestone --id d')
        result=self.call(brief)
        self.assertEqual(len(result['answers']),5)
        self.assertEqual(result['project'][0]['text'],data['text'])
        self.assertEqual(result['lessons'][0]['event'],'a')
        self.assertEqual(result['setbacks'][0]['event'],'b')
        self.assertEqual(result['retrospective'][0]['event'],'d')
        self.assertEqual(result,self.call(brief))
        self.call(CHECKPOINT+' --trigger approval --id e --lesson private-key --stage retired')
        self.assertFalse(self.call(brief)['lessons'])
        huge={'text':'\U0001f600'*240}
        self.call(put+' --approve '+self.call(put,data=huge)['digest'],data=huge)
        result=self.call(brief)
        self.assertTrue(result['limited'])
        self.assertLess(len(json.dumps(result,separators=(',',':')).encode('utf-8')),2500)
        self.assertNotIn(data['text'],json.dumps(result))


    def test_offline_work_samples(self):
        import io
        import runpy
        from types import SimpleNamespace
        from unittest.mock import patch
        api=runpy.run_path(str(SCRIPT))
        db=sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        api['practical_init'](db)
        expected={
            'chief':[['check','notes'],['notes'],['ship']],
            'architect':[dict(limit=80,enabled=False),dict(enabled=True),dict(limit=0,enabled=True)],
            'designer':[dict(columns=2,rows=3),dict(columns=1,rows=5),dict(columns=3,rows=2)],
            'developer':[[80,81,81],[],[81,81,82]],
            'documentation':[['[Guide](#usage)','`publish`'],['`publish`'],['[Guide](#usage)','`release`']],
            'gatekeeper':[[],['test'],['rollback']],
            'qa':[[[79,True],[80,False],[81,False]],[[79,True],[80,True],[81,False]],[[81,True],[82,False],[83,False]]],
            'researcher':[['errata',30],['manual',20],['manual',25]],
            'scribe':[['new'],[],['api']],
            'security':[[dict(label='draft')],[],[dict(label='final')]],
            'sage':[[1,2],[0,0],[0,1]],
        }
        for role in api['ROLES']:
            self.assertEqual([api['_work_sample'](role,80,i)[2] for i in range(3)],expected[role])
            args=SimpleNamespace(role=role,submit=False,ticket=None)
            def submit(payload):
                with patch.object(sys,'stdin',io.TextIOWrapper(io.BytesIO(payload))):
                    return api['practical_action'](db,'sample',args)
            for bad in [None,'normal','exception','changed']:
                args.submit,args.ticket=False,None
                task=api['practical_action'](db,'sample',args)
                self.assertEqual(task['role'],api['TITLES'][role])
                self.assertEqual(set(task['cases']),{'normal','exception','changed'})
                args.submit,args.ticket=True,task['ticket']
                n=64+int(api['digest'](['sample',role,0 if bad is None else ['normal','exception','changed'].index(bad)+1])[:4],16)%100
                output={key:api['_work_sample'](role,n,i)[2] for i,key in enumerate(task['cases'])}
                if bad:
                    output[bad]=None
                with self.assertRaises(ValueError):
                    submit(b'{"normal":1,"normal":2,"exception":2,"changed":3}')
                payload=json.dumps(output).encode()
                result=submit(payload)
                self.assertEqual(result['passed'],bad is None)
                self.assertEqual(result['checks'],{key:key!=bad for key in output})
                with self.assertRaises(ValueError):
                    submit(payload)
        self.assertEqual(api['practical_counts'](db,'sample',api['ROLES']),dict(attempts=44,passed=11))
        self.assertEqual(api['practical_counts'](db,'sample',['qa']),dict(attempts=4,passed=1))
        self.assertEqual(api['practical_counts'](db,'other',['qa']),dict(attempts=0,passed=0))

    def test_practical_progression(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        db=sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        api['practical_init'](db)
        def sample(n):
            db.execute('INSERT INTO practical_results VALUES(?,?,?,?,?)',('p','qa',str(db.total_changes),'now',n))
        def states(*rows):
            return api['competencies'](db,'p','qa',rows)
        def level(*rows):
            return states(*rows)[0]['level']
        def task(i,**fields):
            return dict(dict(role='qa',task='testing',competency='boundary-regression',trigger='task',scope='project',
                correct=1,reviewer='designer',review_result='pass',independent=1,id='t'+str(i),
                evidence='e'+str(i),review_ref='r'+str(i)),**fields)
        a,b,c=task(1),task(2,exception_case=1),task(3,adaptability=1)
        self.assertEqual(level(),'Unverified')
        sample(2)
        self.assertEqual(level(),'Apprentice')
        self.assertEqual(level(a,b,c),'Specialist')
        sample(3)
        self.assertEqual(level(),'Practitioner')
        for patch in [dict(scope='personal'),dict(trigger='approval'),dict(role='designer'),dict(competency='other'),
                      dict(independent=0),dict(reviewer='qa'),dict(review_ref=None),dict(correct=None)]:
            self.assertEqual(level(dict(a,**patch)),'Practitioner')
        for patch in [dict(review_ref='r1'),dict(evidence='e2'),dict(id='t1'),dict(adaptability=None)]:
            self.assertEqual(level(a,b,dict(c,**patch)),'Specialist')
        self.assertEqual(level(a,dict(b,adaptability=1),task(3)),'Specialist')
        self.assertEqual(level(a,b,c),'Master')
        self.assertEqual(level(a,b,dict(c,risk='security')),'Specialist')
        self.assertEqual(level(a,b,dict(c,risk='security',reviewer='security')),'Master')
        self.assertEqual(states(a,b,c)[0]['evidence'],3)
        self.assertEqual(states(dict(a,competency='other'))[1]['level'],'Specialist')
        failure=task(4,review_result='fail')
        self.assertEqual(level(a,b,c,failure,a,b,c),'Under Review')
        self.assertEqual(level(a,b,c,failure,task(5),task(6,exception_case=1),task(7,adaptability=1)),'Master')
        sample(2)
        self.assertEqual(level(a,b,c),'Under Review')

    def test_brief_catalog(self):
        tools=set()
        topics=set()
        for role in 'vizier architect designer builder archivist gatekeeper inquisitor researcher scribe watchman sage'.split():
            result=self.call('brief --role '+role+' --task testing --risk high')
            self.assertLessEqual(len(json.dumps(result,separators=(',',':')).encode()),2450)
            self.assertTrue(result['review']['independent'])
            self.assertNotEqual(role,result['review']['name'].lower())
            tools.add(result['answers']['tools'])
            topics.add(result['competency'])
        self.assertEqual((len(tools),len(topics)),(11,11))
        self.assertIsNone(self.call('brief --role designer --task typo')['review'])
        self.assertIsNone(self.call('brief --role builder --task testing --risk low')['review'])
        self.assertEqual(self.call('brief --role builder --task testing --risk release')['review']['name'],'Gatekeeper')
        for i in range(2):
            check=self.call(CHECKPOINT+' --trigger correction --preference example --compact --id p'+str(i))
            self.assertEqual('preference-candidate' in check['alerts'],bool(i))
        self.assertEqual(self.call('library status')['counts']['personal'],0)

    def test_mastery(self):
        cmd=CHECKPOINT+' --trigger task --risk security --id issue --skill browser@1=helped,40 --first-pass 0 --tokens 50'
        for extra in [' --competency UI',' --skill browser@1=neutral',' --skill x=neutral,11',' --reviewer builder',' --avoided 1']:
            self.call(cmd+extra,ok=False)
        self.call(cmd+' --verification visual --correct 0')
        get='mastery --role designer --task map'
        report=self.call(get)
        self.assertEqual(report['openReviews'][0]['plan']['role'],'security')
        self.assertEqual(report['metrics']['evidence'],{'visual':1})
        self.assertEqual(report['skills'][0]['tokens'],40)
        fix=CHECKPOINT+' --trigger task --id fix --resolves issue --review-ref peer --independent 1 --review-result pass --correct 1 --skill browser@2=unknown --reviewer '
        for role in ['designer','builder']:
            self.call(fix+role,ok=False)
        self.call(fix+'watchman')
        report=self.call(get)
        self.assertEqual(report['openReviews'],[])
        self.assertEqual(len(report['skills']),2)
        self.assertEqual(report['skills'][1]['checked'],0)
        self.assertEqual(report['metrics']['firstChecked'],1)
        self.assertEqual(report['metrics']['tokenSamples'],1)

    def test_role_metrics(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        metrics,fields,parse=(api[k] for k in ('role_metrics','role_fields','parse_role_metrics'))
        for role in api['ROLES']:
            with self.subTest(role=role):
                empty=metrics(role,[])
                self.assertGreaterEqual(len(empty),2)
                self.assertTrue(all(m['value']=='Unmeasured' and m['samples']==0 for m in empty))
                values=[field.split('=')[0]+'=1' for field in fields(role)]
                indicators=parse(role,values)
                event=dict(role=role,trigger='task',indicators=indicators,first_pass=1,redo=0)
                self.assertTrue(all(m['samples']==1 for m in metrics(role,[event])))
                self.assertTrue(set(indicators).issubset(m['key'] for m in empty))
        task=dict(role='developer',trigger='task',first_pass=1,redo=0)
        rows=[task,dict(task,first_pass=0,redo=3,indicators={'regressions':0}),
              dict(task,role='qa'),dict(task,scope='personal'),dict(task,trigger='repeat')]
        result={m['key']:(m['value'],m['samples']) for m in metrics('developer',rows)}
        self.assertEqual(result,{'first_pass':('1 / 2',2),'regressions':('0',1),'redo':('3',2)})
        self.assertEqual(metrics('designer',[dict(task,role='designer')]),metrics('designer',[]))
        qa=dict(role='qa',trigger='task',indicators=parse('qa',['defects=3','escaped=0']))
        self.assertEqual([m['value'] for m in metrics('qa',[qa,qa])],['6','0','Unmeasured'])

    def test_role_metric_boundaries(self):
        import runpy
        parse=runpy.run_path(str(SCRIPT))['parse_role_metrics']
        self.assertEqual(parse('sage',['coaching-tokens=1200']),{'coaching-tokens':1200})
        for value in ('defects=1','accurate=2','stale-items=-1','stale-items=1.5','complete',
                      'stale-items=1000000000001','complete=1=1','accurate=true','complete=01'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                parse('documentation',[value])
        with self.assertRaises(ValueError):
            parse('qa',['escaped=1','escaped=0'])
        with self.assertRaises(ValueError):
            parse('other',['defects=1'])


    def ledger_start(self,key,extra='',**options):
        return self.call('brief --role builder --task testing --risk low --assignment '+key+' '+extra,**options)

    def ledger_check(self,key,result,receipt,extra='',**options):
        return self.call(f'ledger check --assignment {key} --result {result} --evidence {receipt} --verification test '+extra,**options)

    def ledger_close(self,key,extra='',**options):
        return self.call('checkpoint --trigger task --role builder --task testing --model unknown --evidence receipt --id '+key+' '+extra,**options)

    def test_collective_matched_groups(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        base=dict(role='developer',trigger='task',task='secret-task',model='secret-model',risk='standard',
                  instruction_version='secret-guide',release='secret-release')
        before=[dict(base,goal=f'secret-before-{i}',correct=0,first_pass=0,tokens=250,no_skills=True) for i in range(5)]
        after=[dict(base,goal=f'secret-after-{i}',correct=1,first_pass=1,tokens=300,
                    skill=[dict(name='secret-skill',tokens=5)]) for i in range(5)]
        peer=[dict(base,role='qa',task='review',goal=r['goal']) for r in after]
        rows=before+after+peer+peer
        local=' '.join(api['collective'](rows))
        for label in ('Builder','Inquisitor','none vs secret-skill','tokens 250 vs 300','correct 0% vs 100%'):
            self.assertIn(label,local)
        counts=api['collective_counts'](rows)
        self.assertEqual(counts['Pair.developer.qa.correct.better'],1)
        self.assertEqual(counts['Skill.developer.tokens.worse'],1)
        self.assertTrue(all(type(v) is int for v in counts.values()))
        combined=api['collective_summary']({k:2*v for k,v in counts.items()})
        self.assertIn('2 better',str(combined))
        self.assertNotIn('secret',str((counts,combined)))
        self.assertNotIn('Pair',str(api['collective_counts'](rows+[before[0]])))
        self.assertNotIn('Skill',str(api['collective_counts']([dict(r,no_skills=False) for r in rows])))
        after[0]['tokens']=None
        self.assertNotIn('tokens',str(api['collective_counts'](rows)))
        for change in [dict(trigger='goal'),dict(scope='personal'),dict(model='unknown'),dict(risk='high'),
                       dict(task='different'),dict(role='designer')]:
            self.assertFalse(api['collective_counts']([dict(before[0],**change)]+rows[1:]))

    def test_collective_changes(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        base=dict(trigger='task',role='qa',task='test',model='old',release='v1',instruction_version='one',
                  correct=1,seconds=10)
        for change,kind in [(dict(model='new'),'Model'),(dict(release='v2'),'Release'),
                            (dict(instruction_version='two'),'Instructions'),(dict(model='new',release='v2'),'Mixed')]:
            later=dict(base,**change,correct=0,seconds=20)
            rows=[base]*5+[later]*5
            counts=api['collective_counts'](rows)
            self.assertEqual(counts[kind+' Change.qa.correct.worse'],1)
            self.assertFalse(api['collective_counts']([dict(r,instruction_version=None) for r in rows]))
            self.assertIn('Review correct, seconds',str(api['collective'](rows)))
            self.assertNotIn('Change',str(api['collective_counts'](rows[:5]+[dict(base,model='unknown')]+rows[5:])))
            self.assertFalse(api['collective_counts'](rows[:-1]))
        alternating=[base,dict(base,model='new',correct=0)]*5
        self.assertEqual(api['collective_counts'](alternating)['Models.qa.correct.worse'],1)
        self.assertNotIn('Change',str(api['collective_counts'](alternating)))

    def test_adaptive_coach(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        coach=api['adaptive_coach']
        base=dict(role='qa',trigger='task',task='checks',model='m',competency='bounds',correct=1)
        self.assertFalse(coach('qa',[dict(base,indicators={'defects':2}),dict(base,correct=None),
                                    dict(base,correct=0,scope='personal'),dict(base,role='sage',correct=0)])['focus'])
        bad=dict(base,indicators={'escaped':1},lesson='private',evidence='a')
        other=dict(base,competency='inputs')
        result=coach('qa',[bad,bad|dict(evidence='b'),other,dict(other,causes=['handoff'])])
        self.assertEqual((result['competency'],result['focus'],result['failures'],result['samples']),
                         ('bounds','missing-test',2,2))
        self.assertNotIn('private',json.dumps(result))
        self.assertEqual(coach('qa',[dict(base,causes=['handoff'])])['focus'],'collaboration')
        for d,term in [('conflict','conflicting'),('outdated','stale')]:
            self.assertIn(term,coach('qa',[dict(base,trigger='correction',diagnosis=d)])['review'])
        self.assertFalse(coach('qa',[bad]+[base]*10)['focus'])

    def test_adaptive_followup(self):
        import runpy
        coach=runpy.run_path(str(SCRIPT))['adaptive_coach']
        bad=dict(role='developer',trigger='task',model='m',task='repair',correct=0,lesson='one',
                 evidence='first',causes=['defect'])
        good=dict(bad,evidence='next',correct=1,causes=[],first_pass=1,used_prior=True,level='adapted')
        for patch in [dict(model='unknown'),dict(task='other'),dict(lesson='two'),dict(used_prior=False),
                      dict(evidence='first'),dict(first_pass=None),dict(scope='personal'),dict(level='applied')]:
            self.assertNotIn('transfer',coach('developer',[bad,good|patch])['trend'])
        self.assertIn('transfer',coach('developer',[bad,good])['trend'])
        correction=dict(bad,trigger='correction',focus='missing-test')
        self.assertIn('transfer',coach('developer',[correction,good])['trend'])
        repeat=coach('developer',[bad,good,dict(bad,evidence='again',used_prior=True)])
        self.assertIn('Recurrence',repeat['trend'])
        self.assertIn('control',repeat['review'])
        self.assertIn('retired',coach('developer',[bad,good,dict(bad,trigger='approval',stage='retired')])['trend'])

    def test_adaptive_practice(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        for role in api['ROLES']:
            for topic,target in [('missing-test','exception'),('adaptability','changed')]:
                coach=api['adaptive_coach'](role,[dict(role=role,trigger='task',focus=topic,correct=0)])
                for n in (80,81):
                    cases=api['training_cases'](role,n,coach)
                    self.assertEqual(set(cases),{'normal','exception','changed'})
                    self.assertIn(target,cases['normal'][0])
                    _,data,answer=cases[target]
                    self.assertEqual(answer['valid'],data['proposal']==answer['result'])
                    self.assertEqual(answer['valid'],n==80)


    def test_required_first_check(self):
        cmd='checkpoint --trigger task --role builder --task testing --model known --evidence receipt --id guard --correct 1'
        self.raw(cmd,ok=False)
        self.ledger_start('guard')
        for bad in ('',' --first-pass 1',' --first-check unknown',' --first-check exempt --reason legacy',
                    ' --first-check pass --verification reported',' --first-check pass --verification test --no-skills --skill abc=neutral'):
            self.raw(cmd+bad,ok=False)
        self.ledger_check('guard','unknown','original')
        self.ledger_check('guard','pass','final')
        self.raw(cmd+' --first-pass 1 --reason no-evidence',ok=False)
        self.raw(cmd+' --reason no-evidence')
        self.assertIsNone(self.raw('history')[0]['first_pass'])
        self.assertTrue(self.raw(cmd+' --reason no-evidence')['replayed'])

    def test_ledger_replay(self):
        self.ledger_start('a','--goal goal')
        self.ledger_start('a','--goal goal')
        self.ledger_start('a','--goal changed',ok=False)
        status=self.call('ledger status')
        self.assertEqual((status['openCount'],status['open'],status['coverage']['tasks']),(1,['a'],0))
        self.assertEqual(self.call('ledger status','other')['openCount'],0)
        self.ledger_check('a','pass','missing',project='other',ok=False)
        self.assertFalse(self.ledger_check('a','fail','one','--cause defect')['replayed'])
        self.assertTrue(self.ledger_check('a','fail','one','--cause defect')['replayed'])
        self.ledger_check('a','pass','one',ok=False)
        self.ledger_check('a','revise','two','--cause missed-lesson')
        self.ledger_check('a','pass','three')
        self.ledger_check('a','fail','late',ok=False)
        for conflict in ('--goal wrong','--risk high','--redo 1','--first-pass 1','--correct 0','--indicator defects=1'):
            with self.subTest(conflict=conflict):
                self.ledger_close('a',conflict,ok=False)
        self.assertEqual(self.call('history'),[])
        self.assertFalse(self.ledger_close('a','--indicator regressions=1')['replayed'])
        row,=self.call('history')
        self.assertEqual((row['role'],row['goal'],row['risk'],row['verification']),('developer','goal','low','test'))
        self.assertEqual((row['first_pass'],row['correct'],row['redo'],row['attempts'],row['missed']),(0,1,2,3,1))
        self.assertEqual(row['causes'],['defect','missed-lesson'])
        self.assertGreaterEqual(row['elapsed'],0)
        self.assertIsNone(row.get('seconds'))
        self.assertTrue(self.ledger_check('a','pass','three')['replayed'])
        self.ledger_check('a','pass','four',ok=False)
        self.ledger_start('a','--goal goal',ok=False)
        self.assertTrue(self.ledger_close('a','--indicator regressions=1')['replayed'])
        self.ledger_close('a','--indicator regressions=0',ok=False)
        self.assertEqual(self.call('history'),[row])
        status=self.call('ledger status')
        self.assertEqual((status['openCount'],status['open']),(0,[]))
        self.assertEqual({v['key']:v['value'] for v in status['roles']['Builder']},
                         {'first_pass':'0 / 1','regressions':'1','redo':'2'})
        self.assertEqual(status['coverage']['retries'],2)

    def test_ledger_coverage(self):
        for key,results in [('clean',['pass']),('failed',['fail']),('unclear',['unknown']),
                            ('later',['unknown','pass']),('unchecked',[])]:
            self.ledger_start(key)
            for i,result in enumerate(results):
                self.ledger_check(key,result,'check'+str(i))
            self.ledger_close(key,'--reason no-evidence' if 'unknown' in results else '' if results else '--first-check unknown --reason no-evidence')
        rows={r['id']:r for r in self.call('history')}
        self.assertEqual((rows['clean']['first_pass'],rows['clean']['redo'],rows['clean']['correct']),(1,0,1))
        self.assertEqual((rows['failed']['first_pass'],rows['failed']['correct']),(0,0))
        self.assertEqual(rows['later']['correct'],1)
        for key in ('later','unclear','unchecked'):
            self.assertIsNone(rows[key].get('first_pass'))
            self.assertIsNone(rows[key].get('redo'))
        for key in ('unclear','unchecked'):
            self.assertIsNone(rows[key].get('correct'))
        self.call(CHECKPOINT+' --trigger task --id private --scope personal --first-pass 1')
        c=self.call('ledger status')['coverage']
        self.assertEqual((c['tasks'],c['started'],c['first_pass'],c['passes'],c['correct']),(5,5,2,1,3))
        self.assertEqual((c['model'],c['tokens'],c['seconds'],c['indicators']),(0,0,0,0))

    def ledger_request(self):
        self.env.update(CODEX_SESSION_ID='fake-session',CODEX_THREAD_ID='fake-thread',
                        CODEX_HOME=str(self.root/'home/.codex'))
        return dict(hook_event_name='PostModelRequest',cwd=str((self.root/'game').resolve()),
                    session_id='fake-session',thread_id='fake-thread',turn_id='turn',request_id='request',
                    attempt_number=1,model='model-a',token_usage=dict(total_tokens=37))

    def test_ledger_hook(self):
        request=self.ledger_request()
        self.ledger_start('before','--direct')
        self.call('ledger hook',data=request)
        self.ledger_close('before','--first-check unknown --reason unavailable')
        self.call('model-source on')
        self.ledger_start('direct','--direct')
        self.ledger_start('delegated')
        for change in (dict(session_id='wrong'),dict(thread_id='wrong'),dict(cwd=str(self.root/'other')),
                       dict(hook_event_name='other'),dict(attempt_number=True)):
            self.call('ledger hook',data=dict(request,request_id='wrong',**change))
        for event in (request,request,dict(request,attempt_number=2,token_usage=dict(total_tokens=13))):
            self.call('ledger hook',data=event)
        self.ledger_close('delegated','--first-check unknown --reason unavailable')
        self.ledger_close('direct','--first-check unknown --reason unavailable')
        self.call('ledger hook',data=dict(request,request_id='late'))
        self.assertTrue(self.ledger_close('direct','--first-check unknown --reason unavailable')['replayed'])
        before,delegated,direct=self.call('history')
        for row in (before,delegated):
            self.assertNotIn('metered',row)
            self.assertIsNone(row.get('tokens'))
        self.assertEqual(direct['metered'],dict(requests=2,missing=0,model='model-a',tokens=50))
        self.assertEqual((direct['model'],direct['tokens']),('model-a',50))

    def test_ledger_hook_replay_across_assignments(self):
        request=self.ledger_request()
        self.call('model-source on')
        for key in ('first','next'):
            self.ledger_start(key,'--direct')
            self.call('ledger hook',data=request)
            self.ledger_close(key,'--first-check unknown --reason unavailable')
        first,second=self.call('history')
        self.assertEqual(first['tokens'],37)
        self.assertIsNone(second.get('tokens'))

    def test_ledger_hook_uncertainty(self):
        request=self.ledger_request()
        self.call('model-source on')
        self.ledger_start('first','--direct')
        self.ledger_start('second','--direct')
        self.call('ledger hook',data=request)
        self.ledger_close('first','--first-check unknown --reason unavailable')
        self.ledger_close('second','--first-check unknown --reason unavailable')
        self.ledger_start('partial','--direct')
        self.call('ledger hook',data=dict(request,request_id='good'))
        self.call('ledger hook',data=dict(request,request_id='missing',token_usage={}))
        self.ledger_close('partial','--first-check unknown --reason unavailable')
        first,second,partial=self.call('history')
        for row in (first,second,partial):
            self.assertIsNone(row.get('tokens'))
            self.assertEqual(row['metered']['missing'],1)
        self.assertEqual((first['model'],second['model']),('unknown','unknown'))
        self.assertEqual((partial['model'],partial['metered']['tokens']),('model-a',37))
        c=self.call('ledger status')['coverage']
        self.assertEqual((c['incompleteUsage'],c['tokens']),(3,0))

    def test_ledger_resume(self):
        self.call('model-source on')
        for key in ('automation','model-source'):
            self.ledger_start(key,'--direct')
            self.call('ledger hook',data=dict(self.ledger_request(),request_id=key))
            self.call(key+' off')
            self.call(key+' on')
            self.call('ledger hook',data=dict(self.ledger_request(),request_id=key+'2'))
            self.ledger_close(key,'--first-check unknown --reason unavailable')
        for row in self.call('history'):
            self.assertIsNone(row.get('tokens'))
            self.assertNotIn('metered',row)

    def test_assignment_integrity(self):
        self.ledger_start('mine')
        self.call('record --role sage --model test --task report --evidence run --correct 1 --id mine',ok=False)
        self.call('ledger check --assignment mine --result pass --evidence proof --verification reported',ok=False)
        self.call('ledger check --assignment mine --result pass --evidence proof --verification source')
        self.ledger_close('mine','--verification test',ok=False)
        self.ledger_close('mine')
        self.assertEqual(self.call('history')[0]['verification'],'source')

    def test_ledger_disabled(self):
        request=self.ledger_request()
        self.call('model-source on')
        self.ledger_start('a','--direct')
        self.call('automation off')
        self.ledger_start('blocked',ok=False)
        self.ledger_check('a','pass','ignored',ok=False)
        self.ledger_close('a',ok=False)
        self.call('ledger hook',data=request)
        self.call('automation on')
        self.assertEqual(self.call('ledger status')['open'],['a'])
        self.ledger_close('a','--first-check unknown --reason unavailable')
        row,=self.call('history')
        self.assertNotIn('metered',row)
        self.assertIsNone(row.get('correct'))


    def test_quick_acceptance(self):
        self.ledger_start('initial')
        self.ledger_close('initial','--first-check pass',ok=False)
        self.ledger_close('initial','--first-check pass --verification test --correct 0',ok=False)
        self.ledger_close('initial','--first-check pass --verification test --indicator regressions=0')
        self.ledger_start('changed')
        self.ledger_close('changed','--first-check revise --correct 1 --verification source --redo 1')
        self.ledger_start('untested')
        gaps=self.ledger_close('untested','--first-check unknown --reason no-evidence --correct 1 --compact')
        self.assertIn('first_pass',gaps['unmeasured'])
        first,change,last=self.call('history')
        self.assertEqual((first['correct'],first['first_pass'],first['redo']),(1,1,0))
        self.assertEqual((change['correct'],change['first_pass'],change['redo']),(1,0,1))
        self.assertIsNone(last['first_pass'])
        self.assertIsNone(last['redo'])
        self.ledger_start('gap','--goal audit')
        goal='checkpoint --role vizier --task testing --trigger goal --goal audit --id end --model unknown --evidence done --compact'
        self.raw(goal+' --roster gap',ok=False)
        self.assertIn('gap',self.call('ledger status')['open'])
        self.ledger_close('gap','--first-check exempt --reason not-applicable')
        self.raw(goal,ok=False)
        self.raw(goal+' --roster gap,missing',ok=False)
        self.assertFalse(self.raw(goal+' --roster gap')['replayed'])
        self.ledger_start('late','--goal audit',ok=False)

    def test_coaching_scope_and_default_competency(self):
        self.raw(CHECKPOINT+' --trigger failure --id local --correct 0 --focus stale-source --scope task')
        self.assertNotIn('coaching',self.raw('brief --role designer --task unrelated'))
        self.raw(CHECKPOINT+' --trigger correction --id setback --lesson private-key --focus missing-test')
        self.raw(CANDIDATE+' --id confirmed')
        self.raw('brief --role designer --task map --assignment learning')
        self.raw(CHECKPOINT.replace('local-evidence','design-2')+' --trigger task --id learning --lesson private-key --level adapted --first-check pass --verification visual')
        self.assertIn('transfer',self.raw('mastery --role designer')['coaching']['trend'])

    def test_periods_include_late_resolutions(self):
        import datetime,runpy
        api=runpy.run_path(str(SCRIPT))
        now=datetime.datetime.now().astimezone()
        def task(key,days,**more):
            return dict(id=key,role='developer',task='unit',model='unknown',trigger='task',scope='project',
                        recorded=(now-datetime.timedelta(days=days)).isoformat(),**more)
        rows=[task('old',30),task('recent',29),task('bug',1,generation=1,review_result='fail'),
              task('fixed',0,generation=1,resolves='bug')]
        with sqlite3.connect(':memory:') as db:
            api['ledger_init'](db)
            api['council'].setup(db)
            for schema in ('authority(id,project)','automation(project,state)','settings(project,mode)',
                           'proposals(id,data)','votes(id,project,event)','decisions(id,at,state,evidence)'):
                db.execute('CREATE TABLE '+schema)
            db.execute("INSERT INTO authority VALUES(1,'p')")
            api['publish_counts'](db,'p',True,'suggest',True,rows)
            for period,n in [('all',4),('current',2),('month',3)]:
                roles=api['portfolio_data'](db,period)['roles']
                self.assertEqual(sum(r['tasks'] for r in roles),n)
                self.assertEqual(sum(r['openReviews'] for r in roles),0)

    def test_transfer_evidence(self):
        self.call(CANDIDATE+' --id intro')
        self.call('brief --role designer --task map --assignment second')
        self.call(CHECKPOINT+' --trigger task --id second --correct 1 --lesson private-key --level applied')
        self.call('brief --role designer --task map --assignment third')
        self.call(CHECKPOINT+' --trigger task --id third --correct 1')
        result=self.call('ledger status')['coverage']
        self.assertEqual((result['opportunities'],result['applied']),(2,1))

    def test_private_portfolio(self):
        self.call('register-main','main')
        path=self.root/'home/.thoth-sage/order.html'
        def page():
            return path.read_text(encoding='utf8')
        self.assertIn('0 with outcomes',page())
        cmd=CHECKPOINT+' --trigger task --correct 1 --first-pass 1 --indicator consistent=1 --tokens 13753 --skill secretSkill=helped --id '
        self.call(cmd+'before')
        self.call('configure private')
        self.assertNotIn('13,753',page())
        self.call(cmd+'privateOutcome')
        body=page()
        self.assertIn('1 with outcomes',body)
        self.assertIn('13,753',body)
        self.assertIn('Design Consistency</b> · 1 / 1',body)
        self.assertIn('1 of 1 reported',body)
        for term in ['secretSkill','privateOutcome','local-evidence','model-a','<script','http://localhost']:
            self.assertNotIn(term,body)
        self.assertEqual(body.count('class="view"'),8)
        self.assertIn('Collective Learning',body)
        self.assertIn('light-mode',body)
        self.call(cmd+'tasklocal --scope task')
        self.call(cmd+'onlymain --scope task','main')
        self.call(CHECKPOINT+' --trigger task --scope personal --id excluded --tokens 42379 --correct 1')
        self.assertEqual(body,page())
        self.call('automation off')
        self.assertNotIn('13,753',page())
        self.call('automation on')
        self.assertIn('13,753',page())
        self.call('configure isolated')
        self.assertNotIn('13,753',page())
        self.call('configure private')
        self.call('configure isolated','main')
        self.assertNotIn('13,753',page())
        self.call('configure suggest','main')
        self.assertIn('13,753',page())
        path.write_text('preserve owner edits')
        self.assertEqual(self.call('refresh-status','main')['portfolio'],'skipped')
        self.assertEqual(page(),'preserve owner edits')

    def test_seven_day_counts(self):
        import runpy
        api=runpy.run_path(str(SCRIPT))
        days={'2026-12-07':[30,25,4],'2026-12-08':[10,6,5],'2026-12-14':[2,1,1]}
        self.assertIn('Total 12 · Reported 7',api['gold_chart'](days,'2026-12-14',False))
        self.assertIn('Attempts 7 · Passed 6',api['gold_chart'](days,'2026-12-14',True))
        self.assertLessEqual(SCRIPT.stat().st_size,256*1024)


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
        page=local/'mastery.html'
        put='library put --scope project --key note'
        note={'text':'Private project secret'}
        self.call(put+' --approve '+self.call(put,'main',data=note)['digest'],'main',data=note)
        command=CHECKPOINT+' --trigger task --id snap --skill probe@1=neutral --first-pass 0 --compact'
        self.assertEqual(self.call(command,'main')['practicalDue'],'Designer')
        self.assertNotIn('practicalDue',self.call(command,'main'))
        ticket=self.call('practical --role designer','main')['ticket']
        self.call('practical --role designer --submit --ticket '+ticket,'main',data=dict(normal=[],exception=[],changed=[]))
        self.assertFalse(self.call('refresh-status','main')['practicalDue'])
        body=page.read_text(encoding='utf8')
        self.assertIn('probe@1',body)
        self.assertNotIn(note['text'],body)
        self.assertNotIn('local-evidence',body)
        self.assertNotIn('<script',body)
        page.write_bytes(b'user edited')
        self.assertEqual(self.call('refresh-status','main')['status'],'skipped')
        self.assertEqual(page.read_bytes(),b'user edited')
        page.unlink()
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
        git('add','-f','--','.thoth/local/mastery.html')
        self.assertEqual(self.call('refresh-status','main')['status'],'skipped')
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

    def followup_case(self,lesson=None):
        self.call('register-main','main')
        outcome=(' --lesson '+lesson+' --level validated --correct 1 --first-pass 1'
                 if lesson else ' --correct 0 --first-pass 0 --missed 1')
        self.call(CHECKPOINT+' --trigger task --id private-anchor'+outcome)
        self.call('council discover')
        self.assertEqual(self.call('council list')['cases'][0]['event'],'private-anchor')
        brief='brief --role designer --task map'
        self.assertIn('followUp',self.call(brief))
        return brief

    def followup_proof(self,key,lesson=None,task='map',receipt=None):
        cmd=CHECKPOINT.replace('local-evidence',receipt or key+'-proof').replace('--task map','--task '+task)
        cmd+=' --trigger task --compact --correct 1 --first-pass 1 --id '+key
        return cmd+(' --lesson '+lesson+' --level validated' if lesson else '')

    def assert_tracking(self,event='private-anchor',**expected):
        cases={c['event']:c for c in self.call('council list')['cases']}
        self.assertIn('tracking',cases[event])
        counts=cases[event]['tracking']
        for key,value in expected.items():
            self.assertEqual(counts[key],value,(event,key,counts))

    def test_tracking_first_offer_and_replay(self):
        brief=self.followup_case()
        self.call(brief)
        self.assert_tracking(offered=0,pending=0)
        start=brief+' --assignment attempt --risk low'
        hint=self.call(start)['followUp']
        self.assertEqual(self.call(start)['followUp'],hint)
        self.assert_tracking(offered=1,pending=1,completed=0,reported=0)
        cmd=self.followup_proof('attempt',hint['lesson'])
        self.call(cmd)
        self.assertTrue(self.call(cmd)['replayed'])
        self.assert_tracking(offered=1,pending=0,completed=1,reported=1,reviewed=0,checked=1,passed=1,controls=0)
        self.call(self.followup_proof('control',task='export'))
        self.assert_tracking(offered=1,completed=1,reported=1,controls=1,checked=1,passed=1)

    def test_tracking_rework_and_review(self):
        brief=self.followup_case('known-fix')
        self.call(brief+' --assignment failed --risk low')
        self.call(CHECKPOINT.replace('local-evidence','failed-proof')+
                  ' --trigger task --id failed --first-pass 0 --correct 0 --redo 1 --repeat 1')
        self.assert_tracking(completed=1,checked=1,passed=0,rework=1,repeats=1,reported=0)
        assignment=self.call(brief+' --assignment corrected --risk low')
        self.assertEqual(assignment['followUp']['lesson'],'known-fix')
        cmd=self.followup_proof('corrected','known-fix')+' --reviewer qa --independent 1 --review-result pass'
        self.call(cmd+' --review-ref corrected-proof',ok=False)
        self.assert_tracking(completed=1,pending=1,reviewed=0)
        self.call(cmd+' --review-ref peer-proof')
        self.assert_tracking(offered=2,completed=2,pending=0,checked=2,passed=1,rework=1,repeats=1,reported=1,reviewed=1)

    def test_tracking_one_case_per_assignment(self):
        task=CHECKPOINT+' --trigger task --correct 0 --first-pass 0 --missed 1'
        for key in ('alpha','beta'):
            self.call('brief --role designer --task map --risk low --assignment '+key)
        for key in ('alpha','beta'):
            self.call(task.replace('local-evidence',key+'-receipt')+' --id '+key)
            self.call('council discover')
        prompt=self.call('brief --role designer --task map --risk low --assignment one')['followUp']
        selected=prompt['event']
        other,={'alpha','beta'}-{selected}
        self.call(self.followup_proof('one',prompt['lesson']))
        self.assert_tracking(selected,offered=1,completed=1,reported=1,passed=1)
        self.assert_tracking(other,offered=0,completed=0,reported=0,passed=0)

    def test_tracking_unprompted_assignment(self):
        # An older open assignment has no offer. Redisplaying it cannot backfill credit.
        start='brief --role designer --task map --assignment before --risk low'
        self.assertNotIn('followUp',self.call(start))
        brief=self.followup_case()
        lesson=self.call(brief)['followUp']['lesson']
        self.assertNotIn('followUp',self.call(start))
        self.call(self.followup_proof('before',lesson))
        self.assert_tracking(offered=0,completed=0,reported=0,checked=0,passed=0)

    def test_tracking_unknown_and_wrong_handle(self):
        self.followup_case('known-fix')
        self.call(CHECKPOINT.replace('local-evidence','unknown-proof')+' --trigger task --id uncertain')
        self.assert_tracking(completed=1,checked=0,passed=0,reported=0,rework=0,repeats=0)
        self.call(self.followup_proof('other','wrong-fix')+
                  ' --reviewer qa --independent 1 --review-result pass --review-ref peer-proof')
        self.assert_tracking(completed=2,checked=1,passed=1,reported=0,reviewed=0)

    def test_tracking_fresh_controls_and_evidence(self):
        self.followup_case('known-fix')
        reuse=self.followup_proof('bad-reuse','known-fix',receipt='local-evidence')
        self.call(reuse+' --reviewer qa --independent 1 --review-result pass --review-ref fresh-review')
        self.assert_tracking(completed=1,reported=1,reviewed=0)
        self.call(self.followup_proof('real-test','known-fix'))
        self.call(CHECKPOINT.replace('--task map','--task export')+' --trigger task --id unchecked')
        self.call(self.followup_proof('duplicate',task='probe',receipt='real-test-proof'))
        self.assert_tracking(controls=0)
        self.call(self.followup_proof('control',task='other'))
        self.assert_tracking(controls=1)

    def test_tracking_after_prompt_and_unprompted_reuse(self):
        brief=self.followup_case()
        self.call(brief+' --assignment test --risk low')
        h=self.call(brief)['followUp']['lesson']
        self.call(self.followup_proof('test',h)+' --repeat 0 --reviewer qa --independent 1 --review-result pass --review-ref peer')
        self.call(self.followup_proof('control',task='export'))
        self.assertNotIn('followUp',self.call(brief))
        self.call(self.followup_proof('later',h)+' --repeat 0')
        self.call(self.followup_proof('mismatch',h).replace('--model model-a','--model other'))
        self.call(CHECKPOINT+' --trigger task --id setback --first-pass 0 --correct 0 --redo 2 --repeat 1')
        data=self.call('council list')['cases'][0]['tracking']
        self.assertEqual((data['completed'],data['reported'],data['reviewed'],data['repeatChecks']),(1,1,1,1))
        v=data['comparison']
        self.assertEqual((v['before']['samples'],v['after']['samples'],v['retained']),(1,3,1))
        self.assertEqual(v['after']['first_pass']['sum'],2)
        self.assertEqual(v['after']['tokens']['n'],0)
        self.assertEqual(v['after']['repeat']['sum'],1)
        self.assertEqual(v['status'],'awaiting')

    def test_tracking_version_at_start_not_close(self):
        expected=json.loads((Path(__file__).resolve().parents[1]/'skills/thoth/scripts/release-info.json').read_text())['version']
        for key in ['old','interrupted','new']:
            self.call('brief --role designer --task map --risk low --assignment '+key)
        from contextlib import closing
        with closing(sqlite3.connect(self.root/'home/.thoth-sage/journal.sqlite')) as db, db:
            db.execute("UPDATE assignments SET spec=json_remove(spec,'$.release') WHERE id='old'")
            db.execute("UPDATE assignments SET spec=json_set(spec,'$.release','2026.1010.3') WHERE id='interrupted'")
        for key in ['old','interrupted','new']:
            self.call('brief --role designer --task map --risk low --assignment '+key)
            cmd=self.followup_proof(key)
            self.call(cmd)
            self.assertTrue(self.call(cmd)['replayed'])
        self.assertEqual([x['release'] for x in self.call('history')],['unknown','2026.1010.3',expected])

    def test_tracking_opt_out(self):
        brief=self.followup_case()
        self.call(brief+' --assignment unfinished --risk low')
        self.assert_tracking(offered=1,pending=1)
        self.call('automation off')
        self.call('council list',ok=False)
        self.call('automation on')
        self.assertNotIn('followUp',self.call(brief))
        for case in self.call('council list')['cases']:
            if case['event']=='private-anchor':
                self.assertFalse(case.get('tracking',{}).get('pending'))
        self.assertEqual(self.call('review','main'),[])

    def test_followup_progress(self):
        brief=self.followup_case()
        first=self.call(brief)['followUp']
        self.assertEqual((first['event'],first['signal'],first['step']),('private-anchor','missed','test'))
        self.assertEqual(first['sourceEvidence'],'local-evidence')
        self.assertIn('--lesson',first['action'])
        self.assertEqual(self.call('history --lesson '+first['lesson']),[])
        self.assertTrue(first['lesson'])
        start=brief+' --assignment proof --risk low'
        assigned=self.call(start)
        self.assertEqual(assigned['followUp'],first)
        self.assertLessEqual(len(json.dumps(assigned,separators=(',',':')).encode()),2450)
        self.assertEqual(self.call(start)['followUp'],first)
        cmd=self.followup_proof('proof',first['lesson'])+' --repeat 0'
        result=self.call(cmd)
        self.assertEqual((result['priorUse'],result['repeatCheck']),('reported',0))
        self.assertEqual(result['followUp']['step'],'control')
        self.assertEqual(result['followUp']['event'],'private-anchor')
        replay=self.call(cmd)
        self.assertTrue(replay['replayed'])
        self.assertEqual((replay['priorUse'],replay['repeatCheck']),('reported',0))
        control=brief.replace('--task map','--task export')
        boundary=self.call(control)['followUp']
        self.assertEqual(boundary['step'],'control')
        self.assertIn('without this lesson',boundary['action'])
        self.assertNotIn('sourceEvidence',boundary)
        done=self.call(self.followup_proof('boundary',task='export'))
        self.assertNotIn('priorUse',done)
        self.assertEqual(done['followUp']['step'],'classify')
        self.assertEqual(done['followUp']['event'],'private-anchor')
        self.assertEqual(self.call('council list')['cases'][0]['next'],'classify')
        self.assertEqual(len(self.call('history')),3)
        anchor=self.call('history --role designer --event '+first['event'])
        self.assertEqual([r['evidence'] for r in anchor],['local-evidence'])
        self.assertEqual(self.call('history --role builder --event '+first['event']),[])
        self.assertEqual(self.call('history --event '+first['event'],'other'),[])
        for request in (brief,control):
            self.assertNotIn('followUp',self.call(request))
        self.assertEqual(self.call('review','main'),[])

    def test_followup_relevance(self):
        brief=self.followup_case('private-fix')
        for request in (brief.replace('designer','builder'),brief.replace('--task map','--task export')):
            self.assertNotIn('followUp',self.call(request))
        for project in ('other','main'):
            self.assertNotIn('private-',json.dumps(self.call(brief,project)))
        self.assertEqual(self.call(brief)['followUp']['lesson'],'private-fix')
        self.call(self.followup_proof('unrelated','different-fix'))
        self.assertEqual(self.call(brief)['followUp']['step'],'test')

    def test_followup_no_inferred_credit(self):
        brief=self.followup_case()
        hint=self.call(brief+' --assignment unused --risk low --lean')['followUp']
        unreported=self.call(self.followup_proof('unused'))
        self.assertEqual(unreported['priorUse'],'unreported')
        self.assertIsNone(unreported['repeatCheck'])
        row=self.call('history')[-1]
        self.assertFalse(row.get('lesson'))
        self.assertFalse(row.get('level'))
        self.assertEqual(self.call(brief)['followUp'],hint)

    def test_followup_private_reference_and_repeat(self):
        self.call('register-main','main')
        self.call(CHECKPOINT.replace('local-evidence','x'*70)+
                  ' --trigger task --id original --correct 0 --first-pass 0 --missed 1')
        self.call('council discover')
        brief=self.call('brief --role designer --task map --assignment retry --risk low --lean')
        self.assertNotIn('sourceEvidence',brief['followUp'])
        self.assertIn('--repeat',brief['followUp']['action'])
        result=self.call(self.followup_proof('retry','unrelated')+' --repeat 1')
        self.assertEqual((result['repeatCheck'],result['priorUse']),(1,'unreported'))

    def test_followup_proof_boundaries(self):
        brief=self.followup_case('private-fix')
        self.call(self.followup_proof('copy','private-fix',receipt='local-evidence'))
        self.assertEqual(self.call(brief)['followUp']['step'],'test')
        self.call(self.followup_proof('apply','private-fix'))
        other=brief.replace('--task map','--task export')
        self.call(self.followup_proof('duplicate',task='export',receipt='apply-proof'))
        self.assertEqual(self.call(other)['followUp']['step'],'control')
        self.call(CHECKPOINT+' --trigger correction --lesson private-fix --id disputed')
        self.assertNotIn('followUp',self.call(other))
        self.assertNotEqual(self.call('council list')['cases'][0].get('next'),'classify')

    def test_followup_dismissal(self):
        brief=self.followup_case()
        self.call('council dismiss --event private-anchor')
        self.assertNotIn('followUp',self.call(brief))
        self.assertNotIn('followUp',self.call(self.followup_proof('later','fresh')))

    def test_followup_permission_boundaries(self):
        brief=self.followup_case()
        self.call('automation off')
        self.assertNotIn('followUp',self.call(brief))
        self.call('automation on')
        self.assertNotIn('followUp',self.call(brief))
        self.call('configure isolated')
        self.assertNotIn('followUp',self.call(brief))
        self.assertNotIn('followUp',self.call(self.followup_proof('local','fresh')))
        self.assertEqual(self.call('review','main'),[])

    def council_fixture(self):
        self.call('register-main','main')
        task=CHECKPOINT+' --trigger task --goal release'
        self.call(task+' --id a --first-pass 0 --correct 0 --missed 1')
        close=CHECKPOINT.replace('designer','vizier')+' --goal release --trigger goal --roster a --id close'
        lead=self.call(close+' --compact')['candidate']
        self.assertEqual(lead['event'],'a')
        self.assertTrue(self.call(close)['replayed'])
        self.assertIsNone(self.call('council discover')['candidate'])
        self.assertEqual(self.call('council list')['cases'][0]['state'],'needs-validation')
        task=CHECKPOINT+' --trigger task --first-pass 1 --correct 1'
        self.call(task.replace('local-evidence','new-case')+' --id test --lesson fix --level validated')
        self.call(task.replace('local-evidence','nearby-case').replace('--task map','--task other')+' --id control')
        self.assertEqual(self.call('council list')['cases'][0]['state'],'needs-classification')
        return 'council validate --test test --control control '+PROPOSAL

    def test_council_review_lifecycle(self):
        cmd=self.council_fixture()
        self.call(cmd.replace('--control control','--control test'),ok=False)
        preview=self.call(cmd)
        self.assertEqual(self.call('review','main'),[])
        allow=' --confirm '+preview['confirmation']
        self.call(cmd.replace('maps','ui')+allow,ok=False)
        result=self.call(cmd+allow)
        self.assertEqual(result['state'],'awaiting-approval')
        self.assertEqual(self.call('review','main'),[])
        self.call(cmd+allow,ok=False)
        event=result['validation']
        share='contribute '+PROPOSAL.replace('--event a','--event '+event)
        self.call(share,ok=False)
        self.call(share+' --approve '+result['key'])
        self.assertEqual(self.call('council list')['cases'][0]['state'],'submitted')
        report,=self.call('review','main')
        self.assertEqual(report['projects'],1)
        self.assertNotIn('local-evidence',json.dumps(report))
        self.assertNotIn('new-case',json.dumps(report))
        self.assertEqual(self.call('history')[0]['first_pass'],0)
        self.call('council dismiss --event a',ok=False)

    def test_council_dismissal_and_revocation(self):
        cmd=self.council_fixture()
        r=self.call(cmd+' --confirm '+self.call(cmd)['confirmation'])
        args=PROPOSAL.replace('--event a','--event '+r['validation'])
        self.call('council dismiss --event a')
        self.call('collect '+args,ok=False)
        self.call('contribute '+args+' --approve '+r['key'],ok=False)
        self.assertEqual(self.call('sweep --period weekly')['attention']['pending'],[])
        self.assertEqual(self.call('review','main'),[])

    def test_council_rejoin(self):
        cmd=self.council_fixture()
        r=self.call(cmd+' --confirm '+self.call(cmd)['confirmation'])
        self.call('configure isolated')
        self.call('council discover',ok=False)
        self.call('configure suggest')
        args=PROPOSAL.replace('--event a','--event '+r['validation'])
        self.call('collect '+args,ok=False)
        self.call('contribute '+args+' --approve '+r['key'],ok=False)
        self.assertEqual(self.call('review','main'),[])

    def test_council_direct_consent(self):
        key=self.call(CANDIDATE+' --id a')['routing']['digest']
        self.call('register-main','main')
        self.call('automation off')
        self.call('automation on')
        self.call('contribute '+PROPOSAL+' --approve '+key,ok=False)
        self.assertEqual(self.call('review','main'),[])

    def test_council_explicit_destination(self):
        first=self.call(CANDIDATE+' --id a')['routing']
        approval=' --approve '+first['digest']
        for state in ('unregistered','automation off','configure isolated'):
            if state=='automation off':
                self.call('register-main','main')
            elif state=='configure isolated':
                self.call('automation on','main')
            if state!='unregistered':
                self.call(state,'main')
            with self.subTest(state=state,operation='contribute'):
                self.call('contribute '+PROPOSAL+approval,ok=False)
            with self.subTest(state=state,operation='import'):
                self.call('import'+approval,'main',False,first['candidate'])
        self.call('configure suggest','main')
        self.assertEqual(self.call('review','main'),[])
        self.call('contribute '+PROPOSAL+approval)
        self.assertEqual(self.call('review','main')[0]['projects'],1)

    def test_council_retry(self):
        self.call('register-main','main')
        self.call('automation off','main')
        for project in ('game','other'):
            self.call('configure private',project)
            result=self.call(CANDIDATE+' --id secret-event',project)
            self.assertEqual(result['routing']['state'],'main-unavailable')
        self.call('automation on','main')
        for project,count in [('game',1),('game',1),('other',2)]:
            result=self.call('sweep --period weekly',project)
            self.assertFalse(result['attention']['pending'])
            review,=self.call('review','main')
            self.assertEqual(review['projects'],count)
            self.assertEqual(review['proposal'],dict(role='designer',context='maps',problem='inconsistent-design',
                             change='reuse-reference',destination='charter',exception='accessibility'))
            for private in ('secret-event','private-key','model-a','local-evidence'):
                self.assertNotIn(private,json.dumps(review))

    def test_council_withdrawal(self):
        for project,stage in [('game','approval --stage retired'),('other','correction')]:
            self.call('configure private',project)
            self.call(CANDIDATE+' --id a',project)
            self.call(CHECKPOINT+' --id b --lesson private-key --trigger '+stage,project)
        self.call('register-main','main')
        for project in ('game','other'):
            self.call('sweep --period weekly',project)
            self.call('contribute '+PROPOSAL,project,False)
        self.assertEqual(self.call('review','main'),[])

    def test_council_permission_change(self):
        self.assertEqual(self.call(CANDIDATE+' --id a')['routing']['state'],'pending')
        self.call('configure private')
        self.call('configure private','other')
        self.call(CANDIDATE+' --id a','other')
        self.call('configure isolated','other')
        self.call('register-main','main')
        for project in ('game','other'):
            self.call('sweep --period weekly',project)
        self.call('configure private','other')
        self.call('sweep --period monthly','other')
        self.assertEqual(self.call('review','main'),[])

    def test_council_compact_classification(self):
        out=self.call(CANDIDATE.split(' --context')[0]+' --compact --id a')
        self.assertEqual(out['routing']['state'],'classification-needed')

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

    def test_placeholder_model_replay(self):
        cmd=CHECKPOINT.replace('model-a','Default')+' --trigger task --correct 1 --id gap'
        result=self.call(cmd)
        self.assertIn('model',result['unmeasured'])
        self.assertIsNone(result['development']['comparableTasks'])
        self.assertTrue(self.call(cmd)['replayed'])
        self.assertEqual([r['model'] for r in self.call('history')],['Default'])
        self.assertEqual(self.call(CHECKPOINT+' --trigger task --correct 1 --id known')['signals'],['task'])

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
