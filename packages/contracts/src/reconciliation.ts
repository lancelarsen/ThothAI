import { createHash } from "node:crypto";
import { validateProjectRelativePath, type ValidationIssue, type ValidationResult } from "./index.js";

export const MAX_ARTIFACT_BYTES = 1024 * 1024;
export const MAX_PREVIEW_INPUT_BYTES = 8 * MAX_ARTIFACT_BYTES;
export const MAX_PREVIEW_ARTIFACTS = 150;

export interface FileContent {
  sha256: string;
  contentBase64: string;
}
export interface ReconciliationArtifactV1 {
  path: string;
  ownership: "managed" | "project" | "mixed";
  baseline: FileContent | null;
  incoming: FileContent | null;
  routing?: never;
  seed?: never;
  detach?: never;
}
export interface RoutingBlockOperationV1 {
  formatVersion: 1;
  state: "untracked" | "installed" | "removed";
}
/** Baseline and incoming are exact block bytes, never whole-file ownership. */
export interface RoutingReconciliationArtifactV2 {
  path: string;
  ownership: "mixed";
  baseline: FileContent | null;
  incoming: FileContent | null;
  routing: RoutingBlockOperationV1;
  seed?: never;
  detach?: never;
}
export type ReconciliationArtifactV2 = ReconciliationArtifactV1 | RoutingReconciliationArtifactV2;
/** Only a new seed may create a missing file; retained project content is preserved. */
export interface ProjectSeedArtifactV3 {
  detach?: never;
  path: string;
  ownership: "project";
  baseline: null;
  incoming: FileContent;
  routing?: never;
  seed: {formatVersion: 1; state: "new" | "retained"};
}
/** Project content and routing remain separate ownership scopes in one creation. */
export interface RoutingSeedArtifactV3 {
  detach?: never;
  path: string;
  ownership: "mixed";
  baseline: null;
  incoming: FileContent;
  routing: {formatVersion: 1; state: "untracked"};
  seed: {formatVersion: 1; projectContent: FileContent};
}
export type ReconciliationArtifactV3 = ReconciliationArtifactV2 | ProjectSeedArtifactV3 | RoutingSeedArtifactV3;
export type DetachArtifactV4 = Omit<ReconciliationArtifactV1,"ownership"|"incoming"|"detach"> & {
  ownership:"managed";incoming:null;detach:{formatVersion:1;disposition:"preserve"|"remove-if-unchanged"};
} | Omit<RoutingReconciliationArtifactV2,"incoming"|"detach"> & {
  incoming:null;detach:{formatVersion:1;disposition:"preserve"|"remove-if-unchanged"};
};
export type ReconciliationArtifactV4 = ReconciliationArtifactV2 | DetachArtifactV4;
export type ReconciliationArtifact = ReconciliationArtifactV3 | ReconciliationArtifactV4;

export interface ReconciliationRequestV1 {
  schemaVersion: 1;
  recordType: "reconciliation-request";
  projectId: string;
  checkoutId: string;
  taskId: string;
  fromVersion: string | null;
  toVersion: string;
  artifacts: ReconciliationArtifactV1[];
}
export interface ReconciliationRequestV2 extends Omit<ReconciliationRequestV1, "schemaVersion" | "artifacts"> {
  schemaVersion: 2;
  artifacts: ReconciliationArtifactV2[];
}
export interface ReconciliationRequestV3 extends Omit<ReconciliationRequestV1, "schemaVersion" | "artifacts"> {
  schemaVersion: 3;
  artifacts: ReconciliationArtifactV3[];
}
export interface ReconciliationRequestV4 extends Omit<ReconciliationRequestV1,"schemaVersion"|"artifacts"> {
  schemaVersion:4;artifacts:ReconciliationArtifactV4[];
}
export type ReconciliationRequest = ReconciliationRequestV1 | ReconciliationRequestV2 | ReconciliationRequestV3 | ReconciliationRequestV4;

export function contentOf(bytes: Uint8Array): FileContent {
  const copy = Buffer.from(bytes);
  return { sha256: createHash("sha256").update(copy).digest("hex"), contentBase64: copy.toString("base64") };
}

