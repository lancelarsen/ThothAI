import { canonicalJson, contentOf, digestRecord } from "../../contracts/src/reconciliation.js";
import { CORE_PROPOSAL_CAPABILITY_KEY, CORE_PROPOSAL_CAPABILITY_DIGEST, learningCapabilitiesDigest } from "../../contracts/src/learning-capabilities.js";
import { PROPOSAL_BOUNDS, ProposalError, proposalAssert, proposalDigests, proposalId, proposalJson, proposalOperationKey, requireProposalRequest, requireProposalManifest, requireProposalDossier, requireProposalRegistration, parseProposalJson, type CapabilityPlan, type CoreProposalRequestV1, type ProposalDossier, type ProposalRegistration, type ProposalManifest } from "../../contracts/src/core-proposal.js";
import { removalToken } from "../../contracts/src/learning-removal.js";
import { openRemovalSession, type RemovalSession } from "../../memory/src/removal-session.js";
import { assertNoPendingRemoval } from "../../memory/src/removal-guard.js";
import { proposalBindingDigest, proposalCatalog, proposalSuppressed, readProposalObject, readProposalRegistration, readProposalPreparation } from "../../memory/src/proposal-copies.js";
import { inspectProposalSources } from "./sources.js";
import { inspectProposalPrivacy } from "./privacy.js";
import { proposalStore, type ProposalCheckpoint } from "./windows-store.js";

export interface ProposalLocation {projectRoot:string;storageRoot:string}
const LIMITATIONS=[
  "Semantic review is an attributed assertion, not authenticated approval or guaranteed anonymization.",
  "The draft is a local derivation, not submitted or adopted policy. Caller inputs and manually copied output are outside supported copy removal.",
  "Source verification is point-in-time under a cooperating checkout lock. Unknown stages remain preserved; no power-loss or forensic erasure claim is made.",
];
const code=(error:unknown)=>error instanceof ProposalError?error.code:"proposal-operation-unavailable";
const result=(status:string,operationKey:string|null,extra:Record<string,unknown>={})=>({schemaVersion:1,recordType:"core-proposal-report",status,operationKey,submitted:false,authorityChanged:false,...extra});
const equal=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);

