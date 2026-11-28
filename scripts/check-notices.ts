import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {inspectCurrentHelper,type HelperInspection} from '../packages/binding/src/index.js';
import {parseHelperPin} from '../packages/contracts/src/helper-pin.js';
import {readArtifact} from '../packages/filesystem/src/project-files.js';

const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
interface NoticeFile {path:string;sha256:string;bytes:number}
interface DependencyNotice {name:string;version:string;license:string;packageMetadataSha256:string;licenseFile:string;licenseSha256:string;noticePath:string;sourceUrl:string}
export interface NoticeInventory {schemaVersion:1;scope:string;provenanceManifestSha256:string;files:NoticeFile[];sources:Array<{id:string;noticePath:string;sourceUrl:string;inspectedRevision:string;incorporatedRevision:string|null;kind:string;scope:string}>;dependencies:DependencyNotice[];unresolvedFindings:string[]}
export interface NoticeObservations {files:Map<string,{sha256:string;bytes:number}>;dependencies:Array<{name:string;version:string;license:unknown;packageMetadataSha256:string;licenseFile:string;licenseSha256:string}>}
function check(value:unknown,message:string):asserts value {if(!value)throw new Error(message);}
function path(value:unknown):value is string{return typeof value==='string'&&/^[a-zA-Z0-9_.\/-]+$/.test(value)&&!value.startsWith('/')&&!value.split('/').some(part=>!part||part==='.'||part==='..');}
function sha(value:unknown):value is string{return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);}
export function parseNoticeInventory(value:unknown):NoticeInventory {
 check(value&&typeof value==='object','Invalid notice inventory.');const x=value as NoticeInventory;
 check(x.schemaVersion===1&&typeof x.scope==='string'&&sha(x.provenanceManifestSha256),'Invalid inventory identity.');
 check(Array.isArray(x.files)&&x.files.length>0&&x.files.length<=128&&Array.isArray(x.dependencies)&&x.dependencies.length<=64&&Array.isArray(x.sources)&&x.sources.length<=64&&Array.isArray(x.unresolvedFindings)&&x.unresolvedFindings.every(v=>typeof v==='string'),'Invalid inventory lists.');
 const paths=new Set<string>();for(const file of x.files){check(path(file.path)&&sha(file.sha256)&&Number.isSafeInteger(file.bytes)&&file.bytes>0&&!paths.has(file.path),'Invalid or duplicate notice file.');paths.add(file.path);}
 const ids=new Set<string>();for(const dep of x.dependencies){const id=`${dep.name}@${dep.version}`;check(typeof dep.name==='string'&&typeof dep.version==='string'&&typeof dep.license==='string'&&sha(dep.packageMetadataSha256)&&sha(dep.licenseSha256)&&path(dep.licenseFile)&&paths.has(dep.noticePath)&&!ids.has(id),'Invalid or duplicate dependency notice.');ids.add(id);}
 for(const source of x.sources)check(typeof source.id==='string'&&paths.has(source.noticePath)&&typeof source.sourceUrl==='string'&&source.sourceUrl.startsWith('https://')&&typeof source.inspectedRevision==='string'&&(source.incorporatedRevision===null||typeof source.incorporatedRevision==='string'),'Invalid source notice.');
 return x;
}
/** Mechanical comparison of already measured evidence; no dependency resolution or legal judgment. */
export function validateNotices(input:unknown,pinInput:unknown,observations:NoticeObservations){
 const inventory=parseNoticeInventory(input),pin=parseHelperPin(pinInput),issues:string[]=[];
 for(const file of inventory.files){const actual=observations.files.get(file.path);if(!actual||actual.sha256!==file.sha256||actual.bytes!==file.bytes)issues.push(`Notice or attributed asset differs: ${file.path}`);}
 const declared=new Map(inventory.dependencies.map(d=>[`${d.name}@${d.version}`,d]));
 const resolved=new Set(pin.dependencies.map(d=>`${d.name}@${d.version}`));
 // This bounded inventory maps one notice to one name/version. Distinct
 // measured components cannot share that entry without per-component evidence.
 if(resolved.size!==pin.dependencies.length)issues.push('Ambiguous measured components share a dependency name/version; per-component notice verification is unsupported.');
 for(const id of resolved)if(!declared.has(id))issues.push(`Resolved production dependency lacks a matching notice: ${id}`);
 for(const [id,dep] of declared){
  if(!resolved.has(id))issues.push(`Declared dependency is not in the measured production closure: ${id}`);
  const actual=observations.dependencies.filter(d=>`${d.name}@${d.version}`===id);
  if(!actual.length||actual.some(d=>d.license!==dep.license||d.packageMetadataSha256!==dep.packageMetadataSha256||d.licenseFile!==dep.licenseFile||d.licenseSha256!==dep.licenseSha256))issues.push(`Dependency metadata or license differs: ${id}`);
  if(inventory.files.find(f=>f.path===dep.noticePath)?.sha256!==dep.licenseSha256)issues.push(`Retained dependency notice differs from its license: ${id}`);
 }
 return {schemaVersion:1,mechanicalStatus:issues.length?'failed':'passed',issues,unresolvedFindings:[...inventory.unresolvedFindings],clearance:'not-established',measuredHelperPinDigest:pin.digest};
}
/** Root paths must come from the caller's trusted live helper inspection, never a project hint. */
export async function observeNoticeFiles(root:string,input:unknown,inspection:HelperInspection):Promise<NoticeObservations>{
 const inventory=parseNoticeInventory(input);check(resolve(root)===resolve(inspection.localHint.packageRoot),'Notice root differs from the measured helper root.');
 const files=new Map<string,{sha256:string;bytes:number}>(),dependencies:NoticeObservations['dependencies']=[];
 for(const file of inventory.files){const actual=await readArtifact(root,file.path);if(actual)files.set(file.path,{sha256:actual.sha256,bytes:actual.sizeBytes});}
 // Binding already resolved this closure. Inspect only its supplied protected
 // dependency roots; do not run another package resolver or follow project hints.
 for(const candidate of inspection.localHint.protectedPaths){
  if(resolve(candidate)===resolve(root))continue;
  let metadata:Buffer;
  try{metadata=await readFile(resolve(candidate,'package.json'));}catch(error){if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))continue;throw error;}
  const item=JSON.parse(metadata.toString()) as {name:string;version:string;license:unknown};
  if(!inspection.pin.dependencies.some(d=>d.name===item.name&&d.version===item.version))continue;
  const declaration=inventory.dependencies.find(d=>d.name===item.name&&d.version===item.version);if(!declaration)continue;
  const license=await readArtifact(candidate,declaration.licenseFile);
  dependencies.push({name:item.name,version:item.version,license:item.license,packageMetadataSha256:hash(metadata),licenseFile:declaration.licenseFile,licenseSha256:license?.sha256??''});
 }
 return {files,dependencies};
}
export async function checkCurrentNotices(){
 const before=await inspectCurrentHelper(),root=before.localHint.packageRoot;
 const raw=await readArtifact(root,'release/notices.json');check(raw,'Notice inventory is missing.');
 const inventory=JSON.parse(raw.bytes.toString()),observations=await observeNoticeFiles(root,inventory,before),after=await inspectCurrentHelper();
 check(before.pin.digest===after.pin.digest,'Helper or dependency bytes changed during notice verification.');
 return validateNotices(inventory,after.pin,observations);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const result=await checkCurrentNotices();process.stdout.write(JSON.stringify(result,null,2)+'\n');process.exitCode=result.mechanicalStatus==='passed'?0:1;}
 catch(error){process.stderr.write(JSON.stringify({mechanicalStatus:'failed',error:error instanceof Error?error.message:'Notice verification failed.',clearance:'not-established'})+'\n');process.exitCode=2;}
}
