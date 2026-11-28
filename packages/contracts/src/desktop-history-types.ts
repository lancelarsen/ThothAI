/** Desktop snapshot records are separate from the immutable V1 app-server format. */
export const DESKTOP_HISTORY_BOUNDS = Object.freeze({
  requestBytes: 128 * 1024, bundleBytes: 8 * 1024 * 1024,
  recordBytes: 512 * 1024, observationBytes: 256 * 1024,
  depth: 24, nodes: 100000, threads: 64, roots: 32, scans: 128,
  pages: 128, turnsPerPage: 10, turns: 1280, items: 8000,
  observations: 10000, segments: 32, textBytes: 64 * 1024,
  outputBytes: 128 * 1024, metadataBytes: 4096, identityBytes: 256,
  cursorBytes: 4096, rules: 32, literalCharacters: 2048,
});
export const DESKTOP_GAP_CODES = Object.freeze([
  "source-summary-only", "source-output-truncated", "source-command-truncated",
  "source-message-truncated", "source-completeness-unknown", "outputs-not-requested",
  "unsupported-item-omitted", "unsupported-field-omitted", "unsupported-status",
  "missing-retrieval-time", "missing-item-time", "partial-pagination",
  "unavailable-selected-thread", "collector-interrupted", "non-atomic-snapshot",
  "overlapping-snapshot", "conflicting-revisions", "user-input-not-exposed",
  "message-visibility-unverified",
] as const);
export type DesktopGapCode = typeof DESKTOP_GAP_CODES[number];
export const DESKTOP_OMISSION_CODES = Object.freeze([
  "reasoning", "hidden-instructions", "auth-config", "attachments",
  "unsupported-item", "unsupported-field", "unverified-message-visibility",
] as const);
export type DesktopOmissionCount = { category: typeof DESKTOP_OMISSION_CODES[number]; count: number };
export interface DesktopThreadRef { hostId: string; threadId: string }
export interface DesktopItemLocator { scan: number; page: number; turn: number; item: number }
export type DesktopSelection =
  | { kind: "root"; thread: DesktopThreadRef }
  | { kind: "child"; thread: DesktopThreadRef; parent: DesktopThreadRef; relationship: DesktopItemLocator };
export interface DesktopTextField { text: string; truncated: boolean | null; redactedBy: string[] }
export interface DesktopRuntimeEvidence { name: string; version: string | null; sourceRevision: string | null }
export interface DesktopRequestedPage {
  thread: DesktopThreadRef; cursor: string | null; turnLimit: number;
  includeOutputs: boolean; maxOutputCharsPerItem: number;
}
export interface DesktopPageInfo { order: "newest_first"; limit: number; nextCursor: string | null; hasMore: boolean }
export interface DesktopThreadSnapshot {
  identity: DesktopThreadRef; kind: "codex"; cwd: DesktopTextField | null;
  createdAtSec: number | null; updatedAtSec: number | null;
}
export type DesktopItemV1 =
  | { type: "agentMessage"; id: string; phase: "commentary" | "final"; text: DesktopTextField; gaps: DesktopGapCode[] }
  | { type: "commandExecution"; id: string; command: DesktopTextField | null; cwd: DesktopTextField | null;
      status: "inProgress" | "completed" | "failed" | "declined" | "unknown";
      exitCode: number | null; durationMs: number | null; output: DesktopTextField | null; gaps: DesktopGapCode[] }
  | { type: "subAgentActivity"; id: string; kind: "started" | "completed" | "unknown";
      agentThreadId: string; agentPath: DesktopTextField | null; gaps: DesktopGapCode[] };
