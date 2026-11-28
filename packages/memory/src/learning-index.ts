import { STORED_AGENT_ROLES } from "../../contracts/src/index.js";
import { join } from "node:path";
import { contentOf,digestRecord,canonicalJson } from "../../contracts/src/reconciliation.js";
import { INDEX_BOUNDS,exactKeys,indexAssert,indexJson,indexPath,indexSection,inventoryDigest,isIndexKey,parseIndexJson,proposeIndex,renderIndexSection,requireIndexInventory,requireIndexRequest,type IndexBaseline,type IndexInventory,type IndexKey,type IndexRequest } from "../../contracts/src/learning-index.js";
import { inventoryLearningIndexes } from "./index-inventory.js";
import { checkObservation,observation,openIndexStore,type IndexCheckpoint,type IndexObservation,type IndexStore } from "./windows-index-store.js";
import { removalToken } from "../../contracts/src/learning-removal.js";
import type { RemovalSession } from "./removal-session.js";

interface Ownership {schemaVersion:1;recordType:"learning-index-baseline";request:IndexRequest;key:IndexKey;previousSha256:string|null;inventory:IndexInventory;baseline:IndexBaseline;final:IndexObservation|null}
interface Head {value:Ownership;sha256:string}
interface Manifest {schemaVersion:1|2;recordType:"learning-index-operation";request:IndexRequest;binding:unknown;inventory:IndexInventory;targets:{key:IndexKey;previousSha256:string|null}[];guardDigest?:string}
interface Intent {schemaVersion:1;recordType:"learning-index-intent";operationDigest:string;key:IndexKey;before:IndexObservation|null;after:IndexObservation;replacement:string;original:string;previousSha256:string|null}
type Outcome="current"|"unchanged"|"locally-removed"|"conflict"|"aborted-stale";
interface TargetResult {schemaVersion:1;recordType:"learning-index-result";operationDigest:string;key:IndexKey;outcome:Outcome;reason:string;baselineSha256:string|null}
const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
const hash=(value:unknown)=>contentOf(indexJson(value)).sha256;
const basenamePath=(key:IndexKey,op:string)=>`.thoth/memory/index-state/${key}/${op}.json`;
const basePath=(op:string)=>`.thoth/local/learning-indexes/${op}`;
const bindingOf=(store:IndexStore)=>({projectRoot:store.binding.projectRoot,rootIdentity:store.binding.rootIdentity,storageRoot:store.binding.storageRoot,storageRootIdentity:store.binding.storageRootIdentity});
function manifestValue(value:unknown,store:IndexStore):Manifest{
  const version=(value as Manifest)?.schemaVersion;
  exactKeys(value,["schemaVersion","recordType","request","binding","inventory","targets",...(version===2?["guardDigest"]:[])]);const request=requireIndexRequest(value.request),inventory=requireIndexInventory(value.inventory);
  indexAssert((value.schemaVersion===1||value.schemaVersion===2&&typeof value.guardDigest==="string"&&/^[a-f0-9]{64}$/.test(value.guardDigest))&&value.recordType==="learning-index-operation"&&same(value.binding,bindingOf(store))&&inventory.projectId===request.projectId,"Invalid index operation binding.");indexAssert(Array.isArray(value.targets)&&value.targets.length<=STORED_AGENT_ROLES.length+1,"Invalid index target list.");const keys=new Set<string>();
  for(const target of value.targets){exactKeys(target,["key","previousSha256"]);indexAssert(isIndexKey(target.key)&&!keys.has(target.key)&&(target.previousSha256===null||typeof target.previousSha256==="string"&&/^[a-f0-9]{64}$/.test(target.previousSha256)),"Invalid or duplicate index destination.");keys.add(target.key);}
  return value as unknown as Manifest;
}
function resultValue(value:unknown,manifest:Manifest,key:IndexKey,all:Map<string,Head>):TargetResult{
  exactKeys(value,["schemaVersion","recordType","operationDigest","key","outcome","reason","baselineSha256"]);
  indexAssert(value.schemaVersion===1&&value.recordType==="learning-index-result"&&value.operationDigest===hash(manifest)&&value.key===key&&typeof value.outcome==="string"&&["current","unchanged","locally-removed","conflict","aborted-stale"].includes(value.outcome)&&typeof value.reason==="string"&&value.reason.length>0&&value.reason.length<=1024,"Unsupported index result.");
  const target=manifest.targets.find(target=>target.key===key);indexAssert(target,"Result is outside operation membership.");
  const baseline=value.baselineSha256===null?undefined:typeof value.baselineSha256==="string"?all.get(value.baselineSha256):undefined;
  indexAssert(value.baselineSha256===null||baseline?.value.key===key,"Result ownership reference is unavailable.");
  if(value.outcome==="current")indexAssert(baseline?.value.request.operationId===manifest.request.operationId&&baseline.value.baseline.state==="installed"&&same(baseline.value.inventory,manifest.inventory),"Published result lacks matching ownership.");
  else if(value.outcome==="locally-removed")indexAssert(baseline?.value.baseline.state==="removed","Removed result lacks removed ownership.");
  else indexAssert(value.baselineSha256===target.previousSha256,"Nonpublishing result advanced ownership.");
  return value as unknown as TargetResult;
}
async function completionValue(store:IndexStore,manifest:Manifest,all:Map<string,Head>){
  const op=manifest.request.operationId,value=await store.readAnchored(`${basePath(op)}/done.json`,`result.complete.${op}`);if(value===null)return null;
  exactKeys(value,["schemaVersion","recordType","operationDigest","results"]);indexAssert(value.schemaVersion===1&&value.recordType==="learning-index-completion"&&value.operationDigest===hash(manifest)&&Array.isArray(value.results)&&value.results.length===manifest.targets.length,"Unsupported or incomplete index completion.");
  for(let index=0;index<manifest.targets.length;index++){const key=manifest.targets[index]!.key,result=resultValue(value.results[index],manifest,key,all),issued=await store.readAnchored(`${basePath(op)}/${key}/result.json`,`result.target.${op}.${key}`);indexAssert(same(issued,result),"Completion differs from issued target results.");}
  return value;
}
export async function indexOwnership(store:IndexStore,projectId:string,checkoutId:string){
  const catalog=await store.catalog(),all=new Map<string,Head>(),byKey=new Map<IndexKey,Head[]>();
  for(const head of store.guard.ownership?.heads??[]){all.set(head.sha256,head);byKey.set(head.value.key,[head]);}
  for(const key of catalog.keys.filter(key=>key.startsWith("baseline."))){
    const split=key.lastIndexOf("."),role=key.slice(split+1),op=key.slice(9,split);indexAssert(isIndexKey(role),"Unknown privately issued baseline key.");
    const value=await store.readAnchored(basenamePath(role,op),key);exactKeys(value,["schemaVersion","recordType","request","key","previousSha256","inventory","baseline","final"]);
    const request=requireIndexRequest(value.request),inventory=requireIndexInventory(value.inventory);indexAssert(request.operationId===op&&request.projectId===projectId&&request.checkoutId===checkoutId&&value.key===role&&value.schemaVersion===1&&value.recordType==="learning-index-baseline","Baseline ownership identity mismatch.");
    exactKeys(value.baseline,["sectionBase64","state"]);indexAssert(typeof value.baseline.sectionBase64==="string"&&(value.baseline.state==="installed"||value.baseline.state==="removed"),"Invalid ownership section.");const section=Buffer.from(value.baseline.sectionBase64,"base64");indexAssert(section.toString("base64")===value.baseline.sectionBase64&&["\n","\r\n"].some(nl=>renderIndexSection(inventory,role,nl as "\n"|"\r\n").equals(section)),"Baseline section is not the exact derived navigation.");checkObservation(value.final);
    indexAssert(value.previousSha256===null||typeof value.previousSha256==="string"&&/^[a-f0-9]{64}$/.test(value.previousSha256),"Invalid predecessor ownership digest.");
    const head={value:value as unknown as Ownership,sha256:hash(value)};all.set(head.sha256,head);const list=byKey.get(role)??[];list.push(head);byKey.set(role,list);
  }
  const heads=new Map<IndexKey,Head>();
  for(const [key,list] of byKey){const successors=new Set<string>();let roots=0;for(const entry of list){const previous=entry.value.previousSha256;if(previous===null){roots++;continue;}indexAssert(all.get(previous)?.value.key===key&&!successors.has(previous),"Missing or branching index baseline chain.");successors.add(previous);}const final=list.filter(entry=>!successors.has(entry.sha256));indexAssert(roots===1&&final.length===1,"Ambiguous index ownership chain.");let cursor:Head|undefined=final[0],visited=0;while(cursor){indexAssert(++visited<=list.length,"Cyclic ownership chain.");cursor=cursor.value.previousSha256?all.get(cursor.value.previousSha256):undefined;}indexAssert(visited===list.length,"Disconnected ownership chain.");heads.set(key,final[0]!);}
  return {heads,all,catalog};
}

