import {recoverRegistration,validateRegistrationIntent} from './registration-recovery.js';
import {resolvedChild} from './outcomes.js';
import {dirname,join} from 'node:path';
import {lstat} from 'node:fs/promises';
import {Writable} from 'node:stream';
import {digestRecord} from '../../contracts/src/reconciliation.js';
import {parseHelperPin} from '../../contracts/src/helper-pin.js';
import {measureHelperClosure} from '../../binding/src/index.js';
import {supportsNodeVersion} from '../../binding/src/runtime-policy.js';
import {RegistryGuard,launcherRoot} from './registry-guard.js';
import {publishRecord,readRecord,snapshotBytes,signed,parseSigned,finishStage} from './registry.js';
import {measureExecutable,measureBindingIdentity,ordinaryPath,verifyDestinationRoots} from './measurement.js';
import {invocationEnvironment,environmentDestinations} from './environment.js';
import {classifyOperation,assertNonoverlap} from './operations.js';
import {invokeChild} from './process.js';
import {INVOCATION_BOUNDS,parseRegistration,parseBinding,parseJson,recordBytes,requireInvocation,keys,InvocationError,type RegistrationRequest,type InvocationBinding} from './records.js';
import type {InvocationCommand} from './command.js';
const time=()=>new Date().toISOString();
const intentFields=['schemaVersion','recordType','operationId','bindingId','requestDigest','bindingDigest','argumentDigest','commandFamily','startedAt'];
const outcomeFields=['schemaVersion','recordType','operationId','intentDigest','finishedAt','facts'];
const sink=()=>new Writable({write(_c,_e,callback){callback();}});
function protectedRoots(registry:string,dotnet:string,node:string,powershell:string,git:string,helper:string,dependencies:string[]){return [...new Set([registry,launcherRoot,dotnet,dirname(process.execPath),dirname(node),dirname(powershell),dirname(git),helper,...dependencies])];}
async function checkRegistryLocation(registry:string,protectedPaths:string[]):Promise<void>{
 try{await ordinaryPath(registry,true);}catch(error){try{await lstat(registry);throw error;}catch(missing){if((missing as NodeJS.ErrnoException).code!=='ENOENT')throw error;await ordinaryPath(dirname(registry),true);}}
 assertNonoverlap([registry],protectedPaths);
}
async function requestBytes():Promise<Buffer>{let size=0;const chunks:Buffer[]=[];const timer=setTimeout(()=>process.stdin.destroy(new InvocationError('request-timeout')),10000);try{for await(const chunk of process.stdin){const bytes=Buffer.from(chunk);size+=bytes.length;requireInvocation(size<=INVOCATION_BOUNDS.requestBytes,'request-bound');chunks.push(bytes);}return Buffer.concat(chunks);}finally{clearTimeout(timer);}}
function prefix(binding:{powershell:{executable:string;sha256:string};git:{executable:string;sha256:string}}){return ['--native-powershell',binding.powershell.executable,'--native-powershell-sha256',binding.powershell.sha256,'--native-git',binding.git.executable,'--native-git-sha256',binding.git.sha256];}
async function assertEnvironment(env:NodeJS.ProcessEnv,protectedPaths:string[]){const destinations=environmentDestinations(env);await verifyDestinationRoots(destinations);assertNonoverlap(destinations,protectedPaths);}
async function readBinding(guard:RegistryGuard,id:string):Promise<InvocationBinding|null>{const file=await readRecord(guard,'binding',id);if(!file)return null;const binding=parseBinding(snapshotBytes(file));requireInvocation(binding.bindingId===id,'binding-id-mismatch');return binding;}
async function originalIntent(guard:RegistryGuard,kind:string,id:string){const value=await readRecord(guard,kind,id);if(!value)return null;const parsed=parseSigned(value,intentFields);requireInvocation(parsed.schemaVersion===1&&parsed.recordType==='invocation-intent'&&parsed.operationId===id,'invalid-intent');return parsed;}
async function runResolved(guard:RegistryGuard,id:string,intent:Record<string,unknown>):Promise<boolean>{
 const outcome=await readRecord(guard,'run-outcome',id),started=await readRecord(guard,'run-started',id);
 if(!outcome||!started)return false;
 const end=parseSigned(outcome,outcomeFields),start=parseSigned(started,['schemaVersion','recordType','operationId','intentDigest','pid','observedAt']);
 requireInvocation(end.schemaVersion===1&&end.recordType==='invocation-outcome'&&end.operationId===id&&end.intentDigest===intent.digest&&start.schemaVersion===1&&start.recordType==='invocation-started'&&start.operationId===id&&start.intentDigest===intent.digest,'run-outcome-mismatch');
 return resolvedChild(end.facts,start.pid);
}
async function reserve(guard:RegistryGuard){await guard.request('reserve',{records:12,bytes:20*1024*1024});}
async function closeGuard(guard:RegistryGuard){try{await guard.close();}catch(error){await guard.abort();throw error;}}

