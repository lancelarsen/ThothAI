import { reviewedUserCopies } from "./user-skill-copies.js";
import { lstat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix } from "node:path";
import { assertDefaultInputBounds, type DefaultCapabilityId } from "../../contracts/src/default-baseline.js";
import { BASELINE_BOUNDS, type WritingResource, type WritingCatalogSource } from "../../contracts/src/baseline.js";
import { canonicalJson, digestRecord } from "../../contracts/src/reconciliation.js";
import { canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";
import { SUPPORTED_CODEX_REVIEW_RUNTIME, type CodexReviewTransport } from "./host-review.js";

export interface CapabilityResourceObservation {
  path: string; expectedSha256: string; observedSha256: string | null;
  status: "matching" | "missing" | "drifted" | "unreadable" | "unknown";
}
export interface CapabilityCatalogRequest {
  capabilityId: DefaultCapabilityId;
  provider: null | { source: Omit<WritingCatalogSource, "path">; entrypointSha256: string; resources: WritingResource[] };
  /** Fixed installed entrypoints, derived from the validated private procedure closure. */
  entrypoints: { name: string; path: string }[];
}
export interface CapabilityCatalogResult {
  capabilityId: DefaultCapabilityId;
  status: "matching" | "missing" | "drifted" | "disabled" | "ambiguous" | "unknown";
  resources: CapabilityResourceObservation[]; codes: string[];
}
export interface CapabilityHostObservation {
  configDigest: string; catalogDigest: string; identityDigest: string;
  runtimeVersion: string; executableSha256: string; instanceId: string;
  projectTrust: "trusted" | "untrusted" | "unknown";
  results: CapabilityCatalogResult[];
  /** Content-free private comparison only; not an absolute provider locator. */
  resourceFingerprint: string;
}
interface CatalogEntry { name: string; path: string; scope: string; enabled: boolean }
function check(condition: unknown): asserts condition { if (!condition) throw new TypeError("Capability host inspection unavailable."); }
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function snapshot<T>(input: T): T {
  assertDefaultInputBounds(input, 8 * 1024 * 1024); const encoded = canonicalJson(input);
  check(Buffer.byteLength(encoded) <= 8 * 1024 * 1024); return JSON.parse(encoded) as T;
}
function references(text: string): { path: string; literal: boolean }[] {
  const links = [...text.matchAll(/\]\(([^)\r\n]+)\)/gu)].map(match => ({ path: match[1]!.trim().replace(/^<|>$/gu, "").split("#")[0]!, literal: false }));
  const literals = [...text.matchAll(/`([^`\r\n]+)`/gu)].map(match => match[1]!)
    .filter(value => /^(?:\.{1,2}\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.md(?:#[A-Za-z0-9_.-]+)?$/u.test(value))
    .map(value => ({ path: value.split("#")[0]!, literal: true }));
  return [...links, ...literals].filter(value => value.path && !/^[a-z][a-z0-9+.-]*:/iu.test(value.path));
}
async function identity(path: string): Promise<string> {
  const stat = await lstat(path, { bigint: true });
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].map(String).join(":");
}
/** No setup proposal, compatibility renewal, provider execution or directory search. */
export async function observeCapabilityCatalog(projectRoot: string, requestsInput: readonly CapabilityCatalogRequest[], transport: CodexReviewTransport, readers: { read?: typeof readArtifact } = {}): Promise<CapabilityHostObservation> {
  try {
    const requests = snapshot(requestsInput), transportIdentity = snapshot(transport.identity);
    check(requests.length <= 8 && transportIdentity.version === SUPPORTED_CODEX_REVIEW_RUNTIME.version && transportIdentity.executableSha256 === SUPPORTED_CODEX_REVIEW_RUNTIME.executableSha256);
    check(transportIdentity.scope === "selected-app-server" && transportIdentity.launchMode === "standard-stdio");
    const root = await canonicalProjectRoot(projectRoot);
    const config = snapshot(await transport.request("config/read", { cwd: root, includeLayers: true }));
    const raw = snapshot(await transport.request("skills/list", { cwds: [root], forceReload: true }));
    check(object(config) && object(config.config) && object(config.origins) && Array.isArray(config.layers));
    check(object(raw) && Array.isArray(raw.data) && raw.data.length === 1);
    const entry = raw.data[0]; check(object(entry) && entry.cwd === root && Array.isArray(entry.errors) && entry.errors.length === 0 && Array.isArray(entry.skills) && entry.skills.length <= 4096);
    const catalog: CatalogEntry[] = entry.skills.map(value => {
      check(object(value) && typeof value.name === "string" && value.name.length > 0 && value.name.length <= 256 && typeof value.path === "string" && value.path.length <= 4096 && typeof value.enabled === "boolean" && typeof value.scope === "string" && ["repo", "user", "system", "admin"].includes(value.scope));
      check(!/[\u0000-\u001f\u007f]/u.test(value.name + value.path));
      return { name: value.name, path: value.path, enabled: value.enabled, scope: value.scope };
    }).sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
    const userCopies = await reviewedUserCopies(catalog, transportIdentity.codexHome);
    let projectTrust: CapabilityHostObservation["projectTrust"] = "unknown";
    if (object(config.config.projects)) {
      const matches = Object.entries(config.config.projects).filter(([path]) => path.toLowerCase() === root.toLowerCase());
      if (matches.length === 1 && object(matches[0]![1])) {
        const trust = matches[0]![1].trust_level; projectTrust = trust === "trusted" || trust === "untrusted" ? trust : "unknown";
      }
    }
    const cache = new Map<string, { observation: CapabilityResourceObservation; fingerprint: string; bytes: number; decoded: string | null }>();
    const fingerprints: string[] = []; let totalBytes = 0;
    const results: CapabilityCatalogResult[] = [];
    for (const request of requests) {
      const result: CapabilityCatalogResult = { capabilityId: request.capabilityId, status: "matching", resources: [], codes: [] }; results.push(result);
      const desired = request.provider ? [{ name: request.provider.source.name, scope: request.provider.source.scope, path: null }] : request.entrypoints.map(value => ({ ...value, scope: "repo" }));
      let providerEntry: CatalogEntry | undefined;
      for (const selected of desired) {
        const matches = catalog.filter(value => value.name === selected.name && (request.provider || !(value.scope === "user" && value.enabled && userCopies.has(value.path))));
        if (matches.length === 0) { result.status = "missing"; result.codes.push("provider-not-in-catalog"); break; }
        if (matches.length !== 1) { result.status = "ambiguous"; result.codes.push("provider-catalog-ambiguous"); break; }
        const match = matches[0]!;
        if (!match.enabled) { result.status = "disabled"; result.codes.push("provider-disabled"); break; }
        if (match.scope !== selected.scope || selected.path !== null && match.path !== selected.path) { result.status = "ambiguous"; result.codes.push("provider-catalog-identity-differs"); break; }
        providerEntry = match;
      }
      if (result.status !== "matching" || !request.provider) continue;
      try {
        check(request.provider.resources.length <= 32);
        check(providerEntry && isAbsolute(providerEntry.path) && basename(providerEntry.path) === "SKILL.md");
        const providerRoot = await canonicalProjectRoot(dirname(providerEntry.path)); check(join(providerRoot, "SKILL.md") === providerEntry.path);
        const rootBefore = await identity(providerRoot), declared = new Set(["SKILL.md", ...request.provider.resources.map(resource => resource.path)]);
        let providerBytes = 0;
        for (const resource of [{ path: "SKILL.md", sha256: request.provider.entrypointSha256 }, ...request.provider.resources]) {
          const key = `${providerRoot}\0${resource.path}\0${resource.sha256}`; let found = cache.get(key);
          if (found) check(providerBytes + found.bytes <= BASELINE_BOUNDS.totalBytes);
          if (!found) {
            const allowance = Math.min(BASELINE_BOUNDS.fileBytes, BASELINE_BOUNDS.totalBytes - providerBytes, 8 * 1024 * 1024 - totalBytes);
            check(allowance > 0);
            const observation: CapabilityResourceObservation = { path: resource.path, expectedSha256: resource.sha256, observedSha256: null, status: "unknown" };
            let fingerprint = "unreadable", decoded: string | null = null, bytes = 0;
            // Charge the bounded attempt before I/O. Failed or changing reads keep this
            // conservative reservation; later providers cannot exceed the shared budget.
            totalBytes += allowance; bytes = allowance;
            try {
              const absolute = join(providerRoot, resource.path);
              let before: string | null = null; try { before = await identity(absolute); } catch { /* Missing and unsafe remain distinguished by readArtifact. */ }
              const file = await (readers.read ?? readArtifact)(providerRoot, resource.path, { maxBytes: allowance });
              if (file === null) { observation.status = "missing"; fingerprint = "missing"; totalBytes -= allowance; bytes = 0; }
              else {
                check(file.sizeBytes <= allowance); totalBytes -= allowance - file.sizeBytes; bytes = file.sizeBytes;
                const after = await identity(absolute); check(before === after);
                if (resource.path.toLowerCase().endsWith(".md")) { decoded = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes); check(!decoded.includes("\0")); }
                observation.observedSha256 = file.sha256; observation.status = file.sha256 === resource.sha256 ? "matching" : "drifted";
                fingerprint = digestRecord({ identity: after, sha256: file.sha256 });
              }
            } catch { observation.status = "unreadable"; }
            found = { observation, fingerprint, bytes, decoded }; cache.set(key, found);
          }
          providerBytes += found.bytes; check(providerBytes <= BASELINE_BOUNDS.totalBytes);
          result.resources.push({ ...found.observation }); fingerprints.push(digestRecord({ key, fingerprint: found.fingerprint }));
          if (resource.path.toLowerCase().endsWith(".md") && found.decoded !== null) {
            for (const reference of references(found.decoded)) {
              const local = posix.normalize(posix.join(posix.dirname(resource.path), reference.path));
              if (!declared.has(local) && !(reference.literal && declared.has(reference.path))) { result.status = "unknown"; if (!result.codes.includes("provider-undeclared-companion")) result.codes.push("provider-undeclared-companion"); }
            }
          }
        }
        check(await identity(providerRoot) === rootBefore); fingerprints.push(digestRecord({ providerRoot, identity: rootBefore }));
        if (result.status === "matching") result.status = result.resources.some(value => value.status === "unreadable" || value.status === "unknown") ? "unknown" : result.resources.some(value => value.status === "missing") ? "missing" : result.resources.some(value => value.status === "drifted") ? "drifted" : "matching";
        if (result.status !== "matching") result.codes.push("provider-resource-review-required");
      } catch { result.status = "unknown"; result.codes.push("provider-inspection-unavailable"); }
      result.codes = [...new Set(result.codes)];
    }
    check(digestRecord(snapshot(transport.identity)) === digestRecord(transportIdentity));
    return { configDigest: digestRecord(config), catalogDigest: digestRecord(catalog), identityDigest: digestRecord(transportIdentity), runtimeVersion: transportIdentity.version,
      executableSha256: transportIdentity.executableSha256, instanceId: transportIdentity.instanceId, projectTrust, results, resourceFingerprint: digestRecord(fingerprints) };
  } catch { throw new TypeError("Capability host inspection unavailable."); }
}
