import { posix, win32 } from "node:path";
import {
  AGENT_ROLES, DOCUMENT_OWNERS, DOCUMENT_TOPICS, validateEvidenceReference, validateProjectRelativePath, validateSourceReference,
  type AgentRole, type CapabilityObservationV1, type DocumentTopic, type EvidenceReferenceV1, type SourceReferenceV1,
  type ValidationIssue, type ValidationResult,
} from "./index.js";
import { validateDiscoveryReport } from "./discovery.js";
import { canonicalJson, digestRecord } from "./reconciliation.js";

export const SETUP_BOUNDS=Object.freeze({recordBytes:4*1024*1024,requestBytes:8*1024*1024,answerBytes:256*1024,evidence:256,claims:256,questions:64,conflicts:64,answers:256,files:100,bindings:128,workflows:32,dependencies:128});

export interface SetupDependency {path:string;sha256:string|null}
export interface InterviewAnswerV1 {
  schemaVersion:1;recordType:"interview-answer";answerId:string;projectId:string;scopeDirectory:string;
  decisionKey:string;answeredAt:string;answer:string;evidence:EvidenceReferenceV1;
  /** Null SHA means an explicitly observed absent path, not an inventory omission. */
  dependencies:SetupDependency[];supersedesAnswerId:string|null;
}
/** Captured input keeps a real capture time and an explicitly nullable original
 * answer time. Runtime must read and validate the referenced typed input capture. */
export interface InterviewAnswerV2 {
  schemaVersion:2;recordType:"interview-answer";answerId:string;projectId:string;scopeDirectory:string;
  decisionKey:string;capturedAt:string;answeredAt:string|null;answer:string;
  source:Extract<SourceReferenceV1,{kind:"project-file"}>;
  dependencies:SetupDependency[];supersedesAnswerId:string|null;
}
export type InterviewAnswer=InterviewAnswerV1|InterviewAnswerV2;
export interface SetupClaim {
  id:string;decisionKey:string;classification:"observed"|"inferred"|"confirmed";summary:string;
  confidence:"low"|"medium"|"high";evidenceIds:string[];
}
export interface SetupConflict {id:string;decisionKey:string;claimIds:string[];reason:string;resolutionClaimId:string|null}
export interface SetupQuestion {id:string;decisionKey:string;prompt:string;reason:string;priority:number;options:string[];claimIds:string[]}
export interface SetupAuthority {
  topic:DocumentTopic;owner:AgentRole;decisionKey:string;choice:"reuse"|"create"|"not-applicable"|"unresolved";
  path:string|null;claimIds:string[];reason:string;
}
export interface SetupRole {role:AgentRole;status:"selected"|"not-needed"|"unresolved";claimIds:string[];reason:string}
export interface SetupProvider {
  id:string;kind:"skill"|"tool"|"host"|"thoth-procedure";name:string;source:SourceReferenceV1;version:string|null;
  applicability:"applicable"|"not-applicable"|"unknown";compatibility:"compatible"|"incompatible"|"unknown";
  availability:CapabilityObservationV1["availability"];configuration:CapabilityObservationV1["configuration"];
  exercise:CapabilityObservationV1["exercise"];evidenceIds:string[];
}
export interface SetupBinding {
  role:AgentRole;capabilityId:string;required:boolean;provider:SetupProvider|null;fallback:SetupProvider|null;
  fallbackLimitations:string|null;reason:string;
}
export interface SetupWorkflow {
  action:string;owner:"thoth"|"existing"|"disabled"|"unresolved";providerId:string|null;
  thothAutomaticTrigger:boolean;claimIds:string[];reason:string;
}
export interface SetupFile {
  path:string;kind:"document"|"skill"|"agent"|"adapter"|"record"|"procedure";
  action:"preserve"|"propose-create"|"propose-merge"|"omit";ownership:"managed"|"project"|"mixed";
  sourceState:"existing"|"absent"|"unverified";sourceHash:string|null;reason:string;
}
export interface SetupAssessmentV1 {
  schemaVersion:1;recordType:"setup-assessment";assessmentId:string;projectId:string;scopeDirectory:string;
  projectRoot:string;inventoryDigest:string;recordedAt:string;evidence:EvidenceReferenceV1[];claims:SetupClaim[];
  conflicts:SetupConflict[];reviewedAnswers:{answerId:string;sha256:string}[];questions:SetupQuestion[];
  authorities:SetupAuthority[];roles:SetupRole[];bindings:SetupBinding[];workflows:SetupWorkflow[];files:SetupFile[];
  limitations:string[];
}
export interface SetupAnswerState {
  answerId:string;decisionKey:string;status:"current"|"awaiting-review"|"stale"|"superseded"|"out-of-scope";reason:string;
}
export interface SetupProposalV1 {
  schemaVersion:1;recordType:"setup-proposal";projectId:string;scopeDirectory:string;projectRoot:string;
  inventoryDigest:string;assessmentDigest:string;recordedAt:string;
  /** Ready describes a resolved reviewable proposal, never authorization or installation. */
  status:"needs-assessment"|"needs-answer"|"needs-review"|"blocked"|"ready";pendingQuestion:SetupQuestion|null;
  answerStates:SetupAnswerState[];authorities:SetupAuthority[];roles:SetupRole[];bindings:SetupBinding[];
  workflows:SetupWorkflow[];files:SetupFile[];issues:{code:string;decisionKey:string|null;message:string}[];
  limitations:string[];applied:false;
}
export interface SetupRequestV1 {schemaVersion:1;recordType:"setup-request";assessment:SetupAssessmentV1;answers:InterviewAnswer[]}

