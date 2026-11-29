"""Portable policy tests. These do not simulate native POSIX filesystem safety."""

import base64
import copy
import unittest

from storage import CAPABILITY_KEY, Storage, canonical, digest


def encoded(data):
    return base64.b64encode(data).decode("ascii")


class MemoryRoot:
    def __init__(self):
        self.path = "/private"
        self.root_identity = "posix:" + "1" * 48
        self.vault_identity = "posix:" + "2" * 48
        self.files = {}
        self.removed = []
        self.serial = 0

    def verify(self):
        pass

    def inspect(self, path, private=False):
        return copy.deepcopy(self.files.get(path))

    def create(self, path, data, private=False):
        if path in self.files:
            raise FileExistsError(path)
        self.serial += 1
        value = {"identity": "posix:" + format(self.serial, "048x"), "sha256": digest(data),
                 "contentBase64": encoded(data), "securitySha256": "a" * 64, "attributes": 0o600}
        self.files[path] = value
        return copy.deepcopy(value)

    def names(self, path):
        prefix = path + "/"
        return [name[len(prefix):] for name in self.files if name.startswith(prefix) and "/" not in name[len(prefix):]]

    def move(self, source, destination, expected):
        if destination in self.files:
            raise FileExistsError(destination)
        if self.files.get(source) != expected:
            raise ValueError("Source changed")
        self.files[destination] = self.files.pop(source)
        return copy.deepcopy(self.files[destination])

    def remove_exact(self, path, expected, **options):
        self.removed.append(path)
        raise AssertionError("Unissued removal must not reach native deletion")


