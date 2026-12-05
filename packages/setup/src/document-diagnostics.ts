import { posix } from "node:path";
import { DOCUMENT_TOPICS, DOCUMENT_OWNERS, validateProjectRelativePath } from "../../contracts/src/index.js";
import { digestInstallationState, validateInstallationState, type InstallationState } from "../../contracts/src/installation.js";
import { digestRecord } from "../../contracts/src/reconciliation.js";
import { discoverProject, isPrivateDiscoveryPath } from "../../discovery/src/index.js";
import { ArtifactError, readArtifact, resolveArtifactPath } from "../../filesystem/src/project-files.js";
import type { TransactionWorkspace } from "../../transactions/src/index.js";
import { diagnoseInstallationUnderLock, type InstallationDiagnostics } from "./diagnostics.js";
import { readInstalledCapabilityConfiguration } from "./installed-capabilities.js";

export interface DocumentFinding { code: string; path: string | null; line: number | null; target: string | null; status: "attention-required" | "unknown" }
export interface DocumentDiagnosis {
  schemaVersion: 1; scope: "mapped-authorities-and-managed-markdown";
  status: "checks-passed" | "attention-required" | "unavailable" | "skipped" | "dormant";
  installationDigest: string | null; semanticReview: "not-run"; changed: false;
  coverage: { documents: number; localLinks: number; externalLinksSkipped: number; complete: boolean };
  findings: DocumentFinding[]; limitations: string[];
}
export const documentLimits = [
  "Checks cover mapped authorities and installed managed Markdown, not every project file or arbitrary prose consistency.",
  "Markdown links, images, reference definitions, ATX/Setext headings and explicit HTML anchors are checked; application-specific rendering and dynamic links need review.",
  "External URLs are not fetched. Excluded, unsafe, unsupported and unreadable paths remain unknown rather than missing.",
  "Semantic review, command execution, repair and skill activation are not performed. A mechanical pass does not establish current product guidance.",
  "Reads are bounded to 256 documents, 1024 targets, 4096 links, 8 KiB per parsed line, 256 KiB per Markdown file and 8 MiB per observation pass; observed changes prevent a pass.",
  "Directory links and unsupported Markdown syntax require review. Incomplete discovery coverage can prevent additional reads in large projects.",
];
export function emptyDocumentDiagnosis(): DocumentDiagnosis {
  return { schemaVersion: 1, scope: "mapped-authorities-and-managed-markdown", status: "skipped", installationDigest: null, semanticReview: "not-run", changed: false,
    coverage: { documents: 0, localLinks: 0, externalLinksSkipped: 0, complete: false }, findings: [], limitations: [...documentLimits] };
}
function visible(content: string): string[] {
  let fence = "", comment = false;
  return content.split(/\r?\n/u).map(line => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker) { if (!fence) fence = marker; else if (marker[0] === fence[0] && marker.length >= fence.length) fence = ""; return ""; }
    if (fence || /^(?: {4}|\t)/u.test(line)) return "";
    let result = "";
    for (let i = 0; i < line.length;) {
      if (comment) { const end = line.indexOf("-->", i); if (end < 0) break; comment = false; i = end + 3; }
      else { const start = line.indexOf("<!--", i); if (start < 0) { result += line.slice(i); break; } result += line.slice(i, start); comment = true; i = start + 4; }
    }
    return result;
  });
}
export function documentAnchors(content: string): Set<string> {
  const lines = visible(content), anchors = new Set<string>(), occurrences = new Map<string, number>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length > 8192) continue;
    for (const match of line.matchAll(/<(?:a|h[1-6])\s+[^>]*?(?:id|name)=["']([^"']+)["'][^>]*>/giu)) anchors.add(match[1]!);
    const heading = /^\s{0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/u.exec(line)?.[1]
      ?? (i + 1 < lines.length && /^\s{0,3}(?:=+|-+)\s*$/u.test(lines[i + 1]!) && line.trim() ? line.trim() : undefined);
    if (!heading) continue;
    const base = heading.replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1").replace(/<[^>]*>/gu, "").toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, "").replaceAll(" ", "-");
    const count = occurrences.get(base) ?? 0; occurrences.set(base, count + 1); anchors.add(count ? `${base}-${count}` : base);
  }
  return anchors;
}
function links(content: string): { target: string; line: number }[] {
  const result: { target: string; line: number }[] = [];
  const lines = visible(content);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.length > 8192) continue;
    const line = lines[i]!.replace(/(`+)[\s\S]*?\1/gu, "");
    const definition = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/u.exec(line);
    if (definition) { result.push({ target: definition[1]!.replace(/^<|>$/gu, ""), line: i + 1 }); continue; }
    for (const match of line.matchAll(/!?\[(?:\\.|[^\]\\])*\]\(\s*(<[^>]*>|(?:\\.|[^\s()\\]|\([^()]*\))*)(?:\s+["'][^\n]*?["'])?\s*\)/gu))
      result.push({ target: match[1]!.replace(/^<|>$/gu, "").replace(/\\([() ])/gu, "$1"), line: i + 1 });
  }
  return result;
}
export type DocumentReader = (path: string, text: boolean) => Promise<{ status: "read"; content: string | null; sha256: string | null } | { status: "missing" | "unknown" }>;
/** Bounded scanner; readers must independently enforce the selected project's filesystem boundary. */
export async function inspectDocumentLinks(paths: readonly string[], read: DocumentReader): Promise<DocumentDiagnosis> {
  const report = emptyDocumentDiagnosis(); report.status = "checks-passed"; report.coverage.complete = true;
  const observed = new Map<string, Awaited<ReturnType<DocumentReader>>>();
  const finding = (code: string, path: string | null, line: number | null, target: string | null, status: DocumentFinding["status"] = "attention-required") => {
    if (report.findings.length >= 512) { report.coverage.complete = false; return; }
    report.findings.push({ code, path, line, target, status }); if (status === "unknown") report.coverage.complete = false;
  };
  const get = async (path: string, text: boolean) => {
    const key = `${text}:${path}`;
    if (observed.has(key)) return observed.get(key)!;
    if (observed.size >= 1024) { report.coverage.complete = false; return { status: "unknown" } as const; }
    const value = await read(path, text); observed.set(key, value); return value;
  };
  if (paths.length > 256) finding("document-budget-exceeded", null, null, null, "unknown");
  for (const path of paths.slice(0, 256)) {
    if (!validateProjectRelativePath(path).valid) { finding("invalid-document-path", null, null, null, "unknown"); continue; }
    const source = await get(path, true);
    if (source.status !== "read" || source.content === null) { finding(source.status === "missing" ? "document-missing" : "document-unavailable", path, null, null, source.status === "missing" ? "attention-required" : "unknown"); continue; }
    report.coverage.documents++;
    if (visible(source.content).some(line => line.length > 8192)) finding("markdown-line-budget-exceeded", path, null, null, "unknown");
    for (const link of links(source.content)) {
      if (/^[a-z][a-z0-9+.-]*:/iu.test(link.target) || link.target.startsWith("//")) { report.coverage.externalLinksSkipped++; continue; }
      if (report.coverage.localLinks >= 4096) { finding("link-budget-exceeded", path, null, null, "unknown"); break; }
      report.coverage.localLinks++;
      const hash = link.target.indexOf("#"), rawDestination = hash < 0 ? link.target : link.target.slice(0, hash); let destination: string, anchor: string;
      try { destination = decodeURIComponent(rawDestination.split("?", 1)[0]!); anchor = hash < 0 ? "" : decodeURIComponent(link.target.slice(hash + 1)); }
      catch { finding("link-invalid-encoding", path, link.line, null); continue; }
      const target = destination ? posix.normalize(posix.join(posix.dirname(path), destination)) : path;
      if (destination.startsWith("/") || destination.includes("\\") || !validateProjectRelativePath(target).valid) { finding("link-outside-project-or-invalid", path, link.line, null, "unknown"); continue; }
      if (isPrivateDiscoveryPath(target)) { finding("link-target-excluded", path, link.line, null, "unknown"); continue; }
      const markdown = /\.md$/iu.test(target), observedTarget = await get(target, markdown && !!anchor);
      if (observedTarget.status !== "read") finding(observedTarget.status === "missing" ? "link-target-missing" : "link-target-unavailable", path, link.line, target, observedTarget.status === "missing" ? "attention-required" : "unknown");
      else if (markdown && anchor && observedTarget.content !== null && visible(observedTarget.content).some(line => line.length > 8192)) finding("markdown-line-budget-exceeded", path, link.line, target, "unknown");
      else if (markdown && anchor && (observedTarget.content === null || !documentAnchors(observedTarget.content).has(anchor))) finding("link-anchor-missing", path, link.line, target);
    }
  }
  // Do not accept results from files that changed while the scan was running.
  for (const [key, before] of observed) {
    const split = key.indexOf(":"), after = await read(key.slice(split + 1), key.slice(0, split) === "true");
    if (digestRecord(before) !== digestRecord(after)) finding("document-observation-changed", key.slice(split + 1), null, null, "unknown");
  }
  report.status = !report.coverage.complete ? "unavailable" : report.findings.length ? "attention-required" : "checks-passed";
  return report;
}
function privateDocumentPaths(state: InstallationState): string[] {
  readInstalledCapabilityConfiguration(state); // Validates private manifest, binding and package identity.
  const baseline = state.artifacts.find(a => a.path === ".thoth/render-manifest.json")!.baseline!;
  const manifest = JSON.parse(Buffer.from(baseline.contentBase64, "base64").toString("utf8")) as { authorities: { topic: string; owner: string; choice: string; path: string | null }[] };
  if (manifest.authorities.length !== DOCUMENT_TOPICS.length) throw new TypeError("Incomplete private authority map.");
  const topics = new Set<string>(), paths = new Set<string>();
  for (const authority of manifest.authorities) {
    const topic = DOCUMENT_TOPICS.find(t => t === authority.topic);
    if (!topic || topics.has(topic) || authority.owner !== DOCUMENT_OWNERS[topic]) throw new TypeError("Invalid private authority map."); topics.add(topic);
    if (authority.choice === "not-applicable" && authority.path === null) continue;
    if (!["reuse", "create"].includes(authority.choice) || typeof authority.path !== "string" || !validateProjectRelativePath(authority.path).valid) throw new TypeError("Unresolved private authority map.");
    paths.add(authority.path);
  }
  for (const artifact of state.artifacts) if (artifact.ownership === "managed" && artifact.baseline && /\.md$/iu.test(artifact.path)) paths.add(artifact.path);
  return [...paths].sort();
}
export async function diagnoseDocuments(workspace: TransactionWorkspace): Promise<{ diagnosis: InstallationDiagnostics; documents: DocumentDiagnosis }> {
  return workspace.withExclusiveLock(async () => {
    const diagnosis = await diagnoseInstallationUnderLock(workspace); let documents = emptyDocumentDiagnosis();
    if (diagnosis.installationStatus === "detached") { documents.status = "dormant"; return { diagnosis, documents }; }
    if (diagnosis.status !== "healthy" || diagnosis.pendingTransactions?.length !== 0) return { diagnosis, documents };
    try {
      const checked = validateInstallationState(await workspace.readInstallation());
      if (!checked.valid || checked.value.canonicalProjectRoot !== workspace.canonicalProjectRoot || checked.value.rootIdentity !== workspace.rootIdentity) throw new Error();
      const state = checked.value, generation = digestInstallationState(state), paths = privateDocumentPaths(state);
      const inventory = await discoverProject(workspace.canonicalProjectRoot); const budgets = [0, 0], reads = new Map<string, number>();
      const reader: DocumentReader = async (path, text) => {
        if (isPrivateDiscoveryPath(path) || inventory.coverage.excludedPaths.some(p => path === p || path.startsWith(`${p}/`)) || inventory.boundaries.some(b => b.kind === "nested-repository" && (path === b.path || path.startsWith(`${b.path}/`))) ||
          (inventory.coverage.truncated || inventory.coverage.gaps.length > 0) && !inventory.sources.some(s => s.path === path && s.status === "read")) return { status: "unknown" };
        try {
          if (!text) { await resolveArtifactPath(workspace.canonicalProjectRoot, path); return { status: "read", content: null, sha256: null }; }
          const pass = Math.min(reads.get(path) ?? 0, 1); reads.set(path, pass + 1);
          if (budgets[pass]! >= 8 * 1024 * 1024) return { status: "unknown" };
          const file = await readArtifact(workspace.canonicalProjectRoot, path, { maxBytes: Math.min(256 * 1024, 8 * 1024 * 1024 - budgets[pass]!) });
          if (!file) return { status: "missing" }; budgets[pass]! += file.sizeBytes;
          return { status: "read", content: new TextDecoder("utf-8", { fatal: true }).decode(file.bytes), sha256: file.sha256 };
        } catch (error) { return { status: error instanceof ArtifactError && ["missing-file", "missing-parent"].includes(error.code) ? "missing" : "unknown" }; }
      };
      documents = await inspectDocumentLinks(paths, reader); documents.installationDigest = generation;
      const finalDiagnosis = await diagnoseInstallationUnderLock(workspace);
      if (digestRecord(finalDiagnosis) !== digestRecord(diagnosis) || digestInstallationState(await workspace.readInstallation()) !== generation || (await workspace.pendingTransactions()).length || generation !== diagnosis.installation?.installationDigest) {
        documents.status = "unavailable"; documents.coverage.complete = false; documents.findings.push({ code: "installation-observation-changed", path: null, line: null, target: null, status: "unknown" });
      }
    } catch { documents.status = "unavailable"; documents.coverage.complete = false; documents.findings.push({ code: "document-inspection-unavailable", path: null, line: null, target: null, status: "unknown" }); }
    return { diagnosis, documents };
  });
}
