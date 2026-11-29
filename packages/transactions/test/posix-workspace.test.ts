import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";

const execute = promisify(execFile);
const options = { skip: process.platform === "win32", timeout: 120000 };
const contextUrl = new URL("../../filesystem/src/launch-context.js", import.meta.url).href;
const workspaceUrl = new URL("../src/workspace.js", import.meta.url).href;
const transactionUrl = new URL("../src/index.js", import.meta.url).href;
const previewUrl = new URL("../../reconcile/src/preview.js", import.meta.url).href;
const contentUrl = new URL("../../contracts/src/reconciliation.js", import.meta.url).href;

// The worker opens the production Node-to-Python backend in a separate process.
const worker = `
  const command = JSON.parse(process.argv[1]);
  const {consumeNativeLaunchPrefix} = await import(${JSON.stringify(contextUrl)});
  await consumeNativeLaunchPrefix(command.prefix);
  const {openWorkspace} = await import(${JSON.stringify(workspaceUrl)});
  const {prepareUpdate,resumeUpdate} = await import(${JSON.stringify(transactionUrl)});
  const {previewProject} = await import(${JSON.stringify(previewUrl)});
  const {contentOf} = await import(${JSON.stringify(contentUrl)});
  const workspace = await openWorkspace({
    projectRoot: command.projectRoot, storageRoot: command.storageRoot,
    projectId: 'posix-project', checkoutId: 'posix-checkout',
    creationPolicy: command.operation === 'initialize' ? 'initialize' : 'existing-only',
    checkpoint: async (name, detail) => {
      if (command.interrupt && name === 'move.after' && detail?.edge === 'retain-original') process.exit(73);
    },
  });
  try {
    let result;
    if (command.operation === 'initialize' || command.operation === 'prepare') {
      const state = await workspace.withExclusiveLock(() => workspace.readInstallation());
      const first = command.operation === 'initialize';
      const incoming = first ? {'managed.md':'original\\n'} : {'managed.md':'replacement\\n','docs/nested/new.md':'created\\n'};
      const request = {
        schemaVersion: 1, recordType: 'reconciliation-request',
        projectId: state.projectId, checkoutId: state.checkoutId, taskId: 'posix-integration',
        fromVersion: state.installedVersion, toVersion: first ? 'v1' : 'v2',
        artifacts: Object.entries(incoming).map(([path, text]) => ({
          path, ownership: 'managed',
          baseline: state.artifacts.find(item => item.path === path)?.baseline ?? null,
          incoming: contentOf(Buffer.from(text)),
        })),
      };
      result = await prepareUpdate(workspace, await previewProject(command.projectRoot, request));
      if (first) {
        if (result.status !== 'prepared') throw new Error('Initialization did not prepare managed content.');
        result = await resumeUpdate(workspace, result.transactionId);
      }
    } else if (command.operation === 'resume') {
      result = await resumeUpdate(workspace, command.transactionId);
    } else {
      result = await workspace.withExclusiveLock(async () => ({
        state: await workspace.readInstallation(), pending: await workspace.pendingTransactions(),
        managed: await workspace.inspect('managed.md'), nested: await workspace.inspect('docs/nested/new.md'),
      }));
    }
    process.stdout.write(JSON.stringify(result));
  } finally { await workspace.close(); }
`;

interface Fixture { projectRoot: string; storageRoot: string; prefix: string[] }
async function fixture(): Promise<Fixture> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "thoth-posix-workspace-")));
  const projectRoot = join(directory, "project with spaces"), storageRoot = join(directory, "private storage");
  await Promise.all([mkdir(projectRoot, { mode: 0o700 }), mkdir(storageRoot, { mode: 0o700 })]);
  await writeFile(join(projectRoot, "owner.txt"), "preserved owner content\n");
  const python = await realpath(process.env.THOTH_TEST_PYTHON ?? "/usr/bin/python3");
  const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const prefix = ["--native-python", python, "--native-python-sha256", hash(await readFile(python)),
    "--native-git", process.execPath, "--native-git-sha256", hash(await readFile(process.execPath)), "helper"];
  return { projectRoot, storageRoot, prefix };
}

async function run(current: Fixture, command: Record<string, unknown>): Promise<any> {
  const result = await execute(process.execPath, ["--input-type=module", "--eval", worker, JSON.stringify({ ...current, ...command })],
    { timeout: 45000, maxBuffer: 4 * 1024 * 1024 });
  return JSON.parse(result.stdout);
}

test("POSIX workspace publishes existing and nested files across fresh processes and repeats unchanged", options, async () => {
  const current = await fixture();
  assert.equal((await run(current, { operation: "initialize" })).status, "applied");
  const before = await run(current, { operation: "snapshot" });
  assert.equal(before.state.revision, 1);
  const prepared = await run(current, { operation: "prepare" });
  assert.equal(prepared.status, "prepared");
  assert.equal((await run(current, { operation: "resume", transactionId: prepared.transactionId })).status, "applied");
  assert.equal(await readFile(join(current.projectRoot, "managed.md"), "utf8"), "replacement\n");
  assert.equal(await readFile(join(current.projectRoot, "docs/nested/new.md"), "utf8"), "created\n");
  const after = await run(current, { operation: "snapshot" });
  assert.equal(after.state.revision, 2);
  assert.deepEqual(after.pending, []);
  assert.equal((await run(current, { operation: "prepare" })).status, "no-change");
  assert.deepEqual(await run(current, { operation: "snapshot" }), after);
  assert.equal(await readFile(join(current.projectRoot, "owner.txt"), "utf8"), "preserved owner content\n");
});

test("POSIX workspace recovers the original receipt after worker exit following a retained-original move", options, async () => {
  const current = await fixture();
  await run(current, { operation: "initialize" });
  const prepared = await run(current, { operation: "prepare" });
  assert.equal(prepared.status, "prepared");
  await assert.rejects(run(current, { operation: "resume", transactionId: prepared.transactionId, interrupt: true }), { code: 73 });
  // EOF lets the native owner release its lock after the killed Node worker.
  let resumed: any;
  for (let attempt = 0; attempt < 10; attempt++) {
    try { resumed = await run(current, { operation: "resume", transactionId: prepared.transactionId }); break; }
    catch (error) {
      if (attempt === 9 || !/busy|lock.*held|lock.*unavailable|temporarily unavailable/i.test(String(error))) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  assert.equal(resumed.status, "applied");
  assert.equal(await readFile(join(current.projectRoot, "managed.md"), "utf8"), "replacement\n");
  assert.equal(await readFile(join(current.projectRoot, "docs/nested/new.md"), "utf8"), "created\n");
  assert.deepEqual((await run(current, { operation: "snapshot" })).pending, []);
  assert.equal(await readFile(join(current.projectRoot, "owner.txt"), "utf8"), "preserved owner content\n");
});
