import { parseArgs } from "node:util";
import { canonicalProjectRoot,readArtifact } from "../../filesystem/src/project-files.js";
import { HISTORY_BOUNDS } from "../../contracts/src/history.js";
import { requireVersionedHistoryRequest } from "../../history/src/history-codec.js";
import { importHistory,listHistory,readHistory } from "../../history/src/index.js";
import { historyCaptureCommand } from "./history-capture.js";
import { capturedHistoryReadCommand } from "./history-capture-read.js";
import { historyListCommand } from "./history-list.js";

const help=`thoth history import --project <live-checkout> --storage <existing-container> --source-root <directory> --request <relative-json>|--request-stdin [--initialize] [--json]
thoth history list --storage <container> --project-id <id> --archive-id <id> [--source all|imported|captured] [--cursor <token>] [--limit <1..100>] [--json]
thoth history read --storage <container> --project-id <id> --archive-id <id> --import-id <digest> --view observations|items|summary [--cursor <token>] [--limit <1..100>] [--json]
thoth history read --storage <container> --project-id <id> --archive-id <id> --capture-id <id> --view observations|items|coverage [--cursor <token>] [--limit <1..100>] [--json]
thoth history capture --help
Import explicitly selected files; initialization requires existing project/private installation state. List/read need only the existing archive, even after checkout disposal. No automatic capture, expiry, authority adoption, or archive deletion.
Requests: V1 app-server events, selected text or summary text; V2 codex-desktop-read-thread with one prefiltered desktop-bundle artifact. Import does not collect desktop chats. Desktop coverage excludes unexposed user input and unsupported bodies.
Older helpers refuse archives containing V2 committed or pending objects, including reads of V1 entries. Check compatibility before importing into existing storage.
`;
async function inputBytes():Promise<Buffer>{
  if(process.stdin.isTTY)throw new Error("Pipe a history request; interactive input is unsupported.");let total=0;const chunks:Buffer[]=[];
  const timer=setTimeout(()=>process.stdin.destroy(new Error("History input exceeded 10 seconds.")),10000);
  try{for await(const chunk of process.stdin){const bytes=Buffer.from(chunk);total+=bytes.length;if(total>HISTORY_BOUNDS.requestBytes)throw new Error("History request exceeds 128 KiB.");chunks.push(bytes);}return Buffer.concat(chunks);}finally{clearTimeout(timer);process.stdin.destroy();}
}
export async function historyCommand(args:string[]):Promise<number>{
  if(args[0]==="capture")return historyCaptureCommand(args.slice(1));
  if(args[0]==="list")return historyListCommand(args.slice(1));
  if(args[0]==="read"&&args.some(arg=>arg==="--capture-id"||arg.startsWith("--capture-id=")))return capturedHistoryReadCommand(args.slice(1));
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},storage:{type:"string"},"source-root":{type:"string"},request:{type:"string"},"request-stdin":{type:"boolean"},initialize:{type:"boolean"},"project-id":{type:"string"},"archive-id":{type:"string"},"import-id":{type:"string"},view:{type:"string"},cursor:{type:"string"},limit:{type:"string"},json:{type:"boolean"},help:{type:"boolean",short:"h"}}});
  if(values.help){process.stdout.write(help);return 0;}
  if(positionals.length!==1||!['import','list','read'].includes(positionals[0]!)||!values.storage)throw new Error("History requires import, list or read and explicit storage.");
  const command=positionals[0]!;let report:unknown;
  try{
    if(command==="import"){
      if(!values.project||!values['source-root']||Boolean(values.request)===Boolean(values['request-stdin'])||['project-id','archive-id','import-id','view','cursor','limit'].some(key=>values[key as keyof typeof values]!==undefined))throw new Error("Import requires live project, source-root and exactly one versioned request source.");
      const root=await canonicalProjectRoot(values['source-root']),bytes=values['request-stdin']?await inputBytes():(await readArtifact(root,values.request!,{maxBytes:HISTORY_BOUNDS.requestBytes}))?.bytes;if(!bytes)throw new Error("History request is missing.");
      let parsed:unknown;try{parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{throw new Error("History request is not valid UTF-8 JSON.");}
      report=await importHistory(values.project,values.storage,root,requireVersionedHistoryRequest(parsed),{initializeArchive:values.initialize===true});
    }else{
      if(values.project||values['source-root']||values.request||values['request-stdin']||values.initialize||!values['project-id']||!values['archive-id'])throw new Error("Archive retrieval accepts storage/project-id/archive-id and paging options only; it never initializes.");
      const identity={projectId:values['project-id'],archiveId:values['archive-id'],...(values.cursor===undefined?{}:{cursor:values.cursor}),...(values.limit===undefined?{}:{limit:Number(values.limit)})};
      if(command==="list"){if(values['import-id']||values.view)throw new Error("List does not select an import or view.");report=await listHistory(values.storage,identity);}
      else {if(!values['import-id']||!values.view)throw new Error("Read requires import-id and view.");report=await readHistory(values.storage,{...identity,importId:values['import-id'],view:values.view as "observations"|"items"|"summary"});}
    }
    process.stdout.write(JSON.stringify(report,null,values.json?2:undefined)+"\n");return 0;
  }catch(error){process.stdout.write(JSON.stringify({schemaVersion:1,recordType:"history-command-report",status:"not-confirmed",action:command,error:error instanceof Error?error.message:"History operation failed.",nextAction:command==="import"?"Inspect existing archive state and retry the identical request. Missing acknowledgment does not prove no committed import.":"Inspect the existing archive binding and retained evidence; retrieval does not repair or initialize state."})+"\n");return 1;}
}