/** Fingerprint the validated meaningful inventory. Refresh assessments after material
 * inventory changes; reuse answers separately through their explicit dependencies. */
export function digestDiscoveryInventory(input:unknown):string {
  const checked=validateDiscoveryReport(input);
  if(!checked.valid)throw new TypeError("Cannot fingerprint an invalid discovery inventory.");
  const {recordedAt:_recordedAt,...meaningful}=checked.value;
  return digestRecord(meaningful);
}

export function validateInterviewAnswer(input:unknown):ValidationResult<InterviewAnswer> {return validateAnswer(input);}
export function validateSetupAssessment(input:unknown):ValidationResult<SetupAssessmentV1> {return validateAssessment(input);}
export function validateSetupProposal(input:unknown):ValidationResult<SetupProposalV1> {return validateProposal(input);}
export function validateSetupRequest(input:unknown):ValidationResult<SetupRequestV1> {return validateRequest(input);}
/** Bind the reviewed proposal content without churning generated artifacts when
 * the producer refreshes its report time. Source and assessment identity remain
 * part of the digest; the original report retains recordedAt as evidence. */
export function digestSetupProposal(input:unknown):string {
  const checked=validateSetupProposal(input);
  if(!checked.valid)throw new TypeError("Cannot fingerprint an invalid setup proposal.");
  const {recordedAt:_recordedAt,...meaningful}=checked.value;
  return digestRecord(meaningful);
}
export function digestInterviewAnswer(input:unknown):string {
  const checked=validateInterviewAnswer(input);
  if(!checked.valid)throw new TypeError("Cannot fingerprint an invalid interview answer.");
  return digestRecord(checked.value);
}

