"""Local routing evidence, Vizier feedback and consent-scoped numeric rollups.

Loaded by the hash-pinned Sage entrypoint. A dispatch reference is a report by
the caller. This helper neither launches agents nor reads message history.
"""
import argparse
import collections
import datetime
import json
import os
import re
import sqlite3
import stat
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


# The Desktop envelope can contain an opaque encrypted field before the name.
# Match only tool metadata. Never search the input or decode a response item.
EXEC_HEADER = re.compile(
    rb'"payload":\{"type":"(?:custom_tool_call|function_call)",'
    rb'(?:"(?:encrypted_content|id|status|call_id|namespace)":(?:null|"[^"\\]*"),)*'
    rb'"name":"(?:exec|exec_command)"[,}]')


def effective_model(snapshot=False):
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
        active = observed = invalid = False
        for line in tail.splitlines():
            # Skip all message bodies, reasoning, tool arguments and outputs.
            if b'"type":"response_item"' in line[:128]:
                start = line.find(b'"payload":',0,128)
                active = start >= 0 and bool(EXEC_HEADER.match(line,start,8192))
                observed = False
                continue
            if not re.search(rb'"type":"(?:turn_context|token_usage_record)"',line[:128]):
                continue
            record = json.loads(line)
            item = record['payload']
            if record['type'] == 'turn_context':
                if not context or item['turn_id'] != context['turn_id']:
                    models.clear()
                    invalid = False
                context = item
                models.add(item['model'])
                invalid |= Path(item['cwd']) != cwd
                active = observed = False
            elif record['type'] == 'token_usage_record' and context:
                if item['turn_id'] != context['turn_id'] or item['thread_id'] != thread or item['session_id'] != session:
                    invalid = True
                    continue
                models.add(item['model'])
                observed = active
                usage = item.get('thread_token_usage')
                total = usage.get('total_tokens') if isinstance(usage,dict) else None
                stamp = record['timestamp']
        # Nested shell exec-UUIDs differ from outer call IDs. Require an active,
        # recently issued exec in the same turn with corroborating model usage.
        if (observed and not invalid and context['turn_id']
                and models == {context['model']} and known_identifier(context['model']) and len(context['model'])<=64
                and 0 <= (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(stamp)).total_seconds() < 120):
            if snapshot:
                # A verified model does not imply that a counter is available.
                return dict(turn=digest([thread,session,context['turn_id']]),model=context['model'],
                            total=total if type(total) is int and total>=0 else None)
            return context['model']
    except (OSError, ValueError, OverflowError, KeyError, TypeError, RuntimeError, AttributeError):
        pass
    return 'unknown'


def init_wisdom(db):
    db.execute("""CREATE TABLE IF NOT EXISTS windows(
        project TEXT, assignment TEXT, origin TEXT, channel TEXT, baseline TEXT,
        settled TEXT, PRIMARY KEY(project,assignment))""")
    db.execute("CREATE TABLE IF NOT EXISTS interval_consent(project TEXT PRIMARY KEY, state TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS outcome_consent(project TEXT PRIMARY KEY, since TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS outcome_totals(project TEXT PRIMARY KEY, data TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS new_project_consent(project TEXT PRIMARY KEY, since TEXT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS outcome_install(project TEXT PRIMARY KEY, first_mode TEXT)")


def interval_enabled(db,project):
    return db.execute("SELECT state FROM interval_consent WHERE project=?",(project,)).fetchone()==('on',)


def local_channel():
    return channel(os.getenv('CODEX_SESSION_ID'),os.getenv('CODEX_THREAD_ID'))


def begin_window(db,project,args,binding):
    # A direct owner can measure its own requests. A child must claim from
    # a distinct host channel. Neither side supplies a session ID to Sage.
    if not opted_in(db,project) or not interval_enabled(db,project):
        return
    origin=local_channel()
    if not origin:
        return
    current=binding or (origin if args.role=='chief' else None)
    db.execute('INSERT INTO windows VALUES(?,?,?,?,NULL,NULL)',(project,args.assignment,origin,current))
    if current:
        baseline(db,project,args.assignment,current)


def baseline(db,project,key,current):
    # A channel shared between open assignments has no unique cost owner.
    count=db.execute('SELECT COUNT(*) FROM windows WHERE project=? AND channel=? AND settled IS NULL',(project,current)).fetchone()[0]
    if count!=1:
        db.execute('UPDATE windows SET baseline=NULL WHERE project=? AND channel=? AND settled IS NULL',(project,current))
        return
    mark=effective_model(snapshot=True)
    if isinstance(mark,dict):
        db.execute('UPDATE windows SET baseline=? WHERE project=? AND assignment=?',(encode(mark),project,key))
        return mark


def interval(raw):
    if raw:
        before=json.loads(raw)
        after=effective_model(snapshot=True)
        if isinstance(after,dict) and all(before[k]==after[k] for k in ('turn','model')):
            tokens=None
            if type(before.get('total')) is int and type(after['total']) is int:
                delta=after['total']-before['total']
                if 0<delta<=10**12:
                    tokens=delta
            return dict(model=after['model'],tokens=tokens,source='local-window')


def window_status(sample,field):
    if not sample:
        return 'unknown'
    return 'model-only' if sample.get(field) is None else 'observed'


def bind_child(db,project,args):
    key=(project,args.assignment)
    row=db.execute('SELECT origin,channel,baseline,settled FROM windows WHERE project=? AND assignment=?',key).fetchone()
    current=local_channel()
    check(opted_in(db,project) and row and current and current!=row[0],'Need an opted-in separate specialist channel')
    if args.operation=='bind':
        check(row[1] in (None,current) and row[3] is None,'Already assigned')
        if row[1] is None:
            db.execute('UPDATE windows SET channel=? WHERE project=? AND assignment=?',(current,*key))
            db.execute('UPDATE assignments SET channel=? WHERE project=? AND id=? AND closed IS NULL',(current,*key))
            mark=baseline(db,project,args.assignment,current)
        else:
            mark=json.loads(row[2]) if row[2] else None
        return dict(bound=True,baseline=window_status(mark,'total'))
    check(row[1]==current,'Wrong specialist channel')
    if row[3] is None:
        sample=interval(row[2])
        db.execute('UPDATE windows SET settled=? WHERE project=? AND assignment=?',(encode(sample),*key))
        db.execute('UPDATE assignments SET channel=NULL WHERE project=? AND id=?',(project,args.assignment))
    else:
        sample=json.loads(row[3])
    return dict(settled=True,interval=window_status(sample,'tokens'))


