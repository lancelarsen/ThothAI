"""Local routing evidence, Vizier feedback and consent-scoped numeric rollups.

Loaded by the hash-pinned Sage entrypoint. A dispatch reference is a report by
the caller. This helper neither launches agents nor reads message history.
"""
import argparse
import collections
import datetime
import json
from pathlib import Path


WORK = {
    'build': ('developer', 'qa'), 'ui': ('designer', 'developer', 'qa'),
    'design': ('designer',), 'test': ('qa',), 'review': ('qa',),
    'security': ('security',), 'release': ('gatekeeper',),
    'docs': ('documentation',), 'research': ('researcher',),
    'architecture': ('architect',), 'memory': ('scribe',), 'learning': ('sage',)
}
CATEGORIES = dict(implementation='build', development='build', coding='build', fix='build',
                  feature='build', migration='build', testing='test', verification='test',
                  deployment='release', documentation='docs', discovery='research')
REASONS = ('unavailable','policy','user')
ASSIGNMENT = ('delegate','local_pass','handoff')
COUNTS = ('expected','covered','missed','blocked','delegated','local','unknown')


def options(brief, checkpoint):
    brief.add_argument('--work', help='Comma-separated scope: '+','.join(WORK))
    brief.add_argument('--cross-project', action='store_true')
    delivery = checkpoint.add_mutually_exclusive_group()
    delivery.add_argument('--delegate', default=argparse.SUPPRESS, help='Opaque reference for an actual host dispatch')
    delivery.add_argument('--local-pass', choices=(*REASONS,'small'), default=argparse.SUPPRESS)
    checkpoint.add_argument('--handoff', choices=('both','start','result','none'), default=argparse.SUPPRESS)
    checkpoint.add_argument('--gap', action='append', default=argparse.SUPPRESS, metavar='ROLE=REASON')


def scope(task,risk,work=None):
    kinds = work.split(',') if work is not None else []
    check(len(kinds)<=len(WORK) and len(kinds)==len(set(kinds)) and all(k in WORK for k in kinds),
          'Choose distinct --work categories from '+','.join(WORK))
    # A supplied plan may extend, but cannot remove, an obvious obligation.
    category = CATEGORIES.get(task.lower(),task.lower())
    if category in WORK:
        kinds.append(category)
    if risk in ('security','release'):
        kinds.append(risk)
    return sorted({r for k in kinds for r in WORK[k]})


def selected():
    path=Path.cwd()/'.thoth/render-manifest.json'
    def unique(pairs):
        data=dict(pairs)
        check(len(data)==len(pairs),'Duplicate field in selection')
        return data
    try:
        plain(path.parent)
        data=json.loads(small(path,4*1024*1024),object_pairs_hook=unique)
        check(data['recordType']=='codex-render-manifest' and type(data['schemaVersion']) is int
              and data['schemaVersion'] in (4,5,6,7) and Path(data['projectRoot'])==path.parent.parent,
              'Verify this manifest belongs to the current checkout')
        roles=data['roles']
        enabled=data['learning']['roles']
        stored=(set(ROLES)-{'chief'})|{'coordinator','builder','historian','scrive'}
        check(isinstance(roles,list) and isinstance(enabled,list) and 0<len(enabled)<=len(roles)<=len(stored)
              and all(r['status'] in ('selected','not-needed','unresolved') and r['role'] in stored for r in roles)
              and len({r['role'] for r in roles})==len(roles),'Invalid role selection')
        names=[r['role'] for r in enabled]
        check(len(set(names))==len(names) and set(names)=={r['role'] for r in roles if r['status']=='selected'},
              'Check the selected roles')
        return {ALIASES[r] for r in names if r in ALIASES}
    except FileNotFoundError:
        return set(ROLES)
    except (TypeError,KeyError,IndexError) as error:
        raise ValueError('Invalid project selection') from error


