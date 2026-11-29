"""Private invocation records over a bounded, serialized stdio protocol."""
import base64
import ctypes
import errno
import fcntl
import hashlib
import json
import os
import re
import stat
import sys
import uuid

LIMIT = 8 * 1024 * 1024
KINDS = {
    'binding': ('binding-', '.json'),
    'measurement': ('binding-', '.measurement.json'),
    'registration-intent': ('binding-', '.intent.json'),
    'registration-started': ('binding-', '.started.json'),
    'registration-outcome': ('binding-', '.outcome.json'),
    'run-intent': ('run-', '.intent.json'),
    'run-started': ('run-', '.started.json'),
    'run-outcome': ('run-', '.outcome.json'),
}
ID = re.compile(r'[a-z][a-z0-9-]{0,63}\Z')
STAGE = re.compile(r'stage\.(' + '|'.join(KINDS) + r')\.([a-z][a-z0-9-]{0,63})\.[a-f0-9]{32}\.json\Z')


def require(value):
    if not value:
        raise ValueError('registry-operation-refused')


def digest(value):
    return hashlib.sha256(value).hexdigest()


def identity(info):
    return 'posix:' + digest(f'{info.st_dev}:{info.st_ino}'.encode())


def security(info):
    return digest(f'{info.st_uid}:{info.st_gid}:{stat.S_IMODE(info.st_mode)}'.encode())


def name_for(kind, key):
    require(kind in KINDS and isinstance(key, str) and ID.fullmatch(key))
    prefix, suffix = KINDS[kind]
    return prefix + key + suffix


def encode(value):
    return (json.dumps(value, separators=(',', ':')) + '\n').encode()


def unique_pairs(pairs):
    value = {}
    for key, item in pairs:
        require(key not in value)
        value[key] = item
    return value


def extended_metadata(fd):
    """Refuse metadata that this backend cannot yet preserve exactly."""
    if sys.platform != "darwin":
        require(hasattr(os, "listxattr"))
        return bool(os.listxattr(fd))
    library = ctypes.CDLL(None, use_errno=True)
    names = library.flistxattr
    names.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int]
    names.restype = ctypes.c_ssize_t
    length = names(fd, None, 0, 0)
    if length < 0:
        code = ctypes.get_errno()
        raise OSError(code, "Could not inspect extended attributes")
    if length:
        return True
    get_acl = library.acl_get_fd_np
    get_acl.argtypes = [ctypes.c_int, ctypes.c_int]
    get_acl.restype = ctypes.c_void_p
    free_acl = library.acl_free
    free_acl.argtypes = [ctypes.c_void_p]
    free_acl.restype = ctypes.c_int
    valid_acl = library.acl_valid
    valid_acl.argtypes = [ctypes.c_void_p]
    valid_acl.restype = ctypes.c_int
    get_entry = library.acl_get_entry
    get_entry.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p)]
    get_entry.restype = ctypes.c_int
    ctypes.set_errno(0)
    acl = get_acl(fd, 0x100)  # Darwin ACL_TYPE_EXTENDED.
    if not acl:
        code = ctypes.get_errno()
        if code == errno.ENOENT:
            return False
        raise OSError(code, "Could not inspect extended ACL")
    try:
        require(valid_acl(acl) == 0)
        entry = ctypes.c_void_p()
        ctypes.set_errno(0)
        result = get_entry(acl, 0, ctypes.byref(entry))  # Darwin ACL_FIRST_ENTRY.
        if result == 0:
            return True
        code = ctypes.get_errno()
        require(result == -1 and code == errno.EINVAL)
        return False
    finally:
        free_acl(acl)


def rename_exclusive(directory, source, target):
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == 'darwin':
        rename = libc.renameatx_np
        flag = 4  # RENAME_EXCL
    else:
        rename = libc.renameat2
        flag = 1  # RENAME_NOREPLACE
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(directory, os.fsencode(source), directory, os.fsencode(target), flag):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