def finish_window(db,project,entry,usage):
    key=(project,entry['id'])
    row=db.execute('SELECT origin,channel,baseline,settled FROM windows WHERE project=? AND assignment=?',key).fetchone()
    db.execute('DELETE FROM windows WHERE project=? AND assignment=?',key)
    if not row:
        return usage if not entry.get('delegate') else []
    origin,current,raw,settled=row
    child=bool(current and current!=origin)
    if bool(entry.get('delegate'))!=child or child and settled is None:
        if entry['model']=='auto':
            entry['model']='unknown'
        return []
    # Trusted hook receipts take precedence, including incomplete windows.
    if usage:
        return usage
    sample=json.loads(settled) if child else interval(raw) if current==local_channel() else None
    if sample:
        entry['metered']=dict(sample,missing=int(sample['tokens'] is None))
    elif current and entry['model']=='auto':
        # The model at close cannot stand in for a mixed or ambiguous window.
        entry['model']='unknown'
    return []


def impact(tasks):
    """All counters are additive. Do not export labels from the caller."""
    result={}
    for role in ROLES:
        batch=[t for t in tasks if t['role']==role]
        if not batch:
            continue
        indicators=[k for k,_,kind in ROLE_INDICATORS[role] if kind!='task']
        m=collections.Counter()
        for t in batch:
            m['tasks']+=1
            m['recovered']+=t.get('first_pass')==0 and t.get('correct')==1
            m['rework']+=t.get('redo') or 0
            m['redoChecks']+=t.get('redo') is not None
            m['offered']+=bool(t.get('opportunity'))
            used=bool(t.get('used_prior'))
            m['applied']+=used
            m['verifiedUse']+=used and t.get('correct')==1 and t.get('verification') not in (None,'reported') and t.get('level') in ('validated','adapted')
            m['firstAfterUse']+=used and t.get('first_pass')==1
            m['checkedAfterUse']+=used and t.get('first_pass') is not None
            m['repeatedAfterUse']+=used and t.get('repeat')==1
            m['repeatAfterUseChecks']+=used and t.get('repeat') is not None
            m['avoided']+=t.get('avoided') or 0
            m['tokens']+=t.get('tokens') or 0
            m['metered']+=t.get('tokens') is not None
            meter=t.get('metered',{})
            m['automatic']+=bool(t.get('tokens') is not None and meter.get('missing')==0
                                 and not meter.get('override') and meter.get('tokens')==t['tokens'])
            m['modeled']+=known_identifier(t.get('model'))
            m['elapsedMs']+=round((t.get('elapsed') or 0)*1000)
            m['timed']+=t.get('elapsed') is not None
            for key in ('first_pass','correct','repeat','missed'):
                m[key]+=t.get(key)==1
                m[key+'Checks']+=t.get(key) is not None
            for key in indicators:
                value=t.get('indicators',{}).get(key)
                if type(value) is int:
                    m[key]+=value
                    m[key+'Checks']+=1
        result[role]=dict(m)
    return result


def stop_intervals(db,project):
    db.execute("UPDATE interval_consent SET state='off' WHERE project=?",(project,))
    db.execute('''DELETE FROM meter WHERE project=? AND assignment IN
        (SELECT assignment FROM windows WHERE project=? AND origin!=channel)''',(project,project))
    db.execute('''UPDATE assignments SET channel=NULL WHERE project=? AND id IN
        (SELECT assignment FROM windows WHERE project=? AND origin!=channel)''',(project,project))
    db.execute('DELETE FROM windows WHERE project=?',(project,))


def withdraw_counts(db,project):
    db.execute('DELETE FROM outcome_totals WHERE project=?',(project,))
    db.execute('UPDATE outcome_consent SET since=NULL WHERE project=?',(project,))
    db.execute('UPDATE outcome_install SET first_mode=NULL WHERE project=?',(project,))


def consent(db,project):
    return db.execute('SELECT since FROM outcome_consent WHERE project=?',(project,)).fetchone()


def first_mode(db,project,mode):
    # The wizard records the reviewed choice, but only an explicit configure applies it.
    # Consume this one exception even if the operator selects a different first mode.
    pending=db.execute('SELECT first_mode FROM outcome_install WHERE project=?',(project,)).fetchone()
    if not pending or not pending[0]:
        return False
    db.execute('UPDATE outcome_install SET first_mode=NULL WHERE project=?',(project,))
    return (mode in ('manual','private') and mode==pending[0]
            and not db.execute('SELECT 1 FROM settings WHERE project=?',(project,)).fetchone())


def install_feedback(db,project,root,args,mode,automation):
    """Run only within the wizard refresh transaction, never during ordinary refresh or sync."""
    authority=db.execute("""SELECT a.project,c.since,COALESCE(s.mode,'suggest'),COALESCE(x.state,'on')
        FROM authority a LEFT JOIN new_project_consent c ON c.project=a.project
        LEFT JOIN settings s ON s.project=a.project LEFT JOIN automation x ON x.project=a.project
        WHERE a.id=1""").fetchone()
    if not authority or authority[2] not in ('suggest','manual','private') or authority[3]!='on':
        return 'unavailable'
    if project==authority[0]:
        return 'ineligible'
    prior=consent(db,project)
    if prior:
        return 'already-enabled' if prior[0] else 'off'
    if not authority[1]:
        return 'off'
    try:
        issued,choice=install_intent(root,args.new_install,args.install_transaction)
        stamp=now()
        if not datetime.datetime.fromisoformat(authority[1])<=issued<=datetime.datetime.fromisoformat(stamp):
            return 'ineligible'
    except (OSError,sqlite3.Error):
        return 'unavailable'
    except (ValueError,TypeError,KeyError,RecursionError):
        return 'ineligible'
    eligible=(automation=='on' and mode in ('suggest','manual','private'))
    first=(eligible and choice in ('private','manual')
           and not db.execute('SELECT 1 FROM settings WHERE project=?',(project,)).fetchone())
    # A skipped install cannot be replayed after lifting isolation or resuming automation.
    seen=db.execute('INSERT OR IGNORE INTO outcome_install VALUES(?,?)',(project,choice if first else None))
    if not eligible or seen.rowcount!=1:
        return 'ineligible'
    db.execute('INSERT INTO outcome_consent VALUES(?,?)',(project,stamp))
    return 'enabled'