export async function registerInvocation(command:Extract<InvocationCommand,{action:'register'}>){
 const request=parseRegistration(await requestBytes()),requestDigest=digestRecord(request);
 await ordinaryPath(request.helper.root,true);await ordinaryPath(command.guardDotnetRoot,true);
 const node=await measureExecutable(request.node.executable),powershell=await measureExecutable(request.powershell.executable),git=await measureExecutable(request.git.executable);
 requireInvocation(node.sha256===request.node.expectedSha256&&powershell.sha256===request.powershell.expectedSha256&&git.sha256===request.git.expectedSha256,'executor-hash-mismatch');
 // The initial launcher-side scan does not execute the selected Node to ask its
 // version. The authorized self-inspection supplies it for final pin comparison.
 const initial=await measureHelperClosure({root:request.helper.root,nodeExecutable:node.executable,nodeVersion:process.versions.node,platform:process.platform,arch:process.arch});
 requireInvocation(initial.closure.protocol===1,'unsupported-protocol');
 const protectedPaths=protectedRoots(command.registry,command.guardDotnetRoot,node.executable,powershell.executable,git.executable,request.helper.root,initial.closure.roots.map(r=>r.root));
 await checkRegistryLocation(command.registry,protectedPaths.filter(p=>p!==command.registry));
 if(request.association){await verifyDestinationRoots([request.association.projectRoot,request.association.storageRoot]);assertNonoverlap([request.association.projectRoot,request.association.storageRoot],protectedPaths);}
 const env=invocationEnvironment(process.env,node.executable,powershell.executable);await assertEnvironment(env,protectedPaths);
 const guard=await RegistryGuard.open(command.registry,true,command.guardDotnetRoot,true);
 try{
  const previous=await readBinding(guard,request.bindingId);
  if(previous){requireInvocation(previous.requestDigest===requestDigest,'registration-conflict');await measureBindingIdentity(previous);return {schemaVersion:1,status:'registered',bindingId:previous.bindingId,bindingDigest:previous.digest,targetExecuted:false,reused:true};}
  const existing=await originalIntent(guard,'registration-intent',request.bindingId);
  const names=await guard.request<string[]>('list');
  const stages=names.filter(n=>n.startsWith(`stage.binding.${request.bindingId}.`));
  if(existing){
   validateRegistrationIntent(existing,request.bindingId,requestDigest);
   requireInvocation(stages.length===1,'registration-incomplete');
   const stage=await guard.request<import('./registry-guard.js').RegistrySnapshot>('readStage',{stage:stages[0]});const binding=parseBinding(snapshotBytes(stage));
   requireInvocation(binding.requestDigest===requestDigest&&binding.bindingId===request.bindingId,'registration-conflict');
   const outcomeSnapshot=await readRecord(guard,'registration-outcome',request.bindingId);requireInvocation(outcomeSnapshot,'registration-incomplete');const outcome=parseSigned(outcomeSnapshot,outcomeFields);
   return await recoverRegistration(existing,outcome,request.bindingId,requestDigest,async()=>{
   requireInvocation(outcome.intentDigest===existing.digest&&digestRecord(outcome.facts)===digestRecord(binding.initialObservation.child),'registration-incomplete');
   const startedSnapshot=await readRecord(guard,'registration-started',request.bindingId),measurementSnapshot=await readRecord(guard,'measurement',request.bindingId);requireInvocation(startedSnapshot&&measurementSnapshot,'registration-incomplete');
   const started=parseSigned(startedSnapshot,['schemaVersion','recordType','operationId','intentDigest','pid','observedAt']);
   const measurement=parseSigned(measurementSnapshot,['schemaVersion','recordType','bindingId','requestDigest','observedAt','node','powershell','git','closure']);
   const {nodeVersion:_version,platform:_platform,arch:_arch,...plainNode}=binding.node;
   requireInvocation(started.schemaVersion===1&&started.recordType==='invocation-started'&&started.operationId===request.bindingId&&started.intentDigest===existing.digest&&resolvedChild(outcome.facts,started.pid)&&measurement.schemaVersion===1&&measurement.recordType==='invocation-measurement'&&measurement.bindingId===request.bindingId&&measurement.requestDigest===requestDigest&&measurement.observedAt===binding.initialObservation.observedAt&&digestRecord(measurement.node)===digestRecord(plainNode)&&digestRecord(measurement.powershell)===digestRecord(binding.powershell)&&digestRecord(measurement.git)===digestRecord(binding.git)&&digestRecord(measurement.closure)===binding.helper.closureDigest,'registration-incomplete');
   await measureBindingIdentity(binding);await finishStage(guard,'binding',request.bindingId,stage);return {schemaVersion:1,status:'registered',bindingId:binding.bindingId,bindingDigest:binding.digest,targetExecuted:false,reused:true};
   });
  }
  requireInvocation(!names.some(n=>n.startsWith(`binding-${request.bindingId}.`)||n.includes(`.${request.bindingId}.`)),'registration-incomplete');
  await reserve(guard);
  const observedAt=time();
  await publishRecord(guard,'measurement',request.bindingId,signed({schemaVersion:1,recordType:'invocation-measurement',bindingId:request.bindingId,requestDigest,observedAt,node,powershell,git,closure:initial.closure}));
  const intent=signed({schemaVersion:1,recordType:'invocation-intent',operationId:request.bindingId,bindingId:request.bindingId,requestDigest,bindingDigest:null,argumentDigest:null,commandFamily:'registration-self-inspection',startedAt:time()});
  await publishRecord(guard,'registration-intent',request.bindingId,intent);
  const result=await invokeChild({executable:node.executable,entrypoint:join(request.helper.root,'dist/packages/cli/src/main.js'),args:[...prefix({powershell,git}),'helper','--json'],cwd:command.registry,env,deadlineMs:120000,initialInspection:true,input:null,stdout:sink(),stderr:sink(),onStarted:async pid=>{await publishRecord(guard,'registration-started',request.bindingId,signed({schemaVersion:1,recordType:'invocation-started',operationId:request.bindingId,intentDigest:intent.digest,pid,observedAt:time()}));}});
  requireInvocation(result.startedRecordSettled&&result.outputSettled,'registration-unresolved');
  await publishRecord(guard,'registration-outcome',request.bindingId,signed({schemaVersion:1,recordType:'invocation-outcome',operationId:request.bindingId,intentDigest:intent.digest,finishedAt:time(),facts:result.facts}));
  requireInvocation(result.startedRecordSaved&&result.facts.outcome==='closed'&&result.facts.exitObserved&&result.facts.closeObserved&&result.facts.exitCode===0&&!result.facts.terminationRequested,'initial-child-unconfirmed');
  const output=parseJson(result.stdout,2*1024*1024);keys(output,['schemaVersion','command','status','pin','localHint','limitations']);requireInvocation(output.schemaVersion===1&&output.command==='helper'&&output.status==='inspected','initial-inspection-invalid');const pin=parseHelperPin(output.pin);
  requireInvocation(pin.digest===request.helper.expectedPinDigest&&pin.runtime.executableSha256===node.sha256&&supportsNodeVersion(pin.runtime.nodeVersion)&&pin.runtime.platform==='win32'&&pin.runtime.arch==='x64','initial-pin-mismatch');
  const final=await measureHelperClosure({root:request.helper.root,nodeExecutable:node.executable,nodeVersion:pin.runtime.nodeVersion,platform:pin.runtime.platform,arch:pin.runtime.arch});
  requireInvocation(final.inspection.pin.digest===pin.digest&&digestRecord(final.closure)===digestRecord(initial.closure)&&digestRecord(await measureExecutable(node.executable))===digestRecord(node)&&digestRecord(await measureExecutable(powershell.executable))===digestRecord(powershell)&&digestRecord(await measureExecutable(git.executable))===digestRecord(git),'identity-changed');
  const binding=signed({schemaVersion:1,recordType:'invocation-binding',bindingId:request.bindingId,requestDigest,verificationPolicyVersion:1,launchProtocol:'absolute-powershell-v1',node:{...node,nodeVersion:pin.runtime.nodeVersion,platform:pin.runtime.platform,arch:pin.runtime.arch},helper:{root:request.helper.root,entrypoint:'dist/packages/cli/src/main.js',pin,closureManifest:final.closure,closureDigest:digestRecord(final.closure)},powershell,git,association:request.association,initialObservation:{observedAt,pinDigest:pin.digest,child:result.facts}});
  const validated=parseBinding(recordBytes(binding));await publishRecord(guard,'binding',request.bindingId,validated);
  return {schemaVersion:1,status:'registered',bindingId:validated.bindingId,bindingDigest:validated.digest,targetExecuted:true,reused:false};
 }finally{await closeGuard(guard);}
}

