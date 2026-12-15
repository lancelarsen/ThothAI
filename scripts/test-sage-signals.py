"""Synthetic comparisons and public vote checks. No live projects or ledger."""
from collections import Counter
import json
from pathlib import Path
import runpy
import unittest

API=runpy.run_path(str(Path(__file__).resolve().parents[1]/'skills/thoth-sage/scripts/sage.py'))
METHOD='l2-invariant-check@1'
TOOL='private-tool@2'


def group(*names,**changes):
    row=dict(scope='project',trigger='task',role='developer',task='private-task',risk='standard',
             model='private-model',instruction_version='rev',release='build',first_pass=0,
             correct=1,redo=1,tokens=100,seconds=20,no_skills=not names,
             skill=[dict(name=s,outcome='unknown',tokens=None) for s in names])
    return [dict(row,**changes) for _ in range(5)]


class Signals(unittest.TestCase):
    def setUp(self):
        self.a=group(TOOL)
        self.b=group(METHOD)
        self.both=group(TOOL,METHOD,first_pass=1,redo=0)
        self.control=self.a+self.b
        self.compare=lambda rows: API['skill_signals']('developer',rows)
        self.votes=API['public_methods']
        self.prompts=API['collective_methods']

    def test_combination_needs_all_controls(self):
        rows=self.control+self.both
        line,=self.compare(rows)
        for text in (METHOD,TOOL,'Association only','5/5/0 vs 0/5/5 vs 0/5/5'):
            self.assertIn(text,line)
        self.assertFalse(self.compare(rows[1:]))
        self.assertFalse(self.compare(rows[:-1]))
        self.assertFalse(self.compare(self.a+self.both))
        self.assertFalse(API['skill_signals']('qa',rows))
        other='private-extra@1'
        triple=group(TOOL,METHOD,other,first_pass=1)
        pair=group(TOOL,METHOD)+group(TOOL,other)
        self.assertFalse(self.compare(pair+triple))
        self.assertEqual(1,len(self.compare(pair+triple+group(METHOD,other))))

    def test_context_isolation(self):
        for key,x in dict(scope='personal',trigger='weekly',role='qa',model='auto',
                          task='other',risk='unknown',instruction_version='rev2',release='build2').items():
            rows=self.control+[dict(r,**{key:x}) for r in self.both]
            self.assertFalse(self.compare(rows),key)
            self.assertFalse(self.votes(rows),key)
        self.assertFalse(self.votes([dict(r,scope='task') for r in self.control+self.both]))
        self.assertFalse(self.votes(group(no_skills=False)+group(METHOD,first_pass=1)))

    def test_quality_and_cost_guards(self):
        for key,x,code in [('correct',0,'50'),('first_pass',None,'51'),('redo',None,'51'),
                           ('tokens',111,'50'),('seconds',23,'50')]:
            rows=self.control+[dict(r,**{key:x}) for r in self.both]
            self.assertFalse(self.compare(rows),key)
            self.assertEqual({code:1},self.votes(rows),key)
        rows=self.control+[dict(r,tokens=110,seconds=None) for r in self.both]
        self.assertIn('Costs incomplete',self.compare(rows)[0])
        self.assertEqual({'52':1},self.votes(rows))
        self.assertEqual({'51':1},self.votes(self.a+group(TOOL,METHOD)))

    def test_only_public_method_ids_cross_projects(self):
        for code,(role,name) in API['_PUBLIC_METHODS'].items():
            rows=group(role=role)+group(name,role=role,first_pass=1)
            self.assertEqual({str(code*10+2):1},self.votes(rows))
        for name in (TOOL,'l2-invariant-check@9','l2-regression-hunter@1'):
            self.assertFalse(self.votes(group()+group(name,first_pass=1)))
        rows=self.a+self.both
        more=[dict(r,task='other') for r in rows]
        self.assertEqual({'52':1},json.loads(json.dumps(self.votes(rows+more))))
        for r in more[5:]:
            r['correct']=0
        self.assertEqual({'50':1},self.votes(rows+more))

    def test_review_requires_consensus(self):
        total=Counter()
        merge=API['merge_public_methods']
        for data in (None,[52],{'52':3},{'52':True},{'50':1,'52':1},{'private':1}):
            merge(total,data)
        self.assertFalse(total)
        for _ in range(3):
            self.assertFalse(self.prompts(total))
            merge(total,self.votes(self.a+self.both))
        line,=self.prompts(total)
        self.assertIn('Review '+METHOD,line)
        self.assertIn('3 of 3 projects',line)
        self.assertNotIn('private',line)
        for data in ({'50':1},{'51':3},{'51':False}):
            self.assertFalse(self.prompts({**total,**data}))


if __name__=='__main__':
    unittest.main()
