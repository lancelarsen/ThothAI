import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { AGENT_ROLES, DOCUMENT_OWNERS, DOCUMENT_TOPICS } from "../src/index.js";
import { contentOf } from "../src/reconciliation.js";
import { DELEGATED_COORDINATION_POLICY, delegatedCoordinationIssues, parseDelegatedCoordinationPolicy, parseSetupWorkflow, type SetupWorkflowRequest } from "../src/setup-workflow.js";
import type { SetupBinding, SetupProvider } from "../src/setup.js";
import { DEFAULT_BASELINE, parseBaselineProfile } from "../src/baseline.js";
import { DEFAULT_BASELINE_V2 } from "../src/default-baseline.js";

function request():SetupWorkflowRequest {
  return {schemaVersion:1,recordType:"setup-workflow-request",taskId:"setup-fixture",routingPath:"AGENTS.md",roleMode:"role-pass",documents:[],setup:{schemaVersion:1,recordType:"setup-request",answers:[],assessment:{schemaVersion:1,recordType:"setup-assessment",assessmentId:"fixture",projectId:"setup-fixture",scopeDirectory:".",projectRoot:resolve("work/setup-workflow-contract-fixture"),inventoryDigest:"a".repeat(64),recordedAt:"2026-11-20T12:00:00.000Z",evidence:[],claims:[],conflicts:[],reviewedAnswers:[],questions:[{id:"purpose",decisionKey:"purpose",prompt:"What should this project do?",reason:"The product purpose is unresolved in this synthetic assessment.",priority:100,options:[],claimIds:[]}],authorities:DOCUMENT_TOPICS.map(topic=>({topic,owner:DOCUMENT_OWNERS[topic],decisionKey:`authority:${topic}`,choice:"unresolved",path:null,claimIds:[],reason:"The fixture has no assessed authority yet."})),roles:AGENT_ROLES.map(role=>({role,status:"unresolved",claimIds:[],reason:"The fixture has not assessed this responsibility."})),bindings:[],workflows:[],files:[],limitations:["Synthetic assessment; parsing does not resolve product questions or authorize application."]}}};
}
const draft=(path:string,text="# Project\nKeep the approved intent.\n")=>({path,content:contentOf(Buffer.from(text))});
test("deep unexpected workflow JSON refuses before recursive canonicalization",()=>{
  let nested:unknown=null;for(let i=0;i<20000;i++)nested=[nested];
  assert.throws(()=>parseSetupWorkflow({...request(),unexpected:nested}),error=>error instanceof TypeError&&/structural bounds/.test(error.message));
});

test("explicit full-default setup keeps unresolved coverage and cannot reinterpret legacy envelopes",()=>{
  const legacy=request();
  const writing={...legacy,schemaVersion:2,baseline:DEFAULT_BASELINE};
  const full={...legacy,schemaVersion:3,baseline:DEFAULT_BASELINE_V2};
  assert.deepEqual(parseSetupWorkflow(legacy),legacy);
  assert.deepEqual(parseSetupWorkflow(writing),writing);
  const parsed=parseSetupWorkflow(full);
  assert.deepEqual(parsed,full);
  assert.equal(parsed.schemaVersion,3);
  if(parsed.schemaVersion!==3)assert.fail("Expected explicit full-default request");
  assert.equal(parsed.baseline.capabilities.length,8);
  assert.ok(parsed.baseline.capabilities.every(entry=>entry.selection.selection==="default"));
  assert.throws(()=>parseSetupWorkflow({...full,baseline:DEFAULT_BASELINE}),TypeError);
  assert.throws(()=>parseSetupWorkflow({...writing,baseline:DEFAULT_BASELINE_V2}),TypeError);
  assert.throws(()=>parseSetupWorkflow({...legacy,baseline:DEFAULT_BASELINE_V2}),TypeError);
  const incomplete=structuredClone(full);incomplete.baseline.capabilities.pop();
  assert.throws(()=>parseSetupWorkflow(incomplete),TypeError);
});

