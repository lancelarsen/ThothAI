import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DOCUMENT_OWNERS, DOCUMENT_TOPICS, type EvidenceReferenceV1 } from "../src/index.js";
import { DISCOVERY_BOUNDS, validateDiscoveryReport, type DiscoveryFindingV1, type DiscoveryReportV1 } from "../src/discovery.js";

function report():DiscoveryReportV1 {
  return {
    schemaVersion:1,recordType:"discovery-report",projectRoot:"D:\\Projects\\App",recordedAt:"2026-11-19T23:00:00.000Z",
    scope:"bounded-inventory",discoveryComplete:false,sources:[],
    git:{status:"not-repository",scope:"selected-project",repositoryRoot:null,branch:null,head:null,dirty:null,entries:[],truncated:false,reason:"The selected directory is not a Git repository.",limitations:[]},
    commands:[],instructions:[],specSystems:[],boundaries:[{path:".",kind:"root",sourcePaths:[],classification:"observed"}],
    authorities:DOCUMENT_TOPICS.map(topic=>({topic,owner:DOCUMENT_OWNERS[topic],candidatePaths:[],classification:"unknown",confidence:null,reason:"No candidate was found in this bounded inventory."})),
    findings:[{id:"intent-unknown",category:"project",classification:"unknown",confidence:null,summary:"Product intent still requires review and an interview.",sourcePaths:[],confirmation:null}],
    coverage:{maxDepth:8,maxEntries:10000,maxFiles:256,maxFileBytes:262144,maxTotalBytes:8*1024*1024,entriesVisited:0,filesRead:0,bytesRead:0,truncated:false,excludedPaths:[],gaps:[]},
    limitations:["Scanning is a bounded inventory; it does not establish semantic understanding, adopted rules, or completed setup."],
  };
}

function read(input:DiscoveryReportV1,path:string,content="declared text\n"):void {
  const bytes=Buffer.from(content);
  input.sources.push({path,status:"read",sha256:createHash("sha256").update(bytes).digest("hex"),sizeBytes:bytes.length,reason:null});
  input.coverage.filesRead++;input.coverage.bytesRead+=bytes.length;input.coverage.entriesVisited++;
}

function populated():DiscoveryReportV1 {
  const input=report();
  read(input,"package.json",'{"scripts":{"test":"arbitrary script body is not copied"}}');
  read(input,"AGENTS.md");read(input,"packages/web/AGENTS.md");read(input,"docs/architecture.md");
  input.commands.push({name:"test",command:"npm run test",cwd:".",sourcePath:"package.json",sourcePointer:"/scripts/test",classification:"inferred",reason:"The script name was declared; provider and behavior remain unverified. This template was not executed.",executed:false});
  input.instructions.push({path:"AGENTS.md",scopeDirectory:".",format:"agents"},{path:"packages/web/AGENTS.md",scopeDirectory:"packages/web",format:"agents"});
  input.boundaries.push({path:".",kind:"package",sourcePaths:["package.json"],classification:"inferred"});
  input.authorities.find(item=>item.topic==="architecture")!.candidatePaths=["docs/architecture.md"];
  Object.assign(input.authorities.find(item=>item.topic==="architecture")!,{classification:"inferred",confidence:"medium",reason:"The filename suggests a candidate; meaning needs review."});
  input.findings.push({id:"manifest-observed",category:"project",classification:"observed",confidence:"high",summary:"A package manifest was inspected.",sourcePaths:["package.json"],confirmation:null});
  return input;
}

function rejected(input:unknown,label=""):void {
  const result=validateDiscoveryReport(input);
  assert.equal(result.valid,false,label);
  if(!result.valid)assert.ok(result.issues.length>0&&result.issues.length<=128,label);
}

