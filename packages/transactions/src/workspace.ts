import { isNativeIdentity } from "../../contracts/src/native-identity.js";
import { randomUUID } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import { type InstallationState } from "../../contracts/src/installation.js";
import { digestRecord, validateReconciliationRequest, type FileContent } from "../../contracts/src/reconciliation.js";
import { canonicalProjectRoot } from "../../filesystem/src/project-files.js";
import { NativeBridge } from "../../filesystem/src/native-bridge.js";
import { createNativeBridge } from "../../filesystem/src/platform-bridge.js";
import { TransactionConflict, type MutationEdge, type MutationIntent, type MutationPosition, type MutationSlots, type ObservedFile, type TransactionRecord, type TransactionWorkspace } from "./index.js";
import { type TransactionStore } from "./store.js";

export interface WorkspaceOptions {
  projectRoot:string;
  /** Existing explicit trusted container outside the checkout; its private vault is created once. */
  storageRoot:string;
  /** Reopening must not recreate missing controls or private installation state. */
  creationPolicy?:"initialize"|"existing-only";
  projectId?:string;
  checkoutId?:string;
  checkpoint?:(name:string,detail?:unknown)=>Promise<void>;
}
export interface Workspace extends TransactionWorkspace {
  close():Promise<void>;
  publicationHistory():Promise<{accepted:InstallationState[];ambiguous:InstallationState[]}>;
  /** Diagnostic access to a single native control, never a general artifact path. */
  inspectLocalIgnore():Promise<ObservedFile>;
}
interface NativeSnapshot {identity:string;sha256:string;contentBase64:string;securitySha256:string;attributes:number}
interface NativeBinding {projectRoot:string;rootIdentity:string;storageRoot:string;storageRootIdentity:string;vaultCreated:boolean;parentGuard:boolean}
const empty=():ObservedFile=>({content:null,identity:null});
const same=(a:unknown,b:unknown):boolean=>digestRecord(a)===digestRecord(b);
function fail(code:string,message:string):never {throw new TransactionConflict(code,message);}
const idPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function identifier(id:string):void {if(typeof id!=="string"||!idPattern.test(id))fail("invalid-id","Expected a bounded opaque identifier.");}
function within(parent:string,child:string):boolean {
  const path=relative(parent,child);return path===""||(!isAbsolute(path)&&path!==".."&&!path.startsWith(`..${sep}`));
}
function artifact(path:string,before:FileContent|null=null,after:FileContent|null=null):void {
  const valid=validateReconciliationRequest({schemaVersion:1,recordType:"reconciliation-request",projectId:"workspace",checkoutId:"workspace",taskId:"workspace",fromVersion:null,toVersion:"workspace",artifacts:[{path,ownership:"managed",baseline:before,incoming:after}]});
  if(!valid.valid)fail("invalid-artifact","Artifact path or exact content is invalid.");
}
function observed(value:NativeSnapshot|null):ObservedFile {
  if(value===null)return empty();
  if(!value||!isNativeIdentity(value.identity)||!Number.isSafeInteger(value.attributes)||value.attributes<0||! /^[a-f0-9]{64}$/.test(value.securitySha256))fail("native-observation","Native file identity or metadata is invalid.");
  const content={sha256:value.sha256,contentBase64:value.contentBase64};artifact("observation",content);
  return {content,identity:`${value.identity}|${value.securitySha256}|${value.attributes}`};
}
function slotsFor(intent:MutationIntent,position:MutationPosition):MutationSlots {
  if(position==="before")return {target:intent.before,originalSlot:empty(),replacementSlot:intent.after};
  if(position==="gap")return {target:empty(),originalSlot:intent.before,replacementSlot:intent.after};
  return {target:intent.after,originalSlot:intent.before,replacementSlot:empty()};
}
const edges:Record<MutationEdge,{from:MutationPosition;to:MutationPosition;direction:"forward"|"rollback";source:keyof MutationSlots;destination:keyof MutationSlots}>={
  "retain-original":{from:"before",to:"gap",direction:"forward",source:"target",destination:"originalSlot"},
  "publish-replacement":{from:"gap",to:"after",direction:"forward",source:"replacementSlot",destination:"target"},
  "retain-replacement":{from:"after",to:"gap",direction:"rollback",source:"target",destination:"replacementSlot"},
  "restore-original":{from:"gap",to:"before",direction:"rollback",source:"originalSlot",destination:"target"},
};

