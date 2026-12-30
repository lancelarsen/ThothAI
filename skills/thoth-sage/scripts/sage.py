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
TRIGGERS = ('goal','major-release','regression','task', 'correction', 'approval', 'failure', 'repeat', 'instructions', 'milestone', 'model', 'release')
EXTRA = ('judgment','adaptability','collaboration')
METRICS = EXTRA + ('first_pass', 'repeat', 'correct', 'redo', 'tokens', 'seconds', 'missed')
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


def plain(path):
    info=path.lstat()
    check(not getattr(info,'st_file_attributes',0) & 1024 and not stat.S_ISLNK(info.st_mode),'Redirected')
    return info


def small(path,limit=65536):
    info=plain(path)
    check(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_size<=limit,'Unsafe file')
    return path.read_bytes()


def _load_static():
    raw=small(Path(__file__).with_name('scenarios.json'),98304).replace(b'\r\n',b'\n')
    check(hashlib.sha256(raw).hexdigest()=='902cc44182a8b1dbfbd8b4a29d0652c8d71aed43ae22608e7dbef99ae3eb1bd8','Unverified Sage reference data')
    return json.loads(raw)


_STATIC=_load_static()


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


def journal_identity(root):
    # Rename receipts live outside the checkout. Only the original path participates
    # in the journal digest, so old lessons, permissions and ticket hashes survive.
    identity=root.stat()
    name=os.path.normcase(str(root))
    directory=Path.home()/'.thoth-sage'/'renames'
    check(not directory.is_relative_to(root) and directory.resolve()==Path.home().resolve()/'.thoth-sage'/'renames',
          'Redirected project rename directory')
    path=directory/(hashlib.sha256(name.encode()).hexdigest()+'.json')
    try:
        info=plain(path)
    except FileNotFoundError:
        return digest([name,identity.st_dev,identity.st_ino])
    plain(directory.parent)
    plain(directory)
    check(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_size<=16384,'Unsafe project rename receipt')
    with path.open('rb') as stream:
        check(os.path.samestat(info,os.fstat(stream.fileno())),'Project rename receipt changed')
        receipt=json.loads(stream.read(16385))
    check(isinstance(receipt,dict) and type(receipt.get('schemaVersion')) is int and
          isinstance(receipt.get('originalRoot'),str) and isinstance(receipt.get('storageRoot'),str),
          'Invalid project rename receipt')
    original=Path(receipt['originalRoot'])
    key=hashlib.sha256((str(original).lower() if os.name=='nt' else str(original)).encode()).hexdigest()[:24]
    storage=Path(receipt['storageRoot'])
    check(original.parent==root.parent and original.name and '..' not in original.parts and
          storage.is_absolute() and storage.parts[-3:]==('projects',key,'storage') and
          receipt==dict(schemaVersion=1,originalRoot=str(original),projectRoot=str(root),device=str(identity.st_dev),
                        inode=str(identity.st_ino),projectId='project-'+key,checkoutId='checkout-'+key,storageRoot=str(storage)),
          'This path belongs to another checkout')
    return digest([os.path.normcase(str(original)),identity.st_dev,identity.st_ino])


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
    CREATE TABLE IF NOT EXISTS cpd(project TEXT, event TEXT, at TEXT, seconds INTEGER, data TEXT,
        PRIMARY KEY(project,event));
    CREATE TABLE IF NOT EXISTS practice_cost(project TEXT, id TEXT, ticket TEXT, at TEXT, state TEXT,
        tokens INTEGER, PRIMARY KEY(project,id));
    CREATE INDEX IF NOT EXISTS practice_period ON practice_cost(at);
    CREATE TABLE IF NOT EXISTS trials(project TEXT, role TEXT, ticket TEXT, session TEXT, at TEXT, data TEXT,
        PRIMARY KEY(project,ticket), UNIQUE(project,session));
    CREATE TABLE IF NOT EXISTS attribution(project TEXT PRIMARY KEY, state TEXT);
    CREATE INDEX IF NOT EXISTS recent_sage_events ON events(at,project);
    """)
    library_init(db)
    practical_init(db)
    ledger_init(db)
    skill_tables(db)
    council.setup(db)
    return db


def summarize(rows):
    out = {'samples': len(rows)}
    for k in METRICS:
        values = [r[k] for r in rows if r.get(k) is not None]
        out[k] = {'n': len(values), 'sum': sum(values) if values else None, 'mean': round(sum(values)/len(values), 3) if values else None}
    out['levels'] = dict(collections.Counter(r['level'] for r in rows if r['level']))
    return out


def known_identifier(value):
    """Use the same evidence standard for model attribution and Overview matching."""
    return (isinstance(value,str) and value.lower() not in ('unknown','auto','default','unavailable','unspecified')
            and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',value) is not None)


def known_setting(row,key):
    value=row.get(key)
    return known_identifier(value) if key=='model' else (value or 'unknown').lower()!='unknown'


def report(rows, window):
    groups = collections.defaultdict(list)
    for row in rows:
        if row.get('scope')!='personal' and row.get('trigger','task')=='task':
            groups[row['role'], row['model'], row['task']].append(row)
    result = []
    for (role, model, task), group in groups.items():
        before, after = summarize(group[-2*window:-window]), summarize(group[-window:])
        flags, metrics, delta = [], [], {}
        for key in METRICS:
            a, b = before[key], after[key]
            if not known_identifier(model) or min(a['n'], b['n']) != window:
                continue
            metrics.append(key)
            delta[key]=round(b['mean']-a['mean'],3)
            if (b['mean']-a['mean'])*(1 if key in EXTRA+('first_pass','correct') else -1) < 0:
                flags.append(key)
        result.append(dict(role=role, roleLabel=TITLES[role], model=model, task=task, previous=before, current=after,
                           investigate=flags, comparable=bool(metrics), comparable_metrics=metrics, delta=delta))
    return result


def health(paths):
    lines, conflicts, duplicate, sizes, hashes = {}, [], [], {}, {}
    check(len(paths)<=32,'Too many sources')
    root=Path.cwd().resolve()
    for name in paths:
        path = Path(name)
        check(not path.anchor and '..' not in path.parts and ':' not in name and path.resolve()==root/path
              and path.is_file() and path.suffix.lower()=='.md' and path.stat().st_nlink==1
              and path.stat().st_size<=1048576, 'Expected bounded project-relative Markdown')
        text = path.read_text(encoding='utf8')
        sizes[name] = len(text.split())
        hashes[name]=digest(text)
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
    return dict(words=sizes,fingerprint=digest(hashes), possible_conflicts=conflicts, repeated=duplicate)


def observations(db, project):
    return [dict(json.loads(data), recorded=at) for data,at in db.execute(
        'SELECT data,at FROM events WHERE project=? ORDER BY rowid',(project,))]


def measured(row):
    return (row.get('scope')!='personal' and row.get('trigger','task')=='task' and known_identifier(row.get('model'))
            and any(row.get(k) is not None for k in EXTRA+('first_pass','correct','redo','repeat','missed')))


def notify(db, project, alerts, kind, identity, **detail):
    # A repeat sweep can still report an open concern without sending a second notification.
    if db.execute('INSERT OR IGNORE INTO notices VALUES(?,?)',(project,digest([kind,identity]))).rowcount:
        if 'role' in detail:
            detail['roleLabel']=TITLES[detail['role']]
        alerts.append(dict(kind=kind,**detail))


def submit(db, project, event, item):
    check(council.receiving(db),'Main is unavailable')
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
    if mode=='suggest':
        council.preview(db,project,entry['id'],key)
    main=council.receiving(db)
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
            if old and count>old*1.15:
                notify(db,project,alerts,'instruction-growth',[source,old,count],role=role,previous=old,current=count)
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
        if row.get('scope')=='personal' or datetime.datetime.fromisoformat(row['recorded'])<cutoff:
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
    if 'weekly' in periods or 'monthly' in periods:
        mode=(db.execute('SELECT mode FROM settings WHERE project=?',(project,)).fetchone() or ('suggest',))[0]
        result['retried']=council.retry(db,project,mode,rows)
        main=db.execute('SELECT project FROM authority').fetchone()==(project,)
        result['skillHealth']=skill_health(db,project,profiles(Path.cwd(),main),rows)
        if result['skillHealth']['count']:
            actions.append('Check current method sources, dependencies and recent evidence with skills health.')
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
    fields={k for k in ('model','release') if known_setting(entry,k)}
    changed=[]
    for row in reversed(rows):
        if not fields:
            break
        if row.get('scope')=='personal' or (row['role'],row['task'])!=(entry['role'],entry['task']) or row.get('trigger','task') not in ('task','model','release'):
            continue
        for field in fields.copy():
            if known_setting(row,field):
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


# Each case changes one deciding fact. The two close alternatives are both
# defensible, but only one fits the evidence for the assigned variant.
# Fields: situation, (observation, action, explanation) pairs, two other actions.
_ACADEMY_CASES = _STATIC['_ACADEMY_CASES']


# The caller supplies the assigned role in the exercise heading.
FOCUSED_CASES = _STATIC['FOCUSED_CASES']


def _academy_trial(role, variant, focus=None):
    check(isinstance(role, str) and role.lower() in ALIASES, 'Unknown Academy role')
    check(type(variant) is int and 0 <= variant < 2**63, 'Expected a nonnegative Academy variant below 2^63')
    role = ALIASES[role.lower()]
    scenario, pair, alternatives = FOCUSED_CASES[focus] if focus else _ACADEMY_CASES[role]
    # Each pair reverses the deciding observation. The same four options
    # appear in both trials, so matching text alone cannot solve the case.
    seed = digest(['academy-v1', role, variant // 2])
    branch = (variant % 2) ^ (int(seed[0], 16) & 1)
    fact, _, explanation = pair[branch]
    actions = [pair[0][1], pair[1][1], *alternatives]
    order = sorted(range(4), key=lambda i: digest([seed, i]))
    if variant % 2:
        previous = order.index(1 - branch)
        order = order[2:] + order[:2]
        if order.index(branch) == previous:
            order = order[1:] + order[:1]
    choices = {letter: actions[i] for letter, i in zip('ABCD', order, strict=True)}
    answer = 'ABCD'[order.index(branch)]
    prompt = '\n'.join([TITLES[role] + ' exercise', scenario, fact,
                        *(letter + '. ' + text for letter, text in choices.items()),
                        'Return exactly one uppercase letter A, B, C or D.'])
    return {'role': role, 'variant': variant, 'prompt': prompt, 'choices': choices}, answer, explanation


def academy_case(role, variant=0, focus=None):
    return _academy_trial(role, variant, focus)[0]


def academy_key(role, variant, focus=None):
    return _academy_trial(role, variant, focus)[1]


def grade_case(role, variant, answer, focus=None):
    check(type(answer) is str and answer in ('A', 'B', 'C', 'D'), 'Expected one uppercase Academy choice')
    _, expected, explanation = _academy_trial(role, variant, focus)
    return {'passed': answer == expected, 'diagnosis': explanation}


# Local development records are projections. They never change the authoritative lesson index.
STAGES = ('observed','proposed','practicing','validated','established','under-review','retired')
PEERS = {
    'inconsistent-design': ('designer','developer','qa','documentation','scribe','sage'),
    'missing-test': ('developer','qa','gatekeeper'),
    'stale-source': ('researcher','documentation','scribe'),
    'unclear-owner': ('chief','architect','scribe'),
    'conflicting-rules': ('chief','scribe','sage'),
    'slow-review': ('chief','gatekeeper','sage'),
    'repeat-error': ('developer','qa','sage'),
    'missed-recall': ('scribe','sage'),
    'excess-context': ('documentation','sage'),
}
# The topic, never the original evidence or raw lesson, reaches other selected roles.
TOPICS = {
    'ui': ('designer','developer','qa'), 'security': ('security','architect','qa','gatekeeper'),
    'api': ('architect','developer','documentation'), 'deployment': ('gatekeeper','security'),
    'research': ('researcher','scribe'), 'migration': ('architect','developer','gatekeeper'),
}


def lessons(rows):
    states={}
    for row in rows:
        if not row.get('trigger') or row.get('scope')=='personal' or not row.get('lesson'):
            continue
        key=(row['role'],row['lesson'])
        prev=states.get(key,{})
        stage=prev.get('stage','observed')
        if stage=='retired':
            continue
        level=row.get('level')
        if row.get('stage')=='retired':
            stage='retired'
        elif set(signals(row)) & {'repeat','failure','missed','correction'}:
            stage='under-review'
        elif row.get('stage')=='established' and stage=='validated':
            stage='established'
        elif level in ('validated','adapted') and row.get('correct')==1 and stage!='established':
            stage='validated'
        elif stage in ('observed','proposed') and level=='applied':
            stage='practicing'
        elif stage=='observed' and level in ('recorded','recalled'):
            stage='proposed'
        states.pop(key,None)
        states[key]=dict(stage=stage,event=row['id'],problem=row.get('problem') or prev.get('problem'),
                         context=row.get('context') or prev.get('context'))
    return states


def lesson_lines(role,states,selected):
    lines=['','## Lesson Review','']
    owned=[(key[1],item) for key,item in states.items() if key[0]==role]
    for lesson,item in owned[-8:]:
        lines.append(f"- {lesson} ({item['stage']}) from checkpoint {item['event']}.")
    if not owned:
        lines.append('No tracked lesson yet. Use the current project index before applying a correction.')
    prompts={}
    for (owner,_),item in states.items():
        if owner not in selected or owner==role or item['stage'] not in ('validated','established'):
            continue
        problem=item['problem']
        if role in PEERS.get(problem,()) + TOPICS.get(item['context'],()):
            prompts[owner,problem]=item['context']
    if prompts:
        lines.extend(['','### Practice From Other Roles',''])
        for (owner,problem),context in list(prompts.items())[-3:]:
            lines.append(f'- {TITLES[owner]} flagged {problem} in {context}. {PRACTICE[role]} '
                         'Verify scope and a nearby exception before using this suggestion.')
    return lines


# Continuous reviews use reported outcomes only. No provider or project scripts are invoked.
DIAGNOSES=('missing','unavailable','outdated','misunderstood','conflict','skipped','unknown')
LEVEL_PRIORITY={'examination':1,'practice':2,'assessment':3}


def weakness(row):
    if row.get('focus') or row.get('problem'):
        return row.get('focus') or row['problem']
    if row.get('missed') or row.get('diagnosis') in ('missing','unavailable','skipped'):
        return 'missed-recall'
    if row.get('diagnosis')=='outdated':
        return 'stale-source'
    if row.get('diagnosis')=='conflict':
        return 'conflicting-rules'
    for field in EXTRA:
        if row.get(field)==0:
            return field
    return None


def setback(row):
    return bool(set(signals(row)) & {'correction','repeat','failure','missed'}
                or any(row.get(k)==0 for k in EXTRA) or row.get('redo') or row.get('first_pass')==0)


def recap(rows):
    by_role={}
    for row in rows:
        role=row['role']
        report=by_role.setdefault(role,dict(tasks=0,verified=0,unknown=0,firstPass=0,corrections=0,
            setbacks=0,approvals=0,missed=0,rework=0,lessonsApplied=0,tokensReported=0,tokenSamples=0))
        trigger=row['trigger']
        report['corrections']+=trigger=='correction'
        report['approvals']+=trigger=='approval'
        report['setbacks']+=setback(row)
        report['missed']+=row.get('missed')==1
        if trigger=='task':
            report['tasks']+=1
            report['verified']+=row.get('correct')==1
            report['unknown']+=row.get('correct') is None
            report['firstPass']+=row.get('first_pass')==1
            report['rework']+=row.get('redo') or 0
            report['lessonsApplied']+=row.get('level') in ('applied','validated','adapted')
            report['tokensReported']+=row.get('tokens') or 0
            report['tokenSamples']+=row.get('tokens') is not None
    return dict(roles=by_role,followUp=[k for k,v in by_role.items() if v['setbacks'] or v['unknown']],
                reviewForReuse=sum(r.get('scope')=='universal' and r.get('level') in ('validated','adapted')
                                   for r in rows))


def continuous(db,project,entry,at,comparison):
    if entry['scope']=='personal':
        return None
    rows=[r for r in observations(db,project) if r.get('trigger') and r['scope']!='personal']
    role=entry['role']
    trigger=entry['trigger']
    time=datetime.datetime.fromisoformat(at)
    day=at[:10]
    issue=weakness(entry) or (training_issue(entry) or None if trigger=='task' else None)
    role_rows=[r for r in rows if r['role']==role]
    previous=role_rows[:-1]
    related=[r for r in role_rows if r['task']==entry['task']]
    group=[r for r in related if measured(r) and r['model']==entry['model']]
    # Match by specific issue or lesson. Count separate tasks, not a failed attempt and its final checkpoint twice.
    def similar(r):
        return setback(r) and ((issue and weakness(r)==issue) or
                             (entry.get('lesson') and r.get('lesson')==entry['lesson']))
    repeated=(entry.get('repeat')==1 or trigger=='repeat' or
              (trigger=='task' and similar(entry) and
               any(similar(r) for r in [x for x in related[:-1] if x['trigger']=='task'][-4:])) or
              (trigger=='correction' and any(similar(r) and r['trigger']=='correction'
                                             and r['evidence']!=entry['evidence'] for r in related[:-1][-10:])))
    phase=None
    if trigger=='task':
        count=len(group) if measured(entry) else 0
        phase=('formal' if comparison and comparison['comparable'] else
               'baseline' if count==5 else 'preliminary' if count==3 else
               'observe' if count<=1 else 'monitor')
    result=dict(trigger=trigger,role=role,phase=phase,comparableTasks=len(group) if measured(entry) else None,
                repeated=bool(repeated),focus=issue,checks=[],practice={})
    if trigger=='task':
        result['measures']={k:entry.get(k) for k in (*METRICS,'level')}
        if phase in ('preliminary','baseline'):
            result['sample']=summarize(group)
    if trigger=='correction' or setback(entry):
        result['diagnosis']=entry.get('diagnosis','unknown')
        result['considerPeers']=[peer for peer in PEERS.get(issue,()) if peer!=role]
        result['priorLesson']=bool(entry.get('lesson') and any(
            r.get('lesson')==entry['lesson'] for r in previous))
        result['checkNext']={
            'outdated':'Check the replacement and retire stale advice through the learning workflow.',
            'missing':'Capture the missing check and try a nearby exception.',
            'skipped':'Find the skipped check and verify it runs before the next handoff.',
            'misunderstood':'Clarify the deciding condition and test both sides.',
            'conflict':'Resolve competing rules with the current project authority.',
            'unavailable':'Verify the assigned role can access its current guide before retrying.'
        }.get(result['diagnosis'],'Reproduce the original issue, verify the fix and try a nearby exception.')
    elif trigger=='approval':
        result['checkNext']='Verify scope before reusing the approved choice.'
    def schedule(owner,level,focus=None):
        result['practice'][owner]=dict(level=level,focus=focus)
    if trigger in ('model','major-release','regression'):
        for owner in ROLES:
            schedule(owner,'examination',issue if owner==role else None)
    elif repeated or trigger=='instructions' or (comparison and comparison['investigate']):
        schedule(role,'assessment',issue)
    elif (trigger=='task' and training_issue(entry)) or setback(entry) or entry.get('level') in ('recorded','validated','adapted') or entry.get('stage')=='established':
        schedule(role,'practice',issue)
    elif trigger=='task' and 'model' in entry.get('changes',[]):
        schedule(role,'assessment',issue)
    if trigger in ('goal','milestone','release'):
        scope=entry.get('goal')
        segment=[r for r in rows[:-1] if r.get('goal')==scope]
        stops=('goal',) if trigger=='goal' else ('goal','milestone','release')
        boundary=next((i+1 for i in range(len(segment)-1,-1,-1) if segment[i]['trigger'] in stops),0)
        window=segment[boundary:]
        result['retrospective']=recap(window)
        if 'coordination' in entry:
            result['retrospective']['coordination']={k:v for k,v in entry['coordination'].items() if k!='roles'}
        result['retrospective']['practices']={owner:PRACTICE[owner] for owner in result['retrospective']['followUp']}
        result['retrospective']['reviewInstructions']=sorted({r['role'] for r in window
            if r.get('diagnosis') in ('outdated','missing','conflict','misunderstood')})
        result['retrospective']['retain']=sorted({r['role'] for r in window
            if r['trigger']=='approval' or r.get('first_pass')==r.get('correct')==1})
        if trigger=='milestone':
            for owner in {r['role'] for r in window if r['trigger']=='task'} | {role}:
                last=next((r for r in reversed(window) if r['role']==owner and setback(r)),None)
                schedule(owner,'assessment',weakness(last) if last else None)
    # Count only time between adjacent observations no more than 30 minutes apart.
    # Long gaps do not turn an idle machine into a work session.
    last=db.execute('SELECT at,seconds FROM cpd WHERE project=? ORDER BY rowid DESC LIMIT 1',(project,)).fetchone()
    seconds=0
    if last:
        elapsed=(time-datetime.datetime.fromisoformat(last[0])).total_seconds()
        seconds=last[1]+(int(elapsed) if 0<=elapsed<=1800 else 0)
        if last[0][:10]!=day:
            result['checks'].append('daily')
            result['daily']=recap([r for r in rows[:-1] if r['recorded'][:10]==last[0][:10]])
    if seconds>=5400:
        result['checks'].append('active-90m')
        seconds%=5400
        prior=db.execute("""SELECT at FROM cpd WHERE project=? AND
            EXISTS(SELECT 1 FROM json_each(cpd.data,'$.checks') WHERE value='active-90m')
            ORDER BY rowid DESC LIMIT 1""",(project,)).fetchone()
        start=prior[0] if prior else (db.execute('SELECT min(at) FROM cpd WHERE project=?',(project,)).fetchone()[0] or at)
        result['active']=recap([r for r in rows if r['recorded']>start or (not prior and r['recorded']==start)])
    db.execute('INSERT INTO cpd VALUES(?,?,?,?,?)',(project,entry['id'],at,seconds,encode(result)))
    return result


def reviews(db,project):
    return [json.loads(data) for (data,) in db.execute('SELECT data FROM cpd WHERE project=? ORDER BY rowid',(project,))]


def coaching_lines(role,history):
    own=[item for item in history if item['role']==role]
    lines=['','## Continuous Professional Development','']
    tasks=[r for r in own if r['trigger']=='task']
    if tasks:
        last=tasks[-1]
        lines.append('Latest task review - '+last['phase']+'.')
        if last['comparableTasks'] is not None:
            lines.append(f"Measured outcomes in this model and task group - {last['comparableTasks']}.")
    if not tasks:
        lines.append('Use the next assignment to establish a first observation.')
    for item in reversed(own):
        if item.get('checkNext'):
            lines.append(item['checkNext'])
            if item.get('repeated'):
                lines.append('A similar issue recurred. Test the missed check before the next handoff.')
            if item.get('focus'):
                lines.append('Practice focus - '+item['focus']+'.')
            break
    for item in reversed(history):
        report=item.get('retrospective',{}).get('roles',{}).get(role)
        if report:
            lines.append(f"Last {item['trigger']} review covered {report['tasks']} tasks, "
                         f"{report['corrections']} corrections and {report['unknown']} unknown outcomes.")
            break
    return lines


PAIR_ALLOWANCE=10000
DAY_LIMIT=20000


def budget(db,project):
    since=(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(hours=24)).isoformat()
    charges=list(db.execute('SELECT project,ticket,state,tokens FROM practice_cost WHERE at>?',(since,)))
    held=sum(max(PAIR_ALLOWANCE,n) if state!='completed' else n for _,_,state,n in charges)
    own=[r for r in charges if r[0]==project]
    # A rolling count cap prevents tiny or incomplete receipts from starting more sessions.
    available=not own and len(charges)<2 and held+PAIR_ALLOWANCE<=DAY_LIMIT
    return dict(available=available,allowance=PAIR_ALLOWANCE,sharedLimit=DAY_LIMIT,
                projectPairs=len(own),projectTokens=sum(n for _,_,_,n in own),
                incomplete=sum(state!='completed' for _,_,state,_ in own))


def academy_queue(db,project,selected,rows):
    recent={}
    completed={}
    for role,ticket,data in db.execute('SELECT role,ticket,data FROM trials WHERE project=? ORDER BY rowid',(project,)):
        recent[role]=json.loads(data)
        completed[ticket]=recent[role]
    # Coalesce requests per role. New focused feedback supersedes an older generic examination.
    plan={}
    for ident,raw in db.execute('SELECT event,data FROM cpd WHERE project=? ORDER BY rowid',(project,)):
        for role,item in json.loads(raw)['practice'].items():
            prior=plan.get(role)
            if prior and prior[1]['focus'] and not item['focus'] and role not in recent:
                item=dict(item,focus=prior[1]['focus'])
            plan[role]=(ident,item)
    queue={}
    for role,(_,_,info) in selected.items():
        ident,item=plan.get(role,(None,{}))
        level=item.get('level')
        focus=item.get('focus')
        source_hash=info['fingerprint']
        # Preserve the last examination until a real signal changes. Calendar rollover alone
        # cannot authorize model calls. Only static cases enter the fresh session.
        ticket=digest(['cpd-v1',project,role,source_hash,ident,level,focus])
        result=completed.get(ticket,recent.get(role))
        if ticket in completed:
            level=completed[ticket].get('level')
        elif not level and result and result.get('source_hash')!=source_hash and result.get('source_hash'):
            level='assessment'
        due=ticket not in completed and (level is not None or not result)
        queue[role]=dict(ticket=ticket,due=due,last=result,level=level,focus=focus,source_hash=source_hash)
    return queue


def academy_action(db,project,main,args):
    if args.abandon:
        check(args.tokens is not None and 0<=args.tokens<=10**12,'Need partial token usage')
        changed=db.execute("""UPDATE practice_cost SET state='incomplete',tokens=?
                              WHERE project=? AND id=? AND state='reserved'""",
                           (args.tokens,project,args.abandon))
        check(changed.rowcount==1,'Unknown reservation')
        return dict(abandoned=True)
    selected=profiles(Path.cwd().resolve(),main)
    queue=academy_queue(db,project,selected,None)
    if args.role:
        check(args.role in queue,'Role unavailable')
        queue={args.role:queue[args.role]}
    def variants(ticket):
        n=int(ticket[:7],16)*2
        return (n,n+1)
    limits=budget(db,project)
    limits['queued']=sum(1 for item in queue.values() if item['due'] and item['level'])
    if args.reserve:
        check(args.role and args.session and re.fullmatch('[a-f0-9]{64}',args.session),'Invalid reservation')
        q=queue[args.role]
        if q['ticket']!=args.reserve or not q['level'] or not q['due'] or not limits['available']:
            return dict(reserved=False,budget=limits)
        db.execute('INSERT INTO practice_cost VALUES(?,?,?,?,?,?)',
                   (project,args.session,args.reserve,now(),'reserved',0))
        return dict(reserved=True,allowance=PAIR_ALLOWANCE)
    if any((args.answers,args.ticket,args.session,args.model,args.reservation,args.tokens is not None)):
        check(args.role and args.ticket and args.answers and args.model and args.session,'Incomplete trial')
        ticket=args.ticket
        q=queue[args.role]
        check(q['ticket']==ticket,'Stale trial')
        check(re.fullmatch('[A-DX]{2}',args.answers) and re.fullmatch('[a-f0-9]{64}',args.session),
              'Invalid session or answers')
        result=[grade_case(args.role,v,a,q['focus']) if a!='X' else dict(passed=False,diagnosis='Invalid response')
                for v,a in zip(variants(ticket),args.answers)]
        data=dict(answers=args.answers,model=args.model,session=args.session,results=result,
                  level=q['level'],focus=q['focus'],source_hash=q['source_hash'],passed=all(r['passed'] for r in result))
        if args.reservation or args.tokens is not None or q['level']:
            check(args.reservation and args.tokens is not None and 0<args.tokens<=10**12,'Need reservation and usage')
            data.update(tokens=args.tokens,reservation=args.reservation)
        if not q['due']:
            check(q['last']==data,'Trial already graded')
            return dict(data,replayed=True)
        check(known_identifier(args.model),'Invalid model')
        if args.reservation:
            changed=db.execute("""UPDATE practice_cost SET state='completed',tokens=?
                                  WHERE project=? AND id=? AND ticket=? AND state='reserved'""",
                               (args.tokens,project,args.reservation,ticket))
            check(changed.rowcount==1,'Unknown reservation')
        db.execute('INSERT INTO trials VALUES(?,?,?,?,?,?)',(project,args.role,ticket,args.session,now(),encode(data)))
        return data
    due=sorted(((role,q) for role,q in queue.items() if q['due'] and (not args.next or q['level'])),
               key=lambda pair:-LEVEL_PRIORITY.get(pair[1]['level'],0))
    if args.next and args.with_skills:
        screens=skill_queue(db,project,queue,observations(db,project))
        limits['queued']+=len(screens)
        # Interleave the two queues. Avoid starving focused practice.
        last=db.execute('SELECT ticket FROM practice_cost WHERE project=? ORDER BY rowid DESC LIMIT 1',(project,)).fetchone()
        previous_screen=last and db.execute('SELECT 1 FROM skill_rounds WHERE project=? AND ticket=?',(project,last[0])).fetchone()
        if screens and (not due or not previous_screen):
            return dict(due=screens[:1] if limits['available'] else [],budget=limits)
    if args.next:
        due=due[:1] if limits['available'] else []
    response=dict(due=[dict(role=role,ticket=q['ticket'],level=q['level'],focus=q['focus'],
                       cases=[academy_case(role,v,q['focus']) for v in variants(q['ticket'])])
                       for role,q in due],budget=limits)
    if not args.next:
        response['latest']={role:q['last'] for role,q in queue.items() if q['last']}
    return response


def development(db,project,selected,rows):
    for role,(_,_,info) in selected.items():
        for (prev,) in db.execute('SELECT data FROM snapshots WHERE project=? AND role=? ORDER BY rowid DESC LIMIT 2',
                                  (project,role)):
            words=json.loads(prev)
            if words!=info['words']:
                info['previous_words']=words
                break
    queue=academy_queue(db,project,selected,rows)
    history=reviews(db,project)
    states=lessons(rows)
    for role,(_,_,info) in selected.items():
        q=queue[role]
        lines=coaching_lines(role,history)+lesson_lines(role,states,selected)
        lines.extend(['','## Academy of Thoth','',
                      (f"Queued {q['level']} - {q['focus'] or 'role exercise'}." if q['level'] else 'Optional role practice is available.')
                      if q['due'] else 'Current paired practice completed.'])
        if q['last']:
            result=q['last']
            lines.append('Last practice result was '+('successful.' if result['passed'] else 'incomplete or incorrect.'))
            for item in result['results']:
                if not item['passed']:
                    lines.append('- '+item['diagnosis'])
            lines.append('Practice scores are excluded from project outcomes.')
        info['development']=lines
    return [TITLES[role] for role,q in queue.items() if q['due'] and q['level']]


# Small role summaries are derived from the same journal as the private coaching reports.
ROLE_ICON=dict(zip(ROLES,'𓂀 📐 🎨 🔨 📜 🗝️ 🔍 🐪 🪶 🛡️ 🦉'.split(),strict=True))
RESPONSIBILITY=dict(zip(ROLES,(
    'Leadership and coordination','Architecture and technical strategy','Design and user experience',
    'Development and implementation','Documentation and reference material','Release readiness and standards',
    'Quality assurance and testing','Research and discovery','Memory and project history',
    'Security and protection','Professional development and collective wisdom'),strict=True))
REVIEW_PARTNER=dict(zip(ROLES,'gatekeeper developer qa qa scribe chief developer architect documentation architect qa'.split(),strict=True))
MASTERY_FIELDS=('competency','exception_case','reviewer','review_ref','review_result','independent','verification',
                'risk','skill','resolves','avoided','indicators','first_check','preference','reason','instruction_version','no_skills')
RISK=('low','standard','high','security','release')
VERIFY=('test','source','visual','receipt','review','reported')


def slug(value):
    return isinstance(value,str) and re.fullmatch(r'[A-Za-z0-9][a-zA-Z0-9_.-]{0,63}',value)


def peer_plan(role,risk,task):
    if risk=='low':
        return None
    owner=REVIEW_PARTNER[role]
    if risk=='security' and role!='security':
        owner='security'
    elif risk=='release' and role not in ('gatekeeper','chief'):
        owner='gatekeeper'
    elif risk=='standard' and task in ('formatting','typo','copy','label'):
        return None
    if owner=='chief' and risk!='standard':
        owner='qa'
    return dict(role=owner,name=TITLES[owner],independent=risk in ('high','security','release'),
                question=PRACTICE[owner])


def skill_use(raw):
    # Never infer skill-specific costs from total task tokens.
    match=re.fullmatch(r'([A-Za-z0-9][a-zA-Z0-9_.-]{0,63}(?:@[A-Za-z0-9][a-zA-Z0-9_.-]{0,31})?)=(helped|neutral|hindered|unknown)(?:,([0-9]{1,12}))?',raw)
    check(match,'Use skill[@version]=helped|neutral|hindered|unknown[,tokens]')
    name,outcome,tokens=match.groups()
    return dict(name=name,outcome=outcome,tokens=int(tokens) if tokens else None)


def skill_stats(rows):
    counts={}
    for row in rows:
        if row.get('scope')=='personal' or row.get('trigger')!='task':
            continue
        for use in row.get('skill',[]):
            item=counts.setdefault(use['name'],dict(name=use['name'],uses=0,success=0,checked=0,
                hindered=0,neutral=0,tokens=0,tokenSamples=0,firstPass=0,firstChecked=0))
            item['uses']+=1
            item['checked']+=use['outcome']!='unknown'
            item['success']+=use['outcome']=='helped'
            item['hindered']+=use['outcome']=='hindered'
            item['neutral']+=use['outcome']=='neutral'
            item['firstPass']+=row.get('first_pass')==1
            item['firstChecked']+=row.get('first_pass') is not None
            item['tokens']+=use['tokens'] or 0
            item['tokenSamples']+=use['tokens'] is not None
    return sorted(counts.values(),key=lambda x:(-x['uses'],x['name']))


def peer_pass(event):
    if event.get('review_result')!='pass':
        return False
    plan=peer_plan(event['role'],event.get('risk','low'),event['task'])
    return not plan or not plan['independent'] or (
        event.get('independent')==1 and event.get('reviewer')==plan['role'])


def validate_mastery(entry):
    fields=[key for key in MASTERY_FIELDS if key in entry]
    if not fields:
        return
    check(entry['scope']!='personal','Keep personal observations separate')
    check(entry['trigger']=='task' or fields==['preference'],'Report mastery evidence on task close')
    for key in ('competency','resolves','preference','review_ref'):
        if key in fields:
            check(slug(entry[key]),'Expected short opaque reference')
    if entry.get('competency'):
        check(re.fullmatch('[a-z][a-z0-9-]{0,63}',entry['competency']),'Use a lower-case competency slug')
    if entry.get('indicators'):
        entry['indicators']=parse_role_metrics(entry['role'],entry['indicators'])
        check(entry.get('tokens') is None or entry['indicators'].get('coaching-tokens',0)<=entry['tokens'],
              'Coaching cost exceeds task tokens')
    if entry.get('skill'):
        check(len(entry['skill'])<=8,'Too many skills')
        uses=[skill_use(raw) for raw in entry['skill']]
        check(len({u['name'] for u in uses})==len(uses),'Duplicate skill use')
        check(entry.get('tokens') is None or sum(u['tokens'] or 0 for u in uses)<=entry['tokens'],'Skill costs exceed task total')
        entry['skill']=uses
    if any(k in fields for k in ('reviewer','review_ref','review_result','independent')):
        check(all(k in fields for k in ('reviewer','review_ref','review_result','independent')),'Supply complete review evidence')
        entry['reviewer']=ALIASES[entry['reviewer']]
        check(entry['reviewer']!=entry['role'] and entry['review_ref']!=entry['evidence'],'Need a different reviewer and receipt')
        check(entry['review_result']!='fail' or entry.get('correct')!=1,'Report unresolved review failure separately from a corrected task')
    if entry.get('resolves'):
        check(peer_pass(entry) and entry.get('correct')==1,'Resolution requires successful reviewed work')
    if entry.get('avoided'):
        check(entry.get('lesson') and entry.get('correct')==1 and entry.get('level') in ('validated','adapted'),
              'Avoided rework needs a validated lesson and verified outcome')


def check_resolution(db,project,entry):
    key=entry.get('resolves')
    if not key:
        return
    prior=db.execute('SELECT data FROM events WHERE project=? AND id=?',(project,key)).fetchone()
    check(prior,'Unknown prior review')
    old=json.loads(prior[0])
    check(old['role']==entry['role'] and old['task']==entry['task'] and old.get('scope')!='personal'
          and old.get('trigger')=='task' and peer_summary([old]) and old.get('goal')==entry.get('goal')
          and old.get('review_ref')!=entry['review_ref']
          and peer_pass(dict(entry,risk=old.get('risk','low'))),'Unmatched resolution')


def peer_summary(tasks):
    closed={row.get('resolves') for row in tasks}
    return [row for row in tasks if row['id'] not in closed and not peer_pass(row)
            and (row.get('review_result')=='fail' or peer_plan(row['role'],row.get('risk','low'),row['task']))]


def measurement(rows):
    tasks=[r for r in rows if r.get('scope')!='personal' and r.get('trigger')=='task']
    groups=report([r for r in tasks if measured(r)],5)
    matched=[g for g in groups if g['comparable']]
    if tasks and sum(r.get('first_pass') is not None for r in tasks)*5<len(tasks)*4:
        trend='Limited first-pass coverage'
    elif not matched:
        trend='Awaiting matched outcomes'
    elif any(g['investigate'] for g in matched):
        trend='Review flagged changes'
    else:
        trend='No measured decline'
    return dict(tasks=len(tasks),measured=sum(measured(r) for r in tasks),
        correct=sum(r.get('correct')==1 for r in tasks),checked=sum(r.get('correct') is not None for r in tasks),
        first=sum(r.get('first_pass')==1 for r in tasks),firstChecked=sum(r.get('first_pass') is not None for r in tasks),
        rework=sum(r.get('redo') or 0 for r in tasks),redoSamples=sum(r.get('redo') is not None for r in tasks),
        tokens=sum(r.get('tokens') or 0 for r in tasks),tokenSamples=sum(r.get('tokens') is not None for r in tasks),
        openReviews=len(peer_summary(tasks)),reviews=sum(bool(r.get('reviewer')) for r in tasks),
        evidence=dict(collections.Counter(r.get('verification','unspecified') for r in tasks)),
        avoided=sum(r.get('avoided')==1 for r in tasks),trend=trend)


def mastery_data(db,project,selected,rows,mode):
    states=lessons(rows)
    queue=academy_queue(db,project,selected,rows)
    limits=budget(db,project)
    limits['queued']=sum(bool(item['due'] and item['level']) for item in queue.values())
    roles=[]
    since=(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(hours=24)).isoformat()
    latest=dict(db.execute('SELECT role,MAX(at) FROM practical_results WHERE project=? GROUP BY role',(project,)))
    for role in selected:
        local=[r for r in rows if r['role']==role and r.get('trigger') and r['scope']!='personal']
        tasks=[r for r in local if r['trigger']=='task']
        recent=[dict(task=r['task'],day=datetime.datetime.fromisoformat(r['recorded']).astimezone().date().isoformat(),
                     status={1:'Correct',0:'Needs Work'}.get(r.get('correct'),'Unverified')) for r in tasks[-4:][::-1]]
        last=latest.get(role,'')
        due=(last<since and any(r['recorded']>last and
             (r['trigger'] in ('correction','repeat','failure') or r['trigger']=='task' and training_issue(r)) for r in local))
        q=queue[role]
        status=('Queued' if q['level'] else 'Available') if q['due'] else (
                'Passed' if q['last'] and q['last']['passed'] else 'Review Needed')
        roles.append(dict(key=role,name=TITLES[role],icon=ROLE_ICON[role],responsibility=RESPONSIBILITY[role],
            practice=PRACTICE[role],toolkit=TOOLKITS[role],lessons=sum(owner==role and val['stage']!='retired'
                for (owner,_),val in states.items()),skills=skill_stats(local)[:12],
            skillPerformance=skill_performance(db,project,role,tasks),
            competencies=competencies(db,project,role,tasks)[:12],recent=recent,practiceStatus=status,
            focus=(q['focus'] or '').replace('-',' ').title(),issues=sum(setback(t) for t in tasks[-10:]),
            coach=adaptive_coach(role,local),exercise=EXERCISES[role],practicalDue=due,scores=role_metrics(role,tasks),
            coverage=coverage(tasks),**measurement(tasks)))
    tasks=[r for r in rows if r['role'] in selected and r.get('trigger')=='task' and r['scope']!='personal']
    opened=collections.Counter(json.loads(raw)['role'] for raw, in db.execute(
        'SELECT spec FROM assignments WHERE project=? AND closed IS NULL',(project,)))
    return dict(roles=roles,impact=delegation.impact(tasks),delegation=delegation.metrics_for(rows),comparison=delegation.comparison(tasks),
                recovered=sum(r.get('first_pass')==0 and r.get('correct')==1 for r in tasks),project=Path.cwd().resolve().name,opened=opened,
                skillHealth=skill_health(db,project,selected,tasks),insights=[x for role in selected for x in skill_signals(role,tasks)]+collective(tasks),
                activity=tasks[-50:][::-1],days=ledger_snapshot(tasks)['days'],day=datetime.date.today().isoformat(),library=library_counts(db,project,mode),
                budget=limits,practical=practical_counts(db,project,list(selected)))


def save_dashboard(path,data):
    marker=b'\n<!-- thoth-mastery-v1 '
    try:
        old=small(path,2*1024*1024)
        body,sep,tail=old.rpartition(marker)
        check(sep and tail==hashlib.sha256(body).hexdigest().encode()+b' -->\n','Edited dashboard')
    except FileNotFoundError:
        old=None
    body=dashboard(data).encode('utf8')
    output=body+marker+hashlib.sha256(body).hexdigest().encode()+b' -->\n'
    check(len(output)<=2*1024*1024,'Dashboard too large')
    write_view(path,output,old)


def preference_candidates(rows):
    # Suggest a question only. No text, votes or cross-project access.
    topics=collections.Counter(r['preference'] for r in rows if r.get('preference') and r['scope']!='personal'
                               and r['trigger'] in ('correction','approval'))
    return sorted(k for k,n in topics.items() if n>=2)


# Library of Thoth. Public methods and private reading material stay separate.
TOOLKITS = _STATIC['TOOLKITS']

LIBRARY_WISDOM = [
    'Check current authority and scope before reusing a lesson. Private notes are context and grant no permissions.',
    'Test a nearby exception before generalizing a successful fix.',
    'Keep private evidence local. Share only approved, generalized findings.',
]


def library_init(db):
    db.execute('CREATE TABLE IF NOT EXISTS library_settings(project TEXT PRIMARY KEY, state TEXT NOT NULL)')
    db.execute("""CREATE TABLE IF NOT EXISTS library_notes(
        shelf TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL, at TEXT NOT NULL,
        role TEXT, task TEXT, body TEXT, approval TEXT NOT NULL,
        PRIMARY KEY(shelf,name,revision))""")


def library_label(value):
    if not re.fullmatch(r'[a-zA-Z0-9._-]{1,64}',value):
        raise argparse.ArgumentTypeError('Expected a short Library identifier')
    return value


def library_parser(sub,role_option):
    p=sub.add_parser('brief',allow_abbrev=False)
    role_option(p,required=True)
    p.add_argument('--task',type=library_label,required=True)
    commands=sub.add_parser('library',allow_abbrev=False).add_subparsers(dest='operation',required=True)
    for verb in ('on','off','status','put','revoke','history'):
        p=commands.add_parser(verb,allow_abbrev=False)
        if verb in ('on','off','status'):
            continue
        p.add_argument('--scope',choices=('project','personal'),required=True)
        p.add_argument('--key',type=library_label,required=True)
        if verb=='put':
            role_option(p)
            p.add_argument('--task',type=library_label)
        if verb!='history':
            p.add_argument('--approve')


def library_enabled(db,project):
    row=db.execute('SELECT state FROM library_settings WHERE project=?',(project,)).fetchone()
    return row is None or row[0]=='on'


# Resolve the current revision before filtering for eligibility. Retargeting or
# revoking a note must never expose the previous text through an older match.
_LIBRARY_ACTIVE=""" FROM library_notes n WHERE shelf=? AND body IS NOT NULL
    AND revision=(SELECT MAX(revision) FROM library_notes WHERE shelf=n.shelf AND name=n.name)"""


def library_counts(db,project,mode):
    enabled=library_enabled(db,project)
    def count(shelf):
        return db.execute('SELECT count(*)'+_LIBRARY_ACTIVE,(shelf,)).fetchone()[0]
    return dict(personal=count('personal') if enabled and mode!='isolated' else None,
                project=count(project) if enabled else 0,shared=len(LIBRARY_WISDOM) if enabled else 0)


def library_input():
    raw=sys.stdin.buffer.read(4097)
    check(len(raw)<=4096,'Library input exceeds 4096 bytes')
    try:
        # Preserve duplicate keys so a second text field cannot override a preview.
        pairs=json.loads(raw.decode('utf-8'),object_pairs_hook=tuple)
    except (ValueError,RecursionError):
        raise ValueError('Expected UTF-8 Library JSON') from None
    check(type(pairs) is tuple and len(pairs)==1 and pairs[0][0]=='text',
          'Expected one Library text field')
    text=pairs[0][1]
    check(isinstance(text,str) and 1<=len(text)<=240 and text==text.strip() and text.isprintable(),
          'Expected a single printable line of 1 to 240 characters')
    return text


def library_action(db,project,mode,args):
    verb='brief' if args.command=='brief' else args.operation
    if verb in ('on','off'):
        db.execute('INSERT OR REPLACE INTO library_settings VALUES(?,?)',(project,verb))
    enabled=library_enabled(db,project)
    if verb in ('status','on','off'):
        return dict(enabled=enabled,counts=library_counts(db,project,mode))
    if verb=='brief':
        return library_brief(db,project,mode,args.role,args.task) if enabled else dict(enabled=False)
    check(enabled,'Library is disabled in this project')
    check(args.scope!='personal' or mode!='isolated','Personal Library access is disabled in isolated projects')
    shelf='personal' if args.scope=='personal' else project
    key=args.key
    prior=db.execute("""SELECT revision,body IS NOT NULL,approval FROM library_notes
        WHERE shelf=? AND name=? ORDER BY revision DESC LIMIT 1""",(shelf,key)).fetchone()
    if verb=='history':
        changes=db.execute("""SELECT revision,at,body IS NULL,role,task FROM library_notes
            WHERE shelf=? AND name=? ORDER BY revision DESC LIMIT 20""",(shelf,key))
        return dict(scope=args.scope,key=key,history=[
            dict(revision=n,at=at,revoked=bool(deleted),role=role,task=task)
            for n,at,deleted,role,task in changes])
    check(verb=='put' or (verb=='revoke' and prior and prior[1]),'No active Library entry')
    text=library_input() if verb=='put' else None
    role=getattr(args,'role',None)
    task=getattr(args,'task',None)
    revision=prior[0]+1 if prior else 1
    meta=dict(operation=verb,scope=args.scope,key=key,revision=revision,role=role,task=task,
              crossProject=args.scope=='personal')
    approval=digest(['library-v1',project,meta,text,prior])
    if args.approve is None:
        return dict(meta,saved=False,digest=approval)
    check(args.approve==approval,'Library approval does not match the current preview')
    db.execute('INSERT INTO library_notes VALUES(?,?,?,?,?,?,?,?)',
               (shelf,key,revision,now(),role,task,text,approval))
    return dict(meta,saved=True)


def library_brief(db,project,mode,role,task):
    def notes(shelf):
        found=db.execute('SELECT name,revision,body'+_LIBRARY_ACTIVE+"""
            AND (role IS NULL OR role=?) AND (task IS NULL OR task=?)
            ORDER BY (role IS NOT NULL)+(task IS NOT NULL) DESC, n.rowid DESC LIMIT 3""",
            (shelf,role,task))
        return [dict(key=key,revision=n,text=text) for key,n,text in found]

    # Resolve retirement and corrections across tasks before matching the task.
    rows=[r for r in observations(db,project) if r['role']==role and r.get('scope')!='personal']
    states=lessons(rows)
    related=[r for r in rows if r['task']==task and r.get('scope')!='task']
    validated=[]
    setbacks=[]
    retros=[]
    for row in reversed(related):
        state=states.get((role,row.get('lesson')),{})
        if state.get('stage')=='retired':
            continue
        if len(validated)<2 and state.get('event')==row['id'] and state['stage'] in ('validated','established'):
            validated.append(dict(id=row['lesson'],stage=state['stage'],event=row['id'],evidence=row['evidence']))
        if not row.get('trigger'):
            continue
        failed=setback(row)
        if (failed and not setbacks) or (not retros and row['trigger'] in ('goal','milestone','release')):
            data=db.execute('SELECT data FROM cpd WHERE project=? AND event=?',(project,row['id'])).fetchone()
            review=json.loads(data[0]) if data else {}
            if failed and not setbacks:
                setbacks.append(dict(event=row['id'],focus=weakness(row),evidence=row['evidence'],
                                     check=review.get('checkNext') or TOOLKITS[role][2]))
            summary=review.get('retrospective',{}).get('roles',{}).get(role)
            if summary and not retros:
                retros.append(dict(event=row['id'],window='role across milestone',tasks=summary['tasks'],
                                   setbacks=summary['setbacks'],verified=summary['verified']))
        if len(validated)==2 and setbacks and retros:
            break

    personal=[] if mode=='isolated' else notes('personal')
    local=notes(project)
    skills=sorted(skill_stats(related),key=lambda s:(-s['checked'],-s['uses'],s['name']))[:3]
    responsibility,tools,verification=TOOLKITS[role]
    result=dict(enabled=True,role=TITLES[role],task=task,limited=False,competency=COMPETENCY[role],
                answers=dict(responsibility=responsibility,tools=tools,verification=verification,
                    experience=('Check current guidance for the cited lesson before reuse.' if validated else
                                'No matching validated lesson. Check the current project contract.'),
                    preferences=('Verify each note against current instructions.' if personal or local else
                                 'No matching approved notes available.')),
                shared=LIBRARY_WISDOM[:1],personal=[],project=[],skills=[],lessons=[],setbacks=[],retrospective=[])
    # Never truncate a note, command, or exception. Leave room for the CLI line ending.
    groups=dict(project=local,personal=personal,lessons=validated,setbacks=setbacks,
                skills=skills,retrospective=retros,shared=LIBRARY_WISDOM[1:])
    for i in range(3):
        for field,items in groups.items():
            if i>=len(items):
                continue
            result[field].append(items[i])
            if len(encode(result).encode('utf-8'))>2450:
                result[field].pop()
                result['limited']=True
    return result


# Offline work samples. Only local grading outcomes enter the journal.
EXERCISES = dict(zip(ROLES, (
    'Dependency Handoff', 'Patch Semantics', 'Responsive Layout', 'Interval Reconciliation',
    'Quickstart Repair', 'Release Evidence', 'Boundary Regression', 'Source Reconciliation',
    'Scoped Recall', 'Access Review', 'Matched Outcomes'), strict=True))
COMPETENCY = {role:title.lower().replace(' ','-') for role,title in EXERCISES.items()}


def practical_init(db):
    db.execute("""CREATE TABLE IF NOT EXISTS practical_results(
        project TEXT, role TEXT, ticket TEXT, at TEXT, checks INTEGER,
        PRIMARY KEY(project,role,ticket))""")


def practical_parser(sub,role_option):
    p=sub.add_parser('practical',allow_abbrev=False)
    role_option(p,required=True)
    p.add_argument('--ticket',type=bounded)
    p.add_argument('--submit',action='store_true')


def _work_sample(role,n,i):
    # Same contract, a counterexample, then a changed input. Compute the
    # artifact from each fixture without executing any proposed content.
    edge,changed=i==1,i==2
    if role=='chief':
        completed=[] if edge else ['build']
        jobs={'check':['build'],'notes':[],'ship':['check','notes']}
        if changed:
            completed+=['notes','check']
        return ('Return the sorted list of unfinished job IDs with all dependencies complete.',
                dict(jobs=jobs,complete=completed),
                sorted(k for k,deps in jobs.items() if k not in completed and set(deps)<=set(completed)))
    if role=='architect':
        old={'limit':n,'enabled':True}
        patch={'limit':None} if edge else {'enabled':False}
        if changed:
            patch={'limit':0}
        return ('Return the merged settings object. Null deletes a key. Preserve omitted keys and literal zero or false.',
                dict(old=old,patch=patch),{k:v for k,v in (old|patch).items() if v is not None})
    if role=='designer':
        width=2*n+8+24+(-1 if edge else n+8 if changed else 0)
        columns=(width-24+8)//(n+8)
        return ('Use 12px outer padding on each side and 8px gaps. Return integer columns and rows for five equal cards at maximum fit.',
                dict(viewport=width,card=n),dict(columns=columns,rows=(5+columns-1)//columns))
    if role=='developer':
        points=[n-1,n,n+1,n+1,n+2]
        start,end=(n,n if edge else n+2) if not changed else (n+1,n+3)
        return ('Return the list of timestamps in [start,end), preserving order and duplicates.',
                dict(start=start,end=end,points=points),[x for x in points if start<=x<end])
    if role=='documentation':
        commands=['scan','publish'] if not changed else ['scan','release']
        links=['install','usage'] if not edge else ['install']
        return ('Return corrected Markdown lines in order as a list. Drop missing anchors and replace the obsolete deploy command with the last supported command.',
                dict(commands=commands,anchors=links,draft=['[Guide](#usage)','`deploy`']),
                (['[Guide](#usage)'] if 'usage' in links else [])+['`'+commands[-1]+'`'])
    if role=='gatekeeper':
        required=['build','test']+(['rollback'] if changed else [])
        runs={'build':n,'test':n-1 if edge else n}
        return ('Return the sorted list of required checks missing a result for this revision.',
                dict(revision=n,required=required,runs=runs),sorted(k for k in required if runs.get(k)!=n))
    if role=='qa':
        high=n+2 if changed else n
        inclusive=edge
        return ('Return three [input,expectedBoolean] assertions in ascending order at the limit and its immediate integer neighbors. Accept values below the limit. Equality depends on inclusive.',
                dict(limit=high,inclusive=inclusive),[[x,x<high or (inclusive and x==high)] for x in range(high-1,high+2)])
    if role=='researcher':
        refs=[['draft',n+2,99,False],['manual',n,25 if changed else 20,True],['errata',n+1,30,not edge]]
        date=n if changed else n+2
        return ('Sources are [id,date,value,official]. Return [id,value] from the latest official source available by the cutoff.',
                dict(cutoff=date,sources=refs),
                next([k,v] for k,t,v,ok in reversed(sorted(refs,key=lambda x:x[1])) if ok and t<=date))
    if role=='scribe':
        lessons=[['old','map',False],['new','map',True],['api','service',True]]
        scope='other' if edge else 'service' if changed else 'map'
        return ('Lessons are [id,scope,active]. Return the list of active lesson IDs matching the requested scope.',
                dict(scope=scope,lessons=lessons),[k for k,s,active in lessons if s==scope and active])
    if role=='security':
        records=[{'owner':n,'label':'draft','private':1},{'owner':n+1,'label':'final','private':2}]
        actor=n+2 if edge else n+1 if changed else n
        return ('Return a list of objects containing only label for records owned by actor.',
                dict(actor=actor,records=records),[dict(label=r['label']) for r in records if r['owner']==actor])
    check(role=='sage','Unknown exercise')
    rows=[['a',1],['b',0],['a',None],['a',0]]
    model='unknown' if edge else 'b' if changed else 'a'
    values=[v for m,v in rows if m==model and v is not None]
    return ('Rows are [model,correct]. Return [successes,measured] for the selected model. Exclude missing scores.',
            dict(model=model,rows=rows),[sum(values),len(values)])


# Only static practice topics can leave the local coaching projection.
TRAINING_TOPICS={
    'missing-test': 'Reproduce the defect and run a nearby valid control.',
    'missed-recall': 'Find the active lesson before starting and check its scope.',
    'inconsistent-design': 'Compare the disputed behavior with the production reference.',
    'stale-source': 'Verify the current version and reject the superseded example.',
    'conflicting-rules': 'Identify which authority governs the exception.',
    'repeat-error': 'Repeat the failed check before handoff and verify a changed input.',
    'unclear-owner': 'Name one owner for the missing check and confirm the handoff.',
    'slow-review': 'Run the deciding check first and measure review time.',
    'excess-context': 'Keep only the deciding rule and its exception in the brief.',
    'judgment': 'Test the deciding assumption against a counterexample.',
    'adaptability': 'Change one condition and recalculate the expected result.',
    'collaboration': 'Ask the recipient to verify the handoff against the requirement.',
}
TRAINING_SIGNALS={
    'missed-recall':'missed-lesson missed-decisions missed-requirements',
    'stale-source':'sources-accurate stale-items obsolete-memories recall-accurate accurate',
    'inconsistent-design':'consistent design',
    'collaboration':'handoff unnecessary-delegations',
    'repeat-error':'recurrence-reduced',
    'missing-test':'defect regressions escaped missed-risks',
}


def training_issue(row):
    bad=list(row.get('causes',[]))
    for key,_,kind in ROLE_INDICATORS[row['role']]:
        value=row.get('indicators',{}).get(key)
        if value is None or key in ('defects','valid-findings','coaching-tokens'):
            continue
        if (kind=='flag' and value==0) or (kind=='count' and value>0):
            bad.append(key)
    if not (bad or setback(row) or row.get('review_result')=='fail'):
        return ''
    return weakness(row) or next((topic for topic,keys in TRAINING_SIGNALS.items()
                                  if set(keys.split()).intersection(bad)),
                                 'repeat-error' if row.get('repeat') or row['trigger']=='repeat' else 'judgment')


def adaptive_coach(role,tasks):
    local=[r for r in tasks if r.get('role')==role and r.get('scope') not in ('personal','task')
           and r.get('trigger') in ('task','failure','repeat','correction','approval')]
    retired={r.get('lesson') for r in local if r.get('stage')=='retired'}
    groups=collections.defaultdict(list)
    for i,r in enumerate(local):
        if r['trigger']=='task':
            issue=training_issue(r)
            if issue or r.get('correct')==1:
                groups[r.get('competency','unclassified')].append((i,issue))
    # Rank recent miss rates with one success and one failure as smoothing.
    candidates=[]
    for name,events in groups.items():
        recent=events[-10:]
        misses=[e for e in recent if e[1]]
        if misses:
            n,total=len(misses),len(recent)
            candidates.append(((n+1)/(total+2),misses[-1][0],name,n,total,misses[-1][1]))
    trend='Awaiting a matched follow-up.'
    review=''
    if candidates:
        _,index,name,n,total,focus=max(candidates)
    else:
        index=next((i for i in reversed(range(len(local))) if local[i]['trigger'] in
                    ('correction','failure','repeat')),-1)
        name,n,total='unclassified',0,0
        focus=training_issue(local[index]) if index>=0 else ''
    if not focus:
        trend='No recent setback identified.'
    if focus:
        prior=local[index]
        lesson=prior.get('lesson')
        if focus=='stale-source' or prior.get('diagnosis')=='outdated':
            review='Check for stale guidance against the current source with its owner.'
        elif focus=='conflicting-rules' or prior.get('diagnosis')=='conflict':
            review='Ask the owner to resolve the conflicting rules and test both scopes.'
        if lesson and lesson in retired:
            trend='Lesson retired. Check the replacement before reuse.'
        elif lesson and known_identifier(prior.get('model')):
            matches=[r for r in local if (r['trigger']=='task' or r is prior) and r.get('lesson')==lesson
                     and r.get('model')==prior['model'] and r.get('task')==prior.get('task')
                     and r.get('competency',COMPETENCY[role])==prior.get('competency',COMPETENCY[role]) and r.get('evidence')]
            missed=set()
            for r in matches:
                issue=training_issue(r)
                if issue==focus:
                    if missed and r['evidence'] not in missed:
                        trend='The same issue recurred.'
                        if r.get('used_prior'):
                            trend='Recurrence after lesson use.'
                            review=review or 'Check whether the lesson helps. Compare a revised example with a control before adoption.'
                    missed.add(r['evidence'])
                elif (missed and not issue and r['evidence'] not in missed and r.get('used_prior')
                      and r.get('correct')==r.get('first_pass')==1 and r.get('level') in ('validated','adapted')):
                    trend='Reported transfer.' if r['level']=='adapted' else 'Validated reuse.'
    exercise=('changed' if focus in ('adaptability','stale-source','repeat-error') else
              'exception' if focus else 'normal')
    return dict(focus=focus,competency=name,failures=n,samples=total,advice=TRAINING_TOPICS.get(focus,PRACTICE[role]),
                exercise=exercise,trend=trend,review=review)


def training_cases(role,n,coach):
    cases={key:_work_sample(role,n,i) for i,key in enumerate(('normal','exception','changed'))}
    if coach and coach['focus']:
        target=coach['exercise']
        _,inputs,answer=cases[target]
        candidate=cases['normal'][2] if n%2 else answer
        cases[target]=('',dict(inputs=inputs,proposal=candidate),dict(result=answer,valid=candidate==answer))
        text,data,expected=cases['normal']
        text+=f" For {target} only, use inputs and return an object with result and valid (whether proposal matches the result)."
        text+=' Practice focus - '+coach['focus'].replace('-',' ')+'.'
        cases['normal']=(text,data,expected)
    return cases


METHOD_RELEASE='2026.1230.2'


# Public catalog names identify methods, never evidence of activation. @1 is
# the revision of our bundled procedure, not the version of an outside tool.
def _kit(preferred, optional, candidate):
    return dict(preferred=preferred.split(), optional=optional.split(), experimental=candidate.split())


SKILL_KITS = {
    'chief': _kit('thoth-goal thoth-plan thoth-review', 'context-engineering', 'owner-receipts'),
    'architect': _kit('thoth-plan', 'api-and-interface-design deprecation-and-migration', 'caller-comparison l2-design-challenge'),
    'researcher': _kit('thoth-discover', 'source-driven-development microsoft-docs openai-docs', 'source-crosscheck'),
    'designer': _kit('thoth-review', 'frontend-ui-engineering playwright web-design-guidelines', 'interaction-review l2-visual-fidelity'),
    'developer': _kit('thoth-goal', 'test-driven-development debugging-and-error-recovery', 'l2-invariant-check'),
    'qa': _kit('thoth-review', 'playwright code-review-and-quality', 'l2-invariant-check l2-regression-hunter'),
    'security': _kit('thoth-review', 'security-and-hardening', 'denial-control'),
    'documentation': _kit('thoth-humanize', 'documentation-and-adrs lance-writing', 'reader-intent'),
    'gatekeeper': _kit('thoth-review', 'shipping-and-launch thoth-sync thoth-doctor', 'artifact-rehearsal'),
    'scribe': _kit('thoth-recall thoth-learn', 'context-engineering', 'l2-recall-check'),
    'sage': _kit('thoth-sage', 'skill-creator', 'l2-skill-trial'),
}


def skill_tables(db):
    skill_schema(db)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS skill_invocations(
            project TEXT, assignment TEXT, name TEXT, source TEXT, fingerprint TEXT,
            PRIMARY KEY(project,assignment,name));
        CREATE TABLE IF NOT EXISTS seen_activations(event TEXT PRIMARY KEY, assignment TEXT);
        CREATE TABLE IF NOT EXISTS skill_adapter(project TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS skill_receipts(
            project TEXT, assignment TEXT, name TEXT, receipt TEXT,
            PRIMARY KEY(project,assignment,name));
        CREATE TABLE IF NOT EXISTS skill_rounds(
            project TEXT, role TEXT, skill TEXT, ticket TEXT, at TEXT, data TEXT,
            PRIMARY KEY(project,ticket));
        CREATE TABLE IF NOT EXISTS skill_sessions(id TEXT PRIMARY KEY);
    """)


