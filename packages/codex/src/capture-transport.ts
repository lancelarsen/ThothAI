import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";
import { captureCheck, CaptureError, captureDigest, captureText, type CaptureHeaderV2 } from "../../contracts/src/capture.js";
import { SUPPORTED_CODEX_REVIEW_RUNTIME } from "./host-review.js";
import { reviewChildEnvironment } from "./review-transport.js";
import { CaptureProtocol, type CaptureFrame, type CaptureRequestHooks } from "./capture-protocol.js";
import { hostEnvironmentKey, hostPathKey, supportedCodexPlatform, verifyCodexRuntime } from "./runtime-policy.js";

export interface CaptureConnection {
  initialize(): Promise<void>;
  startThread(hooks: CaptureRequestHooks): Promise<unknown>;
  startTurn(threadId: string, input: string, hooks: CaptureRequestHooks): Promise<unknown>;
  interrupt(threadId: string, turnId: string): Promise<void>;
  pause(): void; resume(): void; assertAlive(): void; close(): Promise<void>;
  monotonicNow(): string;
}
export interface PreparedCaptureTransport {
  projectRoot: string; runtime: CaptureHeaderV2["runtime"];
  open(onFrame: (frame: CaptureFrame) => void): Promise<CaptureConnection>;
}
export function captureObject(value: unknown): Record<string, unknown> {
  captureCheck(value !== null && typeof value === "object" && !Array.isArray(value), "capture-host-response"); return value as Record<string, unknown>;
}
export function nativeCaptureId(value: unknown): string { captureText(value, 256); captureCheck(!/\s/u.test(value), "capture-native-identifier"); return value; }
export function validateCaptureThread(value: unknown, projectRoot: string): string {
  const response = captureObject(value), thread = captureObject(response.thread), sandbox = captureObject(response.sandbox);
  captureCheck(typeof response.cwd === "string" && isAbsolute(response.cwd) && hostPathKey(resolve(response.cwd)) === hostPathKey(projectRoot)
    && typeof thread.cwd === "string" && isAbsolute(thread.cwd) && hostPathKey(resolve(thread.cwd)) === hostPathKey(projectRoot), "capture-host-scope");
  captureCheck(response.approvalPolicy === "never" && sandbox.type === "readOnly" && (sandbox.networkAccess === undefined || sandbox.networkAccess === false), "capture-host-policy");
  captureText(response.model, 256); captureText(response.modelProvider, 256);
  captureCheck(thread.ephemeral === true && (thread.parentThreadId === undefined || thread.parentThreadId === null)
    && (thread.forkedFromId === undefined || thread.forkedFromId === null), "capture-not-new-root");
  captureCheck(Array.isArray(thread.turns) && thread.turns.length === 0, "capture-not-new-root");
  return nativeCaptureId(thread.id);
}
export function validateCaptureTurn(value: unknown): string {
  const turn = captureObject(captureObject(value).turn); captureCheck(turn.status === "inProgress", "capture-turn-not-accepted"); return nativeCaptureId(turn.id);
}
function within(parent: string, child: string): boolean { const path = relative(parent, child); return path === "" || !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`); }

/** Preflight verifies the selected runtime; open() follows durable capture admission. */
export async function prepareCodexCapture(input: { executable: string; projectRoot: string; codexHome: string }): Promise<PreparedCaptureTransport> {
  const options = { ...input }, env = reviewChildEnvironment(process.env);
  captureCheck(supportedCodexPlatform() && isAbsolute(options.executable), "capture-platform-unsupported");
  const projectRoot = await canonicalProjectRoot(options.projectRoot), codexHome = await canonicalProjectRoot(options.codexHome);
  for (const [key, value] of Object.entries(env)) captureCheck(!value || hostEnvironmentKey(key) !== "CODEX_EXEC_SERVER_URL" && !hostEnvironmentKey(key).startsWith("CODEX_EXEC_SERVER_NOISE"), "capture-execution-environment-unsupported");
  try { await lstat(join(codexHome, "environments.toml")); throw new CaptureError("capture-execution-environment-unsupported"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const binaryRoot = await canonicalProjectRoot(dirname(options.executable)), executable = join(binaryRoot, basename(options.executable));
  captureCheck(!within(projectRoot, executable) && !within(projectRoot, codexHome) && !within(codexHome, projectRoot), "capture-launch-overlap");
  const binary = await readArtifact(binaryRoot, basename(executable), { maxBytes: 512 * 1024 * 1024 });
  captureCheck(binary !== null, "capture-runtime-unsupported");
  try { await verifyCodexRuntime(executable,binary.sha256,env); }
  catch (error) {
    const failure = new CaptureError("capture-runtime-unsupported");
    failure.cause = error;
    throw failure;
  }
  for (const key of Object.keys(env)) if (["CODEX_HOME", "CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED"].includes(hostEnvironmentKey(key))) delete env[key];
  env.CODEX_HOME = codexHome; env.CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED = "1";
  const args = ["app-server", "--strict-config", "--stdio"];
  const runtime = Object.freeze({ version: SUPPORTED_CODEX_REVIEW_RUNTIME.version, executableSha256: binary.sha256,
    launchPolicyDigest: captureDigest({ executable, args, cwd: projectRoot, environmentDigest: captureDigest(env), execution: { sandbox: "read-only", approvalPolicy: "never", ephemeral: true, experimentalRawEvents: false } }) });
  return Object.freeze({ projectRoot, runtime, async open(onFrame: (frame: CaptureFrame) => void): Promise<CaptureConnection> {
    const recheck = await readArtifact(binaryRoot, basename(executable), { maxBytes: 512 * 1024 * 1024 }); captureCheck(recheck?.sha256 === runtime.executableSha256, "capture-runtime-changed");
    const protocol = new CaptureProtocol(spawn(executable, args, { cwd: projectRoot, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }), onFrame);
    return {
      async initialize() {
        const handshake = captureObject(await protocol.request("initialize", { clientInfo: { name: "thoth_capture", version: "0.1.0" }, capabilities: { experimentalApi: true, explicitGatewayOauth: true } }));
        captureCheck(typeof handshake.codexHome === "string" && await canonicalProjectRoot(handshake.codexHome) === codexHome, "capture-home-unconfirmed");
        protocol.initialized();
        const config = captureObject(await protocol.request("config/read", { cwd: projectRoot, includeLayers: true }));
        captureObject(config.config); captureObject(config.origins); captureCheck(Array.isArray(config.layers), "capture-config-unconfirmed");
      },
      async startThread(hooks) { const result = await protocol.request("thread/start", { cwd: projectRoot, ephemeral: true, approvalPolicy: "never", sandbox: "read-only", experimentalRawEvents: false }, hooks); validateCaptureThread(result, projectRoot); return result; },
      async startTurn(threadId, input, hooks) { const result = await protocol.request("turn/start", { threadId, input: [{ type: "text", text: input }] }, hooks); validateCaptureTurn(result); return result; },
      async interrupt(threadId, turnId) { await protocol.request("turn/interrupt", { threadId, turnId }); },
      pause: () => protocol.pause(), resume: () => protocol.resume(), assertAlive: () => protocol.assertAlive(), close: () => protocol.close(),
      monotonicNow: () => protocol.monotonicNow(),
    };
  } });
}