async function deriveReview(session:RemovalSession,request:CoreProposalRequestV1) {
  const ids=proposalDigests(request),registration=await readProposalPreparation(session,ids.operationKey),inspected=await inspectProposalSources(session,request);
  const catalog=await proposalCatalog(session);
  proposalAssert(inspected.guard.capabilities.some(value=>value.key===CORE_PROPOSAL_CAPABILITY_KEY)||!catalog.entries.some(entry=>entry.kind!=="registration"),"missing-capability-with-payload");
  proposalAssert(registration||!catalog.entries.some(entry=>entry.operationKey===ids.operationKey&&entry.kind!=="registration"),"unregistered-proposal-payload");
  if(registration){proposalAssert(registration.requestDigest===ids.requestDigest,"operation-request-conflict");proposalAssert(!proposalSuppressed(registration,inspected.guard),"suppressed");}
  let capabilityPlan:CapabilityPlan;
  if(registration){
    capabilityPlan=registration.capabilityPlan;
    const actual=inspected.guard.capabilitiesDigest;
    proposalAssert(actual===capabilityPlan.afterDigest||capabilityPlan.action==="enable"&&actual===capabilityPlan.beforeDigest,"capability-transition-conflict");
    if(catalog.entries.some(entry=>entry.operationKey===ids.operationKey&&entry.kind!=="registration"))proposalAssert(actual===capabilityPlan.afterDigest,"missing-capability-with-payload");
    // This is the only permitted normalization across first-use publication.
    inspected.sourceSnapshot.capabilitiesDigest=capabilityPlan.beforeDigest;
  }else{
    const beforeDigest=inspected.guard.capabilitiesDigest,enabled=inspected.guard.capabilities.some(value=>value.key===CORE_PROPOSAL_CAPABILITY_KEY);
    capabilityPlan={capability:"core-proposals-v1",action:enabled?"retain":"enable",beforeDigest,afterDigest:enabled?beforeDigest:learningCapabilitiesDigest([{key:CORE_PROPOSAL_CAPABILITY_KEY,digest:CORE_PROPOSAL_CAPABILITY_DIGEST}])};
  }
  const sourceSnapshotDigest=digestRecord(inspected.sourceSnapshot),mechanical=inspectProposalPrivacy(request);
  if([...(request.semanticReview?.notes??[]),...(request.semanticReview?.limitations??[])].some(note=>[...inspected.privatePhrases].some(phrase=>note.includes(phrase)))){
    mechanical.findings.push({code:"review-note-source-quotation",ruleId:null,startByte:null,endByte:null});mechanical.status="blocked";
  }
  const limitations=[...LIMITATIONS,...inspected.limitations,...(request.semanticReview?.limitations??[])];
  const issues=[...inspected.sourceSnapshot.issues];
  if(mechanical.status==="blocked")issues.push({code:"mechanical-privacy-findings",sourceIndex:null});
  let status:"reviewed"|"needs-semantic-review"|"needs-revision"|"blocked"="reviewed";
  if(issues.length)status="blocked";
  else if(request.semanticReview===null)status="needs-semantic-review";
  else if(request.semanticReview.candidateDigest!==ids.candidateDigest||request.semanticReview.sourceSnapshotDigest!==sourceSnapshotDigest||request.semanticReview.decision!=="pass"||Object.values(request.semanticReview.checks).some(value=>value!=="reviewed"))status="needs-revision";
  const reviewDigest=digestRecord({requestDigest:ids.requestDigest,sourceSnapshot:inspected.sourceSnapshot,capabilityPlan,mechanical,semanticReview:request.semanticReview,limitations});
  if(registration)proposalAssert(registration.sourceSnapshotDigest===sourceSnapshotDigest&&registration.reviewDigest===reviewDigest,"stale-registered-review");
  const publicLimitations=[...LIMITATIONS,...inspected.limitations,"Reviewer notes and limitations are private dossier content; ordinary output does not repeat them."];
  const report={schemaVersion:1 as const,recordType:"core-proposal-review" as const,operationKey:ids.operationKey,requestDigest:ids.requestDigest,candidateDigest:ids.candidateDigest,sourceSnapshotDigest,reviewDigest,capabilityPlan,status,mechanical,sourceSummary:{selected:request.sources.length,inspectedRoles:inspected.sourceSnapshot.roleCatalogs.map(role=>role.role),complete:inspected.sourceSnapshot.complete,currentSupport:request.sources.filter(source=>source.use==="current-support").length,historicalContext:request.sources.filter(source=>source.use==="historical-context").length},issues,limitations:publicLimitations,submitted:false as const,authorityChanged:false as const};
  return {...ids,...inspected,registration,capabilityPlan,sourceSnapshotDigest,mechanical,limitations,report};
}
export async function reviewCoreProposal(location:ProposalLocation,input:unknown) {
  const request=requireProposalRequest(input),operationKey=proposalOperationKey(request);let session:RemovalSession|undefined;
  try{session=await openRemovalSession(location.projectRoot,location.storageRoot,request);const reviewed=await deriveReview(session,request);await session.verify();return reviewed.report;}
  catch(error){return result("blocked",operationKey,{issues:[{code:code(error),sourceIndex:null}],limitations:LIMITATIONS});}
  finally{await session?.close();}
}