def publish_outcomes(db,project,mode,enabled,rows):
    since=consent(db,project)
    if not (since and since[0] and enabled and mode!='isolated'):
        db.execute('DELETE FROM outcome_totals WHERE project=?',(project,))
        return
    # Include only assignments opened AND closed after this grant.
    eligible={key for key, in db.execute("""SELECT id FROM assignments WHERE project=? AND start>?
                 AND closed IS NOT NULL""",(project,since[0]))}
    tasks=[r for r in rows if r['id'] in eligible and r['recorded']>since[0] and r.get('trigger')=='task'
           and r.get('generation')==1 and r.get('scope') in ('project','universal')]
    totals=impact(tasks)
    db.execute('INSERT OR REPLACE INTO outcome_totals VALUES(?,?)',(project,encode(totals)))


def shared_outcomes(db):
    # A separate, cumulative cohort. Do not merge it with private contributions
    # or with period charts. Read only additive, allowlisted outcomes.
    projects=active=0
    roles=collections.defaultdict(collections.Counter)
    for body, in db.execute("""SELECT t.data FROM outcome_totals t JOIN authority a ON a.id=1
        JOIN outcome_consent c ON c.project=t.project AND c.since IS NOT NULL
        LEFT JOIN settings s ON s.project=t.project LEFT JOIN automation x ON x.project=t.project
        LEFT JOIN settings ms ON ms.project=a.project LEFT JOIN automation mx ON mx.project=a.project
        WHERE t.project!=a.project AND COALESCE(s.mode,'suggest')!='isolated' AND COALESCE(x.state,'on')='on'
          AND COALESCE(ms.mode,'suggest')!='isolated' AND COALESCE(mx.state,'on')='on'"""):
        projects+=1
        data=json.loads(body)
        active+=bool(data)
        for role in ROLES:
            if role in data:
                allowed=impact([dict(role=role,indicators={k:0 for k,_,_ in ROLE_INDICATORS[role]})])[role]
                roles[role].update({k:v for k,v in data[role].items() if k in allowed and type(v) is int and v>=0})
    return dict(enrolled=projects,reporting=active,roles=dict(roles))


def wisdom(db,project,args,main,mode,automation):
    if args.new_projects:
        check(main,'Requires registered Main')
        if args.new_projects=='on':
            check(automation=='on' and mode in ('suggest','manual','private'),'Requires active Main')
            db.execute('INSERT OR IGNORE INTO new_project_consent VALUES(?,?)',(project,now()))
        else:
            db.execute('DELETE FROM new_project_consent WHERE project=?',(project,))
    if args.meter:
        if args.meter=='on':
            check(automation=='on' and opted_in(db,project),'Enable model-source first with owner permission')
        else:
            stop_intervals(db,project)
        db.execute('INSERT OR REPLACE INTO interval_consent VALUES(?,?)',(project,args.meter))
    if args.sharing=='off':
        db.execute('INSERT OR REPLACE INTO outcome_consent VALUES(?,NULL)',(project,))
        withdraw_counts(db,project)
    if args.sharing=='on':
        check(not main and mode!='isolated' and automation=='on','Sharing requires an active participant')
        db.execute('UPDATE outcome_install SET first_mode=NULL WHERE project=?',(project,))
        db.execute("""INSERT INTO outcome_consent VALUES(?,?) ON CONFLICT(project) DO UPDATE SET
                      since=COALESCE(since,excluded.since)""",(project,now()))
    granted=consent(db,project)
    source=db.execute('SELECT state FROM attribution WHERE project=?',(project,)).fetchone()
    interval_state=db.execute('SELECT state FROM interval_consent WHERE project=?',(project,)).fetchone()
    out=dict(meter=interval_state[0] if interval_state else 'unset',modelSource=source[0] if source else 'unset',automation=automation,mode=mode,main=main,
             sharing=('on' if granted[0] else 'off') if granted else 'unset')
    if main and (args.status or args.new_projects):
        grant=db.execute('SELECT 1 FROM new_project_consent WHERE project=?',(project,)).fetchone()
        out['newProjects']='on' if grant else 'off'
    if args.status or args.meter or args.sharing or args.new_projects or automation!='on':
        return out
    if args.portfolio:
        check(main and mode!='isolated','Requires non-isolated Main')
        return dict(out,participants=shared_outcomes(db))
    rows=[r for r in observations(db,project) if r.get('scope')!='personal']
    tasks=[r for r in rows if r.get('trigger')=='task']
    return dict(out,roles=impact(tasks),coordination=metrics_for(rows))


