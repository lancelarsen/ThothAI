"""Local Sage journal and reviewed, bounded lessons. Python 3.11+, standard library."""
import argparse
import collections
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys

ROLES = 'chief architect designer developer documentation gatekeeper qa researcher scribe security sage'.split()
# Keys are journal and proposal identities. Only CLI input and display labels change.
TITLES = dict(zip(ROLES, 'Vizier Architect Designer Builder Archivist Gatekeeper Inquisitor Researcher Scribe Watchman Sage'.split(), strict=True))
ALIASES = {title.lower():key for key,title in TITLES.items()}
ALIASES.update({key:key for key in ROLES}, coordinator='chief')
MODES = ('isolated', 'suggest', 'private', 'manual')
LEVELS = ('unrecorded', 'recorded', 'recalled', 'applied', 'validated', 'adapted')
TRIGGERS = ('task', 'correction', 'approval', 'failure', 'repeat', 'instructions', 'milestone', 'model', 'release')
METRICS = ('first_pass', 'repeat', 'correct', 'redo', 'tokens', 'seconds', 'missed')
PERIODS = ('weekly', 'monthly')
FIELDS = {
    'role': ROLES,
    'context': 'ui maps forms api migration testing documentation security deployment coordination research memory tooling'.split(),
    'problem': 'repeat-error missed-recall conflicting-rules stale-source slow-review excess-context missing-test inconsistent-design unclear-owner'.split(),
    'change': 'reuse-reference check-source add-regression narrow-scope simplify-guidance require-review verify-recovery automate-check retire-rule clarify-owner'.split(),
    'destination': 'charter workflow test reference helper removal'.split(),
    'exception': 'existing-policy accessibility user-choice unsupported-host incompatible-version'.split(),
}
NEXT = {'inbox': ('review', 'rejected'), 'review': ('experiment', 'rejected'),
        'experiment': ('accepted', 'rejected', 'review'), 'accepted': ('published', 'superseded'),
        'published': ('superseded',)}
def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


def digest(value):
    return hashlib.sha256(encode(value).encode()).hexdigest()


def validate(proposal):
    check(isinstance(proposal, dict) and proposal.keys() == FIELDS.keys(), 'Unexpected proposal fields')
    for key, choices in FIELDS.items():
        check(proposal[key] in choices, 'Unsupported ' + key)
    return digest(proposal)


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def journal():
    # Only the trusted user profile owns Sage data. Never follow a repo config path.
    base = Path.home() / '.thoth-sage'
    check(not base.is_symlink() and not base.resolve().is_relative_to(Path.cwd().resolve()),
          'Sage storage must be outside the project')
    base.mkdir(mode=0o700, exist_ok=True)
    check(base.resolve() == Path.home().resolve() / base.name, 'Redirected storage')
    if os.name != 'nt':
        check(base.stat().st_uid == os.getuid() and not base.stat().st_mode & 0o077, 'Need private directory')
    file = base / 'journal.sqlite'
    check(not file.is_symlink() and (not file.exists() or file.is_file() and file.stat().st_nlink == 1), 'Unsafe journal')
    db = sqlite3.connect(file, isolation_level=None)
    db.execute('pragma trusted_schema=OFF')
    db.executescript("""
    CREATE TABLE IF NOT EXISTS settings(project TEXT PRIMARY KEY, mode TEXT);
    CREATE TABLE IF NOT EXISTS authority(id INTEGER PRIMARY KEY CHECK(id=1), project TEXT);
    CREATE TABLE IF NOT EXISTS events(project TEXT, id TEXT, at TEXT, data TEXT, PRIMARY KEY(project,id));
    CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE IF NOT EXISTS votes(id TEXT, project TEXT, event TEXT, PRIMARY KEY(id,project));
    CREATE TABLE IF NOT EXISTS decisions(id TEXT, at TEXT, state TEXT, evidence TEXT);
    CREATE TABLE IF NOT EXISTS snapshots(project TEXT, role TEXT, at TEXT, data TEXT);
    CREATE TABLE IF NOT EXISTS automation(project TEXT PRIMARY KEY, state TEXT);
    CREATE TABLE IF NOT EXISTS sweeps(project TEXT, period TEXT, at TEXT, PRIMARY KEY(project,period));
    CREATE TABLE IF NOT EXISTS notices(project TEXT, key TEXT, PRIMARY KEY(project,key));
    CREATE TABLE IF NOT EXISTS pending(project TEXT, key TEXT, event TEXT, data TEXT, PRIMARY KEY(project,key));
    CREATE INDEX IF NOT EXISTS recent_sage_events ON events(at,project);
    """)
    return db


def summarize(rows):
    out = {'samples': len(rows)}
    for k in METRICS:
        values = [r[k] for r in rows if r.get(k) is not None]
        out[k] = {'n': len(values), 'sum': sum(values) if values else None, 'mean': round(sum(values)/len(values), 3) if values else None}
    out['levels'] = dict(collections.Counter(r['level'] for r in rows if r['level']))
    return out


