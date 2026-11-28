import { isAbsolute } from "node:path";
import { validateEvidenceReference, validateProjectRelativePath, type AgentRole, type EvidenceReferenceV1 } from "./index.js";
import { BASELINE_BOUNDS, type WritingCatalogSource, type WritingResource } from "./baseline.js";
import { canonicalJson, digestRecord } from "./reconciliation.js";

export const DEFAULT_CAPABILITY_IDS = Object.freeze([
  "writing.humanized", "context.continuity", "skills.discovery", "debugging.systematic",
  "verification.before-completion", "research.source-backed", "records.decisions-and-handoffs", "git.hygiene",
] as const);
export type DefaultCapabilityId = typeof DEFAULT_CAPABILITY_IDS[number];
export const DEFAULT_PROCEDURE_IDS = Object.freeze([
  "thoth.humanize", "thoth.context-continuity", "thoth.skill-discovery", "thoth.systematic-debugging",
  "thoth.completion-verification", "thoth.source-backed-research", "thoth.decisions-and-handoffs", "thoth.git-hygiene",
] as const);
export type DefaultProcedureId = typeof DEFAULT_PROCEDURE_IDS[number];
export const DEFAULT_PREREQUISITE_IDS = Object.freeze([
  "project.read", "project.write", "commands.execute", "sources.browse", "git.repository",
  "helper.trusted", "store.private", "operation.inspect",
] as const);
export type DefaultPrerequisiteId = typeof DEFAULT_PREREQUISITE_IDS[number];
export const DEFAULT_BASELINE_BOUNDS = Object.freeze({
  profileBytes:256*1024, resolutionBytes:1024*1024, configurationBytes:256*1024,
  resources:BASELINE_BOUNDS.resources, fileBytes:BASELINE_BOUNDS.fileBytes,
  providerBytes:BASELINE_BOUNDS.totalBytes, totalReadBytes:8*1024*1024,
  findings:32, text:2048, evidencePerPrerequisite:8,
});