export async function invocationStatus(command:Extract<InvocationCommand,{action:'status'}>){
 const result={schemaVersion:1,recordType:'invocation-status',bindingId:command.bindingId,registration:'missing',identity:'not-checked',launchProtocol:'unknown',projectState:'not-inspected',issues:[] as string[],targetExecuted:false};
 let guard:RegistryGuard|undefined;
 try{
  try{await lstat(command.registry);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return result;throw error;}
  guard=await RegistryGuard.open(command.registry,false,command.guardDotnetRoot);const binding=await readBinding(guard,command.bindingId);
  if(!binding){const names=await guard.request<string[]>('list');result.registration=names.some(n=>n.startsWith(`binding-${command.bindingId}.`)||n.includes(`.${command.bindingId}.`))?'incomplete':'missing';return result;}
  result.registration='valid';result.launchProtocol='supported';
  try{await measureBindingIdentity(binding);result.identity='matching';}catch(error){const code=error instanceof InvocationError?error.code:(error as NodeJS.ErrnoException).code==='ENOENT'?'identity-missing':'identity-verification-failed';result.identity=code==='identity-missing'?'missing':code==='unsupported-protocol'?'unsupported':'changed';if(code==='unsupported-protocol')result.launchProtocol='unsupported';result.issues.push(code);}
  if(command.runId){const intent=await originalIntent(guard,'run-intent',command.runId);if(intent){requireInvocation(intent.bindingId===command.bindingId,'run-binding-mismatch');if(!await runResolved(guard,command.runId,intent))result.issues.push('run-unresolved');}else result.issues.push('run-missing');}
  return result;
 }catch(error){result.registration='invalid';result.identity='not-checked';if(error instanceof InvocationError&&error.code==='unsupported-protocol')result.launchProtocol='unsupported';result.issues.push(error instanceof InvocationError?error.code:'registry-verification-unavailable');return result;}
 finally{if(guard)await closeGuard(guard);}
}

