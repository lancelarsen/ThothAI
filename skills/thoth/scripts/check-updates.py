"""Advisory release comparison. No installation, project execution, or authorization."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import queue
import stat
import sys
import tempfile
import time
import threading
import urllib.parse
import urllib.request

CHANNEL = "https://raw.githubusercontent.com/lancelarsen/ThothAI/main/release/update-channel.json"
LIMIT = 16384
TTL = 86400
VERSION = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?", re.ASCII)


def version(value):
    if not isinstance(value, str) or len(value) > 128:
        raise ValueError("version")
    match = VERSION.fullmatch(value)
    if not match:
        raise ValueError("version")
    pre = match[4].split('.') if match[4] else None
    if pre and any(x.isdigit() and len(x) > 1 and x[0] == '0' for x in pre):
        raise ValueError("version")
    return tuple(int(match[i]) for i in (1, 2, 3)), pre


def newer(left, right):
    a, ap = version(left)
    b, bp = version(right)
    if a != b:
        return a > b
    if ap is None or bp is None:
        return ap is None and bp is not None
    for x, y in zip(ap, bp):
        if x == y:
            continue
        if x.isdigit() and y.isdigit():
            return int(x) > int(y)
        if x.isdigit() != y.isdigit():
            return not x.isdigit()
        return x > y
    return len(ap) > len(bp)


def plain(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 400:
        raise ValueError("summary")
    # Display as inert single-line ASCII prose, not Markdown or terminal controls.
    return ' '.join(re.sub(r'[^A-Za-z0-9 .,;:!?()/-]', ' ', value).split())[:240]


def channel_url(value):
    parsed = urllib.parse.urlsplit(value)
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.fragment or parsed.query:
        raise ValueError("channel")
    return value


def decode(data, limit=LIMIT):
    if len(data) > limit:
        raise ValueError("size")
    def unique(pairs):
        out = {}
        for key, value in pairs:
            if key in out:
                raise ValueError("duplicate")
            out[key] = value
        return out
    return json.loads(data.decode('utf-8'), object_pairs_hook=unique)


def manifest(value):
    if not isinstance(value, dict) or set(value) != {'schemaVersion', 'version', 'summary', 'installerCommit', 'helperSourceCommit'} or type(value['schemaVersion']) is not int or value['schemaVersion'] != 1:
        raise ValueError("manifest")
    version(value['version'])
    for key in ('installerCommit', 'helperSourceCommit'):
        if not isinstance(value[key], str) or not re.fullmatch('[a-fA-F0-9]{40}', value[key]):
            raise ValueError("commit")
    result = dict(value)
    result['summary'] = plain(value['summary'])
    if not result['summary']:
        raise ValueError("summary")
    return result


def safe(path):
    """Reject existing symlink/reparse ancestors; not a hostile same-user race boundary."""
    path = Path(os.path.abspath(path))
    for part in reversed((path, *path.parents)):
        try:
            info = part.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
            raise ValueError("linked-path")
    return path


def read(path, limit=LIMIT):
    path = safe(path)
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
        raise ValueError("file")
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NONBLOCK', 0)
    fd = os.open(path, flags)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("file")
        data = stream.read(limit + 1)
        if len(data) > limit:
            raise ValueError("size")
        return data


def atomic(path, value):
    safe(path)
    fd, temp = tempfile.mkstemp(prefix='.update-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(json.dumps(value, separators=(',', ':')).encode('utf-8'))
            stream.flush()
            os.fsync(stream.fileno())
        safe(path)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


class Lock:
    def __init__(self, path):
        self.path = path
        self.fd = None

    def __enter__(self):
        safe(self.path)
        self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        try:
            info = os.fstat(self.fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError('lock')
            if os.name == 'nt':
                import msvcrt
                if info.st_size == 0:
                    os.write(self.fd, b'0')
                os.lseek(self.fd, 0, 0)
                msvcrt.locking(self.fd, msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except Exception:
            os.close(self.fd)
            self.fd = None
            raise
        return self

    def __exit__(self, *args):
        os.close(self.fd)  # OS releases lock on close/crash; never unlink the lock.


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError('redirect')


def _fetch(url):
    # No proxy credentials, cookies, authentication handlers, or project data.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    request = urllib.request.Request(channel_url(url), headers={'Accept': 'application/json', 'User-Agent': 'Thoth-Update-Check/1'})
    with opener.open(request, timeout=3) as response:
        if response.status != 200:
            raise ValueError('http')
        data = response.read(LIMIT + 1)
        if len(data) > LIMIT:
            raise ValueError('size')
        return data


def fetch(url, timeout=3):
    # Bound total caller latency, including DNS and slow response trickles.
    # A timed-out daemon may finish its read later; it never writes cache/state.
    result = queue.Queue(maxsize=1)
    def worker():
        try:
            result.put((_fetch(url), None))
        except Exception as error:
            result.put((None, error))
    threading.Thread(target=worker, daemon=True).start()
    data, error = result.get(timeout=timeout)
    if error:
        raise error
    return data


def local_version(path, kind):
    try:
        value = decode(read(path, 1024 * 1024), 1024 * 1024)
        if kind == 'skills':
            if set(value) != {'schemaVersion', 'version'} or type(value['schemaVersion']) is not int or value['schemaVersion'] != 1:
                raise ValueError('identity')
            result = value['version']
        else:
            if value.get('recordType') != kind or value.get('package', {}).get('name') != 'thoth-workspace':
                raise ValueError('identity')
            if type(value.get('schemaVersion')) is not int or value['schemaVersion'] not in ([1] if kind == 'helper-pin' else [4, 5, 6, 7]):
                raise ValueError('identity')
            result = value['package']['version']
        version(result)
        return result
    except Exception:
        return None


def check(project, cache, force=False, url=CHANNEL, fetcher=fetch, clock=time.time, release_info=None):
    try:
        if not Path(project).is_absolute():
            raise ValueError('project')
        project = safe(project)
        if not project.is_dir():
            raise ValueError('project')
        url = channel_url(url)
        cache = safe(cache)
        try:
            cache.relative_to(project)
        except ValueError:
            pass
        else:
            raise ValueError('cache-inside-project')
        cache.mkdir(parents=True, exist_ok=True, mode=0o700)
        safe(cache)
        key = hashlib.sha256(url.encode()).hexdigest()
        project_key = hashlib.sha256(os.path.normcase(str(project.resolve())).encode()).hexdigest()
        with Lock(cache / (key + '.lock')):
            now = clock()
            cached = None
            try:
                cached = decode(read(cache / (key + '.json')))
                if set(cached) != {'at', 'manifest', 'lastSuccess'} or type(cached['at']) not in (int, float):
                    cached = None
                else:
                    for field in ('manifest', 'lastSuccess'):
                        if cached[field] is not None:
                            cached[field] = manifest(cached[field])
            except Exception:
                cached = None
            source = 'cache'
            if force or cached is None or not 0 <= now - cached['at'] < TTL:
                source = 'network'
                # Persist the attempt before networking: an unwritable cache must
                # not cause a fresh request on every command, and a crash retains backoff.
                cached = {'at': now, 'manifest': None, 'lastSuccess': cached['lastSuccess'] if cached else None}
                atomic(cache / (key + '.json'), cached)
                try:
                    remote = manifest(decode(fetcher(url)))
                except Exception:
                    remote = None
                cached = {'at': now, 'manifest': remote, 'lastSuccess': remote or (cached['lastSuccess'] if cached else None)}
                atomic(cache / (key + '.json'), cached)
            remote = cached['manifest']
            skills = local_version(release_info or Path(__file__).with_name('release-info.json'), 'skills')
            pin = project / '.thoth/helper-pin.json'
            managed = local_version(pin, 'helper-pin')
            if not pin.exists():
                managed = local_version(project / '.thoth/render-manifest.json', 'codex-render-manifest')
            scopes = {'skills': skills, 'project': managed}
            comparisons = {scope: {'version': value, 'state': 'unknown' if value is None or remote is None else 'behind' if newer(remote['version'], value) else 'ahead' if newer(value, remote['version']) else 'current'} for scope, value in scopes.items()}
            behind = [scope for scope in comparisons if comparisons[scope]['state'] == 'behind']
            notification = False
            if remote and behind:
                release_key = hashlib.sha256(remote['version'].encode()).hexdigest()
                mark = cache / (key + '-' + project_key + '-' + release_key + '.json')
                try:
                    previous = decode(read(mark))
                except Exception:
                    previous = None
                notification = force or previous != {'notified': remote['version']}
                if notification:
                    atomic(mark, {'notified': remote['version']})
            return {'status': 'available' if remote else 'unavailable', 'source': source, 'channel': url, 'scopes': comparisons, 'release': remote, 'staleRelease': None if remote else cached['lastSuccess'], 'notify': notification, 'behind': behind, 'advisoryOnly': True}
    except Exception:
        return {'status': 'unavailable', 'reason': 'local-state-or-check-busy', 'notify': False, 'advisoryOnly': True}


def default_cache():
    selected = os.environ.get('LOCALAPPDATA' if os.name == 'nt' else 'XDG_CACHE_HOME')
    fallback = Path.home() / ('AppData/Local' if os.name == 'nt' else '.cache')
    base = Path(selected) if selected and Path(selected).is_absolute() else fallback
    return base / 'Thoth/update-checks'


def main():
    try:
        parser = argparse.ArgumentParser()
        parser.add_argument('--project', required=True)
        parser.add_argument('--force', action='store_true')
        parser.add_argument('--cache')
        parser.add_argument('--refresh-status',action='store_true')
        parser.add_argument('--channel-url', default=CHANNEL)
        args = parser.parse_args()
        result = check(args.project, args.cache or str(default_cache()), args.force, args.channel_url)
        if args.refresh_status and not args.cache and args.channel_url==CHANNEL:
            try:
                import subprocess
                import sys
                root=safe(Path(args.project))
                skills=Path(__file__).resolve().parents[2]
                script=skills/'thoth-sage/scripts/sage.py'
                if (root/'.thoth/local/.gitignore').is_file() and script.resolve(strict=True)==script and not skills.is_relative_to(root):
                    subprocess.run([sys.executable,'-I',str(script),'refresh-status'],cwd=root,timeout=10,
                        stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            except Exception:
                pass
        print(json.dumps(result, separators=(',', ':')))
    except Exception:
        print('{"status":"unavailable","notify":false,"advisoryOnly":true}')


if __name__ == '__main__':
    main()
