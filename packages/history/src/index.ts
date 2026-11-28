import { canonicalProjectRoot,readArtifact } from "../../filesystem/src/project-files.js";
import { canonicalJson,contentOf } from "../../contracts/src/reconciliation.js";
import { HISTORY_BOUNDS,historyAssert,historyDigest,historyHash,historyId,historyIdentity,historyJson,historyManifestName,historySegmentName,parseHistoryJson,requireHistoryBinding,requireHistoryManifest,requireHistoryRequest,requireHistorySegment,type HistoryBinding,type HistoryImportRequestV1,type HistoryManifest,type HistoryObservation,type HistorySegment } from "../../contracts/src/history.js";
import { assertHistoryRedacted,historyItems,normalizeHistory,type SourceBytes } from "./normalize.js";
import { openHistoryStore,type HistoryCheckpoint,type HistoryStore } from "./windows-store.js";
import { normalizeDesktopHistory } from "./desktop-normalize.js";
import { decodeHistoryCommit, desktopHistoryItems, desktopHistorySegments, requirePendingHistoryChunk,
  requireVersionedHistoryManifest, requireVersionedHistoryRequest,
  type VersionedHistoryRequest, type VersionedHistoryManifest } from "./history-codec.js";

const limits=["Explicit supplied history only; no automatic or complete host capture is established.","Archive evidence is not current authority, proof of execution, or permission to revive withdrawn or removed guidance.","Curated learning removal does not erase this separate archive. Archive removal and automatic expiry are not implemented.","Private local NTFS preservation is not power-loss durability or protection against same-user/administrator mutation."];
interface ArchiveIdentity {projectId:string;archiveId:string}
interface PageInput extends ArchiveIdentity {cursor?:string;limit?:number}
function identitySnapshot(input:PageInput):PageInput {
  historyAssert(input&&typeof input==="object"&&!Array.isArray(input),"Expected archive identity.");historyIdentity(input.projectId);historyId(input.archiveId);
  historyAssert(input.limit===undefined||Number.isSafeInteger(input.limit)&&input.limit>=1&&input.limit<=HISTORY_BOUNDS.page,"History page limit must be 1 through 100.");
  historyAssert(input.cursor===undefined||typeof input.cursor==="string"&&input.cursor.length<=96,"Invalid history cursor.");
  return Object.freeze({projectId:input.projectId,archiveId:input.archiveId,...(input.cursor===undefined?{}:{cursor:input.cursor}),limit:input.limit??50});
}
function checkBinding(binding:HistoryBinding,store:HistoryStore,identity:ArchiveIdentity){
  historyAssert(binding.archiveId===identity.archiveId&&binding.projectId===identity.projectId&&binding.storageRootIdentity===store.native.storageRootIdentity&&binding.vaultIdentity===store.native.vaultIdentity,"Archive identity or actual storage roots differ.");
}
function decodeCommit(manifestBytes:Buffer,files:Map<string,Buffer>,identity:ArchiveIdentity){
  return decodeHistoryCommit(manifestBytes,files,identity);
}
async function existingCatalog(store:HistoryStore,identity:ArchiveIdentity){
  const catalog=await store.catalog(),header=catalog.files.get("history-binding.json");historyAssert(header,"Existing archive binding is missing; retrieval never initializes it.");
  const binding=requireHistoryBinding(parseHistoryJson(header));checkBinding(binding,store,identity);
  const commits=new Map<string,ReturnType<typeof decodeCommit>>(),used=new Set<string>(["history-binding.json"]);
  for(const name of catalog.names){
    if(!name.endsWith(".manifest.json"))continue;
    const commit=decodeCommit(catalog.files.get(name)!,catalog.files,identity);historyAssert(name===historyManifestName(commit.manifest.importId),"Manifest filename differs from its identity.");commits.set(commit.manifest.importId,commit);used.add(name);commit.manifest.segments.forEach(s=>used.add(s.name));
  }
  const pending=catalog.names.filter(name=>!used.has(name));
  for(const name of pending)requirePendingHistoryChunk(parseHistoryJson(catalog.files.get(name)!));
  const catalogDigest=historyDigest(catalog.names.map(name=>({name,sha256:contentOf(catalog.files.get(name)!).sha256})));
  return {...catalog,binding,commits,pending,catalogDigest};
}
function page<T>(entries:T[],request:PageInput,digest:string){
  let start=0;
  if(request.cursor!==undefined){const match=/^([a-f0-9]{64}):([0-9]{1,8})$/.exec(request.cursor);historyAssert(match&&match[1]===digest,"History catalog changed or cursor is invalid; restart pagination.");start=Number(match[2]);historyAssert(Number.isSafeInteger(start)&&start<=entries.length,"History cursor exceeds this snapshot.");}
  const end=Math.min(entries.length,start+request.limit!);
  return {entries:entries.slice(start,end),total:entries.length,hasMore:end<entries.length,nextCursor:end<entries.length?`${digest}:${end}`:null,snapshotDigest:digest};
}
function retention(catalog:{pending:string[];retainedStages:string[];totalBytes:number;names:string[];capacity:number}){
  return {uncommittedChunks:catalog.pending,retainedStages:catalog.retainedStages,entries:catalog.names.length+catalog.retainedStages.length+1,capacity:catalog.capacity,bytes:catalog.totalBytes,byteBound:HISTORY_BOUNDS.catalogBytes,expiry:"none",archiveRemoval:"unsupported"};
}
type LoadedSource = SourceBytes | {kind:"desktop-bundle";sha256:string;bytes:Buffer};
async function sources(root:string,request:VersionedHistoryRequest):Promise<LoadedSource[]>{
  const result:LoadedSource[]=[];let total=0;
  const artifacts=request.schemaVersion===1?request.source.artifacts:[request.source.artifact];
  for(const source of artifacts){const file=await readArtifact(root,source.path,{maxBytes:HISTORY_BOUNDS.sourceBytes});historyAssert(file&&file.sha256===source.sha256,"Explicit history source is missing or differs from its supplied digest.");total+=file.bytes.length;historyAssert(total<=HISTORY_BOUNDS.totalSourceBytes,"History sources exceed 8 MiB.");result.push({kind:source.kind,sha256:source.sha256,bytes:file.bytes});}
  return result;
}
function segments(importId:string,observations:HistoryObservation[]):HistorySegment[]{
  const result:HistorySegment[]=[];let current:HistorySegment={schemaVersion:1,recordType:"history-segment",importId,index:0,observations:[]};
  for(const observation of observations){const candidate={...current,observations:[...current.observations,observation]};if(historyJson(candidate).length>HISTORY_BOUNDS.segmentBytes){historyAssert(current.observations.length>0,"One retained observation exceeds 512 KiB; import refused.");result.push(current);current={...current,index:result.length,observations:[]};}
    current.observations.push(observation);historyAssert(historyJson(current).length<=HISTORY_BOUNDS.segmentBytes,"One retained observation exceeds 512 KiB; import refused.");}
  result.push(current);historyAssert(result.length<=HISTORY_BOUNDS.segments,"History import exceeds 32 immutable segments.");return result;
}
export async function importHistory(projectRoot:string,storageRoot:string,sourceRoot:string,input:unknown,options:{initializeArchive?:boolean;checkpoint?:HistoryCheckpoint}={}){
  const request=requireVersionedHistoryRequest(input),initialize=options.initializeArchive===true,checkpoint=options.checkpoint,source=await canonicalProjectRoot(sourceRoot),initialSources=await sources(source,request);
  const preparedImport=request.schemaVersion===1
    ? (()=>{const normalized=normalizeHistory(request,initialSources as SourceBytes[]);return {normalized,chunks:segments(normalized.importId,normalized.observations)};})()
    : (()=>{const normalized=normalizeDesktopHistory(request,initialSources[0]!.bytes);return {normalized,chunks:desktopHistorySegments(normalized.importId,normalized.observations)};})();
  const {normalized,chunks}=preparedImport;
  const refs=chunks.map((chunk,index)=>({name:historySegmentName(normalized.importId,index),sha256:contentOf(historyJson(chunk)).sha256,records:chunk.observations.length}));
  const expectedCore={schemaVersion:request.schemaVersion,recordType:"history-manifest" as const,importId:normalized.importId,archiveId:request.archiveId,projectId:request.projectId,semantic:normalized.semantic,segments:refs,coverage:normalized.coverage};
  if(request.schemaVersion===2){
    const preflight=requireVersionedHistoryManifest({...expectedCore,importedAt:"1970-01-01T00:00:00.000Z"});
    decodeCommit(historyJson(preflight),new Map(chunks.map((chunk,index)=>[refs[index]!.name,historyJson(chunk)])),request);
  }
  const store=await openHistoryStore(storageRoot,{projectRoot,projectId:request.projectId,checkoutId:request.checkoutId,initialize,...(checkpoint?{checkpoint}:{})});
  const publish=async(name:string,value:unknown)=>{assertHistoryRedacted(value,request.redaction.rules);await store.publish(name,value);};
  try{
    const before=await store.catalog();let header=before.files.get("history-binding.json");
    if(!header){
      historyAssert(initialize,"Archive is not initialized; explicit initialization is required.");historyAssert(before.names.length===0,"Missing archive binding with existing payloads is not a new archive.");
      const candidates:HistoryBinding[]=[];
      for(const name of before.retainedStages){const candidate=requireHistoryBinding(parseHistoryJson(before.files.get(name)!));checkBinding(candidate,store,request);historyAssert(candidate.initialCheckout.checkoutId===request.checkoutId&&candidate.initialCheckout.rootIdentity===store.rootIdentity,"Prepared archive binding belongs to another checkout.");candidates.push(candidate);}
      historyAssert(candidates.length<=1,"Competing prepared archive bindings require explicit reconciliation.");
      const binding:HistoryBinding=candidates[0]??{schemaVersion:1,recordType:"history-binding",archiveId:request.archiveId,projectId:request.projectId,storageRootIdentity:store.native.storageRootIdentity,vaultIdentity:store.native.vaultIdentity,initialCheckout:{checkoutId:request.checkoutId,rootIdentity:store.rootIdentity!},createdAt:new Date().toISOString(),retention:"until-explicit-removal"};
      // Reserve the complete import (including temporary publication headroom) before binding it.
      historyAssert(before.names.length+before.retainedStages.length+1+chunks.length+3<=before.capacity,"Insufficient archive entry capacity for the complete import.");
      await publish("history-binding.json",binding);header=historyJson(binding);
    }
    checkBinding(requireHistoryBinding(parseHistoryJson(header)),store,request);
    let catalog=await existingCatalog(store,request),existing=catalog.commits.get(normalized.importId);
    if(existing){historyAssert(canonicalJson(existing.manifest.semantic)===canonicalJson(normalized.semantic),"Import digest conflict.");await store.verify();return {schemaVersion:1,recordType:"history-import-report",status:"committed",replayed:true,importId:normalized.importId,importedAt:existing.manifest.importedAt,coverage:existing.manifest.coverage,retention:retention(catalog),limitations:limits};}
    const prepared:VersionedHistoryManifest[]=[];
    for(const name of catalog.retainedStages){try{const value=parseHistoryJson(catalog.files.get(name)!);if((value as HistoryManifest)?.recordType==="history-manifest"&&(value as HistoryManifest).importId===normalized.importId){const manifest=requireVersionedHistoryManifest(value);const {importedAt,...core}=manifest;historyAssert(canonicalJson(core)===canonicalJson(expectedCore),"Prepared manifest differs from current import.");prepared.push(manifest);}}catch(error){if(catalog.files.get(name)!.toString("utf8").includes(normalized.importId))throw error;}}
    historyAssert(prepared.length<=1,"Competing prepared manifests require reconciliation.");
    const manifest=requireVersionedHistoryManifest(prepared[0]??{...expectedCore,importedAt:new Date().toISOString()});historyAssert(historyJson(manifest).length<=HISTORY_BOUNDS.segmentBytes,"History manifest exceeds 512 KiB.");
    const planned=[...chunks.map((chunk,index)=>({name:refs[index]!.name,bytes:historyJson(chunk)})),{name:historyManifestName(normalized.importId),bytes:historyJson(manifest)}];
    const missing=planned.filter(file=>!catalog.files.has(file.name));
    const fresh=missing.filter(file=>!catalog.files.has(`history-stage.${contentOf(file.bytes).sha256}.json`));
    historyAssert(catalog.names.length+catalog.retainedStages.length+1+fresh.length<=catalog.capacity&&catalog.totalBytes+fresh.reduce((sum,file)=>sum+file.bytes.length,0)<=HISTORY_BOUNDS.catalogBytes,"Insufficient bounded archive capacity; retained history was preserved.");
    await sources(source,request);
    for(let index=0;index<chunks.length;index++)await publish(refs[index]!.name,chunks[index]);
    await sources(source,request);
    catalog=await existingCatalog(store,request);decodeCommit(historyJson(manifest),catalog.files,request);
    await publish(historyManifestName(normalized.importId),manifest);catalog=await existingCatalog(store,request);existing=catalog.commits.get(normalized.importId);historyAssert(existing,"Committed import was not found on readback.");await store.verify();
    return {schemaVersion:1,recordType:"history-import-report",status:"committed",replayed:false,importId:normalized.importId,importedAt:manifest.importedAt,coverage:manifest.coverage,retention:retention(catalog),limitations:limits};
  }finally{await store.close();}
}
export async function listHistory(storageRoot:string,input:PageInput){
  const request=identitySnapshot(input),store=await openHistoryStore(storageRoot,{projectId:request.projectId});
  try{const catalog=await existingCatalog(store,request),entries=[...catalog.commits.values()].map(({manifest})=>({importId:manifest.importId,importedAt:manifest.importedAt,taskId:manifest.semantic.taskId,checkoutId:manifest.semantic.checkoutId,source:manifest.semantic.source,coverage:manifest.coverage})).sort((a,b)=>a.importId.localeCompare(b.importId,"en"));await store.verify();return {schemaVersion:1,recordType:"history-list",status:"read",projectId:request.projectId,archiveId:request.archiveId,...page(entries,request,catalog.catalogDigest),retention:retention(catalog),limitations:limits};}finally{await store.close();}
}
export async function readHistory(storageRoot:string,input:PageInput&{importId:string;view:"observations"|"items"|"summary"}){
  const request=identitySnapshot(input),importId=input.importId,view=input.view;historyHash(importId);historyAssert(view==="observations"||view==="items"||view==="summary","Unsupported history view.");
  const store=await openHistoryStore(storageRoot,{projectId:request.projectId});
  try{const catalog=await existingCatalog(store,request),commit=catalog.commits.get(importId);historyAssert(commit,"Committed history import was not found.");
    const entries:unknown[]=commit.schemaVersion===2
      ? view==="observations"?commit.observations:view==="items"?desktopHistoryItems(commit.observations):[]
      : view==="observations"?commit.observations:view==="items"?historyItems(commit.observations):commit.observations.filter(o=>o.representation==="summary").map(o=>({observationId:o.id,text:o.payload.text,representation:o.representation,redactions:o.redactions}));
    const digest=historyDigest({manifest:contentOf(catalog.files.get(historyManifestName(importId))!).sha256,view});await store.verify();
    return {schemaVersion:1,recordType:"history-read",status:"read",projectId:request.projectId,archiveId:request.archiveId,importId,taskId:commit.manifest.semantic.taskId,checkoutId:commit.manifest.semantic.checkoutId,view,source:commit.manifest.semantic.source,coverage:commit.manifest.coverage,...page(entries,request,digest),retention:retention(catalog),limitations:limits};
  }finally{await store.close();}
}
