import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { canonicalJson } from "../../contracts/src/reconciliation.js";

type Method="initialize"|"config/read"|"skills/list";
type InitialCleanupFailure="forced-deadline"|"nonclean-exit"|"protocol-failure";
export interface ReviewCleanupDiagnostic {
  reason:InitialCleanupFailure|"termination-unconfirmed"|"unknown";
  initialFailure:InitialCleanupFailure|null;
}
// Only this module's close path can attest a cleanup branch. Never inspect an
// arbitrary thrown object's properties, prototype, message, or cause.
const cleanupDiagnostics=new WeakMap<object,Readonly<ReviewCleanupDiagnostic>>();
export function classifyReviewCleanup(error:unknown):ReviewCleanupDiagnostic{
  const known=error!==null&&(typeof error==="object"||typeof error==="function")?cleanupDiagnostics.get(error):undefined;
  return known?{reason:known.reason,initialFailure:known.initialFailure}:{reason:"unknown",initialFailure:null};
}
export interface ReviewProtocolLimits {requestTimeoutMs?:number;shutdownTimeoutMs?:number;terminationTimeoutMs?:number;maxLineBytes?:number;maxOutputBytes?:number;maxErrorBytes?:number}
interface Pending {id:number;method:Method;resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}
const defaults={requestTimeoutMs:15000,shutdownTimeoutMs:45000,terminationTimeoutMs:2000,maxLineBytes:8*1024*1024,maxOutputBytes:64*1024*1024,maxErrorBytes:1024*1024};
function object(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==="object"&&!Array.isArray(value);}

/** Internal bounded JSON-lines client. The launcher owns executable selection;
 * this client accepts no requests that start work, authenticate, or run tools. */
export class ReviewProtocol {
  private readonly limits:typeof defaults;
  private buffer:Buffer=Buffer.alloc(0);
  private outputBytes=0;
  private errorBytes=0;
  private sequence=0;
  private phase:"new"|"initializing"|"handshake"|"ready"="new";
  private pending:Pending|undefined;
  private failure:Error|undefined;
  private initialFailure:InitialCleanupFailure|null=null;
  private closing=false;
  private ended=false;
  private readonly exited:Promise<void>;
  private shutdown:Promise<void>|undefined;

  constructor(private readonly child:ChildProcessWithoutNullStreams,limits:ReviewProtocolLimits={}){
    this.limits={...defaults,...limits};
    for(const value of Object.values(this.limits))if(!Number.isSafeInteger(value)||value<=0)throw new TypeError("Invalid protocol bound.");
    child.stdout.on("data",(chunk:Buffer)=>this.receive(chunk));
    // Count but never return host stderr, which can contain private configuration.
    child.stderr.on("data",(chunk:Buffer)=>{this.errorBytes+=chunk.length;if(this.errorBytes>this.limits.maxErrorBytes)this.fail("Codex stderr exceeded its bound.");});
    child.stdin.on("error",()=>this.fail("Codex input stream failed."));
    child.on("error",()=>this.fail("Codex process failed to start or run."));
    this.exited=new Promise(resolve=>child.once("close",(code,signal)=>{
      this.ended=true;
      if(!this.closing||this.pending||this.buffer.length||code!==0||signal!==null)this.fail("Codex closed without a confirmed clean shutdown.",this.pending||this.buffer.length?"protocol-failure":"nonclean-exit");
      resolve();
    }));
  }

