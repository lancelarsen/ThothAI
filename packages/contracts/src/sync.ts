import { AGENT_ROLES, STORED_AGENT_ROLES, roleSkillNames, validateProjectRelativePath, type AgentRole } from "./index.js";
import { canonicalJson, digestRecord, MAX_PREVIEW_ARTIFACTS } from "./reconciliation.js";
import { parseSetupWorkflow, type SetupWorkflowRequest } from "./setup-workflow.js";
import { assertDefaultInputBounds } from "./default-baseline.js";

export const SYNC_STATE_PATH = ".thoth/sync-state.json";
export const SYNC_FORMATS = Object.freeze({adapter:"codex-role-pass-v1",installation:2,reconciliation:3,journal:3,store:1});
export const SYNC_SKILLS = ["thoth","thoth-discover","thoth-plan","thoth-goal","thoth-review","thoth-doctor","thoth-learn","thoth-recall","thoth-sync","thoth-humanize"];
export const PRIOR_METHOD_ASSETS = ["specialist-methods","l2-invariant-check","l2-skill-trial","l2-recall-check"]
  .map(name=>`skills/thoth-goal/references/${name}.md`);
export const METHOD_ASSET_PATHS = [...PRIOR_METHOD_ASSETS,...["l2-design-challenge","l2-visual-fidelity","l2-regression-hunter"]
  .map(name=>`skills/thoth-goal/references/${name}.md`)];
export const COMMAND_SKILL = "thoth-commands";
export const COMMAND_REFERENCE = "skills/thoth/references/commands.md";
export const COMMAND_ASSET_PATHS = [`skills/${COMMAND_SKILL}/SKILL.md`, `skills/${COMMAND_SKILL}/agents/openai.yaml`, COMMAND_REFERENCE];
export const PROJECT_ACTION_SKILLS = ["thoth-install", "thoth-update", "thoth-interview"] as const;
export const PROJECT_ACTION_ASSET_PATHS = PROJECT_ACTION_SKILLS.flatMap(name=>[`skills/${name}/SKILL.md`, `skills/${name}/agents/openai.yaml`]);
export function roleSkillAssets(role:AgentRole):string[] {
  const files=roleSkillNames(role).flatMap(name=>[`skills/${name}/SKILL.md`,`skills/${name}/agents/openai.yaml`]);
  if(role==="sage")files.push("skills/thoth-sage/GUIDE.md","skills/thoth-sage/scripts/sage.py","skills/thoth-sage/scripts/council.py","skills/thoth-sage/scripts/delegation.py","skills/thoth-sage/scripts/art.json","skills/thoth-sage/scripts/methods.json","skills/thoth-sage/scripts/scenarios.json");
  return files;
}

