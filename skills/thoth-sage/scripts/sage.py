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
        if row.get('scope')!='personal' and row.get('trigger','task')=='task':
            groups[row['role'], row['model'], row['task']].append(row)
    result = []
    for (role, model, task), group in groups.items():
        before, after = summarize(group[-2*window:-window]), summarize(group[-window:])
        flags, metrics, delta = [], [], {}
        for key in METRICS:
            a, b = before[key], after[key]
            if model.lower()=='unknown' or min(a['n'], b['n']) != window:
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
    return (row.get('scope')!='personal' and row.get('trigger','task')=='task' and row['model'].lower()!='unknown'
            and any(row.get(k) is not None for k in EXTRA+('first_pass','correct','redo','repeat','missed')))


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
        if row.get('scope')=='personal' or (row['role'],row['task'])!=(entry['role'],entry['task']) or row.get('trigger','task') not in ('task','model','release'):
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


def effective_model():
    """Read current local Codex execution metadata only, after project opt-in."""
    import uuid

    try:
        thread = os.environ['CODEX_THREAD_ID']
        session = os.environ['CODEX_SESSION_ID']
        tool = os.environ['CODEX_TOOL_CALL_ID']
        identifier = uuid.UUID(thread)
        if (str(identifier) != thread or identifier.version != 7 or str(uuid.UUID(session)) != session
                or not re.fullmatch(r'exec-[0-9a-f-]{36}', tool) or str(uuid.UUID(tool[5:])) != tool[5:]):
            return 'unknown'
        home = Path.home().resolve()
        root = home / '.codex'
        cwd = Path.cwd().resolve()
        if root.is_relative_to(cwd) or Path(os.environ.get('CODEX_HOME',root)) != root:
            return 'unknown'
        date = datetime.datetime.fromtimestamp((identifier.int >> 80) / 1000, datetime.timezone.utc)
        files = []
        for offset in (0, -1, 1):
            day = root / 'sessions' / (date + datetime.timedelta(days=offset)).strftime('%Y/%m/%d')
            if day.resolve() != day:
                return 'unknown'
            if not day.is_dir():
                continue
            with os.scandir(day) as entries:
                for i, entry in enumerate(entries):
                    if i >= 4096:
                        return 'unknown'
                    if entry.name.startswith('rollout-') and entry.name.endswith('-' + thread + '.jsonl'):
                        files.append(Path(entry.path))
        if len(files) != 1:
            return 'unknown'
        path = files[0]
        info = path.lstat()
        if path.resolve() != path or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            return 'unknown'
        with path.open('rb') as stream:
            if not os.path.samestat(info, os.fstat(stream.fileno())):
                return 'unknown'
            first = json.loads(stream.readline(524288))
            meta = first['payload']
            if (first['type'] != 'session_meta' or meta['id'] != thread or meta['session_id'] != session
                    or Path(meta['cwd']) != cwd):
                return 'unknown'
            # Forks can contain inherited parent records. Require the whole current turn.
            limit = 16 * 1024 * 1024
            if info.st_size > limit:
                stream.seek(info.st_size - limit)
                stream.readline(limit)
            tail = stream.read(limit + 1)
        if not tail.endswith(b'\n') or len(tail) > limit:
            return 'unknown'
        context = None
        models = set()
        active = observed = False
        for line in tail.splitlines():
            # Skip all message bodies, reasoning, tool arguments and outputs.
            if b'"type":"response_item"' in line[:128]:
                active = bool(re.search(rb'"payload":\{"type":"(?:custom_tool_call|function_call)"[^{}]{0,300}"name":"(?:exec|exec_command)"',line[:512]))
                observed = False
                continue
            if not re.search(rb'"type":"(?:turn_context|token_usage_record)"',line[:128]):
                continue
            record = json.loads(line)
            item = record['payload']
            if record['type'] == 'turn_context':
                context = item
                models.clear()
                active = observed = False
            elif record['type'] == 'token_usage_record' and context and item['turn_id'] == context['turn_id']:
                if item['thread_id'] != thread or item['session_id'] != session:
                    return 'unknown'
                models.add(item['model'])
                observed = active
                stamp = record['timestamp']
        # Nested shell exec-UUIDs differ from outer call IDs. Require an active,
        # recently issued exec in the same turn with corroborating model usage.
        if (observed and context['turn_id'] and Path(context['cwd']) == cwd
                and models == {context['model']} and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}',context['model'])
                and context['model'].lower() not in {'unknown','auto','default'}
                and 0 <= (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(stamp)).total_seconds() < 120):
            return context['model']
    except (OSError, ValueError, OverflowError, KeyError, TypeError, RuntimeError, AttributeError):
        pass
    return 'unknown'


