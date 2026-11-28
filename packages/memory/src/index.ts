import { opendir } from "node:fs/promises";
import { join } from "node:path";
import { canonicalProjectRoot, readArtifact, resolveArtifactPath } from "../../filesystem/src/project-files.js";
import { canonicalJson, contentOf, digestRecord } from "../../contracts/src/reconciliation.js";
import { capturePath, decodeLearningRecord, encodeLearningRecord, learningCaptureBytes, learningReceiptBytes, LEARNING_BOUNDS, learningPath, requireLearningRequest, validateRecallRequest, type LearningRecord, type LearningRequest, type RecallRequest } from "../../contracts/src/learning.js";
import { openLearningPublisher, type LearningCheckpoint } from "./windows-store.js";

import { scanLearningRole,scanLearningState,type Reader,type Entry,type EffectiveEntry,type SourceState } from "./learning-state.js";
import { openRemovalSession } from "./removal-session.js";
import type { RemovalFilter } from "./removal-guard.js";
import { inspectLearningTransition } from "./learning-transition.js";
export {scanLearningRole,type Reader,type Entry,type SourceState} from "./learning-state.js";
export const LEARNING_LIMITS=Object.freeze([
  "Records are local evidence, not authenticated statements, executable instructions, adopted policy, or proof that a decision was implemented.",
  "Retirement/retraction evidence is separate from authority withdrawal and index integration. Explicit content removal requires its separate reviewed removal procedure; cross-role derivation and broader task 13 coverage remain incomplete.",
  "Source agreement verifies bytes, not semantic correctness or execution claims. External-research evidence uses caller-selected local archived sources; no network verification runs.",
  "Recall returns one role and exact directory scope after bounded project lifecycle checks. No full-history, power-loss durability, forensic erasure, or cross-checkout coordination claim is made.",
]);
import { sourceStates, learningApplicability } from "./learning-applicability.js";
const fileReader=(root:string):Reader=>async path=>(await readArtifact(root,path,{maxBytes:LEARNING_BOUNDS.sourceBytes}))?.bytes??null;