test("empty discovery retains unknown topics and never claims completed understanding",()=>{
  const result=validateDiscoveryReport(report());
  assert.equal(result.valid,true,JSON.stringify(result));
  if(!result.valid)return;
  assert.equal(result.value.authorities.length,15);
  assert.equal(result.value.discoveryComplete,false);
  assert.ok(result.value.authorities.every(item=>item.classification==="unknown"&&item.confidence===null));
  rejected({...report(),discoveryComplete:true});
  rejected({...report(),scope:"complete-project"});
});

test("populated discovery preserves provenance, nested scope, and tentative authority candidates",()=>{
  const result=validateDiscoveryReport(populated());
  assert.equal(result.valid,true,JSON.stringify(result));
  if(!result.valid)return;
  assert.equal(result.value.commands[0]!.executed,false);
  assert.equal(result.value.commands[0]!.classification,"inferred");
  assert.equal(result.value.instructions[1]!.scopeDirectory,"packages/web");
  assert.equal(result.value.authorities.find(item=>item.topic==="architecture")!.classification,"inferred");
});

test("validation returns a detached deeply frozen evidence snapshot",()=>{
  const input=populated(),result=validateDiscoveryReport(input);
  assert.equal(result.valid,true);if(!result.valid)return;
  input.sources[0]!.sha256="0".repeat(64);input.commands[0]!.command="npm run changed";input.authorities[0]!.candidatePaths.push("later.md");
  assert.notEqual(result.value.sources[0]!.sha256,input.sources[0]!.sha256);
  assert.equal(result.value.commands[0]!.command,"npm run test");
  assert.equal(result.value.authorities[0]!.candidatePaths.length,0);
  for(const value of [result.value,result.value.sources,result.value.sources[0],result.value.authorities[0]!.candidatePaths])assert.equal(Object.isFrozen(value),true);
  assert.throws(()=>result.value.commands.push(input.commands[0]!),TypeError);
});

test("snapshot capture rejects accessors, serializers, cycles, hidden fields, and sparse arrays",()=>{
  let calls=0;
  const accessor=report();Object.defineProperty(accessor,"projectRoot",{enumerable:true,get(){calls++;return "D:\\Other";}});rejected(accessor);assert.equal(calls,0);
  rejected({...report(),toJSON(){calls++;return report();}});assert.equal(calls,0);
  const hidden=report();Object.defineProperty(hidden,"secret",{value:true});rejected(hidden);
  const cycle=report() as unknown as Record<string,unknown>;cycle.findings=[cycle];rejected(cycle);
  const sparse=report();sparse.sources.length=1;rejected(sparse);
  rejected({...report(),projectRoot:undefined});
});

test("exact record keys, supported versions, and truthful timestamps are required",()=>{
  rejected({...report(),schemaVersion:2});rejected({...report(),recordType:"installation-state"});rejected({...report(),projectId:"invented-from-name"});
  const missing=report() as unknown as Record<string,unknown>;delete missing.coverage;rejected(missing);
  rejected({...report(),git:{...report().git,ranHooks:true}});
  for(const recordedAt of ["2026-11-19","2026-11-19T23:00:00Z","2026-02-30T00:00:00.000Z","not-a-time",null])rejected({...report(),recordedAt});
});

test("native absolute roots are lexical only and reject traversal, aliases, streams, and device paths",()=>{
  for(const projectRoot of ["C:\\","D:\\Work With Spaces\\App","\\\\server\\share\\app","/","/workspace/app"]){
    const result=validateDiscoveryReport({...report(),projectRoot});assert.equal(result.valid,true,projectRoot);
  }
  for(const projectRoot of [".","app","C:app","C:/app","D:\\app\\..\\other","D:\\app\\","D:\\app.\\child","D:\\CON\\child","D:\\app:stream","\\\\?\\C:\\app","/app/../other","/app//child","/app/", "D:\\app\nchild"] )rejected({...report(),projectRoot},projectRoot);
});

