import {
  DESKTOP_HISTORY_BOUNDS as B, desktopHistoryDigest, desktopPolicyDigest,
  requireDesktopHistoryBundle, type DesktopVisibleBundleV1, type DesktopSelection,
  type DesktopRuntimeEvidence, type DesktopThreadRef, type DesktopRequestedPage,
  type DesktopScanOutcome, type DesktopScanReason, type DesktopItemV1,
  type DesktopGapCode, type DesktopOmissionCount, type DesktopTextField,
  type HistoryImportRequestV2,
} from "../../contracts/src/desktop-history.js";
import { DesktopHistoryError, check, exact, snapshot, text, nativeId, ruleIds } from "../../contracts/src/desktop-history-validation.js";
import { assertHistoryRedacted, redactText } from "./normalize.js";

export interface DesktopCollectionInput {
  runtimeEvidence: DesktopRuntimeEvidence | null;
  selection: DesktopSelection[];
  scans: {
    thread: DesktopThreadRef; outcome: DesktopScanOutcome; reason: DesktopScanReason;
    pages: { requested: DesktopRequestedPage; retrievedAt: string | null; response: unknown }[];
  }[];
}
type Obj = Record<string, unknown>;
const object = (value: unknown): Obj => {
  check(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Obj;
};

// Examine descriptors without serializing excluded bodies or invoking accessors/toJSON.
function admitRaw(input: unknown): void {
  const pending = [{ value: input, depth: 0 }], seen = new WeakSet<object>();
  let nodes = 0, bytes = 0;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    check(++nodes <= 200000 && depth <= 32);
    if (typeof value === "string") bytes += Buffer.byteLength(value);
    else if (value === null || typeof value === "boolean") bytes += 5;
    else if (typeof value === "number") { check(Number.isFinite(value)); bytes += 24; }
    else {
      check(typeof value === "object" && value !== null && !seen.has(value));
      seen.add(value);
      const array = Array.isArray(value), proto = Object.getPrototypeOf(value);
      check(array ? proto === Array.prototype : proto === Object.prototype || proto === null);
      const descriptors = Object.getOwnPropertyDescriptors(value);
      const keys = Reflect.ownKeys(value);
      check(keys.length <= 200000);
      if (array) {
        const length = descriptors.length;
        check(length && "value" in length && Number.isSafeInteger(length.value)
          && length.value >= 0 && length.value <= 200000 && keys.length === length.value + 1);
      }
      for (const key of keys) {
        check(typeof key === "string");
        if (array && key === "length") continue;
        if (array) check(/^(0|[1-9][0-9]*)$/.test(key) && Number(key) < (value as unknown[]).length);
        const descriptor = descriptors[key];
        check(descriptor && descriptor.enumerable && "value" in descriptor);
        bytes += Buffer.byteLength(key) + 4;
        pending.push({ value: descriptor.value, depth: depth + 1 });
      }
    }
    check(bytes <= 16 * 1024 * 1024);
  }
}

