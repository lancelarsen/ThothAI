import { createHash } from "node:crypto";
import { validateProjectRelativePath, type SourceReferenceV1 } from "../../contracts/src/index.js";
import { validateDiscoveryReport } from "../../contracts/src/discovery.js";
import { INPUT_CAPTURE_BOUNDS, validateInputCapture, type InputCaptureV1 } from "../../contracts/src/input-capture.js";
import { canonicalJson, digestRecord } from "../../contracts/src/reconciliation.js";
import {
  digestDiscoveryInventory, digestInterviewAnswer, validateSetupProposal, validateSetupRequest,
  type InterviewAnswer, type SetupAssessmentV1, type SetupProposalV1, type SetupProvider,
} from "../../contracts/src/setup.js";
import { ArtifactError, canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";
import { discoverProject, isPrivateDiscoveryPath } from "./index.js";

/** Explicit read results, including absence. Inventory omission is not absence. */
export interface SetupFileState {path:string;status:"read"|"missing"|"unreadable";sha256:string|null;reason:string|null;captureContentBase64?:string}
const sameScope=(answer:InterviewAnswer,assessment:SetupAssessmentV1)=>answer.projectId===assessment.projectId&&answer.scopeDirectory===assessment.scopeDirectory;
const boundedText=(value:string)=>value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g,"?").slice(0,2048);

function fileStateMap(input:readonly SetupFileState[]):Map<string,SetupFileState> {
  const serialized=canonicalJson(input);
  if(Buffer.byteLength(serialized)>12*1024*1024)throw new TypeError("Explicit file observations exceed their byte budget.");
  const values=JSON.parse(serialized) as SetupFileState[];
  if(!Array.isArray(values)||values.length>1024)throw new TypeError("Expected at most 1024 explicit file observations.");
  const states=new Map<string,SetupFileState>();
  for(const value of values){
    if(!value||typeof value!=="object"||!["path,reason,sha256,status","captureContentBase64,path,reason,sha256,status"].includes(Object.keys(value).sort().join(","))||!validateProjectRelativePath(value.path).valid||states.has(value.path)
      ||!["read","missing","unreadable"].includes(value.status)||!(value.reason===null||typeof value.reason==="string"&&value.reason.length<=2048)
      ||(value.status==="read"?!/^[a-f0-9]{64}$/.test(value.sha256??""):value.sha256!==null))throw new TypeError("Invalid or duplicate explicit file observation.");
    if(value.captureContentBase64!==undefined){
      if(value.status!=="read"||typeof value.captureContentBase64!=="string"||value.captureContentBase64.length>Math.ceil(INPUT_CAPTURE_BOUNDS.recordBytes/3)*4)throw new TypeError("Invalid captured-input byte observation.");
      const bytes=Buffer.from(value.captureContentBase64,"base64");
      if(bytes.toString("base64")!==value.captureContentBase64||bytes.length>INPUT_CAPTURE_BOUNDS.recordBytes||createHash("sha256").update(bytes).digest("hex")!==value.sha256)throw new TypeError("Captured-input bytes do not match their observed hash.");
    }
    states.set(value.path,value);
  }
  return states;
}

/** Derive interview/proposal state from assessed meaning and independently read
 * files. This function does not infer intent, authenticate evidence, or authorize writes. */
