import { isAbsolute } from "node:path";
import { validateProjectRelativePath } from "./index.js";
import { canonicalJson, digestRecord } from "./reconciliation.js";

export const WRITING_CAPABILITY = "writing.humanized";
export const WRITING_ASSET = "thoth-humanize";
export const BASELINE_BOUNDS = Object.freeze({resources:32,fileBytes:256*1024,totalBytes:2*1024*1024});
export interface WritingResource {path:string;sha256:string}
export interface WritingCatalogSource {kind:"codex-catalog";name:string;scope:"user"|"repo"|"system"|"admin";path:string}
export type WritingSelection = {selection:"default"}|{selection:"packaged";assetId:"thoth-humanize"}|{selection:"reuse";providerId:string;source:WritingCatalogSource;review:{entrypointSha256:string;resources:WritingResource[];compatibility:{status:"compatible";summary:string}}};
export interface BaselineProfileV1 {schemaVersion:1;profile:"thoth-defaults";revision:1;writing:WritingSelection}
export type BaselineSelection = {kind:"packaged";assetId:"thoth-humanize";sourceDigest:string}|{kind:"existing";providerId:string;source:WritingCatalogSource;entrypointSha256:string;resources:WritingResource[]};
export type PortableBaselineSelection = Extract<BaselineSelection,{kind:"packaged"}>|{kind:"existing";providerId:string;source:Omit<WritingCatalogSource,"path">;entrypointSha256:string;resources:WritingResource[]};
export interface BaselineResolutionV1 {
  schemaVersion:1;capabilityId:"writing.humanized";profile:BaselineProfileV1;
  status:"reused"|"proposed-packaged"|"needs-review";selection:BaselineSelection|null;
  observations:{catalog:"observed"|"unknown";files:"matched"|"not-inspected";installation:"observed-owned"|"not-established";availability:"available"|"proposed"|"unknown";exercise:"not-run"};
  issues:string[];limitations:string[];
}
export const DEFAULT_BASELINE:BaselineProfileV1 = Object.freeze({schemaVersion:1,profile:"thoth-defaults",revision:1,writing:Object.freeze({selection:"default"})});
function check(value:unknown,message:string):asserts value {if(!value)throw new TypeError(message);}
function exact(value:unknown,keys:string[]):asserts value is Record<string,unknown> {check(value!==null&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===keys.sort().join(","),"Invalid baseline fields.");}
function hash(value:unknown):value is string {return typeof value==="string"&&/^[a-f0-9]{64}$/u.test(value);}
function identifier(value:unknown):value is string {return typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value);}
function catalogSource(value:unknown):asserts value is WritingCatalogSource {
  exact(value,["kind","name","scope","path"]);check(value.kind==="codex-catalog"&&identifier(value.name)&&["user","repo","system","admin"].some(item=>item===value.scope)&&typeof value.path==="string"&&isAbsolute(value.path)&&!/[\u0000-\u001f]/u.test(value.path),"Invalid catalog source identity.");
}
function resources(value:unknown):asserts value is WritingResource[] {
  check(Array.isArray(value)&&value.length<=BASELINE_BOUNDS.resources,"Invalid writing resources.");
  const seen=new Set<string>();
  for(const item of value){exact(item,["path","sha256"]);check(typeof item.path==="string"&&validateProjectRelativePath(item.path).valid&&item.path!=="SKILL.md"&&!seen.has(item.path.toLowerCase())&&hash(item.sha256),"Invalid writing resource identity.");seen.add(item.path.toLowerCase());}
}
function freeze<T>(value:T):T {if(value&&typeof value==="object"){for(const item of Object.values(value))freeze(item);Object.freeze(value);}return value;}
export function parseBaselineProfile(input:unknown):BaselineProfileV1 {
  const json=canonicalJson(input);check(Buffer.byteLength(json)<=64*1024,"Baseline profile exceeds 64 KiB.");
  const value:unknown=JSON.parse(json);exact(value,["schemaVersion","profile","revision","writing"]);
  check(value.schemaVersion===1&&value.profile==="thoth-defaults"&&value.revision===1,"Unsupported baseline profile.");
  const writing=value.writing;check(writing!==null&&typeof writing==="object"&&!Array.isArray(writing),"Invalid writing selection.");
  const choice=writing as Record<string,unknown>;
  if(choice.selection==="default")exact(choice,["selection"]);
  else if(choice.selection==="packaged"){exact(choice,["selection","assetId"]);check(choice.assetId===WRITING_ASSET,"Unknown packaged writing asset.");}
  else {
    exact(choice,["selection","providerId","source","review"]);
    check(choice.selection==="reuse"&&identifier(choice.providerId),"Invalid reused writing provider.");catalogSource(choice.source);
    exact(choice.review,["entrypointSha256","resources","compatibility"]);check(hash(choice.review.entrypointSha256),"Invalid writing entrypoint hash.");resources(choice.review.resources);
    exact(choice.review.compatibility,["status","summary"]);
    check(choice.review.compatibility.status==="compatible"&&typeof choice.review.compatibility.summary==="string"&&choice.review.compatibility.summary.trim().length>0&&choice.review.compatibility.summary.length<=2048,"Writing compatibility must be reviewed against the exact source.");
  }
  return freeze(value as unknown as BaselineProfileV1);
}
export function parseBaselineResolution(input:unknown):BaselineResolutionV1 {
  const json=canonicalJson(input);check(Buffer.byteLength(json)<=128*1024,"Baseline resolution exceeds 128 KiB.");
  const value:unknown=JSON.parse(json);exact(value,["schemaVersion","capabilityId","profile","status","selection","observations","issues","limitations"]);
  check(value.schemaVersion===1&&value.capabilityId===WRITING_CAPABILITY,"Unsupported baseline resolution.");parseBaselineProfile(value.profile);
  check(value.status==="reused"||value.status==="proposed-packaged"||value.status==="needs-review","Invalid baseline status.");
  if(value.selection!==null){const item=value.selection;check(item!==null&&typeof item==="object"&&!Array.isArray(item),"Invalid baseline selection.");if((item as Record<string,unknown>).kind==="packaged"){exact(item,["kind","assetId","sourceDigest"]);check(item.assetId===WRITING_ASSET&&hash(item.sourceDigest),"Invalid packaged source identity.");check(value.status==="proposed-packaged","Packaged baseline is a proposal.");}else{exact(item,["kind","providerId","source","entrypointSha256","resources"]);check(item.kind==="existing"&&identifier(item.providerId)&&hash(item.entrypointSha256),"Invalid existing source identity.");catalogSource(item.source);resources(item.resources);check(value.status==="reused","Existing selection must be reviewed.");}}
  else check(value.status==="needs-review","Missing baseline selection.");
  exact(value.observations,["catalog","files","installation","availability","exercise"]);
  const observation=value.observations;
  check(["observed","unknown"].some(item=>item===observation.catalog)&&["matched","not-inspected"].some(item=>item===observation.files)&&["observed-owned","not-established"].some(item=>item===observation.installation)&&["available","proposed","unknown"].some(item=>item===observation.availability)&&observation.exercise==="not-run","Invalid baseline observations.");
  for(const key of ["issues","limitations"])check(Array.isArray(value[key])&&(value[key] as unknown[]).length<=32&&(value[key] as unknown[]).every(item=>typeof item==="string"&&item.length>0&&item.length<=2048),"Invalid baseline findings.");
  check(value.status==="needs-review"?(value.issues as string[]).length>0:(value.issues as string[]).length===0&&observation.catalog==="observed"&&observation.files==="matched","Baseline readiness contradicts evidence.");
  const profile=parseBaselineProfile(value.profile);
  if(value.status==="needs-review")check(observation.availability==="unknown","Unresolved baseline cannot claim availability.");
  if(value.status==="reused"){
    check(observation.availability==="available"&&profile.writing.selection!=="packaged","Reused baseline contradicts the selected profile.");
    if(profile.writing.selection==="reuse"){
      const chosen=profile.writing,selection=value.selection as unknown as Extract<BaselineSelection,{kind:"existing"}>;
      check(selection.providerId===chosen.providerId&&digestRecord(selection.source)===digestRecord(chosen.source)&&selection.entrypointSha256===chosen.review.entrypointSha256&&digestRecord(selection.resources)===digestRecord(chosen.review.resources),"Reused source differs from its reviewed profile.");
    }
  }
  if(value.status==="proposed-packaged")check(observation.availability==="proposed"&&profile.writing.selection!=="reuse","Packaged baseline contradicts its profile or readiness.");
  return freeze(value as unknown as BaselineResolutionV1);
}
/** Readiness observations do not churn installed configuration on catalog refresh. */
export function baselineConfiguration(value:BaselineResolutionV1){
  let selection:PortableBaselineSelection|null=value.selection;
  if(value.selection?.kind==="existing"){const {path:_path,...source}=value.selection.source;selection={...value.selection,source};}
  return {schemaVersion:1,capabilityId:WRITING_CAPABILITY,profile:{schemaVersion:1,profile:value.profile.profile,revision:value.profile.revision},selection};
}
export function parsePortableBaselineSelection(value:unknown):PortableBaselineSelection {
  check(value!==null&&typeof value==="object"&&!Array.isArray(value),"Invalid portable baseline selection.");
  const selected=value as Record<string,unknown>;
  if(selected.kind==="packaged"){exact(selected,["kind","assetId","sourceDigest"]);check(selected.assetId===WRITING_ASSET&&hash(selected.sourceDigest),"Invalid packaged baseline identity.");}
  else {exact(selected,["kind","providerId","source","entrypointSha256","resources"]);check(selected.kind==="existing"&&identifier(selected.providerId)&&hash(selected.entrypointSha256),"Invalid portable provider identity.");exact(selected.source,["kind","name","scope"]);const source=selected.source;check(source.kind==="codex-catalog"&&identifier(source.name)&&["user","repo","system","admin"].some(scope=>scope===source.scope),"Invalid portable catalog identity.");resources(selected.resources);}
  return freeze(JSON.parse(canonicalJson(value)) as PortableBaselineSelection);
}
export function writingAssetDigest(files:{path:string;content:{sha256:string}}[]):string {return digestRecord(files.filter(file=>file.path.startsWith("skills/thoth-humanize/")).map(file=>({path:file.path,sha256:file.content.sha256})).sort((a,b)=>a.path.localeCompare(b.path)));}
