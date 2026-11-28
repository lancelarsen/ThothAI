import { basename, dirname, isAbsolute, join, posix } from "node:path";
import { canonicalJson, digestRecord } from "../../contracts/src/reconciliation.js";
import { BASELINE_BOUNDS, type WritingCatalogSource, type WritingResource } from "../../contracts/src/baseline.js";
import { canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";
import { validateInstallationState, type InstallationState } from "../../contracts/src/installation.js";
import { digestSetupProposal, type SetupProposalV1 } from "../../contracts/src/setup.js";
import { DEFAULT_CAPABILITY_IDS, DEFAULT_PROCEDURES, parseDefaultBaselineProfile, parseDefaultBaselineResolution, parsePortableDefaultBaselineConfiguration, procedureSourceDigest, existingProviderSourceDigest, type BaselineProfileV2, type BaselineResolutionV2, type DefaultCapabilityResolution, type DefaultPrerequisiteObservation, type PortableBaselineConfigurationV2 } from "../../contracts/src/default-baseline.js";
import type { WritingCatalogEntry } from "./writing-baseline.js";
import { parseDelegatedCoordinationPolicy } from "../../contracts/src/setup-workflow.js";

export interface DefaultReviewContext {
  profile: BaselineProfileV2;
  proposal: SetupProposalV1;
  packagedFiles: { path: string; content: { sha256: string } }[];
  previous: PortableBaselineConfigurationV2 | null;
  prerequisites?: DefaultPrerequisiteObservation[];
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new TypeError(message);
}

/** Snapshot caller-owned records before any filesystem await, without invoking getters. */
function snapshot<T>(input: T): T {
  const pending: { value: unknown; depth: number }[] = [{ value: input, depth: 0 }];
  let nodes = 0, textBytes = 0;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    check(++nodes <= 100000 && depth <= 24, "Default review input exceeds structural bounds.");
    if (typeof value === "string") {
      textBytes += Buffer.byteLength(value); check(textBytes <= 8 * 1024 * 1024, "Default review input exceeds 8 MiB."); continue;
    }
    if (value === null || typeof value === "boolean") continue;
    if (typeof value === "number") { check(Number.isFinite(value), "Default review requires finite JSON data."); continue; }
    check(typeof value === "object", "Default review requires plain JSON data.");
    const array = Array.isArray(value);
    check(array || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null, "Default review requires plain JSON records.");
    const descriptors = Object.getOwnPropertyDescriptors(value);
    check(Object.getOwnPropertySymbols(value).length === 0, "Default review does not accept symbol properties.");
    if (array) check(Object.keys(value).length === value.length, "Default review requires dense arrays.");
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (array && key === "length") continue;
      check("value" in descriptor && descriptor.enumerable, "Default review does not invoke accessors.");
      pending.push({ value: descriptor.value, depth: depth + 1 });
    }
  }
  const encoded = canonicalJson(input);
  check(Buffer.byteLength(encoded) <= 8 * 1024 * 1024, "Default review input exceeds 8 MiB.");
  return JSON.parse(encoded) as T;
}

