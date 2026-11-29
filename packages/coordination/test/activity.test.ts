import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,readFile,readdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {readProjectActivity} from "../src/activity-project.js";
import {projectActivity} from "../src/activity.js";
import {requireActivityRequest,selectActivityValue} from "../../contracts/src/activity.js";
import {briefDigest,requireTaskBrief,snapshotDigest} from "../../contracts/src/coordination.js";
import {writeActivityFixture,activityHash} from "./activity-fixture.js";
const cli=fileURLToPath(new URL("../../cli/src/main.js",import.meta.url));
const temp=()=>mkdtemp(join(tmpdir(),"thoth-activity-"));

test("plan and goal retain all attempts, unknown timing, source locators and explicit relationships",async()=>{
  const root=await temp();await writeActivityFixture(root);const report=await readProjectActivity(root,"activity.json");
  assert.equal(report.runs.length,2);assert.equal(report.entries.filter(e=>e.kind==="result").length,2);assert.equal(report.completionProven,false);
  assert.ok(report.entries.every(e=>e.occurredAt===null));assert.equal(report.relations.length,3);assert.ok(report.entries.some(e=>e.kind==="finding"));
  assert.ok(report.entries.some(e=>e.gaps.includes("Result not captured.")));
  assert.ok(report.entries.find(e=>e.id==="goal:attempt:first")!.gaps.some(g=>g.includes("Acceptance review: unsatisfied")));
  for(const entry of report.entries)for(const source of entry.sources)if(source.locator&&source.status==="matching")assert.notEqual(selectActivityValue(JSON.parse(await readFile(join(root,source.path),"utf8")),source.locator),undefined);
  assert.match(report.entries.find(e=>e.kind==="message")!.text,/<script>/);assert.match(report.entries.find(e=>e.kind==="message")!.representation,/declared/);
});

test("explicit external export root is read without modifying either root",async()=>{
  const root=await temp(),exports=await temp();await writeActivityFixture(root,exports);
  const before=await readdir(root),exportBytes=await readFile(join(exports,"exports.json"));
  const report=await readProjectActivity(root,"activity.json",exports);assert.equal(report.relations[0]!.status,"reported");
  assert.deepEqual(await readdir(root),before);assert.deepEqual(await readFile(join(exports,"exports.json")),exportBytes);
});

test("changed and missing sources remain gaps and stale selected message text is withheld",async()=>{
  const root=await temp();await writeActivityFixture(root);await writeFile(join(root,"source.txt"),"changed");await writeFile(join(root,"exports.json"),"changed private text");
  const report=await readProjectActivity(root,"activity.json");assert.ok(report.entries.find(e=>e.id==="plan:brief")!.gaps.some(g=>g.includes("baseline")));
  assert.equal(report.entries.find(e=>e.kind==="message")!.text,"Selected source unavailable.");assert.equal(report.relations[0]!.status,"evidence-unavailable");
});

test("binary current source is hashed without UTF-8 decoding",async()=>{
  const root=await temp(),f=await writeActivityFixture(root);const bytes=Buffer.from([255,254,137,0]),sha=activityHash(bytes);await writeFile(join(root,"source.txt"),bytes);
  const brief=requireTaskBrief({...f.brief,snapshot:{files:[{path:"source.txt",sha256:sha}],digest:snapshotDigest([{path:"source.txt",sha256:sha}])}});
  const body=JSON.stringify({brief,results:[{...f.result,briefDigest:briefDigest(brief)}]});await writeFile(join(root,"goal.json"),body);f.request.runs[1]!.source.sha256=activityHash(body);await writeFile(join(root,"activity.json"),JSON.stringify(f.request));
  const report=await readProjectActivity(root,"activity.json");assert.equal(report.runs.length,2);
});

test("cross-task results are rejected even if the source hash matches",async()=>{
  const root=await temp(),f=await writeActivityFixture(root);const body=JSON.stringify({brief:f.brief,results:[{...f.result,taskId:"other"}]});await writeFile(join(root,"goal.json"),body);f.request.runs[1]!.source.sha256=activityHash(body);await writeFile(join(root,"activity.json"),JSON.stringify(f.request));
  await assert.rejects(()=>readProjectActivity(root,"activity.json"),/exact brief/);
});

test("unsafe selectors and malformed identities are rejected",async()=>{
  const root=await temp(),f=await writeActivityFixture(root);
  assert.throws(()=>requireActivityRequest({...f.request,taskId:"task\n"}));
  assert.throws(()=>requireActivityRequest({...f.request,runs:[{id:"x",source:{...f.request.runs[0]!.source,path:"../secret"}}]}));
  assert.throws(()=>selectActivityValue({},"/__proto__"));
  assert.throws(()=>requireActivityRequest({...f.request,events:[{...f.request.events[0],pointer:"/~2"}]}));
});

