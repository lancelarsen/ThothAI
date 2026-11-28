import { createHash } from "node:crypto";
import { validateProjectRelativePath } from "./index.js";
import { canonicalJson } from "./reconciliation.js";
import * as V from "./desktop-history-validation.js";
import {
  DESKTOP_HISTORY_BOUNDS as B, DESKTOP_GAP_CODES, DESKTOP_OMISSION_CODES,
  type HistoryImportRequestV2, type DesktopVisibleBundleV1, type DesktopSourceDescriptorV1,
  type HistoryManifestV2, type HistorySegmentV2, type DesktopObservationV1,
  type DesktopCoverage, type DesktopGapCode, type DesktopOmissionCount, type DesktopTextField,
} from "./desktop-history-types.js";
export * from "./desktop-history-types.js";
export { DesktopHistoryError } from "./desktop-history-validation.js";

export const desktopHistoryDigest = V.digest;
export const desktopHistoryJson = (value: unknown): Buffer => Buffer.from(canonicalJson(value) + "\n");
export const desktopNamespaceDigest = (namespace: string): string => V.digest({ domain: "thoth-desktop-namespace-v1", namespace });
export function desktopPolicyDigest(redaction: HistoryImportRequestV2["redaction"]): string {
  return V.digest({ domain: "thoth-desktop-policy-v1", profile: redaction.profile, rules: [...redaction.rules].sort((a, b) => a.ruleId.localeCompare(b.ruleId, "en")) });
}
const fileHash = (value: unknown): string => createHash("sha256").update(desktopHistoryJson(value)).digest("hex");
const manifestName = (id: string, index: number): string => `history.${id}.${String(index).padStart(4, "0")}.json`;

/** Strict admission before serialization; only fixed errors cross the public boundary. */
function parse<T>(input: unknown, bytes: number, validate: (value: T) => void): T {
  try { const value = V.snapshot<T>(input, bytes); validate(value); return value; }
  catch { throw new V.DesktopHistoryError(); }
}
function checkRequest(r: HistoryImportRequestV2): void {
  V.exact(r, ["schemaVersion", "recordType", "archiveId", "projectId", "checkoutId", "taskId", "source", "redaction"]);
  V.check(r.schemaVersion === 2 && r.recordType === "history-import-request");
  V.portableId(r.archiveId); [r.projectId, r.checkoutId, r.taskId].forEach(V.scopedId);
  V.exact(r.source, ["kind", "namespace", "artifact"]); V.check(r.source.kind === "codex-desktop-read-thread"); V.text(r.source.namespace, 256);
  V.exact(r.source.artifact, ["kind", "path", "sha256"]); V.check(r.source.artifact.kind === "desktop-bundle");
  V.text(r.source.artifact.path, 1024); V.check(validateProjectRelativePath(r.source.artifact.path).valid); V.hash(r.source.artifact.sha256);
  V.exact(r.redaction, ["profile", "rules"]); V.check(r.redaction.profile === "desktop-visible-v1"); V.list(r.redaction.rules, B.rules);
  for (const rule of r.redaction.rules) {
    V.exact(rule, ["ruleId", "literal"]); V.portableId(rule.ruleId); V.text(rule.literal, B.literalCharacters * 4);
    V.check(rule.literal.length <= B.literalCharacters);
  }
  V.ruleIds(r.redaction.rules.map(rule => rule.ruleId));
  for (const { literal } of r.redaction.rules) for (const protectedValue of [r.archiveId, r.projectId, r.checkoutId, r.taskId, ...r.redaction.rules.map(rule => rule.ruleId)]) V.check(!protectedValue.includes(literal));
}
export function requireDesktopHistoryRequest(input: unknown): HistoryImportRequestV2 { return parse(input, B.requestBytes, checkRequest); }

