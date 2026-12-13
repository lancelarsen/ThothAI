"""Private immutable storage operations for the POSIX bridge.

The bridge owns root descriptors, guardian-backed locks, and mode admission.
This module only uses its descriptor-relative Root methods. It never opens a
project-supplied pathname directly or relaxes an occupied destination conflict.
"""

import base64
import hashlib
import json
import re
import uuid
from datetime import datetime


HASH = r"[a-f0-9]{64}"
HISTORY_NAME = rf"history(?:-binding\.json|\.{HASH}\.(?:manifest|[0-9]{{4}})\.json)"
HISTORY_STAGE = rf"history-stage\.{HASH}\.json"
CAPTURE_NAME = rf"capture\.{HASH}\.(?:header|terminal|(?:segment|commit)\.[0-9]{{5}})\.json"
CAPTURE_STAGE = rf"capture-stage\.{HASH}\.{HASH}\.json"
CAPTURE_LOCK = rf"capture-lock\.{HASH}"
CAPABILITY_KEY = "capability.core-proposals-v1"
PROPOSAL_BOUNDS = {"registration": 128 * 1024, "draft": 128 * 1024,
                   "dossier": 512 * 1024, "manifest": 16 * 1024}
CAPTURE_GAPS = {
    "stream-content-omitted", "unsupported-event-omitted", "unsupported-item-content-omitted",
    "in-progress-content-omitted", "attachment-content-omitted", "command-preview-only",
    "tool-arguments-and-results-omitted", "nested-turn-items-omitted", "child-input-not-established",
    "out-of-scope", "scope-unresolved", "oversized-item", "uncommitted-tail-unknown",
    "transport-failed", "admission-lost", "storage-blocked", "duration-exceeded", "queue-exceeded",
    "user-interrupted", "unsupported-server-request", "request-acceptance-unknown",
    "connection-initialization-omitted", "late-foreign-scope", "conflicting-turn-completion",
}

# The bridge validates these fields before dispatching to this module.
OP_FIELDS = {
    "historyRead": ("name",), "historyList": (), "historyStage": ("name", "contentBase64"),
    "historyCommit": ("name", "digest", "path"),
    "proposalCatalog": (), "proposalRead": ("operationKey", "kind", "stageToken"),
    "proposalRegisterStage": ("operationKey", "contentBase64"),
    "proposalRegisterCommit": ("operationKey", "stageToken", "identity", "sha256", "securitySha256", "attributes"),
    "proposalStage": ("operationKey", "kind", "contentBase64"),
    "proposalCommit": ("operationKey", "kind", "stageToken", "identity", "sha256", "securitySha256", "attributes"),
    "captureBinding": (), "captureCatalog": (), "captureRead": ("name",),
    "captureStage": ("name", "contentBase64"), "captureCommit": ("name", "digest", "path"),
    "captureClosure": ("expectedHead", "captureId", "collector", "transport", "task", "gaps", "closedAt", "source", "loss"),
    "removalDelete": ("operationId", "itemId"),
}
for _prefix in ("indexAnchor", "removalAnchor"):
    OP_FIELDS.update({_prefix + "Read": ("key",), _prefix + "List": (),
                      _prefix + "Stage": ("key", "digest"), _prefix + "Commit": ("key", "digest", "path")})


def require(condition, message):
    if not condition:
        raise ValueError(message)


