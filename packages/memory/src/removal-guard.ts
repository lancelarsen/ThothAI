import { STORED_AGENT_ROLES } from "../../contracts/src/index.js";
import type { WindowsBridge } from "../../filesystem/src/windows-bridge.js";
import { canonicalJson, contentOf, digestRecord } from "../../contracts/src/reconciliation.js";
import { exactKeys, indexAssert, isIndexKey, parseIndexJson, requireIndexInventory, requireIndexRequest, renderIndexSection } from "../../contracts/src/learning-index.js";
import { emptySuppression, isRemovalHash, isRemovalId, removalBase, removalHash, removalToken, requireSuppression, type RemovalBinding, type RemovalCheckpoint, type RemovalFence, type RemovalOwnershipSnapshot, type Suppression } from "../../contracts/src/learning-removal.js";
import type { LearningRequest } from "../../contracts/src/learning.js";
import { CORE_PROPOSAL_CAPABILITY_KEY, CORE_PROPOSAL_CAPABILITY_DIGEST, learningCapabilitiesDigest, type LearningCapability } from "../../contracts/src/learning-capabilities.js";
import { requireCopyTarget } from "../../contracts/src/learning-removal.js";
import { checkObservation, type IndexSnapshot } from "./windows-index-store.js";

export interface RemovalFilter {
  digest:string; suppression:Suppression;
  suppressedPath(path:string):boolean;
  suppressedRecord(role:string,id:string,sha256?:string):boolean;
  suppressedContent(sha256:string):boolean;
  suppressedRequest(request:LearningRequest):boolean;
  suppressedLifecycle(role:string,operationId:string,target:{role:string;recordId:string;sha256:string}):boolean;
}
export interface RemovalGuard extends RemovalFilter {
  capabilities:LearningCapability[]; capabilitiesDigest:string;
  binding:RemovalBinding; pending:string[]; fences:RemovalFence[];
  checkpoint:RemovalCheckpoint|null; ownership:RemovalOwnershipSnapshot|null;
  catalog:{key:string;digest:string}[];
}
const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
export const fenceSetDigest=(fences:RemovalFence[])=>removalToken("guard",fences.map(removalHash).sort());
export function removalFilter(suppression:Suppression,digest:string):RemovalFilter {
  const paths=new Set(suppression.paths),records=new Set(suppression.records),content=new Set(suppression.content);
  const suppressedRecord=(role:string,id:string,sha?:string)=>records.has(removalToken("record",[role,id]))||!!sha&&content.has(sha);
  return {suppression,digest,suppressedPath:path=>paths.has(removalToken("path",path)),suppressedRecord,suppressedContent:sha=>content.has(sha),
    suppressedRequest:request=>suppressedRecord(request.role,request.recordId)||suppression.requests.includes(removalToken("request",digestRecord(request)))||suppression.decisions.includes(removalToken("decision",[request.role,request.scopeDirectory,request.decisionKey]))||suppression.operations.includes(removalToken("save-operation",request.operationId)),
    suppressedLifecycle:(role,operationId,target)=>suppressedRecord(target.role,target.recordId,target.sha256)||suppression.operations.includes(removalToken("lifecycle-operation",[role,operationId])),
  };
}
export function assertLearningAllowed(guard:RemovalGuard,request:LearningRequest):void {
  assertNoPendingRemoval(guard);
  const s=guard.suppression;
  indexAssert(!guard.suppressedRequest(request),"Requested learning identity was suppressed by explicit content removal.");
  for(const source of [...request.sources,...request.dependencies])indexAssert(!guard.suppressedPath(source.path)&&!guard.suppressedContent(source.sha256),"Learning references removed evidence.");
  if(request.schemaVersion===2){
    for(const source of request.transition.intent.sources)indexAssert(!guard.suppressedPath(source.path)&&!guard.suppressedContent(source.sha256),"Transition intent references removed evidence.");
    indexAssert(!guard.suppressedPath(`.thoth/memory/lifecycle/${request.role}/${request.transition.previousEvent.eventId}.md`)&&!guard.suppressedContent(request.transition.previousEvent.sha256),"Transition references removed withdrawal evidence.");
  }
  for(const ref of [...request.derivedFrom,...(request.predecessor?[request.predecessor]:[])])indexAssert(!guard.suppressedRecord(request.role,ref.recordId,ref.sha256),"Learning references a removed revision.");
}
export function assertNoPendingRemoval(guard:RemovalGuard,ownedOperation?:string):void {
  indexAssert(guard.pending.every(op=>op===ownedOperation),"Resume the pending learning removal before ordinary learning/index writes.");
}
export async function removalAnchor(bridge:WindowsBridge,key:string):Promise<string|null> {
  const value=await bridge.request<IndexSnapshot|null>("removalAnchorRead",{key});
  if(!value)return null;
  const envelope=parseIndexJson(Buffer.from(value.contentBase64,"base64")) as {digest:unknown};
  indexAssert(isRemovalHash(envelope.digest),"Invalid private removal digest.");return envelope.digest;
}
export async function loadRemovalGuard(bridge:WindowsBridge,binding:RemovalBinding):Promise<RemovalGuard> {
  const listed=await bridge.request<{keys:string[];retainedStages:string[];capacity:number}>("removalAnchorList");
  const catalog:RemovalGuard["catalog"]=[],ops=new Set<string>();
  const capabilities:LearningCapability[]=[];
  for(const key of listed.keys){
    if(key===CORE_PROPOSAL_CAPABILITY_KEY){
      const digest=await removalAnchor(bridge,key);
      indexAssert(digest===CORE_PROPOSAL_CAPABILITY_DIGEST,"Unsupported learning-copy capability descriptor.");
      capabilities.push({key,digest});
      continue;
    }
    const match=/^(review|fence|checkpoint|snapshot|complete)\.(.+)$/.exec(key)??/^(item|result)\.(.+)\.([a-f0-9]{64})$/.exec(key);
    indexAssert(match&&isRemovalId(match[2]),"Unsupported private removal anchor key.");ops.add(match[2]!);
    const digest=await removalAnchor(bridge,key);indexAssert(digest,"Removal anchor disappeared.");catalog.push({key,digest});
  }
  catalog.sort((a,b)=>a.key.localeCompare(b.key,"en"));
  const read=async(op:string,name:string,kind=name)=>{
    const expected=catalog.find(entry=>entry.key===`${kind}.${op}`)?.digest;if(!expected)return null;
    const value=await bridge.request<IndexSnapshot|null>("inspect",{path:`${removalBase(op)}/${name}.json`});
    indexAssert(value&&value.sha256===expected,"Issued removal metadata is missing or changed.");return parseIndexJson(Buffer.from(value.contentBase64,"base64"));
  };
  const fences:RemovalFence[]=[],headers:RemovalCheckpoint[]=[],pending:string[]=[];
  for(const op of [...ops].sort()){
    const value=await read(op,"fence"),complete=await read(op,"complete");
    if(!complete)pending.push(op);
    if(value){
      exactKeys(value,["schemaVersion","recordType","operationId","binding","requestDigest","reviewDigest","previousGuardDigest","suppression"]);
      indexAssert(value.schemaVersion===1&&value.recordType==="learning-removal-fence"&&value.operationId===op&&same(value.binding,binding)&&isRemovalHash(value.requestDigest)&&isRemovalHash(value.reviewDigest)&&isRemovalHash(value.previousGuardDigest),"Invalid removal fence binding.");
      requireSuppression(value.suppression);fences.push(value as unknown as RemovalFence);
    }else indexAssert(!complete,"Removal completion has no fence.");
    const header=await read(op,"checkpoint");
    if(header){
      exactKeys(header,["schemaVersion","recordType","operationId","binding","fenceDigest","previousCheckpointDigest","coveredAnchors","retiredOperations","snapshotDigest","itemIds"]);
      indexAssert(header.schemaVersion===1&&header.recordType==="learning-removal-checkpoint"&&header.operationId===op&&same(header.binding,binding)&&value&&header.fenceDigest===removalHash(value)&&isRemovalHash(header.snapshotDigest)&&(header.previousCheckpointDigest===null||isRemovalHash(header.previousCheckpointDigest)),"Invalid removal checkpoint binding.");
      indexAssert(Array.isArray(header.coveredAnchors)&&Array.isArray(header.retiredOperations)&&header.retiredOperations.every(isRemovalHash),"Invalid checkpoint membership.");
      indexAssert(Array.isArray(header.itemIds)&&header.itemIds.length<=4096&&header.itemIds.every(isRemovalHash)&&new Set(header.itemIds).size===header.itemIds.length,"Invalid checkpoint item set.");
      const keys=new Set<string>();for(const entry of header.coveredAnchors){exactKeys(entry,["key","digest"]);indexAssert(typeof entry.key==="string"&&isRemovalHash(entry.digest)&&!keys.has(entry.key),"Invalid checkpoint anchor coverage.");keys.add(entry.key);}
      headers.push(header as unknown as RemovalCheckpoint);
    }
    if(complete){
      exactKeys(complete,["schemaVersion","recordType","operationId","rootIdentity","storageRootIdentity","fenceDigest","checkpointDigest","cleanup"]);
      indexAssert(complete.schemaVersion===1&&complete.recordType==="learning-removal-completion"&&complete.operationId===op&&complete.rootIdentity===binding.rootIdentity&&complete.storageRootIdentity===binding.storageRootIdentity&&complete.fenceDigest===removalHash(value)&&header&&complete.checkpointDigest===removalHash(header),"Invalid removal completion.");
      exactKeys(complete.cleanup,["review","items"]);checkObservation(complete.cleanup.review);indexAssert(Array.isArray(complete.cleanup.items),"Invalid cleanup membership.");
      const items=new Set<string>();for(const item of complete.cleanup.items){exactKeys(item,["itemId","expected"]);indexAssert(isRemovalHash(item.itemId)&&!items.has(item.itemId),"Invalid cleanup item identity.");checkObservation(item.expected);indexAssert(item.expected!==null,"Cleanup item lacks its exact observation.");items.add(item.itemId);}
      indexAssert(same([...items].sort(),[...((header as RemovalCheckpoint).itemIds)].sort()),"Completion omits or adds checkpoint items.");
      // Completion issues cleanup authority. Ordinary learning remains paused until
      // its actionable review/item bodies are actually observed absent.
      const cleanupPaths=[`${removalBase(op)}/review.json`,...[...items].map(item=>`${removalBase(op)}/items/${item}.json`)];
      for(const path of cleanupPaths)if(await bridge.request<IndexSnapshot|null>("inspect",{path})){pending.push(op);break;}
    }else{
      // Pending public intent must remain available; an issued fence never authorizes replacing it.
      indexAssert(await read(op,"review"),"Pending removal lacks its exact review.");
    }
    const itemKeys=catalog.filter(entry=>entry.key.startsWith(`item.${op}.`)&&entry.key.length===`item.${op}.`.length+64);
    if(header)indexAssert(same(itemKeys.map(entry=>entry.key.slice(-64)).sort(),[...((header as RemovalCheckpoint).itemIds)].sort()),"Checkpoint and issued item catalog differ.");
    for(const entry of itemKeys){
      const itemId=entry.key.slice(-64),resultKey=`result.${op}.${itemId}`,resultAnchor=catalog.find(item=>item.key===resultKey);
      if(!complete){
        // Item keys append the token, unlike operation-level records.
        const snapshot=await bridge.request<IndexSnapshot|null>("inspect",{path:`${removalBase(op)}/items/${itemId}.json`});
        indexAssert(snapshot?.sha256===entry.digest,"Issued removal item is missing or changed.");
        const parsed=parseIndexJson(Buffer.from(snapshot.contentBase64,"base64"));
        const version=(parsed as {schemaVersion?:unknown})?.schemaVersion;
        exactKeys(parsed,["schemaVersion","recordType","operationId","itemId","rootIdentity","storageRootIdentity","reviewDigest","fenceDigest","checkpointDigest",version===2?"target":"path","expected"]);
        indexAssert((version===1||version===2)&&parsed.recordType==="learning-removal-item"&&parsed.operationId===op&&parsed.itemId===itemId&&parsed.rootIdentity===binding.rootIdentity&&parsed.storageRootIdentity===binding.storageRootIdentity&&value&&parsed.fenceDigest===removalHash(value)&&isRemovalHash(parsed.checkpointDigest)&&parsed.reviewDigest===(value as unknown as RemovalFence).reviewDigest,"Invalid pending removal item.");checkObservation(parsed.expected);
        if(version===2){requireCopyTarget(parsed.target);indexAssert(capabilities.some(capability=>capability.key===CORE_PROPOSAL_CAPABILITY_KEY),"V2 removal requires proposal-aware capability.");}
        else indexAssert(typeof parsed.path==="string","Invalid legacy removal path.");
      }
      if(resultAnchor){
        indexAssert(header,"Removal result predates a checkpoint.");
        const snapshot=await bridge.request<IndexSnapshot|null>("inspect",{path:`${removalBase(op)}/results/${itemId}.json`});indexAssert(snapshot?.sha256===resultAnchor.digest,"Issued removal result is missing or changed.");
        const result=parseIndexJson(Buffer.from(snapshot.contentBase64,"base64"));exactKeys(result,["schemaVersion","recordType","operationId","itemId","itemDigest","outcome","after","dispositionAccepted","observationErrorCode"]);
        indexAssert(result.schemaVersion===1&&result.recordType==="learning-removal-result"&&result.operationId===op&&result.itemId===itemId&&result.itemDigest===entry.digest&&["Removed","AlreadyAbsent","Unconfirmed"].includes(result.outcome as string)&&["Absent","Present","Unknown"].includes(result.after as string)&&typeof result.dispositionAccepted==="boolean"&&(result.observationErrorCode===null||Number.isSafeInteger(result.observationErrorCode)),"Invalid removal result.");
        if(complete)indexAssert(result.after==="Absent"&&result.outcome!=="Unconfirmed","Completion includes an unconfirmed item.");
      }else indexAssert(!complete,"Completion lacks an issued item result.");
    }
    for(const entry of catalog.filter(entry=>entry.key.startsWith(`result.${op}.`)&&entry.key.length===`result.${op}.`.length+64))indexAssert(itemKeys.some(item=>item.key===`item.${op}.${entry.key.slice(-64)}`),"Orphan removal result.");
  }
  const ordered:RemovalFence[]=[];
  while(ordered.length<fences.length){const next=fences.filter(f=>!ordered.includes(f)&&f.previousGuardDigest===fenceSetDigest(ordered));indexAssert(next.length===1,"Missing or branching removal fence history.");ordered.push(next[0]!);}
  let checkpoint:RemovalCheckpoint|null=null;
  const visited=new Set<RemovalCheckpoint>();
  while(visited.size<headers.length){const next=headers.filter(h=>!visited.has(h)&&h.previousCheckpointDigest===(checkpoint?removalHash(checkpoint):null));indexAssert(next.length===1,"Missing or branching removal checkpoint history.");const successor=next[0]!;if(checkpoint){for(const anchor of checkpoint.coveredAnchors)indexAssert(successor.coveredAnchors.some(item=>same(item,anchor)),"Checkpoint dropped prior coverage.");for(const token of checkpoint.retiredOperations)indexAssert(successor.retiredOperations.includes(token),"Checkpoint dropped a retired operation.");}checkpoint=successor;visited.add(checkpoint);}
  let ownership:RemovalOwnershipSnapshot|null=null;
  if(checkpoint){
    const value=await read(checkpoint.operationId,"snapshot");
    exactKeys(value,["schemaVersion","recordType","operationId","heads"]);
    indexAssert(value.schemaVersion===1&&value.recordType==="learning-removal-ownership"&&value.operationId===checkpoint.operationId&&removalHash(value)===checkpoint.snapshotDigest&&Array.isArray(value.heads)&&value.heads.length<=STORED_AGENT_ROLES.length+1,"Invalid clean ownership snapshot.");
    const keys=new Set<string>();for(const head of value.heads){exactKeys(head,["sha256","value"]);exactKeys(head.value,["schemaVersion","recordType","request","key","previousSha256","inventory","baseline","final"]);const v=head.value as unknown as RemovalOwnershipSnapshot["heads"][number]["value"];requireIndexRequest(v.request);exactKeys(v.baseline,["state","sectionBase64"]);indexAssert(v.schemaVersion===1&&v.recordType==="learning-index-baseline"&&isIndexKey(v.key)&&head.sha256===removalHash(v)&&v.previousSha256===null&&!keys.has(v.key),"Invalid checkpoint baseline head.");keys.add(v.key);const inventory=requireIndexInventory(v.inventory);indexAssert(inventory.projectId===binding.projectId&&v.request.projectId===binding.projectId&&v.request.checkoutId===binding.checkoutId,"Foreign checkpoint inventory.");checkObservation(v.final);indexAssert(v.baseline.state==="removed"?v.baseline.sectionBase64==="":v.baseline.state==="installed"&&["\n","\r\n"].some(nl=>renderIndexSection(inventory,v.key,nl as "\n"|"\r\n").toString("base64")===v.baseline.sectionBase64),"Checkpoint section is not derived navigation.");}
    ownership=value as unknown as RemovalOwnershipSnapshot;
  }
  const suppression=emptySuppression();for(const fence of ordered)for(const key of Object.keys(suppression) as (keyof Suppression)[])suppression[key]=[...new Set([...suppression[key],...fence.suppression[key]])].sort();
  const filter=removalFilter(suppression,fenceSetDigest(ordered));
  // An older clean snapshot is the starting ownership while a later removal is
  // pending. Its cleanliness is judged at its issued checkpoint, not against
  // the future fence whose projection has yet to be published.
  const snapshotSuppression=emptySuppression();
  const through=checkpoint?ordered.findIndex(fence=>fence.operationId===checkpoint.operationId):-1;
  indexAssert(!checkpoint||through>=0,"Checkpoint has no ordered removal fence.");
  for(const fence of ordered.slice(0,through+1))for(const key of Object.keys(snapshotSuppression) as (keyof Suppression)[])snapshotSuppression[key].push(...fence.suppression[key]);
  const snapshotFilter=removalFilter(snapshotSuppression,"snapshot");
  for(const head of ownership?.heads??[]){for(const member of head.value.inventory.members)indexAssert(!snapshotFilter.suppressedPath(member.path)&&!snapshotFilter.suppressedRecord(member.role,member.recordId,member.sha256),"Clean ownership snapshot contains suppressed learning.");if(head.value.inventory.schemaVersion===2)for(const source of head.value.inventory.lifecycleSources)indexAssert(!snapshotFilter.suppressedPath(source.path)&&!snapshotFilter.suppressedContent(source.sha256),"Clean ownership snapshot contains suppressed lifecycle evidence.");}
  return {...filter,binding,pending:[...new Set(pending)],fences:ordered,checkpoint,ownership,catalog,capabilities,capabilitiesDigest:learningCapabilitiesDigest(capabilities)};
}