/** Complete issued history must be validated before any body may be covered by a checkpoint. */
export async function inspectIndexHistory(store:IndexStore,projectId:string,checkoutId:string){
  const state=await indexOwnership(store,projectId,checkoutId),known=new Map<string,string>();
  for(const key of state.catalog.keys.filter(key=>key.startsWith("op."))){
    const op=key.slice(3),manifest=manifestValue(await store.readAnchored(`${basePath(op)}/request.json`,key),store);
    indexAssert(manifest.request.operationId===op&&manifest.request.projectId===projectId&&manifest.request.checkoutId===checkoutId,"Foreign issued index operation.");
    known.set(key,`${basePath(op)}/request.json`);known.set(`result.complete.${op}`,`${basePath(op)}/done.json`);
    for(const target of manifest.targets){
      const prefix=`${basePath(op)}/${target.key}`;
      known.set(`intent.${op}.${target.key}`,`${prefix}/intent.json`);known.set(`result.target.${op}.${target.key}`,`${prefix}/result.json`);known.set(`baseline.${op}.${target.key}`,basenamePath(target.key,op));
      for(const edge of ["retain","publish","restore"])known.set(`intent.${op}.${target.key}.${edge}`,`${prefix}/${edge}.json`);
    }
    indexAssert(await completionValue(store,manifest,state.all),"Pending index work must finish before removal review.");
  }
  const anchors:{key:string;digest:string;path:string}[]=[];
  for(const key of state.catalog.keys){const path=known.get(key);indexAssert(path,"Unknown issued index anchor.");await store.readAnchored(path,key);const digest=await store.anchor(key);indexAssert(digest,"Index anchor disappeared.");anchors.push({key,digest,path});}
  return {...state,anchors};
}