def match(value, pattern, message="Invalid private storage identifier."):
    require(isinstance(value, str) and re.fullmatch(pattern, value) is not None, message)
    return value


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def decode(value, limit):
    require(isinstance(value, str) and len(value) <= ((limit + 2) // 3) * 4, "Oversized storage payload.")
    data = base64.b64decode(value, validate=True)
    require(len(data) <= limit and base64.b64encode(data).decode("ascii") == value,
            "Invalid storage payload encoding.")
    return data


def keys(value, expected):
    require(isinstance(value, dict) and set(value) == set(expected), "Unexpected storage record fields.")


def json_record(data):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, "Duplicate private record field.")
            result[key] = value
        return result
    return json.loads(data.decode("utf-8"), object_pairs_hook=unique)


class Storage:
    """Payload implementation; ready flags are set only by bridge lock admission."""

    def __init__(self, root, project_identity=None):
        self.root = root
        self.project_identity = project_identity
        self.project = None
        self.history_ready = False
        self.capture_held = False
        self.capture_payload = False
        self.capture_key = None
        self.capture_owner = False

    def _read(self, path, limit=512 * 1024):
        self.root.verify()
        value = self.root.inspect(path, private=True)
        if value is not None:
            data = decode(value["contentBase64"], limit)
            require(digest(data) == value["sha256"], "Private storage readback differs.")
        return value

    def _create(self, path, data):
        return self.root.create(path, data, private=True)

    def _commit(self, source, target, expected):
        moved = self.root.move(source, target, expected)
        after = self._read(target)
        require(after is not None and all(after[field] == moved[field] for field in
                ("identity", "sha256", "securitySha256", "attributes")),
                "Private publication readback was not confirmed.")
        return after

    def _history(self):
        require(self.history_ready, "Archive lock is not held.")
        self.root.verify()

    def history_read(self, name):
        self._history()
        match(name, rf"(?:{HISTORY_NAME}|{HISTORY_STAGE})")
        return self._read("vault/" + name)

    def history_list(self):
        self._history()
        names, stages = [], []
        for name in self.root.names("vault"):
            if not name.startswith("history"):
                continue
            if name == "history.lock":
                continue
            self.history_read(name)
            (stages if re.fullmatch(HISTORY_STAGE, name) else names).append(name)
            require(len(names) + len(stages) + 1 <= 1024, "Archive retention capacity exceeded.")
        return {"names": sorted(names), "retainedStages": sorted(stages), "capacity": 1024}

    def history_stage(self, name, content):
        self._history()
        match(name, HISTORY_NAME)
        data = decode(content, 512 * 1024)
        path = "vault/history-stage." + digest(data) + ".json"
        prior = self._read(path)
        if prior is not None:
            require(prior["contentBase64"] == content, "Unknown partial archive stage was preserved.")
            return {"path": path, "snapshot": prior}
        catalog = self.history_list()
        require(len(catalog["names"]) + len(catalog["retainedStages"]) + 1 < 1024,
                "Archive capacity is exhausted.")
        return {"path": path, "snapshot": self._create(path, data)}

    def history_commit(self, name, expected_digest, path):
        self._history()
        match(name, HISTORY_NAME)
        match(expected_digest, HASH)
        require(path == "vault/history-stage." + expected_digest + ".json", "Invalid archive publication stage.")
        existing = self.history_read(name)
        if existing is not None:
            require(existing["sha256"] == expected_digest, "Immutable archive destination conflicts.")
            return existing
        staged = self._read(path)
        require(staged is not None and staged["sha256"] == expected_digest, "Archive stage differs.")
        return self._commit(path, "vault/" + name, staged)

    def _anchor_key(self, kind, key):
        if kind == "index":
            match(key, r"(?:op|intent|result|baseline)\.[a-z0-9][a-z0-9._-]{0,150}")
        elif key != CAPABILITY_KEY:
            match(key, rf"(?:(?:review|fence|checkpoint|snapshot|complete)\.[a-z0-9][a-z0-9._-]{{0,95}}|(?:item|result)\.[a-z0-9][a-z0-9._-]{{0,95}}\.{HASH})")

    def _anchor_digest(self, key, value):
        match(value, HASH)
        if key == CAPABILITY_KEY:
            descriptor = {"capability": "core-proposals-v1", "recordType": "learning-copy-capability",
                          "removalItem": 2, "removalReview": 2, "schemaVersion": 1}
            require(value == digest(canonical(descriptor)), "Unsupported learning-copy capability descriptor.")

    @staticmethod
    def _anchor_prefix(kind):
        require(kind in ("index", "removal"), "Invalid anchor namespace.")
        return "learning-indexes" if kind == "index" else "learning-removals"

    def anchor_read(self, kind, key):
        self._anchor_key(kind, key)
        value = self._read("vault/" + self._anchor_prefix(kind) + "." + key + ".json")
        if value is not None:
            data = decode(value["contentBase64"], 512 * 1024)
            require(re.fullmatch(rb'\{"digest":"[a-f0-9]{64}","schemaVersion":1\}\n', data),
                    "Malformed private anchor.")
            self._anchor_digest(key, json_record(data)["digest"])
        return value

    def anchor_list(self, kind):
        prefix = self._anchor_prefix(kind)
        found, stages = [], []
        for name in self.root.names("vault"):
            if not name.startswith(prefix):
                continue
            self._read("vault/" + name)
            if name.startswith(prefix + ".") and name.endswith(".json"):
                key = name[len(prefix) + 1:-5]
                self.anchor_read(kind, key)
                found.append(key)
            else:
                match(name, re.escape(prefix) + r"-stage\.[a-f0-9]{32}\.json")
                stages.append("vault/" + name)
            require(len(found) + len(stages) <= 4096, "Private anchor retention limit reached.")
        return {"keys": sorted(found), "retainedStages": sorted(stages), "capacity": 4096}

    def anchor_stage(self, kind, key, expected_digest):
        self._anchor_key(kind, key)
        self._anchor_digest(key, expected_digest)
        data = canonical({"digest": expected_digest, "schemaVersion": 1}) + b"\n"
        catalog = self.anchor_list(kind)
        for path in catalog["retainedStages"]:
            retained = self._read(path)
            if decode(retained["contentBase64"], 512 * 1024) == data:
                return {"path": path, "snapshot": retained}
        require(len(catalog["keys"]) + len(catalog["retainedStages"]) < 4096,
                "Private anchor capacity is exhausted.")
        path = "vault/" + self._anchor_prefix(kind) + "-stage." + uuid.uuid4().hex + ".json"
        return {"path": path, "snapshot": self._create(path, data)}

    def anchor_commit(self, kind, key, expected_digest, path):
        self._anchor_key(kind, key)
        self._anchor_digest(key, expected_digest)
        prefix = self._anchor_prefix(kind)
        match(path, "vault/" + re.escape(prefix) + r"-stage\.[a-f0-9]{32}\.json")
        data = canonical({"digest": expected_digest, "schemaVersion": 1}) + b"\n"
        previous = self.anchor_read(kind, key)
        if previous is not None:
            require(decode(previous["contentBase64"], 512 * 1024) == data, "Private anchor binds another digest.")
            return previous
        stage = self._read(path)
        require(stage is not None and decode(stage["contentBase64"], 512 * 1024) == data,
                "Private staged anchor differs.")
        return self._commit(path, "vault/" + prefix + "." + key + ".json", stage)

    def _proposal_path(self, operation_key, kind, stage_token=None):
        match(operation_key, HASH)
        require(kind in PROPOSAL_BOUNDS, "Invalid proposal kind.")
        if stage_token is not None:
            match(stage_token, HASH)
            return "vault/core-proposal-stage." + operation_key + "." + kind + "." + stage_token + ".tmp"
        return "vault/core-proposal." + operation_key + "." + kind + (".md" if kind == "draft" else ".json")

    def proposal_read(self, operation_key, kind, stage_token=None):
        return self._read(self._proposal_path(operation_key, kind, stage_token), PROPOSAL_BOUNDS[kind])

    def proposal_catalog(self):
        entries, total = [], 0
        for name in sorted(self.root.names("vault")):
            if not name.startswith("core-proposal"):
                continue
            found = re.fullmatch(rf"core-proposal\.({HASH})\.(registration|draft|dossier|manifest)\.(md|json)", name)
            token = None
            if found is None:
                found = re.fullmatch(rf"core-proposal-stage\.({HASH})\.(registration|draft|dossier|manifest)\.({HASH})\.tmp", name)
                require(found is not None, "Unknown proposal namespace occupant.")
                token = found[3]
            operation_key, kind = found[1], found[2]
            require(self._proposal_path(operation_key, kind, token) == "vault/" + name, "Unexpected proposal filename.")
            value = self.proposal_read(operation_key, kind, token)
            require(value is not None, "Proposal catalog changed.")
            length = len(decode(value["contentBase64"], PROPOSAL_BOUNDS[kind]))
            total += length
            entry = {field: value[field] for field in ("identity", "sha256", "securitySha256", "attributes")}
            entry.update(operationKey=operation_key, kind=kind, stageToken=token, bytes=length)
            entries.append(entry)
            require(len(entries) <= 1024 and total <= 64 * 1024 * 1024, "Proposal catalog capacity exceeded.")
        return {"entries": entries, "totalBytes": total, "capacity": 1024}

    def _registration(self, data, operation_key):
        require(0 < len(data) <= PROPOSAL_BOUNDS["registration"], "Invalid registration size.")
        record = json_record(data)
        keys(record, ("schemaVersion", "recordType", "operationKey", "bindingDigest", "requestDigest",
                      "reviewDigest", "sourceSnapshotDigest", "capabilityPlan", "preparedAt", "roots", "objects"))
        require(type(record["schemaVersion"]) is int and record["schemaVersion"] == 1
                and record["recordType"] == "core-proposal-registration" and record["operationKey"] == operation_key,
                "Invalid proposal registration identity.")
        for field in ("operationKey", "bindingDigest", "requestDigest", "reviewDigest", "sourceSnapshotDigest"):
            match(record[field], HASH)
        require(self.project_identity is not None, "Proposal requires a held project.")
        binding = {"rootIdentity": self.project_identity, "storageRootIdentity": self.root.vault_identity}
        require(record["bindingDigest"] == digest(canonical(binding)), "Proposal storage binding differs.")
        match(record["preparedAt"], r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z")
        plan = record["capabilityPlan"]
        keys(plan, ("capability", "action", "beforeDigest", "afterDigest"))
        match(plan["beforeDigest"], HASH)
        match(plan["afterDigest"], HASH)
        require(plan["capability"] == "core-proposals-v1" and plan["action"] in ("enable", "retain")
                and (plan["beforeDigest"] == plan["afterDigest"]) == (plan["action"] == "retain"),
                "Invalid proposal capability plan.")
        roots = record["roots"]
        require(isinstance(roots, list) and 0 < len(roots) <= 16, "Invalid proposal roots.")
        tokens = set()
        for root in roots:
            keys(root, ("recordToken", "decisionToken", "supportTokens"))
            match(root["recordToken"], HASH)
            match(root["decisionToken"], HASH)
            require(root["recordToken"] not in tokens, "Duplicate proposal root.")
            tokens.add(root["recordToken"])
            keys(root["supportTokens"], ("paths", "records", "requests", "decisions", "content", "operations"))
            for values in root["supportTokens"].values():
                require(isinstance(values, list) and len(values) <= 4096, "Invalid proposal support bound.")
                for value in values:
                    match(value, HASH)
                require(len(set(values)) == len(values), "Duplicate proposal support token.")
        objects = record["objects"]
        require(isinstance(objects, list) and len(objects) == 3, "Invalid proposal object membership.")
        for expected, item in zip(("draft", "dossier", "manifest"), objects):
            keys(item, ("kind", "sha256", "bytes"))
            match(item["sha256"], HASH)
            require(item["kind"] == expected and type(item["bytes"]) is int
                    and 0 < item["bytes"] <= PROPOSAL_BOUNDS[expected], "Invalid proposal object size or order.")
        return record

    def _authority(self, operation_key):
        value = self.proposal_read(operation_key, "registration")
        require(value is not None, "Proposal registration is missing.")
        registration = self._registration(decode(value["contentBase64"], PROPOSAL_BOUNDS["registration"]), operation_key)
        require(self.anchor_read("removal", CAPABILITY_KEY) is not None, "Proposal capability barrier is missing.")
        return registration

    @staticmethod
    def _payload(registration, kind, data):
        require(kind != "registration", "Payload cannot replace registration.")
        item = next((item for item in registration["objects"] if item["kind"] == kind), None)
        require(item is not None and item["sha256"] == digest(data) and item["bytes"] == len(data),
                "Proposal payload differs from registration.")

    def proposal_stage(self, operation_key, kind, content):
        self._proposal_path(operation_key, kind)
        data = decode(content, PROPOSAL_BOUNDS[kind])
        if kind == "registration":
            registration = self._registration(data, operation_key)
            existing = self.proposal_read(operation_key, kind)
            require(existing is None or existing["contentBase64"] == content, "Proposal registered differently.")
            reserve_entries = 4
            reserve_bytes = len(data) + sum(item["bytes"] for item in registration["objects"])
        else:
            self._payload(self._authority(operation_key), kind, data)
            reserve_entries, reserve_bytes = 1, len(data)
        catalog = self.proposal_catalog()
        if kind == "registration":
            count = sum(item["kind"] == "registration" and item["stageToken"] is None for item in catalog["entries"])
            require(existing is not None or count < 128, "Proposal operation retention limit reached.")
        for item in catalog["entries"]:
            if item["operationKey"] == operation_key and item["kind"] == kind and item["stageToken"] is not None and item["sha256"] == digest(data):
                retained = self.proposal_read(operation_key, kind, item["stageToken"])
                require(retained["contentBase64"] == content, "Proposal stage content changed.")
                return {"stageToken": item["stageToken"], "snapshot": retained}
        require(len(catalog["entries"]) + reserve_entries <= 1024
                and catalog["totalBytes"] + reserve_bytes <= 64 * 1024 * 1024,
                "Insufficient proposal publication capacity.")
        token = uuid.uuid4().hex + uuid.uuid4().hex
        return {"stageToken": token, "snapshot": self._create(self._proposal_path(operation_key, kind, token), data)}

    def proposal_commit(self, request, kind):
        operation_key, token = request["operationKey"], request["stageToken"]
        path = self._proposal_path(operation_key, kind, token)
        prior = self.proposal_read(operation_key, kind)
        if prior is not None:
            require(all(prior[field] == request[field] for field in
                        ("identity", "sha256", "securitySha256", "attributes")),
                    "Proposal destination conflicts with the issued stage.")
            data = decode(prior["contentBase64"], PROPOSAL_BOUNDS[kind])
            if kind == "registration":
                self._registration(data, operation_key)
            else:
                self._payload(self._authority(operation_key), kind, data)
            return prior
        stage = self.proposal_read(operation_key, kind, token)
        require(stage is not None and all(stage[field] == request[field] for field in
                ("identity", "sha256", "securitySha256", "attributes")), "Proposal stage observation changed.")
        data = decode(stage["contentBase64"], PROPOSAL_BOUNDS[kind])
        if kind == "registration":
            self._registration(data, operation_key)
        else:
            self._payload(self._authority(operation_key), kind, data)
        return self._commit(path, self._proposal_path(operation_key, kind), stage)

    def _capture(self, payload=False):
        require(self.capture_held, "Capture publication/read lease is missing.")
        if payload:
            require(self.capture_payload and self.capture_owner, "Capture payload requires live checkout admission.")
        self.root.verify()

    def capture_catalog(self):
        self._capture()
        names, stages, locks = [], [], []
        total = 0
        for name in self.root.names("vault"):
            if not name.startswith("capture"):
                continue
            if re.fullmatch(CAPTURE_LOCK, name):
                value = self._read("vault/" + name)
                require(value is not None and value["contentBase64"] == "", "Capture lock must be empty.")
                locks.append(name)
            else:
                value = self.capture_read(name)
                require(value is not None, "Capture inventory changed.")
                total += len(decode(value["contentBase64"], 512 * 1024))
                (stages if re.fullmatch(CAPTURE_STAGE, name) else names).append(name)
            require(len(names) + len(stages) + len(locks) <= 1024 and total <= 64 * 1024 * 1024,
                    "Capture catalog capacity exceeded.")
        return {"names": sorted(names), "stages": sorted(stages), "locks": sorted(locks),
                "entries": len(names) + len(stages) + len(locks), "totalBytes": total, "capacity": 1024}

    def capture_read(self, name):
        self._capture()
        match(name, rf"(?:{CAPTURE_NAME}|{CAPTURE_STAGE})")
        return self._read("vault/" + name)

    def _owned_capture(self, name):
        match(name, CAPTURE_NAME)
        require(self.capture_key is not None and name.startswith("capture." + self.capture_key + "."),
                "Capture object belongs to another owner.")

    def capture_stage(self, name, content, closure=False):
        self._capture(not closure)
        self._owned_capture(name)
        require(closure or not name.endswith(".terminal.json"), "Terminal publication requires typed closure.")
        data = decode(content, 512 * 1024)
        path = "vault/capture-stage." + self.capture_key + "." + digest(data) + ".json"
        prior = self._read(path)
        if prior is not None:
            require(prior["contentBase64"] == content, "Partial capture stage preserved.")
            return {"path": path, "snapshot": prior}
        catalog = self.capture_catalog()
        require(catalog["entries"] < 1024 and catalog["totalBytes"] + len(data) <= 64 * 1024 * 1024,
                "Capture capacity exhausted.")
        return {"path": path, "snapshot": self._create(path, data)}

    def capture_commit(self, name, expected_digest, path, closure=False):
        self._capture(not closure)
        self._owned_capture(name)
        require(closure or not name.endswith(".terminal.json"), "Terminal publication requires typed closure.")
        match(expected_digest, HASH)
        require(path == "vault/capture-stage." + self.capture_key + "." + expected_digest + ".json",
                "Capture stage identity differs.")
        previous = self.capture_read(name)
        if previous is not None:
            require(previous["sha256"] == expected_digest, "Immutable capture destination conflict.")
            return previous
        staged = self._read(path)
        require(staged is not None and staged["sha256"] == expected_digest, "Capture stage differs.")
        return self._commit(path, "vault/" + name, staged)

    def capture_closure(self, request):
        self._capture()
        require(self.capture_owner, "Capture closure requires owner lock.")
        require(request["collector"] in ("closed", "interrupted", "storage-blocked", "admission-lost")
                and request["transport"] in ("closed", "failed", "unknown")
                and request["task"] in ("completed", "failed", "interrupted", "unknown")
                and request["source"] in ("owner", "recovery"), "Invalid capture closure code.")
        match(request["captureId"], r"[a-z0-9][a-z0-9._-]{0,95}")
        match(request["closedAt"], r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z")
        datetime.fromisoformat(request["closedAt"].replace("Z", "+00:00"))
        gaps = request["gaps"]
        require(isinstance(gaps, list) and all(isinstance(item, str) for item in gaps)
                and len(gaps) == len(set(gaps)) and set(gaps) <= CAPTURE_GAPS, "Invalid capture gaps.")
        require(type(request["loss"]) is bool, "Invalid capture loss flag.")
        require(request["source"] != "recovery" or request["collector"] == "interrupted"
                and request["transport"] == "unknown" and request["task"] == "unknown" and request["loss"],
                "Recovery cannot assert task/transport completion.")
        prefix = "capture." + self.capture_key
        header = self.capture_read(prefix + ".header.json")
        require(header is not None, "Capture header missing.")
        require(json_record(decode(header["contentBase64"], 512 * 1024))["captureId"] == request["captureId"],
                "Capture ID differs.")
        head, through, ordinal = None, 0, 0
        for name in self.capture_catalog()["names"]:
            if not name.startswith(prefix + ".commit."):
                continue
            require(name == prefix + ".commit." + str(ordinal).zfill(5) + ".json", "Capture commit chain gap.")
            snapshot = self.capture_read(name)
            record = json_record(decode(snapshot["contentBase64"], 512 * 1024))
            require(record["captureId"] == request["captureId"] and record["headerSha256"] == header["sha256"]
                    and record["previousCommitSha256"] == head and record["ordinal"] == ordinal,
                    "Capture commit linkage differs.")
            through = record["throughSequence"]
            require(type(through) is int and 0 < through <= 10000, "Capture range differs.")
            head, ordinal = snapshot["sha256"], ordinal + 1
        require(request["expectedHead"] == head, "Capture accepted head changed.")
        name = prefix + ".terminal.json"
        prior = self.capture_read(name)
        if prior is not None:
            return prior
        body = {"schemaVersion": 2, "recordType": "history-capture-terminal", "captureId": request["captureId"],
                "headerSha256": header["sha256"], "acceptedHeadSha256": head, "throughSequence": through,
                "collector": request["collector"], "transport": request["transport"], "task": request["task"],
                "gaps": gaps, "lossAfterSequence": through if request["loss"] else None,
                "lossEndKnown": not request["loss"], "closedAt": request["closedAt"], "closureSource": request["source"]}
        content = base64.b64encode(canonical(body) + b"\n").decode("ascii")
        stage = self.capture_stage(name, content, closure=True)
        return self.capture_commit(name, stage["snapshot"]["sha256"], stage["path"], closure=True)

    def _removal_anchor(self, key, expected_digest=None):
        snapshot = self.anchor_read("removal", key)
        require(snapshot is not None, "Required private removal anchor is missing.")
        value = json_record(decode(snapshot["contentBase64"], 512 * 1024))
        keys(value, ("schemaVersion", "digest"))
        require(type(value["schemaVersion"]) is int and value["schemaVersion"] == 1,
                "Invalid private removal anchor version.")
        match(value["digest"], HASH)
        require(expected_digest is None or value["digest"] == expected_digest,
                "Private removal anchor differs from its issued record.")
        return value["digest"]

    def _removal_record(self, path, key):
        require(self.project is not None, "Removal requires an existing held project.")
        expected_digest = self._removal_anchor(key)
        snapshot = self.project.inspect(path)
        require(snapshot is not None and snapshot["sha256"] == expected_digest,
                "Issued removal record is missing or changed.")
        return json_record(decode(snapshot["contentBase64"], 1024 * 1024))

    @staticmethod
    def _observation(value):
        keys(value, ("identity", "sha256", "securitySha256", "attributes"))
        match(value["identity"], r"posix:[a-f0-9]{48}")
        match(value["sha256"], HASH)
        match(value["securitySha256"], HASH)
        require(type(value["attributes"]) is int and 0 <= value["attributes"] <= 4294967295,
                "Invalid removal attributes.")
        return value

    def _removal_binding(self, record, operation_id, version=1):
        require(type(record["schemaVersion"]) is int and record["schemaVersion"] == version
                and record["operationId"] == operation_id and record["rootIdentity"] == self.project_identity
                and record["storageRootIdentity"] == self.root.vault_identity,
                "Removal record belongs to another held workspace.")
        for field, prefix in (("fenceDigest", "fence."), ("checkpointDigest", "checkpoint.")):
            match(record[field], HASH)
            self._removal_anchor(prefix + operation_id, record[field])

    def _removal_checkpoint(self, operation_id, expected_digest, fence_digest):
        self._removal_anchor("checkpoint." + operation_id, expected_digest)
        value = self._removal_record(".thoth/local/learning-removals/" + operation_id + "/checkpoint.json",
                                     "checkpoint." + operation_id)
        keys(value, ("schemaVersion", "recordType", "operationId", "binding", "fenceDigest",
                     "previousCheckpointDigest", "coveredAnchors", "retiredOperations", "snapshotDigest", "itemIds"))
        require(type(value["schemaVersion"]) is int and value["schemaVersion"] == 1
                and value["recordType"] == "learning-removal-checkpoint"
                and value["operationId"] == operation_id and value["fenceDigest"] == fence_digest,
                "Removal checkpoint identity differs.")
        binding = value["binding"]
        keys(binding, ("projectRoot", "rootIdentity", "storageRoot", "storageRootIdentity", "projectId", "checkoutId"))
        require(binding["projectRoot"] == self.project.path and binding["rootIdentity"] == self.project_identity
                and binding["storageRoot"] == self.root.path + "/vault"
                and binding["storageRootIdentity"] == self.root.vault_identity,
                "Removal checkpoint belongs to another held workspace.")
        for field in ("projectId", "checkoutId"):
            match(binding[field], r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
        match(value["snapshotDigest"], HASH)
        if value["previousCheckpointDigest"] is not None:
            match(value["previousCheckpointDigest"], HASH)
        for field in ("coveredAnchors", "retiredOperations", "itemIds"):
            require(isinstance(value[field], list) and len(value[field]) <= 4096,
                    "Removal checkpoint inventory is not bounded.")
        seen = set()
        for entry in value["coveredAnchors"]:
            keys(entry, ("key", "digest"))
            self._anchor_key("index", entry["key"])
            match(entry["digest"], HASH)
            require(entry["key"] not in seen, "Duplicate covered anchor.")
            seen.add(entry["key"])
        for field in ("retiredOperations", "itemIds"):
            for token in value[field]:
                match(token, HASH)
            require(len(value[field]) == len(set(value[field])), "Duplicate checkpoint member.")
        return set(value["itemIds"])

    def removal_delete(self, operation_id, item_id):
        match(operation_id, r"[a-z0-9][a-z0-9._-]{0,95}")
        match(item_id, HASH)
        item = self._removal_record(".thoth/local/learning-removals/" + operation_id + "/items/" + item_id + ".json",
                                    "item." + operation_id + "." + item_id)
        version = item.get("schemaVersion")
        require(type(version) is int and version in (1, 2), "Unsupported removal item version.")
        keys(item, ("schemaVersion", "recordType", "operationId", "itemId", "rootIdentity", "storageRootIdentity",
                    "reviewDigest", "fenceDigest", "checkpointDigest", "path" if version == 1 else "target", "expected"))
        require(item["recordType"] == "learning-removal-item" and item["itemId"] == item_id,
                "Invalid issued removal item identity.")
        self._removal_binding(item, operation_id, version)
        membership = self._removal_checkpoint(operation_id, item["checkpointDigest"], item["fenceDigest"])
        require(item_id in membership, "Issued checkpoint does not include this removal item.")
        match(item["reviewDigest"], HASH)
        self._removal_anchor("review." + operation_id, item["reviewDigest"])
        expected = self._observation(item["expected"])
        if version == 2:
            target = item["target"]
            require(isinstance(target, dict), "Invalid removal target.")
            if target.get("store") == "core-proposal":
                keys(target, ("store", "operationKey", "kind", "stageToken"))
                require(target["kind"] in ("draft", "dossier", "manifest"), "Registration cannot be removed.")
                path = self._proposal_path(target["operationKey"], target["kind"], target["stageToken"])
                registration = self._authority(target["operationKey"])
                require(any(entry["kind"] == target["kind"] and entry["sha256"] == expected["sha256"]
                            for entry in registration["objects"]), "Unregistered proposal removal payload.")
                return self.root.remove_exact(path, expected, quarantine="vault/removal-quarantine")
            keys(target, ("store", "path"))
            require(target["store"] == "project", "Unsupported issued removal target store.")
            path = target["path"]
        else:
            path = item["path"]
        role = r"(?:coordinator|architect|designer|developer|builder|qa|documentation|scribe|scrive|historian|researcher|security|gatekeeper|sage)"
        portable = r"[a-z0-9][a-z0-9._-]{0,95}"
        memory = rf"\.thoth/memory/(?:lessons/{role}/{portable}\.md|(?:captures|operations)/{portable}\.json|lifecycle/{role}/{portable}\.md|(?:lifecycle-captures|lifecycle-operations)/{role}/{portable}\.json|index-state/(?:{role}|shared)/{portable}\.json)"
        retained = rf"\.thoth/local/(?:learning-indexes/{portable}/|transactions/(?:learning-{portable}/|learning-index-{portable}/|lifecycle/{role}/{portable}/))"
        snapshot = rf"\.thoth/local/learning-removals/{portable}/snapshot\.json"
        require(isinstance(path, str) and (re.fullmatch(memory, path) or re.match(retained, path)
                or re.fullmatch(snapshot, path) and path != ".thoth/local/learning-removals/" + operation_id + "/snapshot.json"),
                "Removal item escaped supported curated-copy namespaces.")
        return self.project.remove_exact(path, expected)

    def removal_cleanup(self, operation_id, kind, item_id=None):
        match(operation_id, r"[a-z0-9][a-z0-9._-]{0,95}")
        require(kind in ("review", "item"), "Unsupported removal cleanup kind.")
        if kind == "item":
            match(item_id, HASH)
        else:
            require(item_id is None, "Review cleanup does not accept an item.")
        base = ".thoth/local/learning-removals/" + operation_id
        done = self._removal_record(base + "/complete.json", "complete." + operation_id)
        keys(done, ("schemaVersion", "recordType", "operationId", "rootIdentity", "storageRootIdentity",
                    "fenceDigest", "checkpointDigest", "cleanup"))
        require(done["recordType"] == "learning-removal-completion", "Invalid removal completion.")
        self._removal_binding(done, operation_id)
        membership = self._removal_checkpoint(operation_id, done["checkpointDigest"], done["fenceDigest"])
        cleanup = done["cleanup"]
        keys(cleanup, ("review", "items"))
        require(isinstance(cleanup["items"], list) and len(cleanup["items"]) <= 4096,
                "Removal cleanup inventory exceeds its bound.")
        seen, selected = set(), None
        for entry in cleanup["items"]:
            keys(entry, ("itemId", "expected"))
            match(entry["itemId"], HASH)
            require(entry["itemId"] not in seen and entry["itemId"] in membership,
                    "Duplicate or unissued cleanup item.")
            seen.add(entry["itemId"])
            observed = self._observation(entry["expected"])
            if kind == "item" and entry["itemId"] == item_id:
                selected = observed
        require(seen == membership, "Completion cleanup differs from issued membership.")
        review = None if cleanup["review"] is None else self._observation(cleanup["review"])
        path = base + "/items/" + str(item_id) + ".json"
        if kind == "review":
            selected, path = review, base + "/review.json"
        require(selected is not None, "Completion did not issue this cleanup item.")
        return self.project.remove_exact(path, selected)

    def handle(self, operation, request):
        """Dispatch after the bridge has checked exact fields and acquired locks."""
        if operation == "historyRead":
            return self.history_read(request["name"])
        if operation == "historyList":
            return self.history_list()
        if operation == "historyStage":
            return self.history_stage(request["name"], request["contentBase64"])
        if operation == "historyCommit":
            return self.history_commit(request["name"], request["digest"], request["path"])
        for prefix, kind in (("indexAnchor", "index"), ("removalAnchor", "removal")):
            if operation == prefix + "Read":
                return self.anchor_read(kind, request["key"])
            if operation == prefix + "List":
                return self.anchor_list(kind)
            if operation == prefix + "Stage":
                return self.anchor_stage(kind, request["key"], request["digest"])
            if operation == prefix + "Commit":
                return self.anchor_commit(kind, request["key"], request["digest"], request["path"])
        if operation == "proposalCatalog":
            return self.proposal_catalog()
        if operation == "proposalRead":
            return self.proposal_read(request["operationKey"], request["kind"], request["stageToken"])
        if operation in ("proposalRegisterStage", "proposalStage"):
            kind = "registration" if operation == "proposalRegisterStage" else request["kind"]
            return self.proposal_stage(request["operationKey"], kind, request["contentBase64"])
        if operation in ("proposalRegisterCommit", "proposalCommit"):
            return self.proposal_commit(request, "registration" if operation == "proposalRegisterCommit" else request["kind"])
        if operation == "captureBinding":
            self._capture()
            return self._read("vault/history-binding.json")
        if operation == "captureCatalog":
            return self.capture_catalog()
        if operation == "captureRead":
            return self.capture_read(request["name"])
        if operation == "captureStage":
            return self.capture_stage(request["name"], request["contentBase64"])
        if operation == "captureCommit":
            return self.capture_commit(request["name"], request["digest"], request["path"])
        if operation == "captureClosure":
            return self.capture_closure(request)
        if operation == "removalDelete":
            return self.removal_delete(request["operationId"], request["itemId"])
        if operation == "removalCleanup":
            return self.removal_cleanup(request["operationId"], request["kind"], request.get("itemId"))
        raise ValueError("Unsupported private storage operation.")
