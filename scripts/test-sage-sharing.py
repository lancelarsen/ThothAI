"""Exercise project consent and Main aggregation in an isolated Sage profile."""
import argparse
import datetime
import json
from pathlib import Path
import runpy
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


API=runpy.run_path(str(Path(__file__).resolve().parents[1]/'skills/thoth-sage/scripts/sage.py'))
METHOD='l2-invariant-check@1'
PROJECTS=('main','one','two')


def sample(days=0,adverse=False,**changes):
    stamp=(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=days)).isoformat()
    rows=[]
    for i in range(10):
        added=i>=5
        names=['private-tool@1']+([METHOD] if added else [])
        passed=int(added!=adverse)
        row=dict(id=f'private-id-{i}',recorded=stamp,scope='project',generation=1,active_eligible=True,
                 role='developer',task='private-task',risk='standard',model='private-model',
                 instruction_version='private-guide',release='private-release',trigger='task',level=None,
                 skill=[dict(name=name,outcome='neutral',tokens=None) for name in names],
                 first_pass=passed,correct=1,redo=1-passed,tokens=100,seconds=30)
        rows.append(dict(row,**changes))
    return rows


class ProjectSharing(unittest.TestCase):
    def setUp(self):
        home=tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        private=patch.object(Path,'home',return_value=Path(home.name))
        private.start()
        self.addCleanup(private.stop)
        self.db=API['journal']()
        self.addCleanup(self.db.close)
        self.parser=argparse.ArgumentParser()
        API['skills_parser'](self.parser.add_subparsers(dest='command'),lambda *a,**kw: None)
        self.act('main','register-main')
        for project in ('one','two','three'):
            self.act(project,'configure',mode='private')

    def act(self,project,command,**args):
        return API['action'](self.db,project,SimpleNamespace(command=command,**args))

    def sharing(self,project,state):
        args=self.parser.parse_args(['skills','sharing',state])
        return API['action'](self.db,project,args)

    def enroll(self,*projects):
        # Simulate projects that joined before both monthly and older work.
        before=(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=60)).isoformat()
        with patch.dict(API['action'].__globals__,now=lambda:before):
            for project in projects:
                self.sharing(project,'on')

    def publish(self,project,rows):
        state=self.act(project,'status')
        API['publish_counts'](self.db,project,state['main'],state['mode'],state['automation']=='on',rows)
        row=self.db.execute('SELECT data FROM rollups WHERE project=?',(project,)).fetchone()
        return json.loads(row[0]) if row else {}

    def visible(self,period='all'):
        return METHOD in str(API['portfolio_data'](self.db,period)['insights'])

    def test_consent_and_new_evidence_only(self):
        for project in ('main','one'):
            self.assertEqual(dict(sharing='off',since=None),self.sharing(project,'status'))
            self.assertFalse(self.publish(project,sample()).get('methodVotes'))
            status=self.sharing(project,'on')
            self.assertEqual('on',status['sharing'])
            self.assertTrue(status['since'])
            self.assertEqual(status,self.sharing(project,'on'))
            self.assertEqual(status,self.sharing(project,'status'))
            self.assertFalse(self.publish(project,sample(days=1)).get('methodVotes'))
            self.assertFalse(self.publish(project,sample(recorded=status['since'])).get('methodVotes'))
            self.assertTrue(self.publish(project,sample()).get('methodVotes'))
            self.sharing(project,'off')
            self.assertFalse(self.publish(project,sample()).get('methodVotes'))
        for mode in ('suggest','manual','isolated'):
            self.act('two','configure',mode=mode)
            with self.assertRaises(ValueError):
                self.sharing('two','on')
        self.act('main','configure',mode='isolated')
        self.act('one','automation',state='off')
        for project in ('main','one'):
            with self.assertRaises(ValueError):
                self.sharing(project,'on')

    def test_public_codes_and_exclusions(self):
        self.enroll('one')
        for changes in (dict(scope='personal'),dict(scope='task'),dict(active_eligible=False)):
            self.assertFalse(self.publish('one',sample(**changes)).get('methodVotes'))
        data=self.publish('one',sample())
        self.assertNotIn('private-',json.dumps(data))
        self.assertNotIn(METHOD,json.dumps(data))
        self.assertEqual({'52':1},data['methodVotes'])
        self.assertEqual({'52':1},data['current']['methodVotes'])
        self.assertEqual({'52':1},data['monthMethodVotes'])
        for day in data['daily'].values():
            self.assertNotIn('methodVotes',day)

    def test_distinct_projects_and_revocation(self):
        self.enroll(*PROJECTS)
        for project in PROJECTS:
            self.assertFalse(self.visible())
            self.publish(project,sample())
            self.publish(project,sample())
        self.assertTrue(self.visible())
        self.sharing('two','off')
        for period in ('all','current','month'):
            self.assertFalse(self.visible(period))
        self.assertEqual(3,API['portfolio_data'](self.db)['projects'])
        self.sharing('two','on')
        self.assertFalse(self.visible())
        self.publish('two',sample(days=1))
        self.assertFalse(self.visible())
        self.publish('two',sample())
        self.assertTrue(self.visible())

    def test_live_membership_and_adverse_vote(self):
        self.enroll(*PROJECTS,'three')
        for project in PROJECTS:
            self.publish(project,sample())
        self.assertTrue(self.visible())
        self.publish('three',sample(adverse=True))
        self.assertFalse(self.visible())
        self.act('three','configure',mode='suggest')
        self.assertTrue(self.visible())
        self.act('three','configure',mode='private')
        self.assertEqual('off',self.sharing('three','status')['sharing'])
        self.assertTrue(self.visible())
        self.act('one','automation',state='off')
        self.assertFalse(self.visible())
        self.act('one','automation',state='on')
        self.assertEqual('off',self.sharing('one','status')['sharing'])
        self.assertFalse(self.visible())

    def test_main_controls_membership(self):
        self.enroll('one','two','three')
        for project in ('one','two','three'):
            self.publish(project,sample())
        self.assertTrue(self.visible())
        self.act('main','automation',state='off')
        self.assertFalse(self.visible())
        self.act('main','automation',state='on')
        self.assertTrue(self.visible())
        self.act('main','configure',mode='isolated')
        self.assertFalse(self.visible())

    def test_periods_and_stale_month(self):
        self.enroll(*PROJECTS)
        for project in PROJECTS:
            self.publish(project,sample(days=31))
        self.assertTrue(self.visible())
        self.assertTrue(self.visible('current'))
        self.assertFalse(self.visible('month'))
        for project in PROJECTS:
            self.publish(project,sample(generation=0))
        self.assertFalse(self.visible('current'))
        self.assertTrue(self.visible('month'))
        self.db.execute("UPDATE rollups SET data=json_set(data,'$.asof','2000-01-01') WHERE project='two'")
        self.assertFalse(self.visible('month'))
        self.assertTrue(self.visible())


if __name__=='__main__':
    unittest.main()