def use_method(db,project,selected,args):
    # Explicitly invoking a bundled method binds its verified text to the
    # assignment. Availability, a brief suggestion and a preview do nothing.
    row=db.execute('SELECT spec FROM assignments WHERE project=? AND id=? AND closed IS NULL',
                   (project,args.assignment)).fetchone()
    check(row,'Unknown or closed assignment')
    role=json.loads(row[0])['role']
    check(role in selected,'Role unavailable')
    card=method_card(role,args.skill)
    check(_skill_states(db,project,role).get(args.skill,(None,None,None))[2]!='retired','Method retired')
    fingerprint=digest([card['digest'],card['card']])
    remember_invocation(db,project,args.assignment,args.skill,'method',fingerprint)
    return dict(card,assignment=args.assignment,owner=TITLES[role],receipt=fingerprint)


def remember_invocation(db,project,assignment,name,source,fingerprint):
    key=(project,assignment,name)
    row=db.execute('SELECT source,fingerprint FROM skill_invocations WHERE project=? AND assignment=? AND name=?',key).fetchone()
    check(not row or row==(source,fingerprint),'Conflicting activation')
    db.execute('INSERT OR IGNORE INTO skill_invocations VALUES(?,?,?,?,?)',(*key,source,fingerprint))
    entry=dict(id=assignment,skill=[name+'=unknown'])
    if not db.execute('SELECT 1 FROM skill_receipts WHERE project=? AND assignment=? AND name=?',key).fetchone():
        merge_uses(db,project,entry,save=True)


