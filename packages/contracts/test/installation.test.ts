import assert from "node:assert/strict";
import { test } from "node:test";
import { contentOf, MAX_ARTIFACT_BYTES, MAX_PREVIEW_ARTIFACTS } from "../src/reconciliation.js";
import { digestInstallationState, validateInstallationState, type InstallationStateV1, type InstallationStateV2 } from "../src/installation.js";

function state(): InstallationStateV1 {
  return {
    schemaVersion:1, recordType:"installation-state", projectId:"project-one", checkoutId:"checkout-one",
    canonicalProjectRoot:"D:\\Projects\\Project One", rootIdentity:"volume-01:file-000abc", revision:0, lastTransactionId:null, installedVersion:null,
    artifacts:[{path:"AGENTS.md", ownership:"mixed", baseline:contentOf(Buffer.from("Project guidance\n"))}],
  };
}

test("installation state keeps project, checkout, version, revision, and owned baselines distinct", () => {
  const input = state();
  const result = validateInstallationState(input);
  assert.equal(result.valid, true, JSON.stringify(result));
  if (!result.valid) return;
  assert.notEqual(result.value, input);
  assert.equal(result.value.projectId, "project-one");
  assert.equal(result.value.checkoutId, "checkout-one");
  assert.equal(result.value.rootIdentity, "volume-01:file-000abc");
  assert.equal(result.value.lastTransactionId, null);
  assert.equal(result.value.installedVersion, null);
  const fresh = state(); fresh.artifacts = [];
  assert.equal(validateInstallationState(fresh).valid, true);
});

test("installation snapshots prevent later baseline mutation and preserve missing versus empty", () => {
  const input = state();
  input.artifacts.push({path:"empty.md", ownership:"managed", baseline:contentOf(Buffer.alloc(0))});
  input.artifacts.push({path:"absent.md", ownership:"project", baseline:null});
  const result = validateInstallationState(input);
  assert.equal(result.valid, true);
  if (!result.valid) return;
  input.artifacts[0]!.baseline!.contentBase64 = "";
  input.artifacts[1]!.baseline = null;
  input.artifacts.push({path:"later.md", ownership:"managed", baseline:null});
  assert.equal(Buffer.from(result.value.artifacts[0]!.baseline!.contentBase64, "base64").toString(), "Project guidance\n");
  assert.equal(result.value.artifacts[1]!.baseline!.contentBase64, "");
  assert.equal(result.value.artifacts[2]!.baseline, null);
  assert.equal(result.value.artifacts.length, 3);
});

test("installation accessors are captured once before validating returned data", () => {
  const input = state();
  const original = input.artifacts[0]!.baseline!.contentBase64;
  let reads = 0;
  Object.defineProperty(input.artifacts[0]!.baseline, "contentBase64", {enumerable:true, get:() => ++reads === 1 ? original : "Zm9yZ2Vk"});
  const result = validateInstallationState(input);
  assert.equal(result.valid, true);
  if (result.valid) assert.equal(result.value.artifacts[0]!.baseline!.contentBase64, original);
  assert.equal(reads, 1);
  assert.equal(validateInstallationState({...state(), callback:() => {}}).valid, false);
});

test("installation accepts lexical native Windows and POSIX roots without claiming existence", () => {
  for (const root of ["D:\\Projects\\Project One", "c:\\", "\\\\server\\share\\", "\\\\server\\share\\project", "/", "/opt/projects/Thoth", "/not-an-existing-fixture/project"]) {
    const input = state(); input.canonicalProjectRoot = root;
    assert.equal(validateInstallationState(input).valid, true, root);
  }
});

