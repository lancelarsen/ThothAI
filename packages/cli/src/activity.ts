import {parseArgs} from "node:util";
import {readProjectActivity} from "../../coordination/src/activity-project.js";
import {renderActivityHtml} from "../../coordination/src/activity-html.js";

export async function activityCommand(args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},request:{type:"string"},"source-root":{type:"string"},json:{type:"boolean"},html:{type:"boolean"},help:{type:"boolean"}}});
  if(values.help){process.stdout.write("thoth activity --project <directory> --request <relative-json-path> [--source-root <export-directory>] [--json | --html]\nRead-only task activity from explicit coordination records and selected source exports. Output goes to stdout; no files are written, archive membership authenticated, or native modes activated.\n");return 0;}
  if(positionals.length||!values.project||!values.request||values.json&&values.html)throw new Error("Activity requires --project and --request, with at most one of --json or --html.");
  let report;
  try{report=await readProjectActivity(values.project,values.request,values["source-root"]);}
  catch{throw new Error("Activity source validation or observation failed. Check the selected request, task bindings, paths, hashes, selectors, and input bounds.");}
  if(values.html)process.stdout.write(renderActivityHtml(report));
  else if(values.json)process.stdout.write(JSON.stringify(report,null,2)+"\n");
  else{
    // Captured source text is untrusted, including terminal control sequences.
    const write=(value:string)=>process.stdout.write(value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu,char=>`\\u${char.charCodeAt(0).toString(16).padStart(4,"0")}`));
    write(`Task Activity: ${report.taskId}\nRead-Only Snapshot: ${report.observedAt}\n`);
    for(const gap of report.gaps)write(`Gap: ${gap}\n`);
    for(const run of report.runs){write(`\n${run.id} (${run.mode}): ${run.objective}\n`);for(const id of run.entryIds){const entry=report.entries.find(item=>item.id===id)!;write(`\n${entry.id} | ${entry.kind} | ${entry.role??"Unknown Role"} | ${entry.actualMode??"Execution Mode Unknown"} | ${entry.occurredAt??"Time Unknown"}\n${entry.representation}\n${entry.text}\n`);for(const gap of entry.gaps)write(`Gap: ${gap}\n`);for(const source of entry.sources)write(`Source: ${source.root}:${source.path}#${source.locator} (${source.status})\n`);}}
    for(const relation of report.relations)write(`Relationship (${relation.status}): ${relation.from} ${relation.kind} ${relation.to}\n`);
    for(const limit of report.limitations)write(`Limit: ${limit}\n`);
  }
  // Success means the bounded view rendered, never that its task succeeded.
  return 0;
}
