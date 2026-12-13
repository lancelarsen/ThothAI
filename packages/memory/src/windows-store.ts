import { randomUUID } from "node:crypto";
import { opendir } from "node:fs/promises";
import { join } from "node:path";
import { canonicalProjectRoot, resolveArtifactPath } from "../../filesystem/src/project-files.js";
import { WindowsBridge } from "../../filesystem/src/windows-bridge.js";
import { contentOf } from "../../contracts/src/reconciliation.js";
import { openTransactionStore, type TransactionStore } from "../../transactions/src/store.js";
import type { LearningRequest } from "../../contracts/src/learning.js";
import { lifecyclePath,lifecycleCapturePath,lifecycleReceiptPath,type LifecycleRequestV1 } from "../../contracts/src/learning-lifecycle.js";
import { openRemovalSession } from "./removal-session.js";
import { assertLearningAllowed,assertNoPendingRemoval,type RemovalGuard } from "./removal-guard.js";

interface Snapshot {identity:string;sha256:string;contentBase64:string;securitySha256:string;attributes:number}
interface Binding {projectRoot:string;rootIdentity:string;storageRoot:string;storageRootIdentity:string;vaultCreated:boolean;parentGuard:boolean}
export interface LearningPublisher {
  root:string;
  guard:RemovalGuard;
  read(path:string):Promise<Buffer|null>;
  publish(path:string,bytes:Buffer,beforeMove?:()=>Promise<void>):Promise<void>;
  verify():Promise<void>;
  close():Promise<void>;
  retainedStaging:{directories:string[];otherOccupants:string[];coverage:"complete"|"truncated";payloadInventory:"not-scanned"};
}
export type LearningCheckpoint=(name:string,path:string)=>Promise<void>;

/** A narrow append-only adapter. The installation ledger is read for binding only. */
export function openLearningPublisher(projectRoot:string,storageRoot:string,request:LearningRequest,checkpoint?:LearningCheckpoint):Promise<LearningPublisher>{
  return openPublisher(projectRoot,storageRoot,request,new Set([`.thoth/memory/operations/${request.operationId}.json`,`.thoth/memory/captures/${request.recordId}.json`,`.thoth/memory/lessons/${request.role}/${request.recordId}.md`]),`.thoth/local/transactions/learning-${request.operationId}`,checkpoint,guard=>assertLearningAllowed(guard,request));
}
export function openLifecyclePublisher(projectRoot:string,storageRoot:string,request:LifecycleRequestV1,checkpoint?:LearningCheckpoint):Promise<LearningPublisher>{
  return openPublisher(projectRoot,storageRoot,request,new Set([lifecyclePath(request.target.role,request.eventId),lifecycleCapturePath(request.target.role,request.eventId),lifecycleReceiptPath(request.target.role,request.operationId)]),`.thoth/local/transactions/lifecycle/${request.target.role}/${request.operationId}`,checkpoint,guard=>{assertNoPendingRemoval(guard);if(guard.suppressedLifecycle(request.target.role,request.operationId,request.target)||request.sources.some(ref=>guard.suppressedPath(ref.path)||guard.suppressedContent(ref.sha256)))throw new Error("Lifecycle request references explicitly removed content.");});
}
async function openPublisher(projectRoot:string,storageRoot:string,request:LearningRequest|LifecycleRequestV1,allowed:Set<string>,operationBase:string,checkpoint:LearningCheckpoint|undefined,admit:(guard:RemovalGuard)=>void):Promise<LearningPublisher>{
  const session=await openRemovalSession(projectRoot,storageRoot,request),{root,bridge,guard}=session;
  try{
    admit(guard);
    const receiptPath="target" in request?lifecycleReceiptPath(request.target.role,request.operationId):`.thoth/memory/operations/${request.operationId}.json`;
    let continuingReceipt=false;
    const retainedStaging:LearningPublisher["retainedStaging"]={directories:[],otherOccupants:[],coverage:"complete",payloadInventory:"not-scanned"};
    // Enumeration is diagnostic and bounded. Native publication independently pins parents.
    try{
      await resolveArtifactPath(root,`${operationBase}/probe`,{allowMissingLeaf:true});
      const directory=await opendir(join(root,operationBase));let count=0;
      for await(const entry of directory){
        if(++count>30){retainedStaging.coverage="truncated";break;}
        (entry.isDirectory()?retainedStaging.directories:retainedStaging.otherOccupants).push(`${operationBase}/${entry.name}`);
      }
    }catch(error){if(!["missing-parent","ENOENT"].includes((error as {code?:string}).code??""))throw error;}
    const read=async(path:string):Promise<Buffer|null>=>{
      const result=await bridge.request<Snapshot|null>("inspect",{path});
      if(!result)return null;
      const bytes=Buffer.from(result.contentBase64,"base64");if(contentOf(bytes).sha256!==result.sha256)throw new Error("Native read hash mismatch.");return bytes;
    };
    return {root,guard,retainedStaging,read,
      async publish(path,bytes,beforeMove){
        admit(await session.refreshGuard());
        if(!allowed.has(path))throw new Error("Curated publisher refuses an unowned destination.");
        const existing=await read(path);
        if(existing){
          if(!existing.equals(bytes))throw new Error(`Immutable destination conflict: ${path}`);
          if(path===receiptPath)continuingReceipt=true;
          return;
        }
        if(!continuingReceipt)await bridge.requireLocalProtection();
        if(retainedStaging.coverage!=="complete"||retainedStaging.directories.length+retainedStaging.otherOccupants.length>=30)throw new Error("Learning attempt limit reached; retained staging needs explicit review before new publication.");
        await bridge.request("ensureDirectory",{path:path.slice(0,path.lastIndexOf("/"))});
        const stagedPath=`${operationBase}/${randomUUID()}/replacement`;
        const staged=await bridge.request<Snapshot>("stage",{path:stagedPath,contentBase64:bytes.toString("base64"),metadataTarget:path});
        retainedStaging.directories.push(stagedPath.slice(0,stagedPath.lastIndexOf("/")));
        if(staged.sha256!==contentOf(bytes).sha256||staged.contentBase64!==bytes.toString("base64"))throw new Error("Staging bytes differ.");
        await checkpoint?.("staged",path);
        await beforeMove?.();
        const moved=await bridge.request<Snapshot>("move",{source:stagedPath,destination:path,identity:staged.identity,sha256:staged.sha256,securitySha256:staged.securitySha256,attributes:staged.attributes});
        if(JSON.stringify(moved)!==JSON.stringify(staged))throw new Error("Published object metadata differs from staged object.");
        await checkpoint?.("published",path);
        const final=await bridge.request<Snapshot|null>("inspect",{path});
        if(JSON.stringify(final)!==JSON.stringify(staged))throw new Error("Publication read-back mismatch.");
      },
      verify:session.verify,
      close:session.close,
    };
  }catch(error){await session.close();throw error;}
}
