import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { prepareCodexCapture, validateCaptureThread } from "../src/capture-transport.js";

test("capture refuses an unbound installed executable with the existing public error code", async () => {
  const scratch = resolve("work/capture-transport-tests");
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, "runtime-"));
  const projectRoot = join(directory, "project"), codexHome = join(directory, "home");
  await Promise.all([mkdir(projectRoot), mkdir(codexHome)]);
  await assert.rejects(prepareCodexCapture({ executable: process.execPath, projectRoot, codexHome }), { code: "capture-runtime-unsupported" });
  assert.deepEqual(await readdir(projectRoot), []);
  assert.deepEqual(await readdir(codexHome), []);
});

test("capture thread scope follows the platform's case rules", () => {
  const projectRoot = resolve("work/capture-thread-scope");
  const response = {
    cwd: projectRoot,
    thread: { id: "thread", cwd: projectRoot, ephemeral: true, turns: [] },
    sandbox: { type: "readOnly", networkAccess: false },
    approvalPolicy: "never", model: "controlled", modelProvider: "controlled",
  };
  assert.equal(validateCaptureThread(response, projectRoot), "thread");
  const differentCase = { ...response, cwd: projectRoot.toUpperCase(), thread: { ...response.thread, cwd: projectRoot.toUpperCase() } };
  if (process.platform === "win32") assert.equal(validateCaptureThread(differentCase, projectRoot), "thread");
  else assert.throws(() => validateCaptureThread(differentCase, projectRoot), { code: "capture-host-scope" });
});