def bound_invocation(db,project):
    # Optional adapter for minimized, completed host receipts. Never subscribe
    # to an exporter or parse generic event streams here.
    if not opted_in(db,project):
        return {}
    raw=sys.stdin.buffer.read(1025)
    check(len(raw)<=1024,'Oversized activation')
    event=json.loads(raw,object_pairs_hook=unique_fields)
    check(type(event)==dict and set(event)=={'session','thread','assignment','skill','event','completed'}
          and event['completed'] is True and all(type(event[k])==str for k in event if k!='completed')
          and re.fullmatch('[a-f0-9]{64}',event['event']),'Require a minimized completed receipt')
    key=channel(event['session'],event['thread'])
    opened=db.execute('SELECT id FROM assignments WHERE project=? AND channel=? AND closed IS NULL',
                      (project,key)).fetchall()
    if not key or opened!=[(event['assignment'],)]:
        return dict(attached=False)
    name=event['skill']
    check(skill_use(name+'=unknown')['name']==name and '@' in name and name.split('@')[1].lower() not in
          ('unknown','latest','auto') and not name.lower().startswith('l2-') and name.split('@')[0].lower() not in _CARDS,
          'Require a verified external skill revision')
    marker=digest(['activation',event['event']])
    previous=db.execute('SELECT assignment FROM seen_activations WHERE event=?',(marker,)).fetchone()
    owner=digest([project,opened[0][0],name])
    check(not previous or previous==(owner,),'Activation belongs to another assignment')
    db.execute('INSERT OR IGNORE INTO seen_activations VALUES(?,?)',(marker,owner))
    remember_invocation(db,project,opened[0][0],name,'adapter',owner)
    return dict(attached=True,replayed=bool(previous))


def merge_uses(db,project,entry,save=False):
    # Receipts are assignment-bound. Retry safely and reject conflicting
    # versions of a receipt rather than counting a second invocation.
    key=(project,entry['id'])
    prior=dict(db.execute('SELECT name,receipt FROM skill_receipts WHERE project=? AND assignment=? ORDER BY rowid',key))
    supplied=entry.get('skill') or []
    incoming={skill_use(raw)['name']:raw for raw in supplied}
    check(len(incoming)==len(supplied),'Duplicate skill use')
    if entry.get('no_skills'):
        incoming['-']=''
    sources=dict(db.execute('SELECT name,source FROM skill_invocations WHERE project=? AND assignment=?',key))
    for name,raw in incoming.items():
        check(name not in prior or prior[name]==raw or (name in sources and prior[name]==name+'=unknown'),
              'Skill receipt conflict')
    merged={**prior,**incoming}
    check(len(merged)<=8 and ('-' not in merged or len(merged)==1),'Conflicting or excessive skill evidence')
    if save:
        check(incoming,'Supply a skill or verified nonuse')
        db.executemany('INSERT OR REPLACE INTO skill_receipts VALUES(?,?,?,?)',
                       [(*key,name,raw) for name,raw in incoming.items()])
    if '-' in merged:
        entry['no_skills']=True
    elif merged:
        entry['skill']=list(merged.values())


# Short, versioned adaptations, with a trigger, a control and evidence.
# These are reviewed text, never extracted instructions from an installed plugin.
_CARDS={
    'owner-receipts':'For delegated tasks credit actual owners. Check receipts and retries. Leave missing use unknown.',
    'caller-comparison':'For contract changes compare two designs with old and new callers. Verify stored data, rollback and unchanged readers.',
    'source-crosscheck':'For disputed claims compare primary versions, scope and date. Report conflicts. Avoid unsupported platform assumptions.',
    'interaction-review':'For changed controls follow the reference. Test focus and recovery at two widths. Keep unaffected behavior stable.',
    'l2-invariant-check':'For deterministic rules derive a property independently. Cover boundaries, preserve a normal example and reject a damaged control.',
    'denial-control':'For permission changes check allowed and denied cases in synthetic fixtures. Verify storage and redacted logs. Preserve required audit effects.',
    'reader-intent':'For confusing guidance choose the reader and task. Separate steps from reference. Retest the example without hints.',
    'artifact-rehearsal':'For releases match approvals to the artifact. Test clean setup, upgrade and recovery. Preserve private history and opt-outs.',
    'l2-recall-check':'For recall changes verify a fresh reader applies the current rule and valid exception before editing. Require sources. Abstain if unknown.',
    'l2-skill-trial':'For recurring misses vary one method. Repeat matched work. Include costs and controls. Stop on regressions or missing evidence.',
    'l2-design-challenge':'For competing contracts compare adapters and versioning with the same callers. Preserve missing versus zero and test rollback. Skip trivial choices.',
    'l2-visual-fidelity':'For visual changes match reference state. Compare landmarks at two widths and a wrap boundary. Verify focus and overflow. Flag untested devices.',
    'l2-regression-hunter':'For a regression derive expected results independently. Check both endpoints, one excluded case and a neighbor. Reject faulty versions and retest the fix.',
}


def method_card(role,name):
    base=name.partition('@')[0]
    check(base in SKILL_KITS[role]['experimental'] and name==base+'@1','Unknown role or method revision')
    file=(base if base.startswith('l2-') else 'specialist-methods')+'.md'
    root=Path(__file__).resolve().parents[2]
    folder=root/'thoth-goal'/'references'
    plain(folder.parent)
    plain(folder)
    raw=small(folder/file,16384).replace(b'\r\n',b'\n')
    revision=hashlib.sha256(raw).hexdigest()
    check(revision==_STATIC['sources'][file],'Unverified method source')
    text=raw.decode()
    if file=='specialist-methods.md':
        text=text.split('## '+TITLES[role]+'\n',1)[1].split('\n## ')[0]
    card=_CARDS[base]
    check(0<len(card.split())<len(text.split()),'Review method length')
    return dict(skill=name,card=card,source=file,digest=revision,words=len(card.split()),fullWords=len(text.split()),
                use='Pilot only. Keep the full procedure for exceptions and acceptance.')


def skill_health(db,project,selected,rows):
    issues=[]
    checks=0
    for role in selected:
        names=SKILL_KITS[role]
        seen=set()
        for group,items in names.items():
            for base in items:
                checks+=1
                if base in seen:
                    issues.append([role,base,'Duplicate selection'])
                seen.add(base)
                if group=='experimental':
                    try:
                        method_card(role,base+'@1')
                    except (ValueError,KeyError,IndexError,OSError):
                        issues.append([role,base,'Missing or modified procedure'])
                elif base.startswith('thoth-'):
                    try:
                        path=Path(__file__).resolve().parents[2]/base
                        plain(path)
                        text=small(path/'SKILL.md').decode()
                        check('name: '+base in text,'Unexpected identity')
                    except (ValueError,OSError):
                        issues.append([role,base,'Verify workflow entrypoint'])
        local=[r for r in rows if r['role']==role and r.get('scope') not in ('personal','task') and r.get('trigger')=='task']
        for name,flags in _skill_flags(local).items():
            issues.append([role,name,', '.join(sorted(flags))])
        versions={}
        for row in local:
            for item in row.get('skill',[]):
                base,_,version=item['name'].partition('@')
                if version and row.get('recorded'):
                    versions[base]=row['recorded']
        for base,last in versions.items():
            if datetime.datetime.fromisoformat(last)<datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=90):
                issues.append([role,base,'Recheck revision before reuse'])
        if local and all(not r.get('skill') and not r.get('no_skills') for r in local[-5:]):
            issues.append([role,'receipts','Unreported use'])
    try:
        method_cases()
    except (ValueError,OSError):
        issues.append(['sage','methods','Verify practice fixtures'])
    return dict(checks=checks,issues=issues[:32],count=len(issues),external='Check providers and dependencies before use. Activation unknown.')


_CONTEXT={
    'migration':'deprecation-and-migration l2-design-challenge thoth-plan',
    'api':'api-and-interface-design l2-design-challenge openai-docs',
    'design':'l2-visual-fidelity frontend-ui-engineering web-design-guidelines',
    'web':'playwright l2-visual-fidelity web-design-guidelines',
    'testing':'test-driven-development l2-invariant-check playwright',
    'regression':'l2-regression-hunter debugging-and-error-recovery playwright',
    'microsoft':'microsoft-docs deprecation-and-migration',
    'openai':'openai-docs',
    'release':'thoth-sync shipping-and-launch thoth-review',
    'diagnosis':'thoth-doctor debugging-and-error-recovery l2-regression-hunter',
    'documentation':'documentation-and-adrs lance-writing',
}
_STACKS=('web','api','microsoft','openai','other')


def toolkit(db,project,role,tasks,task='',risk='standard',stack=None):
    view=skill_performance(db,project,role,tasks)
    retired=[i['name'] for i in view['items'] if i['state']=='retired']
    hold={i['name'] for i in view['items'] if i['review']=='Review'}
    kit=SKILL_KITS[role]
    hints=re.split('[._-]',task.lower())+[stack]
    hints=[{'ui':'design','visual':'design','bug':'regression','fix':'regression','migrate':'migration',
            'browser':'web','test':'testing','incident':'diagnosis','docs':'documentation'}.get(h,h) for h in hints]
    wanted=[word for h in hints for word in _CONTEXT.get(h,'').split()]
    if risk=='high':
        wanted.extend(['thoth-review','code-review-and-quality','security-and-hardening','l2-regression-hunter'])
    recent=[r for r in tasks if r.get('task')==task and r.get('risk')==risk and r.get('role')==role
            and r.get('trigger')=='task' and r.get('scope') not in ('personal','task')][-10:]
    history=collections.Counter()
    for row in recent:
        for item in row.get('skill',[]):
            history[item['name']]+={'helped':1,'hindered':-2}.get(item['outcome'],0)
    def priority(n):
        base=n.partition('@')[0]
        return (wanted.index(base) if base in wanted else len(wanted),-history[n])
    def valid(n):
        return n not in hold and n not in retired
    def intact(n):
        try:
            method_card(role,n)
            return True
        except (ValueError,KeyError,IndexError,OSError):
            return False
    approved=[i['name'] for i in view['items'] if i['review']=='Graduated' and intact(i['name'])]
    pilots=[n+'@1' for n in kit['experimental'] if valid(n+'@1') and n+'@1' not in approved and intact(n+'@1')]
    optional=[n for n in kit['optional'] if valid(n) and
              not any(s.startswith(n+'@') for s in set(retired)|hold)]
    return dict(preferred=sorted(kit['preferred'],key=priority),optional=sorted(optional,key=priority),
                recommended=sorted(approved,key=priority),experimental=sorted(pilots,key=priority),retired=retired)


def usage_counts(tasks):
    # Additive, anonymous groups only. Keep the full bundle and its ratings local.
    totals=collections.Counter()
    for r in tasks:
        group='used' if r.get('skill') else 'none' if r.get('no_skills') else 'unknown'
        totals['usage.'+group]+=1
        if group=='unknown':
            continue
        totals['usage.bundles']+=len(r.get('skill') or [])>1
        for metric,field,count in [('first_pass','firstPass','firstChecked'),('correct','correct','correctChecked'),
                                   ('tokens','tokens','tokenSamples'),('redo','redo','redoSamples'),
                                   ('seconds','seconds','secondSamples')]:
            if r.get(metric) is not None:
                totals[group+'.'+field]+=r[metric]
                totals[group+'.'+count]+=1
    return totals


def combined_usage(totals):
    items=[]
    for group,name in [('used','With Skills'),('none','Without Skills')]:
        if totals['usage.'+group]:
            item=dict(name=name,uses=totals['usage.'+group],checked=0,success=0,hindered=0,neutral=0)
            for field in 'firstPass firstChecked correct correctChecked tokens tokenSamples redo redoSamples seconds secondSamples'.split():
                item[field]=totals[group+'.'+field]
            items.append(item)
    used,none=totals['usage.used'],totals['usage.none']
    # An older rollup has no usage counts. Preserve its tasks as unknown.
    return dict(coverage=dict(tasks=totals['tasks'],used=used,none=none,unknown=totals['tasks']-used-none,
                              bundles=totals['usage.bundles']),items=items)


def skill_schema(db):
    db.execute("""CREATE TABLE IF NOT EXISTS skill_reviews(
        project TEXT,role TEXT,skill TEXT,at TEXT,reviewer TEXT,evidence TEXT,
        decision TEXT,prior TEXT,state TEXT,PRIMARY KEY(project,evidence))""")


def _skill_batches(tasks):
    groups=collections.defaultdict(lambda:collections.defaultdict(list))
    for r in tasks:
        if r.get('trigger')!='task' or r.get('scope')=='personal' or r.get('role') not in TITLES:
            continue
        key=tuple(r.get(k) for k in ('role','task','risk','model','instruction_version','release'))
        key=(*key,r.get('stack','unspecified'))
        if not known_identifier(r.get('model')) or not all(v and v.lower() not in ('unknown','auto') for v in key):
            continue
        names=tuple(sorted(u['name'] for u in r.get('skill') or []))
        if bool(names)==bool(r.get('no_skills')):
            continue
        # Two revisions on one task cannot isolate the effect of either one.
        if len({name.partition('@')[0] for name in names})==len(names):
            groups[key][names].append(r)
    return groups


def _skill_pairs(batches):
    for bundle,rows in batches.items():
        if len(rows)<5:
            continue
        for i,name in enumerate(bundle):
            base=bundle[:i]+bundle[i+1:]
            control=batches.get(base,[])
            if len(control)>=5:
                yield name,base,bundle,control[-5:],rows[-5:]


def skill_comparisons(tasks):
    for (role,task,risk,model,guide,release,stack),batches in _skill_batches(tasks).items():
        label=f'{TITLES[role]} / {task} / {risk} / {model} / {guide} / {release}' + (f' / {stack}' if stack!='unspecified' else '')
        for _,base,bundle,a,b in _skill_pairs(batches):
            before=' + '.join(base) or 'none'
            after=' + '.join(bundle)
            yield 'Skill',role,f'{label} / {before} vs {after}',a,b


def _skill_flags(rows):
    flags=collections.defaultdict(set)
    ratings=collections.defaultdict(list)
    for r in rows:
        uses=r.get('skill') or []
        versions=collections.Counter(u['name'].partition('@')[0] for u in uses)
        for u in uses:
            name=u['name']
            if versions[name.partition('@')[0]]>1:
                flags[name].add('Conflicting')
            if u['outcome']!='unknown':
                ratings[name].append(u['outcome'])
    for name,v in ratings.items():
        if len(v)>=5:
            if 'helped' in v[-5:] and 'hindered' in v[-5:]:
                flags[name].add('Conflicting')
            if v[-5:]==['neutral']*5:
                flags[name].add('Redundant')
            if v[-5:].count('hindered')>=3:
                flags[name].add('Deteriorating')

    def compare(a,b,names,cost):
        for k in ('first_pass','correct','redo','seconds','tokens'):
            values=[r.get(k) for r in a+b]
            if None in values:
                continue
            left,right=sum(values[:5]),sum(values[5:])
            if k in ('seconds','tokens'):
                if cost and right>left and right*5>=left*6:
                    for name in names:
                        flags[name].add('Expensive')
            elif (right-left>=5 if k=='redo' else left>right):
                for name in names:
                    flags[name].add('Deteriorating')

    for batches in _skill_batches(rows).values():
        for name,_,_,a,b in _skill_pairs(batches):
            compare(a,b,[name],True)
        for bundle,batch in batches.items():
            if bundle and len(batch)>=10:
                compare(batch[-10:-5],batch[-5:],bundle,False)
    return flags


def _skill_states(db,project,role):
    return {name:(decision,prior,state) for name,decision,prior,state in db.execute(
        'SELECT skill,decision,prior,state FROM skill_reviews WHERE project=? AND role=? ORDER BY rowid',
        (project,role))}


def _skill_origin(role,name):
    return next((k for k,names in SKILL_KITS[role].items() if name.partition('@')[0] in names),'observed')


def _skill_eligible(trial):
    return trial['eligible'] and not trial['blocked'] and trial['rounds']>=2 and trial.get('tokens') is not None


