#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readArtifact } from "../../filesystem/src/project-files.js";
import { previewProject } from "../../reconcile/src/preview.js";
import { discoverProject } from "../../discovery/src/index.js";
import { proposeSetup } from "../../discovery/src/setup.js";
import { inspectProject, projectRoot, validateProject } from "./project.js";
import { HELPER_PIN_PATH, HelperInspectionError, inspectCurrentHelper, verifyCurrentHelper } from "../../binding/src/index.js";
import { supportsNodeVersion,SUPPORTED_NODE_MESSAGE } from "../../binding/src/runtime-policy.js";

import {consumeNativeLaunchPrefix} from "../../filesystem/src/launch-context.js";

const help = `Thoth Foundation

Usage:
  thoth inspect --project <directory> [--json]
  thoth discover --project <directory> [--json]
  thoth propose --project <directory> --request <relative-json-path> [--json]
  thoth propose --project <directory> --request-stdin [--json]
  thoth validate --project <directory> [--authority-map <relative-path>] [--json]
  thoth preview --project <directory> --request <relative-json-path> [--json]
  thoth helper [--json]
  thoth helper --project <directory> [--pin <relative-json-path>] [--json]
  thoth setup <init|review|apply|status|resume|rollback> [options]
  thoth rename --project <old> --destination <new> --storage <container> --project-id <id> --checkout-id <id> [--apply-review <digest>]
  thoth doctor --project <directory> --storage <directory> [--json]
  thoth learn --project <directory> --storage <directory> --request-stdin [--json]
  thoth recall --project <directory> --project-id <id> --role <role> --query <text> [--json]
  thoth learning-index <rebuild|resume> --project <directory> --storage <directory> --project-id <id> --checkout-id <id> --operation <id> [--json]
  thoth learning-lifecycle --project <directory> --storage <directory> --request-stdin [--json]
  thoth learning-remove review|apply|resume --project <directory> --storage <directory> [--json]
  thoth history import|list|read|capture [options]
  thoth coordinate assess --project <directory> --request <relative-json-path> [--json]
  thoth activity --project <directory> --request <relative-json-path> [--source-root <export-directory>] [--json | --html]
  thoth sync catalog|review|apply [options]
  thoth detach review|apply [options]
  thoth core-proposal review|apply|resume|read [options]

Inspect, discover, propose, validate, preview, and helper do not modify the target.
Setup has explicit initialization, review, apply, and receipt recovery operations;
use thoth setup --help for their inputs and effects. Inspect is a bounded root
inventory. Discover adds scoped evidence and command/authority candidates;
it does not complete an interview or adopt policies. Propose reconciles an assessed
setup request and prior answers into the next question or file-level proposal.
Validate checks the authority map and its file evidence, not agent behavior.
Preview returns proposed changes and conflicts;
it does not apply them. Helper inspects the running helper or compares it with
a requested project pin; it never executes paths from that pin or installs it.
Fresh-session coordination remains pending.
Doctor inspects existing private installation state and tracked files without
repairs or host execution; use thoth doctor --help for its scope.
`;

async function requestFromStdin():Promise<Buffer>{
  if(process.stdin.isTTY)throw new Error("Pipe a setup request to --request-stdin; interactive input is not supported.");
  const chunks:Buffer[]=[];let total=0;
  const timer=setTimeout(()=>process.stdin.destroy(new Error("Setup request input exceeded its 10-second read bound.")),10000);
  try{
    for await(const chunk of process.stdin){
      const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);total+=bytes.length;
      if(total>8*1024*1024)throw new Error("The setup request exceeds its 8 MiB input limit.");
      chunks.push(bytes);
    }
    return Buffer.concat(chunks);
  }finally{clearTimeout(timer);process.stdin.destroy();}
}