test("CLI JSON HTML and text outputs preserve read-only state and sanitize terminal controls",async()=>{
  const root=await temp(),f=await writeActivityFixture(root);const body=JSON.stringify({text:"\u001b]0;bad\u0007 I found a problem."});await writeFile(join(root,"message.json"),body);
  f.request.events[0]!.source={root:"project",path:"message.json",sha256:activityHash(body)};f.request.events[0]!.pointer="/text";await writeFile(join(root,"activity.json"),JSON.stringify(f.request));
  const before=await readdir(root),run=(format:string[])=>spawnSync(process.execPath,[cli,"activity","--project",root,"--request","activity.json",...format],{encoding:"utf8",windowsHide:true,timeout:15000});
  const json=run(["--json"]);assert.equal(json.status,0,json.stderr);assert.equal(JSON.parse(json.stdout).completionProven,false);
  const html=run(["--html"]);assert.equal(html.status,0,html.stderr);assert.match(html.stdout,/Task Activity/);
  const text=run([]);assert.equal(text.status,0,text.stderr);assert.ok(!text.stdout.includes("\u001b"));assert.match(text.stdout,/\\u001b/);assert.deepEqual(await readdir(root),before);
  assert.equal(run(["--json","--html"]).status,2);
});

test("invalid private source JSON is not echoed by CLI error",async()=>{
  const root=await temp(),f=await writeActivityFixture(root),body='{"PRIVATE-DO-NOT-ECHO"';await writeFile(join(root,"goal.json"),body);f.request.runs[1]!.source.sha256=activityHash(body);await writeFile(join(root,"activity.json"),JSON.stringify(f.request));
  const result=spawnSync(process.execPath,[cli,"activity","--project",root,"--request","activity.json","--json"],{encoding:"utf8",windowsHide:true,timeout:15000});assert.equal(result.status,2);assert.equal(result.stdout,"");assert.ok(!result.stderr.includes("PRIVATE-DO-NOT-ECHO"));
});

test("stale non-UTF8 selected exports produce gaps rather than decoder failures",async()=>{
  const root=await temp();await writeActivityFixture(root);await writeFile(join(root,"exports.json"),Buffer.from([255,254,0]));
  const report=await readProjectActivity(root,"activity.json");assert.equal(report.entries.find(e=>e.kind==="message")!.sources[0]!.status,"stale");assert.equal(report.relations[0]!.status,"evidence-unavailable");
});

test("changed source-backed relationship cannot silently change meaning",async()=>{
  const root=await temp(),f=await writeActivityFixture(root);f.request.relations[0]!.kind="verifies";await writeFile(join(root,"activity.json"),JSON.stringify(f.request));
  await assert.rejects(()=>readProjectActivity(root,"activity.json"),/differs from source receipt/);
});

test("missing run has a visible gap and does not leave dangling event parents",async()=>{
  const root=await temp(),f=await writeActivityFixture(root);f.request.runs[1]!.source.path="missing.json";await writeFile(join(root,"activity.json"),JSON.stringify(f.request));
  const report=await readProjectActivity(root,"activity.json");assert.ok(report.gaps.some(g=>g.includes("source missing")));assert.equal(report.entries.find(e=>e.kind==="message")!.parentId,null);assert.equal(report.relations[0]!.status,"evidence-unavailable");
});

test("stale run retains relationships with unavailable endpoints",async()=>{
  const root=await temp();await writeActivityFixture(root);await writeFile(join(root,"goal.json"),"changed");const report=await readProjectActivity(root,"activity.json");
  assert.equal(report.relations[0]!.status,"evidence-unavailable");assert.ok(report.gaps.some(g=>g.includes("entry unavailable")));
});

test("unknown relationship endpoint in an observed run is rejected",async()=>{
  const root=await temp(),f=await writeActivityFixture(root);f.request.relations[0]!.to="goal:unknown";await writeFile(join(root,"activity.json"),JSON.stringify(f.request));
  await assert.rejects(()=>readProjectActivity(root,"activity.json"),/unknown entry/);
});

test("mismatched specialist roles are rejected",async()=>{
  const root=await temp(),f=await writeActivityFixture(root);const body=JSON.stringify({brief:f.brief,results:[{...f.result,role:"architect"}]});await writeFile(join(root,"goal.json"),body);f.request.runs[1]!.source.sha256=activityHash(body);await writeFile(join(root,"activity.json"),JSON.stringify(f.request));
  await assert.rejects(()=>readProjectActivity(root,"activity.json"),/exact brief/);
});

test("aggregate projection entries are bounded across repeated runs and attempts",async()=>{
  const root=await temp(),f=await writeActivityFixture(root),text=JSON.stringify({brief:f.brief,results:Array.from({length:256},(_,i)=>({...f.result,attemptId:`attempt-${i}`}))}),sha=activityHash(text);
  const request={...f.request,runs:Array.from({length:8},(_,i)=>({id:`run-${i}`,source:{root:"project",path:"many.json",sha256:sha}})),events:[],relations:[]};
  assert.throws(()=>projectActivity(request,[{root:"project",path:"many.json",sha256:sha,text}],"2026-11-28T18:00:00.000Z"),/entry count exceeds bound/);
});