export function canonicalJson(value: unknown): string {
  const ancestors = new Set<object>();
  function encode(item: unknown): string {
    if (item === null || typeof item === "string" || typeof item === "boolean") return JSON.stringify(item);
    if (typeof item === "number" && Number.isFinite(item)) return JSON.stringify(item);
    if (typeof item !== "object" || item === null) throw new TypeError("Only JSON data can be fingerprinted.");
    if (ancestors.has(item)) throw new TypeError("Cyclic data cannot be fingerprinted.");
    const array = Array.isArray(item);
    if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) throw new TypeError("Only plain JSON objects can be fingerprinted.");
    if (Object.getOwnPropertySymbols(item).length) throw new TypeError("Symbol fields are not JSON data.");
    const descriptors = Object.getOwnPropertyDescriptors(item);
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (array && key === "length") continue;
      if (!descriptor.enumerable || !("value" in descriptor)) throw new TypeError("JSON fields must be enumerable data properties.");
    }
    ancestors.add(item);
    try {
      if (array) {
        if (Object.keys(item).length !== item.length) throw new TypeError("Sparse or extended arrays are not JSON data.");
        const values = [];
        for (let i = 0; i < item.length; i++) {
          if (!Object.hasOwn(descriptors, String(i))) throw new TypeError("Sparse arrays are not JSON data.");
          values.push(encode(descriptors[String(i)]!.value));
        }
        return `[${values.join(",")}]`;
      }
      return `{${Object.keys(descriptors).sort().map(key => `${JSON.stringify(key)}:${encode(descriptors[key]!.value)}`).join(",")}}`;
    } finally { ancestors.delete(item); }
  }
  return encode(value);
}

