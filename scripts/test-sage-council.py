"""Run against Sage helpers in memory without opening a journal."""
from pathlib import Path
import datetime as dt
import runpy
import unittest

api=runpy.run_path(str(Path(__file__).resolve().parents[1]/'skills/thoth-sage/scripts/sage.py'))
start=dt.datetime(2026,10,2,tzinfo=dt.timezone.utc)
def row(i,**fields):
    r=dict(id=f'event-{i}',goal=f'g{i}',role='developer',trigger='task',scope='project',task='portal',
           recorded=(start+dt.timedelta(seconds=i)).isoformat(),model='m',correct=1,first_pass=1,
           redo=0,seconds=3,tokens=100,evidence='hidden-'+str(i),level=None)
    return r|fields

class Council(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.discover=staticmethod(api['council'].council_discover)
        cls.effect=staticmethod(api['council'].council_effect)

    def test_strength_and_exclusion(self):
        rows=[row(1,repeat=1),row(2,redo=1,first_pass=0),row(3,missed=1),
              row(4,resolves='event-2'),row(5,goal='g1',repeat=1),row(6,trigger='goal')]
        original=repr(rows)
        self.assertEqual(self.discover(rows)['event'],'event-5')
        self.assertEqual(self.discover(rows,goal='g3')['signal'],'missed')
        self.assertEqual(self.discover(rows,excluded=['event-5'])['signal'],'rework')
        self.assertEqual(self.discover(rows,goal='g4')['signal'],'fix')
        self.assertIsNone(self.discover(rows,goal='g1',excluded=['event-1']))
        self.assertIsNone(self.discover(rows,goal='g6'))
        self.assertEqual(repr(rows),original)

    def test_privacy_and_lesson_lifecycle(self):
        rows=[row(0,trigger='goal'),row(1,scope='personal',repeat=1),row(2,scope='task',repeat=1),
              row(3,lesson='retire',correct=1,level='adapted'),row(4,lesson='retire',stage='retired',trigger='approval'),
              row(5,lesson='dispute',level='validated'),row(6,lesson='dispute',trigger='correction'),
              row(7,id='free form text',repeat=1),row(8,repeat=1,role='foreign'),row(9)]
        self.assertIsNone(self.discover(rows))
        rows.append(row(10,lesson='dispute',level='validated'))
        self.assertEqual(self.discover(rows)['event'],'event-10')

    def test_issue_recurrence_and_classification(self):
        fields=dict(problem='missing-test',context='testing',change='add-regression',destination='test',
                    exception='existing-policy',correct=0,first_pass=0)
        rows=[row(0,**fields),row(1,**fields)]
        case=self.discover(rows,goal='g1')
        self.assertEqual(case['signal'],'repeat')
        api['validate'](case['suggestion'])
        self.assertFalse(any(s in str(case) for s in ('hidden','portal','g1')))
        self.assertEqual(set(case),{'event','role','signal','reason','suggestion'})
        self.assertNotEqual((self.discover([row(1,role='qa',**fields),row(2,**fields)]) or {}).get('signal'),'repeat')
        unsafe=self.discover([row(4,repeat=1,problem='secret-text')])
        self.assertNotIn('secret-text',str(unsafe))
        self.assertIsNone(unsafe['suggestion'])
        self.assertIsNone(self.discover([row(5,redo=1,first_pass=0)])['suggestion'])
        api['validate'](self.discover([row(6,missed=1)])['suggestion'])

    def test_window_and_coverage(self):
        rows=[row(i,tokens=10+i,seconds=0) for i in range(-8,9)]
        for bad in [dict(model='other'),dict(scope='personal'),dict(scope='task'),dict(trigger='goal'),
                    dict(task='other'),dict(role='qa'),dict(recorded='bad')]:
            rows.append(row(1,tokens=900000,**bad))
        rows[9].update(scope='universal',recorded='2026-10-02T02:00:01+02:00')
        result=self.effect(rows[::-1],'event--6',start.isoformat())
        self.assertEqual(result['status'],'comparable')
        self.assertEqual(result['before']['tokens'],dict(n=5,sum=35,mean=7))
        self.assertEqual(result['after']['tokens'],dict(n=5,sum=65,mean=13))
        self.assertEqual(result['before']['seconds'],dict(n=5,sum=0,mean=0))
        self.assertEqual(set(result['after']),{'samples','first_pass','correct','redo','seconds','tokens'})
        rows[9]['tokens']=None
        self.assertEqual(self.effect(rows,'event--6',start.isoformat())['status'],'partial')
        single=self.effect(rows[7:10],'event--1',start.isoformat())
        self.assertEqual(single['status'],'awaiting')
        self.assertEqual(single['after']['tokens'],dict(n=0,sum=None,mean=None))
        self.assertEqual(single['before']['samples'],1)

    def test_invalid_anchor(self):
        for change in (dict(scope='personal'),dict(scope='task'),dict(model='unknown'),dict(model='auto'),
                       dict(task='unknown'),dict(recorded='bad'),dict(id='unknown')):
            bad=self.effect([row(-2,**change),row(1)],'event--2',start.isoformat())
            self.assertEqual(bad['status'],'unavailable')
            self.assertEqual(bad['after']['samples'],0)
        for stamp in ('bad',None,'2026-10-02'):
            self.assertEqual(self.effect([row(-1)],'event--1',stamp)['status'],'unavailable')

    def test_correction_and_revalidation(self):
        rows=[row(1,lesson='x',repeat=1,correct=0,first_pass=0),
              row(2,lesson='x',level='adapted')]
        self.assertEqual(self.discover(rows)['event'],'event-2')
        self.assertIsNone(self.discover(rows,goal='g1'))
        fix=self.discover([row(3,first_pass=0,correct=1,redo=None)])
        self.assertEqual(fix['signal'],'fix')
        self.assertIsNone(fix['suggestion'])
        self.assertIsNone(self.discover([row(4,first_pass=0,correct=None)]))

    def test_exclude_after_four_tasks(self):
        rows=[row(1,missed=1),row(2),row(3),row(4),row(5),row(6,missed=1)]
        self.assertEqual(self.discover(rows,goal='g6')['signal'],'missed')
        rows.pop(2)
        self.assertEqual(self.discover(rows,goal='g6')['signal'],'repeat')

    def test_support_and_aggregate_eligibility(self):
        import sqlite3
        db=sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        module=api['council']
        module.setup(db)
        db.executescript("""
            CREATE TABLE settings(project TEXT,mode TEXT);
            CREATE TABLE pending(project TEXT,key TEXT,event TEXT,data TEXT);
            CREATE TABLE automation(project TEXT,state TEXT);
            CREATE TABLE authority(id INTEGER,project TEXT);
            CREATE TABLE votes(project TEXT,id TEXT,event TEXT);
            CREATE TABLE decisions(id TEXT,at TEXT,state TEXT,evidence TEXT);
            CREATE TABLE proposals(id TEXT,data TEXT);
            INSERT INTO authority VALUES(1,'home');
            INSERT INTO settings VALUES('hidden','private');
        """)
        proposal=dict(role='developer',context='tooling',problem='missing-test',
                      change='automate-check',destination='helper',exception='existing-policy')
        key=api['validate'](proposal)
        db.execute('INSERT INTO proposals VALUES(?,?)',(key,api['encode'](proposal)))
        db.execute('INSERT INTO votes VALUES(?,?,?)',('hidden',key,'event--1'))
        db.execute('INSERT INTO decisions VALUES(?,?,?,?)',(key,start.isoformat(),'published','no-export'))
        rows=[row(i,active_eligible=True) for i in range(-5,6) if i]
        rows[4].update(lesson='sensitive',level='validated')
        rows[5].update(lesson='sensitive',level='applied')
        rows.extend([row(1,tokens=500000,scope='task',active_eligible=True),
                     row(-1,tokens=700000,active_eligible=False,id='pre-consent')])
        module.publish_effects(db,'hidden',False,'private',True,rows)
        d=module.inbox(db)
        self.assertEqual(d['counts'],{'published':1})
        for raw in ('sensitive','hidden','no-export','event--1','portal','pre-consent'):
            self.assertNotIn(raw,str(d))
        effect=d['proposals'][0]['effect']
        self.assertEqual(effect['status'],'comparable')
        self.assertEqual(effect['applications'],1)
        self.assertEqual(effect['after']['correct']['sum'],5)
        self.assertEqual(effect['after']['tokens']['mean'],100)
        self.assertEqual(effect['before']['tokens']['sum'],500)
        db.execute("UPDATE settings SET mode='suggest'")
        self.assertEqual(module.inbox(db)['proposals'][0]['effect']['status'],'unavailable')
        module.withdraw(db,'hidden')
        db.execute("UPDATE settings SET mode='private'")
        module.publish_effects(db,'hidden',False,'private',True,rows)
        self.assertEqual(module.inbox(db)['proposals'][0]['effect']['status'],'unavailable')
        db.execute("INSERT INTO settings VALUES('home','isolated')")
        self.assertEqual(module.inbox(db)['proposals'],[])

    def test_tampered_sibling_fails_before_journal(self):
        import os
        import shutil
        import sys
        import tempfile
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            home=root/'profile'
            home.mkdir()
            for name in ('sage.py','scenarios.json','council.py'):
                shutil.copyfile(Path(api['__file__']).with_name(name),root/name)
            (root/'council.py').write_text("open('side-effect','w').close()",encoding='utf8')
            result=subprocess.run([sys.executable,'-I',root/'sage.py','status'],cwd=root,
                                  env=dict(os.environ,HOME=str(home),USERPROFILE=str(home)),capture_output=True)
            self.assertNotEqual(result.returncode,0)
            self.assertIn(b'Unverified Council helper',result.stderr)
            self.assertFalse((root/'side-effect').exists())
            self.assertFalse((home/'.thoth-sage').exists())

if __name__=='__main__':
    unittest.main()
