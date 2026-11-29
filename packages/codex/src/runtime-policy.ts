import { execFile } from "node:child_process";
import { basename, dirname } from "node:path";
import { promisify } from "node:util";
import { nativeCodexContext } from "../../filesystem/src/launch-context.js";
import { readArtifact } from "../../filesystem/src/project-files.js";

/** The legacy Windows identity remains valid without a launcher descriptor. */
export const SUPPORTED_CODEX_REVIEW_RUNTIME = Object.freeze({
  version: "0.171.0",
  executableSha256: "cefea4ffee1fff04983a99c0dda99944d8b380e891e740a28b32f4b815a6e0b7",
  sourceCommit: "ccf9be8cc458bd6b8336fe84d68d8893f2691a5e",
});

const execute = promisify(execFile);

export function supportedCodexPlatform(platform = process.platform, architecture: string = process.arch): boolean {
  return ["win32", "darwin", "linux"].includes(platform) && ["x64", "arm64"].includes(architecture);
}

/** A trusted launcher binds a platform build while the protocol policy stays versioned. */
export function supportsCodexRuntime(identity: { version: string; executableSha256: string }): boolean {
  if (identity.version !== SUPPORTED_CODEX_REVIEW_RUNTIME.version) return false;
  const context = nativeCodexContext();
  if (context) {
    return supportedCodexPlatform() && context.platform === process.platform && context.architecture === process.arch
      && context.version === identity.version && context.sha256 === identity.executableSha256;
  }
  return identity.executableSha256 === SUPPORTED_CODEX_REVIEW_RUNTIME.executableSha256;
}

/** Called only after the transport has excluded project-owned executable paths. */
export async function verifyCodexRuntime(executable: string, sha256: string, environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  const identity = { version: SUPPORTED_CODEX_REVIEW_RUNTIME.version, executableSha256: sha256 };
  if (!supportsCodexRuntime(identity)) throw new Error("The selected Codex executable is not the supported verified build.");
  const context = nativeCodexContext();
  if (!context) {
    if (process.platform !== "win32" || process.arch !== "x64") {
      throw new Error("This platform needs a Codex executable bound by the trusted launcher.");
    }
    return;
  }
  if (context.executable !== executable) throw new Error("The selected Codex executable differs from the trusted launcher binding.");
  // Only the externally selected, hash-bound executable may report its version.
  const result = await execute(executable, ["--version"], {
    cwd: dirname(executable), env: { ...environment }, windowsHide: true, timeout: 10000, maxBuffer: 16384,
  });
  if (result.stdout.trim() !== `codex-cli ${context.version}`) {
    throw new Error("The selected Codex executable reports a different protocol version.");
  }
  const rechecked = await readArtifact(dirname(executable), basename(executable), { maxBytes: 512 * 1024 * 1024 });
  if (rechecked?.sha256 !== sha256) throw new Error("The selected Codex executable changed during version verification.");
}

/** Unix paths and environment names retain case; Windows comparison remains folded. */
export function hostPathKey(value: string, platform = process.platform): string {
  return platform === "win32" ? value.replace(/[A-Z]/g, character => character.toLowerCase()) : value;
}

export function hostEnvironmentKey(value: string, platform = process.platform): string {
  return platform === "win32" ? value.toUpperCase() : value;
}
