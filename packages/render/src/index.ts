import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { baselineConfiguration, parseBaselineResolution, writingAssetDigest, type BaselineResolutionV1 } from "../../contracts/src/baseline.js";
import { assertDefaultInputBounds, DEFAULT_CAPABILITY_IDS, defaultBaselineConfiguration, defaultProcedure, parseDefaultBaselineResolution, procedureSourceDigest, type BaselineResolutionV2 } from "../../contracts/src/default-baseline.js";
import { AGENT_ROLES, ROLE_ALIASES, ROLE_ALIAS_SKILLS, roleUpdateLabel, canonicalAgentRole, roleSkillNames, type AgentRole, validateProjectRelativePath } from "../../contracts/src/index.js";
import { canonicalJson, contentOf, digestRecord, validateReconciliationRequest, type FileContent, type ReconciliationRequest } from "../../contracts/src/reconciliation.js";
import { validateInstallationState } from "../../contracts/src/installation.js";
import { parseHelperPin } from "../../contracts/src/helper-pin.js";
import { digestSetupProposal, validateSetupProposal, type SetupProposalV1, type SetupProvider } from "../../contracts/src/setup.js";
import { DELEGATED_COORDINATION_POLICY, delegatedCoordinationIssues } from "../../contracts/src/setup-workflow.js";
import { reconcileRoutingArtifact, reconcileSeedArtifact, type PreviewArtifact } from "../../reconcile/src/preview.js";
import { createRoutingBlock } from "../../reconcile/src/routing-block.js";
import { PRIOR_METHOD_ASSETS, METHOD_ASSET_PATHS, COMMAND_ASSET_PATHS, PROJECT_ACTION_ASSET_PATHS, roleSkillAssets, commandPickerSkillNames } from "../../contracts/src/sync.js";

