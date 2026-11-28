import {nativeGitContext,verifyNativeExecutable} from "../../filesystem/src/launch-context.js";
import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { MAX_ARTIFACT_BYTES } from "../../contracts/src/reconciliation.js";

export type MergeResult =
  | {status: "merged" | "conflict"; bytes: Buffer}
  | {status: "unavailable"; reason: string};

export function classifyMergeExit(code: number | null, signal: string | null, failure?: string): "merged" | "conflict" | "unavailable" {
  if (failure || signal || code === null || code < 0 || code > 127) return "unavailable";
  return code === 0 ? "merged" : "conflict";
}

export async function mergeText(local: Buffer, baseline: Buffer, incoming: Buffer, projectRoot: string): Promise<MergeResult> {
  const root = await realpath(tmpdir());
  const scope = relative(projectRoot, root);
  if (!isAbsolute(scope) && scope !== ".." && !scope.startsWith(`..${sep}`)) {
    return {status:"unavailable", reason:"The merge staging directory would be inside the selected project. Use an external temporary directory."};
  }
  const directory = await mkdtemp(join(root, "thoth-merge-"));
  try {
    const names = ["local", "baseline", "incoming"];
    await Promise.all([local, baseline, incoming].map((bytes, index) => writeFile(join(directory, names[index]!), bytes, {flag:"wx", mode:0o600})));
    const config = join(directory, "empty.gitconfig");
    await writeFile(config, "", {flag:"wx", mode:0o600});
    const args = ["--no-pager", "merge-file", "-p", "--diff3", "-L", "Local", "-L", "Baseline", "-L", "Incoming", ...names];
    const env = {...process.env};
    // Git tracing/configuration variables can write outside staging or change the merge.
    for (const key of Object.keys(env)) if (key.toUpperCase().startsWith("GIT_")) delete env[key];
    Object.assign(env, {GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:config, GIT_CONFIG_COUNT:"0"});
    const selected=nativeGitContext();if(selected)await verifyNativeExecutable(selected);
    return await new Promise<MergeResult>((resolveResult) => {
      const child = spawn(selected?.executable??"git", args, {
        cwd:directory, shell:false, windowsHide:true,
        env,
        stdio:["ignore", "pipe", "pipe"],
      });
      const output: Buffer[] = [];
      let stdoutBytes = 0, stderrBytes = 0;
      let failure: string | undefined;
      const fail = (reason: string) => { failure ??= reason; child.kill(); };
      const timer = setTimeout(() => fail("Git merge exceeded its 10-second limit."), 10000);
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > 3 * MAX_ARTIFACT_BYTES + 65536) fail("Git merge exceeded its output limit.");
        else output.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes > 65536) fail("Git merge exceeded its diagnostic limit.");
      });
      child.on("error", () => { failure = "Git could not be started. A compatible Git installation is required for divergent text."; });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        const status = classifyMergeExit(code, signal, failure);
        if (status === "unavailable") resolveResult({status, reason:failure ?? `Git merge failed with exit ${String(code)}.`});
        else resolveResult({status, bytes:Buffer.concat(output)});
      });
    });
  } finally {
    // Only remove the exact temporary directory created by this invocation.
    const target = await realpath(directory);
    const distance = relative(root, target);
    if (target !== directory || isAbsolute(distance) || distance.startsWith(`..${sep}`) || distance === ".." || !basename(target).startsWith("thoth-merge-")) {
      throw new Error("Temporary merge directory changed identity; cleanup was refused.");
    }
    await rm(target, {recursive:true, force:false});
  }
}