class StoragePolicyTests(unittest.TestCase):
    def setUp(self):
        self.root = MemoryRoot()
        self.storage = Storage(self.root, "posix:" + "3" * 48)

    def test_history_requires_lease_and_recovers_lost_commit_response(self):
        with self.assertRaisesRegex(ValueError, "lock"):
            self.storage.history_list()
        self.storage.history_ready = True
        staged = self.storage.history_stage("history-binding.json", encoded(b"binding"))
        result = self.storage.history_commit("history-binding.json", staged["snapshot"]["sha256"], staged["path"])
        self.assertNotIn(staged["path"], self.root.files)
        self.assertEqual(self.storage.history_commit("history-binding.json", result["sha256"], staged["path"]), result)
        with self.assertRaisesRegex(ValueError, "conflicts"):
            self.storage.history_commit("history-binding.json", "f" * 64, "vault/history-stage." + "f" * 64 + ".json")
        self.assertEqual(self.storage.history_list()["names"], ["history-binding.json"])

    def test_anchor_immutable_binding_and_namespace_validation(self):
        stage = self.storage.anchor_stage("index", "op.example", "c" * 64)
        self.storage.anchor_commit("index", "op.example", "c" * 64, stage["path"])
        self.assertEqual(self.storage.anchor_list("index")["keys"], ["op.example"])
        with self.assertRaisesRegex(ValueError, "another digest"):
            self.storage.anchor_commit("index", "op.example", "d" * 64, stage["path"])
        with self.assertRaises(ValueError):
            self.storage.anchor_read("index", "../../escape")
        with self.assertRaisesRegex(ValueError, "capability"):
            self.storage.anchor_stage("removal", CAPABILITY_KEY, "f" * 64)

    def registration(self):
        operation = "a" * 64
        contents = {"draft": b"Draft", "dossier": b"{}", "manifest": b"{}"}
        registration = {
            "schemaVersion": 1, "recordType": "core-proposal-registration", "operationKey": operation,
            "bindingDigest": digest(canonical({"rootIdentity": self.storage.project_identity,
                                                 "storageRootIdentity": self.root.vault_identity})),
            "requestDigest": "b" * 64, "reviewDigest": "c" * 64, "sourceSnapshotDigest": "d" * 64,
            "capabilityPlan": {"capability": "core-proposals-v1", "action": "retain",
                               "beforeDigest": "e" * 64, "afterDigest": "e" * 64},
            "preparedAt": "2026-11-29T00:00:00.000Z",
            "roots": [{"recordToken": "1" * 64, "decisionToken": "2" * 64,
                       "supportTokens": {field: [] for field in ("paths", "records", "requests", "decisions", "content", "operations")}}],
            "objects": [{"kind": kind, "sha256": digest(value), "bytes": len(value)} for kind, value in contents.items()],
        }
        return operation, contents, registration

    def test_proposal_registration_and_payload_commit_replay(self):
        operation, contents, registration = self.registration()
        stage = self.storage.proposal_stage(operation, "registration", encoded(canonical(registration)))
        request = {"operationKey": operation, "stageToken": stage["stageToken"], **stage["snapshot"]}
        result = self.storage.proposal_commit(request, "registration")
        self.assertEqual(self.storage.proposal_commit(request, "registration"), result)
        with self.assertRaisesRegex(ValueError, "capability barrier"):
            self.storage.proposal_stage(operation, "draft", encoded(contents["draft"]))
        descriptor = {"capability": "core-proposals-v1", "recordType": "learning-copy-capability",
                      "removalItem": 2, "removalReview": 2, "schemaVersion": 1}
        anchor = self.storage.anchor_stage("removal", CAPABILITY_KEY, digest(canonical(descriptor)))
        self.storage.anchor_commit("removal", CAPABILITY_KEY, digest(canonical(descriptor)), anchor["path"])
        with self.assertRaisesRegex(ValueError, "differs from registration"):
            self.storage.proposal_stage(operation, "draft", encoded(b"Unexpected"))
        stage = self.storage.proposal_stage(operation, "draft", encoded(contents["draft"]))
        request = {"operationKey": operation, "stageToken": stage["stageToken"], **stage["snapshot"]}
        result = self.storage.proposal_commit(request, "draft")
        self.assertEqual(self.storage.proposal_commit(request, "draft"), result)
        self.assertEqual(len(self.storage.proposal_catalog()["entries"]), 2)

    def test_proposal_cannot_register_different_workspace(self):
        operation, _, registration = self.registration()
        registration["bindingDigest"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "binding differs"):
            self.storage.proposal_stage(operation, "registration", encoded(canonical(registration)))
        self.assertEqual(self.root.files, {})

    def test_capture_requires_payload_admission_and_typed_recovery_closure(self):
        self.storage.capture_held = True
        self.storage.capture_owner = True
        self.storage.capture_key = "a" * 64
        name = "capture." + self.storage.capture_key + ".header.json"
        with self.assertRaisesRegex(ValueError, "live checkout"):
            self.storage.capture_stage(name, encoded(b"{}"))
        self.storage.capture_payload = True
        stage = self.storage.capture_stage(name, encoded(canonical({"captureId": "example"})))
        self.storage.capture_commit(name, stage["snapshot"]["sha256"], stage["path"])
        self.storage.capture_payload = False
        request = {"captureId": "example", "expectedHead": None, "collector": "interrupted",
                   "transport": "unknown", "task": "unknown", "gaps": ["uncommitted-tail-unknown"],
                   "closedAt": "2026-11-29T00:00:00.000Z", "source": "recovery", "loss": True}
        result = self.storage.capture_closure(request)
        self.assertEqual(self.storage.capture_closure(request), result)
        with self.assertRaisesRegex(ValueError, "cannot assert"):
            self.storage.capture_closure({**request, "task": "completed"})

    def test_unissued_removal_never_reaches_native_delete(self):
        self.storage.project = MemoryRoot()
        with self.assertRaisesRegex(ValueError, "anchor is missing"):
            self.storage.removal_delete("example", "a" * 64)
        self.assertEqual(self.storage.project.removed, [])
        with self.assertRaises(ValueError):
            self.storage.removal_delete("../escape", "a" * 64)


if __name__ == "__main__":
    unittest.main()
