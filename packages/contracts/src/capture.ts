import { canonicalJson, digestRecord, contentOf } from "./reconciliation.js";

export const CAPTURE_BOUNDS = Object.freeze({ requestBytes: 128 * 1024, inputBytes: 64 * 1024, frameBytes: 256 * 1024,
  observationBytes: 128 * 1024, queueBytes: 1024 * 1024, queueFrames: 256, threads: 64, observations: 10000,
  objectBytes: 512 * 1024, segmentBytes: 256 * 1024, segmentObservations: 64, flushMs: 250, quarantineMs: 5000,
  durationMs: 30 * 60 * 1000, wireBytes: 64 * 1024 * 1024, catalogEntries: 1024, catalogBytes: 64 * 1024 * 1024,
  openCaptures: 8, closureEntries: 2, closureBytes: 128 * 1024 });
export const CAPTURE_GAPS = ["stream-content-omitted", "unsupported-event-omitted", "unsupported-item-content-omitted", "in-progress-content-omitted",
  "attachment-content-omitted", "command-preview-only", "tool-arguments-and-results-omitted", "nested-turn-items-omitted", "child-input-not-established",
  "out-of-scope", "scope-unresolved", "oversized-item", "uncommitted-tail-unknown", "transport-failed", "admission-lost", "storage-blocked",
  "duration-exceeded", "queue-exceeded", "user-interrupted", "unsupported-server-request", "request-acceptance-unknown", "connection-initialization-omitted",
  "late-foreign-scope", "conflicting-turn-completion"] as const;
