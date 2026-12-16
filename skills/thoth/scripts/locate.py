"""Read-only routing hints for explicitly named local targets. Run with python -I."""
import json
import os
from pathlib import Path
import stat
import sys


ROLES = 'coordinator architect designer developer qa documentation scribe researcher security gatekeeper sage'.split()
STORED = set(ROLES) | {'builder','historian','scrive'}
LIMIT = 4 * 1024 * 1024


def require(ok):
    if not ok:
        raise ValueError('Unsafe or unsupported routing evidence')


def inspect(path, kind=None):
    """Only inspect a child of an already checked directory."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    require(not getattr(info,'st_file_attributes',0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    require(stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
    if kind:
        require(kind(info.st_mode))
    return info


def directory(raw):
    path = Path(raw)
    require(path.is_absolute() and '..' not in path.parts and len(path.parts)<=256)
    require(not raw.startswith(('//','\\\\')) and not any(ord(c)<32 for c in raw))
    if os.name=='nt':
        require(len(path.drive)==2 and not path.is_reserved())
        for part in path.parts[1:]:
            require(not part.endswith((' ','.')) and not Path(part).is_reserved()
                    and not any(c in part for c in ':*?"<>|'))
    current = Path(path.anchor)
    for child in path.parts[1:]:
        candidate = current/child
        info = inspect(candidate)
        if info is None:
            break
        if stat.S_ISREG(info.st_mode):
            require(candidate==path)
            break
        current = candidate
    return current


def unique(pairs):
    obj = dict(pairs)
    require(len(obj)==len(pairs))
    return obj


def selected(root, path, info):
    require(info.st_nlink==1 and info.st_size<=LIMIT)
    with path.open('rb') as source:
        require(os.path.samestat(info,os.fstat(source.fileno())))
        raw = source.read(LIMIT+1)
    require(len(raw)==info.st_size)
    data = json.loads(raw.decode('utf8'),object_pairs_hook=unique)
    require(data['recordType']=='codex-render-manifest' and type(data['schemaVersion']) is int
            and data['schemaVersion'] in (4,5,6,7) and Path(data['projectRoot'])==root)
    roles = data['roles']
    enabled = data['learning']['roles']
    require(isinstance(roles,list) and isinstance(enabled,list) and 0<len(enabled)<=len(roles)<=len(STORED))
    require(all(r['status'] in ('selected','not-needed','unresolved') for r in roles))
    require(len({r['role'] for r in roles})==len(roles) and all(r['role'] in STORED for r in roles))
    names = [r['role'] for r in enabled]
    require(len(set(names))==len(names) and set(names)=={r['role'] for r in roles if r['status']=='selected'})
    return names


def source_layout(root):
    # This identifies a source layout only. It cannot prove registration or authorize execution.
    if not inspect(root/'PROJECT.md',stat.S_ISREG):
        return False
    for rel in ['skills/thoth/SKILL.md','skills/thoth-sage/scripts/sage.py',
                *(f'agents/{role}/ROLE.md' for role in ROLES)]:
        leaf = root/rel
        if directory(str(leaf))!=leaf.parent or not inspect(leaf,stat.S_ISREG):
            return False
    return True


def locate(raw):
    try:
        here = directory(raw)
        authority = None
        roles = []
        main = False
        for root in (here,*here.parents):
            rules = root/'AGENTS.md'
            if not authority and inspect(rules,stat.S_ISREG):
                authority = rules
            meta = root/'.thoth'
            if inspect(meta,stat.S_ISDIR):
                manifest = meta/'render-manifest.json'
                info = inspect(manifest,stat.S_ISREG)
                if info:
                    roles = selected(root,manifest,info)
                    break
            if inspect(root/'.git') or inspect(meta):
                main = source_layout(root)
                if main:
                    roles = ROLES
                break
        else:
            require(authority)
            root = authority.parent
        return dict(root=str(root),status='managed' if roles else 'unmanaged',roles=roles,
                    authority=str(authority) if authority else None,main=main)
    except (OSError,ValueError,TypeError,KeyError,RecursionError,OverflowError):
        return dict(root=None,status='unavailable',roles=[],authority=None,main=False)


def route(paths):
    origin = locate(os.getcwd())
    targets = [locate(p) for p in paths]
    for target in targets:
        target['crossing'] = (Path(target['root'])!=Path(origin['root'])
                              if target['root'] and origin['root'] else None)
    roots = {Path(r['root']) for r in [origin,*targets] if r['root']}
    return dict(origin=origin,targets=targets,multipleRoots=len(roots)>1)


if __name__=='__main__':
    if not 1<=len(sys.argv)-1<=8:
        print('{"error":"expected-one-to-eight-targets"}')
        sys.exit(2)
    print(json.dumps(route(sys.argv[1:]),separators=(',',':')))
