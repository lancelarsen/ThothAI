import { opendir } from "node:fs/promises";
import { join } from "node:path";
import { resolveArtifactPath } from "../../filesystem/src/project-files.js";
import { canonicalJson,contentOf,digestRecord } from "../../contracts/src/reconciliation.js";
import { capturePath, learningCaptureBytes, learningReceiptBytes } from "../../contracts/src/learning.js";
import { lifecycleCapturePath,lifecycleReceiptPath,lifecycleReceipt } from "../../contracts/src/learning-lifecycle.js";
import { indexAssert,indexPath,indexSection,proposeIndex,parseIndexJson } from "../../contracts/src/learning-index.js";
import { emptySuppression,REMOVAL_BOUNDS,removalHash,removalToken,requireRemovalReviewV2Diagnostics,type RemovalCopy,type RemovalRequest,type RemovalReview } from "../../contracts/src/learning-removal.js";
import { scanLearningState,type EffectiveEntry } from "./learning-state.js";
import { inventoryLearningIndexes } from "./index-inventory.js";
import { inspectIndexHistory } from "./learning-index.js";
import { openIndexStore,observation,type IndexStore } from "./windows-index-store.js";
import { removalFilter } from "./removal-guard.js";
import type { RemovalSession } from "./removal-session.js";
import type { AnyRemovalReview } from "../../contracts/src/learning-removal.js";
import { inventoryProposalCopies } from "./proposal-copies.js";

