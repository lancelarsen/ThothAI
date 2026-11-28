import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHelperPin, type HelperComponent, type HelperPinV1 } from "../src/helper-pin.js";
import { digestRecord } from "../src/reconciliation.js";

function dependency(name:string,index:number):HelperPinV1["dependencies"][number]{
  const body:HelperComponent={name,version:"1.0.0",contentDigest:digestRecord({fixture:index}),fileCount:2,totalBytes:100};return {...body,id:digestRecord(body)};
}
function seal(value:HelperPinV1):HelperPinV1{const {digest:_digest,...unsigned}=value;return {...unsigned,digest:digestRecord(unsigned)};}
function order(value:HelperPinV1):HelperPinV1{
  value.dependencies.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  value.resolutions.sort((a,b)=>`${a.from}\0${a.name}`<`${b.from}\0${b.name}`?-1:`${a.from}\0${a.name}`>`${b.from}\0${b.name}`?1:0);return seal(value);
}
function pin():HelperPinV1 {
  const first=dependency("alpha",1),second=dependency("beta",2);
  return order({schemaVersion:1,recordType:"helper-pin",manifestPolicyVersion:1,package:{name:"thoth-workspace",version:"0.1.0-dev.1",entrypoint:"dist/packages/cli/src/main.js",contentDigest:"a".repeat(64),fileCount:20,totalBytes:2048},runtime:{nodeVersion:"24.22.3",platform:"win32",arch:"x64",executableSha256:"b".repeat(64)},canonicalBundleDigest:"c".repeat(64),dependencies:[first,second],resolutions:[{from:"helper",name:first.name,to:first.id},{from:first.id,name:second.name,to:second.id}],digest:"0".repeat(64)});
}
function rejected(change:(value:HelperPinV1)=>void):void{const value=pin();change(value);assert.throws(()=>parseHelperPin(seal(value)),TypeError);}

test("helper pins snapshot a portable exact identity and freeze the complete dependency graph",()=>{
  const input=pin(),expected=structuredClone(input),parsed=parseHelperPin(input);assert.deepEqual(parsed,expected);assert.notEqual(parsed,input);
  assert.ok(Object.isFrozen(parsed)&&Object.isFrozen(parsed.dependencies)&&Object.isFrozen(parsed.dependencies[0])&&Object.isFrozen(parsed.runtime));
  input.runtime.nodeVersion="24.23.0";input.dependencies[0]!.version="9.0.0";assert.deepEqual(parsed,expected);
  assert.throws(()=>{parsed.resolutions.push(parsed.resolutions[0]!);},TypeError);
});

test("helper pin schema, policy, digest, and exact record fields reject unsupported or altered data",()=>{
  const altered=pin();altered.runtime.nodeVersion="24.23.0";assert.throws(()=>parseHelperPin(altered),TypeError);
  for(const change of [
    (value:HelperPinV1)=>{value.schemaVersion=2 as never;},value=>{value.manifestPolicyVersion=2 as never;},value=>{value.recordType="installation-state" as never;},
    value=>{Object.assign(value,{absoluteHelperPath:"C:\\untrusted\\node.exe"});},value=>{Object.assign(value.package,{scripts:{prepare:"execute-project-code"}});},
    value=>{Object.assign(value.runtime,{executable:"C:\\untrusted\\node.exe"});},value=>{delete (value as Partial<HelperPinV1>).canonicalBundleDigest;},
    value=>{value.canonicalBundleDigest="A".repeat(64);},value=>{value.runtime.nodeVersion="24.22.3\n--require trap.cjs";},value=>{value.runtime.platform="unknown";},value=>{value.runtime.arch="ia32";},
  ] as Array<(value:HelperPinV1)=>void>)rejected(change);
});

test("helper pins cannot name alternate executable paths or inject dependency lookup paths",()=>{
  for(const path of ["../trap.cjs","C:\\trap.cjs","file:///trap.mjs","dist/packages/cli/src/main.js --eval code","dist/packages/cli/src/main.js:stream"])
    rejected(value=>{value.package.entrypoint=path as never;});
  for(const name of ["../alpha","C:\\alpha","node:fs","alpha/../../trap","@scope/../trap","alpha\u0000"]){
    rejected(value=>{value.dependencies[0]!.name=name;});rejected(value=>{value.resolutions[0]!.name=name;});
  }
  rejected(value=>{value.resolutions[0]!.from="../external-package";});rejected(value=>{value.resolutions[0]!.to="C:\\external-package";});
});

