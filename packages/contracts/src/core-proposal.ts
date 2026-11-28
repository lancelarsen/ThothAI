import { STORED_AGENT_ROLES, validateProjectRelativePath, type AgentRole } from "./index.js";
import { canonicalJson, contentOf, digestRecord, type FileContent } from "./reconciliation.js";
import { requireSuppression, type RemovalObservation, type Suppression } from "./learning-removal.js";

export const PROPOSAL_BOUNDS = Object.freeze({requestBytes:256*1024,draftBytes:128*1024,selected:16,revisions:128,supportFiles:256,supportBytes:1024*1024,totalSupportBytes:8*1024*1024,registrationBytes:128*1024,dossierBytes:512*1024,manifestBytes:16*1024,operations:128,entries:1024,totalBytes:64*1024*1024});
export type ProposalKind="draft"|"dossier"|"manifest";
export interface SelectedRevision {role:AgentRole;recordId:string;sha256:string;scopeDirectory:string;decisionKey:string;use:"current-support"|"historical-context"}
export interface SemanticReview {
  schemaVersion:1;candidateDigest:string;sourceSnapshotDigest:string;
  reviewer:{kind:"assistant"|"user";label:string};reviewedAt:string;decision:"pass"|"needs-revision";
  checks:{privateDetails:"reviewed"|"not-reviewed";generalization:"reviewed"|"not-reviewed";historicalUse:"reviewed"|"not-reviewed";examples:"reviewed"|"not-reviewed";authoritySeparation:"reviewed"|"not-reviewed"};notes:string[];limitations:string[];
}
export interface CoreProposalRequestV1 {
  schemaVersion:1;recordType:"core-proposal-request";operationId:string;projectId:string;checkoutId:string;taskId:string;
  sources:SelectedRevision[];applicabilityContext:{branch:string|null;version:string|null};audience:"thoth-core-maintainers";
  transformation:{version:"core-generalization-v1";author:"assistant"|"user"};draft:FileContent;
  privacy:{profile:"core-proposal-private-v1";disallowedLiterals:{ruleId:string;literal:string}[]};semanticReview:SemanticReview|null;
}
export interface CapabilityPlan {capability:"core-proposals-v1";action:"enable"|"retain";beforeDigest:string;afterDigest:string}
export interface ProposalIssue {code:string;sourceIndex:number|null}
export interface ProposalSources {
  schemaVersion:1;recordType:"core-proposal-sources";
  binding:{projectId:string;checkoutId:string;rootIdentity:string;storageRootIdentity:string};guardDigest:string;capabilitiesDigest:string;
  roleCatalogs:{role:AgentRole;digest:string}[];
  selected:{source:SelectedRevision;lineage:"current"|"superseded"|"conflict"|"invalid-lineage";guidance:"active"|"retired"|"retracted"|"disputed";applicability:"current"|"stale"|"unknown";evidenceBasis:string;provenanceStatus:"matching"|"disputed";lifecycleHeads:{eventId:string;sha256:string}[]}[];
  revisions:{role:AgentRole;recordId:string;sha256:string;scopeDirectory:string;decisionKey:string}[];
  observations:{path:string;expectedSha256:string;actual:RemovalObservation|null;status:"matching"|"changed"|"missing"|"unreadable"}[];
  complete:boolean;issues:ProposalIssue[];
}
export interface MechanicalResult {profile:"core-proposal-private-v1";findings:{code:string;ruleId:string|null;startByte:number|null;endByte:number|null}[];status:"pass"|"blocked"}
export interface ProposalRegistration {
  schemaVersion:1;recordType:"core-proposal-registration";operationKey:string;bindingDigest:string;requestDigest:string;reviewDigest:string;sourceSnapshotDigest:string;capabilityPlan:CapabilityPlan;preparedAt:string;
  roots:{recordToken:string;decisionToken:string;supportTokens:Suppression}[];objects:{kind:ProposalKind;sha256:string;bytes:number}[];
}
export interface ProposalManifest {schemaVersion:1;recordType:"core-proposal-manifest";operationKey:string;requestDigest:string;reviewDigest:string;sourceSnapshotDigest:string;preparedAt:string;objects:{kind:"draft"|"dossier";sha256:string;bytes:number}[];state:"published"}
export type ProposalCandidate=ReturnType<typeof proposalCandidate>;
export interface ProposalDossier {schemaVersion:1;recordType:"core-proposal-dossier";operationKey:string;requestDigest:string;candidateDigest:string;reviewDigest:string;sourceSnapshotDigest:string;sourceSnapshot:ProposalSources;capabilityPlan:CapabilityPlan;candidate:ProposalCandidate;semanticReview:SemanticReview;mechanical:MechanicalResult;limitations:string[];preparedAt:string}