/** Read-only: no workspace, database, index, or output directory is opened for writing. */
export async function recallLearning(projectRoot:string,request:RecallRequest,storageRoot?:string){
  validateRecallRequest(request);
  const incomplete=(status:string,issue:string)=>({schemaVersion:1,recordType:"learning-recall",status,scope:{projectId:request.projectId,role:request.role,scopeDirectory:request.scopeDirectory},results:[] as Awaited<ReturnType<typeof recallVerified>>["results"],inactiveMatches:[] as Awaited<ReturnType<typeof recallVerified>>["inactiveMatches"],lifecycleEvidence:[] as Awaited<ReturnType<typeof recallVerified>>["lifecycleEvidence"],coverage:{complete:false,scanned:0,issues:[issue]},limitations:LEARNING_LIMITS});
  if(!storageRoot)return incomplete("needs-storage","Private removal state must be verified before learning bodies are read.");
  let session:Awaited<ReturnType<typeof openRemovalSession>>|undefined;
  try {
    session=await openRemovalSession(projectRoot,storageRoot,{projectId:request.projectId});
    if(session.guard.pending.length)return incomplete("incomplete","A removal is pending; resume it before returning learning bodies.");
    const read:Reader=async path=>{if(session!.guard.suppressedPath(path))return null;const value=await session!.bridge.request<{contentBase64:string;sha256:string}|null>("inspect",{path});if(!value||session!.guard.suppressedContent(value.sha256))return null;return Buffer.from(value.contentBase64,"base64");};
    const result=await recallVerified(session.root,request,read,session.guard);await session.verify();return result;
  }catch{return incomplete("incomplete","Existing storage binding or private removal evidence could not be verified; no learning bodies were returned.");}
  finally{await session?.close();}
}
async function recallVerified(root:string,request:RecallRequest,read:Reader,removal:RemovalFilter){
  const scanned=await scanLearningState(root,request.projectId,read,undefined,removal);
  const scoped=scanned.entries.filter(entry=>entry.record.request.role===request.role&&entry.record.request.scopeDirectory===request.scopeDirectory);
  const applicability=learningApplicability(scoped,scanned.complete,request,read);
  const query=request.query.toLocaleLowerCase("en-US"),results=[],inactiveMatches=[];
  for(const entry of scoped){
    const r=entry.record.request;
    if(!request.history&&entry.lifecycle==="superseded")continue;
    if(request.decisionKey!==undefined&&r.decisionKey!==request.decisionKey)continue;
    if(query&&!`${r.decisionKey}\n${r.claim.text}\n${r.claim.rationale??""}`.toLocaleLowerCase("en-US").includes(query))continue;
    if(!request.history&&(entry.effectiveGuidance.inactive||entry.effectiveGuidance.status==="disputed")){inactiveMatches.push({path:entry.path,sha256:entry.sha256,recordId:r.recordId,decisionKey:r.decisionKey,effectiveGuidance:entry.effectiveGuidance});continue;}
    const historicalSources=await sourceStates(r.sources,read);
    const captured=learningCaptureBytes(r);if(captured)historicalSources.push(...await sourceStates([{path:capturePath(r.recordId),sha256:contentOf(captured).sha256}],read));
    results.push({...entry,historicalSources,currentApplicability:await applicability(entry),implementation:"not-established-by-record" as const,policyPromotion:"not-performed" as const});
  }
  return {schemaVersion:1,recordType:"learning-recall",status:scanned.complete?"read":"incomplete",scope:{projectId:request.projectId,role:request.role,scopeDirectory:request.scopeDirectory},results,inactiveMatches,lifecycleEvidence:scanned.events.filter(entry=>entry.event.request.target.role===request.role&&entry.event.request.scopeDirectory===request.scopeDirectory).map(entry=>request.history?entry:{path:entry.path,sha256:entry.sha256,eventId:entry.event.request.eventId,valid:entry.valid,issues:entry.issues,provenance:entry.provenance}),coverage:{complete:scanned.complete,scanned:scanned.entries.length,issues:scanned.issues},limitations:LEARNING_LIMITS};
}

