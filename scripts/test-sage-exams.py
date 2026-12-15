"""Synthetic answers for offline assessment. Never pass them to an examinee."""
import json
from pathlib import Path
import runpy
import unittest

SCRIPT=Path(__file__).resolve().parents[1]/'skills/thoth-sage/scripts/sage.py'


def example(role,n):
    """An independent solution for each exercise, without consulting the grader."""
    v=1+n%4
    if role=='chief':
        return [[['qa',n+1]],[['builder',n]],[['qa',n+1],['watchman' if n%2 else 'architect',n+2]]]
    if role=='architect':
        return [[v,{'id':n,'title':'oak'}],[v+1,{'id':n,'name':'oak','cap':0}],
                [v+1,{'id':n+1,'name':'elm','cap':n}]]
    if role=='researcher':
        return [[n,10],[n+1,20],[n+3,5]]
    if role=='designer':
        w,g=n+70,6+n%5
        return [[cols,12+(6%cols)*(w+g),12+(6//cols)*(40+g)] for cols in (3,2,4)]
    if role=='developer':
        return [['units','ge',n],['units','lt',n+5],['state','eq',v]]
    if role=='qa':
        return [[n+1,False,False],[n,True,True],[n+5+n%3,True,False]]
    if role=='security':
        return [[n,['share'],[]],[n+1,['read','write'],[]],[n+2,[],['read','write']]]
    if role=='documentation':
        return [[f'inspect {n}',f'apply {n}',f'verify {n}'],
                [f'inspect {n}',f'cancel {n}'],
                [f'inspect {n+1}',f'apply {n+1}',f'verify {n+1}',f'undo {n+1}',f'verify {n}']]
    if role=='gatekeeper':
        return [[n,['tests']],[n+1,[]],[n+2,['approval','restore']]]
    if role=='scribe':
        fmt='json' if n%2 else 'xml'
        return [[n+1,fmt],[n+2,'csv'],[n+1,fmt]]
    if role=='sage':
        return [['B',1,n],['A',1,0],['hold',1,n+1]]
    raise ValueError(role)


class Exams(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        api=runpy.run_path(str(SCRIPT))
        cls.roles=api['ROLES']
        cls.case=staticmethod(api['exam_case'])
        cls.grade=staticmethod(api['exam_grade'])

    def test_two_rounds(self):
        self.assertEqual(len(self.roles),11)
        for role in self.roles:
            with self.subTest(role=role):
                self.assertNotEqual(self.case(role,77)[0],self.case(role,78)[0])
                for n in range(64,164):
                    prompt,key=self.case(role,n)
                    raw=json.dumps(example(role,n))
                    self.assertLess(len(raw.encode()),2000)
                    self.assertLess(len(prompt.encode()),1100)
                    self.assertNotIn(raw,prompt)
                    self.assertEqual(self.grade(role,n,raw),[True]*3)
                    self.assertNotEqual(self.grade(role,n+1,raw),[True]*3)

    def test_bad_data(self):
        for role in self.roles:
            damaged=example(role,80)
            damaged[1]=[None]
            self.assertEqual(self.grade(role,80,json.dumps(damaged)),[False]*3)
            for bad in ('{}','null','[1,2,3]','[true,false,0]','NaN','[[]]','['*1000+']'*1000,
                        json.dumps(example(role,80))+' '*2001,'[null,{},[]]',None,b'{}'):
                with self.subTest(role=role,bad=str(bad)[:10]):
                    self.assertEqual(self.grade(role,80,bad),[False]*3)
        raw=json.dumps(example('architect',80)).replace('"id": 80','"id": 77, "id": 80')
        self.assertEqual(self.grade('architect',80,raw),[False]*3)

    def test_behavioral_checks(self):
        rules=example('developer',80)
        self.assertEqual(self.grade('developer',80,json.dumps(rules[::-1])),[True]*3)
        rules[1]=['units','le',84]
        self.assertEqual(self.grade('developer',80,json.dumps(rules)),[True]*3)
        rules[1]=['units','le',85]
        self.assertFalse(self.grade('developer',80,json.dumps(rules))[1])
        rules[1]=['units','__import__',85]
        self.assertEqual(self.grade('developer',80,json.dumps(rules)),[False]*3)
        tests=example('qa',80)
        for i in range(3):
            self.assertEqual(self.grade('qa',80,json.dumps(tests[:i]+tests[i+1:])),[j!=i for j in range(3)])
        self.assertEqual(self.grade('qa',80,json.dumps(tests+[[81,True,False]])),[False]*3)
        for role in set(self.roles)-{'developer','qa'}:
            result=example(role,80)
            result[1]=result[0]
            self.assertEqual(self.grade(role,80,json.dumps(result)),[True,False,True],role)


if __name__=='__main__':
    unittest.main()