export const IMPLEMENTED_SKILLS = ["thoth", "thoth-discover", "thoth-plan", "thoth-goal", "thoth-review", "thoth-doctor", "thoth-learn", "thoth-recall", "thoth-sync"] as const;
const skillFiles = ["thoth/SKILL.md", "thoth/references/detach.md", "thoth-discover/SKILL.md", "thoth-discover/references/discovery-workflow.md", "thoth-discover/references/default-skills.md", "thoth-discover/references/records.md", "thoth-plan/SKILL.md", "thoth-goal/SKILL.md", "thoth-goal/references/context-continuity.md", "thoth-goal/references/coordination.md", "thoth-goal/references/systematic-debugging.md", "thoth-discover/references/source-backed-research.md", "thoth-review/SKILL.md", "thoth-review/references/review-modes.md", "thoth-doctor/SKILL.md", "thoth-learn/SKILL.md", "thoth-learn/references/requests.md", "thoth-learn/references/history.md", "thoth-learn/references/core-proposals.md", "thoth-recall/SKILL.md", "thoth-sync/SKILL.md", "thoth-sync/references/update-workflow.md"];
export const OPTIONAL_WRITING_ASSET_PATHS = ["skills/thoth-humanize/SKILL.md","skills/thoth-humanize/LICENSE.txt"];
const DEFAULT_COMPANION_PATHS = ["skills/thoth-goal/references/systematic-debugging.md","skills/thoth-discover/references/source-backed-research.md"];
const LEGACY_CANONICAL_ASSET_PATHS = [...skillFiles.map(path=>`skills/${path}`).filter(path=>!DEFAULT_COMPANION_PATHS.includes(path)),...AGENT_ROLES.map(role=>`agents/${role}/ROLE.md`)];
const PRE_ROLE_CANONICAL_ASSET_PATHS = [...LEGACY_CANONICAL_ASSET_PATHS,...DEFAULT_COMPANION_PATHS,...OPTIONAL_WRITING_ASSET_PATHS];
export const ROLE_ALIAS_ASSET_PATHS = ROLE_ALIAS_SKILLS.flatMap(name=>[`skills/${name}/SKILL.md`,`skills/${name}/agents/openai.yaml`]);
export const ROLE_SKILL_ASSET_PATHS = AGENT_ROLES.flatMap(roleSkillAssets);
export const ROLE_SHARED_ASSET_PATHS = ['skills/thoth/references/role-routing.md',...AGENT_ROLES.map(role=>`skills/thoth/references/roles/${role}.md`)];
export const ROLE_ENTRYPOINT_ASSET_PATHS = [...ROLE_SKILL_ASSET_PATHS,...ROLE_SHARED_ASSET_PATHS];
const PRE_COMMAND_ASSET_PATHS = [...PRE_ROLE_CANONICAL_ASSET_PATHS,...ROLE_ENTRYPOINT_ASSET_PATHS];
export const ROLE_DEVELOPMENT_PATHS = AGENT_ROLES.flatMap(role=>["GUIDANCE","CHECKLISTS","SKILLS"].map(name=>`agents/${role}/${name}.md`));
export const CANONICAL_ASSET_PATHS = [...METHOD_ASSET_PATHS,...ROLE_DEVELOPMENT_PATHS,...PRE_COMMAND_ASSET_PATHS,...COMMAND_ASSET_PATHS,...PROJECT_ACTION_ASSET_PATHS];
export interface CanonicalBundle {packageName:string;version:string;files:{path:string;content:FileContent}[];digest:string}
export interface RenderHost {
  surface:"desktop"|"cli"|"ide";version:string;
  /** Reviewed claims supplied by the adapter, not evidence authenticated by this pure renderer. */
  instructionSelection:"reviewed"|"unknown";instructionBudgetBytes:number|null;otherInstructionBytes:number|null;
  skillCatalogReviewed:boolean;roleCatalogReviewed:boolean;
  conflictingSkillNames:string[];conflictingRoleNames:string[];
  nativeRoles:boolean;
}
export interface CodexRenderRequestV1 {
  schemaVersion:1;recordType:"codex-render-request";
  proposal:SetupProposalV1;expectedBundleDigest:string;host:RenderHost;
  routing:{path:string;state:"untracked"|"installed"|"removed";baseline:FileContent|null;local:FileContent|null};
  documents:{path:string;content:FileContent}[];
}
export type CodexRenderRequestV2=Omit<CodexRenderRequestV1,"schemaVersion">&{schemaVersion:2;baseline:BaselineResolutionV1};
export type CodexRenderRequestV3=Omit<CodexRenderRequestV1,"schemaVersion">&{schemaVersion:3;baseline:BaselineResolutionV2};
export type CodexRenderRequestV4=Omit<CodexRenderRequestV1,"schemaVersion">&{schemaVersion:4;roleMode:"delegated";baseline:BaselineResolutionV2};
export type CodexRenderRequest=CodexRenderRequestV1|CodexRenderRequestV2|CodexRenderRequestV3|CodexRenderRequestV4;
export interface RenderedArtifact {path:string;ownership:"managed"|"project";kind:"skill"|"agent"|"document"|"record";content:FileContent;source:string|null}
export interface CodexRenderResult {
  schemaVersion:1;recordType:"codex-render-result";status:"rendered"|"needs-review";
  projectId:string;projectRoot:string;proposalDigest:string;bundleDigest:string;
  artifacts:RenderedArtifact[];routing:PreviewArtifact|null;issues:string[];limitations:string[];applied:false;
}
const manifestPath=".thoth/render-manifest.json";
const previousLabels:Record<AgentRole,string>={coordinator:"Chief",architect:"Architect",designer:"Designer",developer:"Developer",builder:"Developer",qa:"QA",documentation:"Documentation",scribe:"Scribe",scrive:"Scribe",historian:"Scribe",researcher:"Researcher",security:"Security",gatekeeper:"Gatekeeper",sage:"Sage"};
const nativeName=(role:AgentRole):string=>role==="coordinator"?"chief":role==="researcher"?"research":role;
function providerConfiguration(provider:SetupProvider|null){
  if(provider===null)return null;
  const {evidenceIds:_evidenceIds,...configuration}=provider;
  // The declared source remains provider identity, including host-event sources.
  // Do not infer that different observed providers are interchangeable.
  return configuration;
}
function check(condition:unknown,message:string):asserts condition {if(!condition)throw new TypeError(message);}
function object(value:unknown,keys:string[],label:string):asserts value is Record<string,unknown>{
  check(value!==null&&typeof value==="object"&&!Array.isArray(value),`${label} must be an object.`);
  check(Object.keys(value).sort().join(",")===keys.sort().join(","),`${label} has missing or unknown fields.`);
}
function text(value:unknown):value is string{return typeof value==="string"&&value.length>0&&value.length<=512&&!/[\u0000-\u001f\u007f]/u.test(value);}
function snapshot(value:unknown):unknown {assertDefaultInputBounds(value,12*1024*1024);const json=canonicalJson(value);check(Buffer.byteLength(json)<=12*1024*1024,"Render input exceeds 12 MiB.");return JSON.parse(json);}
function freeze<T>(value:T):T {if(value&&typeof value==="object"){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;}
function checkContent(path:string,value:unknown):asserts value is FileContent {
  const checked=validateReconciliationRequest({schemaVersion:1,recordType:"reconciliation-request",projectId:"render",checkoutId:"render",taskId:"render",fromVersion:null,toVersion:"render",artifacts:[{path,ownership:"project",baseline:null,incoming:value}]});
  check(checked.valid&&value!==null,`Invalid exact content for ${path}.`);
  const bytes=Buffer.from((value as FileContent).contentBase64,"base64");
  const decoded=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
  check(!decoded.includes("\0"),`NUL content is unsupported: ${path}`);
}
function bundle(input:unknown):CanonicalBundle {
  const value=snapshot(input);object(value,["packageName","version","files","digest"],"Bundle");
  check(value.packageName==="thoth-workspace"&&text(value.version)&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value.version),"Unsupported package identity.");
  check(Array.isArray(value.files)&&value.files.length<=CANONICAL_ASSET_PATHS.length,"Canonical asset set is incomplete or oversized.");
  const seen=new Set<string>();
  for(const file of value.files){object(file,["path","content"],"Canonical asset");check(typeof file.path==="string"&&CANONICAL_ASSET_PATHS.includes(file.path)&&!seen.has(file.path),"Unknown or duplicate canonical asset.");seen.add(file.path);checkContent(file.path,file.content);}
  // Revalidate earlier bundles against the original ten-role closure, without
  // inventing an eleventh charter or alias under their retained digest.
  const sage=seen.has("agents/sage/ROLE.md");
  const roles=AGENT_ROLES.filter(role=>sage||role!=="sage");
  const aliases=ROLE_ALIAS_ASSET_PATHS.filter(path=>seen.has(path)).length;
  check(aliases===0||aliases===ROLE_ALIAS_ASSET_PATHS.length&&sage,"Role alias closure is incomplete.");
  const sageSource=value.files.find(f=>f.path==="skills/thoth-sage/scripts/sage.py");
  const entrypoints=ROLE_ENTRYPOINT_ASSET_PATHS.filter(path=>
    (path!=="skills/thoth-sage/scripts/council.py"||Buffer.from(sageSource?.content.contentBase64??"","base64").includes("council.py"))&&
    (path!=="skills/thoth-sage/scripts/delegation.py"||Buffer.from(sageSource?.content.contentBase64??"","base64").includes("delegation.py"))&&
    (path!=="skills/thoth-sage/scripts/scenarios.json"||Buffer.from(sageSource?.content.contentBase64??"","base64").includes("scenarios.json"))&&
    (path!=="skills/thoth-sage/scripts/methods.json"||Buffer.from(sageSource?.content.contentBase64??"","base64").includes("methods.json"))&&
    (path!=="skills/thoth-sage/scripts/art.json"||Buffer.from(sageSource?.content.contentBase64??"","base64").includes("art.json"))&&
    (aliases>0||!ROLE_ALIAS_ASSET_PATHS.includes(path))&&
    (sage||!path.includes("/thoth-chief/")&&!path.includes("/thoth-sage/")&&!path.endsWith("/roles/sage.md")));
  check(LEGACY_CANONICAL_ASSET_PATHS.every(path=>seen.has(path)||!sage&&path==="agents/sage/ROLE.md"),"Canonical core asset set is incomplete.");
  const commandAssets=COMMAND_ASSET_PATHS.filter(path=>seen.has(path)).length;
  check(commandAssets===0||commandAssets===COMMAND_ASSET_PATHS.length,"Command list asset closure is incomplete.");
  const actionAssets=PROJECT_ACTION_ASSET_PATHS.filter(path=>seen.has(path)).length;
  check(actionAssets===0||actionAssets===PROJECT_ACTION_ASSET_PATHS.length&&commandAssets===COMMAND_ASSET_PATHS.length,"Project action picker assets are incomplete.");
  const development=ROLE_DEVELOPMENT_PATHS.filter(path=>seen.has(path)).length;
  check(development===0||development===ROLE_DEVELOPMENT_PATHS.length&&sage&&entrypoints.every(path=>seen.has(path)),"Role development guide set is incomplete.");
  const methods=METHOD_ASSET_PATHS.filter(path=>seen.has(path)).length;
  const prior=methods===PRIOR_METHOD_ASSETS.length&&PRIOR_METHOD_ASSETS.every(path=>seen.has(path));
  const currentMethods=value.files.find(f=>f.path==="skills/thoth-goal/references/specialist-methods.md");
  const expanded=Buffer.from(currentMethods?.content.contentBase64??"","base64").includes("l2-design-challenge.md");
  check(methods===0||prior&&!expanded||methods===METHOD_ASSET_PATHS.length,"Specialist method closure is incomplete.");
  const core=LEGACY_CANONICAL_ASSET_PATHS.length-(sage?0:1);
  check([core,core+2,core+4,core+4+entrypoints.length].includes(seen.size-methods-commandAssets-actionAssets-development),"Canonical asset set is incomplete.");
  check(OPTIONAL_WRITING_ASSET_PATHS.every(path=>seen.has(path))||OPTIONAL_WRITING_ASSET_PATHS.every(path=>!seen.has(path)),"Optional writing asset closure is incomplete.");
  check(DEFAULT_COMPANION_PATHS.every(path=>seen.has(path))||DEFAULT_COMPANION_PATHS.every(path=>!seen.has(path)),"Default companion asset closure is incomplete.");
  check(ROLE_ENTRYPOINT_ASSET_PATHS.every(path=>!seen.has(path))||ROLE_ENTRYPOINT_ASSET_PATHS.every(path=>seen.has(path)===entrypoints.includes(path)),"Role entrypoint closure is incomplete.");
  if(seen.has(ROLE_SHARED_ASSET_PATHS[0]!))for(const role of roles){
    const files=value.files as {path:string;content:FileContent}[];
    check(files.find(file=>file.path===`skills/thoth/references/roles/${role}.md`)!.content.sha256===files.find(file=>file.path===`agents/${role}/ROLE.md`)!.content.sha256,"Bundled role charter differs from its canonical source.");
  }
  const {digest,...unsigned}=value;check(digest===digestRecord(unsigned),"Canonical bundle digest differs from its exact content.");
  return value as unknown as CanonicalBundle;
}

