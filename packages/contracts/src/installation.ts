import { posix, win32 } from "node:path";
import { type ValidationIssue, type ValidationResult } from "./index.js";
import {
  digestRecord, MAX_PREVIEW_ARTIFACTS, validateReconciliationRequest,
  type FileContent,
} from "./reconciliation.js";

export interface InstallationArtifactV1 {
  path: string;
  ownership: "managed" | "project" | "mixed";
  baseline: FileContent | null;
  routing?: never;
}

/** Retain block ownership and its baseline even when the routing was removed. */
export interface RoutingInstallationArtifactV2 {
  path: string;
  ownership: "mixed";
  baseline: FileContent;
  routing: {formatVersion: 1; state: "installed" | "removed"};
}
export type InstallationArtifactV2 = InstallationArtifactV1 | RoutingInstallationArtifactV2;
export type InstallationArtifact = InstallationArtifactV1 | InstallationArtifactV2;

export interface InstallationStateV1 {
  schemaVersion: 1;
  recordType: "installation-state";
  projectId: string;
  checkoutId: string;
  canonicalProjectRoot: string;
  rootIdentity: string;
  revision: number;
  lastTransactionId: string | null;
  installedVersion: string | null;
  artifacts: InstallationArtifactV1[];
}
export interface InstallationStateV2 extends Omit<InstallationStateV1, "schemaVersion" | "artifacts"> {
  schemaVersion: 2;
  artifacts: InstallationArtifactV2[];
}
export type InstallationState = InstallationStateV1 | InstallationStateV2;

const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Lexical format only. Runtime must compare the root with actual realpath output. */
function rootFormat(value: unknown): boolean {
  if (typeof value !== "string" || value.length === 0 || value.length > 32767 || /[\u0000-\u001f\u007f]/u.test(value)) return false;
  if (value.startsWith("/")) {
    return posix.isAbsolute(value) && posix.normalize(value) === value && (value === "/" || !value.endsWith("/"));
  }
  // Native drive or ordinary UNC form, excluding Win32 device namespaces.
  if (!/^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)/u.test(value) || /^\\\\[?.]\\/u.test(value)) return false;
  if (value.includes("/") || !win32.isAbsolute(value) || win32.normalize(value) !== value) return false;
  const root = win32.parse(value).root;
  if (value !== root && value.endsWith("\\")) return false;
  const segments = value.replace(/^[A-Za-z]:\\/u, "").split("\\").filter(Boolean);
  return segments.every(segment => !/[<>:"|?*]/u.test(segment) && !/[. ]$/u.test(segment)
    && !/^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/iu.test(segment));
}

/** Validate a detached snapshot; IDs remain opaque and are never inferred from paths. */
export function validateInstallationState(value: unknown): ValidationResult<InstallationState> {
  try { value = structuredClone(value); }
  catch { return {valid:false, issues:[{path:"", message:"Expected a cloneable installation data record."}]}; }
  if (!object(value)) return {valid:false, issues:[{path:"", message:"Expected an installation-state object."}]};
  const issues: ValidationIssue[] = [];
  const issue = (path: string, message: string) => { issues.push({path, message}); };
  const keys = (record: Record<string, unknown>, allowed: string[], at: string) => {
    for (const key of Object.keys(record)) if (!allowed.includes(key)) issue(`${at}/${key}`, "Unknown field.");
    for (const key of allowed) if (!Object.hasOwn(record, key)) issue(`${at}/${key}`, "Required field is missing.");
  };
  keys(value, ["schemaVersion", "recordType", "projectId", "checkoutId", "canonicalProjectRoot", "rootIdentity", "revision", "lastTransactionId", "installedVersion", "artifacts"], "");
  if (value.schemaVersion !== 1 && value.schemaVersion !== 2) issue("/schemaVersion", "Only installation schema versions 1 and 2 are supported.");
  if (value.recordType !== "installation-state") issue("/recordType", "Expected installation-state.");
  for (const key of ["projectId", "checkoutId"]) {
    if (typeof value[key] !== "string" || !identifier.test(value[key])) issue(`/${key}`, "Expected an opaque identifier of 1 to 128 ASCII letters, digits, dots, hyphens, or underscores.");
  }
  if (!rootFormat(value.canonicalProjectRoot)) issue("/canonicalProjectRoot", "Expected a normalized absolute native Windows or POSIX directory path. Filesystem identity requires a separate runtime check.");
  if (typeof value.rootIdentity !== "string" || value.rootIdentity.length === 0 || value.rootIdentity.length > 256 || /[\u0000-\u001f\u007f-\u009f]/u.test(value.rootIdentity)) issue("/rootIdentity", "Expected a nonempty driver-derived filesystem identity of at most 256 characters without control characters. Runtime must verify its actual value.");
  if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 0) issue("/revision", "Expected a nonnegative safe integer revision.");
  if (value.lastTransactionId !== null && (typeof value.lastTransactionId !== "string" || !identifier.test(value.lastTransactionId))) issue("/lastTransactionId", "Expected null or an opaque transaction identifier.");
  if (value.installedVersion !== null && (typeof value.installedVersion !== "string" || !identifier.test(value.installedVersion))) issue("/installedVersion", "Expected null or an installed version identifier.");
  if (!Array.isArray(value.artifacts) || value.artifacts.length > MAX_PREVIEW_ARTIFACTS) {
    issue("/artifacts", `Supply zero to ${MAX_PREVIEW_ARTIFACTS} installation artifacts.`);
  } else {
    if (Object.keys(value.artifacts).length !== value.artifacts.length) issue("/artifacts", "Expected a dense artifact array without additional fields.");
    const artifacts = value.artifacts.map((entry, index) => {
      if (!object(entry)) { issue(`/artifacts/${index}`, "Expected an installation artifact object."); return entry; }
      const scoped = value.schemaVersion === 2 && Object.hasOwn(entry, "routing");
      keys(entry, scoped ? ["path", "ownership", "baseline", "routing"] : ["path", "ownership", "baseline"], `/artifacts/${index}`);
      if (scoped && object(entry.routing) && entry.routing.state === "untracked") issue(`/artifacts/${index}/routing/state`, "Installation records cannot own untracked routing.");
      return {path:entry.path, ownership:entry.ownership, baseline:entry.baseline, incoming:null, ...(scoped ? {routing:entry.routing} : {})};
    });
    if (artifacts.length > 0) {
      // Reuse one source of truth for paths, aliases, ownership, exact content,
      // per-file size, and the aggregate byte budget. No incoming bytes are added.
      const baselineCheck = validateReconciliationRequest({
        schemaVersion:value.schemaVersion, recordType:"reconciliation-request",
        projectId:"installation-validation", checkoutId:"installation-validation", taskId:"installation-validation",
        fromVersion:null, toVersion:"installation-validation", artifacts,
      });
      if (!baselineCheck.valid) issues.push(...baselineCheck.issues.filter(entry => entry.path.startsWith("/artifacts")));
    }
  }
  return issues.length ? {valid:false, issues} : {valid:true, value:value as unknown as InstallationState};
}

/** Fingerprint a validated snapshot, including checkout/root identity, generation, transaction, and baselines. */
export function digestInstallationState(value: unknown): string {
  const checked = validateInstallationState(value);
  if (!checked.valid) throw new TypeError(`Invalid installation state: ${checked.issues.map(issue => `${issue.path}: ${issue.message}`).join("; ")}`);
  return digestRecord(checked.value);
}