def prepare(db,project,args,result):
    work=getattr(args,'work',None)
    cross=getattr(args,'cross_project',False)
    check(not cross or work is not None,'Supply --work for a cross-project assignment')
    check(work is None or (args.role=='chief' and args.goal and args.assignment),
          'Bind --work to the opening Vizier assignment with --goal')
    if args.assignment and args.goal:
        plan=plan_for(db,project,args.goal)
        if plan or work is not None:
            enabled=selected()
            check(args.role in enabled and (not plan or args.role in plan['enabled']),'Role is disabled for this plan')
    if args.role!='chief' or not args.assignment:
        return
    owners=scope(args.task,args.risk,work)
    if work is not None:
        existing=db.execute('SELECT id,spec FROM assignments WHERE project=? AND id=?',(project,args.assignment)).fetchone()
        if not existing:
            check(not db.execute("SELECT 1 FROM assignments WHERE project=? AND json_extract(spec,'$.goal')=?",
                                 (project,args.goal)).fetchone(),'Declare the plan before the first handoff')
        disabled=[r for r in owners if r not in enabled]
        args._route=dict(work=work,enabled=sorted(enabled),owners=owners,disabled=disabled,cross=bool(cross))
    else:
        disabled=[]
    route={'owners':[TITLES[r] for r in owners if r not in disabled]}
    if disabled:
        route['disabled']=[TITLES[r] for r in disabled]
    if not work:
        route['plan']='Use --work on the first Vizier brief for substantive goals'
    prior=db.execute("SELECT json_extract(data,'$.coordination.advice') FROM events WHERE project=? "
                     "AND json_extract(data,'$.coordination.advice') IS NOT NULL ORDER BY rowid DESC LIMIT 1",
                     (project,)).fetchone()
    if prior and prior[0] in ADVICE:
        route['last']=ADVICE[prior[0]]
    result['route']=route


def plan_for(db,project,goal):
    if not goal:
        return None
    row=db.execute("SELECT spec FROM assignments WHERE project=? AND json_extract(spec,'$.goal')=? "
                   "AND json_extract(spec,'$.route') IS NOT NULL LIMIT 1",(project,goal)).fetchone()
    return json.loads(row[0])['route'] if row else None


def task_fields(db,project,entry):
    trigger=entry['trigger']
    supplied=any(k in entry for k in ASSIGNMENT)
    specialist=trigger=='task' and entry['role']!='chief' and entry['scope']!='personal'
    check(not supplied or specialist,'Only specialist tasks can report handoffs')
    check('gap' not in entry or trigger=='goal','Report routing gaps on the goal checkpoint')
    if not specialist:
        return
    plan=plan_for(db,project,entry.get('goal'))
    if plan:
        check(entry['role'] in plan['enabled'] and entry['role'] in selected(),'Role is disabled for this plan')
    elif supplied:
        check(entry['role'] in selected(),'Role is disabled')
    if supplied or plan:
        if entry.get('delegate'):
            check(not db.execute("SELECT 1 FROM events WHERE project=? AND json_extract(data,'$.goal')=? "
                    "AND json_extract(data,'$.delegate')=? AND json_extract(data,'$.role')!=?",
                    (project,entry.get('goal'),entry['delegate'],entry['role'])).fetchone(),
                  'Do not count one dispatch for different roles')
        check(bool(entry.get('delegate')) != bool(entry.get('local_pass')) and entry.get('handoff'),
              'Report one --delegate ID or --local-pass reason and --handoff both|start|result|none')
        if 'delegate' in entry:
            check(slug(entry['delegate']) and entry['delegate'].lower() not in ('none','unknown','local'),
                  'Use a short opaque dispatch reference')
        if entry.get('local_pass')=='small':
            check(entry.get('risk') in ('low','standard'),'Elevated risk needs a real fallback reason')


def gaps(values,missing):
    exceptions={}
    for value in values:
        name,sep,why=value.partition('=')
        role=ALIASES.get(name.lower())
        check(sep and role in missing and role not in exceptions and why in (*REASONS,'missed'),
              'Use --gap ROLE=missed|unavailable|policy|user for an absent required role')
        exceptions[role]=why
    return exceptions