/** A final decoded string/key check, never a source-wide or arbitrary-secret claim. */
export function assertDesktopHistoryRedacted(value: unknown, rules: HistoryImportRequestV2["redaction"]["rules"]): void {
  try {
    const bounded = V.snapshot<unknown>(value, B.bundleBytes);
    const pending = [bounded];
    while (pending.length) {
      const entry = pending.pop();
      if (typeof entry === "string") V.check(rules.every(rule => !entry.includes(rule.literal)));
      else if (entry && typeof entry === "object") for (const [key, child] of Object.entries(entry)) { V.check(rules.every(rule => !key.includes(rule.literal))); pending.push(child); }
    }
  } catch { throw new V.DesktopHistoryError(); }
}

export function desktopSourceDescriptor(bundle: DesktopVisibleBundleV1, artifact: { sha256: string; byteCount: number }, namespace: string): DesktopSourceDescriptorV1 {
  return JSON.parse(canonicalJson({
    kind: "codex-desktop-read-thread", namespace, artifact: { kind: "desktop-bundle", ...artifact },
    runtimeEvidence: bundle.runtimeEvidence, selection: bundle.selection, filtering: bundle.filtering,
    scans: bundle.scans.map(scan => ({ thread: scan.thread, outcome: scan.outcome, reason: scan.reason,
      pages: scan.pages.map(page => ({ requested: page.requested, retrievedAt: page.retrievedAt,
        returnedThread: page.response.thread.identity, page: page.response.page,
        turnCount: page.response.turns.length, itemCounts: page.response.turns.map(turn => turn.items.length),
        omitted: page.omitted, gaps: page.gaps })) })),
  })) as DesktopSourceDescriptorV1;
}
function checkSource(source: DesktopSourceDescriptorV1): void {
  V.exact(source, ["kind", "namespace", "artifact", "runtimeEvidence", "selection", "scans", "filtering"]);
  V.check(source.kind === "codex-desktop-read-thread"); V.text(source.namespace, 256);
  V.exact(source.artifact, ["kind", "sha256", "byteCount"]); V.check(source.artifact.kind === "desktop-bundle"); V.hash(source.artifact.sha256); V.number(source.artifact.byteCount, B.bundleBytes); V.check(source.artifact.byteCount > 0);
  V.runtime(source.runtimeEvidence); V.selections(source.selection); V.filtering(source.filtering); V.list(source.scans, B.scans, 1);
  const selected = new Set(source.selection.map(value => V.threadKey(value.thread))), scanned = new Set<string>();
  let pages = 0, turns = 0, items = 0;
  for (const scan of source.scans) {
    V.exact(scan, ["thread", "outcome", "reason", "pages"]); V.thread(scan.thread);
    V.check(selected.has(V.threadKey(scan.thread))); scanned.add(V.threadKey(scan.thread)); V.list(scan.pages, B.pages);
    const cursors = new Set<string>(); let expectedCursor: string | null = null;
    for (let index = 0; index < scan.pages.length; index++) {
      const page = scan.pages[index]!;
      V.exact(page, ["requested", "retrievedAt", "returnedThread", "page", "turnCount", "itemCounts", "omitted", "gaps"]);
      V.requested(page.requested); V.pageInfo(page.page); V.time(page.retrievedAt); V.thread(page.returnedThread); V.omissions(page.omitted); V.gaps(page.gaps);
      V.check(V.same(page.requested.thread, scan.thread) && V.same(page.returnedThread, scan.thread));
      V.check(page.requested.cursor === expectedCursor && page.requested.turnLimit === page.page.limit);
      const key = canonicalJson(page.requested.cursor); V.check(!cursors.has(key)); cursors.add(key);
      if (page.page.nextCursor !== null) V.check(!cursors.has(canonicalJson(page.page.nextCursor)));
      V.check(index === scan.pages.length - 1 || page.page.hasMore); expectedCursor = page.page.nextCursor;
      V.number(page.turnCount, page.page.limit); V.list(page.itemCounts, B.turnsPerPage); V.check(page.itemCounts.length === page.turnCount);
      for (const count of page.itemCounts) { V.number(count, B.items); items += count; }
      if (page.retrievedAt === null) V.check(page.gaps.includes("missing-retrieval-time"));
      if (!page.requested.includeOutputs) V.check(page.gaps.includes("outputs-not-requested"));
      pages++; turns += page.turnCount;
    }
    V.scanOutcome(scan.outcome, scan.reason, scan.pages.length, scan.pages.at(-1)?.page.hasMore);
  }
  V.check(scanned.size === selected.size && pages <= B.pages && turns <= B.turns && items <= B.items);
  const gapCount = source.scans.filter(scan => scan.outcome !== "page-exhausted").length;
  V.check(pages + turns + items + gapCount <= B.observations);
}
function checkBundle(bundle: DesktopVisibleBundleV1): void {
  V.exact(bundle, ["schemaVersion", "recordType", "sourceInterface", "collector", "runtimeEvidence", "selection", "scans", "filtering"]);
  V.check(bundle.schemaVersion === 1 && bundle.recordType === "desktop-visible-bundle" && bundle.sourceInterface === "codex-app.read_thread");
  V.exact(bundle.collector, ["id", "version"]); V.check(bundle.collector.id === "thoth-desktop-visible-v1" && bundle.collector.version === 1);
  V.filtering(bundle.filtering); V.list(bundle.scans, B.scans, 1);
  for (const scan of bundle.scans) {
    V.exact(scan, ["thread", "outcome", "reason", "pages"]); V.list(scan.pages, B.pages);
    for (const page of scan.pages) {
      V.exact(page, ["requested", "retrievedAt", "response", "omitted", "gaps"]); V.exact(page.response, ["thread", "page", "turns"]);
      V.threadSnapshot(page.response.thread, bundle.filtering.ruleIds); V.list(page.response.turns, B.turnsPerPage);
      const turns = new Set<string>();
      for (const turn of page.response.turns) {
        V.exact(turn, ["id", "status", "startedAtSec", "completedAtSec", "durationMs", "items", "omitted", "gaps"]);
        const { items, ...head } = turn; V.turn(head); V.check(!turns.has(turn.id)); turns.add(turn.id); V.list(items, B.items);
        const ids = new Set<string>();
        for (const item of items) { V.item(item, bundle.filtering.ruleIds); V.check(!ids.has(item.id)); ids.add(item.id); if (!page.requested.includeOutputs && item.type === "commandExecution") V.check(item.output === null); }
      }
    }
  }
  const descriptor = desktopSourceDescriptor(bundle, { sha256: "0".repeat(64), byteCount: desktopHistoryJson(bundle).length }, "bundle-validation");
  checkSource(descriptor);
  for (const selected of bundle.selection) if (selected.kind === "child") {
    const loc = selected.relationship, scan = bundle.scans[loc.scan], item = scan?.pages[loc.page]?.response.turns[loc.turn]?.items[loc.item];
    V.check(scan && V.same(scan.thread, selected.parent) && item?.type === "subAgentActivity" && item.agentThreadId === selected.thread.threadId);
  }
}
export function requireDesktopHistoryBundle(input: unknown, request?: HistoryImportRequestV2): DesktopVisibleBundleV1 {
  return parse<DesktopVisibleBundleV1>(input, B.bundleBytes, bundle => {
    checkBundle(bundle);
    if (request) {
      const r = requireDesktopHistoryRequest(request);
      V.check(bundle.filtering.policyDigest === desktopPolicyDigest(r.redaction));
      V.check(V.same([...bundle.filtering.ruleIds].sort(), r.redaction.rules.map(rule => rule.ruleId).sort()));
      assertDesktopHistoryRedacted(bundle, r.redaction.rules);
    }
  });
}

