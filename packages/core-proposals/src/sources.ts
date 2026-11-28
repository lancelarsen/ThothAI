import { canonicalJson, contentOf, digestRecord } from "../../contracts/src/reconciliation.js";
import { capturePath, learningCaptureBytes, learningReceiptBytes } from "../../contracts/src/learning.js";
import { lifecycleCapturePath, lifecycleReceipt, lifecycleReceiptPath } from "../../contracts/src/learning-lifecycle.js";
import { emptySuppression, removalToken, type RemovalObservation, type Suppression } from "../../contracts/src/learning-removal.js";
import { PROPOSAL_BOUNDS, proposalAssert, type CoreProposalRequestV1, type ProposalSources } from "../../contracts/src/core-proposal.js";
import { scanLearningState, type EffectiveEntry } from "../../memory/src/learning-state.js";
import { learningApplicability, sourceStates } from "../../memory/src/learning-applicability.js";
import { assertNoPendingRemoval } from "../../memory/src/removal-guard.js";
import type { RemovalSession } from "../../memory/src/removal-session.js";
import { checkObservation } from "../../memory/src/windows-index-store.js";

interface Snapshot extends RemovalObservation {contentBase64:string}
const observation=(value:Snapshot|null):RemovalObservation|null=>value?{identity:value.identity,sha256:value.sha256,securitySha256:value.securitySha256,attributes:value.attributes}:null;

