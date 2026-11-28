import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson, contentOf, digestRecord, MAX_ARTIFACT_BYTES, validateReconciliationRequest, type ProjectSeedArtifactV3, type ReconciliationRequest, type ReconciliationRequestV1, type ReconciliationRequestV2, type ReconciliationRequestV3, type RoutingSeedArtifactV3 } from "../src/reconciliation.js";

function request(): ReconciliationRequestV1 {
  return {schemaVersion:1, recordType:"reconciliation-request", projectId:"p", checkoutId:"c", taskId:"t", fromVersion:"v1", toVersion:"v2", artifacts:[{path:"guide.md", ownership:"managed", baseline:null, incoming:contentOf(Buffer.from("hello\n"))}]};
}

test("request validation snapshots data and preserves missing versus empty", () => {
  const input = request();
  input.artifacts[0]!.baseline = contentOf(Buffer.alloc(0));
  const result = validateReconciliationRequest(input);
  assert.equal(result.valid, true);
  if (!result.valid) return;
  input.artifacts[0]!.incoming!.contentBase64 = "";
  assert.equal(result.value.artifacts[0]!.incoming!.contentBase64, "aGVsbG8K");
  assert.equal(result.value.artifacts[0]!.baseline!.contentBase64, "");
  assert.notEqual(result.value.artifacts[0]!.baseline, null);
});

test("changing accessors cannot substitute unvalidated content in returned records", () => {
  const input = request();
  let reads = 0;
  Object.defineProperty(input.artifacts[0]!.incoming, "contentBase64", {enumerable:true, get:() => ++reads === 1 ? "aGVsbG8K" : "YmFk"});
  const result = validateReconciliationRequest(input);
  assert.equal(result.valid, true);
  if (result.valid) assert.equal(result.value.artifacts[0]!.incoming!.contentBase64, "aGVsbG8K");
  assert.equal(reads, 1);
  assert.equal(validateReconciliationRequest({...request(), callback:() => {}}).valid, false);
});

test("unsupported versions, fields, hashes, and noncanonical base64 are rejected", () => {
  for (const change of [
    (v: ReconciliationRequest) => Object.assign(v, {schemaVersion:5}),
    (v: ReconciliationRequest) => Object.assign(v, {surprise:true}),
    (v: ReconciliationRequest) => { v.artifacts[0]!.incoming!.sha256 = "a".repeat(64); },
    (v: ReconciliationRequest) => { v.artifacts[0]!.incoming!.contentBase64 += "\n"; },
  ]) { const value = request(); change(value); assert.equal(validateReconciliationRequest(value).valid, false); }
});

test("artifact scope rejects internal storage, traversal, case aliases, and file-parent overlaps", () => {
  for (const path of [".thoth/local", ".THOTH/LOCAL", ".thoth/local/receipt.json", ".git/config", "x/.git/config", "../outside", "C:/outside", "a\\b"]) {
    const value = request(); value.artifacts[0]!.path = path;
    assert.equal(validateReconciliationRequest(value).valid, false, path);
  }
  for (const pair of [["a.md", "A.md"], ["dir", "dir/file.md"], ["dir/file.md", "dir"]]) {
    const value = request(); value.artifacts = pair.map(path => ({...value.artifacts[0]!, path}));
    assert.equal(validateReconciliationRequest(value).valid, false);
  }
});

test("per-file and aggregate budgets reject excessive input before filesystem work", () => {
  const value = request();
  value.artifacts[0]!.incoming = contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES + 1));
  assert.equal(validateReconciliationRequest(value).valid, false);
  value.artifacts = Array.from({length:9}, (_, i) => ({path:`file-${i}`, ownership:"managed", baseline:null, incoming:contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES))}));
  assert.equal(validateReconciliationRequest(value).valid, false);
});

test("record fingerprints ignore object key order but preserve null, empty, and scope", () => {
  assert.equal(digestRecord({a:1,b:2}), digestRecord({b:2,a:1}));
  assert.notEqual(digestRecord(null), digestRecord(""));
  assert.notEqual(digestRecord(request()), digestRecord({...request(), checkoutId:"another"}));
  const buffer = Buffer.from("first"); const content = contentOf(buffer); buffer.fill(0);
  assert.equal(Buffer.from(content.contentBase64, "base64").toString(), "first");
});

test("fingerprinting rejects non-JSON values instead of colliding with ordinary records", () => {
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  for (const value of [undefined, [undefined], new Date(), NaN, Infinity, BigInt(1), {a:undefined}, Array(1), cycle]) {
    assert.throws(() => canonicalJson(value));
  }
  assert.equal(canonicalJson({b:[null,"",0],a:true}), '{"a":true,"b":[null,"",0]}');
});

