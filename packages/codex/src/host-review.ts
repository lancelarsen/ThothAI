import { reviewedUserCopies } from "./user-skill-copies.js";
import { COMMAND_ASSET_PATHS, COMMAND_SKILL } from "../../contracts/src/sync.js";
import { resolveWritingBaseline, type WritingReviewContext, type WritingCatalogEntry } from "./writing-baseline.js";
import type { BaselineResolutionV1 } from "../../contracts/src/baseline.js";
import { assertDefaultInputBounds, type BaselineResolutionV2 } from "../../contracts/src/default-baseline.js";
import { resolveDefaultBaseline, type DefaultReviewContext } from "./default-baseline.js";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { validateProjectRelativePath } from "../../contracts/src/index.js";
import { validateInstallationState, type InstallationState } from "../../contracts/src/installation.js";
import { validateSetupProposal, type SetupProposalV1 } from "../../contracts/src/setup.js";
import { parseHelperPin } from "../../contracts/src/helper-pin.js";
import { canonicalJson, contentOf, digestRecord, type FileContent } from "../../contracts/src/reconciliation.js";
import { canonicalProjectRoot, readArtifact, ArtifactError } from "../../filesystem/src/project-files.js";
import { IMPLEMENTED_SKILLS, renderCodexAssets, type CodexRenderRequest, type CodexRenderResult, type RenderHost } from "../../render/src/index.js";
import { normalizeCodexSkillCatalog } from "./catalog-readiness.js";
import { hostPathKey, supportsCodexRuntime } from "./runtime-policy.js";
export { SUPPORTED_CODEX_REVIEW_RUNTIME } from "./runtime-policy.js";

/** An already connected, trusted app-server client. This module never launches
 * an executable, starts a model turn, or reads credentials from configuration. */
export interface CodexReviewTransport {
  identity:{instanceId:string;version:string;executableSha256:string;launchDigest:string;codexHome:string;launchMode:"standard-stdio";scope:"selected-app-server"};
  request(method:"config/read"|"skills/list",params:Record<string,unknown>):Promise<unknown>;
}
export interface HostReviewOptions {
  projectRoot:string;codexHome:string;routingPath:string;nativeRoles:boolean;
  selectedRoleSkills?:readonly string[];
  includeCommands?:boolean;
  preserveRemovedRouting?:boolean;
  coordinationMode?:"delegated";
  installation?:InstallationState;writing?:WritingReviewContext;baseline?:DefaultReviewContext;
}
export function selectedRoleSkillNames(proposal:SetupProposalV1):string[]{return proposal.roles.filter(role=>role.status==='selected').map(role=>`thoth-${role.role}`).sort();}
export interface InstructionObservation {directory:string;path:string;sha256:string|null;sizeBytes:number|null;selected:boolean;kind:"project"|"global"}
interface ReadInstruction extends InstructionObservation {content:FileContent|null}
export interface CodexHostReview {
  writing?:BaselineResolutionV1;
  baseline?:BaselineResolutionV2;
  schemaVersion:1|2;recordType:"codex-host-review";status:"reviewed"|"needs-review";
  transport:CodexReviewTransport["identity"];projectRoot:string;codexHome:string;routingPath:string;
  configDigest:string|null;catalogDigest:string|null;instructions:InstructionObservation[];
  projectTrust:"trusted"|"untrusted"|"unknown";
  rootMarkers:{directory:string;name:string;present:boolean}[];
  routingLocal:FileContent|null;host:RenderHost;issues:string[];limitations:string[];digest:string;
}
const maxBytes=8*1024*1024;
function check(value:unknown,message:string):asserts value {if(!value)throw new TypeError(message);}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==="object"&&!Array.isArray(value);}
function text(value:unknown):value is string{return typeof value==="string"&&value.length>0&&value.length<=8192&&!/[\u0000-\u001f\u007f]/u.test(value);}
function frozen<T>(value:T):T{if(value&&typeof value==="object"){for(const child of Object.values(value))frozen(child);Object.freeze(value);}return value;}
function copy<T>(value:T):T {assertDefaultInputBounds(value,maxBytes);const serialized=canonicalJson(value);check(Buffer.byteLength(serialized)<=maxBytes,"Host review input exceeds 8 MiB.");return JSON.parse(serialized) as T;}
function filenames(value:unknown,trim=false):string[]{
  check(Array.isArray(value)&&value.length<=32&&value.every(item=>typeof item==="string"),"Unsupported instruction candidate or root marker names.");
  const names=trim?(value as string[]).map(item=>item.replace(/^\p{White_Space}+|\p{White_Space}+$/gu,"")).filter(Boolean):value as string[];
  check(names.every(item=>!item.includes("/")&&validateProjectRelativePath(item).valid),"Unsupported instruction candidate or root marker names.");
  return [...new Set(names)];
}
function hasInstructionText(content:FileContent):boolean{
  const decoded=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(Buffer.from(content.contentBase64,"base64"));
  // Rust str::trim uses Unicode White_Space; JavaScript trim additionally strips
  // U+FEFF, which would misclassify a BOM-only file in the pinned host policy.
  return /[^\p{White_Space}]/u.test(decoded);
}
function cwdTrust(config:Record<string,unknown>,root:string):CodexHostReview["projectTrust"]{
  if(config.projects===undefined)return "unknown";
  check(record(config.projects),"Invalid project trust configuration.");
  const fold=hostPathKey;
  const key=fold(root);
  const selected=Object.hasOwn(config.projects,key)?key:Object.keys(config.projects).filter(candidate=>fold(candidate)===key).sort()[0];
  if(selected===undefined)return "unknown";
  const entry=config.projects[selected];check(record(entry),"Invalid project trust entry.");
  return entry.trust_level==="trusted"?"trusted":entry.trust_level==="untrusted"?"untrusted":"unknown";
}
/** Pinned policy for the selected standalone runtime; not current Desktop-chat
 * attestation. Missing fields use only this version's source-verified defaults. */
