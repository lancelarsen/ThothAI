import { parseArgs } from "node:util";
import { canonicalProjectRoot } from "../../filesystem/src/project-files.js";
import { diagnoseSetup, diagnoseSetupCapabilities } from "../../setup/src/index.js";
import type { InstallationDiagnostics } from "../../setup/src/diagnostics.js";

const help=`Thoth Doctor

  thoth doctor --project <directory> --storage <existing-external-directory> [--json]
  thoth doctor --project <directory> --storage <existing-external-directory> --capabilities [--json]
  thoth doctor --project <directory> --storage <existing-external-directory> --capabilities --host codex --codex-executable <absolute-exe> --codex-home <directory> [--json]

Inspect trusted installation records and tracked files without repairing them.
Existing state is required. Missing state is never initialized automatically.
Host execution, skill activation, and untracked project authorities remain
unverified. Use --json for findings, evidence hashes, recovery IDs, and limits.
Use --capabilities for configured-source checks. Explicit host options start
the selected Codex service for catalog inspection; they do not run a model turn.
`;

export async function doctorCommand(args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},storage:{type:"string"},capabilities:{type:"boolean",default:false},host:{type:"string"},"codex-executable":{type:"string"},"codex-home":{type:"string"},json:{type:"boolean",default:false},help:{type:"boolean",short:"h"}}});
  if(values.help){process.stdout.write(help);return 0;}
  if(positionals.length||!values.project||!values.storage)throw new TypeError("Doctor requires explicit project and existing external storage directories.");
  const hasHostOptions=values.host!==undefined||values["codex-executable"]!==undefined||values["codex-home"]!==undefined;
  if(hasHostOptions&&(!values.capabilities||values.host!=="codex"||!values["codex-executable"]||!values["codex-home"]))throw new TypeError("Host inspection requires --capabilities, --host codex, --codex-executable, and --codex-home together.");
  const location={projectRoot:await canonicalProjectRoot(values.project),storageRoot:values.storage};
  const host=hasHostOptions?{executable:values["codex-executable"]!,codexHome:values["codex-home"]!}:undefined;
  const report=values.capabilities?await diagnoseSetupCapabilities(location,host):await diagnoseSetup(location);
  const diagnosis=report.diagnosis as InstallationDiagnostics|undefined;
  if(values.json)process.stdout.write(JSON.stringify(report,null,2)+"\n");
  else{
    process.stdout.write(`Tracked Installation: ${report.status==="diagnosed"?diagnosis?.status:report.status}\n`);
    if(values.capabilities){
      const configuration=report.configuration as {status:string}|null|undefined;
      process.stdout.write(`Configured Capability Inspection: ${report.status==="diagnosed"?configuration?.status??"unavailable":report.status}. Use --json for source identities, availability, and limits.\n`);
    }
    for(const finding of diagnosis?.findings??[])process.stdout.write(`${finding.status}: ${finding.path??finding.kind}: ${finding.message}\n`);
    for(const error of (report.errors??[]) as (string|{code:string;message:string})[])process.stdout.write(`${typeof error==="string"?error:`${error.code}: ${error.message}`}\n`);
    process.stdout.write("No repairs applied. Host execution and skill activation were not tested.\n");
  }
  if(values.capabilities)return report.acceptableForExit===true?0:1;
  return report.status==="diagnosed"&&["healthy","detached"].includes(diagnosis?.status??"")?0:1;
}
