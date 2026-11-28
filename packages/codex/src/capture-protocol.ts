import type { ChildProcessWithoutNullStreams } from "node:child_process";

export type CaptureMethod = "initialize" | "config/read" | "thread/start" | "turn/start" | "turn/interrupt";
export interface CaptureFrame { value: Record<string, unknown>; receivedAt: string; observedMonotonicNs: string }
export interface CaptureRequestIntent { id: number; method: CaptureMethod; params: Record<string, unknown> }
export interface CaptureRequestHooks {
  beforeSend?(intent: CaptureRequestIntent): Promise<void>;
  onSent?(intent: CaptureRequestIntent): void;
}
export interface CaptureProtocolLimits {
  requestTimeoutMs?: number; shutdownTimeoutMs?: number; maxLineBytes?: number;
  maxOutputBytes?: number; maxErrorBytes?: number; maxBufferBytes?: number;
}
const defaults = { requestTimeoutMs: 20000, shutdownTimeoutMs: 2000, maxLineBytes: 256 * 1024,
  maxOutputBytes: 64 * 1024 * 1024, maxErrorBytes: 1024 * 1024, maxBufferBytes: 1024 * 1024 };
export class CaptureProtocolError extends Error { constructor(readonly code: string) { super(code); } }
interface Pending { id: number; method: CaptureMethod; sent: boolean; resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
function boundedJson(value: unknown): void {
  let nodes = 0;
  const ancestors = new Set<object>();
  const walk = (v: unknown, depth: number): void => {
    if (++nodes > 16384 || depth > 32) throw new CaptureProtocolError("json-bound");
    if (v === null || typeof v === "string" || typeof v === "boolean") return;
    if (typeof v === "number" && Number.isFinite(v)) return;
    if (typeof v !== "object" || ancestors.has(v)) throw new CaptureProtocolError("invalid-json-value");
    const prototype = Object.getPrototypeOf(v);
    if (Array.isArray(v) ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new CaptureProtocolError("invalid-json-value");
    ancestors.add(v);
    for (const key of Reflect.ownKeys(v)) {
      const d = Object.getOwnPropertyDescriptor(v, key)!;
      if (typeof key !== "string" || !("value" in d)) throw new CaptureProtocolError("invalid-json-value");
      if (Array.isArray(v) && key === "length") continue;
      if (!d.enumerable) throw new CaptureProtocolError("invalid-json-value");
      walk(d.value, depth + 1);
    }
    ancestors.delete(v);
  };
  walk(value, 0);
}
function freezeJson<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freezeJson); Object.freeze(value); }
  return value;
}

/** Volatile fixed-method transport. The owner selects/redacts frames before storage.
 * No raw stderr, protocol errors, configuration, or prompts are written here. */
export class CaptureProtocol {
  private readonly limits: typeof defaults;
  private buffer: Buffer = Buffer.alloc(0);
  private receivedBytes = 0;
  private consumedBytes = 0;
  private stderrBytes = 0;
  private readonly monotonicOrigin = process.hrtime.bigint();
  private stamps: { end: number; receivedAt: string; observedMonotonicNs: string }[] = [];
  private sequence = 0;
  private phase: "new" | "initializing" | "handshake" | "ready" = "new";
  private pending: Pending | undefined;
  private failure: CaptureProtocolError | undefined;
  private paused = false;
  private processing = false;
  private closing = false;
  private ended = false;
  private threadRequested = false;
  private turnRequested = false;
  private threadId: string | undefined;
  private turnId: string | undefined;
  private readonly exited: Promise<void>;
  private shutdown: Promise<void> | undefined;

