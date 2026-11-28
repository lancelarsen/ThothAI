import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_ROLES, DOCUMENT_OWNERS, DOCUMENT_TOPICS, type EvidenceReferenceV1 } from "../src/index.js";
import { type DiscoveryReportV1 } from "../src/discovery.js";
import { digestRecord } from "../src/reconciliation.js";
import {
  SETUP_BOUNDS, digestDiscoveryInventory, digestInterviewAnswer, validateInterviewAnswer, validateSetupAssessment,
  validateSetupProposal, validateSetupRequest, type InterviewAnswerV1, type InterviewAnswerV2, type SetupAssessmentV1, type SetupProposalV1,
  type SetupProvider, type SetupRequestV1,
} from "../src/setup.js";

const timestamp="2026-11-20T01:00:00.000Z";
const hash="a".repeat(64);
const userEvidence=():EvidenceReferenceV1=>({evidenceId:"user-intent",kind:"user-statement",source:{kind:"host-event",sessionId:"session-1",eventId:"intent-1"},observedAt:timestamp,summary:"The user supplied the project's intended scope and selected responsibilities."});
function inventory():DiscoveryReportV1 {
  return {schemaVersion:1,recordType:"discovery-report",projectRoot:"D:\\Fixture\\Project",recordedAt:timestamp,scope:"bounded-inventory",discoveryComplete:false,sources:[],
    git:{status:"not-repository",scope:"selected-project",repositoryRoot:null,branch:null,head:null,dirty:null,entries:[],truncated:false,reason:"No repository in the fixture.",limitations:[]},commands:[],instructions:[],specSystems:[],boundaries:[{path:".",kind:"root",sourcePaths:[],classification:"observed"}],
    authorities:DOCUMENT_TOPICS.map(topic=>({topic,owner:DOCUMENT_OWNERS[topic],candidatePaths:[],classification:"unknown",confidence:null,reason:"No candidate observed."})),findings:[],coverage:{maxDepth:8,maxEntries:10000,maxFiles:256,maxFileBytes:262144,maxTotalBytes:8388608,entriesVisited:0,filesRead:0,bytesRead:0,truncated:false,excludedPaths:[],gaps:[]},limitations:["Bounded inventory, not semantic discovery."]};
}
function answer():InterviewAnswerV1 {
  return {schemaVersion:1,recordType:"interview-answer",answerId:"answer-1",projectId:"project-1",scopeDirectory:".",decisionKey:"project.intent",answeredAt:timestamp,answer:"This project coordinates development; preserve the existing guides.",evidence:userEvidence(),dependencies:[],supersedesAnswerId:null};
}
function capturedAnswer():InterviewAnswerV2 {
  return {schemaVersion:2,recordType:"interview-answer",answerId:"answer-captured-1",projectId:"project-1",scopeDirectory:".",decisionKey:"project.intent",capturedAt:timestamp,answeredAt:null,answer:"Preserve the project's existing guides.",source:{kind:"project-file",path:".thoth/local/interview/intent.json",sha256:hash},dependencies:[],supersedesAnswerId:null};
}
function provider():SetupProvider {
  return {id:"host-role-pass",kind:"host",name:"Fixture host role pass",source:{kind:"host-event",sessionId:"session-1",eventId:"host-inspected"},version:"fixture-1",applicability:"applicable",compatibility:"compatible",availability:"available",configuration:"not-required",exercise:"not-run",evidenceIds:["host-inspected"]};
}
function assessment():SetupAssessmentV1 {
  return {schemaVersion:1,recordType:"setup-assessment",assessmentId:"assessment-1",projectId:"project-1",scopeDirectory:".",projectRoot:inventory().projectRoot,inventoryDigest:digestDiscoveryInventory(inventory()),recordedAt:timestamp,
    evidence:[userEvidence(),{evidenceId:"host-inspected",kind:"inspection",source:{kind:"host-event",sessionId:"session-1",eventId:"host-inspected"},observedAt:timestamp,summary:"The fixture host supports sequential role passes; independent delegation was not exercised."}],
    claims:[{id:"scope-intent",decisionKey:"project.intent",classification:"confirmed",summary:"The user supplied the scope and selected responsibilities.",confidence:"high",evidenceIds:["user-intent"]}],conflicts:[],reviewedAnswers:[],questions:[],
    authorities:DOCUMENT_TOPICS.map(topic=>({topic,owner:DOCUMENT_OWNERS[topic],decisionKey:`authority.${topic}`,choice:"unresolved",path:null,claimIds:[],reason:"An assistant must assess whether this topic applies and which existing source owns it."})),
    roles:AGENT_ROLES.map(role=>({role,status:["coordinator","security","gatekeeper"].includes(role)?"selected":"not-needed",claimIds:["coordinator","security","gatekeeper"].includes(role)?["scope-intent"]:[],reason:"Fixture responsibility assessment; no independent subagent claimed."})),
    bindings:["coordinator","security","gatekeeper"].map(role=>({role:role as "coordinator"|"security"|"gatekeeper",capabilityId:"role-pass",required:true,provider:provider(),fallback:null,fallbackLimitations:null,reason:"Use an explicit host role pass with declared limitations."})),
    workflows:[{action:"plan",owner:"thoth",providerId:"host-role-pass",thothAutomaticTrigger:false,claimIds:["scope-intent"],reason:"A manually invoked proposed workflow; no host routing is claimed."}],files:[],limitations:["This is an assistant-authored assessment; source truth and live capabilities require their own evidence."]};
}
function proposal():SetupProposalV1 {
  const original=assessment();
  return {schemaVersion:1,recordType:"setup-proposal",projectId:original.projectId,scopeDirectory:original.scopeDirectory,projectRoot:original.projectRoot,inventoryDigest:original.inventoryDigest,assessmentDigest:digestRecord(original),recordedAt:timestamp,status:"blocked",pendingQuestion:null,answerStates:[],authorities:original.authorities,roles:original.roles,bindings:original.bindings,workflows:original.workflows,files:original.files,issues:[{code:"authority-unresolved",decisionKey:null,message:"Document applicability and authority choices remain unresolved."}],limitations:["A reviewable proposal does not authorize or apply installation."],applied:false};
}
function request():SetupRequestV1 {return {schemaVersion:1,recordType:"setup-request",assessment:assessment(),answers:[answer()]};}
function rejected(validator:(input:unknown)=>{valid:boolean},input:unknown,label=""):void {assert.equal(validator(input).valid,false,label);}

