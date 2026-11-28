import { parseArgs } from "node:util";
import { canonicalProjectRoot,readArtifact } from "../../filesystem/src/project-files.js";
import { PROPOSAL_BOUNDS,ProposalError,parseProposalJson,requireProposalRequest } from "../../contracts/src/core-proposal.js";
import { reviewCoreProposal,applyCoreProposal,resumeCoreProposal,readCoreProposal } from "../../core-proposals/src/index.js";

const help=`Thoth Core Proposals

  thoth core-proposal review --project P --storage S --request-stdin --json
  thoth core-proposal apply|resume --project P --storage S --request-stdin --expected-review H --json
  thoth core-proposal read --project P --storage S --project-id I --checkout-id C --operation O --view status|draft|historical-draft|dossier --json

Use --request <project-relative-json> instead of --request-stdin when needed.
Version 1 core-proposal-request binds operationId, projectId, checkoutId, taskId,
qualified sources, applicabilityContext, audience, transformation, exact draft,
privacy, and semanticReview. First review uses semanticReview:null. Record the
scoped semantic assertion against returned candidate/source digests, then review
again. Apply/resume require the original request and exact reviewed digest.
Default draft access requires a current freshness check; labeled historical
source context is allowed. historical-draft is explicit and
never bypasses removal suppression. Dossier output contains private provenance.
This creates local draft/provenance only; it does not submit or adopt core policy.
The proposal-aware capability may make older learning helpers refuse access.
`;
async function stdin():Promise<Buffer>{
  if(process.stdin.isTTY)throw new ProposalError("noninteractive-input-required");
  const chunks:Buffer[]=[];let size=0;const timer=setTimeout(()=>process.stdin.destroy(new Error("input-timeout")),10000);
  try{for await(const chunk of process.stdin){const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=bytes.length;if(size>PROPOSAL_BOUNDS.requestBytes)throw new ProposalError("request-too-large");chunks.push(bytes);}return Buffer.concat(chunks);}
  finally{clearTimeout(timer);process.stdin.destroy();}
}
export async function coreProposalCommand(args:string[]):Promise<number>{
  let json=args.includes("--json"),invocation=true;
  try{
    const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},storage:{type:"string"},request:{type:"string"},"request-stdin":{type:"boolean"},"expected-review":{type:"string"},"project-id":{type:"string"},"checkout-id":{type:"string"},operation:{type:"string"},view:{type:"string"},json:{type:"boolean"},help:{type:"boolean",short:"h"}}});
    json=values.json===true;if(values.help){process.stdout.write(help);return 0;}
    const action=positionals[0];if(positionals.length!==1||!["review","apply","resume","read"].includes(action??"")||!values.project||!values.storage)throw new ProposalError("invalid-invocation");
    const location={projectRoot:await canonicalProjectRoot(values.project),storageRoot:values.storage};let report:{status:string};
    if(action==="read"){
      if(!values["project-id"]||!values["checkout-id"]||!values.operation||!values.view||values.request||values["request-stdin"]||values["expected-review"]||!["status","draft","historical-draft","dossier"].includes(values.view))throw new ProposalError("invalid-read-invocation");
      invocation=false;report=await readCoreProposal(location,{projectId:values["project-id"],checkoutId:values["checkout-id"],operationId:values.operation,view:values.view as "status"|"draft"|"historical-draft"|"dossier"});
    }else{
      if(Boolean(values.request)===Boolean(values["request-stdin"])||values["project-id"]||values["checkout-id"]||values.operation||values.view||(action==="review"?values["expected-review"]!==undefined:!values["expected-review"]))throw new ProposalError("invalid-request-invocation");
      const bytes=values["request-stdin"]?await stdin():(await readArtifact(location.projectRoot,values.request!,{maxBytes:PROPOSAL_BOUNDS.requestBytes}))?.bytes;if(!bytes)throw new ProposalError("request-missing");
      const request=requireProposalRequest(parseProposalJson(bytes));invocation=false;
      report=action==="review"?await reviewCoreProposal(location,request):action==="apply"?await applyCoreProposal(location,request,values["expected-review"]!):await resumeCoreProposal(location,request,values["expected-review"]!);
    }
    process.stdout.write(json?JSON.stringify(report,null,2)+"\n":`Core Proposal ${action}: ${report.status}\nUse --json for exact local review or requested output.\n`);
    return ["reviewed","published","current"].includes(report.status)||action==="read"&&values.view==="historical-draft"&&report.status==="stale"?0:1;
  }catch(error){
    const report={schemaVersion:1,recordType:"core-proposal-error",status:"error",code:error instanceof ProposalError?error.code:invocation?"invalid-invocation":"proposal-operation-unavailable",submitted:false,authorityChanged:false};
    process.stderr.write(json?JSON.stringify(report)+"\n":`Core Proposal: ${report.code}\n`);return invocation?2:1;
  }
}