ADVICE={
    'plan':'Identify owners on the first Vizier brief.',
    'missing':'Dispatch missing owners before integration.',
    'blocked':'Recheck availability before assigning the next task.',
    'review':'Get a separate reviewer and link their receipt.',
    'visibility':'Relay both specialist updates in the main conversation.',
    'unknown':'Record who performed each assignment.',
    'extra':'Review whether extra assignments justified their cost.',
    'covered':'Keep assignments proportional to the work.'
}


def evaluate(plan,tasks,values):
    chiefs=[t for t in tasks if t['role']=='chief']
    specialists=[t for t in tasks if t['role']!='chief']
    assigned={t['role'] for t in specialists}
    owners=set(plan['owners']) if plan else {r for t in chiefs for r in scope(t['task'],t.get('risk'))}
    disabled=set(plan['disabled']) if plan else set()
    missing=owners-assigned-disabled
    exceptions=gaps(values,missing)
    if plan:
        unresolved=missing-set(exceptions)
        check(not unresolved,'Missing specialist ownership: '+', '.join(TITLES[r] for r in sorted(unresolved))+
              '. Assign the work or document --gap ROLE=missed|unavailable|policy|user')
    blocked=disabled|{r for r,why in exceptions.items() if why!='missed'}
    missed=owners-assigned-blocked
    roles={}
    for r in sorted(owners|assigned):
        local=[t for t in specialists if t['role']==r]
        roles[r]=dict(expected=int(r in owners), covered=int(r in owners and r in assigned),
                      missed=int(r in missed),blocked=int(r in blocked),
                      delegated=sum('delegate' in t for t in local),local=sum('local_pass' in t for t in local),
                      unknown=sum(not ('delegate' in t or 'local_pass' in t) for t in local))
    due=reviewed=0
    used=set()
    for t in tasks:
        peer=peer_plan(t['role'],t.get('risk','standard'),t['task'])
        if not peer or not peer['independent']:
            continue
        due+=1
        receipt=t.get('review_ref')
        if (t.get('independent')==1 and t.get('review_result') in ('pass','fail')
                and t.get('reviewer')==peer['role'] and receipt and receipt!=t.get('evidence')
                and receipt not in used and any(
                    other['role']==peer['role'] and other.get('delegate') and other['id']!=t['id']
                    and other.get('evidence')==receipt and other.get('verification') not in (None,'reported')
                    and other.get('first_pass') is not None for other in specialists)):
            reviewed+=1
            used.add(receipt)
    result={key:sum(row[key] for row in roles.values()) for key in COUNTS}
    result.update(goals=1,planned=int(plan is not None),roles=roles,assignments=len(specialists),
                  handoffs=len(specialists),visible=sum(t.get('handoff')=='both' for t in specialists),
                  reviewsDue=due,reviewed=reviewed,unplanned=len(assigned-owners) if plan else 0,
                  cross=int(bool(plan and plan['cross'])),tokens=sum(t.get('tokens') or 0 for t in specialists),
                  tokenSamples=sum(t.get('tokens') is not None for t in specialists))
    reports=[t['indicators']['unnecessary-delegations'] for t in chiefs
             if 'unnecessary-delegations' in t.get('indicators',{})]
    result.update(unnecessary=sum(reports),judgments=len(reports))
    result['advice']=next(key for key,needed in (
        ('missing',missed),('plan',not plan),('blocked',blocked),('unknown',result['unknown']),
        ('review',reviewed<due),('visibility',result['visible']<len(specialists)),
        ('extra',result['unnecessary'] or result['unplanned']),('covered',True)) if needed)
    return result


def assess(db,project,entry,main,mode):
    if entry['role']!='chief' or entry['scope']=='personal':
        return
    if entry['trigger']=='goal':
        tasks=[json.loads(raw) for raw, in db.execute(
            "SELECT data FROM events WHERE project=? AND json_extract(data,'$.goal')=? "
            "AND json_extract(data,'$.trigger')='task' ORDER BY rowid",(project,entry['goal']))]
        tasks=[t for t in tasks if t['scope']!='personal' and t.get('generation')==1]
    elif entry['trigger']=='task' and not entry.get('goal'):
        tasks=[entry]
    else:
        return
    plan=plan_for(db,project,entry.get('goal'))
    entry['coordination']=evaluate(plan,tasks,entry.get('gap',[]))
    # Only numeric summaries of entirely eligible goals can enter a portfolio.
    entry['coordination_shared']=all(t['scope'] in ('project','universal') and
        (main or t.get('active_eligible')) for t in tasks+[entry]) and mode!='isolated'


