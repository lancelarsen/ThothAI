import { opendir } from "node:fs/promises";
import { join } from "node:path";
import { STORED_AGENT_ROLES,type AgentRole } from "../../contracts/src/index.js";
import { resolveArtifactPath } from "../../filesystem/src/project-files.js";
import { canonicalJson,contentOf } from "../../contracts/src/reconciliation.js";
import { decodeLearningRecord,LEARNING_BOUNDS,learningPath,type LearningRecord,type RecallRequest } from "../../contracts/src/learning.js";
import { decodeLifecycleEvent,decodeLifecycleReceipt,lifecyclePath,lifecycleReceiptPath,lifecycleCapturePath,lifecycleReceipt,LIFECYCLE_BOUNDS,type LifecycleEventV1,type LifecycleReceiptV1,type GuidanceStatus } from "../../contracts/src/learning-lifecycle.js";
import { inspectLearningTransition, type TransitionEvidence } from "./learning-transition.js";
import type { RemovalFilter } from "./removal-guard.js";
export type Reader=(path:string)=>Promise<Buffer|null>;
export interface SourceState {path:string;status:"matching"|"missing"|"changed"|"unreadable";expectedSha256:string;actualSha256:string|null}
export interface Entry {path:string;sha256:string;record:LearningRecord;lifecycle:"current"|"superseded"|"conflict"|"invalid-lineage";lineageIssues:string[]}
export interface LifecycleSource {path:string;sha256:string;kind:"event"|"operation"|"capture"}
export interface LifecycleEntry {path:string;sha256:string;event:LifecycleEventV1;valid:boolean;issues:string[];provenance:SourceState[]}
export interface Guidance {status:GuidanceStatus;inactive:boolean;eligible:boolean;events:{eventId:string;sha256:string;path:string;action:"retire"|"retract"}[];issues:string[];provenanceStatus:"matching"|"disputed"}
export interface EffectiveEntry extends Entry {effectiveGuidance:Guidance;transitionEvidence?:TransitionEvidence}
export async function scanLearningRole(root:string,role:RecallRequest["role"],read:Reader,removal?:RemovalFilter):Promise<{entries:Entry[];issues:string[];complete:boolean;usage:{count:number;bytes:number}}>{
  const entries:Entry[]=[],issues:string[]=[];let total=0,count=0;
  const directory=`.thoth/memory/lessons/${role}`;
  try{await resolveArtifactPath(root,`${directory}/probe`,{allowMissingLeaf:true});}
  catch(error){if(["missing-parent","missing-file"].includes((error as {code?:string}).code??""))return {entries,issues,complete:true,usage:{count,bytes:total}};return {entries,issues:[`Cannot inspect role directory: ${(error as Error).message}`],complete:false,usage:{count,bytes:total}};}
  const dir=await opendir(join(root,directory));
  for await(const file of dir){
    if(++count>LEARNING_BOUNDS.records){issues.push("Role scan reached its 200-entry limit.");break;}
    const path=`${directory}/${file.name}`;
    if(removal?.suppressedPath(path))continue;
    try{
      if(!file.isFile()||!file.name.endsWith(".md"))throw new Error("Unexpected role-directory occupant.");
      const bytes=await read(path);if(!bytes)throw new Error("Record disappeared.");
      if(removal?.suppressedContent(contentOf(bytes).sha256))continue;
      total+=bytes.length;if(total>LEARNING_BOUNDS.roleBytes){issues.push("Role scan reached its 8 MiB limit.");break;}
      const record=decodeLearningRecord(bytes);
      if(removal?.suppressedRequest(record.request))continue;
      if(record.request.role!==role||path!==learningPath(role,record.request.recordId))throw new Error("Record path/identity mismatch.");
      entries.push({path,sha256:contentOf(bytes).sha256,record,lifecycle:"current",lineageIssues:[]});
    }catch(error){issues.push(`${path}: ${(error as Error).message}`);}
  }
  reduceLearningLineage(entries,new Set(),removal);
  return {entries,issues,complete:issues.length===0,usage:{count,bytes:total}};
}

