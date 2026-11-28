import { canonicalJson, digestRecord } from "./reconciliation.js";
import {
  DESKTOP_GAP_CODES, DESKTOP_HISTORY_BOUNDS as B, DESKTOP_OMISSION_CODES,
  type DesktopThreadRef, type DesktopTextField, type DesktopItemV1,
  type DesktopTurnSnapshot, type DesktopThreadSnapshot, type DesktopSelection,
  type DesktopRequestedPage, type DesktopPageInfo, type DesktopFiltering,
  type DesktopRuntimeEvidence, type DesktopScanOutcome, type DesktopScanReason,
} from "./desktop-history-types.js";

/** No input values, paths, field names or source errors escape this boundary. */
export class DesktopHistoryError extends TypeError {
  readonly code = "invalid-desktop-history";
  constructor() { super("Invalid desktop history record."); this.name = "DesktopHistoryError"; }
}
export function check(condition: unknown): asserts condition { if (!condition) throw new DesktopHistoryError(); }
export function exact(value: unknown, names: readonly string[]): void {
  check(value !== null && typeof value === "object" && !Array.isArray(value));
  const keys = Object.keys(value);
  check(keys.length === names.length && keys.every(key => names.includes(key)));
}
export function list<T>(value: T[], max: number, min = 0): void { check(Array.isArray(value) && value.length >= min && value.length <= max); }
export function number(value: unknown, max = Number.MAX_SAFE_INTEGER): asserts value is number {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max);
}
export function text(value: unknown, max: number, empty = false): asserts value is string {
  check(typeof value === "string" && (empty || value.trim().length > 0));
  check(Buffer.byteLength(value) <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value));
  check(Buffer.from(value).toString("utf8") === value);
}
export function nativeId(value: unknown): asserts value is string {
  text(value, B.identityBytes); check(value.trim() === value && !/[\r\n\t]/u.test(value));
}
export function portableId(value: unknown): asserts value is string {
  text(value, 96); check(/^[a-z0-9][a-z0-9._-]*$/u.test(value) && !/[\r\n]/u.test(value) && value !== "." && value !== "..");
}
export function scopedId(value: unknown): asserts value is string {
  text(value, 128); check(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value) && !/[\r\n]/u.test(value));
}
export function hash(value: unknown): asserts value is string { check(typeof value === "string" && value.length === 64 && /^[a-f0-9]+$/u.test(value)); }
export function time(value: unknown, nullable = true): void {
  if (value === null && nullable) return;
  check(typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
}
export function seconds(value: unknown): void { if (value !== null) number(value, 8640000000000); }
export function duration(value: unknown): void { if (value !== null) number(value); }
export const same = (left: unknown, right: unknown): boolean => canonicalJson(left) === canonicalJson(right);
export const threadKey = (thread: DesktopThreadRef): string => canonicalJson(thread);
export function thread(value: DesktopThreadRef): void { exact(value, ["hostId", "threadId"]); nativeId(value.hostId); nativeId(value.threadId); }

function freeze(value: unknown): void {
  if (value !== null && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
}
/** Inspect descriptors before property reads/canonicalization; bounded depth makes subsequent recursion safe. */
export function snapshot<T>(input: unknown, maxBytes: number): T {
  try {
    const pending = [{ value: input, depth: 0 }]; const seen = new WeakSet<object>();
    let nodes = 0, bytes = 0;
    while (pending.length) {
      const { value, depth } = pending.pop()!;
      check(++nodes <= B.nodes && depth <= B.depth);
      if (value === null || typeof value === "boolean") { bytes += 5; }
      else if (typeof value === "number") { check(Number.isFinite(value)); bytes += 24; }
      else if (typeof value === "string") { bytes += Buffer.byteLength(value); }
      else {
        check(typeof value === "object" && value !== null && !seen.has(value)); seen.add(value);
        const array = Array.isArray(value), proto = Object.getPrototypeOf(value);
        check(array ? proto === Array.prototype : proto === Object.prototype || proto === null);
        const keys = Reflect.ownKeys(value); check(keys.length <= B.nodes);
        if (array) {
          const length = Object.getOwnPropertyDescriptor(value, "length")!;
          check("value" in length && Number.isSafeInteger(length.value) && length.value <= B.nodes && keys.length === length.value + 1);
        }
        for (const key of keys) {
          check(typeof key === "string");
          if (array && key === "length") continue;
          if (array) check(/^(0|[1-9][0-9]*)$/u.test(key) && Number(key) < (value as unknown[]).length);
          const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
          check(descriptor.enumerable && "value" in descriptor);
          bytes += Buffer.byteLength(key) + 4;
          pending.push({ value: descriptor.value, depth: depth + 1 });
        }
      }
      check(bytes <= maxBytes);
    }
    const encoded = canonicalJson(input); check(Buffer.byteLength(encoded) + 1 <= maxBytes);
    const result = JSON.parse(encoded) as T; freeze(result); return result;
  } catch { throw new DesktopHistoryError(); }
}
export function uniqueCodes<T extends string>(values: T[], allowed: readonly string[]): void {
  list(values, allowed.length); check(new Set(values).size === values.length && values.every(value => allowed.includes(value)));
}
export function gaps(value: import("./desktop-history-types.js").DesktopGapCode[]): void { uniqueCodes(value, DESKTOP_GAP_CODES); }
export function omissions(values: import("./desktop-history-types.js").DesktopOmissionCount[]): void {
  list(values, DESKTOP_OMISSION_CODES.length); const seen = new Set<string>();
  for (const value of values) { exact(value, ["category", "count"]); check(DESKTOP_OMISSION_CODES.includes(value.category) && !seen.has(value.category)); seen.add(value.category); number(value.count, B.nodes); check(value.count > 0); }
}
export function ruleIds(values: string[]): void { list(values, B.rules); values.forEach(portableId); check(new Set(values).size === values.length); }
export function textField(value: DesktopTextField, rules: string[], max: number): void {
  exact(value, ["text", "truncated", "redactedBy"]); text(value.text, max, true);
  check(value.truncated === null || typeof value.truncated === "boolean"); ruleIds(value.redactedBy);
  check(value.redactedBy.every(rule => rules.includes(rule)));
}
export function payloadRedacted(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (Array.isArray(obj.redactedBy) && obj.redactedBy.length > 0) || Object.values(obj).some(payloadRedacted);
}
export function runtime(value: DesktopRuntimeEvidence | null): void {
  if (value === null) return; exact(value, ["name", "version", "sourceRevision"]);
  text(value.name, 256); for (const v of [value.version, value.sourceRevision]) if (v !== null) text(v, 256);
}
export function filtering(value: DesktopFiltering): void {
  exact(value, ["profile", "policyDigest", "ruleIds", "prefilterIdentityDigest", "metadataRedacted", "omitted"]);
  check(value.profile === "desktop-visible-v1" && typeof value.metadataRedacted === "boolean"); hash(value.policyDigest); hash(value.prefilterIdentityDigest); ruleIds(value.ruleIds); omissions(value.omitted);
}
export function item(value: DesktopItemV1, rules: string[]): void {
  check(value !== null && typeof value === "object");
  switch (value.type) {
    case "agentMessage":
      exact(value, ["type", "id", "phase", "text", "gaps"]); check(value.phase === "commentary" || value.phase === "final"); textField(value.text, rules, B.textBytes); break;
    case "commandExecution":
      exact(value, ["type", "id", "command", "cwd", "status", "exitCode", "durationMs", "output", "gaps"]);
      check(["inProgress", "completed", "failed", "declined", "unknown"].includes(value.status));
      if (value.exitCode !== null) check(Number.isSafeInteger(value.exitCode) && Math.abs(value.exitCode) <= 2147483648);
      duration(value.durationMs);
      if (value.command !== null) textField(value.command, rules, B.textBytes);
      if (value.cwd !== null) textField(value.cwd, rules, B.metadataBytes);
      if (value.output !== null) textField(value.output, rules, B.outputBytes);
      if (value.status === "unknown") check(value.gaps.includes("unsupported-status")); break;
    case "subAgentActivity":
      exact(value, ["type", "id", "kind", "agentThreadId", "agentPath", "gaps"]);
      check(["started", "completed", "unknown"].includes(value.kind)); nativeId(value.agentThreadId);
      if (value.agentPath !== null) textField(value.agentPath, rules, B.metadataBytes);
      if (value.kind === "unknown") check(value.gaps.includes("unsupported-status")); break;
    default: throw new DesktopHistoryError();
  }
  nativeId(value.id); gaps(value.gaps); check(value.gaps.includes("missing-item-time"));
}
export function turn(value: DesktopTurnSnapshot): void {
  exact(value, ["id", "status", "startedAtSec", "completedAtSec", "durationMs", "omitted", "gaps"]);
  nativeId(value.id); check(["inProgress", "completed", "interrupted", "failed", "unknown"].includes(value.status));
  seconds(value.startedAtSec); seconds(value.completedAtSec); duration(value.durationMs);
  check(value.startedAtSec === null || value.completedAtSec === null || value.startedAtSec <= value.completedAtSec);
  gaps(value.gaps); omissions(value.omitted); if (value.status === "unknown") check(value.gaps.includes("unsupported-status"));
}
export function threadSnapshot(value: DesktopThreadSnapshot, rules: string[]): void {
  exact(value, ["identity", "kind", "cwd", "createdAtSec", "updatedAtSec"]); thread(value.identity); check(value.kind === "codex");
  seconds(value.createdAtSec); seconds(value.updatedAtSec);
  check(value.createdAtSec === null || value.updatedAtSec === null || value.createdAtSec <= value.updatedAtSec);
  if (value.cwd !== null) textField(value.cwd, rules, B.metadataBytes);
}
export function requested(value: DesktopRequestedPage): void {
  exact(value, ["thread", "cursor", "turnLimit", "includeOutputs", "maxOutputCharsPerItem"]); thread(value.thread);
  if (value.cursor !== null) text(value.cursor, B.cursorBytes);
  number(value.turnLimit, B.turnsPerPage); check(value.turnLimit > 0 && typeof value.includeOutputs === "boolean");
  number(value.maxOutputCharsPerItem, 20000); check(value.maxOutputCharsPerItem > 0);
}
export function pageInfo(value: DesktopPageInfo): void {
  exact(value, ["order", "limit", "nextCursor", "hasMore"]); check(value.order === "newest_first"); number(value.limit, B.turnsPerPage); check(value.limit > 0 && typeof value.hasMore === "boolean");
  if (value.nextCursor !== null) text(value.nextCursor, B.cursorBytes); check(value.hasMore === (value.nextCursor !== null));
}
export function scanOutcome(outcome: DesktopScanOutcome, reason: DesktopScanReason, pages: number, lastHasMore?: boolean): void {
  check(["page-exhausted", "partial", "unavailable", "interrupted"].includes(outcome));
  if (outcome === "page-exhausted") check(reason === null && pages > 0 && lastHasMore === false);
  if (outcome === "partial") check((reason === "selection-limit" || reason === "page-limit") && pages > 0 && lastHasMore === true);
  if (outcome === "unavailable") check((reason === "host-unavailable" || reason === "permission-denied") && pages === 0);
  if (outcome === "interrupted") check(reason === "collector-interrupted" && (pages === 0 || lastHasMore === true));
}
export function selections(values: DesktopSelection[]): void {
  list(values, B.threads, 1); const byThread = new Map<string, DesktopSelection>(); let roots = 0;
  for (const value of values) {
    check(value.kind === "root" || value.kind === "child");
    exact(value, value.kind === "root" ? ["kind", "thread"] : ["kind", "thread", "parent", "relationship"]);
    thread(value.thread); check(!byThread.has(threadKey(value.thread))); byThread.set(threadKey(value.thread), value);
    if (value.kind === "root") roots++;
    else { thread(value.parent); check(value.parent.hostId === value.thread.hostId); exact(value.relationship, ["scan", "page", "turn", "item"]); Object.values(value.relationship).forEach(v => number(v, B.items)); }
  }
  check(roots > 0 && roots <= B.roots);
  for (const value of values) {
    let current = value; const visited = new Set<string>();
    while (current.kind === "child") {
      const key = threadKey(current.thread); check(!visited.has(key)); visited.add(key);
      const parent = byThread.get(threadKey(current.parent)); check(parent); current = parent;
    }
  }
}
export function digest(value: unknown): string { return digestRecord(value); }