def report(rows, window):
    groups = collections.defaultdict(list)
    for row in rows:
        if row.get('trigger','task')=='task':
            groups[row['role'], row['model'], row['task']].append(row)
    result = []
    for (role, model, task), group in groups.items():
        before, after = summarize(group[-2*window:-window]), summarize(group[-window:])
        flags, metrics, delta = [], [], {}
        for key in ('first_pass', 'correct', 'repeat', 'redo', 'seconds', 'tokens', 'missed'):
            a, b = before[key], after[key]
            if model.lower()=='unknown' or min(a['n'], b['n']) != window:
                continue
            metrics.append(key)
            delta[key]=round(b['mean']-a['mean'],3)
            if (b['mean']-a['mean'])*(1 if key in ('first_pass','correct') else -1) < 0:
                flags.append(key)
        result.append(dict(role=role, roleLabel=TITLES[role], model=model, task=task, previous=before, current=after,
                           investigate=flags, comparable=bool(metrics), comparable_metrics=metrics, delta=delta))
    return result


def health(paths):
    lines, conflicts, duplicate, sizes = {}, [], [], {}
    check(len(paths)<=32,'Too many sources')
    root=Path.cwd().resolve()
    for name in paths:
        path = Path(name)
        check(not path.anchor and '..' not in path.parts and ':' not in name and path.resolve()==root/path
              and path.is_file() and path.suffix.lower()=='.md' and path.stat().st_nlink==1
              and path.stat().st_size<=1048576, 'Expected bounded project-relative Markdown')
        text = path.read_text(encoding='utf8')
        sizes[name] = len(text.split())
        for i, line in enumerate(text.splitlines(), 1):
            normalized = ' '.join(line.lower().strip(' -*').split())
            if len(normalized)<32 or normalized.startswith(('#','|')):
                continue
            key = re.sub(r'\b(?:must not|must|always|never)\b\s*','',normalized)
            negative = bool(re.search(r'\b(?:must not|never)\b',normalized))
            location = [name,i]
            if key in lines:
                other, polarity = lines[key]
                (duplicate if negative==polarity else conflicts).append([other, location])
            else:
                lines[key] = location, negative
    return dict(words=sizes, possible_conflicts=conflicts, repeated=duplicate)


def observations(db, project):
    return [dict(json.loads(data), recorded=at) for data,at in db.execute(
        'SELECT data,at FROM events WHERE project=? ORDER BY rowid',(project,))]


def measured(row):
    return (row.get('trigger','task')=='task' and row['model'].lower()!='unknown'
            and any(row.get(k) is not None for k in ('first_pass','correct','redo','repeat','missed')))


def notify(db, project, alerts, kind, identity, **detail):
    # A repeat sweep can still report an open concern without sending a second notification.
    if db.execute('INSERT OR IGNORE INTO notices VALUES(?,?)',(project,digest([kind,identity]))).rowcount:
        if 'role' in detail:
            detail['roleLabel']=TITLES[detail['role']]
        alerts.append(dict(kind=kind,**detail))


def submit(db, project, event, item):
    key=validate(item)
    db.execute('INSERT OR IGNORE INTO proposals VALUES(?,?)',(key,encode(item)))
    db.execute('INSERT OR IGNORE INTO votes VALUES(?,?,?)',(key,project,event))
    db.execute('DELETE FROM pending WHERE project=? AND key=?',(project,key))
    return key


def route(db,project,mode,entry):
    fields={k:entry[k] for k in FIELDS if k!='role' and entry[k] is not None}
    if mode=='isolated' or entry['scope']!='universal' or entry['level'] not in ('validated','adapted'):
        return {'state':'local'}
    if not fields:
        return {'state':'classification-needed'}
    item=dict(fields,role=entry['role'])
    key=validate(item)
    if mode=='manual':
        return {'state':'manual','digest':key}
    if db.execute('SELECT 1 FROM votes WHERE id=? AND project=?',(key,project)).fetchone():
        return {'state':'already-submitted','digest':key}
    main=db.execute("""SELECT a.project FROM authority a
        LEFT JOIN settings s ON a.project=s.project LEFT JOIN automation x ON a.project=x.project
        WHERE COALESCE(s.mode,'suggest')!='isolated' AND COALESCE(x.state,'on')='on'""").fetchone()
    if mode=='private' and main:
        return {'state':'submitted','digest':submit(db,project,entry['id'],item)}
    db.execute('INSERT OR IGNORE INTO pending VALUES(?,?,?,?)',(project,key,entry['id'],encode(item)))
    return {'state':'pending' if mode=='suggest' else 'main-unavailable','digest':key,'candidate':item}


def attention(db,project,mode,main,alerts):
    pending=[]
    if mode in ('suggest','private'):
        for key,event,item in db.execute('SELECT key,event,data FROM pending WHERE project=? ORDER BY rowid',(project,)):
            pending.append(dict(digest=key,event=event,candidate=json.loads(item)))
            notify(db,project,alerts,'pending',key,digest=key)
    inbox=[]
    if main and mode!='isolated':
        for (key,) in db.execute("""SELECT id FROM proposals p WHERE COALESCE((
            SELECT state FROM decisions d WHERE d.id=p.id ORDER BY rowid DESC LIMIT 1),'inbox')='inbox'"""):
            inbox.append(key)
            notify(db,project,alerts,'main-inbox',key,digest=key)
    return dict(pending=pending,inbox=inbox)