/** Returns a filtered projection in memory. It never writes or calls the host. */
export function projectDesktopBundle(
  input: unknown, options: { namespace: string; redaction: HistoryImportRequestV2["redaction"] },
): DesktopVisibleBundleV1 {
  try {
    const config = snapshot<typeof options>(options, B.requestBytes);
    exact(config, ["namespace", "redaction"]); text(config.namespace, 256);
    exact(config.redaction, ["profile", "rules"]);
    check(config.redaction.profile === "desktop-visible-v1" && Array.isArray(config.redaction.rules)
      && config.redaction.rules.length <= B.rules);
    for (const rule of config.redaction.rules) {
      exact(rule, ["ruleId", "literal"]); text(rule.literal, 8192);
      check(rule.literal.length <= B.literalCharacters);
    }
    const ids = config.redaction.rules.map(rule => rule.ruleId).sort(); ruleIds(ids);
    admitRaw(input);
    const raw = object(input); exact(raw, ["runtimeEvidence", "selection", "scans"]);
    check(Array.isArray(raw.scans) && raw.scans.length <= B.scans);
    const selection = snapshot<DesktopSelection[]>(raw.selection, B.requestBytes);
    const rules = config.redaction.rules;
    let metadataRedacted = redactText(config.namespace, rules).text !== config.namespace;
    const omitted = (counts: Map<DesktopOmissionCount["category"], number>): DesktopOmissionCount[] =>
      [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([category, count]) => ({ category, count }));
    const bump = (counts: Map<DesktopOmissionCount["category"], number>, category: DesktopOmissionCount["category"], count = 1) => {
      if (count > 0) counts.set(category, (counts.get(category) ?? 0) + count);
    };
    const extras = (value: Obj, keys: string[], counts: Map<DesktopOmissionCount["category"], number>) =>
      bump(counts, "unsupported-field", Object.keys(value).filter(key => !keys.includes(key)).length);
    const protectedId = (value: unknown): string => { nativeId(value); check(!rules.some(rule => value.includes(rule.literal))); return value; };
    const textField = (value: unknown, flag: unknown, max: number, gaps: Set<DesktopGapCode>, truncatedGap?: DesktopGapCode): DesktopTextField | null => {
      if (value === null || value === undefined) return null;
      text(value, max, true); check(flag === undefined || flag === null || typeof flag === "boolean");
      const truncated = flag === undefined ? null : flag as boolean | null;
      if (truncated === null) gaps.add("source-completeness-unknown");
      if (truncated === true && truncatedGap) gaps.add(truncatedGap);
      const redacted = redactText(value, rules);
      return { text: redacted.text, truncated, redactedBy: [...new Set(redacted.ranges.map(range => range.ruleId))].sort() };
    };
    const metadata = (value: unknown): string | null => {
      if (value === null) return null;
      text(value, 256); const result = redactText(value, rules).text;
      metadataRedacted ||= result !== value; return result;
    };
    const runtimeRaw = raw.runtimeEvidence === null ? null : object(raw.runtimeEvidence);
    if (runtimeRaw) exact(runtimeRaw, ["name", "version", "sourceRevision"]);
    const runtimeEvidence = runtimeRaw === null ? null : {
      name: metadata(runtimeRaw.name)!, version: metadata(runtimeRaw.version), sourceRevision: metadata(runtimeRaw.sourceRevision),
    };
    const identityPages: unknown[] = [];
    const scans = raw.scans.map(scanInput => {
      const scan = object(scanInput); exact(scan, ["thread", "outcome", "reason", "pages"]);
      check(Array.isArray(scan.pages) && scan.pages.length <= B.pages);
      const thread = snapshot<DesktopThreadRef>(scan.thread, B.metadataBytes);
      protectedId(thread.hostId); protectedId(thread.threadId);
      check(selection.some(entry => entry.thread.hostId === thread.hostId && entry.thread.threadId === thread.threadId));
      const pages = scan.pages.map(pageInput => {
        const page = object(pageInput); exact(page, ["requested", "retrievedAt", "response"]);
        const requested = snapshot<DesktopRequestedPage>(page.requested, B.requestBytes);
        const response = object(page.response), rawThread = object(response.thread), pageInfo = object(response.page);
        check(response.schemaVersion === 1 && rawThread.kind === "codex");
        check(protectedId(rawThread.id) === thread.threadId && protectedId(rawThread.hostId) === thread.hostId);
        check(requested.thread.hostId === thread.hostId && requested.thread.threadId === thread.threadId);
        const pageCounts = new Map<DesktopOmissionCount["category"], number>();
        extras(response, ["schemaVersion", "thread", "page", "turns"], pageCounts);
        extras(rawThread, ["id", "hostId", "kind", "cwd", "createdAt", "updatedAt"], pageCounts);
        extras(pageInfo, ["order", "limit", "nextCursor", "hasMore"], pageCounts);
        const gaps = new Set<DesktopGapCode>(["source-summary-only", "user-input-not-exposed", "non-atomic-snapshot"]);
        if (page.retrievedAt === null) gaps.add("missing-retrieval-time");
        if (!requested.includeOutputs) gaps.add("outputs-not-requested");
        const threadSnapshot = { identity: thread, kind: "codex" as const,
          cwd: textField(rawThread.cwd, undefined, B.metadataBytes, gaps),
          createdAtSec: rawThread.createdAt ?? null, updatedAtSec: rawThread.updatedAt ?? null };
        const returnedPage = { order: pageInfo.order, limit: pageInfo.limit, nextCursor: pageInfo.nextCursor, hasMore: pageInfo.hasMore };
        check(Array.isArray(response.turns) && response.turns.length <= B.turnsPerPage);
        const turns = response.turns.map(turnInput => {
          const turn = object(turnInput), counts = new Map<DesktopOmissionCount["category"], number>();
          const turnGaps = new Set<DesktopGapCode>();
          extras(turn, ["id", "status", "startedAt", "completedAt", "durationMs", "items"], counts);
          const status = ["inProgress", "completed", "interrupted", "failed"].includes(turn.status as string) ? turn.status : "unknown";
          if (status === "unknown") turnGaps.add("unsupported-status");
          check(Array.isArray(turn.items) && turn.items.length <= B.items);
          const items: DesktopItemV1[] = [];
          for (const itemInput of turn.items) {
            const item = object(itemInput);
            if (item.type === "reasoning") { bump(counts, "reasoning"); continue; }
            if (item.type === "agentMessage" && item.phase !== "commentary" && item.phase !== "final") {
              bump(counts, "unverified-message-visibility"); turnGaps.add("message-visibility-unverified"); continue;
            }
            if (!["agentMessage", "commandExecution", "subAgentActivity"].includes(item.type as string)) {
              bump(counts, "unsupported-item"); turnGaps.add("unsupported-item-omitted"); continue;
            }
            const id = protectedId(item.id), itemGaps = new Set<DesktopGapCode>(["missing-item-time"]);
            if (item.type === "agentMessage") {
              extras(item, ["type", "id", "phase", "text", "textTruncated"], counts);
              const message = textField(item.text, item.textTruncated, B.textBytes, itemGaps, "source-message-truncated"); check(message);
              items.push({ type: "agentMessage", id, phase: item.phase as "commentary" | "final", text: message, gaps: [...itemGaps].sort() });
            } else if (item.type === "commandExecution") {
              extras(item, ["type", "id", "command", "commandTruncated", "cwd", "status", "exitCode", "durationMs", "output"], counts);
              const commandStatus = item.status === "inProgress" || item.status === "completed"
                || item.status === "failed" || item.status === "declined" ? item.status : "unknown";
              if (commandStatus === "unknown") itemGaps.add("unsupported-status");
              const output = item.output === null || item.output === undefined ? null : object(item.output);
              if (output) extras(output, ["text", "truncated"], counts);
              const command = textField(item.command, item.commandTruncated, B.textBytes, itemGaps, "source-command-truncated");
              const cwd = textField(item.cwd, undefined, B.metadataBytes, itemGaps);
              const outputText = output ? textField(output.text, output.truncated, B.outputBytes, itemGaps, "source-output-truncated") : null;
              check(!output || outputText);
              items.push({ type: "commandExecution", id, command, cwd, output: outputText,
                status: commandStatus, exitCode: (item.exitCode ?? null) as number | null,
                durationMs: (item.durationMs ?? null) as number | null, gaps: [...itemGaps].sort() });
            } else {
              extras(item, ["type", "id", "kind", "agentThreadId", "agentPath"], counts);
              const kind = item.kind === "started" || item.kind === "completed" ? item.kind : "unknown";
              if (kind === "unknown") itemGaps.add("unsupported-status");
              const agentPath = textField(item.agentPath, undefined, B.metadataBytes, itemGaps);
              items.push({ type: "subAgentActivity", id, kind, agentThreadId: protectedId(item.agentThreadId), agentPath, gaps: [...itemGaps].sort() });
            }
          }
          if (counts.has("unsupported-field")) turnGaps.add("unsupported-field-omitted");
          return { id: protectedId(turn.id), status, startedAtSec: turn.startedAt ?? null,
            completedAtSec: turn.completedAt ?? null, durationMs: turn.durationMs ?? null,
            omitted: omitted(counts), gaps: [...turnGaps].sort(), items };
        });
        if (pageCounts.has("unsupported-field")) gaps.add("unsupported-field-omitted");
        identityPages.push({ thread, requested, retrievedAt: page.retrievedAt, page: returnedPage });
        return { requested, retrievedAt: page.retrievedAt,
          response: { thread: threadSnapshot, page: returnedPage, turns },
          omitted: omitted(pageCounts), gaps: [...gaps].sort() };
      });
      return { thread, outcome: scan.outcome, reason: scan.reason, pages };
    });
    const result = {
      schemaVersion: 1, recordType: "desktop-visible-bundle", sourceInterface: "codex-app.read_thread",
      collector: { id: "thoth-desktop-visible-v1", version: 1 }, runtimeEvidence, selection, scans,
      filtering: { profile: "desktop-visible-v1", policyDigest: desktopPolicyDigest(config.redaction), ruleIds: ids,
        prefilterIdentityDigest: desktopHistoryDigest({ domain: "thoth-desktop-prefilter-identity-v1", runtimeEvidence: raw.runtimeEvidence, selection, pages: identityPages }),
        metadataRedacted, omitted: [] },
    };
    assertHistoryRedacted(result, rules);
    // Break intentional shared references in our own plain-data result before strict admission.
    return requireDesktopHistoryBundle(JSON.parse(JSON.stringify(result)));
  } catch { throw new DesktopHistoryError(); }
}
