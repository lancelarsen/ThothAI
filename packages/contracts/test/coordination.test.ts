import assert from "node:assert/strict";
import test from "node:test";
import {
  COORDINATION_BOUNDS, CoordinationError, briefDigest, requireSpecialistResult, requireTaskBrief, snapshotDigest,
  type SpecialistResultV1, type TaskBriefV1,
} from "../src/coordination.js";
import type { EvidenceReferenceV1 } from "../src/index.js";

const hash = "a".repeat(64), changed = "b".repeat(64);
const inspection: EvidenceReferenceV1 = { evidenceId: "inspected-api", kind: "inspection",
  source: { kind: "project-file", path: "API.md", sha256: hash }, observedAt: "2026-11-21T12:00:00Z", summary: "Inspected the API boundary." };
function brief(): TaskBriefV1 {
  const files = [{ path: "API.md", sha256: hash }, { path: "src/main.ts", sha256: hash }];
  return { schemaVersion: 1, recordType: "task-brief", projectId: "project", checkoutId: "checkout", taskId: "task",
    objective: "Correct export formatting and verify the contract.", entry: { kind: "ordinary", procedure: "thoth-goal", mode: "execution", reported: true },
    snapshot: { digest: snapshotDigest(files), files }, authorityRefs: [inspection.source],
    acceptance: [{ id: "export-format", description: "Export preserves documented field values.", required: true, owner: "qa" }],
    dispatches: [{ dispatchId: "build", role: "developer", mode: "role-pass", objective: "Correct formatting.", readPaths: ["API.md", "src/main.ts"],
      writePaths: ["src/main.ts"], acceptanceIds: ["export-format"], dependsOnDispatchIds: [], requiredCapabilities: [], stopCondition: "Return implementation and check evidence." },
    { dispatchId: "review", role: "qa", mode: "independent-agent", objective: "Review the changed export.", readPaths: ["API.md", "src/main.ts"],
      writePaths: [], acceptanceIds: ["export-format"], dependsOnDispatchIds: ["build"], requiredCapabilities: [], stopCondition: "Return findings without editing." }],
    capabilityObservations: [], evidence: [structuredClone(inspection)] };
}
function result(): SpecialistResultV1 {
  const task = brief();
  return { schemaVersion: 1, recordType: "specialist-result", projectId: "project", checkoutId: "checkout", taskId: "task",
    dispatchId: "review", briefDigest: briefDigest(task), attemptId: "attempt-1", role: "qa", actualMode: "independent-agent", actualHostAgentId: null,
    status: "completed", summary: "Review finished; execution still needs confirmation.", reviewedSnapshot: task.snapshot, artifacts: [],
    evidence: [structuredClone(inspection)], findings: [], acceptance: [{ id: "export-format", status: "unknown", evidenceIds: [] }],
    unresolved: ["The command has not run."], proposedLearning: [], nextAction: "Run the relevant project check." };
}
function rejects(action: () => unknown, code?: string): void {
  assert.throws(action, (error: unknown) => error instanceof CoordinationError && (code === undefined || error.code === code));
}

test("brief and result snapshots are deeply immutable and detached from callers", () => {
  const input = brief(), saved = requireTaskBrief(input), first = briefDigest(saved);
  input.snapshot.files[0]!.sha256 = changed; input.dispatches[0]!.writePaths.push("other.ts");
  assert.equal(saved.snapshot.files[0]!.sha256, hash); assert.equal(briefDigest(saved), first);
  assert.ok(Object.isFrozen(saved)); assert.ok(Object.isFrozen(saved.snapshot.files)); assert.ok(Object.isFrozen(saved.dispatches[0]!.writePaths));
  const response = result(), accepted = requireSpecialistResult(response);
  response.evidence[0]!.summary = "Different assertion";
  assert.equal(accepted.evidence[0]!.summary, inspection.summary); assert.ok(Object.isFrozen(accepted.evidence[0]!.source));
});

