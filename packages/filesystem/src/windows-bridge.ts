import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";

import {nativeLaunchContext,verifyNativeExecutable,type NativeLaunchContext} from "./launch-context.js";

const MAX_LINE = 2 * 1024 * 1024;
const TIMEOUT_MS = 30000;
interface Reply {id:number;ok:boolean;result?:unknown;error?:string}
interface Pending {id:number;resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}

/** One native owner for the checkout lock, root handles, and serialized moves. */
export class WindowsBridge {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly exited: Promise<void>;
  private pending: Pending | undefined;
  private sequence = 0;
  private failed: Error | undefined;
  private closing = false;
  private shutdown: Promise<void> | undefined;
  private buffer = "";
  private stderr = "";

  constructor(verifiedContext?:Readonly<NativeLaunchContext>) {
    if(nativeLaunchContext()!==null&&verifiedContext!==nativeLaunchContext())throw new Error("Explicit native context requires the verified bridge factory.");
    if (process.platform !== "win32") throw new Error("The physical workspace requires Windows and local NTFS.");
    // Source assets ship with the private package; they are not fetched at runtime.
    const script = fileURLToPath(new URL("../../../../packages/filesystem/native/windows/bridge.ps1",import.meta.url));
    this.child = spawn(verifiedContext?.executable??"pwsh",["-NoLogo","-NoProfile","-NonInteractive","-File",script],{shell:false,windowsHide:true,stdio:["pipe","pipe","pipe"]});
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data",(chunk:string) => this.receive(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data",(chunk:string) => { this.stderr=(this.stderr+chunk).slice(-8192); });
    this.child.stdin.on("error",error => this.fail(error));
    this.child.on("error",error => this.fail(error));
    this.exited=new Promise(resolve => this.child.once("close",code => {
      if (!this.closing || this.pending) this.fail(new Error(`Native workspace bridge exited (${code ?? "signal"}).${this.stderr ? ` ${this.stderr}` : ""}`));
      resolve();
    }));
  }
  get pid():number|undefined {return this.child.pid;}
  assertAlive():void {
    if (this.failed) throw this.failed;
    if (this.closing || this.child.exitCode !== null || this.child.signalCode !== null) throw new Error("Native workspace lease is closed.");
  }
  private fail(error:Error):void {
    this.failed ??= error;
    if (this.pending) {clearTimeout(this.pending.timer);this.pending.reject(this.failed);this.pending=undefined;}
    this.child.stdin.end();
  }
  private receive(chunk:string):void {
    this.buffer+=chunk;
    if (this.buffer.length>MAX_LINE) {this.fail(new Error("Native bridge response exceeds its bound."));return;}
    for (let newline=this.buffer.indexOf("\n");newline>=0;newline=this.buffer.indexOf("\n")) {
      const line=this.buffer.slice(0,newline);this.buffer=this.buffer.slice(newline+1);
      let reply:Reply;
      try {
        const value:unknown=JSON.parse(line);
        if(!value||typeof value!=="object"||Array.isArray(value))throw new Error();
        reply=value as Reply;
        const keys=Object.keys(reply).sort().join(",");
        if(!Number.isSafeInteger(reply.id)||typeof reply.ok!=="boolean"||(reply.ok?keys!=="id,ok,result":keys!=="error,id,ok"))throw new Error();
      }
      catch {this.fail(new Error("Native bridge returned invalid protocol data."));return;}
      const pending=this.pending;
      if (!pending || reply.id!==pending.id || typeof reply.ok!=="boolean") {this.fail(new Error("Native bridge response does not match the active request."));return;}
      clearTimeout(pending.timer);this.pending=undefined;
      if (reply.ok) pending.resolve(reply.result);
      else pending.reject(new Error(typeof reply.error==="string" ? reply.error : "Native workspace operation failed."));
    }
  }
  request<T>(op:string,args:Record<string,unknown>={}):Promise<T> {
    this.assertAlive();
    if (this.pending) throw new Error("Native bridge operations must be serialized.");
    const id=++this.sequence,line=JSON.stringify({id,op,...args})+"\n";
    if (Buffer.byteLength(line)>MAX_LINE) throw new Error("Native request exceeds its bound.");
    return new Promise<T>((resolve,reject) => {
      const timer=setTimeout(() => {this.fail(new Error("Native workspace operation timed out; stop this worker before retrying."));this.child.kill();},TIMEOUT_MS);
      this.pending={id,resolve:value=>resolve(value as T),reject,timer};
      this.child.stdin.write(line,error=>{if(error)this.fail(error);});
    });
  }
  async close():Promise<void> {
    if (this.shutdown) return this.shutdown;
    if (this.pending) throw new Error("Cannot close the bridge during a native operation.");
    this.closing=true;
    // EOF is consumed only after the bridge finishes its current operation.
    this.child.stdin.end();
    this.shutdown=(async()=>{
      let forced=false;
      const timer=setTimeout(()=>{forced=true;this.child.kill();},10000);
      try {await this.exited;} finally {clearTimeout(timer);}
      if(forced||this.failed||this.child.exitCode!==0||this.child.signalCode!==null)throw new Error("Native workspace cleanup was not confirmed. Exit this worker before retrying; retained guard handles may still hold the checkout lock.",{cause:this.failed});
    })();
    return this.shutdown;
  }
}

/** Recheck the explicit executable immediately before each protocol bridge spawn. */
export async function createWindowsBridge():Promise<WindowsBridge>{
  const context=nativeLaunchContext();
  if(context)await verifyNativeExecutable(context);
  return new WindowsBridge(context??undefined);
}
