#!/usr/bin/env python3
"""Descriptor-relative POSIX workspace bridge for cooperative local processes.

Identity encodes unsigned st_dev in 16 hex digits and st_ino in 32 hex digits.
Locks are advisory. Unexpected objects after a rename are retained for recovery.
Forked guardians retain advisory locks until confirmed release or Node parent exit.
"""
import base64
import ctypes
import errno
import hashlib
import json
import os
import re
import secrets
import select
import signal
import stat
import sys

if os.name == "posix":
    import fcntl

MAX_BYTES = 1024 * 1024
LOCAL_IGNORE = ".thoth/local/.gitignore"
CONTROL_FILES = (LOCAL_IGNORE, ".thoth/local/workspace.lock", ".thoth/local/storage.json")
HEX = r"[a-f0-9]{64}"
TOKEN = r"[a-z0-9][a-z0-9._-]{0,95}"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def match(value, pattern):
    require(isinstance(value, str) and re.fullmatch(pattern, value) is not None,
            "Invalid bounded protocol value")
    return value


def keys(value, expected):
    require(isinstance(value, dict) and set(value) == set(expected), "Unexpected or missing record fields")


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate JSON key")
        result[key] = value
    return result


def parse(data):
    return json.loads(data, object_pairs_hook=unique_object)


def encoded(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n").encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def decode(value, maximum=MAX_BYTES):
    require(isinstance(value, str), "Expected base64 string")
    data = base64.b64decode(value, validate=True)
    require(len(data) <= maximum and base64.b64encode(data).decode() == value, "Invalid or oversized payload")
    return data


def identity(metadata):
    require(0 <= metadata.st_dev < 2**64 and 0 <= metadata.st_ino < 2**128, "File identity exceeds encoding")
    return f"posix:{metadata.st_dev:016x}{metadata.st_ino:032x}"


def observation(snapshot):
    return {key: snapshot[key] for key in ("identity", "sha256", "securitySha256", "attributes")}


def expected(snapshot, value):
    require(snapshot is not None and observation(snapshot) == observation(value), "Exact file observation changed")


def extended_metadata(fd):
    """Refuse metadata that this backend cannot yet preserve exactly."""
    if sys.platform != "darwin":
        require(hasattr(os, "listxattr"), "Extended metadata inspection is unavailable")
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
            return False  # Darwin reports an ordinary vnode without an ACL this way.
        raise OSError(code, "Could not inspect extended ACL")
    try:
        require(valid_acl(acl) == 0, "Extended ACL is invalid")
        entry = ctypes.c_void_p()
        ctypes.set_errno(0)
        result = get_entry(acl, 0, ctypes.byref(entry))  # Darwin ACL_FIRST_ENTRY.
        if result == 0:
            return True
        code = ctypes.get_errno()
        require(result == -1 and code == errno.EINVAL, "Could not determine extended ACL membership")
        return False
    finally:
        free_acl(acl)


def rename_exclusive(source_fd, source, destination_fd, destination):
    library = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        rename = library.renameatx_np
        flags = 4  # RENAME_EXCL
    elif sys.platform.startswith("linux"):
        rename = library.renameat2
        flags = 1  # RENAME_NOREPLACE
    else:
        raise OSError(errno.ENOSYS, "Exclusive rename is unavailable on this platform")
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(source_fd, os.fsencode(source), destination_fd, os.fsencode(destination), flags):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), destination)