export function digestRecord(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateReconciliationRequest(value: unknown): ValidationResult<ReconciliationRequest> {
  try { value = structuredClone(value); }
  catch { return {valid:false, issues:[{path:"", message:"Expected a cloneable data record."}]}; }
  const issues: ValidationIssue[] = [];
  const issue = (path: string, message: string) => { issues.push({path, message}); };
  const keys = (item: Record<string, unknown>, allowed: string[], path: string) => {
    for (const key of Object.keys(item)) if (!allowed.includes(key)) issue(`${path}/${key}`, "Unknown field.");
    for (const key of allowed) if (!Object.hasOwn(item, key)) issue(`${path}/${key}`, "Required field is missing.");
  };
  if (!object(value)) return {valid:false, issues:[{path:"", message:"Expected a reconciliation request object."}]};
  keys(value, ["schemaVersion", "recordType", "projectId", "checkoutId", "taskId", "fromVersion", "toVersion", "artifacts"], "");
  if (![1,2,3,4].includes(value.schemaVersion as number)) issue("/schemaVersion", "Only reconciliation schema versions 1 through 4 are supported.");
  if (value.recordType !== "reconciliation-request") issue("/recordType", "Expected reconciliation-request.");
  for (const key of ["projectId", "checkoutId", "taskId", "toVersion"]) {
    if (typeof value[key] !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value[key])) issue(`/${key}`, "Expected an opaque identifier of 1 to 128 ASCII letters, digits, dots, hyphens, or underscores.");
  }
  if (value.fromVersion !== null && (typeof value.fromVersion !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.fromVersion))) issue("/fromVersion", "Expected null or a version identifier.");
  let total = 0;
  function content(item: unknown, path: string): void {
    if (item === null) return;
    if (!object(item)) { issue(path, "Expected content object or null for an absent file."); return; }
    keys(item, ["sha256", "contentBase64"], path);
    if (typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.sha256)) issue(`${path}/sha256`, "Expected a lowercase SHA-256 digest.");
    if (typeof item.contentBase64 !== "string" || item.contentBase64.length > Math.ceil(MAX_ARTIFACT_BYTES / 3) * 4) {
      issue(`${path}/contentBase64`, "Expected base64 content within the 1 MiB artifact limit."); return;
    }
    const bytes = Buffer.from(item.contentBase64, "base64");
    if (bytes.toString("base64") !== item.contentBase64 || bytes.length > MAX_ARTIFACT_BYTES) issue(`${path}/contentBase64`, "Content must be canonical base64 within the artifact limit.");
    if (contentOf(bytes).sha256 !== item.sha256) issue(`${path}/sha256`, "Digest does not match the supplied bytes.");
    total += bytes.length;
  }
  if (!Array.isArray(value.artifacts) || value.artifacts.length < 1 || value.artifacts.length > MAX_PREVIEW_ARTIFACTS) {
    issue("/artifacts", `Supply 1 to ${MAX_PREVIEW_ARTIFACTS} artifacts.`);
  } else {
    if ([2,3,4].includes(value.schemaVersion as number) && Object.keys(value.artifacts).length !== value.artifacts.length) issue("/artifacts", "Expected a dense artifact array without additional fields.");
    const paths: string[] = [];
    for (const [i, item] of value.artifacts.entries()) {
      const at = `/artifacts/${i}`;
      if (!object(item)) { issue(at, "Expected an artifact object."); continue; }
      const scoped = [2,3,4].includes(value.schemaVersion as number) && Object.hasOwn(item, "routing");
      const seeded = value.schemaVersion === 3 && Object.hasOwn(item, "seed");
      const detached = value.schemaVersion === 4 && Object.hasOwn(item,"detach");
      keys(item, ["path", "ownership", "baseline", "incoming", ...(scoped ? ["routing"] : []), ...(seeded ? ["seed"] : []),...(detached?["detach"]:[])], at);
      if(detached){
        if(item.incoming!==null||!['managed','mixed'].includes(item.ownership as string)||item.ownership==='mixed'&&!scoped)issue(at,"Release requires managed or scoped mixed ownership and null incoming content.");
        if(!object(item.detach))issue(`${at}/detach`,"Expected a release operation.");
        else{keys(item.detach,['formatVersion','disposition'],`${at}/detach`);if(item.detach.formatVersion!==1||!['preserve','remove-if-unchanged'].includes(item.detach.disposition as string))issue(`${at}/detach`,"Unsupported release disposition.");}
        if(scoped&&object(item.routing)&&item.routing.state==='untracked')issue(`${at}/routing`,"Untracked routing cannot be released.");
      }
      if (!validateProjectRelativePath(item.path).valid) issue(`${at}/path`, "Expected a normalized project-relative path.");
      else {
        const path = (item.path as string).toLowerCase();
        if (path.split("/").some((part) => part === ".git") || path === ".thoth" || path === ".thoth/local" || path.startsWith(".thoth/local/")) issue(`${at}/path`, "Repository internals and local transaction storage are not update artifacts.");
        if (paths.some((seen) => path === seen || path.startsWith(`${seen}/`) || seen.startsWith(`${path}/`))) issue(`${at}/path`, "Artifact paths overlap or differ only by case.");
        paths.push(path);
      }
      if (!["managed", "project", "mixed"].includes(item.ownership as string)) issue(`${at}/ownership`, "Expected managed, project, or mixed ownership.");
      if (scoped) {
        if (item.ownership !== "mixed") issue(`${at}/ownership`, "A routing-block operation requires mixed ownership.");
        if (!object(item.routing)) issue(`${at}/routing`, "Expected a routing-block operation object.");
        else {
          keys(item.routing, ["formatVersion", "state"], `${at}/routing`);
          if (item.routing.formatVersion !== 1) issue(`${at}/routing/formatVersion`, "Only routing format version 1 is supported.");
          if (!["untracked", "installed", "removed"].includes(item.routing.state as string)) issue(`${at}/routing/state`, "Expected untracked, installed, or removed routing state.");
          if (item.routing.state === "untracked" && item.baseline !== null) issue(`${at}/baseline`, "Untracked routing requires a null baseline.");
          if ((item.routing.state === "installed" || item.routing.state === "removed") && item.baseline === null) issue(`${at}/baseline`, "Installed or removed routing must retain its exact block baseline.");
        }
      }
      if (seeded) {
        if (item.baseline !== null) issue(`${at}/baseline`, "Seed operations require a null baseline.");
        if (item.incoming === null) issue(`${at}/incoming`, "Seed operations require exact incoming content.");
        if (!scoped && item.ownership !== "project") issue(`${at}/ownership`, "A document seed requires project ownership.");
        if (scoped && object(item.routing) && item.routing.state !== "untracked") issue(`${at}/routing/state`, "A routing seed requires untracked routing.");
        if (!object(item.seed)) issue(`${at}/seed`, "Expected a seed operation object.");
        else {
          keys(item.seed, scoped ? ["formatVersion", "projectContent"] : ["formatVersion", "state"], `${at}/seed`);
          if (item.seed.formatVersion !== 1) issue(`${at}/seed/formatVersion`, "Only seed format version 1 is supported.");
          if (scoped) {
            if (item.seed.projectContent === null) issue(`${at}/seed/projectContent`, "A routing seed requires exact project content.");
            content(item.seed.projectContent, `${at}/seed/projectContent`);
          } else if (!["new", "retained"].includes(item.seed.state as string)) issue(`${at}/seed/state`, "Expected new or retained project seed state.");
        }
      }
      content(item.baseline, `${at}/baseline`); content(item.incoming, `${at}/incoming`);
    }
  }
  if (total > MAX_PREVIEW_INPUT_BYTES) issue("/artifacts", value.schemaVersion === 3 ? "Baseline, incoming, and seed project bytes exceed the 8 MiB preview budget." : "Baseline and incoming bytes exceed the 8 MiB preview budget.");
  return issues.length ? {valid:false, issues} : {valid:true, value: value as unknown as ReconciliationRequest};
}