test("installation rejects relative, traversal, alias, device, and malformed root formats", () => {
  for (const root of ["", ".", "project", "C:project", "\\project", "C:/project", "D:\\work\\..\\project", "D:\\work\\.\\project", "D:\\work\\\\project", "D:\\work\\project\\", "D:\\work.\\project", "D:\\CON\\project", "D:\\work:stream", "\\\\?\\C:\\project", "\\\\.\\C:\\project", "\\\\server", "/work/../project", "/work/./project", "/work//project", "/work/project/", "/work/\0project", "/work/\nproject"]) {
    const input = state(); input.canonicalProjectRoot = root;
    assert.equal(validateInstallationState(input).valid, false, JSON.stringify(root));
  }
});

test("installation requires a bounded opaque root identity without controls", () => {
  const missing = state(); delete (missing as unknown as Record<string, unknown>).rootIdentity;
  assert.equal(validateInstallationState(missing).valid, false);
  for (const rootIdentity of ["", "x".repeat(257), "volume\0file", "volume\nfile", "volume\u007ffile", "volume\u0085file", null, 123, {}]) {
    assert.equal(validateInstallationState({...state(), rootIdentity}).valid, false, JSON.stringify(rootIdentity));
  }
  assert.equal(validateInstallationState({...state(), rootIdentity:"x".repeat(256)}).valid, true);
});

test("installation requires a nullable last transaction identifier and binds committed generations", () => {
  const missing = state(); delete (missing as unknown as Record<string, unknown>).lastTransactionId;
  assert.equal(validateInstallationState(missing).valid, false);
  for (const lastTransactionId of ["", "x".repeat(129), "../transaction", "transaction\n1", "transaction 1", 1, {}, false]) {
    assert.equal(validateInstallationState({...state(), lastTransactionId}).valid, false, JSON.stringify(lastTransactionId));
  }
  const committed = {...state(), revision:1, lastTransactionId:"transaction-01.rollback"};
  assert.equal(validateInstallationState(committed).valid, true);
  assert.notEqual(digestInstallationState(committed), digestInstallationState({...committed, lastTransactionId:null}));
  assert.equal(validateInstallationState({...state(), lastTransactionId:"x".repeat(128)}).valid, true);
});

test("installation rejects forged record fields, unknown versions, and invalid identity or revision", () => {
  const changes: Array<(value: InstallationStateV1) => void> = [
    value => Object.assign(value, {schemaVersion:3}),
    value => Object.assign(value, {recordType:"project-identity"}),
    value => Object.assign(value, {taskId:"not-installation-identity"}),
    value => Object.assign(value, {transactionId:"not-installation-identity"}),
    value => Object.assign(value, {revision:"1"}),
    value => { value.revision = -1; }, value => { value.revision = 0.5; },
    value => { value.revision = Number.MAX_SAFE_INTEGER + 1; },
    value => { value.projectId = "https://example.com/repo"; },
    value => { value.checkoutId = "../another"; },
    value => { value.installedVersion = ""; },
    value => { value.installedVersion = "v1 next"; },
    value => Object.assign(value.artifacts[0]!, {incoming:null}),
    value => Object.assign(value.artifacts[0]!, {ownership:"owner"}),
    value => { delete (value as unknown as Record<string, unknown>).checkoutId; },
  ];
  for (const change of changes) { const input = state(); change(input); assert.equal(validateInstallationState(input).valid, false, JSON.stringify(input)); }
});

test("installation validates exact baseline digests and canonical base64", () => {
  for (const mutate of [
    (value: InstallationStateV1) => { value.artifacts[0]!.baseline!.sha256 = "a".repeat(64); },
    (value: InstallationStateV1) => { value.artifacts[0]!.baseline!.contentBase64 += "\n"; },
    (value: InstallationStateV1) => Object.assign(value.artifacts[0]!.baseline!, {extra:true}),
  ]) { const input = state(); mutate(input); assert.equal(validateInstallationState(input).valid, false); }
});

