import assert from "node:assert/strict";
import { resolve } from "node:path";
import { contentOf, digestRecord, type ReconciliationRequest } from "../../contracts/src/reconciliation.js";
import { digestInstallationState, type InstallationState } from "../../contracts/src/installation.js";
import { reconcileArtifact, type ReconciliationPreview } from "../../reconcile/src/preview.js";
import { prepareUpdate, type MutationEdge, type MutationIntent, type MutationSlots, type ObservedFile, type TransactionRecord, type TransactionWorkspace } from "../src/index.js";

export const content = (text:string) => contentOf(Buffer.from(text));
export const clone = <T>(value:T):T => structuredClone(value);
export const same = (a:unknown,b:unknown) => digestRecord(a) === digestRecord(b);
export const absent = ():ObservedFile => ({content:null,identity:null});
interface DurableModel {
  state: InstallationState;
  files: Map<string,ObservedFile>;
  journals: Map<string,TransactionRecord>;
  stages: Map<string,MutationIntent>;
  retained: Map<string,{originalSlot:ObservedFile;replacementSlot:ObservedFile}>;
  events: string[];
  owner: symbol | null;
}

/** Fault-injection model with separate object slots, not physical filesystem evidence. */
export class ModelWorkspace implements TransactionWorkspace {
  canonicalProjectRoot:string;
  rootIdentity:string;
  fault:((point:string)=>void)|undefined;
  private held:symbol|null=null;
  constructor(readonly durable:DurableModel) {this.canonicalProjectRoot=durable.state.canonicalProjectRoot;this.rootIdentity=durable.state.rootIdentity;}
  restart():ModelWorkspace {return new ModelWorkspace({...this.durable,owner:null});}
  async withExclusiveLock<T>(operation:()=>Promise<T>):Promise<T> {
    if(this.durable.owner)throw new Error("busy");
    const owner=Symbol("owner");this.durable.owner=owner;this.held=owner;
    try{return await operation();}
    finally{if(this.durable.owner===owner)this.durable.owner=null;this.held=null;}
  }
  checkLease():void {if(!this.held||this.durable.owner!==this.held)throw new Error("lease-lost");}
  point(value:string):void {this.fault?.(value);}
  async readInstallation():Promise<unknown> {return clone(this.durable.state);}
  async pendingTransactions():Promise<string[]> {return [...this.durable.journals].filter(([,record])=>record.phase!=="complete").map(([id])=>id);}
  async inspect(path:string):Promise<ObservedFile> {return clone(this.durable.files.get(path)??absent());}
  async inspectMutation(intent:MutationIntent):Promise<MutationSlots> {
    const slots=this.durable.retained.get(intent.token);
    if(!slots)throw new Error("retained-storage-missing");
    return {target:await this.inspect(intent.path),...clone(slots)};
  }
  async prepareMutation(tx:string,path:string,before:ObservedFile,after:ObservedFile["content"]):Promise<MutationIntent> {
    this.checkLease();this.point(`stage.before:${path}`);this.checkLease();
    const token=`${tx}.${this.durable.stages.size}`;
    const intent={path,before:clone(before),after:{content:clone(after),identity:after===null?null:`staged:${token}`},token};
    this.durable.stages.set(token,clone(intent));
    this.durable.retained.set(token,{originalSlot:absent(),replacementSlot:clone(intent.after)});
    this.durable.events.push(`stage:${path}`);this.point(`stage.after:${path}`);return clone(intent);
  }
  async moveMutation(intent:MutationIntent,edge:MutationEdge):Promise<void> {
    this.checkLease();this.point(`move.before:${edge}:${intent.path}`);this.checkLease();
    assert.ok(same(intent,this.durable.stages.get(intent.token)),"Only the retained exact staged intent is usable.");
    const journal=[...this.durable.journals.values()].find(record=>record.core.mutations.some(item=>item.token===intent.token));
    assert.ok(journal,"The transaction journal must precede object movement.");
    assert.equal(journal.progress.find(item=>item.path===intent.path)?.pending,edge,"Every move needs its exact durable pending edge.");
    assert.equal(journal.direction,edge==="retain-original"||edge==="publish-replacement"?"forward":"rollback","A durable rollback request cannot authorize a new forward move.");
    const slots=await this.inspectMutation(intent);
    const expected:MutationSlots=edge==="retain-original"?{target:intent.before,originalSlot:absent(),replacementSlot:intent.after}
      :edge==="retain-replacement"?{target:intent.after,originalSlot:intent.before,replacementSlot:absent()}
      :{target:absent(),originalSlot:intent.before,replacementSlot:intent.after};
    if(!same(slots,expected))throw new Error("conditional-move-conflict");
    const [source,destination]:[keyof MutationSlots,keyof MutationSlots]=edge==="retain-original"?["target","originalSlot"]
      :edge==="publish-replacement"?["replacementSlot","target"]
      :edge==="retain-replacement"?["target","replacementSlot"]:["originalSlot","target"];
    assert.notEqual(slots[source].content,null,"Absent sources require journal-only transitions, not fake native moves.");
    assert.deepEqual(slots[destination],absent(),"Native moves must never replace an occupied destination.");
    slots[destination]=slots[source];slots[source]=absent();
    if(slots.target.content===null)this.durable.files.delete(intent.path);else this.durable.files.set(intent.path,clone(slots.target));
    this.durable.retained.set(intent.token,{originalSlot:clone(slots.originalSlot),replacementSlot:clone(slots.replacementSlot)});
    this.durable.events.push(`move:${edge}:${intent.path}`);this.point(`move.after:${edge}:${intent.path}`);
  }
  journalEvent(record:TransactionRecord):string {
    const previous=this.durable.journals.get(record.core.transactionId);
    if(previous&&previous.direction!==record.direction)return `direction:${record.direction}`;
    for(const current of record.progress) {
      const prior=previous?.progress.find(item=>item.path===current.path);
      if(current.pending&&prior?.pending!==current.pending)return `edge-intent:${current.pending}:${current.path}`;
      if(prior?.pending&&!current.pending)return `edge-${prior.position===current.position?"cancel":"ack"}:${prior.pending}:${current.path}`;
    }
    return record.phase;
  }
  async saveTransaction(record:TransactionRecord):Promise<void> {
    this.checkLease();const event=this.journalEvent(record);
    this.point(`journal.before:${event}`);this.checkLease();
    this.durable.journals.set(record.core.transactionId,clone(record));this.durable.events.push(`journal:${event}:${record.direction}`);
    this.point(`journal.after:${event}`);
  }
  async loadTransaction(id:string):Promise<unknown> {return clone(this.durable.journals.get(id));}
  async commitInstallation(expected:string,state:InstallationState):Promise<void> {
    this.checkLease();this.point("state.before");this.checkLease();
    if(digestInstallationState(this.durable.state)!==expected)throw new Error("state-cas-conflict");
    const receipt=this.durable.journals.get(state.lastTransactionId!)!;
    const forwardPublished=receipt.direction==='forward'||receipt.schemaVersion===3&&receipt.forwardPublished||receipt.schemaVersion===2&&same(this.durable.state,receipt.core.after);
    this.durable.journals.set(receipt.core.transactionId,{...receipt,schemaVersion:3,forwardPublished});
    this.durable.state=clone(state);this.durable.events.push(`state:${state.revision}`);this.point("state.after");
  }
}

