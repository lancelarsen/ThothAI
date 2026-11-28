import { canonicalJson, contentOf } from "../../contracts/src/reconciliation.js";
import { capturePath, learningCaptureBytes, learningReceiptBytes, type LearningRequestV2 } from "../../contracts/src/learning.js";
import type { EffectiveEntry, LifecycleEntry, Reader, SourceState } from "./learning-state.js";
import type { RemovalFilter } from "./removal-guard.js";

export interface TransitionEvidence {action:"reinstate"|"replace";valid:boolean;issues:string[];provenance:SourceState[]}

/** The historical predecessor remains withdrawn. Only its new direct successor
 * can obtain a narrowly validated exemption from inherited inactivity. */
export async function inspectLearningTransition(request:LearningRequestV2,parent:EffectiveEntry|undefined,heads:LifecycleEntry[],read:Reader,publication=false,removal?:RemovalFilter):Promise<TransitionEvidence>{
  const issues:string[]=[],provenance:SourceState[]=[];
  const prior=parent?.record.request;
  const withdrawalPath=`.thoth/memory/lifecycle/${request.role}/${request.transition.previousEvent.eventId}.md`;
  if(removal&&(removal.suppressedPath(withdrawalPath)||removal.suppressedContent(request.transition.previousEvent.sha256)))issues.push("Transition withdrawal evidence was explicitly removed.");
  if(!parent||parent.sha256!==request.predecessor.sha256||!prior||prior.projectId!==request.projectId||prior.role!==request.role||prior.scopeDirectory!==request.scopeDirectory||prior.decisionKey!==request.decisionKey||canonicalJson(prior.applicability)!==canonicalJson(request.applicability))issues.push("Transition predecessor differs from the exact project, role, scope, decision or applicability revision.");
  if(!parent?.effectiveGuidance.inactive||heads.length!==1||!heads[0]!.valid||heads[0]!.event.request.eventId!==request.transition.previousEvent.eventId||heads[0]!.sha256!==request.transition.previousEvent.sha256)issues.push("Transition requires the exact unique withdrawal head of an inactive predecessor.");
  if(prior&&request.transition.action==="reinstate"&&(prior.claim.kind!==request.claim.kind||prior.claim.text!==request.claim.text))issues.push("Reinstatement must preserve claim kind and exact claim text; use explicit replacement for a changed claim.");
  if(prior&&request.transition.action==="replace"&&prior.claim.kind===request.claim.kind&&prior.claim.text===request.claim.text)issues.push("Replacement requires a changed claim kind or exact text; unchanged guidance uses reinstatement.");
  const refs=[...request.transition.intent.sources];
  const capture=learningCaptureBytes(request);
  const expectedCopies=[{path:`.thoth/memory/operations/${request.operationId}.json`,bytes:learningReceiptBytes(request)},...(capture?[{path:capturePath(request.recordId),bytes:capture}]:[])];
  for(const expected of expectedCopies){
    if(removal&&(removal.suppressedPath(expected.path)||removal.suppressedContent(contentOf(expected.bytes).sha256))){issues.push("Transition publication evidence was explicitly removed.");continue;}
    try{const bytes=await read(expected.path);if(!bytes&&publication)continue;provenance.push({path:expected.path,expectedSha256:contentOf(expected.bytes).sha256,actualSha256:bytes?contentOf(bytes).sha256:null,status:!bytes?"missing":bytes.equals(expected.bytes)?"matching":"changed"});}
    catch{provenance.push({path:expected.path,expectedSha256:contentOf(expected.bytes).sha256,actualSha256:null,status:"unreadable"});}
  }
  for(const ref of refs){
    if(removal&&(removal.suppressedPath(ref.path)||removal.suppressedContent(ref.sha256))){issues.push("Transition intent references explicitly removed evidence.");continue;}
    try{const bytes=await read(ref.path),actual=bytes?contentOf(bytes).sha256:null;provenance.push({path:ref.path,expectedSha256:ref.sha256,actualSha256:actual,status:!bytes?"missing":actual===ref.sha256?"matching":"changed"});}
    catch{provenance.push({path:ref.path,expectedSha256:ref.sha256,actualSha256:null,status:"unreadable"});}
  }
  if(provenance.some(item=>item.status!=="matching"))issues.push("Transition intent evidence or its request-bound publication counterparts are missing, changed or unreadable.");
  return {action:request.transition.action,valid:issues.length===0,issues,provenance};
}
