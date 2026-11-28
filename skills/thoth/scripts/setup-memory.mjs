// The reviewed document and observation time are persisted by the wizard so a
// lost acknowledgement can be retried with exactly the same immutable request.
const seed = "thoth-setup-project-authority-v1";
const indexOperation = "thoth-setup-memory-index-v1";

export async function initializeMemory({config, runHelper}) {
  const {projectRoot, storageRoot, projectId, checkoutId, memorySource} = config;
  const workspace = ["--project", projectRoot, "--storage", storageRoot];
  const read = async () => {
    const report = await runHelper(["recall", ...workspace, "--project-id", projectId,
      "--role", "scribe", "--scope", ".", "--decision", seed, "--query", seed, "--json"]);
    if (report.recordType !== "learning-recall" || report.status !== "read" ||
        !report.coverage?.complete || report.scope?.projectId !== projectId) {
      throw new Error("Scribe could not verify the project memory store.");
    }
    return report;
  };
  let report = await read();
  if (!memorySource || report.inactiveMatches.length) {
    return {status: "readable", seed: report.inactiveMatches.length ? "withdrawn" : "unchanged"};
  }

  const {path, sha256, capturedAt} = memorySource;
  const reference = {path, sha256};
  const request = {
    schemaVersion: 1, recordType: "learning-request", projectId, checkoutId,
    taskId: "guided-setup", operationId: seed, recordId: seed, decisionKey: seed,
    role: "scribe", scopeDirectory: ".", status: "accepted", evidenceBasis: "source-inspection",
    claim: {kind: "observation", text: `Thoth setup mapped the project's product guide to ${path}.`,
      rationale: null, rationaleBasis: "unknown"},
    capturedAt, occurredAt: null, verifiedAt: null, applicability: {branch: null, version: null},
    sources: [reference], dependencies: [reference], capture: null, predecessor: null,
    derivedFrom: [], invalidationConditions: [], promotionDestinations: []
  };

  if (report.results.length === 0) {
    const saved = await runHelper(["learn", ...workspace, "--request-stdin", "--json"], request);
    if (saved.recordType !== "learning-save" || saved.status !== "saved" || saved.operationId !== seed) {
      throw new Error("The setup memory save has no confirmed receipt. Retry the original request.");
    }
    report = await read();
  }
  const entry = report.results.find(item => item.record.request.recordId === seed);
  const stored = entry?.record.request;
  if (report.results.length !== 1 || stored?.operationId !== seed ||
      stored.projectId !== projectId || stored.checkoutId !== checkoutId ||
      stored.claim.text !== request.claim.text || stored.evidenceBasis !== "source-inspection" ||
      stored.sources.length !== 1 || stored.sources[0].path !== path ||
      stored.sources[0].sha256 !== sha256 || stored.capturedAt !== capturedAt ||
      entry.lifecycle !== "current" || !entry.effectiveGuidance?.eligible ||
      !entry.historicalSources?.some(source => source.path === path &&
        source.status === "matching" && source.actualSha256 === sha256)) {
    throw new Error("The setup memory key has changed. Keep the existing record and inspect its history.");
  }

  const index = await runHelper(["learning-index", "rebuild", ...workspace, "--project-id", projectId,
    "--checkout-id", checkoutId, "--operation", indexOperation, "--json"]);
  if (index.status !== "complete" || !index.inventory?.current ||
      !index.targets?.some(target => target.key === "scribe") ||
      !index.targets?.some(target => target.key === "shared")) {
    throw new Error("The decision is saved. Inspect the original setup memory index operation before retrying.");
  }
  return {status: "ready", recordId: seed, sha256: entry.sha256, indexOperation};
}
