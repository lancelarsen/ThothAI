import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { InstallationDiagnostics } from "../../setup/src/diagnostics.js";

const cli=resolve("dist/packages/cli/src/main.js"),worker=resolve("dist/packages/cli/test/fixtures/setup-worker.js");
const windows={skip:process.platform!=="win32",timeout:180000};
function execute(script:string,args:string[]){
  const result=spawnSync(process.execPath,[script,...args],{encoding:"utf8",windowsHide:true,timeout:45000,maxBuffer:8*1024*1024});
  assert.ifError(result.error);assert.equal(result.signal,null);
  return {code:result.status,report:JSON.parse(result.status===2?result.stderr:result.stdout) as {schemaVersion:number;status:string;acceptableForExit?:boolean;documents?:{status:string;coverage:{documents:number}};diagnosis?:InstallationDiagnostics;prepared?:{transactionId:string};installation?:{installationDigest:string};error?:{code:string}}};
}
async function fixture(){
  const base=resolve("work/doctor-cli-tests");await mkdir(base,{recursive:true});const root=await mkdtemp(join(base,"run-")),project=join(root,"project with spaces"),storage=join(root,"private storage");
  await mkdir(project);await mkdir(storage);await writeFile(join(project,"Guide.md"),"# Existing Authority\nKeep this project policy.\n");return {project,storage};
}
function setup(f:Awaited<ReturnType<typeof fixture>>,action:string,args:string[]=[]){return execute(cli,["setup",action,"--project",f.project,"--storage",f.storage,"--json",...args]);}
function doctor(f:Awaited<ReturnType<typeof fixture>>){return execute(cli,["doctor","--project",f.project,"--storage",f.storage,"--json"]);}

test("doctor rejects invalid invocations and absent state without initialization or repair",windows,async()=>{
  const f=await fixture(),before=await readFile(join(f.project,"Guide.md"));
  for(const args of [[],["--project",f.project],["--project",f.project,"--storage",f.storage,"--repair"],["--project",f.project,"--storage",f.storage,"--codex-executable",process.execPath]]){
    const result=execute(cli,["doctor",...args,"--json"]);assert.equal(result.code,2);assert.equal(result.report.error?.code,"invocation-error");
  }
  const result=doctor(f);assert.equal(result.code,1);assert.equal(result.report.status,"failed");
  assert.deepEqual(await readdir(f.project),["Guide.md"]);assert.deepEqual(await readdir(f.storage),[]);assert.deepEqual(await readFile(join(f.project,"Guide.md")),before);
});

test("doctor capability host options require a complete explicit selection before opening state",async()=>{
  const f=await fixture(),before=await readFile(join(f.project,"Guide.md"));
  const selections=[
    ["--host","codex","--codex-executable",process.execPath,"--codex-home",f.storage],
    ["--capabilities","--host","codex"],
    ["--capabilities","--codex-executable",process.execPath,"--codex-home",f.storage],
    ["--capabilities","--host","other","--codex-executable",process.execPath,"--codex-home",f.storage],
    ["--capabilities","--host","codex","--codex-executable",process.execPath],
  ];
  for(const selection of selections){
    const result=execute(cli,["doctor","--project",f.project,"--storage",f.storage,...selection,"--json"]);
    assert.equal(result.code,2);assert.equal(result.report.error?.code,"invocation-error");
  }
  assert.deepEqual(await readdir(f.project),["Guide.md"]);
  assert.deepEqual(await readdir(f.storage),[]);
  assert.deepEqual(await readFile(join(f.project,"Guide.md")),before);
});

test("doctor capability mode refuses absent private state and preserves the ordinary envelope",windows,async()=>{
  const f=await fixture(),before=await readFile(join(f.project,"Guide.md"));
  const ordinary=doctor(f);
  assert.equal(ordinary.code,1);assert.equal(ordinary.report.schemaVersion,1);
  assert.equal(ordinary.report.acceptableForExit,undefined);
  const capabilities=execute(cli,["doctor","--project",f.project,"--storage",f.storage,"--capabilities","--json"]);
  assert.equal(capabilities.code,1);assert.equal(capabilities.report.schemaVersion,2);
  assert.equal(capabilities.report.status,"failed");assert.equal(capabilities.report.acceptableForExit,false);
  const readable=spawnSync(process.execPath,[cli,"doctor","--project",f.project,"--storage",f.storage,"--capabilities"],{encoding:"utf8",windowsHide:true,timeout:45000});
  assert.ifError(readable.error);assert.equal(readable.signal,null);assert.equal(readable.status,1);
  assert.match(readable.stdout,/Configured Capability Inspection: failed/);
  assert.doesNotMatch(readable.stdout,/\[object Object\]/);
  assert.match(readable.stdout,/No repairs applied/);
  assert.deepEqual(await readdir(f.project),["Guide.md"]);
  assert.deepEqual(await readdir(f.storage),[]);
  assert.deepEqual(await readFile(join(f.project,"Guide.md")),before);
});