test("setup records preserve semantic assessment, answers, and proposal as distinct immutable snapshots",()=>{
  const input=request(),result=validateSetupRequest(input);
  assert.equal(result.valid,true,JSON.stringify(result));if(!result.valid)return;
  input.answers[0]!.answer="later answer";input.assessment.claims[0]!.summary="later claim";
  assert.notEqual(result.value.answers[0]!.answer,input.answers[0]!.answer);assert.notEqual(result.value.assessment.claims[0]!.summary,input.assessment.claims[0]!.summary);
  assert.equal(Object.isFrozen(result.value.assessment.bindings[0]!.provider),true);
  assert.throws(()=>result.value.answers.push(answer()),TypeError);
  assert.equal(validateSetupProposal(proposal()).valid,true);
});

test("inventory fingerprint ignores only report time and preserves material evidence changes",()=>{
  const input=inventory(),initial=digestDiscoveryInventory(input);input.recordedAt="2026-11-21T01:00:00.000Z";
  assert.equal(digestDiscoveryInventory(input),initial);
  input.coverage.gaps.push("An authority was unreadable.");assert.notEqual(digestDiscoveryInventory(input),initial);
  const moved=inventory();moved.projectRoot="D:\\Fixture\\Other";assert.notEqual(digestDiscoveryInventory(moved),initial);
  assert.throws(()=>digestDiscoveryInventory({...inventory(),discoveryComplete:true}),/invalid/);
});

test("answers retain stable decision identity separately from user provenance and file dependencies",()=>{
  const input=answer();input.dependencies=[{path:"DESIGN.md",sha256:hash},{path:"optional.md",sha256:null}];
  const result=validateInterviewAnswer(input);assert.equal(result.valid,true,JSON.stringify(result));
  const original=digestInterviewAnswer(input);input.answer="A revised user decision.";assert.notEqual(digestInterviewAnswer(input),original);
  rejected(validateInterviewAnswer,{...answer(),evidence:{...userEvidence(),kind:"inspection"}});
  rejected(validateInterviewAnswer,{...answer(),evidence:{...userEvidence(),source:{kind:"project-file",path:"PROJECT.md",sha256:hash}}});
  const self=answer();self.supersedesAnswerId=self.answerId;rejected(validateInterviewAnswer,self);
  const derived=answer();Object.assign(derived,{authorityPath:"AI-chose-this.md"});rejected(validateInterviewAnswer,derived);
  assert.throws(()=>digestInterviewAnswer({...answer(),answer:""}),/invalid/);
});