  constructor(private readonly child: ChildProcessWithoutNullStreams,
    private readonly onFrame: (frame: CaptureFrame) => void, limits: CaptureProtocolLimits = {}) {
    this.limits = { ...defaults, ...limits };
    for (const n of Object.values(this.limits)) if (!Number.isSafeInteger(n) || n <= 0) throw new CaptureProtocolError("invalid-protocol-bound");
    if (this.limits.maxBufferBytes < this.limits.maxLineBytes) throw new CaptureProtocolError("invalid-protocol-bound");
    child.stdout.on("data", (chunk: Buffer) => this.receive(chunk));
    child.stderr.on("data", (chunk: Buffer) => { this.stderrBytes += chunk.length; if (this.stderrBytes > this.limits.maxErrorBytes) this.fail("stderr-bound"); });
    child.stdin.on("error", () => this.fail("input-stream-failed"));
    child.on("error", () => this.fail("process-failed"));
    this.exited = new Promise(resolve => child.once("close", (code, signal) => {
      this.ended = true;
      if (!this.closing || this.pending || this.buffer.length || code !== 0 || signal !== null) this.fail("unconfirmed-shutdown");
      resolve();
    }));
  }
  /** Shared clock for received frames and caller-authored observations on this connection. */
  monotonicNow(): string { return (process.hrtime.bigint() - this.monotonicOrigin).toString(); }