test("source fingerprints describe read bytes only, with unique portable paths",()=>{
  for(const patch of [{sha256:null},{sha256:"A".repeat(64)},{sizeBytes:-1},{sizeBytes:1.5},{reason:"read failed"}]){
    const input=populated();Object.assign(input.sources[0]!,patch);rejected(input,JSON.stringify(patch));
  }
  const absent=report();absent.sources.push({path:"README.md",status:"missing",sha256:null,sizeBytes:null,reason:"Absent at inspection."});
  assert.equal(validateDiscoveryReport(absent).valid,true);absent.sources[0]!.sha256="0".repeat(64);rejected(absent);
  const duplicate=populated();duplicate.sources.push({...duplicate.sources[0]!});rejected(duplicate);
  const alias=populated();read(alias,"docs/Architecture.md");rejected(alias);
  const prefix=report();read(prefix,"docs");read(prefix,"docs/readme.md");rejected(prefix);
});

test("inventory, command scopes, and Git paths reject traversal and alternate spellings",()=>{
  for(const path of [".","../README.md","/README.md","docs\\README.md","docs/../README.md","docs/CON.md","docs/readme.md:stream"]){
    const input=report();read(input,path);rejected(input,path);
  }
  const input=populated();input.commands[0]!.cwd="../outside";rejected(input);
  const alias=populated();alias.instructions[1]!.scopeDirectory="Packages/web";rejected(alias);
});

test("only inert bounded invocation templates are accepted, without leading options or shell syntax",()=>{
  for(const command of ["npm run test","pnpm run test:unit","yarn run _test","bun run build-2","make build.all","cargo build","cargo test","go test ./...","dotnet build","python -m pytest"]){
    const input=populated();input.commands[0]!.command=command;assert.equal(validateDiscoveryReport(input).valid,true,command);
  }
  for(const command of ["npm run --help","make --eval","npm run test && curl evil","npm run $(echo token)","TOKEN=private npm run test","node arbitrary.js","npm run test\nwhoami","npm run "+"a".repeat(65),"go test ./...; exit","python -m pytest --plugin unknown"]){
    const input=populated();input.commands[0]!.command=command;rejected(input,command);
  }
  const executed=populated();Object.assign(executed.commands[0]!,{executed:true});rejected(executed);
  const observed=populated();Object.assign(observed.commands[0]!,{classification:"observed"});rejected(observed);
});

test("commands and instructions require successfully read provenance, not missing or excluded markers",()=>{
  const missing=populated();missing.commands[0]!.sourcePath="not-in-inventory.json";rejected(missing);
  for(const status of ["missing","unreadable","excluded"] as const){
    const input=populated(),source=input.sources[0]!;
    input.coverage.filesRead--;input.coverage.bytesRead-=source.sizeBytes!;
    Object.assign(source,{status,sha256:null,sizeBytes:null,reason:"Not read."});rejected(input,status);
  }
  const instruction=populated();instruction.instructions[1]!.scopeDirectory="another-package";rejected(instruction);
  const duplicate=populated();duplicate.commands.push({...duplicate.commands[0]!});rejected(duplicate);
});

test("excluded repository and specification directory markers remain evidence without reading internals",()=>{
  const input=report();
  for(const path of ["vendor/other/.git","openspec"]){input.sources.push({path,status:"excluded",sha256:null,sizeBytes:null,reason:"Directory marker observed; metadata not read."});input.coverage.excludedPaths.push(path);}
  input.boundaries.push({path:"vendor/other",kind:"nested-repository",sourcePaths:["vendor/other/.git"],classification:"observed"});
  input.specSystems.push({name:"OpenSpec",markerPaths:["openspec"],activation:"unknown"});
  assert.equal(validateDiscoveryReport(input).valid,true);
  Object.assign(input.specSystems[0]!,{activation:"active"});rejected(input);
  const missingRoot=report();missingRoot.boundaries=[];rejected(missingRoot);
  const unsupported=report();unsupported.boundaries.push({path:"pkg",kind:"package",sourcePaths:[],classification:"observed"});rejected(unsupported);
});