def impact_panel(data,ui):
    line,ratio,fmt=ui['line'],ui['ratio'],ui['fmt']
    def evidence(roles):
        if not roles:
            return '<p>Waiting for an eligible assignment to close.</p>'
        counts=collections.Counter()
        for row in roles.values():
            counts.update(row)
        def rate(k):
            return ratio(counts[k],counts[k+'Checks'])
        body=line('First Check',rate('first_pass'))+line('Final Check',rate('correct'))
        body+=line('Recovered After Revision',fmt(counts['recovered']))
        body+=line('Prior Guidance',f"{counts['applied']} applied from {counts['offered']} offers · {counts['verifiedUse']} validated or adapted with a successful check")
        if counts['applied']:
            body+=line('First Check After Reuse',ratio(counts['firstAfterUse'],counts['checkedAfterUse']))
            body+=line('Repeat Errors After Reuse',ratio(counts['repeatedAfterUse'],counts['repeatAfterUseChecks']))
        body+=line('Repeat Errors',rate('repeat'))+line('Missed Lessons',rate('missed'))
        cost=fmt(counts['tokens']) if counts['metered'] else 'Unknown'
        body+=line('Measured Tokens',f"{cost} · {counts['metered']} of {counts['tasks']} assignments · {counts['automatic']} automatic")
        if not counts['offered']:
            body+='<p>No matching guidance was offered. Learning effectiveness is still unknown.</p>'
        return body
    shared=data.get('participants')
    if shared is not None:
        if not shared['enrolled']:
            return ''
        body=line('Projects With Outcomes',ratio(shared['reporting'],shared['enrolled']))
        body+='<p>Since each project opted in, across all dates. These counts stay separate from the period charts and lesson contributions.</p>'
        body+=evidence(shared['roles'])
    else:
        body=evidence(data.get('impact',{}))
    body+='<small>Delivery rework and coordination are measured separately. An observed improvement alone cannot establish what caused it.</small>'
    return ui['fold']('Thoth Impact Report',body,'Performance')


def trim_brief(result):
    # Elide repeated reference text only. Preserve all tailored guidance,
    # review obligations, acceptance criteria and actual Library evidence.
    if 'ledger' in result and result.get('enabled'):
        for key in ('answers','shared','competency'):
            result.pop(key,None)
        for key in ('project','personal','lessons','skills','setbacks','retrospective','review'):
            if not result.get(key):
                result.pop(key,None)


CAUSES=('defect','requirement','missed-lesson','handoff','design','other','coordination','integration','external')


def options(brief, checkpoint):
    checkpoint.add_argument('--reviews',default=argparse.SUPPRESS,metavar='ASSIGNMENT=pass|fail')
    checkpoint.add_argument('--review-gap',action='append',default=argparse.SUPPRESS,metavar='ASSIGNMENT=REASON')
    checkpoint.add_argument('--cause',dest='first_cause',choices=CAUSES,default=argparse.SUPPRESS)
    brief.add_argument('--lean',action='store_true')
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


def ledger_parser(sub,library_label,bounded,VERIFY,_STACKS):
    brief=sub.choices['brief']
    brief.add_argument('--stack',choices=_STACKS)
    brief.add_argument('--assignment',type=library_label)
    brief.add_argument('--goal',type=library_label)
    brief.add_argument('--direct',action='store_true')
    cmds=sub.add_parser('ledger',allow_abbrev=False).add_subparsers(dest='operation',required=True)
    cmds.add_parser('status')
    cmds.add_parser('reviews',allow_abbrev=False).add_argument('--goal',required=True,type=library_label)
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
    p.add_argument('--cause',choices=CAUSES)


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


def apply_reviews(rows):
    """Derive the subject's view. Preserve both original event bodies for replay."""
    subjects={(r.get('goal'),r['id']):r for r in rows if r.get('generation')==1}
    for peer in rows:
        if 'reviews' in peer:
            key,verdict=peer['reviews'].split('=')
            target=subjects.get((peer['goal'],key))
            if target:
                target.update(reviewer=peer['role'],review_result=verdict,
                              independent=1,review_ref=peer['evidence'])
    by_goal=collections.defaultdict(list)
    for (goal,_),row in subjects.items():
        if goal:
            by_goal[goal].append(row)
    for goal,tasks in by_goal.items():
        for item in required_checks(tasks):
            target=subjects[(goal,item["assignment"])]
            if target.get("reviewer"):
                target["review_linked"]=item["state"]!="missing"
    return rows


def review_claim(db,project,entry):
    """Accept an explicit verdict on one reported delegated review task."""
    claim=entry.get('reviews')
    check('reviews' not in entry or claim,'Supply --reviews ASSIGNMENT=pass|fail')
    goal=entry.get('goal')
    if 'review_gap' in entry:
        check(entry['trigger']=='goal','Report review exceptions only at goal close')
    if not claim and not goal:
        return
    if not claim and entry['trigger']!='task':
        return
    if not claim and entry.get('scope')=='personal':
        return
    rows=[json.loads(raw) for raw, in db.execute(
        """SELECT data FROM events WHERE project=? AND json_extract(data,'$.goal')=?
           AND json_extract(data,'$.generation')=1""",(project,goal))]
    linked={r['reviews'].split('=')[0]:r for r in rows if r.get('reviews')}
    if entry['id'] in linked:
        check(not entry.get('reviewer') and entry.get('evidence')!=linked[entry['id']]['evidence'],
              'Keep review evidence separate from the reviewed task')
    reserved={r['evidence'] for r in linked.values()}
    check(entry.get('review_ref') not in reserved and entry.get('evidence') not in reserved,
          'Independent review receipt already used')
    if not claim:
        return
    key,_,verdict=claim.partition('=')
    check(goal and slug(key) and verdict in ('pass','fail') and key!=entry['id']
          and entry.get('generation')==1 and entry.get('delegate') and entry.get('first_pass') is not None
          and entry.get('verification') not in (None,'reported') and entry.get('correct')==1
          and slug(entry['evidence']),'Require a completed, verified delegated review and --reviews ASSIGNMENT=pass|fail')
    row=db.execute('SELECT spec FROM assignments WHERE project=? AND id=?',(project,key)).fetchone()
    check(row,'Unknown review target')
    spec=json.loads(row[0])
    peer=peer_plan(spec['role'],spec['risk'],spec['task'])
    check(spec.get('goal')==goal and peer and peer['independent'] and peer['role']==entry['role']
          and spec['role']!=entry['role'],'Expected independent reviewer in the same goal')
    check(key not in linked and not any(r['id']==key and r.get('reviewer') for r in rows),
          'Target already has a review')
    check(not any(entry['evidence'] in (r.get('review_ref'),r.get('evidence')) for r in rows),
          'Use a distinct review receipt')