  assertAlive(): void {
    if (this.failure) throw this.failure;
    if (this.closing || this.ended || this.child.exitCode !== null || this.child.signalCode !== null) throw new CaptureProtocolError("connection-closed");
  }
  private fail(code: string): void {
    this.failure ??= new CaptureProtocolError(code);
    if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(this.failure); this.pending = undefined; }
    this.buffer = Buffer.alloc(0); this.stamps = [];
    if (!this.ended) { this.child.stdin.end(); this.child.kill(); }
  }
  pause(): void { this.paused = true; this.child.stdout.pause(); }
  resume(): void { this.assertAlive(); this.paused = false; this.processFrames(); if (!this.paused) this.child.stdout.resume(); }
  private receive(chunk: Buffer): void {
    if (this.failure) return;
    this.receivedBytes += chunk.length;
    if (this.receivedBytes > this.limits.maxOutputBytes || this.buffer.length + chunk.length > this.limits.maxBufferBytes || this.stamps.length >= 4096) { this.fail("output-bound"); return; }
    this.stamps.push({ end: this.receivedBytes, receivedAt: new Date().toISOString(), observedMonotonicNs: this.monotonicNow() });
    this.buffer = Buffer.concat([this.buffer, chunk]); this.processFrames();
  }
  private processFrames(): void {
    if (this.processing) return;
    this.processing = true;
    try {
      while (!this.failure && !this.paused) {
        const newline = this.buffer.indexOf(10);
        if (newline < 0) { if (this.buffer.length > this.limits.maxLineBytes) this.fail("frame-bound"); break; }
        if (newline > this.limits.maxLineBytes) { this.fail("frame-bound"); break; }
        const end = this.consumedBytes + newline + 1, stamp = this.stamps.find(s => s.end >= end);
        if (!stamp) { this.fail("invalid-receive-state"); break; }
        const bytes = this.buffer.subarray(0, newline); this.buffer = this.buffer.subarray(newline + 1); this.consumedBytes = end;
        this.stamps = this.stamps.filter(s => s.end > end);
        let value: unknown;
        try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); boundedJson(value); freezeJson(value); }
        catch { this.fail("invalid-protocol-json"); break; }
        if (!object(value) || value.jsonrpc !== undefined && value.jsonrpc !== "2.0") { this.fail("invalid-protocol-envelope"); break; }
        if ("method" in value) {
          if ("id" in value) { this.fail("unsupported-server-request"); break; }
          if (typeof value.method !== "string" || !value.method || value.method.length > 256 || Object.keys(value).some(k => !["method", "params", "jsonrpc", "emittedAtMs"].includes(k))) { this.fail("invalid-protocol-envelope"); break; }
          try { this.onFrame({ value, receivedAt: stamp.receivedAt, observedMonotonicNs: stamp.observedMonotonicNs }); }
          catch { this.fail("frame-consumer-failed"); }
          continue;
        }
        const pending = this.pending, keys = Object.keys(value).filter(k => k !== "jsonrpc").sort().join(",");
        if (!pending || !pending.sent || value.id !== pending.id || (keys !== "id,result" && keys !== "error,id")) { this.fail("unmatched-response"); break; }
        try { this.onFrame({ value, receivedAt: stamp.receivedAt, observedMonotonicNs: stamp.observedMonotonicNs }); }
        catch { this.fail("frame-consumer-failed"); break; }
        if ("error" in value) { this.fail("request-rejected"); break; }
        clearTimeout(pending.timer); this.pending = undefined;
        if (pending.method === "initialize") this.phase = "handshake";
        if (pending.method === "thread/start" && object(value.result) && object(value.result.thread) && typeof value.result.thread.id === "string") this.threadId = value.result.thread.id;
        if (pending.method === "turn/start" && object(value.result) && object(value.result.turn) && typeof value.result.turn.id === "string") this.turnId = value.result.turn.id;
        pending.resolve(value.result);
      }
    } finally { this.processing = false; }
  }
  async request(method: CaptureMethod, params: Record<string, unknown>, hooks: CaptureRequestHooks = {}): Promise<unknown> {
    this.assertAlive();
    if (!["initialize", "config/read", "thread/start", "turn/start", "turn/interrupt"].includes(method)) throw new CaptureProtocolError("unsupported-method");
    if (this.pending) throw new CaptureProtocolError("request-already-pending");
    if (method === "initialize" ? this.phase !== "new" : this.phase !== "ready") throw new CaptureProtocolError("initialization-order");
    const id = ++this.sequence;
    let line: string, frozenParams: Record<string, unknown>;
    try { if (!object(params)) throw new Error(); boundedJson(params); line = JSON.stringify({ id, method, params }) + "\n"; if (Buffer.byteLength(line) > this.limits.maxLineBytes) throw new Error(); frozenParams = freezeJson(JSON.parse(line).params as Record<string, unknown>); }
    catch { throw new CaptureProtocolError("invalid-request"); }
    if (method === "thread/start" && this.threadRequested || method === "turn/start" && (this.turnRequested || !this.threadId || frozenParams.threadId !== this.threadId)
      || method === "turn/interrupt" && (!this.turnId || frozenParams.threadId !== this.threadId || frozenParams.turnId !== this.turnId)) throw new CaptureProtocolError("request-scope-refused");
    if (method === "initialize") this.phase = "initializing";
    if (method === "thread/start") this.threadRequested = true;
    if (method === "turn/start") this.turnRequested = true;
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => this.fail("request-timeout"), this.limits.requestTimeoutMs);
      this.pending = { id, method, sent: false, resolve, reject, timer };
    });
    // Attach a rejection handler before awaiting persistence, so a timeout during
    // the hook is not an unhandled rejection. The caller still receives failure.
    void result.catch(() => {});
    const intent = Object.freeze({ id, method, params: frozenParams });
    try {
      await Promise.race([Promise.resolve(hooks.beforeSend?.(intent)), result.then(() => undefined)]);
      this.assertAlive();
      const pending = this.pending as Pending | undefined;
      if (pending?.id !== id) throw new CaptureProtocolError("request-state-lost");
      pending.sent = true;
      this.child.stdin.write(line, error => {
        if (error) { this.fail("input-stream-failed"); return; }
        try { hooks.onSent?.(intent); } catch { this.fail("send-consumer-failed"); }
      });
    } catch { this.fail("request-preparation-failed"); }
    const value = await result; this.assertAlive(); return value;
  }
  initialized(): void {
    this.assertAlive();
    if (this.phase !== "handshake" || this.pending) throw new CaptureProtocolError("initialization-order");
    this.child.stdin.write('{"method":"initialized","params":{}}\n', error => { if (error) this.fail("input-stream-failed"); });
    this.phase = "ready";
  }
  close(): Promise<void> {
    if (this.shutdown) return this.shutdown;
    this.closing = true;
    if (this.pending) this.fail("closed-with-pending-request");
    // Drain already-received frames too. The bounded consumer may still refuse
    // or pause again; that remains an explicit incomplete shutdown, not data loss.
    this.paused = false;
    this.processFrames();
    this.child.stdin.end();
    this.child.stdout.resume();
    this.shutdown = (async () => {
      const wait = async (): Promise<boolean> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { return await Promise.race([this.exited.then(() => true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), this.limits.shutdownTimeoutMs); })]); }
        finally { if (timer) clearTimeout(timer); }
      };
      if (!await wait()) { this.fail("shutdown-forced"); if (!await wait()) throw new CaptureProtocolError("termination-unconfirmed"); }
      if (this.failure) throw this.failure;
    })();
    return this.shutdown;
  }
}
