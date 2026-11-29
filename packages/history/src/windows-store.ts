import { canonicalProjectRoot } from "../../filesystem/src/project-files.js";
import { NativeBridge } from "../../filesystem/src/native-bridge.js";
import { createNativeBridge } from "../../filesystem/src/platform-bridge.js";
import { readTransactionBinding } from "../../transactions/src/store.js";
import type { InstallationState } from "../../contracts/src/installation.js";
import { contentOf } from "../../contracts/src/reconciliation.js";
import { HISTORY_BOUNDS,historyAssert,historyJson,parseHistoryJson } from "../../contracts/src/history.js";

interface NativeSnapshot {identity:string;sha256:string;contentBase64:string;securitySha256:string;attributes:number}
export interface ArchiveNativeBinding {storageRoot:string;storageRootIdentity:string;vaultIdentity:string;parentGuard:boolean}
export type HistoryCheckpoint=(name:"staged"|"published",file:string)=>Promise<void>;
export async function openHistoryStore(storageRoot:string,options:{projectRoot?:string;projectId:string;checkoutId?:string;initialize?:boolean;checkpoint?:HistoryCheckpoint;assertInstallation?:(value:InstallationState)=>void}){
  const container=await canonicalProjectRoot(storageRoot),bridge=await createNativeBridge();let native:ArchiveNativeBinding,rootIdentity:string|null=null,verifyInstallation:(()=>void)|undefined;
  try{
    if(options.projectRoot){
      const root=await canonicalProjectRoot(options.projectRoot);
      const workspace=await bridge.request<{projectRoot:string;storageRoot:string;rootIdentity:string;storageRootIdentity:string;parentGuard:boolean;vaultCreated:boolean}>("init",{projectRoot:root,storageRoot:container,parentPid:process.pid,creationPolicy:"existing-only"});
      historyAssert(workspace.parentGuard&&!workspace.vaultCreated,"History import requires an existing held workspace.");rootIdentity=workspace.rootIdentity;
      const binding={canonicalProjectRoot:root,rootIdentity:workspace.rootIdentity,storageRootIdentity:workspace.storageRootIdentity,projectId:options.projectId,checkoutId:options.checkoutId!};
      const view=readTransactionBinding({storageRoot:workspace.storageRoot,binding,assertLease:()=>bridge.assertAlive()});historyAssert(view.pendingTransactionIds.length===0,"Pending installation work blocks history import.");
      options.assertInstallation?.(view.installation);
      verifyInstallation=()=>{const after=readTransactionBinding({storageRoot:workspace.storageRoot,binding,assertLease:()=>bridge.assertAlive()});historyAssert(JSON.stringify(after)===JSON.stringify(view),"Installation state changed during history import.");};
      native=await bridge.request<ArchiveNativeBinding>("historyOpen",{initialize:options.initialize===true});
    }else native=await bridge.request<ArchiveNativeBinding>("historyInit",{storageRoot:container,parentPid:process.pid});
    historyAssert(native.parentGuard&&native.storageRoot===container,"Archive native storage binding differs.");
    const read=async(name:string):Promise<Buffer|null>=>{const value=await bridge.request<NativeSnapshot|null>("historyRead",{name});if(!value)return null;const bytes=Buffer.from(value.contentBase64,"base64");historyAssert(bytes.length<=HISTORY_BOUNDS.segmentBytes&&contentOf(bytes).sha256===value.sha256,"Archive native readback differs.");return bytes;};
    const catalog=async()=>{
      const value=await bridge.request<{names:string[];retainedStages:string[];capacity:number}>("historyList");historyAssert(value.capacity===HISTORY_BOUNDS.catalog&&value.names.length+value.retainedStages.length+1<=value.capacity,"Unsupported archive catalog bound.");
      const files=new Map<string,Buffer>();let total=0;
      for(const name of [...value.names,...value.retainedStages]){const bytes=await read(name);historyAssert(bytes,"Archive inventory occupant disappeared.");total+=bytes.length;historyAssert(total<=HISTORY_BOUNDS.catalogBytes,"Archive aggregate inventory bound exceeded; existing data was preserved.");files.set(name,bytes);}
      return {...value,files,totalBytes:total};
    };
    const publish=async(name:string,value:unknown)=>{
      const bytes=historyJson(value);historyAssert(bytes.length<=HISTORY_BOUNDS.segmentBytes,"Archive object exceeds 512 KiB.");const existing=await read(name);
      if(existing){historyAssert(existing.equals(bytes),"Immutable archive destination conflicts with this import.");return;}
      const staged=await bridge.request<{path:string;snapshot:NativeSnapshot}>("historyStage",{name,contentBase64:bytes.toString("base64")});historyAssert(staged.snapshot.sha256===contentOf(bytes).sha256,"Archive staging readback differs.");
      await options.checkpoint?.("staged",name);await bridge.request("historyCommit",{name,digest:staged.snapshot.sha256,path:staged.path});await options.checkpoint?.("published",name);
      historyAssert((await read(name))?.equals(bytes),"Archive publication was not confirmed.");
    };
    return {container,native,rootIdentity,read,catalog,publish,async verify(){await bridge.request("verify");verifyInstallation?.();},async close(){await bridge.close();}};
  }catch(error){await bridge.close();throw error;}
}
export type HistoryStore=Awaited<ReturnType<typeof openHistoryStore>>;
export const parseStored=(bytes:Buffer)=>parseHistoryJson(bytes);
