import { AGENT_ROLES, DOCUMENT_OWNERS, DOCUMENT_TOPICS } from "../../../contracts/src/index.js";
import { type InstallationState } from "../../../contracts/src/installation.js";
import { contentOf, type ReconciliationRequestV3 } from "../../../contracts/src/reconciliation.js";
import { digestDiscoveryInventory } from "../../../contracts/src/setup.js";
import { parseSetupWorkflow, type SetupWorkflowRequest } from "../../../contracts/src/setup-workflow.js";
import { discoverProject } from "../../../discovery/src/index.js";
import { previewProject } from "../../../reconcile/src/preview.js";
import { prepareUpdate } from "../../../transactions/src/index.js";
import { openWindowsWorkspace } from "../../../transactions/src/windows-workspace.js";

interface Command {operation:"prepare"|"request";projectRoot:string;storageRoot:string;projectId:string}
const command=JSON.parse(process.argv[2]??"null") as Command;
if(command.operation==="request"){
  const inventory=await discoverProject(command.projectRoot);
  const request:SetupWorkflowRequest={schemaVersion:1,recordType:"setup-workflow-request",taskId:"cli-setup-fixture",routingPath:"AGENTS.md",roleMode:"role-pass",documents:[],setup:{schemaVersion:1,recordType:"setup-request",answers:[],assessment:{schemaVersion:1,recordType:"setup-assessment",assessmentId:"fixture",projectId:command.projectId,scopeDirectory:".",projectRoot:inventory.projectRoot,inventoryDigest:digestDiscoveryInventory(inventory),recordedAt:"2026-11-20T12:00:00.000Z",evidence:[],claims:[],conflicts:[],reviewedAnswers:[],questions:[{id:"purpose",decisionKey:"purpose",prompt:"What should this project do?",reason:"The fixture does not supply a project purpose.",priority:100,options:[],claimIds:[]}],authorities:DOCUMENT_TOPICS.map(topic=>({topic,owner:DOCUMENT_OWNERS[topic],decisionKey:`authority:${topic}`,choice:"unresolved",path:null,claimIds:[],reason:"The project authority needs assessment."})),roles:AGENT_ROLES.map(role=>({role,status:"unresolved",claimIds:[],reason:"The responsibility needs assessment."})),bindings:[],workflows:[],files:[],limitations:["Synthetic unresolved assessment for a process test; no real user interview or host activation is claimed."]}}};
  process.stdout.write(JSON.stringify(parseSetupWorkflow(request))+"\n");
}else if(command.operation==="prepare"){
  const workspace=await openWindowsWorkspace({...command,creationPolicy:"existing-only"});
  try{
    const before=await workspace.withExclusiveLock(async()=>await workspace.readInstallation() as InstallationState);
    const request:ReconciliationRequestV3={schemaVersion:3,recordType:"reconciliation-request",projectId:before.projectId,checkoutId:before.checkoutId,taskId:"cli-recovery-fixture",fromVersion:before.installedVersion,toVersion:"fixture-v1",artifacts:[{path:"managed.txt",ownership:"managed",baseline:null,incoming:contentOf(Buffer.from("Managed fixture content.\n"))},{path:"docs/PROJECT.md",ownership:"project",baseline:null,incoming:contentOf(Buffer.from("# Project\nApproved initial fixture guide.\n")),seed:{formatVersion:1,state:"new"}}]};
    const prepared=await prepareUpdate(workspace,await previewProject(command.projectRoot,request));process.stdout.write(JSON.stringify({prepared,before})+"\n");
  }finally{await workspace.close();}
}else throw new TypeError("Unknown fixture operation.");
