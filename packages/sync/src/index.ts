import { digestInstallationState, validateInstallationState, type InstallationState } from '../../contracts/src/installation.js';
import { digestRecord } from '../../contracts/src/reconciliation.js';
import { parseHelperPin } from '../../contracts/src/helper-pin.js';
import { isAbsolute,relative,sep } from 'node:path';
import { commandPickerSkillNames, parseSyncRequest, syncCheck, type SyncRequestV1 } from '../../contracts/src/sync.js';
import { DEFAULT_BASELINE } from '../../contracts/src/baseline.js';
import { DEFAULT_BASELINE_V2 } from '../../contracts/src/default-baseline.js';
import { previousDefaultBaseline, previousDelegatedCoordination } from '../../codex/src/default-baseline.js';
import { delegatedCoordinationIssues } from '../../contracts/src/setup-workflow.js';
import { digestSetupProposal } from '../../contracts/src/setup.js';
import { inspectCurrentHelper, verifyCurrentHelper } from '../../binding/src/index.js';
import { proposeSetup } from '../../discovery/src/setup.js';
import { loadCanonicalBundle } from '../../render/src/index.js';
import { previousWritingSelection } from '../../codex/src/writing-baseline.js';
import { openCodexReviewTransport, type OpenCodexReviewTransport } from '../../codex/src/review-transport.js';
import { renderWithCodexReview, revalidateCodexHost, selectedRoleSkillNames, type CodexHostReview } from '../../codex/src/host-review.js';
import { previewProject } from '../../reconcile/src/preview.js';
import { prepareUpdate, resumeUpdate, type ObservedFile, type TransactionWorkspace } from '../../transactions/src/index.js';
import { openWorkspace, type Workspace, type WorkspaceOptions } from '../../transactions/src/workspace.js';
import type { SetupHost, SetupLocation } from '../../setup/src/index.js';
import { decodeControl, readInstalledRelease } from './installed.js';
import { loadReleaseCatalog } from './catalog.js';
import { planSync, checkSyncObservations } from './plan.js';
import { detachedStatus } from '../../detach/src/state.js';

export interface SyncReport {schemaVersion:1;command:'sync';action:'review'|'apply';status:string;transactionId:string|null;[key:string]:unknown}
export interface SyncOptions {checkpoint?:WorkspaceOptions['checkpoint']}
interface Context {workspace:Workspace;transport?:OpenCodexReviewTransport;transactionId:string|null;preparing:boolean}
const limitations=[
  'The caller selects an already trusted local helper. Matching digests do not authenticate a publisher; sync never downloads or launches a target helper.',
  'Sync uses existing platform transactions with retained originals and receipts. Unix uses cooperative locks. Native Unix acceptance and power-loss durability remain unverified.',
  'Role-pass, declared provider review and known manifest migrations are supported. Detach uses its separate explicit command; native agent activation and general schema migration remain unsupported.',
  'Release choices do not own project learning or the external history archive. Unknown tracked ownership blocks migration.',
];
function state(value:unknown):InstallationState {const checked=validateInstallationState(value);syncCheck(checked.valid,'Invalid private installation.');return checked.value;}
function stableHost(review:CodexHostReview){const {digest:_digest,transport,...rest}=review;const {instanceId:_instance,...identity}=transport;return {...rest,transport:identity};}
function summary(value:InstallationState){return {projectId:value.projectId,checkoutId:value.checkoutId,revision:value.revision,installedVersion:value.installedVersion,installationDigest:digestInstallationState(value)};}
export async function inspectSyncCatalog(){const binding=await inspectCurrentHelper(),canonical=await loadCanonicalBundle(),catalog=await loadReleaseCatalog(canonical);syncCheck(binding.pin.canonicalBundleDigest===canonical.digest,'Helper source changed during catalog inspection.');return {schemaVersion:1,command:'sync',action:'catalog',catalog,catalogDigest:digestRecord(catalog),helperPin:binding.pin,limitations};}
export function assertExternalSyncHelper(projectRoot:string,packageRoot:string,runtimeExecutable:string,protectedPaths:string[]=[]):void {
  const inside=(parent:string,path:string)=>{const remainder=relative(parent,path);return remainder===''||!isAbsolute(remainder)&&remainder!=='..'&&!remainder.startsWith(`..${sep}`);};
  syncCheck(!inside(projectRoot,packageRoot)&&!inside(projectRoot,runtimeExecutable)&&protectedPaths.every(path=>!inside(projectRoot,path)&&!inside(path,projectRoot)),'Sync requires the already selected helper and runtime outside the target checkout; measured package/dependency overlap and self-update are unsupported.');
}