export async function inspectCodexHost(options:HostReviewOptions,transport:CodexReviewTransport):Promise<CodexHostReview>{
  options=copy(options);const identity=copy(transport.identity);
  check(!(options.writing&&options.baseline),"Legacy writing and full baseline review contexts are mutually exclusive.");
  check(options.coordinationMode===undefined||options.coordinationMode==="delegated"&&options.baseline!==undefined&&!options.nativeRoles,"Delegated coordination requires full baseline review and does not select custom native wrappers.");
  check(Object.keys(identity).sort().join(",")==="codexHome,executableSha256,instanceId,launchDigest,launchMode,scope,version","Unexpected runtime identity fields.");
  check(identity.scope==="selected-app-server"&&identity.launchMode==="standard-stdio"&&text(identity.instanceId)&&text(identity.version)&&/^[a-f0-9]{64}$/.test(identity.executableSha256)&&/^[a-f0-9]{64}$/.test(identity.launchDigest),"A scoped standard-stdio runtime identity is required.");
  check(typeof options.nativeRoles==="boolean"&&typeof options.routingPath==="string"&&!options.routingPath.includes("/")&&validateProjectRelativePath(options.routingPath).valid,"Root installation needs a single instruction filename.");
  const root=await canonicalProjectRoot(options.projectRoot),home=await canonicalProjectRoot(options.codexHome);
  check(home===await canonicalProjectRoot(identity.codexHome),"Codex home differs from the selected server handshake.");
  let installation:InstallationState|undefined;
  if(options.installation!==undefined){const checked=validateInstallationState(options.installation);check(checked.valid&&checked.value.canonicalProjectRoot===root,"Installation belongs to another project.");installation=checked.value;}
  const issues:string[]=[],instructions:ReadInstruction[]=[],rootMarkers:CodexHostReview["rootMarkers"]=[];
  const host:RenderHost={surface:"cli",version:identity.version,instructionSelection:"unknown",instructionBudgetBytes:null,otherInstructionBytes:null,skillCatalogReviewed:false,roleCatalogReviewed:false,conflictingSkillNames:[],conflictingRoleNames:[],nativeRoles:options.nativeRoles};
  const supported=supportsCodexRuntime(identity);
  if(!supported)issues.push("Instruction policy is not verified for this runtime executable and version.");
  if(options.nativeRoles)issues.push("This protocol does not expose the complete native role catalog; native-role installation requires additional review.");
  let configDigest:string|null=null,catalogDigest:string|null=null,routingLocal:FileContent|null=null;
  let projectTrust:CodexHostReview["projectTrust"]="unknown";
  let configResponse:unknown,catalogResponse:unknown;
  let userCopies = new Set<string>();
  let writingCatalog:WritingCatalogEntry[]|null=null;
  try{configResponse=copy(await transport.request("config/read",{cwd:root,includeLayers:true}));}catch{issues.push("Could not inspect the selected runtime configuration.");}
  try{catalogResponse=copy(await transport.request("skills/list",{cwds:[root],forceReload:true}));}catch{issues.push("Could not refresh the selected runtime skill catalog.");}
  if(catalogResponse!==undefined)try{
    const catalog=normalizeCodexSkillCatalog(catalogResponse,root);writingCatalog=catalog;catalogDigest=digestRecord(catalog);host.skillCatalogReviewed=true;
    if(options.baseline||options.selectedRoleSkills?.length||options.includeCommands)userCopies=await reviewedUserCopies(catalog,home);
    for(const item of catalog){
      if(userCopies.has(item.path)&&item.scope==="user"&&item.enabled)continue;
      if(!IMPLEMENTED_SKILLS.some(name=>name===item.name)&&!options.selectedRoleSkills?.includes(item.name)&&!(options.includeCommands&&item.name===COMMAND_SKILL))continue;
      const expected=`.agents/skills/${item.name}/SKILL.md`;
      const owned=installation?.artifacts.some(file=>file.path===expected&&file.ownership==="managed"&&file.baseline!==null);
      if(!item.enabled||!owned||!isAbsolute(item.path)||item.path!==join(root,expected))host.conflictingSkillNames.push(item.name);
    }
    host.conflictingSkillNames=[...new Set(host.conflictingSkillNames)].sort();
    if(host.conflictingSkillNames.length)issues.push("Selected Thoth skill names conflict with existing or disabled catalog entries.");
  }catch{issues.push("Skill catalog is incomplete, malformed, or belongs to another working directory.");}
  if(configResponse!==undefined&&supported)try{
    check(record(configResponse)&&record(configResponse.config)&&record(configResponse.origins)&&Array.isArray(configResponse.layers),"Configuration layers are unavailable.");
    configDigest=digestRecord(configResponse);
    const config=configResponse.config;
    projectTrust=cwdTrust(config,root);
    if(projectTrust!=="trusted")issues.push(projectTrust==="untrusted"?"The selected project is explicitly untrusted; project instructions will not load.":"No explicit trusted working-directory entry was established. Git/worktree trust fallback requires additional host evidence.");
    if(configResponse.layers.some(layer=>record(layer)&&record(layer.name)&&layer.name.type==="project"&&layer.disabledReason!==undefined&&layer.disabledReason!==null))issues.push("The selected runtime has disabled project configuration layers.");
    const budget=config.project_doc_max_bytes??32768;
    check(Number.isSafeInteger(budget)&&(budget as number)>0&&(budget as number)<=1024*1024,"Unsupported project instruction byte budget.");
    const fallbacks=filenames(config.project_doc_fallback_filenames??[],true);
    let markers=[".git"];
    // config/read returns highest precedence first; source doc-root detection
    // merges enabled non-project layers in the opposite direction.
    for(const layer of [...configResponse.layers].reverse()){
      check(record(layer)&&record(layer.name)&&record(layer.config),"Invalid configuration layer.");
      check(["packagedDefaults","mdm","system","enterpriseManaged","user","project","sessionFlags","legacyManagedConfigTomlFromFile","legacyManagedConfigTomlFromMdm"].includes(String(layer.name.type)),"Unsupported configuration layer source.");
      if(layer.disabledReason!==undefined&&layer.disabledReason!==null||layer.name.type==="project")continue;
      if(layer.config.project_root_markers!==undefined)markers=filenames(layer.config.project_root_markers);
    }
    const chain=[root];
    if(markers.length){
      let directory=root,found=false;
      for(let depth=0;depth<128;depth++){
        for(const marker of markers){
          let present=false;
          try{await stat(join(directory,marker));present=true;}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
          rootMarkers.push({directory,name:marker,present});found ||= present;
        }
        if(found)break;
        const parent=dirname(directory);if(parent===directory)break;directory=parent;chain.push(directory);
        check(depth<127,"Instruction ancestor chain exceeds the supported bound.");
      }
      if(!found)chain.splice(1);
    }
    const observe=async(directory:string,name:string,kind:"project"|"global"):Promise<ReadInstruction>=>{
      const file=await readArtifact(directory,name);const result={directory,path:name,content:file?contentOf(file.bytes):null,sha256:file?.sha256??null,sizeBytes:file?.sizeBytes??null,selected:false,kind};instructions.push(result);return result;
    };
    // Global instruction selection skips whitespace-only overrides. Global bytes
    // are separate from the shared project-file budget in this pinned runtime.
    for(const name of ["AGENTS.override.md","AGENTS.md"]){const item=await observe(home,name,"global");if(item.content&&hasInstructionText(item.content)){item.selected=true;break;}}
    let otherBytes=0,rootSelected:string|null=null;
    for(const directory of chain.reverse()){
      for(const name of [...new Set(["AGENTS.override.md","AGENTS.md",...fallbacks])]){
        const item=await observe(directory,name,"project");
        if(item.content!==null){
          item.selected=true;
          const nonempty=hasInstructionText(item.content);
          if(directory===root)rootSelected=name;else if(nonempty)otherBytes+=Buffer.from(item.content.contentBase64,"base64").length;
          break; // Even an empty project override shadows the next candidate.
        }
      }
    }
    host.instructionBudgetBytes=budget as number;host.otherInstructionBytes=otherBytes;
    const candidates=["AGENTS.override.md","AGENTS.md",...fallbacks];
    check(candidates.includes(options.routingPath),"Selected routing file is not an instruction candidate.");
    if(rootSelected!==null&&rootSelected!==options.routingPath)issues.push("The selected routing path is shadowed by another project instruction file.");
    else if(rootSelected===null&&options.routingPath!=="AGENTS.md")issues.push("A new instruction file must use AGENTS.md unless a reviewed existing candidate is selected.");
    else host.instructionSelection="reviewed";
    const observed=instructions.find(item=>item.kind==="project"&&item.directory===root&&item.path===options.routingPath);
    routingLocal=observed?.content??null;
    if(otherBytes>=host.instructionBudgetBytes)issues.push("Ancestor instructions exhaust the project instruction budget.");
    else if(otherBytes+Buffer.from(routingLocal?.contentBase64??"","base64").length>host.instructionBudgetBytes)issues.push("The selected instruction file would be truncated by the project instruction budget.");
  }catch(error){issues.push(error instanceof ArtifactError?`Instruction inspection failed (${error.code}).`:error instanceof TypeError?error.message:"Could not inspect instruction selection.");}
  if(host.instructionSelection!=="reviewed")issues.push("Instruction selection has not been established.");
  if(!host.skillCatalogReviewed)issues.push("Applicable skill discovery has not been established.");
  if(digestRecord(transport.identity)!==digestRecord(identity))issues.push("The runtime transport identity changed during review.");
  const writing=options.writing?await resolveWritingBaseline(options.writing,writingCatalog,installation):undefined;
  if(writing?.status==="needs-review")issues.push(...writing.issues);
  const baseline=options.baseline?await resolveDefaultBaseline(options.baseline,writingCatalog,installation,userCopies):undefined;
  if(baseline?.status==="needs-review")issues.push("Default capability selections require review.",...baseline.issues,...baseline.capabilities.flatMap(item=>item.issues));
  const unsigned={...(writing?{writing}:{}),...(baseline?{baseline}:{}),schemaVersion:baseline?2 as const:1 as const,recordType:"codex-host-review" as const,status:issues.length?"needs-review" as const:"reviewed" as const,transport:identity,projectRoot:root,codexHome:home,routingPath:options.routingPath,configDigest,catalogDigest,projectTrust,instructions:instructions.map(({content,...metadata})=>metadata),rootMarkers,routingLocal,host,issues,limitations:["Evidence applies only to the supplied app-server instance and launch scope, not the current Desktop chat or a future session.","The caller owns transport identity/authenticity, including executable/default-package provenance and the handshake home. Digests compare freshness, not authenticity.","Only explicit trusted working-directory entries are supported; Git/common-worktree trust fallback and native role catalogs require additional host evidence.","Raw configuration, global/ancestor instruction text, and catalog descriptions are not retained. Global instructions are excluded from the project-file byte budget.","The refreshed API catalog can omit host-filtered entries and suppressed system-skill errors; it does not prove implicit invocation or complete installed-file validity.","Other instruction bytes use full file sizes, conservatively reserving capacity before rendering. Recheck this review before preparation; it is not a write lease."]};
  return frozen({...unsigned,digest:digestRecord(unsigned)});
}