export class ProposalError extends Error {constructor(readonly code:string){super(code);this.name="ProposalError";}}
export function proposalAssert(value:unknown,code:string):asserts value {if(!value)throw new ProposalError(code);}
export function proposalKeys(value:unknown,keys:readonly string[]):asserts value is Record<string,any> {
  proposalAssert(value!==null&&typeof value==="object"&&!Array.isArray(value),"invalid-object");
  proposalAssert(Object.keys(value).sort().join("\0")===[...keys].sort().join("\0"),"invalid-fields");
}
export function proposalText(value:unknown,max:number):asserts value is string {proposalAssert(typeof value==="string"&&value.length>0&&value.length<=max&&value.trim().length>0&&!value.includes("\0"),"invalid-text");}
export function proposalHash(value:unknown):asserts value is string {proposalAssert(typeof value==="string"&&value.length===64&&/^[a-f0-9]+$/.test(value),"invalid-digest");}
export function proposalId(value:unknown):asserts value is string {proposalAssert(typeof value==="string"&&value.length<=96&&/^[a-z0-9][a-z0-9._-]*$/.test(value)&&validateProjectRelativePath(value).valid,"invalid-operation-id");}
function identity(value:unknown):void {proposalAssert(typeof value==="string"&&value.length<=128&&/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)&&value.trim()===value,"invalid-identity");}
function time(value:unknown):void {proposalAssert(typeof value==="string"&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value,"invalid-time");}
export function freezeProposal<T>(value:T):T {if(value&&typeof value==="object"){for(const child of Object.values(value))freezeProposal(child);Object.freeze(value);}return value;}
export const proposalJson=(value:unknown)=>Buffer.from(canonicalJson(value)+"\n");
export const proposalHashRecord=(value:unknown)=>contentOf(proposalJson(value)).sha256;
export const proposalOperationKey=(r:{projectId:string;checkoutId:string;operationId:string})=>digestRecord({domain:"thoth-core-proposal-operation-v1",projectId:r.projectId,checkoutId:r.checkoutId,operationId:r.operationId});

/** Detect duplicate decoded keys before JSON.parse can discard their evidence. */
export function parseProposalJson(bytes:Buffer,limit=PROPOSAL_BOUNDS.requestBytes):unknown {
  proposalAssert(bytes.length<=limit,"object-too-large");
  let text:string;
  try{text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw new ProposalError("invalid-json");}
  let at=0;
  const space=()=>{while(/\s/.test(text[at]??"")&&at<text.length)at++;};
  const string=():string=>{const start=at++;while(at<text.length){const c=text[at++];if(c==='"')return JSON.parse(text.slice(start,at));if(c==='\\')at++;}throw new ProposalError("invalid-json");};
  const value=(depth:number):void=>{
    proposalAssert(depth<=64,"json-depth");space();
    if(text[at]==='"'){string();return;}
    if(text[at]==='{'){at++;space();const keys=new Set<string>();if(text[at]==='}'){at++;return;}for(;;){space();proposalAssert(text[at]==='"',"invalid-json");const key=string();proposalAssert(!keys.has(key),"duplicate-json-key");keys.add(key);space();proposalAssert(text[at++]===':',"invalid-json");value(depth+1);space();const next=text[at++];if(next==='}')return;proposalAssert(next===',',"invalid-json");}}
    if(text[at]==='['){at++;space();if(text[at]===']'){at++;return;}for(;;){value(depth+1);space();const next=text[at++];if(next===']')return;proposalAssert(next===',',"invalid-json");}}
    const start=at;while(at<text.length&&!/[\s,}\]]/.test(text[at]!))at++;proposalAssert(at>start,"invalid-json");
  };
  try{value(0);space();proposalAssert(at===text.length&&!text.includes("\0"),"invalid-json");return JSON.parse(text);}catch(error){if(error instanceof ProposalError)throw error;throw new ProposalError("invalid-json");}
}