def required_checks(tasks):
    """Count a receipt only once and never treat a local pass as independent."""
    used=set()
    claims={r['evidence']:r['reviews'].split('=')[0] for r in tasks if 'reviews' in r}
    for t in tasks:
        peer=peer_plan(t['role'],t.get('risk','standard'),t['task'])
        if not peer or not peer['independent']:
            continue
        receipt=t.get('review_ref')
        status='missing'
        if (t.get('independent')==1 and t.get('review_result') in ('pass','fail')
                and t.get('reviewer')==peer['role'] and receipt and receipt!=t.get('evidence')
                and receipt not in used and claims.get(receipt,t['id'])==t['id'] and any(
                    other['role']==peer['role'] and other['role']!='chief' and other.get('delegate') and other['id']!=t['id']
                    and other.get('correct')==1 and other.get('evidence')==receipt
                    and other.get('verification') not in (None,'reported')
                    and other.get('first_pass') is not None for other in tasks)):
            used.add(receipt)
            status=t['review_result']
        yield dict(assignment=t['id'],reviewer=peer['name'],state=status)


def review_queue(db,project,goal):
    tasks=[r for r in observations(db,project) if r.get('goal')==goal and r.get('generation')==1]
    known={r['id'] for r in tasks}
    for key,raw in db.execute("""SELECT id,spec FROM assignments WHERE project=?
                                AND json_extract(spec,'$.goal')=? ORDER BY rowid""",(project,goal)):
        if key not in known:
            tasks.append(dict(json.loads(raw),id=key,generation=1))
    return list(required_checks(apply_reviews(tasks)))


def check_review_gaps(tasks,values,plan):
    pending={r['assignment']:r for r in required_checks(tasks) if r['state']=='missing'}
    for value in values:
        name,sep,why=value.partition('=')
        check(sep and name in pending and why in (*REASONS,'missed','unverified'),
              'Use --review-gap ASSIGNMENT=unavailable|policy|user|missed|unverified once per missing check')
        del pending[name]
    if plan and pending:
        what=', '.join(k+' needs '+r['reviewer'] for k,r in list(pending.items())[:10])
        raise ValueError('Missing independent evidence: '+what+
            '. Record --reviews ASSIGNMENT=pass|fail on a distinct reviewer task or report --review-gap ASSIGNMENT=REASON')


def review_hints(db,project,args,result):
    if not args.goal:
        return
    queue=review_queue(db,project,args.goal)
    targets=[r['assignment'] for r in queue if r['reviewer']==TITLES[args.role] and r['state']=='missing']
    if targets:
        result['reviewTargets']=targets[:3]
        while result['reviewTargets'] and len(encode(result).encode())>2450:
            result['reviewTargets'].pop()
        if not result['reviewTargets']:
            del result['reviewTargets']


def revision_stats(db,project,tasks):
    """Inspect reported work without inferring ownership from simultaneous corrections."""
    missed=[t for t in tasks if t['role']=='chief' and t.get('first_pass')==0]
    others={t.get('goal') for t in tasks if t['role']!='chief' and t.get('first_pass')==0 and t.get('goal')}
    causes={}
    for key,raw in db.execute('SELECT assignment,data FROM attempts WHERE project=? ORDER BY rowid',(project,)):
        if key not in causes:
            causes[key]=json.loads(raw).get('cause')
    return dict(firstMisses=len(missed),recovered=sum(t.get('correct')==1 for t in missed),
                sameGoalAsPeer=sum(t.get('goal') in others for t in missed),
                firstCauses=dict(collections.Counter(t.get('first_cause') or causes.get(t['id']) or 'unknown' for t in missed)))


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
    reviews=list(required_checks(tasks))
    due=len(reviews)
    reviewed=sum(r['state']!='missing' for r in reviews)
    result={key:sum(row[key] for row in roles.values()) for key in COUNTS}
    result.update(goals=1,planned=int(plan is not None),roles=roles,assignments=len(specialists),
                  handoffs=len(specialists),visible=sum(t.get('handoff')=='both' for t in specialists),
                  reviewsDue=due,reviewed=reviewed,unplanned=len(assigned-owners) if plan else 0,
                  cross=int(bool(plan and plan['cross'])),tokens=sum(t.get('tokens') or 0 for t in specialists),
                  tokenSamples=sum(t.get('tokens') is not None for t in specialists))
    reports=[t['indicators']['unnecessary-delegations'] for t in chiefs
             if 'unnecessary-delegations' in t.get('indicators',{})]
    result.update(unnecessary=sum(reports),judgments=len(reports))
    # Check the plan and its execution separately from delivery rework.
    eligible=bool(plan and owners and not blocked)
    result.update(routingChecks=int(eligible),routingPassed=int(eligible and not missed
                  and all(r['state']=='pass' for r in reviews) and result['visible']==len(specialists)
                  and not result['unknown'] and not result['unnecessary']))
    result['advice']=next(key for key,needed in (
        ('missing',missed),('plan',not plan),('blocked',blocked),('unknown',result['unknown']),
        ('review',any(r['state']!='pass' for r in reviews)),('visibility',result['visible']<len(specialists)),
        ('extra',result['unnecessary'] or result['unplanned']),('covered',True)) if needed)
    return result


def assess(db,project,entry,main,mode):
    if entry['role']!='chief' or entry['scope']=='personal':
        return
    if entry['trigger']=='goal':
        tasks=[t for t in observations(db,project) if t.get('goal')==entry['goal'] and t.get('generation')==1]
        check_review_gaps(tasks,entry.get('review_gap',[]),plan_for(db,project,entry['goal']))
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
    fields=set(COUNTS)|set('goals planned routingChecks routingPassed assignments handoffs visible reviewsDue reviewed unplanned cross tokens tokenSamples unnecessary judgments'.split())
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
    if d.get('reviewsDue',0) > d.get('reviewed',0):
        summary += ('<small>Check each required review against the same goal. Sage looks for a separate specialist result with matching evidence. Missing evidence does not prove a review was skipped.</small>')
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
    if d.get('routingChecks'):
        summary += line('Complete Coordination',share('routingPassed','routingChecks'))
        summary += '<small>Planned goals with available owners, visible handoffs and required reviews. A delivery correction alone does not count against Vizier.</small>'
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
    return dict(roles=roles,days={d:days[d] for d in sorted(days)[-14:]})