async function readPublished(session:RemovalSession,operationKey:string,view:"status"|"draft"|"historical-draft"|"dossier") {
  const guard=await session.refreshGuard();assertNoPendingRemoval(guard);const registration=await readProposalRegistration(session,operationKey);
  const catalog=await proposalCatalog(session);
  proposalAssert(guard.capabilities.some(value=>value.key===CORE_PROPOSAL_CAPABILITY_KEY)||!catalog.entries.some(entry=>entry.kind!=="registration"),"missing-capability-with-payload");
  if(!registration)return result(catalog.entries.some(entry=>entry.operationKey===operationKey)?"incomplete":"absent",operationKey);
  if(proposalSuppressed(registration,guard))return result("suppressed",operationKey);
  proposalAssert(guard.capabilitiesDigest===registration.capabilityPlan.afterDigest,"missing-or-changed-capability");
  const manifestBytes=await readProposalObject(session,operationKey,"manifest");if(!manifestBytes)return result("incomplete",operationKey,{issues:[{code:"manifest-not-published"}]});
  const manifest=requireProposalManifest(parseProposalJson(Buffer.from(manifestBytes.contentBase64,"base64"),PROPOSAL_BOUNDS.manifestBytes));
  proposalAssert(manifestBytes.sha256===registration.objects[2]!.sha256&&manifest.operationKey===operationKey&&manifest.requestDigest===registration.requestDigest&&manifest.reviewDigest===registration.reviewDigest&&manifest.sourceSnapshotDigest===registration.sourceSnapshotDigest&&manifest.preparedAt===registration.preparedAt&&equal(manifest.objects,registration.objects.slice(0,2)),"manifest-binding-conflict");
  const draft=await readProposalObject(session,operationKey,"draft"),dossier=await readProposalObject(session,operationKey,"dossier");
  proposalAssert(draft&&dossier&&draft.sha256===registration.objects[0]!.sha256&&dossier.sha256===registration.objects[1]!.sha256,"published-object-missing-or-changed");
  const draftBytes=Buffer.from(draft.contentBase64,"base64"),dossierBytes=Buffer.from(dossier.contentBase64,"base64");
  proposalAssert(draftBytes.length===registration.objects[0]!.bytes&&dossierBytes.length===registration.objects[1]!.bytes,"published-object-size-conflict");
  const stored=requireProposalDossier(parseProposalJson(dossierBytes,PROPOSAL_BOUNDS.dossierBytes),draftBytes);
  proposalAssert(stored.requestDigest===registration.requestDigest&&stored.reviewDigest===registration.reviewDigest&&stored.sourceSnapshotDigest===registration.sourceSnapshotDigest&&stored.preparedAt===registration.preparedAt&&equal(stored.capabilityPlan,registration.capabilityPlan),"dossier-registration-conflict");
  const inspected=await inspectProposalSources(session,stored.candidate);
  inspected.sourceSnapshot.capabilitiesDigest=registration.capabilityPlan.beforeDigest;
  const current=digestRecord(inspected.sourceSnapshot)===registration.sourceSnapshotDigest;
  const invalid=inspected.sourceSnapshot.issues.some(issue=>!["ineligible-current-support"].includes(issue.code));
  if(invalid)return result("incomplete",operationKey,{issues:inspected.sourceSnapshot.issues});
  const status=current?"current":"stale",body=view==="dossier"?{dossier:stored}:view==="draft"&&current||view==="historical-draft"?{draft:draftBytes.toString("utf8")}:{};
  await session.verify();
  return result(status,operationKey,{requestDigest:registration.requestDigest,reviewDigest:registration.reviewDigest,preparedAt:registration.preparedAt,...body,limitations:[...LIMITATIONS,...inspected.limitations,"Reviewer notes and limitations are private dossier content; ordinary output does not repeat them.",...(current?[]:["Published support has changed. This is historical local text, not a current recommendation."])]});
}

