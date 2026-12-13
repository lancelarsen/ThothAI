import { canonicalJson,contentOf,digestRecord } from "../../contracts/src/reconciliation.js";
import { STORED_AGENT_ROLES } from "../../contracts/src/index.js";
import { decodeLearningRecord } from "../../contracts/src/learning.js";
import { decodeLifecycleEvent,decodeLifecycleReceipt } from "../../contracts/src/learning-lifecycle.js";
import { exactKeys,indexAssert,indexJson,indexPath,indexSection,parseIndexJson,renderIndexSection,type IndexRequest,type IndexKey } from "../../contracts/src/learning-index.js";
import { REMOVAL_BOUNDS,isRemovalId,removalBase,removalHash,removalJson,removalToken,requireRemovalRequest,type RemovalCheckpoint,type RemovalCopy,type RemovalFence,type RemovalItem,type RemovalObservation,type RemovalOwnershipSnapshot,type RemovalReview } from "../../contracts/src/learning-removal.js";
import { openRemovalSession,type RemovalSession } from "./removal-session.js";
import { assertNoPendingRemoval,loadRemovalGuard,removalAnchor } from "./removal-guard.js";
import { enumerateRemovalFiles,inventoryRemoval } from "./removal-inventory.js";
import { indexOwnership,inspectIndexHistory,rebuildLearningIndexes } from "./learning-index.js";
import { inventoryLearningIndexes } from "./index-inventory.js";
import { checkObservation,openIndexStore,observation,type IndexSnapshot,type IndexObservation } from "./windows-index-store.js";
import { copyKey,copyTarget,removalItemToken,requireCopyTarget,requireRemovalReviewV2Diagnostics,type AnyRemovalCopy,type AnyRemovalItem,type AnyRemovalReview } from "../../contracts/src/learning-removal.js";
import { observeCopyTarget,proposalCatalog,proposalResiduals } from "./proposal-copies.js";

export type RemovalCheckpointHook=(name:string,itemId:string)=>Promise<void>;
interface Identity {operationId:string;projectId:string;checkoutId:string}
interface NativeRemoval {outcome:"Removed"|"AlreadyAbsent"|"Unconfirmed";after:"Absent"|"Present"|"Unknown";dispositionAccepted:boolean;observationErrorCode:number|null}
interface ItemResult {schemaVersion:1;recordType:"learning-removal-result";operationId:string;itemId:string;itemDigest:string;outcome:NativeRemoval["outcome"];after:NativeRemoval["after"];dispositionAccepted:boolean;observationErrorCode:number|null}
interface Completion {schemaVersion:1;recordType:"learning-removal-completion";operationId:string;rootIdentity:string;storageRootIdentity:string;fenceDigest:string;checkpointDigest:string;cleanup:{review:RemovalObservation|null;items:{itemId:string;expected:RemovalObservation}[]}}
const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
const itemToken=removalItemToken;
const projectionRequest=(identity:Identity):IndexRequest=>({schemaVersion:1,recordType:"learning-index-request",operationId:`removal-${removalToken("operation",identity.operationId).slice(0,48)}`,projectId:identity.projectId,checkoutId:identity.checkoutId});
async function preflightRemoval(session:RemovalSession,review:AnyRemovalReview):Promise<void>{
  const fits=(value:unknown)=>indexAssert(removalJson(value).length<=REMOVAL_BOUNDS.metadataBytes,"Required removal metadata cannot fit; no fence was issued.");
  fits(review);
  const request=projectionRequest(review.request),store=await openIndexStore(session.root,session.container,request,undefined,session);
  try{
    const history=await inspectIndexHistory(store,request.projectId,request.checkoutId);
    const filter={...session.guard,suppressedPath:(path:string)=>session.guard.suppressedPath(path)||review.suppression.paths.includes(removalToken("path",path)),suppressedRecord:(role:string,id:string,sha?:string)=>session.guard.suppressedRecord(role,id,sha)||review.suppression.records.includes(removalToken("record",[role,id])),suppressedContent:(sha:string)=>session.guard.suppressedContent(sha)||review.suppression.content.includes(sha)};
    const clean=await inventoryLearningIndexes(store.root,request.projectId,store.read,filter),keys=new Set([...history.heads.keys(),...clean.inventory.members.map(member=>member.role),"shared" as const]);
    const largest={identity:`windows:${"f".repeat(48)}`,sha256:"f".repeat(64),securitySha256:"f".repeat(64),attributes:4294967295};
    fits({schemaVersion:1,recordType:"learning-removal-ownership",operationId:review.request.operationId,heads:[...keys].map(key=>{const value={schemaVersion:1,recordType:"learning-index-baseline",request,key,previousSha256:null,inventory:clean.inventory,baseline:{state:"installed",sectionBase64:renderIndexSection(clean.inventory,key,"\r\n").toString("base64")},final:largest};return {sha256:"f".repeat(64),value};})});
    // Reserve all eleven projections' maximum protocol records, originals and retry slots.
    const count=review.copies.length+256;indexAssert(count<=REMOVAL_BOUNDS.files,"Removal copy reserve exceeds its bound.");
    fits({schemaVersion:1,recordType:"learning-removal-completion",operationId:review.request.operationId,rootIdentity:session.binding.rootIdentity,storageRootIdentity:session.binding.storageRootIdentity,fenceDigest:"f".repeat(64),checkpointDigest:"f".repeat(64),cleanup:{review:largest,items:Array.from({length:count},()=>({itemId:"f".repeat(64),expected:largest}))}});
    const raw=await store.rawCatalog();
    fits({schemaVersion:1,recordType:"learning-removal-checkpoint",operationId:review.request.operationId,binding:session.binding,fenceDigest:"f".repeat(64),previousCheckpointDigest:"f".repeat(64),coveredAnchors:[...raw.keys,...Array.from({length:128},()=>`intent.${request.operationId}.coordinator.publish`)].map(key=>({key,digest:"f".repeat(64)})),retiredOperations:Array.from({length:raw.keys.length+1},()=>"f".repeat(64)),snapshotDigest:"f".repeat(64),itemIds:Array.from({length:count},()=>"f".repeat(64))});
    fits({schemaVersion:1,recordType:"learning-removal-fence",operationId:review.request.operationId,binding:session.binding,requestDigest:digestRecord(review.request),reviewDigest:removalHash(review),previousGuardDigest:review.guardDigest,suppression:review.suppression});
    await store.reserve();
  }finally{await store.close();}
}