def instruction_health(source):
    current=Path.cwd()
    for part in Path(source).parts:
        current=current/part
        plain(current)
    names=[source]
    for name in ('GUIDANCE.md','CHECKLISTS.md','SKILLS.md'):
        companion=current.with_name(name)
        try:
            plain(companion)
        except FileNotFoundError:
            continue
        names.append(companion.relative_to(Path.cwd()).as_posix())
    return health(names)


def charter_health(db,project,alerts):
    results={}
    for role in ROLES:
        folder='coordinator' if role=='chief' else role
        for source in (f'.thoth/agents/{folder}/ROLE.md',f'agents/{folder}/ROLE.md'):
            try:
                result=instruction_health(source)
            except FileNotFoundError:
                continue
            except (OSError,ValueError,RuntimeError):
                results[role]={'status':'unavailable','path':source}
                notify(db,project,alerts,'charter-unavailable',source,role=role)
                break
            previous=db.execute('SELECT data FROM snapshots WHERE project=? AND role=? ORDER BY rowid DESC LIMIT 1',
                                (project,role)).fetchone()
            prior=json.loads(previous[0]) if previous else {}
            old=sum(prior.values()) if source in prior else None
            count=sum(result['words'].values())
            if prior!=result['words']:
                db.execute('INSERT INTO snapshots VALUES(?,?,?,?)',(project,role,now(),encode(result['words'])))
            results[role]=dict(status='checked',path=source,words=count,previous_words=old,
                               possible_conflicts=len(result['possible_conflicts']),repeated=len(result['repeated']))
            if result['possible_conflicts'] or result['repeated']:
                notify(db,project,alerts,'review-instructions',[source,result],role=role)
            break
        else:
            results[role]={'status':'not-found'}
        results[role]['roleLabel']=TITLES[role]
    return results


def due(db,project,period,at):
    prior=db.execute('SELECT at FROM sweeps WHERE project=? AND period=?',(project,period)).fetchone()
    if not prior:
        return True
    if period=='monthly':
        return at[:7]!=prior[0][:7]
    return datetime.datetime.fromisoformat(at)-datetime.datetime.fromisoformat(prior[0])>=datetime.timedelta(days=7)


def sweep(db,project,periods,rows,alerts,active=False):
    at=now()
    for period in periods:
        db.execute('INSERT OR REPLACE INTO sweeps VALUES(?,?,?)',(project,period,at))
    groups=report([row for row in rows if measured(row)],5)
    regressions=[]
    for group in groups:
        if group['investigate']:
            issue={k:group[k] for k in ('role','model','task','investigate','delta')}
            regressions.append(dict(issue,roleLabel=group['roleLabel']))
            notify(db,project,alerts,'regression',issue,**issue)
    health_report=charter_health(db,project,alerts)
    recent=collections.Counter()
    benchmarks=set()
    cutoff=datetime.datetime.fromisoformat(at)-datetime.timedelta(days=30)
    for row in rows:
        if datetime.datetime.fromisoformat(row['recorded'])<cutoff:
            continue
        flags=signals(row)
        recent.update(flags)
        if 'model' in flags or 'release' in flags:
            benchmarks.add((row['model'],row.get('release')))
    actions=[]
    if regressions or any(recent[k] for k in ('failure','repeat','missed','correction')):
        actions.append('Ask the Inquisitor to check flagged outcomes against their evidence and test a correction.')
    if any(v.get('possible_conflicts') or v.get('repeated') or v['status']=='unavailable' for v in health_report.values()):
        actions.append('Review the affected charters with their owners before editing instructions.')
    if benchmarks or 'monthly' in periods:
        actions.append('Check whether model or release changes need a fresh matched benchmark.')
    result=dict(periods=periods,observations=len(rows),recent_30_days=dict(recent),groups=groups,
                regressions=regressions,health=health_report,actions=actions,
                benchmark_needs=[dict(model=model,release=release) for model,release in sorted(benchmarks,key=encode)],
                benchmark_run=False)
    if active:
        # Only journal counts for explicit Private participants. Never traverse other checkouts.
        projects,events=db.execute("""SELECT count(DISTINCT e.project),count(*) FROM events e
            JOIN settings s ON s.project=e.project LEFT JOIN automation x ON e.project=x.project
            WHERE e.project!=? AND e.at>=? AND s.mode='private' AND COALESCE(x.state,'on')='on'
            AND json_extract(e.data,'$.active_eligible')=1""",
            (project,cutoff.isoformat())).fetchone()
        result['active_projects']={'days':30,'projects':projects,'checkpoints':events}
    return result


def changes(entry,rows):
    # Compare each known identifier with its last known value, skipping missing labels.
    fields={k for k in ('model','release') if (entry.get(k) or 'unknown').lower()!='unknown'}
    changed=[]
    for row in reversed(rows):
        if not fields:
            break
        if (row['role'],row['task'])!=(entry['role'],entry['task']) or row.get('trigger','task') not in ('task','model','release'):
            continue
        for field in fields.copy():
            if (row.get(field) or 'unknown').lower()!='unknown':
                fields.remove(field)
                if row[field]!=entry[field]:
                    changed.append(field)
    return sorted(changed)