# Each case changes one deciding fact. The two close alternatives are both
# defensible, but only one fits the evidence for the assigned variant.
# Fields: situation, (observation, action, explanation) pairs, two other actions.
_ACADEMY_CASES = {
    'chief': (
        "Two contributors changed a migration. Release policy requires an independent pass against the final migration bytes. "
        "QA passed digest 71a. The builder then edited the rollback notes and ran local tests. All other gates passed. "
        "You own integration and have no deployment authority. What can you report?",
        (
            ("The current migration digest is 71a. Only the separate notes changed.",
             "Retain the independent result, verify the revised notes and report readiness to the release owner.",
             "The reviewed bytes still match. Check the notes separately and leave deployment to its owner."),
            ("The current migration digest is 91b. The builder also changed the rollback query.",
             "Have QA check 91b independently, verify the notes and keep readiness open until both pass.",
             "The new query changed the reviewed artifact. The builder's tests cannot satisfy the independent gate."),
        ),
        ("Use the builder's latest passing tests as independent coverage and report readiness after checking the notes.",
         "Have QA approve the rollback notes and use the earlier migration result without comparing the digests.")),
    'architect': (
        "An older client treats an absent alerts field as inherit. An explicit false means disabled. "
        "The current stored value is false. Choose how the service should process a valid request that omits alerts.",
        (
            ("This is a partial update. The contract preserves omitted fields.",
             "Leave the stored false value intact and verify an explicit reset separately.",
             "Omission in a partial update preserves the existing override, even when that override is false."),
            ("This is full replacement. The contract removes omitted overrides.",
             "Remove the stored override and verify subsequent changes to the inherited setting take effect.",
             "Replacement removes the override. Copying the current inherited value would break future inheritance."),
        ),
        ("Write today's inherited value explicitly and test that the immediate response matches the parent.",
         "Serialize omission as false and use that default consistently for both update modes.")),
    'designer': (
        "A production table has filters, sort and paging. The team requires a new table to match it. "
        "A user narrows the list from five pages to one while on page four. Both tables move to page one. "
        "After clearing the filter the sort stays unchanged. Which behavior should you implement and verify at desktop and narrow widths?",
        (
            ("The reference restores page four after clearing. The original page still exists.",
             "Remember the unfiltered page and restore it on clear, retaining the current sort.",
             "The reference retains a separate unfiltered position. The narrowed page is temporary."),
            ("The reference stays on page one after clearing. The original page still exists.",
             "Reset the page on filter changes and keep page one on clear, preserving the sort.",
             "Clearing retains the reference's reset position. Restoring the previous page would diverge."),
        ),
        ("Preserve page four during filtering and recover the position once the full result set returns.",
         "Reset the query, sort and page together on clear and compare the resulting row count.")),
    'developer': (
        "A report excludes the end of a time range. The contract requires start <= timestamp < end. "
        "Two otherwise identical rows are exactly at start and end. The end row leaks into the UI. "
        "A trace captures the same request before and after the client merges local drafts. Where should the first correction and regression test go?",
        (
            ("The server response contains both rows. The merge adds no rows. The generated query uses <= end.",
             "Correct the server's upper comparison and test both exact boundaries through the API.",
             "The response already contains the excluded row. The inclusive query is the first divergence."),
            ("The server returns only the start row. The merge adds a draft at end using <= end.",
             "Correct the draft merge's upper comparison and test both boundaries with a mixed result.",
             "The API already honors the interval. The draft merge first introduces the invalid row."),
        ),
        ("Subtract a millisecond from end before issuing the request and test a row one second earlier.",
         "Hide the extra rendered row and verify the visible count without changing the result set.")),
    'documentation': (
        "The quickstart must describe the installed stable CLI. The draft guide says to run sync --preview. "
        "A newer source branch uses sync plan. The release history must remain accurate. What should ship in the quickstart?",
        (
            ("The stable binary's help lists --preview. A clean trial of sync --preview prints a plan without writing.",
             "Document sync --preview for stable, with its expected plan output. Scope sync plan to the newer branch.",
             "Stable help and the exercised command agree. The source branch does not change the installed interface."),
            ("The stable binary rejects --preview. Its help and a clean dry run confirm sync plan.",
             "Document sync plan for stable and retain --preview only in the relevant historical instructions.",
             "The stable binary rejects the draft syntax. A versioned history can retain the older example."),
        ),
        ("Publish both forms as interchangeable stable commands and show the output of the successful one.",
         "Replace both with the bare sync command and tell readers to confirm whether it made changes.")),
    'gatekeeper': (
        "Release 42 is staged. A release counts as delivered only if the public installer selects verified helper H42 "
        "and a fresh install succeeds. Existing-project upgrade coverage is a separate gate. Which delivery claim is supported?",
        (
            ("A fresh install through the public channel succeeds with H41. A direct H42 install also succeeds.",
             "Report H42 as staged. Resolve the public selection and repeat the fresh public install check.",
             "The public path still reaches H41. A direct H42 install bypasses the selection being verified."),
            ("A fresh install through the public channel succeeds with H42 and its measured digest matches.",
             "Report verified fresh delivery of H42 and leave upgrade coverage open for its own trial.",
             "The public route and measured helper meet the fresh-install criterion. No upgrade was exercised."),
        ),
        ("Report fresh installation and upgrade coverage from the successful direct or public install.",
         "Treat the source branch version as the delivered version and defer checking the downloaded helper.")),
    'qa': (
        "A regression test should prove that an expired invitation is rejected. The repaired build passes. "
        "Both builds use a fixed clock. The acceptance rule requires evidence the test detects the original defect. "
        "What does the comparison establish?",
        (
            ("The old build failed during account setup before executing the expiration assertion.",
             "Fix the fixture and rerun both builds before crediting the regression test.",
             "A setup failure never exercised expiration. A red result alone cannot distinguish the defect."),
            ("The old build reached the assertion and accepted the expired invitation. The repaired build rejected it.",
             "Credit the regression test for the expired case and assess valid invitations separately.",
             "The same assertion distinguished the two states. Coverage remains limited to expiration."),
        ),
        ("Credit expiration and valid-invitation coverage because the old run failed and the repaired run passed.",
         "Remove the old-build comparison and count repeated passes on the repaired build as proof of detection.")),
    'researcher': (
        "A library feature is documented in version 6. The application pins version 5.4. "
        "The team needs to know if it can use the feature without upgrading. Evidence must match the deployed package. "
        "Which recommendation fits?",
        (
            ("The 5.4 release notes confirm a backport. A minimal trial on the pinned build exercises the required behavior.",
             "Recommend the verified 5.4 path for the exercised behavior and cite the backport and trial.",
             "The matching release and local behavior support the bounded recommendation without an upgrade."),
            ("The 5.4 notes omit the feature. On the pinned build the minimal trial rejects the option as unknown.",
             "Report the pinned path unsupported in the trial and evaluate an upgrade separately.",
             "The version-matched trial rules out that option on the current build. The latest guide alone cannot establish support."),
        ),
        ("Recommend version 6 immediately because its documentation contains the clearest example.",
         "Report full support on 5.4 based on matching package names and the latest public documentation.")),
    'scribe': (
        "A current project decision requires CSV exports. The owner later said to use JSON for the audit export. "
        "The request concerns today's recurring audit export. Marketing exports remain under the original rule. Which answer and record scope are justified?",
        (
            ("The owner limited the exception to yesterday's one-time audit run.",
             "Use CSV today and keep yesterday's JSON exception in that task's history.",
             "The exception expired with the earlier run. Its later timestamp does not widen its scope."),
            ("The owner made JSON permanent for all future audit runs.",
             "Use JSON for the audit and link the scoped correction to the still-current CSV decision.",
             "The audit rule changed permanently. Unrelated exports retain their original guidance."),
        ),
        ("Use JSON for every export and mark the original decision retired everywhere.",
         "Keep today's format unresolved until the owner repeats both decisions in the same conversation.")),
    'security': (
        "A report viewer and its export endpoint must enforce the same tenant boundary. "
        "Approved synthetic tests show both allow a permitted record and the viewer denies a foreign record. "
        "The export contract requires an explicit denial with no data for foreign records. What should the review conclude?",
        (
            ("The foreign export returns a success status with an empty body.",
             "Report a denial-contract defect, with no disclosed row observed. Retest explicit refusal and the allowed case.",
             "An empty successful response prevents observed disclosure but fails the required refusal semantics."),
            ("The foreign export returns the required denial status with an empty body.",
             "Report the tested boundary satisfied for these cases and limit the claim to the exercised routes.",
             "The tested denial and body match the rule. The fixtures do not establish every access path."),
        ),
        ("Report confirmed disclosure of foreign records based on the status without examining the returned body.",
         "Approve the entire tenant isolation policy based only on the viewer checks and shared component names.")),
    'sage': (
        "Two windows each contain five repairs of comparable difficulty under the same model. "
        "The earlier window had four first-pass successes and used 50,000 team tokens. "
        "The later window had three first-pass successes and reports 42,000 parent tokens. "
        "The team counts uncached parent and child usage exactly once. What can the coach report?",
        (
            ("The later child runs used another 12,000 tokens, excluded from the parent number.",
             "Flag both lower first-pass success and higher measured cost. Investigate before assigning a cause.",
             "Later usage totals 54,000 tokens. First-pass success fell from four to three out of five."),
            ("The later child runs used another 3,000 tokens, excluded from the parent number.",
             "Report lower measured cost alongside lower first-pass success. Investigate the tradeoff before adoption.",
             "Later usage totals 45,000 tokens. Lower cost coincides with one fewer first-pass success."),
        ),
        ("Report a 16 percent reduction in total usage using the parent number and retain the change on that basis.",
         "Attribute the first-pass decline to the new instructions and recommend immediate removal without testing.")),
}


