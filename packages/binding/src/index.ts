import { ROLE_ALIAS_SKILLS } from "../../contracts/src/index.js";
import { lstat, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseHelperPin, type HelperComponent, type HelperPinV1 } from "../../contracts/src/helper-pin.js";
import { contentOf,digestRecord } from "../../contracts/src/reconciliation.js";
import { canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";
import { PROJECT_ACTION_SKILLS } from "../../contracts/src/sync.js";
import { CANONICAL_ASSET_PATHS } from "../../render/src/index.js";
import { supportsNodeVersion,SUPPORTED_NODE_MESSAGE } from "./runtime-policy.js";

export const HELPER_PIN_PATH=".thoth/helper-pin.json";
const shipped=["dist/packages/cli/src","dist/packages/contracts/src","dist/packages/contracts/schemas","dist/packages/discovery/src","dist/packages/filesystem/src","packages/filesystem/native/windows","packages/filesystem/native/posix","skills/thoth-discover","skills/thoth-plan","skills/thoth-goal","skills/thoth-review","skills/thoth-doctor","skills/thoth","agents","dist/packages/render/src","dist/packages/codex/src","dist/packages/reconcile/src","dist/packages/transactions/src","dist/packages/binding/src","dist/packages/setup/src","README.md","LICENSE","skills/thoth-learn","skills/thoth-recall","skills/thoth-humanize","dist/packages/memory/src","dist/packages/history/src","dist/packages/sync/src","dist/packages/detach/src","dist/packages/core-proposals/src","dist/packages/coordination/src","release/catalog.json","skills/thoth-sync","THIRD_PARTY_NOTICES.md","release/notices.json","release/licenses","dist/packages/invocation/src","packages/invocation/native/windows","packages/invocation/native/posix","skills/thoth-coordinator","skills/thoth-chief","skills/thoth-sage","skills/thoth-architect","skills/thoth-designer","skills/thoth-developer","skills/thoth-qa","skills/thoth-documentation","skills/thoth-scribe","skills/thoth-researcher","skills/thoth-security","skills/thoth-gatekeeper","skills/thoth-commands",...ROLE_ALIAS_SKILLS.map(name=>"skills/"+name),...PROJECT_ACTION_SKILLS.map(name=>"skills/"+name)];
interface FileEntry {path:string;sha256:string;sizeBytes:number}
interface PackageMetadata {name:string;version:string;type?:string;main?:string;exports?:unknown;imports?:unknown;bundleDependencies?:unknown;bundledDependencies?:unknown;dependencies?:Record<string,string>;optionalDependencies?:Record<string,string>;peerDependencies?:Record<string,string>;files?:string[];bin?:Record<string,string>}
export class HelperInspectionError extends Error{constructor(readonly code:string,message:string){super(message);this.name="HelperInspectionError";}}
function check(value:unknown,code:string,message:string):asserts value{if(!value)throw new HelperInspectionError(code,message);}
async function metadata(root:string):Promise<PackageMetadata>{
  const file=await readArtifact(root,"package.json");check(file,"missing-package","Selected helper component has no package metadata.");
  const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(file.bytes)) as PackageMetadata;
  check(value&&typeof value==="object"&&typeof value.name==="string"&&typeof value.version==="string","invalid-package","Invalid helper component metadata.");
  check(value.exports===undefined&&value.imports===undefined&&value.bundleDependencies===undefined&&value.bundledDependencies===undefined,"module-policy","Package export/import maps and bundled dependencies require a separate binding policy.");return value;
}
async function manifest(root:string,roots:string[]):Promise<FileEntry[]>{
  const files:FileEntry[]=[];let total=0;
  const visit=async(path:string,depth:number):Promise<void>=>{
    check(depth<=24&&files.length<4096,"scan-bound","Helper component exceeds the supported scan bounds.");
    const info=await lstat(join(root,path));check(!info.isSymbolicLink(),"linked-component","Linked entries within helper components are unsupported.");
    if(info.isDirectory()){
      for(const name of (await readdir(join(root,path))).sort()){
        // Dependency packages may contain their own dependency directory. Those
        // packages are measured through actual resolution edges, not layout.
        if(name==="node_modules"){check(path==="","nested-module-scope","Unexpected nested module lookup directory.");continue;}
        check(name!==".npmignore","package-ignore","Custom package exclusion files require a separate shipped-file policy.");
        await visit(path?`${path}/${name}`:name,depth+1);
      }
    }else{
      const file=await readArtifact(root,path,{maxBytes:8*1024*1024});check(file,"missing-component","A helper file disappeared during inspection.");
      total+=file.sizeBytes;check(total<=128*1024*1024,"scan-bound","Helper component exceeds the supported byte bound.");
      files.push({path,sha256:file.sha256,sizeBytes:file.sizeBytes});
    }
  };
  for(const path of roots)await visit(path,0);
  return files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
function component(meta:PackageMetadata,files:FileEntry[]):HelperComponent{return {name:meta.name,version:meta.version,contentDigest:digestRecord(files),fileCount:files.length,totalBytes:files.reduce((sum,file)=>sum+file.sizeBytes,0)};}
async function dependencyRoot(parent:string,name:string):Promise<string>{
  check(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name),"dependency-name","Unsupported dependency name.");
  let path:string;
  try{path=createRequire(join(parent,"package.json")).resolve(name);}catch{throw new HelperInspectionError("unresolved-dependency","A declared runtime dependency could not be resolved from its owning package.");}
  check(isAbsolute(path),"dependency-root","Runtime dependencies must resolve to installed package files.");
  let directory=dirname(path);
  for(let count=0;count<24;count++){
    const parts=name.split("/"),scoped=parts.length===2;
    const container=scoped?dirname(dirname(directory)):dirname(directory);
    if(basename(directory)===parts.at(-1)&&(!scoped||basename(dirname(directory))===parts[0])&&basename(container)==="node_modules"){
      const meta=await metadata(directory);check(meta.name===name,"dependency-root","Dependency aliases or mismatched package metadata are unsupported.");return canonicalProjectRoot(directory);
    }
    const next=dirname(directory);check(next!==directory,"dependency-root","Could not identify the resolved dependency package.");directory=next;
  }
  throw new HelperInspectionError("dependency-root","Resolved dependency exceeds the supported ancestor bound.");
}
function declared(meta:PackageMetadata):string[]{
  const names=new Set<string>();
  for(const field of [meta.dependencies,meta.optionalDependencies,meta.peerDependencies]){
    if(field===undefined)continue;
    check(field!==null&&typeof field==="object"&&!Array.isArray(field)&&Object.values(field).every(value=>typeof value==="string"),"dependency-metadata","Invalid runtime dependency metadata.");
    for(const name of Object.keys(field))names.add(name);
  }
  return [...names].sort();
}
export interface HelperInspection {pin:HelperPinV1;localHint:{packageRoot:string;entrypoint:string;runtimeExecutable:string;pinDigest:string;protectedPaths:string[]};limitations:string[]}