def combine(summaries):
    total=collections.Counter()
    roles=collections.defaultdict(collections.Counter)
    fields=set(COUNTS)|set('goals planned assignments handoffs visible reviewsDue reviewed unplanned cross tokens tokenSamples unnecessary judgments'.split())
    for summary in summaries:
        if not summary:
            continue
        total.update({k:v for k,v in summary.items() if k in fields and type(v) is int and v>=0})
        for role,counts in summary.get('roles',{}).items():
            if role in ROLES:
                roles[role].update({k:v for k,v in counts.items() if k in COUNTS and type(v) is int and v>=0})
    return dict(total,roles=dict(roles)) if total else {}


def metrics_for(rows):
    return combine(r.get('coordination') for r in rows)


def panel(data, ui):
    """Show observed coordination for this period without assuming every role was needed."""
    d = data.get('delegation') or {}
    fmt, ratio, e = ui['fmt'], ui['ratio'], ui['e']
    section, details, line = ui['section'], ui['details'], ui['line']
    title = 'Vizier Coordination'
    goals = d.get('goals', 0)
    if not goals:
        if data.get('portfolio'):
            return ''
        return section(title, '<small>No coordinated goals recorded for this period.</small>', 'Specialists')

    def number(row, key):
        value = row.get(key)
        return e(fmt(value)) if value is not None else 'Unknown'

    def share(key, total):
        return e(ratio(d[key], d[total])) if key in d and d.get(total) else 'Unknown'

    known = d.get('planned')
    owner = share('covered', 'expected') if known or d.get('expected') else 'Unknown'
    visible = share('visible', 'handoffs')
    reviews = share('reviewed', 'reviewsDue')
    if known == goals and d.get('reviewsDue') == 0:
        reviews = 'None Due'
    if known == goals and d.get('expected') == 0:
        owner = 'None Required'
    summary = (f'<p><b>Required Roles Covered</b> · {owner} &nbsp; '
               f'<b>Visible Handoffs</b> · {visible} &nbsp; '
               f'<b>Independent Reviews</b> · {reviews}</p>')
    if d.get('missed'):
        feedback = 'Check missed roles before closing the next plan.'
    elif d.get('unnecessary'):
        feedback = 'Check which assignments added little value and narrow the next handoff.'
    elif known != goals:
        feedback = 'Record the required roles before work begins.'
    elif d.get('blocked'):
        feedback = 'Recheck role availability and unresolved constraints before dispatch.'
    elif d.get('reviewsDue', 0) > d.get('reviewed', 0):
        feedback = 'Check outstanding independent reviews before approval.'
    elif d.get('handoffs', 0) > d.get('visible', 0):
        feedback = 'Relay both the start and the result of each handoff.'
    else:
        feedback = 'Choose specialists for the work and risk involved.'
    summary += f'<small>Goals with known requirements · {share("planned", "goals")}. {feedback}</small>'

    body = '<p>Coverage counts recorded owners. A visible handoff includes both the start and the result.</p>'
    if known or d.get('expected'):
        body += line('Required Roles', f'{owner} covered · {number(d,"missed")} missed · {number(d,"blocked")} documented exceptions')
        body += line('Plan Changes', f'Additional roles {number(d,"unplanned")} · Cross-project plans {number(d,"cross")}')
    excess = number(d, 'unnecessary') if d.get('judgments') else 'Unknown'
    body += line('Unnecessary Delegations', f'{excess} · Reported by Vizier')
    tokens = number(d, 'tokens') if d.get('tokenSamples') else 'Unknown'
    body += line('Reported Tokens', f'{tokens} · Assignment coverage {share("tokenSamples","assignments")}')
    keys = ('expected', 'covered', 'missed', 'blocked', 'delegated', 'local', 'unknown')
    rows = []
    for key in 'architect designer developer documentation gatekeeper qa researcher scribe security sage'.split():
        row = d.get('roles', {}).get(key)
        if row and any(row.get(k) for k in keys):
            values = [number(row, k) if known or d.get('expected') or k in keys[4:] else 'Unknown' for k in keys]
            rows.append([ui['portrait'](key), *values])
    if rows:
        body += ui['table'](('Specialist', 'Required', 'Covered', 'Missed', 'Exceptions',
                             'Delegated', 'Local', 'Unknown'), rows)
        body += '<small>Assignment counts include extra work. Additional roles can reflect a change in scope.</small>'
    return section(title, summary + details('Routing and Token Coverage', body), 'Specialists')


