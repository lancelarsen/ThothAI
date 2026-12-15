import { contentOf, digestRecord, validateReconciliationRequest, type FileContent, type ReconciliationArtifact, type ReconciliationRequest } from '../../contracts/src/reconciliation.js';
import { METHOD_ASSET_PATHS, COMMAND_ASSET_PATHS, PROJECT_ACTION_ASSET_PATHS, roleSkillAssets, parseReleaseCatalog, parseSyncRequest, parseSyncState, SYNC_FORMATS, SYNC_STATE_PATH, syncCheck, type ReleaseCatalog, type SyncAssetState, type SyncRequestV1, type SyncStateV1 } from '../../contracts/src/sync.js';
import { validateInstallationState, type InstallationState } from '../../contracts/src/installation.js';
import { parseHelperPin, type HelperPinV1 } from '../../contracts/src/helper-pin.js';
import { createCodexReconciliation, ROLE_DEVELOPMENT_PATHS, ROLE_ENTRYPOINT_ASSET_PATHS, ROLE_SHARED_ASSET_PATHS, type CanonicalBundle, type CodexRenderRequest } from '../../render/src/index.js';
import { canonicalAgentRole } from '../../contracts/src/index.js';
import { inspectRoutingBlock } from '../../reconcile/src/routing-block.js';
import { decodeControl, MANIFEST_PATH, PIN_PATH, readInstalledRelease, type InstalledRelease } from './installed.js';
import { validateCatalogBundle } from './catalog.js';

export interface SyncPlan {request:ReconciliationRequest;state:SyncStateV1;migration:string|null;issues:string[];controls:string[];removals:string[];selected:string[]}
const jsonContent=(value:unknown)=>contentOf(Buffer.from(JSON.stringify(value,null,2)+'\n'));
function same(a:unknown,b:unknown):boolean{return digestRecord(a)===digestRecord(b);}

function releaseHistory(old:InstalledRelease,catalog:ReleaseCatalog,pin:HelperPinV1,published:{version:string;helperPinDigest:string}[]):SyncStateV1['acceptedReleases'] {
  const history=structuredClone(old.sync?.acceptedReleases??[{version:old.pin.package.version,catalogDigest:null,helperPinDigest:old.pin.digest}]);
  for(const fact of published){const known=history.find(item=>item.version===fact.version);syncCheck(!known||known.helperPinDigest===fact.helperPinDigest,'Historical accepted release identities conflict.');if(!known)history.push({...fact,catalogDigest:null});}
  const prior=history.find(item=>item.version===pin.package.version);
  const catalogDigest=digestRecord(catalog);
  if(prior){syncCheck(prior.helperPinDigest===pin.digest&&(prior.catalogDigest===null||prior.catalogDigest===catalogDigest),'A previously accepted release version has different immutable content.');prior.catalogDigest=catalogDigest;}
  else history.push({version:pin.package.version,catalogDigest,helperPinDigest:pin.digest});
  syncCheck(history.length<=32,'Accepted release history has reached the 32-release admission bound.');
  return history;
}