  assertAlive():void{
    if(this.failure)throw this.failure;
    if(this.closing||this.ended||this.child.exitCode!==null||this.child.signalCode!==null)throw new Error("Codex review connection is closed.");
  }
  private fail(message:string,category:InitialCleanupFailure="protocol-failure"):void{
    if(!this.failure){this.failure=new Error(message);this.initialFailure=category;}
    if(this.pending){clearTimeout(this.pending.timer);this.pending.reject(this.failure);this.pending=undefined;}
    if(!this.ended){this.child.stdin.end();this.child.kill();}
  }
  private receive(chunk:Buffer):void{
    if(this.failure)return;
    this.outputBytes+=chunk.length;
    if(this.outputBytes>this.limits.maxOutputBytes){this.fail("Codex output exceeded its lifetime bound.");return;}
    this.buffer=Buffer.concat([this.buffer,chunk]);
    for(let newline=this.buffer.indexOf(10);newline>=0;newline=this.buffer.indexOf(10)){
      if(newline>this.limits.maxLineBytes){this.fail("Codex response exceeded its line bound.");return;}
      const bytes=this.buffer.subarray(0,newline);this.buffer=this.buffer.subarray(newline+1);
      let value:unknown;
      try{value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{this.fail("Codex returned invalid UTF-8 JSON protocol data.");return;}
      if(!object(value)||value.jsonrpc!==undefined&&value.jsonrpc!=="2.0"){this.fail("Codex returned an invalid protocol envelope.");return;}
      if("method" in value){
        if("id" in value||typeof value.method!=="string"||!value.method||value.method.length>256||Object.keys(value).some(key=>!["method","params","jsonrpc","emittedAtMs"].includes(key))||value.emittedAtMs!==undefined&&(!Number.isSafeInteger(value.emittedAtMs)||(value.emittedAtMs as number)<0)||/^(?:thread|turn|item)\//.test(value.method)){
          this.fail("Codex requested or reported unexpected execution during review.");return;
        }
        // Other bounded notifications are informational; never answer server
        // requests or expose their potentially private payloads to a caller.
        continue;
      }
      const pending=this.pending,keys=Object.keys(value).filter(key=>key!=="jsonrpc").sort().join(",");
      if(!pending||value.id!==pending.id||(keys!=="id,result"&&keys!=="error,id")){
        this.fail("Codex response did not match the active request.");return;
      }
      clearTimeout(pending.timer);this.pending=undefined;
      if("error" in value){this.fail(`Codex rejected ${pending.method}.`);pending.reject(this.failure!);return;}
      if(pending.method==="initialize")this.phase="handshake";
      pending.resolve(value.result);
    }
    if(this.buffer.length>this.limits.maxLineBytes)this.fail("Codex response exceeded its line bound.");
  }

  request(method:Method,params:Record<string,unknown>):Promise<unknown>{
    this.assertAlive();
    if(!["initialize","config/read","skills/list"].includes(method))throw new TypeError("Unsupported review request.");
    if(this.pending)throw new Error("Codex review requests must be serialized.");
    if(method==="initialize"?this.phase!=="new":this.phase!=="ready")throw new Error("Codex initialization must complete before review.");
    const id=++this.sequence,line=canonicalJson({id,method,params})+"\n";
    if(Buffer.byteLength(line)>this.limits.maxLineBytes)throw new TypeError("Codex request exceeded its line bound.");
    if(method==="initialize")this.phase="initializing";
    return new Promise<unknown>((resolve,reject)=>{
      const timer=setTimeout(()=>this.fail("Codex review request timed out; no retry was started."),this.limits.requestTimeoutMs);
      this.pending={id,method,resolve,reject,timer};
      this.child.stdin.write(line,error=>{if(error)this.fail("Codex input stream failed.");});
    }).then(value=>{this.assertAlive();return value;});
  }
  initialized():void{
    this.assertAlive();
    if(this.phase!=="handshake"||this.pending)throw new Error("Codex initialization acknowledgment is out of order.");
    this.child.stdin.write('{"method":"initialized","params":{}}\n',error=>{if(error)this.fail("Codex input stream failed.");});
    this.phase="ready";
  }
  close():Promise<void>{
    if(this.shutdown)return this.shutdown;
    this.closing=true;
    if(this.pending)this.fail("Codex review closed with an unfinished request.");
    this.child.stdin.end();
    this.shutdown=(async()=>{
      let deadlineExceeded=false;
      const wait=async(timeoutMs:number):Promise<boolean>=>{
        let timer:ReturnType<typeof setTimeout>|undefined;
        try{return await Promise.race([this.exited.then(()=>true),new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),timeoutMs);})]);}
        finally{if(timer)clearTimeout(timer);}
      };
      if(!await wait(this.limits.shutdownTimeoutMs)){
        deadlineExceeded=true;
        this.fail("Codex required forced termination after its shutdown deadline.","forced-deadline");
        if(!await wait(this.limits.terminationTimeoutMs)){
          const error=new Error("Codex termination remains unconfirmed after its final wait.",{cause:this.failure});
          cleanupDiagnostics.set(error,{reason:"termination-unconfirmed",initialFailure:this.initialFailure});
          throw error;
        }
      }
      if(this.failure){
        cleanupDiagnostics.set(this.failure,{reason:deadlineExceeded?"forced-deadline":this.initialFailure??"unknown",initialFailure:this.initialFailure});
        throw this.failure;
      }
    })();
    return this.shutdown;
  }
}
