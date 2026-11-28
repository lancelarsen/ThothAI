import {createHash} from 'node:crypto';
import {digestRecord} from '../../contracts/src/reconciliation.js';
import {parseJson,keys,recordBytes,requireInvocation,INVOCATION_BOUNDS} from './records.js';
import {RegistryGuard,type RegistrySnapshot} from './registry-guard.js';
export function signed<T extends Record<string,unknown>>(body:T):T&{digest:string}{return {...body,digest:digestRecord(body)};}
export function snapshotBytes(snapshot:RegistrySnapshot):Buffer{
 keys(snapshot,['Path','Identity','Sha256','ContentBase64','SecuritySha256','Attributes']);
 requireInvocation(typeof snapshot.ContentBase64==='string'&&snapshot.ContentBase64.length<=Math.ceil(INVOCATION_BOUNDS.recordBytes/3)*4,'record-bound');
 const bytes=Buffer.from(snapshot.ContentBase64,'base64');requireInvocation(bytes.toString('base64')===snapshot.ContentBase64&&createHash('sha256').update(bytes).digest('hex')===snapshot.Sha256,'record-bytes');return bytes;
}
export function parseSigned(snapshot:RegistrySnapshot,fields:string[]):Record<string,unknown>{const value=parseJson(snapshotBytes(snapshot),INVOCATION_BOUNDS.recordBytes);keys(value,[...fields,'digest']);const {digest,...body}=value;requireInvocation(digest===digestRecord(body),'record-digest');return value;}
export async function readRecord(guard:RegistryGuard,kind:string,key:string):Promise<RegistrySnapshot|null>{return guard.request('read',{kind,key});}
export async function publishRecord(guard:RegistryGuard,kind:string,key:string,value:unknown):Promise<RegistrySnapshot>{
 const bytes=recordBytes(value),sha256=createHash('sha256').update(bytes).digest('hex');
 const existing=await readRecord(guard,kind,key);if(existing){requireInvocation(snapshotBytes(existing).equals(bytes),'registration-conflict');return existing;}
 const stage=await guard.request<RegistrySnapshot>('stage',{kind,key,contentBase64:bytes.toString('base64'),sha256});requireInvocation(snapshotBytes(stage).equals(bytes),'stage-bytes');
 const final=await guard.request<RegistrySnapshot>('commit',{kind,key,stage:stage.Path,sha256,identity:stage.Identity,securitySha256:stage.SecuritySha256,attributes:stage.Attributes});requireInvocation(snapshotBytes(final).equals(bytes),'publication-unconfirmed');return final;
}
export async function finishStage(guard:RegistryGuard,kind:string,key:string,stage:RegistrySnapshot):Promise<void>{await guard.request('commit',{kind,key,stage:stage.Path,sha256:stage.Sha256,identity:stage.Identity,securitySha256:stage.SecuritySha256,attributes:stage.Attributes});}