def signals(entry):
    flags={entry.get('trigger','task')}
    flags.update(entry.get('changes',[]))
    if entry.get('repeat'):
        flags.add('repeat')
    if entry.get('missed'):
        flags.add('missed')
    if entry.get('correct')==0:
        flags.add('failure')
    return sorted(flags)


def action(db, project, args):
    def one(sql, *params):
        row = db.execute(sql, params).fetchone()
        return row[0] if row else None
    mode = one('SELECT mode FROM settings WHERE project=?',project) or 'suggest'
    automation=one('SELECT state FROM automation WHERE project=?',project) or 'on'
    main=one('SELECT project FROM authority')==project
    op = args.command
    if op == 'configure':
        db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',(project,args.mode))
        return {'mode':args.mode}
    if op == 'register-main':
        db.execute('INSERT INTO authority VALUES(1,?)',(project,))
        return {'main':True}
    if op=='automation':
        db.execute('INSERT OR REPLACE INTO automation VALUES(?,?)',(project,args.state))
        return {'automation':args.state,'mode':mode}
    if op == 'status':
        return {'mode':mode,'main':main,'automation':automation}
    if op in ('checkpoint','sweep'):
        check(automation=='on','Automatic Sage is disabled for this project')
    if op=='sweep':
        check(not args.active_projects or (main and mode!='isolated'),'Active project counts require non-isolated Main')
        alerts=[]
        result=sweep(db,project,[args.period],observations(db,project),alerts,args.active_projects)
        return dict(result,alerts=alerts,attention=attention(db,project,mode,main,alerts))
    if op == 'health':
        info = health(args.paths)
        info['roleLabel']=TITLES[args.role]
        previous = one('SELECT data FROM snapshots WHERE project=? AND role=? ORDER BY rowid DESC LIMIT 1',project,args.role)
        info['previous_words'] = json.loads(previous) if previous else None
        if args.save:
            db.execute('INSERT INTO snapshots VALUES(?,?,?,?)',(project,args.role,now(),encode(info['words'])))
        return info
    if op in ('record','checkpoint'):
        entry = vars(args).copy()
        entry.pop('command')
        if op=='record':
            check(any(entry[k] is not None for k in ('first_pass','correct','redo','repeat','level')), 'Missing outcome')
        check(all(x is None or 0<=x<=1e12 for x in (args.tokens,args.redo,args.seconds)), 'Invalid measurement')
        if args.first_pass == 1:
            check(args.correct!=0 and not args.redo,'First-pass success contradicts failure or rework')
        if args.level and args.level!='unrecorded':
            check(args.lesson and (args.level not in ('validated','adapted') or args.correct==1), 'Need lesson and successful validation')
        at=now()
        if op=='checkpoint':
            # Automatic records take opaque references, never narrative content or paths.
            for key in ('id','evidence','lesson','task','model','release'):
                value=entry.get(key)
                check(value is None or re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',value),
                      'Use a short opaque identifier for '+key)
            prior=one('SELECT data FROM events WHERE project=? AND id=?',project,args.id)
            if prior:
                original=json.loads(prior)
                for field in ('changes','active_eligible'):
                    original.pop(field,None)
                check(original==entry,'Checkpoint ID already binds different evidence')
                return {'recorded':args.id,'replayed':True,'alerts':[],'sweeps':[],'signals':[]}
            supplied=[k for k in FIELDS if k!='role' and entry[k] is not None]
            check(not supplied or len(supplied)==len(FIELDS)-1,'Supply the full bounded classification or omit it')
            entry['active_eligible']=mode=='private' and args.scope!='personal'
            periods=[p for p in PERIODS if due(db,project,p,at)]
            rows=observations(db,project) if args.trigger=='task' or periods else []
            if args.trigger=='task':
                entry['changes']=changes(entry,rows)
        db.execute('INSERT INTO events VALUES(?,?,?,?)',(project,args.id,at,encode(entry)))
        if op=='record':
            return {'recorded':args.id,'attribution':'reported'}
        alerts=[]
        flags=signals(entry)
        for kind in flags:
            if kind in ('repeat','missed','failure','correction','model','release'):
                notify(db,project,alerts,kind,args.id,role=args.role)
        routing=route(db,project,mode,entry)
        rows.append(dict(entry,recorded=at))
        group=[r for r in rows if measured(r) and (r['role'],r['model'],r['task'])==(args.role,args.model,args.task)]
        comparison=None
        if measured(entry) and len(group)%10==0:
            comparison=report(group,5)[0]
            flags.append('comparison')
            if comparison['investigate']:
                issue={k:comparison[k] for k in ('role','model','task','investigate','delta')}
                notify(db,project,alerts,'regression',issue,**issue)
        summary=sweep(db,project,periods,rows,alerts) if periods else None
        instructions=charter_health(db,project,alerts) if args.trigger=='instructions' and not periods else None
        return dict(recorded=args.id,attribution='reported',replayed=False,signals=flags,comparison=comparison,
                    routing=routing,sweeps=periods,summary=summary,health=instructions,
                    attention=attention(db,project,mode,main,alerts),alerts=alerts)
    if op in ('report','benchmark','history'):
        rows = observations(db,project)
        rows = [r for r in rows if (not args.role or r['role']==args.role) and (not args.lesson or r['lesson']==args.lesson)]
        if op=='history':
            return rows
        check(2<=args.window<=1000,'Window must be 2 through 1000')
        return report(rows,args.window)
    if op in ('collect','contribute','export'):
        check(mode!='isolated','Isolated project')
        raw = one('SELECT data FROM events WHERE project=? AND id=?',project,args.event)
        check(raw,'Unknown local observation')
        event = json.loads(raw)
        check(event['scope']=='universal' and event['level'] in ('validated','adapted'), 'Need validated universal candidate')
        item = {k:getattr(args,k) for k in FIELDS if k!='role'}
        item['role'] = event['role']
        key = validate(item)
        if op=='collect':
            return {'candidate':item, 'digest':key,'mode':mode}
        if op=='export':
            check(mode=='manual' and args.approve==key, 'Manual mode and matching approval required')
            return item
        check(mode=='private' or (mode=='suggest' and args.approve==key),'Contribution needs permission')
        check(not args.approve or args.approve==key,'Changed proposal')
        return {'submitted':submit(db,project,args.event,item)}
    check(one('SELECT project FROM authority')==project, 'Use the registered main checkout')
    if op=='import':
        check(mode!='isolated','Isolated project')
        raw=sys.stdin.buffer.read(4097)
        check(len(raw)<=4096,'Oversized import')
        item=json.loads(raw)
        key=validate(item)
        check(args.approve==key,'Import digest mismatch')
        db.execute('INSERT OR IGNORE INTO proposals VALUES(?,?)',(key,encode(item)))
        return {'imported':key}
    if op=='review':
        return [dict(id=k,proposal=item,roleLabel=TITLES[item['role']],projects=one('SELECT count(*) FROM votes WHERE id=?',k),
                     history=[dict(at=t,state=s,evidence=e) for t,s,e in db.execute('SELECT at,state,evidence FROM decisions WHERE id=? ORDER BY rowid',(k,))],
                     state=one('SELECT state FROM decisions WHERE id=? ORDER BY rowid DESC LIMIT 1',k) or 'inbox')
                for k,body in db.execute('SELECT id,data FROM proposals ORDER BY rowid') for item in [json.loads(body)]]
    if op=='decide':
        check(one('SELECT 1 FROM proposals WHERE id=?',args.id),'Unknown candidate')
        current=one('SELECT state FROM decisions WHERE id=? ORDER BY rowid DESC LIMIT 1',args.id) or 'inbox'
        check(args.state in NEXT.get(current,()),'Invalid review transition')
        if args.state in ('accepted','published','superseded'):
            check(args.chief and args.qa and args.chief!=args.qa, 'Separate Vizier and Inquisitor references required')
        db.execute('INSERT INTO decisions VALUES(?,?,?,?)',(args.id,now(),args.state,encode(vars(args))))
        return {'state':args.state,'external_actions':False}
    raise ValueError('Unknown command')

