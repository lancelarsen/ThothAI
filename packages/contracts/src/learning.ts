import { STORED_AGENT_ROLES, validateProjectRelativePath, type AgentRole, type ValidationResult } from "./index.js";
import { validateInputCapture, type InputCaptureV1 } from "./input-capture.js";
import { canonicalJson, digestRecord } from "./reconciliation.js";
import { requireLifecycleRequest, type LifecycleRequestV1 } from "./learning-lifecycle.js";

export const LEARNING_BOUNDS = Object.freeze({requestBytes:128*1024, recordBytes:256*1024, sourceBytes:1024*1024, records:200, roleBytes:8*1024*1024, sources:16});
export interface LearningRevision {recordId:string;sha256:string}
export interface LearningRequestV1 {
  schemaVersion:1;recordType:"learning-request";operationId:string;projectId:string;checkoutId:string;taskId:string;
  recordId:string;decisionKey:string;role:AgentRole;scopeDirectory:string;
  claim:{kind:"decision"|"lesson"|"observation"|"hypothesis";text:string;rationale:string|null;rationaleBasis:"user-stated"|"delegated-stated"|"source-stated"|"assistant-inferred"|"unknown"};
  evidenceBasis:"direct-user"|"delegated-context"|"source-inspection"|"execution"|"inference"|"external-research";
  status:"accepted"|"tentative";capturedAt:string;occurredAt:string|null;verifiedAt:string|null;
  applicability:{branch:string|null;version:string|null};sources:{path:string;sha256:string}[];dependencies:{path:string;sha256:string}[];
  capture:InputCaptureV1|null;predecessor:LearningRevision|null;derivedFrom:LearningRevision[];
  invalidationConditions:string[];promotionDestinations:string[];
}
export interface LearningRecordV1 {schemaVersion:1;recordType:"learning-record";requestDigest:string;request:LearningRequestV1}
export type LearningTransitionIntent=Pick<LifecycleRequestV1,"reason"|"evidenceBasis"|"capture"|"sources"|"capturedAt"|"occurredAt"|"verifiedAt">;
export interface LearningRequestV2 extends Omit<LearningRequestV1,"schemaVersion"|"status"|"predecessor"> {
  schemaVersion:2;status:"accepted";predecessor:LearningRevision;
  transition:{action:"reinstate"|"replace";previousEvent:{eventId:string;sha256:string};intent:LearningTransitionIntent};
}
export type LearningRequest=LearningRequestV1|LearningRequestV2;
export interface LearningRecordV2 {schemaVersion:2;recordType:"learning-record";requestDigest:string;request:LearningRequestV2}
export type LearningRecord=LearningRecordV1|LearningRecordV2;
export interface RecallRequest {
  projectId:string;role:AgentRole;scopeDirectory:string;query:string;decisionKey?:string;history?:boolean;
  branch?:string;version?:string;
}
export class LearningValidationError extends Error {}
const id=/^[a-z0-9][a-z0-9._-]{0,95}$/;
const stable=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const hash=/^[a-f0-9]{64}$/;
function requireValue(condition:unknown,message:string):asserts condition {if(!condition)throw new LearningValidationError(message);}
function object(value:unknown,keys:string[],label:string):Record<string,unknown>{
  requireValue(value&&typeof value==="object"&&!Array.isArray(value),`Expected ${label} object.`);
  const record=value as Record<string,unknown>;
  requireValue(Object.keys(record).length===keys.length&&keys.every(key=>Object.hasOwn(record,key)),`Missing or unknown ${label} fields.`);return record;
}
function text(value:unknown,max=16384):asserts value is string {requireValue(typeof value==="string"&&!!value.trim()&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value),"Expected bounded nonblank text without unsafe controls.");}
function timestamp(value:unknown,nullable=false):void {
  if(nullable&&value===null)return;
  requireValue(typeof value==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value,"Expected UTC time with milliseconds or explicitly permitted null.");
}
function revision(value:unknown):void {const ref=object(value,["recordId","sha256"],"revision");requireValue(typeof ref.recordId==="string"&&id.test(ref.recordId)&&typeof ref.sha256==="string"&&hash.test(ref.sha256),"Expected exact record ID and SHA-256 revision.");}
export function learningPath(role:AgentRole,recordId:string):string{return `.thoth/memory/lessons/${role}/${recordId}.md`;}
export function capturePath(recordId:string):string{return `.thoth/memory/captures/${recordId}.json`;}
export function validateLearningRequest(input:unknown):ValidationResult<LearningRequest>{
  try{
    const json=canonicalJson(input);requireValue(Buffer.byteLength(json)<=LEARNING_BOUNDS.requestBytes,"Learning request exceeds 128 KiB.");
    const raw=JSON.parse(json) as {schemaVersion?:unknown};
    const r=object(raw,["schemaVersion","recordType","operationId","projectId","checkoutId","taskId","recordId","decisionKey","role","scopeDirectory","claim","evidenceBasis","status","capturedAt","occurredAt","verifiedAt","applicability","sources","dependencies","capture","predecessor","derivedFrom","invalidationConditions","promotionDestinations",...(raw?.schemaVersion===2?["transition"]:[])],"learning request");
    requireValue((r.schemaVersion===1||r.schemaVersion===2)&&r.recordType==="learning-request","Unsupported learning request version or type.");
    for(const key of ["operationId","recordId"])requireValue(typeof r[key]==="string"&&id.test(r[key])&&validateProjectRelativePath(r[key]).valid,`${key} must be a lowercase portable ID.`);
    for(const key of ["projectId","checkoutId","taskId","decisionKey"])requireValue(typeof r[key]==="string"&&stable.test(r[key]),`Invalid ${key}.`);
    requireValue(STORED_AGENT_ROLES.includes(r.role as AgentRole),"Unknown role.");
    requireValue(r.scopeDirectory==="."||validateProjectRelativePath(r.scopeDirectory).valid,"Invalid directory scope.");
    const claim=object(r.claim,["kind","text","rationale","rationaleBasis"],"claim");
    requireValue(typeof claim.kind==="string"&&["decision","lesson","observation","hypothesis"].includes(claim.kind),"Unsupported claim kind.");text(claim.text);
    requireValue(typeof claim.rationaleBasis==="string"&&["user-stated","delegated-stated","source-stated","assistant-inferred","unknown"].includes(claim.rationaleBasis),"Unknown rationale basis.");
    if(claim.rationale===null)requireValue(claim.rationaleBasis==="unknown","Null rationale requires unknown basis.");else{requireValue(claim.rationaleBasis!=="unknown","Unknown rationale must be null.");text(claim.rationale);}
    requireValue(typeof r.evidenceBasis==="string"&&["direct-user","delegated-context","source-inspection","execution","inference","external-research"].includes(r.evidenceBasis),"Unsupported evidence basis.");
    if(claim.rationaleBasis==="user-stated")requireValue(r.evidenceBasis==="direct-user","User-stated rationale requires direct-user evidence.");
    if(claim.rationaleBasis==="delegated-stated")requireValue(r.evidenceBasis==="delegated-context","Delegated-stated rationale requires delegated-context evidence.");
    requireValue(r.status==="accepted"||r.status==="tentative","Learning saves accept accepted or tentative; use a separate lifecycle request for retirement/retraction.");
    timestamp(r.capturedAt);timestamp(r.occurredAt,true);timestamp(r.verifiedAt,true);
    const applicability=object(r.applicability,["branch","version"],"applicability");for(const value of Object.values(applicability))if(value!==null)text(value,256);
    for(const key of ["sources","dependencies"]){
      const refs=r[key];requireValue(Array.isArray(refs)&&refs.length<=LEARNING_BOUNDS.sources,"Expected at most 16 sources or dependencies.");
      const paths=new Set<string>();for(const value of refs){const source=object(value,["path","sha256"],"source");requireValue(validateProjectRelativePath(source.path).valid&&typeof source.sha256==="string"&&hash.test(source.sha256),"Invalid source path or SHA-256.");const path=source.path as string;requireValue(!/(?:^|\/)(?:\.git|\.hg|\.svn|node_modules)(?:\/|$)|(?:^|\/)\.thoth\/(?:local|history|raw-history)(?:\/|$)|(?:^|\/)\.env(?:\.|\/|$)/i.test(path),"Control, dependency, known private-history, and environment-file paths cannot be lesson sources.");requireValue(!paths.has(path.toLowerCase()),"Duplicate source.");paths.add(path.toLowerCase());}
    }
    if(r.capture!==null){
      const result=validateInputCapture(r.capture);requireValue(result.valid,"Invalid curated input capture.");const capture=result.value;
      requireValue(capture.projectId===r.projectId&&capture.scopeDirectory===r.scopeDirectory&&capture.decisionKey===r.decisionKey&&capture.text===claim.text&&capture.capturedAt===r.capturedAt&&capture.occurredAt===r.occurredAt,"Capture must match project, scope, decision, exact claim text, and times.");
      requireValue(capture.origin===r.evidenceBasis,"Capture origin and evidence basis differ.");
      if(claim.rationaleBasis==="user-stated")requireValue(typeof claim.rationale==="string"&&capture.text.includes(claim.rationale),"User-stated rationale must occur in the actual captured statement.");
      if(claim.rationaleBasis==="delegated-stated")requireValue(typeof claim.rationale==="string"&&capture.text.includes(claim.rationale),"Delegated-stated rationale must occur in the actual captured statement.");
    }
    if(r.evidenceBasis==="direct-user"||r.evidenceBasis==="delegated-context")requireValue(r.capture!==null,"User or delegated evidence requires an actual curated capture.");
    else requireValue(r.capture===null&&(r.sources as unknown[]).length>0,"Non-user evidence requires local source evidence, not a user capture.");
    if(claim.rationaleBasis==="source-stated")requireValue((r.sources as unknown[]).length>0,"Source-stated rationale requires historical sources.");
    if(r.evidenceBasis==="execution")requireValue(r.verifiedAt!==null,"Execution claims need a verification time and source evidence.");
    if(r.predecessor!==null){revision(r.predecessor);requireValue(r.status==="accepted","A tentative candidate cannot supersede a prior decision.");requireValue((r.predecessor as LearningRevision).recordId!==r.recordId,"A record cannot correct itself.");}
    requireValue(Array.isArray(r.derivedFrom)&&r.derivedFrom.length<=16,"Expected bounded derivation references.");for(const ref of r.derivedFrom){revision(ref);requireValue((ref as LearningRevision).recordId!==r.recordId,"A record cannot derive from itself.");}
    for(const key of ["invalidationConditions","promotionDestinations"]){requireValue(Array.isArray(r[key])&&(r[key] as unknown[]).length<=16,`Expected bounded ${key}.`);for(const value of r[key] as unknown[])text(value,2048);}
    if(r.schemaVersion===2){
      requireValue(r.status==="accepted"&&r.predecessor!==null,"An explicit transition requires an accepted successor and exact predecessor.");
      const transition=object(r.transition,["action","previousEvent","intent"],"transition");
      requireValue(transition.action==="reinstate"||transition.action==="replace","Unsupported learning transition.");
      const event=object(transition.previousEvent,["eventId","sha256"],"withdrawal head");
      requireValue(typeof event.eventId==="string"&&id.test(event.eventId)&&validateProjectRelativePath(event.eventId).valid&&typeof event.sha256==="string"&&event.sha256.length===64&&hash.test(event.sha256),"Transition requires an exact lifecycle head.");
      const intent=object(transition.intent,["reason","evidenceBasis","capture","sources","capturedAt","occurredAt","verifiedAt"],"transition intent");
      requireLifecycleRequest({schemaVersion:1,recordType:"learning-lifecycle-request",operationId:r.operationId,eventId:"transition-intent",projectId:r.projectId,checkoutId:r.checkoutId,taskId:r.taskId,decisionKey:r.decisionKey,scopeDirectory:r.scopeDirectory,action:"retire",target:{role:r.role,...r.predecessor as LearningRevision},previousEvent:null,...intent});
    }
    const result=r as unknown as LearningRequest;
    const freeze=(value:unknown):void=>{if(value&&typeof value==="object"){Object.values(value).forEach(freeze);Object.freeze(value);}};freeze(result);return {valid:true,value:result};
  }catch(error){return {valid:false,issues:[{path:"",message:error instanceof Error?error.message:String(error)}]};}
}
export function requireLearningRequest(value:unknown):LearningRequest {const result=validateLearningRequest(value);if(!result.valid)throw new LearningValidationError(result.issues.map(item=>item.message).join(" "));return result.value;}
export function learningCaptureBytes(request:LearningRequest):Buffer|null {
  if(request.schemaVersion===1)return request.capture?Buffer.from(canonicalJson(request.capture)+"\n"):null;
  if(!request.capture&&!request.transition.intent.capture)return null;
  return Buffer.from(canonicalJson({schemaVersion:2,recordType:"learning-captures",claim:request.capture,transition:request.transition.intent.capture})+"\n");
}
export function learningReceiptBytes(request:LearningRequest):Buffer {return Buffer.from(canonicalJson({schemaVersion:1,recordType:"learning-operation",state:"prepared",operationId:request.operationId,requestDigest:digestRecord(request),path:learningPath(request.role,request.recordId)})+"\n");}
export function encodeLearningRecord(request:LearningRequest):Buffer {
  const record={schemaVersion:request.schemaVersion,recordType:"learning-record",requestDigest:digestRecord(request),request};
  const transition=request.schemaVersion===2?`## Transition\n\n${request.transition.action}\n\n${request.transition.intent.reason.text}\n\n`:"";
  return Buffer.from(`# Learning Record\n\n\`\`\`json\n${canonicalJson(record)}\n\`\`\`\n\n## Claim\n\n${request.claim.text}\n\n## Rationale\n\n${request.claim.rationale??"Unknown."}\n\n${transition}This record is evidence, not a policy promotion or proof of implementation.\n`);
}
export function decodeLearningRecord(bytes:Buffer):LearningRecord {
  requireValue(bytes.length<=LEARNING_BOUNDS.recordBytes,"Learning record exceeds its byte bound.");
  const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes),match=/^# Learning Record\n\n```json\n([^\n]+)\n```\n/.exec(text);
  requireValue(match,"Expected canonical readable learning Markdown.");
  const record=object(JSON.parse(match[1]!),["schemaVersion","recordType","requestDigest","request"],"learning record"),request=requireLearningRequest(record.request);
  requireValue(record.schemaVersion===request.schemaVersion&&record.recordType==="learning-record"&&record.requestDigest===digestRecord(request),"Invalid learning record identity/digest.");
  requireValue(encodeLearningRecord(request).equals(bytes),"Learning record bytes differ from their immutable canonical representation.");return record as unknown as LearningRecord;
}
export function validateRecallRequest(request:RecallRequest):void {
  requireValue(typeof request.projectId==="string"&&stable.test(request.projectId)&&STORED_AGENT_ROLES.includes(request.role),"Recall requires a project ID and known role.");
  requireValue(request.scopeDirectory==="."||validateProjectRelativePath(request.scopeDirectory).valid,"Recall requires a normalized scope.");
  requireValue(typeof request.query==="string"&&request.query.length<=512,"Recall query exceeds its bound.");
  if(request.decisionKey!==undefined)requireValue(stable.test(request.decisionKey),"Invalid decision key.");
  for(const value of [request.branch,request.version])if(value!==undefined)text(value,256);
}
