"""End-to-end isolated Sage CLI checks. No user journal or model access."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT=Path(__file__).resolve().parents[1]/'skills/thoth-sage/scripts/sage.py'
PROPOSAL='--event a --context maps --problem inconsistent-design --change reuse-reference --destination charter --exception accessibility'


class Sage(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        for name in ['main','game','other','home']:
            (self.root/name).mkdir()
        self.env=dict(os.environ,HOME=str(self.root/'home'),USERPROFILE=str(self.root/'home'))
        self.record='record --role designer --model model-a --task map --evidence private-project --lesson private-key --correct 1'

    def call(self,command,project='game',ok=True,data=None):
        result=subprocess.run([sys.executable,'-I',SCRIPT,*command.split()],cwd=self.root/project,env=self.env,
                              capture_output=True,text=True,input=json.dumps(data) if data else None,timeout=20)
        self.assertEqual(result.returncode,0 if ok else 1,result.stderr)
        if ok:
            return json.loads(result.stdout)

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
        for project in ['game','other']:
            self.call(self.record+' --id a --scope universal --level validated',project)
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
        self.assertNotIn('private',json.dumps(reviews))
        command='decide '+key+' '
        self.call(command+'published --evidence unverified','main',False)
        for state in ['review','experiment','accepted','published','superseded']:
            arg=command+state+' --evidence fixture'
            if state=='accepted':
                self.call(arg,'main',False)
            self.call(arg+' --qa test-run --chief signed-review','main')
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


if __name__=='__main__':
    unittest.main()
