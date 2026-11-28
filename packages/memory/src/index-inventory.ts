import { type IndexInventoryV2,inventoryDigest } from "../../contracts/src/learning-index.js";
import { readArtifact } from "../../filesystem/src/project-files.js";
import { LEARNING_BOUNDS } from "../../contracts/src/learning.js";
import { scanLearningState,type Reader } from "./learning-state.js";
import type { RemovalFilter } from "./removal-guard.js";
export async function inventoryLearningIndexes(root:string,projectId:string,read:Reader=async path=>(await readArtifact(root,path,{maxBytes:LEARNING_BOUNDS.sourceBytes}))?.bytes??null,removal?:RemovalFilter){
  const state=await scanLearningState(root,projectId,read,undefined,removal);
  const inventory:IndexInventoryV2={schemaVersion:2,projectId,policy:"all-roles-all-scopes-lifecycle-v2",members:state.entries.map(entry=>{const r=entry.record.request;return {path:entry.path,sha256:entry.sha256,recordId:r.recordId,role:r.role,scopeDirectory:r.scopeDirectory,decisionKey:r.decisionKey,kind:r.claim.kind,status:r.status,lifecycle:entry.lifecycle,effectiveGuidance:entry.effectiveGuidance.status};}).sort((a,b)=>a.path.localeCompare(b.path,"en")),lifecycleSources:state.lifecycleSources};
  return {inventory,digest:inventoryDigest(inventory),complete:state.complete,issues:state.issues};
}
