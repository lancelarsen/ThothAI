"""Wisdom integration checks. Use a disposable home and synthetic metadata only."""
from contextlib import closing
import datetime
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

    def call(self,args,ok=True,main=False):
        ret=subprocess.run([sys.executable,'-I',SCRIPT,*args.split()],env=self.env,
                           cwd=self.main if main else self.checkout,capture_output=True,text=True)
        self.assertEqual(ret.returncode==0,ok,(args,ret.stderr[-400:]))
        if ok:
            return json.loads(ret.stdout)

    def begin(self,key,extra='',role='builder'):
        return self.call(f'brief --role {role} --task private-task --assignment {key} '+extra)

    def finish(self,key,extra='',role='builder'):
        return self.call(f'checkpoint --role {role} --task private-task --trigger task --model auto --id {key} '
                         '--first-check pass --correct 1 --verification test --evidence secret-'+key+' '+extra)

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

    def stamp(self,env,n,turn='abc'):
        self.env.update(env)
        time=datetime.datetime.now(datetime.timezone.utc)
        day=self.home/'.codex/sessions'/time.strftime('%Y/%m/%d')
        day.mkdir(parents=True,exist_ok=True)
        thread,session=env['CODEX_THREAD_ID'],env['CODEX_SESSION_ID']
        def record(kind,**payload):
            return json.dumps(dict(type=kind,timestamp=time.isoformat(),payload=payload),separators=(',',':'))+'\n'
        data=record('session_meta',id=thread,session_id=session,cwd=str(self.checkout))
        data+=record('turn_context',turn_id=turn,cwd=str(self.checkout),model='observed')
        data+=record('response_item',type='custom_tool_call',name='exec')
        data+=record('token_usage_record',session_id=session,thread_id=thread,turn_id=turn,
                     model='observed',thread_token_usage=dict(total_tokens=n))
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
        self.call('ledger bind --assignment child')
        self.stamp(child,160)
        self.call('ledger settle --assignment child')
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