function metadata(session:RemovalSession,op:string,hook?:RemovalCheckpointHook){
  const base=removalBase(op),bridge=session.bridge;
  const snapshot=(path:string)=>bridge.request<IndexSnapshot|null>("inspect",{path});
  const read=async(name:string,key:string):Promise<unknown|null>=>{
    const digest=await removalAnchor(bridge,key);if(!digest)return null;
    const value=await snapshot(`${base}/${name}.json`);indexAssert(value?.sha256===digest,"Issued removal metadata is missing or changed.");const parsed=parseIndexJson(Buffer.from(value.contentBase64,"base64"));
    if(name==="review"&&(parsed as {schemaVersion?:unknown})?.schemaVersion===2)requireRemovalReviewV2Diagnostics(parsed);
    return parsed;
  };
  const persist=async(name:string,value:unknown)=>{
    const path=`${base}/${name}.json`,bytes=removalJson(value);indexAssert(bytes.length<=REMOVAL_BOUNDS.metadataBytes,"Removal metadata exceeds 1 MiB.");
    const prior=await snapshot(path);if(prior){indexAssert(Buffer.from(prior.contentBase64,"base64").equals(bytes),"Immutable removal metadata conflict.");return;}
    await bridge.request("ensureDirectory",{path:path.slice(0,path.lastIndexOf("/"))});
    const stage=`.thoth/local/transactions/removal/${op}/${removalToken("metadata-stage",[path,contentOf(bytes).sha256])}/replacement`;
    const staged=await bridge.request<IndexSnapshot>("removalReceiptStage",{path:stage,contentBase64:bytes.toString("base64"),metadataTarget:path});
    indexAssert(staged.sha256===contentOf(bytes).sha256,"Removal metadata stage differs.");await hook?.("metadata-staged",removalToken("metadata-path",name));
    await bridge.request("move",{source:stage,destination:path,...observation(staged)!});
    indexAssert((await snapshot(path))?.sha256===staged.sha256,"Removal metadata publication differs.");
  };
  const issue=async(name:string,key:string,value:unknown)=>{
    await persist(name,value);const digest=removalHash(value),previous=await removalAnchor(bridge,key);
    if(previous){indexAssert(previous===digest,"Private removal anchor conflict.");return;}
    const staged=await bridge.request<{path:string}>("removalAnchorStage",{key,digest});await hook?.("private-anchor-staged",key);
    await bridge.request("removalAnchorCommit",{key,digest,path:staged.path});indexAssert(await removalAnchor(bridge,key)===digest,"Private removal issuance readback failed.");
  };
  return {base,snapshot,read,persist,issue};
}

