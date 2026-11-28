import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { CAPTURE_BOUNDS, CaptureError, captureBytes, captureCheck, captureCoverage, captureDigest, captureFileHash, captureName,
  requireCaptureHeader, requireCaptureRequest, requireCaptureSegment, requireCaptureCommit, requireLiveObservation, requireCaptureTerminal,
  type CaptureGapCode, type CaptureHeaderV2, type CaptureCommitV2, type CaptureSegmentV2, type CaptureTerminalV2, type LiveObservationV2, type CaptureRequestV1 } from "../../contracts/src/capture.js";
import { prepareCodexCapture, validateCaptureThread, validateCaptureTurn, captureObject, type PreparedCaptureTransport, type CaptureConnection } from "../../codex/src/capture-transport.js";
import { CaptureProtocolError, type CaptureFrame, type CaptureRequestHooks, type CaptureRequestIntent } from "../../codex/src/capture-protocol.js";
import { assertHistoryRedacted, redactText } from "./normalize.js";
import { selectCaptureEvent, type CaptureSelection } from "./capture-selection.js";
import { ensureCaptureArchive, openCaptureStore, type CaptureCheckpoint } from "./capture-store.js";
import { captureCatalog, reserveCaptureCapacity } from "./capture-catalog.js";
import { captureSummary, CAPTURE_LIMITATIONS } from "./capture.js";

interface RunOptions { initializeArchive?: boolean; checkpoint?: CaptureCheckpoint; signal?: AbortSignal }
interface QueuedObservation { observation: LiveObservationV2; queuedAt: number; scope: "admitted" | "pending"; bytes: number }

/** Production entrypoint has no synthetic transport or executable-pin override. */
export async function runHistoryCapture(projectRoot: string, storageRoot: string, input: unknown,
  launch: { executable: string; codexHome: string }, options: RunOptions = {}) {
  const request = requireCaptureRequest(input), prepared = await prepareCodexCapture({ ...launch, projectRoot });
  return executeCaptureSession(prepared, storageRoot, request, options);
}

