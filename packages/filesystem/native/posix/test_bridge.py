"""Native tests run on macOS/Linux. Pure protocol checks also run on Windows."""
import importlib.util
import os
from pathlib import Path
import tempfile
import subprocess
import sys
import time
import unittest
from unittest import mock
from types import SimpleNamespace

SPEC = importlib.util.spec_from_file_location("posix_bridge", Path(__file__).with_name("bridge.py"))
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)


class ProtocolValidation(unittest.TestCase):
    def test_duplicate_json_fields_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            bridge.parse('{"id":1,"id":2}')

    def test_payload_bounds_are_checked(self):
        with self.assertRaises(ValueError):
            bridge.decode("YWI=", 1)
        self.assertEqual(bridge.decode("YWI=", 2), b"ab")

    def test_relative_paths_refuse_escape_and_aliases(self):
        for path in ("../outside", "/absolute", "a//b", "a/./b", "a\\b", ""):
            with self.assertRaises(ValueError):
                bridge.Root.parts(path)

    def test_darwin_absent_acl_and_acl_inspection_failure_are_distinct(self):
        def absent_acl(fd, kind):
            self.assertEqual(kind, 0x100)
            bridge.ctypes.set_errno(bridge.errno.ENOENT)
            return None

        def denied_acl(fd, kind):
            bridge.ctypes.set_errno(bridge.errno.EACCES)
            return None

        library = SimpleNamespace(flistxattr=lambda *args: 0, acl_get_fd_np=absent_acl,
                                  acl_free=lambda *args: 0, acl_valid=lambda *args: 0,
                                  acl_get_entry=lambda *args: 0)
        with mock.patch.object(bridge.sys, "platform", "darwin"), \
                mock.patch.object(bridge.ctypes, "CDLL", return_value=library):
            self.assertFalse(bridge.extended_metadata(123))
            library.acl_get_fd_np = denied_acl
            with self.assertRaises(PermissionError):
                bridge.extended_metadata(123)


