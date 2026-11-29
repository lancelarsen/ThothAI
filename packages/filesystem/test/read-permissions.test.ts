import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";

const execute = promisify(execFile);

test("artifact reads need no write grant and denied reads identify the requested path", async () => {
  const scratch = resolve("work/test-fixtures");
  await mkdir(scratch, { recursive: true });
  const project = await mkdtemp(join(scratch, "read permissions "));
  await writeFile(join(project, "guide.md"), "Owner's existing guide\n");
  const moduleUrl = new URL("../src/project-files.js", import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { writeFile } from 'node:fs/promises';
    const { canonicalProjectRoot, readArtifact } = await import(${JSON.stringify(moduleUrl)});
    const project = process.argv[1];
    try {
      const root = await canonicalProjectRoot(project);
      const file = await readArtifact(root, 'guide.md');
      assert.equal(file.bytes.toString(), "Owner's existing guide\\n");
      await assert.rejects(writeFile(project + '/unexpected.md', 'write'), { code: 'ERR_ACCESS_DENIED' });
      process.stdout.write(JSON.stringify({ read: true, writeDenied: true }));
    } catch (error) {
      process.stdout.write(JSON.stringify({ code: error.code, message: error.message, cause: error.cause?.code }));
    }
  `;
  // Grant only compiled source reads first. The project is outside that grant.
  const args = ["--permission", `--allow-fs-read=${resolve("dist")}`, `--allow-fs-read=${resolve("node_modules")}`, `--allow-fs-read=${resolve("package.json")}`];
  const denied = await execute(process.execPath, [...args, "--input-type=module", "--eval", script, project]);
  const failure = JSON.parse(denied.stdout) as { code: string; message: string; cause: string };
  assert.equal(failure.code, "io-error");
  assert.equal(failure.cause, "ERR_ACCESS_DENIED");
  assert.ok(failure.message.includes(JSON.stringify(project)));
  assert.match(failure.message, /resolve the project root/);
  assert.match(failure.message, /permission to read/);
  assert.ok(!failure.message.includes("Owner's existing guide"));

  const allowed = await execute(process.execPath, [...args, `--allow-fs-read=${project}`, "--input-type=module", "--eval", script, project]);
  assert.deepEqual(JSON.parse(allowed.stdout), { read: true, writeDenied: true });
  assert.equal(await readFile(join(project, "guide.md"), "utf8"), "Owner's existing guide\n");
});