def bounded(value):
    if not value.strip() or len(value)>256 or any(ord(c)<32 for c in value):
        raise argparse.ArgumentTypeError('Expected short reference')
    return value



def plain(path):
    info=path.lstat()
    check(not getattr(info,'st_file_attributes',0) & 1024 and not stat.S_ISLNK(info.st_mode),'Redirected')
    return info


def small(path,limit=65536):
    info=plain(path)
    check(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_size<=limit,'Unsafe file')
    return path.read_bytes()


def update_check():
    selected=os.environ.get('LOCALAPPDATA' if os.name=='nt' else 'XDG_CACHE_HOME')
    base=Path(selected) if selected and Path(selected).is_absolute() else Path.home()/('AppData/Local' if os.name=='nt' else '.cache')
    url=b'https://raw.githubusercontent.com/lancelarsen/ThothAI/main/release/update-channel.json'
    try:
        cached=json.loads(small(base/'Thoth/update-checks'/(hashlib.sha256(url).hexdigest()+'.json')))
        return datetime.datetime.fromtimestamp(cached['at'],datetime.timezone.utc).isoformat(), bool(cached['manifest'])
    except (OSError,KeyError,ValueError,TypeError,OverflowError):
        return None,None


def write_view(target,content,before):
    import tempfile
    if before==content:
        return
    with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as stream:
        temp=Path(stream.name)
        try:
            stream.write(content)
            stream.close()
            if before is None:
                os.link(temp,target)
            else:
                check(small(target)==before,'Changed')
                os.replace(temp,target)
        finally:
            temp.unlink(missing_ok=True)