/** Inspect this already loaded helper only. No expected-pin or project-selected
 * path is ever resolved, imported, executed, installed, or repaired. */
export interface ClosureManifest {
  schemaVersion:1;
  roots:{root:string;files:(FileEntry&{observation:Record<string,string>})[];observation:Record<string,string>}[];
  edges:{fromRoot:string;name:string;toRoot:string}[];
  absentPaths:string[];
  protocol:number|null;
}
async function observation(path:string):Promise<Record<string,string>>{
  const stat=await lstat(path,{bigint:true});
  return Object.fromEntries(["dev","ino","size","mtimeNs","ctimeNs","nlink"].map(key=>[key,String(stat[key as keyof typeof stat])]));
}
/** Launcher-owned data scan: never import modules from the target helper. */
export async function measureHelperClosure(selected:{root:string;nodeExecutable:string;nodeVersion:string;platform:string;arch:string}):Promise<{inspection:HelperInspection;closure:ClosureManifest}>{
  try{
    check(supportsNodeVersion(selected.nodeVersion),"runtime-version",SUPPORTED_NODE_MESSAGE);
    const root=await canonicalProjectRoot(selected.root),meta=await metadata(root);
    check(meta.name==="thoth-workspace"&&meta.type==="module"&&meta.main===undefined&&meta.bin?.thoth==="dist/packages/cli/src/main.js"&&Object.keys(meta.bin).length===1&&Array.isArray(meta.files)&&digestRecord([...meta.files].sort())===digestRecord([...shipped].sort()),"package-layout","The current helper does not match the supported shipped-file layout.");
    const topNames=await readdir(root);
    check(!topNames.includes(".npmignore")&&!topNames.some(name=>/^(?:readme|license|licence|copying)/i.test(name)&&name!=="README.md"&&name!=="LICENSE"),"package-layout","Additional automatically packaged metadata requires an updated shipped-file policy.");
    const roots=["package.json",...shipped],ownFiles=await manifest(root,roots),own=component(meta,ownFiles);
    const parents=new Set<string>();
    for(const file of ownFiles){let parent=dirname(join(root,file.path));while(parent!==root){parents.add(parent);const next=dirname(parent);check(next!==parent,"package-layout","Helper file escaped its package root.");parent=next;}}
    // Intermediate package scopes can change importer behavior without being
    // included in the shipped src/schema roots. This policy permits only the
    // package root's scope and dependency lookup directory.
    const checkScopes=async():Promise<void>=>{
      for(const parent of parents)for(const name of ["node_modules","package.json"]){
        try{await lstat(join(parent,name));throw new HelperInspectionError("nested-module-scope","Unexpected module lookup directory or package scope within the helper.");}
        catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
      }
    };
    await checkScopes();
    const scans=new Map<string,{meta:PackageMetadata;files:FileEntry[];id:string}>();
    const queue=[root],edges:{fromRoot:string;name:string;toRoot:string}[]=[];
    for(let index=0;index<queue.length;index++){
      const current=queue[index]!,owner=current===root?meta:scans.get(current)!.meta;
      for(const name of declared(owner)){
        check(edges.length<256,"graph-bound","Runtime dependency graph is too large.");
        const target=await dependencyRoot(current,name);check(target!==root,"dependency-cycle","A dependency resolves back to the helper package.");
        if(!scans.has(target)){
          check(scans.size<64,"graph-bound","Too many runtime dependency components.");
          const targetMeta=await metadata(target);check((targetMeta.type??"commonjs")==="commonjs"&&!targetMeta.main?.endsWith(".mjs"),"module-policy","ESM dependency resolution needs a separate binding policy.");
          const files=await manifest(target,[""]),id=digestRecord(component(targetMeta,files));scans.set(target,{meta:targetMeta,files,id});queue.push(target);
        }
        edges.push({fromRoot:current,name,toRoot:target});
      }
    }
    const canonicalFiles=[];
    for(const path of CANONICAL_ASSET_PATHS){const file=await readArtifact(root,path);check(file,"missing-canonical","Canonical helper asset is missing.");canonicalFiles.push({path,content:contentOf(file.bytes)});}
    const canonical={digest:digestRecord({packageName:meta.name,version:meta.version,files:canonicalFiles})};
    // A second complete observation detects ordinary changes during the scan.
    check(digestRecord(await manifest(root,roots))===digestRecord(ownFiles),"helper-changed","Helper files changed during inspection.");
    check(digestRecord(await metadata(root))===digestRecord(meta),"helper-changed","Helper metadata changed during inspection.");
    for(const [path,scan] of scans){
      check(digestRecord(await manifest(path,[""]))===digestRecord(scan.files)&&digestRecord(await metadata(path))===digestRecord(scan.meta),"helper-changed","Runtime dependency files changed during inspection.");
    }
    for(const edge of edges)check(await dependencyRoot(edge.fromRoot,edge.name)===edge.toRoot,"helper-changed","Runtime dependency resolution changed during inspection.");
    await checkScopes();
    const runtimeRoot=await canonicalProjectRoot(dirname(selected.nodeExecutable)),runtime=await readArtifact(runtimeRoot,basename(selected.nodeExecutable),{maxBytes:192*1024*1024});check(runtime,"runtime-missing","The running Node executable could not be inspected.");
    const components=new Map([...scans.values()].map(scan=>[scan.id,{...component(scan.meta,scan.files),id:scan.id}]));
    const resolutions=edges.map(edge=>({from:edge.fromRoot===root?"helper":scans.get(edge.fromRoot)!.id,name:edge.name,to:scans.get(edge.toRoot)!.id}));
    const uniqueEdges=new Map<string,HelperPinV1["resolutions"][number]>();
    for(const edge of resolutions){const key=`${edge.from}\0${edge.name}`,previous=uniqueEdges.get(key);check(!previous||previous.to===edge.to,"ambiguous-resolution","Identical dependency components resolve differently in this layout.");uniqueEdges.set(key,edge);}
    const unsigned={schemaVersion:1 as const,recordType:"helper-pin" as const,manifestPolicyVersion:1 as const,package:{...own,name:"thoth-workspace" as const,entrypoint:"dist/packages/cli/src/main.js" as const},runtime:{nodeVersion:selected.nodeVersion,platform:selected.platform,arch:selected.arch,executableSha256:runtime.sha256},canonicalBundleDigest:canonical.digest,dependencies:[...components.values()].sort((a,b)=>a.id<b.id?-1:1),resolutions:[...uniqueEdges].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,edge])=>edge)};
    const pin=parseHelperPin({...unsigned,digest:digestRecord(unsigned)});
    const inspection:HelperInspection={pin,localHint:{packageRoot:root,entrypoint:join(root,pin.package.entrypoint),runtimeExecutable:join(runtimeRoot,basename(selected.nodeExecutable)),pinDigest:pin.digest,protectedPaths:[...roots.map(path=>join(root,path)),...scans.keys()]},limitations:["This measures the selected helper and runtime bytes, not publisher authenticity, loaded-code integrity, operating-system libraries, or PowerShell runtime identity.","The local hint is descriptive and must not authorize execution. A project pin is requested state until compared with trusted installed ownership.","The pin has no absolute paths but identifies this runtime version, platform, architecture, and executable; a different runtime requires an explicit binding update."]};
    const measuredRoots=[{root,files:ownFiles},...[...scans].map(([root,scan])=>({root,files:scan.files}))];
    check(measuredRoots.reduce((n,item)=>n+item.files.length,0)<=8192&&measuredRoots.reduce((n,item)=>n+item.files.reduce((v,f)=>v+f.sizeBytes,0),0)<=512*1024*1024,"closure-bound","Invocation closure exceeds its aggregate bound.");
    const closure:ClosureManifest={schemaVersion:1,roots:[],edges,absentPaths:[...parents].flatMap(parent=>[join(parent,"node_modules"),join(parent,"package.json")]).sort(),protocol:typeof (meta as PackageMetadata&{thothInvocationProtocol?:number}).thothInvocationProtocol==="number"?(meta as PackageMetadata&{thothInvocationProtocol:number}).thothInvocationProtocol:null};
    for(const item of measuredRoots){const files=[];for(const file of item.files)files.push({...file,observation:await observation(join(item.root,file.path))});closure.roots.push({root:item.root,files,observation:await observation(item.root)});}
    check(Buffer.byteLength(JSON.stringify(closure))<=8*1024*1024,"closure-bound","Invocation closure record exceeds its bound.");
    return {inspection,closure};
  }catch(error){if(error instanceof HelperInspectionError)throw error;throw new HelperInspectionError("inspection-failed","The selected helper could not be inspected completely.");}
}

