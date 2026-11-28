import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  DesktopHistoryError, DESKTOP_HISTORY_BOUNDS,
  requireDesktopHistoryRequest, requireDesktopHistoryBundle, requireDesktopHistoryManifest,
  requireDesktopHistorySegment, requireDesktopHistoryArchive, assertDesktopHistoryRedacted,
  desktopHistoryDigest, desktopHistoryJson, desktopPolicyDigest, desktopNamespaceDigest,
  desktopSourceDescriptor, desktopObservationDigests, desktopCoverage, desktopScanGaps,
  type HistoryImportRequestV2, type DesktopVisibleBundleV1, type DesktopObservationV1,
  type HistoryManifestV2, type HistorySegmentV2, type DesktopTextField,
} from "../src/desktop-history.js";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const hash = (value: unknown): string => createHash("sha256").update(desktopHistoryJson(value)).digest("hex");
const field = (text: string): DesktopTextField => ({ text, truncated: null, redactedBy: [] });
const thread = { hostId: "host-a", threadId: "thread-a" };
const at = "2026-11-21T12:00:00.000Z";
function request(): HistoryImportRequestV2 {
  return { schemaVersion: 2, recordType: "history-import-request", archiveId: "archive-a", projectId: "ProjectA", checkoutId: "checkout-a", taskId: "task:desktop",
    source: { kind: "codex-desktop-read-thread", namespace: "explicit selected history", artifact: { kind: "desktop-bundle", path: "export/bundle.json", sha256: "a".repeat(64) } },
    redaction: { profile: "desktop-visible-v1", rules: [] } };
}
function bundle(): DesktopVisibleBundleV1 {
  return clone({ schemaVersion: 1, recordType: "desktop-visible-bundle", sourceInterface: "codex-app.read_thread",
    collector: { id: "thoth-desktop-visible-v1", version: 1 }, runtimeEvidence: null,
    selection: [{ kind: "root", thread }],
    scans: [{ thread, outcome: "page-exhausted", reason: null, pages: [{
      requested: { thread, cursor: null, turnLimit: 10, includeOutputs: true, maxOutputCharsPerItem: 20000 }, retrievedAt: at,
      response: { thread: { identity: thread, kind: "codex", cwd: field("D:/isolated/project"), createdAtSec: 1700000000, updatedAtSec: 1700000010 },
        page: { order: "newest_first", limit: 10, nextCursor: null, hasMore: false },
        turns: [{ id: "turn-a", status: "completed", startedAtSec: 1700000000, completedAtSec: 1700000001, durationMs: 1234,
          omitted: [{ category: "reasoning", count: 1 }], gaps: [], items: [
            { type: "agentMessage", id: "item-a", phase: "final", text: field("A retained explanation."), gaps: ["missing-item-time"] },
            { type: "commandExecution", id: "command-a", command: field("echo inert"), cwd: null, status: "completed", exitCode: 0,
              durationMs: 27, output: { text: "visible preview", truncated: true, redactedBy: [] }, gaps: ["missing-item-time"] },
          ] } ] }, omitted: [], gaps: [],
    }] }], filtering: { profile: "desktop-visible-v1", policyDigest: desktopPolicyDigest(request().redaction), ruleIds: [],
      prefilterIdentityDigest: "b".repeat(64), metadataRedacted: false, omitted: [] },
  } as DesktopVisibleBundleV1);
}
function archive(input = bundle()): { manifest: HistoryManifestV2; segments: HistorySegmentV2[] } {
  const source = desktopSourceDescriptor(input, { sha256: hash(input), byteCount: desktopHistoryJson(input).length }, "explicit selected history");
  const semantic: HistoryManifestV2["semantic"] = { domain: "thoth-history-import-v2", normalizer: "codex-desktop-visible-v1",
    archiveId: "archive-a", projectId: "ProjectA", checkoutId: "checkout-a", taskId: "task:desktop",
    namespaceDigest: desktopNamespaceDigest("explicit selected history"), declaredSourceDigest: "d".repeat(64), source,
    policy: { profile: "desktop-visible-v1", digest: input.filtering.policyDigest, ruleIds: input.filtering.ruleIds } };
  const importId = desktopHistoryDigest(semantic), observations: DesktopObservationV1[] = [];
  const add = (kind: DesktopObservationV1["kind"], payload: DesktopObservationV1["payload"], si: number, pi: number | null, ti: number | null, ii: number | null, turnId: string | null, itemId: string | null): void => {
    const base = { kind, payload, source: { artifactSha256: source.artifact.sha256, scan: si, page: pi, turn: ti, item: ii }, thread: input.scans[si]!.thread,
      turnId, itemId, observedAt: pi === null ? null : input.scans[si]!.pages[pi]!.retrievedAt, occurredAt: null,
      representation: "desktop-snapshot" as const };
    observations.push(clone({ ...base, ...desktopObservationDigests(semantic, base) }) as DesktopObservationV1);
  };
  input.scans.forEach((scan, si) => {
    scan.pages.forEach((page, pi) => {
      add("thread-snapshot", page.response.thread, si, pi, null, null, null, null);
      page.response.turns.forEach((turn, ti) => {
        const { items, ...head } = turn; add("turn-snapshot", head, si, pi, ti, null, turn.id, null);
        items.forEach((item, ii) => add("item-snapshot", item, si, pi, ti, ii, turn.id, item.id));
      });
    });
    if (scan.outcome !== "page-exhausted") add("collection-gap", { thread: scan.thread, outcome: scan.outcome, reason: scan.reason, gaps: desktopScanGaps(source.scans[si]!) }, si, null, null, null, null, null);
  });
  const segment: HistorySegmentV2 = { schemaVersion: 2, recordType: "history-segment", importId, index: 0, observations };
  return clone({ manifest: { schemaVersion: 2, recordType: "history-manifest", importId, archiveId: "archive-a", projectId: "ProjectA", importedAt: at, semantic,
    segments: [{ name: `history.${importId}.0000.json`, sha256: hash(segment), records: observations.length }], coverage: desktopCoverage(source, observations) }, segments: [segment] });
}
function reseal(value: ReturnType<typeof archive>): void {
  value.manifest.segments = value.segments.map((segment, index) => ({ name: `history.${value.manifest.importId}.${String(index).padStart(4, "0")}.json`, sha256: hash(segment), records: segment.observations.length }));
  value.manifest.coverage = desktopCoverage(value.manifest.semantic.source, value.segments.flatMap(segment => segment.observations));
}
const rejects = (fn: () => unknown): void => { assert.throws(fn, error => error instanceof DesktopHistoryError && error.message === "Invalid desktop history record."); };