class LockGuardian:
    """Keep inherited lock descriptors alive if the bridge dies before its parent."""
    def __init__(self, descriptors, owner_pid):
        self.status = None
        release_read, self.release_write = os.pipe()
        ready_read, ready_write = os.pipe()
        self.pid = os.fork()
        if self.pid == 0:
            try:
                # Terminal interruption of the bridge must not release the parent's lease.
                os.setsid()
                for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
                    signal.signal(number, signal.SIG_IGN)
                keep = sorted(set(descriptors) | {release_read, ready_write})
                limit = os.sysconf("SC_OPEN_MAX")
                previous = 0
                for fd in keep:
                    os.closerange(previous, fd)
                    previous = fd + 1
                os.closerange(previous, limit)
                os.write(ready_write, b"ready")
                os.close(ready_write)
                pipe_open = True
                while True:
                    if pipe_open:
                        available, _, _ = select.select([release_read], [], [], 0.2)
                        if available:
                            command = os.read(release_read, 32)
                            if command == b"release":
                                break
                            if not command:
                                os.close(release_read)
                                pipe_open = False
                    else:
                        select.select([], [], [], 0.2)
                    try:
                        os.kill(owner_pid, 0)
                    except ProcessLookupError:
                        break
                    except PermissionError:
                        pass  # Uncertain owner liveness retains the lease.
            finally:
                os._exit(0)
        os.close(release_read)
        os.close(ready_write)
        try:
            available, _, _ = select.select([ready_read], [], [], 5)
            require(available and os.read(ready_read, 5) == b"ready", "Lock guardian did not become ready")
        except BaseException:
            self.close()
            raise
        finally:
            os.close(ready_read)

    def close(self):
        try:
            os.write(self.release_write, b"release")
        except BrokenPipeError:
            pass
        finally:
            os.close(self.release_write)
        if self.status is None:
            _, self.status = os.waitpid(self.pid, 0)
        status = self.status
        require(os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0,
                "Lock guardian cleanup was not confirmed")

    def verify(self):
        child, status = os.waitpid(self.pid, os.WNOHANG)
        if child:
            self.status = status
        require(self.status is None, "Lock guardian exited unexpectedly")


