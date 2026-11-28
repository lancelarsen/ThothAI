import { contentOf } from "../../contracts/src/reconciliation.js";
import {
  HISTORY_BOUNDS, historyAssert, historyHash, historyJson, parseHistoryJson,
  requireHistoryRequest, requireHistoryManifest, requireHistorySegment,
  type HistoryImportRequestV1, type HistoryManifest, type HistoryObservation,
} from "../../contracts/src/history.js";
import {
  requireDesktopHistoryRequest, requireDesktopHistoryManifest, requireDesktopHistoryArchive,
  type HistoryImportRequestV2, type HistoryManifestV2, type HistorySegmentV2,
  type DesktopObservationV1,
} from "../../contracts/src/desktop-history.js";

export type VersionedHistoryRequest = HistoryImportRequestV1 | HistoryImportRequestV2;
export type VersionedHistoryManifest = HistoryManifest | HistoryManifestV2;

function version(value: unknown): unknown {
  historyAssert(value !== null && typeof value === "object" && !Array.isArray(value), "Expected history record.");
  const descriptor = Object.getOwnPropertyDescriptor(value, "schemaVersion");
  historyAssert(descriptor && "value" in descriptor, "History schema version is missing or unsupported.");
  return descriptor.value;
}
export function requireVersionedHistoryRequest(input: unknown): VersionedHistoryRequest {
  return version(input) === 2 ? requireDesktopHistoryRequest(input) : requireHistoryRequest(input);
}
export function requireVersionedHistoryManifest(input: unknown): VersionedHistoryManifest {
  return version(input) === 2 ? requireDesktopHistoryManifest(input) : requireHistoryManifest(input);
}

export type HistoryCommit =
  | { schemaVersion: 1; manifest: HistoryManifest; observations: HistoryObservation[] }
  | { schemaVersion: 2; manifest: HistoryManifestV2; observations: DesktopObservationV1[] };

/** Stored desktop data receives whole-import checks, including cross-segment relationships. */
export function decodeHistoryCommit(
  manifestBytes: Buffer, files: Map<string, Buffer>, identity: { projectId: string; archiveId: string },
): HistoryCommit {
  const manifest = requireVersionedHistoryManifest(parseHistoryJson(manifestBytes));
  historyAssert(manifest.projectId === identity.projectId && manifest.archiveId === identity.archiveId, "Foreign archive manifest.");
  const segments = manifest.segments.map(ref => {
    const bytes = files.get(ref.name);
    historyAssert(bytes && contentOf(bytes).sha256 === ref.sha256, "Committed archive segment is missing or changed.");
    return parseHistoryJson(bytes);
  });
  if (manifest.schemaVersion === 2) {
    const checked = requireDesktopHistoryArchive(manifest, segments);
    return { schemaVersion: 2, manifest: checked.manifest,
      observations: checked.segments.flatMap(segment => segment.observations) };
  }
  const observations = segments.flatMap((segment, index) => requireHistorySegment(segment, manifest, index).observations);
  historyAssert(new Set(observations.map(observation => observation.id)).size === observations.length,
    "Duplicate immutable archive observation identity.");
  return { schemaVersion: 1, manifest, observations };
}

/** Pending chunks are inventory only, never readable accepted history. */
export function requirePendingHistoryChunk(input: unknown): void {
  const schemaVersion = version(input);
  const value = input as Record<string, unknown>;
  historyAssert(value.recordType === "history-segment" && (schemaVersion === 1 || schemaVersion === 2),
    "Malformed uncommitted archive object.");
  if (schemaVersion === 2) {
    historyAssert(Object.keys(value).sort().join(",") === "importId,index,observations,recordType,schemaVersion",
      "Malformed uncommitted desktop archive object.");
    historyHash(value.importId);
    historyAssert(Number.isSafeInteger(value.index) && (value.index as number) >= 0
      && (value.index as number) < HISTORY_BOUNDS.segments && Array.isArray(value.observations)
      && value.observations.length <= HISTORY_BOUNDS.observations, "Malformed uncommitted desktop archive object.");
  }
}

export function desktopHistorySegments(importId: string, observations: DesktopObservationV1[]): HistorySegmentV2[] {
  const result: HistorySegmentV2[] = [];
  let current: HistorySegmentV2 = { schemaVersion: 2, recordType: "history-segment", importId, index: 0, observations: [] };
  for (const observation of observations) {
    if (historyJson({ ...current, observations: [...current.observations, observation] }).length > HISTORY_BOUNDS.segmentBytes) {
      historyAssert(current.observations.length > 0, "One retained observation exceeds 512 KiB; import refused.");
      result.push(current);
      current = { ...current, index: result.length, observations: [] };
    }
    current.observations.push(observation);
    historyAssert(historyJson(current).length <= HISTORY_BOUNDS.segmentBytes, "One retained observation exceeds 512 KiB; import refused.");
  }
  result.push(current);
  historyAssert(result.length <= HISTORY_BOUNDS.segments, "History import exceeds 32 immutable segments.");
  return result;
}

export function desktopHistoryItems(observations: readonly DesktopObservationV1[]) {
  const entities = new Map<string, Map<string, DesktopObservationV1[]>>();
  for (const observation of observations) {
    if (observation.kind !== "item-snapshot") continue;
    const revisions = entities.get(observation.entityDigest) ?? new Map<string, DesktopObservationV1[]>();
    const references = revisions.get(observation.revisionDigest) ?? [];
    references.push(observation); revisions.set(observation.revisionDigest, references);
    entities.set(observation.entityDigest, revisions);
  }
  return [...entities].map(([entityDigest, revisions]) => {
    const terminal = [...revisions.values()].filter(references => {
      const observation = references[0]!;
      if (observation.kind !== "item-snapshot") return false;
      return observation.payload.type === "agentMessage" ? true
        : observation.payload.type === "commandExecution" ? ["completed", "failed", "declined"].includes(observation.payload.status)
          : observation.payload.kind === "completed";
    });
    return { entityDigest, status: terminal.length > 1 ? "conflicting-revisions"
      : revisions.size > 1 ? "multiple-revisions" : "observed-snapshot",
      revisions: [...revisions].map(([revisionDigest, references]) => ({ revisionDigest,
        item: references[0]!.payload,
        observations: references.map(observation => ({ id: observation.id, source: observation.source, observedAt: observation.observedAt })),
      })) };
  });
}
