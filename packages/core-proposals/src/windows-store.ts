import { contentOf } from "../../contracts/src/reconciliation.js";
import { PROPOSAL_BOUNDS, proposalAssert, proposalJson, type ProposalKind, type ProposalRegistration } from "../../contracts/src/core-proposal.js";
import { CORE_PROPOSAL_CAPABILITY_DIGEST, CORE_PROPOSAL_CAPABILITY_KEY } from "../../contracts/src/learning-capabilities.js";
import type { RemovalSession } from "../../memory/src/removal-session.js";
import { proposalCatalog, readProposalObject, readProposalPreparation, type ProposalSnapshot } from "../../memory/src/proposal-copies.js";

export type ProposalCheckpoint=(name:"registration-staged"|"registration-published"|"capability-staged"|"capability-published"|"payload-staged"|"payload-published",detail:{operationKey:string;kind:ProposalKind|"registration"|"capability"})=>Promise<void>;
export function proposalStore(session:RemovalSession,checkpoint?:ProposalCheckpoint) {
  const publish=async(operationKey:string,kind:ProposalKind|"registration",bytes:Buffer,beforeCommit:()=>Promise<void>)=>{
    const existing=await readProposalObject(session,operationKey,kind);
    if(existing){proposalAssert(existing.sha256===contentOf(bytes).sha256&&Buffer.from(existing.contentBase64,"base64").equals(bytes),"proposal-destination-conflict");return existing;}
    const registration=kind==="registration";
    const stage=await session.bridge.request<{stageToken:string;snapshot:ProposalSnapshot}>(registration?"proposalRegisterStage":"proposalStage",{operationKey,...(registration?{}:{kind}),contentBase64:bytes.toString("base64")});
    proposalAssert(stage.snapshot.sha256===contentOf(bytes).sha256,"proposal-stage-readback");
    await checkpoint?.(registration?"registration-staged":"payload-staged",{operationKey,kind});await beforeCommit();
    const expected={identity:stage.snapshot.identity,sha256:stage.snapshot.sha256,securitySha256:stage.snapshot.securitySha256,attributes:stage.snapshot.attributes};
    const result=await session.bridge.request<ProposalSnapshot>(registration?"proposalRegisterCommit":"proposalCommit",{operationKey,...(registration?{}:{kind}),stageToken:stage.stageToken,...expected});
    await checkpoint?.(registration?"registration-published":"payload-published",{operationKey,kind});
    const confirmed=await readProposalObject(session,operationKey,kind);proposalAssert(confirmed?.identity===result.identity&&confirmed.sha256===expected.sha256&&Buffer.from(confirmed.contentBase64,"base64").equals(bytes),"proposal-publication-unconfirmed");return confirmed;
  };
  const reserve=async(next?:ProposalRegistration)=>{
    const catalog=await proposalCatalog(session),operations=[...new Set(catalog.entries.map(entry=>entry.operationKey))];
    let reserveEntries=0,reserveBytes=0;
    const registrations:ProposalRegistration[]=[];
    for(const operationKey of operations){const registration=await readProposalPreparation(session,operationKey,catalog);if(registration)registrations.push(registration);}
    if(next&&!registrations.some(value=>value.operationKey===next.operationKey)){
      proposalAssert(operations.includes(next.operationKey)||operations.length<PROPOSAL_BOUNDS.operations,"proposal-operation-capacity");registrations.push(next);
      if(!catalog.entries.some(entry=>entry.operationKey===next.operationKey&&entry.kind==="registration")){reserveEntries++;reserveBytes+=proposalJson(next).length;}
      if(next.capabilityPlan.action==="enable"&&!catalog.entries.some(entry=>entry.operationKey===next.operationKey&&entry.kind==="registration")){
        const anchors=await session.bridge.request<{keys:string[];retainedStages:string[];capacity:number}>("removalAnchorList");
        proposalAssert(anchors.keys.length+anchors.retainedStages.length<anchors.capacity,"capability-capacity-reserve");
      }
    }
    for(const registration of registrations)for(const object of registration.objects){
      // Complete matching stages already occupy the slot that final no-replace publication will use.
      if(!catalog.entries.some(entry=>entry.operationKey===registration.operationKey&&entry.kind===object.kind&&entry.sha256===object.sha256&&entry.bytes===object.bytes)){reserveEntries++;reserveBytes+=object.bytes;}
    }
    proposalAssert(catalog.entries.length+reserveEntries<=PROPOSAL_BOUNDS.entries&&catalog.totalBytes+reserveBytes<=PROPOSAL_BOUNDS.totalBytes,"proposal-capacity-reserve");
  };
  const enable=async(registration:ProposalRegistration,beforeCommit:()=>Promise<void>)=>{
    const current=await session.refreshGuard();
    if(current.capabilitiesDigest===registration.capabilityPlan.afterDigest)return;
    proposalAssert(registration.capabilityPlan.action==="enable"&&current.capabilitiesDigest===registration.capabilityPlan.beforeDigest,"capability-transition-conflict");
    const catalog=await proposalCatalog(session);proposalAssert(!catalog.entries.some(entry=>entry.kind!=="registration"),"missing-capability-with-payload");
    const staged=await session.bridge.request<{path:string}>("removalAnchorStage",{key:CORE_PROPOSAL_CAPABILITY_KEY,digest:CORE_PROPOSAL_CAPABILITY_DIGEST});
    await checkpoint?.("capability-staged",{operationKey:registration.operationKey,kind:"capability"});await beforeCommit();
    await session.bridge.request("removalAnchorCommit",{key:CORE_PROPOSAL_CAPABILITY_KEY,digest:CORE_PROPOSAL_CAPABILITY_DIGEST,path:staged.path});
    await checkpoint?.("capability-published",{operationKey:registration.operationKey,kind:"capability"});
    proposalAssert((await session.refreshGuard()).capabilitiesDigest===registration.capabilityPlan.afterDigest,"capability-publication-unconfirmed");
  };
  return {publish,reserve,enable};
}