export async function reviewLearningRemoval(projectRoot:string,storageRoot:string,input:unknown){
  const request=requireRemovalRequest(input),session=await openRemovalSession(projectRoot,storageRoot,request);
  try{assertNoPendingRemoval(session.guard);const review=await inventoryRemoval(session,request);await session.verify();return {schemaVersion:1,recordType:"learning-removal-review-report",status:review.unresolved.length?"unresolved":"reviewed",reviewDigest:removalHash(review),review,coverage:coverage()};}
  finally{await session.close();}
}

/** Exact review binding is a freshness check, not another implicit human authorization prompt. */
export async function applyLearningRemoval(projectRoot:string,storageRoot:string,input:unknown,reviewDigest:string,options:{checkpoint?:RemovalCheckpointHook}={}){
  const request=requireRemovalRequest(input),session=await openRemovalSession(projectRoot,storageRoot,request),meta=metadata(session,request.operationId,options.checkpoint);
  try{
    const completed=await meta.read("complete",`complete.${request.operationId}`);
    if(completed){const fence=await meta.read("fence",`fence.${request.operationId}`) as RemovalFence|null;indexAssert(fence&&fence.requestDigest===digestRecord(request)&&fence.reviewDigest===reviewDigest,"Completed retry requires the original request and review digest.");return await executeRemoval(session,request,options.checkpoint);}
    const prior=await meta.read("review",`review.${request.operationId}`) as RemovalReview|null;
    if(prior){indexAssert(prior.request&&digestRecord(prior.request)===digestRecord(request)&&removalHash(prior)===reviewDigest,"Retry requires the original exact request and review digest.");}
    else{
      assertNoPendingRemoval(session.guard);indexAssert(session.guard.fences.length<REMOVAL_BOUNDS.operations,"Removal operation retention bound reached.");
      const review=await inventoryRemoval(session,request);indexAssert(removalHash(review)===reviewDigest,"Removal review is stale; no fence or deletion was issued.");indexAssert(review.unresolved.length===0,"Unresolved copies prevent removal issuance.");
      await preflightRemoval(session,review);
      const catalog=await session.bridge.request<{keys:string[];retainedStages:string[];capacity:number}>("removalAnchorList");
      indexAssert(catalog.keys.length+catalog.retainedStages.length+review.copies.length*2+512<catalog.capacity,"Insufficient reserved private capacity for removal completion.");
      await session.bridge.requireLocalProtection();
      await meta.issue("review",`review.${request.operationId}`,review);await options.checkpoint?.("review-issued",request.operationId);
    }
    return await executeRemoval(session,request,options.checkpoint);
  }finally{await session.close();}
}
export async function resumeLearningRemoval(projectRoot:string,storageRoot:string,identity:Identity,options:{checkpoint?:RemovalCheckpointHook}={}){
  const fixed=structuredClone(identity);indexAssert(Object.keys(fixed).sort().join(",")==="checkoutId,operationId,projectId"&&isRemovalId(fixed.operationId),"Invalid removal operation identity.");
  for(const value of [fixed.projectId,fixed.checkoutId])indexAssert(typeof value==="string"&&value.trim()===value&&value.length<=128&&/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value),"Invalid removal workspace identity.");Object.freeze(fixed);
  const session=await openRemovalSession(projectRoot,storageRoot,fixed);
  try{return await executeRemoval(session,fixed,options.checkpoint);}finally{await session.close();}
}