test("all fifteen authority topics retain canonical responsibility and require review before adoption",()=>{
  const missing=report();missing.authorities.pop();rejected(missing);
  const duplicate=report();duplicate.authorities[1]={...duplicate.authorities[0]!};rejected(duplicate);
  const wrongOwner=report();wrongOwner.authorities[0]!.owner="qa";rejected(wrongOwner);
  const emptyInference=report();Object.assign(emptyInference.authorities[0]!,{classification:"inferred",confidence:"high"});rejected(emptyInference);
  const adopted=populated();Object.assign(adopted.authorities.find(item=>item.topic==="architecture")!,{classification:"confirmed"});rejected(adopted);
  const unread=report();unread.authorities[0]!.candidatePaths=["AGENTS.md"];rejected(unread);
});

test("findings distinguish observations, inference, unknowns, and source-backed user confirmation",()=>{
  const input=populated();input.findings[1]!.sourcePaths=[];rejected(input);
  const confidence=report();confidence.findings[0]!.confidence="high";rejected(confidence);
  const confirmed:DiscoveryFindingV1={id:"confirmed-intent",category:"project",classification:"confirmed",confidence:"high",summary:"The user confirmed the project's purpose.",sourcePaths:[],confirmation:null};
  const checked=report();checked.findings=[confirmed];rejected(checked);
  const evidence:EvidenceReferenceV1={evidenceId:"evidence-1",kind:"user-statement",source:{kind:"host-event",sessionId:"session-1",eventId:"event-1"},observedAt:"2026-11-19T23:00:00.000Z",summary:"User statement from the active project interview."};
  confirmed.confirmation=evidence;assert.equal(validateDiscoveryReport(checked).valid,true);
  confirmed.confirmation={...evidence,kind:"inspection"};rejected(checked);
  confirmed.confirmation={...evidence,source:{kind:"project-file",path:"PROJECT.md",sha256:"0".repeat(64)}};rejected(checked);
  const invented=populated();invented.findings[1]!.confirmation=evidence;rejected(invented);
});

test("Git records distinguish selected scope, truncation, dirty state, and unavailable evidence",()=>{
  const input=report();input.git={status:"observed",scope:"selected-project",repositoryRoot:"D:\\Projects",branch:"main",head:"a".repeat(40),dirty:true,entries:[{path:"README.md",indexStatus:" ",worktreeStatus:"M",originalPath:null}],truncated:false,reason:null,limitations:["Executable filters and fsmonitor were disabled; this may differ from custom configured Git behavior."]};
  assert.equal(validateDiscoveryReport(input).valid,true);
  input.git.dirty=false;rejected(input);input.git.dirty=null;input.git.truncated=true;input.coverage.truncated=true;input.coverage.gaps.push("Git output reached its path limit.");assert.equal(validateDiscoveryReport(input).valid,true);
  input.git.dirty=false;rejected(input);
  const unavailable=report();unavailable.git.status="unavailable";unavailable.git.reason="Git is unavailable.";rejected(unavailable);unavailable.coverage.gaps.push("Git inspection unavailable.");assert.equal(validateDiscoveryReport(unavailable).valid,true);
  unavailable.git.entries=[{path:"x",indexStatus:"?",worktreeStatus:"?",originalPath:null}];rejected(unavailable);
  const scope=report();Object.assign(scope.git,{scope:"whole-repository"});rejected(scope);
});

test("coverage accounting matches read inventory and cannot hide exhausted limits",()=>{
  for(const key of ["filesRead","bytesRead"] as const){const input=populated();input.coverage[key]++;rejected(input,key);}
  for(const patch of [{maxDepth:17},{maxEntries:0},{entriesVisited:10001},{maxFiles:1},{maxFileBytes:1},{maxTotalBytes:1},{truncated:true,gaps:[]}]){
    const input=populated();Object.assign(input.coverage,patch);rejected(input,JSON.stringify(patch));
  }
  const partial=populated();partial.coverage.truncated=true;partial.coverage.gaps.push("File budget exhausted; more files may remain.");assert.equal(validateDiscoveryReport(partial).valid,true);
});

