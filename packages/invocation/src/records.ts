import {win32,posix} from 'node:path';
import {parseProposalJson} from '../../contracts/src/core-proposal.js';
import {canonicalJson,digestRecord} from '../../contracts/src/reconciliation.js';
import {parseHelperPin,type HelperPinV1} from '../../contracts/src/helper-pin.js';
import type {ClosureManifest} from '../../binding/src/index.js';

export const INVOCATION_BOUNDS=Object.freeze({requestBytes:128*1024,recordBytes:8*1024*1024,files:8192,packageBytes:512*1024*1024,executableBytes:192*1024*1024,arguments:128,argumentBytes:32*1024,defaultDeadlineMs:300000,maxDeadlineMs:3600000});
export class InvocationError extends Error {constructor(readonly code:string){super(code);this.name='InvocationError';}}
export function requireInvocation(value:unknown,code:string):asserts value {if(!value)throw new InvocationError(code);}
export function keys(value:unknown,expected:readonly string[]):asserts value is Record<string,unknown>{requireInvocation(value!==null&&typeof value==='object'&&!Array.isArray(value),'invalid-record');requireInvocation(Object.keys(value).sort().join('\0')===[...expected].sort().join('\0'),'unknown-record-fields');}
export function id(value:unknown):asserts value is string {requireInvocation(typeof value==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(value)&&!/[\r\n]/.test(value)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value),'invalid-id');}
export function sha(value:unknown):asserts value is string {requireInvocation(typeof value==='string'&&value.length===64&&/^[a-f0-9]{64}$/.test(value),'invalid-hash');}
export function localPath(value:unknown):asserts value is string {if(typeof value==='string'&&value.startsWith('/')){posixPath(value);return;}requireInvocation(typeof value==='string'&&value.length<=4096&&/^[A-Za-z]:\\/.test(value)&&win32.normalize(value)===value&&!/[\x00-\x1f<>"|?*]/.test(value)&&!value.slice(2).includes(':')&&!value.split('\\').some(part=>/[ .]$/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)),'invalid-local-path');}
/** Paths are validated by their syntax so old Windows records remain readable. */
export function posixPath(value:unknown):asserts value is string {
 requireInvocation(typeof value==='string'&&value.length<=4096&&value.startsWith('/')&&!value.startsWith('//')&&posix.normalize(value)===value&&!/[\x00-\x1f]/.test(value),'invalid-local-path');
}
export function supportedInvocationPlatform(platform:string,arch:string):boolean {
 return (platform==='win32'&&arch==='x64')||(['darwin','linux'].includes(platform)&&['x64','arm64'].includes(arch));
}
function freeze<T>(value:T):T{const queue:unknown[]=[value];for(let at=0;at<queue.length;at++){const item=queue[at];if(item&&typeof item==='object'){queue.push(...Object.values(item));Object.freeze(item);}}return value;}
export function parseJson(bytes:Buffer,limit:number):unknown {try{return parseProposalJson(bytes,limit);}catch{throw new InvocationError('invalid-json');}}
export interface Association {projectRoot:string;projectId:string;checkoutId:string;storageRoot:string}
function association(value:unknown):asserts value is Association|null{if(value===null)return;keys(value,['projectRoot','projectId','checkoutId','storageRoot']);localPath(value.projectRoot);localPath(value.storageRoot);id(value.projectId);id(value.checkoutId);}
interface RegistrationBase {schemaVersion:1|2;recordType:'invocation-registration-request';bindingId:string;node:{executable:string;expectedSha256:string};helper:{root:string;expectedPinDigest:string};git:{executable:string;expectedSha256:string};association:Association|null}
export type RegistrationRequest=RegistrationBase&({schemaVersion:1;powershell:{executable:string;expectedSha256:string}}|{schemaVersion:2;python:{executable:string;expectedSha256:string};codex:{executable:string;sha256:string;version:string}});
export function runtimeTool(value:RegistrationRequest):{executable:string;expectedSha256:string};
export function runtimeTool(value:InvocationBinding):ExecutableIdentity;
export function runtimeTool(value:RegistrationRequest|InvocationBinding):{executable:string;expectedSha256:string}|ExecutableIdentity {
 return value.schemaVersion===2?value.python:value.powershell;
}
export function parseRegistration(bytes:Buffer):RegistrationRequest{
 const v=parseJson(bytes,INVOCATION_BOUNDS.requestBytes) as Record<string,unknown>;const tool=v?.schemaVersion===2?'python':'powershell';keys(v,['schemaVersion','recordType','bindingId','node','helper',tool,'git','association',...(v?.schemaVersion===2?['codex']:[])]);requireInvocation((v.schemaVersion===1||v.schemaVersion===2)&&v.recordType==='invocation-registration-request','unsupported-record');id(v.bindingId);
 for(const item of [v.node,v[tool],v.git]){keys(item,['executable','expectedSha256']);localPath(item.executable);sha(item.expectedSha256);}
 if(v.schemaVersion===2){keys(v.codex,['executable','sha256','version']);localPath(v.codex.executable);sha(v.codex.sha256);requireInvocation(v.codex.version==='0.171.0','unsupported-codex-runtime');}
 keys(v.helper,['root','expectedPinDigest']);localPath(v.helper.root);sha(v.helper.expectedPinDigest);association(v.association);
 return freeze(v as unknown as RegistrationRequest);
}
export interface FileObservation {dev:string;ino:string;size:string;mtimeNs:string;ctimeNs:string;nlink:string}
export interface ExecutableIdentity {executable:string;sha256:string;bytes:number;observation:FileObservation}
export interface ChildOutcome {pid:number|null;exitObserved:boolean;closeObserved:boolean;exitCode:number|null;signal:string|null;terminationRequested:boolean;terminationAccepted:boolean|null;outcome:'closed'|'launch-failed'|'deadline'|'output-bound'|'unknown'}
interface BindingBase {schemaVersion:1|2;recordType:'invocation-binding';bindingId:string;requestDigest:string;verificationPolicyVersion:1;launchProtocol:'absolute-powershell-v1'|'absolute-python-v1';node:ExecutableIdentity&{nodeVersion:string;platform:string;arch:string};helper:{root:string;entrypoint:'dist/packages/cli/src/main.js';pin:HelperPinV1;closureManifest:ClosureManifest;closureDigest:string};git:ExecutableIdentity;association:Association|null;initialObservation:{observedAt:string;pinDigest:string;child:ChildOutcome};digest:string}
export type InvocationBinding=BindingBase&({schemaVersion:1;launchProtocol:'absolute-powershell-v1';powershell:ExecutableIdentity}|{schemaVersion:2;launchProtocol:'absolute-python-v1';python:ExecutableIdentity;codex:ExecutableIdentity&{version:string}});
function observation(v:unknown):void {keys(v,['dev','ino','size','mtimeNs','ctimeNs','nlink']);for(const value of Object.values(v))requireInvocation(typeof value==='string'&&/^-?\d{1,32}$/.test(value),'invalid-observation');}
function executable(v:unknown,node=false,codex=false):void{keys(v,['executable','sha256','bytes','observation',...(node?['nodeVersion','platform','arch']:[]),...(codex?['version']:[])]);localPath(v.executable);sha(v.sha256);requireInvocation(Number.isSafeInteger(v.bytes)&&(v.bytes as number)>0&&(v.bytes as number)<=(codex?512*1024*1024:INVOCATION_BOUNDS.executableBytes),'invalid-executable-size');observation(v.observation);}
function closure(v:unknown):void {
 keys(v,['schemaVersion','roots','edges','absentPaths','protocol']);requireInvocation(v.schemaVersion===1&&v.protocol===1,'unsupported-protocol');requireInvocation(Array.isArray(v.roots)&&v.roots.length>0&&v.roots.length<=65&&Array.isArray(v.edges)&&v.edges.length<=256&&Array.isArray(v.absentPaths)&&v.absentPaths.length<=32768,'invalid-closure');
 let count=0,total=0;const roots=new Set<string>();
 for(const root of v.roots){keys(root,['root','files','observation']);localPath(root.root);requireInvocation(!roots.has(root.root),'duplicate-root');roots.add(root.root);observation(root.observation);requireInvocation(Array.isArray(root.files),'invalid-files');const paths=new Set<string>();for(const file of root.files){keys(file,['path','sha256','sizeBytes','observation']);requireInvocation(typeof file.path==='string'&&file.path.length<=4096&&!file.path.startsWith('/')&&!file.path.includes('\\')&&!file.path.includes(':')&&!file.path.split('/').some(p=>!p||p==='.'||p==='..')&&!paths.has(file.path),'invalid-file-path');paths.add(file.path);sha(file.sha256);requireInvocation(Number.isSafeInteger(file.sizeBytes)&&(file.sizeBytes as number)>=0&&(file.sizeBytes as number)<=8*1024*1024,'invalid-file-size');count++;total+=file.sizeBytes as number;observation(file.observation);}}
 requireInvocation(count<=INVOCATION_BOUNDS.files&&total<=INVOCATION_BOUNDS.packageBytes,'closure-bound');
 for(const edge of v.edges){keys(edge,['fromRoot','name','toRoot']);localPath(edge.fromRoot);localPath(edge.toRoot);requireInvocation(roots.has(edge.fromRoot)&&roots.has(edge.toRoot)&&typeof edge.name==='string'&&edge.name.length<=214,'invalid-edge');}
 for(const path of v.absentPaths)localPath(path);
}
export function parseBinding(bytes:Buffer):InvocationBinding{
 const v=parseJson(bytes,INVOCATION_BOUNDS.recordBytes) as Record<string,unknown>;const tool=v?.schemaVersion===2?'python':'powershell';keys(v,['schemaVersion','recordType','bindingId','requestDigest','verificationPolicyVersion','launchProtocol','node','helper',tool,'git','association','initialObservation','digest',...(v?.schemaVersion===2?['codex']:[])]);
 requireInvocation((v.schemaVersion===1||v.schemaVersion===2)&&v.recordType==='invocation-binding'&&v.verificationPolicyVersion===1&&v.launchProtocol===(v.schemaVersion===2?'absolute-python-v1':'absolute-powershell-v1'),'unsupported-record');id(v.bindingId);sha(v.requestDigest);sha(v.digest);executable(v.node,true);executable(v[tool]);executable(v.git);association(v.association);
 if(v.schemaVersion===2){executable(v.codex,false,true);requireInvocation((v.codex as {version:unknown}).version==='0.171.0','unsupported-codex-runtime');}
 keys(v.helper,['root','entrypoint','pin','closureManifest','closureDigest']);localPath(v.helper.root);requireInvocation(v.helper.entrypoint==='dist/packages/cli/src/main.js','unsupported-entrypoint');const pin=parseHelperPin(v.helper.pin);closure(v.helper.closureManifest);sha(v.helper.closureDigest);requireInvocation(digestRecord(v.helper.closureManifest)===v.helper.closureDigest,'closure-digest');
 const node=v.node as unknown as InvocationBinding['node'];requireInvocation(v.schemaVersion===1?node.platform==='win32'&&node.arch==='x64':['darwin','linux'].includes(node.platform)&&['x64','arm64'].includes(node.arch),'binding-platform-mismatch');requireInvocation(node.nodeVersion===pin.runtime.nodeVersion&&node.platform===pin.runtime.platform&&node.arch===pin.runtime.arch&&node.sha256===pin.runtime.executableSha256,'runtime-pin-mismatch');
 keys(v.initialObservation,['observedAt','pinDigest','child']);requireInvocation(typeof v.initialObservation.observedAt==='string'&&v.initialObservation.observedAt.length<=40&&Number.isFinite(Date.parse(v.initialObservation.observedAt)),'invalid-time');requireInvocation(v.initialObservation.pinDigest===pin.digest,'initial-pin-mismatch');
 const child=v.initialObservation.child;keys(child,['pid','exitObserved','closeObserved','exitCode','signal','terminationRequested','terminationAccepted','outcome']);requireInvocation(Number.isSafeInteger(child.pid)&&(child.pid as number)>0&&child.exitObserved===true&&child.closeObserved===true&&child.exitCode===0&&child.signal===null&&child.terminationRequested===false&&child.terminationAccepted===null&&child.outcome==='closed','initial-child-unconfirmed');
 const {digest,...body}=v;requireInvocation(digestRecord(body)===digest,'record-digest');return freeze(v as unknown as InvocationBinding);
}
export function recordBytes(value:unknown):Buffer {const bytes=Buffer.from(canonicalJson(value)+'\n');requireInvocation(bytes.length<=INVOCATION_BOUNDS.recordBytes,'record-bound');return bytes;}
export function parseRunArguments(args:readonly string[]):readonly string[]{requireInvocation(args.length>0&&args.length<=INVOCATION_BOUNDS.arguments&&args.every(a=>typeof a==='string'&&!a.includes('\0')&&!a.startsWith('--native-codex')&&!a.startsWith('--native-python')&&!a.startsWith('--native-powershell')&&!a.startsWith('--native-git'))&&args.reduce((n,a)=>n+Buffer.byteLength(a),0)<=INVOCATION_BOUNDS.argumentBytes,'invalid-arguments');return Object.freeze([...args]);}