/** Read only this package's fixed canonical asset allowlist; never target project scripts. */
export async function loadCanonicalBundle():Promise<CanonicalBundle>{
  const root=new URL("../../../../",import.meta.url);
  const metadata=JSON.parse(await readFile(new URL("package.json",root),"utf8")) as {name:string;version:string};
  const files=await Promise.all(CANONICAL_ASSET_PATHS.map(async path=>({path,content:contentOf(await readFile(new URL(path,root)))})));
  const unsigned={packageName:metadata.name,version:metadata.version,files};
  return freeze(bundle({...unsigned,digest:digestRecord(unsigned)}));
}

/** Pure rendering. Supplied semantic/host review is not authenticated, and no artifact is installed. */
export function renderCodexAssets(input:unknown,canonical:unknown,helperPin?:unknown,options:{preserveRemovedRouting?:boolean}={}):CodexRenderResult {
  const source=bundle(canonical),raw=snapshot(input);
  const pin=helperPin===undefined?null:parseHelperPin(helperPin);
  check(pin===null||pin.package.name===source.packageName&&pin.package.version===source.version&&pin.canonicalBundleDigest===source.digest,"Helper pin and canonical source package differ.");
  check(raw!==null&&typeof raw==="object","Invalid render request.");
  const version=(raw as {schemaVersion?:unknown}).schemaVersion;
  object(raw,["schemaVersion","recordType","proposal","expectedBundleDigest","host","routing","documents",...(version===2||version===3||version===4?["baseline"]:[]),...(version===4?["roleMode"]:[])],"Render request");
  check((raw.schemaVersion===1||raw.schemaVersion===2||raw.schemaVersion===3||raw.schemaVersion===4)&&raw.recordType==="codex-render-request","Unsupported render request.");
  const delegated=raw.schemaVersion===4;
  if(delegated)check(raw.roleMode==="delegated","Version 4 requires explicit delegated coordination.");
  const baseline=raw.schemaVersion===2?parseBaselineResolution(raw.baseline):null;
  const defaultBaseline=raw.schemaVersion===3||raw.schemaVersion===4?parseDefaultBaselineResolution(raw.baseline):null;
  check(raw.expectedBundleDigest===source.digest,"Pinned canonical bundle changed; reassess before rendering.");
  const proposalCheck=validateSetupProposal(raw.proposal);check(proposalCheck.valid,"Invalid setup proposal.");
  const proposal=proposalCheck.value,proposalDigest=digestSetupProposal(proposal);
  check(defaultBaseline===null||defaultBaseline.proposalDigest===proposalDigest,"Default coverage was reviewed against a different proposal.");
  check(proposal.scopeDirectory===".","Nested installation rendering is not supported yet.");
  object(raw.host,["surface","version","instructionSelection","instructionBudgetBytes","otherInstructionBytes","skillCatalogReviewed","roleCatalogReviewed","conflictingSkillNames","conflictingRoleNames","nativeRoles"],"Host");
  const h=raw.host;
  check(["desktop","cli","ide"].includes(h.surface as string)&&text(h.version),"Unknown Codex surface/version.");
  check(["reviewed","unknown"].includes(h.instructionSelection as string),"Invalid instruction selection status.");
  for(const key of ["instructionBudgetBytes","otherInstructionBytes"])check(h[key]===null||Number.isSafeInteger(h[key])&&(h[key] as number)>=0&&(h[key] as number)<=16*1024*1024,`Invalid ${key}.`);
  for(const key of ["skillCatalogReviewed","roleCatalogReviewed","nativeRoles"])check(typeof h[key]==="boolean",`Invalid ${key}.`);
  for(const key of ["conflictingSkillNames","conflictingRoleNames"])check(Array.isArray(h[key])&&h[key].length<=100&&(h[key] as unknown[]).every(text),`Invalid ${key}.`);
  object(raw.routing,["path","state","baseline","local"],"Routing input");
  const r=raw.routing;
  const routingCheck=validateReconciliationRequest({schemaVersion:2,recordType:"reconciliation-request",projectId:proposal.projectId,checkoutId:"render",taskId:"render",fromVersion:null,toVersion:source.version,artifacts:[{path:r.path,ownership:"mixed",baseline:r.baseline,incoming:null,routing:{formatVersion:1,state:r.state}}]});
  check(routingCheck.valid,"Invalid routing path/state/baseline.");
  if(r.local!==null)checkContent(r.path as string,r.local);
  check(Array.isArray(raw.documents)&&raw.documents.length<=15,"Expected at most fifteen project document drafts.");
  const docs=new Map<string,FileContent>();
  for(const doc of raw.documents){object(doc,["path","content"],"Document draft");check(typeof doc.path==="string"&&!docs.has(doc.path),"Duplicate document draft.");checkContent(doc.path,doc.content);docs.set(doc.path,doc.content);}
  const request=raw as unknown as CodexRenderRequest;
  const issues:string[]=[];
  if(delegated){
    issues.push(...delegatedCoordinationIssues(proposal));
    if(h.nativeRoles)issues.push("Delegated version 4 does not require or install custom native role wrappers; review those separately.");
  }
  if(proposal.status!=="ready")issues.push("Setup decisions are not ready for rendering.");
  if(proposal.authorities.some(a=>a.choice==="unresolved")||proposal.roles.some(a=>a.status==="unresolved")||proposal.workflows.some(a=>a.owner==="unresolved"))issues.push("Unresolved authority, role, or workflow selection remains.");
  if(h.instructionSelection!=="reviewed")issues.push("The active instruction path has not been reviewed.");
  if(h.instructionBudgetBytes===null||h.otherInstructionBytes===null)issues.push("Instruction loading capacity is unknown.");
  if(!h.skillCatalogReviewed||h.nativeRoles&&!h.roleCatalogReviewed)issues.push("Applicable skill/role catalogs have not been reviewed.");
  if(baseline?.status==="needs-review")issues.push(...baseline.issues);
  if(defaultBaseline?.status==="needs-review")issues.push("Default capability selections require review.",...defaultBaseline.issues,...defaultBaseline.capabilities.flatMap(item=>item.issues));
  const writingSelected=baseline?.selection?.kind==="packaged"||defaultBaseline?.capabilities.some(item=>item.selection?.kind==="procedure"&&item.selection.procedureId==="thoth.humanize")===true;
  if(baseline?.selection?.kind==="packaged"&&(!OPTIONAL_WRITING_ASSET_PATHS.every(path=>source.files.some(file=>file.path===path))||baseline.selection.sourceDigest!==writingAssetDigest(source.files)))issues.push("Selected writing fallback source/resources differ from their pinned identity.");
  for(const capability of defaultBaseline?.capabilities??[]){
    const selection=capability.selection;
    if(selection?.kind!=="procedure")continue;
    const definition=defaultProcedure(selection.procedureId);
    const files=definition.requiredPaths.map(path=>source.files.find(file=>file.path===path));
    if(files.some(file=>!file)){issues.push(`Selected default procedure is missing required resources: ${capability.capabilityId}`);continue;}
    const identities=files.map(file=>({path:file!.path,sha256:file!.content.sha256}));
    if(procedureSourceDigest(selection.procedureId,identities)!==selection.sourceDigest||digestRecord([...identities].sort((a,b)=>a.path.localeCompare(b.path)))!==digestRecord([...selection.resources].sort((a,b)=>a.path.localeCompare(b.path))))issues.push(`Selected default procedure resources changed: ${capability.capabilityId}`);
  }
  const commandSkills=commandPickerSkillNames(source.files);
  if(request.host.conflictingSkillNames.some(name=>IMPLEMENTED_SKILLS.some(skill=>skill===name)||writingSelected&&name==="thoth-humanize"||commandSkills.includes(name)))issues.push("A selected skill name conflicts with an existing catalog entry.");
  const selected=proposal.roles.filter(role=>role.status==="selected").map(role=>role.role);
  const selectedCanonical=[...new Set(selected.map(canonicalAgentRole))];
  const roleEntrypoints=source.files.some(file=>file.path===ROLE_SHARED_ASSET_PATHS[0]);
  const byPath=new Map(source.files.map(file=>[file.path,file.content]));
  const aliases=byPath.has(ROLE_ALIAS_ASSET_PATHS[0]!);
  const labels=aliases?{...previousLabels,...ROLE_ALIASES,builder:ROLE_ALIASES.developer}:previousLabels;
  // Older bundles must reproduce their original routing and TOML bytes, even
  // when they already contain the Order aliases. Only use an exact charter declaration.
  const prefix=(role:AgentRole):string=>{
    const id=canonicalAgentRole(role);
    const charter=byPath.get(`agents/${id}/ROLE.md`);
    const expected=roleUpdateLabel(id);
    const previous=id==="coordinator"?"[👑 Vizier]":id==="researcher"?"[🔎 Researcher]":undefined;
    if(aliases&&charter){
      const source=Buffer.from(charter.contentBase64,"base64");
      for(const label of [expected,previous])if(label&&source.includes("Use `"+label+"`"))return label;
    }
    return `[${labels[role]}]`;
  };
  const usePrefixes=aliases&&prefix("coordinator")!==`[${labels.coordinator}]`;
  if(roleEntrypoints&&request.host.conflictingSkillNames.some(name=>selectedCanonical.some(role=>roleSkillNames(role).includes(name)&&byPath.has(`skills/${name}/SKILL.md`))))issues.push("A selected role skill name conflicts with an existing catalog entry.");
  if(h.nativeRoles&&request.host.conflictingRoleNames.some(name=>(roleEntrypoints?selectedCanonical:selected).map(nativeName).includes(name)))issues.push("A selected native role name conflicts with an existing role.");
  const artifacts:RenderedArtifact[]=[];
  const add=(path:string,ownership:RenderedArtifact["ownership"],kind:RenderedArtifact["kind"],content:FileContent,origin:string|null)=>{
    check(validateProjectRelativePath(path).valid,"Generated path is invalid.");checkContent(path,content);
    artifacts.push({path,ownership,kind,content,source:origin});
  };
  for(const path of [...skillFiles,...METHOD_ASSET_PATHS.map(id=>id.slice("skills/".length))])if(byPath.has(`skills/${path}`))add(`.agents/skills/${path}`,"managed","skill",byPath.get(`skills/${path}`)!,`skills/${path}`);
  for(const path of [...COMMAND_ASSET_PATHS,...PROJECT_ACTION_ASSET_PATHS]){
    const content=byPath.get(path);
    if(content)add(`.agents/${path}`,"managed","skill",content,path);
  }
  if(roleEntrypoints){
    for(const path of [...ROLE_SHARED_ASSET_PATHS,...selectedCanonical.flatMap(roleSkillAssets)])if(byPath.has(path))add(`.agents/${path}`,"managed","skill",byPath.get(path)!,path);
  }
  if(writingSelected)for(const path of OPTIONAL_WRITING_ASSET_PATHS)add(`.agents/${path}`,"managed","skill",byPath.get(path)!,path);
  for(const role of roleEntrypoints?selectedCanonical:selected){
    if(!byPath.has(`agents/${role}/ROLE.md`)){issues.push(`Selected role is unavailable in this bundle: ${role}`);continue;}
    const path=`.thoth/agents/${role}/ROLE.md`;
    add(path,"managed","agent",byPath.get(`agents/${role}/ROLE.md`)!,`agents/${role}/ROLE.md`);
    for(const source of ROLE_DEVELOPMENT_PATHS)if(source.startsWith(`agents/${role}/`)&&byPath.has(source)){
      add(`.thoth/${source}`,"managed","agent",byPath.get(source)!,source);
    }
    if(h.nativeRoles){
      const instructions=`Act as ${labels[role]}. Read ${path}, relevant adjacent guidance and .thoth/render-manifest.json for this project's authority and provider mappings. Follow the assigned task scope and actual host permissions. Prefix authored updates with ${prefix(role)}. Do not spawn other agents unless the task permits it. Report unavailable capabilities and actual evidence.`;
      add(`.codex/agents/${nativeName(role)}.toml`,"managed","agent",contentOf(Buffer.from(`name = ${JSON.stringify(nativeName(role))}\ndescription = ${JSON.stringify(`Thoth ${labels[role]} responsibility; dispatch only for relevant bounded work.`)}\ndeveloper_instructions = ${JSON.stringify(instructions)}\n`)),`agents/${role}/ROLE.md`);
    }
  }
  const needed=new Set(proposal.authorities.filter(a=>a.choice==="create").map(a=>a.path!));
  let instructionSeed:FileContent|null=null;
  for(const [path,content] of docs){
    check(needed.has(path),`Document draft is outside selected creation scope: ${path}`);
    check(proposal.files.some(file=>file.path===path&&file.action==="propose-create"&&file.ownership==="project"&&file.sourceState==="absent"),`Document creation lacks an absent project-owned file intent: ${path}`);
    if(path.toLowerCase()===request.routing.path.toLowerCase()){
      check(path===request.routing.path,"Instruction draft and routing path have different spelling or a case alias.");
      instructionSeed=content;continue;
    }
    add(path,"project","document",content,null);
  }
  for(const path of needed)if(!docs.has(path))issues.push(`Project-specific document content is missing: ${path}`);
  const authorityPaths=proposal.authorities.filter(a=>a.choice==="reuse"||a.choice==="create").map(a=>`${a.topic}: ${JSON.stringify(a.path)}`);
  const routingBody=["## Thoth Coordination","",`Start the first authored progress message, including the message before source inspection or tool calls, with the actual active role in brackets and write in first person. Use ${prefix("coordinator")} for primary intake or the assigned role for an already delegated specialist.`,
    ...(aliases?["Use Vizier, Builder, Inquisitor, Watchman and Archivist as display names. Their stored role IDs are coordinator, developer, qa, security and documentation respectively. Use those IDs for charter paths. Preserve historical attribution and selected roles."]:[]),
    ...(usePrefixes?[`Use these exact prefixes for updates from selected roles: ${selectedCanonical.map(prefix).join(", ")}.`]:[]),
    "Use the project-local thoth skill for setup and workflow routing. Preserve current user direction and existing project authorities.",
    "For substantive work, resolve the actual target root and selected roles first. Follow Specialist Routing in .agents/skills/thoth-goal/references/coordination.md. Dispatch relevant selected specialists as separate agents when permitted and available. Give each the absolute target and request both visible updates. Keep questions and trivial edits direct. Respect delegation restrictions, disabled roles and required independent checks.",
    ...(roleEntrypoints && selectedCanonical.includes("sage") && byPath.has("skills/thoth-sage/scripts/sage.py") ? [
      ...(byPath.has("skills/thoth-sage/scripts/delegation.py")?[
        "When authorized, start the first Vizier brief with --goal ID --work CATEGORIES before dispatch. Record actual --delegate REF or --local-pass REASON with --handoff on specialist tasks. At goal close reconcile the roster and account for each missing owner. Sage assesses Vizier automatically.",
        ...(Buffer.from(byPath.get("skills/thoth-sage/GUIDE.md")?.contentBase64??"","base64").includes("--review-gap") ? [
          "If wisdom --status confirms local model and token metering, include the assignment ID in each dispatch. The specialist runs ledger bind --assignment ID before work and ledger settle --assignment ID at handoff in its own session. Use --model auto. Check ledger reviews --goal ID before closing. Record each independent verdict on the reviewer checkpoint with --reviews TARGET=pass or TARGET=fail. Explain missing evidence and keep it uncredited. Score Vizier's own acceptance separately from specialist revisions."
        ]:[])
      ]:[]),
      `${labels.coordinator} follows .agents/skills/thoth-goal/references/coordination.md#automatic-sage-checkpoints on ordinary work. When local measurement is authorized, use the verified Sage helper. Use one bare python -I command per call with the literal absolute sage.py path. Never pipe, chain, redirect, filter output or use variables. Run status first. Respect automation off, opt-outs and permission denials. Keep contribution permissions unchanged.`,
      ...(Buffer.from(byPath.get("skills/thoth-sage/GUIDE.md")?.contentBase64??"","base64").includes("## Continuous Professional Development")?[
        "For Continuous Professional Development use --compact on routine Sage checkpoints. During a goal attach the same opaque --goal ID to each checkpoint. After all task outcomes, Vizier runs checkpoint --trigger goal once before final reporting. Follow the Sage Guide for queued practice and token reservations."
      ]:[]),
      ...(Buffer.from(byPath.get("skills/thoth-sage/GUIDE.md")?.contentBase64??"","base64").includes("## Specialist Mastery")?[
        Buffer.from(byPath.get("skills/thoth-sage/GUIDE.md")?.contentBase64??"","base64").includes("## Performance Ledger")
          ? Buffer.from(byPath.get("skills/thoth-sage/GUIDE.md")?.contentBase64??"","base64").includes("## First Check Accountability")
            ? "For Specialist Mastery follow the Performance Ledger. Before dispatch start each substantive assignment including Vizier via brief --role ROLE --task CATEGORY --risk LEVEL --assignment ID with the same --goal when applicable. Return the first acceptance outcome and receipt before revising. Record ledger check before rework and on retest. Close the same --id. For a single pass use --first-check pass --verification METHOD. Otherwise supply checks or a reasoned gap per Sage Guide. Include skill, indicator and review evidence. Reconcile dispatches at goal close with --roster ID,ID. Process practicalDue. Keep .thoth/local/mastery.html private."
            : "For Specialist Mastery follow the Sage Guide's Performance Ledger. Before substantive work run brief --role ROLE --task CATEGORY --risk LEVEL --assignment ID once per specialist assignment with the current --goal when applicable. Log ledger check before rework and after rechecking. Close the same --id with verification, observed indicators, skill and review evidence. For one verified pass use --first-check pass. Keep unknowns missing. Process eligible practicalDue prompts. Keep .thoth/local/mastery.html private."
          : "For Specialist Mastery follow the Sage Guide. Before substantive work use brief --role ROLE --task CATEGORY --risk LEVEL once per participating role. Apply project authority first. Include observed skill outcomes and review evidence at task close. Process eligible practicalDue prompts. Keep .thoth/local/mastery.html private."
      ]:[]),
      `Record each observed failure (including a reproduced failing baseline) immediately with checkpoint --trigger failure --correct 0. Also checkpoint user corrections (not ordinary code repairs), repeats, approvals, instruction and model changes, milestones and releases. Before closing meaningful work, ${labels.coordinator} records one checkpoint --trigger task per substantive role, including ${labels.coordinator}. Supply --id, --role, --model (or unknown), --task and --evidence each time. Use short opaque identifiers only, no paths or prose. Include --correct 1 or 0 when tests establish the outcome. Omit unknown scores. Keep routine success quiet and report uncovered checks.`,
    ] : []),
    "Read .thoth/render-manifest.json for authority, role, provider, and workflow mappings. Honor existing workflow owners and avoid competing automatic triggers. Load only relevant role charters and guides.",
    "Native planning and goals stay under the host's lifecycle. Discover missing context before planning. Invoke only skills that actually exist; report unavailable workflows.",
    `For each participating specialist, require an initial update and a result or blocker in first person under its actual [Role] label, ${aliases?`including ${prefix("qa")} for QA`:"including uppercase [QA]"}. Longer assignments also report meaningful milestones; do not dispatch unnecessary roles merely to produce messages.`,
    `${labels.coordinator} must promptly relay actual received specialist updates into the main conversation under the specialist's label, preserving first-person perspective and meaning, before its own synthesis. Activity banners, tool output, child-only messages, and ${labels.coordinator} assignment summaries do not satisfy this requirement.`,
    "Before completion, check that every participating specialist has a visible start update and result or blocker in the main conversation, and that actual recordings have verified-content notices and file links where available. Report missing updates honestly; never invent a message, result, or specialist attribution. Identify a primary-agent role pass as a role pass, not independent agent work.",
    "After an authorized Markdown rule, decision, or lesson write succeeds and its saved content is checked, the writing role reports in first person what it recorded and provides a clickable Markdown file link; in Codex desktop, use an absolute file target with an optional line number. Relay specialist recording reports into the main conversation. Distinguish proposed, unsaved, failed, or partially saved writes from verified saved changes; do not write merely to produce an update, and this reporting rule grants no new write authority.",
    "Read .agents/skills/thoth-goal/references/coordination.md#visible-coordination before dispatch for the reporting and relay procedure. These project-scoped instructions ship through Thoth install and update; they do not change global instructions or guarantee host message delivery.",
    `Attribute ${labels.coordinator} summaries of another agent's work to that agent. Preserve project learning and retained history; no background capture is implied.`,
    "","Project authority routes:",...authorityPaths.map(line=>`- ${line}`),...(baseline?.selection?["",`For project prose, use ${baseline.selection.kind==="packaged"?"the project-local thoth-humanize skill":`the reviewed writing provider ${JSON.stringify(baseline.selection.providerId)} (${JSON.stringify(baseline.selection.source.name)}); locate and verify its current catalog source against the manifest hashes`}. Preserve current project writing rules and exact requested text. Provider installation/catalog observations do not establish exercised behavior.`]:[])].join("\n");
  const defaultRoutes=defaultBaseline?.status==="resolved"?["","Default capability routes (load only when applicable):",...DEFAULT_CAPABILITY_IDS.map(id=>defaultBaseline.capabilities.find(item=>item.capabilityId===id)!).map(item=>{
    const selection=item.selection!;
    return selection.kind==="procedure"
      ?`- ${item.capabilityId}: ${defaultProcedure(selection.procedureId).trigger} Read .agents/${defaultProcedure(selection.procedureId).reference}.`
      :`- ${item.capabilityId}: use reviewed provider ${JSON.stringify(selection.providerId)} (${JSON.stringify(selection.source.name)}); verify its current catalog source and manifest resource hashes before use.`;
  }),"Configured procedures do not prove task tools are available or behavior was exercised. Follow current project rules and report missing prerequisites."]:[];
  const delegatedRoutes=delegated?[
    "",`Delegated specialist coordination is required for relevant specialist work. The ${labels.coordinator} may coordinate and the ${labels.developer} may perform primary implementation directly; do not create unnecessary child agents.`,
    "For each specialist assignment, follow the professional development procedure in .agents/skills/thoth-goal/references/coordination.md. Read the selected .thoth/agents/<role>/ROLE.md and applicable project authorities, then supply their relevant instructions, bounded task, owned paths, and expected evidence to a separate child agent using the host's actual delegation facility. Custom .codex/agents wrappers are not required.",
    "Report actual child identities, specialist updates, and observed results. A role label or a sequential role pass is not evidence of separate-agent work. If delegation is unavailable or unverified for a required assignment, report the gap and stop dependent work; do not silently substitute a role pass.",
    "The configured delegation policy and supplied host-delegation assessment do not prove that any specialist was dispatched or exercised. Verify the current host capability at use and preserve actual execution evidence.",
  ]:[];
  const incoming=createRoutingBlock([routingBody,...defaultRoutes,...delegatedRoutes].join("\n"));
  const routing=instructionSeed===null
    ?reconcileRoutingArtifact({path:request.routing.path,ownership:"mixed",baseline:request.routing.baseline,incoming,routing:{formatVersion:1,state:request.routing.state}},request.routing.local)
    :reconcileSeedArtifact({path:request.routing.path,ownership:"mixed",baseline:null,incoming,routing:{formatVersion:1,state:"untracked"},seed:{formatVersion:1,projectContent:instructionSeed}},request.routing.local);
  if(instructionSeed!==null&&(request.routing.state!=="untracked"||request.routing.baseline!==null))issues.push("Instruction seeding requires an untracked routing scope with no prior baseline.");
  if(routing.action==="blocked")issues.push(routing.reason);
  if(request.routing.state==="removed"&&!options.preserveRemovedRouting)issues.push("Routing was previously removed; rendering does not authorize restoration.");
  const routingIntent=proposal.files.find(file=>file.path.toLowerCase()===request.routing.path.toLowerCase());
  if(!routingIntent)issues.push("The selected routing path has no reviewed file intent in the setup proposal.");
  if(routingIntent){
    if(routingIntent.path!==request.routing.path)issues.push("Routing path spelling differs from the reviewed file intent.");
    if(routingIntent.ownership!==(instructionSeed===null?"mixed":"project")||routingIntent.sourceState==="unverified")issues.push("Routing requires an explicit ownership-compatible file intent with reviewed source state.");
    if(routing.action!=="none"&&(routingIntent.action==="preserve"||routingIntent.action==="omit"))issues.push("Routing change contradicts the proposal's preserved or omitted file intent.");
    if(routingIntent.sourceState==="existing"&&routingIntent.sourceHash!==request.routing.local?.sha256||routingIntent.sourceState==="absent"&&request.routing.local!==null)issues.push("Routing observation differs from the setup proposal's source state.");
  }
  const resulting=routing.action==="write"?routing.proposal:routing.local;
  if(h.instructionBudgetBytes!==null&&h.otherInstructionBytes!==null&&Buffer.from(resulting?.contentBase64??"","base64").length+(h.otherInstructionBytes as number)>(h.instructionBudgetBytes as number))issues.push("Rendered instructions exceed the supplied host loading budget.");
  if(pin)add(".thoth/helper-pin.json","managed","record",contentOf(Buffer.from(JSON.stringify(pin,null,2)+"\n")),null);
  // Audit freshness belongs to the result/review, not generated configuration:
  // recording its inventory/assessment digest here can make each subsequent
  // commit or inspection of this manifest demand another manifest-only update.
  const configuration={
    schemaVersion:delegated?7:defaultBaseline?6:baseline?5:4,recordType:"codex-render-manifest",projectId:proposal.projectId,projectRoot:proposal.projectRoot,
    package:{name:source.packageName,version:source.version,bundleDigest:source.digest},host:request.host,
    authorities:proposal.authorities.map(({claimIds:_claimIds,reason:_reason,...authority})=>authority),
    roles:proposal.roles.map(({claimIds:_claimIds,reason:_reason,...role})=>role),
    bindings:proposal.bindings.map(({reason:_reason,...binding})=>({...binding,provider:providerConfiguration(binding.provider),fallback:providerConfiguration(binding.fallback)})),
    workflows:proposal.workflows.map(({claimIds:_claimIds,reason:_reason,...workflow})=>workflow),
    ...(baseline?{baseline:baselineConfiguration(baseline)}:{}),
    ...(defaultBaseline&&defaultBaseline.status==="resolved"?{baseline:defaultBaselineConfiguration(defaultBaseline)}:{}),
    ...(delegated?{coordination:DELEGATED_COORDINATION_POLICY}:{}),
    learning:{ownership:"project",creation:"on-first-supported-record",roles:selected.map(role=>({role,index:`.thoth/agents/${role}/LEARNINGS.md`,detailsDirectory:`.thoth/memory/lessons/${role}`}))},
    artifacts:artifacts.map(({content,...file})=>({...file,sha256:content.sha256})),routing:{path:request.routing.path,incomingSha256:incoming.sha256,projectSeedSha256:instructionSeed?.sha256??null},
    manifestPath,helperBinding:pin===null?"not-configured":{status:"proposed",path:".thoth/helper-pin.json",pinDigest:pin.digest},hostActivation:"not-run",capture:"not-configured",applied:false,
  };
  // Covers every persisted field except the digest itself. The artifact list
  // already excludes the manifest, so neither fingerprint is self-referential.
  const manifest={...configuration,configurationDigest:digestRecord(configuration)};
  add(manifestPath,"managed","record",contentOf(Buffer.from(JSON.stringify(manifest,null,2)+"\n")),null);
  const reused=new Set(proposal.authorities.filter(a=>a.choice==="reuse").map(a=>a.path!.toLowerCase()));
  const providers=new Set(proposal.bindings.flatMap(binding=>[binding.provider,binding.fallback]).flatMap(provider=>provider?.source.kind==="project-file"?[provider.source.path.toLowerCase()]:[]));
  if(routing.action!=="none"&&providers.has(request.routing.path.toLowerCase()))issues.push("Routing change would modify a selected provider source.");
  for(const artifact of artifacts){
    const key=artifact.path.toLowerCase(),intent=proposal.files.find(file=>file.path.toLowerCase()===key);
    if(reused.has(key)||providers.has(key)||intent&&(intent.action==="preserve"||intent.action==="omit"||intent.ownership!==artifact.ownership))issues.push(`Generated asset conflicts with preserved authority, provider, or file intent: ${artifact.path}`);
  }
  if(baseline?.selection?.kind==="existing"){
    const entry=baseline.selection;const protectedPaths=[entry.source.path,...entry.resources.map(resource=>join(dirname(entry.source.path),resource.path))].map(path=>path.toLowerCase());
    for(const artifact of artifacts)if(protectedPaths.includes(join(proposal.projectRoot,artifact.path).toLowerCase()))issues.push(`Generated asset would modify a reused writing provider: ${artifact.path}`);
    if(routing.action!=="none"&&protectedPaths.includes(join(proposal.projectRoot,request.routing.path).toLowerCase()))issues.push("Routing would modify a reused writing provider.");
  }
  for(const capability of defaultBaseline?.capabilities??[]){
    const entry=capability.selection;if(entry?.kind!=="existing")continue;
    const protectedPaths=[entry.source.path,...entry.resources.map(resource=>join(dirname(entry.source.path),resource.path))].map(path=>path.toLowerCase());
    for(const artifact of artifacts)if(protectedPaths.includes(join(proposal.projectRoot,artifact.path).toLowerCase()))issues.push(`Generated asset would modify a reused default provider: ${artifact.path}`);
    if(routing.action!=="none"&&protectedPaths.includes(join(proposal.projectRoot,request.routing.path).toLowerCase()))issues.push(`Routing would modify a reused default provider: ${capability.capabilityId}`);
  }
  const paths=[...artifacts.map(file=>file.path),request.routing.path];
  const seen=new Set<string>();
  for(const path of paths){const folded=path.toLowerCase();check(!seen.has(folded)&&![...seen].some(other=>folded.startsWith(other+"/")||other.startsWith(folded+"/")),"Rendered paths overlap or have case aliases.");seen.add(folded);}
  check(artifacts.reduce((sum,file)=>sum+Buffer.from(file.content.contentBase64,"base64").length,0)<=8*1024*1024,"Rendered artifact bundle exceeds 8 MiB.");
  return freeze({schemaVersion:1,recordType:"codex-render-result",status:issues.length?"needs-review":"rendered",projectId:proposal.projectId,projectRoot:proposal.projectRoot,proposalDigest,bundleDigest:source.digest,artifacts:issues.length?[]:artifacts,routing:issues.length?null:routing,issues,limitations:["Pure rendering does not read or change the target project, authenticate supplied host reviews, or authorize installation.","The manifest describes proposed assets, not installed state. Actual file freshness, ownership, instruction loading, role activation, and helper binding require separate installation checks.","Project-owned documents use create-only seed operations; whole-file reconciliation must not relabel those documents as managed."],applied:false});
}