test("desktop request and bundle snapshots preserve explicit time units and freeze caller state", () => {
  const r = request(), b = bundle(), parsedRequest = requireDesktopHistoryRequest(r), parsed = requireDesktopHistoryBundle(b, r);
  r.source.namespace = "later mutation"; b.scans[0]!.pages[0]!.response.turns[0]!.durationMs = 9;
  assert.equal(parsedRequest.source.namespace, "explicit selected history");
  assert.equal(parsed.scans[0]!.pages[0]!.response.turns[0]!.durationMs, 1234);
  assert.equal(parsed.scans[0]!.pages[0]!.response.turns[0]!.startedAtSec, 1700000000);
  assert(Object.isFrozen(parsed.scans[0]!.pages[0]!.response.turns));
  const valid = archive(); assert.equal(requireDesktopHistoryArchive(valid.manifest, valid.segments).manifest.coverage.complete, false);
  assert(valid.manifest.coverage.gaps.includes("source-output-truncated"));
  assert(valid.manifest.coverage.gaps.includes("user-input-not-exposed"));
  assert(valid.segments[0]!.observations.every(o => o.occurredAt === null));
});

test("strict V2 fields reject hidden payloads, unknown message visibility and forged completeness", () => {
  const bad = bundle() as unknown as Record<string, unknown>; bad.reasoning = "private canary"; rejects(() => requireDesktopHistoryBundle(bad));
  for (const phase of ["analysis", "unknown", null]) {
    const value = bundle(); (value.scans[0]!.pages[0]!.response.turns[0]!.items[0] as unknown as { phase: unknown }).phase = phase;
    rejects(() => requireDesktopHistoryBundle(value));
  }
  const a = archive(); (a.manifest.coverage as { complete: boolean }).complete = true; rejects(() => requireDesktopHistoryManifest(a.manifest));
  const v1 = request() as unknown as { schemaVersion: number }; v1.schemaVersion = 1; rejects(() => requireDesktopHistoryRequest(v1));
  const newline = request(); newline.projectId += "\n"; rejects(() => requireDesktopHistoryRequest(newline));
});