test("workflow parsing preserves explicit role-pass choice, unresolved semantic context, and exact draft bytes in a detached snapshot",()=>{
  const input=request();input.documents=[draft("docs/PROJECT.md","\ufeff# Project\r\nApproved draft.\r\n")];const before=structuredClone(input),parsed=parseSetupWorkflow(input);assert.deepEqual(parsed,before);assert.notEqual(parsed,input);
  input.documents[0]!.content.contentBase64="";input.setup.assessment.questions[0]!.prompt="Later caller edit";assert.deepEqual(parsed,before);assert.equal(parsed.roleMode,"role-pass");assert.equal(parsed.setup.assessment.questions.length,1);
});

test("workflow envelope refuses missing, unknown, unsupported, or implicit role configuration",()=>{
  const changes:Array<(value:SetupWorkflowRequest)=>void>=[value=>{value.schemaVersion=2 as never;},value=>{value.recordType="setup-request" as never;},value=>{value.roleMode="native" as never;},value=>{value.roleMode=["role-pass"] as never;},value=>{delete (value as Partial<SetupWorkflowRequest>).roleMode;},value=>{Object.assign(value,{apply:true});},value=>{Object.assign(value.setup,{unexpected:true});}];
  for(const change of changes){const input=request();change(input);assert.throws(()=>parseSetupWorkflow(input),TypeError);}
  const invalid=request();invalid.setup.assessment.authorities.pop();assert.throws(()=>parseSetupWorkflow(invalid),TypeError);
});

test("workflow task IDs and routing or draft paths reject traversal, devices, aliases, and command-like values",()=>{
  for(const taskId of ["","../task","task --apply","a".repeat(129)]){const input=request();input.taskId=taskId;assert.throws(()=>parseSetupWorkflow(input),TypeError);}
  for(const path of ["../AGENTS.md","C:\\AGENTS.md","AGENTS.md:stream","CON.md","docs//guide.md",".git/config"]){const input=request();input.routingPath=path;assert.throws(()=>parseSetupWorkflow(input),TypeError,`routing: ${path}`);input.routingPath="AGENTS.md";input.documents=[draft(path)];assert.throws(()=>parseSetupWorkflow(input),TypeError,`draft: ${path}`);}
});

test("routing is limited to a root instruction filename and cannot target repository control paths",()=>{
  for(const path of ["docs/AGENTS.md","nested/TEAM.md",".git",".git/config",".thoth/local/storage.json"]){const input=request();input.routingPath=path;assert.throws(()=>parseSetupWorkflow(input),TypeError,path);}
  for(const path of ["AGENTS.md","AGENTS.override.md","TEAM.md"]){const input=request();input.routingPath=path;assert.equal(parseSetupWorkflow(input).routingPath,path);}
});

test("drafts require exact content records and unique case-insensitive paths",()=>{
  for(const change of [
    (value:SetupWorkflowRequest)=>{value.documents[0]!.content.sha256="0".repeat(64);},
    value=>{value.documents[0]!.content.contentBase64="not base64";},value=>{value.documents[0]!.content=null as never;},value=>{Object.assign(value.documents[0]!,{ownership:"managed"});},value=>{value.documents.push(draft("DOCS/project.md"));},
  ] as Array<(value:SetupWorkflowRequest)=>void>){const input=request();input.documents=[draft("docs/PROJECT.md")];change(input);assert.throws(()=>parseSetupWorkflow(input),TypeError);}
});

test("draft count and per-file limits accept their boundary and reject the next entry or byte",()=>{
  const input=request();input.documents=Array.from({length:100},(_,i)=>draft(`docs/guide-${i}.md`));assert.equal(parseSetupWorkflow(input).documents.length,100);input.documents.push(draft("docs/excess.md"));assert.throws(()=>parseSetupWorkflow(input),TypeError);
  input.documents=[{path:"guide.md",content:contentOf(Buffer.alloc(1024*1024,65))}];assert.equal(parseSetupWorkflow(input).documents.length,1);input.documents[0]!.content=contentOf(Buffer.alloc(1024*1024+1,65));assert.throws(()=>parseSetupWorkflow(input),TypeError);
});

