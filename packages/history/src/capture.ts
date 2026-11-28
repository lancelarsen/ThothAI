import { CAPTURE_BOUNDS, captureCheck, captureDigest, captureId, captureIdentity, captureKey, requireCaptureTerminal, parseCapture,
  type CaptureTerminalV2, type LiveObservationV2, type CaptureJson } from "../../contracts/src/capture.js";
import { openCaptureStore, type CaptureArchiveIdentity, type CaptureCheckpoint } from "./capture-store.js";
import { captureCatalog, type AcceptedCapture } from "./capture-catalog.js";

export const CAPTURE_LIMITATIONS = Object.freeze([
  "Selected owned app-server connection only; no automatic Desktop or complete project-history capture.",
  "Only accepted immutable commits are visible. Unaccepted stages and segments are preserved without payload adoption.",
  "Streaming, reasoning, authentication, configuration, attachments and unsupported bodies are omitted. Configured literal redaction is not general secret discovery.",
  "Outgoing intent is not server acceptance; acceptance is not task completion. Unknown child input and uncommitted loss remain explicit.",
  "Curated learning removal and detach do not erase this separate archive. No expiry, archive deletion or power-loss durability claim.",
]);
export interface CaptureReadIdentity extends CaptureArchiveIdentity { captureId: string; cursor?: string; limit?: number }
function identity(input: CaptureArchiveIdentity & { captureId?: string; cursor?: string; limit?: number }) {
  captureCheck(input !== null && typeof input === "object", "capture-identity");
  const value = { projectId: input.projectId, archiveId: input.archiveId, captureId: input.captureId, cursor: input.cursor, limit: input.limit ?? 50 };
  captureIdentity(value.projectId); captureId(value.archiveId); if (value.captureId !== undefined) captureId(value.captureId);
  captureCheck(Number.isSafeInteger(value.limit) && value.limit >= 1 && value.limit <= 100, "capture-page-bound");
  captureCheck(value.cursor === undefined || typeof value.cursor === "string" && value.cursor.length <= 150, "capture-cursor"); return Object.freeze(value);
}
function page<T>(entries: T[], limit: number, cursor: string | undefined, snapshot: string) {
  let start = 0;
  if (cursor !== undefined) { const match = /^([a-f0-9]{64}):([0-9]{1,8})$/u.exec(cursor); captureCheck(match && match[0] === cursor && match[1] === snapshot, "capture-snapshot-changed"); start = Number(match[2]); captureCheck(start <= entries.length, "capture-cursor"); }
  const end = Math.min(entries.length, start + limit); return { entries: entries.slice(start, end), total: entries.length, hasMore: end < entries.length, nextCursor: end < entries.length ? `${snapshot}:${end}` : null, snapshotDigest: snapshot };
}
export function captureSummary(state: AcceptedCapture) {
  const threads = new Set<string>(), userThreads = new Set<string>(), openTurns = new Set<string>(), terminalTurns = new Set<string>();
  for (const o of state.observations) {
    if (o.threadId) threads.add(o.threadId);
    if (o.threadId && o.payload.itemType === "userMessage" && o.eventType === "item/completed") userThreads.add(o.threadId);
    if (o.threadId && o.turnId) { const key = captureDigest([o.threadId, o.turnId]); if (!terminalTurns.has(key) && (o.eventType === "turn/started" || o.eventType === "request/accepted" && o.payload.method === "turn/start")) openTurns.add(key); if (o.eventType === "turn/completed") { terminalTurns.add(key); openTurns.delete(key); } }
  }
  return { captureId: state.header.captureId, sourceKind: "captured" as const, status: state.terminal ? "closed" : "open-or-interrupted", openedAt: state.header.openedAt,
    terminal: state.terminal, acceptedHeadSha256: state.headSha256, throughSequence: state.throughSequence,
    coverage: { ...(state.commits.at(-1)?.coverage ?? { countsByClass: { incoming: 0, outgoing: 0, recorder: 0 }, omittedByReason: {}, redacted: 0, complete: false }),
      knownThreads: threads.size, openTurns: openTurns.size, threadsWithoutObservedUserMessage: [...threads].filter(id => !userThreads.has(id)).length,
      unacceptedObjects: state.pending.length, sourceProfile: state.header.policy.profile, automaticDesktopCapture: false },
    retainedObjects: state.pending, bounds: CAPTURE_BOUNDS, limitations: CAPTURE_LIMITATIONS };
}
export async function captureStatus(storageRoot: string, input: CaptureReadIdentity) {
  const request = identity(input); captureCheck(request.captureId !== undefined, "capture-identity");
  const store = await openCaptureStore(storageRoot, request, { captureId: request.captureId });
  try {
    await store.begin(); const catalog = await captureCatalog(store), state = catalog.captures.get(store.key);
    const lockExists = catalog.locks.includes(`capture-lock.${store.key}`), available = lockExists ? await store.ownerAvailable() : null;
    await store.verify();
    return { schemaVersion: 2, recordType: "history-capture-status", projectId: request.projectId, archiveId: request.archiveId,
      ...(state ? captureSummary(state) : { captureId: request.captureId, status: lockExists ? "admission-incomplete" : "missing", throughSequence: 0, limitations: CAPTURE_LIMITATIONS }),
      ownerLock: available === null ? "missing" : available ? "available" : "held", catalogDigest: catalog.catalogDigest, unresolvedObjects: catalog.pending.filter(name => name.includes(store.key)) };
  } finally { await store.close(); }
}
export async function recoverCapture(storageRoot: string, input: CaptureReadIdentity, options: { checkpoint?: CaptureCheckpoint } = {}) {
  const request = identity(input); captureCheck(request.captureId !== undefined, "capture-identity");
  const store = await openCaptureStore(storageRoot, request, { captureId: request.captureId, owner: true, createLock: false, ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}) });
  try {
    await store.begin(); const catalog = await captureCatalog(store), state = catalog.captures.get(store.key); captureCheck(state, "capture-header-missing");
    if (!state.terminal) {
      const terminal: CaptureTerminalV2 = { schemaVersion: 2, recordType: "history-capture-terminal", captureId: state.header.captureId, headerSha256: state.headerSha256,
        acceptedHeadSha256: state.headSha256, throughSequence: state.throughSequence, collector: "interrupted", transport: "unknown", task: "unknown",
        gaps: ["uncommitted-tail-unknown", "request-acceptance-unknown"], lossAfterSequence: state.throughSequence, lossEndKnown: false, closedAt: new Date().toISOString(), closureSource: "recovery" };
      requireCaptureTerminal(parseCapture(await store.closure(terminal)));
    }
    const final = (await captureCatalog(store)).captures.get(store.key)!; await store.verify();
    return { schemaVersion: 2, recordType: "history-capture-recovery", ...captureSummary(final), replayed: state.terminal !== null, payloadAdopted: false, modelRequestsSent: 0 };
  } finally { await store.close(); }
}
export async function listCapturedHistory(storageRoot: string, input: CaptureArchiveIdentity & { cursor?: string; limit?: number }) {
  const request = identity(input), store = await openCaptureStore(storageRoot, request);
  try { await store.begin(); const catalog = await captureCatalog(store); const entries = [...catalog.captures.values()].map(captureSummary).sort((a, b) => a.captureId.localeCompare(b.captureId, "en")); await store.verify();
    return { schemaVersion: 2, recordType: "history-capture-list", source: "captured", projectId: request.projectId, archiveId: request.archiveId,
      ...page(entries, request.limit, request.cursor, catalog.catalogDigest), unresolvedObjects: catalog.pending, retention: { entries: catalog.entries, bytes: catalog.totalBytes, expiry: "none" }, limitations: CAPTURE_LIMITATIONS };
  } finally { await store.close(); }
}
function capturedItems(observations: LiveObservationV2[]) {
  const groups = new Map<string, { threadId: string; turnId: string | null; itemId: string; revisions: { observationId: string; eventType: string; payload: Record<string, CaptureJson> }[] }>();
  for (const observation of observations) {
    if (!observation.threadId || !observation.itemId || !["item/started", "item/completed"].includes(observation.eventType)) continue;
    const key = captureDigest([observation.threadId, observation.turnId, observation.itemId]);
    const group = groups.get(key) ?? { threadId: observation.threadId, turnId: observation.turnId, itemId: observation.itemId, revisions: [] };
    group.revisions.push({ observationId: observation.id, eventType: observation.eventType, payload: observation.payload }); groups.set(key, group);
  }
  return [...groups.values()].map(group => { const completed = group.revisions.filter(value => value.eventType === "item/completed"), hashes = new Set(completed.map(value => captureDigest(value.payload)));
    return { ...group, status: hashes.size > 1 ? "conflict" : hashes.size === 1 ? "completed-visible-fields" : "incomplete", item: hashes.size === 1 ? completed[0]!.payload : null }; });
}
export async function readCapturedHistory(storageRoot: string, input: CaptureReadIdentity & { view: "observations" | "items" | "coverage" }) {
  const request = identity(input), view = input.view; captureCheck(request.captureId !== undefined && ["observations", "items", "coverage"].includes(view), "capture-view");
  const store = await openCaptureStore(storageRoot, request, { captureId: request.captureId });
  try {
    await store.begin(); const catalog = await captureCatalog(store), state = catalog.captures.get(store.key); captureCheck(state, "capture-missing");
    // Cursor contains its accepted head. Later commits cannot move that page's snapshot.
    let head = state.headSha256, cursor = request.cursor;
    if (cursor !== undefined) { const match = /^([a-f0-9]{64}|none)\.([a-f0-9]{64}:[0-9]{1,8})$/u.exec(cursor); captureCheck(match && match[0] === cursor, "capture-cursor"); head = match[1] === "none" ? null : match[1]!; cursor = match[2]; }
    const commitIndex = head === null ? -1 : state.commits.findIndex((_, index) => {
      const name = captureNameForRead(state.key, index); return contentHash(catalog.files.get(name)!) === head;
    });
    captureCheck(head === null || commitIndex >= 0, "capture-snapshot-missing");
    const through = commitIndex < 0 ? 0 : state.commits[commitIndex]!.throughSequence, observations = state.observations.filter(o => o.source.sequence <= through);
    const snapshotDigest = captureDigest({ header: state.headerSha256, head, view });
    const selectedState = { ...state, observations, commits: state.commits.slice(0, commitIndex + 1), headSha256: head, throughSequence: through };
    const entries: unknown[] = view === "observations" ? observations : view === "items" ? capturedItems(observations) : [{ ...captureSummary(selectedState).coverage, throughSequence: through }];
    const result = page(entries, request.limit, cursor, snapshotDigest); await store.verify();
    return { schemaVersion: 2, recordType: "history-capture-read", source: "captured", captureId: request.captureId, view, ...result,
      nextCursor: result.nextCursor === null ? null : `${head ?? "none"}.${result.nextCursor}`, throughCommit: head, throughSequence: through, newerData: head !== state.headSha256,
      unacceptedObjects: state.pending.length, limitations: CAPTURE_LIMITATIONS };
  } finally { await store.close(); }
}
// Keep hashing/name construction shared with committed-record validation.
import { contentOf } from "../../contracts/src/reconciliation.js";
import { captureName } from "../../contracts/src/capture.js";
const contentHash = (bytes: Buffer) => contentOf(bytes).sha256;
const captureNameForRead = (key: string, ordinal: number) => captureName(key, "commit", ordinal);
