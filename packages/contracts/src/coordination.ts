import {
  STORED_AGENT_ROLES, validateEvidenceReference, validateProjectRelativePath, validateSourceReference,
  type AgentRole, type CapabilityObservationV1, type EvidenceReferenceV1, type SourceReferenceV1,
} from "./index.js";
import { canonicalJson, digestRecord } from "./reconciliation.js";

export const COORDINATION_BOUNDS = Object.freeze({ recordBytes: 2 * 1024 * 1024, depth: 24, nodes: 100000,
  files: 512, dispatches: 64, acceptance: 128, evidence: 256, findings: 128, capabilities: 128, text: 8000 });
export interface SnapshotFile { path: string; sha256: string | null }
export interface CoordinationSnapshot { digest: string; files: SnapshotFile[] }
export interface TaskAcceptance { id: string; description: string; required: boolean; owner: AgentRole }
export interface SpecialistDispatch {
  dispatchId: string; role: AgentRole; mode: "independent-agent" | "role-pass"; objective: string;
  readPaths: string[]; writePaths: string[]; acceptanceIds: string[]; dependsOnDispatchIds: string[];
  requiredCapabilities: string[]; stopCondition: string;
}
/** Reported routing and work boundaries never create host permissions or a goal. */
export interface TaskBriefV1 {
  schemaVersion: 1; recordType: "task-brief"; projectId: string; checkoutId: string; taskId: string; objective: string;
  entry: { kind: "ordinary" | "explicit-skill" | "native-plan" | "native-goal";
    procedure: "thoth-plan" | "thoth-goal" | "thoth-review"; mode: "planning" | "execution" | "unknown"; reported: true };
  snapshot: CoordinationSnapshot; authorityRefs: SourceReferenceV1[]; acceptance: TaskAcceptance[];
  dispatches: SpecialistDispatch[]; capabilityObservations: CapabilityObservationV1[]; evidence: EvidenceReferenceV1[];
}
export interface SpecialistFinding { id: string; severity: "required" | "advisory"; summary: string; evidenceIds: string[] }
/** Host identifiers and supplied evidence are assertions, not authenticated execution. */
export interface SpecialistResultV1 {
  schemaVersion: 1; recordType: "specialist-result"; projectId: string; checkoutId: string; taskId: string;
  dispatchId: string; briefDigest: string; attemptId: string; role: AgentRole;
  actualMode: "independent-agent" | "role-pass"; actualHostAgentId: string | null;
  status: "completed" | "partial" | "blocked"; summary: string; reviewedSnapshot: CoordinationSnapshot;
  artifacts: { path: string; beforeSha256: string | null; afterSha256: string | null }[];
  evidence: EvidenceReferenceV1[]; findings: SpecialistFinding[];
  acceptance: { id: string; status: "satisfied" | "unsatisfied" | "unknown"; evidenceIds: string[] }[];
  unresolved: string[]; proposedLearning: { summary: string; evidenceIds: string[] }[]; nextAction: string;
}

export class CoordinationError extends TypeError {
  constructor(readonly code: string) { super(code); }
}
function check(value: unknown, code: string): asserts value { if (!value) throw new CoordinationError(code); }
function object(value: unknown, fields: readonly string[]): asserts value is Record<string, unknown> {
  check(value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).sort().join(",") === [...fields].sort().join(","), "coordination-fields");
}
function list(value: unknown, max: number, min = 0): asserts value is unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max, "coordination-array-bound");
}
function id(value: unknown): asserts value is string {
  check(typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$(?![\s\S])/u.test(value), "coordination-id");
}
function textValue(value: unknown, max: number = COORDINATION_BOUNDS.text): asserts value is string {
  check(typeof value === "string" && value.trim().length > 0 && value.length <= max
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value), "coordination-text");
}
function sha(value: unknown, nullable = false): void {
  check(nullable && value === null || typeof value === "string" && /^[a-f0-9]{64}$(?![\s\S])/u.test(value), "coordination-digest");
}
function choice(value: unknown, choices: readonly unknown[]): void { check(choices.includes(value), "coordination-choice"); }
function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
/** Inspect descriptors before serialization so getters, cycles and oversized inputs
 * cannot be mistaken for a validated snapshot. No input objects are retained. */