export function commandPickerSkillNames(files:readonly unknown[]):string[] {
  return [COMMAND_SKILL,...PROJECT_ACTION_SKILLS].filter(name=>files.some(file=>
    typeof file==="object"&&file!==null&&"path" in file&&file.path===`skills/${name}/SKILL.md`));
}
export interface ReleaseAsset {id:string;source:string|null;destination:string;ownership:"managed"|"mixed";merge:"text"|"control"|"routing"}
export interface ReleaseModule {id:string;version:string;required:boolean;dependencies:string[];assets:ReleaseAsset[]}
export interface ReleaseCatalogV1 {
  schemaVersion:1;recordType:"thoth-release-catalog";
  release:{packageName:"thoth-workspace";version:string;canonicalBundleDigest:string};
  compatibility:{sourceManifests:number[];migrations:string[];formats:typeof SYNC_FORMATS};
  modules:ReleaseModule[];
}
export type ReleaseCatalogV2=Omit<ReleaseCatalogV1,"schemaVersion">&{schemaVersion:2};
export type ReleaseCatalogV3=Omit<ReleaseCatalogV1,"schemaVersion">&{schemaVersion:3};
export type ReleaseCatalog=ReleaseCatalogV1|ReleaseCatalogV2|ReleaseCatalogV3;
export interface SyncRequestV1 {
  schemaVersion:1;recordType:"sync-request";projectId:string;checkoutId:string;taskId:string;
  expectedInstalledPinDigest:string;expectedTargetPinDigest:string;expectedCatalogDigest:string;
  workflow:SetupWorkflowRequest;
  changes:{modules:{id:string;state:"enabled"|"disabled"}[];assets:{id:string;state:"selected"|"project-removed"}[]};
}
export interface SyncAssetState {
  id:string;moduleId:string;path:string;ownership:"managed"|"mixed";
  state:"selected"|"upstream-absent"|"project-removed";upstreamSha256:string|null;
  removedBy:"module"|"asset"|null;
}
export interface SyncStateV1 {
  schemaVersion:1;recordType:"thoth-sync-state";projectId:string;
  release:{packageName:"thoth-workspace";version:string;catalogDigest:string;targetHelperPinDigest:string};
  formats:typeof SYNC_FORMATS;configurationDigest:string;
  acceptedReleases:{version:string;catalogDigest:string|null;helperPinDigest:string}[];
  modules:{id:string;version:string;state:"enabled"|"disabled"}[];assets:SyncAssetState[];
}
export function syncCheck(condition:unknown,message:string):asserts condition {if(!condition)throw new TypeError(message);}
export function syncObject(value:unknown,keys:string[],label:string):asserts value is Record<string,unknown> {
  syncCheck(value!==null&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===[...keys].sort().join(","),`Invalid ${label} fields.`);
}
export function syncSha(value:unknown):value is string {return typeof value==="string"&&/^[a-f0-9]{64}$(?![\s\S])/.test(value);}
export function syncId(value:unknown):value is string {return typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$(?![\s\S])/.test(value);}
export function syncFreeze<T>(value:T):T {if(value&&typeof value==="object"){for(const child of Object.values(value))syncFreeze(child);Object.freeze(value);}return value;}
function snapshot(input:unknown,max=1024*1024):unknown {assertDefaultInputBounds(input,max);const text=canonicalJson(input);syncCheck(Buffer.byteLength(text)<=max,"Sync record exceeds its byte bound.");return JSON.parse(text);}
function moduleId(value:unknown):value is string {return value==="core"||value==="writing"||typeof value==="string"&&STORED_AGENT_ROLES.some(role=>value===`role.${role}`);}
export function catalogAsset(source:string|null,control?:string):{moduleId:string;asset:ReleaseAsset} {
  if(source===null){
    syncCheck(["helper-pin","render-manifest","routing"].includes(control??""),"Unknown generated release control.");
    const routing=control==="routing";
    return {moduleId:"core",asset:{id:`control.${control}`,source:null,destination:routing?"$routing":`.thoth/${control}.json`,ownership:routing?"mixed":"managed",merge:routing?"routing":"control"}};
  }
  syncCheck(validateProjectRelativePath(source).valid,"Invalid release source path.");
  if(source.startsWith("skills/")){
    if(COMMAND_ASSET_PATHS.includes(source)||PROJECT_ACTION_ASSET_PATHS.includes(source))return {moduleId:"core",asset:{id:source,source,destination:`.agents/${source}`,ownership:"managed",merge:"text"}};
    const role=AGENT_ROLES.find(role=>roleSkillAssets(role).includes(source));
    if(role)return {moduleId:`role.${role}`,asset:{id:source,source,destination:`.agents/${source}`,ownership:"managed",merge:"text"}};
    const parts=source.split("/");syncCheck(SYNC_SKILLS.includes(parts[1]!)&&parts.length>=3&&/\.(md|txt)$/.test(source),"Unknown skill resource.");
    return {moduleId:parts[1]==="thoth-humanize"?"writing":"core",asset:{id:source,source,destination:`.agents/${source}`,ownership:"managed",merge:"text"}};
  }
  const role=STORED_AGENT_ROLES.find(role=>["ROLE","GUIDANCE","CHECKLISTS","SKILLS"].some(name=>source===`agents/${role}/${name}.md`));
  syncCheck(role,"Unknown role resource.");
  return {moduleId:`role.${role}`,asset:{id:source,source,destination:`.thoth/${source}`,ownership:"managed",merge:"text"}};
}
export function parseReleaseCatalog(input:unknown):ReleaseCatalog {
  const value=snapshot(input);syncObject(value,["schemaVersion","recordType","release","compatibility","modules"],"release catalog");
  syncCheck((value.schemaVersion===1||value.schemaVersion===2||value.schemaVersion===3)&&value.recordType==="thoth-release-catalog","Unsupported release catalog.");
  syncObject(value.release,["packageName","version","canonicalBundleDigest"],"release identity");
  syncCheck(value.release.packageName==="thoth-workspace"&&syncId(value.release.version)&&syncSha(value.release.canonicalBundleDigest),"Invalid release identity.");
  syncObject(value.compatibility,["sourceManifests","migrations","formats"],"release compatibility");
  const manifests=value.schemaVersion===1?[4,5]:value.schemaVersion===2?[4,5,6]:[4,5,6,7];
  const migrations=value.schemaVersion===1?["codex-manifest-4-5-v1"]:value.schemaVersion===2?["codex-manifest-4-5-6-v2"]:["codex-manifest-4-5-6-7-v3"];
  syncCheck(digestRecord(value.compatibility.formats)===digestRecord(SYNC_FORMATS)&&digestRecord(value.compatibility.sourceManifests)===digestRecord(manifests)&&digestRecord(value.compatibility.migrations)===digestRecord(migrations),"Unsupported release compatibility or migration.");
  syncCheck(Array.isArray(value.modules)&&value.modules.length>=1&&value.modules.length<=2+AGENT_ROLES.length,"Invalid module count.");
  const modules=new Set<string>(),assets=new Set<string>(),paths=new Set<string>();let count=0;
  for(const mod of value.modules){
    syncObject(mod,["id","version","required","dependencies","assets"],"release module");
    syncCheck(moduleId(mod.id)&&!modules.has(mod.id)&&syncId(mod.version)&&mod.required===(mod.id==="core"),"Invalid or duplicate release module.");modules.add(mod.id);
    syncCheck(digestRecord(mod.dependencies)===digestRecord(mod.id==="core"?[]:["core"]),"Unsupported module dependencies.");
    syncCheck(Array.isArray(mod.assets)&&mod.assets.length<=100,"Invalid release assets.");
    for(const asset of mod.assets){
      syncObject(asset,["id","source","destination","ownership","merge"],"release asset");
      syncCheck(asset.source===null||typeof asset.source==="string","Invalid source resource.");
      const known=catalogAsset(asset.source,typeof asset.id==="string"?asset.id.replace(/^control\./,""):undefined);
      syncCheck(known.moduleId===mod.id&&digestRecord(known.asset)===digestRecord(asset)&&!assets.has(known.asset.id),"Unknown, duplicate or altered release mapping.");assets.add(known.asset.id);
      const path=known.asset.destination.toLowerCase();syncCheck(!paths.has(path)&&![...paths].some(other=>path.startsWith(other+"/")||other.startsWith(path+"/")),"Release destinations overlap.");paths.add(path);
      syncCheck(++count<MAX_PREVIEW_ARTIFACTS,"Release catalog exceeds the artifact bound.");
    }
  }
  syncCheck(modules.has("core")&&["control.helper-pin","control.render-manifest","control.routing"].every(id=>assets.has(id)),"Required core controls are missing.");
  return syncFreeze(value as unknown as ReleaseCatalog);
}
export function parseSyncRequest(input:unknown):SyncRequestV1 {
  const value=snapshot(input,13*1024*1024);syncObject(value,["schemaVersion","recordType","projectId","checkoutId","taskId","expectedInstalledPinDigest","expectedTargetPinDigest","expectedCatalogDigest","workflow","changes"],"sync request");
  syncCheck(value.schemaVersion===1&&value.recordType==="sync-request"&&[value.projectId,value.checkoutId,value.taskId].every(syncId),"Invalid sync request identity.");
  syncCheck([value.expectedInstalledPinDigest,value.expectedTargetPinDigest,value.expectedCatalogDigest].every(syncSha),"Sync requires exact installed, target and catalog digests.");
  value.workflow=parseSetupWorkflow(value.workflow);
  const workflow=value.workflow as SetupWorkflowRequest;
  syncCheck(workflow.taskId===value.taskId&&workflow.setup.assessment.projectId===value.projectId,"Sync workflow identity differs.");
  syncObject(value.changes,["modules","assets"],"sync choices");
  for(const kind of ["modules","assets"]){
    const list=value.changes[kind];syncCheck(Array.isArray(list)&&list.length<MAX_PREVIEW_ARTIFACTS,"Invalid sync choice count.");const seen=new Set<string>();
    for(const choice of list){syncObject(choice,["id","state"],"sync choice");syncCheck(typeof choice.id==="string"&&choice.id.length<=256&&!seen.has(choice.id),"Invalid or duplicate sync choice.");seen.add(choice.id);
      syncCheck(kind==="modules"?moduleId(choice.id)&&["enabled","disabled"].includes(String(choice.state)):["selected","project-removed"].includes(String(choice.state)),"Unsupported sync choice.");
      syncCheck(typeof choice.state==="string","Sync choice state must be a string.");
      if(kind==="modules"&&choice.id==="core")syncCheck(choice.state==="enabled","Core cannot be disabled.");
      if(kind==="assets")syncCheck(!choice.id.startsWith("control."),"Generated controls cannot be excluded.");
    }
  }
  return syncFreeze(value as unknown as SyncRequestV1);
}
export function parseSyncState(input:unknown):SyncStateV1 {
  const value=snapshot(input);syncObject(value,["schemaVersion","recordType","projectId","release","formats","configurationDigest","acceptedReleases","modules","assets"],"sync state");
  syncCheck(value.schemaVersion===1&&value.recordType==="thoth-sync-state"&&syncId(value.projectId)&&syncSha(value.configurationDigest)&&digestRecord(value.formats)===digestRecord(SYNC_FORMATS),"Unsupported sync state.");
  syncObject(value.release,["packageName","version","catalogDigest","targetHelperPinDigest"],"installed release");
  syncCheck(value.release.packageName==="thoth-workspace"&&syncId(value.release.version)&&syncSha(value.release.catalogDigest)&&syncSha(value.release.targetHelperPinDigest),"Invalid installed release identity.");
  syncCheck(Array.isArray(value.acceptedReleases)&&value.acceptedReleases.length>0&&value.acceptedReleases.length<=32,'Accepted release history exceeds its supported bound.');
  const versions=new Set<string>();
  for(const release of value.acceptedReleases){syncObject(release,['version','catalogDigest','helperPinDigest'],'accepted release');syncCheck(syncId(release.version)&&!versions.has(release.version)&&(release.catalogDigest===null||syncSha(release.catalogDigest))&&syncSha(release.helperPinDigest),'Invalid accepted release history.');versions.add(release.version);}
  const currentRelease=value.release;
  syncCheck(value.acceptedReleases.some(release=>release.version===currentRelease.version&&release.catalogDigest===currentRelease.catalogDigest&&release.helperPinDigest===currentRelease.targetHelperPinDigest),'Current release is absent from accepted history.');
  syncCheck(Array.isArray(value.modules)&&value.modules.length<=2+STORED_AGENT_ROLES.length&&Array.isArray(value.assets)&&value.assets.length<MAX_PREVIEW_ARTIFACTS,"Invalid installed release membership.");
  const modules=new Map<string,string>();
  for(const mod of value.modules){syncObject(mod,["id","version","state"],"installed module");syncCheck(moduleId(mod.id)&&!modules.has(mod.id)&&syncId(mod.version)&&typeof mod.state==="string"&&["enabled","disabled"].includes(mod.state),"Invalid installed module.");modules.set(mod.id,mod.state);}
  syncCheck(modules.get("core")==="enabled","Installed core must remain enabled.");
  const ids=new Set<string>(),paths=new Set<string>();
  for(const asset of value.assets){
    syncObject(asset,["id","moduleId","path","ownership","state","upstreamSha256","removedBy"],"installed asset");
    syncCheck(typeof asset.id==="string"&&typeof asset.moduleId==="string"&&modules.has(asset.moduleId)&&typeof asset.path==="string"&&validateProjectRelativePath(asset.path).valid&&typeof asset.state==="string"&&["selected","upstream-absent","project-removed"].includes(asset.state),"Invalid installed asset fields.");
    const control=asset.id.startsWith("control.");const mapping=catalogAsset(control?null:asset.id,control?asset.id.slice(8):undefined);
    syncCheck(mapping.moduleId===asset.moduleId&&mapping.asset.ownership===asset.ownership&&(mapping.asset.destination==="$routing"?!asset.path.includes("/"):mapping.asset.destination===asset.path),"Installed asset mapping is unsupported.");
    syncCheck(!ids.has(asset.id)&&!paths.has(asset.path.toLowerCase()),"Duplicate installed asset.");ids.add(asset.id);paths.add(asset.path.toLowerCase());
    syncCheck(asset.state==="selected"?syncSha(asset.upstreamSha256)&&modules.get(asset.moduleId)==="enabled":asset.upstreamSha256===null,"Installed asset state/digest is inconsistent.");
    syncCheck(asset.state==='project-removed'?asset.removedBy==='module'||asset.removedBy==='asset':asset.removedBy===null,'Invalid exclusion cause.');
    if(control)syncCheck(asset.state==="selected","Generated control state is unsupported.");
  }
  return syncFreeze(value as unknown as SyncStateV1);
}