test("descriptor admission rejects accessors, cycles, sparse arrays and extreme depth before evaluation", () => {
  let calls = 0; const accessor = Object.defineProperty({}, "schemaVersion", { enumerable: true, get() { calls++; throw new Error("private"); } });
  rejects(() => requireDesktopHistoryRequest(accessor)); assert.equal(calls, 0);
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic; rejects(() => requireDesktopHistoryBundle(cyclic));
  let deep: unknown = null; for (let i = 0; i < 10000; i++) deep = { nested: deep };
  rejects(() => requireDesktopHistoryBundle(deep));
  const sparse = bundle(); delete sparse.scans[0]; rejects(() => requireDesktopHistoryBundle(sparse));
  const custom = Object.create({ toJSON() { calls++; return {}; } }); rejects(() => requireDesktopHistoryRequest(custom)); assert.equal(calls, 0);
  const valid = archive(); const segments = [...valid.segments];
  Object.defineProperty(segments, "0", { enumerable: true, get() { calls++; throw new Error("private segment getter"); } });
  rejects(() => requireDesktopHistoryArchive(valid.manifest, segments)); assert.equal(calls, 0);
  const sparseSegments = [...valid.segments]; delete sparseSegments[0]; rejects(() => requireDesktopHistoryArchive(valid.manifest, sparseSegments));
});

test("configured redaction is checked on decoded metadata and protected identities without diagnostic echoes", () => {
  const r = request(); r.redaction.rules = [{ ruleId: "secret", literal: 'private"value' }];
  const b = bundle(); b.filtering.ruleIds = ["secret"]; b.filtering.policyDigest = desktopPolicyDigest(r.redaction);
  b.runtimeEvidence = { name: 'private"value', version: null, sourceRevision: null };
  rejects(() => requireDesktopHistoryBundle(b, r));
  b.runtimeEvidence.name = "[REDACTED]"; b.filtering.metadataRedacted = true; requireDesktopHistoryBundle(b, r);
  b.scans[0]!.thread.threadId = 'private"value'; rejects(() => requireDesktopHistoryBundle(b, r));
  rejects(() => assertDesktopHistoryRedacted({ ['private"value']: "safe" }, r.redaction.rules));
  const overlap = request(); overlap.redaction.rules = [{ ruleId: "r", literal: "ProjectA" }]; rejects(() => requireDesktopHistoryRequest(overlap));
  const wrongPolicy = bundle(); rejects(() => requireDesktopHistoryBundle(wrongPolicy, r));
});

test("source pagination rejects thread substitution and missing continuation while retaining a valid interrupted prefix", () => {
  const partial = bundle(), page = partial.scans[0]!.pages[0]!;
  partial.scans[0]!.outcome = "interrupted"; partial.scans[0]!.reason = "collector-interrupted"; page.response.page.hasMore = true; page.response.page.nextCursor = "cursor-a";
  requireDesktopHistoryBundle(partial); const kept = archive(partial); requireDesktopHistoryArchive(kept.manifest, kept.segments);
  assert(kept.manifest.coverage.gaps.includes("partial-pagination"));
  const missing = clone(partial); missing.scans[0]!.pages.push(clone(page)); missing.scans[0]!.pages[1]!.requested.cursor = "skipped-cursor"; rejects(() => requireDesktopHistoryBundle(missing));
  const loop = clone(partial); loop.scans[0]!.pages.push(clone(page)); loop.scans[0]!.pages[1]!.requested.cursor = "cursor-a"; rejects(() => requireDesktopHistoryBundle(loop));
  const substitute = bundle(); substitute.scans[0]!.pages[0]!.response.thread.identity.threadId = "unselected"; rejects(() => requireDesktopHistoryBundle(substitute));
  const middle = bundle(); middle.scans[0]!.pages[0]!.requested.cursor = "unexplained"; rejects(() => requireDesktopHistoryBundle(middle));
});

test("approved child needs exact selected-parent relationship and retains unavailable coverage", () => {
  const b = bundle(), child = { hostId: thread.hostId, threadId: "child-a" };
  b.scans[0]!.pages[0]!.response.turns[0]!.items.push({ type: "subAgentActivity", id: "activity", kind: "started", agentThreadId: child.threadId, agentPath: null, gaps: ["missing-item-time"] });
  b.selection.push({ kind: "child", thread: child, parent: thread, relationship: { scan: 0, page: 0, turn: 0, item: 2 } });
  b.scans.push({ thread: child, outcome: "unavailable", reason: "permission-denied", pages: [] });
  const safe = clone(b); requireDesktopHistoryBundle(safe); const a = archive(safe); requireDesktopHistoryArchive(a.manifest, a.segments);
  assert.equal(a.manifest.coverage.selectedThreads, 2); assert.equal(a.manifest.coverage.observedThreads, 1);
  const forged = clone(safe); (forged.selection[1] as Extract<typeof forged.selection[number], { kind: "child" }>).relationship.item = 0; rejects(() => requireDesktopHistoryBundle(forged));
  const crossHost = clone(safe); crossHost.selection[1]!.thread.hostId = "other-host"; rejects(() => requireDesktopHistoryBundle(crossHost));
});