test("source and exclusion caps bound report detail independently from traversal limits",()=>{
  const tooMany=report();tooMany.sources=Array.from({length:DISCOVERY_BOUNDS.sources+1},(_,i)=>({path:`missing-${i}.md`,status:"missing",sha256:null,sizeBytes:null,reason:"Absent."}));rejected(tooMany);
  const excluded=report();excluded.sources=Array.from({length:DISCOVERY_BOUNDS.excluded+1},(_,i)=>({path:`private-${i}`,status:"excluded",sha256:null,sizeBytes:null,reason:"Not inspected."}));rejected(excluded);
  const count=report();count.coverage.excludedPaths=Array.from({length:129},(_,i)=>`private-${i}`);rejected(count);
  const byteBudget=report();for(let index=0;index<9;index++)read(byteBudget,`large-${index}.md`,"a".repeat(1024*1024));byteBudget.coverage.maxFileBytes=1024*1024;rejected(byteBudget);
});

test("total serialized report size is bounded even when individual text checks would otherwise fail",()=>{
  const input=report();input.limitations=["a".repeat(DISCOVERY_BOUNDS.reportBytes)];
  const result=validateDiscoveryReport(input);assert.equal(result.valid,false);
  if(!result.valid)assert.match(result.issues[0]!.message,/4 MiB/);
});

test("malformed nested JSON returns bounded validation errors without throwing",()=>{
  const values=[null,false,0,"text",[],{}];
  for(const key of ["sources","git","commands","instructions","specSystems","boundaries","authorities","findings","coverage","limitations"]){
    for(const value of values){const input={...report(),[key]:value};assert.doesNotThrow(()=>validateDiscoveryReport(input),`${key}:${JSON.stringify(value)}`);}
  }
  for(const key of ["sources","commands","instructions","specSystems","boundaries","authorities","findings"]){
    for(const value of values){const input={...report(),[key]:key==="authorities"?Array(15).fill(value):[value]};assert.doesNotThrow(()=>rejected(input),`${key}[${JSON.stringify(value)}]`);}
  }
  for(const key of ["maxDepth","maxEntries","maxFiles","maxFileBytes","maxTotalBytes"]){
    const input=populated();Object.assign(input.coverage,{[key]:{toString:null,valueOf:null}});
    assert.doesNotThrow(()=>rejected(input),`malformed limit ${key}`);
  }
});

test("invalid primitive fields never invoke object coercion during validation",()=>{
  const original=populated(),paths:string[][]=[];
  original.git={status:"observed",scope:"selected-project",repositoryRoot:"D:\\Projects",branch:"main",head:"0".repeat(40),dirty:true,entries:[{path:"README.md",indexStatus:"M",worktreeStatus:" ",originalPath:null}],truncated:false,reason:null,limitations:["Isolated configuration."]};
  original.specSystems=[{name:"Existing specification system",markerPaths:["AGENTS.md"],activation:"unknown"}];
  const visit=(value:unknown,at:string[]):void=>{
    if(value!==null&&typeof value==="object")for(const [key,child] of Object.entries(value))visit(child,[...at,key]);else paths.push(at);
  };
  visit(original,[]);
  for(const path of paths){
    const input=structuredClone(original) as unknown as Record<string,unknown>;let cursor=input;
    for(const key of path.slice(0,-1))cursor=cursor[key] as Record<string,unknown>;
    cursor[path.at(-1)!]={toString:null,valueOf:null};
    assert.doesNotThrow(()=>rejected(input),path.join("/"));
  }
});
