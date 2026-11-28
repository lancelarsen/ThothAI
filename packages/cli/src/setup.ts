import { parseArgs } from "node:util";
import { readArtifact, canonicalProjectRoot } from "../../filesystem/src/project-files.js";
import { initializeSetup, setupStatus, reviewSetup, applySetup, recoverSetup, type SetupReport } from "../../setup/src/index.js";

const help=`Thoth Setup

  thoth setup init --project <directory> --storage <directory> --project-id <id> [--checkout-id <id>]
  thoth setup review --project <directory> --storage <directory> --request <relative-json-path> --codex-executable <absolute-path> --codex-home <directory>
  thoth setup apply --project <directory> --storage <directory> --request <relative-json-path> --codex-executable <absolute-path> --codex-home <directory> --expected-review <digest>
  thoth setup status --project <directory> --storage <directory>
  thoth setup resume|rollback --project <directory> --storage <directory> --transaction <id>

Add --json for machine output. Review/apply accept --request-stdin instead of
--request. Init creates control files and private state, not project guides.
Review requires existing state and can start Codex host services. Apply recomputes
the reviewed content before writing. Recovery uses the saved private receipt.
No trust grant, global installation, publishing, or model turn is requested.
`;
async function readStdin():Promise<Buffer>{
  if(process.stdin.isTTY)throw new TypeError("Pipe the setup workflow request through stdin.");
  const chunks:Buffer[]=[];let size=0;
  const timer=setTimeout(()=>process.stdin.destroy(new Error("Setup workflow input timed out.")),10000);
  try{for await(const chunk of process.stdin){const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=bytes.length;if(size>12*1024*1024)throw new TypeError("Setup workflow exceeds 12 MiB.");chunks.push(bytes);}return Buffer.concat(chunks);}
  finally{clearTimeout(timer);process.stdin.destroy();}
}
export async function setupCommand(args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},storage:{type:"string"},"project-id":{type:"string"},"checkout-id":{type:"string"},request:{type:"string"},"request-stdin":{type:"boolean",default:false},"codex-executable":{type:"string"},"codex-home":{type:"string"},"expected-review":{type:"string"},transaction:{type:"string"},json:{type:"boolean",default:false},help:{type:"boolean",short:"h"}}});
  if(values.help){process.stdout.write(help);return 0;}
  const action=positionals[0];
  if(positionals.length!==1||!["init","review","apply","status","resume","rollback"].includes(action??""))throw new TypeError("Choose setup init, review, apply, status, resume, or rollback.");
  if(!values.project||!values.storage)throw new TypeError("Setup requires explicit project and existing external storage directories.");
  const reviewing=action==="review"||action==="apply",recovering=action==="resume"||action==="rollback";
  if(action!=="init"&&(values["project-id"]!==undefined||values["checkout-id"]!==undefined))throw new TypeError("Identity options apply only to setup init.");
  if(!reviewing&&(values.request!==undefined||values["request-stdin"]||values["codex-executable"]!==undefined||values["codex-home"]!==undefined))throw new TypeError("Request and Codex options apply only to review/apply.");
  if(action!=="apply"&&values["expected-review"]!==undefined)throw new TypeError("--expected-review applies only to setup apply.");
  if(!recovering&&values.transaction!==undefined)throw new TypeError("--transaction applies only to recovery.");
  if(recovering&&!values.transaction)throw new TypeError("Recovery requires a saved transaction ID.");
  if(reviewing&&(Boolean(values.request)===values["request-stdin"]||!values["codex-executable"]||!values["codex-home"]))throw new TypeError("Review/apply require exactly one request source and explicit Codex executable/home.");
  if(action==="apply"&&!values["expected-review"])throw new TypeError("Apply requires --expected-review from setup review.");
  const location={projectRoot:await canonicalProjectRoot(values.project),storageRoot:values.storage,...(values["project-id"]===undefined?{}:{projectId:values["project-id"]}),...(values["checkout-id"]===undefined?{}:{checkoutId:values["checkout-id"]})};
  let result:SetupReport;
  if(action==="init")result=await initializeSetup(location);
  else if(action==="status")result=await setupStatus(location);
  else if(recovering)result=await recoverSetup(location,action as "resume"|"rollback",values.transaction!);
  else{
    const bytes=values["request-stdin"]?await readStdin():(await readArtifact(location.projectRoot,values.request!,{maxBytes:12*1024*1024}))?.bytes;
    if(!bytes)throw new TypeError("The setup workflow request does not exist.");
    let request:unknown;try{request=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{throw new TypeError("The setup workflow request is not valid UTF-8 JSON.");}
    const host={executable:values["codex-executable"]!,codexHome:values["codex-home"]!};
    result=action==="review"?await reviewSetup(location,request,host):await applySetup(location,request,host,values["expected-review"]!);
  }
  if(values.json)process.stdout.write(JSON.stringify(result,null,2)+"\n");
  else{
    process.stdout.write(`Setup ${action}: ${result.status}\n`);
    if(result.reviewDigest)process.stdout.write(`Review Digest: ${result.reviewDigest}\n`);
    if(result.transactionId)process.stdout.write(`Transaction: ${result.transactionId}\n`);
    for(const error of (result.errors??[]) as string[])process.stdout.write(`${error}\n`);
    process.stdout.write("Use --json for the complete review, state, and capability limits.\n");
  }
  return action==="status"&&result.status==="detached"?0:["initialized","opened","reviewed","applied","rolled-back","no-change"].includes(result.status)?0:1;
}