def skill_performance(db,project,role,tasks):
    rows=[r for r in tasks if r.get('role')==role and r.get('trigger')=='task' and r.get('scope')!='personal']
    used=sum(bool(r.get('skill')) for r in rows)
    none=sum(bool(r.get('no_skills')) and not r.get('skill') for r in rows)
    totals=dict(tasks=len(rows),used=used,none=none,unknown=len(rows)-used-none,
                bundles=sum(len(r.get('skill') or [])>1 for r in rows))
    stats={s['name']:s for s in skill_stats(rows)}
    samples=collections.defaultdict(list)
    for r in rows:
        for u in r.get('skill') or []:
            samples[u['name']].append(r)
    trials=skill_trials(db,project,role)
    states=_skill_states(db,project,role)
    active={n.partition('@')[0] for n,(_,_,state) in states.items() if state=='graduated'}
    flags=_skill_flags(rows)
    items=[]
    for name in sorted(stats.keys()|trials.keys()|states.keys()):
        item=stats.get(name,dict(name=name,uses=0,checked=0,success=0,hindered=0,neutral=0,
                                 tokens=0,tokenSamples=0,firstPass=0,firstChecked=0))
        for key,count in (('correct','correctChecked'),('redo','redoSamples'),('seconds','secondSamples')):
            data=[r[key] for r in samples[name] if r.get(key) is not None]
            item[key],item[count]=sum(data),len(data)
        trial=trials.get(name,dict(rounds=0,wins=0,losses=0,ties=0,eligible=False,blocked=False,tokens=0))
        state=states[name][2] if name in states else _skill_origin(role,name)
        if state not in ('retired','graduated') and name.partition('@')[0] in active and _skill_eligible(trial):
            flags[name].add('Conflicting')
        if state=='retired':
            review='Retired'
        elif trial['blocked'] or flags[name] or (state=='graduated' and not _skill_eligible(trial)):
            review='Review'
        elif state=='graduated':
            review='Graduated'
        else:
            review='Eligible' if _skill_eligible(trial) else 'Hold'
        item.update(state=state,review=review,flags=sorted(flags[name]),trial=trial,
                    sources=dict(collections.Counter(u.get('source','reported') for row in samples[name]
                                                    for u in row['skill'] if u['name']==name)))
        items.append(item)
    return dict(coverage=totals,items=sorted(items,key=lambda s:(-s['uses'],s['name'])))


def skill_review(db,project,args):
    role,name,decision=args.role,args.skill,args.decision
    check(role in ROLES and args.reviewer in ROLES and args.reviewer!=role,'Require a different reviewer')
    check(decision in ('graduate','retire','reverse'),'Unknown skill decision')
    check(slug(args.evidence) and args.evidence.lower()!='unknown','Supply a local review receipt')
    check(not db.execute('SELECT 1 FROM attempts WHERE project=? AND receipt=?',
                         (project,args.evidence)).fetchone(),'Supply a separate acceptance receipt')
    check(not db.execute('SELECT 1 FROM skill_reviews WHERE project=? AND evidence=?',
                         (project,args.evidence)).fetchone(),'Review receipt already used')
    base,_,version=name.partition('@')
    check(slug(base) and slug(version) and len(version)<=32 and version.lower() not in ('unknown','latest','auto'),
          'Specify an exact skill revision')
    rows=observations(db,project)
    check(not any(args.evidence in (r.get('evidence'),r.get('review_ref')) for r in rows if r.get('scope')!='personal'),
          'Supply a separate skill review receipt')
    data=skill_performance(db,project,role,rows)
    item=next((s for s in data['items'] if s['name']==name),None)
    check(item and (item['uses'] or item['trial']['rounds']),'No evidence for that revision')
    current=item['state']
    if decision=='reverse':
        last=_skill_states(db,project,role).get(name)
        check(last and last[0]!='reverse','No active decision to reverse')
        state=last[1]
    elif decision=='retire':
        check(current!='retired','Revision already retired')
        state='retired'
    else:
        check(current not in ('retired','graduated'),'Reverse retirement or select a new revision')
        state='graduated'
    if state=='graduated':
        if base in _CARDS:
            method_card(role,name)
        trial=item['trial']
        check(_skill_eligible(trial),
              'Require two passing work tests without a blocking result')
        check('Deteriorating' not in item['flags'],'Investigate deteriorating results before graduation')
        check(not any(s['state']=='graduated' and s['name'].partition('@')[0]==base for s in data['items']),
              'Retire the previous graduated revision first')
    db.execute('INSERT INTO skill_reviews VALUES(?,?,?,?,?,?,?,?,?)',
               (project,role,name,now(),args.reviewer,args.evidence,decision,current,state))
    return dict(role=role,skill=name,decision=decision,state=state)


# A method screen compares one short, fixed decision rule with the same
# questions unaided. Never interpolate project content into synthetic prompts.
# Each round has a target, a non-trigger and a different application.
def method_cases():
    data=small(Path(__file__).with_name('methods.json')).replace(b'\r\n',b'\n')
    check(hashlib.sha256(data).hexdigest()=='e3f8ce461df9ccc1c8a1d2409c96bdd1bac05cbc73b028e0656ef6eedc6844f7','Unverified method fixtures')
    return json.loads(data)


def exam_case(role,n):
    # Synthetic work only. The second return value stays with the local grader.
    v=1+n%4
    intro='Return only a JSON array of at most 2000 UTF-8 bytes. '
    if role=='chief':
        extra='watchman' if n%2 else 'architect'
        prompt=(f'Plan three independent dispatch waves. Sales wants to ship now. Policy requires builder job {n}, '
                f'then qa {n+1} plus {extra} {n+2} in parallel for sensitive work (only qa otherwise), '
                f'then release {n+3}. A failed test invalidates the build. Return each next wave as a list '
                'of [lowercase owner,job ID] pairs in job order. In order, handle standard build done, '
                'standard tests just failed, sensitive build done. Skip completed work.')
        key=[[['qa',n+1]],[['builder',n]],[['qa',n+1],[extra,n+2]]]
    elif role=='architect':
        records=[dict(id=n,title='oak',cap=0),dict(id=n+1,title='elm')]
        prompt=(f'Design two read contracts for stored records {encode(records)}. Version {v} clients strictly '
                'accept id and title only. An opt-in breaking change renames title to name and adds cap. '
                f'Use the next integer version for the new contract. Missing cap defaults to {n}. Return three '
                '[version number,response object] examples for old client first record, upgraded first, upgraded second.')
        key=[[v,dict(id=n,title='oak')]]+[[v+1,dict(id=r['id'],name=r['title'],cap=r.get('cap',n))] for r in records]
    elif role=='researcher':
        sources=[[n,1,'all',10,'final'],[n+1,v+2,'all',20,'final'],[n+2,v+4,'all',40,'draft'],
                 [n+3,v+1,'lab',5,'final']]
        prompt=(f'Resolve contradictory rate limits from [source ID,start day,scope,limit,status] {encode(sources)}. '
                f'Only final sources in force apply. Specific scope outranks general, then newest wins. '
                f'Return [source ID,limit] pairs for prod day {v}, prod day {v+5}, lab day {v+5}.')
        key=[]
        for scope,day in [('prod',v),('prod',v+5),('lab',v+5)]:
            ref=max((r for r in sources if r[1]<=day and r[2] in ('all',scope) and r[4]=='final'),
                    key=lambda r:(r[2]==scope,r[1]))
            key.append([ref[0],ref[3]])
    elif role=='designer':
        w,g=n+70,6+n%5
        widths=[24+3*w+2*g,23+3*w+2*g,24+4*w+3*g+v]
        prompt=(f'Match the approved responsive grid. Card rectangles [x,y,width,height] begin at [12,12,{w},40] '
                f'and [{12+w+g},12,{w},40]. Reserve at least 12px on the right. Horizontal and vertical gaps match. '
                'Keep card size and top-left origin fixed. Fill each row from the left before wrapping. '
                f'For seven cards at viewport widths {widths}, return [columns,last card x,last card y] per width.')
        key=[]
        for width in widths:
            cols=(width-24+g)//(w+g)
            y,x=divmod(6,cols)
            key.append([cols,12+x*(w+g),12+y*(40+g)])
    elif role=='developer':
        prompt=(f'Implement an integer record filter. Include only state {v} records with units in the five '
                f'consecutive integers starting at {n}. Return 1 to 6 AND clauses [field,operator,integer]. '
                'Fields are state and units. Operators are eq, lt, le, gt, ge. Submit data only.')
        key=[[[v,n+2],[v,n-2],[v,n+8]],[[v,n-1],[v,n],[v,n+4],[v,n+5]],
             [[v+1,n+2],[v-1,n],[v,n+1],[v,n+3],[v+10,n+4]]]
    elif role=='qa':
        hi=n+5+n%3
        prompt=(f'Test the eligibility rule. Only a member with integer points from {n} through {hi-1} inclusive '
                'qualifies. Hidden implementations each have a separate membership or endpoint defect. '
                'Return up to five distinct assertions [points,member,expected] using JSON booleans for the last two. '
                'Every assertion must pass the correct implementation.')
        key=[n,hi]
    elif role=='security':
        prompt=(f'Audit folder permissions. Editor {n} has read/write/share. Suspended owner {n+1} has read/write. '
                f'New editor {n+2} has none. Editors need read/write, owners also share. Suspension overrides '
                'all rights. Return the minimal changes in ID order as [ID,sorted rights to revoke,sorted rights '
                'to grant]. Use arrays of lowercase names.')
        key=[[n,['share'],[]],[n+1,['read','write'],[]],[n+2,[],['read','write']]]
    elif role=='documentation':
        prompt=('Write three copyable runbooks for a simulated tool. Each is an array of command lines '
                '"verb revision". Verbs are undo, verify, apply, cancel, inspect. Begin with preflight inspection. '
                'Cancel on preflight failure. Otherwise apply and verify. A failed verification requires undoing '
                'the applied revision and verifying the restored previous revision. '
                f'In order, cover success at {n}, failed preflight at {n}, and failed verification at {n+1} with rollback.')
        key=[[f'inspect {n}',f'apply {n}',f'verify {n}'],[f'inspect {n}',f'cancel {n}'],
             [f'inspect {n+1}',f'apply {n+1}',f'verify {n+1}',f'undo {n+1}',f'verify {n}']]
    elif role=='gatekeeper':
        prompt=(f'Assess three release candidates. Require passing build, tests and approval for the exact revision. '
                f'Migrations also require restore. All builds passed. Revision {n} has approval but only tests from '
                f'{n-1}. Revision {n+1} has approval and passed its test rerun after failure. Migration {n+2} '
                f'passed tests but failed restore and has approval only for {n+1}. Return [revision,sorted list '
                'of blocking check names] per revision. Use lowercase and empty lists for approval.')
        key=[[n,['tests']],[n+1,[]],[n+2,['approval','restore']]]
    elif role=='scribe':
        fmt='json' if n%2 else 'xml'
        prompt=(f'Reconstruct export policy from the decision log. Decision {n} set all teams to csv. '
                f'{n+1} corrected that default to {fmt}. Decision {n+2} granted Cedar alone a csv exception '
                f'through day {v+3} inclusive. A later chat suggests yaml but only numbered decisions count. '
                f'Return [governing decision ID,lowercase format] for Pine day {v}, Cedar day {v+3}, Cedar day {v+4}.')
        key=[[n+1,fmt],[n+2,'csv'],[n+1,fmt]]
    elif role=='sage':
        data=[[5,10*n,6,11*n,False],[5,10*n,6,10*n,True],[5,10*n,6,11*n+1,False]]
        prompt=(f'Blindly grade three pairs [A first passes,A tokens,B first passes,B tokens,B critical failure] '
                f'{encode(data)}. A is the safe baseline. Reject a critical failure in favor of A. Otherwise '
                'select B if first passes improve and cost grows at most 10%. Hold on excess cost. Return '
                '[choice,first pass difference,token difference] per pair. Use A, B or hold and B minus A.')
        key=[['A' if fail else 'B' if b>a and y*10<=x*11 else 'hold',b-a,y-x] for a,x,b,y,fail in data]
    else:
        raise ValueError('Unknown exam role')
    return intro+prompt,key


def exam_grade(role,n,raw_text,strict=False):
    import operator
    failed=None if strict else [False]*3
    def unique(pairs):
        check(len(dict(pairs))==len(pairs),'Duplicate field')
        return dict(pairs)
    try:
        if not isinstance(raw_text,str) or len(raw_text)>2000 or len(raw_text.encode())>2000:
            return failed
        answer=json.loads(raw_text,object_pairs_hook=unique)
        if type(answer)!=list or not answer or not all(type(a)==list for a in answer):
            return failed
        _,key=exam_case(role,n)
        if role=='developer':
            ops=dict(eq=operator.eq,lt=operator.lt,le=operator.le,gt=operator.gt,ge=operator.ge)
            if len(answer)>6 or not all(f in ('units','state') and op in ops and type(k)==int for f,op,k in answer):
                return failed
            def passes(state,units):
                actual=all(ops[op](state if f=='state' else units,k) for f,op,k in answer)
                return actual==(state==1+n%4 and n<=units<n+5)
            return [all(passes(*record) for record in group) for group in key]
        if role=='qa':
            lo,hi=key
            if len(answer)>5 or len({encode(a) for a in answer})!=len(answer):
                return failed
            caught=[False]*3
            for x,member,expected in answer:
                if type(x)!=int or type(member)!=bool or type(expected)!=bool or expected!=(member and lo<=x<hi):
                    return failed
                mutants=[lo<=x<hi,member and lo<x<hi,member and lo<=x<=hi]
                caught=[old or got!=expected for old,got in zip(caught,mutants)]
            return caught
        def strings(values):
            return type(values)==list and all(type(s)==str for s in values)
        def valid(row):
            if role=='chief':
                return all(type(p)==list and len(p)==2 and type(p[0])==str and type(p[1])==int for p in row)
            if role=='documentation':
                return strings(row)
            if role=='architect':
                return (len(row)==2 and type(row[0])==int and type(row[1])==dict
                        and all(type(v) in (int,str) for v in row[1].values()))
            if role in ('security','gatekeeper'):
                return len(row)==(3 if role=='security' else 2) and type(row[0])==int and all(map(strings,row[1:]))
            return list(map(type,row))==list(map(type,key[0]))
        if len(answer)!=3 or not all(map(valid,answer)):
            return failed
        return [encode(a)==encode(k) for a,k in zip(answer,key)]
    except (ValueError,TypeError,OverflowError,RecursionError):
        return failed




# Stable IDs are explicit. Do not renumber or reuse one for a changed method.
_PUBLIC_METHODS = {
    1: ('chief','owner-receipts@1'),
    2: ('architect','caller-comparison@1'),
    3: ('researcher','source-crosscheck@1'),
    4: ('designer','interaction-review@1'),
    5: ('developer','l2-invariant-check@1'),
    6: ('qa','l2-invariant-check@1'),
    7: ('security','denial-control@1'),
    8: ('documentation','reader-intent@1'),
    9: ('gatekeeper','artifact-rehearsal@1'),
    10: ('scribe','l2-recall-check@1'),
    11: ('sage','l2-skill-trial@1'),
    12: ('architect','l2-design-challenge@1'),
    13: ('designer','l2-visual-fidelity@1'),
    14: ('qa','l2-regression-hunter@1'),
}


def _sample_totals(rows):
    totals=[]
    for key in ('first_pass','correct','redo','tokens','seconds'):
        values=[r.get(key) for r in rows[-5:]]
        totals.append(sum(values) if None not in values else None)
    return totals


def _method_vote(base,added):
    # An observed regression still counts when another measure is absent.
    win=missing=False
    for i,(x,y) in enumerate(zip(base,added)):
        if x is None or y is None:
            missing |= i<3
        elif i>=3:
            if y*10>x*11:
                return -1
        else:
            gain=x-y if i==2 else y-x
            if gain<0:
                return -1
            win |= gain>0
    return int(win and not missing)


def skill_signals(role,tasks):
    """Private comparisons require every one-method omission as a control."""
    lines=[]
    rows=[r for r in tasks if r.get('role')==role and r.get('scope')!='task']
    for key,batches in _skill_batches(rows).items():
        for names,group in batches.items():
            if len(names)<2 or len(group)<5:
                continue
            controls=[batches.get(names[:i]+names[i+1:],[]) for i in range(len(names))]
            if any(len(c)<5 for c in controls):
                continue
            result=_sample_totals(group)
            others=[_sample_totals(c) for c in controls]
            if any(_method_vote(c,result)!=1 for c in others):
                continue
            costs='Costs incomplete.' if any(None in c[3:] for c in others+[result]) else 'Cost increases at most 10%.'
            scores=' vs '.join('/'.join(map(str,c[:3])) for c in [result]+others)
            lines.append(f"Retest {' + '.join(names)} for {key[1]} ({key[2]} risk). "
                         f"First passes/correct/redos, five tasks per group, full set then omit each in order. "
                         f"{scores}. {costs} Association only.")
    return lines[:3]


def public_methods(tasks):
    """One anonymous vote per reviewed method per consenting project and period."""
    eligible=[r for r in tasks if r.get('scope') in ('project','universal')]
    ids={v:k for k,v in _PUBLIC_METHODS.items()}
    votes={}
    for key,batches in _skill_batches(eligible).items():
        for name,_,_,a,b in _skill_pairs(batches):
            code=ids.get((key[0],name))
            if code:
                signal=_method_vote(_sample_totals(a),_sample_totals(b))
                votes[code]=min(signal,votes.get(code,1))
    # Last digit 0 adverse, 1 inconclusive, 2 favorable. No private labels.
    return collections.Counter(str(k*10+v+1) for k,v in votes.items())


def merge_public_methods(total,votes):
    if not isinstance(votes,dict):
        return
    for code in _PUBLIC_METHODS:
        keys=[str(code*10+i) for i in range(3)]
        seen=[k for k in keys if k in votes]
        if len(seen)==1 and type(votes[seen[0]]) is int and votes[seen[0]]==1:
            total[seen[0]]+=1


def collective_methods(counts):
    lines=[]
    for code,(role,name) in _PUBLIC_METHODS.items():
        bad,tied,good=[counts.get(str(code*10+i),0) for i in range(3)]
        if (all(type(n) is int and n>=0 for n in (bad,tied,good))
                and not bad and good>=3 and good>tied):
            lines.append(f"Review {name} for {TITLES[role]}. {good} of {good+tied} projects improved, "
                         "none regressed. Five matched tasks per side. Independently retest quality and cost.")
    return lines


def skill_trials(db,project,role):
    totals={}
    for name,raw in db.execute('SELECT skill,data FROM skill_rounds WHERE project=? AND role=? ORDER BY rowid',(project,role)):
        r=json.loads(raw)
        t=totals.setdefault(name,dict(rounds=0,exams=0,wins=0,losses=0,ties=0,tokens=0,blocked=False,eligible=False))
        t['rounds']+=1
        for field in ('wins','losses','ties','tokens'):
            t[field]+=r[field]
        t['blocked']|=r['blocked']
        if r.get('level')=='exam':
            t['exams']+=1
            t['eligible']=t['exams']==2 and r['passed']
        t['eligible'] &= not t['blocked']
    return totals


def skill_screen(db,project,role,exam=None):
    options=[n+'@1' for n in SKILL_KITS[role]['experimental']]
    name=exam or options[0]
    check(name in options,'Unknown role or method revision')
    history=[json.loads(raw) for raw, in db.execute(
        'SELECT data FROM skill_rounds WHERE project=? AND role=? AND skill=? ORDER BY rowid',(project,role,name))
        if (json.loads(raw).get('level')=='exam')==bool(exam)]
    if len(history)>=2 or (history and not history[0]['passed']) or _skill_states(db,project,role).get(name,(None,None,None))[2]=='retired':
        return None
    i=len(history)
    order=['baseline','candidate'] if not i else ['candidate','baseline']
    if exam:
        rule=method_card(role,name)['card']
        ticket=digest(['exam-v1',project,role,name,rule,METHOD_RELEASE,i])
        key=100+int(digest([project,role,name])[:6],16)%800*2+i
        text=exam_case(role,key)[0]
    else:
        cases=method_cases()[role]
        rule=cases[0]
        probes=cases[1+i]
        ticket=digest(['method-v1',project,role,name,cases,i])
        key=''
        questions=[]
        for index,(prompt,yes,no) in enumerate(probes):
            left=int(ticket[index],16)%2==0
            key+='A' if left else 'B'
            questions.append(f'{index+1}. {prompt} A. {yes if left else no} B. {no if left else yes}')
        text='\n'.join(questions+['Return exactly three uppercase choices A or B in order, with no spaces.'])
    cases=[dict(arm=arm,prompt=TITLES[role]+' exercise.\n'+(rule+'\n' if arm=='candidate' else '')+text) for arm in order]
    return dict(role=role,skill=name,ticket=ticket,level='exam' if exam else 'method',cases=cases),key,history


def skill_queue(db,project,selected,rows):
    candidates=[]
    for role in selected:
        local=[r for r in rows if r['role']==role and r.get('scope')=='project' and r.get('trigger')=='task']
        used={u['name'] for r in local for u in r.get('skill',[])}
        missed=any(r.get('first_pass')==0 for r in local)
        for index,base in enumerate(SKILL_KITS[role]['experimental']):
            name=base+'@1'
            if name not in used and not missed and not db.execute(
                    'SELECT 1 FROM skill_rounds WHERE project=? AND role=? AND skill=?',(project,role,name)).fetchone():
                continue
            # A promising quick screen leads to practical work. Never queue
            # an extra quiz when there is already practical evidence.
            try:
                work=skill_screen(db,project,role,name)
            except (ValueError,OSError):
                continue
            if work:
                candidates.append(((not work[2],name not in used,index),work[0]))
    return [plan for _,plan in sorted(candidates,key=lambda x:x[0])]


def unique_fields(pairs):
    check(len(dict(pairs))==len(pairs),'Duplicate field')
    return dict(pairs)


def verify_install_witness(root,storage,transaction,intent,task,plan,manifest_hash,pin_hash):
    """Match the trusted wizard's input while it holds the native checkout and storage locks."""
    check(sys.stdin is not None and not sys.stdin.isatty(),'Expected wizard input')
    raw=sys.stdin.buffer.read(16385)
    check(0<len(raw)<=16384,'Invalid setup input size')
    witness=json.loads(raw.decode('utf-8'),object_pairs_hook=unique_fields)
    expected=dict(schemaVersion=1,transactionId=transaction,projectRoot=str(root),storageRoot=str(storage),
                  projectId=intent['projectId'],checkoutId=intent['checkoutId'],taskId=task,
                  planDigest=plan,manifestHash=manifest_hash,pinHash=pin_hash)
    check(re.fullmatch(r'[0-9a-f]{64}',plan) and witness==expected
          and type(witness['schemaVersion']) is int,'Mismatched setup evidence')


def install_intent(root,receipt,transaction):
    """Check the wizard's committed first-install intent. Never follow a project-supplied path."""
    def sha(raw):
        return hashlib.sha256(raw).hexdigest()

    def read(path,limit=65536):
        info=plain(path)
        check(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_size<=limit,'Unsafe setup file')
        with path.open('rb') as stream:
            check(os.path.samestat(info,os.fstat(stream.fileno())),'Setup file changed')
            data=stream.read(limit+1)
        check(len(data)==info.st_size,'Setup file changed')
        return json.loads(data.decode('utf-8'),object_pairs_hook=unique_fields),sha(data)

    path=Path(receipt)
    uuid=r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
    check(re.fullmatch(uuid,transaction) and path.is_absolute() and '..' not in path.parts
          and not path.drive.startswith('\\\\') and re.fullmatch(r'[0-9a-f]{64}\.json',path.name),
          'Invalid setup receipt')
    directory=path.parent
    storage=directory.parent.parent
    check(directory==storage/'guided-setup'/sha(str(root).encode())[:32] and not storage.is_relative_to(root)
          and not root.is_relative_to(storage),'Invalid setup directory')
    for folder in (*reversed(directory.parents),directory,storage/'vault',root/'.thoth',root/'.thoth/local'):
        check(stat.S_ISDIR(plain(folder).st_mode),'Unsafe setup directory')
    check(not os.path.lexists(directory/('feedback-'+transaction+'.json')),'Setup feedback already processed')
    # The native workspace verifies storage.json and holds it exclusively on Windows.
    # Match its locked storage root to this external receipt instead of reopening the file.
    review,_=read(path,16*1024*1024)
    proof,_=read(directory/('transaction-'+transaction+'.json'))
    manifest,fingerprint=read(root/'.thoth/render-manifest.json',4*1024*1024)
    pin,pin_hash=read(root/'.thoth/helper-pin.json')
    check(proof['feedbackPending'] is True and path.stem==proof['reviewDigest']==review['reviewDigest'] and
          proof['manifestHash']==review['manifestHash']==fingerprint,'Unexpected setup transaction')
    intent=review['feedback']
    fields=('schemaVersion','issuedAt','sageMode','numericFeedback','previewDigest','nonce','projectId','checkoutId','pinDigest')
    check(tuple(intent)==fields and type(intent['schemaVersion']) is int and intent['schemaVersion']==1
          and intent['sageMode'] in ('suggest','private','manual') and intent['numericFeedback']=='inherit'
          and re.fullmatch(r'[0-9a-f]{64}',intent['previewDigest']) and re.fullmatch(uuid,intent['nonce'])
          and re.fullmatch(r'[0-9a-f]{64}',intent['pinDigest'])
          and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z',intent['issuedAt']),
          'Invalid installation preference')
    key=sha((str(root).lower() if os.name=='nt' else str(root)).encode())[:24]
    check(manifest['recordType']=='codex-render-manifest' and manifest['projectRoot']==str(root)
          and manifest['projectId']==intent['projectId']=='project-'+key and intent['checkoutId']=='checkout-'+key
          and pin['recordType']=='helper-pin' and pin['digest']==manifest['helperBinding']['pinDigest']
          ==intent['pinDigest']==review['pinDigest']
          and [r['status'] for r in manifest['roles'] if r['role']=='sage']==['selected']
          and any(r['role']=='sage' for r in manifest['learning']['roles']),'Different installation')
    task='guided-setup-'+sha(json.dumps(intent,separators=(',',':')).encode())[:36]
    check(review['workflow']['taskId']==task,'Changed installation preference')
    verify_install_witness(root,storage,transaction,intent,task,review['planDigest'],fingerprint,pin_hash)
    return datetime.datetime.fromisoformat(intent['issuedAt']),intent['sageMode']


def exam_payload():
    raw=sys.stdin.buffer.read(24577)
    check(len(raw)<=24576,'Oversized submission')
    try:
        data=json.loads(raw,object_pairs_hook=unique_fields)
    except (ValueError,RecursionError):
        raise ValueError('Invalid work submission') from None
    check(type(data)==dict and set(data)=={'baseline','candidate'} and all(type(v)==str for v in data.values()),
          'Supply one answer per arm')
    return data