/** Physical adapter for explicit setup and recovery; no project is selected implicitly. */
export async function openWorkspace(options:WorkspaceOptions):Promise<Workspace> {
  options={...options};
  const creationPolicy=options.creationPolicy===undefined?"initialize":options.creationPolicy;
  if(creationPolicy!=="initialize"&&creationPolicy!=="existing-only")fail("invalid-creation-policy","Choose initialize or existing-only workspace opening.");
  if(!["win32","darwin","linux"].includes(process.platform))fail("unsupported-platform","The physical workspace requires Windows, macOS, or Linux.");
  if(options.projectId!==undefined)identifier(options.projectId);
  if(options.checkoutId!==undefined)identifier(options.checkoutId);
  const projectRoot=await canonicalProjectRoot(options.projectRoot),container=await canonicalProjectRoot(options.storageRoot);
  if(within(projectRoot,container)||within(container,projectRoot))fail("storage-overlap","Select a storage container outside and separate from the checkout.");
  const bridge=await createNativeBridge();let store:TransactionStore|undefined,closed=false,active=false;
  const assertLease=():void=>{if(closed)fail("workspace-closed","The physical workspace is closed.");bridge.assertAlive();};
  const assertOperation=():TransactionStore=>{assertLease();if(!active||!store)fail("lock-required","Workspace methods require withExclusiveLock.");return store;};
  const checkpoint=async(name:string,detail?:unknown):Promise<void>=>{if(options.checkpoint)await options.checkpoint(name,structuredClone(detail));};
  try {
    const bound=await bridge.request<NativeBinding>("init",{projectRoot,storageRoot:container,parentPid:process.pid,creationPolicy});
    if(bound.projectRoot!==projectRoot||typeof bound.rootIdentity!=="string"||typeof bound.storageRootIdentity!=="string"||typeof bound.storageRoot!=="string"||typeof bound.vaultCreated!=="boolean"||bound.parentGuard!==true)fail("native-binding","Native workspace returned an invalid root binding or parent lock guard.");
    if(creationPolicy==="existing-only"&&bound.vaultCreated)fail("unexpected-initialization","Existing-only opening cannot create a private vault.");
    const initial:InstallationState|undefined=bound.vaultCreated?{schemaVersion:1,recordType:"installation-state",projectId:options.projectId??randomUUID(),checkoutId:options.checkoutId??randomUUID(),canonicalProjectRoot:projectRoot,rootIdentity:bound.rootIdentity,revision:0,lastTransactionId:null,installedVersion:null,artifacts:[]}:undefined;
    const {openTransactionStore}=await import("./store.js");
    store=openTransactionStore({storageRoot:bound.storageRoot,binding:{canonicalProjectRoot:projectRoot,rootIdentity:bound.rootIdentity,storageRootIdentity:bound.storageRootIdentity,...(options.projectId===undefined?{}:{projectId:options.projectId}),...(options.checkoutId===undefined?{}:{checkoutId:options.checkoutId})},assertLease,...(initial?{initialInstallation:initial}:{})});
    const inspectNative=async(path:string):Promise<ObservedFile>=>observed(await bridge.request<NativeSnapshot|null>("inspect",{path}));
    const issued=(intent:MutationIntent):{transactionId:string;paths:Record<keyof MutationSlots,string>}=>{
      const stored=assertOperation().loadMutation(intent.token);
      if(!same(stored.intent,intent))fail("unknown-intent","Mutation must exactly match the private store's staging record.");
      identifier(stored.transactionId);identifier(intent.token);artifact(intent.path);
      const base=`.thoth/local/transactions/${stored.transactionId}/${intent.token}`;
      return {transactionId:stored.transactionId,paths:{target:intent.path,originalSlot:`${base}/original`,replacementSlot:`${base}/replacement`}};
    };
    const inspectSlots=async(intent:MutationIntent):Promise<MutationSlots>=>{
      const {paths}=issued(intent);
      return {target:await inspectNative(paths.target),originalSlot:await inspectNative(paths.originalSlot),replacementSlot:await inspectNative(paths.replacementSlot)};
    };
    const workspace:Workspace={
      canonicalProjectRoot:projectRoot,rootIdentity:bound.rootIdentity,
      async withExclusiveLock<T>(operation:()=>Promise<T>):Promise<T> {
        assertLease();if(active)fail("workspace-busy","The workspace already has an active operation.");
        active=true;
        try {await bridge.request("verify");const result=await operation();await bridge.request("verify");return result;}
        finally {active=false;}
      },
      async readInstallation(){return assertOperation().readInstallation();},
      async publicationHistory(){return assertOperation().publicationHistory();},
      async pendingTransactions(){return assertOperation().pendingTransactions();},
      async inspect(path){assertOperation();artifact(path);return inspectNative(path);},
      async inspectLocalIgnore(){assertOperation();return inspectNative(".thoth/local/.gitignore");},
      async prepareMutation(transactionId,path,before,after){
        before=structuredClone(before);after=structuredClone(after);
        const current=assertOperation();identifier(transactionId);artifact(path,before.content,after);
        if(!same(await inspectNative(path),before))fail("stale-input","The target changed before staging.");
        const token=randomUUID(),base=`.thoth/local/transactions/${transactionId}/${token}`;
        await checkpoint("stage.before",{transactionId,path});
        // Even a removal will retain the original locally. Recovery uses issued slots separately.
        await bridge.requireLocalProtection();
        // Only a staged write needs destination parents. These held directories
        // are deliberately retained after failure or rollback, never deleted.
        const slash=path.lastIndexOf("/");
        if(after!==null&&slash>=0)await bridge.request("ensureDirectory",{path:path.slice(0,slash)});
        await bridge.request("ensureDirectory",{path:base});
        const staged=after===null?empty():observed(await bridge.request<NativeSnapshot>("stage",{path:`${base}/replacement`,contentBase64:after.contentBase64,metadataTarget:path}));
        if(!same(staged.content,after)||!same(await inspectNative(path),before))fail("stale-input","Staging changed bytes or the target no longer matches preparation.");
        const intent:MutationIntent={path,before:structuredClone(before),after:staged,token};
        current.registerMutation(transactionId,intent);
        await checkpoint("stage.after",{transactionId,path});return structuredClone(intent);
      },
      async inspectMutation(intent){assertOperation();return inspectSlots(structuredClone(intent));},
      async moveMutation(intent,edge){
        intent=structuredClone(intent);
        const current=assertOperation(),{transactionId,paths}=issued(intent),spec=edges[edge];
        if(!spec)fail("invalid-edge","Unknown native mutation edge.");
        const record=current.loadTransaction(transactionId),progress=record.progress.find(item=>item.path===intent.path);
        if(record.phase!=="running"||record.direction!==spec.direction||progress?.pending!==edge||progress.position!==spec.from||!record.core.mutations.some(item=>same(item,intent)))fail("unprepared-edge","Native move requires its exact durable pending edge and direction.");
        await checkpoint("move.before",{transactionId,path:intent.path,edge});
        if(!same(await inspectSlots(intent),slotsFor(intent,spec.from)))fail("slot-conflict","Native move slots no longer match the recorded objects.");
        const source=slotsFor(intent,spec.from)[spec.source];
        if(!source.content||!source.identity)fail("absent-source","An absent object uses a journal-only transition.");
        const [identity,securitySha256,attributes]=source.identity.split("|");
        await bridge.request("move",{source:paths[spec.source],destination:paths[spec.destination],identity,sha256:source.content.sha256,securitySha256,attributes:Number(attributes)});
        if(!same(await inspectSlots(intent),slotsFor(intent,spec.to)))fail("slot-conflict","Native move outcome does not match the pending edge.");
        await checkpoint("move.after",{transactionId,path:intent.path,edge});
      },
      async saveTransaction(record:TransactionRecord){record=structuredClone(record);const current=assertOperation();await checkpoint("journal.before",{record});current.saveTransaction(record);await checkpoint("journal.after",{record});},
      async loadTransaction(id){return assertOperation().loadTransaction(id);},
      async commitInstallation(expected,state){state=structuredClone(state);const current=assertOperation();await checkpoint("state.before",{revision:state.revision});current.commitInstallation(expected,state);await checkpoint("state.after",{revision:state.revision});},
      async close(){
        if(closed)return;if(active)fail("workspace-busy","Finish the active workspace operation before closing it.");
        closed=true;try{store?.close();}finally{await bridge.close();}
      },
    };
    return workspace;
  } catch(error) {try{store?.close();}finally{await bridge.close();}throw error;}
}