async function prepareCheckpoint(session:RemovalSession,review:AnyRemovalReview,fence:RemovalFence,hook?:RemovalCheckpointHook):Promise<RemovalCheckpoint>{
  const op=review.request.operationId,meta=metadata(session,op,hook),existing=await meta.read("checkpoint",`checkpoint.${op}`) as RemovalCheckpoint|null;
  if(existing)return existing;
  session.guard=await session.refreshGuard();
  const projection=await rebuildLearningIndexes(session.root,session.container,projectionRequest(review.request),{session,removalOperation:op,checkpoint:async(name,key)=>hook?.(`index-${name}`,key)});
  indexAssert(projection.status==="complete","Removal projection is incomplete; suppression remains active and no selected payload was deleted.");await hook?.("projections-complete",op);
  const store=await openIndexStore(session.root,session.container,projectionRequest(review.request),undefined,session,op);
  try{
    const history=await inspectIndexHistory(store,review.request.projectId,review.request.checkoutId),clean=await inventoryLearningIndexes(store.root,review.request.projectId,store.read,session.guard);
    indexAssert(clean.complete,"Clean post-removal inventory is incomplete.");
    const snapshot:RemovalOwnershipSnapshot={schemaVersion:1,recordType:"learning-removal-ownership",operationId:op,heads:[]};
    for(const [key,head] of history.heads){
      const actual=await store.snapshot(indexPath(key)),section=indexSection(actual?Buffer.from(actual.contentBase64,"base64"):null);
      indexAssert(head.value.baseline.state==="removed"?section===null:section?.toString("base64")===head.value.baseline.sectionBase64,"Live generated section changed before the removal checkpoint.");
      const value={...head.value,previousSha256:null,inventory:clean.inventory,final:observation(actual),baseline:head.value.baseline.state==="removed"?{state:"removed" as const,sectionBase64:""}:head.value.baseline};
      if(value.baseline.state==="installed")indexAssert(["\n","\r\n"].some(nl=>renderIndexSection(clean.inventory,key,nl as "\n"|"\r\n").toString("base64")===value.baseline.sectionBase64),"An owned role still contains an obsolete projection.");
      snapshot.heads.push({sha256:removalHash(value),value});
    }
    snapshot.heads.sort((a,b)=>a.value.key.localeCompare(b.value.key,"en"));
    const copies=new Map<string,AnyRemovalCopy>(review.copies.map(copy=>[copyKey(copy),copy])),known=new Set<string>();
    const addProjectCopy=(copy:RemovalCopy)=>{const value:AnyRemovalCopy=review.schemaVersion===1?copy:{target:{store:"project",path:copy.path},expected:copy.expected,kind:copy.kind};if(!copies.has(copyKey(value)))copies.set(copyKey(value),value);};
    for(const anchor of history.anchors){const current=await store.snapshot(anchor.path);indexAssert(current,"Index history disappeared before checkpoint.");addProjectCopy({path:anchor.path,expected:observation(current)!,kind:"index-history"});known.add(current.sha256);}
    const projectionOp=projectionRequest(review.request).operationId;
    const unownedOriginals=new Map<string,{key:IndexKey;before:IndexObservation}>();
    const operationDigest=history.anchors.find(anchor=>anchor.key===`op.${projectionOp}`)?.digest;
    for(const [key] of history.heads){
      const anchor=history.anchors.find(candidate=>candidate.key===`intent.${projectionOp}.${key}`);
      if(!anchor)continue;
      const intent=await store.readAnchored(anchor.path,anchor.key);
      exactKeys(intent,["schemaVersion","recordType","operationDigest","key","before","after","replacement","original","previousSha256"]);
      indexAssert(intent.schemaVersion===1&&intent.recordType==="learning-index-intent"&&intent.operationDigest===operationDigest&&intent.key===key&&intent.original===`${store.slots}/${key}/original`,"Retained original is not bound to the issued projection intent.");
      checkObservation(intent.before);
      if(intent.before&&intent.previousSha256===null)unownedOriginals.set(intent.original as string,{key,before:intent.before});
    }
    const attempts=await enumerateRemovalFiles(store,[`.thoth/local/transactions/learning-index-${projectionOp}`]);indexAssert(attempts.issues.length===0,"Projection retained inventory is incomplete.");
    for(const [path,item] of attempts.files){
      if(!known.has(item.expected.sha256)){
        const section=indexSection(item.bytes);
        if(!section){
          const issued=unownedOriginals.get(path);
          indexAssert(issued&&same(issued.before,item.expected),"Unknown or changed retained handwritten projection original.");
          const current=await store.read(indexPath(issued.key)),block=indexSection(current);
          indexAssert(current&&block,"Current projection cannot establish preserved handwritten content.");
          const offset=current.indexOf(block),outside=Buffer.concat([current.subarray(0,offset),current.subarray(offset+block.length)]);
          indexAssert(outside.subarray(0,item.bytes.length).equals(item.bytes)&&/^[\r\n]*$/.test(outside.subarray(item.bytes.length).toString("utf8")),"Retained projection contains unpreserved handwritten exterior.");
          addProjectCopy({path,expected:item.expected,kind:"index-original"});
          continue;
        }
        const head=[...history.all.values()].find(h=>h.value.baseline.sectionBase64===section.toString("base64"));indexAssert(head,"Retained projection is not a known derived section.");
        const current=await store.read(indexPath(head.value.key));indexAssert(current,"Current projection disappeared.");const cleanSection=indexSection(current);indexAssert(cleanSection,"Current projection has no generated section.");
        const remove=(bytes:Buffer,block:Buffer)=>{const at=bytes.indexOf(block);return Buffer.concat([bytes.subarray(0,at),bytes.subarray(at+block.length)]);};
        indexAssert(remove(item.bytes,section).equals(remove(current,cleanSection)),"Retained projection contains unpreserved handwritten exterior.");
      }
      addProjectCopy({path,expected:item.expected,kind:"index-original"});
    }
    if(session.guard.checkpoint){const path=`${removalBase(session.guard.checkpoint.operationId)}/snapshot.json`,value=await store.snapshot(path);indexAssert(value,"Prior clean snapshot missing.");addProjectCopy({path,expected:observation(value)!,kind:"prior-removal-snapshot"});}
    const allCopies=[...copies.values()].sort((a,b)=>copyKey(a).localeCompare(copyKey(b),"en"));
    for(const copy of allCopies)indexAssert(same(await observeCopyTarget(session,copyTarget(copy)),copy.expected),"Reviewed copy changed before checkpoint; no deletion was issued.");
    if(review.schemaVersion===2)indexAssert((await proposalCatalog(session)).digest===review.proposalCatalogDigest&&(await session.refreshGuard()).capabilitiesDigest===review.capabilitiesDigest,"Private proposal catalog or capability changed before checkpoint.");
    const raw=await store.rawCatalog(),covered=[];
    for(const key of raw.keys){const digest=await store.anchor(key);indexAssert(digest,"Private index catalog changed.");covered.push({key,digest});}
    const header:RemovalCheckpoint={schemaVersion:1,recordType:"learning-removal-checkpoint",operationId:op,binding:session.binding,fenceDigest:removalHash(fence),previousCheckpointDigest:session.guard.checkpoint?removalHash(session.guard.checkpoint):null,coveredAnchors:covered.sort((a,b)=>a.key.localeCompare(b.key,"en")),retiredOperations:[...new Set([...(session.guard.checkpoint?.retiredOperations??[]),...raw.keys.filter(k=>k.startsWith("op.")).map(k=>removalToken("index-operation",k.slice(3)))])].sort(),snapshotDigest:removalHash(snapshot),itemIds:allCopies.map(itemToken).sort()};
    await meta.issue("snapshot",`snapshot.${op}`,snapshot);
    for(const copy of allCopies){
      const itemId=itemToken(copy),common={recordType:"learning-removal-item" as const,operationId:op,itemId,rootIdentity:session.binding.rootIdentity,storageRootIdentity:session.binding.storageRootIdentity,reviewDigest:removalHash(review),fenceDigest:removalHash(fence),checkpointDigest:removalHash(header),expected:copy.expected};
      const item:AnyRemovalItem="path" in copy?{...common,schemaVersion:1,path:copy.path}:{...common,schemaVersion:2,target:copy.target};
      await meta.issue(`items/${itemId}`,`item.${op}.${itemId}`,item);await hook?.("item-prepared",itemId);
    }
    await meta.issue("checkpoint",`checkpoint.${op}`,header);await hook?.("checkpoint-issued",op);return header;
  }finally{await store.close();}
}