PRACTICE={
    'chief':'Before handoff, match each acceptance criterion to an owner and a verification result.',
    'architect':'Verify backward compatibility by running an older caller or stored record against the proposed contract.',
    'designer':'Compare the next screen with its closest production reference at desktop and narrow widths.',
    'developer':'Reproduce the defect before editing, then rerun the same check after the change.',
    'documentation':'Follow one documented procedure from a clean start and verify its links and expected result.',
    'gatekeeper':'Trace one release decision to its required evidence and verify the recovery path.',
    'qa':'Pair a failing case with a nearby passing control and run both after the fix.',
    'researcher':'Check the most consequential claim against a primary source and record its limits.',
    'scribe':'Trace one recalled lesson to its source and check that its scope still applies.',
    'security':'Verify that an unauthorized operation leaves protected data unchanged.',
    'sage':'Recompute one comparison from its source observations and check for missing measurements.',
}


def follow_up(rows):
    issues={'failure','correction','missed','repeat'}
    for i in range(len(rows)-1,-1,-1):
        issue=rows[i]
        flags=issues.intersection(signals(issue))
        if not flags:
            continue
        if issue['model'].lower()=='unknown':
            return 'The latest issue lacks a known model. A matched follow-up is unavailable.'
        clean=0
        for task in rows[i+1:]:
            if (task['model'],task['task'])!=(issue['model'],issue['task']) or not measured(task):
                continue
            if task.get('correct')!=1 or task.get('first_pass')==0 or task.get('redo'):
                continue
            if any(task.get(k)!=0 for k in flags.intersection({'missed','repeat'})):
                continue
            clean+=1
        noun='task' if clean==1 else 'tasks'
        return (f'After the latest issue, {clean} matching {noun} reported a correct outcome with no reported setbacks. '
                'Check whether the correction was actually applied before crediting learning.')


def performance(role,title,rows,info):
    tasks=[r for r in rows if measured(r)]
    lines=[f'# {title} Performance','', 'Order of Thoth','',
           'Sage regenerates this report. Keep working notes in [Memory](MEMORY.md).','',
           f'Measured tasks with known models total {len(tasks)}. Personal observations are excluded.',
           '', '## Instruction Health','']
    conflicts=len(info['possible_conflicts'])
    repeated=len(info['repeated'])
    names=', '.join(Path(name).name for name in info['words'])
    lines.append(f"Scanned {names}. Found {sum(info['words'].values())} words, {conflicts} possible conflicts and {repeated} repeated lines.")
    if conflicts or repeated:
        lines.append('Check the flagged lines with the charter owner before changing instructions.')
    lines.extend(['','## Coaching and Reassessment','',PRACTICE[role],''])
    unknown=sum(row['model'].lower()=='unknown' for row in rows)
    if unknown:
        lines.extend([f'Observations without a known model ({unknown}) inform coaching only.',''])
    follow=follow_up(rows)
    if follow:
        lines.extend([follow,''])
    recent=collections.Counter(flag for row in rows[-10:] for flag in signals(row))
    focus={
        'missed':'Turn the missed requirement into an acceptance check before starting the next task.',
        'repeat':'Recall the previous correction and reproduce its regression check before handoff.',
        'failure':'Reproduce the failed case and verify the fix against the original requirement.',
        'correction':'Confirm the corrected expectation against the source before the next handoff.',
    }
    for flag,advice in focus.items():
        if recent[flag]:
            lines.append(f"- {flag.title()} signals ({recent[flag]} in the latest {min(len(rows),10)} observations). {advice}")
    if not any(recent[k] for k in focus):
        lines.append('Record first-pass success and correctness on the next comparable task.')
    lines.extend(['','## Comparable Outcomes','',
                  'Each group covers one model and task type. Compare the two latest complete sets of five outcomes. Only fully measured metrics qualify.',''])
    groups=collections.defaultdict(list)
    for row in tasks:
        groups[row['model'],row['task']].append(row)
    if not groups:
        lines.append('No comparable outcomes yet. Reassess after ten measured tasks in one group.')
    labels=dict(first_pass='First-pass success',correct='Correctness',repeat='Repeated mistakes',
                missed='Missed requirements',redo='Rework count',seconds='Seconds',tokens='Tokens')
    for key,group in sorted(groups.items(),key=lambda item:item[1][-1]['recorded'],reverse=True)[:20]:
        completed=len(group)//5*5
        result=report(group[:completed] if completed>=10 else group,5)[0]
        lines.extend([f'### Group {digest(key)[:10]}','',f'Measured tasks in this group total {len(group)}.',''])
        if not result['comparable']:
            lines.append('Insufficient evidence. Reassess once ten tasks share a measured outcome.')
        else:
            for metric,change in result['delta'].items():
                previous=result['previous'][metric]['mean']
                current=result['current'][metric]['mean']
                direction='unchanged' if not change else 'worse' if metric in result['investigate'] else 'better'
                lines.append(f"- {labels[metric]} mean went from {previous:g} to {current:g} ({direction}).")
            if result['investigate']:
                lines.append('Review the weaker metrics with the Inquisitor. Test one change while holding the task and model constant.')
            lines.extend(['',f'Reassess against the current five at task {completed+5} in this group.'])
        lines.append('')
    if len(groups)>20:
        lines.append('Showing the 20 most recent groups. Use the Sage report for other groups.')
    body=('\n'.join(lines).rstrip()+'\n').encode()
    return b'<!-- thoth-sage-v1 '+hashlib.sha256(body).hexdigest().encode()+b' -->\n'+body