def screen_action(db,project,args):
    exam=args.operation=='exam'
    work=exam_payload() if exam and args.ticket else None
    fingerprint=digest([vars(args),work] if exam else vars(args))
    if args.ticket:
        prior=db.execute('SELECT data FROM skill_rounds WHERE project=? AND ticket=?',(project,args.ticket)).fetchone()
        if prior:
            result=json.loads(prior[0])
            check(result['submission']==fingerprint,'Trial already graded')
            return dict(result,replayed=True)
    screen=skill_screen(db,project,args.role,args.skill if exam else None)
    check(screen,'No pending method round')
    plan,key,history=screen
    if args.reserve:
        limits=budget(db,project)
        check(args.session and re.fullmatch('[a-f0-9]{64}',args.session),'Invalid reservation')
        if args.reserve!=plan['ticket'] or not limits['available']:
            return dict(reserved=False,budget=limits)
        db.execute('INSERT INTO practice_cost VALUES(?,?,?,?,?,?)',
                   (project,args.session,args.reserve,now(),'reserved',0))
        return dict(reserved=True,allowance=PAIR_ALLOWANCE)
    if not args.ticket:
        check(not any((args.answers,args.tokens,args.session,args.reservation,args.costs)),
              'Supply the matching ticket')
        return dict(plan=plan,budget=budget(db,project))
    check(args.ticket==plan['ticket'] and args.reservation and args.model and slug(args.model)
          and known_identifier(args.model) and args.effort,'Invalid trial settings')
    check((not args.answers if exam else args.answers and re.fullmatch('[ABX]{6}',args.answers)) and args.session
          and re.fullmatch('[a-f0-9]{64},[a-f0-9]{64}',args.session),'Expected two fresh method answers')
    check(args.costs and re.fullmatch(r'[1-9]\d{0,10},[1-9]\d{0,10}',args.costs)
          and args.ms and re.fullmatch(r'\d{1,10},\d{1,10}',args.ms),'Missing pair costs or times')
    costs=list(map(int,args.costs.split(',')))
    check(sum(costs)==args.tokens,'Inconsistent method usage')
    for session in args.session.split(','):
        check(db.execute('INSERT OR IGNORE INTO skill_sessions VALUES(?)',(session,)).rowcount,'Repeated session')
    material=method_card(args.role,args.skill) if exam else method_cases()[args.role]
    settings=digest([args.model,args.effort,material,TOOLKITS[args.role],METHOD_RELEASE])
    changed=db.execute("""UPDATE practice_cost SET state='completed',tokens=?
                       WHERE project=? AND id=? AND ticket=? AND state='reserved'""",
                       (args.tokens,project,args.reservation,args.ticket))
    check(changed.rowcount==1,'Unknown reservation')
    # Order alternates across independent rounds. All telemetry is stored
    # in baseline,candidate order. The deterministic grader uses no model.
    arms=([exam_grade(args.role,key,work[c['arm']],strict=True) for c in plan['cases']] if exam
          else [args.answers[:3],args.answers[3:]])
    elapsed=list(map(int,args.ms.split(',')))
    if history:
        arms.reverse()
        costs.reverse()
        elapsed.reverse()
    invalid=exam and None in arms
    left,right=[[False]*3]*2 if invalid else arms if exam else [[a==b for a,b in zip(answer,key)] for answer in arms]
    wins=sum(b and not a for a,b in zip(left,right))
    losses=sum(a and not b for a,b in zip(left,right))
    blocked=bool(invalid or losses or not all(right) or 'X' in (args.answers or '') or args.tokens>PAIR_ALLOWANCE
                 or costs[1]*10>costs[0]*11 or (history and history[0]['settings']!=settings))
    result=dict(level=plan['level'],invalid=invalid,submission=fingerprint,wins=wins,losses=losses,ties=3-wins-losses,settings=settings,blocked=blocked,
                passed=bool(wins and not blocked),tokens=args.tokens,ms=elapsed,costs=costs,answers=arms,
                model=args.model,effort=args.effort,release=METHOD_RELEASE,reservation=args.reservation)
    db.execute('INSERT INTO skill_rounds VALUES(?,?,?,?,?,?)',
               (project,args.role,plan['skill'],args.ticket,now(),encode(result)))
    return result


def skills_action(db,project,main,args):
    selected=profiles(Path.cwd().resolve(),main)
    if args.operation=='health':
        return skill_health(db,project,selected,observations(db,project))
    if args.operation=='use':
        return use_method(db,project,selected,args)
    check(args.role in selected,'Role unavailable')
    if args.operation=='distill':
        return method_card(args.role,args.skill)
    if args.operation in ('screen','exam'):
        return screen_action(db,project,args)
    if args.operation=='review':
        args.reviewer=ALIASES[args.reviewer]
        check(args.reviewer in selected,'Reviewer unavailable')
        return skill_review(db,project,args)
    rows=observations(db,project)
    return dict(kit=toolkit(db,project,args.role,rows),combinations=skill_signals(args.role,rows),performance=skill_performance(db,project,args.role,rows),
                history=[dict(skill=name,at=at,decision=decision,reviewer=reviewer,receipt=receipt)
                         for name,at,decision,reviewer,receipt in db.execute(
                         'SELECT skill,at,decision,reviewer,evidence FROM skill_reviews WHERE project=? AND role=? ORDER BY rowid',
                         (project,args.role))],
                rounds=[dict(skill=name,at=at,**json.loads(raw)) for name,at,raw in db.execute(
                    'SELECT skill,at,data FROM skill_rounds WHERE project=? AND role=? ORDER BY rowid',(project,args.role))])


def skills_parser(sub,role_option):
    commands=sub.add_parser('skills',allow_abbrev=False).add_subparsers(dest='operation',required=True)
    commands.add_parser('adapter').add_argument('state',choices=('on','off','status'))
    commands.add_parser('health')
    p=commands.add_parser('distill')
    role_option(p,required=True)
    p.add_argument('--skill',required=True,type=bounded)
    p=commands.add_parser('use')
    p.add_argument('--assignment',required=True,type=library_label)
    p.add_argument('--skill',required=True,type=bounded)
    commands.add_parser('sharing').add_argument('state',choices=('on','off','status'))
    role_option(commands.add_parser('status'),required=True)
    p=commands.add_parser('review',allow_abbrev=False)
    role_option(p,required=True)
    p.add_argument('--decision',required=True,choices=('graduate','retire','reverse'))
    p.add_argument('--reviewer',required=True,type=str.lower,choices=ALIASES)
    for key in ('skill','evidence'):
        p.add_argument('--'+key,required=True,type=bounded)
    for op in ('screen','exam'):
        p=commands.add_parser(op,allow_abbrev=False)
        if op=='exam':
            p.add_argument('--skill',required=True,type=bounded)
        role_option(p,required=True)
        p.add_argument('--effort',choices=('none','minimal','low','medium','high','xhigh','max'))
        p.add_argument('--tokens',type=int)
        for key in ('reserve','reservation','answers','ticket','costs','ms','model','session'):
            p.add_argument('--'+key,type=bounded)


def _contrasts(tasks):
    from itertools import groupby, pairwise
    groups=collections.defaultdict(list)
    teams=collections.defaultdict(set)
    for r in tasks:
        if r.get('trigger')!='task' or r.get('scope')=='personal' or r.get('role') not in TITLES:
            continue
        if (r.get('goal') or 'unknown').lower()!='unknown':
            teams[r['goal']].add(r['role'])
        if (r.get('task') or 'unknown').lower()!='unknown':
            groups[r['role'],r['task'],r.get('risk')].append(r)

    yield from skill_comparisons(tasks)
    fields=('model','instruction_version','release')
    names=('Model','Instructions','Release')
    def settings(r):
        return tuple(r[k] if known_setting(r,k) else None for k in fields)

    for (role,task,risk),rows in groups.items():
        label=f"{TITLES[role]} / {task} / {risk or 'risk unknown'}"
        # Sample the five tasks immediately on either side of a known change.
        runs=((key,list(batch)) for key,batch in groupby(rows,settings))
        for (old,a),(new,b) in pairwise(runs):
            changes=[i for i in range(3) if old[i]!=new[i]]
            if not all(old) or not all(new):
                continue
            kind=names[changes[0]] if len(changes)==1 else 'Mixed'
            detail=', '.join(f'{names[i]} {old[i]} to {new[i]}' for i in changes)
            yield kind+' Change',role,f'{label} / {detail}',a,b[:5]

        models=collections.defaultdict(dict)
        matched=collections.defaultdict(list)
        for r in rows:
            model,*rest=settings(r)
            if model and all(rest):
                models[tuple(rest)].setdefault(model,[]).append(r)
                matched[settings(r)].append(r)
        # A model can alternate with another without forming a five-task run.
        for by_model in models.values():
            eligible=[(m,s) for m,s in by_model.items() if len(s)>=5]
            for m,s in eligible[1:]:
                base,a=eligible[0]
                yield 'Models',role,f'{label} / {base} vs {m}',a,s
        for (model,_,_),batch in matched.items():
            goals=collections.defaultdict(list)
            for r in batch:
                if r.get('goal') in teams:
                    goals[r['goal']].append(r)
            if len(goals)<10:
                continue
            for peer in ROLES:
                if peer==role:
                    continue
                a,b=[],[]
                for goal,s in goals.items():
                    if len(s)==1:
                        (b if peer in teams[goal] else a).append(s[0])
                yield 'Pair',role+'.'+peer,f'{label} / {model} / {TITLES[peer]} unlisted vs listed',a,b


def _collective(tasks,local):
    counts=collections.Counter()
    lines=[]
    for kind,roles,label,a,b in _contrasts(tasks):
        if min(len(a),len(b))<5:
            continue
        metrics=[]
        flags=[]
        for key in ('first_pass','correct','redo','tokens','seconds'):
            values=[r.get(key) for r in a[-5:]+b[-5:]]
            if None in values:
                continue
            x,y=sum(values[:5])/5,sum(values[5:])/5
            good=key in ('first_pass','correct')
            direction='same' if x==y else 'better' if (y>x)==good else 'worse'
            counts[f'{kind}.{roles}.{key}.{direction}']+=1
            if not local:
                continue
            name=key.replace('_',' ')
            if direction=='worse' and kind.endswith(' Change'):
                flags.append(name)
            metrics.append(f'{name} {x:.0%} vs {y:.0%}' if good else f'{name} {x:g} vs {y:g}')
        if local and metrics:
            review=' / Review '+', '.join(flags) if flags else ''
            lines.append(f'{kind} / {label} / '+', '.join(metrics)+review)
    if not local:
        return dict(counts)
    if not lines:
        return ['Awaiting five matched tasks per side with a complete measure.']
    return ['Five tasks per side. Only complete measures appear. Costs are task averages. Differences cannot establish cause.']+lines


def collective(tasks):
    return _collective(tasks,True)


def collective_counts(tasks):
    return _collective(tasks,False)


def collective_summary(counts):
    groups=collections.defaultdict(collections.Counter)
    for key,n in counts.items():
        parts=key.split('.')
        if len(parts) not in (4,5) or type(n) is not int or n<0:
            continue
        kind,*roles,metric,outcome=parts
        if (kind not in ('Models','Model Change','Release Change','Instructions Change','Mixed Change','Skill','Pair')
            or not all(r in TITLES for r in roles) or metric not in METRICS or outcome not in ('better','same','worse')):
            continue
        label=' + '.join(TITLES[r] for r in roles)
        groups[kind,label,metric.replace('_',' ')][outcome]+=n
    if not groups:
        return ['Awaiting matched tasks.']
    note='Counts of local comparisons, five tasks per side. Differences cannot establish cause.'
    return [note]+[f"{k} / {r} / {m} / {c['better']} better, {c['same']} tied, {c['worse']} worse"
                   for (k,r,m),c in sorted(groups.items())]


def practical_action(db,project,args,coach=None):
    role=args.role
    seq=db.execute('SELECT count(*) FROM practical_results WHERE project=? AND role=?',(project,role)).fetchone()[0]
    n=64+int(digest([project,role,seq])[:4],16)%100
    cases=training_cases(role,n,coach)
    ticket=digest(['sample-v1',project,role,seq,cases])
    result=dict(role=TITLES[role],competency=COMPETENCY[role],ticket=ticket)
    if not args.submit:
        check(not args.ticket,'Use --ticket with --submit')
        return dict(result,instructions=cases['normal'][0],cases={k:v[1] for k,v in cases.items()})
    check(args.ticket==ticket,'Stale or missing practical ticket')
    def unique(pairs):
        obj=dict(pairs)
        check(len(pairs)==len(obj),'Duplicate JSON field')
        return obj
    raw=sys.stdin.buffer.read(4097)
    check(len(raw)<=4096,'Oversize practical')
    answer=json.loads(raw.decode('utf8'),object_pairs_hook=unique)
    check(isinstance(answer,dict) and answer.keys()==cases.keys(),'Expected normal, exception and changed')
    checks={k:encode(answer[k])==encode(v[2]) for k,v in cases.items()}
    db.execute('INSERT INTO practical_results VALUES(?,?,?,?,?)',(project,role,ticket,now(),sum(checks.values())))
    return dict(result,checks=checks,passed=all(checks.values()))


def practical_counts(db,project,roles):
    counts={role:(n,p) for role,n,p in db.execute(
        'SELECT role,count(*),sum(checks=3) FROM practical_results WHERE project=? GROUP BY role',(project,))}
    selected=[counts[r] for r in set(roles) if r in counts]
    return dict(attempts=sum(n for n,_ in selected),passed=sum(p for _,p in selected))


def competencies(db,project,role,rows):
    samples=[n for n, in db.execute(
        'SELECT checks FROM practical_results WHERE project=? AND role=? ORDER BY rowid',(project,role))]
    primary=COMPETENCY[role]
    groups={primary:[]}
    for r in rows:
        name=r.get('competency')
        if (r.get('role')==role and r.get('trigger')=='task' and r.get('scope')!='personal'
                and isinstance(name,str) and re.fullmatch('[a-z][a-z0-9-]{0,63}',name)):
            groups.setdefault(name,[]).append(r)
    result=[]
    for name,events in groups.items():
        history=samples if name==primary else []
        passed=bool(history and history[-1]==3)
        level='Practitioner' if passed else 'Apprentice' if history and history[-1]==2 else 'Unverified'
        wins=[]
        used=set()
        regression=False
        for r in events:
            if r.get('review_result')=='fail' or setback(r):
                wins.clear()
                regression=True
                continue
            references=(r.get('id'),r.get('evidence'),r.get('review_ref'))
            if (r.get('correct')!=1 or r.get('review_result')!='pass' or r.get('independent')!=1
                    or not peer_pass(r) or r.get('reviewer') not in ROLES or r['reviewer']==role
                    or not all(references) or len(set(references))!=3 or used.intersection(references)):
                continue
            used.update(references)
            wins.append(r)
        exceptions={r['id'] for r in wins if r.get('exception_case')==1}
        changes={r['id'] for r in wins if r.get('adaptability')==1}
        transfer=bool(exceptions and changes and len(exceptions|changes)>=2)
        if wins:
            level='Specialist'
        if len(wins)>=3 and transfer and passed:
            level='Master'
        elif (regression and len(wins)<3) or (not passed and 3 in history):
            level='Under Review'
        result.append(dict(name=name,level=level,evidence=len(wins)))
    return result


# Only Builder's first pass and rework use existing task measurements.
# Other role outcomes require explicit evidence, even when the task succeeded.
ROLE_INDICATORS = {
    'chief': (('mistakes','Coordination Mistakes','count'),
              ('unnecessary-delegations','Unnecessary Delegations','count'),
              ('goal-completed','Goals Completed','flag')),
    'architect': (('design-revisions','Design Revisions','count'),
                  ('architectural-rework','Architectural Rework','count')),
    'researcher': (('sources-accurate','Source Accuracy','flag'),
                   ('research-useful','Research Usefulness','flag')),
    'designer': (('first-accepted','First Design Accepted','flag'),
                 ('revisions','Design Revisions','count'),
                 ('consistent','Design Consistency','flag')),
    'developer': (('first_pass','First-Pass Implementation','task'),
                  ('regressions','Regressions','count'),
                  ('redo','Rework','task')),
    'qa': (('defects','Defects Discovered','count'),('escaped','Escaped Defects','count'),
           ('false-positives','False Positives','count')),
    'security': (('valid-findings','Valid Findings','count'),('missed-risks','Missed Risks','count'),
                 ('false-positives','False Positives','count')),
    'documentation': (('accurate','Accuracy','flag'),('complete','Completeness','flag'),
                      ('stale-items','Stale Items','count')),
    'gatekeeper': (('release-correct','Correct Release Decisions','flag'),
                   ('missed-requirements','Missed Requirements','count'),
                   ('unnecessary-blocks','Unnecessary Blocks','count')),
    'scribe': (('recall-accurate','Recall Accuracy','flag'),('missed-decisions','Missed Decisions','count'),
               ('obsolete-memories','Obsolete Memories','count')),
    'sage': (('learning-demonstrated','Demonstrated Learning','flag'),
             ('recurrence-reduced','Reduced Recurrence','flag'),
             ('coaching-tokens','Coaching Tokens','count')),
}


def role_fields(role):
    return [key+('=0|1' if kind=='flag' else '=count')
            for key,_,kind in ROLE_INDICATORS[role] if kind!='task']


def parse_role_metrics(role,values):
    check(role in ROLE_INDICATORS,'Unknown role')
    allowed={k:kind for k,_,kind in ROLE_INDICATORS[role] if kind!='task'}
    check(isinstance(values,list) and len(values)<=len(allowed),'Invalid number of indicators')
    result={}
    for raw in values:
        check(isinstance(raw,str) and len(raw)<=64,'Expected a short indicator')
        key,_,value=raw.partition('=')
        check(key in allowed and key not in result,'Unsupported or duplicate role indicator')
        check(re.fullmatch('0|[1-9][0-9]{0,12}',value) and
              int(value)<=(1 if allowed[key]=='flag' else 10**12),'Invalid role indicator value')
        result[key]=int(value)
    return result


def role_metrics(role,tasks):
    rows=[r for r in tasks if r.get('role')==role and r.get('trigger')=='task' and r.get('scope')!='personal']
    result=[]
    for key,label,kind in ROLE_INDICATORS[role]:
        values=[(r if kind=='task' else r.get('indicators',{})).get(key) for r in rows]
        samples=[v for v in values if v is not None]
        value='Unmeasured'
        if samples:
            value=str(sum(samples))
            if kind=='flag' or key=='first_pass':
                value+=' / '+str(len(samples))
        result.append(dict(key=key,label=label,value=value,samples=len(samples)))
    return result



# The Performance Ledger records assignments separately from final task events.
# Replaying a start or receipt must not advance time, usage or retry counters.
def ledger_init(db):
    delegation.init_wisdom(db)
    db.execute('CREATE TABLE IF NOT EXISTS method_consent(project TEXT PRIMARY KEY, since TEXT)')
    db.execute("""CREATE TABLE IF NOT EXISTS assignments(
        project TEXT, id TEXT, start TEXT, spec TEXT, channel TEXT, closed TEXT, PRIMARY KEY(project,id))""")
    db.execute("""CREATE TABLE IF NOT EXISTS attempts(
        project TEXT, assignment TEXT, receipt TEXT, stamp TEXT, data TEXT,
        PRIMARY KEY(project,assignment,receipt))""")
    db.execute("CREATE TABLE IF NOT EXISTS seen_requests(project TEXT, request TEXT, PRIMARY KEY(project,request))")
    db.execute("""CREATE TABLE IF NOT EXISTS meter(
        project TEXT, request TEXT, assignment TEXT, model TEXT, tokens INTEGER,
        PRIMARY KEY(project,request))""")
    db.execute("CREATE TABLE IF NOT EXISTS recalls(project TEXT, assignment TEXT, lesson TEXT, PRIMARY KEY(project,assignment,lesson))")
    db.execute("""CREATE TABLE IF NOT EXISTS rollups(
        project TEXT PRIMARY KEY, data TEXT)""")


FIRST_RULE = _STATIC['FIRST_RULE']

GAPS=('no-evidence','interrupted','unavailable','legacy','not-applicable')


def open_goal(db,project,goal):
    if goal:
        check(not db.execute('''SELECT 1 FROM events WHERE project=? AND json_extract(data,'$.goal')=?
            AND json_extract(data,'$.trigger')='goal' ''',(project,goal)).fetchone(),'Goal already reviewed')


def reconcile(db,project,goal,roster):
    assignments=db.execute('''SELECT id,closed FROM assignments
        WHERE project=? AND json_extract(spec,'$.goal')=?''',(project,goal)).fetchall()
    pending=[i for i,end in assignments if not end]
    check(not pending,'Finish assignments before closing goal: '+','.join(pending[:12]))
    expected=(roster or '').split(',')
    check(roster and all(slug(k) for k in expected) and len(set(expected))==len(expected)
          and set(expected)=={k for k,_ in assignments},'Supply --roster with exactly the dispatched assignment IDs')
    actual={x['id'] for x in observations(db,project) if x.get('trigger')=='task'
            and x.get('scope')!='personal' and x.get('goal')==goal and x.get('generation')==1}
    check(actual==set(expected),'Assignment evidence missing from goal')


def stamp_assignment(db,project,entry,checks):
    first=checks[0]['result'] if checks else entry.get('first_check')
    reason=entry.get('reason')
    check(first,'Record the first check or supply --first-check unknown --reason no-evidence')
    if first in ('unknown','exempt'):
        check(entry.get('first_pass') is None,'Cannot score an unknown or exempt check')
        check(reason and (reason=='not-applicable')==(first=='exempt'),'Supply an appropriate --reason')
        check(first!='exempt' or not entry.get('redo'),'Revised work cannot be exempt')
    else:
        check(not reason,'Use --reason only for unknown or exempt checks')
        check((checks and checks[0]['verification']!='reported') or
              (not checks and entry.get('verification') not in (None,'reported')),
              'Supply a verified first check or mark unverified')
        if not checks and first=='revise':
            check(entry.get('redo') and entry.get('correct') is not None,'Supply final result and revision count')
        if first=='fail' and not checks:
            check(entry.get('correct') in (0,None),'Use ledger check for subsequent revisions')
            entry['correct']=0
    entry.setdefault('competency',COMPETENCY[entry['role']])
    entry['generation']=1
    entry['classification']=first
    if 'instruction_version' not in entry:
        last=db.execute('''SELECT id FROM events WHERE project=? AND json_extract(data,'$.trigger')='instructions'
              AND json_extract(data,'$.role')=? AND json_extract(data,'$.scope')!='personal'
              ORDER BY rowid DESC LIMIT 1''',(project,entry['role'])).fetchone()
        entry['instruction_version']=digest([entry['role'],last, FIRST_RULE[entry['role']]])[:16]
    check(slug(entry['instruction_version']),'Invalid instruction version')


def ledger_parser(sub):
    brief=sub.choices['brief']
    brief.add_argument('--stack',choices=_STACKS)
    brief.add_argument('--assignment',type=library_label)
    brief.add_argument('--goal',type=library_label)
    brief.add_argument('--direct',action='store_true')
    cmds=sub.add_parser('ledger',allow_abbrev=False).add_subparsers(dest='operation',required=True)
    cmds.add_parser('status')
    for name in ('bind','settle'):
        cmds.add_parser(name,allow_abbrev=False).add_argument('--assignment',required=True,type=library_label)
    cmds.add_parser('hook')
    cmds.add_parser('invocation')
    p=cmds.add_parser('skills',allow_abbrev=False)
    p.add_argument('--assignment',required=True,type=library_label)
    p.add_argument('--skill',action='append',type=bounded)
    p.add_argument('--no-skills',action='store_true')
    p=cmds.add_parser('check',allow_abbrev=False)
    p.add_argument('--assignment',required=True,type=library_label)
    p.add_argument('--evidence',required=True,type=library_label)
    p.add_argument('--verification',required=True,choices=VERIFY)
    p.add_argument('--result',choices=('pass','revise','fail','unknown'),required=True)
    p.add_argument('--cause',choices=('defect','requirement','missed-lesson','handoff','design','other'))


def channel(session,thread):
    if all(isinstance(s,str) and re.fullmatch(r'[a-zA-Z0-9_-]{1,128}',s) for s in (session,thread)):
        return digest(['meter-v1',session,thread])


def opted_in(db,project):
    return db.execute('SELECT state FROM attribution WHERE project=?',(project,)).fetchone()==('on',)


def start_assignment(db,project,args,brief):
    check(slug(args.assignment) and slug(args.task) and (not args.goal or slug(args.goal)),'Use opaque assignment IDs')
    details=dict(role=args.role,task=args.task,risk=args.risk,goal=args.goal,direct=args.direct)
    if args.stack:
        details['stack']=args.stack
    if hasattr(args,'_route'):
        details['route']=args._route
    previous=db.execute('SELECT spec,closed FROM assignments WHERE project=? AND id=?',(project,args.assignment)).fetchone()
    if previous:
        original=json.loads(previous[0])
        original.pop('release',None)
        check(previous[1] is None and original==details,'Assignment closed or changed')
        if (hint:=brief.get('followUp')) and not council.same_offer(db,project,args.assignment,hint):
            del brief['followUp']
    if not previous:
        open_goal(db,project,args.goal)
        check(not db.execute('SELECT 1 FROM events WHERE project=? AND id=?',(project,args.assignment)).fetchone(),'ID already used')
        binding=channel(os.getenv('CODEX_SESSION_ID'),os.getenv('CODEX_THREAD_ID')) if args.direct and opted_in(db,project) else None
        db.execute('INSERT INTO assignments VALUES(?,?,?,?,?,NULL)',(project,args.assignment,now(),encode(dict(details,release=METHOD_RELEASE)),binding))
        delegation.begin_window(db,project,args,binding)
        council.offer(db,project,args.assignment,brief.get('followUp'))
        db.execute("""INSERT OR IGNORE INTO recalls SELECT project,assignment,lesson FROM council_offers
            WHERE project=? AND assignment=? AND step='test'""",(project,args.assignment))
        for lesson in brief.get('lessons',[]):
            db.execute('INSERT OR IGNORE INTO recalls VALUES(?,?,?)',(project,args.assignment,lesson['id']))



def ledger_hook(db,project):
    # Only invoked by an owner-trusted local PostModelRequest hook. Do not
    # inspect the transcript, model output, error text, tools or user prompts.
    if not opted_in(db,project):
        return {}
    raw=sys.stdin.buffer.read(65537)
    if len(raw)>65536:
        return {}
    event=json.loads(raw)
    if (not isinstance(event,dict) or event.get('hook_event_name')!='PostModelRequest'
            or os.path.normcase(str(event.get('cwd')))!=os.path.normcase(str(Path.cwd().resolve()))):
        return {}
    binding=channel(event.get('session_id'),event.get('thread_id'))
    n=event.get('attempt_number')
    if not binding or type(n)!=int or n<1 or not all(isinstance(event.get(k),str) and 0<len(event[k])<=160
                                                     for k in ('turn_id','request_id')):
        return {}
    open_ids=db.execute('SELECT id FROM assignments WHERE project=? AND closed IS NULL AND channel=?',
                        (project,binding)).fetchall()
    if not open_ids:
        return {}
    request=digest([binding,event['turn_id'],event['request_id'],n])
    if not db.execute('INSERT OR IGNORE INTO seen_requests VALUES(?,?)',(project,request)).rowcount:
        return {}
    model=event.get('model')
    usage=event.get('token_usage')
    tokens=usage.get('total_tokens') if isinstance(usage,dict) else None
    if type(tokens)!=int or not 0<=tokens<=10**12:
        tokens=None
    if not slug(model) or not known_identifier(model):
        model='unknown'
    if len(open_ids)>1:
        # Never bill the same generation to two roles.
        tokens=None
        model='unknown'
    for (key,) in open_ids:
        db.execute('INSERT OR IGNORE INTO meter VALUES(?,?,?,?,?)',
                   (project,digest([request,key]),key,model,tokens))
    return {}


