import { digestInstallationState, validateInstallationState, type InstallationState } from "../../contracts/src/installation.js";
import { digestRecord, contentOf } from "../../contracts/src/reconciliation.js";
import { parseHelperPin } from "../../contracts/src/helper-pin.js";
import { parseSetupWorkflow, delegatedCoordinationIssues, type SetupWorkflowRequest } from "../../contracts/src/setup-workflow.js";
import { digestSetupProposal } from "../../contracts/src/setup.js";
import { HELPER_PIN_PATH, inspectCurrentHelper, verifyCurrentHelper } from "../../binding/src/index.js";
import { readArtifact } from "../../filesystem/src/project-files.js";
import { proposeSetup } from "../../discovery/src/setup.js";
import { loadCanonicalBundle, createCodexReconciliation } from "../../render/src/index.js";
import { openCodexReviewTransport, type OpenCodexReviewTransport } from "../../codex/src/review-transport.js";
import { renderWithCodexReview, revalidateCodexHost, selectedRoleSkillNames, type CodexHostReview } from "../../codex/src/host-review.js";
import { previewProject } from "../../reconcile/src/preview.js";
import { prepareUpdate, resumeUpdate, rollbackUpdate } from "../../transactions/src/index.js";
import { openWorkspace, type Workspace } from "../../transactions/src/workspace.js";
import { diagnoseInstallation } from "./diagnostics.js";
import { diagnoseDocuments } from "./document-diagnostics.js";
import { diagnoseCapabilities, failedDoctorCapabilitiesReport, type DoctorCapabilitiesReportV2 } from "./capability-diagnostics.js";
import { assertDefaultInputBounds } from "../../contracts/src/default-baseline.js";
export type { DoctorCapabilitiesReportV2 } from "./capability-diagnostics.js";
import { detachedStatus } from '../../detach/src/state.js';
import { installedHelperIdentity } from './identity.js';
import { DEFAULT_BASELINE } from "../../contracts/src/baseline.js";
import { previousWritingSelection } from "../../codex/src/writing-baseline.js";
import { DEFAULT_BASELINE_V2 } from "../../contracts/src/default-baseline.js";
import { previousDefaultBaseline, previousDelegatedCoordination } from "../../codex/src/default-baseline.js";
import { commandPickerSkillNames, SYNC_STATE_PATH } from "../../contracts/src/sync.js";
import { createReleaseCatalog, loadReleaseCatalog } from "../../sync/src/catalog.js";
import { hostRevalidationFailure } from "./host-revalidation.js";

