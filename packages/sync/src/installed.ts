import { digestRecord, MAX_PREVIEW_ARTIFACTS, type FileContent } from '../../contracts/src/reconciliation.js';
import { parseHelperPin, type HelperPinV1 } from '../../contracts/src/helper-pin.js';
import type { InstallationState } from '../../contracts/src/installation.js';
import { parsePortableDefaultBaselineConfiguration } from '../../contracts/src/default-baseline.js';
import { parseDelegatedCoordinationPolicy } from '../../contracts/src/setup-workflow.js';
import { catalogAsset, parseSyncState, syncCheck, syncObject, syncSha, SYNC_STATE_PATH, type SyncAssetState, type SyncStateV1 } from '../../contracts/src/sync.js';

export const MANIFEST_PATH='.thoth/render-manifest.json';
export const PIN_PATH='.thoth/helper-pin.json';
export function decodeControl(content:FileContent):unknown {
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(content.contentBase64,'base64')));}catch{throw new TypeError('An installed control record is not valid UTF-8 JSON.');}
}
export interface InstalledRelease {pin:HelperPinV1;manifest:Record<string,unknown>;sync:SyncStateV1|null;assets:SyncAssetState[];migration:string|null}
export function readInstalledRelease(installation:InstallationState):InstalledRelease {
  const control=(path:string)=>{
    const entry=installation.artifacts.find(item=>item.path.toLowerCase()===path);
    syncCheck(entry?.path===path&&entry.ownership==='managed'&&entry.baseline!==null&&!entry.routing,`Migration needed: private ${path} ownership is missing or unsupported.`);
    return entry.baseline;
  };
  const pin=parseHelperPin(decodeControl(control(PIN_PATH)));
  const manifest=decodeControl(control(MANIFEST_PATH));
  syncCheck(manifest!==null&&typeof manifest==='object'&&!Array.isArray(manifest),'Migration needed: invalid render manifest.');
  const m=manifest as Record<string,unknown>;
  syncObject(m,['schemaVersion','recordType','projectId','projectRoot','package','host','authorities','roles','bindings','workflows',...(m.schemaVersion===5||m.schemaVersion===6||m.schemaVersion===7?['baseline']:[]),...(m.schemaVersion===7?['coordination']:[]),'learning','artifacts','routing','manifestPath','helperBinding','hostActivation','capture','applied','configurationDigest'],'private render manifest');
  const {configurationDigest,...configuration}=m;
  syncCheck([4,5,6,7].includes(m.schemaVersion as number)&&m.recordType==='codex-render-manifest'&&configurationDigest===digestRecord(configuration)&&m.projectId===installation.projectId&&m.projectRoot===installation.canonicalProjectRoot&&m.manifestPath===MANIFEST_PATH&&m.applied===false&&m.hostActivation==='not-run'&&m.capture==='not-configured','Migration needed: unsupported render configuration.');
  if(m.schemaVersion===6||m.schemaVersion===7)parsePortableDefaultBaselineConfiguration(m.baseline);
  if(m.schemaVersion===7)parseDelegatedCoordinationPolicy(m.coordination);
  syncCheck(digestRecord(m.package)===digestRecord({name:pin.package.name,version:pin.package.version,bundleDigest:pin.canonicalBundleDigest})&&installation.installedVersion===pin.package.version,'Private release, manifest and helper identity differ.');
  syncCheck(digestRecord(m.helperBinding)===digestRecord({status:'proposed',path:PIN_PATH,pinDigest:pin.digest}),'Private manifest helper binding differs.');
  syncObject(m.routing,['path','incomingSha256','projectSeedSha256'],'private routing');
  syncCheck(typeof m.routing.path==='string'&&syncSha(m.routing.incomingSha256)&&(m.routing.projectSeedSha256===null||syncSha(m.routing.projectSeedSha256)),'Unsupported private routing identity.');
  syncCheck(Array.isArray(m.artifacts)&&m.artifacts.length<MAX_PREVIEW_ARTIFACTS&&Array.isArray(m.roles)&&Array.isArray(m.bindings)&&Array.isArray(m.authorities)&&Array.isArray(m.workflows),'Unsupported private manifest membership.');
  const assets:SyncAssetState[]=[],paths=new Set<string>();
  for(const file of m.artifacts){
    syncObject(file,['path','ownership','kind','source','sha256'],'private manifest artifact');
    syncCheck(typeof file.path==='string'&&!paths.has(file.path.toLowerCase())&&syncSha(file.sha256),'Duplicate or malformed private manifest artifact.');paths.add(file.path.toLowerCase());
    const owned=installation.artifacts.find(item=>item.path===file.path);
    syncCheck(owned&&owned.ownership===file.ownership&&!owned.routing,'Private manifest membership differs from installation ownership.');
    if(file.ownership==='project'){syncCheck(file.kind==='document'&&file.source===null&&owned.baseline===null,'Unsupported project seed membership.');continue;}
    syncCheck(file.ownership==='managed'&&owned.baseline?.sha256===file.sha256,'Private managed baseline differs from manifest.');
    const mapping=catalogAsset(typeof file.source==='string'?file.source:null,file.path===PIN_PATH?'helper-pin':undefined);
    syncCheck(mapping.asset.destination===file.path&&mapping.asset.ownership===file.ownership&&file.kind===(file.path===PIN_PATH?'record':typeof file.source==='string'&&file.source.startsWith('agents/')?'agent':'skill'),'Unknown legacy managed artifact mapping.');
    assets.push({id:mapping.asset.id,moduleId:mapping.moduleId,path:file.path,ownership:'managed',state:'selected',upstreamSha256:file.sha256,removedBy:null});
  }
  const routePath=m.routing.path;
  const route=installation.artifacts.find(item=>item.path===routePath);
  syncCheck(route?.ownership==='mixed'&&route.routing&&route.baseline?.sha256===m.routing.incomingSha256,'Private routing baseline differs from manifest.');
  assets.push({id:'control.routing',moduleId:'core',path:route.path,ownership:'mixed',state:'selected',upstreamSha256:route.baseline.sha256,removedBy:null});
  assets.push({id:'control.render-manifest',moduleId:'core',path:MANIFEST_PATH,ownership:'managed',state:'selected',upstreamSha256:control(MANIFEST_PATH).sha256,removedBy:null});
  const syncEntry=installation.artifacts.find(item=>item.path.toLowerCase()===SYNC_STATE_PATH);
  const sync=syncEntry?parseSyncState(decodeControl(control(SYNC_STATE_PATH))):null;
  if(sync){
    syncCheck(sync.projectId===installation.projectId&&sync.release.version===pin.package.version&&sync.release.targetHelperPinDigest===pin.digest&&sync.configurationDigest===configurationDigest,'Private sync configuration differs from installed release.');
    for(const asset of sync.assets){
      const owned=installation.artifacts.find(item=>item.path===asset.path);
      syncCheck(asset.state==='selected'?assets.some(item=>digestRecord(item)===digestRecord(asset)):!owned||owned.ownership===asset.ownership&&owned.baseline===null,'Private sync membership differs from installed baselines.');
    }
    syncCheck(assets.every(asset=>sync.assets.some(item=>digestRecord(item)===digestRecord(asset))),'Private sync state omits installed release membership.');
  }
  const known=new Set([SYNC_STATE_PATH,...(sync?.assets??assets).map(asset=>asset.path)]);
  for(const owned of installation.artifacts)syncCheck(owned.ownership==='project'||known.has(owned.path),'Migration needed: unknown tracked managed or mixed artifact.');
  return {pin,manifest:m,sync,assets:sync?.assets??assets,migration:sync?null:m.schemaVersion===7?'codex-manifest-4-5-6-7-v3':m.schemaVersion===6?'codex-manifest-4-5-6-v2':'codex-manifest-4-5-v1'};
}