export async function applyCoreProposal(location:ProposalLocation,input:unknown,expectedReview:string,options:{checkpoint?:ProposalCheckpoint;resume?:boolean}={}) {
  const request=requireProposalRequest(input),operationKey=proposalOperationKey(request);proposalAssert(typeof expectedReview==="string"&&/^[a-f0-9]{64}$/.test(expectedReview)&&expectedReview.length===64,"invalid-review-digest");let session:RemovalSession|undefined;
  try{
    session=await openRemovalSession(location.projectRoot,location.storageRoot,request);const store=proposalStore(session,options.checkpoint),existing=await readProposalPreparation(session,operationKey);
    if(existing){
      proposalAssert(existing.requestDigest===proposalDigests(request).requestDigest&&existing.reviewDigest===expectedReview,"operation-request-conflict");
      const guard=await session.refreshGuard();assertNoPendingRemoval(guard);if(proposalSuppressed(existing,guard))return result("suppressed",operationKey);
      if(await readProposalObject(session,operationKey,"manifest")){const report=await readPublished(session,operationKey,"status");return {...report,status:report.status==="current"?"published":report.status,replayed:true};}
    }else proposalAssert(!options.resume,"operation-not-registered");
    const reviewed=await deriveReview(session,request);proposalAssert(reviewed.report.status==="reviewed"&&reviewed.report.reviewDigest===expectedReview,"stale-or-unapproved-review");
    const preparedAt=existing?.preparedAt??new Date().toISOString();
    const dossier:ProposalDossier={schemaVersion:1,recordType:"core-proposal-dossier",operationKey,requestDigest:reviewed.requestDigest,candidateDigest:reviewed.candidateDigest,reviewDigest:expectedReview,sourceSnapshotDigest:reviewed.sourceSnapshotDigest,sourceSnapshot:reviewed.sourceSnapshot,capabilityPlan:reviewed.capabilityPlan,candidate:reviewed.candidate,semanticReview:request.semanticReview!,mechanical:reviewed.mechanical,limitations:reviewed.limitations,preparedAt};
    const draftBytes=Buffer.from(request.draft.contentBase64,"base64"),dossierBytes=proposalJson(dossier);
    requireProposalDossier(dossier,draftBytes);
    const manifest:ProposalManifest={schemaVersion:1,recordType:"core-proposal-manifest",operationKey,requestDigest:reviewed.requestDigest,reviewDigest:expectedReview,sourceSnapshotDigest:reviewed.sourceSnapshotDigest,preparedAt,objects:[{kind:"draft",sha256:contentOf(draftBytes).sha256,bytes:draftBytes.length},{kind:"dossier",sha256:contentOf(dossierBytes).sha256,bytes:dossierBytes.length}],state:"published"};
    requireProposalManifest(manifest);const manifestBytes=proposalJson(manifest);
    const registration:ProposalRegistration={schemaVersion:1,recordType:"core-proposal-registration",operationKey,bindingDigest:proposalBindingDigest(session),requestDigest:reviewed.requestDigest,reviewDigest:expectedReview,sourceSnapshotDigest:reviewed.sourceSnapshotDigest,capabilityPlan:reviewed.capabilityPlan,preparedAt,roots:reviewed.groups.map(group=>({...group,supportTokens:{...group.supportTokens,operations:[...new Set([...group.supportTokens.operations,removalToken("proposal-operation",operationKey)])].sort()}})),objects:[...manifest.objects,{kind:"manifest",sha256:contentOf(manifestBytes).sha256,bytes:manifestBytes.length}]};
    requireProposalRegistration(registration);if(existing)proposalAssert(equal(registration,existing),"registration-retry-conflict");
    const recheck=async()=>{const fresh=await deriveReview(session!,request);proposalAssert(fresh.report.status==="reviewed"&&fresh.report.reviewDigest===expectedReview,"stale-before-publication");await session!.verify();};
    await store.reserve(registration);await recheck();
    await store.publish(operationKey,"registration",proposalJson(registration),recheck);
    await store.enable(registration,recheck);
    for(const [kind,bytes] of [["draft",draftBytes],["dossier",dossierBytes],["manifest",manifestBytes]] as const){await recheck();await store.reserve();await store.publish(operationKey,kind,bytes,recheck);}
    const report=await readPublished(session,operationKey,"status");proposalAssert(report.status==="current","publication-not-current");
    return {...report,status:"published",replayed:false};
  }catch(error){const issue=code(error);return result(issue==="suppressed"||issue==="suppressed-source"?"suppressed":issue.includes("stale")?"stale":issue.includes("conflict")?"conflict":"incomplete",operationKey,{issues:[{code:issue}],limitations:LIMITATIONS});}
  finally{await session?.close();}
}
export const resumeCoreProposal=(location:ProposalLocation,input:unknown,expectedReview:string,options:{checkpoint?:ProposalCheckpoint}={})=>applyCoreProposal(location,input,expectedReview,{...options,resume:true});
export async function readCoreProposal(location:ProposalLocation,input:{projectId:string;checkoutId:string;operationId:string;view:"status"|"draft"|"historical-draft"|"dossier"}) {
  const identity={...input};proposalId(identity.operationId);proposalAssert(["status","draft","historical-draft","dossier"].includes(identity.view),"invalid-read-view");const operationKey=proposalOperationKey(identity);let session:RemovalSession|undefined;
  try{session=await openRemovalSession(location.projectRoot,location.storageRoot,identity);return await readPublished(session,operationKey,identity.view);}
  catch(error){return result("incomplete",operationKey,{issues:[{code:code(error)}],limitations:LIMITATIONS});}
  finally{await session?.close();}
}
