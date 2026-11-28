import assert from "node:assert/strict";
import test from "node:test";
import { contentOf } from "../src/reconciliation.js";
import { parseProposalJson, proposalDigests, requireProposalRequest, requireProposalRegistration, type CoreProposalRequestV1 } from "../src/core-proposal.js";
import { CORE_PROPOSAL_CAPABILITY_DIGEST, learningCapabilitiesDigest } from "../src/learning-capabilities.js";
import { removalHash, requireCopyTarget, requireRemovalReviewV2Diagnostics } from "../src/learning-removal.js";

export function proposalRequest():CoreProposalRequestV1 {
  return {schemaVersion:1,recordType:"core-proposal-request",operationId:"one",projectId:"ProjectA",checkoutId:"CheckoutA",taskId:"task:proposal",sources:[{role:"architect",recordId:"one",sha256:"a".repeat(64),scopeDirectory:".",decisionKey:"shared-lists",use:"current-support"}],applicabilityContext:{branch:null,version:null},audience:"thoth-core-maintainers",transformation:{version:"core-generalization-v1",author:"assistant"},draft:contentOf(Buffer.from("# Preserve Existing Interaction Patterns\n\nInspect the nearest production page before adding related controls. Validate the relevant interaction and responsive states.\n")),privacy:{profile:"core-proposal-private-v1",disallowedLiterals:[{ruleId:"private-name",literal:"Private Project"}]},semanticReview:null};
}
test("proposal input snapshots exact reviewed bytes without persisting literal-rule fields in candidate metadata",()=>{
  const input=proposalRequest(),value=requireProposalRequest(input),first=proposalDigests(value);
  input.sources[0]!.recordId="mutated";input.privacy.disallowedLiterals[0]!.literal="changed";
  assert.equal(value.sources[0]!.recordId,"one");assert.ok(Object.isFrozen(value.privacy.disallowedLiterals[0]));
  assert.ok(!JSON.stringify(first.candidate).includes("Private Project"));assert.ok(!JSON.stringify(first.candidate).includes("disallowedLiterals"));
  assert.notEqual(proposalDigests(requireProposalRequest(input)).requestDigest,first.requestDigest);
  const review={schemaVersion:1 as const,candidateDigest:first.candidateDigest,sourceSnapshotDigest:"b".repeat(64),reviewer:{kind:"assistant" as const,label:"QA"},reviewedAt:"2026-11-21T00:00:00.000Z",decision:"pass" as const,checks:{privateDetails:"reviewed" as const,generalization:"reviewed" as const,historicalUse:"reviewed" as const,examples:"reviewed" as const,authoritySeparation:"reviewed" as const},notes:[],limitations:[]};
  const reviewed=proposalDigests(requireProposalRequest({...value,semanticReview:review}));assert.equal(reviewed.candidateDigest,first.candidateDigest);assert.notEqual(reviewed.requestDigest,first.requestDigest);
});
test("proposal decoder refuses escaped duplicate keys, invalid UTF-8, depth and ambiguous trailing content",()=>{
  for(const text of ['{"a":1,"\\u0061":2}','{"x":{"a":1,"a":2}}','{} {}','{"a":1,}','\uFEFF{}'])assert.throws(()=>parseProposalJson(Buffer.from(text)));
  assert.throws(()=>parseProposalJson(Buffer.from([0xff])));assert.throws(()=>parseProposalJson(Buffer.from('['.repeat(66)+'0'+']'.repeat(66))));
  assert.deepEqual(parseProposalJson(Buffer.from('{"a":[{},"x\\\"y",true,null,2]}')),{a:[{},'x"y',true,null,2]});
});
test("proposal strict primitives, duplicate selections, source modes and draft identity reject before admission",()=>{
  const base=proposalRequest();
  for(const patch of [{operationId:"one\n"},{projectId:"ProjectA\n"},{audience:["thoth-core-maintainers"]},{draft:{...base.draft,sha256:"b".repeat(64)}},{sources:[base.sources[0],base.sources[0]]},{sources:[{...base.sources[0],use:"archive"}]},{extra:true}])assert.throws(()=>requireProposalRequest({...base,...patch}));
  assert.throws(()=>requireProposalRequest({...base,draft:contentOf(Buffer.from("bad\0text"))}));
});
test("capabilities have independent digests and registration remains a bounded exact content-free record",()=>{
  assert.equal(CORE_PROPOSAL_CAPABILITY_DIGEST.length,64);assert.notEqual(learningCapabilitiesDigest([]),learningCapabilitiesDigest([{key:"capability.core-proposals-v1",digest:CORE_PROPOSAL_CAPABILITY_DIGEST}]));
  const d="a".repeat(64),registration={schemaVersion:1,recordType:"core-proposal-registration",operationKey:d,bindingDigest:d,requestDigest:d,reviewDigest:d,sourceSnapshotDigest:d,capabilityPlan:{capability:"core-proposals-v1",action:"enable",beforeDigest:d,afterDigest:"b".repeat(64)},preparedAt:"2026-11-21T00:00:00.000Z",roots:[{recordToken:d,decisionToken:d,supportTokens:{paths:[],records:[],requests:[],decisions:[],content:[],operations:[]}}],objects:[{kind:"draft",sha256:d,bytes:1},{kind:"dossier",sha256:d,bytes:2},{kind:"manifest",sha256:d,bytes:3}]};
  assert.equal(requireProposalRegistration(registration).operationKey,d);
  assert.throws(()=>requireProposalRegistration({...registration,sourcePath:"private.md"}));
  assert.throws(()=>requireProposalRegistration({...registration,objects:[...registration.objects].reverse()}));
});

test("registration diagnostics bind review bytes without becoming a deletion target",()=>{
  const issue={registration:{operationKey:"a".repeat(64),stageToken:"b".repeat(64)},reason:"Unvalidated metadata was preserved."};
  const review={schemaVersion:2,recordType:"learning-removal-review",request:{},binding:{},guardDigest:"c".repeat(64),targets:[],suppression:{},copies:[],indexCatalog:[],unresolved:[issue],sourceObservations:[],indexTargets:[],capabilitiesDigest:"d".repeat(64),proposalCatalogDigest:"e".repeat(64)};
  requireRemovalReviewV2Diagnostics(review);
  assert.notEqual(removalHash(review),removalHash({...review,unresolved:[{...issue,registration:{...issue.registration,stageToken:"f".repeat(64)}}]}));
  for(const registration of [{...issue.registration,extra:true},{operationKey:"a".repeat(64),stageToken:["b".repeat(64)]}])assert.throws(()=>requireRemovalReviewV2Diagnostics({...review,unresolved:[{...issue,registration}]}));
  assert.throws(()=>requireCopyTarget(issue.registration));assert.throws(()=>requireCopyTarget({store:"core-proposal",operationKey:issue.registration.operationKey,kind:"registration",stageToken:issue.registration.stageToken}));
});
