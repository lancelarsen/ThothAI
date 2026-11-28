import {
  contentOf, digestRecord, MAX_ARTIFACT_BYTES, MAX_PREVIEW_INPUT_BYTES, validateReconciliationRequest,
  type FileContent, type ReconciliationArtifact, type ReconciliationRequest,
} from "../../contracts/src/reconciliation.js";
import { canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";
import { mergeText } from "./git-merge.js";
import { inspectRoutingBlock, renderRoutingBlock } from "./routing-block.js";

export type PreviewArtifact = ReconciliationArtifact & {
  local: FileContent | null;
  action: "none" | "write" | "remove" | "blocked";
  status: "unchanged" | "preserve-local" | "preserve-project" | "create" | "replace" | "merged" | "delete" | "conflict" | "manual" | "unavailable";
  proposal: FileContent | null;
  conflict: FileContent | null;
  reason: string;
}
export interface ReconciliationPreview {
  schemaVersion: 1 | 2 | 3 | 4;
  recordType: "reconciliation-preview";
  projectRoot: string;
  projectId: string;
  checkoutId: string;
  taskId: string;
  fromVersion: string | null;
  toVersion: string;
  requestDigest: string;
  planDigest: string;
  status: "clean" | "needs-resolution";
  artifacts: PreviewArtifact[];
  limitations: string[];
}

function same(left: FileContent | null, right: FileContent | null): boolean {
  return left === null ? right === null : right !== null && left.sha256 === right.sha256 && left.contentBase64 === right.contentBase64;
}

function mergeable(content: FileContent): boolean {
  const bytes = Buffer.from(content.contentBase64, "base64");
  if (bytes.includes(0)) return false;
  try { new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(bytes); return true; }
  catch { return false; }
}

/** Release is independently reproducible without a merge tool or renderer. */
export function reconcileDetachArtifact(artifact:ReconciliationArtifact,local:FileContent|null):PreviewArtifact {
  if(!artifact.detach)throw new TypeError("Expected an explicit release operation.");
  const result:PreviewArtifact={...structuredClone(artifact),local:structuredClone(local),action:"none",status:"preserve-project",proposal:null,conflict:null,reason:"Release ownership while preserving the complete observation."};
  if(artifact.routing)try{renderRoutingBlock(null,artifact.baseline,null);}catch{return {...result,action:'blocked',status:'conflict',reason:'The privately owned routing baseline is not a complete supported block.'};}
  if(artifact.detach.disposition==='preserve')return result;
  const blocked=():PreviewArtifact=>({...result,action:'blocked',status:'conflict',reason:'Only unchanged active owned content can be removed; preserve changed or unexpected content.'});
  if(artifact.routing){
    try{
      const block=inspectRoutingBlock(local);
      if(block===null)return {...result,status:'unchanged',reason:'Routing is already absent; release its historical ownership.'};
      if(artifact.routing.state!=='installed'||!same(block,artifact.baseline))return blocked();
      const removed=renderRoutingBlock(local,artifact.baseline,null);
      if(removed.status!=='proposed'||removed.content===null)return blocked();
      return {...result,action:'write',status:'replace',proposal:removed.content,reason:'Remove only the exact active routing span and release ownership.'};
    }catch{return blocked();}
  }
  if(local===null)return {...result,status:'unchanged',reason:'The managed path is already absent; release ownership.'};
  if(artifact.baseline===null||!same(local,artifact.baseline))return blocked();
  return {...result,action:'remove',status:'delete',reason:'Remove the unchanged managed file and release ownership.'};
}

export function classifyRelease(artifact:{baseline:FileContent|null;routing?:{state:string}},local:FileContent|null):'removed'|'already-absent'|'preserved-edited'|'preserved-ambiguous'|'preserved-unexpected' {
  if(artifact.routing){
    try{
      const block=inspectRoutingBlock(local);
      if(block===null)return 'already-absent';
      if(artifact.routing.state==='removed')return 'preserved-unexpected';
      return same(block,artifact.baseline)?'removed':'preserved-edited';
    }catch{return 'preserved-ambiguous';}
  }
  if(local===null)return 'already-absent';
  if(artifact.baseline===null)return 'preserved-unexpected';
  return same(local,artifact.baseline)?'removed':'preserved-edited';
}

export async function reconcileArtifact(spec: ReconciliationArtifact, localInput: FileContent | null, projectRoot: string): Promise<PreviewArtifact> {
  // Inputs are already validated by previewProject; snapshot before the first await.
  const artifact = structuredClone(spec), local = structuredClone(localInput);
  if(artifact.detach)return reconcileDetachArtifact(artifact,local);
  if(artifact.seed)return reconcileSeedArtifact(artifact,local);
  if(artifact.routing)return reconcileRoutingArtifact(artifact,local);
  const {baseline, incoming} = artifact;
  const result: PreviewArtifact = {...artifact, local, action:"none", status:"unchanged", proposal:null, conflict:null, reason:"Local content already matches incoming content."};
  if (same(local, incoming)) return result;
  if (same(incoming, baseline)) return {...result, status:"preserve-local", reason:"Incoming content is unchanged; retain the local file or deletion."};
  if (artifact.ownership === "project") return {...result, status:"preserve-project", reason:"Project-owned content is retained; upstream templates cannot replace it."};
  if (artifact.ownership === "mixed") return {...result, action:"blocked", status:"manual", reason:"Mixed files require a scoped routing-block operation; whole-file replacement is unsupported."};
  if (same(local, baseline)) {
    if (incoming === null) return {...result, action:"remove", status:"delete", reason:"The incoming release removes an unchanged managed file."};
    return {...result, action:"write", status:local === null ? "create" : "replace", proposal:incoming, reason:"Local content matches the exact baseline."};
  }
  if (baseline === null || local === null || incoming === null) {
    return {...result, action:"blocked", status:"conflict", reason:baseline === null ? "A new managed path already contains different local content." : "A deletion conflicts with edits on the other side."};
  }
  if (![baseline, local, incoming].every(mergeable)) return {...result, action:"blocked", status:"conflict", reason:"Divergent binary or non-UTF-8 content requires explicit resolution."};
  const merged = await mergeText(Buffer.from(local.contentBase64, "base64"), Buffer.from(baseline.contentBase64, "base64"), Buffer.from(incoming.contentBase64, "base64"), projectRoot);
  if (merged.status === "unavailable") return {...result, action:"blocked", status:"unavailable", reason:merged.reason};
  if (merged.status === "conflict") return {...result, action:"blocked", status:"conflict", conflict:contentOf(merged.bytes), reason:"Git found overlapping text edits. Conflict text is a separate proposal only."};
  if (merged.bytes.length > MAX_ARTIFACT_BYTES) return {...result, action:"blocked", status:"unavailable", reason:"Merged content exceeds the 1 MiB artifact limit."};
  const proposal = contentOf(merged.bytes);
  if (same(local, proposal)) return {...result, status:"preserve-local", reason:"The clean merge produces the existing local bytes."};
  return {...result, action:"write", status:"merged", proposal, reason:"A staged text merge combined the changes; semantic review remains required."};
}

/** Deterministic scoped derivation, shared with retained transaction validation. */
export function reconcileRoutingArtifact(spec:Extract<ReconciliationArtifact,{routing:unknown}>,local:FileContent|null):PreviewArtifact {
  if(spec.seed)return reconcileSeedArtifact(spec,local);
  const artifact=structuredClone(spec),snapshot=structuredClone(local);
  const base:PreviewArtifact={...artifact,local:snapshot,action:"none",status:"unchanged",proposal:null,conflict:null,reason:"Routing section is unchanged."};
  const blocked=(reason:string):PreviewArtifact=>({...base,action:"blocked",status:"conflict",reason});
  try {
    const observed=inspectRoutingBlock(snapshot);
    // Validate supplied complete block shapes even for retained removals.
    renderRoutingBlock(null,artifact.baseline,artifact.incoming);
    if(artifact.routing.state==="untracked"&&observed!==null)return blocked("Existing routing markers are untracked; identical content does not authorize adoption.");
    if(artifact.routing.state==="removed")return observed!==null?blocked("A previously removed routing section has reappeared; explicit restoration review is required."):{...base,status:"preserve-local",reason:"Retain the recorded routing removal; an upstream change does not restore it."};
    const rendered=renderRoutingBlock(snapshot,artifact.baseline,artifact.incoming);
    if(rendered.status==="conflict")return blocked(rendered.reason);
    if(rendered.status==="proposed")return {...base,action:"write",status:snapshot===null?"create":"replace",proposal:rendered.content,reason:rendered.reason};
    return {...base,status:rendered.status==="preserved"?"preserve-local":"unchanged",reason:rendered.reason};
  }catch{return blocked("Routing content or marker shape is invalid; preserve the complete local file for review.");}
}

/** Initial project content is create-only; retained project ownership never
 * permits an upstream seed to replace edits or resurrect local deletion. */
export function reconcileSeedArtifact(spec:Extract<ReconciliationArtifact,{seed:unknown}>,localInput:FileContent|null):PreviewArtifact {
  const artifact=structuredClone(spec),local=structuredClone(localInput);
  const base:PreviewArtifact={...artifact,local,action:"none",status:"preserve-project",proposal:null,conflict:null,reason:"Retain project-owned content or its local deletion."};
  if(!artifact.routing&&artifact.seed.state==="retained")return base;
  if(local!==null)return {...base,action:"blocked",status:"conflict",reason:"Initial project content requires an absent file; identical bytes do not authorize adoption."};
  if(!artifact.routing)return {...base,action:"write",status:"create",proposal:artifact.incoming,reason:"Create the absent project-owned document once; future seeds preserve it."};
  const {seed,...routing}=artifact;
  const composed=reconcileRoutingArtifact(routing,seed.projectContent);
  if(composed.action!=="write"||composed.proposal===null)return {...base,action:"blocked",status:"conflict",reason:"The instruction seed cannot contain pre-existing routing markers or exceed the combined file limit."};
  return {...base,action:"write",status:"create",proposal:composed.proposal,reason:"Create the absent project instruction file and its scoped routing section together."};
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

export async function previewProject(project: string, input: unknown): Promise<ReconciliationPreview> {
  const validated = validateReconciliationRequest(input);
  if (!validated.valid) throw new Error(`Invalid reconciliation request: ${validated.issues.map(issue => `${issue.path}: ${issue.message}`).join("; ")}`);
  const request: ReconciliationRequest = validated.value;
  const projectRoot = await canonicalProjectRoot(project);
  const artifacts: PreviewArtifact[] = [];
  let byteCount = request.artifacts.reduce((sum, item) => sum + (item.baseline ? Buffer.from(item.baseline.contentBase64,"base64").length : 0) + (item.incoming ? Buffer.from(item.incoming.contentBase64,"base64").length : 0) + (item.seed&&"projectContent" in item.seed?Buffer.from(item.seed.projectContent.contentBase64,"base64").length:0), 0);
  for (const artifact of request.artifacts) {
    const file = await readArtifact(projectRoot, artifact.path);
    byteCount += file?.sizeBytes ?? 0;
    if (byteCount > MAX_PREVIEW_INPUT_BYTES) throw new Error("Baseline, local, and incoming content exceed the 8 MiB preview budget.");
    artifacts.push(await reconcileArtifact(artifact, file ? contentOf(file.bytes) : null, projectRoot));
  }
  // Detect edits while planning. A later apply must check again, under its own lock.
  for (const artifact of artifacts) {
    const current = await readArtifact(projectRoot, artifact.path);
    if (!same(artifact.local, current ? contentOf(current.bytes) : null)) throw new Error(`Source changed during preview: ${artifact.path}`);
  }
  const body = {
    schemaVersion:request.schemaVersion, recordType:"reconciliation-preview" as const,
    projectRoot, projectId:request.projectId, checkoutId:request.checkoutId, taskId:request.taskId,
    fromVersion:request.fromVersion, toVersion:request.toVersion, requestDigest:digestRecord(request),
    status:artifacts.some(item => item.action === "blocked") ? "needs-resolution" as const : "clean" as const,
    artifacts,
    limitations:[
      "Preview does not apply changes or authorize writes. Project and checkout IDs are supplied scope labels, not verified installation identity.",
      "Local files are rechecked before returning; a future apply must independently validate freshness, ownership, and path containment.",
      "A clean proposal does not prove semantic correctness, active instruction loading, trusted ownership, or write authorization. Whole-file mixed replacement remains unsupported; routing changes require explicit versioned scope.",
    ],
  };
  return freeze({...body, planDigest:digestRecord(body)});
}