test("document mode refuses absent state and never creates a replacement installation",windows,async()=>{
  const f=await fixture(),before=await readFile(join(f.project,"Guide.md"));
  for(const options of [["--documents"],["--documents","--capabilities"]]){
    const result=execute(cli,["doctor","--project",f.project,"--storage",f.storage,...options,"--json"]);
    assert.equal(result.code,1);assert.equal(result.report.schemaVersion,3);assert.equal(result.report.acceptableForExit,false);
  }
  assert.deepEqual(await readdir(f.storage),[]);assert.deepEqual(await readFile(join(f.project,"Guide.md")),before);
});

test("doctor reports pending recovery and actual tracked-file drift while preserving project edits and missing state",windows,async()=>{
  const f=await fixture();assert.equal(setup(f,"init",["--project-id","doctor-fixture"]).code,0);
  const empty=doctor(f);assert.equal(empty.code,1);assert.equal(empty.report.diagnosis?.status,"not-installed");
  const prepared=execute(worker,[JSON.stringify({operation:"prepare",projectRoot:f.project,storageRoot:f.storage,projectId:"doctor-fixture"})]);assert.equal(prepared.code,0);const id=prepared.report.prepared!.transactionId;
  const pending=doctor(f);assert.equal(pending.code,1);assert.equal(pending.report.diagnosis?.status,"recovery-required");assert.deepEqual(pending.report.diagnosis?.pendingTransactions,[id]);
  const pendingDocuments=execute(cli,["doctor","--project",f.project,"--storage",f.storage,"--documents","--json"]);
  assert.equal(pendingDocuments.code,1);assert.equal(pendingDocuments.report.documents?.status,"skipped");assert.equal(pendingDocuments.report.documents?.coverage.documents,0);
  assert.equal(setup(f,"resume",["--transaction",id]).code,0);
  const baseline=doctor(f);assert.equal(baseline.code,0,JSON.stringify(baseline));assert.equal(baseline.report.diagnosis?.status,"healthy");assert.equal(baseline.report.diagnosis?.capabilities.hostExecution,"unknown");assert.equal(baseline.report.diagnosis?.capabilities.exercise,"not-run");
  const noPrivateManifest=execute(cli,["doctor","--project",f.project,"--storage",f.storage,"--documents","--json"]);
  assert.equal(noPrivateManifest.code,1);assert.equal(noPrivateManifest.report.documents?.status,"unavailable");assert.equal(noPrivateManifest.report.documents?.coverage.documents,0);
  const originalState=setup(f,"status").report.installation!.installationDigest;
  const managed=join(f.project,"managed.txt"),owned=join(f.project,"docs/PROJECT.md");await writeFile(managed,"User-edited managed content.\n");await writeFile(owned,"# Project\nUser-owned revised intent.\n");
  const beforeManaged=await readFile(managed),beforeOwned=await readFile(owned),modified=await stat(owned);
  const changed=doctor(f);assert.equal(changed.code,1);assert.equal(changed.report.diagnosis?.status,"attention-required");assert.equal(changed.report.diagnosis?.findings.find(item=>item.path==="managed.txt")?.status,"drifted");assert.equal(changed.report.diagnosis?.findings.find(item=>item.path==="docs/PROJECT.md")?.status,"preserved");
  assert.deepEqual(await readFile(managed),beforeManaged);assert.deepEqual(await readFile(owned),beforeOwned);assert.equal((await stat(owned)).mtimeMs,modified.mtimeMs);
  await unlink(managed);await unlink(owned);const missing=doctor(f);assert.equal(missing.code,1);assert.equal(missing.report.diagnosis?.findings.find(item=>item.path==="managed.txt")?.status,"missing");assert.notEqual(missing.report.diagnosis?.findings.find(item=>item.path==="docs/PROJECT.md")?.status,"drifted");
  await assert.rejects(stat(managed),{code:"ENOENT"});await assert.rejects(stat(owned),{code:"ENOENT"});assert.equal(setup(f,"status").report.installation!.installationDigest,originalState);
  const database=join(f.storage,"vault/state.sqlite3");const beforeDatabase=await readFile(database);await rename(database,join(f.storage,"retained-state.sqlite3"));const unavailable=doctor(f);assert.equal(unavailable.code,1);assert.equal(unavailable.report.status,"failed");await assert.rejects(stat(database),{code:"ENOENT"});assert.ok(beforeDatabase.length>0);
});
