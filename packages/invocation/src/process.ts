import {spawn} from 'node:child_process';
import type {Readable,Writable} from 'node:stream';
import type {ChildOutcome} from './records.js';
export interface ChildRequest {executable:string;entrypoint:string;args:readonly string[];cwd:string;env:NodeJS.ProcessEnv;deadlineMs:number;initialInspection:boolean;input:Readable|null;stdout:Writable;stderr:Writable;onStarted:(pid:number)=>Promise<void>}
export interface ChildResult {facts:Readonly<ChildOutcome>;startedRecordSettled:boolean;startedRecordSaved:boolean;outputSettled:boolean;stdout:Buffer;stderr:Buffer}
/** Intent publication belongs to caller and must finish before this function.
 * An unsettled started record or output forbids final outcome publication. */
export async function invokeChild(request:ChildRequest):Promise<ChildResult>{
 const facts:ChildOutcome={pid:null,exitObserved:false,closeObserved:false,exitCode:null,signal:null,terminationRequested:false,terminationAccepted:null,outcome:'unknown'};
 const child=spawn(request.executable,[request.entrypoint,...request.args],{cwd:request.cwd,env:request.env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
 const out:Buffer[]=[],err:Buffer[]=[];let outBytes=0,errBytes=0,settled=false,returned=false,startedRecordSettled=true,startedRecordSaved=true,pendingWrites=0,outputFailed=false;
 let finish!:()=>void;const done=new Promise<void>(resolve=>finish=resolve);let grace:ReturnType<typeof setTimeout>|undefined;
 const settle=()=>{if(settled)return;settled=true;finish();};
 const terminate=(reason:ChildOutcome['outcome'])=>{
  if(returned||facts.terminationRequested||settled)return;
  facts.outcome=reason;facts.terminationRequested=true;
  try{facts.terminationAccepted=child.kill();}catch{facts.terminationAccepted=false;}
  grace=setTimeout(()=>{if(!facts.closeObserved)facts.outcome='unknown';settle();},2000);
 };
 const deadline=setTimeout(()=>terminate('deadline'),request.deadlineMs);
 child.once('error',()=>{if(returned)return;facts.outcome='launch-failed';if(!grace)grace=setTimeout(settle,2000);});
 child.once('exit',(code,signal)=>{if(returned)return;facts.exitObserved=true;facts.exitCode=code;facts.signal=signal;});
 child.once('close',(code,signal)=>{if(returned)return;facts.closeObserved=true;facts.exitCode=code;facts.signal=signal;if(facts.outcome==='unknown'&&!facts.terminationRequested)facts.outcome='closed';settle();});
 child.stdin.on('error',()=>terminate('unknown'));
 const sinkError=()=>{outputFailed=true;terminate('unknown');};
 request.stdout.on('error',sinkError);request.stderr.on('error',sinkError);
 const removeSinkListeners=()=>{request.stdout.removeListener('error',sinkError);request.stderr.removeListener('error',sinkError);};
 let resolveOutput!:()=>void;const outputDone=new Promise<void>(resolve=>resolveOutput=resolve);
 const finishOutput=()=>{if(settled&&pendingWrites===0){resolveOutput();if(returned)removeSinkListeners();}};
 const forward=(source:Readable,sink:Writable)=>source.on('data',(chunk:Buffer)=>{
  pendingWrites++;source.pause();
  try{sink.write(chunk,error=>{pendingWrites--;if(error)sinkError();if(!returned)source.resume();finishOutput();});}
  catch{pendingWrites--;sinkError();finishOutput();}
 });
 if(request.initialInspection){
  child.stdout.on('data',(chunk:Buffer)=>{outBytes+=chunk.length;if(outBytes>2*1024*1024)terminate('output-bound');else if(!facts.terminationRequested)out.push(Buffer.from(chunk));});
  child.stderr.on('data',(chunk:Buffer)=>{errBytes+=chunk.length;if(errBytes>8192)terminate('output-bound');else if(!facts.terminationRequested)err.push(Buffer.from(chunk));});
 }else{forward(child.stdout,request.stdout);forward(child.stderr,request.stderr);}
 let inputEnded=request.input?.readableEnded??true;
 const inputEnd=()=>{inputEnded=true;},inputError=()=>terminate('unknown'),inputClose=()=>{if(!inputEnded)terminate('unknown');};
 request.input?.on('end',inputEnd);request.input?.on('error',inputError);request.input?.on('close',inputClose);
 let started:Promise<void>=Promise.resolve();
 child.once('spawn',()=>{
  if(returned)return;facts.pid=child.pid??null;startedRecordSettled=false;startedRecordSaved=false;
  started=(async()=>{try{if(facts.pid===null)throw Error();await request.onStarted(facts.pid);startedRecordSaved=true;if(!settled&&!facts.terminationRequested){if(request.input)request.input.pipe(child.stdin);else child.stdin.end();}}catch{terminate('unknown');}finally{startedRecordSettled=true;}})();
 });
 async function boundedWait(promise:Promise<void>):Promise<boolean>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([promise.then(()=>true),new Promise<boolean>(resolve=>{timer=setTimeout(()=>resolve(false),2000);})]);}finally{if(timer)clearTimeout(timer);}}
 await done;finishOutput();
 const startedComplete=await boundedWait(started),outputSettled=await boundedWait(outputDone);
 if(!startedComplete||!startedRecordSaved||!outputSettled||outputFailed)facts.outcome='unknown';
 returned=true;clearTimeout(deadline);if(grace)clearTimeout(grace);request.input?.unpipe(child.stdin);request.input?.removeListener('end',inputEnd);request.input?.removeListener('error',inputError);request.input?.removeListener('close',inputClose);
 if(outputSettled)removeSinkListeners();
 return {facts:Object.freeze({...facts}),startedRecordSettled:startedComplete&&startedRecordSettled,startedRecordSaved,outputSettled:outputSettled&&!outputFailed,stdout:Buffer.concat(out),stderr:Buffer.concat(err)};
}