def ledger_snapshot(tasks):
    # Materialize additive counts in each participant, without identifiers,
    # skills, task labels, lessons, receipts, model names or private history.
    days={}
    roles={}
    for row in tasks:
        day=datetime.datetime.fromisoformat(row['recorded']).astimezone().date().isoformat()
        bucket=days.setdefault(day,[0,0,0])
        bucket[0]+=1
        bucket[1]+=row.get('first_pass') is not None
        bucket[2]+=row.get('first_pass')==1
    for role in ROLES:
        local=[r for r in tasks if r['role']==role]
        if not local:
            continue
        m=measurement(local)
        totals={k:m[k] for k in ('correct','checked','reviews','openReviews','tokens','tokenSamples','avoided')}
        totals.update(coverage(local))
        totals.update(usage_counts(local))
        totals['correct']=m['correct']
        totals['tokenTotal']=m['tokens']
        for item in role_metrics(role,local):
            key=item['key']
            totals['count.'+key]=item['samples']
            totals['sum.'+key]=sum((r if key in ('first_pass','redo') else r.get('indicators',{})).get(key) or 0 for r in local)
        roles[role]=totals
    return dict(roles=roles,days={d:days[d] for d in sorted(days)[-7:]})


def withdraw_methods(db,project):
    db.execute('DELETE FROM method_consent WHERE project=?',(project,))
    db.execute("""UPDATE rollups SET data=json_remove(data,'$.methodVotes','$.current.methodVotes','$.monthMethodVotes')
                  WHERE project=?""",(project,))


def publish_counts(db,project,main,mode,enabled,rows):
    council.publish_effects(db,project,main,mode,enabled,rows)
    if not enabled or mode=='isolated' or (not main and mode!='private'):
        db.execute('DELETE FROM rollups WHERE project=?',(project,))
        return
    tasks=[r for r in rows if r.get('trigger')=='task' and r.get('scope')!='personal'
           and r.get('scope')!='task' and (main or r.get('active_eligible'))]
    data=ledger_snapshot(tasks)
    data['insights']=collective_counts(tasks)
    current=[t for t in tasks if t.get('generation')==1]
    data['current']=dict(ledger_snapshot(current),insights=collective_counts(current))
    # Daily totals age out even when another checkout refreshes Main weeks later.
    daily=collections.defaultdict(list)
    recent=last_month(tasks)
    for row in recent:
        daily[local_date(row)].append(row)
    data['daily']={d:ledger_snapshot(batch) for d,batch in daily.items()}
    # A later receipt can resolve an earlier day's review in this same window.
    unresolved={item['id'] for item in peer_summary(recent)}
    for day,batch in daily.items():
        pending=collections.Counter(t['role'] for t in batch if t['id'] in unresolved)
        for key,metrics in data['daily'][day]['roles'].items():
            metrics['openReviews']=pending[key]
    routed=[r for r in rows if r.get('coordination_shared') and (main or r.get('active_eligible'))]
    data['delegation']=metrics_for(routed)
    # Every scored goal passed generation-1 roster reconciliation.
    data['current']['delegation']=data['delegation']
    by_day=collections.defaultdict(list)
    for row in last_month(routed):
        by_day[local_date(row)].append(row)
    for day,batch in by_day.items():
        if day not in data['daily']:
            data['daily'][day]=ledger_snapshot([])
        data['daily'][day]['delegation']=metrics_for(batch)
    data['asof']=datetime.date.today().isoformat()
    data['monthInsights']=collective_counts(recent)
    since=db.execute('SELECT since FROM method_consent WHERE project=?',(project,)).fetchone()
    if since:
        for group,key,scope in ((tasks,'methodVotes',data),(current,'methodVotes',data['current']),
                                (recent,'monthMethodVotes',data)):
            scope[key]=public_methods([t for t in group if t['recorded']>since[0]])
    db.execute('INSERT OR REPLACE INTO rollups VALUES(?,?)',(project,encode(data)))