export async function saveLearning(projectRoot:string,storageRoot:string,input:unknown,options:{checkpoint?:LearningCheckpoint}={}){
  const request=requireLearningRequest(input),bytes=encodeLearningRecord(request),path=learningPath(request.role,request.recordId),requestDigest=digestRecord(request);
  const publisher=await openLearningPublisher(projectRoot,storageRoot,request,options.checkpoint);
  const result=async(replayed:boolean)=>{const state=await scanLearningState(publisher.root,request.projectId,publisher.read,undefined,publisher.guard),entry=state.entries.find(entry=>entry.path===path);return {schemaVersion:1,recordType:"learning-save",status:"saved",path,sha256:contentOf(bytes).sha256,operationId:request.operationId,requestDigest,replayed,effectiveGuidance:entry?.effectiveGuidance??null,recordLifecycle:entry?.lifecycle??null,coverage:{complete:state.complete,issues:state.issues},sourceVerification:replayed?"not-rechecked-on-replay":"matched-at-publication",policyPromotion:"not-performed",indexes:"not-updated",retainedStaging:publisher.retainedStaging,limitations:LEARNING_LIMITS};};
  try{
    const receiptPath=`.thoth/memory/operations/${request.operationId}.json`,receipt=learningReceiptBytes(request);
    const priorReceipt=await publisher.read(receiptPath);
    if(priorReceipt&&!priorReceipt.equals(receipt))throw new Error("Operation ID is already bound to a different request digest.");
    const accepted=await publisher.read(path);
    if(accepted){if(!accepted.equals(bytes)||!priorReceipt)throw new Error("Record ID is already occupied by different or unbound content.");await publisher.verify();return await result(true);}
    const validate=async(finalPublication=false)=>{
      const scanned=await scanLearningState(publisher.root,request.projectId,publisher.read,undefined,publisher.guard);
      if(!scanned.complete)throw new Error(`Cannot publish with incomplete role coverage or lifecycle evidence: ${scanned.issues.join(" ")}`);
      const usage=scanned.usage.get(`${request.role}:record`)!;
      if(usage.count+1>LEARNING_BOUNDS.records||usage.bytes+bytes.length>LEARNING_BOUNDS.roleBytes)throw new Error("Learning admission would exceed the complete per-role inventory bound.");
      const relevant=scanned.entries.filter(entry=>entry.record.request.role===request.role&&entry.record.request.scopeDirectory===request.scopeDirectory);
      const heads=relevant.filter(entry=>entry.record.request.decisionKey===request.decisionKey&&canonicalJson(entry.record.request.applicability)===canonicalJson(request.applicability)&&entry.lifecycle!=="superseded");
      if(request.predecessor){
        if(heads.length!==1||heads[0]!.lifecycle!=="current"||heads[0]!.record.request.recordId!==request.predecessor.recordId||heads[0]!.sha256!==request.predecessor.sha256)throw new Error("Correction requires the exact single current predecessor revision.");
        if(request.schemaVersion===2){
          const transition=await inspectLearningTransition(request,heads[0],scanned.heads.get(`${request.role}:${request.predecessor.recordId}`)??[],publisher.read,!finalPublication,publisher.guard);
          if(!transition.valid)throw new Error(transition.issues.join(" "));
        }else if(!heads[0]!.effectiveGuidance.eligible)throw new Error("Correction cannot reactivate inactive or disputed guidance; use an explicit version 2 transition.");
      }
      else if(heads.length)throw new Error("Decision already exists; specify its exact predecessor revision.");
      const checkedDerived=new Set<string>();
      const validateDerived=async(ref:{recordId:string;sha256:string}):Promise<void>=>{
        if(ref.recordId===request.predecessor?.recordId)throw new Error("Correction cannot derive current applicability from the predecessor it will supersede.");
        const parent=relevant.find(entry=>entry.record.request.recordId===ref.recordId);
        if(!parent||parent.sha256!==ref.sha256||parent.lifecycle!=="current"||!parent.effectiveGuidance.eligible)throw new Error("Derived revision must be current guidance and in the same role/scope.");
        if(checkedDerived.has(ref.recordId))return;checkedDerived.add(ref.recordId);
        const prior=parent.record.request;
        for(const key of ["branch","version"] as const)if(prior.applicability[key]!==null&&prior.applicability[key]!==request.applicability[key])throw new Error(`Derived revision has mismatched or unspecified ${key} applicability.`);
        const refs=[...prior.sources,...prior.dependencies];
        const captured=learningCaptureBytes(prior);if(captured)refs.push({path:capturePath(prior.recordId),sha256:contentOf(captured).sha256});
        if((await sourceStates(refs,publisher.read)).some(item=>item.status!=="matching"))throw new Error(`Invalid or stale derived evidence: ${ref.recordId}.`);
        for(const ancestor of prior.derivedFrom)await validateDerived(ancestor);
      };
      for(const ref of request.derivedFrom)await validateDerived(ref);
      const states=await sourceStates([...request.sources,...request.dependencies],publisher.read);
      if(states.some(state=>state.status!=="matching"))throw new Error(`Invalid or stale source/dependency: ${states.filter(state=>state.status!=="matching").map(state=>state.path).join(", ")}`);
    };
    await validate();
    await publisher.publish(receiptPath,receipt);
    const captured=learningCaptureBytes(request);if(captured)await publisher.publish(capturePath(request.recordId),captured);
    await publisher.publish(path,bytes,()=>validate(true));
    await publisher.verify();return await result(false);
  }finally{await publisher.close();}
}