class Registry:
    def __init__(self, root, write, allow_create):
        require(os.path.isabs(root) and os.path.normpath(root) == root and os.path.realpath(root) == root)
        self.root = root
        self.write = write
        self.fd = None
        self.lock = None
        self.parents = []
        try:
            # Hold every ancestor and resolve each child without following links.
            current = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
            self.parents.append(current)
            parts = root.strip('/').split('/')
            require(parts and all(parts))
            created = False
            for index, part in enumerate(parts):
                if index == len(parts) - 1:
                    try:
                        os.stat(part, dir_fd=current, follow_symlinks=False)
                    except FileNotFoundError:
                        require(write and allow_create)
                        os.mkdir(part, 0o700, dir_fd=current)
                        os.fsync(current)
                        created = True
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current)
                self.parents.append(child)
                current = child
            self.fd = current
            self.root_identity = identity(os.fstat(current))
            self.verify()
            if created:
                self.create('registry.lock', b'\n')
            self.lock = os.open('registry.lock', (os.O_RDWR if write else os.O_RDONLY) | os.O_NOFOLLOW, dir_fd=self.fd)
            fcntl.flock(self.lock, (fcntl.LOCK_EX if write else fcntl.LOCK_SH) | fcntl.LOCK_NB)
            lock = self.read('registry.lock')
            require(lock['ContentBase64'] == 'Cg==')
            require(identity(os.fstat(self.lock)) == lock['Identity'])
            header = encode({'schemaVersion': 2, 'recordType': 'invocation-registry', 'rootIdentity': self.root_identity, 'lockIdentity': lock['Identity']})
            if created:
                self.create('registry.json', header)
            require(self.read('registry.json')['ContentBase64'] == base64.b64encode(header).decode())
            self.list()
        except BaseException:
            self.close()
            raise

    def close(self):
        if self.lock is not None:
            os.close(self.lock)
            self.lock = None
        for fd in reversed(self.parents):
            os.close(fd)
        self.parents = []
        self.fd = None

    def verify(self):
        require(self.fd is not None)
        current = os.fstat(self.fd)
        require(stat.S_ISDIR(current.st_mode) and current.st_uid == os.getuid() and stat.S_IMODE(current.st_mode) == 0o700)
        require(identity(current) == self.root_identity)
        require(not extended_metadata(self.fd))
        require(identity(os.stat(self.root, follow_symlinks=False)) == self.root_identity and os.path.realpath(self.root) == self.root)
        parts = self.root.strip('/').split('/')
        for index, part in enumerate(parts):
            observed = os.stat(part, dir_fd=self.parents[index], follow_symlinks=False)
            require(stat.S_ISDIR(observed.st_mode) and identity(observed) == identity(os.fstat(self.parents[index + 1])))

    def read(self, name, missing=False):
        self.verify()
        require('/' not in name and name not in ('', '.', '..'))
        try:
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=self.fd)
        except FileNotFoundError:
            if missing:
                return None
            raise
        try:
            before = os.fstat(fd)
            require(not extended_metadata(fd))
            require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_uid == os.getuid() and stat.S_IMODE(before.st_mode) == 0o600 and before.st_size <= LIMIT)
            chunks = []
            remaining = before.st_size
            while remaining:
                chunk = os.read(fd, min(remaining, 65536))
                require(chunk)
                chunks.append(chunk)
                remaining -= len(chunk)
            after = os.fstat(fd)
            require(not extended_metadata(fd))
            require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns, before.st_mode, before.st_uid, before.st_gid, before.st_nlink) == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns, after.st_mode, after.st_uid, after.st_gid, after.st_nlink))
            require(identity(os.stat(name, dir_fd=self.fd, follow_symlinks=False)) == identity(after))
            self.verify()
            data = b''.join(chunks)
            return {'Path': name, 'Identity': identity(after), 'Sha256': digest(data), 'ContentBase64': base64.b64encode(data).decode(), 'SecuritySha256': security(after), 'Attributes': stat.S_IMODE(after.st_mode)}
        finally:
            os.close(fd)

    def create(self, name, data):
        require(self.write and len(data) <= LIMIT)
        self.verify()
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.fd)
        try:
            with os.fdopen(fd, 'wb', closefd=False) as stream:
                stream.write(data)
                stream.flush()
                os.fsync(fd)
        finally:
            os.close(fd)
        os.fsync(self.fd)
        return self.read(name)

    def list(self):
        self.verify()
        names = sorted(os.listdir(self.fd))
        require(len(names) <= 4096)
        total = 0
        for name in names:
            valid = name in ('registry.json', 'registry.lock') or STAGE.fullmatch(name)
            if not valid:
                valid = any(name.startswith(prefix) and name.endswith(suffix) and ID.fullmatch(name[len(prefix):-len(suffix)]) for prefix, suffix in KINDS.values())
            require(valid)
            total += len(base64.b64decode(self.read(name)['ContentBase64']))
            require(total <= 512 * 1024 * 1024)
        return names

    def reserve(self, records, size):
        require(self.write and type(records) is int and type(size) is int and 0 <= records <= 32 and 0 <= size <= 32 * 1024 * 1024)
        names = self.list()
        total = sum(len(base64.b64decode(self.read(name)['ContentBase64'])) for name in names)
        require(len(names) + records <= 4096 and total + size <= 512 * 1024 * 1024)
        return {'reserved': True}

    def stage(self, kind, key, content, expected):
        name_for(kind, key)
        data = base64.b64decode(content, validate=True)
        require(base64.b64encode(data).decode() == content and digest(data) == expected)
        self.reserve(1, len(data))
        return self.create(f'stage.{kind}.{key}.{uuid.uuid4().hex}.json', data)

    def commit(self, request):
        require(self.write)
        target = name_for(request['kind'], request['key'])
        stage = request['stage']
        match = STAGE.fullmatch(stage)
        require(match and match.group(1) == request['kind'] and match.group(2) == request['key'])
        def check(snapshot):
            require(snapshot is not None)
            for field, key in [('Sha256', 'sha256'), ('Identity', 'identity'), ('SecuritySha256', 'securitySha256'), ('Attributes', 'attributes')]:
                require(snapshot[field] == request[key])
        existing = self.read(target, True)
        if existing:
            check(existing)
            return existing
        check(self.read(stage))
        rename_exclusive(self.fd, stage, target)
        os.fsync(self.fd)
        final = self.read(target)
        check(final)
        return final