type ObservationWithoutDigests = Omit<DesktopObservationV1, "id" | "entityDigest" | "revisionDigest" | "retainedSha256">;
export function desktopObservationDigests(semantic: HistoryManifestV2["semantic"], observation: ObservationWithoutDigests): Pick<DesktopObservationV1, "id" | "entityDigest" | "revisionDigest" | "retainedSha256"> {
  const { thread, turnId, itemId, kind, payload, source } = observation;
  const entityDigest = V.digest({ domain: "thoth-desktop-entity-v1", namespaceDigest: semantic.namespaceDigest, hostId: thread.hostId, threadId: thread.threadId, turnId, itemId, kind });
  return {
    entityDigest, revisionDigest: V.digest({ domain: "thoth-desktop-revision-v1", entityDigest, payload }), retainedSha256: V.digest(payload),
    id: V.digest({ domain: "thoth-desktop-observation-v1", importId: V.digest(semantic), artifactSha256: source.artifactSha256, scan: source.scan, page: source.page, turn: source.turn, item: source.item, kind }),
  };
}
function terminalRevision(observation: DesktopObservationV1): boolean {
  if (observation.kind === "turn-snapshot") return ["completed", "interrupted", "failed"].includes(observation.payload.status);
  if (observation.kind !== "item-snapshot") return false;
  const value = observation.payload;
  return value.type === "agentMessage" || value.type === "subAgentActivity" && value.kind === "completed" || value.type === "commandExecution" && ["completed", "failed", "declined"].includes(value.status);
}
function textFields(value: unknown): DesktopTextField[] {
  if (value === null || typeof value !== "object") return [];
  const obj = value as Record<string, unknown>;
  if (typeof obj.text === "string" && Array.isArray(obj.redactedBy) && "truncated" in obj) return [obj as unknown as DesktopTextField];
  return Object.values(obj).flatMap(textFields);
}
export function desktopScanGaps(scan: DesktopSourceDescriptorV1["scans"][number]): DesktopGapCode[] {
  if (scan.outcome === "unavailable") return ["unavailable-selected-thread"];
  if (scan.outcome === "interrupted") return ["collector-interrupted", "partial-pagination"];
  if (scan.outcome === "partial") return ["partial-pagination"];
  return [];
}
export function desktopCoverage(source: DesktopSourceDescriptorV1, observations: readonly DesktopObservationV1[]): DesktopCoverage {
  const gaps = new Set<DesktopGapCode>(["source-summary-only", "non-atomic-snapshot", "user-input-not-exposed"]);
  const omitted = new Map<string, number>(), entities = new Map<string, { revisions: Set<string>; terminal: Set<string>; count: number }>();
  const addOmitted = (counts: DesktopOmissionCount[]): void => { for (const count of counts) omitted.set(count.category, (omitted.get(count.category) ?? 0) + count.count); };
  addOmitted(source.filtering.omitted); let pages = 0, redacted = source.filtering.metadataRedacted;
  const threads = new Set<string>();
  for (const scan of source.scans) {
    desktopScanGaps(scan).forEach(gap => gaps.add(gap));
    for (const page of scan.pages) { pages++; threads.add(V.threadKey(scan.thread)); page.gaps.forEach(gap => gaps.add(gap)); addOmitted(page.omitted); }
  }
  for (const observation of observations) {
    const value = entities.get(observation.entityDigest) ?? { revisions: new Set<string>(), terminal: new Set<string>(), count: 0 };
    value.count++; value.revisions.add(observation.revisionDigest); if (terminalRevision(observation)) value.terminal.add(observation.revisionDigest); entities.set(observation.entityDigest, value);
    if (observation.kind !== "thread-snapshot") observation.payload.gaps.forEach(gap => gaps.add(gap));
    if (observation.kind === "turn-snapshot") addOmitted(observation.payload.omitted);
    const fields = textFields(observation.payload);
    for (const field of fields) {
      redacted ||= field.redactedBy.length > 0;
      if (field.truncated === null) gaps.add("source-completeness-unknown");
    }
    if (observation.kind === "item-snapshot") {
      const item = observation.payload;
      if (item.type === "agentMessage" && item.text.truncated) gaps.add("source-message-truncated");
      if (item.type === "commandExecution") {
        if (item.command?.truncated) gaps.add("source-command-truncated");
        if (item.output?.truncated) gaps.add("source-output-truncated");
      }
    }
  }
  const equivalentDuplicates = [...entities.values()].reduce((sum, value) => sum + value.count - value.revisions.size, 0);
  const conflictingEntities = [...entities.values()].filter(value => value.terminal.size > 1).length;
  if ([...entities.values()].some(value => value.count > 1)) gaps.add("overlapping-snapshot");
  if (conflictingEntities) gaps.add("conflicting-revisions");
  if (omitted.has("unsupported-item")) gaps.add("unsupported-item-omitted");
  if (omitted.has("unsupported-field")) gaps.add("unsupported-field-omitted");
  if (omitted.has("unverified-message-visibility")) gaps.add("message-visibility-unverified");
  return { sourceKind: "codex-desktop-read-thread", observations: observations.length, selectedThreads: source.selection.length,
    observedThreads: threads.size, pages, equivalentDuplicates, conflictingEntities,
    omitted: DESKTOP_OMISSION_CODES.filter(category => omitted.has(category)).map(category => ({ category, count: omitted.get(category)! })),
    gaps: DESKTOP_GAP_CODES.filter(gap => gaps.has(gap)), redacted, automaticCapture: false, complete: false };
}