export async function revalidateCodexHost(previous:CodexHostReview,options:HostReviewOptions,transport:CodexReviewTransport):Promise<{status:"current"|"changed"|"unknown";review:CodexHostReview}>{
  const review=await inspectCodexHost(options,transport);
  const {digest,...unsigned}=previous;
  return {status:review.status!=="reviewed"?"unknown":digest!==digestRecord(unsigned)||digest!==review.digest?"changed":"current",review};
}

export type CheckedRenderInput=Omit<CodexRenderRequest,"host"|"routing">&{routing:Omit<CodexRenderRequest["routing"],"local">};
/** Obtain current evidence in this call; never accept caller-authored reviewed flags. */
export async function renderWithCodexReview(input:CheckedRenderInput,canonical:unknown,options:Omit<HostReviewOptions,"projectRoot"|"routingPath">,transport:CodexReviewTransport,helperPin?:unknown):Promise<{review:CodexHostReview;rendered:CodexRenderResult|null;request:CodexRenderRequest|null}>{
  input=copy(input);
  const pin=helperPin===undefined?undefined:parseHelperPin(helperPin);
  const proposal=validateSetupProposal(input.proposal);check(proposal.valid,"Invalid setup proposal.");
  if(options.installation)check(options.installation.projectId===proposal.value.projectId,"Installation belongs to another project identity.");
  // Only names emitted by this target participate; historical bundles predate
  // the role skill entrypoints even when their role charters were selected.
  const target=canonical as {files?:{path?:unknown}[]};
  const selectedRoleSkills=selectedRoleSkillNames(input.proposal).filter(name=>Array.isArray(target?.files)&&target.files.some(file=>file.path===`skills/${name}/SKILL.md`));
  const includeCommands=Array.isArray(target?.files)&&target.files.some(file=>file.path===COMMAND_ASSET_PATHS[0]);
  const review=await inspectCodexHost({...options,selectedRoleSkills,includeCommands,projectRoot:input.proposal.projectRoot,routingPath:input.routing.path},transport);
  check(review.projectRoot===input.proposal.projectRoot,"Proposal must use the canonical reviewed project root.");
  if(review.status!=="reviewed")return {review,rendered:null,request:null};
  check(input.schemaVersion===1||input.schemaVersion===2&&options.writing!==undefined||input.schemaVersion===3&&options.baseline!==undefined||input.schemaVersion===4&&options.baseline!==undefined&&options.coordinationMode==="delegated","Versioned rendering requires its independently inspected baseline context.");
  const base={recordType:"codex-render-request" as const,proposal:input.proposal,expectedBundleDigest:input.expectedBundleDigest,documents:input.documents,host:review.host,routing:{...input.routing,local:review.routingLocal}};
  const request:CodexRenderRequest=review.baseline?options.coordinationMode==="delegated"?{...base,schemaVersion:4,roleMode:"delegated",baseline:review.baseline}:{...base,schemaVersion:3,baseline:review.baseline}:review.writing?{...base,schemaVersion:2,baseline:review.writing}:{...base,schemaVersion:1};
  if(options.preserveRemovedRouting){
    const owned=options.installation?.artifacts.find(item=>item.path===request.routing.path);
    check(owned?.routing?.state==='removed'&&owned.ownership==='mixed'&&digestRecord(owned.baseline)===digestRecord(request.routing.baseline)&&request.routing.state==='removed','Removed routing preservation requires exact private ownership.');
  }
  const rendered=renderCodexAssets(request,canonical,pin,options.preserveRemovedRouting?{preserveRemovedRouting:true}:{});
  return frozen({review,rendered,request:rendered.status==="rendered"?request:null});
}