function reduceLearningLineage(entries:Entry[],allowedTransitions:Set<string>,removal?:RemovalFilter):void {
  for(const entry of entries){entry.lifecycle="current";entry.lineageIssues=[];}
  const byId=new Map(entries.map(entry=>[entry.record.request.recordId,entry]));
  const visited=new Map<string,boolean>();
  const visit=(entry:Entry,trail:Set<string>):boolean=>{
    const r=entry.record.request;if(trail.has(r.recordId)){entry.lineageIssues.push("Cyclic lineage.");return false;}
    const known=visited.get(r.recordId);if(known!==undefined)return known;
    const next=new Set(trail).add(r.recordId);
    for(const ref of [...(r.predecessor?[r.predecessor]:[]),...r.derivedFrom]){
      const previous=byId.get(ref.recordId);
      if(!previous||previous.sha256!==ref.sha256){entry.lineageIssues.push(removal?.suppressedRecord(r.role,ref.recordId,ref.sha256)?"A referenced revision was explicitly removed; guidance requires review.":`Missing or changed revision ${ref.recordId}.`);visited.set(r.recordId,false);return false;}
      const p=previous.record.request;
      if(p.projectId!==r.projectId||p.scopeDirectory!==r.scopeDirectory||(r.predecessor===ref&&(p.decisionKey!==r.decisionKey||canonicalJson(p.applicability)!==canonicalJson(r.applicability)))){entry.lineageIssues.push("Lineage crosses project, scope, decision, or correction applicability.");visited.set(r.recordId,false);return false;}
      if(!visit(previous,next)){entry.lineageIssues.push(`Invalid ancestor ${ref.recordId}.`);visited.set(r.recordId,false);return false;}
    }
    if(r.schemaVersion===2&&!allowedTransitions.has(`${r.role}:${r.recordId}`)){entry.lineageIssues.push("Explicit transition evidence is invalid or not evaluated.");visited.set(r.recordId,false);return false;}
    visited.set(r.recordId,true);return true;
  };
  for(const entry of entries)if(!visit(entry,new Set()))entry.lifecycle="invalid-lineage";
  for(const entry of entries)if(entry.lifecycle!=="invalid-lineage"&&entry.record.request.predecessor)byId.get(entry.record.request.predecessor.recordId)!.lifecycle="superseded";
  const groups=new Map<string,Entry[]>();
  for(const entry of entries)if(entry.lifecycle==="current"){
    const r=entry.record.request,key=canonicalJson([r.projectId,r.scopeDirectory,r.decisionKey,r.applicability]);const group=groups.get(key)??[];group.push(entry);groups.set(key,group);
  }
  for(const group of groups.values())if(group.length>1)for(const entry of group)entry.lifecycle="conflict";

}