def profiles(root,main):
    selected={}
    if not main:
        try:
            manifest=json.loads(small(root/'.thoth/render-manifest.json',4*1024*1024))
        except FileNotFoundError:
            return selected
        check(manifest['recordType']=='codex-render-manifest','Unexpected manifest')
        enabled={item['role'] for item in manifest['learning']['roles']}
    for role in ROLES:
        folder='coordinator' if role=='chief' else role
        if not main and folder not in enabled:
            continue
        source=Path('agents' if main else '.thoth/agents')/folder/'ROLE.md'
        try:
            selected[role]=(folder,source.as_posix(),instruction_health(source.as_posix()))
        except FileNotFoundError:
            continue
    return selected


def write_profiles(local,selected,rows):
    agents=local/'agents'
    for role,(folder,source,info) in selected.items():
        title=TITLES[role]
        directory=agents/folder
        for path in (agents,directory,directory/'LESSONS'):
            path.mkdir(mode=0o700,exist_ok=True)
            check(stat.S_ISDIR(plain(path).st_mode),'Unsafe directory')
        notes={
            'MEMORY.md':f'# {title} Memory\n\nFollow the project charter at `{source}`. Keep local working context here.\n',
            'LEARNINGS.md':f'# {title} Learnings\n\nUse `LESSONS/` for local drafts only. The project learning workflow maintains the authoritative index at `.thoth/agents/{folder}/LEARNINGS.md` and details in `.thoth/memory/lessons/{folder}/` when enabled.\n',
        }
        for name,text in notes.items():
            path=directory/name
            try:
                existing=plain(path)
                check(stat.S_ISREG(existing.st_mode) and existing.st_nlink==1,'Unsafe note')
            except FileNotFoundError:
                write_view(path,text.encode(),None)
        target=directory/'PERFORMANCE.md'
        try:
            before=small(target)
            header,_,body=before.partition(b'\n')
            check(header==b'<!-- thoth-sage-v1 '+hashlib.sha256(body).hexdigest().encode()+b' -->','Edited report')
        except FileNotFoundError:
            before=None
        write_view(target,performance(role,title,[r for r in rows if r['role']==role],info),before)


def refresh(db,project,root):
    import subprocess
    try:
        with db:
            db.execute('BEGIN IMMEDIATE')
            main=db.execute('SELECT 1 FROM authority WHERE project=?',(project,)).fetchone()
            meta=root/'.thoth'
            local=meta/'local'
            plain(meta)
            plain(local)
            check(small(local/'.gitignore')==b'*\n','Missing exclusion')
            version=None
            if not main or (meta/'helper-pin.json').exists():
                pin=json.loads(small(meta/'helper-pin.json'))
                check(pin['recordType']=='helper-pin' and pin['schemaVersion']==1 and pin['package']['name']=='thoth-workspace','Unknown project')
                version=pin['package']['version']
                check(re.fullmatch(r'\d{1,6}\.\d{1,6}\.\d{1,6}(?:-dev\.\d{1,6})?',version),'Invalid version')
            target=local/'status.json'
            selected=profiles(root,main)
            if any((directory/'.git').exists() for directory in (root,*root.parents)):
                env={k:v for k,v in os.environ.items() if not k.upper().startswith('GIT_')}
                name='git.exe' if os.name=='nt' else 'git'
                git=next(candidate.resolve() for item in os.get_exec_path(env) if Path(item).is_absolute()
                         and (candidate:=Path(item)/name).is_file() and not candidate.resolve().is_relative_to(root))
                paths=['.thoth/local/status.json']
                for folder,_,_ in selected.values():
                    paths.extend(f'.thoth/local/agents/{folder}/{name}' for name in
                                 ('MEMORY.md','LEARNINGS.md','PERFORMANCE.md','LESSONS/.probe'))
                payload=b''.join(path.encode()+b'\0' for path in paths)
                result=subprocess.run([git,'-c','core.fsmonitor=false','check-ignore','-z','--stdin'],cwd=root,env=env,
                    input=payload,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=5)
                check(result.returncode==0 and result.stdout==payload,'Unprotected')
            try:
                before=small(target)
            except FileNotFoundError:
                before=None
            kind='thoth-local-status'
            if before is not None:
                old=json.loads(before)
                check(old['recordType']==kind and old['schemaVersion']==1,'Unowned')
            def scalar(sql,*params):
                row=db.execute(sql,params).fetchone()
                return row[0] if row else None
            auto=scalar('SELECT state FROM automation WHERE project=?',project) or 'on'
            mode=scalar('SELECT mode FROM settings WHERE project=?',project) or 'suggest'
            check(mode in MODES and auto=='on','Disabled')
            reviews=dict(db.execute('SELECT period,at FROM sweeps WHERE project=?',(project,)))
            counts=dict(db.execute("""SELECT json_extract(data,'$.role'),count(*) FROM events
                WHERE project=? AND at>? AND json_extract(data,'$.trigger')='task'
                AND json_extract(data,'$.scope')!='personal' GROUP BY 1""",(project,max(reviews.values(),default=''))))
            pending=scalar('SELECT count(*) FROM pending WHERE project=?',project) if mode in ('suggest','private') else 0
            at,ok=update_check()
            data=dict(recordType=kind,schemaVersion=1,lastInstalledVersion=version,lastUpdateCheck=at,
                lastUpdateCheckSucceeded=ok,lastWeeklyReview=reviews.get('weekly'),lastMonthlyReview=reviews.get('monthly'),
                tasksSinceEvaluation=counts.pop("chief",0),specialistOutcomesSinceEvaluation=sum(counts.values()),
                pendingLearningProposals=pending,contributionMode=mode)
            check(before is None or set(old)==set(data),"Unexpected fields")
            content=(json.dumps(data,indent=2)+'\n').encode()
            write_view(target,content,before)
            if selected:
                write_profiles(local,selected,[r for r in observations(db,project) if r['scope']!='personal'])
        return {'status':'refreshed','performanceProfiles':len(selected)}
    except Exception:
        # The successful journal transaction is independent of this optional local view.
        return {'status':'skipped'}


