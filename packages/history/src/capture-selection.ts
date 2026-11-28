import { assertHistoryRedacted, redactText } from "./normalize.js";

/** Pure projection only. The caller owns framing, admission, ordering and persistence. */
export const CAPTURE_SELECTION_BOUNDS = Object.freeze({
  frameBytes: 256 * 1024, textBytes: 128 * 1024, depth: 24, nodes: 16384,
  textParts: 256, identifiers: 64, identifierChars: 256, rules: 32, literalChars: 4096,
});
export interface CaptureRedactionRule { ruleId: string; literal: string }
type ObjectValue = Record<string, unknown>;
type PayloadValue = string | number | boolean | null | PayloadValue[] | { [key: string]: PayloadValue };
export type CaptureEventType = "item/started" | "item/completed" | "turn/started" | "turn/completed"
  | "thread/started" | "thread/status/changed" | "thread/tokenUsage/updated" | "omitted";
export type CaptureGap = "stream-content-omitted" | "unsupported-event-omitted" | "unsupported-item-content-omitted"
  | "in-progress-content-omitted" | "attachment-content-omitted" | "command-preview-only"
  | "tool-arguments-and-results-omitted" | "nested-turn-items-omitted" | "child-input-not-established";
export type CaptureRefusal = "invalid-event" | "event-bound-exceeded" | "invalid-policy" | "invalid-time"
  | "invalid-identifier" | "protected-identifier-overlap" | "invalid-visible-content" | "redaction-not-safe";
export interface CaptureSelection {
  classification: "visible" | "metadata" | "omitted";
  eventType: CaptureEventType;
  entity: { threadId: string | null; turnId: string | null; itemId: string | null };
  receivedAt: string | null;
  occurredAt: string | null;
  occurrenceSource: "turn.startedAt" | "turn.completedAt" | "item.startedAtMs" | "item.completedAtMs" | "envelope.emittedAtMs" | null;
  representation: "verbatim-fields" | "redacted-fields" | "omitted";
  payload: { [key: string]: PayloadValue };
  redactions: { ruleId: string; field: string }[];
  gaps: CaptureGap[];
}
export type CaptureSelectionResult = CaptureSelection | { classification: "refuse"; code: CaptureRefusal };

class SelectionError extends Error {
  constructor(readonly code: CaptureRefusal) { super(code); }
}
function requireValue(condition: unknown, code: CaptureRefusal): asserts condition {
  if (!condition) throw new SelectionError(code);
}
function object(value: unknown): ObjectValue {
  requireValue(value !== null && typeof value === "object" && !Array.isArray(value), "invalid-event");
  return value as ObjectValue;
}
function validString(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length <= maximum && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)
    && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
}