function checkManifest(manifest: HistoryManifestV2): void {
  V.exact(manifest, ["schemaVersion", "recordType", "importId", "archiveId", "projectId", "importedAt", "semantic", "segments", "coverage"]);
  V.check(manifest.schemaVersion === 2 && manifest.recordType === "history-manifest"); V.hash(manifest.importId); V.portableId(manifest.archiveId); V.scopedId(manifest.projectId); V.time(manifest.importedAt, false);
  const s = manifest.semantic;
  V.exact(s, ["domain", "normalizer", "archiveId", "projectId", "checkoutId", "taskId", "namespaceDigest", "declaredSourceDigest", "source", "policy"]);
  V.check(s.domain === "thoth-history-import-v2" && s.normalizer === "codex-desktop-visible-v1" && s.archiveId === manifest.archiveId && s.projectId === manifest.projectId);
  [s.projectId, s.checkoutId, s.taskId].forEach(V.scopedId); V.hash(s.namespaceDigest); V.hash(s.declaredSourceDigest); checkSource(s.source);
  V.exact(s.policy, ["profile", "digest", "ruleIds"]); V.check(s.policy.profile === "desktop-visible-v1"); V.hash(s.policy.digest); V.ruleIds(s.policy.ruleIds);
  V.check(s.policy.digest === s.source.filtering.policyDigest && V.same([...s.policy.ruleIds].sort(), [...s.source.filtering.ruleIds].sort()));
  V.check(manifest.importId === V.digest(s)); V.list(manifest.segments, B.segments, 1);
  let records = 0;
  manifest.segments.forEach((segment, index) => { V.exact(segment, ["name", "sha256", "records"]); V.check(segment.name === manifestName(manifest.importId, index)); V.hash(segment.sha256); V.number(segment.records, B.observations); V.check(segment.records > 0); records += segment.records; });
  V.check(records > 0 && records <= B.observations);
  const coverage = manifest.coverage;
  V.exact(coverage, ["sourceKind", "observations", "selectedThreads", "observedThreads", "pages", "equivalentDuplicates", "conflictingEntities", "omitted", "gaps", "redacted", "automaticCapture", "complete"]);
  V.check(coverage.sourceKind === "codex-desktop-read-thread" && coverage.observations === records && typeof coverage.redacted === "boolean" && coverage.automaticCapture === false && coverage.complete === false);
  for (const value of [coverage.selectedThreads, coverage.observedThreads, coverage.pages, coverage.equivalentDuplicates, coverage.conflictingEntities]) V.number(value, B.observations);
  V.gaps(coverage.gaps); V.omissions(coverage.omitted);
  V.check(coverage.gaps.includes("source-summary-only") && coverage.gaps.includes("user-input-not-exposed") && coverage.gaps.includes("non-atomic-snapshot"));
}
export function requireDesktopHistoryManifest(input: unknown): HistoryManifestV2 { return parse(input, B.recordBytes, checkManifest); }