test("captured AnswerV2 preserves unknown occurrence time and references typed capture bytes while V1 remains unchanged",()=>{
  const input=capturedAnswer(),result=validateInterviewAnswer(input);assert.equal(result.valid,true,JSON.stringify(result));if(!result.valid||result.value.schemaVersion!==2)return;
  assert.equal(result.value.answeredAt,null);assert.equal(result.value.capturedAt,timestamp);assert.equal(result.value.source.path,input.source.path);
  const initial=digestInterviewAnswer(input);input.source.sha256="b".repeat(64);assert.notEqual(digestInterviewAnswer(input),initial);assert.equal(result.value.source.sha256,hash);
  assert.equal(validateInterviewAnswer(answer()).valid,true);rejected(validateInterviewAnswer,{...answer(),answeredAt:null});
  rejected(validateInterviewAnswer,{...capturedAnswer(),capturedAt:null});rejected(validateInterviewAnswer,{...capturedAnswer(),source:{kind:"host-event",sessionId:"fixture-session",eventId:"fixture-event"}});
  rejected(validateInterviewAnswer,{...capturedAnswer(),source:{kind:"project-file",path:"../outside.json",sha256:hash}});rejected(validateInterviewAnswer,{...capturedAnswer(),evidence:userEvidence()});
  const missing=capturedAnswer() as unknown as Record<string,unknown>;delete missing.answeredAt;rejected(validateInterviewAnswer,missing);
});

test("request version 1 accepts legacy and captured answers together without synthesizing native evidence",()=>{
  const input=request();input.answers.push(capturedAnswer());const result=validateSetupRequest(input);assert.equal(result.valid,true,JSON.stringify(result));if(!result.valid)return;
  assert.deepEqual(result.value.answers.map(item=>item.schemaVersion),[1,2]);
  const newer=result.value.answers[1]!;assert.equal("evidence" in newer,false);assert.equal(Object.isFrozen(newer),true);
  rejected(validateInterviewAnswer,{...capturedAnswer(),schemaVersion:3});
});

test("project-file user statements are capture candidates whose meaning and direct-user provenance need live validation",()=>{
  const input=assessment();input.evidence[0]={...userEvidence(),source:{kind:"project-file",path:".thoth/local/interview/intent.json",sha256:hash}};
  assert.equal(validateSetupAssessment(input).valid,true,"Pure shape validation cannot inspect or authenticate capture contents");
  input.evidence[0]={...userEvidence(),source:{kind:"external-url",url:"https://example.invalid/user-input"}};rejected(validateSetupAssessment,input);
  const legacy=answer();legacy.evidence={...userEvidence(),source:{kind:"project-file",path:".thoth/local/interview/intent.json",sha256:hash}};rejected(validateInterviewAnswer,legacy,"Legacy answers must not silently change provenance semantics");
});

test("answer dependencies reject aliases, duplicate paths, and unreadable-as-absent substitutions",()=>{
  for(const dependencies of [[{path:"../outside.md",sha256:hash}],[{path:"Guide.md",sha256:hash},{path:"guide.md",sha256:hash}],[{path:"Guide.md",sha256:hash},{path:"Guide.md",sha256:null}],[{path:"Guide.md",sha256:"invalid"}],[{path:"Guide.md",sha256:null,status:"unreadable"}]])rejected(validateInterviewAnswer,{...answer(),dependencies});
  rejected(validateInterviewAnswer,{...answer(),scopeDirectory:"../outside"});
  const next=answer();next.answerId="answer-2";next.supersedesAnswerId="answer-1";assert.equal(validateInterviewAnswer(next).valid,true);
});

test("semantic claims require evidence and user-statement provenance for confirmation",()=>{
  const noEvidence=assessment();noEvidence.claims[0]!.evidenceIds=[];rejected(validateSetupAssessment,noEvidence);
  const missing=assessment();missing.claims[0]!.evidenceIds=["invented-evidence"];rejected(validateSetupAssessment,missing);
  const unconfirmed=assessment();unconfirmed.claims[0]!.evidenceIds=["host-inspected"];rejected(validateSetupAssessment,unconfirmed);
  const observed=assessment();observed.claims[0]!.classification="observed";observed.claims[0]!.evidenceIds=["host-inspected"];assert.equal(validateSetupAssessment(observed).valid,true);
  const duplicate=assessment();duplicate.evidence.push({...duplicate.evidence[0]!});rejected(validateSetupAssessment,duplicate);
});