def local_date(row):
    return datetime.datetime.fromisoformat(row['recorded']).astimezone().date().isoformat()


def last_month(rows):
    today=datetime.date.today()
    lower=(today-datetime.timedelta(days=29)).isoformat()
    return [r for r in rows if lower<=local_date(r)<=today.isoformat()]


def portfolio_data(db,period='all'):
    summaries=[]
    method_votes=collections.Counter()
    counts_total=collections.Counter()
    groups={}
    days={}
    count=0
    # No joins to other projects' events, lesson history or filesystem.
    for (body,) in db.execute("""SELECT r.data FROM rollups r JOIN authority a ON a.id=1
        LEFT JOIN automation x ON x.project=r.project LEFT JOIN settings s ON s.project=r.project
        LEFT JOIN automation mx ON mx.project=a.project LEFT JOIN settings ms ON ms.project=a.project
        WHERE COALESCE(mx.state,'on')='on' AND COALESCE(ms.mode,'suggest')!='isolated'
        AND COALESCE(x.state,'on')='on' AND (r.project=a.project OR s.mode='private')"""):
        data=json.loads(body)
        if period=='month':
            today=datetime.date.today()
            start=(today-datetime.timedelta(days=29)).isoformat()
            batches=[v for d,v in data.get('daily',{}).items() if start<=d<=today.isoformat()]
            if data.get('asof')==today.isoformat():
                counts_total.update(data.get('monthInsights',{}))
                merge_public_methods(method_votes,data.get('monthMethodVotes'))
        else:
            if period=='current':
                data=data.get('current',{})
            counts_total.update(data.get('insights',{}))
            merge_public_methods(method_votes,data.get('methodVotes'))
            batches=[data]
        count+=any(batch.get('roles') for batch in batches)
        for batch in batches:
            summaries.append(batch.get('delegation'))
            for role,bucket in batch.get('roles',{}).items():
                groups.setdefault(role,collections.Counter()).update(bucket)
            for day,counts in batch.get('days',{}).items():
                summary=days.setdefault(day,[0,0,0])
                for i,n in enumerate(counts):
                    summary[i]+=n
    roles=[]
    for role in ROLES:
        m=groups.get(role,collections.Counter())
        scores=[]
        for key,label,kind in ROLE_INDICATORS[role]:
            n=m['count.'+key]
            total=m['sum.'+key]
            value=(str(total)+' / '+str(n) if kind=='flag' or key=='first_pass' else str(total)) if n else 'Unmeasured'
            scores.append(dict(label=label,value=value,samples=n))
        roles.append(dict(key=role,name=TITLES[role],responsibility=RESPONSIBILITY[role],practice=PRACTICE[role],
            toolkit=TOOLKITS[role],tasks=m['tasks'],correct=m['correct'],checked=m['checked'],first=m['passes'],
            firstChecked=m['first_pass'],tokens=m['tokenTotal'],tokenSamples=m['tokenSamples'],reviews=m['reviews'],
            openReviews=m['openReviews'],avoided=m['avoided'],scores=scores,coverage=m,issues=m['retries'],skillPerformance=combined_usage(m)))
    return dict(roles=roles,delegation=combine(summaries),project='Main Thoth',insights=collective_methods(method_votes)+collective_summary(counts_total),portfolio=True,projects=count,days=days,day=datetime.date.today().isoformat())