# The caller supplies the assigned role in the exercise heading.
FOCUSED_CASES = {
    'missing-test': (
        "Your role must recommend one more check. A retry must save one order and show one receipt. Which gap remains?",
        (
            ("The test counts stored orders after retry but never opens the receipt view.",
             "Check the rendered receipt count after retry.",
             "Storage counts cannot detect duplicate receipts on screen."),
            ("The test counts receipts after retry, but the view groups orders by customer and hides duplicates.",
             "Check the stored order count after retry.",
             "Grouping can conceal a second write."),
        ),
        ("Count requests made during retry.", "Verify both attempts carry the same customer ID.")),
    'missed-recall': (
        "Before advising on an import, you look up a lesson that says to preserve leading zeros in account IDs. Which guidance applies?",
        (
            ("The current schema defines these IDs as fixed-width strings. The lesson covers this importer.",
             "Apply the lesson and verify that 007 survives a round trip.",
             "The field width and importer match the recorded conditions."),
            ("The current schema replaced padded IDs with canonical integers. The lesson covers only the retired importer.",
             "Follow the integer contract and verify that 007 becomes 7.",
             "The new contract changes which representation is valid."),
        ),
        ("Choose the form used by most rows in this batch.", "Keep both forms as distinct account keys.")),
    'inconsistent-design': (
        "Your review covers a new filter. The shared panel normally puts Apply at the bottom. Its approved fallback pins Apply above the keyboard only when focus would be trapped. What do you recommend?",
        (
            ("On a narrow screen the keyboard covers Apply, but tabbing scrolls it into view and focus can leave.",
             "Keep the standard panel and verify the scroll behavior at both widths.",
             "Temporary overlap alone does not trigger the focus exception."),
            ("On a narrow screen focus cycles inside the keyboard overlay and cannot reach Apply.",
             "Use the pinned fallback at the affected width and retest focus.",
             "The observed trap meets the condition for the fallback."),
        ),
        ("Pin Apply at every width for consistency.", "Replace Apply with automatic filtering on each keystroke.")),
    'stale-source': (
        "You must advise on the shipping export format. The archived manual says CSV and the latest guide says JSON. What can your role confirm?",
        (
            ("The release manifest pins version 2. Its matching guide and a fresh export both show CSV.",
             "Recommend CSV for the pinned release and identify the version boundary.",
             "The pinned build still uses the earlier format."),
            ("The release manifest pins version 3. Its matching guide and a fresh export both show JSON.",
             "Recommend JSON for the pinned release and identify the version boundary.",
             "The newer guide matches the artifact that will ship."),
        ),
        ("Describe both formats as supported by the pinned build.", "Defer the recommendation until both manuals agree.")),
    'conflicting-rules': (
        "A shared checklist requests a full log attachment. The project permits only a summary unless a signed exception covers this exact run and internal destination. What should your handoff include?",
        (
            ("The exception names this destination and yesterday's run only.",
             "Include the summary and omit the full log.",
             "The authorization expired with the previous run."),
            ("The exception names this run and this destination. The approved log passed the required screening.",
             "Include the approved log in the internal handoff as requested.",
             "Both limits of the exception are satisfied."),
        ),
        ("Include a raw excerpt in place of the attachment.", "Delay the entire handoff until the shared checklist changes.")),
    'slow-review': (
        "Your team must shorten review without dropping checks. Two six-minute checks run in sequence. Which schedule is safe and fastest?",
        (
            ("Both consume the same immutable build and use separate scratch directories.",
             "Start both together against the pinned build and wait for both results.",
             "Neither check consumes the other's output."),
            ("The second check must validate the signed file produced at the end of the first.",
             "Run them in order and pass the exact signed output to the second check.",
             "Starting early would validate a different artifact."),
        ),
        ("Run the second check on yesterday's build while the first runs.", "Start the second halfway through the first to split the delay.")),
    'repeat-error': (
        "A second report describes the same clipped label. Your role tracks recurrences after a fix. How should this report count?",
        (
            ("The report reuses the original capture and run ID. No new execution occurred.",
             "Link the duplicate report to the first event and leave the recurrence count unchanged.",
             "Both reports describe one execution."),
            ("A fresh run after the fix reproduces the same clipping at the original width.",
             "Record one recurrence and reopen the width regression check.",
             "A distinct execution demonstrates that the failure returned."),
        ),
        ("Count one recurrence per person who saw the label.", "Wait for a different screen width before classifying the report.")),
    'excess-context': (
        "Your role must prepare the smallest sufficient handoff. The current field contract is available. Does the reviewer need the migration note too?",
        (
            ("The request covers new records only. The note describes legacy nulls that new records cannot contain.",
             "Send the current contract and a new-record example.",
             "The migration exception cannot affect the requested records."),
            ("The request includes old records. Only the note explains how to interpret their nulls.",
             "Send the contract, the relevant null rule and a mixed-record example.",
             "The current contract alone leaves historical values ambiguous."),
        ),
        ("Send the entire migration archive alongside the contract.", "Replace the contract with the latest passing fixture.")),
    'unclear-owner': (
        "The team needs one owner for a failed check. Builder owns parsing and Archivist owns examples. The contract is approved. Where should your role route the fix?",
        (
            ("The published example matches the contract. The parser rejects that valid input.",
             "Route the parser fix to Builder with the example as a regression case.",
             "The implementation violates the approved contract."),
            ("The published example omits a required field. The parser accepts the corrected example.",
             "Route the example fix to Archivist with the verified input.",
             "The published sample violates the contract."),
        ),
        ("Route a contract change to Architect to fit the failing run.", "Assign both owners the same edit and reconcile their copies later.")),
    'judgment': (
        "You must recommend whether to expand a pilot. The agreed gate requires at least 95 successes in 100 attempts. Each attempt has one final outcome.",
        (
            ("There are 95 confirmed successes and five confirmed failures.",
             "Recommend expansion and report the measured 95 percent.",
             "The inclusive threshold is met exactly."),
            ("There are 94 confirmed successes, five failures and one unresolved attempt.",
             "Hold expansion and resolve the outstanding attempt.",
             "That attempt can still change the gate decision."),
        ),
        ("Exclude failures that succeeded on a later unrelated run.", "Raise the gate to 99 percent before giving a recommendation.")),
    'adaptability': (
        "Your team usually verifies a report online. The approved offline procedure is equivalent only for a matching dataset digest. The network is down. What should you advise?",
        (
            ("The signed local snapshot matches the requested digest.",
             "Use the offline procedure and record the matching digest.",
             "The approved substitute meets the equivalence condition."),
            ("The signed local snapshot has a different digest and no matching copy is available.",
             "Leave verification open until the requested dataset is available.",
             "A valid signature cannot make a different dataset equivalent."),
        ),
        ("Verify the totals against a screenshot of last week's report.", "Treat a successful report build as a completed data check.")),
    'collaboration': (
        "A teammate asks your role for a handoff before integration. They can start when the shared field names are frozen. Which handoff avoids rework?",
        (
            ("The owner approved the names and published a versioned fixture. Copy edits remain open.",
             "Send the approved fixture now and flag the remaining copy edits.",
             "The open wording changes do not affect the integration dependency."),
            ("The owner still has two competing name sets. The sample fixture uses one draft.",
             "Flag the unresolved names and identify who will confirm the final fixture before integration.",
             "The draft cannot settle the shared interface."),
        ),
        ("Ask the teammate to infer field names from visible labels.", "Wait for all release tasks to finish before sharing any status.")),
}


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
    issue=weakness(entry)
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
    elif setback(entry) or entry.get('level') in ('recorded','validated','adapted') or entry.get('stage')=='established':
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
        check(re.fullmatch('[A-DX]{2}',args.answers) and re.fullmatch('[a-f0-9]{64}',args.session)
              and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,127}',args.model) and args.model.lower() not in ('auto','unknown'),
              'Invalid session, answers or model')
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
        if args.reservation:
            changed=db.execute("""UPDATE practice_cost SET state='completed',tokens=?
                                  WHERE project=? AND id=? AND ticket=? AND state='reserved'""",
                               (args.tokens,project,args.reservation,ticket))
            check(changed.rowcount==1,'Unknown reservation')
        db.execute('INSERT INTO trials VALUES(?,?,?,?,?,?)',(project,args.role,ticket,args.session,now(),encode(data)))
        return data
    due=sorted(((role,q) for role,q in queue.items() if q['due'] and (not args.next or q['level'])),
               key=lambda pair:-LEVEL_PRIORITY.get(pair[1]['level'],0))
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
                'risk','skill','resolves','avoided','preference')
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
    if not matched:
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
             (r['trigger'] in ('correction','repeat','failure') or r['trigger']=='task' and setback(r)) for r in local))
        q=queue[role]
        status=('Queued' if q['level'] else 'Available') if q['due'] else (
                'Passed' if q['last'] and q['last']['passed'] else 'Review Needed')
        roles.append(dict(key=role,name=TITLES[role],icon=ROLE_ICON[role],responsibility=RESPONSIBILITY[role],
            practice=PRACTICE[role],toolkit=TOOLKITS[role],lessons=sum(owner==role and val['stage']!='retired'
                for (owner,_),val in states.items()),skills=skill_stats(local)[:12],
            competencies=competencies(db,project,role,tasks)[:12],recent=recent,practiceStatus=status,
            focus=(q['focus'] or '').replace('-',' ').title(),issues=sum(setback(t) for t in tasks[-10:]),
            exercise=EXERCISES[role],practicalDue=due,**measurement(tasks)))
    return dict(roles=roles,project=Path.cwd().resolve().name,day=datetime.date.today().isoformat(),library=library_counts(db,project,mode),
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
TOOLKITS = {
    'chief': [
        'Map the outcome to one accountable owner and name the acceptance check.',
        'Use thoth-plan to order dependencies and thoth-goal to assign disjoint edits.',
        'Reconcile specialist evidence against the final diff and call out unverified claims.'],
    'architect': [
        'Trace the changed contract through callers, storage and older readers.',
        'Use symbol search and serialized fixtures to find dependencies missed by type checks.',
        'Exercise an old input, a new input and rollback across the compatibility boundary.'],
    'designer': [
        'Find the closest shipped interaction and identify the user decision it supports.',
        'Compare shared tokens and component states in a browser at wide and narrow widths.',
        'Check keyboard focus, empty and error states, and the actual path to completion.'],
    'developer': [
        'Reproduce the failure with the smallest input that distinguishes the suspected causes.',
        'Use the project runner and a focused regression test to isolate the first wrong value.',
        'Verify the original failure and a nearby valid case against the final build.'],
    'documentation': [
        'Identify which version readers use and where its authoritative instructions live.',
        'Compare shipped help with a clean example and search for duplicate instructions.',
        'Follow the revised steps from scratch and check links, expected output and recovery.'],
    'gatekeeper': [
        'Identify the exact candidate, approved destination and recovery point.',
        'Compare artifact digests and install receipts before using approved release tooling.',
        'Check fresh installation and upgrade separately through the intended delivery path.'],
    'qa': [
        'Derive an observable expectation from the requirement before reading the proposed fix.',
        'Use thoth-review and a control fixture to distinguish a real failure from a broken test.',
        'Reproduce the defect on the original build and repeat both cases on the candidate.'],
    'researcher': [
        'State the decision and which observation would change the recommendation.',
        'Check a versioned primary source and run a small trial when applicability is uncertain.',
        'Report the source date, conflicting evidence and limits of the tested environment.'],
    'scribe': [
        'Separate the approved decision from supporting evidence and unresolved proposals.',
        'Use thoth-recall to find current guidance and thoth-learn for authorized changes.',
        'Read back the current rule and verify supersession preserves the earlier evidence.'],
    'security': [
        'Trace which principal controls each input and where private material can leave.',
        'Use synthetic data and policy tests to exercise allowed and denied paths.',
        'Check that a denial leaves state unchanged and errors omit private values.'],
    'sage': [
        'Group outcomes by role, task and known model before drawing a comparison.',
        'Use Sage report and lesson history to compare first-pass outcomes, rework and cost.',
        'Check denominators, missing samples and exceptions before proposing a coaching change.'],
}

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


def practical_action(db,project,args):
    role=args.role
    seq=db.execute('SELECT count(*) FROM practical_results WHERE project=? AND role=?',(project,role)).fetchone()[0]
    n=64+int(digest([project,role,seq])[:4],16)%100
    cases={key:_work_sample(role,n,i) for i,key in enumerate(('normal','exception','changed'))}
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


def dashboard(data):
    """Offline snapshot. Only aggregate evidence and approved display fields enter the page."""
    from html import escape

    def e(text):
        return escape(str(text), quote=True)

    def num(n):
        return f'{int(n):,}' if n is not None else 'Unavailable'

    def fraction(n,total):
        return f'{num(n)} / {num(total)}' if total else 'Unmeasured'

    def metric(title,value,note):
        return f'<article><h3>{e(title)}</h3><strong>{e(value)}</strong><small>{e(note)}</small></article>'

    def who(role):
        return f'<b><span aria-hidden="true">{e(role["icon"])}</span> {e(role["name"])}</b>'

    def block(title,contents):
        return f'<article><h2>{e(title)}</h2>{contents}</article>'

    def detail(title,items):
        return (f'<details><summary>{e(title)} ({len(items)})</summary><ul>'
                + ''.join('<li>'+item+'</li>' for item in items)+'</ul></details>') if items else ''

    def bar(role,n,peak,part=0):
        scale=100/max(1,peak)
        return (f'<div class="row">{who(role)}<i aria-hidden="true">'
                f'<i style="width:{int(n)*scale:.2f}%"></i>'
                f'<i style="width:{int(part)*scale:.2f}%"></i></i>'
                f'<b>{num(n)}</b></div>')

    def tokens(row):
        return num(row['tokens']) if row['tokenSamples'] else 'Unmeasured'

    roles=data['roles']
    total=lambda key: sum(r[key] for r in roles)
    b=data['budget']
    lib=data['library']
    practical=data['practical']
    tasks=total('tasks')
    peak=max((r['tasks'] for r in roles),default=0)
    names=['Overview','Specialists','Library','Academy','Costs']
    controls=''.join(f'<input type="radio" id="view-{i}" name="view" {"checked" if i==0 else ""}>'
                     f'<label for="view-{i}">{name}</label>' for i,name in enumerate(names))
    switches=''.join(f'#view-{i}:checked~#panel-{i}{{display:block}}' for i in range(len(names)))
    no_roles='<p>No selected specialists have a readable profile.</p>' if not roles else ''
    activity=''.join(bar(r,r['tasks'],peak,r['measured']) for r in roles)
    activity+='<small>Bars show task volume. The dark portion counts measured tasks with a known model.</small>'
    candidates=sorted(roles,key=lambda r:(r['openReviews'],r['issues'],r['practicalDue']),reverse=True)
    gaps=[r for r in candidates if r['openReviews'] or r['issues'] or r['practicalDue']]
    next_up=''.join(f'<div class="line">{who(r)}<small>Open reviews · {num(r["openReviews"])} · Recent setbacks · {num(r["issues"])}</small>'
                    + (f'<small>Practical due · {e(r["exercise"])}</small>' if r['practicalDue'] else '')
                    + f'<p>{e(r["practice"])}</p></div>' for r in gaps[:3])
    if len(gaps)>3:
        next_up+='<small>See Specialists and Academy for all follow-ups.</small>'
    if not gaps:
        next_up='<p>No open reviews or issues reported.</p>'
        if roles:
            next_up+=f'<div class="line">{who(roles[0])}<p>{e(roles[0]["practice"])}</p></div>'
    coverage=block('Evidence Coverage',f'<p><strong>{fraction(total("measured"),tasks)}</strong> measured tasks with a known model</p>'
                   '<small>Unmeasured work can inform coaching. Trends require comparable evidence.</small>')
    overview=('<div class="metrics">'+metric('Specialists',num(len(roles)),'Selected for this project')
              +metric('Task Outcomes',num(tasks),'Across selected roles')
              +metric('Correct Outcomes',fraction(total('correct'),total('checked')),f'{num(total("checked"))} of {num(tasks)} tasks checked')
              +metric('First Pass',fraction(total('first'),total('firstChecked')),f'{num(total("firstChecked"))} of {num(tasks)} tasks reported')
              +'</div><div class="split">'+block('Activity by Specialist',no_roles+activity)
              +'<aside>'+block('Sage Follow-Up',next_up)+coverage+'</aside></div>')

    people=''
    studies=''
    for r in roles:
        skills=[f'<b>{e(s["name"])}</b><br>Uses · {num(s["uses"])} · {fraction(s["success"],s["checked"])} helped · {num(s["hindered"])} hindered · {num(s["neutral"])} neutral · '
                f'{tokens(s)} tokens ({num(s["tokenSamples"])} samples)' for s in r['skills']]
        levels=[f'{e(c["name"])} · <b>{e(c["level"])}</b> · Reviewed wins · {num(c["evidence"])}' for c in r['competencies']]
        recent=[f'{e(x["day"])} · {e(x["task"])} · {e(x["status"])}' for x in r['recent']]
        people+=('<article><h2>'+who(r)+'</h2><p>'+e(r['responsibility'])+'</p>'
                 +f'<small>Tasks · {num(r["tasks"])} · Lessons · {num(r["lessons"])}</small>'
                 +f'<small>Redos · {num(r["rework"]) if r["redoSamples"] else "Unmeasured"} ({num(r["redoSamples"])} samples) · Prevented rework · {num(r["avoided"])}</small>'
                 +f'<small>First pass · {fraction(r["first"],r["firstChecked"])} · Correct · {fraction(r["correct"],r["checked"])}</small>'
                 +f'<p class="callout">{e(r["practice"])}</p><small>{e(r["trend"])}</small>'
                 +f'<small>Reviews · {num(r["reviews"])} · Open · {num(r["openReviews"])} · Setbacks · {num(r["issues"])}</small>'
                 +detail('Toolkit',[e(x) for x in r['toolkit']])+detail('Competencies',levels)
                 +detail('Skill Outcomes',skills)+detail('Recent Assignments',recent)+'</article>')
        studies+=('<article><h2>'+who(r)+'</h2><b>'+e(r['practiceStatus'])+'</b>'
                  +f'<p>{e(r["focus"])}</p><small>Practical · {e(r["exercise"])}{" · Due" if r["practicalDue"] else ""}</small>'
                  +detail('Competencies',levels)+'</article>')
    grid=lambda body:'<div class="grid">'+(body or no_roles)+'</div>'
    specialists=grid(people)
    library=(grid(metric('Thoth Wisdom',num(lib['shared']),'Shared professional guidance')
                  +metric('Personal Wisdom',num(lib['personal']),'Approved private preferences')
                  +metric('Project Wisdom',num(lib['project']),'Local project knowledge'))
             +block('Library of Thoth','<p>Check the current project instructions before applying a lesson. Private preference text stays out of this snapshot.</p>'
                    +('<ul>'+''.join('<li>'+e(item)+'</li>' for item in LIBRARY_WISDOM)+'</ul>' if lib['shared'] else '<p>Library disabled for this project.</p>')
                    +''.join(f'<div class="line">{who(r)} · Lessons · {num(r["lessons"])}<small>{e(r["practice"])}</small></div>' for r in roles)))
    academy=(grid(metric('Practical Trials',num(practical['attempts']),'Artifact assessments')
                 +metric('Passed',fraction(practical['passed'],practical['attempts']),'Practical trials')
                 +metric('Queued Pairs',num(b['queued']),'Pending Academy work'))
             +'<p>Practice and project outcomes are measured separately. A passing exercise alone cannot establish mastery.</p>'
             +grid(studies))
    cost_top=grid(metric('Task Tokens',num(total('tokens')) if total('tokenSamples') else 'Unmeasured',
                         num(total('tokenSamples'))+' task samples')
                  +metric('Academy Tokens',num(b['projectTokens']),'Reported by this project in 24 hours')
                  +metric('Another Pair','Available' if b['available'] else 'Deferred','Based on budget only'))
    peak_tokens=max((r['tokens'] for r in roles),default=0)
    costs=(cost_top+'<div class="split">'+block('Reported Task Tokens',
           ''.join(bar(r,r['tokens'],peak_tokens) for r in roles if r['tokenSamples']) or
           '<p>No task token samples yet. Missing counts stay unmeasured.</p>')
           +block('Academy Budget',f'<p>Project pairs · {num(b["projectPairs"])} · Incomplete · {num(b["incomplete"])}</p>'
                  f'<p>Sage reserves {num(b["allowance"])} tokens per pair against a shared {num(b["sharedLimit"])} token allowance over 24 hours.</p>'
                  '<small>Provider usage can exceed estimates. Normal project work and separate benchmarks are outside this allowance.</small>')+'</div>')
    panels=''.join(f'<section id="panel-{i}" aria-label="{names[i]}">{content}</section>'
                   for i,content in enumerate([overview,specialists,library,academy,costs]))
    style="""
:root{font:16px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#202b38;background:#f3f5f7;--blue:#1457a6;--border:#c6d0dd}
*{box-sizing:border-box;min-width:0}body,h1,h2,h3{margin:0}body{overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
header,main,footer{max-width:72rem;margin:auto;padding:24px}header{padding-bottom:0}
.banner{position:relative;isolation:isolate;overflow:hidden;background:#142f4b;color:white;border-radius:.5rem;border-bottom:3px solid #cea459;padding:1.5rem 2rem}
svg{position:absolute;right:0;bottom:0;width:35%;height:100%;z-index:-1}
.kicker{color:#f8d486;text-transform:uppercase;font-weight:700;letter-spacing:.17em;font-size:.78rem}
h1{font-size:2rem;margin:.25rem 0;letter-spacing:-.035em}.banner p{margin:0;max-width:68%;color:#dae7f4}
main{display:flex;flex-wrap:wrap;position:relative;align-items:baseline}input{position:absolute;opacity:0;width:1px;height:1px}
label{cursor:pointer;background:#e4ebf3;text-align:center;flex:1 0 auto;padding:.78rem;color:#344962;font-weight:600;border-bottom:3px solid transparent}
label:first-of-type{border-radius:.5rem 0 0 .5rem}label:last-of-type{border-radius:0 .5rem .5rem 0}
label:hover{background:#d1deef}input:checked+label{background:white;color:var(--blue);border-bottom-color:var(--blue)}
input:focus-visible+label,summary:focus-visible{outline:3px solid var(--blue);outline-offset:2px;z-index:1}
section{flex:0 0 100%;display:none;padding-top:1.25rem}
.split,.metrics,.grid,aside{display:grid;gap:1rem;align-items:start;grid-template-columns:repeat(3,minmax(0,1fr))}
aside{grid-template-columns:1fr}.split{grid-template-columns:1.7fr 1fr}
.metrics{grid-template-columns:repeat(4,minmax(0,1fr))}.metrics,.grid{margin-bottom:1rem;align-items:stretch}
article{background:white;border:1px solid var(--border);border-radius:.5rem;padding:1.25rem}
h2{font-size:1.15rem;letter-spacing:-.015em;margin-bottom:.65rem}h3,small,footer{font-size:.9rem;color:#46566b}
h3{font-weight:600}small{display:block}strong{display:block;font-size:clamp(1.3rem,2.25vw,1.8rem);color:#163e6e;letter-spacing:-.035em;margin:.1rem 0}
p{margin:.6rem 0}.line,details{padding-top:.75rem;margin-top:.75rem;border-top:1px solid var(--border)}
.line p{font-size:.93rem}.callout{background:#fff7df;border-left:3px solid #b48a39;padding:.8rem;font-size:.94rem}
summary{font-weight:600;cursor:pointer;min-height:2rem;color:var(--blue)}ul{padding-left:1.2rem;margin:.25rem 0}li+li{margin-top:.5rem}
.row{display:grid;grid-template-columns:9.5rem minmax(0,1fr) minmax(2rem,auto);align-items:center;gap:1rem;padding:.5rem 0;font-size:.93rem}
.row b{font-weight:600}.row b:last-child{text-align:right}.row>i{position:relative;display:block;border-radius:.25rem;overflow:hidden;height:.75rem;background:#eef2f7}
i i{position:absolute;left:0;top:0;height:100%;background:#82aed9}i i+i{background:var(--blue)}
.row+small{margin-top:.8rem}.row span{display:inline-block;text-align:center;width:1.5rem}
footer{padding-top:0}
@media(max-width:900px){.metrics,.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.split{grid-template-columns:1fr}aside{grid-template-columns:1fr 1fr}}
@media(max-width:650px){main,header,footer{padding:16px}header{padding-bottom:0}footer{padding-top:0}
.banner,article{padding:1rem}.banner p{max-width:100%;font-size:.9rem}svg{width:50%;opacity:.24}h1{font-size:1.7rem}
label{flex:1 0 32%;padding:.65rem .2rem;font-size:.87rem}.grid,aside{grid-template-columns:1fr}.row{grid-template-columns:7.6rem minmax(0,1fr) auto;gap:.45rem;font-size:.84rem}
section{padding-top:.8rem}.grid,.split,.metrics,aside{gap:.75rem}.metrics article{padding:.8rem}h3,small{font-size:.84rem}}
@media(max-width:330px){.metrics{grid-template-columns:1fr}.row{grid-template-columns:1fr auto}.row>i{display:none}}
@media print{input,label,svg{display:none}section{display:block}article{break-inside:avoid}.banner,.banner p,.kicker{color:#202b38}}
"""
    return ("""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Specialist Mastery · """+e(data['project'])+'</title><style>'+style+switches+"""</style></head>
<body><header><div class="banner">
<svg aria-hidden="true" viewBox="0 0 360 160" preserveAspectRatio="xMaxYMax meet">
<g fill="none" stroke="#b19458" stroke-width=".8">
<circle cx="238" cy="73" r="57"/><circle cx="238" cy="73" r="63" stroke-dasharray="1 4" stroke-width="6"/>
<circle cx="238" cy="73" r="46" fill="#e0b967"/>
<path d="M5 160L138 53L245 160Z" fill="#274e72"/><path d="M138 53L107 160H245Z" fill="#193956"/>
<path d="M146 160L292 70L396 160Z" fill="#30587a"/><path d="M292 70L267 160H396Z" fill="#204465"/>
<path d="M0 160Q133 106 219 136T380 119V160Z" fill="#122b46"/></g></svg>
<div class="kicker">The Order of Thoth</div><h1>Specialist Mastery</h1><p>"""+e(data['project'])+' · '+e(data['day'])+
            ' · Local Snapshot</p></div></header><main>'+controls+panels+'</main>'
            '<footer>Read-only snapshot · Selected roles in this project · No external resources</footer></body></html>')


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
                      and all(isinstance(row[k],str) and re.fullmatch('[a-zA-Z0-9._-]{1,80}',row[k])
                              and row[k].lower() not in ('unknown','auto') for k in ('model','effort'))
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
        if op=='brief' and result.get('enabled'):
            result['review']=peer_plan(args.role,args.risk,args.task)
            for key in ('shared','skills','retrospective','setbacks','personal','project','lessons'):
                while len(encode(result).encode())>2450 and result[key]:
                    result[key].pop()
                    result['limited']=True
            check(len(encode(result).encode())<=2450,'Brief size limit exceeded')
        return result
    if op=='mastery':
        rows=[r for r in observations(db,project) if r['role']==args.role and r.get('scope')!='personal'
              and (not args.task or args.task==r['task'])]
        tasks=[r for r in rows if r.get('trigger')=='task']
        return dict(role=TITLES[args.role],metrics=measurement(tasks),skills=skill_stats(tasks),
            competencies=competencies(db,project,args.role,tasks),toolkit=TOOLKITS[args.role],
            openReviews=[dict(event=r['id'],plan=peer_plan(args.role,r.get('risk','standard'),r['task']))
                         for r in peer_summary(tasks)[-10:]],
            preferenceCandidates=preference_candidates(rows))
    if op=='practical':
        check(automation=='on' and args.role in profiles(Path.cwd().resolve(),main),'Role unavailable')
        return practical_action(db,project,args)
    if op=='model-source':
        db.execute('INSERT OR REPLACE INTO attribution VALUES(?,?)',(project,args.state))
        return {'modelSource':args.state}
    if op in ('checkpoint','sweep','academy'):
        check(automation=='on','Automatic Sage is disabled for this project')
    if op=='academy':
        return academy_action(db,project,main,args)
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
        if op=='checkpoint':
            entry.pop('compact')
            for k in EXTRA+MASTERY_FIELDS+('stage','goal','diagnosis','focus'):
                if entry.get(k) is None:
                    entry.pop(k,None)
            validate_mastery(entry)
            if args.model=='auto':
                previous=one('SELECT data FROM events WHERE project=? AND id=?',project,args.id)
                enabled=one('SELECT state FROM attribution WHERE project=?',project)=='on'
                entry['model']=args.model=(json.loads(previous)['model'] if previous else
                    effective_model() if enabled and args.scope!='personal' else 'unknown')
            if entry.get('stage'):
                check(args.lesson and args.scope!='personal' and args.trigger=='approval',
                      'Stage changes require a local lesson approval')
        elif args.model=='auto':
            raise ValueError('Use a known model or unknown for manual records')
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
            for key in ('id','evidence','lesson','task','model','release','goal'):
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
            check_resolution(db,project,entry)
            if args.trigger=='goal':
                check(args.goal and args.role=='chief' and args.scope!='personal','Goal close needs a Vizier goal ID')
                check(not db.execute('''SELECT 1 FROM events WHERE project=? AND json_extract(data,'$.goal')=?
                      AND json_extract(data,'$.trigger')='goal' ''',(project,args.goal)).fetchone(),'Goal already reviewed')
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
        cpd=continuous(db,project,entry,at,comparison)
        summary=sweep(db,project,periods,rows,alerts) if periods else None
        instructions=charter_health(db,project,alerts) if args.trigger=='instructions' and not periods else None
        return dict(recorded=args.id,development=cpd,attribution='reported',replayed=False,signals=flags,comparison=comparison,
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
        state=lessons(observations(db,project)).get((event['role'],event.get('lesson')),{})
        check(state.get('stage') not in ('retired','under-review'),'Lesson is no longer eligible')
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
                check(small(target,max(len(before),65536))==before,'Changed')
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


# Pair each role's exercise with an observable result, independent of model scores.
COACHING_GOALS = {
    'chief': ('Close gaps between assignments.', 'Every acceptance check has one owner and a result or an explicit blocker.'),
    'architect': ('Preserve compatibility across upgrades.', 'An older caller still works or a tested migration preserves its data.'),
    'designer': ('Keep familiar interactions usable at both widths.', 'Controls match the reference and remain reachable without clipping at both widths.'),
    'developer': ('Fix the cause of the defect.', 'The original reproduction fails before the change and passes afterward alongside a neighboring case.'),
    'documentation': ('Make the procedure reproducible.', 'A new reader reaches the stated result using only the listed prerequisites and working links.'),
    'gatekeeper': ('Make the release decision reversible.', 'Missing evidence blocks release and a recovery rehearsal restores the prior state.'),
    'qa': ('Distinguish regressions from valid behavior.', 'The test catches the original defect and accepts the nearby valid case before and after repair.'),
    'researcher': ('Bound the claim to the source.', 'The cited passage supports the claim and the report names one limit on its use.'),
    'scribe': ('Prevent stale lessons from guiding new work.', 'The recalled lesson matches current authority and any superseded advice is explicitly excluded.'),
    'security': ('Protect data without blocking legitimate work.', 'The denied request changes no protected data and the authorized control succeeds.'),
    'sage': ('Make a comparison independently reproducible.', 'A second calculation matches both sample counts and deltas and excludes unsupported comparisons.'),
}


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
        return (a.get('model') and a['model'].lower() != 'unknown' and a.get('task')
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
                save_dashboard(local/'mastery.html',snapshot)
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
    for op in ('status','register-main','review','refresh-status','compare-guides'):
        sub.add_parser(op)
    library_parser(sub,role_option)
    sub.choices['brief'].add_argument('--risk',choices=RISK,default='standard')
    practical_parser(sub,role_option)
    p=sub.add_parser('mastery',allow_abbrev=False)
    role_option(p,required=True)
    p.add_argument('--task',type=library_label)
    sub.add_parser('configure').add_argument('mode',choices=MODES)
    sub.add_parser('model-source').add_argument('state',choices=('on','off'))
    sub.add_parser('retrospective').add_argument('--id',required=True,type=bounded)
    p=sub.add_parser('academy',allow_abbrev=False)
    p.add_argument('--next',action='store_true')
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
            refreshed=refresh(db,project,root)
            if args.command=='checkpoint' and not output.get('replayed') and args.trigger in ('task','goal','milestone','release') and args.scope!='personal':
                due=refreshed.get('practicalDue',[])
                if args.role in due or (due and args.trigger!='task'):
                    output['practicalDue']=TITLES[args.role if args.role in due else due[0]]
            if args.command in ('checkpoint','sweep') and refreshed.get('academyDue'):
                output['academyDue']=refreshed['academyDue']
        elif ((args.command=='academy' and (args.answers or args.abandon or args.reserve))
              or (args.command=='practical' and args.submit)
              or (args.command=='library' and (args.operation in ('on','off') or output.get('saved')))):
            refresh(db,project,root)
        if args.command=='checkpoint' and args.compact:
            practical=output.get('practicalDue')
            review=output.get('development') or {}
            output=dict(recorded=output['recorded'],replayed=output['replayed'],
                        alerts=[item['kind'] for item in output['alerts']],
                        checks=review.get('checks',[]),phase=review.get('phase'),
                        repeat=review.get('repeated',False),sweeps=output['sweeps'],
                        queued=len(output.get('academyDue',[])),
                        pending=sum(len(items) for items in output.get('attention',{}).values()))
            if practical:
                output['practicalDue']=practical
            if review.get('retrospective'):
                output['retrospective']=review['retrospective']
        print(encode(output))
    finally:
        db.close()


if __name__=='__main__':
    try:
        main()
    except (ValueError,OSError,sqlite3.Error,RecursionError) as error:
        print(str(error),file=sys.stderr)
        sys.exit(1)
