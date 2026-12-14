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
    CREATE TABLE IF NOT EXISTS trials(project TEXT, role TEXT, ticket TEXT, session TEXT, at TEXT, data TEXT,
        PRIMARY KEY(project,ticket), UNIQUE(project,session));
    CREATE TABLE IF NOT EXISTS attribution(project TEXT PRIMARY KEY, state TEXT);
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


def _academy_trial(role, variant):
    check(isinstance(role, str) and role.lower() in ALIASES, 'Unknown Academy role')
    check(type(variant) is int and 0 <= variant < 2**63, 'Expected a nonnegative Academy variant below 2^63')
    role = ALIASES[role.lower()]
    scenario, pair, alternatives = _ACADEMY_CASES[role]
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


def academy_case(role, variant=0):
    return _academy_trial(role, variant)[0]


def academy_key(role, variant):
    return _academy_trial(role, variant)[1]


def grade_case(role, variant, answer):
    check(type(answer) is str and answer in ('A', 'B', 'C', 'D'), 'Expected one uppercase Academy choice')
    _, expected, explanation = _academy_trial(role, variant)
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


def academy_queue(db,project,selected,rows):
    # No source text, user identifiers or private history enter a practice prompt.
    recent={}
    completed={}
    release=next((row['release'] for row in reversed(rows) if row.get('release') and row['release']!='unknown'),None)
    model_change=next((row['id'] for row in reversed(rows) if row.get('trigger')=='model'),None)
    for role,ticket,data in db.execute('SELECT role,ticket,data FROM trials WHERE project=? ORDER BY rowid',(project,)):
        recent[role]=(ticket,json.loads(data))
        completed[ticket]=recent[role][1]
    queue={}
    for role,(_,_,info) in selected.items():
        relevant=[row for row in rows if row.get('trigger') and row['role']==role]
        def last(field):
            return next((row[field] for row in reversed(relevant) if row.get(field) and row[field].lower()!='unknown'),None)
        issue=next((row['id'] for row in reversed(relevant)
                    if set(signals(row)) & {'repeat','failure','correction','instructions','missed','model','release'}
                    or row.get('level') in ('validated','adapted') or row.get('stage')=='established'
                    or any(row.get(k)==0 for k in ('judgment','collaboration','adaptability'))),None)
        source_hash=info['fingerprint']
        ticket=digest(['academy-v1',project,role,now()[:7],source_hash,last('model'),release,model_change,issue])
        previous,result=recent.get(role,(None,None))
        queue[role]=dict(ticket=ticket,due=ticket not in completed,last=completed.get(ticket,result))
    return queue


def academy_action(db,project,main,args):
    selected=profiles(Path.cwd().resolve(),main)
    rows=[r for r in observations(db,project) if r['scope']!='personal']
    queue=academy_queue(db,project,selected,rows)
    if args.role:
        check(args.role in queue,'Role unavailable')
        queue={args.role:queue[args.role]}
    def variants(ticket):
        n=int(ticket[:7],16)*2
        return (n,n+1)
    if any((args.answers,args.ticket,args.session,args.model)):
        check(args.role and args.ticket and args.answers and args.model and args.session,'Incomplete trial')
        ticket=args.ticket
        check(queue[args.role]['ticket']==ticket,'Stale trial')
        check(re.fullmatch('[A-DX]{2}',args.answers) and re.fullmatch('[a-f0-9]{64}',args.session)
              and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,127}',args.model) and args.model.lower() not in ('auto','unknown'),
              'Invalid session, answers or model')
        result=[grade_case(args.role,v,a) if a!='X' else dict(passed=False,diagnosis='Invalid response')
                for v,a in zip(variants(ticket),args.answers)]
        data=dict(answers=args.answers,model=args.model,session=args.session,results=result,
                  passed=all(r['passed'] for r in result))
        if not queue[args.role]['due']:
            check(queue[args.role]['last']==data,'Trial already graded')
            return dict(data,replayed=True)
        db.execute('INSERT INTO trials VALUES(?,?,?,?,?,?)',(project,args.role,ticket,args.session,now(),encode(data)))
        return data
    return dict(due=[dict(role=role,ticket=q['ticket'],cases=[academy_case(role,v) for v in variants(q['ticket'])])
                     for role,q in queue.items() if q['due']],
                latest={role:q['last'] for role,q in queue.items() if q['last']})


def development(db,project,selected,rows):
    for role,(_,_,info) in selected.items():
        for (prev,) in db.execute('SELECT data FROM snapshots WHERE project=? AND role=? ORDER BY rowid DESC LIMIT 2',
                                  (project,role)):
            words=json.loads(prev)
            if words!=info['words']:
                info['previous_words']=words
                break
    queue=academy_queue(db,project,selected,rows)
    states=lessons(rows)
    for role,(_,_,info) in selected.items():
        q=queue[role]
        lines=lesson_lines(role,states,selected)
        lines.extend(['','## Academy of Thoth','',
                      'Paired practice is due.' if q['due'] else 'Current paired practice completed.'])
        if q['last']:
            result=q['last']
            lines.append('Last practice result was '+('successful.' if result['passed'] else 'incomplete or incorrect.'))
            for item in result['results']:
                if not item['passed']:
                    lines.append('- '+item['diagnosis'])
            lines.append('Practice scores are excluded from project outcomes.')
        info['development']=lines
    return [TITLES[role] for role,q in queue.items() if q['due']]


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
            for k in EXTRA+('stage',):
                if entry.get(k) is None:
                    entry.pop(k,None)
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
                rows=[r for r in observations(db,project) if r['scope']!='personal']
                pending_trials=development(db,project,selected,rows)
                write_profiles(local,selected,rows)
        return {'status':'refreshed','performanceProfiles':len(selected),'academyDue':pending_trials if selected else []}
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
    sub.add_parser('configure').add_argument('mode',choices=MODES)
    sub.add_parser('model-source').add_argument('state',choices=('on','off'))
    p=sub.add_parser('academy',allow_abbrev=False)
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
            if args.command in ('checkpoint','sweep') and refreshed.get('academyDue'):
                output['academyDue']=refreshed['academyDue']
        elif args.command=='academy' and args.answers:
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