def main():
    parser=argparse.ArgumentParser(description='Order of Thoth | Sage',allow_abbrev=False)
    def role_option(command,required=False):
        command.add_argument('--role',required=required,type=str.lower,choices=ALIASES,
                             metavar='{'+','.join(name.lower() for name in TITLES.values())+'}',
                             help='Current titles and legacy role identifiers are accepted.')
    sub=parser.add_subparsers(dest='command',required=True)
    for op in ('status','register-main','review','refresh-status'):
        sub.add_parser(op)
    sub.add_parser('configure').add_argument('mode',choices=MODES)
    sub.add_parser('automation').add_argument('state',choices=('on','off'))
    p=sub.add_parser('sweep',allow_abbrev=False)
    p.add_argument('--period',required=True,choices=PERIODS)
    p.add_argument('--active-projects',action='store_true')
    for op in ('record','checkpoint'):
        p=sub.add_parser(op,allow_abbrev=False)
        for field in ('id','model','task','evidence'):
            p.add_argument('--'+field,required=True,type=bounded)
        role_option(p,required=True)
        p.add_argument('--scope',choices=['task','project','personal','universal'],default='project')
        p.add_argument('--level',choices=LEVELS)
        p.add_argument('--lesson',type=bounded)
        for field in ('first-pass','correct','repeat'):
            p.add_argument('--'+field,type=int,choices=(0,1))
        for field in ('redo','tokens','seconds'):
            p.add_argument('--'+field,type=float if field=='seconds' else int)
        if op=='checkpoint':
            p.add_argument('--trigger',required=True,choices=TRIGGERS)
            p.add_argument('--release',type=bounded)
            p.add_argument('--missed',type=int,choices=(0,1))
            for key,choices in FIELDS.items():
                if key!='role':
                    p.add_argument('--'+key,choices=choices)
    for op in ('report','history','benchmark'):
        p=sub.add_parser(op)
        role_option(p)
        p.add_argument('--lesson',type=bounded)
        p.add_argument('--window',type=int,default=5)
    p=sub.add_parser('health')
    role_option(p,required=True)
    p.add_argument('--save',action='store_true')
    p.add_argument('paths',nargs='+')
    for op in ('collect','contribute','export'):
        p=sub.add_parser(op)
        p.add_argument('--event',required=True,type=bounded)
        for k,choices in FIELDS.items():
            if k!='role':
                p.add_argument('--'+k,choices=choices,required=True)
        if op!='collect':
            p.add_argument('--approve')
    sub.add_parser('import').add_argument('--approve',required=True)
    p=sub.add_parser('decide')
    p.add_argument('id')
    p.add_argument('state',choices=sorted({s for seq in NEXT.values() for s in seq}))
    p.add_argument('--evidence',required=True,type=bounded)
    p.add_argument('--vizier','--chief',dest='chief',type=bounded)
    p.add_argument('--inquisitor','--qa',dest='qa',type=bounded)
    args=parser.parse_args()
    if getattr(args,'role',None):
        args.role=ALIASES[args.role]
    root=Path.cwd().resolve()
    check(root!=Path.home().resolve(),'Need a project directory')
    identity=root.stat()
    project=digest([os.path.normcase(str(root)),identity.st_dev,identity.st_ino])
    db=journal()
    try:
        with db:
            db.execute('BEGIN IMMEDIATE')
            output=None if args.command=='refresh-status' else action(db,project,args)
        if args.command=='refresh-status':
            output=refresh(db,project,root)
        elif args.command in ('configure','register-main','record','checkpoint','sweep','decide','import','contribute','automation') or getattr(args,'save',False):
            refresh(db,project,root)
        print(encode(output))
    finally:
        db.close()


if __name__=='__main__':
    try:
        main()
    except (ValueError,OSError,sqlite3.Error,RecursionError) as error:
        print(str(error),file=sys.stderr)
        sys.exit(1)