FIELDS = {'open': ['root', 'write', 'allowCreate'], 'reserve': ['records', 'bytes'], 'readStage': ['stage'], 'read': ['kind', 'key'], 'list': [], 'stage': ['kind', 'key', 'contentBase64', 'sha256'], 'commit': ['kind', 'key', 'stage', 'sha256', 'identity', 'securitySha256', 'attributes'], 'verify': [], 'close': []}


def main():
    registry = None
    previous = 0
    print(json.dumps({'schemaVersion': 2, 'recordType': 'invocation-guard-ready', 'platform': sys.platform}), flush=True)
    try:
        while True:
            line = sys.stdin.buffer.readline(12 * 1024 * 1024 + 1)
            if not line:
                return 0
            request_id = 0
            try:
                require(len(line) <= 12 * 1024 * 1024 and line.endswith(b'\n'))
                request = json.loads(line, object_pairs_hook=unique_pairs)
                request_id = request['id']
                require(type(request_id) is int and request_id == previous + 1)
                previous = request_id
                op = request['op']
                require(op in FIELDS and set(request) == {'id', 'op', *FIELDS[op]})
                if op == 'open':
                    require(registry is None and type(request['write']) is bool and type(request['allowCreate']) is bool)
                    registry = Registry(request['root'], request['write'], request['allowCreate'])
                    result = {'root': registry.root, 'identity': registry.root_identity}
                else:
                    require(registry is not None)
                    if op == 'reserve':
                        result = registry.reserve(request['records'], request['bytes'])
                    elif op == 'readStage':
                        require(STAGE.fullmatch(request['stage']))
                        result = registry.read(request['stage'])
                    elif op == 'read':
                        result = registry.read(name_for(request['kind'], request['key']), True)
                    elif op == 'list':
                        result = registry.list()
                    elif op == 'stage':
                        result = registry.stage(request['kind'], request['key'], request['contentBase64'], request['sha256'])
                    elif op == 'commit':
                        result = registry.commit(request)
                    else:
                        registry.verify()
                        result = {'closed': True} if op == 'close' else {'verified': True}
                print(json.dumps({'id': request_id, 'ok': True, 'result': result}), flush=True)
                if op == 'close':
                    return 0
            except Exception:
                print(json.dumps({'id': request_id, 'ok': False, 'error': 'registry-operation-refused'}), flush=True)
                return 2
    finally:
        if registry:
            registry.close()


if __name__ == '__main__':
    raise SystemExit(main())