// Do not invoke caller getters/toJSON or recurse through arbitrary runtime objects.
function validateJson(value: unknown): void {
  let nodes = 0;
  const ancestors = new Set<object>();
  const visit = (current: unknown, depth: number): void => {
    requireValue(++nodes <= CAPTURE_SELECTION_BOUNDS.nodes && depth <= CAPTURE_SELECTION_BOUNDS.depth, "event-bound-exceeded");
    if (current === null || typeof current === "boolean") return;
    if (typeof current === "number") { requireValue(Number.isFinite(current), "invalid-event"); return; }
    if (typeof current === "string") { requireValue(validString(current, CAPTURE_SELECTION_BOUNDS.frameBytes), "invalid-event"); return; }
    requireValue(typeof current === "object", "invalid-event");
    requireValue(!ancestors.has(current), "invalid-event");
    const prototype = Object.getPrototypeOf(current);
    requireValue(Array.isArray(current) ? prototype === Array.prototype : prototype === Object.prototype || prototype === null, "invalid-event");
    ancestors.add(current);
    for (const key of Reflect.ownKeys(current)) {
      requireValue(typeof key === "string", "invalid-event");
      const descriptor = Object.getOwnPropertyDescriptor(current, key)!;
      requireValue("value" in descriptor, "invalid-event");
      if (Array.isArray(current) && key === "length") continue;
      requireValue(descriptor.enumerable && validString(key, CAPTURE_SELECTION_BOUNDS.frameBytes), "invalid-event");
      visit(descriptor.value, depth + 1);
    }
    ancestors.delete(current);
  };
  visit(value, 0);
  requireValue(Buffer.byteLength(JSON.stringify(value), "utf8") <= CAPTURE_SELECTION_BOUNDS.frameBytes, "event-bound-exceeded");
}
function validateRules(rules: readonly CaptureRedactionRule[]): void {
  requireValue(Array.isArray(rules) && rules.length <= CAPTURE_SELECTION_BOUNDS.rules, "invalid-policy");
  validateJson(rules);
  const ids = new Set<string>();
  for (const rule of rules) {
    requireValue(rule && Object.keys(rule).sort().join(",") === "literal,ruleId", "invalid-policy");
    requireValue(typeof rule.ruleId === "string" && /^[a-z0-9][a-z0-9._-]{0,95}$/u.test(rule.ruleId)
      && !/[\r\n]/u.test(rule.ruleId) && !ids.has(rule.ruleId), "invalid-policy");
    requireValue(validString(rule.literal, CAPTURE_SELECTION_BOUNDS.literalChars) && rule.literal.length > 0, "invalid-policy");
    ids.add(rule.ruleId);
  }
}
function identifier(value: unknown, rules: readonly CaptureRedactionRule[]): string {
  requireValue(validString(value, CAPTURE_SELECTION_BOUNDS.identifierChars) && value.length > 0 && !/\s/u.test(value), "invalid-identifier");
  requireValue(!rules.some(rule => value.includes(rule.literal)), "protected-identifier-overlap");
  return value;
}
function optionalIdentifier(value: unknown, rules: readonly CaptureRedactionRule[]): string | null {
  return value === undefined || value === null ? null : identifier(value, rules);
}
function enumValue(value: unknown, allowed: readonly string[]): string {
  requireValue(typeof value === "string" && allowed.includes(value), "invalid-event");
  return value;
}
function text(value: unknown): string {
  requireValue(validString(value, CAPTURE_SELECTION_BOUNDS.frameBytes), "invalid-visible-content");
  requireValue(Buffer.byteLength(value, "utf8") <= CAPTURE_SELECTION_BOUNDS.textBytes, "event-bound-exceeded");
  return value;
}
function timestamp(value: unknown, multiplier: number): string | null {
  if (value === undefined || value === null) return null;
  requireValue(typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    && Number.isSafeInteger(value * multiplier) && value * multiplier <= 253402300799999, "invalid-time");
  return new Date(value * multiplier).toISOString();
}

const ITEM_TYPES = ["agentMessage", "userMessage", "commandExecution", "subAgentActivity", "collabAgentToolCall",
  "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch", "imageView", "imageGeneration", "plan", "reasoning", "enteredReviewMode", "exitedReviewMode", "contextCompaction"] as const;
const STREAM_METHODS = new Set(["item/agentMessage/delta", "item/commandExecution/outputDelta", "item/fileChange/outputDelta",
  "item/reasoning/textDelta", "item/reasoning/summaryTextDelta", "item/reasoning/summaryPartAdded", "item/plan/delta"]);

