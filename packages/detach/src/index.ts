import { digestInstallationState, validateInstallationState, type InstallationState } from '../../contracts/src/installation.js';
import { digestRecord } from '../../contracts/src/reconciliation.js';
import { DETACH_STATE_PATH, detachCheck, parseDetachRequest, privateDetachState, type DetachRequestV1 } from '../../contracts/src/detach.js';
import { inspectCurrentHelper, verifyCurrentHelper } from '../../binding/src/index.js';
import { assertExternalSyncHelper } from '../../sync/src/index.js';
import { previewProject } from '../../reconcile/src/preview.js';
import { prepareUpdate, resumeUpdate, type ObservedFile, type TransactionWorkspace } from '../../transactions/src/index.js';
import { openWindowsWorkspace, type WindowsWorkspace, type WindowsWorkspaceOptions } from '../../transactions/src/windows-workspace.js';
import { detachedStatus } from './state.js';
import { planDetach } from './plan.js';

export interface DetachLocation {projectRoot:string;storageRoot:string}
export interface DetachOptions {checkpoint?:WindowsWorkspaceOptions['checkpoint']}
interface Context {workspace:WindowsWorkspace;transactionId:string|null;preparing:boolean}
const limitations=[
  'Detach releases known private ownership, not project learning or external history. Dormant controls, recovery copies and empty directories remain.',
  'Preserved instructions may remain discoverable. No host catalog or model turn was run; cached and independent global instructions are not disabled.',
  'Use the compatible external executor for saved V4 receipt recovery. Older helpers may not read these receipts, including after rollback.',
  'No explicit reattachment, private cleanup, publisher authentication or power-loss guarantee is provided.'
];
function state(input:unknown):InstallationState {const checked=validateInstallationState(input);detachCheck(checked.valid,'Invalid private installation.');return checked.value;}
function summary(installed:InstallationState){return {projectId:installed.projectId,checkoutId:installed.checkoutId,revision:installed.revision,installedVersion:installed.installedVersion,installationDigest:digestInstallationState(installed)};}
async function run(action:'review'|'apply',location:DetachLocation,request:DetachRequestV1,options:DetachOptions,operation:(context:Context)=>Promise<Record<string,unknown>>){
  let context:Context|undefined,result:Record<string,unknown>={status:'failed'};const errors:string[]=[];
  try{
    const workspace=await openWindowsWorkspace({...location,projectId:request.projectId,checkoutId:request.checkoutId,creationPolicy:'existing-only',...(options.checkpoint?{checkpoint:options.checkpoint}:{})});
    context={workspace,transactionId:null,preparing:false};result=await operation(context);
  }catch(error){
    errors.push(error instanceof Error?error.message:'Detach failed.');
    if(context?.preparing&&context.transactionId===null)try{const pending=await context.workspace.withExclusiveLock(()=>context!.workspace.pendingTransactions());result.pendingTransactions=pending;if(pending.length===1)context.transactionId=pending[0]!;}catch{result.receiptLookup='unavailable';}
  }finally{if(context)try{await context.workspace.close();}catch{errors.push('Workspace cleanup is unconfirmed; exit this worker before recovery.');}}
  return {schemaVersion:1,command:'detach',action,...result,status:errors.length?'failed':String(result.status),transactionId:context?.transactionId??null,...(errors.length?{errors,operationOutcome:result.status}:{}),limitations};
}
async function reviewed(context:Context,request:DetachRequestV1){
  const workspace=context.workspace;
  const installed=await workspace.withExclusiveLock(async()=>{detachCheck((await workspace.pendingTransactions()).length===0,'Pending installation requires original receipt recovery.');return state(await workspace.readInstallation());});
  detachCheck(installed.projectId===request.projectId&&installed.checkoutId===request.checkoutId&&digestInstallationState(installed)===request.expectedInstallationDigest,'Detach request is stale or bound to another installation.');
  const prior=privateDetachState(installed);
  if(prior)detachCheck(prior.lastAttachedRelease.helperPinDigest===request.expectedInstalledPinDigest,'Dormant installed helper differs.');
  const binding=await inspectCurrentHelper();
  assertExternalSyncHelper(workspace.canonicalProjectRoot,binding.localHint.packageRoot,binding.localHint.runtimeExecutable,binding.localHint.protectedPaths);
  detachCheck(binding.pin.digest===request.expectedExecutorPinDigest,'Selected executor differs from detach request.');
  if(prior){
    const detached=await workspace.withExclusiveLock(async()=>{
      detachCheck((await workspace.pendingTransactions()).length===0&&digestInstallationState(state(await workspace.readInstallation()))===request.expectedInstallationDigest,'Detached generation changed before repeat observation.');
      const observed=await detachedStatus(workspace,installed);
      detachCheck(digestInstallationState(state(await workspace.readInstallation()))===request.expectedInstallationDigest,'Detached generation changed during repeat observation.');
      return observed;
    });
    detachCheck(detached?.markerState==='matching','Private detached intent remains, but live marker is missing, changed or unreadable.');
    detachCheck(!detached.released.some(item=>item.current==='unreadable')&&!detached.retainedControls.some(item=>item.status==='unreadable'),'Detached residue could not be safely observed.');
    const reviewDigest=digestRecord({request,installed:summary(installed),detached});
    return {report:{status:'reviewed',reviewDigest,installation:summary(installed),detached,repeated:true},prepared:null};
  }
  const observations=await workspace.withExclusiveLock(async()=>{
    const values=new Map<string,ObservedFile>();
    for(const item of installed.artifacts)values.set(item.path,await workspace.inspect(item.path));
    const marker=await workspace.inspect(DETACH_STATE_PATH);detachCheck(marker.content===null,'Untracked detach marker collision; preserve existing content.');values.set(DETACH_STATE_PATH,marker);return values;
  });
  const plan=planDetach(installed,request,observations),preview=await previewProject(workspace.canonicalProjectRoot,plan.request);
  await workspace.withExclusiveLock(async()=>{
    detachCheck(digestInstallationState(state(await workspace.readInstallation()))===request.expectedInstallationDigest,'Installation changed during detach review.');
    for(const [path,observed] of observations)detachCheck(digestRecord(await workspace.inspect(path))===digestRecord(observed),`Detach object changed during review: ${path}`);
  });
  const reviewDigest=digestRecord({request,installationDigest:request.expectedInstallationDigest,observations:[...observations],marker:plan.marker,planDigest:preview.planDigest,executor:binding.pin.digest});
  const retainedControls=plan.marker.retainedControls.map(control=>({path:control.path,drift:observations.get(control.path)?.content?.sha256!==control.sha256}));
  return {report:{status:preview.status==='clean'?'reviewed':'needs-review',reviewDigest,installation:summary(installed),released:plan.marker.releasedAssets,retainedControls,repeated:false},prepared:{preview,observations,binding}};
}
export async function reviewDetach(location:DetachLocation,input:unknown,options:DetachOptions={}){
  const request=parseDetachRequest(input);return run('review',{...location},request,options,async context=>(await reviewed(context,request)).report);
}
export async function applyDetach(location:DetachLocation,input:unknown,expectedReview:string,options:DetachOptions={}){
  const request=parseDetachRequest(input);detachCheck(typeof expectedReview==='string'&&/^[a-f0-9]{64}$(?![\s\S])/.test(expectedReview),'Apply requires the exact detach review digest.');
  return run('apply',{...location},request,options,async context=>{
    const checked=await reviewed(context,request);
    if(checked.report.status!=='reviewed')return checked.report;
    if(checked.report.reviewDigest!==expectedReview)return {...checked.report,status:'stale-review'};
    if(!checked.prepared)return {...checked.report,status:'no-change'};
    const {preview,observations,binding}=checked.prepared;
    detachCheck((await verifyCurrentHelper(binding.pin)).status==='matching-requested-pin','Executor changed after detach review.');
    const guarded:TransactionWorkspace={...context.workspace,inspect:async path=>{const current=await context.workspace.inspect(path);detachCheck(digestRecord(current)===digestRecord(observations.get(path)),`Detach reviewed object changed: ${path}`);return current;}};
    context.preparing=true;const prepared=await prepareUpdate(guarded,preview);
    detachCheck(prepared.status==='prepared','First detach must publish ownership and its marker.');context.transactionId=prepared.transactionId;
    const resumed=await resumeUpdate(context.workspace,prepared.transactionId);
    if(resumed.status!=='applied')return resumed;
    const installed=await context.workspace.withExclusiveLock(async()=>state(await context.workspace.readInstallation()));
    const detached=await context.workspace.withExclusiveLock(()=>detachedStatus(context.workspace,installed));
    detachCheck(detached!==null&&installed.lastTransactionId===prepared.transactionId&&detached.markerState==='matching','Detach publication is not confirmed by the current private generation and marker.');
    return {status:detached?.released.some(item=>item.potentiallyDiscoverable!==false)?'detached-with-residue':'detached',reviewDigest:expectedReview,installation:summary(installed),detached};
  });
}
