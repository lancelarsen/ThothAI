import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { openCodexReviewTransport, reviewChildEnvironment } from "../src/review-transport.js";
import { digestRecord } from "../../contracts/src/reconciliation.js";

test("standalone review removes tool-call correlation using platform environment semantics",()=>{
  const original={PATH:"trusted-bin",CODEX_HOME:"selected-home",CODEX_THREAD_ID:"thread",CODEX_TOOL_CALL_ID:"call-a",codex_tool_call_id:"case-alias",CODEX_TOOL_CALL_ID_SUFFIX:"material",CODEX_EXEC_SERVER_URL:"remote"};
  const first=reviewChildEnvironment(original);
  const second=reviewChildEnvironment({...original,CODEX_TOOL_CALL_ID:"call-b",codex_tool_call_id:"other-alias"});
  assert.deepEqual(first,{PATH:"trusted-bin",CODEX_HOME:"selected-home",CODEX_THREAD_ID:"thread",...(process.platform==="win32"?{}:{codex_tool_call_id:"case-alias"}),CODEX_TOOL_CALL_ID_SUFFIX:"material",CODEX_EXEC_SERVER_URL:"remote"});
  if(process.platform==="win32")assert.equal(digestRecord(first),digestRecord(second));
  else assert.notEqual(digestRecord(first),digestRecord(second));
  for(const key of ["PATH","CODEX_HOME","CODEX_THREAD_ID","CODEX_TOOL_CALL_ID_SUFFIX","CODEX_EXEC_SERVER_URL"]){
    assert.notEqual(digestRecord(first),digestRecord(reviewChildEnvironment({...original,[key]:"changed"})),key);
  }
  assert.equal(original.CODEX_TOOL_CALL_ID,"call-a");assert.equal(original.codex_tool_call_id,"case-alias");
});

const windows={skip:process.platform!=="win32"||process.arch!=="x64"};
async function fixture():Promise<{root:string;projectRoot:string;codexHome:string;bin:string;canary:string}>{
  const parent=resolve("work/review-transport-tests");await mkdir(parent,{recursive:true});const root=await mkdtemp(join(parent,"run-")),projectRoot=join(root,"project"),codexHome=join(root,"host-home"),bin=join(root,"bin"),canary=join(root,"unexpected-execution.txt");
  await Promise.all([mkdir(projectRoot),mkdir(codexHome),mkdir(bin)]);
  await Promise.all([writeFile(join(projectRoot,"package.json"),JSON.stringify({type:"module"})),writeFile(join(projectRoot,"app-server"),`import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(canary)}, 'A wrong executable started project code.');\n`),writeFile(join(projectRoot,"AGENTS.md"),"Preserve these fixture instructions.\n"),writeFile(join(codexHome,"config.toml"),"# Preserve host configuration.\n"),writeFile(join(root,"history.bin"),Buffer.from([0,255,32,9]))]);
  return {root,projectRoot,codexHome,bin,canary};
}
async function snapshot(root:string):Promise<unknown>{const entries:unknown[]=[];async function visit(directory:string,prefix:string):Promise<void>{for(const name of (await readdir(directory)).sort()){const path=prefix?`${prefix}/${name}`:name,target=join(directory,name),info=await stat(target);entries.push({path,directory:info.isDirectory(),ino:info.ino,mtimeMs:info.mtimeMs,bytes:info.isFile()?(await readFile(target)).toString("base64"):null});if(info.isDirectory())await visit(target,path);}}await visit(root,"");return entries;}
async function unchanged(root:string,operation:()=>Promise<unknown>):Promise<void>{const before=await snapshot(root);try{await operation();}finally{assert.deepEqual(await snapshot(root),before);}}

test("launcher refuses relative, absent, or target-owned executables and overlapping homes without target writes",windows,async()=>{
  const f=await fixture(),target=join(f.projectRoot,"codex.exe");await writeFile(target,"Not an executable.\n");
  await unchanged(f.root,async()=>{
    for(const executable of ["","codex.exe"])await assert.rejects(openCodexReviewTransport({...f,executable}),TypeError);
    await assert.rejects(openCodexReviewTransport({...f,executable:join(f.bin,"missing.exe")}));
    await assert.rejects(openCodexReviewTransport({...f,executable:target}),/outside the target/);
    await assert.rejects(openCodexReviewTransport({...f,executable:process.execPath,codexHome:f.projectRoot}),/separate host home/);
    await assert.rejects(openCodexReviewTransport({...f,executable:process.execPath,codexHome:f.root}),/separate host home/);
  });
  await assert.rejects(stat(f.canary),{code:"ENOENT"});
});