/** Derive a complete union from private ownership and validated renderer output. */
export function planSync(input:{request:SyncRequestV1;installation:InstallationState;catalog:ReleaseCatalog;canonical:CanonicalBundle;renderRequest:CodexRenderRequest;targetPin:HelperPinV1;publishedReleases?:{version:string;helperPinDigest:string}[]}):SyncPlan {
  const request=parseSyncRequest(input.request),catalog=validateCatalogBundle(input.catalog,input.canonical),pin=parseHelperPin(input.targetPin);
  const checked=validateInstallationState(input.installation);syncCheck(checked.valid,'Invalid sync installation.');const installation=checked.value;
  const old=readInstalledRelease(installation);
  syncCheck(old.manifest.schemaVersion!==7||input.renderRequest.schemaVersion===4,'Installed delegated coordination cannot be replaced by older coordination modes.');
  syncCheck(old.manifest.schemaVersion!==6||input.renderRequest.schemaVersion===3||input.renderRequest.schemaVersion===4,'An installed full baseline cannot be replaced by legacy rendering.');
  syncCheck((request.workflow.schemaVersion===4)===(input.renderRequest.schemaVersion===4),'Sync workflow and rendering coordination modes differ.');
  syncCheck(catalog.compatibility.sourceManifests.includes(old.manifest.schemaVersion as number),'Target catalog does not support the installed manifest format.');
  syncCheck(request.projectId===installation.projectId&&request.checkoutId===installation.checkoutId&&request.expectedInstalledPinDigest===old.pin.digest&&request.expectedTargetPinDigest===pin.digest&&request.expectedCatalogDigest===digestRecord(catalog),'Sync identity or exact release selection differs.');
  syncCheck(pin.package.version===catalog.release.version&&pin.package.name===catalog.release.packageName&&pin.canonicalBundleDigest===catalog.release.canonicalBundleDigest&&input.canonical.digest===catalog.release.canonicalBundleDigest,'Selected release catalog and helper differ.');
  const acceptedReleases=releaseHistory(old,catalog,pin,input.publishedReleases??[]);
  const removedRoute=installation.artifacts.find(item=>item.path===request.workflow.routingPath)?.routing?.state==='removed';
  const mapped=createCodexReconciliation(input.renderRequest,input.canonical,installation,request.taskId,pin,{preserveRemovedRouting:removedRoute});
  const manifestFile=mapped.rendered.artifacts.find(item=>item.path===MANIFEST_PATH)!;
  const manifest=decodeControl(manifestFile.content) as Record<string,unknown>;
  syncCheck(catalog.schemaVersion!==1||manifest.schemaVersion!==6,'Full default coverage requires the version 2 release catalog or newer.');
  syncCheck(catalog.schemaVersion===3||manifest.schemaVersion!==7,'Delegated coordination requires the version 3 release catalog.');
  const all=new Map(catalog.modules.flatMap(mod=>mod.assets.map(asset=>[asset.id,{...asset,moduleId:mod.id}] as const)));
  const incomingByPath=new Map(mapped.rendered.artifacts.map(file=>[file.path,file]));
  const previousModules=new Map(old.sync?.modules.map(mod=>[mod.id,mod.state])??catalog.modules.map(mod=>[mod.id,mod.id==='core'||old.assets.some(asset=>asset.moduleId===mod.id&&asset.state==='selected')?'enabled':'disabled'] as const));
  const moduleChanges=new Map(request.changes.modules.map(mod=>[mod.id,mod.state]));
  const assetChanges=new Map(request.changes.assets.map(asset=>[asset.id,asset.state]));
  const issues:string[]=[];
  // A pre-Sage installation never made a Sage choice. Require the refreshed
  // assessment to supply the binding rather than inventing a provider here.
  const introducedSage=catalog.modules.some(mod=>mod.id==='role.sage')
    && !old.sync?.modules.some(mod=>mod.id==='role.sage')
    && Array.isArray(old.manifest.roles) && !old.manifest.roles.some(role=>role?.role==='sage');
  if(introducedSage && !moduleChanges.has('role.sage')){
    if(input.renderRequest.proposal.roles.some(role=>role.role==='sage'&&role.status==='selected')){
      moduleChanges.set('role.sage','enabled');
    }else{
      issues.push('Select and bind Sage in the updated assessment, or explicitly disable role.sage for a project opt-out.');
    }
  }
  for(const id of moduleChanges.keys())syncCheck(catalog.modules.some(mod=>mod.id===id),'Requested module is absent from target release.');
  for(const id of assetChanges.keys())syncCheck(all.has(id)||old.assets.some(asset=>asset.id===id),'Unknown asset choice.');
  const modules=catalog.modules.map(mod=>({id:mod.id,version:mod.version,state:moduleChanges.get(mod.id)??previousModules.get(mod.id)??(mod.required?'enabled':'disabled')}));
  for(const prior of old.sync?.modules??[])if(!modules.some(mod=>mod.id===prior.id))modules.push({...prior,state:moduleChanges.get(prior.id)??prior.state});
  const enabled=new Set(modules.filter(mod=>mod.state==='enabled').map(mod=>mod.id));
  for(const mod of catalog.modules){
    if(enabled.has(mod.id))for(const dep of mod.dependencies)syncCheck(enabled.has(dep),'Enabled module has a disabled dependency.');
    if(mod.id.startsWith('role.')){
      const selected=input.renderRequest.proposal.roles.some(role=>`role.${canonicalAgentRole(role.role)}`===mod.id&&role.status==='selected');
      if(selected!==enabled.has(mod.id))issues.push(`Semantic role selection must match preserved or explicit module choice: ${mod.id}`);
    }
    if(mod.id==='writing'){
      const packaged=input.renderRequest.schemaVersion===2&&input.renderRequest.baseline.selection?.kind==='packaged'||(input.renderRequest.schemaVersion===3||input.renderRequest.schemaVersion===4)&&input.renderRequest.baseline.capabilities.some(item=>item.selection?.kind==='procedure'&&item.selection.procedureId==='thoth.humanize');
      if(packaged!==enabled.has(mod.id))issues.push('Packaged writing module selection must match the reviewed writing provider.');
    }
  }
  const assets:SyncAssetState[]=[],selected=new Set<string>(),removals:string[]=[];
  const ids=new Set([...old.assets.map(asset=>asset.id),...all.keys()]);
  for(const id of [...ids].sort()){
    const current=all.get(id),prior=old.assets.find(asset=>asset.id===id);
    const moduleId=current?.moduleId??prior!.moduleId;
    const path=current?.destination==='$routing'?request.workflow.routingPath:current?.destination??prior!.path;
    syncCheck(!prior||prior.path===path&&prior.moduleId===moduleId&&prior.ownership===(current?.ownership??prior.ownership),'Asset rename or ownership transition requires an unsupported migration.');
    const explicit=assetChanges.get(id);
    if(explicit==='selected'&&!enabled.has(moduleId))issues.push(`Asset restoration requires an enabled owning module: ${id}`);
    const assetRemoved=explicit==='project-removed'||explicit===undefined&&prior?.removedBy==='asset';
    const removed=assetRemoved||!enabled.has(moduleId);
    let state:SyncAssetState['state']=removed?'project-removed':current?'selected':'upstream-absent';
    const file=incomingByPath.get(path);
    if(state==='selected'&&id!=='control.routing'&&!file){
      // Optional role/writing mappings are absent when their semantic selection is disabled.
      issues.push(`Enabled release asset was not rendered: ${id}`);state='upstream-absent';
    }
    if(explicit==='selected'&&!current)issues.push(`Cannot restore an asset absent from the target release: ${id}`);
    const digest=state==='selected'?(id==='control.routing'?mapped.rendered.routing!.incoming!.sha256:file!.content.sha256):null;
    assets.push({id,moduleId,path,ownership:current?.ownership??prior!.ownership,state,upstreamSha256:digest,removedBy:removed?assetRemoved?'asset':'module':null});
    if(state==='selected')selected.add(path);else if(prior?.state==='selected')removals.push(path);
  }
  const retainedSources=new Set(assets.filter(asset=>asset.state==='selected').map(asset=>asset.id));
  const requireSource=(source:string,reason:string)=>{if(!retainedSources.has(source))issues.push(`${reason}: ${source}`);};
  requireSource('skills/thoth/SKILL.md','Core coordination entrypoint must remain emitted');
  if(input.canonical.files.some(file=>COMMAND_ASSET_PATHS.includes(file.path)))for(const path of COMMAND_ASSET_PATHS)requireSource(path,'Thoth help requires its complete command list and picker entry');
  if(input.canonical.files.some(file=>PROJECT_ACTION_ASSET_PATHS.includes(file.path)))for(const path of PROJECT_ACTION_ASSET_PATHS)requireSource(path,'Project actions require their complete picker entries');
  const roleEntrypoints=input.canonical.files.some(file=>ROLE_ENTRYPOINT_ASSET_PATHS.includes(file.path));
  for(const role of input.renderRequest.proposal.roles)if(role.status==='selected'){
    const canonical=roleEntrypoints?canonicalAgentRole(role.role):role.role;
    requireSource(`agents/${canonical}/ROLE.md`,'Selected responsibility requires its emitted role charter');
    for(const path of ROLE_DEVELOPMENT_PATHS)if(path.startsWith(`agents/${canonical}/`)&&input.canonical.files.some(file=>file.path===path))
      requireSource(path,'Selected responsibility requires its professional guides');
    if(roleEntrypoints)for(const path of roleSkillAssets(canonical))if(input.canonical.files.some(file=>file.path===path))requireSource(path,'Selected role entrypoint requires its complete shared resource closure');
  }
  if(roleEntrypoints)for(const path of ROLE_SHARED_ASSET_PATHS)if(input.canonical.files.some(file=>file.path===path))requireSource(path,'Core role routing requires its complete shared charter closure');
  if(input.renderRequest.schemaVersion===2&&input.renderRequest.baseline.selection?.kind==='packaged')for(const source of ['skills/thoth-humanize/SKILL.md','skills/thoth-humanize/LICENSE.txt'])requireSource(source,'Selected packaged writing requires its complete resource pair');
  if(input.renderRequest.schemaVersion===3||input.renderRequest.schemaVersion===4)for(const capability of input.renderRequest.baseline.capabilities){
    if(capability.selection?.kind==='procedure')for(const resource of capability.selection.resources)requireSource(resource.path,`Selected default ${capability.capabilityId} requires its complete resources`);
  }
  const companions:Record<string,string[]>={
    'skills/thoth/SKILL.md':['skills/thoth/references/detach.md'],
    'skills/thoth-discover/SKILL.md':['skills/thoth-discover/references/discovery-workflow.md','skills/thoth-discover/references/default-skills.md','skills/thoth-discover/references/records.md'],
    'skills/thoth-plan/SKILL.md':['skills/thoth-discover/references/discovery-workflow.md','skills/thoth-goal/references/context-continuity.md'],
    'skills/thoth-goal/SKILL.md':['skills/thoth-goal/references/context-continuity.md',...METHOD_ASSET_PATHS.filter(path=>incomingByPath.has('.agents/'+path))],
    'skills/thoth-review/SKILL.md':['skills/thoth-review/references/review-modes.md'],
    'skills/thoth-learn/SKILL.md':['skills/thoth-learn/references/requests.md','skills/thoth-learn/references/history.md','skills/thoth-learn/references/core-proposals.md'],
    'skills/thoth-recall/SKILL.md':['skills/thoth-learn/references/requests.md','skills/thoth-learn/references/history.md'],
    'skills/thoth-sync/SKILL.md':['skills/thoth-sync/references/update-workflow.md'],
  };
  for(const [source,required] of Object.entries(companions))if(retainedSources.has(source))for(const companion of required)requireSource(companion,`Retained skill requires a supported companion (${source})`);
  // The render manifest describes only emitted assets. It must never advertise an excluded skill.
  const members=manifest.artifacts as {path:string}[];
  manifest.artifacts=members.filter(file=>incomingByPath.get(file.path)?.ownership==='project'||selected.has(file.path));
  const route=mapped.rendered.routing!;
  const block=inspectRoutingBlock(route.action==='write'?route.proposal:route.local);
  if(block===null&&route.baseline){
    (manifest.routing as {incomingSha256:string}).incomingSha256=route.baseline.sha256;
    assets.find(asset=>asset.id==='control.routing')!.upstreamSha256=route.baseline.sha256;
  }
  const {configurationDigest:_oldDigest,...configuration}=manifest;
  manifest.configurationDigest=digestRecord(configuration);
  const manifestContent=jsonContent(manifest);
  assets.find(asset=>asset.id==='control.render-manifest')!.upstreamSha256=manifestContent.sha256;
  const state=parseSyncState({schemaVersion:1,recordType:'thoth-sync-state',projectId:installation.projectId,release:{packageName:pin.package.name,version:pin.package.version,catalogDigest:digestRecord(catalog),targetHelperPinDigest:pin.digest},formats:SYNC_FORMATS,configurationDigest:manifest.configurationDigest,acceptedReleases,modules,assets});
  syncCheck(mapped.request.schemaVersion===3,'The sync adapter must retain reconciliation V3.');
  const artifacts:ReconciliationArtifact[]=mapped.request.artifacts.filter(file=>file.ownership==='project'||file.routing||selected.has(file.path)).map(file=>file.path===MANIFEST_PATH?{...file,incoming:manifestContent}:file);
  const included=new Set(artifacts.map(file=>file.path));
  for(const owned of installation.artifacts){
    if(included.has(owned.path)||owned.path===SYNC_STATE_PATH)continue;
    const member=assets.find(asset=>asset.path===owned.path);
    syncCheck(owned.ownership==='project'||member,'Unknown owned path cannot be silently omitted.');
    artifacts.push({path:owned.path,ownership:owned.ownership,baseline:owned.baseline,incoming:owned.ownership==='project'?null:member?.state==='selected'?owned.baseline:null});
    included.add(owned.path);
  }
  const syncOwned=installation.artifacts.find(file=>file.path===SYNC_STATE_PATH);
  artifacts.push({path:SYNC_STATE_PATH,ownership:'managed',baseline:syncOwned?.baseline??null,incoming:jsonContent(state)});
  const valid=validateReconciliationRequest({...mapped.request,artifacts});
  syncCheck(valid.valid,'Complete sync union exceeds supported reconciliation bounds or has invalid ownership.');
  return {request:valid.value,state,migration:old.migration,issues,controls:[PIN_PATH,MANIFEST_PATH,SYNC_STATE_PATH],removals,selected:[...selected]};
}