export async function inspectCurrentHelper():Promise<HelperInspection>{
  check(!process.env.NODE_OPTIONS&&!process.env.NODE_PATH&&!process.env.NODE_PRESERVE_SYMLINKS&&process.execArgv.length===0,"runtime-flags","Custom Node options, lookup variables, or interpreter flags are not supported by this binding policy.");
  return (await measureHelperClosure({root:fileURLToPath(new URL("../../../../",import.meta.url)),nodeExecutable:process.execPath,nodeVersion:process.versions.node,platform:process.platform,arch:process.arch})).inspection;
}

export async function verifyCurrentHelper(expected:unknown):Promise<{schemaVersion:1;status:"matching-requested-pin"|"mismatch"|"unsupported";expectedDigest:string;actualDigest:string|null;differences:string[];limitations:string[]}>{
  const pin=parseHelperPin(expected);
  try{
    const current=await inspectCurrentHelper(),actual=current.pin,differences:string[]=[];
    for(const key of ["package","runtime","canonicalBundleDigest","dependencies","resolutions"] as const)if(digestRecord(pin[key])!==digestRecord(actual[key]))differences.push(key);
    return {schemaVersion:1,status:pin.digest===actual.digest?"matching-requested-pin":"mismatch",expectedDigest:pin.digest,actualDigest:actual.digest,differences,limitations:current.limitations};
  }catch(error){if(!(error instanceof HelperInspectionError))throw error;return {schemaVersion:1,status:"unsupported",expectedDigest:pin.digest,actualDigest:null,differences:[error.code],limitations:[error.message,"No pin path was executed and no mismatch was repaired."]};}
}