test("a conflict requires distinct referenced semantic claims rather than candidate filenames alone",()=>{
  const input=assessment();
  for(const [id,path,summary] of [["design-a","DESIGN.md","Use the existing blue palette."],["design-b","docs/ui.md","Use the replacement orange palette."]]){
    input.evidence.push({evidenceId:id!,kind:"inspection",source:{kind:"project-file",path:path!,sha256:hash},observedAt:timestamp,summary:"Read the cited design guidance."});
    input.claims.push({id:id!,decisionKey:"design.authority",classification:"observed",summary:summary!,confidence:"high",evidenceIds:[id!]});
  }
  input.conflicts.push({id:"design-conflict",decisionKey:"design.authority",claimIds:["design-a","design-b"],reason:"The same UI palette receives incompatible requirements.",resolutionClaimId:null});
  assert.equal(validateSetupAssessment(input).valid,true);
  input.conflicts[0]!.claimIds=["DESIGN.md","docs/ui.md"];rejected(validateSetupAssessment,input);
  input.conflicts[0]!.claimIds=["design-a","design-a"];rejected(validateSetupAssessment,input);
  input.conflicts[0]!.claimIds=["design-a","design-b"];input.claims[2]!.summary=input.claims[1]!.summary;rejected(validateSetupAssessment,input);
  input.claims[2]!.summary="A genuinely incompatible requirement.";input.conflicts[0]!.resolutionClaimId="missing-resolution";rejected(validateSetupAssessment,input);
});

test("authority and selected responsibility choices cannot become supported through empty or dangling claims",()=>{
  for(const choice of ["reuse","create","not-applicable"] as const){const input=assessment();Object.assign(input.authorities[0]!,{choice,path:choice==="not-applicable"?null:"AGENTS.md"});rejected(validateSetupAssessment,input);input.authorities[0]!.claimIds=["scope-intent"];assert.equal(validateSetupAssessment(input).valid,true);}
  const role=assessment();role.roles.find(item=>item.role==="security")!.claimIds=[];rejected(validateSetupAssessment,role);
  const owner=assessment();owner.authorities[0]!.owner="qa";rejected(validateSetupAssessment,owner);
  const missing=assessment();missing.authorities.pop();rejected(validateSetupAssessment,missing);
  const duplicate=assessment();duplicate.roles[1]={...duplicate.roles[0]!};rejected(validateSetupAssessment,duplicate);
});

test("provider declaration, availability, configuration, exercise, and compatibility remain separate",()=>{
  const input=assessment();input.bindings=[{...input.bindings[0]!,provider:{...provider(),availability:"unknown",configuration:"unknown",compatibility:"unknown",applicability:"unknown",exercise:"not-run",version:null,evidenceIds:[]}}];input.workflows=[];
  assert.equal(validateSetupAssessment(input).valid,true,"Unknown provider is an honest assessment, not a readiness claim");
  input.bindings[0]!.provider!.availability="available";rejected(validateSetupAssessment,input);
  input.bindings[0]!.provider!.evidenceIds=["host-inspected"];input.bindings[0]!.provider!.exercise="passed";rejected(validateSetupAssessment,input);
  input.evidence.push({evidenceId:"host-exercised",kind:"execution",outcome:"passed",source:{kind:"host-event",sessionId:"session-1",eventId:"exercise-1"},observedAt:timestamp,summary:"The bounded host capability trial passed."});
  input.bindings[0]!.provider!.evidenceIds.push("host-exercised");assert.equal(validateSetupAssessment(input).valid,true);
  input.bindings[0]!.provider!.exercise="failed";rejected(validateSetupAssessment,input);
  const preference=assessment();for(const binding of preference.bindings)binding.provider!.evidenceIds=["user-intent"];rejected(validateSetupAssessment,preference,"A user preference cannot prove tool availability or compatibility");
});

test("fallbacks are explicit and provider identities cannot silently change between capabilities",()=>{
  const input=assessment();input.bindings[0]!.fallback={...provider(),id:"fallback-provider",name:"Fallback role pass"};input.bindings[0]!.fallbackLimitations="Sequential review is not independent delegation.";
  assert.equal(validateSetupAssessment(input).valid,true);
  input.bindings[1]!.provider!.version="different-version";rejected(validateSetupAssessment,input);
  const duplicate=assessment();duplicate.bindings.push(structuredClone(duplicate.bindings[0]!));rejected(validateSetupAssessment,duplicate);
});