test("draft aggregate bounds reject excess content even while the serialized envelope stays below its separate limit",()=>{
  const input=request(),one=contentOf(Buffer.alloc(1024*1024,65));input.documents=Array.from({length:8},(_,i)=>({path:`guide-${i}.md`,content:one}));assert.equal(parseSetupWorkflow(input).documents.length,8);
  const lessThanOne=contentOf(Buffer.alloc(950*1024,65));input.documents=Array.from({length:9},(_,i)=>({path:`guide-${i}.md`,content:lessThanOne}));assert.ok(Buffer.byteLength(JSON.stringify(input))<12*1024*1024);assert.throws(()=>parseSetupWorkflow(input),TypeError);
});

test("non-JSON, oversized, cyclic, and accessor-backed workflows refuse before evaluating supplied accessors",()=>{
  for(const input of [null,[],{},new Date(),undefined,{...request(),extra:"x".repeat(12*1024*1024)}])assert.throws(()=>parseSetupWorkflow(input),TypeError);
  const cyclic=request();Object.assign(cyclic,{cycle:cyclic});assert.throws(()=>parseSetupWorkflow(cyclic),TypeError);
  const accessor=request();let reads=0;Object.defineProperty(accessor,"roleMode",{enumerable:true,get(){reads++;return "role-pass";}});assert.throws(()=>parseSetupWorkflow(accessor),TypeError);assert.equal(reads,0);
});

test("V2 writing choice is source-bound while existing V1 workflow bytes remain unchanged",()=>{
  const original=request();assert.deepEqual(parseSetupWorkflow(original),original);
  const next={...original,schemaVersion:2,baseline:DEFAULT_BASELINE};assert.equal(parseSetupWorkflow(next).schemaVersion,2);
  for(const invalid of [
    {...DEFAULT_BASELINE,writing:{selection:["default"]}},
    {...DEFAULT_BASELINE,writing:{selection:"packaged",assetId:"unknown"}},
    {...DEFAULT_BASELINE,writing:{selection:"default",enabled:true}},
    {...DEFAULT_BASELINE,revision:2},
  ])assert.throws(()=>parseSetupWorkflow({...next,baseline:invalid}));
  const reuse={...DEFAULT_BASELINE,writing:{selection:"reuse",providerId:"writing",source:{kind:"codex-catalog",name:"humanize-writing",scope:"user",path:resolve("work/global-skill/SKILL.md")},review:{entrypointSha256:"a".repeat(64),resources:[{path:"style.md",sha256:"b".repeat(64)}],compatibility:{status:"compatible",summary:"Inspected source and companion; preserves explicit project voice and facts."}}}};
  assert.ok(Object.isFrozen(parseBaselineProfile(reuse)));
  for(const change of [
    (value:typeof reuse)=>{value.writing.source.path="relative/SKILL.md";},
    (value:typeof reuse)=>{value.writing.review.resources[0]!.path="../outside.md";},
    (value:typeof reuse)=>{value.writing.review.resources.push({path:"STYLE.md",sha256:"c".repeat(64)});},
    (value:typeof reuse)=>{value.writing.review.compatibility.summary=" ";},
  ]){const changed=structuredClone(reuse);change(changed);assert.throws(()=>parseBaselineProfile(changed));}
});