function itemPayload(item: ObjectValue, completed: boolean, rules: readonly CaptureRedactionRule[], gaps: CaptureGap[]): { payload: CaptureSelection["payload"]; visible: boolean } {
  const itemType = typeof item.type === "string" && (ITEM_TYPES as readonly string[]).includes(item.type) ? item.type : "unsupported";
  const payload: CaptureSelection["payload"] = { itemType };
  if (itemType === "subAgentActivity") {
    payload.agentThreadId = identifier(item.agentThreadId, rules);
    // This is an observed relationship, not authentication or automatic child admission.
    payload.relationship = "observed-sub-agent";
    gaps.push("child-input-not-established");
  } else if (itemType === "collabAgentToolCall") {
    payload.senderThreadId = identifier(item.senderThreadId, rules);
    requireValue(Array.isArray(item.receiverThreadIds) && item.receiverThreadIds.length <= CAPTURE_SELECTION_BOUNDS.identifiers, "invalid-event");
    payload.receiverThreadIds = item.receiverThreadIds.map(id => identifier(id, rules));
    payload.establishesParentage = false;
    gaps.push("tool-arguments-and-results-omitted");
  }
  if (!completed) { gaps.push("in-progress-content-omitted"); return { payload, visible: false }; }
  switch (itemType) {
    case "agentMessage":
      payload.text = text(item.text);
      if (item.phase !== undefined && item.phase !== null) payload.phase = enumValue(item.phase, ["commentary", "final_answer"]);
      return { payload, visible: true };
    case "userMessage": {
      requireValue(Array.isArray(item.content), "invalid-visible-content");
      requireValue(item.content.length <= CAPTURE_SELECTION_BOUNDS.textParts, "event-bound-exceeded");
      const parts: string[] = [];
      for (const part of item.content) {
        const content = object(part);
        if (content.type === "text") parts.push(text(content.text));
        else gaps.push("attachment-content-omitted");
      }
      // Preserve one logical text stream. A literal crossing text-part boundaries must not survive.
      payload.text = text(parts.join(""));
      payload.textPartsJoined = true;
      return { payload, visible: parts.length > 0 };
    }
    case "commandExecution":
      payload.output = item.aggregatedOutput === undefined || item.aggregatedOutput === null ? null : text(item.aggregatedOutput);
      payload.status = enumValue(item.status, ["inProgress", "completed", "failed", "declined"]);
      requireValue(item.exitCode === undefined || item.exitCode === null || Number.isSafeInteger(item.exitCode), "invalid-event");
      payload.exitCode = item.exitCode === undefined ? null : item.exitCode as number | null;
      payload.outputCoverage = "supplied-preview-only";
      payload.truncation = "unknown";
      gaps.push("command-preview-only", "tool-arguments-and-results-omitted");
      return { payload, visible: true };
    case "subAgentActivity": case "collabAgentToolCall": return { payload, visible: false };
    default:
      gaps.push("unsupported-item-content-omitted");
      return { payload, visible: false };
  }
}