/** Re-render canonical inputs before producing a request; never promote a caller-
 * supplied output manifest into trusted installation ownership. */
export function createCodexReconciliation(input:unknown,canonical:unknown,installation:unknown,taskId:string,helperPin?:unknown,options:{preserveRemovedRouting?:boolean}={}):{rendered:CodexRenderResult;request:ReconciliationRequest}{
  const rendered=renderCodexAssets(input,canonical,helperPin,options);
  check(rendered.status==="rendered"&&rendered.routing!==null,"Rendering still requires review.");
  const checked=validateInstallationState(installation);check(checked.valid,"Invalid installation state.");
  const state=checked.value;
  check(state.projectId===rendered.projectId&&state.canonicalProjectRoot===rendered.projectRoot,"Rendered scope differs from installation state.");
  const artifacts=rendered.artifacts.map(file=>{
    const owned=state.artifacts.find(item=>item.path.toLowerCase()===file.path.toLowerCase());
    check(!owned||owned.path===file.path&&owned.ownership===file.ownership&&!owned.routing,"Rendered artifact conflicts with tracked ownership.");
    if(file.ownership==="project"){
      check(!owned||owned.baseline===null,"Project ownership cannot have a managed baseline.");
      return {path:file.path,ownership:"project",baseline:null,incoming:file.content,seed:{formatVersion:1,state:owned?"retained":"new"}};
    }
    return {path:file.path,ownership:"managed",baseline:owned?.baseline??null,incoming:file.content};
  });
  const {path,ownership,baseline,incoming,routing,seed}=rendered.routing;
  const routeOwned=state.artifacts.find(item=>item.path.toLowerCase()===path.toLowerCase());
  check(!routeOwned||routeOwned.path===path,"Routing path spelling differs from tracked ownership.");
  if(seed)check(!routeOwned,"Instruction seeding cannot replace tracked ownership or a recorded deletion.");
  else if(routing!.state==="untracked")check(!routeOwned||routeOwned.ownership==="project"&&!routeOwned.routing&&routeOwned.baseline===null,"Untracked routing conflicts with existing ownership.");
  else check(routeOwned?.ownership==="mixed"&&digestRecord(routeOwned.routing)===digestRecord(routing)&&digestRecord(routeOwned.baseline)===digestRecord(baseline),"Routing baseline or state differs from installation ownership.");
  const requestCheck=validateReconciliationRequest({schemaVersion:3,recordType:"reconciliation-request",projectId:state.projectId,checkoutId:state.checkoutId,taskId,fromVersion:state.installedVersion,toVersion:bundle(canonical).version,artifacts:[...artifacts,{path,ownership,baseline,incoming,routing,...(seed?{seed}:{})}]});
  check(requestCheck.valid,"Rendered reconciliation request is invalid or exceeds its bounds.");
  return freeze({rendered,request:requestCheck.value});
}