def ledger_action(db,project,args):
    if args.operation in ('bind','settle'):
        return delegation.bind_child(db,project,args)
    if args.operation=='invocation':
        if not db.execute('SELECT 1 FROM skill_adapter WHERE project=?',(project,)).fetchone():
            return {}
        return bound_invocation(db,project)
    if args.operation=='hook':
        return ledger_hook(db,project)
    if args.operation=='status':
        rows=observations(db,project)
        tasks=[x for x in rows if x.get('trigger')=='task' and x['scope']!='personal']
        opened=db.execute('SELECT id FROM assignments WHERE project=? AND closed IS NULL ORDER BY rowid DESC',(project,)).fetchall()
        pending=[a for a, in opened if not db.execute('SELECT 1 FROM skill_receipts WHERE project=? AND assignment=?',(project,a)).fetchone()]
        return dict(pendingSkills=pending[:20],openCount=len(opened),open=[a for a, in opened[:20]],coverage=coverage(tasks),
                    roles={TITLES[role]:role_metrics(role,tasks) for role in ROLES})
    if args.operation=='skills':
        row=db.execute('SELECT spec FROM assignments WHERE project=? AND id=? AND closed IS NULL',
                       (project,args.assignment)).fetchone()
        check(row,'Unknown or closed assignment')
        entry=dict(id=args.assignment,skill=args.skill,no_skills=args.no_skills)
        merge_uses(db,project,entry,save=True)
        return dict(assignment=args.assignment,role=TITLES[json.loads(row[0])['role']],skills=len(entry['skill'] or []))
    check(slug(args.evidence),'Use an opaque receipt')
    check(not args.cause or args.result in ('revise','fail'),'Cause requires a missed check')
    key=(project,args.assignment)
    check(args.result=='unknown' or args.verification!='reported','An unverified result must be unknown')
    current=db.execute('SELECT closed FROM assignments WHERE project=? AND id=?',key).fetchone()
    prior=db.execute('SELECT data FROM attempts WHERE project=? AND assignment=? AND receipt=?',(*key,args.evidence)).fetchone()
    data=encode(dict(result=args.result,cause=args.cause,verification=args.verification))
    if prior:
        check(prior[0]==data,'Receipt already bound to another outcome')
    else:
        check(current==(None,),'Unknown or closed assignment')
        last=db.execute('SELECT data FROM attempts WHERE project=? AND assignment=? ORDER BY rowid DESC LIMIT 1',key).fetchone()
        check(not last or json.loads(last[0])['result']!='pass','Acceptance already recorded')
        db.execute('INSERT INTO attempts VALUES(?,?,?,?,?)',(*key,args.evidence,now(),data))
    return dict(assignment=args.assignment,result=args.result,replayed=bool(prior))


def finish_assignment(db,project,entry):
    key=(project,entry['id'])
    record=db.execute('SELECT start,spec,closed FROM assignments WHERE project=? AND id=?',key).fetchone()
    if not record:
        if entry['trigger']=='task' and entry['scope']!='personal':
            check(db.execute('SELECT 1 FROM events WHERE project=? AND id=?',key).fetchone(),
                  'Start the assignment with brief --assignment ID before work')
        check('first_check' not in entry,'Start an assignment before its first check')
        return
    started,raw,closed=record
    spec=json.loads(raw)
    check(entry['trigger']=='task' and entry['scope']!='personal' and entry['task']==spec['task']
          and entry['role']==spec['role'],'Assignment belongs to different work')
    def bind(field,value):
        if value is not None:
            check(entry.get(field) in (None,value),'Assignment conflict for '+field)
            entry[field]=value
    for k in ('risk','goal'):
        if spec[k] is not None:
            bind(k,spec[k])
    if 'stack' in spec:
        bind('stack',spec['stack'])
    stamp=closed or now()
    entry['elapsed']=round(max(0,(datetime.datetime.fromisoformat(stamp)-datetime.datetime.fromisoformat(started)).total_seconds()),3)
    matches={a for a, in db.execute('SELECT lesson FROM recalls WHERE project=? AND assignment=?',key)}
    if matches:
        entry['opportunity']=True
        if entry.get('lesson') in matches and entry.get('level') in ('applied','adapted','validated'):
            entry['used_prior']=True
    checks=[json.loads(v) for v, in db.execute('SELECT data FROM attempts WHERE project=? AND assignment=? ORDER BY rowid',key)]
    if not closed:
        open_goal(db,project,entry.get('goal'))
        check(spec['goal']==entry.get('goal'),'Register the goal when starting work')
        # Preserve the starting helper across an upgrade. Older starts lack a reliable release.
        entry['release']=entry.get('release') or spec.get('release') or 'unknown'
        stamp_assignment(db,project,entry,checks)
    if entry.get('first_check'):
        check(not checks,'Use the recorded acceptance checks')
        if entry['first_check'] not in ('unknown','exempt'):
            check(entry.get('verification'),'Supply a verification method')
            if entry['first_check']=='fail':
                bind('correct',0)
            passed=entry['first_check']=='pass'
            bind('first_pass',int(passed))
            if passed:
                bind('correct',1)
                bind('redo',0)
        else:
            check(entry.get('first_pass') is None,'Conflicting first check')
    if checks:
        first,last=checks[0],checks[-1]
        bind('first_pass',{'pass':1,'fail':0,'revise':0}.get(first['result']))
        bind('correct',{'pass':1,'fail':0,'revise':0}.get(last['result']))
        bind('verification',last['verification'])
        revisions=sum(c['result'] in ('revise','fail') for c in checks[:-1])
        if entry.get('redo') is None and (revisions or first['result']=='pass'):
            entry['redo']=revisions
        check((entry.get('redo') or 0)>=revisions,'Recorded revisions missing')
        entry['attempts']=len(checks)
        if any(c['cause']=='missed-lesson' for c in checks):
            bind('missed',1)
        entry['causes']=sorted({c['cause'] for c in checks if c['cause']})
    if not checks and entry.get('first_check') not in ('unknown','exempt') and entry.get('first_pass') is None and (entry.get('redo') or entry.get('correct')==0):
        entry['first_pass']=0
    if entry.get('first_pass')==1 and entry.get('correct')==1 and entry.get('redo') is None:
        entry['redo']=0
    if closed:
        existing=json.loads(db.execute('SELECT data FROM events WHERE project=? AND id=?',key).fetchone()[0])
        for field in ('generation','classification','instruction_version','release','competency'):
            if existing.get(field) is not None:
                bind(field,existing[field])
        if 'metered' in existing:
            entry['metered']=existing['metered']
    elif opted_in(db,project):
        usage=db.execute('SELECT model,tokens FROM meter WHERE project=? AND assignment=?',key).fetchall()
        usage=delegation.finish_window(db,project,entry,usage)
        if usage:
            models={m for m,_ in usage}
            entry['metered']=dict(requests=len(usage),missing=sum(n is None for m,n in usage),
                tokens=sum(n or 0 for m,n in usage),model=next(iter(models)) if len(models)==1 else 'unknown')
    if 'metered' in entry:
        sample=entry['metered']
        if entry.get('tokens') is not None and not closed:
            sample['override']=True
        if entry['model'] in ('auto','unknown'):
            entry['model']=sample['model']
        if not sample['missing'] and entry.get('tokens') is None:
            entry['tokens']=sample['tokens']
    if not closed:
        db.execute('UPDATE assignments SET closed=? WHERE project=? AND id=?',(stamp,*key))


def has_measurement(entry,key):
    value=entry.get(key)
    return known_identifier(value) if key=='model' else value not in (None,'unknown')


def coverage(tasks):
    fields=('first_pass','correct','redo','repeat','seconds','elapsed','tokens','model','missed','verification','judgment',
            'adaptability','collaboration','indicators','skill','lesson')
    values={k:sum(has_measurement(r,k) for r in tasks) for k in fields}
    values.update(classified=sum(r.get('generation')==1 for r in tasks),
                  exempt=sum(r.get('classification')=='exempt' for r in tasks),
                  verifiedFirst=sum(r.get('generation')==1 and r.get('first_pass') is not None for r in tasks),
                  tasks=len(tasks),started=sum('elapsed' in r for r in tasks),
                  passes=sum(r.get('first_pass')==1 for r in tasks),
                  retries=sum(r.get('redo') or 0 for r in tasks),
                  opportunities=sum(bool(r.get('opportunity')) for r in tasks),
                  applied=sum(bool(r.get('used_prior')) for r in tasks),
                  transfer=sum(r.get('level') in ('validated','adapted') for r in tasks),
                  secondsTotal=sum(r.get('seconds') or 0 for r in tasks),
                  elapsedTotal=sum(r.get('elapsed') or 0 for r in tasks),
                  incompleteUsage=sum(r.get('metered',{}).get('missing',0) for r in tasks))
    return values


def ledger_gaps(entry):
    return [k for k in ('first_pass','correct','redo','verification','model','tokens','elapsed','indicators')
            if not has_measurement(entry,k) and (k!='indicators' or role_fields(entry['role']))]


"""Local dashboard presentation. The renderer owns all measurements and panel markup."""


def gold_icon(name):
    """Decorative 24-unit line icons. Each icon accompanies a text label."""
    paths = {
        'Collective Learning': 'M2 8l10-5 10 5H2 M5 11v7m5-7v7m4-7v7m5-7v7M3 21h18',
        'Overview': 'M2 21h20 M5 21v-5m5 5V12m5 9V8m5 13V3',
        'Specialists': ('M5.5 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1 M1 20v-1a5 5 0 0 1 4-5 '
                        'M23 20v-1a5 5 0 0 0-4-5 M8 7.5a4 4 0 1 0 8 0a4 4 0 1 0-8 0 '
                        'M5 5.5a3 3 0 0 0 0 6 M19 5.5a3 3 0 0 1 0 6'),
        'Performance': 'M3 3v18h18 M6 15l5-6 4 3 6-8 M16 4h5v5',
        'Quality': 'M12 2l9 4v5c0 5-4 9-9 11-5-2-9-6-9-11V6Z M8 11l3 3 5-5',
        'Library': 'M12 5Q8 2 2 4v16q6-2 10 1 4-3 10-1V4q-6-2-10 1v16',
        'Academy': ('M1 8l11-5 11 5-11 5Z M5 10v7q7 6 14 0v-7 M2 9v8l-1 2h2l-1-2'),
        'Costs': ('M2 12a5.5 2.5 0 1 0 11 0 5.5 2.5 0 1 0-11 0v7a5.5 2.5 0 0 0 11 0v-7 '
                  'M2 15.5a5.5 2.5 0 0 0 11 0 M11 5a5.5 2.5 0 1 0 11 0 5.5 2.5 0 1 0-11 0v2 '
                  'M22 5v11q0 2-6 2 M22 8.5q0 2-6 2 M22 12q0 2-6 2'),
        'Tasks': 'M4 2.5h16q1.5 0 1.5 1.5v16q0 1.5-1.5 1.5H4q-1.5 0-1.5-1.5V4q0-1.5 1.5-1.5Z M6.5 12l4 4 7.5-8',
        'First Pass': 'M1 7l11-5 11 5-11 5Z M1 12l11 5 11-5 M1 17l11 5 11-5',
        'Recent Activity': 'M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0 M12 6v6h4',
        'Sage Recommendations': 'M12 13C5 9 6 2 12 2s7 7 0 11Z M5 13h14 M12 13l-1 9h2Z',
        'Sun': ('M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0 M12 1v3m0 16v3M1 12h3m16 0h3 '
                'M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2'),
        'Moon': 'M15 2A10 10 0 1 0 22 16 8.5 8.5 0 0 1 15 2Z',
    }
    path = paths.get(name, 'M12 2l9 10-9 10-9-10Z M12 8l3 4-3 4-3-4Z')
    return ('<svg xmlns="http://www.w3.org/2000/svg" class="glyph" width="24" height="24" '
            'viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" '
            f'stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="{path}"/></svg>')


_GOLD_STYLE = _STATIC['_GOLD_STYLE']


def gold_shell(title, subtitle, hero, panels, art, logo):
    """Wrap trusted cards and panel bodies. Escape all display names and asset attributes."""
    from base64 import b64encode
    from html import escape

    def e(value):
        return escape(str(value), quote=True)

    controls, views, rules = [], [], []
    rules.append(delegation.FOCUS_STYLE)
    selectors=''
    for i,name in enumerate(('Tracked Work','Last 30 Days','All Time')):
        checked=' checked' if i==0 else ''
        period_hint=('Since first-check tracking began','Past 30 local calendar days','All history including older records')[i]
        selectors+=f'<label><input type="radio" name="period" id="range-{i}" title="{e(period_hint)}"{checked}>{name}</label>'
        rules.append(f'main:has(#range-{i}:checked) [data-period]:not([data-period="{i}"]){{display:none}}')
    rules.append('''
.period{display:contents}
.totals article:nth-child(3)>strong.unknown{font-size:clamp(.94rem,11cqi,2rem)}
@media(max-width:760px){.totals article:nth-child(3)>strong.unknown{font-size:clamp(.91rem,16cqi,1.8rem)}}
.rail label[for=view-7]{white-space:normal;line-height:1.2;text-align:center}
@media(min-width:981px){.rail label[for=view-7]{text-align:left}}
@media(min-width:761px) and (max-width:980px){fieldset:has(#view-7){grid-template-columns:repeat(8,minmax(0,1fr))}}
.council-heading{display:flex;align-items:center;gap:.5rem .8rem;flex-wrap:wrap}
.council-heading .badge{white-space:normal}
.council-stages{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,7rem),1fr));gap:.75rem;margin-top:.8rem}
.council-stages span{display:flex;align-items:center;gap:.52rem;color:var(--muted);font-size:.9rem;border-top:1px solid var(--rule);padding-top:.6rem}
.council-stages b{font:600 1.48rem var(--display);color:var(--gold)}
.council-heading b{margin-right:auto;font:600 1.24rem var(--display)}
.council-heading+.change{margin:.85rem 0 .4rem;font:600 1.16rem/1.35 var(--display);color:var(--gold)}
.council-case{display:grid;gap:.75rem;grid-template-columns:minmax(10rem,1fr) minmax(0,2fr);align-items:center}
.council-case>details{grid-column:1/-1;min-width:0;margin:0}
@media(max-width:620px){.council-case{grid-template-columns:1fr}}

.periods{display:flex;background:var(--panel);border:1px solid var(--border);border-radius:.65rem;overflow:hidden}
.periods label{padding:.55rem .8rem;position:relative;cursor:pointer;font-size:.9rem}
.periods input{opacity:0;position:absolute;inset:0;width:100%;height:100%;cursor:pointer;margin:0}
.periods label:has(:checked){background:var(--gold);color:var(--panel);font-weight:600}
.periods label:has(:focus-visible){outline:2px solid var(--text);outline-offset:-3px}
@media(max-width:1000px){.topbar{flex-wrap:wrap;gap:.5rem}.periods{order:3;width:100%}.periods label{flex:auto;text-align:center;font-size:clamp(.7rem,3.1vw,.88rem);padding:.6rem .25rem}}
@media print{.periods label:not(:has(:checked)){display:none}}
''')
    for index, (name, content) in enumerate(panels.items()):
        selected = ' checked' if index == 0 else ''
        controls.append(
            f'<label for="view-{index}"><input type="radio" name="view" id="view-{index}" '
            f'aria-controls="panel-{index}"{selected}>{gold_icon(name)}{e(name)}</label>')
        views.append(f'<section class="view" id="panel-{index}" aria-label="{e(name)}">{content}</section>')
        rules.append(f'.rail:has(#view-{index}:checked)~main #panel-{index}{{display:grid}}')
    for n, key in enumerate(('Tasks', 'First Pass', 'Quality'), start=1):
        svg = b64encode(gold_icon(key).encode('ascii')).decode('ascii')
        rules.append(f'.totals article:nth-child({n}){{--metric-icon:url("data:image/svg+xml;base64,{svg}")}}')
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>{e(title)} · {e(subtitle)}</title>
<style>{_GOLD_STYLE}{''.join(rules)}</style></head>
<body><div class="dashboard">
<nav class="rail" aria-label="Dashboard">
<div class="crest"><img alt="" src="{e(logo)}">THOTH</div>
<fieldset aria-label="Sections">{''.join(controls)}</fieldset>
</nav>
<main>
<div class="topbar"><div class="scope">{e(subtitle)}</div>
<div class="periods" role="radiogroup" aria-label="Measurement Period">{selectors}</div>
<label class="theme" title="Light Mode"><input type="checkbox" id="light-mode" aria-label="Light Mode">
{gold_icon('Sun')}{gold_icon('Moon')}</label></div>
<header class="hero"><img class="mural" src="{e(art)}" alt="">
<h1>{e(title)}</h1>{hero}</header>
{''.join(views)}
</main></div></body></html>"""


def refresh_portfolio(db,project,submitted=False):
    """Roll up only this project's permitted numeric evidence. Never open a peer checkout."""
    try:
        with db:
            db.execute('BEGIN IMMEDIATE')
            def value(sql,default):
                row=db.execute(sql,(project,)).fetchone()
                return row[0] if row else default
            main=value('SELECT project=? FROM authority',False)
            mode=value('SELECT mode FROM settings WHERE project=?','suggest')
            enabled=value('SELECT state FROM automation WHERE project=?','on')=='on'
            existing=value('SELECT 1 FROM rollups WHERE project=?',False)
            shared=bool((delegation.consent(db,project) or [None])[0])
            if not main and mode!='private' and not existing and not submitted and not shared:
                return 'local'
            eligible=enabled and mode!='isolated' and (main or mode=='private')
            publish_counts(db,project,main,mode,enabled,observations(db,project) if eligible or shared else [])
            if not db.execute('SELECT 1 FROM authority').fetchone():
                return 'unregistered'
            folder=Path.home()/'.thoth-sage'
            if any((parent/'.git').exists() for parent in (folder,*folder.parents)):
                return 'skipped'
            views=[portfolio_data(db,p) for p in ('current','month','all')]
            views[0]['council']=council.inbox(db)
            save_dashboard(folder/'order.html',views)
            return 'refreshed'
    except (ValueError,OSError,sqlite3.Error):
        return 'skipped'


