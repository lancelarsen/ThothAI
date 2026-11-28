import { join } from "node:path";
import { inspectCurrentHelper, type HelperInspection } from "../../binding/src/index.js";
import { DEFAULT_CAPABILITY_IDS, DEFAULT_PROCEDURES, assertDefaultInputBounds, type DefaultCapabilityId, type DefaultPrerequisiteId } from "../../contracts/src/default-baseline.js";
import { digestInstallationState, validateInstallationState, type InstallationState } from "../../contracts/src/installation.js";
import { canonicalJson, digestRecord } from "../../contracts/src/reconciliation.js";
import { observeCapabilityCatalog, type CapabilityCatalogRequest, type CapabilityHostObservation, type CapabilityResourceObservation } from "../../codex/src/capability-diagnostics.js";
import type { OpenCodexReviewTransport } from "../../codex/src/review-transport.js";
import { classifyReviewCleanup, type ReviewCleanupDiagnostic } from "../../codex/src/review-protocol.js";
import type { TransactionWorkspace } from "../../transactions/src/index.js";
import { diagnoseInstallationUnderLock, type InstallationDiagnostics, type TrackedDiagnosticObservation } from "./diagnostics.js";
import { installedHelperIdentity } from "./identity.js";
import { readInstalledCapabilityConfiguration, UnsupportedCapabilityConfiguration, type InstalledCapabilityChoice } from "./installed-capabilities.js";

