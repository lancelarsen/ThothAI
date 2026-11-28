import { contentOf, digestRecord, type ReconciliationRequestV4, type ReconciliationArtifactV4 } from '../../contracts/src/reconciliation.js';
import { DETACH_CONTROLS, DETACH_STATE_PATH, parseDetachState, detachCheck, type DetachRequestV1, type ReleasedAsset } from '../../contracts/src/detach.js';
import { digestInstallationState, type InstallationState } from '../../contracts/src/installation.js';
import { readInstalledRelease } from '../../sync/src/installed.js';
import { classifyRelease } from '../../reconcile/src/preview.js';
import type { ObservedFile } from '../../transactions/src/index.js';

export function planDetach(installation:InstallationState,request:DetachRequestV1,observations:ReadonlyMap<string,ObservedFile>){
  const installed=readInstalledRelease(installation);
  detachCheck(installed.pin.digest===request.expectedInstalledPinDigest,'Installed helper pin differs from detach request.');
  const releasedAssets:ReleasedAsset[]=[],artifacts:ReconciliationArtifactV4[]=[];
  const retainedControls:{path:string;sha256:string}[]=[];
  for(const owned of installation.artifacts){
    const current=observations.get(owned.path);detachCheck(current,'Detach observation is incomplete.');
    if(DETACH_CONTROLS.includes(owned.path as typeof DETACH_CONTROLS[number])){
      detachCheck(owned.ownership==='managed'&&owned.baseline!==null&&!owned.routing,'Unsupported dormant control ownership.');
      retainedControls.push({path:owned.path,sha256:owned.baseline.sha256});
      artifacts.push({...owned,incoming:owned.baseline});continue;
    }
    if(owned.ownership==='project'){artifacts.push({path:owned.path,ownership:'project',baseline:null,incoming:null});continue;}
    const asset=installed.assets.find(item=>item.path===owned.path);
    detachCheck(asset,'Unknown release asset identity.');
    const disposition=classifyRelease(owned,current.content),preserve=disposition.startsWith('preserved-');
    releasedAssets.push({id:asset.id,moduleId:asset.moduleId,path:owned.path,priorOwnership:owned.ownership,disposition,observedSha256:current.content?.sha256??null,observedIdentity:current.identity,residue:preserve?'potentially-discoverable':'none'});
    artifacts.push({...owned,incoming:null,detach:{formatVersion:1,disposition:preserve?'preserve':'remove-if-unchanged'}} as ReconciliationArtifactV4);
  }
  const marker=parseDetachState({schemaVersion:1,recordType:'detach-state',projectId:installation.projectId,checkoutId:installation.checkoutId,mode:'detached',sourceInstallationDigest:digestInstallationState(installation),lastAttachedRelease:{version:installation.installedVersion,helperPinDigest:installed.pin.digest,syncStateDigest:retainedControls.find(item=>item.path===DETACH_CONTROLS[2])?.sha256??null},executorPinDigest:request.expectedExecutorPinDigest,recovery:{reconciliation:4,journal:3},retainedControls:retainedControls.sort((a,b)=>a.path.localeCompare(b.path)),releasedAssets:releasedAssets.sort((a,b)=>a.path.localeCompare(b.path))});
  artifacts.push({path:DETACH_STATE_PATH,ownership:'managed',baseline:null,incoming:contentOf(Buffer.from(JSON.stringify(marker,null,2)+'\n'))});
  const plan:ReconciliationRequestV4={schemaVersion:4,recordType:'reconciliation-request',projectId:request.projectId,checkoutId:request.checkoutId,taskId:request.taskId,fromVersion:installation.installedVersion,toVersion:installed.pin.package.version,artifacts};
  return {request:plan,marker,markerDigest:digestRecord(marker)};
}