const routingBytes = () => contentOf(Buffer.from("<!-- thoth:routing:start -->\r\nUse Thoth.\r\n<!-- thoth:routing:end -->"));
function scopedRequest(state: "untracked" | "installed" | "removed" = "installed"): ReconciliationRequestV2 {
  return {
    ...request(), schemaVersion:2,
    artifacts:[{path:"AGENTS.md", ownership:"mixed", baseline:state === "untracked" ? null : routingBytes(), incoming:routingBytes(), routing:{formatVersion:1,state}}],
  };
}

test("version 2 accepts scoped routing states and whole-file artifacts without changing version 1 records", () => {
  const legacy = request(), legacyJson = JSON.stringify(legacy), legacyDigest = digestRecord(legacy);
  const checkedLegacy = validateReconciliationRequest(legacy);
  assert.equal(checkedLegacy.valid, true);
  if (checkedLegacy.valid) {
    assert.equal(JSON.stringify(checkedLegacy.value), legacyJson);
    assert.equal(digestRecord(checkedLegacy.value), legacyDigest);
    assert.equal(Object.hasOwn(checkedLegacy.value.artifacts[0]!, "routing"), false);
  }
  assert.equal(validateReconciliationRequest({...legacy, schemaVersion:2}).valid, true);
  for (const state of ["untracked", "installed", "removed"] as const) {
    const input = scopedRequest(state);
    input.artifacts.push(legacy.artifacts[0]!);
    const checked = validateReconciliationRequest(input);
    assert.equal(checked.valid, true, JSON.stringify(checked));
    if (checked.valid) assert.deepEqual(checked.value, input);
  }
});

test("routing operations require version 2 or later, mixed ownership, supported format, and exact descriptor fields", () => {
  const input = scopedRequest();
  assert.equal(validateReconciliationRequest({...input, schemaVersion:1}).valid, false);
  for (const ownership of ["managed", "project", "unknown"]) {
    assert.equal(validateReconciliationRequest({...input, artifacts:[{...input.artifacts[0], ownership}]}).valid, false);
  }
  for (const routing of [null, undefined, false, 0, "installed", [], {}, {formatVersion:2,state:"installed"}, {formatVersion:1,state:"unknown"}, {formatVersion:1}, {state:"installed"}, {formatVersion:1,state:"installed",wholeFile:true}]) {
    assert.equal(validateReconciliationRequest({...input, artifacts:[{...input.artifacts[0], routing}]}).valid, false, JSON.stringify(routing));
  }
});

test("routing state cannot erase a retained baseline or claim an untracked baseline", () => {
  const untracked = scopedRequest("untracked");
  untracked.artifacts[0]!.baseline = routingBytes();
  assert.equal(validateReconciliationRequest(untracked).valid, false);
  for (const state of ["installed", "removed"] as const) {
    const input = scopedRequest(state);
    input.artifacts[0]!.baseline = null;
    assert.equal(validateReconciliationRequest(input).valid, false, state);
  }
  const removal = scopedRequest(); removal.artifacts[0]!.incoming = null;
  assert.equal(validateReconciliationRequest(removal).valid, true);
});

test("routing descriptors and exact block bytes are detached and bound into fingerprints", () => {
  const input = scopedRequest(), before = digestRecord(input);
  const checked = validateReconciliationRequest(input);
  assert.equal(checked.valid, true);
  if (!checked.valid) return;
  input.artifacts[0]!.routing!.state = "removed";
  input.artifacts[0]!.baseline!.contentBase64 = "";
  assert.equal(checked.value.artifacts[0]!.routing!.state, "installed");
  assert.deepEqual(checked.value.artifacts[0]!.baseline, routingBytes());
  assert.equal(digestRecord(checked.value), before);
  assert.notEqual(before, digestRecord(scopedRequest("removed")));
  assert.notEqual(digestRecord({...request(),schemaVersion:2}), digestRecord(request()));
});

test("scoped and whole-file operations share collision and reserved-path rules", () => {
  for (const path of [".git/config", ".thoth/local", ".thoth/local/state.json", "../AGENTS.md"]) {
    const input = scopedRequest(); input.artifacts[0]!.path = path;
    assert.equal(validateReconciliationRequest(input).valid, false, path);
  }
  for (const path of ["AGENTS.md", "agents.md", "AGENTS.md/nested"]) {
    const input = scopedRequest(); input.artifacts.push({...request().artifacts[0]!, path});
    assert.equal(validateReconciliationRequest(input).valid, false, path);
  }
  const sparse = scopedRequest(); sparse.artifacts = Array(1);
  assert.equal(validateReconciliationRequest(sparse).valid, false);
  const extended = scopedRequest(); Object.assign(extended.artifacts, {extra:true});
  assert.equal(validateReconciliationRequest(extended).valid, false);
});