export interface DesktopTurnSnapshot {
  id: string; status: "inProgress" | "completed" | "interrupted" | "failed" | "unknown";
  startedAtSec: number | null; completedAtSec: number | null; durationMs: number | null;
  omitted: DesktopOmissionCount[]; gaps: DesktopGapCode[];
}
export interface DesktopTurnV1 extends DesktopTurnSnapshot { items: DesktopItemV1[] }
export interface DesktopPageV1 {
  requested: DesktopRequestedPage; retrievedAt: string | null;
  response: { thread: DesktopThreadSnapshot; page: DesktopPageInfo; turns: DesktopTurnV1[] };
  omitted: DesktopOmissionCount[]; gaps: DesktopGapCode[];
}
export type DesktopScanOutcome = "page-exhausted" | "partial" | "unavailable" | "interrupted";
export type DesktopScanReason = null | "selection-limit" | "page-limit" | "host-unavailable" | "permission-denied" | "collector-interrupted";
export interface DesktopScanV1 { thread: DesktopThreadRef; outcome: DesktopScanOutcome; reason: DesktopScanReason; pages: DesktopPageV1[] }
export interface DesktopFiltering {
  profile: "desktop-visible-v1"; policyDigest: string; ruleIds: string[];
  prefilterIdentityDigest: string; metadataRedacted: boolean; omitted: DesktopOmissionCount[];
}
export interface DesktopVisibleBundleV1 {
  schemaVersion: 1; recordType: "desktop-visible-bundle"; sourceInterface: "codex-app.read_thread";
  collector: { id: "thoth-desktop-visible-v1"; version: 1 };
  runtimeEvidence: DesktopRuntimeEvidence | null; selection: DesktopSelection[];
  scans: DesktopScanV1[]; filtering: DesktopFiltering;
}
export interface HistoryImportRequestV2 {
  schemaVersion: 2; recordType: "history-import-request";
  archiveId: string; projectId: string; checkoutId: string; taskId: string;
  source: { kind: "codex-desktop-read-thread"; namespace: string;
    artifact: { kind: "desktop-bundle"; path: string; sha256: string } };
  redaction: { profile: "desktop-visible-v1"; rules: { ruleId: string; literal: string }[] };
}
export interface DesktopPageDescriptor {
  requested: DesktopRequestedPage; retrievedAt: string | null; returnedThread: DesktopThreadRef;
  page: DesktopPageInfo; turnCount: number; itemCounts: number[];
  omitted: DesktopOmissionCount[]; gaps: DesktopGapCode[];
}
export interface DesktopSourceDescriptorV1 {
  kind: "codex-desktop-read-thread"; namespace: string;
  artifact: { kind: "desktop-bundle"; sha256: string; byteCount: number };
  runtimeEvidence: DesktopRuntimeEvidence | null; selection: DesktopSelection[];
  scans: { thread: DesktopThreadRef; outcome: DesktopScanOutcome; reason: DesktopScanReason; pages: DesktopPageDescriptor[] }[];
  filtering: DesktopFiltering;
}
export interface DesktopObservationCommon {
  id: string; entityDigest: string; revisionDigest: string; retainedSha256: string;
  source: { artifactSha256: string; scan: number; page: number | null; turn: number | null; item: number | null };
  thread: DesktopThreadRef; turnId: string | null; itemId: string | null;
  observedAt: string | null; occurredAt: null;
  representation: "desktop-snapshot" | "redacted-desktop-snapshot";
}
export type DesktopObservationV1 = DesktopObservationCommon & (
  | { kind: "thread-snapshot"; payload: DesktopThreadSnapshot }
  | { kind: "turn-snapshot"; payload: DesktopTurnSnapshot }
  | { kind: "item-snapshot"; payload: DesktopItemV1 }
  | { kind: "collection-gap"; payload: { thread: DesktopThreadRef; outcome: DesktopScanOutcome; reason: DesktopScanReason; gaps: DesktopGapCode[] } }
);
export interface DesktopCoverage {
  sourceKind: "codex-desktop-read-thread"; observations: number; selectedThreads: number;
  observedThreads: number; pages: number; equivalentDuplicates: number; conflictingEntities: number;
  omitted: DesktopOmissionCount[]; gaps: DesktopGapCode[]; redacted: boolean;
  automaticCapture: false; complete: false;
}
export interface HistoryManifestV2 {
  schemaVersion: 2; recordType: "history-manifest";
  importId: string; archiveId: string; projectId: string; importedAt: string;
  semantic: {
    domain: "thoth-history-import-v2"; normalizer: "codex-desktop-visible-v1";
    archiveId: string; projectId: string; checkoutId: string; taskId: string;
    namespaceDigest: string; declaredSourceDigest: string; source: DesktopSourceDescriptorV1;
    policy: { profile: "desktop-visible-v1"; digest: string; ruleIds: string[] };
  };
  segments: { name: string; sha256: string; records: number }[];
  coverage: DesktopCoverage;
}
export interface HistorySegmentV2 {
  schemaVersion: 2; recordType: "history-segment"; importId: string; index: number;
  observations: DesktopObservationV1[];
}