test("snapshot identity is order independent and preserves absence versus empty-file hashes", () => {
  const files = brief().snapshot.files;
  assert.equal(snapshotDigest(files), snapshotDigest([...files].reverse()));
  assert.notEqual(snapshotDigest([{ path: "empty.txt", sha256: null }]), snapshotDigest([{ path: "empty.txt", sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" }]));
  const input = brief(); input.snapshot.files[0]!.sha256 = changed;
  rejects(() => requireTaskBrief(input), "coordination-snapshot-digest");
  const response = result(); response.reviewedSnapshot.digest = changed;
  rejects(() => requireSpecialistResult(response), "coordination-snapshot-digest");
});

test("snapshot and scope paths reject traversal, aliases, duplicates and impossible file ancestors", () => {
  for (const path of ["../outside", "C:/outside", "a\\b", "./a", "a//b", "a/../b"]) rejects(() => snapshotDigest([{ path, sha256: hash }]));
  for (const names of [["a", "a"], ["a", "A"], ["a", "a/b"], ["src/a.ts", "SRC/b.ts"]])
    rejects(() => snapshotDigest(names.map(path => ({ path, sha256: hash }))));
  const input = brief(); input.dispatches[1]!.readPaths = ["SRC/other.ts"];
  rejects(() => requireTaskBrief(input), "coordination-path-collision");
});

test("unreferenced IDs and duplicate membership cannot make a coherent dispatch", () => {
  const cases: ((input: TaskBriefV1) => void)[] = [
    b => b.acceptance.push(structuredClone(b.acceptance[0]!)), b => b.dispatches.push(structuredClone(b.dispatches[0]!)),
    b => b.dispatches[0]!.acceptanceIds.push("unknown"), b => b.dispatches[0]!.requiredCapabilities.push("unknown"),
    b => b.dispatches[0]!.dependsOnDispatchIds.push("unknown"), b => b.dispatches[0]!.dependsOnDispatchIds.push("build"),
    b => b.dispatches[0]!.acceptanceIds.push("export-format"), b => b.evidence.push(structuredClone(b.evidence[0]!)),
  ];
  for (const edit of cases) { const input = brief(); edit(input); rejects(() => requireTaskBrief(input)); }
});

test("dependency cycles reject and overlapping writers require a direct or transitive order", () => {
  const cyclic = brief(); cyclic.dispatches[0]!.dependsOnDispatchIds = ["review"];
  rejects(() => requireTaskBrief(cyclic), "coordination-dependency-cycle");
  const unordered = brief(); unordered.dispatches[1]!.writePaths = ["src"]; unordered.dispatches[1]!.dependsOnDispatchIds = [];
  rejects(() => requireTaskBrief(unordered), "coordination-unordered-writes");
  unordered.dispatches[1]!.dependsOnDispatchIds = ["build"]; assert.equal(requireTaskBrief(unordered).dispatches.length, 2);
  const transitive = brief(); transitive.dispatches.push({ ...structuredClone(transitive.dispatches[0]!), dispatchId: "integrate", dependsOnDispatchIds: ["review"] });
  assert.equal(requireTaskBrief(transitive).dispatches.length, 3);
});

test("dense bounded dependency graphs remain usable without exponential reachability", () => {
  const input = brief(); const original = input.dispatches[0]!;
  input.dispatches = Array.from({ length: COORDINATION_BOUNDS.dispatches }, (_, index) => ({ ...structuredClone(original),
    dispatchId: `dispatch-${index}`, dependsOnDispatchIds: Array.from({ length: index }, (_, prior) => `dispatch-${prior}`) }));
  assert.equal(requireTaskBrief(input).dispatches.length, COORDINATION_BOUNDS.dispatches);
});

test("planning, review and unknown host mode cannot assign application writes", () => {
  for (const mode of ["planning", "unknown"] as const) { const input = brief(); input.entry.mode = mode; rejects(() => requireTaskBrief(input), "coordination-readonly-writes"); }
  for (const procedure of ["thoth-plan", "thoth-review"] as const) { const input = brief(); input.entry.procedure = procedure; rejects(() => requireTaskBrief(input), "coordination-readonly-writes"); }
  const planned = brief(); planned.entry = { kind: "native-plan", procedure: "thoth-plan", mode: "planning", reported: true };
  planned.dispatches.forEach(dispatch => dispatch.writePaths = []); assert.equal(requireTaskBrief(planned).entry.reported, true);
  planned.entry.mode = "execution"; rejects(() => requireTaskBrief(planned), "coordination-entry-mode");
});

test("capability readiness requires linked evidence and exercised outcomes require execution evidence", () => {
  const input = brief(); input.capabilityObservations = [{ capabilityId: "project-check", availability: "unknown", configuration: "unknown", exercise: "not-run", evidenceIds: [], notes: "Not yet inspected." }];
  input.dispatches[0]!.requiredCapabilities = ["project-check"]; requireTaskBrief(input);
  input.capabilityObservations[0]!.availability = "available"; rejects(() => requireTaskBrief(input), "coordination-capability-evidence");
  input.evidence.push({ ...structuredClone(inspection), evidenceId: "user-claim", kind: "user-statement" });
  input.capabilityObservations[0]!.evidenceIds = ["user-claim"]; rejects(() => requireTaskBrief(input), "coordination-capability-evidence");
  input.capabilityObservations[0]!.evidenceIds = [inspection.evidenceId]; input.capabilityObservations[0]!.exercise = "passed";
  rejects(() => requireTaskBrief(input), "coordination-execution-evidence");
  input.evidence.push({ ...structuredClone(inspection), evidenceId: "executed", kind: "execution", outcome: "failed" });
  input.capabilityObservations[0]!.evidenceIds.push("executed"); rejects(() => requireTaskBrief(input), "coordination-execution-evidence");
  input.capabilityObservations[0]!.exercise = "failed"; requireTaskBrief(input);
});

test("results preserve uncertain execution and do not pretend a role pass has a child agent", () => {
  const input = result(); assert.equal(requireSpecialistResult(input).actualHostAgentId, null);
  input.actualMode = "role-pass"; input.actualHostAgentId = "claimed-child";
  rejects(() => requireSpecialistResult(input), "coordination-role-pass-id");
  input.actualMode = "independent-agent"; requireSpecialistResult(input);
  input.actualHostAgentId = "child\nforged"; rejects(() => requireSpecialistResult(input));
});

test("result assertions reference actual supplied evidence without converting uncertainty to success", () => {
  const input = result(); input.acceptance[0]!.status = "satisfied";
  rejects(() => requireSpecialistResult(input), "coordination-acceptance-evidence");
  input.acceptance[0]!.evidenceIds = ["missing"]; rejects(() => requireSpecialistResult(input), "coordination-evidence-reference");
  input.acceptance[0]!.evidenceIds = [inspection.evidenceId]; requireSpecialistResult(input);
  input.findings = [{ id: "issue", severity: "required", summary: "The boundary is inconsistent.", evidenceIds: [] }];
  rejects(() => requireSpecialistResult(input), "coordination-finding-evidence");
  input.findings[0]!.evidenceIds = [inspection.evidenceId]; requireSpecialistResult(input);
  input.findings.push(structuredClone(input.findings[0]!)); rejects(() => requireSpecialistResult(input), "coordination-duplicate-finding");
});

test("result evidence, changed paths and proposed learning have exact bounded shapes", () => {
  const input = result(); input.artifacts = [{ path: "src/main.ts", beforeSha256: hash, afterSha256: changed }];
  requireSpecialistResult(input); input.artifacts.push({ path: "SRC/second.ts", beforeSha256: null, afterSha256: hash });
  rejects(() => requireSpecialistResult(input), "coordination-path-collision");
  const learning = result(); learning.proposedLearning = [{ summary: "A candidate only.", evidenceIds: [] }];
  rejects(() => requireSpecialistResult(learning), "coordination-learning-evidence");
  learning.proposedLearning[0]!.evidenceIds = [inspection.evidenceId]; assert.equal(requireSpecialistResult(learning).proposedLearning.length, 1);
});

test("unknown versions, fields and malformed primitives are rejected predictably", () => {
  for (const invalid of [null, undefined, false, 1, "text", [], {}, NaN, Infinity, 1n, new Date()]) {
    rejects(() => requireTaskBrief(invalid)); rejects(() => requireSpecialistResult(invalid));
  }
  for (const [parse, fixture] of [[requireTaskBrief, brief], [requireSpecialistResult, result]] as const) {
    rejects(() => parse({ ...fixture(), schemaVersion: 2 }), "coordination-version");
    rejects(() => parse({ ...fixture(), approvalGranted: true }), "coordination-fields");
    const input = fixture() as unknown as Record<string, unknown>; delete input.taskId;
    rejects(() => parse(input), "coordination-fields");
  }
});

test("getters, cycles, hidden fields, sparse arrays and excessive nesting never become records", () => {
  let executed = false; const getter = { get schemaVersion() { executed = true; return 1; } };
  rejects(() => requireTaskBrief(getter), "coordination-json"); assert.equal(executed, false);
  const cycle: Record<string, unknown> = {}; cycle.self = cycle; rejects(() => requireTaskBrief(cycle), "coordination-json");
  const hidden = brief(); Object.defineProperty(hidden, "secret", { value: true, enumerable: false }); rejects(() => requireTaskBrief(hidden), "coordination-json");
  const symbolic = brief(); Object.defineProperty(symbolic, Symbol("secret"), { value: true }); rejects(() => requireTaskBrief(symbolic), "coordination-json");
  const sparse = brief(); sparse.dispatches = new Array(2); rejects(() => requireTaskBrief(sparse), "coordination-json");
  let deep: unknown = null; for (let i = 0; i <= COORDINATION_BOUNDS.depth; i++) deep = { child: deep };
  rejects(() => requireTaskBrief(deep), "coordination-json-bound");
});

test("record and collection limits reject oversized requests before semantic use", () => {
  const huge = brief(); huge.objective = "x".repeat(COORDINATION_BOUNDS.recordBytes + 1); rejects(() => requireTaskBrief(huge), "coordination-byte-bound");
  const many = brief(); many.acceptance = Array.from({ length: COORDINATION_BOUNDS.acceptance + 1 }, (_, i) => ({ ...many.acceptance[0]!, id: `criterion-${i}` }));
  rejects(() => requireTaskBrief(many), "coordination-array-bound");
  const oversized = result(); oversized.summary = "x".repeat(COORDINATION_BOUNDS.text + 1); rejects(() => requireSpecialistResult(oversized), "coordination-text");
});