class Root:
    def __init__(self, path):
        require(os.name == "posix", "POSIX bridge requires a POSIX host")
        require(isinstance(path, str) and os.path.isabs(path) and path != "/"
                and os.path.realpath(path) == path and os.path.normpath(path) == path,
                "Expected a canonical absolute directory")
        self.path = path
        self.directories = {}
        self.locks = []
        self.guardians = []
        self.fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        self.directories[""] = self.fd
        self.root_identity = identity(os.fstat(self.fd))
        self.verify()

    def close(self):
        for guardian in self.guardians:
            guardian.close()
        self.guardians.clear()
        for fd in self.locks:
            os.close(fd)
        self.locks.clear()
        for fd in reversed(list(self.directories.values())):
            os.close(fd)
        self.directories.clear()

    def verify(self):
        for guardian in self.guardians:
            guardian.verify()
        for path, fd in self.directories.items():
            # Joining the root's empty key adds a slash that realpath removes.
            absolute = os.path.join(self.path, path) if path else self.path
            current = os.stat(absolute, follow_symlinks=False)
            require(stat.S_ISDIR(current.st_mode) and identity(current) == identity(os.fstat(fd))
                    and os.path.realpath(absolute) == absolute, "Held directory changed")

    @staticmethod
    def parts(path):
        require(isinstance(path, str) and 0 < len(path) <= 4096 and "\0" not in path
                and "\\" not in path and not path.startswith("/"), "Invalid relative path")
        parts = path.split("/")
        require(all(part not in ("", ".", "..") for part in parts), "Invalid relative path component")
        return parts

    def directory(self, path, create=False, private=False):
        if path == "":
            return self.fd, False
        parts = self.parts(path)
        parent = self.fd
        created = False
        for index, part in enumerate(parts):
            relative = "/".join(parts[:index + 1])
            if relative in self.directories:
                parent = self.directories[relative]
                continue
            if create:
                try:
                    os.mkdir(part, 0o700 if private else 0o755, dir_fd=parent)
                    os.fsync(parent)
                    created = True
                except FileExistsError:
                    pass
            fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            self.directories[relative] = fd
            parent = fd
        self.verify()
        if private:
            metadata = os.fstat(parent)
            require(metadata.st_uid == os.getuid() and stat.S_IMODE(metadata.st_mode) in (0o500, 0o700),
                    "Private directory must be owner-only and readable/searchable")
            require(not extended_metadata(parent), "Private directory has unsupported extended access metadata")
        return parent, created

    def parent(self, path):
        parts = self.parts(path)
        return self.directory("/".join(parts[:-1]))[0], parts[-1]

    def names(self, path):
        self.verify()
        result = sorted(os.listdir(self.directory(path)[0]))
        self.verify()
        return result

    @property
    def vault_identity(self):
        return identity(os.fstat(self.directory("vault", private=True)[0]))

    @staticmethod
    def regular(fd, private=False):
        metadata = os.fstat(fd)
        require(stat.S_ISREG(metadata.st_mode) and metadata.st_nlink == 1,
                "Expected an ordinary singly linked file")
        require(not stat.S_IMODE(metadata.st_mode) & 0o7000, "Special file permission bits are unsupported")
        require(not getattr(metadata, "st_flags", 0), "File flags require unsupported preservation")
        require(not extended_metadata(fd), "Extended attributes or ACL require unsupported preservation")
        if private:
            require(metadata.st_uid == os.getuid() and stat.S_IMODE(metadata.st_mode) in (0o400, 0o600),
                    "Private file must be owner-only and readable")
        return metadata

    def inspect(self, path, private=False, maximum=MAX_BYTES):
        self.verify()
        try:
            parent, leaf = self.parent(path)
            fd = os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        except FileNotFoundError:
            return None
        try:
            before = self.regular(fd, private)
            require(before.st_size <= maximum, "File exceeds read bound")
            chunks = []
            size = 0
            while True:
                chunk = os.read(fd, min(65536, maximum + 1 - size))
                if not chunk:
                    break
                chunks.append(chunk)
                size += len(chunk)
                require(size <= maximum, "File exceeds read bound")
            after = self.regular(fd, private)
            current = os.stat(leaf, dir_fd=parent, follow_symlinks=False)
            stamp = lambda item: (identity(item), item.st_size, item.st_mtime_ns, item.st_ctime_ns,
                                  item.st_mode, item.st_uid, item.st_gid)
            require(stamp(before) == stamp(after) == stamp(current), "File changed during inspection")
            data = b"".join(chunks)
            self.verify()
            return {"identity": identity(after), "sha256": digest(data),
                    "contentBase64": base64.b64encode(data).decode(),
                    "securitySha256": digest(encoded({"uid": after.st_uid, "gid": after.st_gid,
                                                       "mode": stat.S_IMODE(after.st_mode)})),
                    "attributes": stat.S_IMODE(after.st_mode)}
        finally:
            os.close(fd)

    def create(self, path, data, metadata_target=None, private=False):
        self.verify()
        parent, leaf = self.parent(path)
        require(not extended_metadata(parent), "Destination parent has unsupported inherited metadata")
        mode, uid, gid = (0o600 if private else 0o644), os.getuid(), os.getgid()
        original = None
        if metadata_target:
            original = self.inspect(metadata_target)
            if original is not None:
                target_parent, target_leaf = self.parent(metadata_target)
                target = os.stat(target_leaf, dir_fd=target_parent, follow_symlinks=False)
                mode, uid, gid = stat.S_IMODE(target.st_mode), target.st_uid, target.st_gid
        fd = os.open(leaf, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode, dir_fd=parent)
        try:
            if (uid, gid) != (os.getuid(), os.getgid()):
                os.fchown(fd, uid, gid)
            os.fchmod(fd, mode)
            view = memoryview(data)
            while view:
                written = os.write(fd, view)
                require(written > 0, "File write made no progress")
                view = view[written:]
            os.fsync(fd)
        finally:
            os.close(fd)
        os.fsync(parent)
        result = self.inspect(path, private)
        require(result is not None and result["sha256"] == digest(data), "Staged bytes changed")
        if original is not None:
            expected(self.inspect(metadata_target), original)
            require(result["securitySha256"] == original["securitySha256"], "Staged metadata differs")
        return result

    def move(self, source, destination, value):
        require(source.casefold() not in CONTROL_FILES and destination.casefold() not in CONTROL_FILES,
                "Control files cannot be moved")
        expected(self.inspect(source), value)
        source_parent, source_leaf = self.parent(source)
        destination_parent, destination_leaf = self.parent(destination)
        self.verify()
        rename_exclusive(source_parent, source_leaf, destination_parent, destination_leaf)
        os.fsync(source_parent)
        os.fsync(destination_parent)
        # A raced object remains in its retained destination. Never remove it on failure.
        result = self.inspect(destination)
        expected(result, value)
        require(self.inspect(source) is None, "Source was repopulated during movement")
        return result

    def protect_local_files(self):
        # Refuse conflicting rules. A competing creator cannot be overwritten by create().
        current = self.inspect(LOCAL_IGNORE)
        if current is None:
            current = self.create(LOCAL_IGNORE, b"*\n")
        require(decode(current["contentBase64"]) == b"*\n",
                "Conflicting .thoth/local/.gitignore. Preserve the file and review local Git exclusions before initialization.")

    def lock(self, path, create=False):
        parent, leaf = self.parent(path)
        created = False
        if create:
            try:
                self.create(path, b"", private=True)
                created = True
            except FileExistsError:
                pass
        # Local flock does not need write access to an existing lock file.
        fd = os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent)
        try:
            metadata = self.regular(fd, True)
            require(metadata.st_size == 0, "Lock file must be empty")
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            require(identity(os.stat(leaf, dir_fd=parent, follow_symlinks=False)) == identity(metadata),
                    "Lock file changed")
            guardian = LockGuardian([*self.directories.values(), fd], os.getppid())
            self.guardians.append(guardian)
            self.locks.append(fd)
            return created
        except BaseException:
            os.close(fd)
            raise

    def remove_exact(self, path, value, quarantine=".thoth/local/removal-quarantine"):
        require(path.casefold() not in CONTROL_FILES,
                "Control files cannot be removed")
        staged = quarantine + "/" + digest(encoded({"path": path, "expected": observation(value)}))
        current = self.inspect(path)
        retained = self.inspect(staged)
        result = {"path": path, "rootIdentity": self.root_identity, "before": None,
                  "dispositionAccepted": False, "after": "Absent", "outcome": "AlreadyAbsent",
                  "observationErrorCode": None}
        if current is None and retained is None:
            return result
        if current is not None:
            expected(current, value)
            require(retained is None, "Removal quarantine already occupied while target exists")
            self.directory(quarantine, create=True, private=True)
            retained = self.move(path, staged, value)
        expected(retained, value)
        require(self.inspect(path) is None, "Removal target was repopulated; retained copy preserved")
        result["before"] = observation(retained)
        parent, leaf = self.parent(staged)
        self.verify()
        expected(self.inspect(staged), value)
        os.unlink(leaf, dir_fd=parent)
        result["dispositionAccepted"] = True
        result["after"] = "Unknown"
        result["outcome"] = "Unconfirmed"
        try:
            os.fsync(parent)
            result["after"] = "Absent" if self.inspect(path) is None else "Present"
            if result["after"] == "Absent":
                result["outcome"] = "Removed"
        except OSError as error:
            result["observationErrorCode"] = error.errno
        return result


