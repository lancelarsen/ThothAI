import { parseArgs } from "node:util";
import { CaptureError } from "../../contracts/src/capture.js";
import { listHistory } from "../../history/src/index.js";
import { listCapturedHistory } from "../../history/src/capture.js";
import { listAllHistory } from "../../history/src/capture-list.js";

export async function historyListCommand(args: string[]): Promise<number> {
  try {
    const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: {
      storage: { type: "string" }, "project-id": { type: "string" }, "archive-id": { type: "string" }, source: { type: "string" },
      cursor: { type: "string" }, limit: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
    } });
    if (values.help) { process.stdout.write("thoth history list --storage <container> --project-id <id> --archive-id <id> [--source all|imported|captured] [--cursor <token>] [--limit <1..100>] [--json]\nAll is the default. Combined pages use independent sequential snapshots and imported-then-captured order. Restart pagination if either snapshot changes.\n"); return 0; }
    const source = values.source ?? "all";
    if (positionals.length || !values.storage || !values["project-id"] || !values["archive-id"] || !["all", "imported", "captured"].includes(source)) throw new CaptureError("history-list-arguments");
    const request = { projectId: values["project-id"], archiveId: values["archive-id"], ...(values.cursor === undefined ? {} : { cursor: values.cursor }),
      ...(values.limit === undefined ? {} : { limit: Number(values.limit) }) };
    const reader = source === "all" ? listAllHistory : source === "captured" ? listCapturedHistory : listHistory;
    const report = await reader(values.storage, request);
    process.stdout.write(JSON.stringify(report, null, values.json ? 2 : undefined) + "\n"); return 0;
  } catch (error) {
    process.stdout.write(JSON.stringify({ schemaVersion: 2, recordType: "history-list-report", status: "not-confirmed",
      error: error instanceof CaptureError ? error.code : "history-list-failed",
      nextAction: "Check archive identity. Restart pagination without a cursor if either catalog changed; listing never repairs storage." }) + "\n"); return 1;
  }
}
