import {parseArgs} from "node:util";
import {canonicalProjectRoot,readArtifact} from "../../filesystem/src/project-files.js";
import {assessProjectCoordination} from "../../coordination/src/project.js";
import {CoordinationError} from "../../contracts/src/coordination.js";

export async function coordinateCommand(args:string[]):Promise<number>{
  try{
    const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},request:{type:"string"},json:{type:"boolean"},help:{type:"boolean"}}});
    if(values.help){process.stdout.write("thoth coordinate assess --project <directory> --request <relative-json-path> [--json]\nReads a task brief, selected specialist results, and referenced project files. Does not dispatch, write, activate a mode, or complete a goal.\n");return 0;}
    if(positionals.length!==1||positionals[0]!=="assess"||!values.project||!values.request)throw new Error("arguments");
    const root=await canonicalProjectRoot(values.project),input=await readArtifact(root,values.request,{maxBytes:8*1024*1024});
    if(!input)throw new Error("missing-request");
    const request:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(input.bytes));
    if(!request||typeof request!=="object"||Array.isArray(request)||Object.keys(request).sort().join(",")!=="brief,results")throw new Error("request-fields");
    const {brief,results}=request as {brief:unknown;results:unknown[]};
    const result=await assessProjectCoordination(root,brief,results);
    const after=await readArtifact(root,values.request,{maxBytes:8*1024*1024});
    if(after?.sha256!==input.sha256)throw new Error("request-changed");
    process.stdout.write(JSON.stringify({schemaVersion:1,recordType:"coordination-assessment",...result},null,values.json?2:undefined)+"\n");
    return result.status==="ready-for-coordinator-review"?0:1;
  }catch(error){
    process.stdout.write(JSON.stringify({schemaVersion:1,recordType:"coordination-assessment",status:"not-confirmed",error:error instanceof CoordinationError?error.code:"coordination-assessment-failed",completionProven:false})+"\n");return 1;
  }
}
