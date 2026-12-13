import { Ajv2020 } from "ajv/dist/2020.js";
import type { ErrorObject, ValidateFunction } from "ajv";
import { fullFormats } from "ajv-formats/dist/formats.js";
import schema from "../schemas/foundation.schema.json" with { type: "json" };

export type DocumentTopic =
  | "agents" | "architecture" | "design" | "conventions" | "development"
  | "testing" | "workflow" | "project" | "codemap" | "api" | "learnings"
  | "roadmap" | "data" | "security-model" | "operations";

export type CanonicalAgentRole =
  | "coordinator" | "architect" | "designer" | "developer" | "qa"
  | "documentation" | "scribe" | "researcher" | "security" | "gatekeeper" | "sage";

export type AgentRole = CanonicalAgentRole | "builder" | "historian" | "scrive";
/** Public names are aliases. Stored role IDs, hashes and native filenames stay stable. */
export const ROLE_ALIASES = Object.freeze({
  coordinator:"Vizier", developer:"Builder", qa:"Inquisitor", security:"Watchman", documentation:"Archivist",
} satisfies Partial<Record<CanonicalAgentRole,string>>);
export const ROLE_ALIAS_SKILLS = Object.freeze(Object.values(ROLE_ALIASES).map(label=>`thoth-${label.toLowerCase()}`));
export function roleFromInput(role:string):string {
  const name=role.toLowerCase();
  if(name==="chief")return "coordinator";
  for(const [id,label] of Object.entries(ROLE_ALIASES))if(label.toLowerCase()===name)return id;
  return AGENT_ROLES.find(id=>id===name)??role;
}
export function roleSkillNames(role:AgentRole):string[] {
  const canonical=canonicalAgentRole(role);
  const names=canonical==="coordinator"?["thoth-chief","thoth-coordinator"]:[`thoth-${canonical}`];
  if(Object.hasOwn(ROLE_ALIASES,canonical))names.unshift(`thoth-${ROLE_ALIASES[canonical as keyof typeof ROLE_ALIASES].toLowerCase()}`);
  return names;
}
export const canonicalAgentRole = (role: AgentRole): CanonicalAgentRole => role === "builder" ? "developer" : (role === "historian" || role === "scrive") ? "scribe" : role;

/** Display only. Keep stored keys, evidence and native names unchanged. */
const UPDATE_LABELS = Object.freeze({
  coordinator: "[𓂀 Vizier]",
  architect: "[📐 Architect]",
  researcher: "[🐪 Researcher]",
  designer: "[🎨 Designer]",
  developer: "[🔨 Builder]",
  qa: "[🔍 Inquisitor]",
  security: "[🛡️ Watchman]",
  documentation: "[📜 Archivist]",
  gatekeeper: "[🗝️ Gatekeeper]",
  scribe: "[🪶 Scribe]",
  sage: "[🦉 Sage]",
} satisfies Record<CanonicalAgentRole,string>);
export function roleUpdateLabel(role:string):string {
  const id=roleFromInput(role.toLowerCase());
  const key=id==="research"?"researcher":canonicalAgentRole(id as AgentRole);
  return Object.hasOwn(UPDATE_LABELS,key) ? UPDATE_LABELS[key] : `[${role}]`;
}

export const DOCUMENT_TOPICS: readonly DocumentTopic[] = Object.freeze(
  [...schema.$defs.authorityEntry.properties.topic.enum] as DocumentTopic[],
);
export const AGENT_ROLES: readonly CanonicalAgentRole[] = Object.freeze(
  [...schema.$defs.authorityEntry.properties.owner.enum].filter(role => role !== "builder" && role !== "historian" && role !== "scrive") as CanonicalAgentRole[],
);
// Preserve stored IDs and hashes; legacy namespaces are not rewritten by validation.
export const STORED_AGENT_ROLES: readonly AgentRole[] = Object.freeze([...AGENT_ROLES, "builder", "historian", "scrive"]);
export const DOCUMENT_OWNERS: Readonly<Record<DocumentTopic, AgentRole>> = Object.freeze({
  agents: "coordinator", architecture: "architect", design: "designer",
  conventions: "architect", development: "developer", testing: "qa",
  workflow: "coordinator", project: "coordinator", codemap: "documentation",
  api: "architect", learnings: "scribe", roadmap: "coordinator",
  data: "architect", "security-model": "security", operations: "gatekeeper",
});