test("scoped requests retain byte and digest limits without interpreting marker bodies", () => {
  const input = scopedRequest();
  // Marker grammar belongs to the consumer; this validator binds exact bytes only.
  input.artifacts[0]!.baseline = contentOf(Buffer.alloc(0));
  assert.equal(validateReconciliationRequest(input).valid, true);
  input.artifacts[0]!.baseline = contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES + 1));
  assert.equal(validateReconciliationRequest(input).valid, false);
  input.artifacts[0]!.baseline = routingBytes(); input.artifacts[0]!.baseline!.sha256 = "a".repeat(64);
  assert.equal(validateReconciliationRequest(input).valid, false);
  input.artifacts = Array.from({length:5}, (_, i) => ({path:`rules-${i}.md`, ownership:"mixed", baseline:contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES)), incoming:contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES)), routing:{formatVersion:1,state:"installed"}}));
  assert.equal(validateReconciliationRequest(input).valid, false);
  input.artifacts.pop();
  assert.equal(validateReconciliationRequest(input).valid, true);
});

function projectSeed(state: "new" | "retained" = "new"): ProjectSeedArtifactV3 {
  return {path:"PROJECT.md", ownership:"project", baseline:null, incoming:contentOf(Buffer.from("Reviewed project intent.\n")), seed:{formatVersion:1,state}};
}
function routingSeed(): RoutingSeedArtifactV3 {
  return {path:"AGENTS.md", ownership:"mixed", baseline:null, incoming:routingBytes(), routing:{formatVersion:1,state:"untracked"}, seed:{formatVersion:1,projectContent:contentOf(Buffer.from("Project instructions.\r\n"))}};
}
function seededRequest(): ReconciliationRequestV3 {
  return {...request(), schemaVersion:3, artifacts:[projectSeed(), routingSeed()]};
}

test("version 3 accepts project and routing seeds alongside prior operation shapes", () => {
  const input = seededRequest();
  input.artifacts.push({...projectSeed("retained"), path:"DESIGN.md"}, request().artifacts[0]!, {...scopedRequest().artifacts[0]!, path:"nested/AGENTS.md"});
  const checked = validateReconciliationRequest(input);
  assert.equal(checked.valid, true, JSON.stringify(checked));
  if (checked.valid) assert.deepEqual(checked.value, input);
  assert.equal(validateReconciliationRequest({...request(),schemaVersion:3}).valid, true);
  assert.equal(validateReconciliationRequest({...scopedRequest(),schemaVersion:3}).valid, true);
});

test("older request versions reject seed fields while retaining exact records and fingerprints", () => {
  for (const input of [request(), scopedRequest()]) {
    const before = JSON.stringify(input), digest = digestRecord(input);
    const checked = validateReconciliationRequest(input);
    assert.equal(checked.valid, true);
    if (checked.valid) {
      assert.equal(JSON.stringify(checked.value), before);
      assert.equal(digestRecord(checked.value), digest);
      assert.equal(Object.hasOwn(checked.value.artifacts[0]!, "seed"), false);
    }
    for (const seed of [undefined, null, projectSeed().seed, routingSeed().seed]) {
      assert.equal(validateReconciliationRequest({...input,artifacts:[{...input.artifacts[0],seed}]}).valid, false);
    }
  }
  for (const schemaVersion of [1,2]) assert.equal(validateReconciliationRequest({...seededRequest(),schemaVersion}).valid, false);
});

test("seed operations require exact ownership, baseline, incoming, and descriptor fields", () => {
  const malformed = [
    {...projectSeed(),ownership:"managed"}, {...projectSeed(),ownership:"mixed"},
    {...projectSeed(),baseline:contentOf(Buffer.alloc(0))}, {...projectSeed(),incoming:null},
    {...projectSeed(),routing:{formatVersion:1,state:"untracked"}},
    {...projectSeed(),seed:{formatVersion:1,state:"new",projectContent:contentOf(Buffer.alloc(0))}},
    {...projectSeed(),seed:{formatVersion:2,state:"new"}}, {...projectSeed(),seed:{formatVersion:1,state:"installed"}},
    {...projectSeed(),seed:{formatVersion:1}}, {...projectSeed(),seed:{state:"new"}},
    {...projectSeed(),extra:true},
    {...routingSeed(),ownership:"project"}, {...routingSeed(),ownership:"managed"},
    {...routingSeed(),baseline:routingBytes()}, {...routingSeed(),incoming:null},
    {...routingSeed(),routing:{formatVersion:1,state:"installed"}},
    {...routingSeed(),routing:{formatVersion:1,state:"removed"}},
    {...routingSeed(),seed:{formatVersion:1}},
    {...routingSeed(),seed:{formatVersion:2,projectContent:contentOf(Buffer.alloc(0))}},
    {...routingSeed(),seed:{formatVersion:1,projectContent:contentOf(Buffer.alloc(0)),state:"new"}},
  ];
  for (const artifact of malformed) assert.equal(validateReconciliationRequest({...seededRequest(),artifacts:[artifact]}).valid, false, JSON.stringify(artifact));
});

