import { canonicalJson, contentOf, digestRecord } from "../../contracts/src/reconciliation.js";
import { CORE_PROPOSAL_CAPABILITY_KEY } from "../../contracts/src/learning-capabilities.js";
import { PROPOSAL_BOUNDS, parseProposalJson, proposalAssert, proposalHash, proposalKeys, proposalHashRecord, requireProposalRegistration, requireProposalManifest, type ProposalKind, type ProposalRegistration } from "../../contracts/src/core-proposal.js";
import { copyTarget, removalToken, type CopyTargetV2, type RemovalCopyV2, type RemovalIssueV2, type RemovalObservation, type Suppression } from "../../contracts/src/learning-removal.js";
import { checkObservation } from "./windows-index-store.js";
import type { RemovalSession } from "./removal-session.js";
import type { RemovalGuard } from "./removal-guard.js";

export interface ProposalSnapshot extends RemovalObservation {contentBase64:string}
export interface ProposalCatalogEntry extends RemovalObservation {operationKey:string;kind:ProposalKind|"registration";stageToken:string|null;bytes:number}
export interface ProposalCatalog {entries:ProposalCatalogEntry[];totalBytes:number;capacity:number;digest:string}
export const proposalBindingDigest=(session:RemovalSession)=>digestRecord({rootIdentity:session.binding.rootIdentity,storageRootIdentity:session.binding.storageRootIdentity});
export const proposalObservation=(value:ProposalSnapshot|ProposalCatalogEntry|null):RemovalObservation|null=>value?{identity:value.identity,sha256:value.sha256,securitySha256:value.securitySha256,attributes:value.attributes}:null;
export async function proposalCatalog(session:RemovalSession):Promise<ProposalCatalog> {
  const value=await session.bridge.request<Omit<ProposalCatalog,"digest">>("proposalCatalog");
  proposalKeys(value,["entries","totalBytes","capacity"]);proposalAssert(value.capacity===PROPOSAL_BOUNDS.entries&&Array.isArray(value.entries)&&value.entries.length<=PROPOSAL_BOUNDS.entries&&Number.isSafeInteger(value.totalBytes)&&value.totalBytes>=0&&value.totalBytes<=PROPOSAL_BOUNDS.totalBytes,"invalid-proposal-catalog");
  const seen=new Set<string>();let total=0;
  for(const entry of value.entries){
    proposalKeys(entry,["operationKey","kind","stageToken","identity","sha256","securitySha256","attributes","bytes"]);proposalHash(entry.operationKey);checkObservation(proposalObservation(entry));
    proposalAssert(["registration","draft","dossier","manifest"].includes(entry.kind)&&Number.isSafeInteger(entry.bytes)&&entry.bytes>=0,"invalid-proposal-catalog-entry");if(entry.stageToken!==null)proposalHash(entry.stageToken);
    const key=canonicalJson([entry.operationKey,entry.kind,entry.stageToken]);proposalAssert(!seen.has(key),"duplicate-proposal-entry");seen.add(key);total+=entry.bytes;
  }
  proposalAssert(total===value.totalBytes,"invalid-proposal-catalog-size");
  return {...value,digest:digestRecord(value)};
}
export async function readProposalObject(session:RemovalSession,operationKey:string,kind:ProposalKind|"registration",stageToken:string|null=null):Promise<ProposalSnapshot|null> {
  const value=await session.bridge.request<ProposalSnapshot|null>("proposalRead",{operationKey,kind,stageToken});if(value)proposalKeys(value,["identity","sha256","securitySha256","attributes","contentBase64"]);checkObservation(proposalObservation(value));
  if(value)proposalAssert(contentOf(Buffer.from(value.contentBase64,"base64")).sha256===value.sha256,"proposal-readback-mismatch");return value;
}
export async function readProposalRegistration(session:RemovalSession,operationKey:string):Promise<ProposalRegistration|null> {
  const value=await readProposalObject(session,operationKey,"registration");if(!value)return null;
  const registration=requireProposalRegistration(parseProposalJson(Buffer.from(value.contentBase64,"base64"),PROPOSAL_BOUNDS.registrationBytes));
  proposalAssert(registration.operationKey===operationKey&&registration.bindingDigest===proposalBindingDigest(session),"foreign-proposal-registration");return registration;
}
export async function readProposalPreparation(session:RemovalSession,operationKey:string,observedCatalog?:ProposalCatalog):Promise<ProposalRegistration|null> {
  const final=await readProposalRegistration(session,operationKey);
  const catalog=observedCatalog??await proposalCatalog(session),stages=catalog.entries.filter(entry=>entry.operationKey===operationKey&&entry.kind==="registration"&&entry.stageToken!==null);
  let prepared:ProposalRegistration|null=final;
  for(const stage of stages){
    const value=await readProposalObject(session,operationKey,"registration",stage.stageToken);proposalAssert(value,"registration-stage-disappeared");
    proposalAssert(canonicalJson(proposalObservation(value))===canonicalJson(proposalObservation(stage))&&Buffer.from(value.contentBase64,"base64").length===stage.bytes,"registration-stage-observation-changed");
    const candidate=requireProposalRegistration(parseProposalJson(Buffer.from(value.contentBase64,"base64"),PROPOSAL_BOUNDS.registrationBytes));
    proposalAssert(candidate.operationKey===operationKey&&candidate.bindingDigest===proposalBindingDigest(session),"foreign-registration-stage");
    proposalAssert(!prepared||canonicalJson(prepared)===canonicalJson(candidate),"conflicting-registration-stages");prepared=candidate;
  }
  return prepared;
}
export function intersectsSuppression(left:Suppression,right:Suppression):boolean {
  return (Object.keys(left) as (keyof Suppression)[]).some(key=>left[key].some(token=>right[key].includes(token)));
}
export function proposalSuppressed(registration:ProposalRegistration,guard:RemovalGuard):boolean {
  return guard.suppression.operations.includes(removalToken("proposal-operation",registration.operationKey))||guard.suppression.requests.includes(removalToken("proposal-request",registration.requestDigest))||registration.objects.some(object=>guard.suppressedContent(object.sha256))||registration.roots.some(root=>guard.suppression.records.includes(root.recordToken)||guard.suppression.decisions.includes(root.decisionToken)||intersectsSuppression(root.supportTokens,guard.suppression));
}
function validatePayload(kind:ProposalKind,bytes:Buffer,registration:ProposalRegistration):void {
  if(kind==="draft"){proposalAssert(bytes.length>0&&bytes.length<=PROPOSAL_BOUNDS.draftBytes&&!new TextDecoder("utf-8",{fatal:true}).decode(bytes).includes("\0"),"invalid-proposal-draft");return;}
  const value=parseProposalJson(bytes,kind==="dossier"?PROPOSAL_BOUNDS.dossierBytes:PROPOSAL_BOUNDS.manifestBytes);
  if(kind==="manifest"){
    const manifest=requireProposalManifest(value);proposalAssert(manifest.operationKey===registration.operationKey&&manifest.requestDigest===registration.requestDigest&&manifest.reviewDigest===registration.reviewDigest&&manifest.sourceSnapshotDigest===registration.sourceSnapshotDigest&&manifest.preparedAt===registration.preparedAt&&canonicalJson(manifest.objects)===canonicalJson(registration.objects.slice(0,2)),"misbound-proposal-manifest");
  }else{
    proposalKeys(value,["schemaVersion","recordType","operationKey","requestDigest","candidateDigest","reviewDigest","sourceSnapshotDigest","sourceSnapshot","capabilityPlan","candidate","semanticReview","mechanical","limitations","preparedAt"]);
    proposalAssert(value.schemaVersion===1&&value.recordType==="core-proposal-dossier"&&value.operationKey===registration.operationKey&&value.requestDigest===registration.requestDigest&&value.reviewDigest===registration.reviewDigest&&value.sourceSnapshotDigest===registration.sourceSnapshotDigest&&value.preparedAt===registration.preparedAt&&canonicalJson(value.capabilityPlan)===canonicalJson(registration.capabilityPlan),"misbound-proposal-dossier");
  }
}
export async function inventoryProposalCopies(session:RemovalSession,suppression:Suppression) {
  const catalog=await proposalCatalog(session),copies:RemovalCopyV2[]=[],unresolved:RemovalIssueV2[]=[];
  const operations=[...new Set(catalog.entries.map(entry=>entry.operationKey))];proposalAssert(operations.length<=PROPOSAL_BOUNDS.operations,"proposal-operation-bound");
  for(const operationKey of operations){
    const entries=catalog.entries.filter(entry=>entry.operationKey===operationKey);
    const payloads=entries.filter((entry):entry is ProposalCatalogEntry&{kind:ProposalKind}=>entry.kind!=="registration");
    let registration:ProposalRegistration|null;
    try{await readProposalPreparation(session,operationKey,catalog);registration=await readProposalRegistration(session,operationKey);}
    catch{
      for(const entry of entries.filter(entry=>entry.kind==="registration"))unresolved.push({registration:{operationKey,stageToken:entry.stageToken},reason:"Registration preparation is incomplete, changed or conflicting; its metadata occupant was preserved."});
      for(const entry of payloads)unresolved.push({target:{store:"core-proposal",operationKey,kind:entry.kind,stageToken:entry.stageToken},reason:"Private payload has no validated registration preparation; its occupant was preserved."});
      continue;
    }
    if(!registration){
      for(const entry of payloads)unresolved.push({target:{store:"core-proposal",operationKey,kind:entry.kind,stageToken:entry.stageToken},reason:"Unregistered private proposal candidate was preserved."});
      continue;
    }
    const selectedRoots=registration.roots.map(root=>suppression.records.includes(root.recordToken)||suppression.decisions.includes(root.decisionToken));
    const affected=registration.roots.some((root,index)=>selectedRoots[index]||intersectsSuppression(root.supportTokens,suppression));
    if(!affected)continue;
    if(!selectedRoots.every(Boolean)){
      unresolved.push({target:{store:"core-proposal",operationKey,kind:"manifest",stageToken:null},reason:"Proposal combines selected and unrelated support; explicit scope resolution is required."});continue;
    }
    suppression.operations.push(removalToken("proposal-operation",operationKey));suppression.requests.push(removalToken("proposal-request",registration.requestDigest));for(const item of registration.objects)suppression.content.push(item.sha256);
    for(const entry of payloads){
      const target:CopyTargetV2={store:"core-proposal",operationKey,kind:entry.kind,stageToken:entry.stageToken};
      const expected=registration.objects.find(item=>item.kind===entry.kind)!;
      if(entry.sha256!==expected.sha256||entry.bytes!==expected.bytes){unresolved.push({target,reason:"Unknown or partial private proposal copy was preserved."});continue;}
      try{
        const value=await readProposalObject(session,operationKey,entry.kind,entry.stageToken);proposalAssert(value&&canonicalJson(proposalObservation(value))===canonicalJson(proposalObservation(entry)),"proposal-copy-changed");
        validatePayload(entry.kind,Buffer.from(value.contentBase64,"base64"),registration);
        copies.push({target,expected:proposalObservation(entry)!,kind:entry.stageToken?"proposal-stage":`proposal-${entry.kind}`});
      }catch{unresolved.push({target,reason:"Private proposal copy could not be validated; its occupant was preserved."});}
    }
  }
  return {catalog,copies,unresolved};
}
export async function observeCopyTarget(session:RemovalSession,target:CopyTargetV2):Promise<RemovalObservation|null> {
  if(target.store==="project"){const value=await session.bridge.request<ProposalSnapshot|null>("inspect",{path:target.path});if(value)proposalKeys(value,["identity","sha256","securitySha256","attributes","contentBase64"]);checkObservation(proposalObservation(value));return proposalObservation(value);}
  return proposalObservation(await readProposalObject(session,target.operationKey,target.kind,target.stageToken));
}
export async function proposalResiduals(session:RemovalSession):Promise<string[]> {
  const catalog=await proposalCatalog(session),residual:string[]=[];
  for(const operationKey of new Set(catalog.entries.map(entry=>entry.operationKey))){
    const payloads=catalog.entries.filter(entry=>entry.operationKey===operationKey&&entry.kind!=="registration");let registration:ProposalRegistration|null;
    try{await readProposalPreparation(session,operationKey,catalog);registration=await readProposalRegistration(session,operationKey);}
    catch{residual.push(`Unvalidated private proposal registration metadata remains for operation token ${operationKey}; its occupant was preserved.`);continue;}
    if(payloads.length&&(!registration||proposalSuppressed(registration,session.guard)))residual.push(`Private proposal payload or candidate remains for operation token ${operationKey}; its occupant was preserved.`);
  }
  return residual;
}