function checkObservation(observation: DesktopObservationV1, manifest: HistoryManifestV2): void {
  V.exact(observation, ["id", "entityDigest", "revisionDigest", "retainedSha256", "source", "thread", "turnId", "itemId", "observedAt", "occurredAt", "representation", "kind", "payload"]);
  V.check(desktopHistoryJson(observation).length <= B.observationBytes); [observation.id, observation.entityDigest, observation.revisionDigest, observation.retainedSha256].forEach(V.hash);
  V.thread(observation.thread); if (observation.turnId !== null) V.nativeId(observation.turnId); if (observation.itemId !== null) V.nativeId(observation.itemId);
  V.time(observation.observedAt); V.check(observation.occurredAt === null);
  const loc = observation.source; V.exact(loc, ["artifactSha256", "scan", "page", "turn", "item"]); V.hash(loc.artifactSha256); V.number(loc.scan, B.scans - 1);
  for (const value of [loc.page, loc.turn, loc.item]) if (value !== null) V.number(value, B.items);
  const source = manifest.semantic.source, scan = source.scans[loc.scan];
  V.check(loc.artifactSha256 === source.artifact.sha256 && scan && V.same(scan.thread, observation.thread));
  const rules = manifest.semantic.policy.ruleIds;
  if (observation.kind === "collection-gap") {
    V.check(loc.page === null && loc.turn === null && loc.item === null && observation.turnId === null && observation.itemId === null && observation.observedAt === null && scan.outcome !== "page-exhausted");
    V.exact(observation.payload, ["thread", "outcome", "reason", "gaps"]);
    V.check(V.same(observation.payload, { thread: scan.thread, outcome: scan.outcome, reason: scan.reason, gaps: desktopScanGaps(scan) }));
  } else {
    V.check(loc.page !== null); const page = scan.pages[loc.page]; V.check(page && observation.observedAt === page.retrievedAt);
    if (observation.kind === "thread-snapshot") {
      V.check(loc.turn === null && loc.item === null && observation.turnId === null && observation.itemId === null);
      V.threadSnapshot(observation.payload, rules); V.check(V.same(observation.payload.identity, observation.thread));
    } else {
      V.check(loc.turn !== null && loc.turn < page.turnCount && observation.turnId !== null);
      if (observation.kind === "turn-snapshot") {
        V.check(loc.item === null && observation.itemId === null); V.turn(observation.payload); V.check(observation.payload.id === observation.turnId);
      } else {
        V.check(observation.kind === "item-snapshot" && loc.item !== null && loc.item < page.itemCounts[loc.turn]! && observation.itemId !== null);
        V.item(observation.payload, rules); V.check(observation.payload.id === observation.itemId);
        if (!page.requested.includeOutputs && observation.payload.type === "commandExecution") V.check(observation.payload.output === null);
      }
    }
  }
  V.check(observation.representation === (V.payloadRedacted(observation.payload) ? "redacted-desktop-snapshot" : "desktop-snapshot"));
  const expected = desktopObservationDigests(manifest.semantic, observation);
  for (const key of ["id", "entityDigest", "revisionDigest", "retainedSha256"] as const) V.check(observation[key] === expected[key]);
}
export function requireDesktopHistorySegment(input: unknown, manifestInput: HistoryManifestV2, index: number): HistorySegmentV2 {
  const manifest = requireDesktopHistoryManifest(manifestInput);
  return parse<HistorySegmentV2>(input, B.recordBytes, segment => {
    V.exact(segment, ["schemaVersion", "recordType", "importId", "index", "observations"]);
    V.number(index, B.segments - 1); const member = manifest.segments[index];
    V.check(member && segment.schemaVersion === 2 && segment.recordType === "history-segment" && segment.importId === manifest.importId && segment.index === index);
    V.list(segment.observations, B.observations, 1); V.check(segment.observations.length === member.records && fileHash(segment) === member.sha256);
    segment.observations.forEach(observation => checkObservation(observation, manifest));
  });
}
/** Required before any read returns bodies: some scope/coordinate invariants span segment boundaries. */
export function requireDesktopHistoryArchive(manifestInput: unknown, segmentInputs: readonly unknown[]): { manifest: HistoryManifestV2; segments: readonly HistorySegmentV2[] } {
  try {
    const manifest = requireDesktopHistoryManifest(manifestInput);
    V.check(Array.isArray(segmentInputs) && Object.getPrototypeOf(segmentInputs) === Array.prototype);
    const length = Object.getOwnPropertyDescriptor(segmentInputs, "length");
    V.check(length && "value" in length && length.value === manifest.segments.length);
    const keys = Reflect.ownKeys(segmentInputs);
    V.check(keys.length === manifest.segments.length + 1 && keys.every(key => key === "length" || typeof key === "string" && /^(0|[1-9][0-9]*)$/u.test(key) && Number(key) < manifest.segments.length));
    const segments: HistorySegmentV2[] = [];
    for (let index = 0; index < manifest.segments.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(segmentInputs, String(index));
      V.check(descriptor && descriptor.enumerable && "value" in descriptor);
      segments.push(requireDesktopHistorySegment(descriptor.value, manifest, index));
    }
    const observations = segments.flatMap(segment => segment.observations), byLocation = new Map<string, DesktopObservationV1>();
    for (const observation of observations) {
      const { scan, page, turn, item } = observation.source, key = canonicalJson([scan, page, turn, item]);
      V.check(!byLocation.has(key)); byLocation.set(key, observation);
    }
    let expectedCount = 0;
    const source = manifest.semantic.source;
    source.scans.forEach((scan, si) => {
      if (scan.outcome !== "page-exhausted") { V.check(byLocation.get(canonicalJson([si, null, null, null]))?.kind === "collection-gap"); expectedCount++; }
      scan.pages.forEach((page, pi) => {
        V.check(byLocation.get(canonicalJson([si, pi, null, null]))?.kind === "thread-snapshot"); expectedCount++;
        const turnIds = new Set<string>();
        page.itemCounts.forEach((count, ti) => {
          const turn = byLocation.get(canonicalJson([si, pi, ti, null])); V.check(turn?.kind === "turn-snapshot" && !turnIds.has(turn.turnId!)); turnIds.add(turn.turnId!); expectedCount++;
          const itemIds = new Set<string>();
          for (let ii = 0; ii < count; ii++) {
            const item = byLocation.get(canonicalJson([si, pi, ti, ii]));
            V.check(item?.kind === "item-snapshot" && item.turnId === turn.turnId && !itemIds.has(item.itemId!)); itemIds.add(item.itemId!); expectedCount++;
          }
        });
      });
    });
    V.check(expectedCount === observations.length);
    for (const selected of source.selection) if (selected.kind === "child") {
      const loc = selected.relationship, item = byLocation.get(canonicalJson([loc.scan, loc.page, loc.turn, loc.item]));
      V.check(item?.kind === "item-snapshot" && V.same(item.thread, selected.parent) && item.payload.type === "subAgentActivity" && item.payload.agentThreadId === selected.thread.threadId);
    }
    V.check(V.same(desktopCoverage(source, observations), manifest.coverage));
    return Object.freeze({ manifest, segments: Object.freeze(segments) });
  } catch { throw new V.DesktopHistoryError(); }
}