export function buildSetupProposal(inventoryInput:unknown,assessmentInput:unknown,answersInput:unknown,fileStates:readonly SetupFileState[],recordedAt=new Date().toISOString()):SetupProposalV1 {
  const inventoryResult=validateDiscoveryReport(inventoryInput);
  const requestResult=validateSetupRequest({schemaVersion:1,recordType:"setup-request",assessment:assessmentInput,answers:answersInput});
  if(!inventoryResult.valid)throw new TypeError("Invalid discovery inventory.");
  if(!requestResult.valid)throw new TypeError(`Invalid setup request: ${requestResult.issues.slice(0,3).map(item=>`${item.path}: ${item.message}`).join("; ")}`);
  const inventory=inventoryResult.value,{assessment,answers}=requestResult.value,states=fileStateMap(fileStates);
  const inventoryDigest=digestDiscoveryInventory(inventory);
  const proposal:SetupProposalV1={schemaVersion:1,recordType:"setup-proposal",projectId:assessment.projectId,scopeDirectory:assessment.scopeDirectory,projectRoot:inventory.projectRoot,inventoryDigest,assessmentDigest:digestRecord(assessment),recordedAt,status:"blocked",pendingQuestion:null,answerStates:[],authorities:structuredClone(assessment.authorities),roles:structuredClone(assessment.roles),bindings:structuredClone(assessment.bindings),workflows:structuredClone(assessment.workflows),files:structuredClone(assessment.files),issues:[],limitations:[
    "This is an assistant-assessed setup proposal, not an installation, rendered byte diff, or authorization to apply changes.",
    "Source and event references are validated as data; semantic accuracy and evidence authenticity require host review.",
    "File observations are bounded reads, not a lock or an atomic snapshot against concurrent changes.",
    ...assessment.limitations,
  ],applied:false};
  let staleAssessment=false;
  const issue=(code:string,message:string,decisionKey:string|null=null)=>{
    if(proposal.issues.length<128)proposal.issues.push({code,decisionKey,message:boundedText(message)});
    else proposal.issues[127]={code:"issue-limit",decisionKey:null,message:"Additional issues exceeded the report limit; narrow the assessment."};
  };
  const stale=(message:string,decisionKey:string|null=null)=>{staleAssessment=true;issue("stale-assessment",message,decisionKey);};
  if(assessment.projectRoot!==inventory.projectRoot)stale("The assessment belongs to a different canonical project root.");
  if(assessment.inventoryDigest!==inventoryDigest)stale("The project inventory changed; reassess affected decisions using current evidence. Independent answers can remain reusable.");
  if(inventory.coverage.truncated||inventory.coverage.gaps.length)issue("inventory-gaps","Inventory coverage is incomplete; retain its gaps and resolve or narrow the discovery scope before a ready proposal.");
  const matches=(path:string,hash:string|null)=>{
    const state=states.get(path);
    return hash===null?state?.status==="missing":state?.status==="read"&&state.sha256===hash;
  };
  const captures=new Map<string,InputCaptureV1|null>();
  const captureAt=(path:string,hash:string):InputCaptureV1|null=>{
    if(!matches(path,hash))return null;
    if(captures.has(path))return captures.get(path)??null;
    let capture:InputCaptureV1|null=null;
    try{
      const encoded=states.get(path)?.captureContentBase64;
      if(encoded!==undefined){
        const checked=validateInputCapture(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.from(encoded,"base64"))));
        if(checked.valid)capture=checked.value;
      }
    }catch{/* Ordinary documents and malformed captures cannot establish input provenance. */}
    captures.set(path,capture);return capture;
  };
  const captureScope=(capture:InputCaptureV1)=>capture.projectId===assessment.projectId&&capture.scopeDirectory===assessment.scopeDirectory;
  const answerCapture=(answer:InterviewAnswer)=>answer.schemaVersion===2&&sameScope(answer,assessment)?captureAt(answer.source.path,answer.source.sha256):null;
  const matchesAnswer=(answer:InterviewAnswer,capture:InputCaptureV1|null)=>answer.schemaVersion===1||capture!==null&&capture.projectId===answer.projectId&&capture.scopeDirectory===answer.scopeDirectory&&capture.decisionKey===answer.decisionKey&&capture.text===answer.answer&&capture.capturedAt===answer.capturedAt&&capture.occurredAt===answer.answeredAt;
  const matchesDependencies=(answer:InterviewAnswer)=>answer.dependencies.every(dependency=>matches(dependency.path,dependency.sha256));
  const checkSource=(source:SourceReferenceV1,label:string)=>{
    if(source.kind==="project-file"&&!matches(source.path,source.sha256))stale(`${label} source changed or could not be verified: ${source.path}`);
  };
  for(const evidence of assessment.evidence)checkSource(evidence.source,"Assessment evidence");
  for(const evidence of assessment.evidence)if(evidence.kind==="user-statement"&&evidence.source.kind==="project-file"){
    const capture=captureAt(evidence.source.path,evidence.source.sha256);
    if(!capture||!captureScope(capture)||capture.origin!=="direct-user")stale("A local user-statement source is not a valid direct-user capture in the assessed scope.");
    else proposal.limitations.push("Confirmed local input is based on a declared direct observation; it is not an authenticated native user event.");
  }
  for(const binding of assessment.bindings)for(const provider of [binding.provider,binding.fallback])if(provider)checkSource(provider.source,"Provider");

  const byId=new Map(answers.map(answer=>[answer.answerId,answer]));
  const superseded=new Set<string>();
  const invalidSupersession=new Set<string>();
  for(const answer of answers){
    if(!sameScope(answer,assessment)||answer.supersedesAnswerId===null)continue;
    const incomingCapture=answerCapture(answer);
    if(!matchesAnswer(answer,incomingCapture)||!matchesDependencies(answer)){
      invalidSupersession.add(answer.answerId);issue("invalid-supersession","A correction's captured source or dependencies could not be verified; the prior answer remains active.",answer.decisionKey);continue;
    }
    const seen=new Set([answer.answerId]);let cursor:InterviewAnswer|undefined=answer;
    while(cursor?.supersedesAnswerId){
      const prior=byId.get(cursor.supersedesAnswerId);
      if(!prior||!sameScope(prior,assessment)||prior.decisionKey!==answer.decisionKey||seen.has(prior.answerId)){
        invalidSupersession.add(answer.answerId);issue("invalid-supersession","An answer correction has a missing, conflicting, or cyclic predecessor.",answer.decisionKey);break;
      }
      if(incomingCapture?.origin==="delegated-context"&&(prior.schemaVersion===1||answerCapture(prior)?.origin!=="delegated-context")){
        invalidSupersession.add(answer.answerId);issue("invalid-supersession","Delegated context cannot supersede a direct-user answer.",answer.decisionKey);break;
      }
      seen.add(prior.answerId);cursor=prior;
    }
    if(!invalidSupersession.has(answer.answerId))superseded.add(answer.supersedesAnswerId);
  }
  const reviewed=new Map(assessment.reviewedAnswers.map(answer=>[answer.answerId,answer.sha256]));
  for(const reference of assessment.reviewedAnswers){
    const answer=byId.get(reference.answerId);
    if(!answer||!sameScope(answer,assessment)||digestInterviewAnswer(answer)!==reference.sha256)stale("A reviewed answer is missing, changed, or outside the assessed scope.");
  }
  for(const answer of answers){
    let status:SetupProposalV1["answerStates"][number]["status"],reason:string;
    const capture=answerCapture(answer),captureMatches=matchesAnswer(answer,capture);
    if(!sameScope(answer,assessment)){status="out-of-scope";reason="The answer belongs to a different project or decision scope.";}
    else if(superseded.has(answer.answerId)){status="superseded";reason="An explicit correction supersedes this answer; it is retained as history.";}
    else if(!captureMatches){status="stale";reason="The captured input is unavailable, invalid, changed, or does not match this answer's identity, text, and times.";}
    else if(!matchesDependencies(answer)){status="stale";reason="An explicit dependency changed, is missing, or could not be inspected; review this answer's applicability.";}
    else if(!invalidSupersession.has(answer.answerId)&&reviewed.get(answer.answerId)===digestInterviewAnswer(answer)){status="current";reason="The assessed answer and its scoped dependencies still match.";}
    else {status="awaiting-review";reason="The user answer is retained; reassess its meaning before changing policy or downstream selections.";}
    proposal.answerStates.push({answerId:answer.answerId,decisionKey:answer.decisionKey,status,reason});
    if(captureMatches&&capture){
      proposal.limitations.push(capture.origin==="delegated-context"?"Reused delegated context is not a direct-user confirmation.":"Locally recorded user input is not an authenticated native event or a complete transcript.");
      if(capture.occurredAt===null)proposal.limitations.push("Some captured input has unknown original occurrence time; capture time is kept separately.");
      if(capture.nativeLocator===null)proposal.limitations.push("Some captured input has no native message locator; local capture identity does not replace it.");
      proposal.limitations.push(...capture.gaps);
    }
  }
  const active=proposal.answerStates.filter(state=>state.status==="current"||state.status==="awaiting-review");
  const answeredKeys=new Set(active.map(state=>state.decisionKey));
  for(const key of answeredKeys)if(active.filter(state=>state.decisionKey===key).length>1)issue("conflicting-answers","Multiple answers remain active without an explicit supersession decision.",key);
  for(const state of proposal.answerStates)if(state.status==="stale"){
    if(reviewed.has(state.answerId))stale("A reviewed answer has an unavailable or changed source or dependency.",state.decisionKey);
    else issue("unresolved-input","A same-scope input has an unavailable, invalid, or changed source or dependency; resolve its provenance and applicability before treating the proposal as ready.",state.decisionKey);
  }

  const evidenceById=new Map(assessment.evidence.map(evidence=>[evidence.evidenceId,evidence]));
  const claimsById=new Map(assessment.claims.map(claim=>[claim.id,claim]));
  for(const claim of assessment.claims)if(claim.classification==="confirmed")for(const evidenceId of claim.evidenceIds){
    const evidence=evidenceById.get(evidenceId);
    if(evidence?.kind==="user-statement"&&evidence.source.kind==="project-file"){
      const capture=captureAt(evidence.source.path,evidence.source.sha256);
      if(!capture||!captureScope(capture)||capture.origin!=="direct-user"||capture.decisionKey!==claim.decisionKey)stale("A confirmed claim does not match its direct-user captured decision.",claim.decisionKey);
    }
  }
  for(const conflict of assessment.conflicts)if(conflict.resolutionClaimId===null)issue("unresolved-conflict",conflict.reason,conflict.decisionKey);
  for(const authority of assessment.authorities){
    if(authority.choice==="unresolved")issue("unresolved-authority",authority.reason,authority.decisionKey);
    else if(authority.choice==="reuse"&&authority.path){
      const path=authority.path;
      const supported=authority.claimIds.some(id=>claimsById.get(id)?.evidenceIds.some(evidenceId=>{
        const source=evidenceById.get(evidenceId)?.source;
        return source?.kind==="project-file"&&source.path===path&&matches(path,source.sha256);
      }));
      if(!supported)issue("authority-evidence","Reusing an authority requires reviewed evidence from that exact current source.",authority.decisionKey);
      if(!assessment.files.some(file=>file.path===path&&(file.action==="preserve"||file.action==="propose-merge")))issue("authority-file-intent","The reused authority needs a preserving file-level intent.",authority.decisionKey);
    }else if(authority.choice==="create"&&authority.path){
      if(!matches(authority.path,null))issue("authority-not-absent","A new authority path must be explicitly observed absent.",authority.decisionKey);
      if(!assessment.files.some(file=>file.path===authority.path&&file.action==="propose-create"))issue("authority-file-intent","A new authority needs a matching proposed file.",authority.decisionKey);
    }
  }
  for(const role of assessment.roles){
    if(role.status==="unresolved")issue("unresolved-role",role.reason);
    if(role.status==="selected"&&!assessment.bindings.some(binding=>binding.role===role.role&&binding.required))issue("missing-role-capability",`The selected ${role.role} responsibility has no required capability binding.`);
  }
  for(const role of ["coordinator","security","gatekeeper"])if(!assessment.roles.some(item=>item.role===role&&item.status==="selected"))issue("required-responsibility",`Assign the ${role} responsibility; it may be a host role pass rather than a separate agent.`);
  const usable=(provider:SetupProvider|null)=>provider!==null&&provider.applicability==="applicable"&&provider.compatibility==="compatible"&&provider.availability==="available"&&provider.configuration!=="unknown"&&provider.exercise!=="failed"
    &&(provider.version!==null||provider.source.kind==="project-file"||provider.source.kind==="host-event"||provider.source.kind==="external-url"&&provider.source.revision!==undefined);
  for(const binding of proposal.bindings){
    if(!assessment.roles.some(role=>role.role===binding.role&&role.status==="selected"))issue("unselected-binding-role",`A binding targets an unselected ${binding.role} responsibility.`);
    if(!usable(binding.provider)&&usable(binding.fallback)&&binding.fallbackLimitations===null){
      const original=binding.provider;
      binding.provider=binding.fallback;binding.fallback=original;
      binding.fallbackLimitations=original?"The original provider is retained as an unusable alternative; reassess it before selection.":null;
      binding.reason=boundedText(`Propose the available fallback provider. ${binding.reason}`);
    }
    if(binding.required&&!usable(binding.provider))issue("capability-gap",`Required capability ${binding.capabilityId} for ${binding.role} has no applicable compatible available provider.`);
    if(binding.provider?.configuration==="not-configured")proposal.limitations.push(`Proposed provider ${binding.provider.id} still requires configuration before use.`);
    if(binding.provider?.source.kind==="host-event")proposal.limitations.push(`Provider ${binding.provider.id} relies on supplied host evidence; verify current availability near use${binding.provider.version===null?" and retain its unknown version":""}.`);
  }
  const selectedProviders=new Map(proposal.bindings.flatMap(binding=>binding.provider?[[binding.provider.id,binding.provider] as const]:[]));
  if(assessment.workflows.length===0)issue("missing-workflow-ownership","Assign responsibility for the proposed workflow actions.");
  for(const workflow of assessment.workflows){
    if(workflow.owner==="unresolved")issue("workflow-conflict",workflow.reason);
    if(workflow.owner==="thoth"||workflow.owner==="existing"){
      const provider=workflow.providerId?selectedProviders.get(workflow.providerId):undefined;
      if(!provider||!usable(provider))issue("workflow-provider-gap",`The ${workflow.action} action lacks a usable proposed owner provider.`);
    }
  }
  for(const file of assessment.files){
    if(file.action==="omit")continue;
    if(file.sourceState==="unverified")issue("unverified-file",`The proposed file has not been inspected: ${file.path}`);
    else if(!matches(file.path,file.sourceHash))stale(`A proposed file changed or could not be inspected: ${file.path}`);
    if(isPrivateDiscoveryPath(file.path))issue("private-file-intent",`Private or generated paths cannot become setup artifacts: ${file.path}`);
    if(file.action==="propose-create"||file.action==="propose-merge"){
      const providerSource=assessment.bindings.some(binding=>[binding.provider,binding.fallback].some(provider=>provider&&provider.kind!=="thoth-procedure"&&provider.source.kind==="project-file"&&provider.source.path.toLowerCase()===file.path.toLowerCase()));
      if(providerSource)issue("provider-source-write",`Preserve the existing provider source and adapt through a distinct Thoth-owned procedure: ${file.path}`);
    }
  }
  if(!staleAssessment&&!active.some(state=>state.status==="awaiting-review")){
    proposal.pendingQuestion=[...assessment.questions].filter(question=>!answeredKeys.has(question.decisionKey)).sort((a,b)=>b.priority-a.priority||a.id.localeCompare(b.id))[0]??null;
  }
  proposal.limitations=[...new Set(proposal.limitations.map(boundedText))];
  if(proposal.limitations.length>32){
    proposal.limitations=proposal.limitations.slice(0,31).concat("Additional limitations remain in the assessed record; narrow the proposal before claiming readiness.");
    issue("limitation-limit","Combined assessment and runtime limitations exceed the supported report bound.");
  }
  proposal.status=staleAssessment?"needs-assessment":active.some(state=>state.status==="awaiting-review")?"needs-review":proposal.pendingQuestion?"needs-answer":proposal.issues.length?"blocked":"ready";
  const checked=validateSetupProposal(proposal);
  if(!checked.valid)throw new Error(`Setup producer violated its record contract: ${checked.issues.slice(0,3).map(item=>`${item.path}: ${item.message}`).join("; ")}`);
  return checked.value;
}

