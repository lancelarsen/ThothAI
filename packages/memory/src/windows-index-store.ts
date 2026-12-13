import { isNativeIdentity } from "../../contracts/src/native-identity.js";
import { randomUUID } from "node:crypto";
import { opendir } from "node:fs/promises";
import { join } from "node:path";
import { canonicalProjectRoot, resolveArtifactPath } from "../../filesystem/src/project-files.js";
import { NativeBridge } from "../../filesystem/src/native-bridge.js";
import { openTransactionStore, type TransactionStore } from "../../transactions/src/store.js";
import { contentOf } from "../../contracts/src/reconciliation.js";
import { INDEX_BOUNDS,indexAssert,indexPath,indexJson,parseIndexJson,type IndexRequest,type IndexKey } from "../../contracts/src/learning-index.js";
import { STORED_AGENT_ROLES } from "../../contracts/src/index.js";
import { openRemovalSession,type RemovalSession } from "./removal-session.js";
import { assertNoPendingRemoval } from "./removal-guard.js";

export interface IndexObservation {identity:string;sha256:string;securitySha256:string;attributes:number}
export interface IndexSnapshot extends IndexObservation {contentBase64:string}
export interface IndexBinding {projectRoot:string;rootIdentity:string;storageRoot:string;storageRootIdentity:string;vaultCreated:boolean;parentGuard:boolean}
export type IndexCheckpoint=(name:string,key:string)=>Promise<void>;
export const observation=(value:IndexSnapshot|null):IndexObservation|null=>value?{identity:value.identity,sha256:value.sha256,securitySha256:value.securitySha256,attributes:value.attributes}:null;
export function checkObservation(value:unknown):asserts value is IndexObservation|null{
  if(value===null)return;const v=value as IndexObservation;indexAssert(!!v&&Object.keys(v).sort().join(",")==="attributes,identity,securitySha256,sha256"&&isNativeIdentity(v.identity)&&typeof v.sha256==="string"&&v.sha256.length===64&&/^[a-f0-9]{64}$/.test(v.sha256)&&typeof v.securitySha256==="string"&&v.securitySha256.length===64&&/^[a-f0-9]{64}$/.test(v.securitySha256)&&Number.isSafeInteger(v.attributes)&&v.attributes>=0,"Invalid native index observation.");
}
export async function openIndexStore(projectRoot:string,storageRoot:string,request:IndexRequest,checkpoint?:IndexCheckpoint,borrowed?:RemovalSession,removalOperation?:string){
  const session=borrowed??await openRemovalSession(projectRoot,storageRoot,request),{root,container,bridge,guard}=session;
  const base=`.thoth/local/learning-indexes/${request.operationId}`,slots=`.thoth/local/transactions/learning-index-${request.operationId}`,retained:string[]=[];
  try{
    const binding=session.native;assertNoPendingRemoval(guard,removalOperation);
    const snapshot=async(path:string):Promise<IndexSnapshot|null>=>{const value=await bridge.request<IndexSnapshot|null>("inspect",{path});if(value){checkObservation(observation(value));indexAssert(contentOf(Buffer.from(value.contentBase64,"base64")).sha256===value.sha256,"Native content mismatch.");}return value;};
    const read=async(path:string)=>{const value=await snapshot(path);return value?Buffer.from(value.contentBase64,"base64"):null;};
    const rawCatalog=()=>bridge.request<{keys:string[];retainedStages:string[];capacity:number}>("indexAnchorList");
    const anchor=async(key:string):Promise<string|null>=>{const value=await bridge.request<IndexSnapshot|null>("indexAnchorRead",{key});return value?(parseIndexJson(Buffer.from(value.contentBase64,"base64")) as {digest:string}).digest:null;};
    const catalog=async()=>{
      const current=await rawCatalog(),covered=guard.checkpoint?.coveredAnchors??[];
      for(const entry of covered)indexAssert(current.keys.includes(entry.key)&&await anchor(entry.key)===entry.digest,"Covered private index anchor is missing or changed.");
      const retired=new Set(covered.map(entry=>entry.key));return {...current,keys:current.keys.filter(key=>!retired.has(key))};
    };
    const issue=async(key:string,digest:string)=>{
      const previous=await anchor(key);if(previous){indexAssert(previous===digest,"Private anchor binds different issued content.");return;}
      const staged=await bridge.request<{path:string;snapshot:IndexSnapshot}>("indexAnchorStage",{key,digest});
      await checkpoint?.("anchor-staged",key);await bridge.request("indexAnchorCommit",{key,digest,path:staged.path});await checkpoint?.("anchor-published",key);indexAssert(await anchor(key)===digest,"Private anchor readback failed.");
    };
    const allowedTarget=new Set(["LEARNINGS.md",...STORED_AGENT_ROLES.map(role=>indexPath(role))]);
    // Rebuilding from an issued manifest or a pending removal must still be recoverable.
    let admitted=!!removalOperation&&guard.pending.includes(removalOperation);
    const admitStaging=async()=>{
      if(admitted)return;
      if(!await anchor(`op.${request.operationId}`))await bridge.requireLocalProtection();
      admitted=true;
    };
    const safeData=(path:string)=>path.startsWith(`${base}/`)||STORED_AGENT_ROLES.concat("shared" as never).some(key=>path===`.thoth/memory/index-state/${key}/${request.operationId}.json`);
    let attempts=0;
    try{await resolveArtifactPath(root,`${slots}/attempts/probe`,{allowMissingLeaf:true});for await(const entry of await opendir(join(root,`${slots}/attempts`))){if(++attempts>128)throw new Error("Index staging retention limit exceeded.");retained.push(`${slots}/attempts/${entry.name}`);}}catch(error){if(!["missing-parent","ENOENT"].includes((error as {code?:string}).code??""))throw error;}
    const stage=async(bytes:Buffer,target:string)=>{
      await admitStaging();
      indexAssert(attempts++<128,"Index staging attempt limit reached; explicit retained-copy review required.");if(target.includes("/"))await bridge.request("ensureDirectory",{path:target.slice(0,target.lastIndexOf("/"))});
      const directory=`${slots}/attempts/${randomUUID()}`,path=`${directory}/replacement`;const value=await bridge.request<IndexSnapshot>("stage",{path,contentBase64:bytes.toString("base64"),metadataTarget:target});checkObservation(observation(value));indexAssert(value.sha256===contentOf(bytes).sha256,"Index stage mismatch.");retained.push(directory);return {path,snapshot:value};
    };
    const move=async(source:string,destination:string,expected:IndexObservation)=>{
      indexAssert((source.startsWith(`${slots}/`)||allowedTarget.has(source))&&(destination.startsWith(`${slots}/`)||allowedTarget.has(destination)),"Index move escaped its derived destination set.");
      if(destination.includes("/"))await bridge.request("ensureDirectory",{path:destination.slice(0,destination.lastIndexOf("/"))});return bridge.request<IndexSnapshot>("move",{source,destination,...expected});
    };
    const persist=async(path:string,value:unknown)=>{
      indexAssert(safeData(path),"Index metadata destination is outside this operation.");const bytes=indexJson(value);indexAssert(bytes.length<=INDEX_BOUNDS.receiptBytes,"Index metadata exceeds native bound.");const previous=await read(path);
      if(!previous||path===`${base}/request.json`)await admitStaging();
      if(previous){indexAssert(previous.equals(bytes),"Immutable index metadata conflict.");return;}
      const token=contentOf(Buffer.concat([Buffer.from(path+"\0"),bytes])).sha256,directory=`${slots}/attempts/${token}`,stagedPath=`${directory}/replacement`;
      if(!retained.includes(directory)){indexAssert(attempts++<INDEX_BOUNDS.attempts,"Index receipt attempt capacity reached; retained state requires explicit review.");retained.push(directory);}
      if(path.includes("/"))await bridge.request("ensureDirectory",{path:path.slice(0,path.lastIndexOf("/"))});
      const staged=await bridge.request<IndexSnapshot>("indexReceiptStage",{path:stagedPath,contentBase64:bytes.toString("base64"),metadataTarget:path});checkObservation(observation(staged));indexAssert(staged.sha256===contentOf(bytes).sha256,"Index receipt stage mismatch.");
      await checkpoint?.("receipt-staged",path);await bridge.request("move",{source:stagedPath,destination:path,...observation(staged)!});indexAssert((await read(path))?.equals(bytes),"Index metadata readback failed.");
    };
    return {root,container,base,slots,binding,guard,read,snapshot,catalog,rawCatalog,anchor,issue,stage,move,persist,retained,
      async anchored(path:string,key:string,value:unknown){await persist(path,value);await issue(key,contentOf(indexJson(value)).sha256);},
      async readAnchored(path:string,key:string){const digest=await anchor(key);const bytes=await read(path);if(!digest)return null;indexAssert(bytes!==null&&contentOf(bytes).sha256===digest,"Issued index metadata is missing or changed.");return parseIndexJson(bytes);},
      verify:session.verify,
      async reserve(){const current=await rawCatalog();indexAssert(current.keys.length+current.retainedStages.length+192<=current.capacity&&attempts+16<128,"Insufficient reserved capacity for index recovery.");},
      async close(){if(!borrowed)await session.close();},
    };
  }catch(error){if(!borrowed)await session.close();throw error;}
}
export type IndexStore=Awaited<ReturnType<typeof openIndexStore>>;