test("V4 explicitly selects delegated coordination with full defaults without changing legacy snapshots",()=>{
  const original=request();
  for(const legacy of [original,{...original,schemaVersion:2,baseline:DEFAULT_BASELINE},{...original,schemaVersion:3,baseline:DEFAULT_BASELINE_V2}]) {
    assert.deepEqual(parseSetupWorkflow(legacy),legacy);
    assert.throws(()=>parseSetupWorkflow({...legacy,roleMode:"delegated"}),TypeError);
  }
  const delegated={...original,schemaVersion:4,roleMode:"delegated",baseline:DEFAULT_BASELINE_V2};
  const before=structuredClone(delegated),parsed=parseSetupWorkflow(delegated);
  assert.deepEqual(parsed,before);assert.notEqual(parsed,delegated);
  assert.equal(parsed.schemaVersion,4);assert.equal(parsed.roleMode,"delegated");
  assert.equal(parsed.setup.assessment.questions.length,1,"Unresolved semantic questions remain unresolved, not invented host support.");
  for(const invalid of [{...delegated,roleMode:"role-pass"},{...delegated,roleMode:"native"},{...delegated,baseline:DEFAULT_BASELINE},{...delegated,baseline:undefined},{...delegated,nativeRoles:true}])assert.throws(()=>parseSetupWorkflow(invalid),TypeError);
});

test("delegated policy is exact immutable configuration without fabricated host availability",()=>{
  const policy={mode:"delegated",specialistExecution:"independent-agent",charterLoading:"coordinator-read-and-supply",unavailable:"report-and-stop-dependent-work"};
  assert.deepEqual(parseDelegatedCoordinationPolicy(policy),policy);assert.ok(Object.isFrozen(DELEGATED_COORDINATION_POLICY));
  for(const patch of [{mode:"role-pass"},{specialistExecution:"role-pass"},{charterLoading:"assumed"},{unavailable:"fallback"},{availability:"available"},{exercise:"passed"}])assert.throws(()=>parseDelegatedCoordinationPolicy({...policy,...patch}),TypeError);
  let reads=0;const accessor={...policy};Object.defineProperty(accessor,"mode",{enumerable:true,get(){reads++;return "delegated";}});
  assert.throws(()=>parseDelegatedCoordinationPolicy(accessor),TypeError);assert.equal(reads,0);
});

test("delegated readiness requires one explicit Coordinator dispatch capability rather than provider-name heuristics",()=>{
  const roles=request().setup.assessment.roles;roles.find(role=>role.role==="coordinator")!.status="selected";
  const provider:SetupProvider={id:"arbitrary-provider",kind:"host",name:"Arbitrary inspected host name",source:{kind:"host-event",sessionId:"session",eventId:"inspection"},version:null,applicability:"applicable",compatibility:"compatible",availability:"available",configuration:"not-required",exercise:"not-run",evidenceIds:["inspected-host"]};
  const binding:SetupBinding={role:"coordinator",capabilityId:"host-delegation",required:true,provider,fallback:null,fallbackLimitations:null,reason:"The inspected capability supports independent child agents."};
  const good={roles,bindings:[binding]};assert.deepEqual(delegatedCoordinationIssues(good),[]);
  const named={...binding,provider:{...provider,id:"role-pass-is-only-a-name",name:"Name is not execution evidence"}};
  assert.deepEqual(delegatedCoordinationIssues({...good,bindings:[named]}),[],"Only the explicit capability contract selects delegation semantics.");
  for(const invalid of [
    {...good,bindings:[]},
    {...good,bindings:[{...binding,capabilityId:"coordinator-pass"}]},
    {...good,bindings:[binding,{...binding,role:"qa" as const}]},
    {...good,bindings:[{...binding,role:"qa" as const}]},
    {...good,bindings:[{...binding,required:false}]},
    {...good,bindings:[{...binding,provider:null}]},
    {...good,bindings:[{...binding,fallback:provider,fallbackLimitations:"Use this fallback instead."}]},
    {...good,roles:roles.map(role=>({...role,status:"not-needed" as const}))},
  ])assert.ok(delegatedCoordinationIssues(invalid).length>0);
  for(const patch of [{kind:"tool"},{availability:"unknown"},{availability:"unavailable"},{compatibility:"unknown"},{configuration:"unknown"},{exercise:"failed"},{evidenceIds:[]},{version:null,source:{kind:"external-url",url:"https://example.com/host"}}]) {
    assert.ok(delegatedCoordinationIssues({...good,bindings:[{...binding,provider:{...provider,...patch} as SetupProvider}]}).length>0);
  }
});