export type SourceReferenceV1 =
  | { kind: "project-file"; path: string; sha256: string }
  | { kind: "external-url"; url: string; revision?: string }
  | { kind: "host-event"; sessionId: string; eventId: string };

export type EvidenceReferenceV1 = {
  evidenceId: string;
  source: SourceReferenceV1;
  observedAt: string;
  summary: string;
} & (
  | { kind: "execution"; outcome: "passed" | "failed" }
  | { kind: "inspection" | "user-statement"; outcome?: never }
);

export type AuthorityEntryV1 = {
  topic: DocumentTopic;
  owner: AgentRole;
  sources: SourceReferenceV1[];
  readWhen: string[];
  updateWhen: string[];
} & (
  | { status: "active"; canonicalPath: string; reason?: string }
  | { status: "unknown" | "not-applicable"; canonicalPath?: string; reason: string }
);

export interface AuthorityMapV1 {
  schemaVersion: 1;
  recordType: "authority-map";
  projectId: string;
  entries: AuthorityEntryV1[];
}

export interface ProjectIdentityV1 {
  schemaVersion: 1;
  recordType: "project-identity";
  projectId: string;
  checkoutId: string;
  createdAt: string;
}

export interface CapabilityObservationV1 {
  capabilityId: string;
  availability: "available" | "unavailable" | "unknown";
  configuration: "configured" | "not-configured" | "not-required" | "unknown";
  exercise: "passed" | "failed" | "not-run";
  evidenceIds: string[];
  notes: string;
}

export interface CapabilityProbeV1 {
  schemaVersion: 1;
  recordType: "capability-probe";
  projectId: string;
  checkoutId: string;
  taskId: string;
  recordedAt: string;
  host: { name: string; surface: "desktop" | "cli" | "ide" | "other"; version: string; platform: string };
  capabilities: CapabilityObservationV1[];
  evidence: EvidenceReferenceV1[];
}

export interface ValidationIssue { path: string; message: string }
export type ValidationResult<T> =
  | { valid: true; value: T }
  | { valid: false; issues: ValidationIssue[] };

