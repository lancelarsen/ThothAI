import { isNativeIdentity } from "./native-identity.js";
import { validateProjectRelativePath } from "./index.js";
import { canonicalJson, digestRecord } from "./reconciliation.js";

export const HISTORY_BOUNDS=Object.freeze({requestBytes:128*1024,sourceBytes:8*1024*1024,totalSourceBytes:8*1024*1024,eventBytes:256*1024,observations:10000,segmentBytes:512*1024,segments:32,catalog:1024,catalogBytes:64*1024*1024,page:100});
export interface HistoryArtifact {kind:"events"|"requests"|"text";path:string;sha256:string}
export interface HistoryImportRequestV1 {
  schemaVersion:1;recordType:"history-import-request";archiveId:string;projectId:string;checkoutId:string;taskId:string;
  source:{kind:"codex-app-server-jsonl"|"selected-text"|"summary-text";namespace:string;artifacts:HistoryArtifact[];rootThreadIds:string[];
    runtimeEvidence:null|{name:string;version:string|null;sourceRevision:string|null};observedAt:string|null;interval:{from:string|null;to:string|null};gaps:string[]};
  redaction:{profile:"visible-history-v1";rules:{ruleId:string;literal:string}[]};
}
export interface HistoryObservation {
  id:string;source:{artifactKind:HistoryArtifact["kind"];artifactSha256:string;position:number;startByte:number|null;endByte:number|null};retainedSha256:string;
  eventType:string;threadId:string|null;turnId:string|null;itemId:string|null;occurredAt:string|null;capturedAt:string|null;
  representation:"verbatim-fields"|"redacted-fields"|"selected-text"|"summary"|"omitted";
  payload:Record<string,unknown>;redactions:{ruleId:string;field:string}[];
}
export interface HistoryBinding {schemaVersion:1;recordType:"history-binding";archiveId:string;projectId:string;storageRootIdentity:string;vaultIdentity:string;initialCheckout:{checkoutId:string;rootIdentity:string};createdAt:string;retention:"until-explicit-removal"}
export interface HistorySegment {schemaVersion:1;recordType:"history-segment";importId:string;index:number;observations:HistoryObservation[]}
export interface HistoryManifest {
  schemaVersion:1;recordType:"history-manifest";importId:string;archiveId:string;projectId:string;importedAt:string;
  semantic:Record<string,unknown>;segments:{name:string;sha256:string;records:number}[];
  coverage:{sourceKind:HistoryImportRequestV1["source"]["kind"];observations:number;gaps:string[];redacted:boolean;automaticCapture:false;complete:false};
}
export const historyJson=(value:unknown)=>Buffer.from(canonicalJson(value)+"\n");
export const historyDigest=(value:unknown)=>digestRecord(value);
export function historyAssert(condition:unknown,message:string):asserts condition {if(!condition)throw new Error(message);}
export function historyKeys(value:unknown,keys:string[]):asserts value is Record<string,unknown>{historyAssert(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===[...keys].sort().join(","),"Missing or unsupported history fields.");}
export function historyText(value:unknown,max=4096):asserts value is string {historyAssert(typeof value==="string"&&value.trim().length>0&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value),"Invalid bounded history text.");}
export function historyId(value:unknown):asserts value is string {historyAssert(typeof value==="string"&&value.length<=96&&/^[a-z0-9][a-z0-9._-]*$/.test(value)&&validateProjectRelativePath(value).valid,"Invalid portable history ID.");}
export function historyIdentity(value:unknown):asserts value is string {historyAssert(typeof value==="string"&&value.length<=128&&/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value),"Invalid scoped history identity.");}
export function historyHash(value:unknown):asserts value is string {historyAssert(typeof value==="string"&&value.length===64&&/^[a-f0-9]+$/.test(value),"Invalid history digest.");}
export function historyTime(value:unknown,nullable=true):void {if(value===null&&nullable)return;historyAssert(typeof value==="string"&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value,"Invalid history timestamp.");}
export function requireHistoryRequest(input:unknown):HistoryImportRequestV1 {
  const encoded=canonicalJson(input);historyAssert(Buffer.byteLength(encoded)<=HISTORY_BOUNDS.requestBytes,"History request exceeds 128 KiB.");
  const r=JSON.parse(encoded);historyKeys(r,["schemaVersion","recordType","archiveId","projectId","checkoutId","taskId","source","redaction"]);
  historyAssert(r.schemaVersion===1&&r.recordType==="history-import-request","Unsupported history request.");
  historyId(r.archiveId);for(const key of ["projectId","checkoutId","taskId"])historyIdentity(r[key]);
  const s=r.source;historyKeys(s,["kind","namespace","artifacts","rootThreadIds","runtimeEvidence","observedAt","interval","gaps"]);
  historyAssert(s.kind==="codex-app-server-jsonl"||s.kind==="selected-text"||s.kind==="summary-text","Unsupported history source kind.");historyText(s.namespace,256);
  historyAssert(Array.isArray(s.artifacts)&&s.artifacts.length>=1&&s.artifacts.length<=2,"Expected one or two explicit source artifacts.");
  const kinds=new Set<string>(),paths=new Set<string>();
  for(const a of s.artifacts){historyKeys(a,["kind","path","sha256"]);historyAssert(a.kind==="events"||a.kind==="requests"||a.kind==="text","Unsupported history artifact kind.");historyAssert(validateProjectRelativePath(a.path).valid,"Invalid explicit history source path.");historyHash(a.sha256);historyAssert(!kinds.has(a.kind)&&!paths.has((a.path as string).toLowerCase()),"Duplicate history source.");kinds.add(a.kind);paths.add((a.path as string).toLowerCase());}
  historyAssert(Array.isArray(s.rootThreadIds)&&s.rootThreadIds.length<=32,"Invalid selected thread roots.");for(const id of s.rootThreadIds)historyText(id,128);historyAssert(new Set(s.rootThreadIds).size===s.rootThreadIds.length,"Duplicate selected thread root.");
  historyAssert(s.kind==="codex-app-server-jsonl"?kinds.has("events")&&!kinds.has("text")&&s.rootThreadIds.length>0:kinds.size===1&&kinds.has("text")&&s.rootThreadIds.length===0,"Source artifacts and thread scope differ from source kind.");
  if(s.runtimeEvidence!==null){historyKeys(s.runtimeEvidence,["name","version","sourceRevision"]);historyText(s.runtimeEvidence.name,256);for(const key of ["version","sourceRevision"])if(s.runtimeEvidence[key]!==null)historyText(s.runtimeEvidence[key],256);}
  historyTime(s.observedAt);historyKeys(s.interval,["from","to"]);historyTime(s.interval.from);historyTime(s.interval.to);if(s.interval.from&&s.interval.to)historyAssert(s.interval.from<=s.interval.to,"History interval is reversed.");
  historyAssert(Array.isArray(s.gaps)&&s.gaps.length<=64,"Invalid history gap list.");for(const gap of s.gaps)historyText(gap,1024);
  const redaction=r.redaction;historyKeys(redaction,["profile","rules"]);historyAssert(redaction.profile==="visible-history-v1"&&Array.isArray(redaction.rules)&&redaction.rules.length<=32,"Unsupported history redaction profile.");
  const ruleIds=new Set<string>();for(const rule of redaction.rules){historyKeys(rule,["ruleId","literal"]);historyId(rule.ruleId);historyText(rule.literal,2048);historyAssert(!ruleIds.has(rule.ruleId),"Duplicate redaction rule ID.");ruleIds.add(rule.ruleId);}
  for(const rule of redaction.rules)for(const value of [r.archiveId,r.projectId,r.checkoutId,r.taskId,...ruleIds])historyAssert(!(value as string).includes(rule.literal),"Redaction literal overlaps protected archive identity metadata.");
  const freeze=(v:unknown):void=>{if(v&&typeof v==="object"){Object.values(v).forEach(freeze);Object.freeze(v);}};freeze(r);return r as unknown as HistoryImportRequestV1;
}
export function parseHistoryJson(bytes:Buffer):unknown {historyAssert(bytes.length<=HISTORY_BOUNDS.segmentBytes,"History object exceeds 512 KiB.");try{const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));historyAssert(historyJson(value).equals(bytes),"History object is not canonical.");return value;}catch{throw new Error("Invalid canonical history object.");}}
export const historyManifestName=(id:string)=>`history.${id}.manifest.json`;
export const historySegmentName=(id:string,index:number)=>`history.${id}.${String(index).padStart(4,"0")}.json`;

