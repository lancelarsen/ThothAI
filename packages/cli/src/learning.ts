import { parseArgs } from "node:util";
import { canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";
import { LEARNING_BOUNDS, requireLearningRequest, type RecallRequest } from "../../contracts/src/learning.js";
import { recallLearning, saveLearning } from "../../memory/src/index.js";
import { roleFromInput, type AgentRole } from "../../contracts/src/index.js";
import { rebuildLearningIndexes } from "../../memory/src/learning-index.js";
import { changeLearningLifecycle } from "../../memory/src/learning-lifecycle.js";
import { requireLifecycleRequest,LIFECYCLE_BOUNDS } from "../../contracts/src/learning-lifecycle.js";
import { applyLearningRemoval,reviewLearningRemoval,resumeLearningRemoval } from "../../memory/src/learning-removal.js";
import { requireRemovalRequest } from "../../contracts/src/learning-removal.js";

const help=`Thoth Learning

  thoth learn --project <directory> --storage <existing-external-directory> --request <relative-json-path>|--request-stdin [--json]
  thoth recall --project <directory> --storage <existing-external-directory> --project-id <id> --role <role> [--scope <directory>] --query <text> [--decision <key>] [--history] [--branch <branch>] [--version <version>] [--json]

Learn appends one immutable sourced record in an initialized platform workspace.
Version 2 learn requests explicitly reinstate or replace retained withdrawn guidance with a new successor.
Retry an uncertain save using the identical request and operation ID.
Vizier (Chief), Builder, Inquisitor, Watchman and Archivist use coordinator, developer, qa, security and documentation respectively.
Use recall --role legacy-builder to read the original builder namespace.
Recall reads one role and exact directory scope without changing files or indexes.
Use learning-index rebuild or resume for a separate bounded index integration.
Use learning-lifecycle with an exact sourced request to retire or retract guidance.
Use learning-remove review/apply/resume for explicit bounded content removal.
Authority edits remain separate from recorded guidance transitions.
Records do not promote policy or prove implementation. No initialization is implicit.
`;
export async function learningRemovalCommand(args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},storage:{type:"string"},request:{type:"string"},"request-stdin":{type:"boolean"},"review-digest":{type:"string"},"project-id":{type:"string"},"checkout-id":{type:"string"},operation:{type:"string"},json:{type:"boolean"},help:{type:"boolean",short:"h"}}});
  if(values.help){process.stdout.write("thoth learning-remove review|apply --project <directory> --storage <existing-storage> --request-stdin|--request <relative-json> [--review-digest <exact-review-digest>] [--json]\nthoth learning-remove resume --project <directory> --storage <existing-storage> --project-id <id> --checkout-id <id> --operation <original-id> [--json]\nExplicit bounded content removal only. Review resolves managed copies; apply requires its exact fresh digest. Resume uses the original operation identity, without deleted request bodies.\n");return 0;}
  const action=positionals[0];if(positionals.length!==1||!["review","apply","resume"].includes(action??"")||!values.project||!values.storage)throw new Error("Removal requires review, apply, or resume and explicit existing project/storage.");
  let operationId=values.operation;
  try{
    let result;
    if(action==="resume"){
      if(!values["project-id"]||!values["checkout-id"]||!operationId||values.request||values["request-stdin"]||values["review-digest"])throw new Error("Resume requires the original project, checkout, and operation IDs without request bytes.");
      result=await resumeLearningRemoval(values.project,values.storage,{projectId:values["project-id"],checkoutId:values["checkout-id"],operationId});
    }else{
      if(Boolean(values.request)===Boolean(values["request-stdin"])||values.operation||values["project-id"]||values["checkout-id"])throw new Error("Removal review/apply requires exactly one versioned request source.");
      const root=await canonicalProjectRoot(values.project),bytes=values["request-stdin"]?await stdin():(await readArtifact(root,values.request!,{maxBytes:65536}))?.bytes;
      let input:unknown;try{if(!bytes)throw new Error();input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{throw new Error("Removal request is not valid UTF-8 JSON.");}
      const request=requireRemovalRequest(input);operationId=request.operationId;
      if(action==="apply"){if(!values["review-digest"])throw new Error("Apply requires the exact completed review digest.");result=await applyLearningRemoval(root,values.storage,request,values["review-digest"]);}
      else{if(values["review-digest"])throw new Error("Review does not accept an apply digest.");result=await reviewLearningRemoval(root,values.storage,request);}
    }
    process.stdout.write(JSON.stringify(result,null,values.json?2:undefined)+"\n");return ["complete","reviewed"].includes(result.status)?0:1;
  }catch(error){process.stdout.write(JSON.stringify({schemaVersion:1,recordType:"learning-removal-report",status:"not-confirmed",operationId:operationId??null,error:error instanceof Error?error.message:String(error),nextAction:"Inspect retained progress and resume the same issued operation. No missing acknowledgment proves absence or authorizes another target."})+"\n");return 1;}
}
export async function learningLifecycleCommand(args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},storage:{type:"string"},request:{type:"string"},"request-stdin":{type:"boolean"},json:{type:"boolean"},help:{type:"boolean",short:"h"}}});
  if(values.help){process.stdout.write("thoth learning-lifecycle --project <directory> --storage <existing-external-directory> --request <relative-json-path>|--request-stdin [--json]\nAppends exact sourced retirement/retraction evidence. No authority edits, index refresh, deletion, or reactivation. Retry an uncertain publication using the identical request.\n");return 0;}
  if(positionals.length||!values.project||!values.storage||Boolean(values.request)===Boolean(values["request-stdin"]))throw new Error("Lifecycle requires explicit project/storage and exactly one request file or stdin source.");
  const root=await canonicalProjectRoot(values.project),bytes=values["request-stdin"]?await stdin():(await readArtifact(root,values.request!,{maxBytes:LIFECYCLE_BOUNDS.requestBytes}))?.bytes;if(!bytes)throw new Error("Lifecycle request is missing.");let parsed:unknown;try{parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{throw new Error("Lifecycle request is not valid UTF-8 JSON.");}const request=requireLifecycleRequest(parsed);
  try{const report=await changeLearningLifecycle(root,values.storage,request);process.stdout.write(JSON.stringify(report,null,values.json?2:undefined)+"\n");return report.coverage.complete?0:1;}
  catch(error){process.stdout.write(JSON.stringify({schemaVersion:1,recordType:"learning-lifecycle-report",status:"not-confirmed",operationId:request.operationId,eventId:request.eventId,target:request.target,error:error instanceof Error?error.message:String(error),authorityWithdrawal:"not-performed",indexes:"not-updated",contentRemoval:"not-performed",nextAction:"Inspect lifecycle evidence and retry the identical request; preparation alone is not an accepted retirement or retraction."})+"\n");return 1;}
}
export async function learningIndexCommand(args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},storage:{type:"string"},"project-id":{type:"string"},"checkout-id":{type:"string"},operation:{type:"string"},json:{type:"boolean"},help:{type:"boolean",short:"h"}}});
  if(values.help){process.stdout.write("thoth learning-index rebuild|resume --project <directory> --storage <existing-external-directory> --project-id <id> --checkout-id <id> --operation <id> [--json]\nExplicit index integration only; no lesson save, authority-map refresh, or cleanup. Resume the same operation after interruption.\n");return 0;}
  if(positionals.length!==1||!['rebuild','resume'].includes(positionals[0]!)||!values.project||!values.storage||!values['project-id']||!values['checkout-id']||!values.operation)throw new Error("Index integration requires rebuild or resume and explicit project, storage, project-id, checkout-id, and operation.");
  const request={schemaVersion:1,recordType:"learning-index-request",projectId:values['project-id'],checkoutId:values['checkout-id'],operationId:values.operation};
  try{const report=await rebuildLearningIndexes(values.project,values.storage,request,{resume:positionals[0]==='resume'});process.stdout.write(JSON.stringify(report,null,values.json?2:undefined)+"\n");return report.status==='complete'?0:1;}
  catch(error){process.stdout.write(JSON.stringify({schemaVersion:1,recordType:"learning-index-report",status:"not-confirmed",operationId:values.operation,error:error instanceof Error?error.message:String(error),nextAction:"Inspect retained state and resume this operation. A missing acknowledgment does not prove no mutation."})+"\n");return 1;}
}
async function stdin():Promise<Buffer>{
  if(process.stdin.isTTY)throw new Error("Pipe a learning request; interactive input is not supported.");
  const chunks:Buffer[]=[];let size=0;
  const timer=setTimeout(()=>process.stdin.destroy(new Error("Learning input exceeded its 10-second limit.")),10000);
  try{for await(const chunk of process.stdin){const bytes=Buffer.from(chunk);size+=bytes.length;if(size>LEARNING_BOUNDS.requestBytes)throw new Error("Learning request exceeds 128 KiB.");chunks.push(bytes);}return Buffer.concat(chunks);}finally{clearTimeout(timer);process.stdin.destroy();}
}
export async function learningCommand(command:"learn"|"recall",args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},storage:{type:"string"},request:{type:"string"},"request-stdin":{type:"boolean"},"project-id":{type:"string"},role:{type:"string"},scope:{type:"string"},query:{type:"string"},decision:{type:"string"},history:{type:"boolean"},branch:{type:"string"},version:{type:"string"},json:{type:"boolean"},help:{type:"boolean",short:"h"}}});
  if(values.help){process.stdout.write(help);return 0;}
  if(positionals.length||!values.project)throw new Error("Learning commands require an explicit project directory and named options.");
  const root=await canonicalProjectRoot(values.project);
  const output=(result:unknown)=>process.stdout.write(JSON.stringify(result,null,values.json?2:undefined)+"\n");
  if(command==="recall"){
    if(values.request||values["request-stdin"])throw new Error("Recall cannot use write request options.");
    if(!values["project-id"]||!values.role||values.query===undefined)throw new Error("Recall requires project-id, role, and query (empty text is allowed).");
    const request:RecallRequest={projectId:values["project-id"],role:values.role==="legacy-builder"?"builder":roleFromInput(values.role) as AgentRole,scopeDirectory:values.scope??".",query:values.query,...(values.decision===undefined?{}:{decisionKey:values.decision}),...(values.history===undefined?{}:{history:values.history}),...(values.branch===undefined?{}:{branch:values.branch}),...(values.version===undefined?{}:{version:values.version})};
    const report=await recallLearning(root,request,values.storage);output(report);return report.coverage.complete?0:1;
  }
  if(!values.storage||Boolean(values.request)===Boolean(values["request-stdin"]))throw new Error("Learn requires storage and exactly one request file or stdin source.");
  if(["project-id","role","scope","query","decision","history","branch","version"].some(key=>values[key as keyof typeof values]!==undefined))throw new Error("Learn metadata belongs in its versioned request, not recall options.");
  const bytes=values["request-stdin"]?await stdin():(await readArtifact(root,values.request!,{maxBytes:LEARNING_BOUNDS.requestBytes}))?.bytes;
  if(!bytes)throw new Error("Learning request file is missing.");
  let parsed:unknown;
  try{parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}
  catch{throw new Error("Learning request is not valid UTF-8 JSON.");}
  if(parsed&&typeof parsed==="object"&&"role" in parsed&&typeof parsed.role==="string")parsed.role=roleFromInput(parsed.role);
  const request=requireLearningRequest(parsed);
  try{output(await saveLearning(root,values.storage,request));return 0;}
  catch(error){output({schemaVersion:1,recordType:"learning-save",status:"not-confirmed",operationId:request.operationId,error:error instanceof Error?error.message:String(error),nextAction:"Inspect/recall the record and retry the identical request with the same operation ID. A missing acknowledgment does not prove absence; do not start a different operation blindly."});return 1;}
}