def withdraw_methods(db,project):
    db.execute('DELETE FROM method_consent WHERE project=?',(project,))
    db.execute("""UPDATE rollups SET data=json_remove(data,'$.methodVotes','$.current.methodVotes','$.monthMethodVotes')
                  WHERE project=?""",(project,))


def publish_counts(db,project,main,mode,enabled,rows):
    publish_outcomes(db,project,mode,enabled,rows)
    council.publish_effects(db,project,main,mode,enabled,rows,apply_reviews)
    if not enabled or mode=='isolated' or (not main and mode!='private'):
        db.execute('DELETE FROM rollups WHERE project=?',(project,))
        return
    tasks=[r for r in rows if r.get('trigger')=='task' and r.get('scope')!='personal'
           and r.get('scope')!='task' and (main or r.get('active_eligible'))]
    # Project-only reviews must not change the shared view of a different task.
    apply_reviews(tasks)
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
    return dict(roles=roles,participants=shared_outcomes(db),delegation=combine(summaries),project='Main Thoth',insights=collective_methods(method_votes)+collective_summary(counts_total),portfolio=True,projects=count,days=days,day=datetime.date.today().isoformat())


def comparison(tasks):
    """Two adjacent five-assignment windows per known local group, in journal order."""
    import collections
    roles='chief architect designer developer documentation gatekeeper qa researcher scribe security sage'.split()
    risks=('low','standard','high','security','release')
    # Match on exact local categories but display only fixed, public workflow labels.
    labels=('build ui design test review security release docs research architecture memory learning '
            'implementation development coding fix feature migration testing verification deployment '
            'documentation discovery coordination maps forms api tooling').split()
    counts=dict(better=0,worse=0,same=0,excluded=0,modelSamples=0)
    groups=collections.defaultdict(lambda:collections.deque(maxlen=10))
    for i,r in enumerate(tasks):
        if r.get('trigger')!='task' or r.get('scope') not in ('project','universal') or not known_identifier(r.get('model')):
            continue
        counts['modelSamples']+=1
        role,task,risk=r.get('role'),r.get('task'),r.get('risk')
        if role in roles and risk in risks and known_identifier(task) and len(task)<=64:
            # Keep missing checks in their original positions until the window is full.
            groups[role,task,risk,r['model']].append((i,r))

    best=()
    for (role,task,risk,model),group in groups.items():
        rows=[r for _,r in group]
        first=[r.get('first_pass') for r in rows]
        if (len(rows)<10 or any(type(x)!=int or x not in (0,1) for x in first)
                or any(r.get(k) in ('unknown','exempt') for k in ('classification','first_check') for r in rows)):
            counts['excluded']+=1
            continue
        before,after=sum(first[:5]),sum(first[5:])
        delta=after-before
        counts['better' if delta>0 else 'worse' if delta<0 else 'same']+=1
        changed=any(len({r[k] for r in rows if known_identifier(r.get(k))})>1 for k in ('release','instruction_version'))
        rank=(delta<0,abs(delta),not changed,group[-1][0])
        if rank>best:
            best=rank
            label=task.lower() if task.lower() in labels else 'other'
            counts['example']=dict(role=role,task=label,before=before,after=after,changed=changed)
    return counts



# Dashboard presentation. All source data comes from the selected local snapshot
# or an existing numeric rollup. Never fetch project records from a portfolio.
def weekly_results(days, day):
    today = datetime.date.fromisoformat(day)
    weeks = []
    for end in (7, 0):
        rows = [days.get((today - datetime.timedelta(days=offset)).isoformat(), (0, 0, 0))
                for offset in range(end, end + 7)]
        total, checked, passed = map(sum, zip(*rows))
        weeks.append((total, checked, passed))
    return weeks


def progress(data, ui):
    """Keep a change in comparable local assignments distinct from pooled volume."""
    e, line, fmt = ui['e'], ui['line'], ui['fmt']
    if data.get('portfolio'):
        before, after = weekly_results(data['days'], data['day'])
        enough = all(n >= 5 and n*5 >= total*4 for total, n, passes in (before, after))
        def result(week):
            total, n, passes = week
            return f'{fmt(passes)} / {fmt(n)} passed first try · {fmt(total)} assignments' if n else 'No first checks'
        if enough:
            title = f'{before[2]/before[1]:.0%} to {after[2]/after[1]:.0%} on the first try'
            text = 'Pooled results can change when projects or assignments change. Check similar work locally.'
        else:
            title = 'No weekly comparison yet'
            text = 'Each week needs five first checks covering at least 80% of assignments.'
        proof = line('Previous 7 Days', result(before)) + line('Last 7 Days', result(after))
        return title, text, proof
    c = data.get('comparison',{'modelSamples':0})
    sample = c.get('example')
    if not sample:
        n = c['modelSamples']
        title = 'No matching history yet'
        text = ('No eligible assignments have a recorded model.' if not n else
                f'Assignments with a known model available for matching · {fmt(n)}.')
        proof = ('<p>Compare the latest five with the previous five for the same specialist, task, risk and known model. '
                 'Both sets need five recorded first checks. Personal and task-only records stay out.</p>')
        return title, text + ' Sage needs two sets of five comparable first checks.', proof
    title = f"{TITLES[sample['role']]} · {sample['before']}/5 to {sample['after']}/5"
    trend = ('more' if sample['after'] > sample['before'] else 'fewer' if sample['after'] < sample['before'] else 'as many')
    text = f"The latest five {sample['task'].replace('-', ' ')} assignments had {trend} first-pass successes."
    if sample['changed']:
        text += ' The release or guidance changed.'
    proof = (line('Matched Groups', f"{c['better']} improved · {c['same']} unchanged · {c['worse']} declined")
             + line('Incomplete Groups', fmt(c['excluded']))
             + '<p>Same role, task, risk and model. The example prioritizes a decline. A change alone cannot establish its cause.</p>')
    return title, text, proof