/** Canonical record lineage and lifecycle evidence are reduced once for all readers/writers. */
export async function scanLearningState(root:string,projectId:string,read:Reader,ignorePending?:{role:AgentRole;operationId:string;requestDigest:string},removal?:RemovalFilter,selectedRoles:readonly AgentRole[]=STORED_AGENT_ROLES){
  if(selectedRoles.length===0||selectedRoles.length>STORED_AGENT_ROLES.length||new Set(selectedRoles).size!==selectedRoles.length||selectedRoles.some(role=>!STORED_AGENT_ROLES.includes(role)))throw new Error("Invalid selected learning roles.");
  const entries:EffectiveEntry[]=[],events:LifecycleEntry[]=[],receipts:{path:string;value:LifecycleReceiptV1}[]=[],sources:LifecycleSource[]=[],issues:string[]=[];
  const usage=new Map<string,{count:number;bytes:number}>();
  async function roles(base:string){try{await resolveArtifactPath(root,`${base}/probe`,{allowMissingLeaf:true});let count=0;for await(const entry of await opendir(join(root,base))){if(++count>STORED_AGENT_ROLES.length){issues.push(`${base}: role inventory limit exceeded.`);break;}if(!entry.isDirectory()||!STORED_AGENT_ROLES.includes(entry.name as AgentRole))issues.push(`${base}: unexpected role occupant ${entry.name}.`);}}catch(error){if(!["missing-parent","missing-file","ENOENT"].includes((error as {code?:string}).code??""))issues.push(`${base}: cannot enumerate roles.`);}}
  for(const base of [".thoth/memory/lessons",".thoth/memory/lifecycle",".thoth/memory/lifecycle-operations"])await roles(base);
  for(const role of selectedRoles){const result=await scanLearningRole(root,role,read,removal);usage.set(`${role}:record`,result.usage);issues.push(...result.issues);for(const entry of result.entries){if(entry.record.request.projectId!==projectId){issues.push(`${entry.path}: foreign project record.`);continue;}entries.push({...entry,effectiveGuidance:{status:entry.lineageIssues.some(issue=>issue.includes("explicitly removed"))?"disputed":"active",inactive:false,eligible:entry.lifecycle==="current",events:[],issues:[],provenanceStatus:"matching"}});}}
  const byRecord=new Map(entries.map(entry=>[`${entry.record.request.role}:${entry.record.request.recordId}`,entry]));
  const targetEntry=(value:{projectId:string;scopeDirectory:string;decisionKey:string;target:{role:AgentRole;recordId:string;sha256:string}})=>{const entry=byRecord.get(`${value.target.role}:${value.target.recordId}`);return entry&&entry.sha256===value.target.sha256&&entry.record.request.projectId===value.projectId&&entry.record.request.scopeDirectory===value.scopeDirectory&&entry.record.request.decisionKey===value.decisionKey?entry:undefined;};
  for(const role of selectedRoles)for(const kind of ["event","operation"] as const){const base=kind==="event"?`.thoth/memory/lifecycle/${role}`:`.thoth/memory/lifecycle-operations/${role}`;let count=0,total=0;
    try{await resolveArtifactPath(root,`${base}/probe`,{allowMissingLeaf:true});for await(const file of await opendir(join(root,base))){if(++count>LIFECYCLE_BOUNDS.eventsPerRole){issues.push(`${base}: lifecycle entry bound exceeded.`);break;}const path=`${base}/${file.name}`;
      try{if(removal?.suppressedPath(path))continue;if(!file.isFile())throw new Error("Unexpected lifecycle occupant.");const bytes=await read(path);if(!bytes)throw new Error("Lifecycle evidence disappeared.");const sha256=contentOf(bytes).sha256;if(removal?.suppressedContent(sha256))continue;if((total+=bytes.length)>LIFECYCLE_BOUNDS.bytesPerRole)throw new Error("Lifecycle byte bound exceeded.");
        if(kind==="event"){const event=decodeLifecycleEvent(bytes),r=event.request;if(removal?.suppressedLifecycle(r.target.role,r.operationId,r.target))continue;if(r.target.role!==role||path!==lifecyclePath(role,r.eventId)||r.projectId!==projectId)throw new Error("Lifecycle event identity/path mismatch.");events.push({path,sha256,event,valid:true,issues:[],provenance:[]});}
        else{const value=decodeLifecycleReceipt(bytes);if(removal?.suppressedLifecycle(value.target.role,value.operationId,value.target))continue;if(value.target.role!==role||path!==lifecycleReceiptPath(role,value.operationId)||value.projectId!==projectId)throw new Error("Lifecycle receipt identity/path mismatch.");receipts.push({path,value});}
        sources.push({path,sha256,kind});
      }catch(error){issues.push(`${path}: ${(error as Error).message}`);if(total>LIFECYCLE_BOUNDS.bytesPerRole)break;}
    }}catch(error){if(!["missing-parent","missing-file","ENOENT"].includes((error as {code?:string}).code??""))issues.push(`${base}: cannot enumerate lifecycle evidence.`);}usage.set(`${role}:${kind}`,{count,bytes:total});
  }
  const byEvent=new Map(events.map(entry=>[`${entry.event.request.target.role}:${entry.event.request.eventId}`,entry])),byReceipt=new Map(receipts.map(entry=>[entry.path,entry.value]));
  for(const entry of events){const r=entry.event.request,receipt=byReceipt.get(lifecycleReceiptPath(r.target.role,r.operationId));if(!targetEntry(r)){entry.valid=false;entry.issues.push("Lifecycle target revision/project/scope/decision differs.");}if(!receipt||canonicalJson(receipt)!==canonicalJson(lifecycleReceipt(r))){entry.valid=false;entry.issues.push("Lifecycle event lacks its exact request-bound operation receipt.");}}
  const visited=new Map<string,boolean>();
  const visit=(entry:LifecycleEntry,trail:Set<string>):boolean=>{const r=entry.event.request,key=`${r.target.role}:${r.eventId}`;if(visited.has(key))return visited.get(key)!;if(!entry.valid||trail.has(key)){entry.valid=false;entry.issues.push("Invalid or cyclic lifecycle lineage.");visited.set(key,false);return false;}const previous=r.previousEvent;
    if(previous){const parent=byEvent.get(`${r.target.role}:${previous.eventId}`);if(!parent||parent.sha256!==previous.sha256||canonicalJson(parent.event.request.target)!==canonicalJson(r.target)||parent.event.request.projectId!==r.projectId||parent.event.request.scopeDirectory!==r.scopeDirectory||parent.event.request.decisionKey!==r.decisionKey||!visit(parent,new Set(trail).add(key))){entry.valid=false;entry.issues.push("Missing, changed, or misbound prior lifecycle event.");}}
    visited.set(key,entry.valid);return entry.valid;
  };
  for(const entry of events)visit(entry,new Set());
  for(const receipt of receipts){const event=byEvent.get(`${receipt.value.target.role}:${receipt.value.eventId}`);if(!event&&ignorePending&&receipt.value.target.role===ignorePending.role&&receipt.value.operationId===ignorePending.operationId&&receipt.value.requestDigest===ignorePending.requestDigest)continue;if(!event?.valid||canonicalJson(lifecycleReceipt(event.event.request))!==canonicalJson(receipt.value)){issues.push(`${receipt.path}: final lifecycle event is missing, invalid, or changed; preparation is not accepted action.`);const entry=targetEntry(receipt.value);if(entry){entry.effectiveGuidance.status="disputed";entry.effectiveGuidance.eligible=false;entry.effectiveGuidance.issues.push("Incomplete lifecycle operation targets this exact revision.");}}}
  for(const entry of events){const r=entry.event.request;if(!entry.valid){issues.push(...entry.issues.map(issue=>`${entry.path}: ${issue}`));continue;}const target=targetEntry(r)!;target.effectiveGuidance.inactive=true;target.effectiveGuidance.eligible=false;target.effectiveGuidance.events.push({eventId:r.eventId,sha256:entry.sha256,path:entry.path,action:r.action});
    const refs=[...r.sources];if(r.capture)refs.push({path:lifecycleCapturePath(r.target.role,r.eventId),sha256:contentOf(Buffer.from(canonicalJson(r.capture)+"\n")).sha256});
    for(const ref of refs){try{const bytes=await read(ref.path),actual=bytes?contentOf(bytes).sha256:null;entry.provenance.push({path:ref.path,expectedSha256:ref.sha256,actualSha256:actual,status:!bytes?"missing":actual===ref.sha256?"matching":"changed"});if(r.capture&&ref.path===lifecycleCapturePath(r.target.role,r.eventId)&&actual)sources.push({path:ref.path,sha256:actual,kind:"capture"});}catch{entry.provenance.push({path:ref.path,expectedSha256:ref.sha256,actualSha256:null,status:"unreadable"});}}
    if(entry.provenance.some(source=>source.status!=="matching")){target.effectiveGuidance.provenanceStatus="disputed";target.effectiveGuidance.issues.push(`Lifecycle event ${r.eventId} has changed or unavailable provenance; its inactive effect remains.`);}
  }
  const heads=new Map<string,LifecycleEntry[]>();
  for(const record of entries){const relevant=events.filter(event=>event.valid&&targetEntry(event.event.request)===record),superseded=new Set(relevant.flatMap(event=>event.event.request.previousEvent?[event.event.request.previousEvent.eventId]:[])),current=relevant.filter(event=>!superseded.has(event.event.request.eventId));heads.set(`${record.record.request.role}:${record.record.request.recordId}`,current);
    if(current.length===1&&record.effectiveGuidance.status!=="disputed")record.effectiveGuidance.status=current[0]!.event.request.action==="retire"?"retired":"retracted";
    if(current.length>1){record.effectiveGuidance.status="disputed";record.effectiveGuidance.issues.push("Competing lifecycle heads require explicit resolution.");issues.push(`${record.path}: conflicting lifecycle heads.`);}
  }
  const allowedTransitions=new Set<string>();
  for(const entry of entries){
    const request=entry.record.request;if(request.schemaVersion!==2)continue;
    const parent=byRecord.get(`${request.role}:${request.predecessor.recordId}`);
    const evidence=await inspectLearningTransition(request,parent,heads.get(`${request.role}:${request.predecessor.recordId}`)??[],read,false,removal);
    entry.transitionEvidence=evidence;
    if(evidence.valid)allowedTransitions.add(`${request.role}:${request.recordId}`);
    else {entry.effectiveGuidance.status="disputed";entry.effectiveGuidance.issues.push(...evidence.issues);issues.push(...evidence.issues.map(issue=>`${entry.path}: ${issue}`));}
  }
  for(const role of selectedRoles)reduceLearningLineage(entries.filter(entry=>entry.record.request.role===role),allowedTransitions,removal);
  for(const entry of entries){
    if(entry.lineageIssues.some(issue=>issue.includes("explicitly removed")))entry.effectiveGuidance.status="disputed";
    if(entry.record.request.schemaVersion===2&&(entry.lifecycle==="invalid-lineage"||entry.lifecycle==="conflict")){entry.effectiveGuidance.status="disputed";entry.effectiveGuidance.issues.push(...entry.lineageIssues,"The explicit transition has invalid or conflicting record lineage.");}
    entry.effectiveGuidance.eligible=entry.lifecycle==="current"&&!entry.effectiveGuidance.inactive&&entry.effectiveGuidance.status!=="disputed";
  }
  const derivedVisited=new Set<string>();
  const inherit=(entry:EffectiveEntry,trail=new Set<string>()):void=>{
    const r=entry.record.request,key=`${r.role}:${r.recordId}`;
    if(derivedVisited.has(key)||trail.has(key))return;
    const next=new Set(trail).add(key);
    for(const ref of [...r.derivedFrom,...(r.predecessor?[r.predecessor]:[])]){
      const parent=byRecord.get(`${r.role}:${ref.recordId}`);
      if(!parent||parent.sha256!==ref.sha256)continue;
      inherit(parent,next);
      const reinstatedPredecessor=r.schemaVersion===2&&entry.transitionEvidence?.valid===true
        &&ref===r.predecessor&&parent.lifecycle!=="invalid-lineage"&&parent.lifecycle!=="conflict"
        &&parent.transitionEvidence?.valid!==false;
      if(!reinstatedPredecessor&&(parent.effectiveGuidance.inactive||parent.effectiveGuidance.status==="disputed")){
        entry.effectiveGuidance.eligible=false;
        if(!entry.effectiveGuidance.inactive)entry.effectiveGuidance.status="disputed";
        entry.effectiveGuidance.issues.push(`Ancestor ${ref.recordId} is inactive or lifecycle-disputed.`);
      }
    }
    derivedVisited.add(key);
  };
  for(const entry of entries)inherit(entry);
  const membership=new Map<string,LifecycleSource>();for(const source of sources){const prior=membership.get(source.path);if(prior&&prior.sha256!==source.sha256)issues.push(`${source.path}: lifecycle source changed during inventory.`);else if(!prior)membership.set(source.path,source);}
  if(issues.length)for(const entry of entries)entry.effectiveGuidance.eligible=false;
  return {entries,events,receipts,heads,usage,lifecycleSources:[...membership.values()].sort((a,b)=>a.path.localeCompare(b.path,"en")),issues,complete:issues.length===0};
}
