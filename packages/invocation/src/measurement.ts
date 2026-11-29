import {lstat,realpath} from 'node:fs/promises';
import {dirname,basename} from 'node:path';
import {readArtifact} from '../../filesystem/src/project-files.js';
import {measureHelperClosure} from '../../binding/src/index.js';
import {digestRecord} from '../../contracts/src/reconciliation.js';
import {INVOCATION_BOUNDS,runtimeTool,localPath,requireInvocation,type ExecutableIdentity,type FileObservation,type InvocationBinding} from './records.js';
export async function ordinaryPath(path:string,directory:boolean):Promise<void>{
 localPath(path);let current=path;
 for(let n=0;n<128;n++){
  const stat=await lstat(current);requireInvocation(!stat.isSymbolicLink()&&(current!==path||directory?stat.isDirectory():stat.isFile()),'unsupported-path-layout');
  requireInvocation(await realpath(current)===current,'noncanonical-path');
  const parent=dirname(current);if(parent===current)return;current=parent;
 }
 throw new Error('path-depth');
}
export async function measureExecutable(executable:string,maxBytes=INVOCATION_BOUNDS.executableBytes):Promise<ExecutableIdentity>{
 await ordinaryPath(executable,false);
 const observe=async()=>{const stat=await lstat(executable,{bigint:true});return Object.fromEntries(['dev','ino','size','mtimeNs','ctimeNs','nlink'].map(k=>[k,String(stat[k as keyof typeof stat])])) as unknown as FileObservation;};
 const before=await observe(),file=await readArtifact(dirname(executable),basename(executable),{maxBytes}),after=await observe();
 requireInvocation(file&&digestRecord(before)===digestRecord(after),'executable-changed');return {executable,sha256:file.sha256,bytes:file.sizeBytes,observation:after};
}
export async function measureBindingIdentity(binding:InvocationBinding){
 await ordinaryPath(binding.helper.root,true);
 if(binding.schemaVersion===2){const {version,...expected}=binding.codex;requireInvocation(version==='0.171.0'&&digestRecord(await measureExecutable(expected.executable,512*1024*1024))===digestRecord(expected),'codex-identity-changed');}
 const node=await measureExecutable(binding.node.executable),powershell=await measureExecutable(runtimeTool(binding).executable),git=await measureExecutable(binding.git.executable);
 const measured=await measureHelperClosure({root:binding.helper.root,nodeExecutable:node.executable,nodeVersion:binding.node.nodeVersion,platform:binding.node.platform,arch:binding.node.arch});
 requireInvocation(measured.closure.protocol===1,'unsupported-protocol');
 const {nodeVersion:_v,platform:_p,arch:_a,...expectedNode}=binding.node;
 requireInvocation(digestRecord(node)===digestRecord(expectedNode)&&digestRecord(powershell)===digestRecord(runtimeTool(binding))&&digestRecord(git)===digestRecord(binding.git)&&measured.inspection.pin.digest===binding.helper.pin.digest&&digestRecord(measured.closure)===binding.helper.closureDigest,'identity-changed');
 return {node,powershell,git,...measured};
}

/** Verify every destination as an ordinary canonical directory before overlap checks. */
export async function verifyDestinationRoots(destinations:readonly string[]):Promise<void>{
 for(const destination of destinations)await ordinaryPath(destination,true);
}
