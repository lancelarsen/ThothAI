import { parseArgs } from "node:util";
import { CaptureError } from "../../contracts/src/capture.js";
import { readCapturedHistory } from "../../history/src/capture.js";

export async function capturedHistoryReadCommand(args: string[]): Promise<number> {
  try {
    const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: {
      storage: { type: "string" }, "project-id": { type: "string" }, "archive-id": { type: "string" }, "capture-id": { type: "string" },
      view: { type: "string" }, cursor: { type: "string" }, limit: { type: "string" }, json: { type: "boolean" },
    } });
    if (positionals.length || !values.storage || !values["project-id"] || !values["archive-id"] || !values["capture-id"]
      || !values.view || !["observations", "items", "coverage"].includes(values.view)) throw new CaptureError("capture-read-arguments");
    const report = await readCapturedHistory(values.storage, { projectId: values["project-id"], archiveId: values["archive-id"], captureId: values["capture-id"],
      view: values.view as "observations" | "items" | "coverage", ...(values.cursor === undefined ? {} : { cursor: values.cursor }),
      ...(values.limit === undefined ? {} : { limit: Number(values.limit) }) });
    process.stdout.write(JSON.stringify(report, null, values.json ? 2 : undefined) + "\n"); return 0;
  } catch (error) {
    process.stdout.write(JSON.stringify({ schemaVersion: 2, recordType: "history-capture-command-report", status: "not-confirmed", action: "read",
      error: error instanceof CaptureError ? error.code : "capture-read-failed",
      nextAction: "Inspect the existing archive identity and capture status. Reading never initializes, repairs or resends input." }) + "\n"); return 1;
  }
}
