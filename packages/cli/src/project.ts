import {
  DOCUMENT_TOPICS,
  validateAuthorityMap,
  type AuthorityMapV1,
  type ValidationIssue,
} from "../../contracts/src/index.js";
import { ArtifactError, canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";

export const DEFAULT_AUTHORITY_MAP = ".thoth/context-map.json";

export async function projectRoot(input: string): Promise<string> {
  return canonicalProjectRoot(input);
}

export interface FileEvidence {
  path: string;
  sha256: string;
  sizeBytes: number;
}

export async function readProjectFile(root: string, path: string): Promise<{
  evidence: FileEvidence;
  bytes: Buffer;
} | null> {
  const file = await readArtifact(root, path);
  if (!file) return null;
  const {bytes, ...evidence} = file;
  return {evidence, bytes};
}

function errorMessage(error: unknown): string {
  if (error instanceof ArtifactError) return error.message;
  const code = (error as NodeJS.ErrnoException)?.code;
  return code ? `File could not be read (${code}).` : "File could not be read.";
}

function rootDocument(topic: string): string {
  return `${topic.replaceAll("-", "_").toUpperCase()}.md`;
}

export async function inspectProject(root: string) {
  const documents = await Promise.all(DOCUMENT_TOPICS.map(async (topic) => {
    const path = rootDocument(topic);
    try {
      const file = await readProjectFile(root, path);
      return file ? { topic, status: "observed" as const, ...file.evidence } : { topic, path, status: "missing" as const };
    } catch (error) {
      return { topic, path, status: "unreadable" as const, message: errorMessage(error) };
    }
  }));
  const markerPaths = ["package.json", "pyproject.toml", "Cargo.toml", "go.mod", "global.json", "Directory.Build.props", DEFAULT_AUTHORITY_MAP];
  const markers = await Promise.all(markerPaths.map(async (path) => {
    try {
      const file = await readProjectFile(root, path);
      return file ? { status: "observed" as const, ...file.evidence } : { path, status: "missing" as const };
    } catch (error) {
      return { path, status: "unreadable" as const, message: errorMessage(error) };
    }
  }));
  return {
    schemaVersion: 1 as const,
    command: "inspect" as const,
    projectRoot: root,
    scope: "root-inventory" as const,
    discoveryComplete: false,
    documents,
    markers,
    limitations: [
      "Root filenames are observations, not proof of active host instruction precedence.",
      "Nested subsystems, product intent, command behavior, and host capabilities have not been investigated.",
      "Inspection does not install, execute project scripts, or change the target.",
    ],
  };
}

export interface AuthorityReport {
  schemaVersion: 1;
  command: "validate";
  projectRoot: string;
  mapPath: string;
  status: "valid" | "invalid";
  projectId?: string;
  issues: ValidationIssue[];
  checkedFiles: FileEvidence[];
  limitations: string[];
}

export async function validateProject(root: string, mapPath = DEFAULT_AUTHORITY_MAP): Promise<AuthorityReport> {
  const report: AuthorityReport = {
    schemaVersion: 1, command: "validate", projectRoot: root, mapPath,
    status: "invalid", issues: [], checkedFiles: [],
    limitations: ["Record shape, referenced file presence, and recorded file hashes are checked; semantic accuracy and host execution are not proven."],
  };
  let map: AuthorityMapV1;
  try {
    const file = await readProjectFile(root, mapPath);
    if (!file) {
      report.issues.push({ path: mapPath, message: "Authority map is missing; inspection does not create one." });
      return report;
    }
    let value: unknown;
    try { value = JSON.parse(file.bytes.toString("utf8")); }
    catch { report.issues.push({ path: mapPath, message: "Authority map is not valid JSON." }); return report; }
    const validated = validateAuthorityMap(value);
    if (!validated.valid) {
      report.issues.push(...validated.issues.map((issue) => ({ path: `${mapPath}${issue.path}`, message: issue.message })));
      return report;
    }
    map = validated.value;
    report.projectId = map.projectId;
    report.checkedFiles.push(file.evidence);
  } catch (error) {
    report.issues.push({ path: mapPath, message: errorMessage(error) });
    return report;
  }
  const files = new Map<string, Awaited<ReturnType<typeof readProjectFile>>>();
  async function check(path: string) {
    if (files.has(path)) return files.get(path) ?? null;
    try {
      const file = await readProjectFile(root, path);
      files.set(path, file);
      if (file) report.checkedFiles.push(file.evidence);
      else report.issues.push({ path, message: "Referenced file is missing." });
      return file;
    } catch (error) {
      files.set(path, null);
      report.issues.push({ path, message: errorMessage(error) });
      return null;
    }
  }
  for (const entry of map.entries) {
    if (entry.canonicalPath) await check(entry.canonicalPath);
    for (const source of entry.sources) {
      if (source.kind !== "project-file") continue;
      const file = await check(source.path);
      if (file && file.evidence.sha256 !== source.sha256) {
        report.issues.push({ path: source.path, message: `Recorded source hash is stale for topic ${entry.topic}. Recheck the source before refreshing its evidence.` });
      }
    }
  }
  report.status = report.issues.length === 0 ? "valid" : "invalid";
  return report;
}