async function run(action:'review'|'apply',location:SetupLocation,options:SyncOptions,operation:(context:Context)=>Promise<Record<string,unknown>>):Promise<SyncReport>{
  let context:Context|undefined,result:Record<string,unknown>={status:'failed'};const errors:string[]=[];
  try{
    const workspace=await openWorkspace({...location,creationPolicy:'existing-only',...(options.checkpoint?{checkpoint:options.checkpoint}:{})});
    context={workspace,transactionId:null,preparing:false};result=await operation(context);
  }catch(error){
    errors.push(error instanceof Error?error.message:'Sync failed.');
    if(context?.preparing&&context.transactionId===null)try{const pending=await context.workspace.withExclusiveLock(()=>context!.workspace.pendingTransactions());result.pendingTransactions=pending;if(pending.length===1)context.transactionId=pending[0]!;}catch{result.receiptLookup='unavailable';}
  }finally{
    if(context?.transport)try{await context.transport.close();}catch{errors.push('Codex connection cleanup is unconfirmed.');}
    if(context)try{await context.workspace.close();}catch{errors.push('Workspace cleanup is unconfirmed; exit this worker before recovery.');}
  }
  return {schemaVersion:1,command:'sync',action,...result,status:errors.length?'failed':String(result.status),transactionId:context?.transactionId??null,...(errors.length?{errors,operationOutcome:result.status}:{}),limitations};
}
async function reviewed(context:Context,request:SyncRequestV1,host:SetupHost){
  const workspace=context.workspace;
  const installation=await workspace.withExclusiveLock(async()=>{syncCheck((await workspace.pendingTransactions()).length===0,'Pending transaction requires recovery before sync.');return state(await workspace.readInstallation());});
  const detached=await workspace.withExclusiveLock(()=>detachedStatus(workspace,installation));
  if(detached)return {report:{status:'detached',detached},prepared:null};
  const delegationIssues=request.workflow.schemaVersion===4?delegatedCoordinationIssues(request.workflow.setup.assessment):[];
  if(delegationIssues.length)return {report:{status:'needs-review',delegationIssues},prepared:null};
  const old=readInstalledRelease(installation);
  syncCheck(installation.projectId===request.projectId&&installation.checkoutId===request.checkoutId&&old.pin.digest===request.expectedInstalledPinDigest,'Installed sync identity or helper pin differs.');
  const binding=await inspectCurrentHelper(),canonical=await loadCanonicalBundle(),catalog=await loadReleaseCatalog(canonical);
  assertExternalSyncHelper(workspace.canonicalProjectRoot,binding.localHint.packageRoot,binding.localHint.runtimeExecutable,binding.localHint.protectedPaths);
  syncCheck(binding.pin.digest===request.expectedTargetPinDigest&&digestRecord(catalog)===request.expectedCatalogDigest&&binding.pin.canonicalBundleDigest===canonical.digest,'Selected target helper or catalog differs from the exact request.');
  const history=await workspace.withExclusiveLock(()=>workspace.publicationHistory());
  const identities=(states:InstallationState[])=>states.flatMap(snapshot=>{
    const file=snapshot.artifacts.find(item=>item.path==='.thoth/helper-pin.json');
    if(!file){syncCheck(snapshot.installedVersion===null,'Historical installation has no supported private helper identity.');return [];}
    syncCheck(file.ownership==='managed'&&file.baseline!==null,'Historical helper ownership is unsupported.');
    const pin=parseHelperPin(decodeControl(file.baseline));syncCheck(pin.package.version===snapshot.installedVersion,'Historical helper version differs.');return [{version:pin.package.version,helperPinDigest:pin.digest}];
  });
  const publishedReleases=identities(history.accepted),unknownPublication=identities(history.ambiguous);
  for(const fact of publishedReleases)syncCheck(fact.version!==binding.pin.package.version||fact.helperPinDigest===binding.pin.digest,'A historically published release label has changed content.');
  for(const fact of unknownPublication)syncCheck(fact.version!==binding.pin.package.version||fact.helperPinDigest===binding.pin.digest,'Historical publication is unknown for a legacy rollback with this changed release label.');
  // Control drift refuses before launching a host or considering text merges.
  await workspace.withExclusiveLock(async()=>{
    for(const path of ['.thoth/helper-pin.json','.thoth/render-manifest.json','.thoth/sync-state.json']){
      const owned=installation.artifacts.find(item=>item.path===path),current=await workspace.inspect(path);
      syncCheck(digestRecord(current.content)===digestRecord(owned?.baseline??null),`Control record differs from private baseline: ${path}`);
    }
  });
  const proposal=await proposeSetup(workspace.canonicalProjectRoot,request.workflow.setup);
  if(proposal.status!=='ready')return {report:{status:proposal.status,proposal},prepared:null};
  const ownedRoute=installation.artifacts.find(item=>item.path===request.workflow.routingPath);
  syncCheck(ownedRoute?.routing&&ownedRoute.ownership==='mixed','Sync routing requires existing private block ownership.');
  const preserveRemovedRouting=ownedRoute.routing.state==='removed';
  context.transport=await openCodexReviewTransport({executable:host.executable,codexHome:host.codexHome,projectRoot:workspace.canonicalProjectRoot});
  const previous=previousWritingSelection(installation),previousDefaults=previousDefaultBaseline(installation);
  syncCheck(!previousDelegatedCoordination(installation)||request.workflow.schemaVersion===4,'An installed delegated configuration requires explicit delegated review; legacy requests cannot silently downgrade it.');
  syncCheck(!(previousDefaults&&request.workflow.schemaVersion===2),'An installed full baseline requires version 3 review; a writing-only request cannot discard its other capability selections.');
  const currentProfile=request.workflow.schemaVersion===3||request.workflow.schemaVersion===4?request.workflow.baseline:request.workflow.schemaVersion===1&&previousDefaults?DEFAULT_BASELINE_V2:null;
  const profile=request.workflow.schemaVersion===2?request.workflow.baseline:!currentProfile&&previous?DEFAULT_BASELINE:null;
  const options={selectedRoleSkills:selectedRoleSkillNames(proposal),commandSkills:commandPickerSkillNames(canonical.files),codexHome:context.transport.identity.codexHome,nativeRoles:false,installation,preserveRemovedRouting,
    ...(request.workflow.schemaVersion===4?{coordinationMode:'delegated' as const}:{}),
    ...(currentProfile?{baseline:{profile:currentProfile,proposal,packagedFiles:canonical.files,previous:previousDefaults}}:{}),
    ...(profile?{writing:{profile,proposal,packagedFiles:canonical.files,previous}}:{})};
  const checked=await renderWithCodexReview({schemaVersion:1,recordType:'codex-render-request',proposal,expectedBundleDigest:canonical.digest,routing:{path:ownedRoute.path,state:ownedRoute.routing.state,baseline:ownedRoute.baseline},documents:request.workflow.documents},canonical,options,context.transport,binding.pin);
  if(!checked.request)return {report:{status:'needs-review',proposal,hostReview:checked.review,baseline:checked.review.baseline??checked.review.writing??null,rendered:checked.rendered},prepared:null};
  const plan=planSync({request,installation,catalog,canonical,renderRequest:checked.request,targetPin:binding.pin,publishedReleases});
  const observations=await workspace.withExclusiveLock(async()=>{
    const values=new Map<string,ObservedFile>();for(const artifact of plan.request.artifacts)values.set(artifact.path,await workspace.inspect(artifact.path));return values;
  });
  const issues=checkSyncObservations(plan,installation,new Map([...observations].map(([path,file])=>[path,file.content])),request);
  const preview=await previewProject(workspace.canonicalProjectRoot,plan.request);
  await workspace.withExclusiveLock(async()=>{for(const [path,before] of observations)syncCheck(digestRecord(await workspace.inspect(path))===digestRecord(before),`Object changed during sync review: ${path}`);});
  const reviewDigest=digestRecord({schemaVersion:1,request,installationDigest:digestInstallationState(installation),catalogDigest:digestRecord(catalog),targetPinDigest:binding.pin.digest,migration:plan.migration,preserveRemovedRouting,publishedReleases,unknownPublication,planDigest:preview.planDigest,observations:[...observations],host:stableHost(checked.review)});
  return {report:{status:issues.length===0&&preview.status==='clean'?'reviewed':'needs-review',reviewDigest,proposal,hostReview:checked.review,baseline:checked.review.baseline??checked.review.writing??null,preview,issues,installed:summary(installation),target:plan.state.release,migration:plan.migration,selection:plan.state,publicationHistory:{accepted:publishedReleases,unknown:unknownPublication}},prepared:{preview,observations,options,review:checked.review,pin:binding.pin,proposal}};
}
export async function reviewSync(location:SetupLocation,input:unknown,host:SetupHost,options:SyncOptions={}):Promise<SyncReport>{
  const request=parseSyncRequest(input),selectedHost={...host};
  return run('review',{...location,projectId:request.projectId,checkoutId:request.checkoutId},options,async context=>(await reviewed(context,request,selectedHost)).report);
}
export async function applySync(location:SetupLocation,input:unknown,host:SetupHost,expectedReviewDigest:string,options:SyncOptions={}):Promise<SyncReport>{
  const request=parseSyncRequest(input),selectedHost={...host};syncCheck(typeof expectedReviewDigest==='string'&&/^[a-f0-9]{64}$(?![\s\S])/.test(expectedReviewDigest),'Sync apply requires the exact review digest.');
  return run('apply',{...location,projectId:request.projectId,checkoutId:request.checkoutId},options,async context=>{
    const checked=await reviewed(context,request,selectedHost);
    if(checked.report.status!=='reviewed'||!checked.prepared)return checked.report;
    if(checked.report.reviewDigest!==expectedReviewDigest)return {...checked.report,status:'stale-review'};
    const {preview,observations,options:hostOptions,review,pin,proposal}=checked.prepared;
    syncCheck((await verifyCurrentHelper(pin)).status==='matching-requested-pin','Target helper changed after review.');
    syncCheck((await revalidateCodexHost(review,{...hostOptions,projectRoot:context.workspace.canonicalProjectRoot,routingPath:request.workflow.routingPath},context.transport!)).status==='current','Host selection changed after sync review.');
    const refreshed=await proposeSetup(context.workspace.canonicalProjectRoot,request.workflow.setup);
    syncCheck(refreshed.status==='ready'&&digestSetupProposal(refreshed)===digestSetupProposal(proposal),'Semantic evidence changed before sync preparation.');
    const guarded:TransactionWorkspace={...context.workspace,inspect:async path=>{
      const current=await context.workspace.inspect(path);syncCheck(digestRecord(current)===digestRecord(observations.get(path)),`Reviewed object changed before preparation: ${path}`);return current;
    }};
    context.preparing=true;
    const prepared=await prepareUpdate(guarded,preview);
    if(prepared.status==='no-change')return {status:'no-change',reviewDigest:expectedReviewDigest,installed:checked.report.installed};
    context.transactionId=prepared.transactionId;
    const result=await resumeUpdate(context.workspace,prepared.transactionId);
    return {...result,reviewDigest:expectedReviewDigest,installed:await context.workspace.withExclusiveLock(async()=>summary(state(await context.workspace.readInstallation())))};
  });
}
