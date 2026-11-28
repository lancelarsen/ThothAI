import { createHash } from "node:crypto";
import {
  DESKTOP_HISTORY_BOUNDS, desktopHistoryDigest, desktopPolicyDigest,
  desktopNamespaceDigest, desktopObservationDigests, desktopSourceDescriptor,
  desktopCoverage, desktopScanGaps, requireDesktopHistoryRequest, requireDesktopHistoryBundle,
  type DesktopObservationV1, type DesktopVisibleBundleV1, type HistoryManifestV2,
} from "../../contracts/src/desktop-history.js";
import { assertHistoryRedacted, redactText } from "./normalize.js";

type DigestFields = "id" | "entityDigest" | "revisionDigest" | "retainedSha256";
type WithoutDigests<T> = T extends unknown ? Omit<T, DigestFields> : never;

function hasRedactedText(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasRedactedText);
  const object = value as Record<string, unknown>;
  return Array.isArray(object.redactedBy) && object.redactedBy.length > 0
    || Object.values(object).some(hasRedactedText);
}

/** Produces snapshots, never synthetic app-server started/completed events. */
export function desktopSnapshotObservations(
  semantic: HistoryManifestV2["semantic"], bundle: DesktopVisibleBundleV1,
): DesktopObservationV1[] {
  const observations: DesktopObservationV1[] = [];
  const append = (observation: WithoutDigests<DesktopObservationV1>) => {
    const complete = { ...observation, ...desktopObservationDigests(semantic, observation) } as DesktopObservationV1;
    observations.push(complete);
    if (observations.length > DESKTOP_HISTORY_BOUNDS.observations) throw new Error("Desktop observation bound exceeded.");
  };
  bundle.scans.forEach((scan, scanIndex) => {
    if (scan.outcome !== "page-exhausted") {
      append({
        kind: "collection-gap",
        source: { artifactSha256: semantic.source.artifact.sha256, scan: scanIndex, page: null, turn: null, item: null },
        thread: scan.thread, turnId: null, itemId: null,
        observedAt: null, occurredAt: null, representation: "desktop-snapshot",
        payload: {
          thread: scan.thread, outcome: scan.outcome, reason: scan.reason,
          gaps: desktopScanGaps(semantic.source.scans[scanIndex]!),
        },
      });
    }
    scan.pages.forEach((page, pageIndex) => {
      const base = {
        thread: scan.thread, observedAt: page.retrievedAt, occurredAt: null,
      } as const;
      const source = { artifactSha256: semantic.source.artifact.sha256, scan: scanIndex, page: pageIndex };
      const thread = page.response.thread;
      append({
        ...base, kind: "thread-snapshot", turnId: null, itemId: null,
        source: { ...source, turn: null, item: null }, payload: thread,
        representation: hasRedactedText(thread) ? "redacted-desktop-snapshot" : "desktop-snapshot",
      });
      page.response.turns.forEach((turn, turnIndex) => {
        const { items, ...payload } = turn;
        append({
          ...base, kind: "turn-snapshot", turnId: turn.id, itemId: null,
          source: { ...source, turn: turnIndex, item: null }, payload,
          representation: "desktop-snapshot",
        });
        items.forEach((item, itemIndex) => append({
          ...base, kind: "item-snapshot", turnId: turn.id, itemId: item.id,
          source: { ...source, turn: turnIndex, item: itemIndex }, payload: item,
          representation: hasRedactedText(item) ? "redacted-desktop-snapshot" : "desktop-snapshot",
        }));
      });
    });
  });
  return observations;
}

/** Validate an explicit projection before constructing any archive payload. No I/O. */
export function normalizeDesktopHistory(input: unknown, suppliedBytes: Buffer) {
  const request = requireDesktopHistoryRequest(input);
  if (suppliedBytes.length > DESKTOP_HISTORY_BOUNDS.bundleBytes
    || suppliedBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) {
    throw new Error("Desktop source size or encoding is unsupported.");
  }
  const sha256 = createHash("sha256").update(suppliedBytes).digest("hex");
  if (sha256 !== request.source.artifact.sha256) throw new Error("Desktop source digest differs.");
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(suppliedBytes)); }
  catch { throw new Error("Desktop source is not valid UTF-8 JSON."); }
  const bundle = requireDesktopHistoryBundle(parsed, request);
  const digest = desktopPolicyDigest(request.redaction);
  const ruleIds = request.redaction.rules.map(rule => rule.ruleId).sort();
  if (bundle.filtering.policyDigest !== digest
    || JSON.stringify([...bundle.filtering.ruleIds].sort()) !== JSON.stringify(ruleIds)) {
    throw new Error("Desktop source policy differs.");
  }
  assertHistoryRedacted(bundle, request.redaction.rules);
  const namespace = redactText(request.source.namespace, request.redaction.rules).text;
  const source = desktopSourceDescriptor(bundle, { sha256, byteCount: suppliedBytes.length }, namespace);
  source.filtering.metadataRedacted ||= namespace !== request.source.namespace;
  const semantic: HistoryManifestV2["semantic"] = {
    domain: "thoth-history-import-v2", normalizer: "codex-desktop-visible-v1",
    archiveId: request.archiveId, projectId: request.projectId,
    checkoutId: request.checkoutId, taskId: request.taskId,
    namespaceDigest: desktopNamespaceDigest(request.source.namespace),
    declaredSourceDigest: desktopHistoryDigest({
      domain: "thoth-desktop-declared-source-v1", namespace: request.source.namespace,
      prefilterIdentityDigest: bundle.filtering.prefilterIdentityDigest,
    }),
    source, policy: { profile: "desktop-visible-v1", digest, ruleIds },
  };
  const importId = desktopHistoryDigest(semantic);
  const observations = desktopSnapshotObservations(semantic, bundle);
  const coverage = desktopCoverage(source, observations);
  const result = { importId, semantic, observations, coverage };
  assertHistoryRedacted(result, request.redaction.rules);
  return result;
}
