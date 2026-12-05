import { parseArgs } from "node:util";
import { canonicalProjectRoot } from "../../filesystem/src/project-files.js";
import { diagnoseSetup, diagnoseSetupCapabilities, diagnoseSetupDocuments } from "../../setup/src/index.js";
import type { InstallationDiagnostics } from "../../setup/src/diagnostics.js";
import type { DocumentDiagnosis } from "../../setup/src/document-diagnostics.js";

const help=`Thoth Doctor

  thoth doctor --project <directory> --storage <existing-external-directory> [--json]
  thoth doctor --project <directory> --storage <existing-external-directory> --documents [--capabilities] [--json]
  thoth doctor --project <directory> --storage <existing-external-directory> --capabilities [--json]
  thoth doctor --project <directory> --storage <existing-external-directory> --capabilities --host codex --codex-executable <absolute-exe> --codex-home <directory> [--json]

Inspect trusted installation records and tracked files without repairing them.
Existing state is required. Missing state is never initialized automatically.
Host execution and skill activation remain unverified. Ordinary mode does not
check project-authority content. Use --json for findings and coverage limits.
Use --capabilities for configured-source checks. Explicit host options start
the selected Codex service for catalog inspection; they do not run a model turn.
Use --documents for bounded mapped-guide and installed Markdown link checks.
Semantic review and repairs require the Doctor skill's source-backed workflow.
`;

export async function doctorCommand(args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:"string"},storage:{type:"string"},documents:{type:"boolean",default:false},capabilities:{type:"boolean",default:false},host:{type:"string"},"codex-executable":{type:"string"},"codex-home":{type:"string"},json:{type:"boolean",default:false},help:{type:"boolean",short:"h"}}});
  if(values.help){process.stdout.write(help);return 0;}
  if(positionals.length||!values.project||!values.storage)throw new TypeError("Doctor requires explicit project and existing external storage directories.");
  const hasHostOptions=values.host!==undefined||values["codex-executable"]!==undefined||values["codex-home"]!==undefined;
  if(hasHostOptions&&(!values.capabilities||values.host!=="codex"||!values["codex-executable"]||!values["codex-home"]))throw new TypeError("Host inspection requires --capabilities, --host codex, --codex-executable, and --codex-home together.");
  const location={projectRoot:await canonicalProjectRoot(values.project),storageRoot:values.storage};
  const host=hasHostOptions?{executable:values["codex-executable"]!,codexHome:values["codex-home"]!}:undefined;
  let report:Record<string,unknown>={...(values.capabilities?await diagnoseSetupCapabilities(location,host):values.documents?await diagnoseSetupDocuments(location):await diagnoseSetup(location))};
  if(values.documents){
    const documentReport=values.capabilities?await diagnoseSetupDocuments(location):report;
    const documents=documentReport.documents as DocumentDiagnosis|undefined;
    const sourceDiagnosis=documentReport.diagnosis as InstallationDiagnostics|undefined;
    const initial=report.diagnosis as InstallationDiagnostics|undefined;
    const sameInstallation=sourceDiagnosis?.installation?.installationDigest===initial?.installation?.installationDigest;
    report={...report,schemaVersion:3,documents:documents??null,acceptableForExit:report.status==="diagnosed"&&documentReport.status==="diagnosed"&&sameInstallation&&
      (values.capabilities?report.acceptableForExit===true:["healthy","detached"].includes(initial?.status??""))&&["checks-passed","dormant"].includes(documents?.status??""),
      coverage:{documents:documents?.status??"unavailable",semanticReview:"not-run",liveCatalog:hasHostOptions?"requested":"not-checked"}};
    if(!sameInstallation)report.errors=[...(Array.isArray(report.errors)?report.errors:[]),{code:"installation-observation-changed",message:"Separate diagnostic observations do not describe the same installation."}];
  }
  const diagnosis=report.diagnosis as InstallationDiagnostics|undefined;
  if(values.json)process.stdout.write(JSON.stringify(report,null,2)+"\n");
  else{
    process.stdout.write(`Tracked Installation: ${report.status==="diagnosed"?diagnosis?.status:report.status}\n`);
    if(values.capabilities){
      const configuration=report.configuration as {status:string}|null|undefined;
      process.stdout.write(`Configured Capability Inspection: ${report.status==="diagnosed"?configuration?.status??"unavailable":report.status}. Use --json for source identities, availability, and limits.\n`);
    }
    const documents=report.documents as DocumentDiagnosis|undefined;
    process.stdout.write(`Document Checks: ${values.documents?documents?.status??"unavailable":"not checked"}. Semantic Review: not run. Live Catalog: ${hasHostOptions?"requested (see configured result)":"not checked"}.\n`);
    for(const item of documents?.findings??[])process.stdout.write(`${item.status}: ${item.path??"documents"}${item.line===null?"":`:${item.line}`}: ${item.code}${item.target?` (${item.target})`:""}\n`);
    for(const finding of diagnosis?.findings??[])process.stdout.write(`${finding.status}: ${finding.path??finding.kind}: ${finding.message}\n`);
    for(const error of (report.errors??[]) as (string|{code:string;message:string})[])process.stdout.write(`${typeof error==="string"?error:`${error.code}: ${error.message}`}\n`);
    process.stdout.write("No repairs applied. Host execution and skill activation were not tested.\n");
  }
  if(values.capabilities||values.documents)return report.acceptableForExit===true?0:1;
  return report.status==="diagnosed"&&["healthy","detached"].includes(diagnosis?.status??"")?0:1;
}
