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
    ledger_init(db)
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
                'risk','skill','resolves','avoided','indicators','first_check','preference')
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
             (r['trigger'] in ('correction','repeat','failure') or r['trigger']=='task' and setback(r)) for r in local))
        q=queue[role]
        status=('Queued' if q['level'] else 'Available') if q['due'] else (
                'Passed' if q['last'] and q['last']['passed'] else 'Review Needed')
        roles.append(dict(key=role,name=TITLES[role],icon=ROLE_ICON[role],responsibility=RESPONSIBILITY[role],
            practice=PRACTICE[role],toolkit=TOOLKITS[role],lessons=sum(owner==role and val['stage']!='retired'
                for (owner,_),val in states.items()),skills=skill_stats(local)[:12],
            competencies=competencies(db,project,role,tasks)[:12],recent=recent,practiceStatus=status,
            focus=(q['focus'] or '').replace('-',' ').title(),issues=sum(setback(t) for t in tasks[-10:]),
            exercise=EXERCISES[role],practicalDue=due,scores=role_metrics(role,tasks),
            coverage=coverage(tasks),**measurement(tasks)))
    tasks=[r for r in rows if r['role'] in selected and r.get('trigger')=='task' and r['scope']!='personal']
    opened=collections.Counter(json.loads(raw)['role'] for raw, in db.execute(
        'SELECT spec FROM assignments WHERE project=? AND closed IS NULL',(project,)))
    return dict(roles=roles,project=Path.cwd().resolve().name,opened=opened,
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


def ledger_parser(sub):
    brief=sub.choices['brief']
    brief.add_argument('--assignment',type=library_label)
    brief.add_argument('--goal',type=library_label)
    brief.add_argument('--direct',action='store_true')
    cmds=sub.add_parser('ledger',allow_abbrev=False).add_subparsers(dest='operation',required=True)
    cmds.add_parser('status')
    cmds.add_parser('hook')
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
    spec=encode(dict(role=args.role,task=args.task,risk=args.risk,goal=args.goal,direct=args.direct))
    previous=db.execute('SELECT spec,closed FROM assignments WHERE project=? AND id=?',(project,args.assignment)).fetchone()
    check(not previous or previous==(spec,None),'Assignment closed or changed')
    if not previous:
        check(not db.execute('SELECT 1 FROM events WHERE project=? AND id=?',(project,args.assignment)).fetchone(),'ID already used')
        binding=channel(os.getenv('CODEX_SESSION_ID'),os.getenv('CODEX_THREAD_ID')) if args.direct and opted_in(db,project) else None
        db.execute('INSERT INTO assignments VALUES(?,?,?,?,?,NULL)',(project,args.assignment,now(),spec,binding))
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
    if not slug(model) or model.lower() in ('auto','default'):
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
    if args.operation=='hook':
        return ledger_hook(db,project)
    if args.operation=='status':
        rows=observations(db,project)
        tasks=[x for x in rows if x.get('trigger')=='task' and x['scope']!='personal']
        opened=db.execute('SELECT id FROM assignments WHERE project=? AND closed IS NULL ORDER BY rowid DESC',(project,)).fetchall()
        return dict(openCount=len(opened),open=[a for a, in opened[:20]],coverage=coverage(tasks),
                    roles={TITLES[role]:role_metrics(role,tasks) for role in ROLES})
    check(slug(args.evidence),'Use an opaque receipt')
    check(not args.cause or args.result in ('revise','fail'),'Cause requires a missed check')
    key=(project,args.assignment)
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
    stamp=closed or now()
    entry['elapsed']=round(max(0,(datetime.datetime.fromisoformat(stamp)-datetime.datetime.fromisoformat(started)).total_seconds()),3)
    matches={a for a, in db.execute('SELECT lesson FROM recalls WHERE project=? AND assignment=?',key)}
    if matches:
        entry['opportunity']=True
        if entry.get('lesson') in matches and entry.get('level') in ('applied','adapted','validated'):
            entry['used_prior']=True
    checks=[json.loads(v) for v, in db.execute('SELECT data FROM attempts WHERE project=? AND assignment=? ORDER BY rowid',key)]
    if entry.get('first_check'):
        check(not checks,'Use the recorded acceptance checks')
        if entry['first_check']!='unknown':
            check(entry.get('verification'),'Supply a verification method')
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
    if not checks and entry.get('first_check')!='unknown' and entry.get('first_pass') is None and (entry.get('redo') or entry.get('correct')==0):
        entry['first_pass']=0
    if entry.get('first_pass')==1 and entry.get('correct')==1 and entry.get('redo') is None:
        entry['redo']=0
    if closed:
        existing=json.loads(db.execute('SELECT data FROM events WHERE project=? AND id=?',key).fetchone()[0])
        if 'metered' in existing:
            entry['metered']=existing['metered']
    elif opted_in(db,project):
        usage=db.execute('SELECT model,tokens FROM meter WHERE project=? AND assignment=?',key).fetchall()
        if usage:
            models={m for m,_ in usage}
            entry['metered']=dict(requests=len(usage),missing=sum(n is None for m,n in usage),
                tokens=sum(n or 0 for m,n in usage),model=next(iter(models)) if len(models)==1 else 'unknown')
    if 'metered' in entry:
        sample=entry['metered']
        if entry['model'] in ('auto','unknown'):
            entry['model']=sample['model']
        if not sample['missing'] and entry.get('tokens') is None:
            entry['tokens']=sample['tokens']
    if not closed:
        db.execute('UPDATE assignments SET closed=? WHERE project=? AND id=?',(stamp,*key))


def coverage(tasks):
    fields=('first_pass','correct','redo','repeat','seconds','elapsed','tokens','model','missed','verification','judgment',
            'adaptability','collaboration','indicators','skill','lesson')
    values={k:sum(r.get(k) not in (None,'unknown') for r in tasks) for k in fields}
    values.update(tasks=len(tasks),started=sum('elapsed' in r for r in tasks),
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
            if entry.get(k) in (None,'unknown') and (k!='indicators' or role_fields(entry['role']))]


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
        totals['correct']=m['correct']
        totals['tokenTotal']=m['tokens']
        for item in role_metrics(role,local):
            key=item['key']
            totals['count.'+key]=item['samples']
            totals['sum.'+key]=sum((r if key in ('first_pass','redo') else r.get('indicators',{})).get(key) or 0 for r in local)
        roles[role]=totals
    return dict(roles=roles,days={d:days[d] for d in sorted(days)[-7:]})


def publish_counts(db,project,main,mode,enabled,rows):
    if not enabled or mode=='isolated' or (not main and mode!='private'):
        db.execute('DELETE FROM rollups WHERE project=?',(project,))
        return
    tasks=[r for r in rows if r.get('trigger')=='task' and r.get('scope')!='personal'
           and r.get('scope')!='task' and (main or r.get('active_eligible'))]
    db.execute('INSERT OR REPLACE INTO rollups VALUES(?,?)',(project,encode(ledger_snapshot(tasks))))


def portfolio_data(db):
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
        if data['roles']:
            count+=1
        for role,bucket in data['roles'].items():
            groups.setdefault(role,collections.Counter()).update(bucket)
        for day,counts in data['days'].items():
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
            openReviews=m['openReviews'],avoided=m['avoided'],scores=scores,coverage=m,issues=m['retries']))
    return dict(roles=roles,project='Main Thoth',portfolio=True,projects=count,days=days,day=datetime.date.today().isoformat())


