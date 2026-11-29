import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { test } from "node:test";
import { hostEnvironmentKey, hostPathKey, supportedCodexPlatform, supportsCodexRuntime, SUPPORTED_CODEX_REVIEW_RUNTIME, verifyCodexRuntime } from "../src/runtime-policy.js";

test("Codex platform selection covers Mac, Windows, and Linux on x64 and ARM64", () => {
  for (const platform of ["win32", "darwin", "linux"] as const) {
    for (const architecture of ["x64", "arm64"]) assert.equal(supportedCodexPlatform(platform, architecture), true);
  }
  assert.equal(supportedCodexPlatform("freebsd", "x64"), false);
  assert.equal(supportedCodexPlatform("linux", "ia32"), false);
});

test("path and environment comparison preserve Unix case while retaining Windows behavior", () => {
  for (const platform of ["darwin", "linux"] as const) {
    assert.notEqual(hostPathKey("/Projects/App", platform), hostPathKey("/projects/app", platform));
    assert.equal(hostEnvironmentKey("codex_home", platform), "codex_home");
  }
  assert.equal(hostPathKey("C:/Projects/App", "win32"), "c:/projects/app");
  assert.equal(hostEnvironmentKey("codex_home", "win32"), "CODEX_HOME");
});

test("unbound runtime identity retains the legacy policy and rejects arbitrary versions or bytes", () => {
  assert.equal(supportsCodexRuntime(SUPPORTED_CODEX_REVIEW_RUNTIME), true);
  assert.equal(supportsCodexRuntime({ ...SUPPORTED_CODEX_REVIEW_RUNTIME, version: "0.0.0" }), false);
  assert.equal(supportsCodexRuntime({ ...SUPPORTED_CODEX_REVIEW_RUNTIME, executableSha256: "a".repeat(64) }), false);
});

test("an unrelated installed executable is refused before its version can establish trust", async () => {
  const sha256 = createHash("sha256").update(await readFile(process.execPath)).digest("hex");
  await assert.rejects(verifyCodexRuntime(process.execPath, sha256), /supported verified build/);
});

test("a launcher descriptor binds exact bytes and path but cannot invent the executable's reported version", async () => {
  const sha256 = createHash("sha256").update(await readFile(process.execPath)).digest("hex");
  const engine = process.platform === "win32" ? "powershell" : "python";
  const prefix = [`--native-${engine}`, process.execPath, `--native-${engine}-sha256`, sha256,
    "--native-git", process.execPath, "--native-git-sha256", sha256,
    "--native-codex", process.execPath, "--native-codex-sha256", sha256,
    "--native-codex-version", SUPPORTED_CODEX_REVIEW_RUNTIME.version, "helper"];
  const contextUrl = new URL("../../filesystem/src/launch-context.js", import.meta.url).href;
  const policyUrl = new URL("../src/runtime-policy.js", import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    const context = await import(${JSON.stringify(contextUrl)});
    await context.consumeNativeLaunchPrefix(${JSON.stringify(prefix)});
    const policy = await import(${JSON.stringify(policyUrl)});
    const identity = {version: ${JSON.stringify(SUPPORTED_CODEX_REVIEW_RUNTIME.version)}, executableSha256: ${JSON.stringify(sha256)}};
    assert.equal(policy.supportsCodexRuntime(identity), true);
    assert.equal(policy.supportsCodexRuntime({...identity, executableSha256: '0'.repeat(64)}), false);
    await assert.rejects(policy.verifyCodexRuntime(process.execPath + '.other', identity.executableSha256), /differs from the trusted launcher binding/);
    await assert.rejects(policy.verifyCodexRuntime(process.execPath, identity.executableSha256), /different protocol version/);
    process.stdout.write('verified');
  `;
  const result = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", script], { timeout: 15000, windowsHide: true });
  assert.equal(result.stdout, "verified");
});