// Lexical validation is not a filesystem containment check. The I/O boundary
// must also resolve existing parents and reject symlink/junction escape.
function pathProblem(value: string): string | undefined {
  if (value.length === 0 || value.length > 4096) return "must contain 1 to 4096 characters";
  if (value !== value.normalize("NFC")) return "must use NFC Unicode normalization";
  if (/[\\<>:"|?*\u0000-\u001f\u007f]/u.test(value)) return "contains a forbidden path character";
  const parts = value.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") return "must be a normalized relative path without empty, dot, or parent segments";
    if (/[. ]$/u.test(part)) return "path segments must not end in a dot or space";
    if (/^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/iu.test(part)) {
      return "contains a Windows reserved device name";
    }
  }
  return undefined;
}

export function validateProjectRelativePath(value: unknown): ValidationResult<string> {
  if (typeof value !== "string") return { valid: false, issues: [{ path: "", message: "must be a string" }] };
  const problem = pathProblem(value);
  return problem === undefined
    ? { valid: true, value }
    : { valid: false, issues: [{ path: "", message: problem }] };
}

const ajv = new Ajv2020({ allErrors: true, strict: true, coerceTypes: false, useDefaults: false, removeAdditional: false });
ajv.addFormat("date-time", fullFormats["date-time"]!);
ajv.addFormat("uri", fullFormats.uri!);
ajv.addFormat("project-relative-path", { type: "string", validate: (value: string) => pathProblem(value) === undefined });
ajv.addSchema(schema);

const authorityValidator = ajv.compile<AuthorityMapV1>({ $ref: `${schema.$id}#/$defs/authorityMap` });
const identityValidator = ajv.compile<ProjectIdentityV1>({ $ref: `${schema.$id}#/$defs/projectIdentity` });
const probeValidator = ajv.compile<CapabilityProbeV1>({ $ref: `${schema.$id}#/$defs/capabilityProbe` });
const sourceValidator = ajv.compile<SourceReferenceV1>({ $ref: `${schema.$id}#/$defs/source` });
const evidenceValidator = ajv.compile<EvidenceReferenceV1>({ $ref: `${schema.$id}#/$defs/evidence` });

// Export a copy so callers cannot alter the schema used by compiled validators.
export const foundationSchema = structuredClone(schema);

function schemaIssues(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  return (errors ?? []).map((error) => ({
    path: error.instancePath,
    message: error.message ?? "does not match the schema",
  }));
}

function validate<T>(validator: ValidateFunction<T>, input: unknown): ValidationResult<T> {
  return validator(input)
    ? { valid: true, value: input }
    : { valid: false, issues: schemaIssues(validator.errors) };
}

export function validateSourceReference(value: unknown): ValidationResult<SourceReferenceV1> {
  return validate(sourceValidator, value);
}

export function validateEvidenceReference(value: unknown): ValidationResult<EvidenceReferenceV1> {
  return validate(evidenceValidator, value);
}

export function validateProjectIdentity(value: unknown): ValidationResult<ProjectIdentityV1> {
  return validate(identityValidator, value);
}

function addPath(path: string, at: string, seen: Map<string, string>, issues: ValidationIssue[]): void {
  const key = path.toLowerCase();
  const existing = seen.get(key);
  if (existing !== undefined && existing !== path) {
    issues.push({ path: at, message: `case-variant path conflicts with ${existing}` });
  } else {
    seen.set(key, path);
  }
}

export function validateAuthorityMap(value: unknown): ValidationResult<AuthorityMapV1> {
  const result = validate(authorityValidator, value);
  if (!result.valid) return result;
  const issues: ValidationIssue[] = [];
  const topics = new Set<DocumentTopic>();
  const paths = new Map<string, string>();
  for (const [index, entry] of result.value.entries.entries()) {
    const at = `/entries/${index}`;
    if (topics.has(entry.topic)) issues.push({ path: `${at}/topic`, message: "duplicate document topic" });
    topics.add(entry.topic);
    if (canonicalAgentRole(entry.owner) !== DOCUMENT_OWNERS[entry.topic]) {
      issues.push({ path: `${at}/owner`, message: `expected accountable owner ${DOCUMENT_OWNERS[entry.topic]}` });
    }
    if (entry.canonicalPath !== undefined) addPath(entry.canonicalPath, `${at}/canonicalPath`, paths, issues);
    for (const [sourceIndex, source] of entry.sources.entries()) {
      if (source.kind === "project-file") addPath(source.path, `${at}/sources/${sourceIndex}/path`, paths, issues);
    }
  }
  return issues.length === 0 ? result : { valid: false, issues };
}

export function validateCapabilityProbe(value: unknown): ValidationResult<CapabilityProbeV1> {
  const result = validate(probeValidator, value);
  if (!result.valid) return result;
  const issues: ValidationIssue[] = [];
  const evidence = new Map<string, EvidenceReferenceV1>();
  for (const [index, item] of result.value.evidence.entries()) {
    if (evidence.has(item.evidenceId)) issues.push({ path: `/evidence/${index}/evidenceId`, message: "duplicate evidence ID" });
    evidence.set(item.evidenceId, item);
  }
  const capabilities = new Set<string>();
  for (const [index, capability] of result.value.capabilities.entries()) {
    const at = `/capabilities/${index}`;
    if (capabilities.has(capability.capabilityId)) issues.push({ path: `${at}/capabilityId`, message: "duplicate capability ID" });
    capabilities.add(capability.capabilityId);
    for (const [refIndex, id] of capability.evidenceIds.entries()) {
      if (!evidence.has(id)) issues.push({ path: `${at}/evidenceIds/${refIndex}`, message: "evidence ID does not resolve in this report" });
    }
    if (capability.exercise !== "not-run") {
      const matchingExecution = capability.evidenceIds.some((id) => {
        const item = evidence.get(id);
        return item?.kind === "execution" && item.outcome === capability.exercise;
      });
      if (!matchingExecution) {
        issues.push({ path: `${at}/evidenceIds`, message: `exercise ${capability.exercise} requires matching execution evidence` });
      }
    }
  }
  return issues.length === 0 ? result : { valid: false, issues };
}
