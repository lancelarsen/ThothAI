"""Local review cases and bounded, permission-checked contributions for the Sage CLI."""
import collections
import datetime
import json
import re


def council_discover(rows,goal=None,excluded=()):
    """Return one private review lead. Break equal priority by journal order."""
    local=[r for r in rows if r.get('scope') in ('project','universal') and r.get('role') in ROLES
           and isinstance(r.get('id'),str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',r['id'])]
    states=lessons(local)
    seen=set(excluded)
    closed={r['goal'] for r in local if r['id'] in seen and r.get('goal')}
    reasons={'repeat':'Review a recurring setback before proposing a change.',
             'rework':'Check which step required rework and whether it could have been caught sooner.',
             'missed':'Check the missed learning opportunity against current guidance.',
             'fix':'Check whether the reported fix also holds in a different case.'}
    recent=collections.defaultdict(lambda:collections.deque(maxlen=4))
    best=None
    rank=0
    for r in local:
        role,lesson=r['role'],r.get('lesson')
        if lesson and states.get((role,lesson),{}).get('stage') in ('under-review','retired'):
            continue
        trigger=r.get('trigger')
        if r.get('scope')=='universal' and r.get('level') in ('validated','adapted'):
            continue
        if trigger not in ('task','repeat','failure','correction','approval','regression','goal'):
            continue
        flags=set(signals(r))
        if lesson and flags & {'repeat','failure','missed','correction'}:
            continue
        issue=weakness(r)
        repeated='repeat' in flags
        if trigger=='task' and (r.get('task') or 'unknown').lower()!='unknown':
            history=recent[role,r['task']]
            problem=issue if setback(r) and issue in FIELDS['problem'] else None
            repeated=repeated or (problem is not None and problem in history)
            history.append(problem)
        if r['id'] in seen or r.get('goal') in closed or (goal is not None and r.get('goal')!=goal):
            continue
        if repeated:
            score,signal=4,'repeat'
        elif r.get('redo'):
            score,signal=3,'rework'
        elif 'missed' in flags:
            score,signal=2,'missed'
        elif r.get('correct')==1 and (r.get('resolves') or r.get('first_pass')==0
                                    or (lesson and r.get('level') in ('validated','adapted'))):
            score,signal=1,'fix'
        else:
            continue
        if score<rank:
            continue
        item={k:r.get(k) for k in FIELDS}
        if not all(item[k] in choices for k,choices in FIELDS.items()):
            item=None
            if issue=='missed-recall' and not any(r.get(k) for k in FIELDS if k!='role'):
                item=dict(role=role,context='memory',problem=issue,change='check-source',
                          destination='workflow',exception='existing-policy')
        best=dict(event=r['id'],role=role,signal=signal,reason=reasons[signal],suggestion=item)
        rank=score
    return best


def council_effect(rows,anchor_id,published_at):
    """Observe matched tasks on either side of publication. No causal inference."""
    def stamp(value):
        try:
            time=datetime.datetime.fromisoformat(value)
            return time if time.tzinfo else None
        except (TypeError,ValueError):
            return None

    keys=('first_pass','correct','redo','seconds','tokens')
    def metrics(group):
        data=summarize([dict(r,level=None) for r in group])
        return {k:data[k] for k in ('samples',*keys)}

    eligible=[r for r in rows if r.get('scope') in ('project','universal') and r.get('role') in ROLES]
    anchor=next((r for r in eligible if r.get('id')==anchor_id),None)
    fields=('role','task','model')
    boundary=stamp(published_at)
    at=stamp(anchor.get('recorded')) if anchor else None
    if not at or not boundary or at>=boundary or any(
            (anchor.get(k) or 'unknown').lower() in ('unknown','auto','default') for k in fields):
        return dict(status='unavailable',before=metrics([]),after=metrics([]))

    before,after=[],[]
    for r in eligible:
        if r.get('trigger')!='task' or any(r.get(k)!=anchor[k] for k in fields):
            continue
        when=stamp(r.get('recorded'))
        if when and when!=boundary:
            (before if when<boundary else after).append((when,r))
    before.sort(key=lambda pair:pair[0])
    after.sort(key=lambda pair:pair[0])
    a=metrics([r for _,r in before[-5:]])
    b=metrics([r for _,r in after[:5]])
    if min(a['samples'],b['samples'])<5:
        status='awaiting'
    elif any(x[k]['n']<5 for x in (a,b) for k in keys):
        status='partial'
    else:
        status='comparable'
    uses=[r for _,r in after[:5] if anchor.get('lesson') and r.get('lesson')==anchor['lesson']
          and r.get('level') in ('applied','adapted','validated') and r.get('evidence')]
    # This is evidence of briefing and an independent outcome review, not causation.
    reviewed=sum(1 for r in uses if r.get('used_prior') and r.get('correct')==1
                 and r.get('verification') in ('test','source','visual','review','receipt')
                 and r.get('independent')==1 and r.get('reviewer') in ROLES and r['reviewer']!=r['role']
                 and r.get('review_ref') and r['review_ref']!=r['evidence'] and peer_pass(r))
    return dict(status=status,before=a,after=b,applications=len(uses),reviewedUses=reviewed)



def setup(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS council_cases(
        project TEXT, event TEXT, lead TEXT, outcome TEXT, PRIMARY KEY(project,event));
    CREATE TABLE IF NOT EXISTS council_matches(
        project TEXT,event TEXT,test TEXT,control TEXT,PRIMARY KEY(project,event));
    CREATE TABLE IF NOT EXISTS council_previews(
        project TEXT, event TEXT, key TEXT, PRIMARY KEY(project,event,key));
    CREATE TABLE IF NOT EXISTS council_boundaries(project TEXT PRIMARY KEY, since TEXT);
    CREATE TABLE IF NOT EXISTS council_effects(
        project TEXT, key TEXT, data TEXT, PRIMARY KEY(project,key));
    """)


def receiving(db):
    return bool(db.execute("""SELECT 1 FROM authority a
        LEFT JOIN settings s ON s.project=a.project LEFT JOIN automation x ON x.project=a.project
        WHERE COALESCE(s.mode,'suggest')!='isolated' AND COALESCE(x.state,'on')='on'""").fetchone())


def withdraw(db,project):
    # Changing permissions never turns an earlier suggestion into a Private grant.
    for table in ('pending','council_previews','council_effects','council_matches'):
        db.execute('DELETE FROM '+table+' WHERE project=?',(project,))
    db.execute('INSERT OR REPLACE INTO council_boundaries VALUES(?,?)',(project,now()))
    db.execute("""UPDATE council_cases SET outcome=json_set(COALESCE(outcome,'{}'),'$.state','withdrawn') WHERE project=? AND
                  (outcome IS NULL OR json_extract(outcome,'$.state') NOT IN ('submitted','dismissed'))""",
               (project,))


def preview(db,project,event,key):
    db.execute('INSERT OR IGNORE INTO council_previews VALUES(?,?,?)',(project,event,key))


def eligible(entry,states):
    if not (entry and entry.get('role') in ROLES and entry.get('scope')=='universal'
            and entry.get('level') in ('validated','adapted') and entry.get('lesson')
            and entry.get('correct')==1 and not set(signals(entry)) & {'repeat','failure','missed','correction'}):
        return False
    state=states.get((entry['role'],entry['lesson']),{})
    return state.get('stage') not in ('under-review','retired')


def retry(db,project,mode,rows):
    if mode!='private' or not receiving(db):
        return 0
    waiting=db.execute('SELECT key,event,data FROM pending WHERE project=?',(project,)).fetchall()
    if not waiting:
        return 0
    count=0
    states=lessons(rows)
    by_id={r['id']:r for r in rows}
    for key,event,raw in waiting:
        entry=by_id.get(event)
        item=json.loads(raw)
        if db.execute('SELECT 1 FROM council_cases WHERE project=? AND '+
                      "json_extract(outcome,'$.validation')=? AND json_extract(outcome,'$.state') IN ('dismissed','withdrawn')",
                      (project,event)).fetchone():
            db.execute('DELETE FROM pending WHERE project=? AND key=?',(project,key))
            continue
        # Only an unchanged automatic validation recorded under Private may be retried.
        if not (eligible(entry,states) and entry.get('active_eligible') is True
                and item=={k:entry.get(k) for k in FIELDS} and validate(item)==key):
            db.execute('DELETE FROM pending WHERE project=? AND key=?',(project,key))
            continue
        submit(db,project,event,item)
        count+=1
    return count


def candidate_rows(db,project,rows):
    cut=db.execute('SELECT since FROM council_boundaries WHERE project=?',(project,)).fetchone()
    return [r for r in rows if r.get('scope') in ('project','universal')
            and (not cut or r['recorded']>cut[0])]


def discover(db,project,mode,rows,goal=None,automatic=False):
    if mode=='isolated':
        return None
    existing=db.execute('SELECT event,outcome FROM council_cases WHERE project=?',(project,)).fetchall()
    if not goal and automatic and any(not state for _,state in existing):
        if any(case.get('next') for case in candidates(db,project,rows)):
            return None
    local=candidate_rows(db,project,rows)
    if goal is None:
        closed={r.get('goal') for r in local if r.get('trigger')=='goal'}
        local=[r for r in local if not r.get('goal') or r['goal'] in closed]
    lead=council_discover(local,goal,{key for key,_ in existing})
    if lead:
        db.execute('INSERT INTO council_cases VALUES(?,?,?,NULL)',(project,lead['event'],encode(lead)))
    return lead


def proof(row):
    return (row.get('scope') in ('project','universal') and row.get('trigger')=='task'
            and row.get('correct')==1 and row.get('first_pass')==1
            and row.get('verification') in ('test','source','visual','review','receipt')
            and bool(row.get('evidence')) and row.get('review_result')!='fail' and not setback(row))


def trial(project,anchor):
    return anchor.get('lesson') or 'trial-'+digest([project,anchor['id']])[:16]


def evidence(project,anchor,later,states,target=None,control=None,matched=None):
    """Check later clean results, newest first. A legacy control can precede its test."""
    name=trial(project,anchor)
    def stage(lesson):
        return states.get((anchor['role'],lesson),{}).get('stage')
    stale=('retired','under-review')
    if stage(name) in stale or not anchor.get('evidence') or (anchor.get('task') or 'unknown').lower()=='unknown':
        return None
    tests,controls=[],[]
    disputed=False
    for r in later:
        lesson=r.get('lesson')
        if (r['role']!=anchor['role'] or not proof(r) or r['evidence']==anchor['evidence']
                or (r.get('task') or 'unknown').lower()=='unknown'):
            continue
        # A generated handle belongs to its case, even on an otherwise valid control.
        if lesson and lesson!=name and re.fullmatch('trial-[a-f0-9]{16}',lesson):
            continue
        if r['task']!=anchor['task']:
            if (control is None or r['id']==control) and stage(lesson) not in stale:
                controls.append(r)
        elif (lesson and r.get('level') in ('validated','adapted') and
              (not anchor.get('lesson') or lesson==name) and (target is None or r['id']==target)):
            if stage(lesson) in ('validated','established'):
                tests.append(r)
            elif stage(lesson) in stale:
                disputed=True
    if target is None:
        # A known case handle outranks a generic validation in the same category.
        # Keep a saved legacy lesson bound even when unrelated work is newer.
        preferred=name if any(t['lesson']==name for t in tests) else matched
        if preferred:
            if stage(preferred) in stale:
                return None
            tests=[t for t in tests if t['lesson']==preferred]
        elif len({t['lesson'] for t in tests})>1:
            # A legacy case can lack both an original lesson and a saved match.
            # Do not guess which of several different corrections it represents.
            return None,None
    for test in tests:
        for other in controls:
            if other.get('lesson')!=test['lesson'] and other['evidence']!=test['evidence']:
                return test,other
    if tests:
        return tests[0],None
    return None if disputed else (None,None)


def candidates(db,project,rows,details=False,owner=None):
    states=lessons(rows)
    index={r['id']:r for r in rows}
    current=candidate_rows(db,project,rows)
    position={r['id']:i for i,r in enumerate(current)}
    recent=collections.defaultdict(lambda:collections.deque(maxlen=20))
    for r in current:
        if (owner is None or r['role']==owner) and proof(r):
            recent[r['role']].appendleft(r)
    result=[]
    saved={k:(t,c) for k,t,c in db.execute('SELECT event,test,control FROM council_matches WHERE project=?',(project,))}
    for event,raw,outcome in db.execute('SELECT event,lead,outcome FROM council_cases WHERE project=? ORDER BY rowid DESC',(project,)):
        lead=json.loads(raw)
        if owner is not None and (outcome or lead['role']!=owner):
            continue
        anchor=index.get(event)
        info=json.loads(outcome) if outcome else {}
        state=info.get('state','needs-validation')
        if not anchor or (anchor.get('lesson') and states.get((anchor['role'],anchor['lesson']),{}).get('stage') in ('retired','under-review')):
            state='withdrawn'
        elif not outcome:
            pair=None
            if event in position and anchor['role']==lead['role']:
                # Keep a previously matched case visible as the 20-result window moves.
                # Recheck eligibility every time, including withdrawal and retirement.
                pinned=saved.get(event,())
                ids=[*pinned,*(r['id'] for r in recent[anchor['role']])]
                later=(index[k] for k in dict.fromkeys(ids) if position.get(k,-1)>position[event])
                linked=index[pinned[0]].get('lesson') if pinned and pinned[0] in position else None
                pair=evidence(project,anchor,later,states,matched=linked)
            if pair is None:
                state='withdrawn'
            else:
                test,control=pair
                info.update(lesson=test['lesson'] if test else trial(project,anchor),
                            next='classify' if control else 'control' if test else 'test')
                if test:
                    info['test']=test['id']
                if control:
                    info['control']=control['id']
                    state='needs-classification'
        elif state not in ('withdrawn','dismissed') and info.get('key'):
            if db.execute('SELECT 1 FROM votes WHERE project=? AND id=?',(project,info['key'])).fetchone():
                state='submitted'
            elif not eligible(index.get(info['validation']),states):
                state='withdrawn'
        if details:
            result.append(dict(lead,**{**info,'state':state}))
        else:
            result.append(dict(role=TITLES[lead['role']],signal=lead['signal'],state=state,
                               **({'next':info['next']} if 'next' in info else {})))
    return result


def active_case(db,project,mode,role):
    return mode!='isolated' and db.execute("""SELECT 1 FROM council_cases c
        LEFT JOIN automation a ON a.project=c.project
        WHERE c.project=? AND c.outcome IS NULL AND json_extract(c.lead,'$.role')=?
        AND COALESCE(a.state,'on')='on' LIMIT 1""",(project,role)).fetchone()


def follow_up(db,project,mode,rows,role,task):
    if not active_case(db,project,mode,role) or (task or 'unknown').lower()=='unknown':
        return None
    tasks={r['id']:r.get('task') for r in rows}
    cases=candidates(db,project,rows,True,role)
    for step in ('test','control'):
        for case in cases:
            if case.get('next')==step and (tasks[case['event']]==task)==(step=='test'):
                return dict(event=case['event'],step=step,lesson=case['lesson'],signal=case['signal'])
    return None


def progress(db,project,mode,rows,entry):
    if not rows or rows[-1]['id']!=entry['id'] or not proof(entry) or not active_case(db,project,mode,entry['role']):
        return None
    role=entry['role']
    before={c['event']:c.get('next') for c in candidates(db,project,rows[:-1],True,role)}
    advance=None
    for case in candidates(db,project,rows,True,role):
        if case.get('test') and entry['id'] in (case['test'],case.get('control')):
            db.execute('INSERT OR REPLACE INTO council_matches VALUES(?,?,?,?)',
                       (project,case['event'],case['test'],case.get('control')))
        step=case.get('next')
        prior=before.get(case['event'])
        if ((prior,step) in (('test','control'),('test','classify'),('control','classify'))
                and entry['id'] in (case.get('test'),case.get('control'))):
            if advance is None:
                advance=dict(event=case['event'],step=step)
    return advance


def parser(sub):
    tool=sub.add_parser('council',allow_abbrev=False,help='Inspect and validate local learning cases')
    commands=tool.add_subparsers(dest='operation',required=True)
    commands.add_parser('list')
    commands.add_parser('discover')
    commands.add_parser('dismiss').add_argument('--event',required=True,type=bounded)
    promote=commands.add_parser('validate',allow_abbrev=False)
    for field in ('event','test','control'):
        promote.add_argument('--'+field,required=True,type=bounded)
    for field,options in FIELDS.items():
        if field!='role':
            promote.add_argument('--'+field,required=True,choices=options)
    promote.add_argument('--confirm',help='Exact preview of the evidence pair and proposed classification')


def action(db,project,mode,args):
    check(mode!='isolated','Isolated project')
    rows=observations(db,project)
    if args.operation=='list':
        return dict(cases=candidates(db,project,rows,True),effects=local_effects(db,project,rows))
    if args.operation=='discover':
        return dict(candidate=discover(db,project,mode,rows))
    saved=db.execute('SELECT lead,outcome FROM council_cases WHERE project=? AND event=?',(project,args.event)).fetchone()
    check(saved,'Unknown local case')
    prev=json.loads(saved[1]) if saved[1] else {}
    if args.operation=='dismiss':
        check(not prev or (prev.get('key') and not db.execute(
              'SELECT 1 FROM votes WHERE project=? AND id=?',(project,prev['key'])).fetchone()),'Case already closed')
        if prev:
            db.execute('DELETE FROM pending WHERE project=? AND event=?',(project,prev['validation']))
            db.execute('DELETE FROM council_previews WHERE project=? AND event=?',(project,prev['validation']))
        db.execute('UPDATE council_cases SET outcome=? WHERE project=? AND event=?',
                   (encode(dict(prev,state='dismissed')),project,args.event))
        return {'dismissed':args.event}
    check(not prev,'Case already closed')
    current=candidate_rows(db,project,rows)
    anchor=next((r for r in current if r['id']==args.event),None)
    check(anchor,'Case is no longer available')
    states=lessons(rows)
    later=(r for r in reversed(current[current.index(anchor)+1:]) if r['id'] in (args.test,args.control))
    pair=evidence(project,anchor,later,states,args.test,args.control)
    check(pair and all(pair),'Need a later verified correction and a distinct passing control')
    test,control=pair
    item=dict(role=anchor['role'],**{k:getattr(args,k) for k in FIELDS if k!='role'})
    key=validate(item)
    token=digest([project,mode,anchor,test,control,item])
    if not args.confirm:
        return dict(candidate=item,confirmation=token,mode=mode,test=test['id'],control=control['id'])
    check(args.confirm==token,'Changed validation preview')
    validation='council-'+token
    entry=dict(item,id=validation,scope='universal',trigger='approval',model=test['model'],task=test['task'],
               level=test['level'],lesson=test['lesson'],correct=1,evidence=test['evidence'],
               active_eligible=mode=='private',origin=anchor['id'],control=control['id'],test=test['id'])
    db.execute('INSERT INTO events VALUES(?,?,?,?)',(project,validation,now(),encode(entry)))
    result=route(db,project,mode,entry)
    state={'pending':'awaiting-approval','already-submitted':'submitted'}.get(result['state'],result['state'])
    details=dict(state=state,validation=validation,key=key,test=args.test,control=args.control)
    db.execute('UPDATE council_cases SET outcome=? WHERE project=? AND event=?',(encode(details),project,args.event))
    return dict(details,routing=result)


def local_effects(db,project,rows):
    # The comparison is computed at its source. Main never reads another project's events.
    results={}
    for key,event,at in db.execute("""SELECT v.id,v.event,d.at FROM votes v
            JOIN decisions d ON v.id=d.id AND d.state='published' WHERE v.project=?""",(project,)):
        validation=next((r for r in rows if r['id']==event),None)
        if not validation:
            continue
        sample=council_effect(rows,event,at)
        if sample['status']!='unavailable':
            results[key]=sample
    return results


def publish_effects(db,project,main,mode,enabled,rows):
    db.execute('DELETE FROM council_effects WHERE project=?',(project,))
    if not enabled or mode=='isolated' or (not main and mode!='private') or not receiving(db):
        return
    eligible=[r for r in candidate_rows(db,project,rows) if main or r.get('active_eligible') is True]
    for key,effect in local_effects(db,project,eligible).items():
        db.execute('INSERT INTO council_effects VALUES(?,?,?)',(project,key,encode(effect)))


def combined(effects):
    # Never pool a before-only project with an after-only one.
    ready=[e for e in effects if e['status'] in ('comparable','partial')]
    if not ready:
        return {'status':'awaiting' if effects else 'unavailable'}
    result=dict(status='comparable',projects=len(ready),applications=sum(e.get('applications',0) for e in ready))
    if all('reviewedUses' in e for e in ready):
        result['reviewedUses']=sum(e['reviewedUses'] for e in ready)
    for side in ('before','after'):
        groups=[e[side] for e in ready]
        values={'samples':sum(g['samples'] for g in groups)}
        for key in ('first_pass','correct','redo','seconds','tokens'):
            n=sum(g[key]['n'] for g in groups)
            total=sum(g[key]['sum'] or 0 for g in groups)
            if n<values['samples']:
                result['status']='partial'
            values[key]=dict(n=n,sum=total if n else None,mean=round(total/n,3) if n else None)
        result[side]=values
    return result


def inbox(db):
    data=dict(enabled=receiving(db),main=True,proposals=[],counts=collections.Counter())
    if not data['enabled']:
        return data
    effects=collections.defaultdict(list)
    for key,raw in db.execute("""SELECT c.key,c.data FROM council_effects c JOIN authority a ON a.id=1
            LEFT JOIN settings s ON s.project=c.project LEFT JOIN automation x ON x.project=c.project
            WHERE COALESCE(x.state,'on')='on' AND COALESCE(s.mode,'suggest')!='isolated'
            AND (c.project=a.project OR s.mode='private')"""):
        effects[key].append(json.loads(raw))
    for key,raw,count in db.execute("""SELECT p.id,p.data,count(v.project) FROM proposals p
           LEFT JOIN votes v ON v.id=p.id GROUP BY p.id ORDER BY count(v.project) DESC,p.rowid"""):
        item=json.loads(raw)
        check(validate(item)==key,'Corrupt proposal')
        history=[dict(at=at[:10],state=state) for at,state in db.execute(
            'SELECT at,state FROM decisions WHERE id=? ORDER BY rowid',(key,))]
        state=history[-1]['state'] if history else 'inbox'
        data['counts'][state]+=1
        labels={k:v.replace('-',' ').capitalize() for k,v in item.items()}
        labels['role']=TITLES[item['role']]
        data['proposals'].append(dict(labels,id=key,projects=count,state=state,history=history,
                                      effect=combined(effects[key]) if state in ('published','superseded') else None))
    data['proposals'].sort(key=lambda p:p['state'] in ('superseded','rejected'))
    return data


def local_panel(db,project,mode,rows):
    return dict(main=False,enabled=mode!='isolated',
                cases=candidates(db,project,rows) if mode!='isolated' else [])