@unittest.skipUnless(os.name == "posix", "Native POSIX runner required")
class NativeWorkspace(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="thoth posix ")
        self.root = bridge.Root(os.path.realpath(self.temporary.name))

    def tearDown(self):
        self.root.close()
        self.temporary.cleanup()

    def test_staging_and_reversible_moves_preserve_identity(self):
        before = self.root.create("target.txt", b"original")
        after = self.root.create("replacement.txt", b"replacement", metadata_target="target.txt")
        self.root.move("target.txt", "original.txt", before)
        published = self.root.move("replacement.txt", "target.txt", after)
        self.assertEqual(published["identity"], after["identity"])
        self.root.move("target.txt", "replacement.txt", after)
        restored = self.root.move("original.txt", "target.txt", before)
        self.assertEqual(restored, before)

    def test_existing_destination_and_stale_source_are_preserved(self):
        source = self.root.create("source.txt", b"source")
        destination = self.root.create("destination.txt", b"destination")
        with self.assertRaises(FileExistsError):
            self.root.move("source.txt", "destination.txt", source)
        self.assertEqual(self.root.inspect("source.txt"), source)
        self.assertEqual(self.root.inspect("destination.txt"), destination)
        stale = dict(source, sha256="0" * 64)
        with self.assertRaisesRegex(ValueError, "observation changed"):
            self.root.move("source.txt", "empty.txt", stale)
        self.assertIsNone(self.root.inspect("empty.txt"))

    def test_symlinks_and_hardlinks_are_refused(self):
        self.root.create("original.txt", b"unchanged")
        os.symlink("original.txt", os.path.join(self.root.path, "linked.txt"))
        with self.assertRaises(OSError):
            self.root.inspect("linked.txt")
        os.link(os.path.join(self.root.path, "original.txt"), os.path.join(self.root.path, "hard.txt"))
        with self.assertRaisesRegex(ValueError, "singly linked"):
            self.root.inspect("hard.txt")

    def test_guarded_lock_excludes_another_owner_until_close(self):
        self.root.lock("lease.lock", create=True)
        other = bridge.Root(self.root.path)
        try:
            with self.assertRaises(BlockingIOError):
                other.lock("lease.lock")
            self.root.verify()
            self.root.close()
            self.root = bridge.Root(os.path.realpath(self.temporary.name))
            other.lock("lease.lock")
        finally:
            other.close()

    def test_existing_read_only_private_lock_needs_no_write_permission(self):
        self.root.create("lease.lock", b"", private=True)
        os.chmod(os.path.join(self.root.path, "lease.lock"), 0o400)
        self.root.lock("lease.lock")
        self.assertEqual(self.root.inspect("lease.lock", private=True)["attributes"], 0o400)

    def test_exact_removal_is_repeatable_and_refuses_replacement(self):
        original = self.root.create("target.txt", b"original")
        result = self.root.remove_exact("target.txt", original)
        self.assertEqual(result["outcome"], "Removed")
        self.assertEqual(self.root.remove_exact("target.txt", original)["outcome"], "AlreadyAbsent")
        self.root.create("target.txt", b"replacement")
        with self.assertRaisesRegex(ValueError, "observation changed"):
            self.root.remove_exact("target.txt", original)

    def test_protocol_initializes_and_reopens_the_same_binding(self):
        project_path = os.path.join(self.root.path, "project")
        storage_path = os.path.join(self.root.path, "storage")
        os.mkdir(project_path)
        os.mkdir(storage_path)
        script = str(Path(__file__).with_name("bridge.py"))
        initial = {"id": 1, "op": "init", "projectRoot": project_path, "storageRoot": storage_path,
                   "parentPid": os.getpid(), "creationPolicy": "initialize"}
        commands = [initial, {"id": 2, "op": "verify"}, {"id": 3, "op": "close"}]
        first = subprocess.run([sys.executable, "-I", "-B", script],
                               input=b"".join(bridge.encoded(item) for item in commands),
                               capture_output=True, timeout=20)
        self.assertEqual(first.returncode, 0, first.stderr.decode())
        replies = [bridge.parse(line) for line in first.stdout.splitlines()]
        self.assertTrue(all(item["ok"] for item in replies), replies)
        self.assertTrue(replies[0]["result"]["parentGuard"])
        self.assertTrue(replies[0]["result"]["vaultCreated"])
        # The TypeScript store normally creates this database after native initialization.
        vault = bridge.Root(storage_path)
        try:
            vault.directory("vault", private=True)
            vault.create("vault/state.sqlite3", b"fixture", private=True)
        finally:
            vault.close()
        initial["creationPolicy"] = "existing-only"
        second = subprocess.run([sys.executable, "-I", "-B", script],
                                input=b"".join(bridge.encoded(item) for item in commands),
                                capture_output=True, timeout=20)
        self.assertEqual(second.returncode, 0, second.stderr.decode())
        reopened = [bridge.parse(line) for line in second.stdout.splitlines()]
        self.assertTrue(all(item["ok"] for item in reopened), reopened)
        self.assertFalse(reopened[0]["result"]["vaultCreated"])
        self.assertEqual(reopened[0]["result"]["rootIdentity"], replies[0]["result"]["rootIdentity"])

    def test_guardian_retains_lock_after_bridge_loss_until_owner_exits(self):
        project = os.path.join(self.root.path, "project")
        storage = os.path.join(self.root.path, "storage")
        os.mkdir(project)
        os.mkdir(storage)
        owner_source = r'''
import json, os, subprocess, sys
child = subprocess.Popen([sys.executable, "-I", "-B", sys.argv[1]], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
request = {"id": 1, "op": "init", "projectRoot": sys.argv[2], "storageRoot": sys.argv[3],
           "parentPid": os.getpid(), "creationPolicy": "initialize"}
child.stdin.write(json.dumps(request) + "\n")
child.stdin.flush()
reply = json.loads(child.stdout.readline())
assert reply["ok"], reply
child.kill()
child.wait(timeout=5)
print("bridge terminated", flush=True)
sys.stdin.readline()
'''
        owner = subprocess.Popen([sys.executable, "-I", "-B", "-c", owner_source,
                                  str(Path(__file__).with_name("bridge.py")), project, storage],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        contender = bridge.Root(project)
        try:
            readable, _, _ = bridge.select.select([owner.stdout], [], [], 10)
            self.assertTrue(readable, "Owner did not reach the bridge-loss boundary")
            self.assertEqual(owner.stdout.readline().strip(), "bridge terminated")
            with self.assertRaises(BlockingIOError):
                contender.lock(".thoth/local/workspace.lock")
            owner.communicate("exit\n", timeout=5)
            deadline = time.monotonic() + 5
            while True:
                try:
                    contender.lock(".thoth/local/workspace.lock")
                    break
                except BlockingIOError:
                    self.assertLess(time.monotonic(), deadline, "Guardian retained lease after owner exit")
                    time.sleep(0.05)
        finally:
            if owner.poll() is None:
                owner.kill()
                owner.communicate(timeout=5)
            contender.close()


if __name__ == "__main__":
    unittest.main()
