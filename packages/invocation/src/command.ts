import {INVOCATION_BOUNDS,id,localPath,parseRunArguments,requireInvocation} from './records.js';
export type InvocationCommand={action:'register';registry:string;guardDotnetRoot:string;guardPython?:string}|{action:'status';registry:string;guardDotnetRoot:string;guardPython?:string;bindingId:string;runId:string|null}|{action:'run';registry:string;guardDotnetRoot:string;guardPython?:string;bindingId:string;runId:string;timeoutMs:number;args:readonly string[]};
/** A literal separator is required; never interpret helper values as launcher options. */
export function parseInvocationCommand(input:readonly string[]):InvocationCommand{
 const args=[...input],action=args.shift();requireInvocation(['register','status','run'].includes(action??''),'invalid-command');
 const separator=args.indexOf('--');requireInvocation(action==='run'?separator>=0:separator<0,'invalid-separator');
 const prefix=separator>=0?args.slice(0,separator):args,values=new Map<string,string>();
 requireInvocation(prefix.length%2===0,'invalid-options');
 const allowed=action==='register'?['--registry','--guard-dotnet-root','--guard-python']:action==='status'?['--registry','--guard-dotnet-root','--guard-python','--binding','--run']:['--registry','--guard-dotnet-root','--guard-python','--binding','--run','--timeout-ms'];
 for(let i=0;i<prefix.length;i+=2){const key=prefix[i]!,value=prefix[i+1]!;requireInvocation(allowed.includes(key)&&!values.has(key),'invalid-options');values.set(key,value);}
 const registry=values.get('--registry');localPath(registry);const guardPython=values.get('--guard-python');const guardDotnetRoot=values.get('--guard-dotnet-root')??guardPython;localPath(guardDotnetRoot);requireInvocation(Boolean(guardPython)!==values.has('--guard-dotnet-root'),'invalid-guard-selection');if(guardPython)localPath(guardPython);const guardSelection=guardPython?{guardPython}:{};
 if(action==='register')return Object.freeze({action,registry,guardDotnetRoot,...guardSelection});
 const bindingId=values.get('--binding');id(bindingId);const runId=values.get('--run')??null;if(runId!==null)id(runId);
 if(action==='status')return Object.freeze({action,registry,guardDotnetRoot,...guardSelection,bindingId,runId});
 id(runId);const raw=values.get('--timeout-ms'),timeoutMs=raw===undefined?INVOCATION_BOUNDS.defaultDeadlineMs:Number(raw);requireInvocation((raw===undefined||/^[1-9]\d{0,7}$/.test(raw))&&Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=INVOCATION_BOUNDS.maxDeadlineMs,'invalid-deadline');
 return Object.freeze({action:'run',registry,guardDotnetRoot,...guardSelection,bindingId,runId,timeoutMs,args:parseRunArguments(args.slice(separator+1))});
}