export function validateSelectedRevision(source:unknown):asserts source is SelectedRevision {
  proposalKeys(source,["role","recordId","sha256","scopeDirectory","decisionKey","use"]);
  proposalAssert(STORED_AGENT_ROLES.includes(source.role),"invalid-role");proposalId(source.recordId);proposalHash(source.sha256);identity(source.decisionKey);
  proposalAssert(source.scopeDirectory==="."||validateProjectRelativePath(source.scopeDirectory).valid,"invalid-scope");
  proposalAssert(source.use==="current-support"||source.use==="historical-context","invalid-source-use");
}
export function validateSemanticReview(review:unknown):asserts review is SemanticReview {
  proposalKeys(review,["schemaVersion","candidateDigest","sourceSnapshotDigest","reviewer","reviewedAt","decision","checks","notes","limitations"]);
  proposalAssert(review.schemaVersion===1,"unsupported-semantic-review");proposalHash(review.candidateDigest);proposalHash(review.sourceSnapshotDigest);time(review.reviewedAt);
  proposalKeys(review.reviewer,["kind","label"]);proposalAssert(review.reviewer.kind==="assistant"||review.reviewer.kind==="user","invalid-reviewer");proposalText(review.reviewer.label,128);
  proposalAssert(review.decision==="pass"||review.decision==="needs-revision","invalid-review-decision");
  proposalKeys(review.checks,["privateDetails","generalization","historicalUse","examples","authoritySeparation"]);
  for(const check of Object.values(review.checks))proposalAssert(check==="reviewed"||check==="not-reviewed","invalid-review-check");
  for(const list of [review.notes,review.limitations]){proposalAssert(Array.isArray(list)&&list.length<=16,"review-list-bound");for(const item of list)proposalText(item,2048);}
}
export function requireProposalRequest(input:unknown):CoreProposalRequestV1 {
  let r:unknown;try{r=parseProposalJson(Buffer.from(JSON.stringify(input)));}catch(error){if(error instanceof ProposalError)throw error;throw new ProposalError("invalid-request");}
  proposalKeys(r,["schemaVersion","recordType","operationId","projectId","checkoutId","taskId","sources","applicabilityContext","audience","transformation","draft","privacy","semanticReview"]);
  proposalAssert(r.schemaVersion===1&&r.recordType==="core-proposal-request","unsupported-request");proposalId(r.operationId);for(const key of ["projectId","checkoutId","taskId"])identity(r[key]);
  proposalAssert(Array.isArray(r.sources)&&r.sources.length>0&&r.sources.length<=PROPOSAL_BOUNDS.selected,"selected-bound");const selected=new Set<string>();
  for(const source of r.sources){validateSelectedRevision(source);const key=`${source.role}:${source.recordId}`;proposalAssert(!selected.has(key),"duplicate-selection");selected.add(key);}
  proposalKeys(r.applicabilityContext,["branch","version"]);for(const context of Object.values(r.applicabilityContext))if(context!==null)proposalText(context,256);
  proposalAssert(r.audience==="thoth-core-maintainers","unsupported-audience");proposalKeys(r.transformation,["version","author"]);proposalAssert(r.transformation.version==="core-generalization-v1"&&(r.transformation.author==="assistant"||r.transformation.author==="user"),"unsupported-transformation");
  proposalKeys(r.draft,["sha256","contentBase64"]);proposalHash(r.draft.sha256);proposalAssert(typeof r.draft.contentBase64==="string","invalid-draft");
  const bytes=Buffer.from(r.draft.contentBase64,"base64");proposalAssert(bytes.length>0&&bytes.length<=PROPOSAL_BOUNDS.draftBytes&&bytes.toString("base64")===r.draft.contentBase64&&contentOf(bytes).sha256===r.draft.sha256,"invalid-draft");
  try{proposalAssert(!new TextDecoder("utf-8",{fatal:true}).decode(bytes).includes("\0"),"invalid-draft");}catch{throw new ProposalError("invalid-draft");}
  proposalKeys(r.privacy,["profile","disallowedLiterals"]);proposalAssert(r.privacy.profile==="core-proposal-private-v1"&&Array.isArray(r.privacy.disallowedLiterals)&&r.privacy.disallowedLiterals.length<=32,"invalid-privacy-policy");
  const ids=new Set<string>();for(const rule of r.privacy.disallowedLiterals){proposalKeys(rule,["ruleId","literal"]);proposalId(rule.ruleId);proposalText(rule.literal,2048);proposalAssert(!ids.has(rule.ruleId),"duplicate-rule");ids.add(rule.ruleId);}
  if(r.semanticReview!==null)validateSemanticReview(r.semanticReview);
  return freezeProposal(r as unknown as CoreProposalRequestV1);
}
export function proposalCandidate(request:CoreProposalRequestV1) {
  const {draft,privacy,semanticReview:_,...rest}=request;
  return {...rest,draft:{sha256:draft.sha256,bytes:Buffer.from(draft.contentBase64,"base64").length},privacy:{profile:privacy.profile,policyDigest:digestRecord({domain:"thoth-core-proposal-private-policy-v1",profile:privacy.profile,rules:privacy.disallowedLiterals}),ruleIds:privacy.disallowedLiterals.map(rule=>rule.ruleId)}};
}
export function proposalDigests(request:CoreProposalRequestV1) {
  const candidate=proposalCandidate(request),candidateDigest=digestRecord(candidate);
  return {candidate,candidateDigest,requestDigest:digestRecord({candidate,semanticReview:request.semanticReview}),operationKey:proposalOperationKey(request)};
}
export function validateCapabilityPlan(plan:unknown):asserts plan is CapabilityPlan {
  proposalKeys(plan,["capability","action","beforeDigest","afterDigest"]);proposalAssert(plan.capability==="core-proposals-v1"&&(plan.action==="enable"||plan.action==="retain"),"invalid-capability-plan");proposalHash(plan.beforeDigest);proposalHash(plan.afterDigest);proposalAssert(plan.action==="enable"?plan.beforeDigest!==plan.afterDigest:plan.beforeDigest===plan.afterDigest,"invalid-capability-transition");
}
function objects(value:unknown,kinds:readonly ProposalKind[]):void {
  proposalAssert(Array.isArray(value)&&value.length===kinds.length,"invalid-object-membership");
  for(let i=0;i<kinds.length;i++){const object=value[i];proposalKeys(object,["kind","sha256","bytes"]);proposalAssert(object.kind===kinds[i],"invalid-object-order");proposalHash(object.sha256);const bound=object.kind==="draft"?PROPOSAL_BOUNDS.draftBytes:object.kind==="dossier"?PROPOSAL_BOUNDS.dossierBytes:PROPOSAL_BOUNDS.manifestBytes;proposalAssert(Number.isSafeInteger(object.bytes)&&object.bytes>0&&object.bytes<=bound,"invalid-object-size");}
}
export function requireProposalRegistration(value:unknown):ProposalRegistration {
  proposalKeys(value,["schemaVersion","recordType","operationKey","bindingDigest","requestDigest","reviewDigest","sourceSnapshotDigest","capabilityPlan","preparedAt","roots","objects"]);
  proposalAssert(value.schemaVersion===1&&value.recordType==="core-proposal-registration","unsupported-registration");for(const key of ["operationKey","bindingDigest","requestDigest","reviewDigest","sourceSnapshotDigest"])proposalHash(value[key]);time(value.preparedAt);validateCapabilityPlan(value.capabilityPlan);objects(value.objects,["draft","dossier","manifest"]);
  proposalAssert(Array.isArray(value.roots)&&value.roots.length>0&&value.roots.length<=16,"invalid-registration-roots");const seen=new Set<string>();
  for(const root of value.roots){proposalKeys(root,["recordToken","decisionToken","supportTokens"]);proposalHash(root.recordToken);proposalHash(root.decisionToken);proposalAssert(!seen.has(root.recordToken),"duplicate-registration-root");seen.add(root.recordToken);try{requireSuppression(root.supportTokens);}catch{throw new ProposalError("invalid-registration-support");}}
  proposalAssert(proposalJson(value).length<=PROPOSAL_BOUNDS.registrationBytes,"registration-too-large");return value as unknown as ProposalRegistration;
}
export function requireProposalManifest(value:unknown):ProposalManifest {
  proposalKeys(value,["schemaVersion","recordType","operationKey","requestDigest","reviewDigest","sourceSnapshotDigest","preparedAt","objects","state"]);
  proposalAssert(value.schemaVersion===1&&value.recordType==="core-proposal-manifest"&&value.state==="published","unsupported-manifest");for(const key of ["operationKey","requestDigest","reviewDigest","sourceSnapshotDigest"])proposalHash(value[key]);time(value.preparedAt);objects(value.objects,["draft","dossier"]);proposalAssert(proposalJson(value).length<=PROPOSAL_BOUNDS.manifestBytes,"manifest-too-large");return value as unknown as ProposalManifest;
}
function validateObservation(value:unknown):void {
  if(value===null)return;
  proposalKeys(value,["identity","sha256","securitySha256","attributes"]);
  proposalAssert(typeof value.identity==="string"&&value.identity.length===56&&/^windows:[a-f0-9]+$/.test(value.identity),"invalid-object-identity");proposalHash(value.sha256);proposalHash(value.securitySha256);proposalAssert(Number.isSafeInteger(value.attributes)&&value.attributes>=0&&value.attributes<=4294967295,"invalid-object-attributes");
}
export function requireProposalSources(value:unknown):ProposalSources {
  proposalKeys(value,["schemaVersion","recordType","binding","guardDigest","capabilitiesDigest","roleCatalogs","selected","revisions","observations","complete","issues"]);
  proposalAssert(value.schemaVersion===1&&value.recordType==="core-proposal-sources"&&typeof value.complete==="boolean","invalid-source-snapshot");
  proposalKeys(value.binding,["projectId","checkoutId","rootIdentity","storageRootIdentity"]);identity(value.binding.projectId);identity(value.binding.checkoutId);
  for(const key of ["rootIdentity","storageRootIdentity"])proposalAssert(typeof value.binding[key]==="string"&&value.binding[key].length===56&&/^windows:[a-f0-9]+$/.test(value.binding[key]),"invalid-source-binding");
  proposalHash(value.guardDigest);proposalHash(value.capabilitiesDigest);
  proposalAssert(Array.isArray(value.roleCatalogs)&&value.roleCatalogs.length>0&&value.roleCatalogs.length<=STORED_AGENT_ROLES.length,"invalid-role-catalog");const roles=new Set<string>();
  for(const entry of value.roleCatalogs){proposalKeys(entry,["role","digest"]);proposalAssert(STORED_AGENT_ROLES.includes(entry.role)&&!roles.has(entry.role),"invalid-role-catalog");roles.add(entry.role);proposalHash(entry.digest);}
  proposalAssert(Array.isArray(value.selected)&&value.selected.length>0&&value.selected.length<=16,"invalid-selected-snapshot");const selected=new Set<string>();
  for(const item of value.selected){
    proposalKeys(item,["source","lineage","guidance","applicability","evidenceBasis","provenanceStatus","lifecycleHeads"]);validateSelectedRevision(item.source);
    const key=`${item.source.role}:${item.source.recordId}`;proposalAssert(!selected.has(key)&&roles.has(item.source.role),"invalid-selected-membership");selected.add(key);
    for(const [field,allowed] of [["lineage",["current","superseded","conflict","invalid-lineage"]],["guidance",["active","retired","retracted","disputed"]],["applicability",["current","stale","unknown"]],["evidenceBasis",["direct-user","delegated-context","source-inspection","execution","inference","external-research"]],["provenanceStatus",["matching","disputed"]]] as const)proposalAssert(typeof item[field]==="string"&&(allowed as readonly string[]).includes(item[field]),"invalid-source-state");
    proposalAssert(Array.isArray(item.lifecycleHeads)&&item.lifecycleHeads.length<=200,"invalid-lifecycle-heads");const heads=new Set<string>();for(const head of item.lifecycleHeads){proposalKeys(head,["eventId","sha256"]);proposalId(head.eventId);proposalHash(head.sha256);proposalAssert(!heads.has(head.eventId),"duplicate-head");heads.add(head.eventId);}
  }
  proposalAssert(Array.isArray(value.revisions)&&value.revisions.length<=128,"invalid-revision-membership");const revisions=new Set<string>();for(const revision of value.revisions){proposalKeys(revision,["role","recordId","sha256","scopeDirectory","decisionKey"]);validateSelectedRevision({...revision,use:"current-support"});const key=`${revision.role}:${revision.recordId}`;proposalAssert(!revisions.has(key),"duplicate-revision");revisions.add(key);}
  proposalAssert(Array.isArray(value.observations)&&value.observations.length<=256,"invalid-support-membership");const observations=new Set<string>();
  for(const item of value.observations){proposalKeys(item,["path","expectedSha256","actual","status"]);proposalAssert(typeof item.path==="string"&&validateProjectRelativePath(item.path).valid,"invalid-source-path");proposalHash(item.expectedSha256);validateObservation(item.actual);proposalAssert(["matching","changed","missing","unreadable"].includes(item.status),"invalid-source-observation");const key=`${item.path}\0${item.expectedSha256}`;proposalAssert(!observations.has(key),"duplicate-source-observation");observations.add(key);if(item.status==="matching")proposalAssert(item.actual?.sha256===item.expectedSha256,"invalid-matching-observation");if(item.status==="missing")proposalAssert(item.actual===null,"invalid-missing-observation");}
  proposalAssert(Array.isArray(value.issues)&&value.issues.length<=1024,"invalid-source-issues");for(const issue of value.issues){proposalKeys(issue,["code","sourceIndex"]);proposalId(issue.code);proposalAssert(issue.sourceIndex===null||Number.isSafeInteger(issue.sourceIndex)&&issue.sourceIndex>=0&&issue.sourceIndex<16,"invalid-source-issue");}
  proposalAssert(!value.complete||value.issues.length===0,"inconsistent-source-completeness");return value as unknown as ProposalSources;
}
export function requireProposalDossier(value:unknown,draft:Buffer):ProposalDossier {
  proposalKeys(value,["schemaVersion","recordType","operationKey","requestDigest","candidateDigest","reviewDigest","sourceSnapshotDigest","sourceSnapshot","capabilityPlan","candidate","semanticReview","mechanical","limitations","preparedAt"]);
  proposalAssert(value.schemaVersion===1&&value.recordType==="core-proposal-dossier","unsupported-dossier");for(const key of ["operationKey","requestDigest","candidateDigest","reviewDigest","sourceSnapshotDigest"])proposalHash(value[key]);time(value.preparedAt);validateCapabilityPlan(value.capabilityPlan);validateSemanticReview(value.semanticReview);requireProposalSources(value.sourceSnapshot);
  const c=value.candidate;proposalKeys(c,["schemaVersion","recordType","operationId","projectId","checkoutId","taskId","sources","applicabilityContext","audience","transformation","draft","privacy"]);proposalKeys(c.draft,["sha256","bytes"]);proposalKeys(c.privacy,["profile","policyDigest","ruleIds"]);proposalHash(c.privacy.policyDigest);proposalAssert(Array.isArray(c.privacy.ruleIds)&&c.privacy.ruleIds.length<=32&&new Set(c.privacy.ruleIds).size===c.privacy.ruleIds.length,"invalid-rule-identifiers");for(const id of c.privacy.ruleIds)proposalId(id);
  requireProposalRequest({...c,draft:contentOf(draft),privacy:{profile:c.privacy.profile,disallowedLiterals:[]},semanticReview:value.semanticReview});
  proposalAssert(c.draft.sha256===contentOf(draft).sha256&&c.draft.bytes===draft.length&&value.operationKey===proposalOperationKey({projectId:c.projectId,checkoutId:c.checkoutId,operationId:c.operationId})&&value.candidateDigest===digestRecord(c)&&value.requestDigest===digestRecord({candidate:c,semanticReview:value.semanticReview})&&value.sourceSnapshotDigest===digestRecord(value.sourceSnapshot),"misbound-dossier");
  proposalAssert(value.semanticReview.candidateDigest===value.candidateDigest&&value.semanticReview.sourceSnapshotDigest===value.sourceSnapshotDigest&&value.semanticReview.decision==="pass"&&Object.values(value.semanticReview.checks).every(check=>check==="reviewed"),"unreviewed-dossier");
  proposalKeys(value.mechanical,["profile","findings","status"]);proposalAssert(value.mechanical.profile==="core-proposal-private-v1"&&value.mechanical.status==="pass"&&Array.isArray(value.mechanical.findings)&&value.mechanical.findings.length===0,"blocked-dossier");
  proposalAssert(Array.isArray(value.limitations)&&value.limitations.length<=64,"invalid-dossier-limitations");for(const limitation of value.limitations)proposalText(limitation,4096);
  proposalAssert(value.sourceSnapshot.complete&&value.sourceSnapshot.binding.projectId===c.projectId&&value.sourceSnapshot.binding.checkoutId===c.checkoutId&&canonicalJson(value.sourceSnapshot.selected.map((entry:ProposalSources["selected"][number])=>entry.source))===canonicalJson(c.sources),"misbound-dossier-sources");
  proposalAssert(value.reviewDigest===digestRecord({requestDigest:value.requestDigest,sourceSnapshot:value.sourceSnapshot,capabilityPlan:value.capabilityPlan,mechanical:value.mechanical,semanticReview:value.semanticReview,limitations:value.limitations}),"invalid-dossier-review-digest");
  proposalAssert(proposalJson(value).length<=PROPOSAL_BOUNDS.dossierBytes,"dossier-too-large");return value as unknown as ProposalDossier;
}
