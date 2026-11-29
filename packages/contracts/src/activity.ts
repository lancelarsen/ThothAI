import {STORED_AGENT_ROLES,validateProjectRelativePath} from "./index.js";
import {historyAssert,historyKeys,historyText,historyTime,historyHash} from "./history.js";

export const ACTIVITY_BOUNDS=Object.freeze({requestBytes:1024*1024,sourceBytes:8*1024*1024,totalBytes:32*1024*1024,entries:4096,outputBytes:16*1024*1024,runs:32,events:256,relations:256,files:512});
export interface ActivityFileRef {root:"project"|"source";path:string;sha256:string}
export interface ActivityEvent {
  id:string;runId:string;kind:"message"|"started"|"change"|"verification"|"commit"|"gap";
  role:string|null;actualMode:"independent-agent"|"role-pass"|null;occurredAt:string|null;
  representation:"verbatim-fields"|"redacted-fields"|"selected-text"|"summary";
  source:ActivityFileRef;pointer:string|null;
}
export interface ActivityRequest {
  schemaVersion:1;recordType:"activity-request";projectId:string;taskId:string;
  runs:{id:string;source:ActivityFileRef}[];events:ActivityEvent[];
  relations:{id:string;from:string;to:string;kind:"addresses"|"verifies"|"included-in";source:ActivityFileRef;pointer:string|null}[];
  gaps:string[];
}
export interface ActivitySource {root:"project"|"source";path:string;sha256:string|null;locator:string;status:"matching"|"missing"|"stale"|"unverified"}
export interface ActivityEntry {id:string;runId:string;parentId:string|null;kind:string;role:string|null;actualMode:string|null;occurredAt:string|null;observedAt:string|null;representation:string;text:string;sources:ActivitySource[];gaps:string[]}
export interface ActivityRun {id:string;objective:string;mode:string;source:ActivitySource;entryIds:string[]}
export interface ActivityRelation {id:string;from:string;to:string;kind:"addresses"|"verifies"|"included-in";source:ActivitySource;status:"reported"|"evidence-unavailable"}
export interface ActivityReport {schemaVersion:1;recordType:"activity-report";projectId:string;taskId:string;observedAt:string;completionProven:false;runs:ActivityRun[];entries:ActivityEntry[];relations:ActivityRelation[];gaps:string[];limitations:string[]}

function id(value:unknown):asserts value is string {historyAssert(typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$(?![\s\S])/.test(value),"Invalid activity identity.");}
function list(value:unknown,max:number):asserts value is unknown[]{historyAssert(Array.isArray(value)&&value.length<=max,"Activity list exceeds bound.");}
function reference(value:unknown):void {historyKeys(value,["root","path","sha256"]);historyAssert(value.root==="project"||value.root==="source","Invalid activity source root.");historyAssert(validateProjectRelativePath(value.path).valid,"Invalid activity source path.");historyHash(value.sha256);}
function pointer(value:unknown):void {historyAssert(value===null||typeof value==="string"&&value.length<=1024&&(value===""||value.startsWith("/"))&&!/~(?![01])/u.test(value),"Invalid JSON pointer.");}
/** Only source selectors and reported relationships are accepted; message bodies come from observed files. */
export function requireActivityRequest(input:unknown):ActivityRequest {
  // Public boundary receives JSON, and the byte bound is checked before any source access.
  const encoded=JSON.stringify(input);historyAssert(typeof encoded==="string"&&Buffer.byteLength(encoded)<=ACTIVITY_BOUNDS.requestBytes,"Activity request exceeds bound.");
  const value:unknown=JSON.parse(encoded);historyKeys(value,["schemaVersion","recordType","projectId","taskId","runs","events","relations","gaps"]);
  historyAssert(value.schemaVersion===1&&value.recordType==="activity-request","Unsupported activity request.");id(value.projectId);id(value.taskId);
  list(value.runs,ACTIVITY_BOUNDS.runs);list(value.events,ACTIVITY_BOUNDS.events);list(value.relations,ACTIVITY_BOUNDS.relations);list(value.gaps,128);
  const runs=new Set<string>();
  for(const run of value.runs){historyKeys(run,["id","source"]);id(run.id);reference(run.source);historyAssert(!runs.has(run.id),"Duplicate activity run.");runs.add(run.id);}
  const events=new Set<string>();
  for(const event of value.events){
    historyKeys(event,["id","runId","kind","role","actualMode","occurredAt","representation","source","pointer"]);
    id(event.id);id(event.runId);historyAssert(runs.has(event.runId),"Unknown activity event run.");
    const key=`${event.runId}:${event.id}`;historyAssert(!events.has(key),"Duplicate activity event.");events.add(key);
    historyAssert(["message","started","change","verification","commit","gap"].includes(event.kind as string),"Invalid activity event kind.");
    historyAssert(event.role===null||STORED_AGENT_ROLES.includes(event.role as never),"Invalid activity role.");
    historyAssert([null,"independent-agent","role-pass"].includes(event.actualMode as never),"Invalid activity execution mode.");historyTime(event.occurredAt);
    historyAssert(["verbatim-fields","redacted-fields","selected-text","summary"].includes(event.representation as string),"Invalid activity representation.");reference(event.source);pointer(event.pointer);
  }
  const relations=new Set<string>();
  for(const relation of value.relations){historyKeys(relation,["id","from","to","kind","source","pointer"]);id(relation.id);historyAssert(!relations.has(relation.id),"Duplicate activity relationship.");relations.add(relation.id);
    for(const key of ["from","to"])historyAssert(typeof relation[key]==="string"&&/^[A-Za-z0-9:._-]{1,512}$(?![\s\S])/.test(relation[key] as string),"Invalid activity relationship endpoint.");
    historyAssert(["addresses","verifies","included-in"].includes(relation.kind as string),"Invalid activity relationship kind.");reference(relation.source);pointer(relation.pointer);
  }
  value.gaps.forEach(gap=>historyText(gap,2048));
  return value as unknown as ActivityRequest;
}

/** JSON pointer traversal never follows prototypes or invokes methods. */
export function selectActivityValue(input:unknown,pointer:string):unknown {
  let value=input;
  if(pointer==="")return value;
  for(const raw of pointer.slice(1).split("/")){
    const key=raw.replaceAll("~1","/").replaceAll("~0","~");
    historyAssert(value!==null&&typeof value==="object"&&Object.hasOwn(value,key),"Activity source selector is missing.");
    value=(value as Record<string,unknown>)[key];
  }
  return value;
}
