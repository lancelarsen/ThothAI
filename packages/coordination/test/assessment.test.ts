import assert from "node:assert/strict";
import test from "node:test";
import {assessCoordination} from "../src/index.js";
import {briefDigest,snapshotDigest,requireTaskBrief} from "../../contracts/src/coordination.js";
import {mkdtemp,writeFile,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {assessProjectCoordination} from "../src/project.js";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const sha="a".repeat(64), other="b".repeat(64);
function fixture(){
  const files=[{path:"API.md",sha256:sha}];
  const snapshot={digest:snapshotDigest(files),files};
  const evidence={evidenceId:"inspection-1",kind:"inspection",source:{kind:"project-file",path:"API.md",sha256:sha},observedAt:"2026-11-21T12:00:00Z",summary:"Inspected the interface contract."};
  const brief={schemaVersion:1,recordType:"task-brief",projectId:"project",checkoutId:"checkout",taskId:"task",objective:"Review the interface contract.",entry:{kind:"ordinary",procedure:"thoth-review",mode:"execution",reported:true},snapshot,authorityRefs:[evidence.source],acceptance:[{id:"contract",description:"Review the interface boundary.",required:true,owner:"architect"}],dispatches:[{dispatchId:"architect",role:"architect",mode:"independent-agent",objective:"Review the interface.",readPaths:["API.md"],writePaths:[],acceptanceIds:["contract"],dependsOnDispatchIds:[],requiredCapabilities:[],stopCondition:"Return findings without edits."}],capabilityObservations:[],evidence:[evidence]};
  const result={schemaVersion:1,recordType:"specialist-result",projectId:"project",checkoutId:"checkout",taskId:"task",dispatchId:"architect",briefDigest:briefDigest(requireTaskBrief(brief)),attemptId:"attempt-1",role:"architect",actualMode:"independent-agent",actualHostAgentId:"observed-child",status:"completed",summary:"Reviewed the interface.",reviewedSnapshot:snapshot,artifacts:[],evidence:[evidence],findings:[],acceptance:[{id:"contract",status:"satisfied",evidenceIds:["inspection-1"]}],unresolved:[] as string[],proposedLearning:[],nextAction:"Coordinator reviews the result."};
  return {brief,result,files};
}

test("unchanged evidence is ready only for Coordinator review, never completion",()=>{
  const f=fixture(),assessment=assessCoordination(f.brief,[f.result],f.files);
  assert.equal(assessment.status,"ready-for-coordinator-review");assert.equal(assessment.completionProven,false);
});
test("pure assessment bounds result count before inspecting entries",()=>{
  const f=fixture();assert.throws(()=>assessCoordination(f.brief,new Array(65).fill(null),f.files),/coordination-result-bound/);
});
test("later source edit invalidates an otherwise completed review",()=>{
  const f=fixture(),assessment=assessCoordination(f.brief,[f.result],[{path:"API.md",sha256:other}]);
  assert.equal(assessment.status,"needs-work");assert.ok(assessment.issues.some(item=>item.code==="stale-reviewed-source"));
});
test("an unrelated current file does not invalidate reviewed source",()=>{
  const f=fixture();assert.equal(assessCoordination(f.brief,[f.result],[...f.files,{path:"notes.md",sha256:other}]).status,"ready-for-coordinator-review");
});
test("missing results and competing attempts cannot silently pass",()=>{
  const f=fixture();assert.ok(assessCoordination(f.brief,[],f.files).issues.some(item=>item.code==="missing-result"));
  const second={...f.result,attemptId:"attempt-2"};
  assert.ok(assessCoordination(f.brief,[f.result,second],f.files).issues.some(item=>item.code==="ambiguous-attempts"));
});
test("completed label does not clear unresolved work or missing criterion evidence",()=>{
  const f=fixture();f.result.unresolved.push("Needs another check.");
  const assessment=assessCoordination(f.brief,[f.result],f.files);
  assert.equal(assessment.status,"needs-work");assert.ok(assessment.issues.some(item=>item.code==="unresolved-work"));
  f.result.acceptance[0]!.evidenceIds=[];
  assert.throws(()=>assessCoordination(f.brief,[f.result],f.files));
});
test("result from another task cannot satisfy this task",()=>{
  const f=fixture();f.result.taskId="other-task";
  assert.ok(assessCoordination(f.brief,[f.result],f.files).issues.some(item=>item.code==="result-binding-mismatch"));
});
test("unassigned required criterion remains visible",()=>{
  const f=fixture();f.brief.acceptance.push({id:"extra",description:"Another required check.",required:true,owner:"qa"});
  f.result.briefDigest=briefDigest(requireTaskBrief(f.brief));
  assert.ok(assessCoordination(f.brief,[f.result],f.files).issues.some(item=>item.code==="unassigned-criterion"));
});
test("criterion ownership and unknown judgments prevent readiness",()=>{
  const f=fixture();f.brief.acceptance[0]!.owner="qa";f.result.briefDigest=briefDigest(requireTaskBrief(f.brief));
  assert.ok(assessCoordination(f.brief,[f.result],f.files).issues.some(item=>item.code==="criterion-owner-mismatch"));
  f.result.acceptance.push({id:"unknown",status:"unsatisfied",evidenceIds:["inspection-1"]});
  assert.ok(assessCoordination(f.brief,[f.result],f.files).issues.some(item=>item.code==="unassigned-result-criterion"));
});
test("artifact before hash must bind the declared baseline",()=>{
  const f=fixture();const brief={...f.brief,entry:{...f.brief.entry,procedure:"thoth-goal"},dispatches:[{...f.brief.dispatches[0]!,writePaths:["API.md"]}],authorityRefs:[]};
  const result={...f.result,briefDigest:briefDigest(requireTaskBrief(brief)),artifacts:[{path:"API.md",beforeSha256:other,afterSha256:sha}]};
  assert.ok(assessCoordination(brief,[result],f.files).issues.some(item=>item.code==="artifact-baseline-mismatch"));
});
test("required capability must remain configured and its source evidence current",()=>{
  const f=fixture();
  const proof={evidenceId:"provider-check",kind:"execution",outcome:"passed",source:{kind:"project-file",path:"provider.md",sha256:sha},observedAt:"2026-11-21T12:00:00Z",summary:"Provider was exercised."};
  const brief={...f.brief,evidence:[...f.brief.evidence,proof],dispatches:[{...f.brief.dispatches[0]!,requiredCapabilities:["review"]}],capabilityObservations:[{capabilityId:"review",availability:"available",configuration:"configured",exercise:"passed",evidenceIds:["provider-check"],notes:"Explicit exercise."}]};
  const result={...f.result,briefDigest:briefDigest(requireTaskBrief(brief))};
  const files=[...f.files,{path:"provider.md",sha256:sha}];
  assert.equal(assessCoordination(brief,[result],files).status,"ready-for-coordinator-review");
  assert.ok(assessCoordination(brief,[result],[...f.files,{path:"provider.md",sha256:other}]).issues.some(item=>item.code==="stale-capability-evidence"));
  brief.capabilityObservations[0]!.configuration="not-configured";result.briefDigest=briefDigest(requireTaskBrief(brief));
  assert.ok(assessCoordination(brief,[result],files).issues.some(item=>item.code==="unproven-capability"));
});
test("project observation reads actual bytes and detects a subsequent edit without writing",async()=>{
  const root=await mkdtemp(join(tmpdir(),"thoth-coordination-")),f=fixture();
  const bytes=Buffer.from("Interface contract\n"),hash=createHash("sha256").update(bytes).digest("hex");
  await writeFile(join(root,"API.md"),bytes);
  f.files[0]!.sha256=hash;f.brief.snapshot.digest=snapshotDigest(f.files);
  f.brief.authorityRefs[0]!.sha256=hash;f.result.reviewedSnapshot.digest=snapshotDigest(f.files);
  f.result.briefDigest=briefDigest(requireTaskBrief(f.brief));
  assert.equal((await assessProjectCoordination(root,f.brief,[f.result])).status,"ready-for-coordinator-review");
  assert.deepEqual(await readFile(join(root,"API.md")),bytes);
  await writeFile(join(root,"API.md"),"Changed interface\n");
  const changed=await assessProjectCoordination(root,f.brief,[f.result]);
  assert.equal(changed.status,"needs-work");assert.equal(changed.observation.atomicSnapshot,false);
});
test("public assess command reports current evidence and refuses stale or malformed requests",async()=>{
  const root=await mkdtemp(join(tmpdir(),"thoth-coordinate-cli-")),f=fixture();
  const bytes=Buffer.from("Reviewed interface\n"),hash=createHash("sha256").update(bytes).digest("hex");
  await writeFile(join(root,"API.md"),bytes);
  f.files[0]!.sha256=hash;f.brief.snapshot.digest=snapshotDigest(f.files);
  f.brief.authorityRefs[0]!.sha256=hash;f.result.reviewedSnapshot.digest=snapshotDigest(f.files);
  f.result.briefDigest=briefDigest(requireTaskBrief(f.brief));
  const request=JSON.stringify({brief:f.brief,results:[f.result]});await writeFile(join(root,"request.json"),request);
  const cli=fileURLToPath(new URL("../../cli/src/main.js",import.meta.url));
  const run=()=>spawnSync(process.execPath,[cli,"coordinate","assess","--project",root,"--request","request.json","--json"],{encoding:"utf8",windowsHide:true,timeout:15000});
  const ready=run();assert.equal(ready.status,0,ready.stderr+ready.stdout);assert.equal(JSON.parse(ready.stdout).completionProven,false);
  await writeFile(join(root,"API.md"),"Later edit\n");
  const stale=run();assert.equal(stale.status,1);assert.equal(JSON.parse(stale.stdout).status,"needs-work");
  assert.equal(await readFile(join(root,"request.json"),"utf8"),request);
  await writeFile(join(root,"request.json"),'{"brief":null,"results":[],"secret":"private-canary"}');
  const invalid=run();assert.equal(invalid.status,1);assert.equal(JSON.parse(invalid.stdout).status,"not-confirmed");assert.ok(!invalid.stdout.includes("private-canary"));
});