async function executeRemoval(session:RemovalSession,identity:Identity,hook?:RemovalCheckpointHook){
  const op=identity.operationId,meta=metadata(session,op,hook);assertNoPendingRemoval(session.guard,op);
  let complete=await meta.read("complete",`complete.${op}`) as Completion|null;
  if(!complete){
    const review=await meta.read("review",`review.${op}`) as AnyRemovalReview|null;indexAssert(review&&same(review.binding,session.binding)&&review.request.operationId===op,"No matching issued removal review is available.");
    let fence=await meta.read("fence",`fence.${op}`) as RemovalFence|null;
    if(!fence){
      const refreshed=await inventoryRemoval({...session,guard:{...session.guard,pending:[]}},review.request,{legacyReview:review.schemaVersion===1});indexAssert(same(refreshed,review),"Issued review is stale before fencing; no payload was deleted.");
      fence={schemaVersion:1,recordType:"learning-removal-fence",operationId:op,binding:session.binding,requestDigest:digestRecord(review.request),reviewDigest:removalHash(review),previousGuardDigest:review.guardDigest,suppression:review.suppression};
      await meta.issue("fence",`fence.${op}`,fence);await hook?.("fence-issued",op);
    }
    const header=await prepareCheckpoint(session,review,fence,hook),results:ItemResult[]=[],items:AnyRemovalItem[]=[];
    const catalog=await session.bridge.request<{keys:string[]}>("removalAnchorList");
    const actual=catalog.keys.filter(key=>key.startsWith(`item.${op}.`)).map(key=>key.slice(`item.${op}.`.length)).sort();indexAssert(same(actual,header.itemIds),"Issued item set differs from the checkpoint; no widened removal is permitted.");
    for(const itemId of header.itemIds){
      const item=await meta.read(`items/${itemId}`,`item.${op}.${itemId}`) as AnyRemovalItem|null;indexAssert(item&&item.itemId===itemId&&item.operationId===op&&item.checkpointDigest===removalHash(header)&&item.fenceDigest===removalHash(fence)&&item.reviewDigest===removalHash(review),"Invalid issued removal item.");
      const selected:AnyRemovalCopy=item.schemaVersion===1?{path:item.path,expected:item.expected,kind:"stage"}:{target:requireCopyTarget(item.target),expected:item.expected,kind:"stage"};
      indexAssert(itemToken(selected)===itemId,"Invalid issued removal target token.");items.push(item);
      let result=await meta.read(`results/${itemId}`,`result.${op}.${itemId}`) as ItemResult|null;
      if(!result){
        await hook?.("item-pending",itemId);
        const removed=await session.bridge.request<NativeRemoval>("removalDelete",{operationId:op,itemId});await hook?.("item-disposed",itemId);
        if(removed.outcome==="Unconfirmed"||removed.after!=="Absent")return report(op,"partial",results.length,header.itemIds.length,["Native disposition is unconfirmed; the exact issued item remains pending. Resume after handle release; changed occupants are preserved."]);
        result={schemaVersion:1,recordType:"learning-removal-result",operationId:op,itemId,itemDigest:removalHash(item),outcome:removed.outcome,after:removed.after,dispositionAccepted:removed.dispositionAccepted,observationErrorCode:removed.observationErrorCode};
        await meta.issue(`results/${itemId}`,`result.${op}.${itemId}`,result);await hook?.("item-acknowledged",itemId);
      }
      indexAssert(result.itemDigest===removalHash(item)&&result.itemId===itemId,"Removal result is misbound.");results.push(result);
      if(result.outcome==="Unconfirmed"||result.after!=="Absent")return report(op,"partial",results.length,header.itemIds.length,["An issued item has an unconfirmed native outcome; preserve all occupants for explicit reconciliation."]);
      indexAssert(await observeCopyTarget(session,copyTarget(selected))===null,"A processed target has a new occupant; it was preserved.");
    }
    const ownStages=await enumerateRemovalFiles(await openIndexStore(session.root,session.container,projectionRequest(identity),undefined,session,op),[`.thoth/local/transactions/removal/${op}`]);
    indexAssert(ownStages.files.size===0&&ownStages.issues.length===0,"Removal metadata retains an unprocessed staged payload.");
    const privateResidual=await proposalResiduals(session);
    if(privateResidual.length)return report(op,"partial",results.length,header.itemIds.length,privateResidual);
    const cleanupItems=[];for(const item of items){const value=await meta.snapshot(`${meta.base}/items/${item.itemId}.json`);indexAssert(value,"Issued item metadata disappeared before completion.");cleanupItems.push({itemId:item.itemId,expected:observation(value)!});}
    complete={schemaVersion:1,recordType:"learning-removal-completion",operationId:op,rootIdentity:session.binding.rootIdentity,storageRootIdentity:session.binding.storageRootIdentity,fenceDigest:removalHash(fence),checkpointDigest:removalHash(header),cleanup:{review:observation(await meta.snapshot(`${meta.base}/review.json`)),items:cleanupItems}};
    await meta.issue("complete",`complete.${op}`,complete);await hook?.("completion-issued",op);
  }
  const residual=[];
  for(const item of complete.cleanup.items){const result=await session.bridge.request<NativeRemoval>("removalCleanup",{operationId:op,kind:"item",itemId:item.itemId});if(result.after!=="Absent")residual.push(`Item metadata ${item.itemId} is unconfirmed.`);}
  if(complete.cleanup.review){const result=await session.bridge.request<NativeRemoval>("removalCleanup",{operationId:op,kind:"review"});if(result.after!=="Absent")residual.push("Review metadata removal is unconfirmed.");}
  await hook?.("metadata-cleaned",op);
  session.guard=await session.refreshGuard();
  residual.push(...await proposalResiduals(session));
  const residualStore=await openIndexStore(session.root,session.container,projectionRequest(identity),undefined,session);
  try{
    const observed=await enumerateRemovalFiles(residualStore,[".thoth/memory",".thoth/local/transactions",".thoth/local/learning-indexes"]);
    for(const [path,item] of observed.files){
      let suppressed=session.guard.suppressedPath(path)||session.guard.suppressedContent(item.expected.sha256);
      if(!suppressed){try{if(path.startsWith(".thoth/memory/lessons/"))suppressed=session.guard.suppressedRequest(decodeLearningRecord(item.bytes).request);else if(path.startsWith(".thoth/memory/lifecycle/")){const r=decodeLifecycleEvent(item.bytes).request;suppressed=session.guard.suppressedLifecycle(r.target.role,r.operationId,r.target);}else if(path.startsWith(".thoth/memory/lifecycle-operations/")){const r=decodeLifecycleReceipt(item.bytes);suppressed=session.guard.suppressedLifecycle(r.target.role,r.operationId,r.target);}}catch{/* Malformed unselected data is never adopted as a delete target. */}}
      if(suppressed)residual.push(`A known removed copy has reappeared (path token ${removalToken("path",path)}); its occupant was preserved.`);
    }
    for(const issue of observed.issues)residual.push(`Residual inventory is incomplete at path token ${removalToken("path",issue.path)}.`);
    const ownership=await indexOwnership(residualStore,identity.projectId,identity.checkoutId);
    for(const key of [...STORED_AGENT_ROLES,"shared" as const]){
      try{
        const bytes=await residualStore.read(indexPath(key)),section=indexSection(bytes),head=ownership.heads.get(key);
        const matching=head?.value.baseline.state==="removed"?!section:head?section?.toString("base64")===head.value.baseline.sectionBase64:!section;
        if(!matching||bytes&&session.guard.suppressedContent(contentOf(bytes).sha256))residual.push(`Generated navigation ${key} has restored or unverified content; its occupant was preserved.`);
      }catch{residual.push(`Generated navigation ${key} could not be verified; its occupant was preserved.`);}
    }
  }finally{await residualStore.close();}
  await session.verify();
  return report(op,residual.length?"partial":"complete",complete.cleanup.items.length,complete.cleanup.items.length,residual);
}
function coverage(){return {processedNamespaces:["curated learning records/captures/lifecycle","learning publication attempts","issued generated indexes and index history","fixed private core-proposal registrations, finals and stages","this removal's actionable metadata"],unscanned:["arbitrary project files not referenced by managed evidence","caller-owned proposal requests and copied output","other private vault namespaces","raw history","Git objects","host chats","backups","other checkouts","external services"],semanticGlobalScan:false};}
function report(operationId:string,status:"complete"|"partial",processed:number,total:number,residual:string[]){return {schemaVersion:1,recordType:"learning-removal-report",operationId,status,items:{processed,total},residual,coverage:coverage(),retainedMetadata:"Domain-separated suppression and operation/item tokens, object/content/security digests, clean ownership snapshot, private anchors and content-free outcomes remain. Validated private proposal registration metadata and the capability marker remain as content-free copy and compatibility metadata. Unknown registration-shaped occupants remain separate unresolved residue. Empty directories retain original operation names; legacy private index anchors retain their original operation keys. Directory-name or private-anchor identifier erasure is not performed.",authorityEdits:"not-performed",limitations:["Namespace absence is point-in-time; no forensic or power-loss erasure claim.","Unknown occupants and partial stages require exact deletion authority; prefix discovery alone never authorizes deletion. Caller-owned request/output copies are not scanned or removed.","Supported helpers consult surviving private state; arbitrary older binaries and malicious same-user code are outside this guarantee."]};}