export interface SetupLocation {projectRoot:string;storageRoot:string;projectId?:string;checkoutId?:string}
export interface SetupHost {executable:string;codexHome:string}
export async function diagnoseSetupCapabilities(location:SetupLocation,host?:SetupHost):Promise<DoctorCapabilitiesReportV2>{
  let workspace:Workspace|undefined;
  let report:DoctorCapabilitiesReportV2=failedDoctorCapabilitiesReport("capability-workspace-unavailable");
  try{
    assertDefaultInputBounds({location,host:host??null},64*1024);
    const selected=JSON.parse(JSON.stringify({location,host:host??null})) as {location:SetupLocation;host:SetupHost|null};
    check(typeof selected.location.projectRoot==="string"&&typeof selected.location.storageRoot==="string","Invalid capability location.");
    if(selected.host)check(typeof selected.host.executable==="string"&&typeof selected.host.codexHome==="string","Invalid capability host.");
    workspace=await openWorkspace({...selected.location,creationPolicy:"existing-only"});
    const opened=workspace;
    report=await diagnoseCapabilities(opened,{helper:inspectCurrentHelper,...(selected.host?{host:()=>openCodexReviewTransport({executable:selected.host!.executable,codexHome:selected.host!.codexHome,projectRoot:opened.canonicalProjectRoot})}:{})});
  }catch{report=failedDoctorCapabilitiesReport("capability-workspace-unavailable");}
  finally{if(workspace)try{await workspace.close();}catch{report={...report,status:"failed",acceptableForExit:false,errors:[...report.errors,{code:"workspace-cleanup-unconfirmed",message:"Workspace cleanup could not be confirmed."}]};}}
  return report;
}
export interface SetupReport {schemaVersion:1;command:"setup";action:string;status:string;transactionId:string|null;[key:string]:unknown}
interface Context {workspace:Workspace;transport?:OpenCodexReviewTransport;transactionId:string|null;preparationStarted:boolean}
const limitations=["Setup uses the selected platform workspace and preserves recovery records and retained directories. Unix uses cooperative locks and remains pending native acceptance.","Review/apply start the selected Codex host, whose startup can initialize host storage and configured integrations without a model-turn request.","Installed files and catalog discovery do not prove fresh-session invocation, native agent activation, or capture."];
function check(value:unknown,message:string):asserts value{if(!value)throw new TypeError(message);}
function state(input:unknown):InstallationState{const result=validateInstallationState(input);check(result.valid,"Invalid private installation state.");return result.value;}
function summary(value:InstallationState){return {projectId:value.projectId,checkoutId:value.checkoutId,projectRoot:value.canonicalProjectRoot,revision:value.revision,installedVersion:value.installedVersion,lastTransactionId:value.lastTransactionId,artifactCount:value.artifacts.length,installationDigest:digestInstallationState(value),...installedHelperIdentity(value)};}
async function run(action:string,location:SetupLocation,operation:(context:Context)=>Promise<Record<string,unknown>>):Promise<SetupReport>{
  let context:Context|undefined,result:Record<string,unknown>={status:"failed"};const errors:string[]=[];
  try{
    const workspace=await openWorkspace({...location,creationPolicy:action==="init"?"initialize":"existing-only"});context={workspace,transactionId:null,preparationStarted:false};
    result=await operation(context);
  }catch(error){
    errors.push(error instanceof Error?error.message:"Setup failed.");
    if(context?.preparationStarted&&context.transactionId===null){
      try{
        const pending=await context.workspace.withExclusiveLock(()=>context!.workspace.pendingTransactions());
        result={...result,pendingTransactions:pending,receiptLookup:pending.length?"pending-receipt-observed":"no-pending-receipt-observed"};
        if(pending.length===1)context.transactionId=pending[0]!;
      }catch{result={...result,receiptLookup:"unavailable",nextAction:"After this worker exits, run setup status with the same project and storage to locate any saved receipt. Do not start a replacement setup."};}
    }
  }
  finally{
    if(context?.transport)try{await context.transport.close();}catch{errors.push("Codex connection cleanup failed or remains unconfirmed.");}
    if(context)try{await context.workspace.close();}catch{errors.push("Workspace cleanup failed; exit this worker before retrying.");}
  }
  return {schemaVersion:1,command:"setup",action,...result,status:errors.length?"failed":String(result.status),transactionId:context?.transactionId??null,...(errors.length?{errors:[...(Array.isArray(result.errors)?result.errors:[]),...errors],operationOutcome:result.status}:{}),limitations};
}
export async function initializeSetup(location:SetupLocation):Promise<SetupReport>{
  check(typeof location.projectId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(location.projectId),"Setup init requires a project ID.");
  return run("init",location,async({workspace})=>workspace.withExclusiveLock(async()=>{const installed=state(await workspace.readInstallation()),detached=await detachedStatus(workspace,installed);return {status:detached?'detached':'initialized',installation:summary(installed),pendingTransactions:await workspace.pendingTransactions(),artifactsApplied:false,...(detached?{detached}:{})};}));
}
export async function setupStatus(location:SetupLocation):Promise<SetupReport>{
  return run("status",location,async({workspace})=>workspace.withExclusiveLock(async()=>{
    const pendingTransactions=await workspace.pendingTransactions(),installed=state(await workspace.readInstallation());
    try{
      const detached=await detachedStatus(workspace,installed);
      return {status:detached?'detached':'opened',installation:summary(installed),pendingTransactions,checks:detached?'Private detached state and retained residue; host activation remains unknown.':'Private state only; project-file drift and host activation are not evaluated.',...(detached?{detached}:{})};
    }catch{
      return {status:'invalid-detach-state',installation:summary(installed),pendingTransactions,detached:{mode:'unknown',diagnostic:'Private managed detach state is invalid. Do not treat this installation as attached or newly initialized; use any original recovery receipt.'}};
    }
  }));
}
export async function diagnoseSetup(location:SetupLocation):Promise<Omit<SetupReport,"command">&{command:"doctor"}>{
  const result=await run("doctor",location,async({workspace})=>({status:"diagnosed",diagnosis:await diagnoseInstallation(workspace)}));
  return {...result,command:"doctor",limitations:[
    "Diagnosis opens existing private state and inspects tracked artifacts; it creates no replacement installation and performs no repairs.",
    "Opening acquires workspace guards and may involve SQLite recovery; it is not a promise of zero filesystem side effects.",
    "No Codex host, model turn, application command, provider probe, or repair is started. Tracked-file health does not prove host execution or skill activation.",
  ]};
}
export async function diagnoseSetupDocuments(location:SetupLocation):Promise<Omit<SetupReport,"command">&{command:"doctor"}>{
  const result=await run("doctor",location,async({workspace})=>({status:"diagnosed",...await diagnoseDocuments(workspace)}));
  return {...result,command:"doctor",limitations:["Document inspection is read-only and does not establish semantic correctness, skill activation or repair."]};
}
export async function recoverSetup(location:SetupLocation,action:"resume"|"rollback",transactionId:string):Promise<SetupReport>{
  check(["resume","rollback"].includes(action)&&typeof transactionId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(transactionId),"Invalid recovery action or transaction ID.");
  return run(action,location,async context=>{
    context.transactionId=transactionId;
    const result=await(action==="resume"?resumeUpdate:rollbackUpdate)(context.workspace,transactionId);
    return {...result,installation:await context.workspace.withExclusiveLock(async()=>summary(state(await context.workspace.readInstallation())))};
  });
}
function hostContent(review:CodexHostReview){const {digest:_digest,transport,...body}=review;const {instanceId:_instance,...launch}=transport;return {...body,transport:launch};}
async function reviewed(context:Context,request:SetupWorkflowRequest,host:SetupHost){
  const workspace=context.workspace,installation=await workspace.withExclusiveLock(async()=>{
    check((await workspace.pendingTransactions()).length===0,"A pending transaction requires recovery before another setup.");return state(await workspace.readInstallation());
  });
  const detached=await workspace.withExclusiveLock(()=>detachedStatus(workspace,installation));
  if(detached)return {report:{status:'detached',detached},prepared:null};
  check(!installation.artifacts.some(item=>item.path.toLowerCase()===SYNC_STATE_PATH),"This installation has versioned sync ownership; use sync review/apply to preserve module and asset choices. Setup status/resume/rollback remain available.");
  const delegationIssues=request.schemaVersion===4?delegatedCoordinationIssues(request.setup.assessment):[];
  if(delegationIssues.length)return {report:{status:"needs-review",delegationIssues},prepared:null};
  const proposal=await proposeSetup(workspace.canonicalProjectRoot,request.setup);
  if(proposal.status!=="ready")return {report:{status:proposal.status,proposal},prepared:null};
  const binding=await inspectCurrentHelper(),canonical=await loadCanonicalBundle();
  const catalog=await loadReleaseCatalog(canonical);
  check(digestRecord(catalog)===digestRecord(createReleaseCatalog(canonical)),"Initial setup does not support a release with omitted emissions; install a supported full release, then use explicit sync.");
  check(binding.pin.canonicalBundleDigest===canonical.digest,"Canonical helper assets changed during setup.");
  const ownedPin=installation.artifacts.find(item=>item.path.toLowerCase()===HELPER_PIN_PATH);
  if(ownedPin){
    check(ownedPin.path===HELPER_PIN_PATH&&ownedPin.ownership==="managed"&&ownedPin.baseline!==null,"Installed helper pin ownership is unsupported.");
    const expected=parseHelperPin(JSON.parse(Buffer.from(ownedPin.baseline.contentBase64,"base64").toString("utf8")));
    check(expected.digest===binding.pin.digest,"Selected helper differs from installed binding; an explicit core update is required.");
    const local=await readArtifact(workspace.canonicalProjectRoot,HELPER_PIN_PATH);
    check(local&&digestRecord(contentOf(local.bytes))===digestRecord(ownedPin.baseline),"The project helper pin differs from its private installed baseline.");
  }else check(installation.installedVersion===null,"Existing installation has no trusted helper binding; explicit migration is required.");
  const owned=installation.artifacts.find(item=>item.path.toLowerCase()===request.routingPath.toLowerCase());
  check(!owned||owned.path===request.routingPath,"Routing path spelling differs from installed ownership.");
  const routing=owned?.routing?{path:request.routingPath,state:owned.routing.state,baseline:owned.baseline}:{path:request.routingPath,state:"untracked" as const,baseline:null};
  context.transport=await openCodexReviewTransport({executable:host.executable,codexHome:host.codexHome,projectRoot:workspace.canonicalProjectRoot});
  const previous=previousWritingSelection(installation);
  const previousDefaults=previousDefaultBaseline(installation);
  check(!previousDelegatedCoordination(installation)||request.schemaVersion===4,"An installed delegated configuration requires explicit delegated review; legacy requests cannot silently downgrade it.");
  check(!(previousDefaults&&request.schemaVersion===2),"An installed full baseline requires version 3 review; a writing-only request cannot discard its other capability selections.");
  const currentProfile=request.schemaVersion===3||request.schemaVersion===4?request.baseline:request.schemaVersion===1&&(installation.installedVersion===null||previousDefaults)?DEFAULT_BASELINE_V2:null;
  const baselineProfile=request.schemaVersion===2?request.baseline:!currentProfile&&previous?DEFAULT_BASELINE:null;
  const options={selectedRoleSkills:selectedRoleSkillNames(proposal),commandSkills:commandPickerSkillNames(canonical.files),codexHome:context.transport.identity.codexHome,nativeRoles:false,installation,
    ...(request.schemaVersion===4?{coordinationMode:"delegated" as const}:{}),
    ...(currentProfile?{baseline:{profile:currentProfile,proposal,packagedFiles:canonical.files,previous:previousDefaults}}:{}),
    ...(baselineProfile?{writing:{profile:baselineProfile,proposal,packagedFiles:canonical.files,previous}}:{})};
  const checked=await renderWithCodexReview({schemaVersion:1,recordType:"codex-render-request",proposal,expectedBundleDigest:canonical.digest,routing,documents:request.documents},canonical,options,context.transport,binding.pin);
  if(!checked.request||!checked.rendered||checked.rendered.status!=="rendered")return {report:{status:"needs-review",proposal,hostReview:checked.review,rendered:checked.rendered,baseline:checked.review.baseline??checked.review.writing??null},prepared:null};
  const mapped=createCodexReconciliation(checked.request,canonical,installation,request.taskId,binding.pin),preview=await previewProject(workspace.canonicalProjectRoot,mapped.request);
  const ownershipIssues=preview.artifacts.filter(item=>item.ownership==="managed"&&!installation.artifacts.some(owned=>owned.path===item.path)&&item.local!==null).map(item=>({path:item.path,code:"unmanaged-adoption",message:"An existing untracked file cannot become managed merely because its bytes match."}));
  const reviewDigest=digestRecord({schemaVersion:1,projectId:installation.projectId,checkoutId:installation.checkoutId,installationDigest:digestInstallationState(installation),taskId:request.taskId,proposalDigest:digestSetupProposal(proposal),documents:request.documents,helperPin:binding.pin.digest,bundleDigest:canonical.digest,routingPath:request.routingPath,planDigest:preview.planDigest,host:hostContent(checked.review)});
  return {report:{status:preview.status==="clean"&&ownershipIssues.length===0?"reviewed":"needs-review",reviewDigest,proposal,hostReview:checked.review,preview,ownershipIssues,helperPinDigest:binding.pin.digest,baseline:checked.review.baseline??checked.review.writing??{status:"coverage-not-reviewed",limitation:"Legacy installed configuration has no baseline selection. Saved recovery and existing configuration remain unchanged; explicit baseline review/core update is separate."}},prepared:{preview,review:checked.review,binding:binding.pin,options}};
}
export async function reviewSetup(location:SetupLocation,input:unknown,host:SetupHost):Promise<SetupReport>{
  const request=parseSetupWorkflow(input);
  check(location.projectId===undefined||location.projectId===request.setup.assessment.projectId,"Requested project identity differs from the selected setup location.");host={...host};
  return run("review",{...location,projectId:request.setup.assessment.projectId},async context=>(await reviewed(context,request,host)).report);
}
export async function applySetup(location:SetupLocation,input:unknown,host:SetupHost,expectedReviewDigest:string):Promise<SetupReport>{
  const request=parseSetupWorkflow(input);check(/^[a-f0-9]{64}$/.test(expectedReviewDigest),"Apply requires the reviewed content digest.");
  check(location.projectId===undefined||location.projectId===request.setup.assessment.projectId,"Requested project identity differs from the selected setup location.");host={...host};
  return run("apply",{...location,projectId:request.setup.assessment.projectId},async context=>{
    const checked=await reviewed(context,request,host);
    if(checked.report.status!=="reviewed"||!checked.prepared)return checked.report;
    if(checked.report.reviewDigest!==expectedReviewDigest)return {...checked.report,status:"stale-review",expectedReviewDigest};
    const {preview,review,binding,options}=checked.prepared;
    check((await verifyCurrentHelper(binding)).status==="matching-requested-pin","Helper changed after review.");
    const hostRevalidation=await revalidateCodexHost(review,{...options,projectRoot:context.workspace.canonicalProjectRoot,routingPath:request.routingPath},context.transport!);
    const hostFailure=hostRevalidationFailure(review,hostRevalidation);
    if(hostFailure)return hostFailure;
    const refreshed=await proposeSetup(context.workspace.canonicalProjectRoot,request.setup);
    check(refreshed.status==="ready"&&digestSetupProposal(refreshed)===digestSetupProposal(checked.report.proposal),"Project assessment evidence changed before preparation.");
    context.preparationStarted=true;
    const prepared=await prepareUpdate(context.workspace,preview);
    if(prepared.status==="no-change")return {status:"no-change",reviewDigest:expectedReviewDigest};
    context.transactionId=prepared.transactionId;
    const result=await resumeUpdate(context.workspace,prepared.transactionId);
    return {...result,reviewDigest:expectedReviewDigest,installation:await context.workspace.withExclusiveLock(async()=>summary(state(await context.workspace.readInstallation())))};
  });
}
