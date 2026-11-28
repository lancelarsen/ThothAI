import { captureCheck } from "../../contracts/src/capture.js";
import { listHistory } from "./index.js";
import { listCapturedHistory } from "./capture.js";

interface ListInput { projectId: string; archiveId: string; limit?: number; cursor?: string }
interface Position { digest: string; offset: number }
interface Cursor { v: 1; imported: Position; captured: Position }
interface Page { entries: unknown[]; total: number; snapshotDigest: string; limitations: readonly string[]; retention?: unknown; unresolvedObjects?: readonly string[] }
type Reader = (input: ListInput) => Promise<Page>;

function decode(cursor: string | undefined): Cursor | undefined {
  if (cursor === undefined) return undefined;
  captureCheck(cursor.length <= 512 && /^[A-Za-z0-9_-]+$/u.test(cursor), "history-list-cursor");
  let value: Cursor;
  try { value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Cursor; }
  catch { throw new Error("history-list-cursor"); }
  captureCheck(value !== null && typeof value === "object" && value.v === 1
    && Object.keys(value).sort().join() === "captured,imported,v", "history-list-cursor");
  for (const position of [value.imported, value.captured]) {
    captureCheck(position !== null && typeof position === "object" && Object.keys(position).sort().join() === "digest,offset"
      && typeof position.digest === "string" && /^[a-f0-9]{64}$/u.test(position.digest)
      && Number.isSafeInteger(position.offset) && position.offset >= 0 && position.offset <= 99999999, "history-list-cursor");
  }
  captureCheck(Buffer.from(JSON.stringify(value)).toString("base64url") === cursor, "history-list-cursor");
  return value;
}

/** Sequential readers retain separate snapshot identities; this is not one atomic archive view. */
export async function combineHistoryPages(input: ListInput, importedReader: Reader, capturedReader: Reader) {
  input = Object.freeze({ projectId: input.projectId, archiveId: input.archiveId,
    ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });
  const limit = input.limit ?? 50, previous = decode(input.cursor);
  captureCheck(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, "history-list-limit");
  const request = (position: Position | undefined, pageLimit: number): ListInput => ({ projectId: input.projectId, archiveId: input.archiveId, limit: pageLimit,
    ...(position ? { cursor: `${position.digest}:${position.offset}` } : {}) });
  const imported = await importedReader(request(previous?.imported, limit));
  const remaining = limit - imported.entries.length;
  // Read even when the first stream fills the page: validate both snapshot identities.
  const captured = await capturedReader(request(previous?.captured, Math.max(1, remaining)));
  if (previous) captureCheck(imported.snapshotDigest === previous.imported.digest && captured.snapshotDigest === previous.captured.digest, "history-list-snapshot-changed");
  const selected = captured.entries.slice(0, remaining);
  const next: Cursor = { v: 1, imported: { digest: imported.snapshotDigest, offset: (previous?.imported.offset ?? 0) + imported.entries.length },
    captured: { digest: captured.snapshotDigest, offset: (previous?.captured.offset ?? 0) + selected.length } };
  const hasMore = next.imported.offset < imported.total || next.captured.offset < captured.total;
  return { schemaVersion: 2, recordType: "history-list", source: "all", projectId: input.projectId, archiveId: input.archiveId,
    snapshotConsistency: "independent-sequential", order: "imported-then-captured",
    snapshots: { imported: imported.snapshotDigest, captured: captured.snapshotDigest },
    sourceState: {
      imported: { snapshotDigest: imported.snapshotDigest, retention: imported.retention ?? null },
      captured: { snapshotDigest: captured.snapshotDigest, retention: captured.retention ?? null, unresolvedObjects: captured.unresolvedObjects ?? [] },
    },
    entries: [...imported.entries.map(entry => ({ sourceKind: "imported", entry })), ...selected.map(entry => ({ sourceKind: "captured", entry }))],
    totals: { imported: imported.total, captured: captured.total }, total: imported.total + captured.total, hasMore,
    nextCursor: hasMore ? Buffer.from(JSON.stringify(next)).toString("base64url") : null,
    limitations: [...new Set([...imported.limitations, ...captured.limitations])],
  };
}

export async function listAllHistory(storageRoot: string, input: ListInput) {
  return combineHistoryPages(input, request => listHistory(storageRoot, request), request => listCapturedHistory(storageRoot, request));
}
