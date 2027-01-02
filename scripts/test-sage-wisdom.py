"""Wisdom integration checks. Use a disposable home and synthetic metadata only."""
from contextlib import closing
import datetime
import hashlib
import json
import os
from pathlib import Path
import runpy
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import uuid


SCRIPT=Path(__file__).resolve().parents[1]/'skills/thoth-sage/scripts/sage.py'


class Wisdom(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root=Path(temp.name)
        self.home=root/'home'
        self.main=root/'main'
        self.checkout=root/'participant'
        for folder in (self.home,self.main,self.checkout):
            folder.mkdir()
        self.env=dict(os.environ,HOME=str(self.home),USERPROFILE=str(self.home),
                      CODEX_HOME=str(self.home/'.codex'))
        self.env.pop('CODEX_SESSION_ID',None)
        self.env.pop('CODEX_THREAD_ID',None)
        self.order=self.home/'.thoth-sage/order.html'

    def call(self,args,ok=True,main=False,input_data=''):
        parts=args.split() if isinstance(args,str) else args
        ret=subprocess.run([sys.executable,'-I',SCRIPT,*parts],env=self.env,
                           cwd=self.main if main else self.checkout,capture_output=True,text=True,input=input_data,timeout=30)
        self.assertEqual(ret.returncode==0,ok,(args,ret.stderr[-400:]))
        if ok:
            return json.loads(ret.stdout)

    def begin(self,key,extra='',role='builder'):
        return self.call(f'brief --role {role} --task private-task --assignment {key} '+extra)

    def finish(self,key,extra='',role='builder'):
        return self.call(f'checkpoint --role {role} --task private-task --trigger task --model auto --id {key} '
                         '--first-check pass --correct 1 --verification test --evidence secret-'+key+' '+extra)

    def setup_receipt(self,**choices):
        def sha(value):
            return hashlib.sha256(value.encode()).hexdigest()
        root=self.checkout.resolve()
        key=sha(str(root).lower() if os.name=='nt' else str(root))[:24]
        storage=root.parent/'external storage'/'projects'/key/'storage'
        directory=storage/'guided-setup'/sha(str(root))[:32]
        local=root/'.thoth/local'
        for folder in (storage/'vault',directory,local):
            folder.mkdir(parents=True,exist_ok=True)
        def write(path,data):
            text=json.dumps(data)
            path.write_text(text,encoding='utf8')
            return sha(text)
        (local/'.gitignore').write_bytes(b'*\n')
        write(local/'storage.json',dict(schemaVersion=1,storagePath=str(storage/'vault'),storageRootIdentity='fixture'))
        pin='f'*64
        pin_hash=write(local.parent/'helper-pin.json',dict(schemaVersion=1,recordType='helper-pin',digest=pin,
                       package=dict(name='thoth-workspace',version='2026.1230.1')))
        manifest=write(local.parent/'render-manifest.json',dict(recordType='codex-render-manifest',
            projectId='project-'+key,projectRoot=str(root),helperBinding=dict(pinDigest=pin),
            roles=[dict(role='sage',status='selected')],learning=dict(roles=[dict(role='sage')])))
        stamp=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
        feedback=dict(schemaVersion=1,issuedAt=stamp,sageMode='suggest',numericFeedback='inherit',
                      previewDigest='d'*64,nonce=str(uuid.uuid4()),projectId='project-'+key,
                      checkoutId='checkout-'+key,pinDigest=pin)
        feedback.update(choices)
        task='guided-setup-'+sha(json.dumps(feedback,separators=(',',':')))[:36]
        digest=sha(task)
        receipt=directory/(digest+'.json')
        plan_digest=sha('plan-'+task)
        write(receipt,dict(reviewDigest=digest,manifestHash=manifest,workflow=dict(taskId=task),planDigest=plan_digest,
                           feedback=feedback,pinDigest=pin))
        tx=str(uuid.uuid4())
        write(directory/('transaction-'+tx+'.json'),dict(reviewDigest=digest,manifestHash=manifest,feedbackPending=True))
        self.witness=dict(schemaVersion=1,transactionId=tx,projectRoot=str(root),storageRoot=str(storage),projectId='project-'+key,
                          checkoutId='checkout-'+key,taskId=task,planDigest=plan_digest,manifestHash=manifest,pinHash=pin_hash)
        return ['refresh-status','--new-install',receipt,'--install-transaction',tx]

    def install(self,command=None,**options):
        command=command or self.setup_receipt()
        options.setdefault('input_data',json.dumps(self.witness))
        return self.call(command,**options)['numericFeedback']

    def test_new_projects_grant_and_replay(self):
        self.call('register-main',main=True)
        self.assertEqual(self.call('wisdom --status',main=True)['newProjects'],'off')
        self.call('wisdom --new-projects on',ok=False)
        self.assertNotIn('newProjects',self.call('wisdom --status'))
        self.assertEqual(self.call('wisdom --new-projects on',main=True)['newProjects'],'on')
        command=self.setup_receipt()
        self.call('wisdom --new-projects on',main=True)
        self.assertNotIn('numericFeedback',self.call('refresh-status'))
        self.assertEqual(self.call('wisdom --status')['sharing'],'unset')
        self.begin('prior')
        self.assertEqual(self.install(command),'enabled')
        participants=self.call('wisdom --portfolio',main=True)['participants']
        self.assertEqual((participants['enrolled'],participants['reporting']),(1,0))
        self.finish('prior')
        self.assertEqual(self.call('wisdom --portfolio',main=True)['participants']['reporting'],0)
        self.begin('new')
        self.finish('new')
        self.assertEqual(self.call('wisdom --portfolio',main=True)['participants']['reporting'],1)
        self.assertEqual(self.install(command),'already-enabled')
        self.assertEqual(self.call('wisdom --portfolio',main=True)['participants']['roles']['developer']['tasks'],1)
        status=self.call('wisdom --status')
        self.assertEqual((status['sharing'],status['meter'],status['modelSource'],status['mode']),
                         ('on','unset','unset','suggest'))
        self.call('wisdom --new-projects off',main=True)
        self.assertEqual(self.call('wisdom --status')['sharing'],'on')
        self.call('wisdom --sharing off')
        self.call('wisdom --new-projects on',main=True)
        self.assertEqual(self.install(),'off')
        self.assertEqual(self.call('wisdom --status')['sharing'],'off')

    def test_new_projects_cutoff_and_disabled_state(self):
        self.call('wisdom --new-projects on',main=True,ok=False)
        self.call('register-main',main=True)
        self.call('wisdom --new-projects on',main=True)
        self.assertEqual(self.install(main=True),'ineligible')
        command=self.setup_receipt()
        self.call('wisdom --new-projects off',main=True)
        self.call('wisdom --new-projects on',main=True)
        self.call(command[:3],ok=False)
        self.call([command[0],*command[3:]],ok=False)
        self.assertEqual(self.install(command),'ineligible')
        self.assertEqual(self.install(self.setup_receipt(issuedAt='9999-12-31T23:59:59.999Z')),'ineligible')
        self.assertEqual(self.call('wisdom --status')['sharing'],'unset')
        for command,undo in [('automation off','automation on'),('configure isolated','configure suggest')]:
            self.call(command,main=True)
            self.call('wisdom --new-projects on',main=True,ok=False)
            self.assertEqual(self.install(),'unavailable')
            self.call(undo,main=True)
            self.call('wisdom --new-projects on',main=True)
            self.call(command)
            skipped=self.setup_receipt()
            self.assertEqual(self.install(skipped),'ineligible')
            self.call(undo)
            self.assertEqual(self.install(skipped),'ineligible')
            self.assertEqual(self.call('wisdom --status')['sharing'],'unset')

    def test_new_projects_local_choices(self):
        self.assertEqual(self.install(),'unavailable')
        self.call('register-main',main=True)
        self.assertEqual(self.install(),'off')
        self.call('wisdom --sharing off')
        self.call('wisdom --new-projects on',main=True)
        self.assertEqual(self.install(),'off')
        self.call('wisdom --sharing on')
        self.assertEqual(self.install(),'already-enabled')
        self.call('automation off')
        self.call('automation on')
        self.assertEqual(self.install(),'off')

    def test_install_receipt_guards(self):
        self.call('register-main',main=True)
        self.call('wisdom --new-projects on',main=True)
        for bad in (dict(sageMode='isolated'),dict(numericFeedback='off'),dict(checkoutId='other'),
                    dict(projectId='other'),dict(pinDigest='a'*64),dict(issuedAt='2026-02-30T00:00:00.000Z')):
            with self.subTest(choice=bad):
                self.assertEqual(self.install(self.setup_receipt(**bad)),'ineligible')
        command=self.setup_receipt()
        self.assertEqual(self.install([*command[:-1],str(uuid.uuid4())]),'unavailable')
        path=command[2]
        data=json.loads(path.read_bytes())
        data['feedback']['nonce']=str(uuid.uuid4())
        path.write_text(json.dumps(data),encoding='utf-8')
        self.assertEqual(self.install(command),'ineligible')
        command=self.setup_receipt()
        (self.checkout/'.thoth/render-manifest.json').write_text('{}')
        self.assertEqual(self.install(command),'ineligible')
        command=self.setup_receipt()
        self.witness['storageRoot']=str(self.home/'other-storage')
        self.assertEqual(self.install(command),'ineligible')
        self.assertEqual(self.call('wisdom --status')['sharing'],'unset')

    @unittest.skipUnless(os.name=='nt','Windows native file sharing')
    def test_install_with_exclusive_native_route(self):
        import ctypes
        from ctypes import wintypes
        self.call('register-main',main=True)
        self.call('wisdom --new-projects on',main=True)
        command=self.setup_receipt()
        # Reproduce the native lease on the disposable fixture's existing file.
        marker=self.checkout/'.thoth/local/storage.json'
        kernel=ctypes.WinDLL('kernel32',use_last_error=True)
        open_file=kernel.CreateFileW
        open_file.restype=wintypes.HANDLE
        open_file.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,wintypes.LPVOID,
                            wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE]
        handle=open_file(str(marker),0x80000000,0,None,3,0,None)
        self.assertNotEqual(handle,wintypes.HANDLE(-1).value)
        try:
            with self.assertRaises(PermissionError):
                marker.read_bytes()
            self.assertEqual(self.install(command),'enabled')
        finally:
            kernel.CloseHandle(wintypes.HANDLE(handle))

    def test_install_initial_mode_only(self):
        self.call('register-main',main=True)
        self.call('wisdom --new-projects on',main=True)
        command=self.setup_receipt(sageMode='manual')
        self.assertEqual(self.install(command),'enabled')
        self.assertEqual(self.call('wisdom --status')['mode'],'suggest')
        self.call('configure manual')
        self.assertEqual(self.call('wisdom --status')['sharing'],'on')
        self.call('configure suggest')
        self.assertEqual(self.call('wisdom --status')['sharing'],'off')
        self.assertEqual(self.install(command),'off')

    def test_install_different_mode(self):
        self.call('register-main',main=True)
        self.call('wisdom --new-projects on',main=True)
        self.assertEqual(self.install(self.setup_receipt(sageMode='private')),'enabled')
        self.call('configure manual')
        self.assertEqual(self.call('wisdom --status')['sharing'],'off')

    def test_install_authoritative_binding(self):
        self.call('register-main',main=True)
        self.call('wisdom --new-projects on',main=True)
        command=self.setup_receipt()
        command[2].with_name('feedback-'+command[-1]+'.json').write_text('{}')
        self.assertEqual(self.install(command),'ineligible')
        command=self.setup_receipt()
        original=json.dumps(self.witness)
        for bad in ('','null','{}','truncated',' '*16385+original,original[:-1]+',"schemaVersion":1}',
                    json.dumps(dict(self.witness,schemaVersion=True)),json.dumps(dict(self.witness,extra=1))):
            self.assertEqual(self.install(command,input_data=bad),'ineligible')
        for key in self.witness:
            with self.subTest(changed=key):
                changed=dict(self.witness,**{key:'other'})
                self.assertEqual(self.install(command,input_data=json.dumps(changed)),'ineligible')
        self.assertEqual(self.call('wisdom --status')['sharing'],'unset')

    def test_local_opt_in_and_withdraw(self):
        self.call('register-main',main=True)
        self.begin('prior')
        self.call('wisdom --sharing on')
        self.finish('prior')
        self.begin('scoped')
        self.finish('scoped','--scope task')
        self.assertEqual(self.call('wisdom --portfolio',main=True)['participants']['reporting'],0)
        self.begin('eligible')
        self.finish('eligible','--tokens 123 --redo 0')
        self.assertEqual(self.call('wisdom --sharing on')['mode'],'suggest')
        self.call('wisdom --portfolio',ok=False)
        status=self.call('wisdom --portfolio',main=True)['participants']
        self.assertEqual(status['enrolled'],1)
        self.assertEqual(status['roles']['developer']['tasks'],1)
        self.assertEqual(status['roles']['developer']['tokens'],123)
        self.assertEqual(self.call('wisdom')['roles']['developer']['tasks'],3)
        page=self.order.read_text(encoding='utf-8')
        self.assertIn('Projects With Outcomes',page)
        self.assertNotIn('private-task',page)
        self.assertNotIn('secret-eligible',page)
        with closing(sqlite3.connect(self.home/'.thoth-sage/journal.sqlite')) as db:
            data=json.loads(db.execute('SELECT data FROM outcome_totals').fetchone()[0])
        self.assertTrue(all(type(v) is int for v in data['developer'].values()))
        for action,restore in [('wisdom --sharing off',None),('automation off','automation on'),
                               ('configure isolated','configure suggest')]:
            self.call(action)
            self.assertNotIn('Projects With Outcomes',self.order.read_text(encoding='utf-8'))
            if restore:
                self.call(restore)
            self.assertEqual(self.call('wisdom --status')['sharing'],'off')
            self.call('wisdom --sharing on')
            self.assertEqual(self.call('wisdom --portfolio',main=True)['participants']['reporting'],0)

    def test_lean_and_routing(self):
        full=self.begin('gate','--risk high',role='gatekeeper')
        lean=self.begin('gate','--risk high --lean',role='gatekeeper')
        for key in ('ledger','review','kit'):
            self.assertEqual(full[key],lean[key])
        self.assertEqual(lean['review']['role'],'qa')
        self.assertLess(len(json.dumps(lean)),.85*len(json.dumps(full)))
        mod=runpy.run_path(str(SCRIPT))['delegation']
        plan=dict(owners=['qa'],disabled=[],cross=False)
        rows=[dict(role='chief',id='v',task='work',first_pass=0,redo=3),
              dict(role='qa',id='q',delegate='child',task='testing',handoff='both')]
        self.assertEqual(mod.evaluate(plan,rows,[])['routingPassed'],1)
        rows[1]['handoff']='start'
        self.assertEqual(mod.evaluate(plan,rows,[])['routingPassed'],0)
        self.assertEqual(mod.evaluate(None,rows,[])['routingChecks'],0)

    def test_learning_coverage_and_history(self):
        mod=runpy.run_path(str(SCRIPT))['delegation']
        today=datetime.date.today()
        rows=[dict(id=str(n),role='developer',trigger='task',scope='project',task='work',model='unknown',
                   first_pass=0,correct=1,recorded=(today-datetime.timedelta(days=n)).isoformat()+'T12:00:00')
              for n in range(15)]
        self.assertEqual(len(mod.ledger_snapshot(rows)['days']),14)
        rows[0].update(opportunity=True,used_prior=True,level='validated',verification='test')
        rows[1].update(opportunity=True,used_prior=True,level='adapted',verification='reported')
        rows[2].update(opportunity=True,repeat=1,missed=1)
        r=mod.impact(rows)['developer']
        self.assertEqual((r['offered'],r['applied'],r['verifiedUse'],r['recovered']),(3,2,1,15))
        self.assertEqual((r['repeat'],r['repeatChecks'],r['metered']),(1,1,0))

    def channel(self):
        now=datetime.datetime.now(datetime.timezone.utc)
        tid=str(uuid.UUID(int=(int(now.timestamp()*1000)<<80)|(7<<76)|(2<<62)|uuid.uuid4().int%(1<<60)))
        return dict(CODEX_THREAD_ID=tid,CODEX_SESSION_ID=str(uuid.uuid4()),CODEX_TOOL_CALL_ID='exec-'+str(uuid.uuid4()))

    def stamp(self,env,n,turn='abc',model='observed'):
        self.env.update(env)
        time=datetime.datetime.now(datetime.timezone.utc)
        day=self.home/'.codex/sessions'/time.strftime('%Y/%m/%d')
        day.mkdir(parents=True,exist_ok=True)
        thread,session=env['CODEX_THREAD_ID'],env['CODEX_SESSION_ID']
        def record(kind,**payload):
            return json.dumps(dict(type=kind,timestamp=time.isoformat(),payload=payload),separators=(',',':'))+'\n'
        data=record('session_meta',id=thread,session_id=session,cwd=str(self.checkout))
        data+=record('turn_context',turn_id=turn,cwd=str(self.checkout),model=model)
        data+=record('response_item',type='custom_tool_call',encrypted_content='X'*524,
                     id='opaque',status='completed',call_id='call',name='exec',input='private')
        data+=record('token_usage_record',session_id=session,thread_id=thread,turn_id=turn,
                     model=model,thread_token_usage=dict(total_tokens=n))
        (day/('rollout-test-'+thread+'.jsonl')).write_text(data,encoding='utf-8')

    def test_bound_meter(self):
        parent=self.channel()
        child=self.channel()
        self.stamp(parent,1000)
        self.call('wisdom --meter on',ok=False)
        self.call('model-source on')
        self.begin('legacy','--direct')
        self.stamp(parent,1111)
        self.finish('legacy')
        self.assertIsNone(self.call('history')[-1].get('tokens'))
        self.call('wisdom --meter on')
        self.begin('child')
        self.call('ledger bind --assignment child',ok=False)
        self.stamp(child,120)
        self.assertEqual(self.call('ledger bind --assignment child'),dict(bound=True,baseline='observed'))
        self.stamp(child,160)
        self.assertEqual(self.call('ledger bind --assignment child')['baseline'],'observed')
        self.assertEqual(self.call('ledger settle --assignment child'),dict(settled=True,interval='observed'))
        self.stamp(child,190)
        self.assertEqual(self.call('ledger settle --assignment child')['interval'],'observed')
        self.stamp(parent,1900)
        args='--delegate worker --handoff both'
        self.finish('child',args)
        self.assertTrue(self.finish('child',args)['replayed'])
        result=self.call('history')[-1]
        self.assertEqual((result['model'],result['tokens']),('observed',40))
        self.begin('unbound','--direct')
        self.stamp(parent,2000)
        self.finish('unbound',args)
        row=self.call('history')[-1]
        self.assertEqual(row['model'],'unknown')
        self.assertIsNone(row.get('tokens'))
        self.begin('override','--direct')
        self.stamp(parent,2100)
        self.finish('override','--tokens 92')
        self.assertEqual(self.call('wisdom')['roles']['developer']['automatic'],1)

    def test_partial_and_invalid_windows(self):
        parent,child=self.channel(),self.channel()
        self.call('model-source on')
        self.call('wisdom --meter on')
        for key,start,end in [('nochange',100,100),('missing',None,130),('invalid',100,True)]:
            self.stamp(parent,800)
            self.begin(key)
            self.stamp(child,start)
            mark=self.call('ledger bind --assignment '+key)
            self.assertEqual(mark['baseline'],'model-only' if start is None else 'observed')
            self.stamp(child,end)
            self.assertEqual(self.call('ledger settle --assignment '+key)['interval'],'model-only')
            self.stamp(parent,900,model='parent')
            self.finish(key,'--delegate worker --handoff both')
            row=self.call('history')[-1]
            self.assertEqual((row['model'],row['metered']['missing']),('observed',1))
            self.assertIsNone(row.get('tokens'))
            self.assertNotIn('private',json.dumps(row['metered']))
        for key,fields in [('mixed',dict(model='other')),('turn',dict(turn='new'))]:
            self.stamp(parent,100)
            self.begin(key,'--direct')
            self.stamp(parent,120,**fields)
            self.finish(key)
            self.assertTrue(self.finish(key)['replayed'])
            row=self.call('history')[-1]
            self.assertEqual(row['model'],'unknown')
            self.assertIsNone(row.get('tokens'))
        self.assertEqual(self.call('wisdom')['roles']['developer']['metered'],0)

    def test_mismatched_delegate_never_uses_parent(self):
        parent,child=self.channel(),self.channel()
        self.call('model-source on')
        self.call('wisdom --meter on')
        self.stamp(parent,100,model='parent')
        self.begin('mismatch')
        self.stamp(child,80)
        self.call('ledger bind --assignment mismatch')
        self.stamp(child,125,turn='different')
        self.assertEqual(self.call('ledger settle --assignment mismatch')['interval'],'unknown')
        self.stamp(parent,180,model='parent')
        self.finish('mismatch')
        row=self.call('history')[-1]
        self.assertEqual(row['model'],'unknown')
        self.assertIsNone(row.get('tokens'))

    def test_overlap_and_withdrawal(self):
        channel=self.channel()
        self.stamp(channel,123)
        self.call('model-source on')
        self.call('wisdom --meter on')
        for key in ('first','second'):
            self.begin(key,'--direct')
        self.stamp(channel,145)
        for key in ('second','first'):
            self.finish(key)
        self.begin('interrupted','--direct')
        self.call('model-source off')
        self.call('model-source on')
        self.assertEqual(self.call('wisdom --status')['meter'],'off')
        self.stamp(channel,190)
        self.finish('interrupted')
        self.assertEqual(self.call('wisdom')['roles']['developer']['metered'],0)


if __name__=='__main__':
    unittest.main()
