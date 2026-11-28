import { canonicalJson, digestRecord } from "./reconciliation.js";

export interface HelperComponent {name:string;version:string;contentDigest:string;fileCount:number;totalBytes:number}
export interface HelperPinV1 {
  schemaVersion:1;recordType:"helper-pin";manifestPolicyVersion:1;
  package:HelperComponent&{name:"thoth-workspace";entrypoint:"dist/packages/cli/src/main.js"};
  runtime:{nodeVersion:string;platform:string;arch:string;executableSha256:string};
  canonicalBundleDigest:string;
  dependencies:(HelperComponent&{id:string})[];
  resolutions:{from:string;name:string;to:string}[];
  digest:string;
}
const sha=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const name=(value:unknown):value is string=>typeof value==="string"&&/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(value)&&value.length<=214;
const version=(value:unknown):value is string=>typeof value==="string"&&/^[0-9][A-Za-z0-9.+-]{0,127}$/.test(value);
function check(value:unknown,message:string):asserts value{if(!value)throw new TypeError(message);}
function object(value:unknown,keys:string[]):asserts value is Record<string,unknown>{check(value!==null&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===keys.sort().join(","),"Invalid helper pin fields.");}
function component(value:Record<string,unknown>):void{
  check(name(value.name)&&version(value.version)&&sha(value.contentDigest),"Invalid helper component identity.");
  check(Number.isSafeInteger(value.fileCount)&&(value.fileCount as number)>0&&(value.fileCount as number)<=4096&&Number.isSafeInteger(value.totalBytes)&&(value.totalBytes as number)>0&&(value.totalBytes as number)<=128*1024*1024,"Invalid helper component bounds.");
}
function freeze<T>(value:T):T{if(value&&typeof value==="object"){for(const item of Object.values(value))freeze(item);Object.freeze(value);}return value;}

/** Validate a portable requested pin, not publisher authenticity or installed ownership. */
export function parseHelperPin(input:unknown):HelperPinV1 {
  const serialized=canonicalJson(input);check(Buffer.byteLength(serialized)<=1024*1024,"Helper pin exceeds 1 MiB.");
  const value:unknown=JSON.parse(serialized);
  object(value,["schemaVersion","recordType","manifestPolicyVersion","package","runtime","canonicalBundleDigest","dependencies","resolutions","digest"]);
  check(value.schemaVersion===1&&value.recordType==="helper-pin"&&value.manifestPolicyVersion===1,"Unsupported helper pin version.");
  object(value.package,["name","version","entrypoint","contentDigest","fileCount","totalBytes"]);component(value.package);
  check(value.package.name==="thoth-workspace"&&value.package.entrypoint==="dist/packages/cli/src/main.js","Unexpected helper package or entrypoint.");
  object(value.runtime,["nodeVersion","platform","arch","executableSha256"]);
  check(version(value.runtime.nodeVersion)&&typeof value.runtime.platform==="string"&&["win32","linux","darwin"].includes(value.runtime.platform)&&typeof value.runtime.arch==="string"&&["x64","arm64"].includes(value.runtime.arch)&&sha(value.runtime.executableSha256),"Invalid helper runtime identity.");
  check(sha(value.canonicalBundleDigest)&&sha(value.digest)&&Array.isArray(value.dependencies)&&value.dependencies.length<=64&&Array.isArray(value.resolutions)&&value.resolutions.length<=256,"Invalid helper pin digests or graph bounds.");
  const ids=new Map<string,string>();
  for(const item of value.dependencies){
    object(item,["id","name","version","contentDigest","fileCount","totalBytes"]);component(item);
    const {id,...body}=item;check(sha(id)&&id===digestRecord(body)&&!ids.has(id),"Invalid or duplicate dependency component.");ids.set(id,item.name as string);
  }
  const edges=new Set<string>();
  for(const edge of value.resolutions){
    object(edge,["from","name","to"]);
    check(typeof edge.from==="string"&&(edge.from==="helper"||ids.has(edge.from))&&name(edge.name)&&typeof edge.to==="string"&&ids.get(edge.to)===edge.name,"Invalid dependency resolution edge.");
    const key=`${edge.from}/${edge.name}`;check(!edges.has(key),"Duplicate dependency resolution.");edges.add(key);
  }
  const reachable=new Set(["helper"]);
  for(let pass=0;pass<=ids.size;pass++)for(const edge of value.resolutions as HelperPinV1["resolutions"])if(reachable.has(edge.from))reachable.add(edge.to);
  check([...ids.keys()].every(id=>reachable.has(id)),"Unreachable dependency component.");
  check((value.dependencies as HelperPinV1["dependencies"]).map(item=>item.id).join(",")===[...ids.keys()].sort().join(","),"Dependency components must be sorted.");
  const ordered=(value.resolutions as HelperPinV1["resolutions"]).map(edge=>`${edge.from}\0${edge.name}`);
  check(ordered.join("\n")===[...ordered].sort().join("\n"),"Dependency resolutions must be sorted.");
  const {digest,...unsigned}=value;check(digest===digestRecord(unsigned),"Helper pin digest does not match its contents.");
  return freeze(value as unknown as HelperPinV1);
}