function clone(input: unknown): unknown {
  let nodes = 0, bytes = 0;
  const ancestors = new Set<object>();
  function walk(value: unknown, depth: number): void {
    check(++nodes <= COORDINATION_BOUNDS.nodes && depth <= COORDINATION_BOUNDS.depth, "coordination-json-bound");
    if (typeof value === "string") { bytes += Buffer.byteLength(value); check(bytes <= COORDINATION_BOUNDS.recordBytes, "coordination-byte-bound"); return; }
    if (value === null || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) return;
    check(value !== null && typeof value === "object" && !ancestors.has(value), "coordination-json");
    const array = Array.isArray(value), prototype = Object.getPrototypeOf(value);
    check(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null, "coordination-json");
    const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(value);
    check(!keys.some(key => typeof key !== "string"), "coordination-json");
    if (array) check(Object.keys(value).length === value.length && value.length <= COORDINATION_BOUNDS.nodes, "coordination-json");
    ancestors.add(value);
    for (const key of keys as string[]) {
      if (array && key === "length") continue;
      const field = descriptors[key]!;
      check(field.enumerable && "value" in field, "coordination-json");
      if (array) check(/^(0|[1-9][0-9]*)$/u.test(key) && Number(key) < value.length, "coordination-json");
      bytes += Buffer.byteLength(key); check(bytes <= COORDINATION_BOUNDS.recordBytes, "coordination-byte-bound");
      walk(field.value, depth + 1);
    }
    ancestors.delete(value);
  }
  walk(input, 0);
  const serialized = canonicalJson(input);
  check(Buffer.byteLength(serialized) <= COORDINATION_BOUNDS.recordBytes, "coordination-byte-bound");
  return JSON.parse(serialized) as unknown;
}
function unique(values: string[], code: string): void { check(new Set(values).size === values.length, code); }
function ids(value: unknown, max: number): asserts value is string[] {
  list(value, max); value.forEach(id); unique(value as string[], "coordination-duplicate-id");
}
function path(value: unknown): asserts value is string { check(validateProjectRelativePath(value).valid, "coordination-path"); }
function overlap(left: string, right: string): boolean { return left === right || left.startsWith(right + "/") || right.startsWith(left + "/"); }
function paths(value: unknown): asserts value is string[] {
  list(value, COORDINATION_BOUNDS.files); value.forEach(path);
  const keys = (value as string[]).map(p => p.toLowerCase()); unique(keys, "coordination-path-collision");
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) check(!overlap(keys[i]!, keys[j]!), "coordination-redundant-scope");
}
function snapshotFiles(value: unknown): asserts value is SnapshotFile[] {
  list(value, COORDINATION_BOUNDS.files);
  const names: string[] = [];
  for (const file of value) { object(file, ["path", "sha256"]); path(file.path); sha(file.sha256, true); names.push(file.path); }
  paths(names); caseConsistency(names);
}
function fileDigest(files: SnapshotFile[]): string {
  return digestRecord([...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
export function snapshotDigest(input: readonly SnapshotFile[]): string {
  const files = clone(input); snapshotFiles(files); return fileDigest(files);
}
function snapshot(value: unknown): asserts value is CoordinationSnapshot {
  object(value, ["digest", "files"]); sha(value.digest); snapshotFiles(value.files);
  check(value.digest === fileDigest(value.files), "coordination-snapshot-digest");
}
function source(value: unknown): asserts value is SourceReferenceV1 { check(validateSourceReference(value).valid, "coordination-source"); }
function evidence(value: unknown): asserts value is EvidenceReferenceV1[] {
  list(value, COORDINATION_BOUNDS.evidence);
  for (const item of value) check(validateEvidenceReference(item).valid, "coordination-evidence");
  unique((value as EvidenceReferenceV1[]).map(item => item.evidenceId), "coordination-duplicate-evidence");
}
function referencedEvidence(value: unknown, entries: readonly EvidenceReferenceV1[]): asserts value is string[] {
  ids(value, COORDINATION_BOUNDS.evidence); const known = new Set(entries.map(item => item.evidenceId));
  check(value.every(key => known.has(key)), "coordination-evidence-reference");
}
function capability(value: unknown, entries: EvidenceReferenceV1[]): void {
  object(value, ["capabilityId", "availability", "configuration", "exercise", "evidenceIds", "notes"]);
  id(value.capabilityId); choice(value.availability, ["available", "unavailable", "unknown"]);
  choice(value.configuration, ["configured", "not-configured", "not-required", "unknown"]);
  choice(value.exercise, ["passed", "failed", "not-run"]); textValue(value.notes);
  referencedEvidence(value.evidenceIds, entries);
  const evidenceIds = value.evidenceIds;
  if (value.availability !== "unknown" || value.configuration !== "unknown") check(entries.some(item => evidenceIds.includes(item.evidenceId)
    && item.kind !== "user-statement"), "coordination-capability-evidence");
  if (value.exercise !== "not-run") check(entries.some(item => evidenceIds.includes(item.evidenceId)
    && item.kind === "execution" && item.outcome === value.exercise), "coordination-execution-evidence");
}
function caseConsistency(names: readonly string[]): void {
  const known = new Map<string, string>();
  for (const name of names) {
    // Check each prefix too: src/a.ts and SRC/b.ts are a directory alias.
    const segments = name.split("/");
    for (let n = 1; n <= segments.length; n++) {
      const prefix = segments.slice(0, n).join("/"), key = prefix.toLowerCase(), prior = known.get(key);
      check(prior === undefined || prior === prefix, "coordination-path-collision"); known.set(key, prefix);
    }
  }
}
function common(value: Record<string, unknown>, recordType: string): void {
  check(value.schemaVersion === 1 && value.recordType === recordType, "coordination-version");
  id(value.projectId); id(value.checkoutId); id(value.taskId);
}
export function requireTaskBrief(input: unknown): TaskBriefV1 {
  const value = clone(input);
  object(value, ["schemaVersion", "recordType", "projectId", "checkoutId", "taskId", "objective", "entry", "snapshot", "authorityRefs", "acceptance", "dispatches", "capabilityObservations", "evidence"]);
  common(value, "task-brief"); textValue(value.objective); snapshot(value.snapshot); evidence(value.evidence);
  object(value.entry, ["kind", "procedure", "mode", "reported"]);
  choice(value.entry.kind, ["ordinary", "explicit-skill", "native-plan", "native-goal"]);
  choice(value.entry.procedure, ["thoth-plan", "thoth-goal", "thoth-review"]);
  choice(value.entry.mode, ["planning", "execution", "unknown"]); check(value.entry.reported === true, "coordination-reported-entry");
  if (value.entry.kind === "native-plan") check(value.entry.procedure === "thoth-plan" && value.entry.mode === "planning", "coordination-entry-mode");
  if (value.entry.kind === "native-goal") check(value.entry.procedure === "thoth-goal", "coordination-entry-mode");
  list(value.authorityRefs, COORDINATION_BOUNDS.files); value.authorityRefs.forEach(source);
  unique(value.authorityRefs.map(item => digestRecord(item)), "coordination-duplicate-source");
  list(value.acceptance, COORDINATION_BOUNDS.acceptance, 1);
  for (const entry of value.acceptance) { object(entry, ["id", "description", "required", "owner"]); id(entry.id); textValue(entry.description); check(typeof entry.required === "boolean", "coordination-required"); choice(entry.owner, STORED_AGENT_ROLES); }
  const accepted = value.acceptance as unknown as TaskAcceptance[];
  unique(accepted.map(item => item.id), "coordination-duplicate-acceptance");
  list(value.capabilityObservations, COORDINATION_BOUNDS.capabilities); value.capabilityObservations.forEach(item => capability(item, value.evidence as EvidenceReferenceV1[]));
  const capabilities = value.capabilityObservations as unknown as CapabilityObservationV1[];
  unique(capabilities.map(item => item.capabilityId), "coordination-duplicate-capability");
  list(value.dispatches, COORDINATION_BOUNDS.dispatches);
  for (const dispatch of value.dispatches) {
    object(dispatch, ["dispatchId", "role", "mode", "objective", "readPaths", "writePaths", "acceptanceIds", "dependsOnDispatchIds", "requiredCapabilities", "stopCondition"]);
    id(dispatch.dispatchId); choice(dispatch.role, STORED_AGENT_ROLES); choice(dispatch.mode, ["independent-agent", "role-pass"]);
    textValue(dispatch.objective); textValue(dispatch.stopCondition); paths(dispatch.readPaths); paths(dispatch.writePaths);
    ids(dispatch.acceptanceIds, COORDINATION_BOUNDS.acceptance); ids(dispatch.dependsOnDispatchIds, COORDINATION_BOUNDS.dispatches); ids(dispatch.requiredCapabilities, COORDINATION_BOUNDS.capabilities);
    check(dispatch.acceptanceIds.every(key => accepted.some(item => item.id === key)), "coordination-acceptance-reference");
    check(dispatch.requiredCapabilities.every(key => capabilities.some(item => item.capabilityId === key)), "coordination-capability-reference");
    if (value.entry.mode !== "execution" || value.entry.procedure !== "thoth-goal") check(dispatch.writePaths.length === 0, "coordination-readonly-writes");
  }
  const dispatches = value.dispatches as unknown as SpecialistDispatch[], byId = new Map(dispatches.map(d => [d.dispatchId, d]));
  check(byId.size === dispatches.length, "coordination-duplicate-dispatch");
  for (const dispatch of dispatches) check(dispatch.dependsOnDispatchIds.every(key => key !== dispatch.dispatchId && byId.has(key)), "coordination-dependency-reference");
  const visiting = new Set<string>(), visited = new Set<string>();
  function visit(key: string): void { check(!visiting.has(key), "coordination-dependency-cycle"); if (visited.has(key)) return;
    visiting.add(key); byId.get(key)!.dependsOnDispatchIds.forEach(visit); visiting.delete(key); visited.add(key); }
  dispatches.forEach(d => visit(d.dispatchId));
  const ancestors = new Map<string, Set<string>>();
  function predecessors(key: string): Set<string> {
    const known = ancestors.get(key); if (known) return known;
    const result = new Set<string>();
    for (const dependency of byId.get(key)!.dependsOnDispatchIds) { result.add(dependency); for (const prior of predecessors(dependency)) result.add(prior); }
    ancestors.set(key, result); return result;
  }
  for (let i = 0; i < dispatches.length; i++) for (let j = i + 1; j < dispatches.length; j++) {
    const left = dispatches[i]!, right = dispatches[j]!;
    if (left.writePaths.some(a => right.writePaths.some(b => overlap(a.toLowerCase(), b.toLowerCase()))))
      check(predecessors(left.dispatchId).has(right.dispatchId) || predecessors(right.dispatchId).has(left.dispatchId), "coordination-unordered-writes");
  }
  caseConsistency([...value.snapshot.files.map(file => file.path), ...(value.authorityRefs as SourceReferenceV1[]).flatMap(ref => ref.kind === "project-file" ? [ref.path] : []),
    ...value.evidence.flatMap(item => item.source.kind === "project-file" ? [item.source.path] : []), ...dispatches.flatMap(d => [...d.readPaths, ...d.writePaths])]);
  return freeze(value as unknown as TaskBriefV1);
}
export function requireSpecialistResult(input: unknown): SpecialistResultV1 {
  const value = clone(input);
  object(value, ["schemaVersion", "recordType", "projectId", "checkoutId", "taskId", "dispatchId", "briefDigest", "attemptId", "role", "actualMode", "actualHostAgentId", "status", "summary", "reviewedSnapshot", "artifacts", "evidence", "findings", "acceptance", "unresolved", "proposedLearning", "nextAction"]);
  common(value, "specialist-result"); id(value.dispatchId); id(value.attemptId); sha(value.briefDigest); choice(value.role, STORED_AGENT_ROLES);
  choice(value.actualMode, ["independent-agent", "role-pass"]);
  if (value.actualHostAgentId !== null) { textValue(value.actualHostAgentId, 256); check(!/[\r\n\t]/u.test(value.actualHostAgentId), "coordination-host-id"); }
  if (value.actualMode === "role-pass") check(value.actualHostAgentId === null, "coordination-role-pass-id");
  choice(value.status, ["completed", "partial", "blocked"]); textValue(value.summary); textValue(value.nextAction);
  snapshot(value.reviewedSnapshot); evidence(value.evidence);
  list(value.artifacts, COORDINATION_BOUNDS.files);
  for (const artifact of value.artifacts) { object(artifact, ["path", "beforeSha256", "afterSha256"]); path(artifact.path); sha(artifact.beforeSha256, true); sha(artifact.afterSha256, true); }
  paths((value.artifacts as { path: string }[]).map(item => item.path));
  list(value.findings, COORDINATION_BOUNDS.findings);
  for (const finding of value.findings) { object(finding, ["id", "severity", "summary", "evidenceIds"]); id(finding.id); choice(finding.severity, ["required", "advisory"]); textValue(finding.summary); referencedEvidence(finding.evidenceIds, value.evidence); check(finding.evidenceIds.length > 0, "coordination-finding-evidence"); }
  unique((value.findings as { id: string }[]).map(item => item.id), "coordination-duplicate-finding");
  list(value.acceptance, COORDINATION_BOUNDS.acceptance);
  for (const entry of value.acceptance) { object(entry, ["id", "status", "evidenceIds"]); id(entry.id); choice(entry.status, ["satisfied", "unsatisfied", "unknown"]); referencedEvidence(entry.evidenceIds, value.evidence); if (entry.status !== "unknown") check(entry.evidenceIds.length > 0, "coordination-acceptance-evidence"); }
  unique((value.acceptance as { id: string }[]).map(item => item.id), "coordination-duplicate-acceptance");
  list(value.unresolved, COORDINATION_BOUNDS.findings); value.unresolved.forEach(item => textValue(item));
  list(value.proposedLearning, COORDINATION_BOUNDS.findings);
  for (const learning of value.proposedLearning) { object(learning, ["summary", "evidenceIds"]); textValue(learning.summary); referencedEvidence(learning.evidenceIds, value.evidence); check(learning.evidenceIds.length > 0, "coordination-learning-evidence"); }
  caseConsistency([...value.reviewedSnapshot.files.map(file => file.path), ...(value.artifacts as { path: string }[]).map(item => item.path),
    ...value.evidence.flatMap(item => item.source.kind === "project-file" ? [item.source.path] : [])]);
  return freeze(value as unknown as SpecialistResultV1);
}
export function briefDigest(brief: TaskBriefV1): string { return digestRecord(requireTaskBrief(brief)); }