// Validators below preserve plain immutable data; they cannot authenticate source
// statements, infer semantic conflicts, or authorize changes to a target project.
class Check {
  readonly issues:ValidationIssue[]=[];
  readonly data:unknown;
  private readonly spellings=new Map<string,string>();
  constructor(input:unknown,maxBytes:number) {
    try {const json=canonicalJson(input);if(Buffer.byteLength(json)>maxBytes)throw new Error();this.data=JSON.parse(json);}
    catch {this.issue("",`Expected plain JSON data within the ${maxBytes}-byte record limit.`);}
  }
  issue(path:string,message:string):void {if(this.issues.length<128)this.issues.push({path,message});}
  object(value:unknown,keys:string[],at:string):Record<string,unknown>|null {
    if(!value||typeof value!=="object"||Array.isArray(value)){this.issue(at,"Expected an object.");return null;}
    const actual=Object.keys(value);
    if(actual.length!==keys.length||actual.some(key=>!keys.includes(key))){this.issue(at,"Missing or unknown fields.");return null;}
    return value as Record<string,unknown>;
  }
  text(value:unknown,at:string,max=4000):value is string {
    if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)){this.issue(at,`Expected nonblank text of at most ${max} characters without unsafe controls.`);return false;}return true;
  }
  id(value:unknown,at:string):value is string {
    if(typeof value!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)){this.issue(at,"Expected a bounded stable identifier.");return false;}return true;
  }
  choice(value:unknown,allowed:readonly unknown[],at:string):boolean {if(!allowed.includes(value)){this.issue(at,"Unsupported value.");return false;}return true;}
  hash(value:unknown,at:string):boolean {if(typeof value!=="string"||!/^[a-f0-9]{64}$/u.test(value)){this.issue(at,"Expected a lowercase SHA-256 digest.");return false;}return true;}
  array(value:unknown,max:number,at:string,min=0):unknown[]|null {if(!Array.isArray(value)||value.length<min||value.length>max){this.issue(at,`Expected ${min} to ${max} entries.`);return null;}return value;}
  texts(value:unknown,max:number,at:string,min=0):void {this.array(value,max,at,min)?.forEach((item,index)=>this.text(item,`${at}/${index}`));}
  timestamp(value:unknown,at:string):void {
    if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value)this.issue(at,"Expected a UTC ISO timestamp including milliseconds.");
  }
  path(value:unknown,at:string,directory=false):value is string {
    if(directory&&value===".")return true;
    const checked=validateProjectRelativePath(value);
    if(!checked.valid){this.issue(at,"Expected a normalized project-relative path.");return false;}
    const parts=checked.value.split("/");
    for(let i=1;i<=parts.length;i++){
      const prefix=parts.slice(0,i).join("/"),key=prefix.toLowerCase(),prior=this.spellings.get(key);
      if(prior!==undefined&&prior!==prefix){this.issue(at,"Case-variant path conflicts with another record path.");return false;}this.spellings.set(key,prefix);
    }
    return true;
  }
  root(value:unknown,at:string):void {
    if(typeof value!=="string"||!value||value.length>32767||/[\u0000-\u001f\u007f-\u009f]/u.test(value)){this.issue(at,"Expected a canonical absolute root path.");return;}
    const syntax=value.startsWith("/")?posix:win32;
    if(!syntax.isAbsolute(value)||syntax.normalize(value)!==value||value!==syntax.parse(value).root&&value.endsWith(syntax.sep)||syntax===win32&&(!/^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)/u.test(value)||value.includes("/")||/^\\\\[?.]\\/u.test(value)))this.issue(at,"Expected a canonical native Windows or POSIX root.");
    if(syntax===win32&&value.replace(/^[A-Za-z]:\\/u,"").split("\\").filter(Boolean).some(segment=>/[<>:"|?*]/u.test(segment)||/[. ]$/u.test(segment)||/^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/iu.test(segment)))this.issue(at,"Windows roots cannot contain aliases, streams, or device names.");
  }
  references(value:unknown,at:string,known:Set<string>|null,min=0,max=128):string[] {
    const seen=new Set<string>();
    this.array(value,max,at,min)?.forEach((id,index)=>{
      if(!this.id(id,`${at}/${index}`))return;
      if(seen.has(id))this.issue(`${at}/${index}`,"Duplicate reference.");seen.add(id);
      if(known&&!known.has(id))this.issue(`${at}/${index}`,"Reference does not resolve in this assessment.");
    });return [...seen];
  }
  result<T>():ValidationResult<T> {
    if(this.issues.length)return {valid:false,issues:this.issues};
    const freeze=(value:unknown):void=>{if(value&&typeof value==="object"){for(const child of Object.values(value))freeze(child);Object.freeze(value);}};freeze(this.data);
    return {valid:true,value:this.data as T};
  }
}

function header(c:Check,r:Record<string,unknown>,kind:string):void {c.choice(r.schemaVersion,[1],"/schemaVersion");c.choice(r.recordType,[kind],"/recordType");}
function scope(c:Check,r:Record<string,unknown>):void {c.id(r.projectId,"/projectId");c.path(r.scopeDirectory,"/scopeDirectory",true);}
function unique(c:Check,seen:Set<string>,value:unknown,at:string):void {if(c.id(value,at)){if(seen.has(value))c.issue(at,"Duplicate identifier.");seen.add(value);}}
function source(c:Check,value:unknown,at:string):void {
  const checked=validateSourceReference(value);
  if(!checked.valid){c.issue(at,"Expected a valid source reference.");return;}
  if(checked.value.kind==="project-file")c.path(checked.value.path,`${at}/path`);
}
function evidence(c:Check,value:unknown,at:string):EvidenceReferenceV1|null {
  const checked=validateEvidenceReference(value);
  if(!checked.valid){c.issue(at,"Expected a valid evidence reference.");return null;}
  source(c,checked.value.source,`${at}/source`);return checked.value;
}
function userStatement(item:EvidenceReferenceV1):boolean {return item.kind==="user-statement"&&item.source.kind==="host-event";}
/** A project-file user statement is only a captured-input candidate. Its typed
 * contents, direct-user origin, decision key, and live hash need runtime checks. */
function candidateUserStatement(item:EvidenceReferenceV1):boolean {return item.kind==="user-statement"&&(item.source.kind==="host-event"||item.source.kind==="project-file");}
function dependencies(c:Check,value:unknown,at:string):void {
  const seen=new Set<string>();
  c.array(value,SETUP_BOUNDS.dependencies,at)?.forEach((entry,index)=>{
    const path=`${at}/${index}`,r=c.object(entry,["path","sha256"],path);if(!r)return;
    if(c.path(r.path,`${path}/path`)){if(seen.has(r.path))c.issue(`${path}/path`,"Duplicate dependency path.");seen.add(r.path);}
    if(r.sha256!==null)c.hash(r.sha256,`${path}/sha256`);
  });
}
function question(c:Check,value:unknown,at:string,claims:Set<string>|null):SetupQuestion|null {
  const r=c.object(value,["id","decisionKey","prompt","reason","priority","options","claimIds"],at);if(!r)return null;
  c.id(r.id,`${at}/id`);c.id(r.decisionKey,`${at}/decisionKey`);c.text(r.prompt,`${at}/prompt`);c.text(r.reason,`${at}/reason`);
  if(!Number.isSafeInteger(r.priority)||(r.priority as number)<0||(r.priority as number)>1000000)c.issue(`${at}/priority`,"Expected a nonnegative bounded integer priority.");
  const options=c.array(r.options,3,`${at}/options`);if(options){const seen=new Set<string>();options.forEach((option,index)=>{if(c.text(option,`${at}/options/${index}`,512)){if(seen.has(option))c.issue(`${at}/options/${index}`,"Duplicate question option.");seen.add(option);}});}
  c.references(r.claimIds,`${at}/claimIds`,claims);return r as unknown as SetupQuestion;
}
interface SelectionContext {claims:Set<string>|null;evidence:Map<string,EvidenceReferenceV1>|null}
function selections(c:Check,r:Record<string,unknown>,context:SelectionContext):void {
  const topics=new Set<string>();
  c.array(r.authorities,15,"/authorities",15)?.forEach((entry,index)=>{
    const at=`/authorities/${index}`,item=c.object(entry,["topic","owner","decisionKey","choice","path","claimIds","reason"],at);if(!item)return;
    unique(c,topics,item.topic,`${at}/topic`);
    if(c.choice(item.topic,DOCUMENT_TOPICS,`${at}/topic`))c.choice(item.owner,[DOCUMENT_OWNERS[item.topic as DocumentTopic]],`${at}/owner`);
    c.id(item.decisionKey,`${at}/decisionKey`);c.choice(item.choice,["reuse","create","not-applicable","unresolved"],`${at}/choice`);
    if(item.choice==="reuse"||item.choice==="create")c.path(item.path,`${at}/path`);else c.choice(item.path,[null],`${at}/path`);
    c.references(item.claimIds,`${at}/claimIds`,context.claims,item.choice==="unresolved"?0:1);c.text(item.reason,`${at}/reason`);
  });
  const roles=new Set<string>();
  // Earlier reviewed requests lack Sage. Preserve their bytes and require every original role.
  c.array(r.roles,AGENT_ROLES.length,"/roles",AGENT_ROLES.length-1)?.forEach((entry,index)=>{
    const at=`/roles/${index}`,item=c.object(entry,["role","status","claimIds","reason"],at);if(!item)return;
    unique(c,roles,item.role,`${at}/role`);c.choice(item.role,AGENT_ROLES,`${at}/role`);c.choice(item.status,["selected","not-needed","unresolved"],`${at}/status`);
    c.references(item.claimIds,`${at}/claimIds`,context.claims,item.status==="selected"?1:0);c.text(item.reason,`${at}/reason`);
  });
  if(AGENT_ROLES.some(role=>role!=="sage"&&!roles.has(role)))c.issue("/roles","Missing an established project responsibility.");
  const providers=new Map<string,SetupProvider>();
  const provider=(value:unknown,at:string):void=>{
    if(value===null)return;
    const item=c.object(value,["id","kind","name","source","version","applicability","compatibility","availability","configuration","exercise","evidenceIds"],at);if(!item)return;
    const idValid=c.id(item.id,`${at}/id`);c.choice(item.kind,["skill","tool","host","thoth-procedure"],`${at}/kind`);c.text(item.name,`${at}/name`,256);source(c,item.source,`${at}/source`);
    if(item.version!==null)c.text(item.version,`${at}/version`,256);
    c.choice(item.applicability,["applicable","not-applicable","unknown"],`${at}/applicability`);c.choice(item.compatibility,["compatible","incompatible","unknown"],`${at}/compatibility`);
    c.choice(item.availability,["available","unavailable","unknown"],`${at}/availability`);c.choice(item.configuration,["configured","not-configured","not-required","unknown"],`${at}/configuration`);c.choice(item.exercise,["passed","failed","not-run"],`${at}/exercise`);
    const asserted=item.availability!=="unknown"||item.configuration!=="unknown"||item.exercise!=="not-run"||item.compatibility!=="unknown"||item.applicability!=="unknown"||item.version!==null;
    const ids=c.references(item.evidenceIds,`${at}/evidenceIds`,context.evidence?new Set(context.evidence.keys()):null,asserted?1:0);
    const inspected=item.availability!=="unknown"||item.configuration!=="unknown"||item.compatibility!=="unknown"||item.version!==null;
    if(context.evidence&&inspected&&!ids.some(id=>{const entry=context.evidence!.get(id);return entry?.kind==="inspection"||entry?.kind==="execution";}))c.issue(`${at}/evidenceIds`,"Provider availability, configuration, compatibility, and version claims require inspection or execution evidence, not a user preference alone.");
    if(context.evidence&&item.exercise!=="not-run"&&!ids.some(id=>{const entry=context.evidence!.get(id);return entry?.kind==="execution"&&entry.outcome===item.exercise;}))c.issue(`${at}/evidenceIds`,"Exercise results require matching execution evidence.");
    if(idValid){const prior=providers.get(item.id as string);if(prior&&canonicalJson(prior)!==canonicalJson(item))c.issue(`${at}/id`,"One provider ID cannot describe conflicting provider records.");else providers.set(item.id as string,item as unknown as SetupProvider);}
  };
  const bindings=new Set<string>();
  c.array(r.bindings,SETUP_BOUNDS.bindings,"/bindings")?.forEach((entry,index)=>{
    const at=`/bindings/${index}`,item=c.object(entry,["role","capabilityId","required","provider","fallback","fallbackLimitations","reason"],at);if(!item)return;
    c.choice(item.role,AGENT_ROLES,`${at}/role`);c.id(item.capabilityId,`${at}/capabilityId`);c.choice(item.required,[true,false],`${at}/required`);
    const key=canonicalJson([item.role,item.capabilityId]);if(bindings.has(key))c.issue(at,"Duplicate role capability binding.");bindings.add(key);
    provider(item.provider,`${at}/provider`);provider(item.fallback,`${at}/fallback`);
    if(item.fallbackLimitations!==null)c.text(item.fallbackLimitations,`${at}/fallbackLimitations`);c.text(item.reason,`${at}/reason`);
  });
  const actions=new Set<string>();
  c.array(r.workflows,SETUP_BOUNDS.workflows,"/workflows")?.forEach((entry,index)=>{
    const at=`/workflows/${index}`,item=c.object(entry,["action","owner","providerId","thothAutomaticTrigger","claimIds","reason"],at);if(!item)return;
    unique(c,actions,item.action,`${at}/action`);c.choice(item.owner,["thoth","existing","disabled","unresolved"],`${at}/owner`);c.choice(item.thothAutomaticTrigger,item.owner==="thoth"?[true,false]:[false],`${at}/thothAutomaticTrigger`);
    if(item.owner==="existing"&&item.providerId===null)c.issue(`${at}/providerId`,"An existing workflow owner requires its provider identity.");
    if(item.providerId!==null){if(c.id(item.providerId,`${at}/providerId`)&&!providers.has(item.providerId))c.issue(`${at}/providerId`,"Workflow provider does not resolve to a declared binding.");}
    c.references(item.claimIds,`${at}/claimIds`,context.claims,item.owner==="unresolved"?0:1);c.text(item.reason,`${at}/reason`);
  });
  const files=new Set<string>();
  c.array(r.files,SETUP_BOUNDS.files,"/files")?.forEach((entry,index)=>{
    const at=`/files/${index}`,item=c.object(entry,["path","kind","action","ownership","sourceState","sourceHash","reason"],at);if(!item)return;
    if(c.path(item.path,`${at}/path`)){if(files.has(item.path))c.issue(`${at}/path`,"Duplicate file intent.");files.add(item.path);}
    c.choice(item.kind,["document","skill","agent","adapter","record","procedure"],`${at}/kind`);c.choice(item.action,["preserve","propose-create","propose-merge","omit"],`${at}/action`);c.choice(item.ownership,["managed","project","mixed"],`${at}/ownership`);c.choice(item.sourceState,["existing","absent","unverified"],`${at}/sourceState`);
    if(item.sourceState==="existing")c.hash(item.sourceHash,`${at}/sourceHash`);else c.choice(item.sourceHash,[null],`${at}/sourceHash`);
    if(item.action==="preserve"||item.action==="propose-merge")c.choice(item.sourceState,["existing"],`${at}/sourceState`);
    if(item.action==="propose-merge")c.choice(item.ownership,["mixed"],`${at}/ownership`);
    if(item.action==="propose-create"&&item.sourceState==="existing")c.issue(`${at}/action`,"Creation cannot overwrite an observed existing file.");
    c.text(item.reason,`${at}/reason`);
  });
  for(const path of files)if([...files].some(other=>other.startsWith(`${path}/`)))c.issue("/files","A file intent cannot also be a parent directory.");
}

function validateAnswer(input:unknown):ValidationResult<InterviewAnswer> {
  const c=new Check(input,SETUP_BOUNDS.answerBytes);
  const version=c.data&&typeof c.data==="object"&&!Array.isArray(c.data)?(c.data as Record<string,unknown>).schemaVersion:null;
  const keys=version===2?["schemaVersion","recordType","answerId","projectId","scopeDirectory","decisionKey","capturedAt","answeredAt","answer","source","dependencies","supersedesAnswerId"]:["schemaVersion","recordType","answerId","projectId","scopeDirectory","decisionKey","answeredAt","answer","evidence","dependencies","supersedesAnswerId"];
  const r=c.object(c.data,keys,"");
  if(r){
    c.choice(r.schemaVersion,[version===2?2:1],"/schemaVersion");c.choice(r.recordType,["interview-answer"],"/recordType");scope(c,r);c.id(r.answerId,"/answerId");c.id(r.decisionKey,"/decisionKey");c.text(r.answer,"/answer",16384);
    if(version===2){
      c.timestamp(r.capturedAt,"/capturedAt");if(r.answeredAt!==null)c.timestamp(r.answeredAt,"/answeredAt");
      const reference=validateSourceReference(r.source);
      if(!reference.valid||reference.value.kind!=="project-file")c.issue("/source","Captured input requires the exact typed capture's project-file path and SHA-256 hash.");
      else c.path(reference.value.path,"/source/path");
    }else{
      c.timestamp(r.answeredAt,"/answeredAt");
      const item=evidence(c,r.evidence,"/evidence");if(item&&!userStatement(item))c.issue("/evidence","A legacy interview answer requires an identified host user-statement event.");
    }
    dependencies(c,r.dependencies,"/dependencies");
    if(r.supersedesAnswerId!==null){c.id(r.supersedesAnswerId,"/supersedesAnswerId");if(r.supersedesAnswerId===r.answerId)c.issue("/supersedesAnswerId","An answer cannot supersede itself.");}
  }
  return c.result<InterviewAnswer>();
}
function validateAssessment(input:unknown):ValidationResult<SetupAssessmentV1> {
  const c=new Check(input,SETUP_BOUNDS.recordBytes),r=c.object(c.data,["schemaVersion","recordType","assessmentId","projectId","scopeDirectory","projectRoot","inventoryDigest","recordedAt","evidence","claims","conflicts","reviewedAnswers","questions","authorities","roles","bindings","workflows","files","limitations"],"");
  if(r){
    header(c,r,"setup-assessment");scope(c,r);c.id(r.assessmentId,"/assessmentId");c.root(r.projectRoot,"/projectRoot");c.hash(r.inventoryDigest,"/inventoryDigest");c.timestamp(r.recordedAt,"/recordedAt");
    const evidenceMap=new Map<string,EvidenceReferenceV1>();
    c.array(r.evidence,SETUP_BOUNDS.evidence,"/evidence")?.forEach((entry,index)=>{const item=evidence(c,entry,`/evidence/${index}`);if(item){if(evidenceMap.has(item.evidenceId))c.issue(`/evidence/${index}/evidenceId`,"Duplicate evidence ID.");evidenceMap.set(item.evidenceId,item);}});
    const evidenceIds=new Set(evidenceMap.keys()),claims=new Map<string,SetupClaim>();
    c.array(r.claims,SETUP_BOUNDS.claims,"/claims")?.forEach((entry,index)=>{
      const at=`/claims/${index}`,item=c.object(entry,["id","decisionKey","classification","summary","confidence","evidenceIds"],at);if(!item)return;
      const idValid=c.id(item.id,`${at}/id`);c.id(item.decisionKey,`${at}/decisionKey`);c.choice(item.classification,["observed","inferred","confirmed"],`${at}/classification`);c.text(item.summary,`${at}/summary`);c.choice(item.confidence,["low","medium","high"],`${at}/confidence`);
      const refs=c.references(item.evidenceIds,`${at}/evidenceIds`,evidenceIds,1);
      if(item.classification==="confirmed"&&!refs.some(id=>{const entry=evidenceMap.get(id);return entry!==undefined&&candidateUserStatement(entry);}))c.issue(`${at}/evidenceIds`,"Confirmed decisions require a native user statement or a typed input-capture candidate requiring live verification.");
      if(idValid){if(claims.has(item.id as string))c.issue(`${at}/id`,"Duplicate claim ID.");claims.set(item.id as string,item as unknown as SetupClaim);}
    });
    const claimIds=new Set(claims.keys()),conflicts=new Set<string>();
    c.array(r.conflicts,SETUP_BOUNDS.conflicts,"/conflicts")?.forEach((entry,index)=>{
      const at=`/conflicts/${index}`,item=c.object(entry,["id","decisionKey","claimIds","reason","resolutionClaimId"],at);if(!item)return;
      unique(c,conflicts,item.id,`${at}/id`);c.id(item.decisionKey,`${at}/decisionKey`);c.text(item.reason,`${at}/reason`);const refs=c.references(item.claimIds,`${at}/claimIds`,claimIds,2);
      if(new Set(refs.map(id=>claims.get(id)?.summary)).size<2)c.issue(`${at}/claimIds`,"A conflict requires distinct source-backed claims, not repeated filenames or identical statements.");
      if(item.resolutionClaimId!==null&&c.id(item.resolutionClaimId,`${at}/resolutionClaimId`)&&!claims.has(item.resolutionClaimId))c.issue(`${at}/resolutionClaimId`,"Conflict resolution claim does not exist.");
    });
    const reviewed=new Set<string>();
    c.array(r.reviewedAnswers,SETUP_BOUNDS.answers,"/reviewedAnswers")?.forEach((entry,index)=>{const at=`/reviewedAnswers/${index}`,item=c.object(entry,["answerId","sha256"],at);if(item){unique(c,reviewed,item.answerId,`${at}/answerId`);c.hash(item.sha256,`${at}/sha256`);}});
    const questions=new Set<string>(),questionDecisions=new Set<string>();
    c.array(r.questions,SETUP_BOUNDS.questions,"/questions")?.forEach((entry,index)=>{const at=`/questions/${index}`,item=question(c,entry,at,claimIds);if(item){unique(c,questions,item.id,`${at}/id`);unique(c,questionDecisions,item.decisionKey,`${at}/decisionKey`);}});
    selections(c,r,{claims:claimIds,evidence:evidenceMap});c.texts(r.limitations,32,"/limitations",1);
  }
  return c.result<SetupAssessmentV1>();
}
function validateProposal(input:unknown):ValidationResult<SetupProposalV1> {
  const c=new Check(input,SETUP_BOUNDS.recordBytes),r=c.object(c.data,["schemaVersion","recordType","projectId","scopeDirectory","projectRoot","inventoryDigest","assessmentDigest","recordedAt","status","pendingQuestion","answerStates","authorities","roles","bindings","workflows","files","issues","limitations","applied"],"");
  if(r){
    header(c,r,"setup-proposal");scope(c,r);c.root(r.projectRoot,"/projectRoot");c.hash(r.inventoryDigest,"/inventoryDigest");c.hash(r.assessmentDigest,"/assessmentDigest");c.timestamp(r.recordedAt,"/recordedAt");c.choice(r.status,["needs-assessment","needs-answer","needs-review","blocked","ready"],"/status");c.choice(r.applied,[false],"/applied");
    if(r.status==="needs-answer"){if(r.pendingQuestion===null)c.issue("/pendingQuestion","An unanswered proposal must name one focused question.");else question(c,r.pendingQuestion,"/pendingQuestion",null);}else c.choice(r.pendingQuestion,[null],"/pendingQuestion");
    const answers=new Set<string>();let awaitingReview=0;
    c.array(r.answerStates,SETUP_BOUNDS.answers,"/answerStates")?.forEach((entry,index)=>{const at=`/answerStates/${index}`,item=c.object(entry,["answerId","decisionKey","status","reason"],at);if(item){unique(c,answers,item.answerId,`${at}/answerId`);c.id(item.decisionKey,`${at}/decisionKey`);c.choice(item.status,["current","awaiting-review","stale","superseded","out-of-scope"],`${at}/status`);c.text(item.reason,`${at}/reason`);if(item.status==="awaiting-review")awaitingReview++;}});
    if(r.status==="needs-review"&&!awaitingReview)c.issue("/answerStates","A needs-review proposal requires an answer awaiting assistant review.");
    if(r.status==="ready"&&awaitingReview)c.issue("/answerStates","A ready proposal cannot contain an answer awaiting review.");
    selections(c,r,{claims:null,evidence:null});
    const issues=c.array(r.issues,256,"/issues",r.status==="needs-assessment"||r.status==="blocked"?1:0);issues?.forEach((entry,index)=>{const at=`/issues/${index}`,item=c.object(entry,["code","decisionKey","message"],at);if(item){c.id(item.code,`${at}/code`);if(item.decisionKey!==null)c.id(item.decisionKey,`${at}/decisionKey`);c.text(item.message,`${at}/message`);}});
    if(r.status==="ready"&&issues?.length)c.issue("/issues","A ready proposal cannot retain blocking issues.");
    c.texts(r.limitations,32,"/limitations",1);
  }
  return c.result<SetupProposalV1>();
}
function validateRequest(input:unknown):ValidationResult<SetupRequestV1> {
  const c=new Check(input,SETUP_BOUNDS.requestBytes),r=c.object(c.data,["schemaVersion","recordType","assessment","answers"],"");
  if(r){
    header(c,r,"setup-request");
    const assessment=validateSetupAssessment(r.assessment);if(!assessment.valid)for(const issue of assessment.issues)c.issue(`/assessment${issue.path}`,issue.message);
    const ids=new Set<string>();
    c.array(r.answers,SETUP_BOUNDS.answers,"/answers")?.forEach((entry,index)=>{const checked=validateInterviewAnswer(entry);if(!checked.valid)for(const issue of checked.issues)c.issue(`/answers/${index}${issue.path}`,issue.message);else unique(c,ids,checked.value.answerId,`/answers/${index}/answerId`);});
  }
  return c.result<SetupRequestV1>();
}
