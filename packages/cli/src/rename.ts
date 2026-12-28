import {installedHelperIdentity} from "../../setup/src/identity.js";
import {parseArgs} from "node:util";
import {lstat} from "node:fs/promises";
import {dirname,resolve} from "node:path";
import {canonicalProjectRoot} from "../../filesystem/src/project-files.js";
import {createNativeBridge} from "../../filesystem/src/platform-bridge.js";
import {digestInstallationState, type InstallationState} from "../../contracts/src/installation.js";
import {digestRecord} from "../../contracts/src/reconciliation.js";
import {readTransactionBinding,rebindTransactionStore,renamedInstallation,TransactionStoreError} from "../../transactions/src/store.js";

type Snapshot={identity:string;sha256:string;securitySha256:string;attributes:number};
type Binding={projectRoot:string;rootIdentity:string;storageRoot:string;storageRootIdentity:string;vaultCreated:boolean;parentGuard:boolean};
const target=".thoth/render-manifest.json";
function manifest(s:InstallationState){
  const entry=s.artifacts.find(a=>a.path===target)?.baseline;
  if(!entry)throw Error("Rename requires an installed render manifest.");
  return entry;
}
function requireThat(ok:unknown,message:string):asserts ok {if(!ok)throw Error(message);}

// Called by the trusted folder driver. Its durable private intent retains the
// review digest across the filesystem move and any interrupted publication.
export async function renameCommand(args:string[]):Promise<number>{
  const {values:v}=parseArgs({args,strict:true,options:{
    project:{type:"string"},storage:{type:"string"},destination:{type:"string"},
    "project-id":{type:"string"},"checkout-id":{type:"string"},"apply-review":{type:"string"},json:{type:"boolean"}
  }});
  const {project:old,destination:next,storage}=v, projectId=v["project-id"],checkoutId=v["checkout-id"];
  const review=v["apply-review"],apply=review!==undefined;
  requireThat(old && next && storage && projectId && checkoutId && old===resolve(old) && next===resolve(next)
    && dirname(old)===dirname(next) && old.toLowerCase()!==next.toLowerCase(),"Expected distinct absolute sibling paths, storage and both IDs.");
  const root=apply?next:old;
  requireThat(await canonicalProjectRoot(root)===root && await canonicalProjectRoot(storage)===storage,"Use canonical paths.");
  if(apply){
    const previous=await lstat(old).catch((e:NodeJS.ErrnoException)=>{if(e.code!=="ENOENT")throw e;return null;});
    requireThat(!previous,"Previous checkout path is occupied.");
  }
  const bridge=await createNativeBridge();
  try{
    const bound=await bridge.request<Binding>("init",{projectRoot:root,storageRoot:storage,parentPid:process.pid,creationPolicy:"existing-only"});
    requireThat(bound.parentGuard && !bound.vaultCreated && bound.projectRoot===root,"Expected locked existing workspace.");
    const options=(canonicalProjectRoot:string)=>({storageRoot:bound.storageRoot,assertLease:()=>bridge.assertAlive(),
      binding:{canonicalProjectRoot,rootIdentity:bound.rootIdentity,storageRootIdentity:bound.storageRootIdentity,projectId,checkoutId}});
    let rebound=false;
    const state=(()=>{
      try{return readTransactionBinding(options(old));}
      catch(e){
        if(!apply || !(e instanceof TransactionStoreError) || e.code!=="binding-mismatch")throw e;
        rebound=true;
        return readTransactionBinding(options(next));
      }
    })();
    requireThat(!state.pendingTransactionIds.length,"Recover pending transactions before rename.");
    const before=rebound?renamedInstallation(state.installation,old):state.installation;
    const after=renamedInstallation(before,next);
    const expectedDigest=digestInstallationState(before);
    const reviewDigest=digestRecord({old,next,expectedDigest,after:digestInstallationState(after),storage,storageIdentity:bound.storageRootIdentity});
    const original=manifest(before),replacement=manifest(after);
    const inspect=(path:string)=>bridge.request<Snapshot|null>("inspect",{path});
    const controls=[target,".thoth/sync-state.json"].flatMap((path,index)=>{
      const find=(s:InstallationState)=>s.artifacts.find(a=>a.path===path)?.baseline;
      const prior=find(before), incoming=find(after);
      if(index && !prior && !incoming)return [];
      requireThat(prior && incoming,"Missing managed control baseline.");
      const base=".thoth/local/transactions/rename-"+reviewDigest+(index?"/sync":"/manifest");
      return [{path,prior,incoming,base,saved:base+"/original",staged:base+"/replacement"}];
    });
    if(!apply){
      for(const c of controls)requireThat((await inspect(c.path))?.sha256===c.prior.sha256,
        "Local control differs from the installation: "+c.path);
    }else{
      requireThat(review===reviewDigest,"Rename review is stale or belongs to another checkout.");
      await bridge.requireLocalProtection();
      const move=async(source:string,destination:string,hash:string)=>{
        const item=await inspect(source);
        requireThat(item?.sha256===hash && !(await inspect(destination)),"Rename control slots changed.");
        const {identity,sha256,securitySha256,attributes}=item;
        await bridge.request("move",{source,destination,identity,sha256,securitySha256,attributes});
      };
      // Stage both controls before committing either baseline. Recovery may
      // encounter each slot at a different step after an interrupted swap.
      for(const c of controls){
        const live=await inspect(c.path);
        if(rebound && live?.sha256===c.incoming.sha256)continue;
        await bridge.request("ensureDirectory",{path:c.base});
        if(live){
          requireThat(live.sha256===c.prior.sha256 && !(await inspect(c.saved)),"Refusing to replace an edited control.");
          if(!(await inspect(c.staged)))await bridge.request("stage",{path:c.staged,contentBase64:c.incoming.contentBase64,metadataTarget:c.path});
        }else requireThat(rebound && (await inspect(c.saved))?.sha256===c.prior.sha256,"Missing original control.");
        const prior=live ?? await inspect(c.saved), incoming=await inspect(c.staged);
        requireThat(prior && incoming && incoming.sha256===c.incoming.sha256 &&
          incoming.attributes===prior.attributes && incoming.securitySha256===prior.securitySha256,
          "Unexpected staged control or file protection.");
      }
      await bridge.request("verify");
      if(!rebound)rebindTransactionStore(options(next),{previousRoot:old,expectedDigest});
      for(const c of controls){
        const live=await inspect(c.path);
        if(live?.sha256===c.incoming.sha256)continue;
        if(live)await move(c.path,c.saved,c.prior.sha256);
        await move(c.staged,c.path,c.incoming.sha256);
        requireThat((await inspect(c.path))?.sha256===c.incoming.sha256,"Control publication mismatch.");
      }

      const final=readTransactionBinding(options(next));
      requireThat(!final.pendingTransactionIds.length && digestInstallationState(final.installation)===digestInstallationState(after)
        && (await inspect(target))?.sha256===replacement.sha256,"Recheck the original rename intent.");
    }
    await bridge.request("verify");
    process.stdout.write(JSON.stringify({status:apply?"renamed":"reviewed",reviewDigest,projectId,checkoutId,rootIdentity:bound.rootIdentity,
      installedPin:installedHelperIdentity(after).installedHelperPinDigest,previousManifest:original.sha256,manifest:replacement.sha256,revision:before.revision})+"\n");
    return 0;
  }finally{await bridge.close();}
}
