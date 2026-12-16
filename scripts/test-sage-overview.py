"""Independent comparison checks. Static task fixtures only, no journal access."""
import json
from pathlib import Path
import runpy
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / 'skills/thoth-sage/scripts/sage.py'
DELEGATION = runpy.run_path(str(SCRIPT))['delegation']


def tasks(bits, **changes):
    base = dict(role='qa', task='testing', risk='standard', model='private-model',
                release='private-release', instruction_version='private-guide',
                evidence='private-receipt', scope='project', trigger='task', correct=1)
    return [dict(base, first_pass=int(bit), **changes) for bit in bits]


class Overview(unittest.TestCase):
    def compare(self, rows, better=0, worse=0, same=0):
        report = DELEGATION.comparison(rows)
        self.assertEqual((report['better'], report['worse'], report['same']), (better, worse, same))
        self.assertNotIn('private-', json.dumps(report))
        self.assertFalse({'model','evidence','release','instruction_version'} & report.keys())
        if not (better or worse or same):
            self.assertIsNone(report.get('example'))
        return report

    def test_latest_two_windows_only(self):
        # The older perfect window would reverse the finding if reused.
        report = self.compare(tasks('11111' '00010' '11011'), better=1)
        self.assertEqual(report['example'], dict(role='qa', task='testing', before=1, after=4, changed=False))
        self.assertEqual(report['excluded'], 0)

    def test_decline_and_mixed_directions(self):
        decline = tasks('11110' '10000')
        report = self.compare(decline, worse=1)
        self.assertEqual((report['example']['before'], report['example']['after']), (4, 1))
        improve = tasks('00000' '11111', role='developer')
        stable = tasks('11000' '00101', risk='high')
        self.compare([row for triplet in zip(decline, improve, stable) for row in triplet],
                     better=1, worse=1, same=1)

    def test_no_overlap_or_backfilling(self):
        self.compare(tasks('000011111'))
        for i in (-10, -6, -5, -1):
            with self.subTest(index=i):
                rows = tasks('000000' '11111')
                rows[i]['first_pass'] = None
                self.assertGreater(self.compare(rows)['excluded'], 0)
        rows = tasks('000000' '11111')
        del rows[-1]['first_pass']
        self.compare(rows)

    def test_incompatible_groups(self):
        for key, value in [('role','developer'), ('risk','high'), ('task','migration'), ('model','other')]:
            with self.subTest(field=key):
                self.compare(tasks('00000') + tasks('11111', **{key:value}))
        for model in ('unknown','Unknown',None):
            with self.subTest(model=model):
                self.assertEqual(self.compare(tasks('0000011111', model=model))['modelSamples'], 0)

    def test_scope_and_sample_count(self):
        rows = tasks('0000011111')
        for scope in ('personal','task'):
            with self.subTest(scope=scope):
                hidden = tasks('1111100000', scope=scope)
                self.assertEqual(self.compare(hidden)['modelSamples'], 0)
                report = self.compare(rows + hidden, better=1)
                self.assertEqual(report['modelSamples'], 10)

    def test_context_changes_flagged(self):
        for field in ('release','instruction_version'):
            with self.subTest(field=field):
                rows = tasks('01010') + tasks('11101', **{field:'private-revision'})
                self.assertIs(self.compare(rows, better=1)['example']['changed'], True)


class Decisions(unittest.TestCase):
    def decide(self, total=4, first=3, checked=3, final=4, correct=4, exempt=0,
               main=False, delegation=None, **changes):
        role = dict(key='developer', tasks=total, first=first, firstChecked=checked,
                    checked=final, correct=correct, coverage=dict(exempt=exempt, model=total))
        data = dict(roles=[role], delegation=delegation, **changes)
        ui = dict(main=main, count=total, known=checked, missing=total-checked-exempt,
                  won=first, total=role.get, cover=role['coverage'].get)
        return DELEGATION.priority(data, ui)

    def test_empty_work_and_open_assignment(self):
        for main, opened, title in [(True, {}, 'No project results'), (False, {}, 'Start'),
                                    (False, {'developer':1}, 'Finish')]:
            decision = self.decide(0,0,0,0,0,main=main,opened=opened)
            self.assertIn(title,decision[0])
            self.assertIsNone(decision[-1])

    def test_missing_and_unresolved_records(self):
        for fields, text, target in [
            (dict(correct=3, delegation=dict(missed=2)), 'Inspect Builder', 'Performance'),
            (dict(delegation=dict(missed=2)), 'missed assignments', 'Specialists'),
            (dict(delegation=dict(reviewsDue=2,reviewed=1)), 'independent reviews', 'Specialists'),
            (dict(delegation=dict(handoffs=2,visible=1)), 'handoffs', 'Specialists'),
            (dict(comparison=dict(worse=1)), 'drop', 'Performance'),
            (dict(), 'reporting with Builder', 'Performance'),
            (dict(exempt=1,final=3,correct=3), 'final outcomes', 'Performance'),
            (dict(checked=4), 'Builder first attempts', 'Quality'),
            (dict(checked=4,main=True), 'Builder first attempts', 'Performance'),
            (dict(exempt=1,caseCount=1), 'lesson', 'Library')]:
            with self.subTest(fields=fields):
                title, _, dest = self.decide(**fields)
                self.assertIn(text,title)
                self.assertEqual(dest,target)

    def test_pooled_weeks_and_coverage(self):
        days = {'2026-10-01':[100,100,99], '2026-10-02':[10,8,4],
                '2026-10-08':[1,1,0], '2026-10-09':[2,2,2], '2026-10-15':[3,3,2]}
        data = dict(portfolio=True, days=days, day='2026-10-15')
        ui = dict(e=str,fmt=str,line=lambda label,text:text)
        self.assertEqual(DELEGATION.weekly_results(days,data['day']),[(11,9,4),(5,5,4)])
        title, caveat, proof = DELEGATION.progress(data,ui)
        self.assertIn('44% to 80%',title)
        self.assertIn('Pooled',caveat)
        self.assertIn('4 / 5',proof)
        for n,observed in [(5,4),(7,5)]:
            days['2026-10-15']=[n-2,observed-2,2]
            self.assertIn('No weekly comparison',DELEGATION.progress(data,ui)[0])

    def test_recovery_counts_and_causes(self):
        data = dict(recovered=1,activity=[dict(first_pass=0,causes=['design','private-value']),
                                       dict(first_pass=0),dict(first_pass=1,causes=['defect'])])
        ui = dict(known=3,won=1,line=lambda k,v:v,section=lambda k,v,i:v)
        proof = DELEGATION.revisions(data,ui)
        self.assertIn('1 of 2',proof)
        self.assertIn('Design 1',proof)
        self.assertNotIn('private-value',proof)
        self.assertNotIn('Defect',proof)
        self.assertEqual(DELEGATION.recovery({},ui),'')
        self.assertEqual(DELEGATION.recovery(data,dict(known=3,won=3)),'')


if __name__ == '__main__':
    unittest.main()