test("one workflow owns each action and existing owners cannot acquire competing Thoth triggers",()=>{
  const input=assessment();Object.assign(input.workflows[0]!,{owner:"existing",thothAutomaticTrigger:false});assert.equal(validateSetupAssessment(input).valid,true);
  input.workflows[0]!.thothAutomaticTrigger=true;rejected(validateSetupAssessment,input);input.workflows[0]!.thothAutomaticTrigger=false;
  input.workflows[0]!.providerId=null;rejected(validateSetupAssessment,input);
  const competing=assessment();competing.workflows.push({...competing.workflows[0]!,owner:"existing"});rejected(validateSetupAssessment,competing);
  const missing=assessment();missing.workflows[0]!.providerId="unlisted-provider";rejected(validateSetupAssessment,missing);
});

test("file intents preserve presence and hashes without treating a proposed create as overwrite permission",()=>{
  const input=assessment();input.files=[{path:"docs/architecture.md",kind:"document",action:"preserve",ownership:"project",sourceState:"existing",sourceHash:hash,reason:"Reuse the existing authoritative guide without replacing it."},{path:".thoth/procedure.md",kind:"procedure",action:"propose-create",ownership:"managed",sourceState:"unverified",sourceHash:null,reason:"Propose a Thoth-owned adaptation; inspect the target before rendering."}];
  assert.equal(validateSetupAssessment(input).valid,true);
  input.files[0]!.action="propose-create";rejected(validateSetupAssessment,input);input.files[0]!.action="preserve";
  input.files[0]!.sourceHash=null;rejected(validateSetupAssessment,input);input.files[0]!.sourceHash=hash;
  input.files[0]!.action="propose-merge";rejected(validateSetupAssessment,input,"Whole project-owned files cannot be merged by setup");input.files[0]!.ownership="mixed";assert.equal(validateSetupAssessment(input).valid,true);input.files[0]!.action="preserve";
  input.files.push({...input.files[1]!,path:".thoth/procedure.md/child"});rejected(validateSetupAssessment,input);
  const alias=assessment();alias.files=[...input.files.slice(0,2),{...input.files[1]!,path:".THOTH/other.md"}];rejected(validateSetupAssessment,alias);
});

test("questions have stable distinct decision keys and proposals expose at most one unanswered question",()=>{
  const input=assessment();input.questions=[{id:"intent-question",decisionKey:"project.intent",prompt:"Who will use this project?",reason:"The intended user is not yet established.",priority:1,options:[],claimIds:[]}];assert.equal(validateSetupAssessment(input).valid,true);
  const current=proposal();current.status="needs-answer";current.pendingQuestion=input.questions[0]!;current.issues=[{code:"missing-answer",decisionKey:"project.intent",message:"One focused answer is needed."}];assert.equal(validateSetupProposal(current).valid,true);
  current.status="needs-review";rejected(validateSetupProposal,current);current.pendingQuestion=null;current.answerStates=[{answerId:"answer-1",decisionKey:"project.intent",status:"awaiting-review",reason:"Interpret the user's answer."}];assert.equal(validateSetupProposal(current).valid,true);
  rejected(validateSetupProposal,{...current,pendingQuestion:[input.questions[0]]});
  input.questions.push({...input.questions[0]!,id:"same-decision-new-words",prompt:"Which audience are we targeting?"});rejected(validateSetupAssessment,input);
});

test("answered-but-unreviewed state is distinct and review references bind the complete answer snapshot",()=>{
  const input=assessment(),given=answer();input.reviewedAnswers=[{answerId:given.answerId,sha256:digestInterviewAnswer(given)}];assert.equal(validateSetupAssessment(input).valid,true);
  input.reviewedAnswers.push({...input.reviewedAnswers[0]!});rejected(validateSetupAssessment,input);
  const current=proposal();current.status="needs-review";current.answerStates=[{answerId:given.answerId,decisionKey:given.decisionKey,status:"awaiting-review",reason:"The supplied answer must be interpreted by the assistant before changing policy."}];current.issues=[{code:"answer-awaiting-review",decisionKey:given.decisionKey,message:"Update the semantic assessment using the actual answer."}];assert.equal(validateSetupProposal(current).valid,true);
  current.issues=[];assert.equal(validateSetupProposal(current).valid,true,"The awaiting-review answer itself explains this state");
  current.status="ready";rejected(validateSetupProposal,current);current.status="needs-review";
  rejected(validateSetupProposal,{...current,applied:true});rejected(validateSetupProposal,{...current,installationAuthorized:true});
});