test("launcher rejects a real executable with the wrong hash before it can run the project's app-server canary",windows,async()=>{
  const f=await fixture(),homeBefore=process.env.CODEX_HOME;
  await unchanged(f.root,()=>assert.rejects(openCodexReviewTransport({...f,executable:process.execPath}),/supported verified build/));
  assert.equal(process.env.CODEX_HOME,homeBefore);await assert.rejects(stat(f.canary),{code:"ENOENT"});assert.deepEqual((await readdir(f.codexHome)).sort(),["config.toml"]);
});

test("an existing execution-environment configuration refuses local review without repairing host configuration",windows,async()=>{
  const f=await fixture();await writeFile(join(f.codexHome,"environments.toml"),"");
  await unchanged(f.root,()=>assert.rejects(openCodexReviewTransport({...f,executable:process.execPath}),/configured execution environment/));
  await assert.rejects(stat(f.canary),{code:"ENOENT"});
});

test("case-insensitive remote execution variables refuse launch inside isolated child environments",windows,async()=>{
  const f=await fixture(),script=resolve("dist/packages/codex/test/fixtures/review-server.js"),environment={...process.env};
  for(const key of Object.keys(environment))if(key.toUpperCase()==="CODEX_EXEC_SERVER_URL"||key.toUpperCase().startsWith("CODEX_EXEC_SERVER_NOISE"))delete environment[key];
  const original={...process.env};
  for(const key of ["codex_exec_server_url","CODEX_EXEC_SERVER_NOISE","cOdEx_ExEc_SeRvEr_NoIsE_KEY"]){
    await unchanged(f.root,async()=>{
      const result=spawnSync(process.execPath,[script,JSON.stringify({scenario:"launcher-refusal",logPath:join(f.root,"must-not-be-created.jsonl"),launch:{executable:process.execPath,projectRoot:f.projectRoot,codexHome:f.codexHome}})],{encoding:"utf8",windowsHide:true,timeout:5000,maxBuffer:65536,env:{...environment,[key]:"synthetic-nonempty-value"}});
      assert.equal(result.error,undefined);assert.equal(result.signal,null);assert.equal(result.status,0,result.stderr);const response=JSON.parse(result.stdout) as {status:string;message:string};assert.equal(response.status,"refused");assert.match(response.message,/Remote or custom execution environments/);
    });
  }
  assert.deepEqual({...process.env},original);await assert.rejects(stat(f.canary),{code:"ENOENT"});
});

test("launcher validates the environment captured at invocation despite synchronous later changes in the calling process",windows,async()=>{
  const f=await fixture(),script=resolve("dist/packages/codex/test/fixtures/review-server.js"),environment={...process.env},original={...process.env};
  for(const key of Object.keys(environment))if(key.toUpperCase()==="CODEX_EXEC_SERVER_URL"||key.toUpperCase().startsWith("CODEX_EXEC_SERVER_NOISE"))delete environment[key];
  for(const envRace of ["remove","inject"] as const){
    await unchanged(f.root,async()=>{
      const result=spawnSync(process.execPath,[script,JSON.stringify({scenario:"launcher-refusal",envRace,logPath:join(f.root,"must-not-be-created.jsonl"),launch:{executable:process.execPath,projectRoot:f.projectRoot,codexHome:f.codexHome}})],{encoding:"utf8",windowsHide:true,timeout:5000,maxBuffer:65536,env:environment});
      assert.equal(result.error,undefined);assert.equal(result.signal,null);assert.equal(result.status,0,result.stderr);
      const response=JSON.parse(result.stdout) as {status:string;message:string;race:string};assert.equal(response.status,"refused");assert.equal(response.race,envRace);
      assert.match(response.message,envRace==="remove"?/Remote or custom execution environments/:/supported verified build/);
    });
  }
  assert.deepEqual({...process.env},original);await assert.rejects(stat(f.canary),{code:"ENOENT"});
});