export interface DefaultProcedureDefinition {
  procedureId:DefaultProcedureId; capabilityId:DefaultCapabilityId;
  entrypoint:string; reference:string; requiredPaths:readonly string[];
  conditionalProcedures:readonly DefaultProcedureId[];
  roles:readonly AgentRole[]; trigger:string; prerequisiteIds:readonly DefaultPrerequisiteId[];
}
function freeze<T>(value:T):T {
  if(value!==null&&typeof value==="object") { for(const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}
const goal="skills/thoth-goal/SKILL.md", discover="skills/thoth-discover/SKILL.md";
const review="skills/thoth-review/SKILL.md", modes="skills/thoth-review/references/review-modes.md";
const continuity="skills/thoth-goal/references/context-continuity.md";
/** Fixed source declarations, not filesystem observations or executable locators. */
export const DEFAULT_PROCEDURES:readonly DefaultProcedureDefinition[] = freeze([
  {procedureId:"thoth.humanize",capabilityId:"writing.humanized",entrypoint:"skills/thoth-humanize/SKILL.md",reference:"skills/thoth-humanize/SKILL.md",requiredPaths:["skills/thoth-humanize/SKILL.md","skills/thoth-humanize/LICENSE.txt"],conditionalProcedures:[],roles:["documentation"],trigger:"Writing or revising project prose; preserve current writing rules and exact requested text.",prerequisiteIds:["project.read"]},
  {procedureId:"thoth.context-continuity",capabilityId:"context.continuity",entrypoint:goal,reference:continuity,requiredPaths:[goal,continuity,"skills/thoth-plan/SKILL.md"],conditionalProcedures:["thoth.decisions-and-handoffs"],roles:["coordinator","scribe"],trigger:"Checkpoint, context loss, handoff, or resuming an interrupted task.",prerequisiteIds:["project.read","project.write","operation.inspect"]},
  {procedureId:"thoth.skill-discovery",capabilityId:"skills.discovery",entrypoint:discover,reference:"skills/thoth-discover/references/discovery-workflow.md",requiredPaths:[discover,"skills/thoth-discover/references/discovery-workflow.md","skills/thoth-discover/references/default-skills.md","skills/thoth-discover/references/records.md"],conditionalProcedures:["thoth.source-backed-research"],roles:["researcher","coordinator"],trigger:"Initial discovery or substantive planning needs provider inspection and gap review.",prerequisiteIds:["project.read","sources.browse"]},
  {procedureId:"thoth.systematic-debugging",capabilityId:"debugging.systematic",entrypoint:goal,reference:"skills/thoth-goal/references/systematic-debugging.md",requiredPaths:[goal,"skills/thoth-goal/references/systematic-debugging.md"],conditionalProcedures:["thoth.completion-verification","thoth.source-backed-research"],roles:["developer","qa"],trigger:"A defect or failed check needs reproduction, localization, a supported hypothesis, and verification.",prerequisiteIds:["project.read","commands.execute"]},
  {procedureId:"thoth.completion-verification",capabilityId:"verification.before-completion",entrypoint:review,reference:modes,requiredPaths:[review,modes],conditionalProcedures:[],roles:["qa","gatekeeper"],trigger:"Before a completion claim or logical check-in, compare actual final-source evidence with acceptance.",prerequisiteIds:["project.read","commands.execute"]},
  {procedureId:"thoth.source-backed-research",capabilityId:"research.source-backed",entrypoint:discover,reference:"skills/thoth-discover/references/source-backed-research.md",requiredPaths:[discover,"skills/thoth-discover/references/source-backed-research.md"],conditionalProcedures:[],roles:["researcher"],trigger:"A consequential or uncertain decision needs applicable primary-source evidence.",prerequisiteIds:["project.read","sources.browse"]},
  {procedureId:"thoth.decisions-and-handoffs",capabilityId:"records.decisions-and-handoffs",entrypoint:"skills/thoth-learn/SKILL.md",reference:"skills/thoth-learn/references/requests.md",requiredPaths:["skills/thoth-learn/SKILL.md","skills/thoth-learn/references/requests.md","skills/thoth-recall/SKILL.md",goal,continuity],conditionalProcedures:[],roles:["scribe","coordinator"],trigger:"Remember a decision, prepare a handoff, or recall current source-backed guidance.",prerequisiteIds:["project.read","project.write","helper.trusted","store.private"]},
  {procedureId:"thoth.git-hygiene",capabilityId:"git.hygiene",entrypoint:goal,reference:goal,requiredPaths:[goal,review,modes],conditionalProcedures:["thoth.completion-verification"],roles:["developer","gatekeeper"],trigger:"Record a verified logical change while preserving unrelated changes and existing Git authorization.",prerequisiteIds:["project.read","commands.execute","git.repository"]},
]);

export interface DefaultCompatibilityReview {
  proposalDigest:string; sourceDigest:string; status:"compatible"; summary:string;
}
export type DefaultCapabilitySelection =
  | {selection:"default"}
  | {selection:"procedure";procedureId:DefaultProcedureId;review:DefaultCompatibilityReview}
  | {selection:"reuse";providerId:string;source:WritingCatalogSource;entrypointSha256:string;resources:WritingResource[];review:DefaultCompatibilityReview};
export interface BaselineProfileV2 {
  schemaVersion:2;profile:"thoth-defaults";revision:2;
  capabilities:{capabilityId:DefaultCapabilityId;selection:DefaultCapabilitySelection}[];
}
export type DefaultResolvedSelection =
  | {kind:"procedure";procedureId:DefaultProcedureId;sourceDigest:string;resources:WritingResource[]}
  | {kind:"existing";providerId:string;source:WritingCatalogSource;entrypointSha256:string;resources:WritingResource[];sourceDigest:string};
export type PortableDefaultSelection = Extract<DefaultResolvedSelection,{kind:"procedure"}> |
  (Omit<Extract<DefaultResolvedSelection,{kind:"existing"}>,"source">&{source:Omit<WritingCatalogSource,"path">});
export interface DefaultPrerequisiteObservation {
  prerequisiteId:DefaultPrerequisiteId;status:"available"|"unavailable"|"unknown"|"not-applicable";
  evidence:EvidenceReferenceV1[];reason:string;
}
export interface DefaultCapabilityResolution {
  capabilityId:DefaultCapabilityId;status:"reused"|"proposed-procedure"|"needs-review";
  selection:DefaultResolvedSelection|null;
  observations:{catalog:"observed"|"unknown";files:"matched"|"not-inspected";installation:"observed-owned"|"not-established";availability:"available"|"proposed"|"unknown";exercise:"not-run"};
  prerequisites:DefaultPrerequisiteObservation[];issues:string[];limitations:string[];
}
export interface BaselineResolutionV2 {
  schemaVersion:2;profile:BaselineProfileV2;proposalDigest:string;status:"resolved"|"needs-review";
  capabilities:DefaultCapabilityResolution[];issues:string[];limitations:string[];
}
export interface PortableBaselineConfigurationV2 {
  schemaVersion:2;profile:{schemaVersion:2;profile:"thoth-defaults";revision:2};
  capabilities:{capabilityId:DefaultCapabilityId;selection:PortableDefaultSelection}[];
}
export const DEFAULT_BASELINE_V2:BaselineProfileV2 = freeze({schemaVersion:2,profile:"thoth-defaults",revision:2,capabilities:DEFAULT_CAPABILITY_IDS.map(capabilityId=>({capabilityId,selection:{selection:"default" as const}}))});

function check(value:unknown,message:string):asserts value {if(!value)throw new TypeError(message);}
function exact(value:unknown,keys:readonly string[]):asserts value is Record<string,unknown> {
  check(value!==null&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===[...keys].sort().join(","),"Invalid default baseline fields.");
}
function hash(value:unknown):value is string {return typeof value==="string"&&/^[a-f0-9]{64}$(?![\s\S])/u.test(value);}
function identifier(value:unknown):value is string {return typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$(?![\s\S])/u.test(value);}
function text(value:unknown):value is string {return typeof value==="string"&&value.trim().length>0&&value.length<=DEFAULT_BASELINE_BOUNDS.text&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);}
/** Bound traversal before recursive canonical serialization; never evaluate accessors. */
export function assertDefaultInputBounds(input:unknown,maxBytes:number):void {
  const pending=[{value:input,depth:0}];let nodes=0,bytes=0;
  while(pending.length){
    const {value,depth}=pending.pop()!;
    check(++nodes<=100000&&depth<=64,"Default input exceeds structural bounds.");
    if(typeof value==="string"){bytes+=Buffer.byteLength(value);check(bytes<=maxBytes,"Default input exceeds byte bounds.");continue;}
    if(value===null||typeof value==="boolean")continue;
    if(typeof value==="number"){check(Number.isFinite(value),"Default input requires finite JSON numbers.");continue;}
    check(typeof value==="object","Default input requires JSON data.");
    check(Array.isArray(value)||Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null,"Default input requires plain records.");
    check(Object.getOwnPropertySymbols(value).length===0,"Default input cannot contain symbol keys.");
    for(const [key,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))){
      if(Array.isArray(value)&&key==="length")continue;
      check("value" in descriptor&&descriptor.enumerable,"Default input cannot contain accessors or hidden fields.");
      bytes+=Buffer.byteLength(key);check(bytes<=maxBytes,"Default input exceeds byte bounds.");
      pending.push({value:descriptor.value,depth:depth+1});
    }
  }
}
function snapshot(input:unknown,max:number):unknown {assertDefaultInputBounds(input,max);const serialized=canonicalJson(input);check(Buffer.byteLength(serialized)<=max,"Default baseline exceeds its record byte bound.");return JSON.parse(serialized);}
function findings(value:unknown):asserts value is string[] {check(Array.isArray(value)&&value.length<=DEFAULT_BASELINE_BOUNDS.findings&&value.every(text),"Invalid default baseline findings.");}
function sortedFiles(files:readonly WritingResource[]):WritingResource[] {return [...files].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);}
function resources(value:unknown,entrypointAllowed=false):asserts value is WritingResource[] {
  check(Array.isArray(value)&&value.length<=DEFAULT_BASELINE_BOUNDS.resources,"Invalid default source resources.");
  const seen=new Set<string>();
  for(const item of value){
    exact(item,["path","sha256"]);
    check(typeof item.path==="string"&&validateProjectRelativePath(item.path).valid&&hash(item.sha256)&&(entrypointAllowed||item.path.toLowerCase()!=="skill.md"),"Invalid default resource identity.");
    const path=item.path.toLowerCase();
    check(![...seen].some(other=>other===path||other.startsWith(`${path}/`)||path.startsWith(`${other}/`)),"Default resources collide by case or ancestry.");seen.add(path);
  }
}
function catalogSource(value:unknown,portable=false):asserts value is WritingCatalogSource {
  exact(value,portable?["kind","name","scope"]:["kind","name","scope","path"]);
  check(value.kind==="codex-catalog"&&identifier(value.name)&&["user","repo","system","admin"].some(scope=>scope===value.scope),"Invalid default catalog source.");
  if(!portable)check(typeof value.path==="string"&&value.path.length<=4096&&isAbsolute(value.path)&&!/[\u0000-\u001f\u007f]/u.test(value.path),"Invalid default catalog path.");
}
function capability(value:unknown):asserts value is DefaultCapabilityId {check(DEFAULT_CAPABILITY_IDS.some(id=>id===value),"Unknown default capability.");}
export function defaultProcedure(id:DefaultProcedureId):DefaultProcedureDefinition {
  const found=DEFAULT_PROCEDURES.find(item=>item.procedureId===id);check(found,"Unknown default procedure.");return found;
}
function compatibilityReview(value:unknown):asserts value is DefaultCompatibilityReview {
  exact(value,["proposalDigest","sourceDigest","status","summary"]);
  check(hash(value.proposalDigest)&&hash(value.sourceDigest)&&value.status==="compatible"&&text(value.summary),"Invalid source-bound compatibility review.");
}
/** Frozen pre-Scribe definitions: read stored portable identities only, never generate new ones. */
const LEGACY_STORED_PROCEDURES:readonly DefaultProcedureDefinition[] = freeze([
  {procedureId:"thoth.context-continuity",capabilityId:"context.continuity",entrypoint:goal,reference:continuity,requiredPaths:[goal,continuity,"skills/thoth-plan/SKILL.md"],conditionalProcedures:["thoth.decisions-and-handoffs"],roles:["coordinator","scrive"],trigger:"Checkpoint, context loss, handoff, or resuming an interrupted task.",prerequisiteIds:["project.read","project.write","operation.inspect"]},
  {procedureId:"thoth.decisions-and-handoffs",capabilityId:"records.decisions-and-handoffs",entrypoint:"skills/thoth-learn/SKILL.md",reference:"skills/thoth-learn/references/requests.md",requiredPaths:["skills/thoth-learn/SKILL.md","skills/thoth-learn/references/requests.md","skills/thoth-recall/SKILL.md",goal,continuity],conditionalProcedures:[],roles:["scrive","coordinator"],trigger:"Remember a decision, prepare a handoff, or recall current source-backed guidance.",prerequisiteIds:["project.read","project.write","helper.trusted","store.private"]},
]);
/** Call with the exact required closure; extra or missing resources are not silently discarded. */
export function procedureSourceDigest(procedureId:DefaultProcedureId,input:readonly WritingResource[]):string {
  const definition=defaultProcedure(procedureId),files=snapshot(input,DEFAULT_BASELINE_BOUNDS.profileBytes);resources(files,true);
  check(files.length===definition.requiredPaths.length&&definition.requiredPaths.every(path=>files.some(file=>file.path===path)),"Procedure source closure differs from its fixed definition.");
  return digestRecord({schemaVersion:1,procedure:definition,resources:sortedFiles(files)});
}
export function existingProviderSourceDigest(input:{source:WritingCatalogSource|Omit<WritingCatalogSource,"path">;entrypointSha256:string;resources:readonly WritingResource[]}):string {
  const value=snapshot(input,DEFAULT_BASELINE_BOUNDS.profileBytes);exact(value,["source","entrypointSha256","resources"]);
  const portable=!(value.source!==null&&typeof value.source==="object"&&Object.hasOwn(value.source,"path"));catalogSource(value.source,portable);resources(value.resources);check(hash(value.entrypointSha256),"Invalid existing provider entrypoint hash.");
  const {kind,name,scope}=value.source;
  return digestRecord({schemaVersion:1,source:{kind,name,scope},entrypointSha256:value.entrypointSha256,resources:sortedFiles(value.resources)});
}
function exactCapabilities(value:unknown):asserts value is Record<string,unknown>[] {
  check(Array.isArray(value)&&value.length===DEFAULT_CAPABILITY_IDS.length,"Default baseline requires exactly eight capabilities.");
  const seen=new Set<string>();
  for(const item of value){check(item!==null&&typeof item==="object"&&!Array.isArray(item),"Invalid default capability entry.");capability(item.capabilityId);check(!seen.has(item.capabilityId),"Duplicate default capability.");seen.add(item.capabilityId);}
}
function selection(value:unknown,id:DefaultCapabilityId):asserts value is DefaultCapabilitySelection {
  check(value!==null&&typeof value==="object"&&!Array.isArray(value),"Invalid default selection.");
  const item=value as Record<string,unknown>;
  if(item.selection==="default"){exact(item,["selection"]);return;}
  if(item.selection==="procedure"){
    exact(item,["selection","procedureId","review"]);check(DEFAULT_PROCEDURE_IDS.some(procedure=>procedure===item.procedureId),"Unknown selected procedure.");
    check(defaultProcedure(item.procedureId as DefaultProcedureId).capabilityId===id,"Procedure does not supply this capability.");compatibilityReview(item.review);return;
  }
  exact(item,["selection","providerId","source","entrypointSha256","resources","review"]);
  check(item.selection==="reuse"&&identifier(item.providerId)&&hash(item.entrypointSha256),"Invalid selected catalog provider.");catalogSource(item.source);resources(item.resources);compatibilityReview(item.review);
  check(item.review.sourceDigest===existingProviderSourceDigest({source:item.source,entrypointSha256:item.entrypointSha256,resources:item.resources}),"Existing review does not bind its complete source identity.");
}
export function parseDefaultBaselineProfile(input:unknown):BaselineProfileV2 {
  const value=snapshot(input,DEFAULT_BASELINE_BOUNDS.profileBytes);exact(value,["schemaVersion","profile","revision","capabilities"]);
  check(value.schemaVersion===2&&value.profile==="thoth-defaults"&&value.revision===2,"Unsupported default baseline profile.");exactCapabilities(value.capabilities);
  for(const item of value.capabilities){exact(item,["capabilityId","selection"]);capability(item.capabilityId);selection(item.selection,item.capabilityId);}
  return freeze(value as unknown as BaselineProfileV2);
}
function resolvedSelection(value:unknown,id:DefaultCapabilityId,portable=false):asserts value is DefaultResolvedSelection {
  check(value!==null&&typeof value==="object"&&!Array.isArray(value),"Invalid resolved default selection.");const item=value as Record<string,unknown>;
  if(item.kind==="procedure"){
    exact(item,["kind","procedureId","sourceDigest","resources"]);check(DEFAULT_PROCEDURE_IDS.some(procedure=>procedure===item.procedureId)&&hash(item.sourceDigest),"Invalid resolved procedure.");
    const procedureId=item.procedureId as DefaultProcedureId;check(defaultProcedure(procedureId).capabilityId===id,"Resolved procedure does not supply this capability.");resources(item.resources,true);
    const currentDigest=procedureSourceDigest(procedureId,item.resources);
    const legacy=portable?LEGACY_STORED_PROCEDURES.find(definition=>definition.procedureId===procedureId):undefined;
    const legacyDigest=legacy?digestRecord({schemaVersion:1,procedure:legacy,resources:sortedFiles(item.resources)}):null;
    check(item.sourceDigest===currentDigest||legacyDigest!==null&&item.sourceDigest===legacyDigest,"Resolved procedure digest differs from its exact resource closure.");return;
  }
  exact(item,["kind","providerId","source","entrypointSha256","resources","sourceDigest"]);check(item.kind==="existing"&&identifier(item.providerId)&&hash(item.entrypointSha256)&&hash(item.sourceDigest),"Invalid resolved provider.");
  catalogSource(item.source,portable);resources(item.resources);
  check(item.sourceDigest===existingProviderSourceDigest({source:item.source,entrypointSha256:item.entrypointSha256,resources:item.resources}),"Resolved provider digest differs from its source/resource identity.");
}
function prerequisites(value:unknown,id:DefaultCapabilityId):asserts value is DefaultPrerequisiteObservation[] {
  const required=DEFAULT_PROCEDURES.find(item=>item.capabilityId===id)!.prerequisiteIds;
  check(Array.isArray(value)&&value.length===required.length,"Default prerequisite coverage is incomplete.");const seen=new Set<string>();
  for(const item of value){
    exact(item,["prerequisiteId","status","evidence","reason"]);
    check(typeof item.prerequisiteId==="string"&&required.some(key=>key===item.prerequisiteId)&&!seen.has(item.prerequisiteId),"Unknown or duplicate default prerequisite.");seen.add(item.prerequisiteId);
    check(["available","unavailable","unknown","not-applicable"].some(status=>status===item.status)&&text(item.reason),"Invalid prerequisite observation.");
    check(Array.isArray(item.evidence)&&item.evidence.length<=DEFAULT_BASELINE_BOUNDS.evidencePerPrerequisite,"Invalid prerequisite evidence.");const ids=new Set<string>();
    for(const evidence of item.evidence){const result=validateEvidenceReference(evidence);check(result.valid,"Invalid prerequisite evidence reference.");check(!ids.has(result.value.evidenceId),"Duplicate prerequisite evidence.");ids.add(result.value.evidenceId);}
    if(item.status==="available"||item.status==="unavailable")check(item.evidence.some(evidence=>(evidence as EvidenceReferenceV1).kind==="inspection"||(evidence as EvidenceReferenceV1).kind==="execution"),"Observed prerequisite status requires inspection or execution evidence.");
  }
}
export function parseDefaultBaselineResolution(input:unknown):BaselineResolutionV2 {
  const value=snapshot(input,DEFAULT_BASELINE_BOUNDS.resolutionBytes);exact(value,["schemaVersion","profile","proposalDigest","status","capabilities","issues","limitations"]);
  check(value.schemaVersion===2&&hash(value.proposalDigest)&&(value.status==="resolved"||value.status==="needs-review"),"Unsupported default baseline resolution.");const profile=parseDefaultBaselineProfile(value.profile);
  exactCapabilities(value.capabilities);findings(value.issues);findings(value.limitations);
  for(const item of value.capabilities){
    exact(item,["capabilityId","status","selection","observations","prerequisites","issues","limitations"]);capability(item.capabilityId);
    check(["reused","proposed-procedure","needs-review"].some(status=>status===item.status),"Invalid capability resolution status.");findings(item.issues);findings(item.limitations);prerequisites(item.prerequisites,item.capabilityId);
    exact(item.observations,["catalog","files","installation","availability","exercise"]);const observed=item.observations;
    check(["observed","unknown"].some(state=>state===observed.catalog)&&["matched","not-inspected"].some(state=>state===observed.files)&&["observed-owned","not-established"].some(state=>state===observed.installation)&&["available","proposed","unknown"].some(state=>state===observed.availability)&&observed.exercise==="not-run","Invalid default capability observations.");
    if(item.prerequisites.some(prerequisite=>prerequisite.status==="unknown"||prerequisite.status==="unavailable"))check(item.limitations.length>0,"Unmet or unknown prerequisites require an explicit limitation.");
    if(item.status==="needs-review") {check(item.selection===null&&item.issues.length>0&&observed.availability==="unknown","Unresolved capability cannot claim a selected available provider.");continue;}
    check(item.issues.length===0&&observed.catalog==="observed"&&observed.files==="matched","Resolved capability requires current source/catalog inspection and no blockers.");
    resolvedSelection(item.selection,item.capabilityId);const chosen=profile.capabilities.find(entry=>entry.capabilityId===item.capabilityId)!.selection;
    check(chosen.selection!=="default","A default candidate has no source-bound compatibility review.");
    check(chosen.review.proposalDigest===value.proposalDigest&&chosen.review.sourceDigest===item.selection.sourceDigest,"Resolved capability review is stale for this proposal or source.");
    if(item.status==="proposed-procedure"){
      check(chosen.selection==="procedure"&&item.selection.kind==="procedure"&&chosen.procedureId===item.selection.procedureId&&observed.availability==="proposed","Procedure resolution contradicts its profile or observations.");
    } else {
      check(chosen.selection==="reuse"&&item.selection.kind==="existing"&&observed.availability==="available","Existing resolution contradicts its profile or observations.");
      check(chosen.providerId===item.selection.providerId&&digestRecord(chosen.source)===digestRecord(item.selection.source)&&chosen.entrypointSha256===item.selection.entrypointSha256&&digestRecord(sortedFiles(chosen.resources))===digestRecord(sortedFiles(item.selection.resources)),"Existing resolved source differs from the reviewed profile.");
    }
  }
  const unresolved=value.capabilities.some(item=>item.status==="needs-review")||value.issues.length>0;
  check((value.status==="needs-review")===unresolved,"Aggregate baseline readiness contradicts its entries.");
  return freeze(value as unknown as BaselineResolutionV2);
}
export function parsePortableDefaultBaselineConfiguration(input:unknown):PortableBaselineConfigurationV2 {
  const value=snapshot(input,DEFAULT_BASELINE_BOUNDS.configurationBytes);exact(value,["schemaVersion","profile","capabilities"]);
  exact(value.profile,["schemaVersion","profile","revision"]);check(value.schemaVersion===2&&value.profile.schemaVersion===2&&value.profile.profile==="thoth-defaults"&&value.profile.revision===2,"Unsupported portable default configuration.");
  exactCapabilities(value.capabilities);
  for(const item of value.capabilities){exact(item,["capabilityId","selection"]);capability(item.capabilityId);resolvedSelection(item.selection,item.capabilityId,true);}
  return freeze(value as unknown as PortableBaselineConfigurationV2);
}
/** Stable configured identities exclude machine paths, audit prose, proposal digests and readiness. */
export function defaultBaselineConfiguration(input:BaselineResolutionV2):PortableBaselineConfigurationV2 {
  const resolution=parseDefaultBaselineResolution(input);check(resolution.status==="resolved","Unresolved default coverage has no installed configuration.");
  const capabilities=DEFAULT_CAPABILITY_IDS.map(capabilityId=>{
    const selected=resolution.capabilities.find(item=>item.capabilityId===capabilityId)!.selection!;
    if(selected.kind==="procedure")return {capabilityId,selection:{...selected,resources:sortedFiles(selected.resources)}};
    const {path:_path,...source}=selected.source;
    return {capabilityId,selection:{...selected,source,resources:sortedFiles(selected.resources)}};
  });
  return parsePortableDefaultBaselineConfiguration({schemaVersion:2,profile:{schemaVersion:2,profile:"thoth-defaults",revision:2},capabilities});
}