async function main(): Promise<number> {
  if(!supportsNodeVersion(process.versions.node))throw new HelperInspectionError("runtime-version",SUPPORTED_NODE_MESSAGE);
  process.argv=[...process.argv.slice(0,2),...await consumeNativeLaunchPrefix(process.argv.slice(2))];
  if(process.argv[2]==="core-proposal"){const {coreProposalCommand}=await import("./core-proposal.js");return coreProposalCommand(process.argv.slice(3));}
  if(process.argv[2]==="detach"){const {detachCommand}=await import("./detach.js");return detachCommand(process.argv.slice(3));}
  if(process.argv[2]==="sync"){const {syncCommand}=await import("./sync.js");return syncCommand(process.argv.slice(3));}
  if(process.argv[2]==="history"){const {historyCommand}=await import("./history.js");return historyCommand(process.argv.slice(3));}
  if(process.argv[2]==="coordinate"){const {coordinateCommand}=await import("./coordinate.js");return coordinateCommand(process.argv.slice(3));}
  if(process.argv[2]==="activity"){const {activityCommand}=await import("./activity.js");return activityCommand(process.argv.slice(3));}
  if(process.argv[2]==="learning-lifecycle"){const {learningLifecycleCommand}=await import("./learning.js");return learningLifecycleCommand(process.argv.slice(3));}
  if(process.argv[2]==="learning-remove"){const {learningRemovalCommand}=await import("./learning.js");return learningRemovalCommand(process.argv.slice(3));}
  if(process.argv[2]==="learning-index"){const {learningIndexCommand}=await import("./learning.js");return learningIndexCommand(process.argv.slice(3));}
  if(process.argv[2]==="learn"||process.argv[2]==="recall"){const {learningCommand}=await import("./learning.js");return learningCommand(process.argv[2],process.argv.slice(3));}
  if(process.argv[2]==="setup"){const {setupCommand}=await import("./setup.js");return setupCommand(process.argv.slice(3));}
  if(process.argv[2]==="rename"){const {renameCommand}=await import("./rename.js");return renameCommand(process.argv.slice(3));}
  if(process.argv[2]==="doctor"){const {doctorCommand}=await import("./doctor.js");return doctorCommand(process.argv.slice(3));}
  const { values, positionals } = parseArgs({
    allowPositionals: true, strict: true,
    options: {
      project: { type: "string" }, json: { type: "boolean", default: false },
      "authority-map": { type: "string" }, help: { type: "boolean", short: "h" },
      request: { type: "string" },
      pin: { type: "string" },
      "request-stdin": { type: "boolean", default: false },
    },
  });
  if (values.help) { process.stdout.write(help); return 0; }
  const command = positionals[0];
  if (positionals.length !== 1 || !["inspect", "discover", "propose", "validate", "preview", "helper"].includes(command ?? "")) {
    throw new Error("Choose inspect, discover, propose, validate, preview, or helper. Use --help for usage.");
  }
  if (!values.project&&command!=="helper") throw new Error("An explicit --project directory is required.");
  if(values.pin!==undefined&&(command!=="helper"||!values.project))throw new Error("--pin requires helper with an explicit --project directory.");
  if (command !== "validate" && values["authority-map"] !== undefined) throw new Error("--authority-map applies only to validate.");
  if (command !== "preview" && command !== "propose" && values.request !== undefined) throw new Error("--request applies only to preview or propose.");
  if(command!=="propose"&&values["request-stdin"])throw new Error("--request-stdin applies only to propose.");
  if (command === "preview" && !values.request) throw new Error("Preview requires a project-relative --request JSON file.");
  if(command==="propose"&&Boolean(values.request)===values["request-stdin"])throw new Error("Propose requires exactly one of --request or --request-stdin.");
  if(command==="helper"){
    let report:Record<string,unknown>,success=false;
    try{
      if(values.project){
        const root=await projectRoot(values.project),path=values.pin??HELPER_PIN_PATH,file=await readArtifact(root,path);
        if(!file)report={schemaVersion:1,command:"helper",status:"missing-pin",projectRoot:root,path,limitations:["No helper pin was created and no executable was selected from the project."]};
        else{
          let expected:unknown;try{expected=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(file.bytes));}catch{throw new Error("The helper pin is not valid UTF-8 JSON.");}
          const result=await verifyCurrentHelper(expected);report={...result,command:"helper",projectRoot:root,path};success=result.status==="matching-requested-pin";
        }
      }else{report={schemaVersion:1,command:"helper",status:"inspected",...await inspectCurrentHelper()};success=true;}
    }catch(error){if(!(error instanceof HelperInspectionError))throw error;report={schemaVersion:1,command:"helper",status:"unsupported",code:error.code,limitations:[error.message]};}
    if(values.json)process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
    else{process.stdout.write(`Helper: ${report.status}\n`);for(const limit of report.limitations as string[]??[])process.stdout.write(`${limit}\n`);}
    return success?0:1;
  }
  const root = await projectRoot(values.project!);
  if(command==="propose"){
    const bytes=values["request-stdin"]?await requestFromStdin():(await readArtifact(root,values.request!,{maxBytes:8*1024*1024}))?.bytes;
    if(bytes===undefined)throw new Error("The setup request file does not exist.");
    let request:unknown;
    try{request=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}
    catch{throw new Error("The setup request file is not valid JSON.");}
    const report=await proposeSetup(root,request);
    if(values.json)process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
    else{
      process.stdout.write(`Setup Proposal: ${report.status}\n`);
      if(report.pendingQuestion)process.stdout.write(`Next Question: ${report.pendingQuestion.prompt}\n`);
      for(const file of report.files)process.stdout.write(`${file.action}: ${file.path}\n`);
      for(const issue of report.issues)process.stdout.write(`Gap: ${issue.message}\n`);
      process.stdout.write("No changes applied. A ready proposal is for review and does not authorize installation.\n");
    }
    return report.status==="ready"?0:1;
  }
  if (command === "discover") {
    const report=await discoverProject(root);
    if(values.json)process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
    else {
      process.stdout.write(`Project Evidence: ${report.coverage.filesRead} files inspected\n`);
      for(const authority of report.authorities)process.stdout.write(`${authority.topic}: ${authority.candidatePaths.join(", ")||"Unknown"}\n`);
      for(const gap of report.coverage.gaps)process.stdout.write(`Gap: ${gap}\n`);
      process.stdout.write("Candidates need review. Discovery has not adopted project rules, executed commands, or completed an interview.\n");
    }
    return report.coverage.gaps.length||report.coverage.truncated?1:0;
  }
  if (command === "preview") {
    const file = await readArtifact(root, values.request!, {maxBytes:12 * 1024 * 1024});
    if (!file) throw new Error("The preview request file does not exist.");
    let request: unknown;
    try { request = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(file.bytes)); }
    catch { throw new Error("The preview request file is not valid JSON."); }
    const report = await previewProject(root, request);
    if (values.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else {
      process.stdout.write(`Reconciliation preview: ${report.status}\n`);
      for (const artifact of report.artifacts) process.stdout.write(`${artifact.status}: ${artifact.path}: ${artifact.reason}\n`);
      process.stdout.write("Preview leaves project files unchanged. A clean proposal still requires applicable review before any future apply.\n");
    }
    return report.status === "clean" ? 0 : 1;
  }
  if (command === "inspect") {
    const report = await inspectProject(root);
    if (values.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else {
      process.stdout.write(`Inspected root evidence in ${root}\n`);
      const findings = [...report.documents, ...report.markers.filter((item) => item.status === "unreadable")];
      for (const finding of findings) {
        const cause = finding.status === "unreadable" ? `: ${finding.message}` : "";
        process.stdout.write(`${finding.status}: ${finding.path}${cause}\n`);
      }
      process.stdout.write("Full discovery and host capability verification remain pending.\n");
    }
    return report.documents.some((doc) => doc.status === "unreadable") || report.markers.some((item) => item.status === "unreadable") ? 1 : 0;
  }
  const report = await validateProject(root, values["authority-map"]);
  if (values.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    process.stdout.write(`Authority validation: ${report.status}\n`);
    for (const issue of report.issues) process.stdout.write(`${issue.path}: ${issue.message}\n`);
    process.stdout.write("This check does not verify agent execution or semantic correctness.\n");
  }
  return report.status === "valid" ? 0 : 1;
}

try { process.exitCode = await main(); }
catch (error) {
  const message = error instanceof Error ? error.message : "The operation failed.";
  process.stderr.write(`${JSON.stringify({ schemaVersion: 1, error: { code: "invocation-error", message } })}\n`);
  process.exitCode = 2;
}
