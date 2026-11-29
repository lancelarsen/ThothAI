import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {readdir,realpath,lstat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import {readArtifact} from '../../filesystem/src/project-files.js';
import {ordinaryPath} from './measurement.js';
import {keys,parseJson,requireInvocation,sha,InvocationError,INVOCATION_BOUNDS} from './records.js';
const names=['registry-guard.deps.json','registry-guard.dll','registry-guard.exe','registry-guard.runtimeconfig.json'];
export const launcherRoot=fileURLToPath(new URL('../../../../',import.meta.url));
export interface RegistrySnapshot {Path:string;Identity:string;Sha256:string;ContentBase64:string;SecuritySha256:string;Attributes:number}
export class RegistryGuard {
 private sequence=0;private pending:{id:number;resolve:(v:unknown)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}|null=null;
 private buffer='';private failed=false;private closed=false;private child:ChildProcessWithoutNullStreams;private closure:Promise<void>;
 private readyResolve!:(v:unknown)=>void;private readyReject!:(e:Error)=>void;private ready:Promise<unknown>;
 private constructor(executable:string,env:NodeJS.ProcessEnv,cwd:string,args:string[]=[]){
  this.ready=new Promise((resolve,reject)=>{this.readyResolve=resolve;this.readyReject=reject;});
  this.child=spawn(executable,args,{cwd,env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  this.child.stdout.setEncoding('utf8');this.child.stdout.on('data',(chunk:string)=>this.receive(chunk));this.child.stderr.resume();
  this.child.on('error',()=>this.fail());this.child.stdin.on('error',()=>this.fail());
  this.closure=new Promise(resolve=>this.child.once('close',()=>{this.closed=true;this.fail();resolve();}));
 }
 private fail(){if(this.failed)return;this.failed=true;const error=new InvocationError('registry-verification-unavailable');this.readyReject(error);if(this.pending){clearTimeout(this.pending.timer);this.pending.reject(error);this.pending=null;}}
 private receive(chunk:string){if(this.failed)return;this.buffer+=chunk;if(this.buffer.length>12*1024*1024){this.fail();return;}let newline:number;while((newline=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,newline);this.buffer=this.buffer.slice(newline+1);try{const value=parseJson(Buffer.from(line),12*1024*1024);if(this.sequence===0){this.readyResolve(value);continue;}keys(value,['id','ok',...(typeof value==='object'&&value!==null&&(value as {ok?:unknown}).ok===true?['result']:['error'])]);requireInvocation(this.pending&&value.id===this.pending.id&&value.ok===true,'registry-operation-refused');const p=this.pending;clearTimeout(p.timer);this.pending=null;p.resolve(value.result);}catch{this.fail();return;}}}
 static async open(registry:string,write:boolean,guardDotnetRoot:string,allowCreate=false,guardPython?:string):Promise<RegistryGuard>{
  if(process.platform!=='win32'){
   requireInvocation(['darwin','linux'].includes(process.platform)&&guardPython,'registry-verification-unavailable');
   await ordinaryPath(guardPython,false);
   const directory=join(launcherRoot,'packages/invocation/native/posix');await ordinaryPath(directory,true);
   const script=await readArtifact(directory,'registry_guard.py');requireInvocation(script,'registry-verification-unavailable');
   const guard=new RegistryGuard(guardPython,{},directory,['-I','-B',join(directory,'registry_guard.py')]);
   let timer:ReturnType<typeof setTimeout>|undefined;
   try{
    const hello=await Promise.race([guard.ready,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(new InvocationError('registry-verification-unavailable')),10000);})]);
    keys(hello,['schemaVersion','recordType','platform']);requireInvocation(hello.schemaVersion===2&&hello.recordType==='invocation-guard-ready'&&hello.platform===process.platform,'registry-verification-unavailable');
    await guard.request('open',{root:registry,write,allowCreate});return guard;
   }catch(error){await guard.abort();throw error;}finally{if(timer)clearTimeout(timer);}
  }
  await ordinaryPath(guardDotnetRoot,true);const directory=join(launcherRoot,'packages/invocation/native/windows/published');await ordinaryPath(directory,true);
  requireInvocation((await readdir(directory)).sort().join('\0')===[...names,'manifest.json'].sort().join('\0'),'registry-verification-unavailable');
  const manifestFile=await readArtifact(directory,'manifest.json');requireInvocation(manifestFile,'registry-verification-unavailable');const manifest=parseJson(manifestFile.bytes,16384);keys(manifest,['schemaVersion','recordType','frameworkVersion','runtimeIdentifier','files']);
  requireInvocation(manifest.schemaVersion===1&&manifest.recordType==='invocation-guard-manifest'&&manifest.frameworkVersion==='10.0.15'&&manifest.runtimeIdentifier==='win-x64'&&Array.isArray(manifest.files)&&manifest.files.length===names.length,'registry-verification-unavailable');
  for(let i=0;i<names.length;i++){const entry=manifest.files[i];keys(entry,['path','bytes','sha256']);requireInvocation(entry.path===names[i],'registry-verification-unavailable');sha(entry.sha256);const actual=await readArtifact(directory,names[i]!,{maxBytes:INVOCATION_BOUNDS.executableBytes});requireInvocation(actual&&actual.sizeBytes===entry.bytes&&actual.sha256===entry.sha256,'registry-verification-unavailable');}
  const runtimeConfig=await readArtifact(directory,'registry-guard.runtimeconfig.json');requireInvocation(runtimeConfig,'registry-verification-unavailable');const config=parseJson(runtimeConfig.bytes,65536) as {runtimeOptions?:{rollForward?:string;framework?:{name?:string;version?:string}}};requireInvocation(config.runtimeOptions?.rollForward==='Disable'&&config.runtimeOptions.framework?.name==='Microsoft.NETCore.App'&&config.runtimeOptions.framework.version==='10.0.15','registry-verification-unavailable');
  const environment:NodeJS.ProcessEnv={},seen=new Set<string>();for(const [key,value] of Object.entries(process.env)){const name=key.toUpperCase();requireInvocation(!seen.has(name),'ambiguous-environment');seen.add(name);if(name==='SYSTEMROOT'||name==='WINDIR')environment[name]=value;}
  requireInvocation(environment.SYSTEMROOT&&(!environment.WINDIR||environment.SYSTEMROOT.toLowerCase()===environment.WINDIR.toLowerCase()),'registry-verification-unavailable');const originalRoot=environment.SYSTEMROOT;requireInvocation(!(await lstat(originalRoot)).isSymbolicLink(),'unsupported-path-layout');environment.SYSTEMROOT=await realpath(originalRoot);environment.WINDIR=environment.SYSTEMROOT;await ordinaryPath(environment.SYSTEMROOT,true);
  environment.DOTNET_ROOT_X64=guardDotnetRoot;environment.DOTNET_EnableDiagnostics='0';environment.COMPlus_EnableDiagnostics='0';
  const guard=new RegistryGuard(join(directory,'registry-guard.exe'),environment,directory);
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const hello=await Promise.race([guard.ready,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(new InvocationError('registry-verification-unavailable')),10000);})]);
   keys(hello,['schemaVersion','recordType','frameworkVersion','runtimeDirectory']);requireInvocation(hello.schemaVersion===1&&hello.recordType==='invocation-guard-ready'&&hello.frameworkVersion==='10.0.15'&&typeof hello.runtimeDirectory==='string'&&resolve(hello.runtimeDirectory)===join(guardDotnetRoot,'shared/Microsoft.NETCore.App/10.0.15'),'registry-verification-unavailable');
   await guard.request('open',{root:registry,write,allowCreate});return guard;
  }catch(error){await guard.abort();throw error;}finally{if(timer)clearTimeout(timer);}
 }
 request<T=unknown>(op:string,fields:Record<string,unknown>={}):Promise<T>{requireInvocation(!this.failed&&!this.pending&&!this.closed,'registry-lease-unavailable');const id=++this.sequence,line=JSON.stringify({id,op,...fields})+'\n';requireInvocation(Buffer.byteLength(line)<=12*1024*1024,'record-bound');return new Promise((resolve,reject)=>{const timer=setTimeout(()=>this.fail(),30000);this.pending={id,resolve:value=>resolve(value as T),reject,timer};this.child.stdin.write(line,error=>{if(error)this.fail();});});}
 async abort():Promise<void>{if(!this.closed)this.child.kill();let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([this.closure,new Promise<void>(resolve=>{timer=setTimeout(resolve,2000);})]);}finally{if(timer)clearTimeout(timer);}}
 async close():Promise<void>{if(!this.closed&&!this.failed)await this.request('close');this.child.stdin.end();let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([this.closure,new Promise<void>(resolve=>{timer=setTimeout(()=>{this.child.kill();resolve();},2000);})]);requireInvocation(this.closed&&this.child.exitCode===0,'registry-close-unconfirmed');}finally{if(timer)clearTimeout(timer);}}
}
