import { DETACH_STATE_PATH, DETACH_CONTROLS, decodeDetachState, privateDetachState, detachCheck } from '../../contracts/src/detach.js';
import { digestInstallationState, type InstallationState } from '../../contracts/src/installation.js';
import { digestRecord } from '../../contracts/src/reconciliation.js';
import { catalogAsset } from '../../contracts/src/sync.js';
import { classifyRelease, type ReconciliationPreview } from '../../reconcile/src/preview.js';
import type { ReadObservation } from './index.js';

/** Verify the public marker against the independently derived release set.
 * Bare low-level release plans remain useful without a public detach marker. */
export function validateDetachPublication(before:InstallationState,after:InstallationState,plan:ReconciliationPreview,readSet:ReadObservation[]):void {
  // The reserved name cannot retroactively change the meaning of old receipts.
  if(plan.schemaVersion!==4)return;
  const marker=plan.artifacts.find(item=>item.path.toLowerCase()===DETACH_STATE_PATH);
  if(!marker)return;
  detachCheck(plan.schemaVersion===4&&marker.path===DETACH_STATE_PATH&&marker.ownership==='managed'&&marker.baseline===null&&marker.local===null&&marker.incoming!==null&&!marker.routing&&!marker.detach&&!marker.seed,'Detach marker requires a new ordinary managed V4 artifact.');
  detachCheck(!before.artifacts.some(item=>item.path.toLowerCase()===DETACH_STATE_PATH),'Detach cannot replace prior private intent.');
  const state=decodeDetachState(marker.incoming);
  detachCheck(state.sourceInstallationDigest===digestInstallationState(before)&&plan.toVersion===before.installedVersion,'Detach marker source generation differs.');
  const controls=before.artifacts.filter(item=>DETACH_CONTROLS.includes(item.path as typeof DETACH_CONTROLS[number]));
  detachCheck(digestRecord(state.retainedControls)===digestRecord(controls.map(item=>({path:item.path,sha256:item.baseline?.sha256})).sort((a,b)=>a.path.localeCompare(b.path))),'Detach dormant control membership differs.');
  for(const control of controls){
    const artifact=plan.artifacts.find(item=>item.path===control.path);
    detachCheck(artifact&&!artifact.detach&&!artifact.routing&&!artifact.seed&&artifact.action==='none'&&digestRecord(artifact.incoming)===digestRecord(control.baseline)&&digestRecord(after.artifacts.find(item=>item.path===control.path))===digestRecord(control),'Detach cannot mutate dormant control baselines.');
  }
  const released=plan.artifacts.filter(item=>item.detach);
  detachCheck(released.length===state.releasedAssets.length,'Detach release membership differs.');
  for(const item of state.releasedAssets){
    const artifact=released.find(candidate=>candidate.path===item.path),observed=readSet.find(candidate=>candidate.path===item.path)?.before;
    detachCheck(artifact?.detach&&observed,'Detach marker omits a release observation.');
    const mapping=catalogAsset(item.id==='control.routing'?null:item.id,item.id==='control.routing'?'routing':undefined);
    detachCheck(mapping.moduleId===item.moduleId&&(mapping.asset.destination==='$routing'?artifact.routing!==undefined:mapping.asset.destination===item.path)&&item.priorOwnership===artifact.ownership,'Detach stable identity differs.');
    const outcome=classifyRelease(artifact,observed.content);
    detachCheck(item.disposition===outcome&&item.observedSha256===(observed.content?.sha256??null)&&item.observedIdentity===observed.identity&&artifact.detach.disposition===(outcome.startsWith('preserved-')?'preserve':'remove-if-unchanged'),'Detach marker disposition differs from exact observed content.');
  }
  detachCheck(before.artifacts.every(item=>plan.artifacts.some(artifact=>artifact.path===item.path)),'Detach plan omits an owned dependency.');
  privateDetachState(after);
}