test("malformed seed values and content return validation failures without throwing", () => {
  const primitives: unknown[] = [undefined,null,false,0,"new",[],{}];
  for (const seed of primitives) {
    for (const artifact of [projectSeed(),routingSeed()]) {
      assert.equal(validateReconciliationRequest({...seededRequest(),artifacts:[{...artifact,seed}]}).valid, false);
    }
  }
  for (const projectContent of [
    ...primitives,
    {...contentOf(Buffer.from("project")),sha256:"a".repeat(64)},
    {...contentOf(Buffer.from("project")),contentBase64:"cHJvamVjdA==\n"},
    {...contentOf(Buffer.alloc(0)),extra:true},
  ]) {
    assert.equal(validateReconciliationRequest({...seededRequest(),artifacts:[{...routingSeed(),seed:{formatVersion:1,projectContent}}]}).valid, false);
  }
  for (const incoming of primitives) {
    assert.equal(validateReconciliationRequest({...seededRequest(),artifacts:[{...projectSeed(),incoming}]}).valid, false);
  }
});

test("empty seed content remains distinct from absent content without interpreting routing markers", () => {
  const project = projectSeed(), combined = routingSeed();
  project.incoming = contentOf(Buffer.alloc(0));
  combined.incoming = contentOf(Buffer.alloc(0));
  combined.seed.projectContent = contentOf(Buffer.alloc(0));
  const checked = validateReconciliationRequest({...seededRequest(),artifacts:[project,combined]});
  assert.equal(checked.valid, true, JSON.stringify(checked));
});

test("seed metadata and project bytes are snapshotted and fingerprinted", () => {
  const project = projectSeed(), combined = routingSeed();
  const input: ReconciliationRequestV3 = {...seededRequest(),artifacts:[project,combined]};
  const before = digestRecord(input), checked = validateReconciliationRequest(input);
  assert.equal(checked.valid, true);
  if (!checked.valid) return;
  project.seed.state = "retained";
  combined.seed.projectContent.contentBase64 = "";
  assert.equal(digestRecord(checked.value), before);
  const changedState = seededRequest(); changedState.artifacts[0] = projectSeed("retained");
  assert.notEqual(digestRecord(changedState), before);
  const changedBytes = routingSeed(); changedBytes.seed.projectContent = contentOf(Buffer.from("Different project intent."));
  assert.notEqual(digestRecord({...seededRequest(),artifacts:[projectSeed(),changedBytes]}), before);
  const plain = projectSeed(); const {seed, ...withoutSeed} = plain;
  assert.notEqual(digestRecord(plain), digestRecord(withoutSeed));
});

test("seed project content shares the individual and aggregate byte budgets", () => {
  const combined = routingSeed();
  combined.seed.projectContent = contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES + 1));
  assert.equal(validateReconciliationRequest({...seededRequest(),artifacts:[combined]}).valid, false);
  const oneMiB = contentOf(Buffer.alloc(MAX_ARTIFACT_BYTES));
  const input: ReconciliationRequestV3 = {...seededRequest(),artifacts:Array.from({length:4}, (_, i) => ({...routingSeed(),path:`rules-${i}.md`,incoming:oneMiB,seed:{formatVersion:1,projectContent:oneMiB}}))};
  assert.equal(validateReconciliationRequest(input).valid, true);
  input.artifacts.push({...projectSeed(),incoming:contentOf(Buffer.from("x"))});
  const overflow = validateReconciliationRequest(input);
  assert.equal(overflow.valid, false);
  if (!overflow.valid) assert.ok(overflow.issues.some(issue => issue.path === "/artifacts" && issue.message.includes("8 MiB")));
  input.artifacts[4] = {...request().artifacts[0]!,baseline:contentOf(Buffer.from("x")),incoming:null};
  assert.equal(validateReconciliationRequest(input).valid, false);
});

test("seed operations retain collision, reserved path, and dense array restrictions", () => {
  for (const path of [".git/config", ".thoth/local", ".thoth/local/state.json", "../PROJECT.md"]) {
    assert.equal(validateReconciliationRequest({...seededRequest(),artifacts:[{...projectSeed(),path}]}).valid, false, path);
  }
  for (const path of ["PROJECT.md", "project.md", "PROJECT.md/nested"]) {
    const input = seededRequest(); input.artifacts.push({...request().artifacts[0]!,path});
    assert.equal(validateReconciliationRequest(input).valid, false, path);
  }
  const sparse = seededRequest(); sparse.artifacts = Array(1);
  assert.equal(validateReconciliationRequest(sparse).valid, false);
  const extended = seededRequest(); Object.assign(extended.artifacts,{extra:true});
  assert.equal(validateReconciliationRequest(extended).valid, false);
});