"""Local dashboard presentation. The renderer owns all measurements and panel markup."""


def gold_icon(name):
    """Decorative 24-unit line icons. Each icon accompanies a text label."""
    paths = {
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


_GOLD_STYLE = """
* {box-sizing:border-box;min-width:0}
body,fieldset,h1,h2,h3 {margin:0}
body {background:#070707;font:16px/1.45 "Segoe UI",system-ui,sans-serif;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.dashboard {
  --gold:#ffd16e;--green:#61e985;--muted:#ccc5ba;--text:#fff8e9;--border:#946f35;--panel:#101010;
  --base:#060606;--chrome:#0b0b0b;--soft:#efba5611;--rule:#efd09a40;--focus:#fff1b8;
  --highlight:linear-gradient(110deg,#453017,#251c10);--shadow:0 3px 14px #0003;
  --display:Georgia,"Times New Roman",serif;--rail:clamp(11.6rem,12.1vw,13rem);
  --gap:clamp(.8rem,1.05vw,1.25rem);--pad:clamp(1rem,1.45vw,1.6rem);
  color-scheme:dark;display:grid;grid-template-columns:var(--rail) 1fr;min-height:100vh;
  color:var(--text);background:var(--base)
}
.dashboard:has(#light-mode:checked) {
  color-scheme:light;--gold:#855106;--green:#0c7431;--muted:#675e51;--text:#251b0e;--border:#bc9658;
  --panel:#fffefb;--base:#f6f1e7;--chrome:#fffbf3;--soft:#d2932017;--rule:#91662642;
  --highlight:linear-gradient(115deg,#ffebbe,#fff7e6);--shadow:0 3px 13px #633a0510;--focus:#8a4800
}
.glyph {color:var(--gold);width:1.55rem;height:1.55rem;flex:none;vertical-align:middle}
.rail {
  position:sticky;top:0;align-self:start;max-height:100vh;max-height:100dvh;height:100vh;overflow:auto;
  padding:2rem .48rem 1rem;border-right:1px solid var(--rule);background:linear-gradient(140deg,var(--base),var(--chrome));
  scrollbar-width:thin;scrollbar-color:var(--border) transparent
}
.crest {text-align:center;font:normal 1.83rem/1.1 var(--display);letter-spacing:.07em;color:var(--gold)}
.crest img {
  display:block;width:93%;max-width:10rem;aspect-ratio:1;object-fit:cover;border-radius:50%;
  margin:0 auto .65rem;background:black;border:1px solid #ffd773;box-shadow:0 0 18px #ffb83430
}
.crest::after,h1::after {
  content:"";display:block;width:5.8rem;height:2px;margin:1.35rem auto;
  background:linear-gradient(90deg,transparent,#d7993f,#ffe699,#ce8e39,transparent)
}
fieldset {border:0;padding:0;display:grid;gap:.32rem}
label {position:relative;display:flex;align-items:center;cursor:pointer}
label>input {position:absolute;inset:0;width:100%;height:100%;opacity:0;margin:0;cursor:pointer}
.rail label {
  min-height:3.18rem;padding:.55rem clamp(.63rem,.85vw,1rem);gap:.68rem;font-size:1.04rem;
  border:1px solid transparent;border-radius:.55rem
}
.rail label:hover,.theme:hover,tbody tr:hover,summary:hover {background-color:var(--soft)}
.rail label:has(:checked) {
  border-color:var(--gold);background:var(--highlight);box-shadow:inset 0 0 14px #ffbd4733;
  font-weight:600
}
label:has(:focus-visible),summary:focus-visible,a:focus-visible,.table-scroll:focus-visible {
  outline:3px solid var(--focus);outline-offset:2px
}
main {width:100%;max-width:112rem;justify-self:center;padding:0 var(--gap) 2rem}
.topbar {display:flex;align-items:center;justify-content:space-between;gap:1rem;min-height:3.85rem;padding:.55rem .25rem}
.scope {
  border:1px solid var(--border);border-radius:.45rem;background:var(--chrome);padding:.48rem 1.1rem;
  min-width:min(12rem,50%);font:600 1.18rem/1.25 var(--display)
}
.theme {
  flex:none;gap:.1rem;border-radius:2rem;padding:.17rem;border:1px solid var(--border);
  background:var(--chrome);color:var(--gold)
}
.theme .glyph {width:2.35rem;height:2rem;padding:.33rem;border-radius:2rem}
.theme:not(:has(:checked)) .glyph:last-child,.theme:has(:checked) .glyph:first-of-type {
  background:var(--highlight);fill:currentColor;filter:drop-shadow(0 0 5px #ffb52d44)
}
.hero {
  position:relative;isolation:isolate;border-radius:.65rem;overflow:hidden;
  padding:clamp(1.1rem,1.4vw,1.8rem) clamp(1rem,2vw,2.5rem);
  background:#17110d;color:#fff7e6;border:1px solid #946f3599;margin:0 -.38rem var(--gap)
}
.mural,.hero::before {position:absolute;inset:0;width:100%;height:100%;z-index:-2;object-fit:cover;object-position:85% 24%}
.hero::before {
  content:"";z-index:-1;background:linear-gradient(90deg,#070604de 0%,#090705a3 39%,#100c0659 57%,transparent 76%)
}
h1 {font:normal clamp(2.35rem,3.8vw,4.25rem)/1.08 var(--display);text-shadow:0 2px 8px black}
h1::after {margin:.86rem 0 1.23rem;width:6.4rem}
.totals {display:grid;grid-template-columns:1fr 1fr 1.3fr;gap:var(--gap);width:min(100%,clamp(35rem,51%,45rem))}
.totals article {
  display:grid;grid-template-columns:auto 1fr;align-content:center;column-gap:clamp(.5rem,1vw,1rem);
  position:relative;min-height:5.85rem;padding:.65rem clamp(.65rem,1.15vw,1.25rem);
  border-color:#d3a248;background:linear-gradient(125deg,#201811e8,#080808f0);box-shadow:0 3px 9px #0007;
  container-type:inline-size
}
.totals article::before {
  content:"";display:block;grid-row:1 / span 3;align-self:center;width:clamp(1.5rem,2.3vw,2.65rem);
  aspect-ratio:1;background:#ffd16e;mask:var(--metric-icon) center / contain no-repeat
}
.totals article::after {
  content:"";position:absolute;inset:-1px 16% auto;height:2px;
  background:linear-gradient(90deg,transparent,#ffe396,transparent);filter:drop-shadow(0 0 4px #ffb837)
}
.totals article>* {grid-column:2}
.totals h3 {color:inherit;font:normal clamp(.96rem,1.13vw,1.22rem)/1.25 "Segoe UI",sans-serif}
.totals article>strong {color:inherit;font:600 clamp(1.45rem,20cqi,2.7rem)/1.08 var(--display);margin:0}
.totals article:first-child>strong,.totals article:nth-child(2)>strong {grid-row:1;font-size:clamp(1.55rem,27cqi,2.7rem)}
.totals small {color:#e3d9c9;font-size:.81rem;line-height:1.3;margin-top:.18rem}
.totals small:empty {display:none}
.view {display:none;gap:var(--gap)}
.split,.lower,.metrics,.grid,aside {display:grid;gap:var(--gap);grid-template-columns:repeat(2,minmax(0,1fr))}
.lower {grid-template-columns:minmax(0,2fr) minmax(0,1fr)}
.metrics {grid-template-columns:repeat(4,minmax(0,1fr))}
.grid {grid-template-columns:repeat(3,minmax(0,1fr))}
aside {grid-template-columns:1fr;align-content:start}
article {
  border:1px solid var(--border);border-radius:.65rem;padding:.9rem var(--pad) 1rem;
  background:linear-gradient(135deg,transparent,var(--soft) 180%),var(--panel);box-shadow:var(--shadow)
}
h2 {font:600 clamp(1.24rem,1.56vw,1.65rem)/1.2 var(--display);display:flex;gap:.65rem;flex-wrap:wrap;align-items:center;margin-bottom:.65rem}
h2 .glyph {width:1.13em;height:1.13em}
h3 {font:600 1rem/1.35 "Segoe UI",sans-serif}
article>strong {font:600 clamp(1.4rem,2.05vw,2.1rem)/1.18 var(--display);display:block;margin:.18rem 0}
a,summary {color:var(--gold)}
small {display:block;color:var(--muted);font-size:.87rem;line-height:1.4}
p,ul {margin:.5rem 0}
ul {padding-left:1.3rem}
li+li {margin-top:.5rem}
article>:last-child,.line>:last-child {margin-bottom:0}
.chart {display:block;width:100%;height:auto;max-width:100%}
.chart svg {display:block;width:100%;height:auto}
.legend {font:normal .91rem/1.3 "Segoe UI",sans-serif;display:flex;gap:.55rem 1.35rem;align-items:center;flex-wrap:wrap;margin-left:auto}
.legend span {display:inline-flex;gap:.47rem;align-items:center}
.legend i {display:inline-block;width:1.8rem;height:.24rem;border-radius:1rem;background:var(--gold);vertical-align:middle}
.table-scroll {overflow:auto;max-width:100%;scrollbar-width:thin;scrollbar-color:var(--border) transparent}
table {width:100%;border-collapse:collapse;text-align:left;font-size:.95rem;line-height:1.28;overflow-wrap:normal}
th,td {padding:.55rem .75rem;vertical-align:middle;border-bottom:1px solid var(--rule)}
th {font-weight:500;color:var(--muted);border-top:1px solid var(--rule)}
th:first-child,td:first-child {padding-left:.18rem}
th:last-child,td:last-child {padding-right:.18rem}
td {overflow-wrap:break-word;max-width:34rem}
td small {font-size:.86rem}
td:first-child b {font:600 1.08rem/1.25 var(--display)}
.badge {
  font-size:.86rem;display:inline-flex;align-items:center;gap:.38rem;padding:.25rem .72rem;
  border:1px solid var(--border);border-radius:1.25rem;white-space:nowrap
}
.badge.ok {border-color:color-mix(in srgb,var(--green) 60%,transparent);background:#19ae3720}
.badge.warn {background:var(--soft)}
.badge.ok::before,.badge.warn::before {
  display:grid;place-items:center;content:"\\2713";color:white;background:#107d31;border-radius:50%;width:1rem;height:1rem;
  font:bold .77rem/1 "Segoe UI",sans-serif
}
.badge.warn::before {content:"!";color:var(--base);background:var(--gold)}
.avatar {
  display:inline-grid;place-items:center;width:2.55rem;height:2.55rem;border-radius:50%;
  border:1px solid #d7a64b;background:radial-gradient(ellipse at 35% 15%,#49320f,#0a0805 78%);
  font:600 1.2rem var(--display);color:#ffdc87;vertical-align:middle;flex:none
}
.avatar .glyph {color:inherit}
td .avatar {float:left;margin-right:.75rem}
.recommendation,.line,details {border-top:1px solid var(--rule);padding-top:.8rem;margin-top:.8rem}
.recommendation {display:flex;align-items:center;gap:1rem;padding:1.15rem 0;margin:0}
.recommendation:last-child {padding-bottom:.25rem}
.recommendation>.glyph {
  padding:.65rem;width:3.25rem;height:3.25rem;border-radius:.55rem;
  background:var(--highlight);border:1px solid var(--border);box-shadow:inset 0 0 10px #e7b13924
}
.recommendation b,.recommendation h3 {font:600 1.12rem/1.4 "Segoe UI",sans-serif}
.recommendation small {font-size:.95rem;margin-top:.2rem}
.line p {font-size:.94rem}
summary {cursor:pointer;font-weight:600;min-height:2rem}
progress {width:100%;accent-color:var(--gold);height:.78rem}
@media (min-width:981px) {
  .mural {left:auto;width:77%;mask-image:linear-gradient(90deg,transparent,#000 27%)}
  .hero {background:linear-gradient(90deg,#080706,#23180e)}
  .rail label {white-space:nowrap}
}
@media (min-width:981px) and (max-width:1360px) {
  .rail label {font-size:1rem;gap:.6rem;padding-inline:.58rem}
  .lower {grid-template-columns:1.75fr 1fr}
  .totals article {padding-inline:.65rem;column-gap:.55rem}
  .legend {font-size:.83rem;gap:.5rem}
}
@media (max-width:1180px) {
  .metrics,.grid {grid-template-columns:repeat(2,minmax(0,1fr))}
  .lower {grid-template-columns:1fr}
}
@media (max-width:980px) {
  .dashboard {display:block}
  .rail {position:relative;max-height:none;height:auto;padding:.6rem .9rem;border:0;border-bottom:1px solid var(--rule)}
  .crest {display:flex;align-items:center;gap:.65rem;font-size:1.45rem;margin-bottom:.55rem}
  .crest img {margin:0;width:2.85rem}
  .crest::after {margin:0 auto 0 .75rem;flex:1}
  fieldset {grid-template-columns:repeat(7,minmax(0,1fr))}
  .rail label {padding:.4rem .1rem;flex-direction:column;justify-content:center;gap:.2rem;font-size:.87rem}
  .rail .glyph {width:1.3rem;height:1.3rem}
  .topbar {min-height:3.3rem;padding:.65rem 0}
  .hero {margin-inline:0}
  .totals {gap:.55rem;width:min(33rem,100%)}
  .totals article {padding-inline:.6rem;column-gap:.5rem}
  .totals h3 {font-size:.9rem}
}
@media (max-width:760px) {
  .split,.grid {grid-template-columns:1fr}
  .dashboard {--gap:.7rem;--pad:.85rem}
  .rail {padding:.55rem .7rem}
  fieldset {grid-template-columns:repeat(4,minmax(0,1fr));gap:.32rem}
  .rail label {flex-direction:row;gap:.36rem;min-height:2.8rem}
  .scope {font-size:1.03rem;padding:.43rem .7rem}
  .hero {padding:.92rem}
  .hero::before {background:linear-gradient(90deg,#080503cd,transparent),linear-gradient(0deg,#080503ad,transparent 80%)}
  h1 {font-size:clamp(1.85rem,5.4vw,2.45rem);max-width:66%}
  h1::after {margin:.7rem 0 1.1rem}
  .totals article {grid-template-columns:1fr;text-align:center;min-height:4.7rem;align-content:start;padding:.55rem .24rem}
  .totals article::before {display:none}
  .totals article>* {grid-column:1}
  .totals article:nth-child(n)>strong {grid-row:2;font-size:clamp(1.21rem,17cqi,1.85rem);margin-top:.28rem}
  .legend {font-size:.8rem;gap:.5rem}
  .legend i {width:1.2rem}
  th,td {font-size:.88rem;padding:.45rem .55rem}
}
@media (max-width:545px) {
  .rail label {flex-direction:column;gap:.15rem;font-size:clamp(.72rem,3vw,.87rem)}
  .rail .glyph {width:1.12rem;height:1.12rem}
  .mural {object-position:right 38%}
  .hero {padding:.77rem .53rem}
  h1 {margin-left:.35rem}
  .totals {gap:.35rem;grid-template-columns:1fr .93fr 1.33fr}
  .totals h3 {font-size:.82rem}
  .totals small {font-size:.75rem}
  .metrics article {padding:.72rem}
  h2 {gap:.42rem}
  .legend {width:100%;margin-top:.2rem}
}
@media (max-width:375px) {
  fieldset {grid-template-columns:repeat(3,minmax(0,1fr))}
  .metrics {grid-template-columns:1fr}
  .totals h3 {font-size:.75rem}
}
@media (forced-colors:active) {
  .rail label:has(:checked),.theme:has(:checked) .glyph:first-of-type,.theme:not(:has(:checked)) .glyph:last-child {border:2px solid Highlight}
}
@media print {
  body,.dashboard,.dashboard:has(#light-mode:checked) {
    --gold:#724a07;--green:#105f28;--muted:#464136;--text:#13100c;--border:#9c8b74;--rule:#b8b0a2;
    --panel:white;--soft:transparent;--shadow:none;display:block;color-scheme:light;background:white;color:black;font-size:10pt
  }
  main {padding:0}
  .rail,.theme,.mural,.hero::before,.totals article::before,.totals article::after,h1::after {display:none}
  .dashboard main .view {display:grid}
  .view::before {content:attr(aria-label);font:600 16pt var(--display);break-after:avoid}
  .view+.view {break-before:page}
  .hero,.totals article,.totals small {color:black;background:white;box-shadow:none}
  h1 {text-shadow:none;font-size:21pt;margin-bottom:.5rem}
  .totals {width:100%}
  .totals article {display:block}
  .split,.lower,.grid {grid-template-columns:1fr}
  .metrics {grid-template-columns:1fr 1fr}
  .table-scroll {overflow:visible}
  table {table-layout:fixed}
  th,td {padding:.3rem;font-size:9pt;overflow-wrap:anywhere}
  .badge {white-space:normal}
  article,tr {break-inside:avoid}
}
"""


def gold_shell(title, subtitle, hero, panels, art, logo):
    """Wrap trusted cards and panel bodies. Escape all display names and asset attributes."""
    from base64 import b64encode
    from html import escape

    def e(value):
        return escape(str(value), quote=True)

    controls, views, rules = [], [], []
    for index, (name, content) in enumerate(panels.items()):
        selected = ' checked' if index == 0 else ''
        controls.append(
            f'<label for="view-{index}"><input type="radio" name="view" id="view-{index}" '
            f'aria-controls="panel-{index}"{selected}>{gold_icon(name)}{e(name)}</label>')
        views.append(f'<section class="view" id="panel-{index}" aria-label="{e(name)}">{content}</section>')
        rules.append(f'.rail:has(#view-{index}:checked)~main #panel-{index}{{display:grid}}')
    for n, key in enumerate(('Specialists', 'Tasks', 'First Pass'), start=1):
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
<label class="theme" title="Light Mode"><input type="checkbox" id="light-mode" aria-label="Light Mode">
{gold_icon('Sun')}{gold_icon('Moon')}</label></div>
<header class="hero"><img class="mural" src="{e(art)}" alt="">
<h1>{e(title)}</h1><div class="totals">{hero}</div></header>
{''.join(views)}
</main></div></body></html>"""


def refresh_portfolio(db,project):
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
            if not main and mode!='private' and not existing:
                return 'local'
            eligible=enabled and mode!='isolated' and (main or mode=='private')
            publish_counts(db,project,main,mode,enabled,observations(db,project) if eligible else [])
            if not db.execute('SELECT 1 FROM authority').fetchone():
                return 'unregistered'
            folder=Path.home()/'.thoth-sage'
            if any((parent/'.git').exists() for parent in (folder,*folder.parents)):
                return 'skipped'
            save_dashboard(folder/'order.html',portfolio_data(db))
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


def dashboard(data):
    from html import escape
    def e(s):
        return escape(str(s),quote=True)
    def fmt(v):
        return f'{v:,}'
    def ratio(a,b):
        return f'{fmt(a)} / {fmt(b)}' if b else 'Unknown'
    def card(title,value,note=''):
        return f'<article><h3>{e(title)}</h3><strong>{e(value)}</strong>'+ (f'<small>{e(note)}</small>' if note else '')+'</article>'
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
    missing=count-known
    hero=(card('Specialists',fmt(len(roles)))+card('Tasks',fmt(count))
          +card('First Pass',ratio(won,known),f'{known} of {count} reported'))
    days=data['days']
    overview=pair(gold_chart(days,data['day'],False),gold_chart(days,data['day'],True))
    recs=''
    if missing:
        recs+=note('Improve Coverage',f'{missing} tasks lack a first check. Record the next result before revisions.','Performance')
    opened=data.get('opened',{})
    if opened:
        recs+=note('Close Assignments',', '.join(f'{TITLES[k]} · {n}' for k,n in opened.items()),'Tasks')
    if total('openReviews'):
        recs+=note('Check Reviews',f"{total('openReviews')} outstanding. See Quality for the affected roles.",'Quality')
    if cover('model')<count:
        recs+=note('Limit Comparisons',f"{count-cover('model')} tasks have no model attribution. Compare like work only.",'First Pass')
    if known>won:
        recs+=note('Review Rework',f'{known-won} missed first checks. Look for repeat causes before changing guidance.','Academy')
    if missing and known*5<count*4:
        recs=recs.replace('Improve Coverage','Limited Evidence',1)
    if not recs:
        recs=note('Next Assignment','Capture the first acceptance result and check the next comparable task.','First Pass')
    activity=[]
    if main:
        for r in sorted(roles,key=lambda r:-r['tasks']):
            activity.append([portrait(r['key']),r['tasks'],ratio(r['first'],r['firstChecked']),ratio(r['firstChecked'],r['tasks'])])
        title='Activity by Specialist'
        columns=('Specialist','Tasks','First Pass','Coverage')
    else:
        title='Recent Activity'
        columns=('Specialist','Task','Final Result','First Check','Date')
        for row in data['activity']:
            stamp=datetime.datetime.fromisoformat(row['recorded']).astimezone()
            result={1:badge('Correct','ok'),0:badge('Missed','warn')}.get(row.get('correct'),badge('Unknown'))
            activity.append([portrait(row['role']),e(row['task'].replace('-',' ').title()),result,
                             {1:'Passed',0:'Missed'}.get(row.get('first_pass'),'Unknown'),stamp.strftime('%b %d')])
    recent=table(columns,activity[:5]) if activity else '<p>No closed assignments yet.</p>'
    if len(activity)>5:
        recent+=details('More Activity',table(columns,activity[5:]))
    overview+=pair(section(title,recent,'Recent Activity'),section('Sage Recommendations',recs,'Sage Recommendations'),'lower')
    totals=[card('Final Correctness',ratio(total('correct'),total('checked')),'Reported outcomes'),
            card('First Checks',ratio(known,count),'Measurement coverage'),
            card('Unknown First Checks',fmt(missing),'Excluded from results'),
            card('Tracked Starts',ratio(cover('started'),count),'Assignment to close')]
    def scores(role):
        return ''.join(line(item['label'],item['value']+(f' · {item["samples"]} measured' if item['samples'] else '')) for item in role['scores'])
    def profile(r):
        body=(f'<h2>{portrait(r["key"])}</h2><small>{e(r["responsibility"])}</small>'
              +line('First Pass',ratio(r['first'],r['firstChecked'])+f' · {r["tasks"]} tasks')
              +scores(r)+details('Toolkit','<ul>'+''.join('<li>'+e(x)+'</li>' for x in r['toolkit'])+'</ul>'))
        if not main:
            body+=details('Skill Outcomes',''.join(line(s['name'],f'{s["success"]} helped · {s["hindered"]} hindered · {s["neutral"]} neutral · {s["checked"]} of {s["uses"]} rated · '+(fmt(s['tokens'])+' tokens' if s['tokenSamples'] else 'Cost unknown')) for s in r['skills']) or '<p>No skill ratings.</p>')
            body+=f'<small>{e(r["trend"])}</small>'
        return '<article>'+body+'</article>'
    specialists=grid(profile(r) for r in roles)
    performance=grid(totals,'metrics')+section('Performance Ledger',table(
        ('Specialist','Tasks','Checked First','Passed First','Final Correct','Redos','Lessons Validated','Known Models'),
        [[portrait(r['key']),r['tasks'],ratio(r['firstChecked'],r['tasks']),ratio(r['first'],r['firstChecked']),
          ratio(r['correct'],r['checked']),r['coverage']['retries'] if r['coverage']['redo'] else 'Unknown',
          r['coverage']['transfer'],r['coverage']['model']] for r in roles]),'Performance')
    performance+=section('Measurement Coverage','<p>Counts show how many closed assignments reported each field. Missing values stay unknown.</p>'+
        table(('Metric','Reported','Missing'),[[label,ratio(cover(field),count),count-cover(field)] for field,label in [
            ('first_pass','First check'),('redo','Rework'),('repeat','Repeat errors'),('missed','Missed recall'),
            ('indicators','Specialist indicators'),('verification','Verification method'),('judgment','Judgment'),('adaptability','Adaptability'),
            ('collaboration','Handoff'),('model','Model'),('tokens','Tokens'),('elapsed','Elapsed time'),('seconds','Reported effort')]]),'Performance')
    quality=grid([card('Reviews',total('reviews')),card('Open Reviews',total('openReviews')),
                  card('Prevented Rework',total('avoided'),'Documented cases')])
    quality+=section('Peer Reviews',table(('Specialist','Reviewed','Open','Focus'),[[portrait(r['key']),r['reviews'],r['openReviews'],e(r['practice'])] for r in roles]),'Quality')
    if not main:
        quality+=section('Recent Verification',table(('Specialist','Task','Method','Checks','Rework Cause','Review'),
              [[portrait(r['role']),e(r['task']),e(r.get('verification','Unknown')),r.get('attempts','Unknown'),
                e(', '.join(r.get('causes',[])) or '—'),e(r.get('review_result','—'))] for r in data['activity']]),'First Pass')
    library=''
    academy=''
    costs=grid([card('Task Tokens',fmt(total('tokens')) if total('tokenSamples') else 'Unknown',f"{total('tokenSamples')} of {count} measured"),
        card('Elapsed Time',f"{cover('elapsedTotal')/60:,.1f} min" if cover('elapsed') else 'Unknown','Wall time across assignments'),
        card('Reported Effort',f"{cover('secondsTotal')/60:,.1f} min" if cover('seconds') else 'Unknown','Explicit work time')])
    costs+=section('Cost by Specialist',table(('Specialist','Tokens','Samples','Elapsed Minutes','Work Minutes'),
        [[portrait(r['key']),fmt(r['tokens']) if r['tokenSamples'] else 'Unknown',ratio(r['tokenSamples'],r['tasks']),
          f"{r['coverage']['elapsedTotal']/60:.1f}" if r['coverage']['elapsed'] else 'Unknown',
          f"{r['coverage']['secondsTotal']/60:.1f}" if r['coverage']['seconds'] else 'Unknown'] for r in roles])+
        f'<p>Parallel assignment times can overlap. Incomplete usage receipts · {cover("incompleteUsage")}. Provider retries do not count as rework.</p>','Costs')
    if main:
        overview+=section('Participating Projects',f'<p>{data["projects"]} with outcomes · Local aggregate counts from Main and eligible Private projects. Individual project history stays separate.</p>')
        library=section('Library of Thoth','<p>Only general practices and aggregate learning counts appear here.</p>'+
                        ''.join(line('Practice',x) for x in LIBRARY_WISDOM),'Library')
        academy=section('Academy of Thoth','<p>Project exercises, competencies and grades stay in each project dashboard.</p>'+
                        ''.join(line(TITLES[k],EXERCISES[k]) for k in ROLES),'Academy')
    else:
        lib=data['library']
        library=grid([card('Thoth Wisdom',lib['shared']),card('Personal Wisdom',lib['personal'] if lib['personal'] is not None else 'Private'),
                      card('Project Wisdom',lib['project'])])+section('Library of Thoth',
            ('<p>Check current authority before using a lesson. Private preference text stays out of the snapshot.</p>'+
             ''.join(line('Practice',x) for x in LIBRARY_WISDOM) if lib['shared'] else '<p>Library disabled.</p>'),'Library')
        practical=data['practical']
        b=data['budget']
        academy=grid([card('Practical Trials',practical['attempts']),card('Passed',ratio(practical['passed'],practical['attempts'])),card('Queued Pairs',b['queued'])])
        academy+=grid(section(r['name'],line('Academy',r['practiceStatus'])+line('Practical',r['exercise']+(' · Due' if r['practicalDue'] else ''))
                       +f'<p>{e(r["focus"])}</p>'+''.join(line(c['name'],f'{c["level"]} · {c["evidence"]} reviewed') for c in r['competencies']),'Academy') for r in roles)
        costs+=section('Academy Budget',line('Last 24 Hours',f"{b['projectPairs']} pairs · {fmt(b['projectTokens'])} project tokens · {b['incomplete']} incomplete")+
                       line('Next Pair','Available' if b['available'] else 'Deferred')+f'<p>Reservation per pair · {fmt(b["allowance"])} tokens. Shared allowance · {fmt(b["sharedLimit"])} tokens. Provider usage can exceed estimates.</p>','Academy')
    library+=section('Learning Transfer',table(('Specialist','Applied / Offered','Validated or Adapted','Prevented Rework','Active Lessons'),
             [[portrait(r['key']),ratio(r['coverage']['applied'],r['coverage']['opportunities']),r['coverage']['transfer'],r['avoided'],r.get('lessons','Project only')] for r in roles]),'Library')
    html=gold_shell('The Order of Thoth' if main else 'Specialist Mastery',
        data['project']+'   ·   '+data['day'],hero,dict(Overview=overview,Specialists=specialists,Performance=performance,
        Quality=quality,Library=library,Academy=academy,Costs=costs),ART_URL,LOGO_URL)
    style='.gold-avatar,.avatar{background:black url('+ATLAS_URL+') no-repeat;background-size:400% 300%;border-radius:50%;flex-shrink:0}'
    for i,key in enumerate(ROLES):
        style+=f'.avatar.gold-{key}{{background-position:{i%4*100/3:.4f}% {i//4*50}%}}'
    return html.replace('</style>',style+'</style>',1)



ART_URL = 'data:image/avif;base64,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'

LOGO_URL = 'data:image/avif;base64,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'

ATLAS_URL = 'data:image/avif;base64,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'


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
    if op in ('automation','model-source') and args.state=='off':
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
        if op=='brief':
            check(args.assignment or not (args.goal or args.direct),'Assignment ID required')
            if args.assignment:
                check(automation=='on','Automatic Sage is disabled for this project')
                result['ledger']=dict(id=args.assignment,fields=role_fields(args.role))
        if op=='brief' and result.get('enabled'):
            result['review']=peer_plan(args.role,args.risk,args.task)
            for key in ('shared','skills','retrospective','setbacks','personal','project','lessons'):
                while len(encode(result).encode())>2450 and result[key]:
                    result[key].pop()
                    result['limited']=True
            check(len(encode(result).encode())<=2450,'Brief size limit exceeded')
        if op=='brief' and args.assignment:
            start_assignment(db,project,args,result)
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
            indicators=role_metrics(args.role,tasks),coverage=coverage(tasks),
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
            finish_assignment(db,project,entry)
            validate_mastery(entry)
            if entry['model']=='auto':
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
    ledger_parser(sub)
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
            p.add_argument('--first-check',choices=('pass','revise','unknown'))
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
        if args.command=='brief' and args.assignment:
            refresh(db,project,root)
        if args.command in ('checkpoint','configure','automation','refresh-status','sweep','register-main'):
            state=refresh_portfolio(db,project)
            if args.command=='refresh-status':
                output['portfolio']=state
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
        if args.command=='checkpoint' and args.scope!='personal':
            if args.trigger=='task':
                entry=json.loads(db.execute('SELECT data FROM events WHERE project=? AND id=?',(project,args.id)).fetchone()[0])
                gaps=ledger_gaps(entry)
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


if __name__=='__main__':
    try:
        main()
    except (ValueError,OSError,sqlite3.Error,RecursionError) as error:
        print(str(error),file=sys.stderr)
        sys.exit(1)
