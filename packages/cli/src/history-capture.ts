import { parseArgs } from "node:util";
import { readArtifact, canonicalProjectRoot } from "../../filesystem/src/project-files.js";
import { CAPTURE_BOUNDS, CaptureError, requireCaptureRequest } from "../../contracts/src/capture.js";
import { runHistoryCapture } from "../../history/src/capture-session.js";
import { captureStatus, recoverCapture } from "../../history/src/capture.js";

const help = `thoth history capture run --project <checkout> --storage <container> --codex-executable <executable> --codex-home <home> (--request <project-relative-json>|--request-stdin) [--initialize] [--json]
thoth history capture status|recover --storage <container> --project-id <id> --archive-id <id> --capture-id <id> [--json]
Run creates one owned read-only Codex thread and supplies one text input. It does not record this Desktop chat. Ctrl+C requests bounded interruption. Recover never starts Codex or resends input. History remains outside the checkout until explicitly removed.
`;

async function stdinRequest(): Promise<Buffer> {
  if (process.stdin.isTTY) throw new CaptureError("capture-request-stdin-required");
  let length = 0; const chunks: Buffer[] = [];
  const timer = setTimeout(() => process.stdin.destroy(new CaptureError("capture-request-input-timeout")), 10000);
  try {
    for await (const chunk of process.stdin) {
      const bytes = Buffer.from(chunk); length += bytes.length;
      if (length > CAPTURE_BOUNDS.requestBytes) throw new CaptureError("capture-request-bound");
      chunks.push(bytes);
    }
    return Buffer.concat(chunks);
  } finally { clearTimeout(timer); process.stdin.destroy(); }
}

export async function historyCaptureCommand(args: string[]): Promise<number> {
  let action = "unknown";
  try {
    const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: {
      project: { type: "string" }, storage: { type: "string" }, "codex-executable": { type: "string" }, "codex-home": { type: "string" },
      request: { type: "string" }, "request-stdin": { type: "boolean" }, initialize: { type: "boolean" },
      "project-id": { type: "string" }, "archive-id": { type: "string" }, "capture-id": { type: "string" },
      json: { type: "boolean" }, help: { type: "boolean", short: "h" },
    } });
    if (values.help) { process.stdout.write(help); return 0; }
    if (positionals.length !== 1 || !["run", "status", "recover"].includes(positionals[0]!) || !values.storage) throw new CaptureError("capture-command-arguments");
    action = positionals[0]!;
    let report: unknown;
    if (action === "run") {
      if (!values.project || !values["codex-executable"] || !values["codex-home"]
        || Boolean(values.request) === Boolean(values["request-stdin"])
        || ["project-id", "archive-id", "capture-id"].some(key => values[key as keyof typeof values] !== undefined)) throw new CaptureError("capture-command-arguments");
      const project = await canonicalProjectRoot(values.project);
      const bytes = values["request-stdin"] ? await stdinRequest() : (await readArtifact(project, values.request!, { maxBytes: CAPTURE_BOUNDS.requestBytes }))?.bytes;
      if (!bytes) throw new CaptureError("capture-request-missing");
      let input: unknown;
      try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch { throw new CaptureError("capture-request-json"); }
      const request = requireCaptureRequest(input), controller = new AbortController();
      const interrupt = () => controller.abort();
      process.on("SIGINT", interrupt); process.on("SIGTERM", interrupt);
      try {
        report = await runHistoryCapture(project, values.storage, request,
          { executable: values["codex-executable"], codexHome: values["codex-home"] },
          { initializeArchive: values.initialize === true, signal: controller.signal });
      } finally { process.off("SIGINT", interrupt); process.off("SIGTERM", interrupt); }
    } else {
      if (!values["project-id"] || !values["archive-id"] || !values["capture-id"]
        || ["project", "codex-executable", "codex-home", "request", "request-stdin", "initialize"].some(key => values[key as keyof typeof values] !== undefined)) throw new CaptureError("capture-command-arguments");
      const identity = { projectId: values["project-id"], archiveId: values["archive-id"], captureId: values["capture-id"] };
      report = action === "status" ? await captureStatus(values.storage, identity) : await recoverCapture(values.storage, identity);
    }
    process.stdout.write(JSON.stringify(report, null, values.json ? 2 : undefined) + "\n");
    return captureCommandExit(action, report);
  } catch (error) {
    process.stdout.write(JSON.stringify({ schemaVersion: 2, recordType: "history-capture-command-report", status: "not-confirmed", action,
      error: error instanceof CaptureError ? error.code : "capture-command-failed",
      nextAction: "Inspect capture status using the same identity. Recover storage if needed; never automatically resend uncertain model input." }) + "\n");
    return 1;
  }
}

export function captureCommandExit(action: string, report: unknown): number {
  const result = report as { status?: string; terminal?: { collector?: string } | null };
  return action === "run" && (result.status === "interrupted" || result.status === "open-or-interrupted"
    || result.terminal != null && result.terminal.collector !== "closed") ? 1 : 0;
}