class Bridge:
    def __init__(self):
        self.project = None
        self.storage = None
        self.route = None
        self.mode = None
        self.policy = None
        self.history_open = False
        self.capture_key = None
        self.capture_owner = False
        self.batch = None
        self.batch_project = None
        self.parent_pid = None

    def close(self):
        self.end_batch()
        for root in (self.project, self.storage):
            if root is not None:
                root.close()
        self.project = self.storage = None

    def verify(self):
        require(self.parent_pid == os.getppid(), "Owning parent process changed")
        if self.storage:
            self.storage.verify()
            self.storage.directory("vault", private=True)
        if self.project:
            self.project.verify()
            expected(self.project.inspect(".thoth/local/storage.json"), self.route)
        if self.batch:
            self.batch.verify()
        if self.batch_project:
            self.batch_project.verify()

    def init(self, request):
        self.parent_pid = request["parentPid"]
        require(type(self.parent_pid) is int and self.parent_pid == os.getppid(), "Parent PID differs")
        self.storage = Root(request["storageRoot"])
        op = request["op"]
        if op == "init":
            self.policy = request.get("creationPolicy", "initialize")
            require(self.policy in ("initialize", "existing-only"), "Unknown creation policy")
            self.project = Root(request["projectRoot"])
            require(os.path.commonpath((self.project.path, self.storage.path)) not in
                    (self.project.path, self.storage.path), "Project and storage must be separate")
            create = self.policy == "initialize"
            self.project.directory(".thoth/local", create)
            if create:
                self.project.protect_local_files()
            self.project.lock(".thoth/local/workspace.lock", create)
            self.route = self.project.inspect(".thoth/local/storage.json")
            require(create or self.route is not None, "Existing storage routing marker is missing")
            vault_fd, created = self.storage.directory("vault", create and self.route is None, True)
            vault_identity = identity(os.fstat(vault_fd))
            binding = {"schemaVersion": 1, "storagePath": os.path.join(self.storage.path, "vault"),
                       "storageRootIdentity": vault_identity}
            if self.route is None:
                self.route = self.project.create(".thoth/local/storage.json", encoded(binding), private=True)
            else:
                require(parse(decode(self.route["contentBase64"])) == binding, "Storage binding changed")
            if not create:
                require(self.storage.inspect("vault/state.sqlite3", private=True, maximum=64 * 1024 * 1024)
                        is not None, "Existing state database is missing")
            self.mode = "workspace"
            self.verify()
            return {"projectRoot": self.project.path, "rootIdentity": self.project.root_identity,
                    "storageRoot": binding["storagePath"], "storageRootIdentity": vault_identity,
                    "vaultCreated": created, "bridgePid": os.getpid(), "parentGuard": True}
        vault_fd, _ = self.storage.directory("vault", private=True)
        self.mode = "history" if op == "historyInit" else "capture"
        lock_created = False
        if self.mode == "history":
            self.storage.lock("vault/history.lock")
            self.history_open = True
            require(self.storage.inspect("vault/history-binding.json", True) is not None, "Archive binding missing")
        else:
            self.capture_key = match(request["key"], HEX)
            require(type(request["owner"]) is bool and type(request["createLock"]) is bool,
                    "Expected capture booleans")
            self.capture_owner = request["owner"]
            require(self.capture_owner or not request["createLock"], "Reader cannot create capture lock")
            if self.capture_owner:
                admission = Root(self.storage.path)
                try:
                    admission.directory("vault", private=True)
                    admission.lock("vault/history.lock")
                    require(admission.inspect("vault/history-binding.json", True) is not None, "Archive binding missing")
                    from storage import Storage
                    catalog_reader = Storage(admission)
                    catalog_reader.capture_held = True
                    catalog = catalog_reader.capture_catalog()
                    lock_name = "capture-lock." + self.capture_key
                    if lock_name not in catalog["locks"]:
                        require(request["createLock"], "Capture owner lock is missing")
                        opened = sum("capture." + name[len("capture-lock."):] + ".terminal.json" not in catalog["names"]
                                     for name in catalog["locks"])
                        require(opened < 8 and catalog["entries"] + 1 + (opened + 1) * 2 <= catalog["capacity"]
                                and catalog["totalBytes"] + (opened + 1) * 128 * 1024 <= 64 * 1024 * 1024,
                                "Capture closure reserve prevents new ownership")
                    lock_created = self.storage.lock("vault/" + lock_name, request["createLock"])
                finally:
                    admission.close()
            else:
                self.storage.guardians.append(LockGuardian(list(self.storage.directories.values()), self.parent_pid))
        self.verify()
        result = {"storageRoot": self.storage.path, "storageRootIdentity": self.storage.root_identity,
                  "vaultIdentity": identity(os.fstat(vault_fd)), "parentGuard": bool(self.storage.guardians)}
        if self.mode == "capture":
            result["lockCreated"] = lock_created
        return result

    def end_batch(self):
        for root in (self.batch_project, self.batch):
            if root:
                root.close()
        self.batch_project = self.batch = None

    def begin_batch(self, request):
        require(self.batch is None, "Capture batch is already open")
        try:
            if request["op"] == "captureBegin":
                require(self.capture_owner, "Capture batch requires ownership")
                self.batch_project = Root(request["projectRoot"])
                self.batch_project.lock(".thoth/local/workspace.lock")
                require(request["expectedRootIdentity"] in (None, self.batch_project.root_identity),
                        "Capture checkout identity changed.")
                route = self.batch_project.inspect(".thoth/local/storage.json")
                vault = self.storage.directory("vault", private=True)[0]
                require(route is not None and parse(decode(route["contentBase64"])) == {
                    "schemaVersion": 1, "storagePath": os.path.join(self.storage.path, "vault"),
                    "storageRootIdentity": identity(os.fstat(vault))}, "Capture storage route changed")
            else:
                require(request["parentPid"] == self.parent_pid, "Capture parent differs")
            self.batch = Root(self.storage.path)
            vault = self.batch.directory("vault", private=True)[0]
            self.batch.lock("vault/history.lock")
            require(self.batch.inspect("vault/history-binding.json", True) is not None, "Archive binding missing")
            if self.batch_project:
                return {"projectRoot": self.batch_project.path, "rootIdentity": self.batch_project.root_identity,
                        "storageRoot": os.path.join(self.storage.path, "vault"),
                        "storageRootIdentity": self.storage.root_identity, "vaultIdentity": identity(os.fstat(vault))}
        except BlockingIOError as error:
            self.end_batch()
            raise ValueError("capture-lease-busy") from error
        except BaseException:
            self.end_batch()
            raise

    def stage(self, request):
        path, target = request["path"], request["metadataTarget"]
        self.project.parts(path)
        self.project.parts(target)
        require(path.startswith(".thoth/local/transactions/") and target.casefold() not in CONTROL_FILES,
                "Staging escaped transaction storage")
        op = request["op"]
        if op == "indexReceiptStage":
            match(path, r"\.thoth/local/transactions/learning-index-" + TOKEN + r"/attempts/" + HEX + r"/replacement")
            require(target.startswith((".thoth/local/learning-indexes/", ".thoth/memory/index-state/")),
                    "Index receipt destination escaped metadata storage")
        if op == "removalReceiptStage":
            selected = re.fullmatch(r"\.thoth/local/transactions/removal/(" + TOKEN + r")/" + HEX + r"/replacement", path)
            require(selected and target.startswith(".thoth/local/learning-removals/" + selected.group(1) + "/"),
                    "Removal receipt escaped operation metadata")
        data = decode(request["contentBase64"])
        self.project.directory(path.rsplit("/", 1)[0], create=True)
        current = self.project.inspect(path)
        if op != "stage" and current is not None:
            require(current["contentBase64"] == request["contentBase64"], "Retained receipt stage bytes differ")
            target_snapshot = self.project.inspect(target)
            if target_snapshot:
                require(current["securitySha256"] == target_snapshot["securitySha256"]
                        and current["attributes"] == target_snapshot["attributes"], "Retained receipt stage metadata differs")
            return current
        return self.project.create(path, data, metadata_target=target)

    def dispatch(self, request):
        op = request["op"]
        if op in ("init", "historyInit", "captureInit"):
            require(self.mode is None, "Initialize exactly once")
            result = self.init(request)
            from storage import Storage
            self.data = Storage(self.storage, project_identity=self.project.root_identity if self.project else None)
            self.data.project = self.project
            return result
        require(self.mode is not None, "Initialize before operations")
        if op == "close":
            self.close()
            return None
        self.verify()
        if self.mode == "history":
            require(op in ("verify", "historyRead", "historyList"), "Archive retrieval is read-only")
        if self.mode == "capture":
            require(op == "verify" or op.startswith("capture"), "Capture mode permits only capture operations")
        else:
            require(not op.startswith("capture"), "Capture operation requires capture mode")
        if op == "verify":
            return None
        if op == "captureBegin" or op == "captureReadBegin":
            return self.begin_batch(request)
        if op == "captureEnd":
            self.end_batch()
            return None
        if op == "historyOpen":
            require(type(request["initialize"]) is bool and not self.history_open, "Invalid archive lock state")
            self.storage.lock("vault/history.lock", request["initialize"])
            self.history_open = True
            return {"storageRoot": self.storage.path, "storageRootIdentity": self.storage.root_identity,
                    "vaultIdentity": self.storage.vault_identity, "parentGuard": True}
        if op == "captureLockAvailable":
            key = match(request["key"], HEX)
            temporary = Root(self.storage.path)
            try:
                temporary.directory("vault", private=True)
                try:
                    temporary.lock("vault/capture-lock." + key)
                    return True
                except BlockingIOError:
                    return False
            finally:
                temporary.close()
        if op == "inspect":
            return self.project.inspect(request["path"])
        if op == "ensureDirectory":
            fd, created = self.project.directory(request["path"], create=True)
            return {"path": request["path"], "identity": identity(os.fstat(fd)), "created": created}
        if op in ("stage", "indexReceiptStage", "removalReceiptStage"):
            return self.stage(request)
        if op == "move":
            return self.project.move(request["source"], request["destination"], request)
        if op.startswith("proposal"):
            require(self.policy == "existing-only", "Proposals require an existing workspace")
        self.data.history_ready = self.history_open
        self.data.capture_held = self.batch is not None
        self.data.capture_payload = self.batch_project is not None
        self.data.capture_key = self.capture_key
        self.data.capture_owner = self.capture_owner
        return self.data.handle(op, request)