export async function runInvocation(command:Extract<InvocationCommand,{action:'run'}>):Promise<number>{
 const guard=await RegistryGuard.open(command.registry,true,command.guardDotnetRoot);
 try{
  const binding=await readBinding(guard,command.bindingId);requireInvocation(binding,'binding-missing');await measureBindingIdentity(binding);
  const selection=classifyOperation(command.args,binding.association);
  const protectedPaths=protectedRoots(command.registry,command.guardDotnetRoot,binding.node.executable,binding.powershell.executable,binding.git.executable,binding.helper.root,binding.helper.closureManifest.roots.map(r=>r.root));
  if(selection.hostExecutable){await ordinaryPath(selection.hostExecutable,false);protectedPaths.push(dirname(selection.hostExecutable));}
  await checkRegistryLocation(command.registry,protectedPaths.filter(p=>p!==command.registry));
  await verifyDestinationRoots(selection.destinations);assertNonoverlap(selection.destinations,protectedPaths);
  const env=invocationEnvironment(process.env,binding.node.executable,binding.powershell.executable,selection.hostMode);await assertEnvironment(env,protectedPaths);
  const names=await guard.request<string[]>('list');requireInvocation(!names.some(n=>n.startsWith(`run-${command.runId}.`)||n.includes(`.${command.runId}.`)),'run-id-occupied');
  const unresolved:string[]=[];for(const name of names.filter(n=>/^run-.*\.intent\.json$/.test(n))){const id=name.slice(4,-12),prior=await originalIntent(guard,'run-intent',id);if(!prior||!await runResolved(guard,id,prior))unresolved.push(id);}
  requireInvocation(!unresolved.length||/\b(status|resume|rollback|recover|read|list)\b/.test(selection.family)||['doctor','recall','inspect','validate','helper'].includes(selection.family),'prior-run-unresolved');
  await reserve(guard);
  const intent=signed({schemaVersion:1,recordType:'invocation-intent',operationId:command.runId,bindingId:binding.bindingId,requestDigest:null,bindingDigest:binding.digest,argumentDigest:digestRecord(command.args),commandFamily:selection.family,startedAt:time()});
  await publishRecord(guard,'run-intent',command.runId,intent);
  await measureBindingIdentity(binding);
  const result=await invokeChild({executable:binding.node.executable,entrypoint:join(binding.helper.root,binding.helper.entrypoint),args:[...prefix(binding),...command.args],cwd:command.registry,env,deadlineMs:command.timeoutMs,initialInspection:false,input:process.stdin,stdout:process.stdout,stderr:process.stderr,onStarted:async pid=>{await publishRecord(guard,'run-started',command.runId,signed({schemaVersion:1,recordType:'invocation-started',operationId:command.runId,intentDigest:intent.digest,pid,observedAt:time()}));}});
  requireInvocation(result.startedRecordSettled&&result.outputSettled,'run-unresolved');
  await publishRecord(guard,'run-outcome',command.runId,signed({schemaVersion:1,recordType:'invocation-outcome',operationId:command.runId,intentDigest:intent.digest,finishedAt:time(),facts:result.facts}));
  requireInvocation(result.startedRecordSaved&&result.facts.closeObserved&&result.facts.exitObserved&&result.facts.outcome==='closed','run-outcome-unknown');
  return result.facts.exitCode??2;
 }finally{await closeGuard(guard);}
}