export async function enumerateRemovalFiles(store:IndexStore,bases:string[]) {
  const files=new Map<string,{bytes:Buffer;expected:NonNullable<ReturnType<typeof observation>>}>(),issues:{path:string;reason:string}[]=[];
  let count=0,total=0;
  async function visit(path:string,depth:number):Promise<void>{
    indexAssert(depth<=REMOVAL_BOUNDS.depth,"Removal inventory depth exceeded.");
    try{
      await resolveArtifactPath(store.root,`${path}/probe`,{allowMissingLeaf:true});
      for await(const entry of await opendir(join(store.root,path))){
        indexAssert(++count<=REMOVAL_BOUNDS.files,"Removal inventory entry bound exceeded.");const child=`${path}/${entry.name}`;
        if(entry.isDirectory())await visit(child,depth+1);
        else if(entry.isFile()){
          try{const value=await store.snapshot(child);indexAssert(value,"Removal inventory occupant disappeared.");const bytes=Buffer.from(value.contentBase64,"base64");total+=bytes.length;indexAssert(total<=REMOVAL_BOUNDS.totalBytes,"Removal inventory byte bound exceeded.");files.set(child,{bytes,expected:observation(value)!});}
          catch(error){if(total>REMOVAL_BOUNDS.totalBytes)throw error;issues.push({path:child,reason:(error as Error).message});}
        }else issues.push({path:child,reason:"Unsupported nonordinary inventory occupant."});
      }
    }catch(error){if(!["missing-parent","missing-file","ENOENT"].includes((error as {code?:string}).code??""))throw error;}
  }
  for(const base of bases)await visit(base,0);
  return {files,issues};
}
function exterior(bytes:Buffer):Buffer {
  const section=indexSection(bytes);if(!section)return bytes;const offset=bytes.indexOf(section);return Buffer.concat([bytes.subarray(0,offset),bytes.subarray(offset+section.length)]);
}
export async function inventoryRemoval(session:RemovalSession,request:RemovalRequest,options:{legacyReview?:boolean}={}):Promise<AnyRemovalReview> {
  const project=await inventoryProjectRemoval(session,request);
  const legacySuppression=JSON.parse(canonicalJson(project.suppression)) as typeof project.suppression;
  const privateCopies=await inventoryProposalCopies(session,project.suppression);
  const payloadWithoutBarrier=session.guard.capabilities.length===0&&privateCopies.catalog.entries.find(entry=>entry.kind!=="registration");
  if(payloadWithoutBarrier)privateCopies.unresolved.push({target:{store:"core-proposal",operationKey:payloadWithoutBarrier.operationKey,kind:payloadWithoutBarrier.kind as "draft"|"dossier"|"manifest",stageToken:payloadWithoutBarrier.stageToken},reason:"Private proposal payload exists without its required capability barrier."});
  for(const key of Object.keys(project.suppression) as (keyof typeof project.suppression)[])project.suppression[key]=[...new Set(project.suppression[key])].sort();
  if(options.legacyReview){indexAssert(privateCopies.copies.length===0&&privateCopies.unresolved.length===0,"Legacy pending removal cannot omit new private proposal copies.");return {...project,suppression:legacySuppression};}
  if(session.guard.capabilities.length===0&&privateCopies.copies.length===0&&privateCopies.unresolved.length===0)return {...project,suppression:legacySuppression};
  const review:AnyRemovalReview={...project,schemaVersion:2,capabilitiesDigest:session.guard.capabilitiesDigest,proposalCatalogDigest:privateCopies.catalog.digest,copies:[...project.copies.map(copy=>({target:{store:"project" as const,path:copy.path},expected:copy.expected,kind:copy.kind})),...privateCopies.copies],unresolved:[...project.unresolved,...privateCopies.unresolved]};
  requireRemovalReviewV2Diagnostics(review);return review;
}
async function inventoryProjectRemoval(session:RemovalSession,request:RemovalRequest):Promise<RemovalReview> {
  const indexRequest={schemaVersion:1 as const,recordType:"learning-index-request" as const,operationId:`removal-${removalToken("operation",request.operationId).slice(0,48)}`,projectId:request.projectId,checkoutId:request.checkoutId};
  const store=await openIndexStore(session.root,session.container,indexRequest,undefined,session);
  try{
    const state=await scanLearningState(store.root,request.projectId,store.read,undefined,session.guard);
    indexAssert(state.complete,"Complete canonical learning and lifecycle coverage is required for removal review.");
    const history=await inspectIndexHistory(store,request.projectId,request.checkoutId),selected=new Set<EffectiveEntry>(),closureIssues=new Map<string,string>();
    for(const target of request.targets){const entry=state.entries.find(e=>e.record.request.role===target.role&&e.record.request.recordId===target.recordId&&e.sha256===target.sha256);indexAssert(entry,"An exact requested removal revision is missing or changed.");selected.add(entry);}
    const curatedSources=new Map<EffectiveEntry,string[]>();
    for(const entry of state.entries){
      const r=entry.record.request,refs=[{path:entry.path,sha256:entry.sha256},{path:`.thoth/memory/operations/${r.operationId}.json`,sha256:contentOf(learningReceiptBytes(r)).sha256}];
      const capture=learningCaptureBytes(r);if(capture)refs.push({path:capturePath(r.recordId),sha256:contentOf(capture).sha256});
      for(const event of state.events){const e=event.event.request;if(e.target.role!==r.role||e.target.recordId!==r.recordId||e.target.sha256!==entry.sha256)continue;
        refs.push({path:event.path,sha256:event.sha256},{path:lifecycleReceiptPath(e.target.role,e.operationId),sha256:contentOf(Buffer.from(canonicalJson(lifecycleReceipt(e))+"\n")).sha256});
        if(e.capture)refs.push({path:lifecycleCapturePath(e.target.role,e.eventId),sha256:contentOf(Buffer.from(canonicalJson(e.capture)+"\n")).sha256});
      }
      curatedSources.set(entry,refs.map(ref=>canonicalJson(ref)));
    }
    let changed=true;
    while(changed){
      changed=false;
      const parents=[...selected],selectedSources=new Set(parents.flatMap(parent=>curatedSources.get(parent)!));
      for(const entry of state.entries){
        if(selected.has(entry))continue;const r=entry.record.request;
        const sameDecision=parents.some(parent=>{const p=parent.record.request;return r.role===p.role&&r.scopeDirectory===p.scopeDirectory&&r.decisionKey===p.decisionKey;});
        const revisions=[...r.derivedFrom,...(r.predecessor?[r.predecessor]:[])],sources=[...r.sources,...r.dependencies,...(r.schemaVersion===2?r.transition.intent.sources:[])];
        const selectedRevision=(ref:{recordId:string;sha256:string})=>parents.some(parent=>r.role===parent.record.request.role&&ref.recordId===parent.record.request.recordId&&ref.sha256===parent.sha256);
        const selectedSource=(ref:{path:string;sha256:string})=>selectedSources.has(canonicalJson(ref));
        const derived=revisions.some(selectedRevision)||sources.some(selectedSource);
        if(!sameDecision&&derived&&(revisions.some(ref=>!selectedRevision(ref))||sources.some(ref=>!selectedSource(ref)))){
          closureIssues.set(entry.path,"Derived record also has unselected support; its mixed content requires explicit scope resolution and was preserved.");continue;
        }
        if(sameDecision||derived){selected.add(entry);closureIssues.delete(entry.path);changed=true;}
      }
    }
    const suppression=emptySuppression(),kinds=new Map<string,RemovalCopy["kind"]>(),expectedContents=new Map<string,Buffer>(),operations=new Set<string>(),needles=new Set<string>();
    const path=(value:string,kind:RemovalCopy["kind"],expected?:unknown)=>{kinds.set(value,kind);if(expected!==undefined)expectedContents.set(value,Buffer.from(canonicalJson(expected)+"\n"));suppression.paths.push(removalToken("path",value));};
    for(const entry of selected){const r=entry.record.request;
      path(entry.path,"record");path(`.thoth/memory/operations/${r.operationId}.json`,"operation",JSON.parse(learningReceiptBytes(r).toString("utf8")));
      const capture=learningCaptureBytes(r);if(capture)path(capturePath(r.recordId),"capture",JSON.parse(capture.toString("utf8")));
      suppression.records.push(removalToken("record",[r.role,r.recordId]));suppression.requests.push(removalToken("request",digestRecord(r)));suppression.decisions.push(removalToken("decision",[r.role,r.scopeDirectory,r.decisionKey]));suppression.operations.push(removalToken("save-operation",r.operationId));operations.add(`.thoth/local/transactions/learning-${r.operationId}/`);
      for(const text of [r.claim.text,r.claim.rationale,r.capture?.text])if(text&&text.length>=8)needles.add(text);
      if(r.schemaVersion===2)for(const text of [r.transition.intent.reason.text,r.transition.intent.capture?.text])if(text&&text.length>=8)needles.add(text);
    }
    for(const event of state.events){const r=event.event.request;if(![...selected].some(entry=>entry.record.request.role===r.target.role&&entry.record.request.recordId===r.target.recordId&&entry.sha256===r.target.sha256))continue;
      path(event.path,"lifecycle");path(lifecycleReceiptPath(r.target.role,r.operationId),"operation",lifecycleReceipt(r));if(r.capture)path(lifecycleCapturePath(r.target.role,r.eventId),"capture",r.capture);operations.add(`.thoth/local/transactions/lifecycle/${r.target.role}/${r.operationId}/`);suppression.operations.push(removalToken("lifecycle-operation",[r.target.role,r.operationId]));
      for(const text of [r.reason.text,r.capture?.text])if(text&&text.length>=8)needles.add(text);
    }
    const scanned=await enumerateRemovalFiles(store,[".thoth/memory",".thoth/local/transactions",".thoth/local/learning-indexes"]),unresolved=[...scanned.issues,...[...closureIssues].map(([path,reason])=>({path,reason}))],copies:RemovalCopy[]=[];
    const knownPayloads=new Set<string>();
    for(const [name,kind] of kinds){const item=scanned.files.get(name);if(item){const expected=expectedContents.get(name);if(expected&&!expected.equals(item.bytes)){unresolved.push({path:name,reason:"Curated counterpart differs from its exact bound content; preserve the unknown occupant."});continue;}copies.push({path:name,expected:item.expected,kind});knownPayloads.add(item.expected.sha256);suppression.content.push(item.expected.sha256);}}
    for(const anchor of history.anchors){const item=scanned.files.get(anchor.path);indexAssert(item,"Issued index metadata escaped bounded removal inventory.");copies.push({path:anchor.path,expected:item.expected,kind:"index-history"});knownPayloads.add(item.expected.sha256);}
    if(session.guard.checkpoint){
      const previousPath=`.thoth/local/learning-removals/${session.guard.checkpoint.operationId}/snapshot.json`,previous=await store.snapshot(previousPath);
      indexAssert(previous?.sha256===session.guard.checkpoint.snapshotDigest,"Previous clean ownership snapshot changed before removal review.");
      copies.push({path:previousPath,expected:observation(previous)!,kind:"prior-removal-snapshot"});
    }
    const combined=emptySuppression();for(const key of Object.keys(combined) as (keyof typeof combined)[])combined[key]=[...new Set([...session.guard.suppression[key],...suppression[key]])];
    const clean=await inventoryLearningIndexes(store.root,request.projectId,store.read,removalFilter(combined,session.guard.digest));
    if(!clean.complete)unresolved.push({path:".thoth/memory",reason:`Proposed removal leaves incomplete guidance evidence: ${clean.issues.join(" ")}`});
    const exteriors=new Map<string,Buffer>(),indexTargets:RemovalReview["indexTargets"]=[];
    for(const [key,head] of history.heads){
      const value=await store.read(indexPath(key));
      if(clean.complete){const proposal=proposeIndex(value,head.value.baseline,clean.inventory,key);if(proposal.status==="conflict")unresolved.push({path:indexPath(key),reason:proposal.reason});}
      if(value){const outside=exterior(value);exteriors.set(key,outside);if([...needles].some(text=>outside.includes(Buffer.from(text))))unresolved.push({path:indexPath(key),reason:"Selected text remains in handwritten authority content; reviewed redaction is required."});}
    }
    const indexOps=new Set(history.anchors.filter(a=>a.key.startsWith("op.")).map(a=>a.key.slice(3)));
    const originalRoles=new Map<string,{key:string;expected:unknown}>();
    for(const anchor of history.anchors.filter(a=>a.path.endsWith("/intent.json"))){const intent=parseIndexJson((await store.read(anchor.path))!) as {original:string;key:string;before:unknown};originalRoles.set(intent.original,{key:intent.key,expected:intent.before});}
    for(const [name,item] of scanned.files){if(copies.some(copy=>copy.path===name))continue;
      const selectedStage=[...operations].some(base=>name.startsWith(base));
      const indexStage=[...indexOps].some(op=>name.startsWith(`.thoth/local/transactions/learning-index-${op}/`));
      if(selectedStage){if(knownPayloads.has(item.expected.sha256))copies.push({path:name,expected:item.expected,kind:"stage"});else unresolved.push({path:name,reason:"Selected publication attempt has unknown or partial bytes; preserved for explicit review."});}
      else if(indexStage){
        if(knownPayloads.has(item.expected.sha256))copies.push({path:name,expected:item.expected,kind:"stage"});
        else {try{const section=indexSection(item.bytes),original=originalRoles.get(name),currentExterior=original?exteriors.get(original.key):undefined;
          const preservedUnowned=!section&&original&&canonicalJson(original.expected)===canonicalJson(item.expected)&&currentExterior?.subarray(0,item.bytes.length).equals(item.bytes)&&/^[\r\n]*$/.test(currentExterior.subarray(item.bytes.length).toString());
          const compatible=preservedUnowned||section&&[...history.all.values()].some(head=>section.toString("base64")===head.value.baseline.sectionBase64&&exteriors.get(head.value.key)?.equals(exterior(item.bytes)));
          if(compatible)copies.push({path:name,expected:item.expected,kind:"index-original"});else unresolved.push({path:name,reason:"Retained index bytes are not a validated section with preserved current exterior."});}catch{unresolved.push({path:name,reason:"Unknown or partial retained index bytes."});}}
      }
      else if(suppression.content.includes(item.expected.sha256)||[...needles].some(text=>item.bytes.includes(Buffer.from(text))))unresolved.push({path:name,reason:"Selected text remains in an unselected or mixed-content copy."});
    }
    const sourceObservations=[];
    for(const key of new Set([...history.heads.keys(),...clean.inventory.members.map(member=>member.role),"shared" as const]))indexTargets.push({path:indexPath(key),expected:observation(await store.snapshot(indexPath(key)))});
    for(const copy of copies){suppression.paths.push(removalToken("path",copy.path));suppression.content.push(copy.expected.sha256);}
    // A removed projection is subsequently retained as an exact whole-file original.
    // Its old bytes remain detectable if restored after completed cleanup.
    for(const target of indexTargets)if(target.expected){const bytes=await store.read(target.path),section=indexSection(bytes);if(section&&[...selected].some(entry=>section.includes(Buffer.from(`[${entry.record.request.recordId}](`))))suppression.content.push(target.expected.sha256);}
    for(const ref of request.sources){const value=await store.snapshot(ref.path);indexAssert(value?.sha256===ref.sha256,"Removal intent source is missing or stale.");sourceObservations.push({path:ref.path,expected:observation(value)!});}
    for(const key of Object.keys(suppression) as (keyof typeof suppression)[])suppression[key]=[...new Set(suppression[key])].sort();
    return {schemaVersion:1,recordType:"learning-removal-review",request,binding:session.binding,guardDigest:session.guard.digest,targets:[...selected].map(e=>({role:e.record.request.role,recordId:e.record.request.recordId,sha256:e.sha256})).sort((a,b)=>canonicalJson(a).localeCompare(canonicalJson(b))),suppression,copies:[...new Map(copies.map(c=>[c.path,c])).values()].sort((a,b)=>a.path.localeCompare(b.path,"en")),indexCatalog:history.anchors.map(({key,digest})=>({key,digest})).sort((a,b)=>a.key.localeCompare(b.key,"en")),unresolved,sourceObservations,indexTargets:indexTargets.sort((a,b)=>a.path.localeCompare(b.path,"en"))};
  }finally{await store.close();}
}