ROOT_FIELDS = {
    "init": {"projectRoot", "storageRoot", "parentPid", "creationPolicy"},
    "historyInit": {"storageRoot", "parentPid"},
    "historyOpen": {"initialize"},
    "captureInit": {"storageRoot", "parentPid", "key", "owner", "createLock"},
    "captureBegin": {"projectRoot", "expectedRootIdentity"},
    "captureReadBegin": {"parentPid"},
    "captureEnd": set(),
    "captureLockAvailable": {"key"},
    "removalCleanup": {"operationId", "kind", "itemId"},
    "inspect": {"path"},
    "ensureDirectory": {"path"},
    "stage": {"path", "contentBase64", "metadataTarget"},
    "indexReceiptStage": {"path", "contentBase64", "metadataTarget"},
    "removalReceiptStage": {"path", "contentBase64", "metadataTarget"},
    "move": {"source", "destination", "identity", "sha256", "securitySha256", "attributes"},
    "verify": set(),
    "close": set(),
}


def main():
    require(os.name == "posix", "POSIX bridge requires macOS or Linux")
    os.umask(0o077)
    # Isolated Python deliberately omits the script directory from its import path.
    sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
    from storage import OP_FIELDS
    fields = {name: set(value) for name, value in {**OP_FIELDS, **ROOT_FIELDS}.items()}
    bridge = Bridge()
    last_id = 0
    exit_code = 0
    try:
        while True:
            line = sys.stdin.buffer.readline(1450001)
            if not line:
                break
            request_id = None
            valid = False
            op = None
            try:
                require(len(line) <= 1450000 and line.endswith(b"\n"), "Protocol line exceeds bound or is incomplete")
                request = parse(line.decode("utf-8", "strict"))
                require(isinstance(request, dict), "Expected protocol object")
                request_id = request.get("id")
                require(type(request_id) is int and last_id < request_id <= 2147483647, "Request IDs must increase")
                last_id = request_id
                op = request.get("op")
                require(isinstance(op, str) and op in fields, "Unsupported operation")
                allowed = fields[op] | {"id", "op"}
                if op == "init" and "creationPolicy" not in request:
                    allowed = allowed - {"creationPolicy"}
                if op == "removalCleanup" and "itemId" not in request:
                    allowed = allowed - {"itemId"}
                keys(request, allowed)
                valid = True
                result = bridge.dispatch(request)
                if op != "close":
                    bridge.verify()
                response = {"id": request_id, "ok": True, "result": result}
            except Exception as error:
                response = {"id": request_id, "ok": False, "error": str(error)[:2048]}
                if not valid or op in ("init", "historyInit", "captureInit", "close"):
                    exit_code = 1
            sys.stdout.write(json.dumps(response, ensure_ascii=False, separators=(",", ":")) + "\n")
            sys.stdout.flush()
            if exit_code or op == "close":
                break
    finally:
        bridge.close()
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
