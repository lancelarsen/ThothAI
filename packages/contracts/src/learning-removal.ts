import { STORED_AGENT_ROLES, validateProjectRelativePath, type AgentRole } from "./index.js";
import { canonicalJson, contentOf, digestRecord } from "./reconciliation.js";
import { exactKeys, indexAssert, type IndexInventory, type IndexBaseline, type IndexKey, type IndexRequest } from "./learning-index.js";

export const REMOVAL_BOUNDS = Object.freeze({requestBytes:65536, metadataBytes:1024*1024, operations:16, files:4096, totalBytes:64*1024*1024, depth:12});
export interface RemovalTarget {role:AgentRole;recordId:string;sha256:string}
export interface RemovalRequest {
  schemaVersion:1; recordType:"learning-removal-request";
  operationId:string; projectId:string; checkoutId:string; taskId:string;
  scope:"decision-history"; intent:"remove-selected-content";
  targets:RemovalTarget[]; sources:{path:string;sha256:string}[];
}
export interface RemovalObservation {identity:string;sha256:string;securitySha256:string;attributes:number}
export interface RemovalBinding {projectRoot:string;rootIdentity:string;storageRoot:string;storageRootIdentity:string;projectId:string;checkoutId:string}
export interface Suppression {
  paths:string[]; records:string[]; requests:string[]; decisions:string[]; content:string[]; operations:string[];
}
export interface RemovalFence {
  schemaVersion:1;recordType:"learning-removal-fence";operationId:string;binding:RemovalBinding;
  requestDigest:string;reviewDigest:string;previousGuardDigest:string;suppression:Suppression;
}
export interface RemovalCopy {path:string;expected:RemovalObservation;kind:"record"|"capture"|"lifecycle"|"operation"|"stage"|"index-history"|"index-original"|"prior-removal-snapshot"}
export interface RemovalReview {
  schemaVersion:1;recordType:"learning-removal-review";request:RemovalRequest;binding:RemovalBinding;guardDigest:string;
  targets:RemovalTarget[];suppression:Suppression;copies:RemovalCopy[];
  indexCatalog:{key:string;digest:string}[];unresolved:{path:string;reason:string}[];
  sourceObservations:{path:string;expected:RemovalObservation}[];
  indexTargets:{path:string;expected:RemovalObservation|null}[];
}
export interface RemovalOwnership {
  schemaVersion:1;recordType:"learning-index-baseline";request:IndexRequest;key:IndexKey;previousSha256:string|null;
  inventory:IndexInventory;baseline:IndexBaseline;final:RemovalObservation|null;
}
export interface RemovalCheckpoint {
  schemaVersion:1;recordType:"learning-removal-checkpoint";operationId:string;binding:RemovalBinding;fenceDigest:string;
  previousCheckpointDigest:string|null;coveredAnchors:{key:string;digest:string}[];retiredOperations:string[];snapshotDigest:string;itemIds:string[];
}
export interface RemovalOwnershipSnapshot {
  schemaVersion:1;recordType:"learning-removal-ownership";operationId:string;heads:{sha256:string;value:RemovalOwnership}[];
}
export interface RemovalItem {
  schemaVersion:1;recordType:"learning-removal-item";operationId:string;itemId:string;
  rootIdentity:string;storageRootIdentity:string;reviewDigest:string;fenceDigest:string;checkpointDigest:string;
  path:string;expected:RemovalObservation;
}
export type ProposalCopyKind="proposal-draft"|"proposal-dossier"|"proposal-manifest"|"proposal-stage";
export type CopyTargetV2={store:"project";path:string}|{store:"core-proposal";operationKey:string;kind:"draft"|"dossier"|"manifest";stageToken:string|null};
export interface RemovalCopyV2 {target:CopyTargetV2;expected:RemovalObservation;kind:RemovalCopy["kind"]|ProposalCopyKind}
export type RemovalIssueV2={path:string;reason:string}|{target:CopyTargetV2;reason:string}|{registration:{operationKey:string;stageToken:string|null};reason:string};
export interface RemovalReviewV2 extends Omit<RemovalReview,"schemaVersion"|"copies"|"unresolved"> {
  schemaVersion:2;copies:RemovalCopyV2[];capabilitiesDigest:string;proposalCatalogDigest:string;
  unresolved:RemovalIssueV2[];
}
export interface RemovalItemV2 extends Omit<RemovalItem,"schemaVersion"|"path"> {schemaVersion:2;target:CopyTargetV2}
export type AnyRemovalReview=RemovalReview|RemovalReviewV2;
export type AnyRemovalCopy=RemovalCopy|RemovalCopyV2;
export type AnyRemovalItem=RemovalItem|RemovalItemV2;
export function requireCopyTarget(value:unknown):CopyTargetV2 {
  const store=(value as {store?:unknown})?.store;
  if(store==="project"){
    exactKeys(value,["store","path"]);indexAssert(typeof value.path==="string"&&validateProjectRelativePath(value.path).valid,"Invalid project removal target.");
  }else{
    exactKeys(value,["store","operationKey","kind","stageToken"]);indexAssert(value.store==="core-proposal"&&isRemovalHash(value.operationKey)&&["draft","dossier","manifest"].includes(value.kind as string)&&(value.stageToken===null||isRemovalHash(value.stageToken)),"Invalid fixed proposal removal target.");
  }
  return value as unknown as CopyTargetV2;
}
/** Diagnostics identify preserved metadata; they never widen the deletion target grammar. */
export function requireRemovalReviewV2Diagnostics(value:unknown):void {
  exactKeys(value,["schemaVersion","recordType","request","binding","guardDigest","targets","suppression","copies","indexCatalog","unresolved","sourceObservations","indexTargets","capabilitiesDigest","proposalCatalogDigest"]);
  indexAssert(value.schemaVersion===2&&value.recordType==="learning-removal-review"&&isRemovalHash(value.capabilitiesDigest)&&isRemovalHash(value.proposalCatalogDigest),"Invalid V2 removal review metadata.");
  indexAssert(Array.isArray(value.unresolved)&&value.unresolved.length<=REMOVAL_BOUNDS.files,"Invalid V2 unresolved inventory.");
  for(const issue of value.unresolved){
    indexAssert(issue&&typeof issue==="object"&&!Array.isArray(issue),"Invalid removal diagnostic.");
    if("registration" in issue){exactKeys(issue,["registration","reason"]);exactKeys(issue.registration,["operationKey","stageToken"]);indexAssert(isRemovalHash(issue.registration.operationKey)&&(issue.registration.stageToken===null||isRemovalHash(issue.registration.stageToken)),"Invalid registration diagnostic.");}
    else if("target" in issue){exactKeys(issue,["target","reason"]);requireCopyTarget(issue.target);}
    else{exactKeys(issue,["path","reason"]);indexAssert(typeof issue.path==="string"&&validateProjectRelativePath(issue.path).valid,"Invalid project diagnostic path.");}
    indexAssert(typeof issue.reason==="string"&&issue.reason.length>0&&issue.reason.length<=4096&&!issue.reason.includes("\0"),"Invalid removal diagnostic reason.");
  }
}
export const copyTarget=(copy:AnyRemovalCopy):CopyTargetV2=>"path" in copy?{store:"project",path:copy.path}:copy.target;
export const copyKey=(copy:AnyRemovalCopy)=>canonicalJson(copyTarget(copy));
export const removalItemToken=(copy:AnyRemovalCopy)=>"path" in copy?removalToken("item",[copy.path,copy.expected]):removalToken("item-v2",{target:copy.target,expected:copy.expected});
export const removalBase=(op:string)=>`.thoth/local/learning-removals/${op}`;
export const removalToken=(domain:string,value:unknown)=>digestRecord({domain:`thoth-learning-removal-v1:${domain}`,value});
export const removalHash=(value:unknown)=>contentOf(removalJson(value)).sha256;
export const removalJson=(value:unknown)=>Buffer.from(canonicalJson(value)+"\n");
export const isRemovalHash=(value:unknown):value is string=>typeof value==="string"&&value.length===64&&/^[a-f0-9]{64}$/.test(value);
export const isRemovalId=(value:unknown):value is string=>typeof value==="string"&&value.length<=96&&/^[a-z0-9][a-z0-9._-]*$/.test(value)&&validateProjectRelativePath(value).valid;
export function requireRemovalRequest(input:unknown):RemovalRequest {
  const json=canonicalJson(input);indexAssert(Buffer.byteLength(json)<=REMOVAL_BOUNDS.requestBytes,"Removal request exceeds 64 KiB.");
  const value:unknown=JSON.parse(json);
  exactKeys(value,["schemaVersion","recordType","operationId","projectId","checkoutId","taskId","scope","intent","targets","sources"]);
  indexAssert(value.schemaVersion===1&&value.recordType==="learning-removal-request"&&value.scope==="decision-history"&&value.intent==="remove-selected-content","Expected an explicit decision-history content removal request.");
  indexAssert(isRemovalId(value.operationId),"Invalid removal operation identity.");
  for(const key of ["projectId","checkoutId","taskId"])indexAssert(typeof value[key]==="string"&&value[key].trim()===value[key]&&value[key].length<=128&&/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value[key]),"Invalid removal binding identity.");
  indexAssert(Array.isArray(value.targets)&&value.targets.length>0&&value.targets.length<=200,"Removal requires bounded exact targets.");
  const targets=new Set<string>();
  for(const target of value.targets){exactKeys(target,["role","recordId","sha256"]);indexAssert(STORED_AGENT_ROLES.includes(target.role as AgentRole)&&isRemovalId(target.recordId)&&isRemovalHash(target.sha256),"Invalid exact removal target.");const key=`${target.role}:${target.recordId}`;indexAssert(!targets.has(key),"Duplicate removal target.");targets.add(key);}
  indexAssert(Array.isArray(value.sources)&&value.sources.length>0&&value.sources.length<=16,"Removal intent requires bounded source references.");
  const paths=new Set<string>();
  for(const source of value.sources){exactKeys(source,["path","sha256"]);indexAssert(typeof source.path==="string"&&validateProjectRelativePath(source.path).valid&&isRemovalHash(source.sha256)&&!paths.has(source.path.toLowerCase()),"Invalid removal intent source.");indexAssert(!/(?:^|\/)(?:\.git|\.hg|\.svn|node_modules)(?:\/|$)|(?:^|\/)\.thoth\/(?:local|history|raw-history)(?:\/|$)/i.test(source.path),"Private history/control data is not removal intent evidence.");paths.add(source.path.toLowerCase());}
  const freeze=(item:unknown):void=>{if(item&&typeof item==="object"){Object.values(item).forEach(freeze);Object.freeze(item);}};freeze(value);return value as unknown as RemovalRequest;
}
export function requireSuppression(value:unknown):Suppression {
  exactKeys(value,["paths","records","requests","decisions","content","operations"]);
  for(const list of Object.values(value))indexAssert(Array.isArray(list)&&list.length<=REMOVAL_BOUNDS.files&&list.every(isRemovalHash)&&new Set(list).size===list.length,"Invalid removal suppression tokens.");
  return value as unknown as Suppression;
}
export function emptySuppression():Suppression {return {paths:[],records:[],requests:[],decisions:[],content:[],operations:[]};}