test("installation reuses path restrictions and rejects duplicates or file-parent collisions", () => {
  for (const path of [".git/config", "nested/.git/config", ".thoth", ".thoth/local", ".thoth/local/receipt.json", "../outside.md", "C:/outside.md", "docs\\guide.md", "CON.md", "guide.md."]) {
    const input = state(); input.artifacts[0]!.path = path;
    assert.equal(validateInstallationState(input).valid, false, path);
  }
  for (const paths of [["guide.md", "guide.md"], ["guide.md", "GUIDE.md"], ["docs", "docs/guide.md"], ["docs/guide.md", "docs"]]) {
    const input = state(); input.artifacts = paths.map(path => ({path, ownership:"managed", baseline:null}));
    assert.equal(validateInstallationState(input).valid, false, JSON.stringify(paths));
  }
});

test("installation rejects sparse or extended artifact arrays and excessive artifact counts", () => {
  const sparse = state(); sparse.artifacts = Array(1);
  assert.equal(validateInstallationState(sparse).valid, false);
  const extended = state(); Object.assign(extended.artifacts, {forged:true});
  assert.equal(validateInstallationState(extended).valid, false);
  const excessive = state(); excessive.artifacts = Array.from({length:MAX_PREVIEW_ARTIFACTS+1}, (_, i) => ({path:`file-${i}`, ownership:"managed", baseline:null}));
  assert.equal(validateInstallationState(excessive).valid, false);
});

test("installation enforces per-baseline and aggregate byte budgets", () => {
  const oversized = state(); oversized.artifacts[0]!.baseline = contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES + 1));
  assert.equal(validateInstallationState(oversized).valid, false);
  const total = state();
  total.artifacts = Array.from({length:9}, (_, i) => ({path:`file-${i}`, ownership:"managed", baseline:contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES))}));
  assert.equal(validateInstallationState(total).valid, false);
  total.artifacts.pop();
  assert.equal(validateInstallationState(total).valid, true);
});

test("installation fingerprints bind all identity and baseline fields and reject invalid states", () => {
  const original = state(), digest = digestInstallationState(original);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digestInstallationState({...original, artifacts:[...original.artifacts]}), digest);
  for (const change of [
    {projectId:"other-project"}, {checkoutId:"other-checkout"}, {canonicalProjectRoot:"D:\\Other"}, {rootIdentity:"volume-01:replacement-root"},
    {revision:1}, {lastTransactionId:"transaction-02"}, {installedVersion:"v1"}, {artifacts:[]},
  ]) assert.notEqual(digestInstallationState({...original, ...change}), digest);
  const changed = state(); changed.artifacts[0]!.baseline = contentOf(Buffer.from("Changed guidance\n"));
  assert.notEqual(digestInstallationState(changed), digest);
  assert.throws(() => digestInstallationState({...original, revision:-1}), /Invalid installation state/);
});

function scopedState(routingState: "installed" | "removed" = "installed"): InstallationStateV2 {
  return {
    ...state(), schemaVersion:2,
    artifacts:[{path:"AGENTS.md",ownership:"mixed",baseline:contentOf(Buffer.from("<!-- thoth:routing:start -->\nUse Thoth.\n<!-- thoth:routing:end -->")),routing:{formatVersion:1,state:routingState}}],
  };
}

test("version 2 installation retains scoped routing alongside whole-file artifacts without migrating version 1", () => {
  const original = state(), json = JSON.stringify(original), digest = digestInstallationState(original);
  const legacy = validateInstallationState(original);
  assert.equal(legacy.valid, true);
  if (legacy.valid) {
    assert.equal(JSON.stringify(legacy.value), json);
    assert.equal(digestInstallationState(legacy.value), digest);
    assert.equal(legacy.value.schemaVersion, 1);
  }
  assert.equal(validateInstallationState({...original,schemaVersion:2}).valid, true);
  assert.equal(validateInstallationState({...original,schemaVersion:2,artifacts:[]}).valid, true);
  for (const routingState of ["installed", "removed"] as const) {
    const input = scopedState(routingState);
    input.artifacts.push({path:"guide.md",ownership:"managed",baseline:contentOf(Buffer.from("Managed guide"))});
    const checked = validateInstallationState(input);
    assert.equal(checked.valid, true, JSON.stringify(checked));
    if (checked.valid) assert.deepEqual(checked.value, input);
  }
});