export type CaptureGapCode = typeof CAPTURE_GAPS[number];
export type CaptureJson = string | number | boolean | null | CaptureJson[] | { [key: string]: CaptureJson };
export interface CaptureRequestV1 {
  schemaVersion: 1; recordType: "history-capture-request"; captureId: string; archiveId: string; projectId: string; checkoutId: string; taskId: string;
  source: { kind: "codex-app-server-live"; lineage: "root-only" | "observed-descendants" };
  execution: { mode: "new-root-one-turn"; sandbox: "read-only"; approvalPolicy: "never" };
  input: { kind: "text"; text: string };
  redaction: { profile: "completed-visible-v1"; rules: { ruleId: string; literal: string }[] };
}
export interface CaptureHeaderV2 {
  schemaVersion: 2; recordType: "history-capture"; captureId: string; connectionId: string; archiveId: string; projectId: string; checkoutId: string; taskId: string;
  archiveBindingSha256: string; rootIdentity: string; storageRootIdentity: string; vaultIdentity: string; installationDigest: string; revision: number;
  requestDigest: string; inputDigest: string; runtime: { version: string; executableSha256: string; launchPolicyDigest: string };
  policy: { profile: "completed-visible-v1"; digest: string; ruleIds: string[] }; lineage: CaptureRequestV1["source"]["lineage"];
  execution: CaptureRequestV1["execution"]; bounds: typeof CAPTURE_BOUNDS; openedAt: string; retention: "until-explicit-removal";
}
export interface LiveObservationV2 {
  schemaVersion: 2; id: string;
  source: { kind: "live"; captureId: string; connectionId: string; sequence: number; direction: "incoming" | "outgoing" | "recorder"; rpcId: number | null };
  receivedAt: string | null; observedAt: string; observedMonotonicNs: string | null; occurredAt: string | null; occurrenceSource: string | null;
  eventType: string; threadId: string | null; turnId: string | null; itemId: string | null;
  representation: "verbatim-fields" | "redacted-fields" | "omitted" | "control";
  payload: { [key: string]: CaptureJson }; retainedSha256: string; redactions: { ruleId: string; field: string }[]; gaps: CaptureGapCode[];
}
export interface CaptureCoverage { countsByClass: { incoming: number; outgoing: number; recorder: number }; omittedByReason: Partial<Record<CaptureGapCode, number>>; redacted: number; complete: false }
export interface CaptureSegmentV2 { schemaVersion: 2; recordType: "history-capture-segment"; captureId: string; ordinal: number; firstSequence: number; lastSequence: number; observations: LiveObservationV2[] }
export interface CaptureCommitV2 {
  schemaVersion: 2; recordType: "history-capture-commit"; captureId: string; ordinal: number; previousCommitSha256: string | null; headerSha256: string;
  segments: { ordinal: number; sha256: string; firstSequence: number; lastSequence: number }[]; throughSequence: number; coverage: CaptureCoverage; committedAt: string;
}
export interface CaptureTerminalV2 {
  schemaVersion: 2; recordType: "history-capture-terminal"; captureId: string; headerSha256: string; acceptedHeadSha256: string | null; throughSequence: number;
  collector: "closed" | "interrupted" | "storage-blocked" | "admission-lost"; transport: "closed" | "failed" | "unknown";
  task: "completed" | "failed" | "interrupted" | "unknown"; gaps: CaptureGapCode[]; lossAfterSequence: number | null; lossEndKnown: boolean;
  closedAt: string; closureSource: "owner" | "recovery";
}
export class CaptureError extends Error { constructor(readonly code: string) { super(code); } }
export function captureCheck(condition: unknown, code = "invalid-capture-record"): asserts condition { if (!condition) throw new CaptureError(code); }
type Obj = Record<string, unknown>;
export function captureKeys(value: unknown, keys: string[]): asserts value is Obj {
  captureCheck(value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join(",") === [...keys].sort().join(","));
}
export function captureText(value: unknown, max = 4096): asserts value is string {
  captureCheck(typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)
    && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value));
}
export function captureId(value: unknown): asserts value is string { captureCheck(typeof value === "string" && value.length <= 96 && /^[a-z0-9][a-z0-9._-]*$/u.test(value) && !/[\r\n]/u.test(value)); }
export function captureIdentity(value: unknown): asserts value is string { captureCheck(typeof value === "string" && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value) && !/[\r\n]/u.test(value)); }
export function captureHash(value: unknown): asserts value is string { captureCheck(typeof value === "string" && /^[a-f0-9]{64}$/u.test(value) && value.length === 64); }
export function captureTime(value: unknown, nullable = false): void { if (nullable && value === null) return; captureCheck(typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value); }
function integer(value: unknown, max: number, min = 0): asserts value is number { captureCheck(Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max); }
function choice(value: unknown, values: readonly string[]): void { captureCheck(typeof value === "string" && values.includes(value)); }
export const captureBytes = (value: unknown): Buffer => Buffer.from(canonicalJson(value) + "\n");
export const captureDigest = (value: unknown): string => digestRecord(value);
export const captureKey = (projectId: string, archiveId: string, id: string): string => captureDigest({ domain: "thoth-capture-v2", projectId, archiveId, captureId: id });
export function captureName(key: string, kind: "header" | "segment" | "commit" | "terminal", ordinal = 0): string {
  captureHash(key); integer(ordinal, CAPTURE_BOUNDS.observations);
  return `capture.${key}.${kind}${kind === "segment" || kind === "commit" ? `.${String(ordinal).padStart(5, "0")}` : ""}.json`;
}
export function parseCapture(bytes: Buffer): unknown {
  captureCheck(bytes.length <= CAPTURE_BOUNDS.objectBytes, "capture-object-bound");
  try { const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); boundedCaptureJson(value); captureCheck(captureBytes(value).equals(bytes)); return value; }
  catch { throw new CaptureError("invalid-capture-json"); }
}
function snapshot(input: unknown, bound: number): unknown {
  try { boundedCaptureJson(input); const bytes = captureBytes(input); captureCheck(bytes.length <= bound); return JSON.parse(bytes.toString("utf8")); }
  catch { throw new CaptureError("invalid-capture-input"); }
}
export function boundedCaptureJson(value: unknown): void {
  let nodes = 0; const ancestors = new Set<object>();
  function visit(current: unknown, depth: number): void {
    captureCheck(++nodes <= 24000 && depth <= 24, "capture-json-bound");
    if (current === null || typeof current === "boolean") return;
    if (typeof current === "number") { captureCheck(Number.isFinite(current)); return; }
    if (typeof current === "string") { captureCheck(current.length <= CAPTURE_BOUNDS.objectBytes); return; }
    captureCheck(typeof current === "object" && !ancestors.has(current));
    const prototype = Object.getPrototypeOf(current); captureCheck(Array.isArray(current) ? prototype === Array.prototype : prototype === Object.prototype || prototype === null);
    if (Array.isArray(current)) captureCheck(current.length <= 24000);
    ancestors.add(current);
    const keys = Reflect.ownKeys(current); captureCheck(keys.length <= 24000);
    for (const key of keys) {
      captureCheck(typeof key === "string" && key.length <= 4096); const descriptor = Object.getOwnPropertyDescriptor(current, key)!; captureCheck("value" in descriptor);
      if (Array.isArray(current) && key === "length") continue; captureCheck(descriptor.enumerable); visit(descriptor.value, depth + 1);
    }
    ancestors.delete(current);
  }
  visit(value, 0);
}
function freeze<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
export function requireCaptureRequest(input: unknown): CaptureRequestV1 {
  const value = snapshot(input, CAPTURE_BOUNDS.requestBytes);
  captureKeys(value, ["schemaVersion", "recordType", "captureId", "archiveId", "projectId", "checkoutId", "taskId", "source", "execution", "input", "redaction"]);
  captureCheck(value.schemaVersion === 1 && value.recordType === "history-capture-request"); captureId(value.captureId); captureId(value.archiveId);
  for (const field of ["projectId", "checkoutId", "taskId"]) captureIdentity(value[field]);
  captureKeys(value.source, ["kind", "lineage"]); captureCheck(value.source.kind === "codex-app-server-live"); choice(value.source.lineage, ["root-only", "observed-descendants"]);
  execution(value.execution); captureKeys(value.input, ["kind", "text"]); captureCheck(value.input.kind === "text"); captureText(value.input.text, CAPTURE_BOUNDS.inputBytes);
  captureCheck(Buffer.byteLength(value.input.text, "utf8") <= CAPTURE_BOUNDS.inputBytes);
  captureKeys(value.redaction, ["profile", "rules"]); captureCheck(value.redaction.profile === "completed-visible-v1" && Array.isArray(value.redaction.rules) && value.redaction.rules.length <= 32);
  const ids = new Set<string>();
  for (const rule of value.redaction.rules) { captureKeys(rule, ["ruleId", "literal"]); captureId(rule.ruleId); captureText(rule.literal, 4096); captureCheck(!ids.has(rule.ruleId)); ids.add(rule.ruleId); }
  return freeze(value as unknown as CaptureRequestV1);
}
function execution(value: unknown): void { captureKeys(value, ["mode", "sandbox", "approvalPolicy"]); captureCheck(value.mode === "new-root-one-turn" && value.sandbox === "read-only" && value.approvalPolicy === "never"); }
export function requireCaptureHeader(value: unknown): CaptureHeaderV2 {
  captureKeys(value, ["schemaVersion", "recordType", "captureId", "connectionId", "archiveId", "projectId", "checkoutId", "taskId", "archiveBindingSha256", "rootIdentity", "storageRootIdentity", "vaultIdentity", "installationDigest", "revision", "requestDigest", "inputDigest", "runtime", "policy", "lineage", "execution", "bounds", "openedAt", "retention"]);
  captureCheck(value.schemaVersion === 2 && value.recordType === "history-capture" && value.retention === "until-explicit-removal");
  captureId(value.captureId); captureId(value.archiveId); captureIdentity(value.connectionId);
  for (const field of ["projectId", "checkoutId", "taskId"]) captureIdentity(value[field]);
  for (const field of ["rootIdentity", "storageRootIdentity", "vaultIdentity"]) captureText(value[field], 256);
  for (const field of ["archiveBindingSha256", "installationDigest", "requestDigest", "inputDigest"]) captureHash(value[field]);
  integer(value.revision, Number.MAX_SAFE_INTEGER); captureTime(value.openedAt); execution(value.execution); choice(value.lineage, ["root-only", "observed-descendants"]);
  captureCheck(canonicalJson(value.bounds) === canonicalJson(CAPTURE_BOUNDS));
  captureKeys(value.runtime, ["version", "executableSha256", "launchPolicyDigest"]); captureText(value.runtime.version, 96); captureHash(value.runtime.executableSha256); captureHash(value.runtime.launchPolicyDigest);
  captureKeys(value.policy, ["profile", "digest", "ruleIds"]); captureCheck(value.policy.profile === "completed-visible-v1"); captureHash(value.policy.digest);
  captureCheck(Array.isArray(value.policy.ruleIds) && value.policy.ruleIds.length <= 32); value.policy.ruleIds.forEach(captureId); captureCheck(new Set(value.policy.ruleIds).size === value.policy.ruleIds.length);
  return value as unknown as CaptureHeaderV2;
}
const EVENTS = ["item/started", "item/completed", "turn/started", "turn/completed", "thread/started", "thread/status/changed", "thread/tokenUsage/updated", "omitted", "request/intent", "request/accepted", "request/sent", "connection/ready"];
export function requireLiveObservation(value: unknown, header: CaptureHeaderV2): LiveObservationV2 {
  captureKeys(value, ["schemaVersion", "id", "source", "receivedAt", "observedAt", "observedMonotonicNs", "occurredAt", "occurrenceSource", "eventType", "threadId", "turnId", "itemId", "representation", "payload", "retainedSha256", "redactions", "gaps"]);
  captureCheck(value.schemaVersion === 2 && captureBytes(value).length <= CAPTURE_BOUNDS.observationBytes); captureHash(value.id); captureHash(value.retainedSha256);
  captureKeys(value.source, ["kind", "captureId", "connectionId", "sequence", "direction", "rpcId"]);
  captureCheck(value.source.kind === "live" && value.source.captureId === header.captureId && value.source.connectionId === header.connectionId);
  integer(value.source.sequence, CAPTURE_BOUNDS.observations, 1); choice(value.source.direction, ["incoming", "outgoing", "recorder"]); if (value.source.rpcId !== null) integer(value.source.rpcId, CAPTURE_BOUNDS.observations, 1);
  captureCheck(value.id === captureDigest(value.source)); captureTime(value.receivedAt, true); captureTime(value.observedAt); captureTime(value.occurredAt, true);
  captureCheck(value.observedMonotonicNs === null || typeof value.observedMonotonicNs === "string" && value.observedMonotonicNs.length <= 24 && /^[0-9]+$/u.test(value.observedMonotonicNs));
  if (value.occurrenceSource !== null) choice(value.occurrenceSource, ["turn.startedAt", "turn.completedAt", "item.startedAtMs", "item.completedAtMs", "envelope.emittedAtMs"]);
  captureCheck((value.occurredAt === null) === (value.occurrenceSource === null));
  for (const field of ["threadId", "turnId", "itemId"]) if (value[field] !== null) captureText(value[field], 256);
  choice(value.eventType, EVENTS); choice(value.representation, ["verbatim-fields", "redacted-fields", "omitted", "control"]);
  validatePayload(value.eventType as string, value.payload);
  captureCheck(value.retainedSha256 === captureDigest(value.payload));
  captureCheck(Array.isArray(value.redactions) && value.redactions.length <= 256);
  for (const redaction of value.redactions) { captureKeys(redaction, ["ruleId", "field"]); captureCheck(header.policy.ruleIds.includes(redaction.ruleId as string)); captureText(redaction.field, 256); }
  gaps(value.gaps);
  if (value.eventType === "omitted") captureCheck(value.threadId === null && value.turnId === null && value.itemId === null && value.representation === "omitted");
  if (value.source.direction === "outgoing") captureCheck(value.receivedAt === null && value.eventType === "request/intent");
  if (value.source.direction === "incoming") captureCheck(value.receivedAt !== null && value.observedAt === value.receivedAt && value.eventType !== "request/intent" && value.eventType !== "request/sent" && value.eventType !== "connection/ready");
  if (value.eventType === "request/intent") captureCheck(value.source.direction === "outgoing" && value.source.rpcId !== null);
  if (value.eventType === "request/accepted") captureCheck(value.source.direction === "incoming" && value.source.rpcId !== null);
  if (value.eventType === "request/sent") captureCheck(value.source.direction === "recorder" && value.source.rpcId !== null && value.receivedAt === null);
  if (value.source.direction === "recorder") captureCheck(value.receivedAt === null && (value.eventType === "request/sent" || value.eventType === "omitted" || value.eventType === "connection/ready"));
  if (value.eventType === "connection/ready") captureCheck(value.source.direction === "recorder" && value.source.rpcId === null);
  return value as unknown as LiveObservationV2;
}
function validatePayload(event: string, payload: unknown): void {
  captureCheck(payload !== null && typeof payload === "object" && !Array.isArray(payload)); const p = payload as Obj;
  if (event === "omitted") { captureKeys(p, []); return; }
  if (event === "request/intent") { captureKeys(p, ["method", "requestDigest", "input", "state"]); choice(p.method, ["thread/start", "turn/start"]); captureHash(p.requestDigest); captureCheck(p.state === "prepared-to-send" && (p.input === null || typeof p.input === "string" && p.input.length <= CAPTURE_BOUNDS.inputBytes)); return; }
  if (event === "connection/ready") { captureKeys(p, ["handshakeConfirmed", "configurationInspected"]); captureCheck(p.handshakeConfirmed === true && p.configurationInspected === true); return; }
  if (event === "request/accepted" || event === "request/sent") {
    captureKeys(p, event === "request/accepted" ? ["method", "state", "settings"] : ["method", "state"]); choice(p.method, ["thread/start", "turn/start"]); captureCheck(p.state === (event === "request/accepted" ? "accepted" : "sent"));
    if (event === "request/accepted") {
      if (p.method === "turn/start") captureCheck(p.settings === null);
      else { captureKeys(p.settings, ["model", "modelProvider", "approvalPolicy", "sandbox", "ephemeral"]); captureText(p.settings.model, 256); captureText(p.settings.modelProvider, 256); captureCheck(p.settings.approvalPolicy === "never" && p.settings.sandbox === "read-only" && p.settings.ephemeral === true); }
    }
    return;
  }
  if (event === "thread/started") { captureKeys(p, ["parentThreadId"]); if (p.parentThreadId !== null) captureText(p.parentThreadId, 256); return; }
  if (event === "thread/tokenUsage/updated") { captureKeys(p, ["cumulative"]); captureKeys(p.cumulative, ["inputTokens", "outputTokens", "cachedInputTokens", "reasoningOutputTokens", "totalTokens"]); Object.values(p.cumulative).forEach(v => integer(v, Number.MAX_SAFE_INTEGER)); return; }
  if (event.startsWith("turn/") || event === "thread/status/changed") { captureKeys(p, ["status"]); captureText(p.status, 96); return; }
  captureCheck(typeof p.itemType === "string");
  const optional: Record<string, string[]> = { agentMessage: ["text", "phase"], userMessage: ["text", "textPartsJoined"], commandExecution: ["output", "status", "exitCode", "outputCoverage", "truncation"], subAgentActivity: ["agentThreadId", "relationship"], collabAgentToolCall: ["senderThreadId", "receiverThreadIds", "establishesParentage"] };
  captureCheck(["agentMessage", "userMessage", "commandExecution", "subAgentActivity", "collabAgentToolCall", "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch", "imageView", "imageGeneration", "plan", "reasoning", "enteredReviewMode", "exitedReviewMode", "contextCompaction", "unsupported", "[REDACTED]"].includes(p.itemType));
  const allowed = ["itemType", ...(optional[p.itemType] ?? [])]; captureCheck(Object.keys(p).every(key => allowed.includes(key)));
  for (const [key, child] of Object.entries(p)) {
    if (child === null) { captureCheck(["output", "exitCode"].includes(key)); continue; }
    if (typeof child === "string") { if (child.length) captureText(child, CAPTURE_BOUNDS.observationBytes); continue; }
    if (key === "exitCode") { captureCheck(Number.isSafeInteger(child)); continue; }
    if (key === "receiverThreadIds") { captureCheck(Array.isArray(child) && child.length <= 64); child.forEach(id => captureText(id, 256)); continue; }
    captureCheck(typeof child === "boolean" && ["textPartsJoined", "establishesParentage"].includes(key));
  }
  if (event === "item/started") captureCheck(p.text === undefined && p.output === undefined);
}
function gaps(value: unknown): void { captureCheck(Array.isArray(value) && value.length <= CAPTURE_GAPS.length && new Set(value).size === value.length); value.forEach(v => choice(v, CAPTURE_GAPS)); }
export function emptyCaptureCoverage(): CaptureCoverage { return { countsByClass: { incoming: 0, outgoing: 0, recorder: 0 }, omittedByReason: {}, redacted: 0, complete: false }; }
export function captureCoverage(observations: LiveObservationV2[]): CaptureCoverage {
  const value = emptyCaptureCoverage(); for (const o of observations) { value.countsByClass[o.source.direction]++; for (const gap of o.gaps) value.omittedByReason[gap] = (value.omittedByReason[gap] ?? 0) + 1; if (o.redactions.length) value.redacted++; } return value;
}
export function requireCaptureSegment(value: unknown, header: CaptureHeaderV2): CaptureSegmentV2 {
  captureKeys(value, ["schemaVersion", "recordType", "captureId", "ordinal", "firstSequence", "lastSequence", "observations"]);
  captureCheck(value.schemaVersion === 2 && value.recordType === "history-capture-segment" && value.captureId === header.captureId && captureBytes(value).length <= CAPTURE_BOUNDS.segmentBytes);
  integer(value.ordinal, CAPTURE_BOUNDS.observations); integer(value.firstSequence, CAPTURE_BOUNDS.observations, 1); integer(value.lastSequence, CAPTURE_BOUNDS.observations, 1);
  captureCheck(Array.isArray(value.observations) && value.observations.length > 0 && value.observations.length <= CAPTURE_BOUNDS.segmentObservations && value.lastSequence - value.firstSequence + 1 === value.observations.length);
  value.observations.forEach((o, i) => captureCheck(requireLiveObservation(o, header).source.sequence === (value.firstSequence as number) + i));
  return value as unknown as CaptureSegmentV2;
}
export function requireCaptureCommit(value: unknown): CaptureCommitV2 {
  captureKeys(value, ["schemaVersion", "recordType", "captureId", "ordinal", "previousCommitSha256", "headerSha256", "segments", "throughSequence", "coverage", "committedAt"]);
  captureCheck(value.schemaVersion === 2 && value.recordType === "history-capture-commit"); captureId(value.captureId); integer(value.ordinal, CAPTURE_BOUNDS.observations);
  if (value.previousCommitSha256 !== null) captureHash(value.previousCommitSha256); captureHash(value.headerSha256); integer(value.throughSequence, CAPTURE_BOUNDS.observations, 1); captureTime(value.committedAt);
  captureCheck(Array.isArray(value.segments) && value.segments.length === 1);
  for (const s of value.segments) { captureKeys(s, ["ordinal", "sha256", "firstSequence", "lastSequence"]); integer(s.ordinal, CAPTURE_BOUNDS.observations); captureHash(s.sha256); integer(s.firstSequence, CAPTURE_BOUNDS.observations, 1); integer(s.lastSequence, CAPTURE_BOUNDS.observations, 1); captureCheck(s.ordinal === value.ordinal && s.lastSequence === value.throughSequence); }
  captureKeys(value.coverage, ["countsByClass", "omittedByReason", "redacted", "complete"]); captureCheck(value.coverage.complete === false);
  captureKeys(value.coverage.countsByClass, ["incoming", "outgoing", "recorder"]); Object.values(value.coverage.countsByClass).forEach(v => integer(v, CAPTURE_BOUNDS.observations)); integer(value.coverage.redacted, CAPTURE_BOUNDS.observations);
  captureCheck(value.coverage.omittedByReason !== null && typeof value.coverage.omittedByReason === "object" && !Array.isArray(value.coverage.omittedByReason));
  for (const [key, count] of Object.entries(value.coverage.omittedByReason)) { choice(key, CAPTURE_GAPS); integer(count, CAPTURE_BOUNDS.observations, 1); }
  return value as unknown as CaptureCommitV2;
}
export function requireCaptureTerminal(value: unknown): CaptureTerminalV2 {
  captureKeys(value, ["schemaVersion", "recordType", "captureId", "headerSha256", "acceptedHeadSha256", "throughSequence", "collector", "transport", "task", "gaps", "lossAfterSequence", "lossEndKnown", "closedAt", "closureSource"]);
  captureCheck(value.schemaVersion === 2 && value.recordType === "history-capture-terminal"); captureId(value.captureId); captureHash(value.headerSha256); if (value.acceptedHeadSha256 !== null) captureHash(value.acceptedHeadSha256);
  integer(value.throughSequence, CAPTURE_BOUNDS.observations); choice(value.collector, ["closed", "interrupted", "storage-blocked", "admission-lost"]); choice(value.transport, ["closed", "failed", "unknown"]); choice(value.task, ["completed", "failed", "interrupted", "unknown"]);
  gaps(value.gaps); captureTime(value.closedAt); choice(value.closureSource, ["owner", "recovery"]); captureCheck(typeof value.lossEndKnown === "boolean");
  if (value.lossAfterSequence !== null) captureCheck(value.lossAfterSequence === value.throughSequence);
  if (value.closureSource === "recovery") captureCheck(value.collector === "interrupted" && value.transport === "unknown" && value.task === "unknown" && value.lossAfterSequence === value.throughSequence && value.lossEndKnown === false);
  return value as unknown as CaptureTerminalV2;
}
export const captureFileHash = (value: unknown): string => contentOf(captureBytes(value)).sha256;