test("proposal shape permits an offered fallback selection without pretending to validate cross-record semantics",()=>{
  const current=proposal();current.bindings[0]!.provider={...provider(),id:"selected-fallback",name:"Selected offered fallback"};current.bindings[0]!.fallback=null;current.limitations.push("The declared compatible fallback was selected; native delegation was not exercised.");
  assert.equal(validateSetupProposal(current).valid,true);
  current.status="ready";rejected(validateSetupProposal,current,"Blocking issues prevent ready status");
  current.issues=[];assert.equal(validateSetupProposal(current).valid,true,"Engine separately validates resolution, mandatory responsibilities, and capability readiness against the assessment");
  rejected(validateSetupProposal,{...current,status:"installed"});
});

test("request validation snapshots inputs without silently dropping stale or out-of-scope answers",()=>{
  const input=request();input.answers[0]!.projectId="another-project";input.answers[0]!.scopeDirectory="apps/other";
  assert.equal(validateSetupRequest(input).valid,true,"The engine must report out-of-scope answers instead of shape validation hiding them");
  input.answers.push(structuredClone(input.answers[0]!));rejected(validateSetupRequest,input);
  rejected(validateSetupRequest,{...request(),schemaVersion:2});rejected(validateSetupRequest,{...request(),execute:true});
});

test("setup validators reject unknown fields, malformed versions, accessors, and non-JSON inputs",()=>{
  let reads=0;const input=assessment();Object.defineProperty(input,"projectRoot",{enumerable:true,get(){reads++;return inventory().projectRoot;}});rejected(validateSetupAssessment,input);assert.equal(reads,0);
  for(const [validator,record] of [[validateInterviewAnswer,answer()],[validateSetupAssessment,assessment()],[validateSetupProposal,proposal()],[validateSetupRequest,request()]] as const){
    rejected(validator,{...record,schemaVersion:99});rejected(validator,{...record,unknown:true});rejected(validator,{...record,toJSON(){reads++;return record;}});rejected(validator,null);
  }
  assert.equal(reads,0);
  for(const projectRoot of ["relative","C:project","C:/project","D:\\work\\..\\project","D:\\CON\\project","\\\\?\\C:\\project"]){rejected(validateSetupAssessment,{...assessment(),projectRoot},projectRoot);}
});

test("setup bounds limit records and helper requests independently",()=>{
  const input=answer();input.answer="x".repeat(SETUP_BOUNDS.answerBytes);rejected(validateInterviewAnswer,input);
  const large=assessment();large.limitations=["x".repeat(SETUP_BOUNDS.recordBytes)];rejected(validateSetupAssessment,large);
  const questions=assessment();questions.questions=Array.from({length:65},(_,index)=>({id:`q-${index}`,decisionKey:`decision-${index}`,prompt:"Which option?",reason:"Unresolved choice.",priority:index,options:[],claimIds:[]}));rejected(validateSetupAssessment,questions);
  const count=request();count.answers=Array.from({length:257},(_,index)=>({...answer(),answerId:`answer-${index}`}));rejected(validateSetupRequest,count);
  const bytes=request();bytes.answers=Array.from({length:256},(_,index)=>({...answer(),answerId:`answer-${index}`,answer:"\u00e9".repeat(16384)}));rejected(validateSetupRequest,bytes);
});

test("malformed scalar fields return errors without invoking object coercion",()=>{
  for(const [validator,original] of [[validateInterviewAnswer,answer()],[validateInterviewAnswer,capturedAnswer()],[validateSetupAssessment,assessment()],[validateSetupProposal,proposal()]] as const){
    const paths:string[][]=[];
    const visit=(value:unknown,at:string[]):void=>{if(value!==null&&typeof value==="object")for(const [key,child] of Object.entries(value))visit(child,[...at,key]);else paths.push(at);};visit(original,[]);
    for(const path of paths){
      const input=structuredClone(original) as unknown as Record<string,unknown>;let cursor=input;
      for(const key of path.slice(0,-1))cursor=cursor[key] as Record<string,unknown>;
      cursor[path.at(-1)!]={toString:null,valueOf:null};assert.doesNotThrow(()=>rejected(validator,input),path.join("/"));
    }
  }
});

test("new setup role selections accept Scribe and reject stored legacy spellings", () => {
  assert.equal(validateSetupAssessment(assessment()).valid, true);
  for (const legacy of ["scrive", "historian"]) {
    const input = structuredClone(assessment()) as unknown as {roles: {role:string}[]};
    input.roles.find(item => item.role === "scribe")!.role = legacy;
    rejected(validateSetupAssessment, input);
  }
});