/** Input must be a decoded standard notification, never an RPC response or outgoing request. */
export function selectCaptureEvent(event: unknown, rules: readonly CaptureRedactionRule[], receivedAt: string | null = null): CaptureSelectionResult {
  try {
    validateRules(rules);
    validateJson(event);
    requireValue(receivedAt === null || typeof receivedAt === "string" && Number.isFinite(Date.parse(receivedAt))
      && new Date(receivedAt).toISOString() === receivedAt, "invalid-time");
    const envelope = object(event);
    requireValue(typeof envelope.method === "string" && envelope.id === undefined && envelope.result === undefined && envelope.error === undefined, "invalid-event");
    const result: CaptureSelection = {
      classification: "omitted", eventType: "omitted", entity: { threadId: null, turnId: null, itemId: null },
      receivedAt, occurredAt: null, occurrenceSource: null, representation: "omitted", payload: {}, redactions: [], gaps: [],
    };
    const supported = ["item/started", "item/completed", "turn/started", "turn/completed", "thread/started", "thread/status/changed", "thread/tokenUsage/updated"];
    if (!supported.includes(envelope.method)) {
      result.gaps.push(STREAM_METHODS.has(envelope.method) ? "stream-content-omitted" : "unsupported-event-omitted");
    } else {
      const params = object(envelope.params);
      const method = envelope.method as Exclude<CaptureEventType, "omitted">;
      result.classification = "metadata";
      result.representation = "verbatim-fields";
      result.eventType = method;
      result.occurredAt = timestamp(envelope.emittedAtMs, 1);
      result.occurrenceSource = result.occurredAt === null ? null : "envelope.emittedAtMs";
      const setTime = (value: unknown, multiplier: number, source: CaptureSelection["occurrenceSource"]): void => {
        const occurredAt = timestamp(value, multiplier);
        if (occurredAt !== null) { result.occurredAt = occurredAt; result.occurrenceSource = source; }
      };
      if (method === "thread/started") {
        const thread = object(params.thread);
        result.entity.threadId = identifier(thread.id, rules);
        result.payload.parentThreadId = optionalIdentifier(thread.parentThreadId, rules);
        if (result.payload.parentThreadId !== null) result.gaps.push("child-input-not-established");
      } else {
        result.entity.threadId = identifier(params.threadId, rules);
        if (method === "item/started" || method === "item/completed") {
          const item = object(params.item);
          result.entity.turnId = identifier(params.turnId, rules);
          result.entity.itemId = identifier(item.id, rules);
          const completed = method === "item/completed";
          // Validate both supplied item timestamps, even if only one is the selected occurrence.
          timestamp(item.startedAtMs, 1); timestamp(item.completedAtMs, 1);
          setTime(completed ? item.completedAtMs : item.startedAtMs, 1, completed ? "item.completedAtMs" : "item.startedAtMs");
          const selected = itemPayload(item, completed, rules, result.gaps);
          result.payload = selected.payload;
          if (selected.visible) result.classification = "visible";
        } else if (method === "turn/started" || method === "turn/completed") {
          const turn = object(params.turn);
          result.entity.turnId = identifier(turn.id, rules);
          result.payload.status = enumValue(turn.status, ["inProgress", "completed", "interrupted", "failed"]);
          timestamp(turn.startedAt, 1000); timestamp(turn.completedAt, 1000);
          setTime(method === "turn/completed" ? turn.completedAt : turn.startedAt, 1000,
            method === "turn/completed" ? "turn.completedAt" : "turn.startedAt");
          if (turn.items !== undefined) {
            requireValue(Array.isArray(turn.items), "invalid-event");
            if (turn.items.length > 0) result.gaps.push("nested-turn-items-omitted");
          }
        } else if (method === "thread/status/changed") {
          result.payload.status = enumValue(object(params.status).type, ["notLoaded", "idle", "systemError", "active"]);
        } else {
          const total = object(object(params.tokenUsage).total);
          const cumulative: { [key: string]: PayloadValue } = {};
          for (const key of ["inputTokens", "outputTokens", "cachedInputTokens", "reasoningOutputTokens", "totalTokens"]) {
            requireValue(Number.isSafeInteger(total[key]) && (total[key] as number) >= 0, "invalid-event");
            cumulative[key] = total[key] as number;
          }
          result.payload.cumulative = cumulative;
        }
      }
    }
    const sanitize = (value: PayloadValue, field: string): PayloadValue => {
      if (typeof value === "string") {
        const redacted = redactText(value, [...rules]);
        for (const ruleId of new Set(redacted.ranges.map(range => range.ruleId))) result.redactions.push({ ruleId, field });
        return redacted.text;
      }
      if (Array.isArray(value)) return value.map((child, index) => sanitize(child, `${field}/${index}`));
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, sanitize(child, `${field}/${key}`)]));
      return value;
    };
    result.payload = sanitize(result.payload, "/payload") as CaptureSelection["payload"];
    result.gaps = [...new Set(result.gaps)];
    if (result.redactions.length > 0) result.representation = "redacted-fields";
    // Includes metadata, annotation IDs and JSON keys; never echo assertion/error input.
    try { assertHistoryRedacted(result, [...rules]); } catch { throw new SelectionError("redaction-not-safe"); }
    requireValue(Buffer.byteLength(JSON.stringify(result), "utf8") <= CAPTURE_SELECTION_BOUNDS.frameBytes, "event-bound-exceeded");
    return result;
  } catch (error) {
    return { classification: "refuse", code: error instanceof SelectionError ? error.code : "invalid-event" };
  }
}