/** Explicit integrator; this never creates a lesson or changes installation generations. */
export async function rebuildLearningIndexes(projectRoot:string,storageRoot:string,input:unknown,options:{resume?:boolean;checkpoint?:IndexCheckpoint;session?:RemovalSession;removalOperation?:string}={}){
  const request=structuredClone(requireIndexRequest(input)),store=await openIndexStore(projectRoot,storageRoot,request,options.checkpoint,options.session,options.removalOperation),op=request.operationId;
  const checkpoint=async(name:string,key:string)=>{await options.checkpoint?.(name,key);};
  try{
    if(store.guard.checkpoint?.retiredOperations.includes(removalToken("index-operation",op)))return {schemaVersion:1,recordType:"learning-index-report",operationId:op,status:"superseded-by-removal",targets:[],inventory:{digest:null,current:false,memberCount:0},scope:{projectId:request.projectId,checkoutId:request.checkoutId,projectRoot:store.root,storageRoot:store.binding.storageRoot},recordPersistence:"not-changed",authorityReferenceRefresh:"not-performed",retained:null,limitations:["This historical operation was covered by an issued removal checkpoint. No old public body was read and no restore was attempted."]};
    const state=await indexOwnership(store,request.projectId,request.checkoutId),opKeys=state.catalog.keys.filter(key=>key.startsWith("op."));
    indexAssert(opKeys.length<=INDEX_BOUNDS.operations,"Index operation retention limit reached.");
    const knownAnchors=new Map<string,string>();
    for(const key of opKeys){const priorOp=key.slice(3),manifest=manifestValue(await store.readAnchored(`${basePath(priorOp)}/request.json`,key),store);indexAssert(manifest.request.operationId===priorOp&&manifest.request.projectId===request.projectId&&manifest.request.checkoutId===request.checkoutId,"Foreign privately issued index operation.");knownAnchors.set(key,`${basePath(priorOp)}/request.json`);knownAnchors.set(`result.complete.${priorOp}`,`${basePath(priorOp)}/done.json`);
      for(const target of manifest.targets){const prefix=`${basePath(priorOp)}/${target.key}`;knownAnchors.set(`intent.${priorOp}.${target.key}`,`${prefix}/intent.json`);knownAnchors.set(`result.target.${priorOp}.${target.key}`,`${prefix}/result.json`);knownAnchors.set(`baseline.${priorOp}.${target.key}`,basenamePath(target.key,priorOp));for(const edge of ["retain","publish","restore"])knownAnchors.set(`intent.${priorOp}.${target.key}.${edge}`,`${prefix}/${edge}.json`);}
      const done=await completionValue(store,manifest,state.all);if(priorOp!==op)indexAssert(done!==null,`Resume pending index operation ${priorOp} before starting another.`);
    }
    for(const key of state.catalog.keys){const path=knownAnchors.get(key);indexAssert(path,"Unknown privately issued index metadata.");await store.readAnchored(path,key);}
    const manifestPath=`${store.base}/request.json`,issued=await store.readAnchored(manifestPath,`op.${op}`);let manifest:Manifest;
    if(issued){manifest=manifestValue(issued,store);indexAssert(same(manifest.request,request),"Index operation ID binds another request.");}
    else{
      indexAssert(!options.resume,"No issued index operation exists to resume.");indexAssert(opKeys.length<INDEX_BOUNDS.operations,"The initial index store retains at most 32 lifetime operations; explicit cleanup is not implemented.");await store.reserve();
      const inventory=await inventoryLearningIndexes(store.root,request.projectId,store.read,store.guard);indexAssert(inventory.complete,`Incomplete learning inventory: ${inventory.issues.join(" ")}`);
      const keys=new Set<IndexKey>([...inventory.inventory.members.map(member=>member.role),...state.heads.keys(),"shared"]);
      manifest={schemaVersion:2,recordType:"learning-index-operation",guardDigest:store.guard.digest,request,binding:bindingOf(store),inventory:inventory.inventory,targets:[...keys].sort((a,b)=>a==="shared"?1:b==="shared"?-1:a.localeCompare(b)).map(key=>({key,previousSha256:state.heads.get(key)?.sha256??null}))};
      // An operation is privately issued only after its complete inventory and bounded target set are established.
      await store.anchored(manifestPath,`op.${op}`,manifest);await checkpoint("operation-issued",op);
    }
    const operationDigest=hash(manifest),boundDigest=inventoryDigest(manifest.inventory),results:TargetResult[]=[];
    const largestResults=manifest.targets.map(target=>({schemaVersion:1,recordType:"learning-index-result",operationDigest,key:target.key,outcome:"aborted-stale",reason:"x".repeat(1024),baselineSha256:"f".repeat(64)}));
    indexAssert(indexJson({schemaVersion:1,recordType:"learning-index-completion",operationDigest,results:largestResults}).length<=INDEX_BOUNDS.receiptBytes,"Bounded terminal metadata cannot fit; no target mutation is permitted.");
    const fresh=async()=>{const current=await inventoryLearningIndexes(store.root,request.projectId,store.read,store.guard);return current.complete&&current.digest===boundDigest&&(manifest.schemaVersion===1?store.guard.fences.length===0:manifest.guardDigest===store.guard.digest);};
    for(const target of manifest.targets){
      const key=target.key,path=indexPath(key),targetBase=`${store.base}/${key}`,resultPath=`${targetBase}/result.json`,resultKey=`result.target.${op}.${key}`;
      const existingResult=await store.readAnchored(resultPath,resultKey);if(existingResult){results.push(resultValue(existingResult,manifest,key,state.all));continue;}
      const previous=target.previousSha256?state.all.get(target.previousSha256):undefined;indexAssert(!target.previousSha256||previous?.value.key===key,"Expected ownership baseline is unavailable.");
      const head=state.heads.get(key);indexAssert((head?.sha256??null)===(target.previousSha256??null)||head?.value.request.operationId===op,"Index ownership advanced outside this operation.");
      const finish=async(outcome:Outcome,reason:string,baselineSha256:string|null=target.previousSha256)=>{const value:TargetResult={schemaVersion:1,recordType:"learning-index-result",operationDigest,key,outcome,reason,baselineSha256};await store.anchored(resultPath,resultKey,value);results.push(value);await checkpoint("target-complete",key);};
      const baselineValue=(baseline:IndexBaseline,inventory:IndexInventory,final:IndexObservation|null):Ownership=>({schemaVersion:1,recordType:"learning-index-baseline",request,key,previousSha256:target.previousSha256,inventory,baseline,final});
      const baselineFits=(baseline:IndexBaseline,inventory:IndexInventory,final:IndexObservation|null)=>indexJson(baselineValue(baseline,inventory,final)).length<=INDEX_BOUNDS.receiptBytes;
      const recordBaseline=async(baseline:IndexBaseline,inventory:IndexInventory,final:IndexObservation|null)=>{const value=baselineValue(baseline,inventory,final);await store.anchored(basenamePath(key,op),`baseline.${op}.${key}`,value);return hash(value);};
      let intent:Intent|undefined;const intentPath=`${targetBase}/intent.json`,intentKey=`intent.${op}.${key}`,candidate=await store.read(intentPath);
      if(candidate){
        const value=parseIndexJson(candidate);exactKeys(value,["schemaVersion","recordType","operationDigest","key","before","after","replacement","original","previousSha256"]);
        indexAssert(value.schemaVersion===1&&value.recordType==="learning-index-intent"&&value.operationDigest===operationDigest&&value.key===key&&value.previousSha256===target.previousSha256&&value.original===`${store.slots}/${key}/original`,"Index intent escaped its operation or target.");checkObservation(value.before);checkObservation(value.after);indexAssert(value.after!==null&&typeof value.replacement==="string"&&value.replacement.startsWith(`${store.slots}/attempts/`)&&/^[-a-f0-9]{36}\/replacement$/.test(value.replacement.slice(`${store.slots}/attempts/`.length)),"Invalid index replacement slot.");intent=value as unknown as Intent;
      }else{
        if(!await fresh()){await finish("aborted-stale","Inventory changed before index preparation.");continue;}
        const before=await store.snapshot(path),proposal=proposeIndex(before?Buffer.from(before.contentBase64,"base64"):null,previous?.value.baseline??null,manifest.inventory,key);
        if(proposal.status==="conflict"){await finish("conflict",proposal.reason);continue;}
        if(proposal.status==="locally-removed"){
          if(!baselineFits({...previous!.value.baseline,state:"removed"},previous!.value.inventory,observation(before))){await finish("conflict","Removed ownership receipt exceeds the 1 MiB bound; target preserved.");continue;}
          const baselineSha256=previous!.value.baseline.state==="removed"?previous!.sha256:await recordBaseline({...previous!.value.baseline,state:"removed"},previous!.value.inventory,observation(before));await finish("locally-removed",proposal.reason,baselineSha256);continue;
        }
        if(proposal.status==="unchanged"){await finish("unchanged",proposal.reason);continue;}
        await store.reserve();const staged=await store.stage(proposal.after!,path);await checkpoint("replacement-staged",key);
        indexAssert(same(observation(await store.snapshot(path)),observation(before)),"Whole index changed during staging.");
        intent={schemaVersion:1,recordType:"learning-index-intent",operationDigest,key,before:observation(before),after:observation(staged.snapshot)!,replacement:staged.path,original:`${store.slots}/${key}/original`,previousSha256:target.previousSha256};
      }
      const intentDigest=hash(intent),anchor=await store.anchor(intentKey);indexAssert(anchor===null||anchor===intentDigest,"Index intent differs from its private anchor.");
      let targetSnapshot=await store.snapshot(path),original=await store.snapshot(intent.original),replacement=await store.snapshot(intent.replacement);
      const atBefore=same(observation(targetSnapshot),intent.before)&&original===null&&same(observation(replacement),intent.after);
      const atGap=targetSnapshot===null&&same(observation(original),intent.before)&&same(observation(replacement),intent.after);
      const atAfter=same(observation(targetSnapshot),intent.after)&&same(observation(original),intent.before)&&replacement===null;
      indexAssert(atBefore||atGap||atAfter,"Unknown index target or recovery-slot occupant; all objects were preserved.");
      const originalBytes=intent.before?Buffer.from((atBefore?targetSnapshot:original)!.contentBase64,"base64"):null;
      const reconstructed=proposeIndex(originalBytes,previous?.value.baseline??null,manifest.inventory,key);indexAssert(reconstructed.status==="proposed"&&contentOf(reconstructed.after!).sha256===intent.after.sha256,"Intent is not the exact permitted section/exterior proposal.");
      if(!baselineFits({state:"installed",sectionBase64:reconstructed.section!.toString("base64")},manifest.inventory,intent.after)){
        indexAssert(atBefore,"Oversized baseline found in an already moved operation; retained state requires explicit review.");await finish("conflict","Installed ownership receipt exceeds the 1 MiB bound; target preserved.");continue;
      }
      indexAssert((atAfter?Buffer.from(targetSnapshot!.contentBase64,"base64"):Buffer.from(replacement!.contentBase64,"base64")).equals(reconstructed.after!),"Replacement bytes differ from reconstructed navigation.");
      if(!anchor){indexAssert(atBefore,"Unissued intent cannot authorize a moved target.");
        const metadata=intent.before??observation((await store.stage(reconstructed.after!,path)).snapshot)!;
        indexAssert(intent.after.securitySha256===metadata.securitySha256&&intent.after.attributes===metadata.attributes,"Replacement metadata differs from the target-derived native policy.");
        await store.anchored(intentPath,intentKey,intent);await checkpoint("intent-issued",key);}
      const edge=async(name:"retain"|"publish"|"restore",previousEdge:string)=>{
        const value={schemaVersion:1,recordType:"learning-index-edge",intentDigest,edge:name,previous:previousEdge};await store.anchored(`${targetBase}/${name}.json`,`${intentKey}.${name}`,value);await checkpoint(`${name}-pending`,key);return hash(value);
      };
      const retainValue={schemaVersion:1,recordType:"learning-index-edge",intentDigest,edge:"retain",previous:intentDigest},retainDigest=hash(retainValue);
      const publishValue={schemaVersion:1,recordType:"learning-index-edge",intentDigest,edge:"publish",previous:retainDigest};
      if(atAfter){indexAssert(await store.anchor(`${intentKey}.publish`)===hash(publishValue)&&await store.anchor(`${intentKey}.retain`)===retainDigest,"Unissued publication cannot establish index ownership.");}
      else{
        const isFresh=await fresh();
        if(!isFresh){
          if(!atBefore){indexAssert(await store.anchor(`${intentKey}.retain`)===retainDigest,"Unissued retention cannot be restored as an operation.");await edge("restore",await store.anchor(`${intentKey}.publish`)??retainDigest);if(intent.before)await store.move(intent.original,path,intent.before);await checkpoint("restore-moved",key);}
          await finish("aborted-stale","Inventory changed; exact original was restored or preserved.");continue;
        }
        if(atBefore&&await store.anchor(`${intentKey}.restore`)!==null){await finish("aborted-stale","Previously requested restoration is complete; forward publication remains cancelled.");continue;}
        if(atBefore){await edge("retain",intentDigest);indexAssert(await fresh(),"Inventory changed before retention; resume to reconcile.");if(intent.before)await store.move(path,intent.original,intent.before);await checkpoint("retain-moved",key);}
        else indexAssert(await store.anchor(`${intentKey}.retain`)===retainDigest,"Unknown retained original.");
        // An interrupted requested restoration never resumes forward publication.
        if(await store.anchor(`${intentKey}.restore`)!==null||!await fresh()){
          await edge("restore",await store.anchor(`${intentKey}.publish`)??retainDigest);if(intent.before)await store.move(intent.original,path,intent.before);await checkpoint("restore-moved",key);await finish("aborted-stale","Restored original after inventory change.");continue;
        }
        await edge("publish",retainDigest);
        if(!await fresh()){await edge("restore",hash(publishValue));if(intent.before)await store.move(intent.original,path,intent.before);await checkpoint("restore-moved",key);await finish("aborted-stale","Restored original after final inventory recheck.");continue;}
        await store.move(intent.replacement,path,intent.after);await checkpoint("publish-moved",key);
      }
      const final=await store.snapshot(path);indexAssert(same(observation(final),intent.after),"Published index readback differs from issued object.");const baselineSha256=await recordBaseline({state:"installed",sectionBase64:reconstructed.section!.toString("base64")},manifest.inventory,intent.after);await finish("current","Bound navigation snapshot published and read back.",baselineSha256);
    }
    const inventoryCurrent=await fresh(),done={schemaVersion:1,recordType:"learning-index-completion",operationDigest,results};await store.anchored(`${store.base}/done.json`,`result.complete.${op}`,done);await store.verify();
    const currentOwnership=await indexOwnership(store,request.projectId,request.checkoutId),targets=[];
    for(const item of results){const head=currentOwnership.heads.get(item.key);let observed="unowned";
      try{const section=indexSection(await store.read(indexPath(item.key)));observed=head?(section?(head.value.baseline.state==="removed"?"reappeared":section.equals(Buffer.from(head.value.baseline.sectionBase64,"base64"))?"matching":"edited"):"removed"):section?"unowned-section":"unowned";}catch{observed="malformed";}
      targets.push({...item,path:indexPath(item.key),observed,ownershipAdvanced:!!head&&head.sha256!==item.baselineSha256,freshness:inventoryCurrent?"snapshot-matching":"stale-snapshot"});
    }
    const drift=targets.some(item=>["edited","malformed","reappeared","unowned-section"].includes(item.observed)||item.observed==="removed"&&!["locally-removed","aborted-stale","conflict"].includes(item.outcome));
    const privateCatalog=await store.catalog(),originals=[];for(const target of manifest.targets){const path=`${store.slots}/${target.key}/original`;originals.push({path,observation:observation(await store.snapshot(path))});}
    return {schemaVersion:1,recordType:"learning-index-report",operationId:op,scope:{projectId:request.projectId,checkoutId:request.checkoutId,projectRoot:store.root,storageRoot:store.binding.storageRoot},status:drift||results.some(item=>item.outcome==="conflict")?"partial":results.some(item=>item.outcome==="aborted-stale")||!inventoryCurrent?"stale":"complete",inventory:{digest:boundDigest,current:inventoryCurrent,memberCount:manifest.inventory.members.length},targets,recordPersistence:"not-changed",authorityReferenceRefresh:"not-performed",retained:{operation:store.base,slots:store.slots,originals,privateAnchors:{...privateCatalog,retainedStages:privateCatalog.retainedStages.map(path=>join(store.container,path))},attemptDirectories:store.retained,payloadInventory:"not-enumerated",sourceMembership:manifest.inventory.members.map(member=>({path:member.path,sha256:member.sha256}))},limitations:["Navigation snapshots are not current-policy or applicability assertions.","No lesson was saved by this command; recall never repairs indexes. Authority/source-reference refresh requires its established coordination workflow.","Initial retention is bounded to 32 lifetime operations, 128 project staging attempts per operation, and 4096 private anchor files; standalone index rebuild does not remove retained copies. Explicit learning-remove performs governed project-copy cleanup; private anchors still consume capacity. New work is refused before reserved recovery capacity is consumed.","Complete matching native stages can be retried. Interrupted writes leaving partial or unknown stage bytes stop for explicit retained-state review; unlimited crashes and automatic cleanup are not supported.","The cooperative checkout lock and point-in-time checks do not prevent arbitrary later out-of-band edits. Power-loss recovery is not claimed. Deletion is a separate reviewed learning-remove action."]};
  }finally{await store.close();}
}
