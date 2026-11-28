import {basename,dirname,isAbsolute,resolve} from 'node:path';
import {canonicalProjectRoot,readArtifact} from './project-files.js';

export interface NativeLaunchContext {readonly executable:string;readonly sha256:string}
let selected:Readonly<NativeLaunchContext>|null=null;
let consumed=false;
let selectedGit:Readonly<NativeLaunchContext>|null=null;
export function nativeGitContext():Readonly<NativeLaunchContext>|null{return selectedGit;}
export function nativeLaunchContext():Readonly<NativeLaunchContext>|null{return selected;}
export async function verifyNativeExecutable(context:NativeLaunchContext):Promise<void>{
 if(process.platform!=='win32'||!isAbsolute(context.executable)||resolve(context.executable)!==context.executable||!/^([A-Za-z]:[\\/])/.test(context.executable)||! /^[a-f0-9]{64}$/.test(context.sha256))throw new Error('Invalid explicit native launch context.');
 const root=await canonicalProjectRoot(dirname(context.executable));
 if(root!==dirname(context.executable))throw new Error('Native executable path is not canonical.');
 const file=await readArtifact(root,basename(context.executable),{maxBytes:192*1024*1024});
 if(!file||file.sha256!==context.sha256)throw new Error('Explicit native executable identity differs.');
}
/** Consume the fixed launcher prefix once; no project file supplies these values. */
export async function consumeNativeLaunchPrefix(args:readonly string[]):Promise<string[]>{
 if(consumed)throw new Error('Native launch context was already consumed.');
 consumed=true;
 const result=[...args];
 if(result[0]!=='--native-powershell'){
  if(result.some(value=>(value.startsWith('--native-powershell')||value.startsWith('--native-git'))))throw new Error('Native launch prefix must occur exactly once before the command.');
  return result;
 }
 if(result.length<9||result[2]!=='--native-powershell-sha256'||result[4]!=='--native-git'||result[6]!=='--native-git-sha256'||result.slice(8).some(value=>(value.startsWith('--native-powershell')||value.startsWith('--native-git'))))throw new Error('Invalid native launch prefix.');
 const context=Object.freeze({executable:result[1]!,sha256:result[3]!});
 const git=Object.freeze({executable:result[5]!,sha256:result[7]!});
 await verifyNativeExecutable(context);await verifyNativeExecutable(git);selected=context;selectedGit=git;
 return result.slice(8);
}