export interface DiagnosticFinding {
  code: string; status: "attention-required" | "unknown" | "information";
  capabilityId: DefaultCapabilityId | null; path: string | null;
  expectedSha256: string | null; observedSha256: string | null; message: string;
}
export interface ConfiguredCapabilityFinding {
  capabilityId: DefaultCapabilityId; selection: "procedure" | "existing" | "legacy-packaged" | "unrecorded";
  sourceId: string | null; sourceDigest: string | null;
  status: "matching" | "missing" | "drifted" | "disabled" | "ambiguous" | "unlocated" | "unsupported" | "unknown" | "unrecorded" | "dormant";
  semanticCompatibility: "not-reassessed"; resources: CapabilityResourceObservation[];
  prerequisites: { prerequisiteId: DefaultPrerequisiteId; status: "condition-observed" | "unavailable" | "unknown"; code: string; evidenceDigest: string | null }[];
  findingCodes: string[];
}
export interface ConfiguredCapabilitiesDiagnosisV1 {
  schemaVersion: 1; scope: "configured-capability-sources"; mode: "offline" | "codex";
  status: "sources-verified" | "attention-required" | "partial" | "unavailable" | "not-configured" | "dormant" | "skipped";
  installationDigest: string | null;
  manifest: { version: 4 | 5 | 6 | 7 | null; sha256: string | null; configurationDigest: string | null; status: "validated" | "missing" | "unsupported" | "invalid" | "not-checked" };
  helper: { privatePinStatus: "validated" | "missing" | "invalid" | "not-checked"; expectedDigest: string | null; observedDigest: string | null; status: "matching" | "different" | "unsupported" | "unknown" | "not-checked" };
  capabilities: ConfiguredCapabilityFinding[];
  host: { status: "not-requested" | "observed" | "unavailable" | "changed" | "skipped"; runtimeVersion: string | null; executableSha256: string | null; instanceId: string | null; configDigest: string | null; catalogDigest: string | null };
  findings: DiagnosticFinding[];
  execution: { hostExecution: "unknown"; skillActivation: "unknown"; nativeAgentActivation: "unknown"; exercise: "not-run" };
  changed: false; limitations: string[];
}
export interface DoctorCapabilitiesReportV2 {
  schemaVersion: 2; command: "doctor"; action: "doctor"; status: "diagnosed" | "failed"; transactionId: null;
  diagnosis: InstallationDiagnostics | null; configuration: ConfiguredCapabilitiesDiagnosisV1 | null;
  acceptableForExit: boolean; errors: { code: string; message: string; cleanup?: ReviewCleanupDiagnostic }[]; limitations: string[];
}
const limits = [
  "Configured source verification does not reassess semantic compatibility, exercise tools, or establish automatic skill/native-agent activation.",
  "Private installed baselines supply expectations; local control files, catalog names and paths do not authorize replacement or execution.",
  "Portable external selections have no local path without explicit current catalog inspection; declared resources do not establish complete dynamic dependencies.",
  "Catalog absence means absent from the selected response, not absent from disk or every host; host filtering and suppressed parse errors can limit discovery.",
  "Helper hashes measure selected bytes, not publisher authentication or loaded-memory integrity. Unknown task prerequisites remain unknown.",
  "The 256 KiB resource and 8 MiB closure limits bound capability classification and external-provider reads; ordinary tracked Doctor inspection retains its existing native read limits.",
  "Doctor performs no repair, installation, model turn or provider execution. Opening existing private storage can involve SQLite recovery.",
];
function freeze<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function check(condition: unknown): asserts condition { if (!condition) throw new TypeError("Capability diagnosis unavailable."); }
function finding(code: string, status: DiagnosticFinding["status"]): DiagnosticFinding {
  return { code, status, capabilityId: null, path: null, expectedSha256: null, observedSha256: null,
    message: status === "attention-required" ? "A configured source or identity condition requires review; no repair was performed." : status === "unknown" ? "The requested configured-source observation could not be established reliably." : "This configured-source check has an explicit coverage limitation." };
}
function initialConfiguration(mode: "offline" | "codex"): ConfiguredCapabilitiesDiagnosisV1 {
  return { schemaVersion: 1, scope: "configured-capability-sources", mode, status: "unavailable", installationDigest: null,
    manifest: { version: null, sha256: null, configurationDigest: null, status: "not-checked" },
    helper: { privatePinStatus: "not-checked", expectedDigest: null, observedDigest: null, status: "not-checked" },
    capabilities: DEFAULT_CAPABILITY_IDS.map(capabilityId => ({ capabilityId, selection: "unrecorded", sourceId: null, sourceDigest: null, status: "unrecorded", semanticCompatibility: "not-reassessed", resources: [],
      prerequisites: DEFAULT_PROCEDURES.find(definition => definition.capabilityId === capabilityId)!.prerequisiteIds.map(prerequisiteId => ({ prerequisiteId, status: "unknown", code: "prerequisite-not-observed", evidenceDigest: null })), findingCodes: [] })),
    host: { status: mode === "offline" ? "not-requested" : "skipped", runtimeVersion: null, executableSha256: null, instanceId: null, configDigest: null, catalogDigest: null }, findings: [],
    execution: { hostExecution: "unknown", skillActivation: "unknown", nativeAgentActivation: "unknown", exercise: "not-run" }, changed: false, limitations: [...limits] };
}
export function failedDoctorCapabilitiesReport(code = "capability-diagnosis-unavailable"): DoctorCapabilitiesReportV2 {
  return { schemaVersion: 2, command: "doctor", action: "doctor", status: "failed", transactionId: null, diagnosis: null, configuration: null, acceptableForExit: false,
    errors: [{ code, message: "Capability diagnosis could not be completed; no repair was requested." }], limitations: [...limits] };
}
function readState(input: unknown, workspace: TransactionWorkspace): InstallationState {
  assertDefaultInputBounds(input, 16 * 1024 * 1024); const checked = validateInstallationState(input);
  check(checked.valid && checked.value.canonicalProjectRoot === workspace.canonicalProjectRoot && checked.value.rootIdentity === workspace.rootIdentity); return checked.value;
}
function pendingIds(input: unknown): string[] {
  check(Array.isArray(input) && input.length <= 1000 && input.every(id => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(id) && !/[\r\n]/u.test(id)) && new Set(input).size === input.length); return [...input].sort();
}
function setChoices(report: ConfiguredCapabilitiesDiagnosisV1, choices: InstalledCapabilityChoice[], dormant: boolean): void {
  for (const choice of choices) {
    const entry = report.capabilities.find(value => value.capabilityId === choice.capabilityId)!; const selected = choice.selection;
    if (!selected) { if (dormant) entry.status = "dormant"; continue; }
    entry.selection = selected.kind === "legacy-writing-procedure" ? "legacy-packaged" : selected.kind;
    entry.sourceId = selected.kind === "existing" ? selected.providerId : selected.procedureId;
    entry.sourceDigest = selected.sourceDigest; entry.status = dormant ? "dormant" : selected.kind === "existing" ? "unlocated" : "unknown";
    if (selected.kind === "existing" && !dormant) entry.findingCodes.push("provider-location-not-observed");
  }
}
function observeProcedures(observations: Map<string, TrackedDiagnosticObservation>, state: InstallationState, choices: InstalledCapabilityChoice[]): Map<DefaultCapabilityId, CapabilityResourceObservation[]> {
  const cache = new Map<string, CapabilityResourceObservation>(), results = new Map<DefaultCapabilityId, CapabilityResourceObservation[]>(); let total = 0;
  for (const choice of choices) {
    if (!choice.selection || choice.selection.kind === "existing") continue;
    const resources: CapabilityResourceObservation[] = [];
    for (const resource of choice.selection.resources) {
      const path = `.agents/${resource.path}`, key = `${path}\0${resource.sha256}`;
      let read = cache.get(key);
      if (!read) {
        read = { path, expectedSha256: resource.sha256, observedSha256: null, status: "unknown" };
        const owned = state.artifacts.find(artifact => artifact.path === path), observed = observations.get(path);
        if (owned?.ownership === "managed" && !owned.routing && owned.baseline?.sha256 === resource.sha256 && observed) {
          if (observed.sha256 === null) read.status = "missing";
          else if (observed.byteCount <= 256 * 1024 && observed.byteCount <= 8 * 1024 * 1024 - total) {
            total += observed.byteCount; read.observedSha256 = observed.sha256;
            read.status = observed.sha256 === resource.sha256 ? "matching" : "drifted";
          }
        }
        cache.set(key, read);
      }
      resources.push({ ...read });
    }
    results.set(choice.capabilityId, resources);
  }
  return results;
}
function classifyResources(resources: CapabilityResourceObservation[]): ConfiguredCapabilityFinding["status"] {
  return resources.some(value => value.status === "unknown" || value.status === "unreadable") ? "unknown" : resources.some(value => value.status === "missing") ? "missing" : resources.some(value => value.status === "drifted") ? "drifted" : "matching";
}
function requestsFor(state: InstallationState, choices: InstalledCapabilityChoice[]): CapabilityCatalogRequest[] {
  return choices.filter(choice => choice.selection !== null).map(choice => {
    const selected = choice.selection!;
    return { capabilityId: choice.capabilityId, provider: selected.kind === "existing" ? { source: selected.source, entrypointSha256: selected.entrypointSha256, resources: selected.resources } : null,
      entrypoints: selected.kind === "existing" ? [] : [...new Set(selected.resources.map(resource => resource.path.split("/")[1]!))].map(name => ({ name, path: join(state.canonicalProjectRoot, ".agents", "skills", name, "SKILL.md") })) };
  });
}
function hostReport(value: CapabilityHostObservation): ConfiguredCapabilitiesDiagnosisV1["host"] {
  return { status: "observed", runtimeVersion: value.runtimeVersion, executableSha256: value.executableSha256, instanceId: value.instanceId, configDigest: value.configDigest, catalogDigest: value.catalogDigest };
}
function finishStatus(report: ConfiguredCapabilitiesDiagnosisV1): void {
  if (report.status === "unavailable" || report.status === "skipped" || report.status === "not-configured" || report.status === "dormant") return;
  if (report.findings.some(value => value.status === "unknown") || report.capabilities.some(value => value.status === "unknown" || value.status === "unsupported")) report.status = "unavailable";
  else if (report.findings.some(value => value.status === "attention-required") || report.capabilities.some(value => ["missing", "drifted", "disabled", "ambiguous"].includes(value.status))) report.status = "attention-required";
  else if (report.capabilities.some(value => value.status === "unlocated" || value.status === "unrecorded")) report.status = "partial";
  else report.status = "sources-verified";
}
/** Dependency injection is internal/test-only; public setup always supplies the real current helper and restricted launcher. */
export interface CapabilityDiagnosticObservers {
  helper?: () => Promise<HelperInspection>;
  host?: () => Promise<OpenCodexReviewTransport>;
}
export async function diagnoseCapabilities(workspace: TransactionWorkspace, observers: CapabilityDiagnosticObservers = {}): Promise<DoctorCapabilitiesReportV2> {
  const configuration = initialConfiguration(observers.host ? "codex" : "offline");
  const report: DoctorCapabilitiesReportV2 = { schemaVersion: 2, command: "doctor", action: "doctor", status: "diagnosed", transactionId: null, diagnosis: null, configuration, acceptableForExit: false, errors: [], limitations: [...limits] };
  let transport: OpenCodexReviewTransport | undefined;
  try {
    await workspace.withExclusiveLock(async () => {
      const firstObserved = new Map<string, TrackedDiagnosticObservation>();
      report.diagnosis = await diagnoseInstallationUnderLock(workspace, (path, value) => firstObserved.set(path, value));
      const initial = report.diagnosis;
      if (initial.pendingTransactions === null || initial.pendingTransactions.length || initial.installationStatus === "unknown" || initial.status === "unknown") {
        configuration.status = "skipped"; configuration.findings.push(finding(initial.pendingTransactions?.length ? "recovery-required" : "private-binding-unavailable", "unknown")); return;
      }
      if (initial.installationStatus === "missing" || initial.installationStatus === "initialized") { configuration.status = "not-configured"; return; }
      const state = readState(await workspace.readInstallation(), workspace), generation = digestInstallationState(state);
      check(generation === initial.installation?.installationDigest); configuration.installationDigest = generation;
      const helper = installedHelperIdentity(state); configuration.helper.privatePinStatus = helper.installedHelperPinStatus; configuration.helper.expectedDigest = helper.installedHelperPinDigest;
      const control = state.artifacts.find(artifact => artifact.path.toLowerCase() === ".thoth/render-manifest.json"); configuration.manifest.sha256 = control?.baseline?.sha256 ?? null;
      if (!control) { configuration.manifest.status = "missing"; configuration.findings.push(finding("private-manifest-missing", "unknown")); return; }
      let installed: ReturnType<typeof readInstalledCapabilityConfiguration>;
      try { installed = readInstalledCapabilityConfiguration(state); }
      catch (error) {
        configuration.manifest.status = error instanceof UnsupportedCapabilityConfiguration ? "unsupported" : "invalid";
        configuration.findings.push(finding("private-configuration-unavailable", "unknown")); return;
      }
      configuration.manifest = { version: installed.manifestVersion, configurationDigest: installed.configurationDigest, sha256: control.baseline!.sha256, status: "validated" };
      const dormant = initial.installationStatus === "detached"; setChoices(configuration, installed.choices, dormant);
      if (dormant) { configuration.status = "dormant"; return; }
      const before = digestRecord([...firstObserved]);
      configuration.status = installed.manifestVersion === 4 ? "not-configured" : "sources-verified";
      try {
        const observed = await (observers.helper ?? inspectCurrentHelper)();
        configuration.helper.observedDigest = observed.pin.digest;
        configuration.helper.status = observed.pin.digest === installed.pin.digest ? "matching" : "different";
        if (configuration.helper.status === "different") configuration.findings.push(finding("running-helper-different", "attention-required"));
      } catch { configuration.helper.status = "unsupported"; configuration.findings.push(finding("running-helper-unsupported", "attention-required")); }
      const firstResources = observeProcedures(firstObserved, state, installed.choices);
      for (const [capabilityId, resources] of firstResources) {
        const entry = configuration.capabilities.find(value => value.capabilityId === capabilityId)!; entry.resources = resources; entry.status = classifyResources(resources);
        if (entry.status !== "matching") entry.findingCodes.push("installed-procedure-resource-review-required");
      }
      if (observers.host && installed.manifestVersion !== 4) {
        try {
          transport = await observers.host(); const requests = requestsFor(state, installed.choices);
          const firstHost = await observeCapabilityCatalog(state.canonicalProjectRoot, requests, transport);
          const secondHost = await observeCapabilityCatalog(state.canonicalProjectRoot, requests, transport);
          configuration.host = hostReport(firstHost);
          if (digestRecord(firstHost) !== digestRecord(secondHost)) { configuration.host.status = "changed"; configuration.findings.push(finding("host-observations-changed", "unknown")); }
          else {
            if (firstHost.projectTrust !== "trusted") configuration.findings.push(finding(firstHost.projectTrust === "untrusted" ? "host-project-untrusted" : "host-project-trust-unknown", firstHost.projectTrust === "untrusted" ? "attention-required" : "unknown"));
            for (const observed of firstHost.results) {
              const entry = configuration.capabilities.find(value => value.capabilityId === observed.capabilityId)!;
              if (entry.selection === "existing") { entry.resources = observed.resources; entry.status = observed.status; entry.findingCodes = observed.codes; }
              else if (observed.status !== "matching") { entry.status = observed.status; entry.findingCodes.push(...observed.codes); }
            }
          }
        } catch { configuration.host.status = "unavailable"; configuration.findings.push(finding("host-inspection-unavailable", "unknown")); }
      }
      if (configuration.helper.observedDigest !== null) {
        try {
          const finalHelper = await (observers.helper ?? inspectCurrentHelper)();
          if (finalHelper.pin.digest !== configuration.helper.observedDigest) {
            configuration.helper.status = "unknown";
            configuration.findings.push(finding("running-helper-observations-changed", "unknown"));
          }
        } catch {
          configuration.helper.status = "unknown";
          configuration.findings.push(finding("running-helper-recheck-unavailable", "unknown"));
        }
      }
      const finalObserved = new Map<string, TrackedDiagnosticObservation>();
      const final = await diagnoseInstallationUnderLock(workspace, (path, value) => finalObserved.set(path, value)); report.diagnosis = final;
      const latest = readState(await workspace.readInstallation(), workspace);
      if (final.status === "unknown" || digestInstallationState(latest) !== generation || final.installation?.installationDigest !== generation || pendingIds(await workspace.pendingTransactions()).length || digestRecord(initial.pendingTransactions) !== digestRecord(final.pendingTransactions) || before !== digestRecord([...finalObserved])) {
        configuration.status = "unavailable"; configuration.findings.push(finding("installation-observations-changed", "unknown"));
        for (const entry of configuration.capabilities) if (entry.status !== "unrecorded") entry.status = "unknown";
      }
      for (const entry of configuration.capabilities) for (const prerequisite of entry.prerequisites) {
        if (prerequisite.prerequisiteId === "store.private" && configuration.status !== "unavailable") { prerequisite.status = "condition-observed"; prerequisite.code = "private-installation-observed"; prerequisite.evidenceDigest = generation; }
        if (prerequisite.prerequisiteId === "helper.trusted") {
          prerequisite.status = configuration.helper.status === "matching" ? "condition-observed" : ["different", "unsupported"].includes(configuration.helper.status) ? "unavailable" : "unknown";
          prerequisite.code = "running-helper-identity-condition"; prerequisite.evidenceDigest = configuration.helper.observedDigest;
        }
        if (prerequisite.prerequisiteId === "project.read" && (entry.selection === "procedure" || entry.selection === "legacy-packaged") && entry.resources.length && entry.resources.every(resource => resource.status === "matching")) {
          prerequisite.status = "condition-observed"; prerequisite.code = "selected-project-resources-readable"; prerequisite.evidenceDigest = digestRecord(entry.resources);
        }
      }
      finishStatus(configuration);
    });
  } catch { report.status = "failed"; configuration.status = "unavailable"; report.errors.push({ code: "capability-diagnosis-unavailable", message: "Capability observations could not be completed reliably." }); }
  finally {
    if (transport) try { await transport.close(); } catch (error) { report.status = "failed"; report.errors.push({ code: "host-cleanup-unconfirmed", message: "Selected host cleanup could not be confirmed.", cleanup: classifyReviewCleanup(error) }); }
  }
  report.acceptableForExit = report.status === "diagnosed" && (report.diagnosis?.status === "healthy" && configuration.status === "sources-verified" || report.diagnosis?.status === "detached" && configuration.status === "dormant");
  if (observers.host) report.limitations.push("Explicit host inspection starts the selected standalone Codex server; normal startup can write host storage and initialize configured integrations. No model or application request is sent.");
  if (configuration.findings.length > 32 || configuration.capabilities.some(entry => entry.findingCodes.length > 32) || Buffer.byteLength(canonicalJson(report)) > 1024 * 1024) return freeze(failedDoctorCapabilitiesReport("capability-report-bound"));
  return freeze(report);
}
