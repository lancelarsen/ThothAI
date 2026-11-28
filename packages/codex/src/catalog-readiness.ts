import { performance } from "node:perf_hooks";
import { assertDefaultInputBounds } from "../../contracts/src/default-baseline.js";
import { canonicalJson, digestRecord } from "../../contracts/src/reconciliation.js";

export interface CodexSkillEntry {name:string;path:string;enabled:boolean;scope:string}
function check(value:unknown,message:string):asserts value {if(!value)throw new TypeError(message);}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==="object"&&!Array.isArray(value);}
function text(value:unknown):value is string{return typeof value==="string"&&value.length>0&&value.length<=8192&&!/[\u0000-\u001f\u007f]/u.test(value);}

/** The exact material projection also used by host-review's final catalog digest. */
export function normalizeCodexSkillCatalog(input:unknown,root:string):CodexSkillEntry[]{
  check(record(input)&&Array.isArray(input.data)&&input.data.length===1,"Expected one requested working directory in the skill response.");
  const entry=input.data[0];check(record(entry)&&entry.cwd===root&&Array.isArray(entry.errors)&&entry.errors.length===0&&Array.isArray(entry.skills)&&entry.skills.length<=4096,"Skill catalog is incomplete or belongs to another working directory.");
  return entry.skills.map(item=>{
    check(record(item)&&text(item.name)&&text(item.path)&&typeof item.enabled==="boolean"&&["repo","user","system","admin"].includes(String(item.scope)),"Unsupported skill metadata.");
    return {name:item.name,path:item.path,enabled:item.enabled,scope:String(item.scope)};
  }).sort((a,b)=>canonicalJson(a).localeCompare(canonicalJson(b)));
}

export const CATALOG_SETTLING_POLICY=Object.freeze({sampleSpacingMs:500,minimumAgeMs:2000,minimumUnchangedMs:1000,minimumEqualSamples:3,deadlineMs:10000,maxSamples:21});
export interface CatalogReadinessClock {now():number;wait(ms:number):Promise<void>}
const clock:CatalogReadinessClock={now:()=>performance.now(),wait:ms=>new Promise(resolve=>setTimeout(resolve,ms))};
export interface CatalogReadinessObservation {
  status:"observed-stable";policyVersion:1;catalogDigest:string;samples:number;consecutiveEqualSamples:number;
  elapsedMs:number;unchangedMs:number;completeness:"unestablished";
}
export class CatalogReadinessError extends Error {
  constructor(readonly code:"catalog-settling-timeout"|"catalog-unavailable"|"catalog-invalid"|"catalog-clock-invalid"|"catalog-observation-bound",message:string){super(message);}
}
interface CatalogReader {request(method:"skills/list",params:Record<string,unknown>):Promise<unknown>}
const timeout=()=>new CatalogReadinessError("catalog-settling-timeout","Codex skill catalog settling exceeded its 10-second observation budget; no review was admitted.");
async function bounded<T>(pending:Promise<T>,remainingMs:number):Promise<T> {
  if(remainingMs<=0)throw timeout();
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([pending,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(timeout()),Math.ceil(remainingMs));})]);}
  finally{if(timer)clearTimeout(timer);}
}

/** Read-only startup heuristic, not a complete catalog or host readiness guarantee.
 * On failure the owning launcher must close its transport, including any timed-out request.
 * Timing/counts stay outside material transport identity and host-review digests. */
export async function settleCodexSkillCatalog(reader:CatalogReader,projectRoot:string,time:CatalogReadinessClock=clock):Promise<Readonly<CatalogReadinessObservation>> {
  const started=time.now();let lastTime=started,samples=0,equal=0,stableSince=started,lastDigest:string|null=null,nextSample=started,waits=0;
  if(!Number.isFinite(started))throw new CatalogReadinessError("catalog-clock-invalid","Catalog observation requires a finite monotonic clock.");
  const now=()=>{
    const value=time.now();if(!Number.isFinite(value)||value<lastTime)throw new CatalogReadinessError("catalog-clock-invalid","Catalog observation clock moved backward or became invalid.");
    lastTime=value;if(value-started>=CATALOG_SETTLING_POLICY.deadlineMs)throw timeout();return value;
  };
  while(samples<CATALOG_SETTLING_POLICY.maxSamples) {
    let current=now();
    if(current<nextSample) {
      if(++waits>CATALOG_SETTLING_POLICY.maxSamples*2)throw new CatalogReadinessError("catalog-clock-invalid","Catalog observation wait did not advance its clock.");
      await bounded(time.wait(Math.ceil(nextSample-current)),CATALOG_SETTLING_POLICY.deadlineMs-(current-started));
      now();continue;
    }
    let response:unknown;
    try{response=await bounded(Promise.resolve().then(()=>{now();return reader.request("skills/list",{cwds:[projectRoot],forceReload:true});}),CATALOG_SETTLING_POLICY.deadlineMs-(current-started));}
    catch(error){if(error instanceof CatalogReadinessError)throw error;throw new CatalogReadinessError("catalog-unavailable","Codex skill catalog refresh failed during startup observation; no review was admitted.");}
    current=now();let observed:string;
    try {
      assertDefaultInputBounds(response,8*1024*1024);const serialized=canonicalJson(response);
      check(Buffer.byteLength(serialized)<=8*1024*1024,"Catalog observation exceeds its byte bound.");
      observed=digestRecord(normalizeCodexSkillCatalog(JSON.parse(serialized),projectRoot));
    }catch{throw new CatalogReadinessError("catalog-invalid","Codex skill catalog was malformed, incomplete, or outside the selected project; no review was admitted.");}
    // Include local validation cost in the deadline; no late response may be accepted.
    current=now();samples++;
    if(observed!==lastDigest){lastDigest=observed;stableSince=current;equal=1;}else equal++;
    if(current-started>=CATALOG_SETTLING_POLICY.minimumAgeMs&&current-stableSince>=CATALOG_SETTLING_POLICY.minimumUnchangedMs&&equal>=CATALOG_SETTLING_POLICY.minimumEqualSamples) {
      return Object.freeze({status:"observed-stable",policyVersion:1,catalogDigest:observed,samples,consecutiveEqualSamples:equal,
        elapsedMs:current-started,unchangedMs:current-stableSince,completeness:"unestablished"});
    }
    nextSample=current+CATALOG_SETTLING_POLICY.sampleSpacingMs;
  }
  throw new CatalogReadinessError("catalog-observation-bound","Codex skill catalog did not settle within its bounded observations; no review was admitted.");
}
