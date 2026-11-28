import { canonicalJson, digestRecord, type FileContent } from './reconciliation.js';
import { validateProjectRelativePath } from './index.js';
import type { InstallationState } from './installation.js';
import { parseHelperPin } from './helper-pin.js';
import { catalogAsset } from './sync.js';

export const DETACH_STATE_PATH='.thoth/detach-state.json';
export const DETACH_CONTROLS=['.thoth/helper-pin.json','.thoth/render-manifest.json','.thoth/sync-state.json'] as const;
export type ReleaseOutcome='removed'|'already-absent'|'preserved-edited'|'preserved-ambiguous'|'preserved-unexpected';
export interface DetachRequestV1 {
  schemaVersion:1;recordType:'detach-request';projectId:string;checkoutId:string;taskId:string;
  expectedInstallationDigest:string;expectedInstalledPinDigest:string;expectedExecutorPinDigest:string;
}
export interface ReleasedAsset {
  id:string;moduleId:string;path:string;priorOwnership:'managed'|'mixed';
  disposition:ReleaseOutcome;observedSha256:string|null;observedIdentity:string|null;
  residue:'none'|'potentially-discoverable';
}
export interface DetachStateV1 {
  schemaVersion:1;recordType:'detach-state';projectId:string;checkoutId:string;mode:'detached';
  sourceInstallationDigest:string;
  lastAttachedRelease:{version:string;helperPinDigest:string;syncStateDigest:string|null};
  executorPinDigest:string;recovery:{reconciliation:4;journal:3};
  retainedControls:{path:string;sha256:string}[];releasedAssets:ReleasedAsset[];
}
export function detachCheck(value:unknown,message:string):asserts value {if(!value)throw new TypeError(message);}
function object(value:unknown,fields:string[]):asserts value is Record<string,unknown>{
  detachCheck(value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...fields].sort().join(','),'Invalid detach record fields.');
}
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$(?![\s\S])/.test(value);
const id=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$(?![\s\S])/.test(value);
function freeze<T>(value:T):T {if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;}
function snapshot(value:unknown,limit:number):unknown{const bytes=canonicalJson(value);detachCheck(Buffer.byteLength(bytes)<=limit,'Detach record exceeds its byte bound.');return JSON.parse(bytes);}
export function parseDetachRequest(input:unknown):DetachRequestV1 {
  const value=snapshot(input,4096);
  object(value,['schemaVersion','recordType','projectId','checkoutId','taskId','expectedInstallationDigest','expectedInstalledPinDigest','expectedExecutorPinDigest']);
  detachCheck(value.schemaVersion===1&&value.recordType==='detach-request','Unsupported detach request.');
  for(const key of ['projectId','checkoutId','taskId'])detachCheck(id(value[key]),'Invalid detach identity.');
  for(const key of ['expectedInstallationDigest','expectedInstalledPinDigest','expectedExecutorPinDigest'])detachCheck(sha(value[key]),'Invalid detach digest.');
  return freeze(value as unknown as DetachRequestV1);
}
export function parseDetachState(input:unknown):DetachStateV1 {
  const value=snapshot(input,256*1024);
  object(value,['schemaVersion','recordType','projectId','checkoutId','mode','sourceInstallationDigest','lastAttachedRelease','executorPinDigest','recovery','retainedControls','releasedAssets']);
  detachCheck(value.schemaVersion===1&&value.recordType==='detach-state'&&value.mode==='detached'&&id(value.projectId)&&id(value.checkoutId)&&sha(value.sourceInstallationDigest)&&sha(value.executorPinDigest),'Invalid detached identity.');
  object(value.lastAttachedRelease,['version','helperPinDigest','syncStateDigest']);
  detachCheck(id(value.lastAttachedRelease.version)&&sha(value.lastAttachedRelease.helperPinDigest)&&(value.lastAttachedRelease.syncStateDigest===null||sha(value.lastAttachedRelease.syncStateDigest)),'Invalid last attached release.');
  object(value.recovery,['reconciliation','journal']);detachCheck(value.recovery.reconciliation===4&&value.recovery.journal===3,'Unsupported detach recovery formats.');
  detachCheck(Array.isArray(value.retainedControls)&&value.retainedControls.length>=2&&value.retainedControls.length<=3,'Invalid retained controls.');
  const paths=new Set<string>();
  for(const control of value.retainedControls){object(control,['path','sha256']);detachCheck(DETACH_CONTROLS.includes(control.path as typeof DETACH_CONTROLS[number])&&sha(control.sha256)&&!paths.has(String(control.path)),'Invalid or duplicate retained control.');paths.add(control.path as string);}
  detachCheck(paths.has(DETACH_CONTROLS[0])&&paths.has(DETACH_CONTROLS[1]),'Required dormant controls are missing.');
  detachCheck(Array.isArray(value.releasedAssets)&&value.releasedAssets.length>0&&value.releasedAssets.length<=97,'Invalid released asset membership.');
  const ids=new Set<string>();
  for(const asset of value.releasedAssets){
    object(asset,['id','moduleId','path','priorOwnership','disposition','observedSha256','observedIdentity','residue']);
    detachCheck(typeof asset.id==='string'&&asset.id.length>0&&asset.id.length<=256&&id(asset.moduleId)&&validateProjectRelativePath(asset.path).valid,'Invalid released asset identity.');
    const mapping=catalogAsset(asset.id==='control.routing'?null:asset.id,asset.id==='control.routing'?'routing':undefined);
    detachCheck(mapping.moduleId===asset.moduleId&&mapping.asset.ownership===asset.priorOwnership&&(mapping.asset.destination==='$routing'||mapping.asset.destination===asset.path),'Released asset mapping differs from supported identity.');
    const path=(asset.path as string).toLowerCase();
    detachCheck(path!==DETACH_STATE_PATH&&!paths.has(path)&&![...paths].some(prior=>path.startsWith(prior+'/')||prior.startsWith(path+'/'))&&!ids.has(asset.id),'Duplicate or overlapping released identity.');paths.add(path);ids.add(asset.id);
    detachCheck(['managed','mixed'].includes(asset.priorOwnership as string)&&['removed','already-absent','preserved-edited','preserved-ambiguous','preserved-unexpected'].includes(asset.disposition as string),'Invalid release disposition.');
    detachCheck((asset.observedSha256===null&&asset.observedIdentity===null)||(sha(asset.observedSha256)&&typeof asset.observedIdentity==='string'&&asset.observedIdentity.length>0&&asset.observedIdentity.length<=4096),'Invalid observed release object.');
    detachCheck(asset.residue===(String(asset.disposition).startsWith('preserved-')?'potentially-discoverable':'none'),'Invalid residue classification.');
  }
  return freeze(value as unknown as DetachStateV1);
}
export function decodeDetachState(content:FileContent):DetachStateV1 {
  let value:unknown;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(content.contentBase64,'base64')));}catch{throw new TypeError('Invalid private detach JSON.');}
  return parseDetachState(value);
}
/** Private baseline is authority; this never consults editable project JSON. */
export function privateDetachState(installation:InstallationState):DetachStateV1|null {
  const marker=installation.artifacts.find(item=>item.path.toLowerCase()===DETACH_STATE_PATH);
  if(!marker)return null;
  // Earlier schemas could own an ordinary project document at this filename.
  if(marker.path===DETACH_STATE_PATH&&marker.ownership==='project'&&marker.baseline===null&&!marker.routing)return null;
  detachCheck(marker.path===DETACH_STATE_PATH&&marker.ownership==='managed'&&marker.baseline!==null&&!marker.routing,'Invalid private detach ownership.');
  const state=decodeDetachState(marker.baseline);
  detachCheck(state.projectId===installation.projectId&&state.checkoutId===installation.checkoutId&&state.lastAttachedRelease.version===installation.installedVersion,'Detached scope differs from installation.');
  for(const control of state.retainedControls){const owned=installation.artifacts.find(item=>item.path===control.path);detachCheck(owned?.ownership==='managed'&&!owned.routing&&owned.baseline?.sha256===control.sha256,'Dormant control ownership differs.');}
  const pin=installation.artifacts.find(item=>item.path===DETACH_CONTROLS[0])!.baseline!;
  detachCheck(parseHelperPin(JSON.parse(Buffer.from(pin.contentBase64,'base64').toString('utf8'))).digest===state.lastAttachedRelease.helperPinDigest,'Dormant helper pin differs.');
  const sync=state.retainedControls.find(item=>item.path===DETACH_CONTROLS[2]);detachCheck((sync?.sha256??null)===state.lastAttachedRelease.syncStateDigest,'Dormant sync identity differs.');
  for(const asset of state.releasedAssets){const owned=installation.artifacts.find(item=>item.path===asset.path);detachCheck(owned?.ownership==='project'&&owned.baseline===null&&!owned.routing,'Released ownership differs.');}
  const controls=new Set([...state.retainedControls.map(item=>item.path),DETACH_STATE_PATH]);
  detachCheck(installation.artifacts.every(item=>item.ownership==='project'||controls.has(item.path)),'Detached installation retains unknown active ownership.');
  return state;
}
export function sameDetachValue(left:unknown,right:unknown):boolean{return digestRecord(left)===digestRecord(right);}