test("installation routing refuses untracked ownership, missing baseline, and version 1 descriptors", () => {
  const input = scopedState();
  assert.equal(validateInstallationState({...input,schemaVersion:1}).valid, false);
  assert.equal(validateInstallationState({...input,artifacts:[{...input.artifacts[0],baseline:null}]}).valid, false);
  for (const baseline of [null, input.artifacts[0]!.baseline]) {
    assert.equal(validateInstallationState({...input,artifacts:[{...input.artifacts[0],baseline,routing:{formatVersion:1,state:"untracked"}}]}).valid, false);
  }
  const removed = scopedState("removed");
  assert.equal(validateInstallationState({...removed,artifacts:[{...removed.artifacts[0],baseline:null}]}).valid, false);
  for (const ownership of ["managed", "project"]) {
    assert.equal(validateInstallationState({...input,artifacts:[{...input.artifacts[0],ownership}]}).valid, false);
  }
});

test("installation routing validates exact state and descriptor fields", () => {
  const input = scopedState();
  for (const routing of [null, undefined, false, 1, "installed", [], {}, {formatVersion:2,state:"installed"}, {formatVersion:1,state:"unknown"}, {formatVersion:1}, {state:"installed"}, {formatVersion:1,state:"installed",wholeFile:true}]) {
    assert.equal(validateInstallationState({...input,artifacts:[{...input.artifacts[0],routing}]}).valid, false, JSON.stringify(routing));
  }
  assert.equal(validateInstallationState({...input,artifacts:[{...input.artifacts[0],incoming:null}]}).valid, false);
});

test("routing state and baseline snapshots survive caller mutation and change installation digests", () => {
  const input = scopedState(), originalBaseline = structuredClone(input.artifacts[0]!.baseline);
  const checked = validateInstallationState(input);
  assert.equal(checked.valid, true);
  if (!checked.valid) return;
  const digest = digestInstallationState(checked.value);
  input.artifacts[0]!.routing!.state = "removed";
  input.artifacts[0]!.baseline!.contentBase64 = "";
  assert.equal(checked.value.artifacts[0]!.routing!.state, "installed");
  assert.deepEqual(checked.value.artifacts[0]!.baseline, originalBaseline);
  assert.equal(digestInstallationState(checked.value), digest);
  assert.notEqual(digest, digestInstallationState(scopedState("removed")));
  assert.notEqual(digestInstallationState(state()), digestInstallationState({...state(),schemaVersion:2}));
});

test("routing installation shares whole-file path collisions and retained-byte budgets", () => {
  for (const path of ["AGENTS.md", "agents.md", "AGENTS.md/child"]) {
    const input = scopedState(); input.artifacts.push({path,ownership:"project",baseline:null});
    assert.equal(validateInstallationState(input).valid, false, path);
  }
  for (const path of [".git/config", ".thoth/local/state.json", "../AGENTS.md"]) {
    const input = scopedState(); input.artifacts[0]!.path = path;
    assert.equal(validateInstallationState(input).valid, false, path);
  }
  const input = scopedState();
  input.artifacts = Array.from({length:8}, (_, i) => ({path:`rules-${i}.md`,ownership:"mixed",baseline:contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES)),routing:{formatVersion:1,state:"removed"}}));
  assert.equal(validateInstallationState(input).valid, true, "Retained baselines count once, not as baseline plus incoming.");
  input.artifacts.push({...input.artifacts[0]!,path:"ninth.md"});
  assert.equal(validateInstallationState(input).valid, false);
  assert.throws(() => digestInstallationState(input), /Invalid installation state/);
});
