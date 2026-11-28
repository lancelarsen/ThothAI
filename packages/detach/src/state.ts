import { DETACH_STATE_PATH, privateDetachState } from '../../contracts/src/detach.js';
import type { InstallationState } from '../../contracts/src/installation.js';
import { digestRecord } from '../../contracts/src/reconciliation.js';
import type { TransactionWorkspace } from '../../transactions/src/index.js';
import { inspectRoutingBlock } from '../../reconcile/src/routing-block.js';

/** Caller holds the existing workspace lease. No host or attached-state adapter. */
export async function detachedStatus(workspace:TransactionWorkspace,installation:InstallationState){
  const marker=privateDetachState(installation);
  if(!marker)return null;
  const owned=installation.artifacts.find(item=>item.path===DETACH_STATE_PATH)!;
  let markerState:'matching'|'missing'|'changed'|'unreadable'='unreadable';
  let markerObservation:{identity:string|null;sha256:string|null}|null=null;
  try{const live=await workspace.inspect(DETACH_STATE_PATH);markerObservation={identity:live.identity,sha256:live.content?.sha256??null};markerState=live.content===null?'missing':digestRecord(live.content)===digestRecord(owned.baseline)?'matching':'changed';}catch{}
  const released=[];
  for(const item of marker.releasedAssets){
    try{const current=await workspace.inspect(item.path);let potentiallyDiscoverable=current.content!==null;if(item.priorOwnership==='mixed')try{potentiallyDiscoverable=inspectRoutingBlock(current.content)!==null;}catch{}released.push({path:item.path,disposition:item.disposition,current:current.content===null?'absent':'retained',sha256:current.content?.sha256??null,identity:current.identity,potentiallyDiscoverable});}
    catch{released.push({path:item.path,disposition:item.disposition,current:'unreadable',sha256:null,potentiallyDiscoverable:null});}
  }
  const retainedControls=[];
  for(const control of marker.retainedControls){
    try{const current=await workspace.inspect(control.path);retainedControls.push({path:control.path,status:current.content===null?'missing':current.content.sha256===control.sha256?'matching':'drifted',identity:current.identity,sha256:current.content?.sha256??null});}
    catch{retainedControls.push({path:control.path,status:'unreadable'});}
  }
  return {mode:'detached' as const,markerState,markerObservation,lastAttachedRelease:marker.lastAttachedRelease,executorPinDigest:marker.executorPinDigest,recovery:marker.recovery,released,retainedControls,reattachment:'Explicit reattachment is not implemented; ordinary setup and sync cannot reenroll released ownership.'};
}