/** Catalog integrity and necessary support are distinct from the explicitly selected dossier roots. */
export async function inspectProposalSources(session:RemovalSession,request:Pick<CoreProposalRequestV1,"projectId"|"checkoutId"|"sources"|"applicabilityContext">) {
  const guard=await session.refreshGuard();assertNoPendingRemoval(guard);
  const native=new Map<string,Snapshot|null>(),readErrors=new Set<string>();
  const read=async(path:string):Promise<Buffer|null>=>{
    proposalAssert(!guard.suppressedPath(path),"suppressed-source");
    if(!native.has(path)){
      try{const value=await session.bridge.request<Snapshot|null>("inspect",{path});checkObservation(observation(value));if(value)proposalAssert(contentOf(Buffer.from(value.contentBase64,"base64")).sha256===value.sha256,"invalid-native-source");native.set(path,value);}
      catch(error){readErrors.add(path);throw error;}
    }
    const value=native.get(path)!;proposalAssert(!value||!guard.suppressedContent(value.sha256),"suppressed-source");
    return value?Buffer.from(value.contentBase64,"base64"):null;
  };
  const roles=[...new Set(request.sources.map(source=>source.role))].sort();
  const scanned=await scanLearningState(session.root,request.projectId,read,undefined,guard,roles);
  const issues:ProposalSources["issues"]=[];
  if(!scanned.complete)issues.push({code:"incomplete-learning-inventory",sourceIndex:null});
  const selected:ProposalSources["selected"]=[],revisions=new Map<string,EffectiveEntry>(),expectations=new Map<string,{path:string;expectedSha256:string}>();
  const groups:{recordToken:string;decisionToken:string;supportTokens:Suppression}[]=[];
  const privatePhrases=new Set<string>();
  const limitations=new Set<string>();
  const entries=new Map(scanned.entries.map(entry=>[`${entry.record.request.role}:${entry.record.request.recordId}`,entry]));
  const ref=(path:string,sha256:string,support:Suppression)=>{
    expectations.set(`${path}\0${sha256}`,{path,expectedSha256:sha256});support.paths.push(removalToken("path",path));support.content.push(sha256);
    proposalAssert(!guard.suppressedPath(path)&&!guard.suppressedContent(sha256),"suppressed-source");
  };
  const collect=(entry:EffectiveEntry,support:Suppression,visited:Set<string>)=>{
    const r=entry.record.request,key=`${r.role}:${r.recordId}`;if(visited.has(key))return;visited.add(key);revisions.set(key,entry);
    for(const text of [r.claim.text,r.claim.rationale,r.capture?.text])if(text&&text.length>=16)privatePhrases.add(text);
    proposalAssert(revisions.size<=PROPOSAL_BOUNDS.revisions,"revision-bound");proposalAssert(!guard.suppressedRequest(r),"suppressed-source");
    ref(entry.path,entry.sha256,support);support.records.push(removalToken("record",[r.role,r.recordId]));support.decisions.push(removalToken("decision",[r.role,r.scopeDirectory,r.decisionKey]));support.requests.push(removalToken("request",digestRecord(r)));support.operations.push(removalToken("save-operation",r.operationId));
    ref(`.thoth/memory/operations/${r.operationId}.json`,contentOf(learningReceiptBytes(r)).sha256,support);
    const capture=learningCaptureBytes(r);if(capture)ref(capturePath(r.recordId),contentOf(capture).sha256,support);
    for(const source of [...r.sources,...r.dependencies,...(r.schemaVersion===2?r.transition.intent.sources:[])])ref(source.path,source.sha256,support);
    for(const event of scanned.events.filter(value=>value.event.request.target.role===r.role&&value.event.request.target.recordId===r.recordId)){
      const e=event.event.request;ref(event.path,event.sha256,support);ref(lifecycleReceiptPath(r.role,e.operationId),contentOf(Buffer.from(canonicalJson(lifecycleReceipt(e))+"\n")).sha256,support);
      for(const text of [e.reason.text,e.capture?.text])if(text&&text.length>=16)privatePhrases.add(text);
      if(e.capture)ref(lifecycleCapturePath(r.role,e.eventId),contentOf(Buffer.from(canonicalJson(e.capture)+"\n")).sha256,support);
      for(const source of e.sources)ref(source.path,source.sha256,support);
      support.operations.push(removalToken("lifecycle-operation",[r.role,e.operationId]));
    }
    for(const parent of [...(r.predecessor?[r.predecessor]:[]),...r.derivedFrom]){const prior=entries.get(`${r.role}:${parent.recordId}`);if(prior&&prior.sha256===parent.sha256)collect(prior,support,visited);else issues.push({code:"missing-required-revision",sourceIndex:null});}
  };
  for(let sourceIndex=0;sourceIndex<request.sources.length;sourceIndex++){
    const source=request.sources[sourceIndex]!,entry=entries.get(`${source.role}:${source.recordId}`);
    if(guard.suppressedRecord(source.role,source.recordId,source.sha256)||guard.suppression.decisions.includes(removalToken("decision",[source.role,source.scopeDirectory,source.decisionKey])))throw new Error("suppressed-source");
    if(!entry||entry.sha256!==source.sha256||entry.record.request.scopeDirectory!==source.scopeDirectory||entry.record.request.decisionKey!==source.decisionKey){issues.push({code:"selected-revision-mismatch",sourceIndex});continue;}
    const r=entry.record.request,scope=scanned.entries.filter(candidate=>candidate.record.request.role===source.role&&candidate.record.request.scopeDirectory===source.scopeDirectory);
    const context={...(request.applicabilityContext.branch===null?{}:{branch:request.applicabilityContext.branch}),...(request.applicabilityContext.version===null?{}:{version:request.applicabilityContext.version})};
    const applicability=await learningApplicability(scope,scanned.complete,context,read)(entry);
    if(entry.lifecycle==="conflict"||entry.lifecycle==="invalid-lineage"||entry.effectiveGuidance.status==="disputed")issues.push({code:"invalid-selected-guidance",sourceIndex});
    if(source.use==="current-support"&&(entry.lifecycle!=="current"||!entry.effectiveGuidance.eligible||applicability.status==="stale"))issues.push({code:"ineligible-current-support",sourceIndex});
    if(applicability.status==="unknown")limitations.add("Some selected applicability is unknown and requires semantic review; universal applicability is not established.");
    if(source.use==="historical-context")limitations.add("Historical selections describe prior guidance or mistakes and are not current corroboration.");
    const provenance=await sourceStates(r.sources,read),provenanceStatus=provenance.some(value=>value.status!=="matching")||entry.effectiveGuidance.provenanceStatus==="disputed"?"disputed":"matching";
    if(provenanceStatus==="disputed"){
      limitations.add("Historical source provenance has drifted; its limits remain part of this derivation. Current applicability is assessed separately from explicit dependencies.");
    }
    selected.push({source,lineage:entry.lifecycle,guidance:entry.effectiveGuidance.status,applicability:applicability.status,evidenceBasis:r.evidenceBasis,provenanceStatus,lifecycleHeads:(scanned.heads.get(`${r.role}:${r.recordId}`)??[]).map(event=>({eventId:event.event.request.eventId,sha256:event.sha256}))});
    const support=emptySuppression();collect(entry,support,new Set());for(const key of Object.keys(support) as (keyof Suppression)[])support[key]=[...new Set(support[key])].sort();
    groups.push({recordToken:removalToken("record",[r.role,r.recordId]),decisionToken:removalToken("decision",[r.role,r.scopeDirectory,r.decisionKey]),supportTokens:support});
  }
  proposalAssert(expectations.size<=PROPOSAL_BOUNDS.supportFiles,"support-file-bound");
  const observations:ProposalSources["observations"]=[];let total=0;const counted=new Set<string>();
  for(const expected of [...expectations.values()].sort((a,b)=>a.path.localeCompare(b.path,"en")||a.expectedSha256.localeCompare(b.expectedSha256,"en"))){
    let bytes:Buffer|null=null;try{bytes=await read(expected.path);}catch{readErrors.add(expected.path);}
    if(bytes&&!counted.has(expected.path)){counted.add(expected.path);total+=bytes.length;proposalAssert(bytes.length<=PROPOSAL_BOUNDS.supportBytes&&total<=PROPOSAL_BOUNDS.totalSupportBytes,"support-byte-bound");}
    const actual=observation(native.get(expected.path)??null),status=readErrors.has(expected.path)?"unreadable":!actual?"missing":actual.sha256===expected.expectedSha256?"matching":"changed";
    observations.push({...expected,actual,status});
    if(status!=="matching"&&expected.path.startsWith(".thoth/memory/"))issues.push({code:"canonical-support-drift",sourceIndex:null});
  }
  const roleCatalogs=roles.map(role=>({role,digest:digestRecord([...native].filter(([path])=>["lessons","lifecycle","lifecycle-operations"].some(kind=>path.startsWith(`.thoth/memory/${kind}/${role}/`))).map(([path,value])=>({path,actual:observation(value)})).sort((a,b)=>a.path.localeCompare(b.path,"en")))}));
  const sourceSnapshot:ProposalSources={schemaVersion:1,recordType:"core-proposal-sources",binding:{projectId:request.projectId,checkoutId:request.checkoutId,rootIdentity:session.binding.rootIdentity,storageRootIdentity:session.binding.storageRootIdentity},guardDigest:guard.digest,capabilitiesDigest:guard.capabilitiesDigest,roleCatalogs,selected,revisions:[...revisions.values()].map(entry=>({role:entry.record.request.role,recordId:entry.record.request.recordId,sha256:entry.sha256,scopeDirectory:entry.record.request.scopeDirectory,decisionKey:entry.record.request.decisionKey})).sort((a,b)=>a.role.localeCompare(b.role,"en")||a.recordId.localeCompare(b.recordId,"en")),observations,complete:scanned.complete&&issues.length===0,issues};
  return {sourceSnapshot,groups,limitations:[...limitations],guard,privatePhrases};
}