test("resealed archive tampering cannot move native identities between coordinates or hide missing snapshots", () => {
  const moved = archive(), o = moved.segments[0]!.observations[2]!;
  o.turnId = "other-turn"; Object.assign(o, desktopObservationDigests(moved.manifest.semantic, o)); reseal(moved);
  requireDesktopHistorySegment(moved.segments[0], moved.manifest, 0); // Parent binding is a complete-import check.
  rejects(() => requireDesktopHistoryArchive(moved.manifest, moved.segments));
  const mismatch = archive(), item = mismatch.segments[0]!.observations[2]!;
  if (item.kind === "item-snapshot") item.payload.id = "other-item";
  Object.assign(item, desktopObservationDigests(mismatch.manifest.semantic, item)); reseal(mismatch);
  rejects(() => requireDesktopHistoryArchive(mismatch.manifest, mismatch.segments));
  const hole = archive(); hole.segments[0]!.observations.splice(1, 1); reseal(hole); rejects(() => requireDesktopHistoryArchive(hole.manifest, hole.segments));
  const changed = archive(); changed.segments[0]!.observations[0]!.retainedSha256 = "e".repeat(64); rejects(() => requireDesktopHistoryArchive(changed.manifest, changed.segments));
  const count = archive(); count.manifest.coverage.observedThreads = 0; rejects(() => requireDesktopHistoryArchive(count.manifest, count.segments));
});

test("equivalent rereads retain source observations and completed conflicts are not last-write-wins", () => {
  const b = bundle(); b.scans.push(clone(b.scans[0]!));
  const equivalent = archive(b); requireDesktopHistoryArchive(equivalent.manifest, equivalent.segments);
  assert.equal(equivalent.manifest.coverage.equivalentDuplicates, 4); assert.equal(equivalent.manifest.coverage.conflictingEntities, 0);
  const newer = b.scans[1]!.pages[0]!; newer.retrievedAt = "2026-11-21T12:01:00.000Z";
  const item = newer.response.turns[0]!.items[0]!; if (item.type === "agentMessage") item.text.text = "A contradictory completed explanation.";
  const conflicting = archive(b); requireDesktopHistoryArchive(conflicting.manifest, conflicting.segments);
  assert.equal(conflicting.manifest.coverage.conflictingEntities, 1); assert(conflicting.manifest.coverage.gaps.includes("conflicting-revisions"));
  assert.equal(conflicting.segments[0]!.observations[2]!.entityDigest, conflicting.segments[0]!.observations[6]!.entityDigest);
  assert.notEqual(conflicting.segments[0]!.observations[2]!.id, conflicting.segments[0]!.observations[6]!.id);
  assert.notEqual(conflicting.manifest.importId, equivalent.manifest.importId);
  const relocated = request(); relocated.source.artifact.path = "other/bundle.json"; requireDesktopHistoryRequest(relocated);
  assert.equal(desktopNamespaceDigest(request().source.namespace), desktopNamespaceDigest(relocated.source.namespace));
});

test("unsupported time units, oversized supplied text and false output requests refuse", () => {
  for (const invalid of [-1, 1.5, Number.MAX_SAFE_INTEGER, Infinity]) {
    const b = bundle(); b.scans[0]!.pages[0]!.response.turns[0]!.startedAtSec = invalid; rejects(() => requireDesktopHistoryBundle(b));
  }
  const reversed = bundle(); reversed.scans[0]!.pages[0]!.response.turns[0]!.completedAtSec = 1; rejects(() => requireDesktopHistoryBundle(reversed));
  const oversized = bundle(), item = oversized.scans[0]!.pages[0]!.response.turns[0]!.items[0]!;
  if (item.type === "agentMessage") item.text.text = "x".repeat(DESKTOP_HISTORY_BOUNDS.textBytes + 1);
  rejects(() => requireDesktopHistoryBundle(oversized));
  const outputs = bundle(); outputs.scans[0]!.pages[0]!.requested.includeOutputs = false; outputs.scans[0]!.pages[0]!.gaps.push("outputs-not-requested"); rejects(() => requireDesktopHistoryBundle(outputs));
});