/** Fresh scoped reads are separate from user/assistant-authored record claims. */
export async function proposeSetup(project:string,input:unknown):Promise<SetupProposalV1> {
  const checked=validateSetupRequest(input);
  if(!checked.valid)throw new TypeError(`Invalid setup request: ${checked.issues.slice(0,3).map(item=>`${item.path}: ${item.message}`).join("; ")}`);
  const request=checked.value,root=await canonicalProjectRoot(project),inventory=await discoverProject(root);
  if(request.assessment.projectRoot!==root)return buildSetupProposal(inventory,request.assessment,request.answers,[]);
  const paths=new Set<string>(),capturePaths=new Set<string>();
  const addSource=(source:SourceReferenceV1)=>{if(source.kind==="project-file")paths.add(source.path);};
  for(const evidence of request.assessment.evidence){addSource(evidence.source);if(evidence.kind==="user-statement"&&evidence.source.kind==="project-file")capturePaths.add(evidence.source.path);}
  for(const authority of request.assessment.authorities)if(authority.path)paths.add(authority.path);
  for(const file of request.assessment.files)if(file.action!=="omit")paths.add(file.path);
  for(const binding of request.assessment.bindings)for(const provider of [binding.provider,binding.fallback])if(provider)addSource(provider.source);
  for(const answer of request.answers)if(sameScope(answer,request.assessment)){
    for(const dependency of answer.dependencies)paths.add(dependency.path);
    if(answer.schemaVersion===2){paths.add(answer.source.path);capturePaths.add(answer.source.path);}
  }
  if(paths.size>1024)throw new TypeError("Setup evidence exceeds the 1024-path read budget.");
  const states:SetupFileState[]=[];let bytes=0;
  for(const path of [...paths].sort()){
    const excluded=isPrivateDiscoveryPath(path)||inventory.coverage.excludedPaths.some(prefix=>path===prefix||path.startsWith(`${prefix}/`))||inventory.boundaries.some(boundary=>boundary.kind==="nested-repository"&&(path===boundary.path||path.startsWith(`${boundary.path}/`)));
    if(excluded||(inventory.coverage.truncated||inventory.coverage.gaps.length>0)&&!inventory.sources.some(source=>source.path===path&&source.status==="read")||bytes>=8*1024*1024){
      states.push({path,status:"unreadable",sha256:null,reason:"Evidence was excluded or exceeds the supported read scope."});continue;
    }
    try {
      const file=await readArtifact(root,path,{maxBytes:Math.min(capturePaths.has(path)?INPUT_CAPTURE_BOUNDS.recordBytes:1024*1024,8*1024*1024-bytes)});
      if(file){bytes+=file.sizeBytes;states.push({path,status:"read",sha256:file.sha256,reason:null,...(capturePaths.has(path)?{captureContentBase64:file.bytes.toString("base64")}: {})});}
      else states.push({path,status:"missing",sha256:null,reason:"The scoped read observed the path absent."});
    }catch(error){states.push({path,status:"unreadable",sha256:null,reason:error instanceof ArtifactError?error.message:"Evidence could not be read."});}
  }
  return buildSetupProposal(inventory,request.assessment,request.answers,states);
}