/** Internal orchestration seam. Tests supply an explicitly synthetic connection, never a CLI bypass. */
export async function executeCaptureSession(prepared: PreparedCaptureTransport, storageRoot: string, input: unknown, options: RunOptions = {}) {
  const request = requireCaptureRequest(input), checkpoint = options.checkpoint, initialize = options.initializeArchive === true, signal = options.signal;
  const rules = request.redaction.rules;
  // Protected scope/policy labels must not leak through the separate archive initialization path.
  assertHistoryRedacted({ captureId: request.captureId, archiveId: request.archiveId, projectId: request.projectId, checkoutId: request.checkoutId,
    taskId: request.taskId, ruleIds: rules.map(rule => rule.ruleId), runtime: prepared.runtime }, rules);
  await ensureCaptureArchive(prepared.projectRoot, storageRoot, request, initialize);
  const store = await openCaptureStore(storageRoot, request, { captureId: request.captureId, owner: true, createLock: true, ...(checkpoint ? { checkpoint } : {}) });
  let connection: CaptureConnection | undefined, header: CaptureHeaderV2 | undefined;
  let timer: ReturnType<typeof setInterval> | undefined, failure: unknown, closing = false;
  let firstCaptureError: CaptureError | undefined;
  let flushing: Promise<void> = Promise.resolve(), hookWork: Promise<void> = Promise.resolve(), flushPending = false;
  const queue: QueuedObservation[] = []; let queueBytes = 0, sequence = 0, rootThread: string | null = null, rootTurn: string | null = null;
  let task: CaptureTerminalV2["task"] = "unknown", transport: CaptureTerminalV2["transport"] = "unknown";
  const selected = new Set<string>(), foreign = new Set<string>(), requests = new Map<number, "thread/start" | "turn/start">();
  const observedTerminals = new Map<string, Set<string>>(), parents = new Map<string, string>();
  const sessionGaps = new Set<CaptureGapCode>(); let rootTerminalObserved = false, scopeRevoked = false;
  const startedAt = Date.now(); let modelRequestsSent = 0;
  function retainCaptureError(error: unknown) {
    if (error instanceof CaptureError) { firstCaptureError ??= error; failure = firstCaptureError; }
  }
  function recordFailure(error: unknown) {
    retainCaptureError(error); failure = firstCaptureError ?? error;
  }
  function monotonic() { return connection?.monotonicNow() ?? null; }
  function omission(o: LiveObservationV2, reason: CaptureGapCode): LiveObservationV2 {
    return { ...o, eventType: "omitted", threadId: null, turnId: null, itemId: null, occurredAt: null, occurrenceSource: null,
      representation: "omitted", payload: {}, retainedSha256: captureDigest({}), redactions: [], gaps: [reason] };
  }
  function make(source: LiveObservationV2["source"], selectedEvent: CaptureSelection, observedMonotonicNs: string | null): LiveObservationV2 {
    return { schemaVersion: 2, id: captureDigest(source), source, receivedAt: selectedEvent.receivedAt, observedAt: selectedEvent.receivedAt ?? new Date().toISOString(), observedMonotonicNs,
      occurredAt: selectedEvent.occurredAt, occurrenceSource: selectedEvent.occurrenceSource, eventType: selectedEvent.eventType,
      ...selectedEvent.entity, representation: selectedEvent.representation, payload: selectedEvent.payload,
      retainedSha256: captureDigest(selectedEvent.payload), redactions: selectedEvent.redactions, gaps: selectedEvent.gaps };
  }
  function source(direction: LiveObservationV2["source"]["direction"], rpcId: number | null): LiveObservationV2["source"] {
    captureCheck(header, "capture-header-missing"); captureCheck(++sequence <= CAPTURE_BOUNDS.observations, "capture-observation-bound");
    return { kind: "live", captureId: header.captureId, connectionId: header.connectionId, sequence, direction, rpcId };
  }
  function emptySelection(receivedAt: string | null): CaptureSelection {
    return { classification: "omitted", eventType: "omitted", entity: { threadId: null, turnId: null, itemId: null }, receivedAt,
      occurredAt: null, occurrenceSource: null, representation: "omitted", payload: {}, redactions: [], gaps: [] };
  }
  function settle(force: boolean) {
    // Relationships are observed independently of queue order; no receiver-list parent inference.
    let changed = true;
    while (changed) {
      changed = false;
      if (request.source.lineage !== "observed-descendants") break;
      for (const entry of queue) {
        const o = entry.observation; let parent: string | null = null, child: string | null = null;
        if (o.eventType === "thread/started" && typeof o.payload.parentThreadId === "string") { parent = o.payload.parentThreadId; child = o.threadId; }
        if ((o.eventType === "item/started" || o.eventType === "item/completed") && o.payload.itemType === "subAgentActivity" && typeof o.payload.agentThreadId === "string") { parent = o.threadId; child = o.payload.agentThreadId; }
        if (parent && child && selected.has(parent) && !foreign.has(parent) && !foreign.has(child) && !selected.has(child)) {
          captureCheck(selected.size < CAPTURE_BOUNDS.threads, "capture-thread-bound"); selected.add(child); parents.set(child, parent); changed = true;
        }
      }
    }
    for (const entry of queue) {
      const o = entry.observation;
      if (o.threadId && foreign.has(o.threadId)) { entry.observation = omission(o, "out-of-scope"); entry.scope = "admitted"; continue; }
      if (entry.scope === "pending") {
        if (o.threadId && foreign.has(o.threadId)) { entry.observation = omission(o, "out-of-scope"); entry.scope = "admitted"; }
        else if (o.threadId && selected.has(o.threadId)) entry.scope = "admitted";
        else if (force || Date.now() - entry.queuedAt >= CAPTURE_BOUNDS.quarantineMs) { entry.observation = omission(o, rootThread ? "out-of-scope" : "scope-unresolved"); entry.scope = "admitted"; }
      }
      if (entry.scope === "admitted" && entry.observation.eventType === "turn/completed" && o.threadId && o.turnId) {
        const key = `${o.threadId}\n${o.turnId}`, statuses = observedTerminals.get(key) ?? new Set<string>();
        if (["completed", "failed", "interrupted"].includes(String(o.payload.status))) statuses.add(String(o.payload.status));
        observedTerminals.set(key, statuses); updateTask();
      }
    }
  }
  function updateTask() {
    if (rootThread === null || rootTurn === null) return;
    const statuses = observedTerminals.get(`${rootThread}\n${rootTurn}`);
    rootTerminalObserved = Boolean(statuses?.size);
    task = statuses?.size === 1 ? [...statuses][0]! as CaptureTerminalV2["task"] : "unknown";
    if (statuses && statuses.size > 1) sessionGaps.add("conflicting-turn-completion");
  }
  function revokeScope(threadId: string) {
    foreign.add(threadId); let expanded = true;
    while (expanded) { expanded = false; for (const [child, parent] of parents) if (foreign.has(parent) && !foreign.has(child)) { foreign.add(child); expanded = true; } }
    if ([...foreign].some(id => selected.has(id))) {
      scopeRevoked = true; recordFailure(new CaptureError("capture-scope-revoked")); sessionGaps.add("late-foreign-scope"); connection?.pause();
    }
    settle(false);
  }
  function enqueue(observation: LiveObservationV2, scope: QueuedObservation["scope"]) {
    captureCheck(header, "capture-header-missing");
    if (captureBytes(observation).length > CAPTURE_BOUNDS.observationBytes) observation = omission(observation, "oversized-item");
    assertHistoryRedacted(observation, rules); requireLiveObservation(observation, header);
    const bytes = captureBytes(observation).length;
    captureCheck(queue.length < CAPTURE_BOUNDS.queueFrames && queueBytes + bytes <= CAPTURE_BOUNDS.queueBytes, "capture-queue-bound");
    queue.push({ observation, scope, bytes, queuedAt: Date.now() }); queueBytes += bytes;
    settle(false);
    if (queue.length >= CAPTURE_BOUNDS.queueFrames * 0.75 || queueBytes >= CAPTURE_BOUNDS.queueBytes * 0.75) connection?.pause();
  }
  function onFrame(frame: CaptureFrame) {
    try { consumeFrame(frame); }
    catch (error) { retainCaptureError(error); throw error; }
  }
  function consumeFrame(frame: CaptureFrame) {
    captureCheck(!closing, "capture-after-close"); const value = frame.value;
    if (typeof value.method === "string") {
      if (value.method === "thread/started") {
        const p = value.params as Record<string, unknown> | undefined, thread = p?.thread as Record<string, unknown> | undefined;
        if (thread && typeof thread.id === "string" && typeof thread.cwd === "string"
          && (!isAbsolute(thread.cwd) || resolve(thread.cwd).toLowerCase() !== prepared.projectRoot.toLowerCase())) revokeScope(thread.id);
      }
      const projected = selectCaptureEvent(value, rules, frame.receivedAt);
      if (projected.classification === "refuse") {
        captureCheck(projected.code === "event-bound-exceeded", "capture-event-refused");
        const o = make(source("incoming", null), emptySelection(frame.receivedAt), frame.observedMonotonicNs); enqueue(omission(o, "oversized-item"), "admitted"); return;
      }
      const o = make(source("incoming", null), projected, frame.observedMonotonicNs);
      enqueue(o, projected.entity.threadId ? "pending" : "admitted"); return;
    }
    const rpcId = typeof value.id === "number" ? value.id : null, method = rpcId === null ? undefined : requests.get(rpcId);
    let o = make(source("incoming", rpcId), emptySelection(frame.receivedAt), frame.observedMonotonicNs);
    if (method && value.result !== undefined && value.error === undefined) {
      if (method === "thread/start") { rootThread = validateCaptureThread(value.result, prepared.projectRoot); selected.add(rootThread); captureCheck(!foreign.has(rootThread), "capture-host-scope"); }
      else { rootTurn = validateCaptureTurn(value.result); updateTask(); }
      const response = captureObject(value.result);
      const settings = method === "thread/start" ? { model: redactText(String(response.model), rules).text, modelProvider: redactText(String(response.modelProvider), rules).text, approvalPolicy: "never", sandbox: "read-only", ephemeral: true } : null;
      const payload = { method, state: "accepted", settings };
      const redactions = method === "thread/start" ? ["model", "modelProvider"].flatMap(field => [...new Set(redactText(String(response[field]), rules).ranges.map(range => range.ruleId))].map(ruleId => ({ ruleId, field: `/payload/settings/${field}` }))) : [];
      o = { ...o, eventType: "request/accepted", threadId: rootThread, turnId: method === "turn/start" ? rootTurn : null,
        representation: redactions.length ? "redacted-fields" : "control", payload, retainedSha256: captureDigest(payload), redactions };
    } else o = omission(o, method ? "request-acceptance-unknown" : "connection-initialization-omitted");
    enqueue(o, "admitted");
  }
  async function flushNow(force: boolean) {
    captureCheck(header, "capture-header-missing"); captureCheck(!scopeRevoked, "capture-scope-revoked"); settle(force);
    while (queue[0]?.scope === "admitted") {
      const held = await store.begin(prepared.projectRoot, header); captureCheck(held, "capture-admission-lost");
      try {
        store.installation(held, request.checkoutId, header); const catalog = await captureCatalog(store), state = catalog.captures.get(store.key); captureCheck(state && state.terminal === null, "capture-already-closed");
        const observations: LiveObservationV2[] = [];
        for (const entry of queue) {
          if (entry.scope !== "admitted" || observations.length === CAPTURE_BOUNDS.segmentObservations) break;
          const candidate = [...observations, entry.observation];
          if (captureBytes({ schemaVersion: 2, recordType: "history-capture-segment", captureId: request.captureId, ordinal: state.commits.length,
            firstSequence: candidate[0]!.source.sequence, lastSequence: candidate.at(-1)!.source.sequence, observations: candidate }).length > CAPTURE_BOUNDS.segmentBytes) break;
          observations.push(entry.observation);
        }
        captureCheck(observations.length > 0 && observations[0]!.source.sequence === state.throughSequence + 1, "capture-sequence-conflict");
        const segment: CaptureSegmentV2 = { schemaVersion: 2, recordType: "history-capture-segment", captureId: request.captureId, ordinal: state.commits.length,
          firstSequence: observations[0]!.source.sequence, lastSequence: observations.at(-1)!.source.sequence, observations };
        requireCaptureSegment(segment, header);
        const commit: CaptureCommitV2 = { schemaVersion: 2, recordType: "history-capture-commit", captureId: request.captureId, ordinal: segment.ordinal, previousCommitSha256: state.headSha256,
          headerSha256: state.headerSha256, segments: [{ ordinal: segment.ordinal, sha256: captureFileHash(segment), firstSequence: segment.firstSequence, lastSequence: segment.lastSequence }],
          throughSequence: segment.lastSequence, coverage: captureCoverage([...state.observations, ...observations]), committedAt: new Date().toISOString() };
        requireCaptureCommit(commit); assertHistoryRedacted(segment, rules); assertHistoryRedacted(commit, rules);
        const segmentName = captureName(store.key, "segment", segment.ordinal), commitName = captureName(store.key, "commit", segment.ordinal);
        reserveCaptureCapacity(catalog, [{ name: segmentName, bytes: captureBytes(segment) }, { name: commitName, bytes: captureBytes(commit) }], store.key, false);
        captureCheck(!scopeRevoked, "capture-scope-revoked");
        await store.publish(segmentName, segment, () => captureCheck(!scopeRevoked, "capture-scope-revoked")); await checkpoint?.("capture-segment-published", { ordinal: segment.ordinal, sequence: segment.lastSequence });
        captureCheck(!scopeRevoked, "capture-scope-revoked");
        await store.publish(commitName, commit, () => captureCheck(!scopeRevoked, "capture-scope-revoked")); await checkpoint?.("capture-commit-published", { ordinal: commit.ordinal, sequence: commit.throughSequence });
        const after = (await captureCatalog(store)).captures.get(store.key)!; captureCheck(after.headSha256 === captureFileHash(commit), "capture-commit-unconfirmed");
        for (const entry of queue.splice(0, observations.length)) queueBytes -= entry.bytes;
        await store.verify();
      } finally { await store.end(); }
    }
    if (queue.length < CAPTURE_BOUNDS.queueFrames / 2 && queueBytes < CAPTURE_BOUNDS.queueBytes / 2) connection?.resume();
  }
  function flush(force = false): Promise<void> {
    if (flushPending) return force ? flushing.then(() => flush(true)) : flushing;
    flushPending = true;
    flushing = flushing.then(() => flushNow(force)).finally(() => { flushPending = false; });
    return flushing;
  }
  async function untilCommitted(target: number) {
    const deadline = Date.now() + CAPTURE_BOUNDS.quarantineMs + 10000;
    while (queue.some(entry => entry.observation.source.sequence <= target)) {
      await flush(); captureCheck(Date.now() <= deadline, "capture-intent-not-persisted");
      if (queue.some(entry => entry.observation.source.sequence <= target)) await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  const hooks: CaptureRequestHooks = {
    beforeSend(intent: CaptureRequestIntent) {
      const work = (async () => {
        captureCheck(intent.method === "thread/start" || intent.method === "turn/start", "capture-request-kind"); requests.set(intent.id, intent.method);
        const rawInput = intent.method === "turn/start" ? request.input.text : null, redacted = rawInput === null ? null : redactText(rawInput, rules);
        const payload = { method: intent.method, requestDigest: captureDigest({ method: intent.method, params: intent.params }), input: redacted?.text ?? null, state: "prepared-to-send" };
        const o = make(source("outgoing", intent.id), emptySelection(null), monotonic());
        enqueue({ ...o, eventType: "request/intent", threadId: rootThread, representation: redacted?.ranges.length ? "redacted-fields" : "control", payload, retainedSha256: captureDigest(payload),
          redactions: [...new Set(redacted?.ranges.map(range => range.ruleId) ?? [])].map(ruleId => ({ ruleId, field: "/payload/input" })) }, "admitted");
        await untilCommitted(o.source.sequence); await checkpoint?.("capture-intent-published", { sequence: o.source.sequence });
      })();
      hookWork = work.catch(error => { retainCaptureError(error); throw error; });
      return hookWork;
    },
    onSent(intent) {
      try {
      if (intent.method !== "thread/start" && intent.method !== "turn/start") return;
      if (intent.method === "turn/start") modelRequestsSent++;
      const payload = { method: intent.method, state: "sent" }, o = make(source("recorder", intent.id), emptySelection(null), monotonic());
      enqueue({ ...o, eventType: "request/sent", threadId: rootThread, representation: "control", payload, retainedSha256: captureDigest(payload) }, "admitted");
      } catch (error) { retainCaptureError(error); throw error; }
    },
  };
  try {
    await store.begin(); let catalog = await captureCatalog(store), existing = catalog.captures.get(store.key); await store.end();
    if (existing) {
      captureCheck(existing.header.requestDigest === captureDigest(request), "capture-request-conflict");
      return { schemaVersion: 2, recordType: "history-capture-run", ...captureSummary(existing), replayed: true, modelRequestsSent: 0, nextAction: existing.terminal ? "none" : "recover-without-resending" };
    }
    captureCheck(store.native.lockCreated, "capture-admission-incomplete-no-resend");
    const bound = await store.begin(prepared.projectRoot); captureCheck(bound, "capture-admission-lost");
    try {
      const installation = store.installation(bound, request.checkoutId), binding = await store.binding();
      header = { schemaVersion: 2, recordType: "history-capture", captureId: request.captureId, connectionId: randomUUID(), archiveId: request.archiveId, projectId: request.projectId,
        checkoutId: request.checkoutId, taskId: request.taskId, archiveBindingSha256: binding.sha256, rootIdentity: bound.rootIdentity, storageRootIdentity: store.native.storageRootIdentity,
        vaultIdentity: store.native.vaultIdentity, ...installation, requestDigest: captureDigest(request), inputDigest: captureDigest({ domain: "capture-input", text: request.input.text }),
        runtime: prepared.runtime, policy: { profile: "completed-visible-v1", digest: captureDigest({ domain: "capture-redaction-policy", ...request.redaction }), ruleIds: rules.map(rule => rule.ruleId) },
        lineage: request.source.lineage, execution: request.execution, bounds: CAPTURE_BOUNDS, openedAt: new Date().toISOString(), retention: "until-explicit-removal" };
      requireCaptureHeader(header); assertHistoryRedacted(header, rules); catalog = await captureCatalog(store);
      reserveCaptureCapacity(catalog, [{ name: captureName(store.key, "header"), bytes: captureBytes(header) }], store.key, true);
      await store.publish(captureName(store.key, "header"), header);
    } finally { await store.end(); }
    await checkpoint?.("capture-header-published", {});
    connection = await prepared.open(onFrame);
    timer = setInterval(() => { if (!failure && !closing) void flush().catch(error => { recordFailure(error); connection?.pause(); }); }, CAPTURE_BOUNDS.flushMs);
    await connection.initialize();
    const ready = make(source("recorder", null), emptySelection(null), monotonic()), readyPayload = { handshakeConfirmed: true, configurationInspected: true };
    enqueue({ ...ready, eventType: "connection/ready", representation: "control", payload: readyPayload, retainedSha256: captureDigest(readyPayload) }, "admitted"); await flush();
    captureCheck(!signal?.aborted, "capture-user-interrupted");
    await connection.startThread(hooks); await checkpoint?.("capture-thread-accepted", {}); captureCheck(rootThread, "capture-root-unconfirmed");
    captureCheck(!failure && !signal?.aborted, "capture-user-interrupted");
    await connection.startTurn(rootThread, request.input.text, hooks); await checkpoint?.("capture-turn-accepted", {});
    while (!rootTerminalObserved) {
      if (failure) throw failure; captureCheck(!signal?.aborted, "capture-user-interrupted"); captureCheck(Date.now() - startedAt < CAPTURE_BOUNDS.durationMs, "capture-duration-bound");
      connection.assertAlive(); await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (timer) clearInterval(timer); timer = undefined;
    await hookWork; await flushing; connection.resume(); await connection.close(); transport = "closed"; connection = undefined;
    closing = true; await flush(true);
  } catch (error) {
    recordFailure(error); if (timer) clearInterval(timer); timer = undefined;
    // A protocol timeout cannot cancel an already running beforeSend storage promise.
    await hookWork.catch(() => undefined); await flushing.catch(() => undefined);
    if (connection) {
      if (rootThread && rootTurn && task === "unknown") { try { await connection.interrupt(rootThread, rootTurn); } catch { /* Never resend model work. */ } }
      try { connection.resume(); } catch { /* Failed connections still require their close/final-wait path. */ }
      try { await connection.close(); transport = "closed"; } catch { transport = "failed"; } connection = undefined;
    }
    closing = true;
  } finally {
    if (timer) clearInterval(timer);
    // The final block below owns close on successful admission. Early returns still release the owner.
    if (!header) await store.close();
  }
  if (!header) throw failure ?? new CaptureError("capture-not-admitted");
  try {
    await store.begin(); const catalog = await captureCatalog(store), state = catalog.captures.get(store.key); captureCheck(state, "capture-header-missing");
    const errorCode = failure instanceof CaptureError ? failure.code : failure instanceof CaptureProtocolError ? `capture-protocol-${failure.code}` : failure ? "capture-operation-failed" : null;
    const stopping = classifyCaptureStop(errorCode);
    const collector = stopping.collector;
    const gaps: CaptureGapCode[] = [...new Set<CaptureGapCode>([...sessionGaps, ...(failure ? ["uncommitted-tail-unknown", "request-acceptance-unknown", stopping.gap] as CaptureGapCode[] : [])])];
    const terminal: CaptureTerminalV2 = { schemaVersion: 2, recordType: "history-capture-terminal", captureId: request.captureId, headerSha256: state.headerSha256,
      acceptedHeadSha256: state.headSha256, throughSequence: state.throughSequence, collector, transport, task, gaps, lossAfterSequence: failure ? state.throughSequence : null,
      lossEndKnown: !failure, closedAt: new Date().toISOString(), closureSource: "owner" };
    requireCaptureTerminal(terminal); assertHistoryRedacted(terminal, rules); await store.closure(terminal);
    const final = (await captureCatalog(store)).captures.get(store.key)!; await store.verify();
    return { schemaVersion: 2, recordType: "history-capture-run", ...captureSummary(final), replayed: false,
      status: failure ? "interrupted" : "captured", modelRequestsSent, error: errorCode, limitations: CAPTURE_LIMITATIONS };
  } finally { await store.close(); }
}

export function classifyCaptureStop(code: string | null): { collector: CaptureTerminalV2["collector"]; gap: CaptureGapCode } {
  if (code === null) return { collector: "closed", gap: "uncommitted-tail-unknown" };
  if (code === "capture-admission-lost") return { collector: "admission-lost", gap: "admission-lost" };
  if (["capture-capacity-reserve", "capture-catalog-bound", "capture-open-bound", "capture-lease-busy", "capture-publication-unconfirmed", "capture-stage-readback"].includes(code)) return { collector: "storage-blocked", gap: "storage-blocked" };
  if (code === "capture-user-interrupted") return { collector: "interrupted", gap: "user-interrupted" };
  if (code === "capture-duration-bound") return { collector: "interrupted", gap: "duration-exceeded" };
  if (code === "capture-queue-bound" || code === "capture-observation-bound") return { collector: "interrupted", gap: "queue-exceeded" };
  if (code === "capture-scope-revoked") return { collector: "interrupted", gap: "late-foreign-scope" };
  if (code === "capture-protocol-unsupported-server-request") return { collector: "interrupted", gap: "unsupported-server-request" };
  return { collector: "interrupted", gap: "transport-failed" };
}
