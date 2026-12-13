import { validateProjectRelativePath } from "./index.js";
import { canonicalJson, contentOf, validateReconciliationRequest, type FileContent } from "./reconciliation.js";
import { validateSetupRequest, type SetupRequestV1, type SetupProposalV1 } from "./setup.js";
import { parseBaselineProfile, type BaselineProfileV1 } from "./baseline.js";
import { assertDefaultInputBounds, parseDefaultBaselineProfile, type BaselineProfileV2 } from "./default-baseline.js";

export interface SetupWorkflowRequestV1 {
  schemaVersion:1;recordType:"setup-workflow-request";setup:SetupRequestV1;
  taskId:string;routingPath:string;roleMode:"role-pass";documents:{path:string;content:FileContent}[];
}
export type SetupWorkflowRequestV2=Omit<SetupWorkflowRequestV1,"schemaVersion">&{schemaVersion:2;baseline:BaselineProfileV1};
export type SetupWorkflowRequestV3=Omit<SetupWorkflowRequestV1,"schemaVersion">&{schemaVersion:3;baseline:BaselineProfileV2};
export type SetupWorkflowRequestV4=Omit<SetupWorkflowRequestV1,"schemaVersion"|"roleMode">&{schemaVersion:4;roleMode:"delegated";baseline:BaselineProfileV2};
export type SetupWorkflowRequest=SetupWorkflowRequestV1|SetupWorkflowRequestV2|SetupWorkflowRequestV3|SetupWorkflowRequestV4;
export const DELEGATED_COORDINATION_POLICY=Object.freeze({
  mode:"delegated",specialistExecution:"independent-agent",charterLoading:"coordinator-read-and-supply",unavailable:"report-and-stop-dependent-work",
} as const);
export type DelegatedCoordinationPolicy=typeof DELEGATED_COORDINATION_POLICY;
function check(value:unknown,message:string):asserts value{if(!value)throw new TypeError(message);}
export function parseDelegatedCoordinationPolicy(input:unknown):DelegatedCoordinationPolicy {
  assertDefaultInputBounds(input,1024);
  check(canonicalJson(input)===canonicalJson(DELEGATED_COORDINATION_POLICY),"Unsupported delegated coordination policy.");
  return DELEGATED_COORDINATION_POLICY;
}
/** Check already validated assessment/proposal data. A policy never proves host execution. */
export function delegatedCoordinationIssues(value:Pick<SetupProposalV1,"roles"|"bindings">):string[] {
  const issues:string[]=[];
  const bindings=value.bindings.filter(binding=>binding.capabilityId==="host-delegation");
  if(bindings.length!==1)return ["Delegated coordination requires exactly one explicit host-delegation capability binding."];
  const binding=bindings[0]!,provider=binding.provider;
  if(binding.role!=="coordinator"||!binding.required||!value.roles.some(role=>role.role==="coordinator"&&role.status==="selected"))issues.push("Select Vizier (coordinator) with a required host-delegation capability for delegated coordination.");
  if(binding.fallback!==null)issues.push("Delegated coordination does not substitute a fallback for the explicit host-delegation provider.");
  if(provider===null||provider.kind!=="host"||provider.applicability!=="applicable"||provider.compatibility!=="compatible"
    ||provider.availability!=="available"||provider.configuration==="unknown"||provider.exercise==="failed"||provider.evidenceIds.length===0
    ||!(provider.version!==null||provider.source.kind==="project-file"||provider.source.kind==="host-event"||provider.source.kind==="external-url"&&provider.source.revision!==undefined))issues.push("Delegated coordination requires an inspected, applicable, compatible, available host-delegation provider; unknown support cannot be treated as an available child-agent facility.");
  return issues;
}
export function parseSetupWorkflow(input:unknown):SetupWorkflowRequest{
  assertDefaultInputBounds(input,12*1024*1024);
  const json=canonicalJson(input);check(Buffer.byteLength(json)<=12*1024*1024,"Setup workflow request exceeds 12 MiB.");
  const value=JSON.parse(json) as SetupWorkflowRequest;
  check(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===(value.schemaVersion===2||value.schemaVersion===3||value.schemaVersion===4?"baseline,documents,recordType,roleMode,routingPath,schemaVersion,setup,taskId":"documents,recordType,roleMode,routingPath,schemaVersion,setup,taskId"),"Invalid setup workflow fields.");
  check(value.recordType==="setup-workflow-request"&&((value.schemaVersion===1||value.schemaVersion===2||value.schemaVersion===3)&&value.roleMode==="role-pass"||value.schemaVersion===4&&value.roleMode==="delegated"),"Only versions 1-3 explicit role-pass setup or version 4 explicit delegated setup are supported.");
  if(value.schemaVersion===2)value.baseline=parseBaselineProfile(value.baseline);
  if(value.schemaVersion===3||value.schemaVersion===4)value.baseline=parseDefaultBaselineProfile(value.baseline);
  check(typeof value.taskId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.taskId)&&typeof value.routingPath==="string"&&!value.routingPath.includes("/")&&validateProjectRelativePath(value.routingPath).valid,"Invalid setup task or root instruction filename.");
  check(validateReconciliationRequest({schemaVersion:1,recordType:"reconciliation-request",projectId:"routing",checkoutId:"routing",taskId:"routing",fromVersion:null,toVersion:"routing",artifacts:[{path:value.routingPath,ownership:"mixed",baseline:null,incoming:contentOf(Buffer.from(""))}]}).valid,"Unsupported routing artifact path.");
  const setup=validateSetupRequest(value.setup);check(setup.valid,"Invalid semantic setup request.");value.setup=setup.value;
  check(Array.isArray(value.documents)&&value.documents.length<=100,"Invalid setup document drafts.");
  const seen=new Set<string>();let total=0;
  for(const item of value.documents){
    check(item&&typeof item==="object"&&!Array.isArray(item)&&Object.keys(item).sort().join(",")==="content,path"&&typeof item.path==="string","Invalid document draft.");
    const validated=validateReconciliationRequest({schemaVersion:1,recordType:"reconciliation-request",projectId:"draft",checkoutId:"draft",taskId:"draft",fromVersion:null,toVersion:"draft",artifacts:[{path:item.path,ownership:"project",baseline:null,incoming:item.content}]});
    check(validated.valid&&!seen.has(item.path.toLowerCase()),"Invalid or duplicate document draft.");seen.add(item.path.toLowerCase());
    total+=Buffer.from(item.content.contentBase64,"base64").length;check(total<=8*1024*1024,"Setup drafts exceed 8 MiB.");
  }
  return value;
}