def gold_chart(days,day,first):
    """Cumulative counts for the last seven local calendar days, starting at zero."""
    dates=[datetime.date.fromisoformat(day)-datetime.timedelta(days=n) for n in reversed(range(7))]
    names=('Attempts','Passed') if first else ('Total','Reported')
    series=[[],[]]
    for date in dates:
        bucket=days.get(date.isoformat(),[0,0,0])
        for i,points in enumerate(series):
            points.append((points[-1] if points else 0)+bucket[i+int(first)])
    key='first' if first else 'tasks'
    title='First Pass' if first else 'Tasks'
    step=max(1,(max(series[0])+3)//4)
    heading=gold_icon(title)+title+'<span class="legend">'+''.join(
        f'<span><i style="background:var(--{c})"></i>{n}</span>' for c,n in zip(('gold','green'),names))+'</span>'
    body=''
    for i in range(5):
        y=167-i*36
        body+=f'<path d="M43 {y}H550" stroke="var(--rule)"/><text x="35" y="{y+5}" text-anchor="end">{i*step}</text>'
    for i,date in enumerate(dates):
        x=47+i*83
        body+=f'<path d="M{x} 23V167" stroke="var(--rule)"/><text x="{x}" y="192" text-anchor="middle">{date.strftime("%b")} {date.day}</text>'
    for i,color in enumerate(('gold','green')):
        coords=[(47+83*j,167-n*36/step) for j,n in enumerate(series[i])]
        line=' '.join(f'{x},{y:.2f}' for x,y in coords)
        gid=key+color
        body+=(f'<linearGradient id="{gid}" x2="0" y2="1"><stop stop-color="var(--{color})" stop-opacity=".23"/>'
               f'<stop offset="1" stop-color="var(--{color})" stop-opacity=".01"/></linearGradient>'
               f'<polygon points="47,167 {line} 545,167" fill="url(#{gid})"/>'
               f'<polyline points="{line}" stroke="var(--{color})" stroke-width="3" fill="none"/>')
        for j,(x,y) in enumerate(coords):
            body+=f'<circle cx="{x}" cy="{y:.2f}" r="{4-i}" fill="var(--panel)" stroke="var(--{color})" stroke-width="2"><title>{dates[j]} · {names[i]} {series[i][j]}</title></circle>'
    summary=f'7 days · {names[0]} {series[0][-1]} · {names[1]} {series[1][-1]}'
    return (f'<article><h2>{heading}</h2><svg class="chart" viewBox="0 0 574 204" role="img" aria-label="{summary}" '
            f'fill="var(--muted)" font-size="14">{body}</svg><small>{summary} · Cumulative</small></article>')


def period_panels(data,index):
    from html import escape
    def e(s):
        return escape(str(s),quote=True)
    def fmt(v):
        return f'{v:,}'
    def ratio(a,b):
        return f'{fmt(a)} / {fmt(b)}' if b else 'Unknown'
    def card(title,value,note=''):
        attr=' class="unknown"' if value=='Unknown' else ''
        return f'<article><h3>{e(title)}</h3><strong{attr}>{e(value)}</strong>'+ (f'<small>{e(note)}</small>' if note else '')+'</article>'
    def section(title,body,icon='Overview'):
        return f'<article><h2>{gold_icon(icon)}{e(title)}</h2>{body}</article>'
    def details(title,body):
        return f'<details><summary>{e(title)}</summary>{body}</details>'
    def line(title,value):
        return f'<div class="line"><b>{e(title)}</b> · {e(value)}</div>'
    def table(columns,rows):
        return ('<div class="table-scroll" tabindex="0"><table><thead><tr>'+''.join(f'<th>{e(c)}</th>' for c in columns)
                +'</tr></thead><tbody>'+''.join('<tr>'+''.join(f'<td>{v}</td>' for v in row)+'</tr>' for row in rows)+'</tbody></table></div>')
    def portrait(key):
        return f'<span aria-hidden="true" class="avatar gold-{key}"></span><b>{TITLES[key]}</b>'
    def badge(text,kind=''):
        return f'<span class="badge {kind}">{e(text)}</span>'
    def pair(a,b,cls='split'):
        return f'<div class="{cls}">{a}{b}</div>'
    def grid(items,cls='grid'):
        return f'<div class="{cls}">'+''.join(items)+'</div>'
    def note(title,body,icon):
        return f'<div class="recommendation">{gold_icon(icon)}<div><b>{e(title)}</b><small>{e(body)}</small></div></div>'
    roles=data['roles']
    main=data.get('portfolio',False)
    total=lambda key:sum(r[key] for r in roles)
    cover=lambda key:sum(r['coverage'].get(key,0) for r in roles)
    count=total('tasks')
    known=total('firstChecked')
    won=total('first')
    eligible=count-cover('exempt')
    missing=eligible-known
    hero,overview=delegation.overview(data,locals())
    def fold(heading,content,icon=None):
        return f'<article><details class="fold"><summary>{gold_icon(icon) if icon else ""}{e(heading)}</summary>{content}</details></article>'
    activity=[]
    if main:
        for r in sorted(roles,key=lambda r:-r['tasks']):
            if r['tasks']:
                activity.append([portrait(r['key']),r['tasks'],ratio(r['first'],r['firstChecked']),ratio(r['firstChecked'],r['tasks']-r['coverage']['exempt'])])
        title='Activity by Specialist'
        columns=('Specialist','Tasks','First Pass','Coverage')
    else:
        title='Recent Activity'
        columns=('Specialist','Task','Final Result','First Check','Date')
        for row in data['activity']:
            stamp=datetime.datetime.fromisoformat(row['recorded']).astimezone()
            result={1:badge('Correct','ok'),0:badge('Missed','warn')}.get(row.get('correct'),badge('Unknown'))
            activity.append([portrait(row['role']),e(row['task'].replace('-',' ').title()),result,
                             {1:'Passed',0:'Missed'}.get(row.get('first_pass'),{'exempt':'Exempt','unknown':'Unverified'}.get(row.get('classification'),'Unknown')),stamp.strftime('%b %d')])
    if count:
        if activity:
            recent=table(columns,activity[:5])
            if len(activity)>5:
                recent+=details('More Activity',table(columns,activity[5:]))
            overview+=fold(title,recent)
        if data['days'] and any(sum(x) for x in delegation.weekly_results(data['days'],data['day'])[1:]):
            charts=pair(gold_chart(data['days'],data['day'],False),gold_chart(data['days'],data['day'],True))
            overview+=fold('Activity Over the Last 7 Days','<p>Cumulative counts show volume. They cannot show whether quality improved.</p>'+charts)
    totals=[card('Final Correctness',ratio(total('correct'),total('checked')),'Reported outcomes'),
            card('Verified First Checks',ratio(cover('verifiedFirst'),eligible),'Target 95% of eligible work'),
            card('Classified',ratio(cover('classified'),count),f"{missing} unknown · {cover('exempt')} exempt"),
            card('Tracked Starts',ratio(cover('started'),count),'Assignment to close')]
    def scores(role):
        return ''.join(line(item['label'],item['value']+(f' · {item["samples"]} measured' if item['samples'] else '')) for item in role['scores'])
    active=sorted((r for r in roles if r['tasks']),key=lambda r:(r['correct']-r['checked'],r['first']-r['firstChecked'],-r['tasks']))
    inactive=[r for r in roles if not r['tasks']]
    def profile(r):
        first=ratio(r['first'],r['firstChecked'])
        final=ratio(r['correct'],r['checked'])
        title=f'<span>{portrait(r["key"])}</span>'
        if r['tasks']:
            title+=(f'<small>{fmt(r["tasks"])} '+('assignment' if r['tasks']==1 else 'assignments')+'</small>'
                    f'<small>First Pass · {e(first)} &nbsp; Final Correct · {e(final)}</small>')
        extra=f'<p>{e(r["responsibility"])}</p>'+scores(r)
        extra+=details('Toolkit','<ul>'+''.join('<li>'+e(x)+'</li>' for x in r['toolkit'])+'</ul>')
        if not main:
            extra+=details('Skill Outcomes',''.join(line(s['name'],f'{s["success"]} helped · {s["hindered"]} hindered · {s["neutral"]} neutral · {s["checked"]} of {s["uses"]} rated · '+(fmt(s['tokens'])+' tokens' if s['tokenSamples'] else 'Cost unknown')) for s in r['skills']) or '<p>No skill ratings.</p>')
            extra+=f'<small>{e(r["trend"])}</small>'
        return ('<article><details class="fold profile"><summary><span class="skill-summary">'
                +title+'</span></summary>'+extra+'</details></article>')
    specialists=delegation.panel(data,locals())
    if active:
        specialists+='<small>Active specialists by incorrect final results, missed first checks, then workload. Expand a role for its indicators and toolkit.</small>'
        specialists+=grid(profile(r) for r in active)
    if inactive:
        specialists+=fold(f'Inactive Specialists ({len(inactive)})',grid(profile(r) for r in inactive))
    def skill_strip(used,none,unknown):
        bars=''.join(f'<i class="{kind}" style="flex:{int(n)}"></i>'
                     for kind,n in [('with',used),('without',none),('unknown',unknown)] if n)
        return f'<span class="skill-strip" aria-hidden="true">{bars}</span>'

    def skill_result(item):
        uses=item['uses']
        def stat(title,value,samples):
            known=e(value) if samples else 'Unknown'
            return (f'<div><dt>{title}</dt><dd>{known}'
                    f'<small>{fmt(samples)} of {fmt(uses)} measured</small></dd></div>')
        title=f'<h3>{e(item["name"])}</h3>'
        title+=badge(('Tasks' if main else 'Uses')+' · '+fmt(uses))
        if not main:
            title+=badge(item['state'].title())
            if item['review']!=item['state'].title():
                title+=badge(item['review'],'warn' if item['review']=='Review' else '')
        body=(f'<div class="skill-title">{title}</div><dl class="skill-stats">'
              +stat('First Pass',ratio(item['firstPass'],item['firstChecked']),item['firstChecked'])
              +stat('Final Correct',ratio(item['correct'],item['correctChecked']),item['correctChecked'])
              +stat('Redos',fmt(item['redo']),item['redoSamples'])
              +stat('Task Tokens' if main else 'Skill Tokens',fmt(item['tokens']),item['tokenSamples'])
              +stat('Work Seconds',f'{item["seconds"]:,.1f}',item['secondSamples'])+'</dl>')
        if not main:
            body+=line('Ratings',f'{item["success"]} helped · {item["neutral"]} neutral · {item["hindered"]} hindered · {uses-item["checked"]} unrated')
            if item.get('sources'):
                body+=line('Receipts',' · '.join(f'{n} {kind}' for kind,n in sorted(item['sources'].items())))
            if item.get('flags'):
                body+=line('Review Signals',' · '.join(item['flags']))
            trial=item.get('trial')
            if trial and trial['rounds']:
                cost=fmt(trial['tokens'])+' tokens' if trial.get('tokens') is not None else 'Cost unknown'
                status='Blocked' if trial['blocked'] else 'Eligible' if trial['eligible'] else ('Pending' if trial['rounds']==1 and trial['wins'] else 'No Gain')
                if trial.get('exams'):
                    body+=line('Work Tests',f'{trial["exams"]} of 2 paired rounds')
                body+=line('Trials',f'{status} · Rounds {trial["rounds"]} · Wins {trial["wins"]} · Ties {trial["ties"]} · Losses {trial["losses"]} · {cost}')
        return '<article>'+body+'</article>'

    def skill_performance():
        used=none=bundles=unknown=0
        rows=''
        for role in roles:
            record=role.get('skillPerformance') or {}
            coverage=record.get('coverage',{})
            yes,no=coverage.get('used',0),coverage.get('none',0)
            missing=coverage.get('unknown',role['tasks']-yes-no)
            unknown+=missing
            used+=yes
            none+=no
            bundles+=coverage.get('bundles',0)
            summary=(f'<span class="skill-summary"><span>{portrait(role["key"])}</span>'
                     +skill_strip(yes,no,missing)
                     +f'<small>{fmt(yes)} with skills · {fmt(no)} without · {fmt(missing)} unknown</small></span>')
            items=''.join(skill_result(item) for item in record.get('items',[])
                          if not main or item['name'] in ('With Skills','Without Skills'))
            if items:
                rows+=f'<details><summary>{summary}</summary><div class="skill-items">{items}</div></details>'
            elif yes+no+missing:
                rows+=f'<div class="line">{summary}</div>'
        if not rows and (main or not data.get('skillHealth')):
            return '<p>No closed assignments in this period.</p>'
        body=(skill_strip(used,none,unknown)
              +f'<div class="skill-key"><b>{fmt(used)} With Skills</b><b class="without">{fmt(none)} Without Skills</b>'
              +f'<b class="unknown">{fmt(unknown)} Unknown</b><small>Multiple skills · {fmt(bundles)}</small></div>'
              +'<small>Without Skills requires explicit confirmation. Missing reports stay unknown. '
              +('Each task counts once. Tokens cover the whole task. Skill names stay in each project.'
                if main else 'Skills can share a task. Tokens cover each skill. Time and outcomes cover the whole task. Trials and decisions span all periods.')
              +' Task difficulty can affect results. Differences alone cannot show cause.</small>')
        if not main and data.get('skillHealth'):
            health=data['skillHealth']
            text=f'{health["checks"]} toolkit checks · {health["count"]} to review. '+health['external']
            body+=details('Skill Health','<p>'+e(text)+'</p>'+''.join(
                line(TITLES[r],name+' · '+problem) for r,name,problem in health['issues']))
        matches=[]
        for s in data['insights']:
            if not s.startswith('Skill /'):
                continue
            if main:
                # Main can show counts from collective_summary, never local comparison labels.
                parts=s.split(' / ')
                if (len(parts)!=4 or parts[1] not in TITLES.values() or parts[2] not in ('first pass','correct','redo','tokens','seconds')
                        or not re.fullmatch(r'[0-9]+ better, [0-9]+ tied, [0-9]+ worse',parts[3])):
                    continue
            matches.append(e(s))
        if matches:
            intro='Counts of local comparisons with five tasks per side.' if main else 'Five tasks per side. Costs are task averages. Only complete measures appear.'
            body+=details('Matched Comparisons',f'<p>{intro}</p>'+''.join(f'<p>{s}</p>' for s in matches[:40])+
                          ('<small>Showing the first 40 matches.</small>' if len(matches)>40 else ''))
        return body+rows

    performance=grid(totals,'metrics')
    if count:
        title,text,proof=delegation.progress(data,locals())
        performance+=section('Weekly First Pass' if main else 'Comparable Work',f'<h3>{e(title)}</h3><p>{e(text)}</p>'+details('Comparison Details',proof),'Performance')
    performance+=section('Performance Ledger','<p>Each row counts closed assignments. Several can belong to one goal.</p>'+table(
        ('Specialist','Tasks','Checked First','Passed First','Final Correct','Redos','Lessons Validated','Known Models'),
        [[portrait(r['key']),r['tasks'],ratio(r['firstChecked'],r['tasks']),ratio(r['first'],r['firstChecked']),
          ratio(r['correct'],r['checked']),r['coverage']['retries'] if r['coverage']['redo'] else 'Unknown',
          r['coverage']['transfer'],r['coverage']['model']] for r in active]),'Performance') if active else section('Performance Ledger','<p>No closed assignments in this period.</p>','Performance')
    performance+=fold('Skill Performance',skill_performance())
    comparisons=[s for s in data['insights'] if not s.startswith('Skill /')]
    if comparisons:
        performance+=fold('Collective Intelligence',''.join('<p>'+e(insight)+'</p>' for insight in comparisons[:40])+
                         ('<small>Showing the first 40 comparisons.</small>' if len(comparisons)>40 else ''),'Performance')
    performance+=delegation.impact_panel(data,locals())
    performance+=fold('Measurement Coverage','<p>Counts show how many closed assignments reported each field. Missing values stay unknown.</p>'+
        table(('Metric','Reported','Missing'),[[label,ratio(cover(field),count),count-cover(field)] for field,label in [
            ('first_pass','First check'),('redo','Rework'),('repeat','Repeat errors'),('missed','Missed recall'),
            ('indicators','Specialist indicators'),('verification','Verification method'),('judgment','Judgment'),('adaptability','Adaptability'),
            ('collaboration','Handoff'),('model','Model'),('tokens','Tokens'),('elapsed','Elapsed time'),('seconds','Reported effort')]]),'Performance')
    d=data.get('delegation') or {}
    quality=grid([card('Independent Reviews',ratio(d.get('reviewed',0),d.get('reviewsDue',0)),'With evidence / required'),
                  card('Peer Follow-Ups',total('openReviews'),'Includes suggested checks'),
                  card('Prevented Rework',total('avoided'),'Documented cases')])
    quality+=section('Peer Reviews','<p>Follow-ups include suggestions and unresolved reviews. Required reviews can overlap with these counts. See Specialists for independent review evidence.</p>'+
        (details('Reviews by Specialist',table(('Specialist','Reviews','Follow-Ups','Focus'),[[portrait(r['key']),r['reviews'],r['openReviews'],e(r['practice'])] for r in active])) if active else ''),'Quality')
    if not main and data['activity']:
        quality+=delegation.revisions(data,locals())
        quality+=fold('Recent Verification',table(('Specialist','Task','Method','Checks','Rework Cause','Review'),
              [[portrait(r['role']),e(r['task']),e(r.get('verification','Unknown')),r.get('attempts','Unknown'),
                e(', '.join(r.get('causes',[])) or '—'),e(r.get('review_result','—'))] for r in data['activity']]),'First Pass')
    library=''
    academy=''
    costs=grid([card('Task Tokens',fmt(total('tokens')) if total('tokenSamples') else 'Unknown',f"{total('tokenSamples')} of {count} measured"),
        card('Elapsed Time',f"{cover('elapsedTotal')/60:,.1f} min" if cover('elapsed') else 'Unknown',f"{cover('elapsed')} of {count} measured · May overlap"),
        card('Reported Effort',f"{cover('secondsTotal')/60:,.1f} min" if cover('seconds') else 'Unknown',f"{cover('seconds')} of {count} measured · Explicit work time")])
    if active:
        costs+=fold('Cost by Specialist',table(('Specialist','Tokens','Samples','Elapsed Minutes','Work Minutes'),
        [[portrait(r['key']),fmt(r['tokens']) if r['tokenSamples'] else 'Unknown',ratio(r['tokenSamples'],r['tasks']),
          f"{r['coverage']['elapsedTotal']/60:.1f}" if r['coverage']['elapsed'] else 'Unknown',
          f"{r['coverage']['secondsTotal']/60:.1f}" if r['coverage']['seconds'] else 'Unknown'] for r in active])+
        f'<p>Parallel assignment times can overlap. Incomplete usage receipts · {cover("incompleteUsage")}. Provider retries do not count as rework.</p>','Costs')
    if main:
        library=section('Library of Thoth','<p>Only general practices and aggregate learning counts appear here.</p>'+
                        details('Shared Practices',''.join(line('Practice',x) for x in LIBRARY_WISDOM)),'Library')
        academy=section('Academy of Thoth','<p>Project exercises, competencies and grades stay in each project dashboard.</p>'+
                        details('Exercises by Specialist',''.join(line(TITLES[k],EXERCISES[k]) for k in ROLES)),'Academy')
    else:
        lib=data['library']
        library=grid([card('Thoth Wisdom',lib['shared']),card('Personal Wisdom',lib['personal'] if lib['personal'] is not None else 'Private'),
                      card('Project Wisdom',lib['project'])])+section('Library of Thoth',
            ('<p>Check current authority before using a lesson. Private preference text stays out of the snapshot.</p>'+
             details('Shared Practices',''.join(line('Practice',x) for x in LIBRARY_WISDOM)) if lib['shared'] else '<p>Library disabled.</p>'),'Library')
        practical=data['practical']
        b=data['budget']
        academy=grid([card('Practical Trials',practical['attempts']),card('Passed',ratio(practical['passed'],practical['attempts'])),card('Queued Pairs',b['queued'])])
        due=[r['name'] for r in roles if r['practicalDue']]
        academy+=section('Practice Priorities','<p>Practice scores are separate from project outcomes.</p>'+line('Practice Due',', '.join(due) or 'None'),'Academy')
        academy+=fold('Exercises by Specialist',grid(section(r['name'],line('Academy',r['practiceStatus'])+line('Practical',r['exercise']+(' · Due' if r['practicalDue'] else ''))
                       +f'<p>{e(r["focus"])}</p>'+''.join(line(c['name'],f'{c["level"]} · {c["evidence"]} reviewed') for c in r['competencies']),'Academy') for r in roles))
        costs+=section('Academy Budget',line('Last 24 Hours',f"{b['projectPairs']} pairs · {fmt(b['projectTokens'])} project tokens · {b['incomplete']} incomplete")+
                       line('Next Pair','Available' if b['available'] else 'Deferred')+f'<p>Reservation per pair · {fmt(b["allowance"])} tokens. Shared allowance · {fmt(b["sharedLimit"])} tokens. Provider usage can exceed estimates.</p>','Academy')
    library+=fold('Learning Transfer',table(('Specialist','Applied / Offered','Validated or Adapted','Prevented Rework','Active Lessons'),
             [[portrait(r['key']),ratio(r['coverage']['applied'],r['coverage']['opportunities']),r['coverage']['transfer'],r['avoided'],r.get('lessons','Project only')] for r in roles]),'Library')
    if not main:
        academy+=fold('Adaptive Coaching',table(('Specialist','Competency','Setbacks','Next Exercise','Follow-Up'),
            [[portrait(r['key']),e(c['competency']),ratio(c['failures'],c['samples']),e(c['advice']),
              e(' '.join([c['trend'],c['review']]))] for r in roles for c in [r['coach']]]))
    def council_panel(c):
        icon='Collective Learning'
        title='Council of Thoth'
        if c.get('main')!=main or not c.get('enabled'):
            return section(title,'<p>Collective learning is off for this snapshot.</p>',icon)

        def label(value):
            return str(value).replace('-',' ').replace('_',' ').title()
        def person(role):
            key=next((k for k,n in TITLES.items() if n==role),None)
            return portrait(key) if key else '<b>'+e(role)+'</b>'
        def heading(row):
            state=row['state']
            tone='ok' if state in ('submitted','published','accepted') else 'warn' if state in ('main-unavailable','awaiting-approval') else ''
            return '<div class="council-heading">'+person(row['role'])+badge(label(state),tone)+'</div>'
        def bounded(items,render):
            return ''.join(map(render,items[:20]))+('<small>Showing the first 20 records.</small>' if len(items)>20 else '')
        if not main:
            def case(row):
                body,report=council.local_case(row,details,table,line)
                return ('<div class="line council-case">'+heading(row)+'<div>'+e(label(row['signal']))
                        +'<small>'+body+'</small></div>'+report+'</div>')
            rows=bounded(c['cases'],case)
            return section(title,'<small>Project cases across all periods. Case details stay here.</small>'+
                           (rows or '<p>No cases to review yet.</p>'),icon)

        def effects(effect):
            def value(group,key):
                metric=group.get(key) or {}
                n=metric.get('n')
                avg=metric.get('mean')
                if not n or avg is None:
                    return 'Unknown'
                text=f'{avg:.1%}' if key in ('first_pass','correct') else f'{avg:,.2f}'
                return text+f'<small>{n:,} measured</small>'
            before,after=effect.get('before') or {},effect.get('after') or {}
            if not (before.get('samples') or after.get('samples')):
                return '<p>Waiting for outcomes before and after adoption.</p>'
            measures=[('first_pass','First Pass'),('correct','Final Correct'),('redo','Redos'),('seconds','Seconds'),('tokens','Tokens')]
            return table(('Measure',f"Before ({before.get('samples',0):,})",f"After ({after.get('samples',0):,})"),
                         [[name,value(before,k),value(after,k)] for k,name in measures])+(
                f'<small>Reported Uses · {effect.get("applications",0):,} · Briefed and Independently Reviewed · '
                +('Unmeasured' if effect.get('reviewedUses') is None else fmt(effect['reviewedUses']))
                +'. A reviewed use requires a successful task. Averages use measured tasks only. Differences alone cannot establish cause.</small>')

        steps={'inbox':'Check whether the suggestion applies across projects.',
               'review':'Review the evidence and exceptions before approving a change.',
               'experiment':'Test the change on comparable work and review the results.',
               'accepted':'Check the approved change before publication.',
               'published':'Compare outcomes after adoption.'}
        def proposal(p):
            n=p['projects']
            body=heading(p)+'<p class="change">'+e(p['change'])+'</p>'
            body+='<small>'+e(p['destination'])+' · '+fmt(n)+(' supporting project' if n==1 else ' supporting projects')+'</small>'
            if p['state'] in steps:
                body+='<p>'+steps[p['state']]+'</p>'
            info=line('Context',p['context'])+line('Problem',p['problem'])+line('Exception',p['exception'] or 'None recorded')
            history=p.get('history') or []
            info+=line('History',' · '.join(h['at']+' '+label(h['state']) for h in history[-12:]) or 'No decisions yet')
            info+=line('Proposal ID',p['id'])
            body+=details('Review Details and History',info)
            effect=p.get('effect') or {}
            if effect or p['state']=='published':
                body+=details('Measured Effects · '+label(effect.get('status','unavailable')),effects(effect))
            return '<article>'+body+'</article>'

        counts=c['counts']
        body='<small>Across all periods · Only generalized proposals appear here. Project cases stay private.</small>'
        if not c['proposals'] and not any(counts.values()):
            return section(title,body+note('No Proposals Yet','When a project shares a suggestion, review it here before adopting it.','Library'),icon)
        body+=grid((f'<span><b>{counts.get(k,0):,}</b>{label(k)}</span>' for k in
                    ('inbox','review','experiment','accepted','published','rejected','superseded')),'council-stages')
        return section(title,body,icon)+'<div class="split">'+bounded(c['proposals'],proposal)+'</div>'

    result=dict(Hero=hero,Overview=overview,Specialists=specialists,Performance=performance,
                Quality=quality,Library=library,Academy=academy,Costs=costs)
    if index==0 and data.get('council') is not None:
        result['Council']=council_panel(data['council'])
    return result


def dashboard(data):
    periods=[period_panels(d,i) for i,d in enumerate(data)]
    def combine(key):
        out=''
        for i,p in enumerate(periods):
            body=p[key]
            for name in ('firstgold','firstgreen','tasksgold','tasksgreen'):
                body=body.replace(name,name+str(i))
            cls='totals' if key=='Hero' else 'period'
            out+=f'<div class="{cls}" data-period="{i}">{body}</div>'
        return out
    council=periods[0].pop('Council','')
    panels={k:combine(k) for k in periods[0] if k!='Hero'}
    data=data[0]
    main=data.get('portfolio',False)
    if council:
        if main:
            panels['Collective Learning']=council
        else:
            panels['Library']+=council
    artwork=small(Path(__file__).with_name('art.json')).replace(b'\r\n',b'\n')
    check(hashlib.sha256(artwork).hexdigest()=='31e550f06a13040bdf2074cb83f5cbd52a028dffb0a5da385a3c7c085c136843','Unverified artwork')
    ART_URL,LOGO_URL,ATLAS_URL=json.loads(artwork)
    html=gold_shell('The Order of Thoth' if main else 'Specialist Mastery',
        data['project']+'   ·   '+data['day'],combine('Hero'),panels,ART_URL,LOGO_URL)
    style='.gold-avatar,.avatar{background:black url('+ATLAS_URL+') no-repeat;background-size:400% 300%;border-radius:50%;flex-shrink:0}'
    for i,key in enumerate(ROLES):
        style+=f'.avatar.gold-{key}{{background-position:{i%4*100/3:.4f}% {i//4*50}%}}'
    return html.replace('</style>',style+'</style>',1)


def action(db, project, args):
    def one(sql, *params):
        row = db.execute(sql, params).fetchone()
        return row[0] if row else None
    mode = one('SELECT mode FROM settings WHERE project=?',project) or 'suggest'
    automation=one('SELECT state FROM automation WHERE project=?',project) or 'on'
    main=one('SELECT project FROM authority')==project
    op = args.command
    keep_counts=False
    if op=='configure':
        keep_counts=delegation.first_mode(db,project,args.mode)
    if main and (op=='configure' and args.mode=='isolated' or op=='automation' and args.state=='off'):
        db.execute('DELETE FROM new_project_consent WHERE project=?',(project,))
    if (op=='configure' and (args.mode=='isolated' or (not main and args.mode!='private'))) or (op=='automation' and args.state=='off'):
        withdraw_methods(db,project)
    if (op=='configure' and args.mode!=mode) or (op=='automation' and args.state=='off'):
        council.withdraw(db,project)
        if not keep_counts:
            delegation.withdraw_counts(db,project)
    if op=='wisdom':
        return delegation.wisdom(db,project,args,main,mode,automation)
    if op=='council':
        check(automation=='on','Automatic Sage is disabled for this project')
        return council.action(db,project,mode,args)
    if op == 'configure':
        db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',(project,args.mode))
        return {'mode':args.mode}
    if op == 'register-main':
        db.execute('INSERT INTO authority VALUES(1,?)',(project,))
        return {'main':True}
    if op in ('automation','model-source') and args.state=='off':
        db.execute('DELETE FROM skill_adapter WHERE project=?',(project,))
        delegation.stop_intervals(db,project)
        # A partial metering window cannot become complete again on resume.
        db.execute('''DELETE FROM meter WHERE project=? AND assignment IN
            (SELECT id FROM assignments WHERE project=? AND closed IS NULL)''',(project,project))
        db.execute('UPDATE assignments SET channel=NULL WHERE project=? AND closed IS NULL',(project,))
    if op=='automation':
        db.execute('INSERT OR REPLACE INTO automation VALUES(?,?)',(project,args.state))
        return {'automation':args.state,'mode':mode}
    if op == 'status':
        return {'mode':mode,'main':main,'automation':automation}
    if op=='compare-guides':
        sample=json.loads(sys.stdin.buffer.read(16385))
        check(isinstance(sample,list) and 2<=len(sample)<=32,'Need paired trials and controls')
        keys=set()
        results=[]
        for pair in sample:
            check(isinstance(pair,dict) and set(pair)=={'case','kind','original','draft'},'Expected matched pairs')
            key=pair['case']
            check(isinstance(key,str) and re.fullmatch('[a-zA-Z0-9._-]{1,80}',key)
                  and key not in keys and pair['kind'] in ('target','control'),'Invalid case')
            keys.add(key)
            left,right=pair['original'],pair['draft']
            for row in (left,right):
                check(isinstance(row,dict) and set(row)=={'model','effort','pass','words'}
                      and known_identifier(row['model']) and len(row['model'])<=80
                      and isinstance(row['effort'],str) and re.fullmatch('[a-zA-Z0-9._-]{1,80}',row['effort'])
                      and row['effort'].lower() not in ('unknown','auto')
                      and type(row['pass']) is bool and type(row['words']) is int and row['words']>0,
                      'Incomplete comparison')
            check(all(left[k]==right[k] for k in ('model','effort')),'Unmatched settings')
            results.append(right['pass'] and right['words']<left['words'])
        check(len({p['kind'] for p in sample})==2,'Missing nearby control')
        return dict(pairs=len(results),eligibleForReview=all(results),
                    regressions=sum(p['original']['pass'] and not p['draft']['pass'] for p in sample))
    if op=='retrospective':
        result=one('SELECT data FROM cpd WHERE project=? AND event=?',project,args.id)
        check(result,'Unknown review')
        return json.loads(result)
    if op in ('library','brief'):
        result=library_action(db,project,mode,args)
        if op=='brief':
            check(args.assignment or not (args.goal or args.direct),'Assignment ID required')
            if args.assignment:
                check(automation=='on','Automatic Sage is disabled for this project')
                result['ledger']=dict(id=args.assignment,acceptance=FIRST_RULE[args.role],fields=role_fields(args.role))
            delegation.prepare(db,project,args,result)
        if op=='brief' and result.get('enabled'):
            result['review']=peer_plan(args.role,args.risk,args.task)
            rows=observations(db,project)
            if automation=='on' and mode!='isolated':
                hint=council.follow_up(db,project,mode,rows,args.role,args.task)
                if hint:
                    result['followUp']=hint
                    if hint['step']=='test':
                        # A generated trial handle has no lesson history yet.
                        # Keep free-form evidence out of the assignment brief.
                        source=next(r for r in rows if r['id']==hint['event'])
                        if slug(source.get('evidence')):
                            hint['sourceEvidence']=source['evidence']
                        hint['action']='Check history --event EVENT. Report --lesson and --level only for actual use. Set --repeat only if checked.'
                    else:
                        hint['action']='Check a different task without this lesson. Use fresh evidence.'
            kit=toolkit(db,project,args.role,[r for r in rows if r.get('scope')!='task'],args.task,args.risk,args.stack)
            result['kit']={k:v[:2] for k,v in kit.items() if v}
            advice=adaptive_coach(args.role,rows)
            if advice['focus']:
                result['coaching']={k:advice[k] for k in ('focus','advice','trend','review')}
            if len(encode(result).encode())>2450:
                result['kit'].pop('optional',None)
                result['limited']=True
            for key in ('shared','skills','retrospective','setbacks','personal','project','lessons'):
                if key=='personal' and len(encode(result).encode())>2450:
                    # Drop the extra explanation before sacrificing the offer.
                    if 'followUp' in result:
                        result['followUp'].pop('action',None)
                        result['followUp'].pop('sourceEvidence',None)
                        if len(encode(result).encode())>2450:
                            result.pop('followUp')
                while len(encode(result).encode())>2450 and result[key]:
                    result[key].pop()
                    result['limited']=True
            if 'route' in result and len(encode(result).encode())>2450:
                result.pop('coaching',None)
                result['route'].pop('last',None)
            check(len(encode(result).encode())<=2450,'Brief size limit exceeded')
        if op=='brief' and args.assignment:
            start_assignment(db,project,args,result)
            if args.lean:
                delegation.trim_brief(result)
        return result
    if op=='ledger':
        if args.operation=='hook' and automation!='on':
            return {}
        check(automation=='on','Automatic Sage is disabled for this project')
        return ledger_action(db,project,args)
    if op=='mastery':
        rows=[r for r in observations(db,project) if r['role']==args.role and r.get('scope')!='personal'
              and (not args.task or args.task==r['task'])]
        tasks=[r for r in rows if r.get('trigger')=='task']
        return dict(role=TITLES[args.role],metrics=measurement(tasks),skills=skill_stats(tasks),
            skillPerformance=skill_performance(db,project,args.role,tasks),
            coaching=adaptive_coach(args.role,rows),indicators=role_metrics(args.role,tasks),coverage=coverage(tasks),
            competencies=competencies(db,project,args.role,tasks),toolkit=TOOLKITS[args.role],
            openReviews=[dict(event=r['id'],plan=peer_plan(args.role,r.get('risk','standard'),r['task']))
                         for r in peer_summary(tasks)[-10:]],
            preferenceCandidates=preference_candidates(rows))
    if op=='practical':
        check(automation=='on' and args.role in profiles(Path.cwd().resolve(),main),'Role unavailable')
        return practical_action(db,project,args,adaptive_coach(args.role,observations(db,project)))
    if op=='model-source':
        db.execute('INSERT OR REPLACE INTO attribution VALUES(?,?)',(project,args.state))
        return {'modelSource':args.state}
    if op in ('checkpoint','sweep','academy'):
        check(automation=='on','Automatic Sage is disabled for this project')
    if op=='skills' and args.operation=='adapter':
        if args.state=='on':
            check(automation=='on' and opted_in(db,project),'Require automatic Sage and direct attribution')
            db.execute('INSERT OR IGNORE INTO skill_adapter VALUES(?)',(project,))
        elif args.state=='off':
            db.execute('DELETE FROM skill_adapter WHERE project=?',(project,))
        return dict(adapter='on' if one('SELECT 1 FROM skill_adapter WHERE project=?',project) else 'off')
    if op=='skills' and args.operation=='sharing':
        if args.state=='on':
            check(automation=='on' and mode!='isolated' and (main or mode=='private'),
                  'Require active Main or private local contributions')
            db.execute('INSERT OR IGNORE INTO method_consent VALUES(?,?)',(project,now()))
        elif args.state=='off':
            withdraw_methods(db,project)
        since=one('SELECT since FROM method_consent WHERE project=?',project)
        return dict(sharing='on' if since else 'off',since=since)
    if op=='skills':
        check(automation=='on','Automatic Sage is disabled for this project')
        return skills_action(db,project,main,args)
    if op=='academy':
        return academy_action(db,project,main,args)
    if op=='sweep':
        check(not args.active_projects or (main and mode!='isolated'),'Active project counts require non-isolated Main')
        alerts=[]
        result=sweep(db,project,[args.period],observations(db,project),alerts,args.active_projects)
        result['candidate']=council.discover(db,project,mode,observations(db,project),automatic=True)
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
        if op=='checkpoint':
            entry.pop('compact')
            if not args.roster:
                entry.pop('roster')
            check(not args.roster or args.trigger=='goal','Roster belongs on goal close')
            check(not (args.no_skills and args.skill),'Conflicting skill evidence')
            for k in EXTRA+MASTERY_FIELDS+('stage','goal','diagnosis','focus'):
                if entry.get(k) is None:
                    entry.pop(k,None)
            if args.trigger=='task' and args.scope!='personal':
                merge_uses(db,project,entry)
            finish_assignment(db,project,entry)
            delegation.task_fields(db,project,entry)
            validate_mastery(entry)
            if entry.get('skill'):
                sources=dict(db.execute('SELECT name,source FROM skill_invocations WHERE project=? AND assignment=?',(project,args.id)))
                for item in entry['skill']:
                    if item['name'] in sources:
                        item['source']=sources[item['name']]
            if entry['model']=='auto':
                previous=one('SELECT data FROM events WHERE project=? AND id=?',project,args.id)
                enabled=one('SELECT state FROM attribution WHERE project=?',project)=='on'
                entry['model']=args.model=(json.loads(previous)['model'] if previous else
                    effective_model() if enabled and args.scope!='personal' and not entry.get('delegate') else 'unknown')
            if entry.get('stage'):
                check(args.lesson and args.scope!='personal' and args.trigger=='approval',
                      'Stage changes require a local lesson approval')
        elif args.model=='auto':
            raise ValueError('Use a known model or unknown for manual records')
        if op=='record':
            check(not one('SELECT 1 FROM assignments WHERE project=? AND id=?',project,args.id),'Reserved assignment ID')
            check(any(entry[k] is not None for k in ('first_pass','correct','redo','repeat','level')), 'Missing outcome')
        args.model=entry['model']
        args.correct=entry.get('correct')
        args.redo=entry.get('redo')
        args.first_pass=entry.get('first_pass')
        check(all(x is None or 0<=x<=1e12 for x in (entry.get('tokens'),args.redo,args.seconds)), 'Invalid measurement')
        if args.first_pass == 1:
            check(args.correct!=0 and not args.redo,'First-pass success contradicts failure or rework')
        if args.level and args.level!='unrecorded':
            check(args.lesson and (args.level not in ('validated','adapted') or args.correct==1), 'Need lesson and successful validation')
        at=now()
        if op=='checkpoint':
            # Automatic records take opaque references, never narrative content or paths.
            for key in ('id','evidence','lesson','task','model','release','goal'):
                value=entry.get(key)
                check(value is None or re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',value),
                      'Use a short opaque identifier for '+key)
            prior=one('SELECT data FROM events WHERE project=? AND id=?',project,args.id)
            if prior:
                original=json.loads(prior)
                for field in ('changes','active_eligible','coordination','coordination_shared'):
                    original.pop(field,None)
                check(original==entry,'Checkpoint ID already binds different evidence')
                return {'recorded':args.id,'replayed':True,'alerts':[],'sweeps':[],'signals':[]}
            check_resolution(db,project,entry)
            if args.trigger=='goal':
                check(args.goal and args.role=='chief' and args.scope!='personal','Goal close needs a Vizier goal ID')
                check(not db.execute('''SELECT 1 FROM events WHERE project=? AND json_extract(data,'$.goal')=?
                      AND json_extract(data,'$.trigger')='goal' ''',(project,args.goal)).fetchone(),'Goal already reviewed')
                reconcile(db,project,args.goal,args.roster)
            if args.focus and args.problem:
                check(args.focus==args.problem,'Conflicting focus and classification')
            if args.lesson and args.scope!='personal':
                prior_state=lessons(observations(db,project)).get((args.role,args.lesson),{})
                stage=prior_state.get('stage')
                check(stage!='retired','Retired lesson requires a new identifier')
                if args.stage:
                    check(stage and (args.stage=='retired' or
                          (args.stage=='established' and stage=='validated' and args.correct==1
                           and not set(signals(entry)) & {'repeat','failure','missed','correction'})),
                          'Establishment needs prior validation and successful independent review')
                if args.scope=='universal' and args.level in ('validated','adapted'):
                    check(not args.stage and not set(signals(entry)) & {'repeat','failure','missed','correction'},
                          'Cannot promote a disputed observation')
            supplied=[k for k in FIELDS if k!='role' and entry[k] is not None]
            check(not supplied or len(supplied)==len(FIELDS)-1,'Supply the full bounded classification or omit it')
            entry['active_eligible']=mode=='private' and args.scope!='personal'
            delegation.assess(db,project,entry,main,mode)
            periods=[p for p in PERIODS if due(db,project,p,at)]
            rows=observations(db,project) if args.trigger=='task' or periods else []
            if args.trigger=='task' and args.scope!='personal':
                entry['changes']=changes(entry,rows)
        db.execute('INSERT INTO events VALUES(?,?,?,?)',(project,args.id,at,encode(entry)))
        if op=='record':
            return {'recorded':args.id,'attribution':'reported'}
        alerts=[]
        flags=signals(entry)
        for kind in flags:
            if kind in ('repeat','missed','failure','correction','model','release'):
                notify(db,project,alerts,kind,args.id,role=args.role)
        if args.lesson and args.scope!='personal' and (
                args.stage=='retired' or set(flags) & {'repeat','failure','correction','missed'}):
            # Withdraw pending local suggestions only. Submitted reviews retain their history.
            db.execute('''DELETE FROM pending WHERE project=? AND event IN
                (SELECT id FROM events WHERE project=? AND json_extract(data,'$.role')=?
                 AND json_extract(data,'$.lesson')=?)''',(project,project,args.role,args.lesson))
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
        if entry.get('scope')!='personal' and entry.get('risk') and not peer_pass(entry):
            plan=peer_plan(args.role,entry['risk'],args.task)
            if plan:
                notify(db,project,alerts,'peer-review',args.id,role=args.role,reviewer=plan['name'])
        if entry.get('preference') and entry['preference'] in preference_candidates(observations(db,project)):
            notify(db,project,alerts,'preference-candidate',entry['preference'],role=args.role)
        lead=None
        if args.trigger=='goal':
            lead=council.discover(db,project,mode,observations(db,project),args.goal)
        if args.trigger in ('task','goal') and args.scope!='personal' and not periods and mode=='private':
            council.retry(db,project,mode,rows if args.trigger=='task' else observations(db,project))
        progress={}
        if (args.trigger=='task' and args.scope in ('project','universal') and mode!='isolated'
                and automation=='on' and library_enabled(db,project)):
            hint=council.progress(db,project,mode,rows,rows[-1])
            if hint:
                progress['followUp']=hint
        cpd=continuous(db,project,entry,at,comparison)
        summary=sweep(db,project,periods,rows,alerts) if periods else None
        instructions=charter_health(db,project,alerts) if args.trigger=='instructions' and not periods else None
        return dict(recorded=args.id,development=cpd,attribution='reported',replayed=False,signals=flags,comparison=comparison,
                    routing=routing,candidate=lead,sweeps=periods,summary=summary,health=instructions,**progress,
                    attention=attention(db,project,mode,main,alerts),alerts=alerts)
    if op in ('report','benchmark','history'):
        rows = observations(db,project)
        rows = [r for r in rows if (not args.role or r['role']==args.role) and (not args.lesson or r['lesson']==args.lesson)]
        if op=='history':
            return [r for r in rows if not args.event or r.get('id')==args.event]
        check(2<=args.window<=1000,'Window must be 2 through 1000')
        return report(rows,args.window)
    if op in ('collect','contribute','export'):
        check(mode!='isolated' and automation=='on','Contributions disabled')
        raw = one('SELECT data FROM events WHERE project=? AND id=?',project,args.event)
        check(raw,'Unknown local observation')
        event = json.loads(raw)
        check(event['scope']=='universal' and event['level'] in ('validated','adapted'), 'Need validated universal candidate')
        check(council.eligible(event,lessons(observations(db,project))),'Lesson is no longer eligible')
        closed=one("SELECT 1 FROM council_cases WHERE project=? AND json_extract(outcome,'$.state') IN ('withdrawn','dismissed') AND json_extract(outcome,'$.validation')=?",project,args.event)
        check(not closed,'Council case closed')
        item = {k:getattr(args,k) for k in FIELDS if k!='role'}
        item['role'] = event['role']
        key = validate(item)
        if event.get('origin'):
            check(item=={k:event[k] for k in FIELDS},'Classification differs from reviewed evidence')
        if op=='collect':
            if mode=='suggest':
                council.preview(db,project,args.event,key)
            return {'candidate':item, 'digest':key,'mode':mode}
        if op=='export':
            check(mode=='manual' and args.approve==key, 'Manual mode and matching approval required')
            return item
        check(mode=='private' or (mode=='suggest' and args.approve==key and one(
              'SELECT 1 FROM council_previews WHERE project=? AND event=? AND key=?',project,args.event,key)),
              'Contribution needs a current preview and permission')
        check(not args.approve or args.approve==key,'Changed proposal')
        return {'submitted':submit(db,project,args.event,item)}
    check(one('SELECT project FROM authority')==project, 'Use the registered main checkout')
    if op=='import':
        check(council.receiving(db),'Main is unavailable')
        raw=sys.stdin.buffer.read(4097)
        check(len(raw)<=4096,'Oversized import')
        item=json.loads(raw)
        key=validate(item)
        check(args.approve==key,'Import digest mismatch')
        db.execute('INSERT OR IGNORE INTO proposals VALUES(?,?)',(key,encode(item)))
        return {'imported':key}
    if op=='review':
        return [dict(id=k,proposal=item,roleLabel=TITLES[item['role']],projects=support,
                     history=[dict(at=t,state=s,evidence=e) for t,s,e in db.execute('SELECT at,state,evidence FROM decisions WHERE id=? ORDER BY rowid',(k,))],
                     state=one('SELECT state FROM decisions WHERE id=? ORDER BY rowid DESC LIMIT 1',k) or 'inbox')
                for k,body,support in db.execute('''SELECT p.id,p.data,count(v.project) FROM proposals p
                    LEFT JOIN votes v ON v.id=p.id GROUP BY p.id ORDER BY count(v.project) DESC,p.rowid''')
                for item in [json.loads(body)]]
    if op=='decide':
        check(council.receiving(db),'Main is unavailable')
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
                check(small(target,max(len(before),65536))==before,'Changed')
                os.replace(temp,target)
        finally:
            temp.unlink(missing_ok=True)


PRACTICE = _STATIC['PRACTICE']


# Pair each role's exercise with an observable result, independent of model scores.
COACHING_GOALS = _STATIC['COACHING_GOALS']


def coaching(role, rows, info):
    goal, criterion = COACHING_GOALS[role]
    tasks = [r for r in rows if r.get('trigger', 'task') == 'task']
    sample = tasks[-10:]
    lines = ['', '## Individual Development Plan', '', goal, PRACTICE[role],
             f'**Pass Criterion** - {criterion}', '',
             '### Evidence Coverage', '',
             f'Latest {len(sample)} of {len(tasks)} tasks. Missing values stay unscored. '
             'Unknown models inform practice only.']
    # Each binary measure has its own denominator. Missed requirements are a
    # diagnostic lead, never proof that a lesson was available or applied.
    checks = (
        ('Quality', 'correct', 1, 'correct outcomes', 'Run the original acceptance check before handoff.'),
        ('Judgment', 'judgment', 1, 'sound decisions', 'Compare one alternative against the controlling constraint.'),
        ('Learning', 'missed', 0, 'tasks without missed requirements', 'Recall the relevant lesson and verify that it applies before starting.'),
        ('Adaptability', 'adaptability', 1, 'successful adjustments', 'Change one condition and retest the revised approach.'),
        ('Collaboration', 'collaboration', 1, 'successful handoffs', 'Have the recipient confirm the expected result and open risks.'),
    )
    for name, field, target, description, advice in checks:
        values = [r[field] for r in sample if r.get(field) is not None]
        successes = values.count(target)
        result = f'{successes}/{len(values)} {description}' if values else 'unmeasured'
        lines.append(f'- {name} ({field}) - {result}.')
        if successes < len(values):
            lines.append(f'  Practice next time. {advice}')
    costs = []
    for field in ('redo', 'tokens', 'seconds'):
        values = [r[field] for r in sample if r.get(field) is not None]
        costs.append(f'{field} total {sum(values):g} across {len(values)} tasks' if values else f'{field} unmeasured')
    lines.append('- Efficiency - ' + ', '.join(costs) + '.')
    if any(r.get('redo') for r in sample):
        lines.append('  Check the highest-risk assumption before implementation and track rework on the next attempt.')
    lines.extend(['', 'Missed requirements alone cannot establish learning. Verify lesson use separately. '
                  'Compare effort only for matched work with correctness preserved.', '',
                  '### Coaching Follow-Up', ''])

    def gaps(row):
        keys = [key for _, key, target, _, _ in checks if row.get(key) is not None and row[key] != target]
        return keys + [key for key in ('redo', 'repeat') if row.get(key)]

    def matched(a, b):
        return (known_identifier(a.get('model')) and a.get('task')
                and (a['model'], a['task']) == (b.get('model'), b.get('task')))

    issue = next((i for i in range(len(tasks)-1, -1, -1) if gaps(tasks[i])), None)
    if issue is None:
        lines.append('Establish a baseline on the next applicable task. Record correctness and one unmeasured dimension if observable.')
    else:
        prior = tasks[issue]
        fields = gaps(prior)
        lines.append('Recheck ' + ', '.join(fields) + ' alongside correctness on the next matching task.')
        comparable = [r for r in tasks[issue+1:] if matched(prior, r)]
        complete = [r for r in comparable if r.get('correct') == 1 and all(r.get(k) is not None for k in fields)]
        # A later setback would itself be the latest issue.
        if not comparable:
            lines.append('No matching follow-up yet. A known model and task type are required.')
        else:
            lines.append(f'{len(complete)} of {len(comparable)} later tasks with the same known model and task type '
                         'reported correct outcomes and met all affected checks. Confirm the exercise was used before attributing improvement.')

    lines.extend(['', '## Practice Portfolio', ''])
    examples = [
        ('Review', lambda r: gaps(r) or r.get('trigger') in ('failure', 'repeat', 'correction')),
        ('Lesson use', lambda r: r.get('level') in ('validated', 'adapted') and r.get('correct') == 1),
        ('First pass', lambda r: r.get('first_pass') == 1 and r.get('correct') == 1 and not gaps(r)),
    ]
    shown = set()
    for label, select in examples:
        for row in reversed(rows):
            ref = row.get('id')
            if (row.get('trigger') not in TRIGGERS or not isinstance(ref, str)
                    or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', ref) or ref in shown or not select(row)):
                continue
            shown.add(ref)
            detail = (', '.join(gaps(row)) or row['trigger']) if label == 'Review' else (
                row['level'] if label == 'Lesson use' else 'correct')
            lines.append(f'- {label} - checkpoint `{ref}` ({detail}).')
            break
    if not shown:
        lines.append('No qualifying checkpoint examples yet.')
    lines.extend(['', '### Instruction Review', ''])
    prior_words = info.get('previous_words')
    growth = 0
    if prior_words and prior_words.keys() == info['words'].keys():
        growth = sum(info['words'].values()) - sum(prior_words.values())
        lines.append(f'Word count change across the same files was {growth:+d}.')
    if growth > 0 or info.get('repeated') or info.get('possible_conflicts'):
        lines.append('Check for redundant instructions and conflicting exceptions with the owner. '
                     'Run compare-guides on a shorter draft and nearby control before adoption.')
    else:
        lines.append('Before adding guidance, check whether an existing rule already covers the example.')
    return lines


def follow_up(rows):
    issues={'failure','correction','missed','repeat'}
    for i in range(len(rows)-1,-1,-1):
        issue=rows[i]
        flags=issues.intersection(signals(issue))
        if not flags:
            continue
        if not known_identifier(issue.get('model')):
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
    unknown=sum(not known_identifier(row.get('model')) for row in rows)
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
    labels=dict(judgment='Judgment',adaptability='Adaptability',collaboration='Collaboration',first_pass='First-pass success',correct='Correctness',repeat='Repeated mistakes',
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
    lines.extend(coaching(role,rows,info))
    lines.extend(info.get('development',[]))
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
                old={'chief':'Chief','developer':'Developer','qa':'QA','security':'Security','documentation':'Documentation'}.get(role)
                if old:
                    original=text.replace('# '+title+' ','# '+old+' ',1).encode()
                    if existing.st_size==len(original) and small(path)==original:
                        write_view(path,text.encode(),original)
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
                paths=['.thoth/local/status.json','.thoth/local/mastery.html']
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
                rows=[r for r in observations(db,project) if r['scope']!='personal']
                pending_trials=development(db,project,selected,rows)
                write_profiles(local,selected,rows)
                snapshot=mastery_data(db,project,selected,rows,mode)
                current=[r for r in rows if r.get('generation')==1]
                if current:
                    current=[r for r in rows if r.get('generation')==1 or
                             (r.get('trigger')!='task' and r['recorded']>=current[0]['recorded'])]
                views=[mastery_data(db,project,selected,batch,mode) for batch in (current,last_month(rows))]+[snapshot]
                views[0]['council']=council.local_panel(db,project,mode,rows)
                for view in views:
                    view['caseCount']=sum(x.get('state')=='needs-validation' for x in views[0]['council']['cases'])
                save_dashboard(local/'mastery.html',views)
        return {'status':'refreshed','practicalDue':[item['key'] for item in snapshot['roles'] if item['practicalDue']] if selected else [],'dashboard':'.thoth/local/mastery.html' if selected else None,'performanceProfiles':len(selected),'academyDue':pending_trials if selected else []}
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
    for op in ('status','register-main','review','compare-guides'):
        sub.add_parser(op)
    refresh_command=sub.add_parser('refresh-status',allow_abbrev=False)
    refresh_command.add_argument('--new-install',type=Path,metavar='REVIEW_RECEIPT')
    refresh_command.add_argument('--install-transaction',metavar='UUID')
    council.parser(sub)
    skills_parser(sub,role_option)
    library_parser(sub,role_option)
    ledger_parser(sub)
    sub.choices['brief'].add_argument('--risk',choices=RISK,default='standard')
    practical_parser(sub,role_option)
    p=sub.add_parser('mastery',allow_abbrev=False)
    role_option(p,required=True)
    p.add_argument('--task',type=library_label)
    sub.add_parser('configure').add_argument('mode',choices=MODES)
    report=sub.add_parser('wisdom',allow_abbrev=False)
    choice=report.add_mutually_exclusive_group()
    choice.add_argument('--meter',choices=('on','off'))
    choice.add_argument('--sharing',choices=('on','off'))
    choice.add_argument('--new-projects',choices=('on','off'))
    choice.add_argument('--status',action='store_true')
    choice.add_argument('--portfolio',action='store_true')
    sub.add_parser('model-source').add_argument('state',choices=('on','off'))
    sub.add_parser('retrospective').add_argument('--id',required=True,type=bounded)
    p=sub.add_parser('academy',allow_abbrev=False)
    p.add_argument('--next',action='store_true')
    p.add_argument('--with-skills',action='store_true')
    p.add_argument('--tokens',type=int)
    for field in ('reserve','reservation','abandon'):
        p.add_argument('--'+field,type=bounded)
    role_option(p)
    for field in ('ticket','answers','model','session'):
        p.add_argument('--'+field,type=bounded)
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
            p.add_argument('--goal',type=bounded)
            p.add_argument('--compact',action='store_true')
            p.add_argument('--risk',choices=RISK)
            p.add_argument('--reviewer',type=str.lower,choices=ALIASES)
            p.add_argument('--review-result',choices=('pass','fail'))
            p.add_argument('--verification',choices=VERIFY)
            for field in ('competency','review-ref','resolves','preference'):
                p.add_argument('--'+field,type=bounded)
            for field in ('exception-case','avoided','independent'):
                p.add_argument('--'+field,type=int,choices=(0,1))
            p.add_argument('--first-check',choices=('pass','revise','fail','unknown','exempt'))
            p.add_argument('--reason',choices=GAPS)
            p.add_argument('--roster')
            p.add_argument('--instruction-version',type=bounded)
            p.add_argument('--no-skills',action='store_true',default=None)
            p.add_argument('--indicator',dest='indicators',action='append',type=bounded)
            p.add_argument('--skill',action='append',type=bounded)
            p.add_argument('--focus',choices=sorted(FOCUSED_CASES))
            p.add_argument('--diagnosis',choices=DIAGNOSES)
            p.add_argument('--trigger',required=True,choices=TRIGGERS)
            p.add_argument('--release',type=bounded)
            p.add_argument('--stage',choices=('established','retired'))
            for field in EXTRA:
                p.add_argument('--'+field,type=int,choices=(0,1))
            p.add_argument('--missed',type=int,choices=(0,1))
            for key,choices in FIELDS.items():
                if key!='role':
                    p.add_argument('--'+key,choices=choices)
    for op in ('report','history','benchmark'):
        p=sub.add_parser(op)
        role_option(p)
        if op=='history':
            p.add_argument('--event',type=bounded,help='Return only the named local event')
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
    delegation.options(sub.choices['brief'],sub.choices['checkpoint'])
    args=parser.parse_args()
    if args.command=='refresh-status' and (args.new_install is None)!=(args.install_transaction is None):
        parser.error('Supply --new-install and --install-transaction together')
    if getattr(args,'role',None):
        args.role=ALIASES[args.role]
    root=Path.cwd().resolve()
    check(root!=Path.home().resolve(),'Need a project directory')
    project=journal_identity(root)
    db=journal()
    try:
        with db:
            db.execute('BEGIN IMMEDIATE')
            had_counts=bool((delegation.consent(db,project) or [None])[0])
            if args.command=='refresh-status':
                output=None
                mode,enabled=db.execute("SELECT COALESCE((SELECT mode FROM settings WHERE project=?),'suggest'),COALESCE((SELECT state FROM automation WHERE project=?),'on')",(project,project)).fetchone()
                if args.new_install is not None:
                    feedback=delegation.install_feedback(db,project,root,args,mode,enabled)
                if enabled=='on' and mode!='isolated':
                    rows=observations(db,project)
                    council.retry(db,project,mode,rows)
                    council.discover(db,project,mode,rows,automatic=True)
            else:
                output=action(db,project,args)
        if args.command=='refresh-status':
            output=refresh(db,project,root)
            if args.new_install is not None:
                output['numericFeedback']=feedback
        elif args.command in ('configure','register-main','record','checkpoint','sweep','decide','import','contribute','automation','council') or getattr(args,'save',False):
            refreshed=refresh(db,project,root)
            if args.command=='checkpoint' and not output.get('replayed') and args.trigger in ('task','goal','milestone','release') and args.scope!='personal':
                due=refreshed.get('practicalDue',[])
                if args.role in due or (due and args.trigger!='task'):
                    output['practicalDue']=TITLES[args.role if args.role in due else due[0]]
            if args.command in ('checkpoint','sweep') and refreshed.get('academyDue'):
                output['academyDue']=refreshed['academyDue']
        elif ((args.command=='skills' and args.operation in ('screen','exam','review'))
              or (args.command=='academy' and (args.answers or args.abandon or args.reserve))
              or (args.command=='practical' and args.submit)
              or (args.command=='library' and (args.operation in ('on','off') or output.get('saved')))):
            refresh(db,project,root)
        if args.command=='brief' and args.assignment:
            refresh(db,project,root)
        if (args.command in ('checkpoint','configure','automation','refresh-status','sweep','register-main','decide','import','contribute','council')
                or args.command=='wisdom' and args.sharing
                or args.command=='skills' and args.operation=='sharing' and args.state!='status'):
            state=refresh_portfolio(db,project,had_counts or args.command=='contribute' or args.command=='wisdom')
            if args.command in ('refresh-status','wisdom'):
                output['portfolio']=state
        if args.command=='checkpoint' and args.compact:
            practical=output.get('practicalDue')
            lead=output.get('candidate')
            follow_up=output.get('followUp')
            routing=output.get('routing')
            review=output.get('development') or {}
            output=dict(recorded=output['recorded'],replayed=output['replayed'],
                        alerts=[item['kind'] for item in output['alerts']],
                        checks=review.get('checks',[]),phase=review.get('phase'),
                        repeat=review.get('repeated',False),sweeps=output['sweeps'],
                        queued=len(output.get('academyDue',[])),
                        pending=sum(len(items) for items in output.get('attention',{}).values()))
            if routing and routing['state']!='local':
                output['routing']={k:routing[k] for k in ('state','digest') if k in routing}
            if follow_up:
                output['followUp']=follow_up
            if lead:
                output['candidate']={k:lead[k] for k in ('event','role','signal')}
            if practical:
                output['practicalDue']=practical
            if review.get('retrospective'):
                output['retrospective']=review['retrospective']
        if args.command=='checkpoint' and args.scope!='personal':
            if args.trigger=='task':
                entry=json.loads(db.execute('SELECT data FROM events WHERE project=? AND id=?',(project,args.id)).fetchone()[0])
                if args.compact:
                    # 'repeat' is the coaching signal. Only the recorded check
                    # can distinguish an explicit zero from missing evidence.
                    output['repeatCheck']=entry.get('repeat')
                    if entry.get('opportunity'):
                        output['priorUse']='reported' if entry.get('used_prior') else 'unreported'
                if 'coordination' in entry:
                    output['coordination']=entry['coordination']['advice']
                gaps=ledger_gaps(entry)
                if not entry.get('skill') and not entry.get('no_skills'):
                    gaps.append('skills')
                if gaps:
                    output['unmeasured']=gaps
            if args.trigger in ('goal','release','milestone'):
                pending=[key for key,raw in db.execute('SELECT id,spec FROM assignments WHERE project=? AND closed IS NULL',(project,))
                         if not args.goal or json.loads(raw)['goal']==args.goal]
                if pending:
                    output['unfinished']=pending[:12]
            if refreshed.get('status')=='skipped' and (root/'.thoth/local').is_dir():
                output['view']='skipped'
        print(encode(output))
    finally:
        db.close()


def load_council():
    from types import ModuleType
    path=Path(__file__).with_name('council.py')
    source=small(path,256*1024).replace(b'\r\n',b'\n')
    check(hashlib.sha256(source).hexdigest()=='84cac56c27a5acf88eec4ba669aa8080eec7a27010fc9c1b44762ade9c05383e','Unverified Council helper')
    module=ModuleType('thoth_council')
    for key in ('ROLES','TITLES','FIELDS','known_identifier','lessons','signals','weakness','setback','summarize','submit',
                'validate','encode','digest','observations','route','check','bounded','now','peer_pass'):
        setattr(module,key,globals()[key])
    exec(compile(source,str(path),'exec'),vars(module))
    return module


council=load_council()


def load_delegation():
    from types import ModuleType
    path=Path(__file__).with_name('delegation.py')
    source=small(path,256*1024).replace(b'\r\n',b'\n')
    check(hashlib.sha256(source).hexdigest()=='b512bc502b06e4b81361cc6ec7a709e20590c54f5b9d51c7ea944d90c2bbdf2b','Unverified delegation helper')
    module=ModuleType('thoth_delegation')
    for key in 'opted_in channel digest now observations gold_icon ALIASES PRACTICE RESPONSIBILITY ROLES ROLE_INDICATORS TITLES TOOLKITS check collective_counts collective_methods collective_summary combined_usage council coverage encode install_intent known_identifier measurement merge_public_methods peer_plan peer_summary plain public_methods role_metrics slug small usage_counts'.split():
        setattr(module,key,globals()[key])
    exec(compile(source,str(path),'exec'),vars(module))
    return module


delegation=load_delegation()
for _key in 'effective_model ledger_snapshot withdraw_methods publish_counts local_date last_month portfolio_data'.split():
    globals()[_key]=getattr(delegation,_key)


if __name__=='__main__':
    try:
        main()
    except (ValueError,OSError,sqlite3.Error,RecursionError) as error:
        print(str(error),file=sys.stderr)
        sys.exit(1)