function nativeIdentity(value:unknown):void {historyAssert(isNativeIdentity(value),"Invalid archive object identity.");}
export function requireHistoryBinding(value:unknown):HistoryBinding {
  historyKeys(value,["schemaVersion","recordType","archiveId","projectId","storageRootIdentity","vaultIdentity","initialCheckout","createdAt","retention"]);
  historyAssert(value.schemaVersion===1&&value.recordType==="history-binding"&&value.retention==="until-explicit-removal","Unsupported archive binding.");
  historyId(value.archiveId);historyIdentity(value.projectId);nativeIdentity(value.storageRootIdentity);nativeIdentity(value.vaultIdentity);historyTime(value.createdAt,false);
  historyKeys(value.initialCheckout,["checkoutId","rootIdentity"]);historyIdentity(value.initialCheckout.checkoutId);nativeIdentity(value.initialCheckout.rootIdentity);
  return value as unknown as HistoryBinding;
}
export function requireHistoryManifest(value:unknown):HistoryManifest {
  historyKeys(value,["schemaVersion","recordType","importId","archiveId","projectId","importedAt","semantic","segments","coverage"]);
  historyAssert(value.schemaVersion===1&&value.recordType==="history-manifest","Unsupported history manifest.");historyHash(value.importId);historyId(value.archiveId);historyIdentity(value.projectId);historyTime(value.importedAt,false);
  const semantic=value.semantic;historyKeys(semantic,["domain","normalizer","archiveId","projectId","checkoutId","taskId","declaredSourceDigest","source","policy"]);historyHash(semantic.declaredSourceDigest);
  historyAssert(semantic.domain==="thoth-history-import-v1"&&semantic.normalizer==="codex-visible-v1"&&semantic.archiveId===value.archiveId&&semantic.projectId===value.projectId&&historyDigest(semantic)===value.importId,"History semantic identity differs.");
  historyKeys(semantic.policy,["profile","digest","ruleIds"]);historyAssert(semantic.policy.profile==="visible-history-v1"&&Array.isArray(semantic.policy.ruleIds)&&semantic.policy.ruleIds.length<=32,"Unsupported stored content policy.");historyHash(semantic.policy.digest);for(const id of semantic.policy.ruleIds)historyId(id);historyAssert(new Set(semantic.policy.ruleIds).size===semantic.policy.ruleIds.length,"Duplicate stored redaction ID.");
  const source=semantic.source;historyKeys(source,["kind","namespace","artifacts","rootThreadIds","runtimeEvidence","observedAt","interval","gaps"]);historyAssert(Array.isArray(source.artifacts),"Invalid source manifest.");
  let total=0;const artifacts=source.artifacts.map((a,index)=>{historyKeys(a,["kind","sha256","byteCount"]);historyAssert(Number.isSafeInteger(a.byteCount)&&(a.byteCount as number)>=0&&(a.byteCount as number)<=HISTORY_BOUNDS.sourceBytes,"Invalid archived source byte count.");total+=a.byteCount as number;return {kind:a.kind,path:`source-${index}.json`,sha256:a.sha256};});historyAssert(total<=HISTORY_BOUNDS.totalSourceBytes,"Archive source aggregate exceeds bound.");
  requireHistoryRequest({schemaVersion:1,recordType:"history-import-request",archiveId:value.archiveId,projectId:value.projectId,checkoutId:semantic.checkoutId,taskId:semantic.taskId,source:{...source,artifacts},redaction:{profile:"visible-history-v1",rules:[]}});
  historyAssert(Array.isArray(value.segments)&&value.segments.length>0&&value.segments.length<=HISTORY_BOUNDS.segments,"Invalid history segment membership.");let records=0;
  value.segments.forEach((s,index)=>{historyKeys(s,["name","sha256","records"]);historyAssert(s.name===historySegmentName(value.importId as string,index)&&Number.isSafeInteger(s.records)&&(s.records as number)>=0,"Invalid ordered history segment.");historyHash(s.sha256);records+=s.records as number;});
  const coverage=value.coverage;historyKeys(coverage,["sourceKind","observations","gaps","redacted","automaticCapture","complete"]);
  historyAssert(coverage.sourceKind===source.kind&&coverage.observations===records&&records<=HISTORY_BOUNDS.observations&&Array.isArray(coverage.gaps)&&coverage.gaps.length<=256&&typeof coverage.redacted==="boolean"&&coverage.automaticCapture===false&&coverage.complete===false,"Invalid archive coverage declaration.");for(const gap of coverage.gaps)historyText(gap,2048);
  return value as unknown as HistoryManifest;
}
export function requireHistorySegment(value:unknown,manifest:HistoryManifest,index:number):HistorySegment {
  historyKeys(value,["schemaVersion","recordType","importId","index","observations"]);
  historyAssert(value.schemaVersion===1&&value.recordType==="history-segment"&&value.importId===manifest.importId&&value.index===index&&Array.isArray(value.observations)&&value.observations.length===manifest.segments[index]!.records,"Misbound archive segment.");
  const source=manifest.semantic.source as HistoryImportRequestV1["source"],rules=(manifest.semantic.policy as {ruleIds:string[]}).ruleIds;
  for(const o of value.observations){
    historyKeys(o,["id","source","retainedSha256","eventType","threadId","turnId","itemId","occurredAt","capturedAt","representation","payload","redactions"]);historyHash(o.id);historyHash(o.retainedSha256);historyText(o.eventType,256);
    for(const id of [o.threadId,o.turnId,o.itemId])if(id!==null)historyText(id,256);historyTime(o.occurredAt);historyTime(o.capturedAt);
    historyKeys(o.source,["artifactKind","artifactSha256","position","startByte","endByte"]);const locator=o.source;historyHash(locator.artifactSha256);historyAssert(source.artifacts.some(a=>a.kind===locator.artifactKind&&a.sha256===locator.artifactSha256)&&Number.isSafeInteger(locator.position)&&(locator.position as number)>0&&(locator.position as number)<=HISTORY_BOUNDS.observations,"Invalid observation source membership.");
    for(const offset of [o.source.startByte,o.source.endByte])historyAssert(offset===null||Number.isSafeInteger(offset)&&(offset as number)>=0&&(offset as number)<=HISTORY_BOUNDS.totalSourceBytes,"Invalid source byte offset.");
    historyAssert((o.source.startByte===null)===(o.source.endByte===null)&&(o.source.startByte===null||(o.source.endByte as number)>=(o.source.startByte as number)),"Reversed source range.");
    historyAssert(["verbatim-fields","redacted-fields","selected-text","summary","omitted"].includes(o.representation as string)&&typeof o.representation==="string"&&o.payload&&typeof o.payload==="object"&&!Array.isArray(o.payload)&&historyDigest(o.payload)===o.retainedSha256,"Invalid retained observation payload.");
    historyAssert(Array.isArray(o.redactions)&&o.redactions.length<=256,"Invalid redaction annotations.");for(const annotation of o.redactions){historyKeys(annotation,["ruleId","field"]);historyAssert(rules.includes(annotation.ruleId as string),"Unknown redaction annotation rule.");historyText(annotation.field,512);}
  }
  return value as unknown as HistorySegment;
}