def priority(data, ui):
    """Return one bounded, non-blocking suggestion and the tab that supports it."""
    d = data.get('delegation') or {}
    main, count, known = ui['main'], ui['count'], ui['known']
    total, missing, cover = ui['total'], ui['missing'], ui['cover']
    missed = total('checked') - total('correct')
    gap = d.get('reviewsDue',0) - d.get('reviewed',0)
    def owner(field):
        active = [r for r in data['roles'] if field(r) > 0]
        return TITLES[max(active,key=field)['key']] if active else 'Vizier'
    if not count:
        if main:
            return ('No project results yet', 'This view includes Main and eligible private summaries. Open a project dashboard for local work.', None)
        if data.get('opened'):
            return ('Finish the first assignment', 'Work is in progress. The first check and final outcome will appear once the assignment closes.', None)
        return ('Start with one real assignment', 'Ask Thoth to handle a project task. Sage will show the first check and final result after it closes.', None)
    if missed:
        name = owner(lambda r:r['checked'] - r['correct'])
        return (f'Inspect {name} outcomes', f'Incorrect final results across all roles · {missed}. Check what went wrong before repeating the work.', 'Performance')
    if d.get('missed'):
        return ('Check missed assignments', f"Vizier missed {d['missed']} planned role assignments. Check the handoffs before the next goal.", 'Specialists')
    if gap>0:
        return ('Check independent reviews', f"Only {d['reviewed']} of {d['reviewsDue']} required reviews have matching evidence. Ask Vizier to verify the remaining {gap}.", 'Specialists')
    if d.get('handoffs',0)>d.get('visible',0):
        return ('Check missing handoffs', f"Vizier reported both updates on {d['visible']} of {d['handoffs']} assignments. Check which specialist updates were missed.", 'Specialists')
    if d.get('unnecessary'):
        return ('Narrow the next assignment', f"Vizier reported {d['unnecessary']} unnecessary delegations. Check the roles involved.", 'Specialists')
    if data.get('comparison',{}).get('worse'):
        return ('Investigate the drop in first passes', 'Compare recent attempts with earlier work in the same category before changing specialist guidance.', 'Performance')
    if missing:
        name = owner(lambda r:r['tasks']-r['firstChecked']-r['coverage']['exempt'])
        return (f'Check first-pass reporting with {name}', f'Missing first checks across all roles · {missing}. Record the next result before revisions.', 'Performance')
    if total('checked') < count:
        return ('Confirm final outcomes', f"Final results were reported for {total('checked')} of {count} assignments. Check the remaining work.", 'Performance')
    if known > ui['won']:
        name = owner(lambda r:r['firstChecked']-r['first'])
        return (f'Review {name} first attempts', f"First checks missed across all roles · {known-ui['won']}. Look for a recurring cause before changing guidance.", 'Performance' if main else 'Quality')
    if not main and data.get('caseCount'):
        return ('Test a lesson on the next task', 'Sage has a local case waiting for validation. Check that the next assignment is relevant.', 'Library')
    if not main and cover('model') < count:
        return ('Capture the model on the next task', 'Sage needs known models to compare similar assignments fairly.', 'Performance')
    return ('Keep checking comparable work', 'No outstanding action stands out in the recorded outcomes. Check whether earlier lessons helped on later work.', 'Library')


def recovery(data,ui):
    missed = ui['known'] - ui['won']
    if not missed or 'recovered' not in data:
        return ''
    recovered = data['recovered']
    return f'<p class="outcome">Correct after missing the first check · <b>{recovered} of {missed}</b></p>'


def revisions(data,ui):
    """Explain recent rework with fixed categories only. Never pool local causes."""
    rows=[r for r in data['activity'] if r.get('first_pass')==0]
    if not rows:
        return ''
    causes=collections.Counter(c for r in rows for c in set(r.get('causes',[]))
                              if c in ('defect','requirement','missed-lesson','handoff','design','other'))
    body=(recovery(data,ui)+f"<p>First checks that needed another attempt in the latest {len(data['activity'])} assignments · {len(rows)}.</p>")
    if causes:
        body+=ui['line']('Reported Causes',' · '.join(f"{c.replace('-',' ').title()} {n}" for c,n in causes.most_common()))
        body+='<small>An assignment can have more than one cause. Check Recent Verification before changing guidance.</small>'
    else:
        body+='<small>No causes recorded for these first checks. Ask the specialist to record what changed on the next revision.</small>'
    return ui['section']('Where Work Needed Revision',body,'First Pass')