/** Exact control and deletion policy is stronger than generic text reconciliation. */
export function checkSyncObservations(plan:SyncPlan,installation:InstallationState,observations:Map<string,FileContent|null>,request:SyncRequestV1):string[] {
  const issues=[...plan.issues],explicit=new Map(request.changes.assets.map(item=>[item.id,item.state]));
  for(const artifact of plan.request.artifacts){
    const local=observations.get(artifact.path)??null,owned=installation.artifacts.find(item=>item.path===artifact.path);
    if(plan.controls.includes(artifact.path)&&!same(local,artifact.baseline))issues.push(`Control record differs from private baseline: ${artifact.path}`);
    if(artifact.ownership==='managed'&&!owned&&local!==null)issues.push(`Untracked destination cannot be adopted: ${artifact.path}`);
    const member=plan.state.assets.find(item=>item.path===artifact.path);
    if(member&&member.state!=='selected'&&owned?.baseline===null&&local!==null)issues.push(`Excluded asset has an unexpected occupant: ${artifact.path}`);
    if(artifact.ownership==='managed'&&artifact.incoming===null&&local!==null&&!same(local,artifact.baseline))issues.push(`Removal would discard a locally edited asset: ${artifact.path}`);
    if(member?.state==='selected'&&owned?.baseline!==null&&owned&&local===null)issues.push(`Missing selected asset requires explicit preserved removal; repair of an active baseline is not supported: ${artifact.path}`);
  }
  return issues;
}