export function model(checkout="one"):ModelWorkspace {
  const artifacts=[{path:"a.md",ownership:"managed" as const,baseline:content("a before")},{path:"b.md",ownership:"managed" as const,baseline:content("b before")},{path:"PROJECT.md",ownership:"project" as const,baseline:null}];
  const state:InstallationState={schemaVersion:1,recordType:"installation-state",projectId:"shared-project",checkoutId:checkout,canonicalProjectRoot:resolve(`work/transaction-models/${checkout}`),rootIdentity:`root:${checkout}`,revision:0,installedVersion:"v1",lastTransactionId:null,artifacts};
  return new ModelWorkspace({state,files:new Map([
    ["a.md",{content:content("a before"),identity:"original:a"}],
    ["b.md",{content:content("b before"),identity:"original:b"}],
    ["PROJECT.md",{content:content("project intent"),identity:"original:project"}],
    ["unrelated.txt",{content:content("user work"),identity:"unrelated"}],
  ]),journals:new Map(),stages:new Map(),retained:new Map(),events:[],owner:null});
}

export async function plan(workspace:ModelWorkspace,requestOverride?:ReconciliationRequest):Promise<ReconciliationPreview> {
  const state=workspace.durable.state;
  const request=requestOverride??{schemaVersion:1,recordType:"reconciliation-request",projectId:state.projectId,checkoutId:state.checkoutId,taskId:"update",fromVersion:state.installedVersion,toVersion:"v2",artifacts:state.artifacts.filter(a=>a.ownership==="managed").map(a=>({...a,incoming:content(`${a.path[0]} after`)}))};
  const artifacts=[];
  for(const artifact of request.artifacts)artifacts.push(await reconcileArtifact(artifact,(await workspace.inspect(artifact.path)).content,workspace.canonicalProjectRoot));
  const body={schemaVersion:request.schemaVersion,recordType:"reconciliation-preview" as const,projectRoot:workspace.canonicalProjectRoot,projectId:request.projectId,checkoutId:request.checkoutId,taskId:request.taskId,fromVersion:request.fromVersion,toVersion:request.toVersion,requestDigest:digestRecord(request),status:artifacts.some(a=>a.action==="blocked")?"needs-resolution" as const:"clean" as const,artifacts,limitations:["Test-model preview; not physical IO acceptance."]};
  return {...body,planDigest:digestRecord(body)};
}
export async function prepared(workspace:ModelWorkspace):Promise<string> {
  const result=await prepareUpdate(workspace,await plan(workspace));assert.equal(result.status,"prepared");
  if(result.status!=="prepared")throw new Error("No transaction");return result.transactionId;
}
export function failOnce(workspace:ModelWorkspace,point:string,occurrence=1):()=>void {
  let matches=0,used=false;
  workspace.fault=value=>{if(value===point&&++matches===occurrence&&!used){used=true;throw new Error(`crash:${point}`);}};
  return ()=>assert.ok(used,`Fault point must be reached: ${point}, occurrence ${occurrence}`);
}
export const moveEvents=(workspace:ModelWorkspace):string[]=>workspace.durable.events.filter(event=>event.startsWith("move:"));