def overview(data, ui):
    fmt, e, ratio = ui['fmt'], ui['e'], ui['ratio']
    card, section, details = ui['card'], ui['section'], ui['details']
    total, cover = ui['total'], ui['cover']
    main, count, known, eligible = ui['main'],ui['count'],ui['known'],ui['eligible']
    if main:
        n = data['projects']
        context = f"{n} project" + ('' if n==1 else 's')
    else:
        n = sum(data.get('opened',{}).values())
        active = sum(bool(r['tasks']) for r in data['roles'])
        context = f'{n} in progress' if n else f"{active} active role"+('' if active==1 else 's')
    def outcome(label, passed, checked, possible):
        note = f'{fmt(checked)} of {fmt(possible)} reported' if possible else 'No eligible work' if count else 'No results yet'
        return card(label, ratio(passed,checked) if checked else '—',note)
    hero = (card('Assignments',fmt(count),context)
            + outcome('First Pass',ui['won'],known,eligible)
            + outcome('Final Correct',total('correct'),total('checked'),count))
    title, text, target = priority(data,ui)
    # An additional pointer label activates the same native radio as the sidebar.
    # Keyboard and screen reader users have the original named radio group.
    jump = ''
    if target:
        index = ('Overview','Specialists','Performance','Quality','Library').index(target)
        jump = f'<label class="jump" for="view-{index}" aria-hidden="true">View {target} <span>→</span></label>'
    body = (f'<article class="next-step"><div class="step-body"><span class="eyebrow">{gold_icon("Sage Recommendations")} Sage Recommendation</span>'
            f'<h2>{e(title)}</h2><p>{e(text)}</p></div>{jump}</article>')
    if main:
        body += (f'<small class="scope-note">Participating Projects · {data["projects"]} with outcomes in this period. '
                 'Only Main and eligible private summaries are included. Local-only work stays in its project.</small>')
    if not count:
        return hero,body
    headline, explanation, evidence = progress(data,ui)
    progress_card = section('Weekly First Pass' if main else 'Is Work Improving?',
                            f'<h3>{e(headline)}</h3><p>{e(explanation)}</p>'
                            + recovery(data,ui) + details('How Sage Compares Work',evidence),'Performance')
    used, offered = cover('applied'),cover('opportunities')
    if offered:
        learning = f'Prior lessons applied · {fmt(used)} of {fmt(offered)} offers'
    else:
        learning = 'No lesson offers recorded'
    confirmed,avoided = cover('transfer'),total('avoided')
    if confirmed or avoided:
        if not offered:
            learning = 'Evidence of lesson reuse' if confirmed else 'Documented rework avoided'
        proof = (f"{fmt(confirmed)} assignment"+('' if confirmed==1 else 's')+' validated or adapted a lesson. ' if confirmed else '')
        proof += ('No avoided rework documented.' if not avoided else f'Documented cases of avoided rework · {fmt(avoided)}.')
        if not offered:
            proof += ' No offers recorded.'
    elif not main and data.get('caseCount'):
        num = data['caseCount']
        proof = f"{num} local "+('case needs' if num==1 else 'cases need')+' validation. See Library for the next test.'
    else:
        proof = 'Look for a lesson applied to later work. Practice alone does not establish improvement.'
    body += ui['pair'](progress_card,section('Learning on Real Work',f'<h3>{e(learning)}</h3><p>{e(proof)}</p>'
                      +details('How Sage Checks Reuse','<p>Sage records when earlier guidance was offered and applied on an assignment. A later test or adaptation supplies stronger evidence. Counts can overlap.</p>'),'Library'))
    return hero,body

FOCUS_STYLE="""
.totals{width:min(100%,clamp(39rem,57%,48rem));grid-template-columns:repeat(3,minmax(0,1fr))}
.totals article:nth-child(n)>strong{grid-row:2;font-size:clamp(1.42rem,19cqi,2.2rem);line-height:1.18}
.totals small{line-height:1.23}
.next-step{display:flex;align-items:center;justify-content:space-between;gap:.75rem 2rem;background:linear-gradient(112deg,var(--soft),transparent 76%),var(--panel);border-left:4px solid var(--gold)}
.step-body{max-width:52rem}
.eyebrow{display:flex;align-items:center;gap:.5rem;font-weight:600;font-size:.93rem;color:var(--gold)}
.eyebrow .glyph{width:1.25rem;height:1.25rem}
.next-step h2{font-size:clamp(1.24rem,2vw,1.8rem);margin:.32rem 0 .14rem}
.next-step p{margin:0;color:var(--muted)}
.jump{display:inline-flex;align-items:center;justify-content:space-between;gap:1rem;min-height:44px;
 flex-shrink:0;color:var(--text);background:var(--highlight);border:1px solid var(--gold);
 border-radius:.48rem;font-size:.94rem;font-weight:600;padding:.45rem 1rem;cursor:pointer}
.jump span{font-size:1.2rem;color:var(--gold)}
.jump:hover{box-shadow:0 0 0 2px var(--border)}
.scope-note{margin:0 .25rem}
.fold{margin:0;padding:0;border:0}
.fold>summary{font-size:1rem;min-height:2.25rem;line-height:2}
.fold[open]>summary{margin-bottom:.55rem}
.fold>article+article,.fold>div+article,.fold>article+div{margin-top:var(--gap)}
.outcome{font-size:.96rem;line-height:1.4;color:var(--text);margin:.35rem 0}.outcome b{color:var(--gold)}.fold>summary .glyph{width:1rem;height:1rem;margin-right:.4rem;vertical-align:middle}
.profile .skill-summary{grid-template-columns:1fr auto;gap:.5rem;line-height:1.35}
.profile .skill-summary>span{color:var(--text);font:600 1.18rem var(--display)}
.profile .skill-summary small{grid-column:auto}
.profile .skill-summary small:last-child{grid-column:1/-1;text-align:left;color:var(--text)}
@media(min-width:761px) and (max-width:1310px), (max-width:360px){
 .profile .skill-summary{grid-template-columns:1fr}
 .profile .skill-summary small{text-align:left}
}
details>summary{padding-block:.32rem}
@media(max-width:1120px){
 .totals{width:min(39rem,100%)}
 .totals article{column-gap:.44rem}
}
@media(max-width:760px){
 .next-step{align-items:stretch;flex-direction:column;gap:.7rem}
 .next-step p{font-size:.94rem}
 .totals article:nth-child(n)>strong{font-size:clamp(1.1rem,19cqi,1.65rem)}
 .totals article{min-height:5.65rem;align-content:center}
 .jump{font-size:.91rem}
}
@media(max-width:545px){
 .totals h3{font-size:clamp(.7rem,3.12vw,.83rem)}
 .totals small{font-size:.72rem}
 .totals article:nth-child(n)>strong{font-size:clamp(.97rem,18.4cqi,1.5rem)}
}
@media(max-width:375px){
 .rail fieldset{grid-template-columns:repeat(4,minmax(0,1fr));gap:.2rem}
 .rail label{padding-inline:.08rem}
 .next-step{padding:.75rem;gap:.55rem}
 .next-step h2{font-size:1.13rem}
 .next-step p{font-size:.89rem}
}
@media print{.jump{display:none}.next-step{color:black}}
"""