test("runtime platform and architecture require scalar strings even when rehashed array values stringify to supported names",()=>{
  for(const [field,value] of [["platform",["win32"]],["arch",["x64"]]] as const){
    const input=pin();Object.assign(input.runtime,{[field]:value});const rehashed=seal(input);
    assert.throws(()=>parseHelperPin(rehashed),TypeError,field);
  }
});

test("dependency identities, sorted order, unique edges, and graph reachability are independently required",()=>{
  rejected(value=>{value.dependencies[0]!.contentDigest="e".repeat(64);});
  rejected(value=>{value.dependencies.push(structuredClone(value.dependencies[0]!));});
  rejected(value=>{value.dependencies.reverse();});rejected(value=>{value.resolutions.reverse();});
  rejected(value=>{value.resolutions.push(structuredClone(value.resolutions[0]!));});
  rejected(value=>{value.resolutions[0]!.to="0".repeat(64);});
  rejected(value=>{const edge=value.resolutions.find(item=>item.from==="helper")!;edge.name="different-name";});
  rejected(value=>{value.resolutions=value.resolutions.filter(item=>item.from!=="helper");});
  const cycle=pin(),alpha=cycle.dependencies.find(item=>item.name==="alpha")!,beta=cycle.dependencies.find(item=>item.name==="beta")!;
  cycle.resolutions.push({from:beta.id,name:alpha.name,to:alpha.id});assert.equal(parseHelperPin(order(cycle)).dependencies.length,2,"A reachable dependency cycle is not itself corruption.");
  cycle.resolutions=cycle.resolutions.filter(item=>item.from!=="helper");assert.throws(()=>parseHelperPin(order(cycle)),TypeError,"A disconnected cycle does not establish reachability from the helper.");
});

test("component counters accept the supported limits and reject zero, fractional, nonfinite, or excessive values",()=>{
  const upper=pin();upper.package.fileCount=4096;upper.package.totalBytes=128*1024*1024;assert.equal(parseHelperPin(seal(upper)).package.fileCount,4096);
  for(const fileCount of [0,-1,0.5,4097,Number.MAX_SAFE_INTEGER,Infinity,NaN])rejected(value=>{value.package.fileCount=fileCount;});
  for(const totalBytes of [0,-1,0.5,128*1024*1024+1,Number.MAX_SAFE_INTEGER])rejected(value=>{value.package.totalBytes=totalBytes;});
});

test("the 64-component and 256-edge limits accept a fully reachable boundary graph and reject the next entry",()=>{
  const value=pin();value.dependencies=Array.from({length:64},(_,i)=>dependency(`dependency-${i}`,i));
  value.resolutions=value.dependencies.map(item=>({from:"helper",name:item.name,to:item.id}));
  for(let i=0;i<64;i++)for(let hop=1;hop<=3;hop++){const target=value.dependencies[(i+hop)%64]!;value.resolutions.push({from:value.dependencies[i]!.id,name:target.name,to:target.id});}
  const boundary=order(value);assert.equal(parseHelperPin(boundary).resolutions.length,256);
  const excess=structuredClone(boundary),self=excess.dependencies[0]!;excess.resolutions.push({from:self.id,name:self.name,to:self.id});assert.throws(()=>parseHelperPin(order(excess)),TypeError);
  const nodes=structuredClone(boundary),added=dependency("extra-dependency",100);nodes.dependencies.push(added);nodes.resolutions=[...nodes.dependencies.map(item=>({from:"helper",name:item.name,to:item.id}))];assert.throws(()=>parseHelperPin(order(nodes)),TypeError);
});

test("oversized, accessor-backed, cyclic, sparse, and non-JSON pins reject without evaluating accessors",()=>{
  assert.throws(()=>parseHelperPin({...pin(),extra:"x".repeat(1024*1024)}),TypeError);
  for(const input of [null,[],{},new Date(),undefined,()=>null])assert.throws(()=>parseHelperPin(input),TypeError);
  const accessor=pin();let reads=0;Object.defineProperty(accessor.runtime,"nodeVersion",{enumerable:true,get(){reads++;return "24.22.3";}});assert.throws(()=>parseHelperPin(accessor),TypeError);assert.equal(reads,0);
  const cyclic=pin();Object.assign(cyclic,{cycle:cyclic});assert.throws(()=>parseHelperPin(cyclic),TypeError);
  const sparse=pin();delete sparse.dependencies[0];assert.throws(()=>parseHelperPin(sparse),TypeError);
});