function markdownReferences(text: string): { path: string; literal: boolean }[] {
  const links = [...text.matchAll(/\]\(([^)\r\n]+)\)/gu)].map(match => ({ path: match[1]!.trim().replace(/^<|>$/gu, "").split("#")[0]!, literal: false }));
  const literals = [...text.matchAll(/`([^`\r\n]+)`/gu)].map(match => match[1]!)
    .filter(value => /^(?:\.{1,2}\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.md(?:#[A-Za-z0-9_.-]+)?$/u.test(value))
    .map(value => ({ path: value.split("#")[0]!, literal: true }));
  return [...links, ...literals].filter(value => value.path && !/^[a-z][a-z0-9+.-]*:/iu.test(value.path));
}

async function inspectProvider(source: WritingCatalogSource, entrypointSha256: string, resources: WritingResource[], budget: { bytes: number }): Promise<void> {
  check(isAbsolute(source.path) && basename(source.path) === "SKILL.md", "Unsupported provider entrypoint.");
  const root = await canonicalProjectRoot(dirname(source.path));
  check(join(root, "SKILL.md") === source.path, "Provider entrypoint is not canonical.");
  const declared = new Set(["SKILL.md", ...resources.map(resource => resource.path)]);
  let providerBytes = 0;
  for (const resource of [{ path: "SKILL.md", sha256: entrypointSha256 }, ...resources]) {
    const file = await readArtifact(root, resource.path, { maxBytes: BASELINE_BOUNDS.fileBytes });
    check(file && file.sha256 === resource.sha256, "Provider source changed or is missing.");
    providerBytes += file.sizeBytes; budget.bytes += file.sizeBytes;
    check(providerBytes <= BASELINE_BOUNDS.totalBytes && budget.bytes <= 8 * 1024 * 1024, "Provider read budget exceeded.");
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
    check(!decoded.includes("\0"), "Provider resource contains NUL.");
    if (!resource.path.toLowerCase().endsWith(".md")) continue;
    for (const reference of markdownReferences(decoded)) {
      const linked = posix.normalize(posix.join(posix.dirname(resource.path), reference.path));
      check(declared.has(linked) || reference.literal && declared.has(reference.path), "Provider has an undeclared local Markdown dependency.");
    }
  }
}

/** Resolve inspected source coverage. This never executes a procedure or supplies missing tool authority. */
export async function resolveDefaultBaseline(input: DefaultReviewContext, inputCatalog: WritingCatalogEntry[] | null, inputInstallation?: InstallationState, reviewedUserPaths: ReadonlySet<string> = new Set()): Promise<BaselineResolutionV2> {
  const context = snapshot(input), catalog = snapshot(inputCatalog);
  const installation = inputInstallation === undefined ? undefined : snapshot(inputInstallation);
  if (installation) check(validateInstallationState(installation).valid, "Invalid private installation state.");
  const profile = parseDefaultBaselineProfile(context.profile), proposalDigest = digestSetupProposal(context.proposal);
  const previous = context.previous === null ? null : parsePortableDefaultBaselineConfiguration(context.previous);
  check(!installation || installation.projectId === context.proposal.projectId && installation.canonicalProjectRoot === context.proposal.projectRoot, "Installation and proposal scope differ.");
  const packaged = new Map<string, string>();
  for (const file of context.packagedFiles) {
    check(!packaged.has(file.path) && /^[a-f0-9]{64}$(?![\s\S])/u.test(file.content.sha256), "Duplicate or invalid packaged resource.");
    packaged.set(file.path, file.content.sha256);
  }
  const facts = new Map<string, DefaultPrerequisiteObservation>();
  for (const fact of context.prerequisites ?? []) {
    check(DEFAULT_PROCEDURES.some(definition => definition.prerequisiteIds.some(id => id === fact.prerequisiteId)) && !facts.has(fact.prerequisiteId), "Unknown or duplicate prerequisite observation.");
    facts.set(fact.prerequisiteId, fact);
  }
  const capabilities: DefaultCapabilityResolution[] = [], budget = { bytes: 0 };
  for (const capabilityId of DEFAULT_CAPABILITY_IDS) {
    const definition = DEFAULT_PROCEDURES.find(item => item.capabilityId === capabilityId)!;
    const chosen = profile.capabilities.find(item => item.capabilityId === capabilityId)!.selection;
    const prior = previous?.capabilities.find(item => item.capabilityId === capabilityId)?.selection;
    const entry: DefaultCapabilityResolution = {
      capabilityId, status: "needs-review", selection: null,
      observations: { catalog: catalog === null ? "unknown" : "observed", files: "not-inspected", installation: "not-established", availability: "unknown", exercise: "not-run" },
      prerequisites: definition.prerequisiteIds.map(prerequisiteId => facts.get(prerequisiteId) ?? { prerequisiteId, status: "unknown", evidence: [], reason: "No current prerequisite observation was supplied." }),
      issues: [], limitations: ["Source inspection does not establish execution or automatic host activation."],
    };
    capabilities.push(entry);
    if (entry.prerequisites.some(fact => fact.status === "unknown" || fact.status === "unavailable")) entry.limitations.push("Task execution still requires verification of unknown or unavailable prerequisites.");
    if (chosen.selection === "default") {
      entry.issues.push(prior ? "The privately configured provider remains a candidate; a current proposal-bound source review is required." : "Select an inspected compatible provider or explicitly review the fixed packaged procedure.");
      if (prior?.kind === "existing" && catalog !== null) {
        const matches = catalog.filter(item => item.name === prior.source.name && item.scope === prior.source.scope && item.enabled);
        if (matches.length !== 1) entry.issues.push("The prior portable provider has no unique enabled current catalog match.");
      }
      continue;
    }
    if (catalog === null) entry.issues.push("Current host catalog inspection is unavailable.");
    if (chosen.review.proposalDigest !== proposalDigest) entry.issues.push("Compatibility review belongs to a different proposal.");
    const providerId = chosen.selection === "reuse" ? chosen.providerId : chosen.procedureId;
    for (const binding of context.proposal.bindings.filter(item => item.capabilityId === capabilityId)) {
      if (binding.provider && (binding.provider.id !== providerId || binding.provider.compatibility !== "compatible" || binding.provider.applicability !== "applicable")) entry.issues.push("The selected capability conflicts with an assessed semantic binding.");
      if (binding.required && !binding.provider && !binding.fallback) entry.issues.push("A required semantic binding remains unresolved.");
    }
    for (const workflow of context.proposal.workflows.filter(item => item.action === capabilityId || capabilityId === "writing.humanized" && item.action === "writing")) {
      if (workflow.owner === "disabled" || workflow.owner === "unresolved" || workflow.providerId !== null && workflow.providerId !== providerId) entry.issues.push("The selected capability conflicts with the assessed workflow owner.");
    }
    if (chosen.selection === "reuse") {
      entry.limitations.push("Resource coverage is declaration-limited; literal local Markdown references are checked, but dynamic dependencies are not discovered or executed.");
      const matches = catalog?.filter(item => item.name === chosen.source.name) ?? [];
      if (matches.length !== 1 || !matches[0]!.enabled || matches[0]!.path !== chosen.source.path || matches[0]!.scope !== chosen.source.scope) entry.issues.push("The reviewed provider is disabled, ambiguous, absent, or differs from the current catalog identity.");
      if (entry.issues.length) continue; // Never read a caller path before exact live catalog admission.
      try {
        await inspectProvider(chosen.source, chosen.entrypointSha256, chosen.resources, budget);
        entry.selection = { kind: "existing", providerId: chosen.providerId, source: chosen.source, entrypointSha256: chosen.entrypointSha256, resources: chosen.resources, sourceDigest: existingProviderSourceDigest({ source: chosen.source, entrypointSha256: chosen.entrypointSha256, resources: chosen.resources }) };
        entry.status = "reused"; entry.observations.files = "matched"; entry.observations.availability = "available";
      } catch { entry.issues.push("The reviewed provider or declared resources are missing, changed, unsafe, unreadable, or outside supported bounds."); }
    } else {
      const resources = definition.requiredPaths.map(path => ({ path, sha256: packaged.get(path) ?? "" }));
      if (resources.some(file => !file.sha256)) entry.issues.push("The packaged procedure is missing a required canonical resource.");
      if (!entry.issues.length && procedureSourceDigest(chosen.procedureId, resources) !== chosen.review.sourceDigest) entry.issues.push("The compatibility review does not bind the current packaged resource closure.");
      const names = new Set(resources.map(file => file.path.split("/")[1]!));
      for (const name of names) {
        const collisions = catalog?.filter(item => item.name === name && !(item.enabled && item.scope === "user" && reviewedUserPaths.has(item.path))) ?? [];
        if (collisions.length > 1) entry.issues.push("A selected packaged skill name is ambiguous in the current catalog.");
        for (const collision of collisions) {
          const owned = installation?.artifacts.find(item => item.path === `.agents/skills/${name}/SKILL.md` && item.ownership === "managed" && item.baseline !== null);
          if (!collision.enabled || collision.scope !== "repo" || !owned || collision.path !== join(installation!.canonicalProjectRoot, owned.path)) entry.issues.push("A selected packaged skill name conflicts with an existing or disabled provider.");
        }
      }
      if (entry.issues.length) continue;
      try {
        let ownedCount = 0;
        for (const resource of resources) {
          const owned = installation?.artifacts.find(item => item.path === `.agents/${resource.path}`);
          if (!owned) continue;
          check(owned.ownership === "managed" && owned.baseline !== null, "Required procedure resource is not retained managed content.");
          const live = await readArtifact(installation!.canonicalProjectRoot, owned.path, { maxBytes: BASELINE_BOUNDS.fileBytes });
          check(live?.sha256 === owned.baseline.sha256, "Installed procedure resource drifted.");
          budget.bytes += live.sizeBytes; check(budget.bytes <= 8 * 1024 * 1024, "Default read budget exceeded."); ownedCount++;
        }
        if (ownedCount === resources.length) entry.observations.installation = "observed-owned";
        entry.selection = { kind: "procedure", procedureId: chosen.procedureId, resources, sourceDigest: procedureSourceDigest(chosen.procedureId, resources) };
        entry.status = "proposed-procedure"; entry.observations.files = "matched"; entry.observations.availability = "proposed";
      } catch { entry.issues.push("An installed required procedure resource is changed, missing, unsafe, or no longer privately owned; review its adaptation before use."); }
    }
    entry.issues = [...new Set(entry.issues)];
  }
  return parseDefaultBaselineResolution({ schemaVersion: 2, profile, proposalDigest, status: capabilities.some(item => item.status === "needs-review") ? "needs-review" : "resolved", capabilities, issues: [], limitations: ["Configured source coverage is separate from task prerequisites and exercise evidence."] });
}

/** Only a validated privately retained manifest supplies prior portable defaults. */
export function previousDefaultBaseline(input: InstallationState): PortableBaselineConfigurationV2 | null {
  const installation = snapshot(input);
  check(validateInstallationState(installation).valid, "Invalid private installation state.");
  const owned = installation.artifacts.find(item => item.path === ".thoth/render-manifest.json" && item.ownership === "managed" && item.baseline !== null);
  if (!owned) return null;
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(owned.baseline!.contentBase64, "base64"))) as Record<string, unknown>;
  if (value.schemaVersion !== 6 && value.schemaVersion !== 7) return null;
  const { configurationDigest, ...configuration } = value;
  check(configurationDigest === digestRecord(configuration) && value.projectId === installation.projectId && value.projectRoot === installation.canonicalProjectRoot, "Installed default configuration is invalid.");
  if (value.schemaVersion === 7) parseDelegatedCoordinationPolicy(value.coordination);
  return parsePortableDefaultBaselineConfiguration(value.baseline);
}

/** Mode comes from private retained configuration, never an editable project hint. */
export function previousDelegatedCoordination(input: InstallationState): boolean {
  const installation = snapshot(input);
  check(validateInstallationState(installation).valid, "Invalid private installation state.");
  const owned = installation.artifacts.find(item => item.path === ".thoth/render-manifest.json" && item.ownership === "managed" && item.baseline !== null);
  if (!owned) return false;
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(owned.baseline!.contentBase64, "base64"))) as Record<string, unknown>;
  if (value.schemaVersion !== 7) return false;
  const { configurationDigest, ...configuration } = value;
  check(configurationDigest === digestRecord(configuration) && value.projectId === installation.projectId && value.projectRoot === installation.canonicalProjectRoot, "Installed delegated configuration is invalid.");
  parseDelegatedCoordinationPolicy(value.coordination);
  return true;
}
