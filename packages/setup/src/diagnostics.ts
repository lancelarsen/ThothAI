import { digestInstallationState, validateInstallationState, type InstallationArtifact, type InstallationState } from "../../contracts/src/installation.js";
import { canonicalJson, MAX_ARTIFACT_BYTES, validateReconciliationRequest, type FileContent } from "../../contracts/src/reconciliation.js";
import { inspectRoutingBlock } from "../../reconcile/src/routing-block.js";
import type { ObservedFile, TransactionWorkspace } from "../../transactions/src/index.js";
import type { Workspace } from "../../transactions/src/workspace.js";
import { inspectLocalGitProtection } from "../../discovery/src/git.js";
import { detachedStatus } from '../../detach/src/state.js';

export interface InstallationFinding {
  path:string|null;
  kind:"installation"|"transactions"|"managed"|"project"|"routing";
  status:"healthy"|"missing"|"drifted"|"preserved"|"conflict"|"unsupported"|"unknown";
  code:string;
  message:string;
  expectedSha256:string|null;
  observedSha256:string|null;
}
export interface InstallationSummary {
  projectId:string;checkoutId:string;projectRoot:string;revision:number;
  installedVersion:string|null;lastTransactionId:string|null;artifactCount:number;installationDigest:string;
}
export interface InstallationDiagnostics {
  schemaVersion:1;
  scope:"tracked-installation-artifacts";
  status:"healthy"|"attention-required"|"recovery-required"|"not-installed"|"unknown"|"detached";
  installationStatus:"installed"|"initialized"|"missing"|"unknown"|"detached";
  detached?:Awaited<ReturnType<typeof detachedStatus>>;
  installation:InstallationSummary|null;
  /** Null means the trusted pending-receipt inventory could not be established. */
  pendingTransactions:string[]|null;
  findings:InstallationFinding[];
  capabilities:{hostExecution:"unknown";skillActivation:"unknown";nativeAgentActivation:"unknown";exercise:"not-run"};
  limitations:string[];
  changed:false;
}
/** Content-free validated observation for the extended Doctor under the same lease. */
export interface TrackedDiagnosticObservation { identity:string|null; sha256:string|null; byteCount:number }
type ObservationConsumer=(path:string,observation:TrackedDiagnosticObservation)=>void;

const limits=[
  "Health covers tracked ownership, exact managed bytes, scoped routing, trusted pending receipts and physical checkout protection when available.",
  "Project-owned content and routing exterior remain unbaselined project work; presence does not establish semantic correctness.",
  "Repeated observations detect observed changes during diagnosis, not an atomic whole-project snapshot or later edits.",
  "Authority maps, provider metadata, helper/runtime identity, host configuration, skill invocation, native agents, and capture are not checked.",
  "No repair, staging, transaction advancement, host launch, or helper execution is performed by this diagnostic function.",
];
function finding(kind:InstallationFinding["kind"],status:InstallationFinding["status"],code:string,message:string,path:string|null=null,expectedSha256:string|null=null,observedSha256:string|null=null):InstallationFinding {
  return {path,kind,status,code,message,expectedSha256,observedSha256};
}
function freeze<T>(value:T):T {if(value&&typeof value==="object"){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;}
function same(left:FileContent|null,right:FileContent|null):boolean {return left===null?right===null:right!==null&&left.sha256===right.sha256&&left.contentBase64===right.contentBase64;}
function summary(value:InstallationState):InstallationSummary {
  return {projectId:value.projectId,checkoutId:value.checkoutId,projectRoot:value.canonicalProjectRoot,revision:value.revision,installedVersion:value.installedVersion,lastTransactionId:value.lastTransactionId,artifactCount:value.artifacts.length,installationDigest:digestInstallationState(value)};
}
function pendingSnapshot(input:unknown):string[] {
  if(!Array.isArray(input)||input.length>1000||Object.keys(input).length!==input.length||!input.every(id=>typeof id==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id))||new Set(input).size!==input.length)throw new TypeError("Invalid pending receipt inventory.");
  return [...input].sort();
}
function observation(input:unknown):ObservedFile {
  const json=canonicalJson(input);
  if(Buffer.byteLength(json)>Math.ceil(MAX_ARTIFACT_BYTES/3)*4+1024)throw new TypeError("Observation exceeds its bound.");
  const value=JSON.parse(json) as ObservedFile;
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="content,identity"
    ||(value.content===null?value.identity!==null:typeof value.identity!=="string"||!value.identity||value.identity.length>256||/[\u0000-\u001f\u007f-\u009f]/u.test(value.identity)))throw new TypeError("Invalid observed identity.");
  const checked=validateReconciliationRequest({schemaVersion:1,recordType:"reconciliation-request",projectId:"diagnosis",checkoutId:"diagnosis",taskId:"diagnosis",fromVersion:null,toVersion:"diagnosis",artifacts:[{path:"observation",ownership:"managed",baseline:value.content,incoming:null}]});
  if(!checked.valid)throw new TypeError("Invalid observed bytes.");
  return {content:checked.value.artifacts[0]!.baseline,identity:value.identity};
}
function classify(artifact:InstallationArtifact,current:FileContent|null):InstallationFinding {
  const {path}=artifact;
  if(artifact.routing){
    const expected=artifact.routing.state==="removed"?null:artifact.baseline.sha256;
    try{if(!same(inspectRoutingBlock(artifact.baseline),artifact.baseline))throw new TypeError();}
    catch{return finding("routing","unknown","routing-baseline-invalid","The retained routing baseline is not one exact supported block.",path,expected);}
    if(current!==null){
      try{const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(Buffer.from(current.contentBase64,"base64"));if(text.includes("\0"))throw new TypeError();}
      catch{return finding("routing","unknown","routing-content-unsupported","Routing cannot be established from unsupported text content.",path,expected);}
    }
    let block:FileContent|null;
    try{block=inspectRoutingBlock(current);}
    catch{return finding("routing","conflict","routing-markers-conflict","Routing markers are malformed, duplicated, or ambiguous; preserve the file for review.",path,expected);}
    if(artifact.routing.state==="removed")return block===null
      ?finding("routing","preserved","routing-removal-preserved","The recorded routing removal remains absent; exterior project content is preserved.",path)
      :finding("routing","conflict","routing-reappeared","A routing block exists despite recorded removal; no ownership or restoration is inferred.",path,null,block.sha256);
    if(block===null)return finding("routing","missing","routing-missing","The installed routing block is absent. Preserve the local removal; do not restore it automatically.",path,expected);
    return same(block,artifact.baseline)
      ?finding("routing","healthy","routing-matches","Only the managed routing block matches its baseline; exterior bytes are not compared.",path,expected,block.sha256)
      :finding("routing","drifted","routing-drifted","The managed routing block differs from its baseline; preserve local edits for review.",path,expected,block.sha256);
  }
  if(artifact.ownership==="project")return finding("project","preserved",current===null?"project-absent":"project-present",current===null?"The project-owned path is absent; project content has no managed baseline expectation.":"Project-owned content is present and preserved without comparing it to a generated baseline.",path,null,current?.sha256??null);
  if(artifact.ownership==="mixed")return finding("routing","unsupported","mixed-unscoped","Mixed ownership has no supported routing scope; managed health is unknown.",path);
  if(same(current,artifact.baseline))return finding("managed","healthy",current===null?"managed-absence-matches":"managed-matches",current===null?"The tracked managed absence remains absent.":"The managed file matches its exact baseline.",path,artifact.baseline?.sha256??null,current?.sha256??null);
  return current===null
    ?finding("managed","missing","managed-missing","The managed file is absent; no restoration is performed.",path,artifact.baseline?.sha256??null)
    :finding("managed","drifted","managed-drifted","The managed file differs from its baseline or recorded absence; preserve it for review.",path,artifact.baseline?.sha256??null,current.sha256);
}

async function inspectLocalProtection(root:string,read:Workspace["inspectLocalIgnore"],report:InstallationDiagnostics):Promise<void> {
  const path=".thoth/local/.gitignore";
  report.limitations.push("Git inspection covers the current index and routing marker exclusion. It cannot establish historical exposure or prevent forced staging.");
  const first=await read().then(observation).catch(()=>undefined);
  const git=await inspectLocalGitProtection(root);
  if(git==="tracked")report.findings.push(finding("installation","conflict","local-files-tracked","Git indexes files in private local storage. Review exposure and remove them from tracking with explicit approval. Ignore rules cannot protect tracked files.",".thoth/local"));
  if(git==="exposed")report.findings.push(finding("installation","conflict","local-files-exposed","Git does not ignore the private routing marker. Avoid staging until protection is verified.",".thoth/local"));
  if(git==="unavailable")report.findings.push(finding("installation","unknown","local-index-unavailable","Could not verify the Git index and exclusions with trusted Git. Review before staging.",".thoth/local"));
  try {
    const second=observation(await read());
    if(!first||first.identity!==second.identity||!same(first.content,second.content))throw new Error();
    if(!first.content)report.findings.push(finding("installation","missing","local-ignore-missing","Local Git protection is missing. After approval, repeat setup init with the existing project, storage and identifiers, then rerun Doctor.",path));
    else if(first.content.contentBase64!==Buffer.from("*\n").toString("base64"))report.findings.push(finding("installation","conflict","local-ignore-conflict","The local ignore file differs from the expected rule. Preserve the file and review its contents before any repair.",path));
    else if(git==="not-repository"||git==="ignored")report.findings.push(finding("installation","healthy","local-ignore-present",
      git==="ignored"?"The local ignore rule matches. Git ignores the routing marker and indexes no files in private local storage.":"The local ignore rule matches. No Git worktree was detected.",path));
  } catch {
    report.findings.push(finding("installation","unknown","local-ignore-unavailable","The local ignore file could not be inspected consistently. No repair was attempted.",path));
  }
}

/** Read-only checks through a caller-owned, already opened workspace. The caller
 * owns opening/closing and must distinguish those effects from this inspection. */
async function collectDiagnostics(workspace:TransactionWorkspace & Partial<Pick<Workspace,"inspectLocalIgnore">>,underLock:boolean,onObservation?:ObservationConsumer):Promise<InstallationDiagnostics> {
  const report:InstallationDiagnostics={schemaVersion:1,scope:"tracked-installation-artifacts",status:"unknown",installationStatus:"unknown",installation:null,pendingTransactions:null,findings:[],capabilities:{hostExecution:"unknown",skillActivation:"unknown",nativeAgentActivation:"unknown",exercise:"not-run"},limitations:[...limits],changed:false};
  try{
    const locked=underLock?async<T>(operation:()=>Promise<T>):Promise<T>=>operation():workspace.withExclusiveLock.bind(workspace);
    await locked(async()=>{
      const root=workspace.canonicalProjectRoot,identity=workspace.rootIdentity;
      try{report.pendingTransactions=pendingSnapshot(await workspace.pendingTransactions());}
      catch{report.findings.push(finding("transactions","unknown","pending-unavailable","Pending transaction receipts could not be established from trusted storage."));}
      if(report.pendingTransactions?.length)report.findings.push(finding("transactions","conflict","recovery-required","Pending transactions require receipt recovery before installed-file health can be accepted."));
      let raw:unknown;
      try{raw=await workspace.readInstallation();}
      catch{report.findings.push(finding("installation","unknown","installation-unreadable","The private installation record could not be read."));return;}
      if(raw===null||raw===undefined){
        report.installationStatus="missing";
        report.findings.push(finding("installation","missing","installation-missing","No private installation record was returned; nothing is initialized or repaired."));
        return;
      }
      const checked=validateInstallationState(raw);
      if(!checked.valid){report.findings.push(finding("installation","unknown","installation-invalid","The private installation record is invalid or unsupported."));return;}
      const installed=checked.value;
      if(installed.canonicalProjectRoot!==root||installed.rootIdentity!==identity){report.findings.push(finding("installation","unknown","installation-root-mismatch","The installation record does not match the selected filesystem root."));return;}
      report.installation=summary(installed);
      if(workspace.inspectLocalIgnore)await inspectLocalProtection(root,workspace.inspectLocalIgnore.bind(workspace),report);
      if(installed.installedVersion===null&&installed.artifacts.length){report.findings.push(finding("installation","unknown","installation-generation-unsupported","Tracked artifacts have no installed version; this state requires explicit diagnosis."));return;}
      report.installationStatus=installed.installedVersion===null?"initialized":"installed";
      const detached=await detachedStatus(workspace,installed);
      if(detached){report.installationStatus='detached';report.detached=detached;report.findings.push(finding('installation',detached.markerState==='matching'?'preserved':'drifted','installation-detached','Private ownership is detached; retained instructions may remain discoverable.'));}
      if(report.installationStatus==="initialized")report.findings.push(finding("installation","preserved","installation-initialized","Private state is initialized, but no installed version or tracked artifacts are present."));
      const observations=new Map<string,{identity:string|null;sha256:string|null;findingIndex:number}>();
      for(const artifact of installed.artifacts){
        if(artifact.ownership==="mixed"&&!artifact.routing){report.findings.push(classify(artifact,null));continue;}
        try{
          const current=observation(await workspace.inspect(artifact.path));
          onObservation?.(artifact.path,{identity:current.identity,sha256:current.content?.sha256??null,byteCount:current.content?Buffer.byteLength(current.content.contentBase64,"base64"):0});
          observations.set(artifact.path,{identity:current.identity,sha256:current.content?.sha256??null,findingIndex:report.findings.length});
          report.findings.push(classify(artifact,current.content));
        }catch{report.findings.push(finding(artifact.routing?"routing":artifact.ownership==="project"?"project":"managed","unknown","artifact-unreadable","The tracked path could not be inspected with supported identity and content checks.",artifact.path,artifact.ownership==="project"||artifact.routing?.state==="removed"?null:artifact.baseline?.sha256??null));}
      }
      // Keep only fingerprints between passes, never file contents in the report.
      for(const [path,previous] of observations){
        try{
          const current=observation(await workspace.inspect(path));
          if(current.identity!==previous.identity||(current.content?.sha256??null)!==previous.sha256){
            const prior=report.findings[previous.findingIndex]!;
            report.findings[previous.findingIndex]=finding(prior.kind,"unknown","artifact-changed","The tracked file observation changed during diagnosis; recheck after other writers finish.",path,prior.expectedSha256,prior.kind==="routing"?null:current.content?.sha256??null);
          }
        }catch{
          const prior=report.findings[previous.findingIndex]!;
          report.findings[previous.findingIndex]=finding(prior.kind,"unknown","artifact-recheck-failed","The tracked path could not be rechecked; its current health is unknown.",path,prior.expectedSha256);
        }
      }
      try{
        const current=validateInstallationState(await workspace.readInstallation());
        if(!current.valid||digestInstallationState(current.value)!==report.installation.installationDigest||workspace.canonicalProjectRoot!==root||workspace.rootIdentity!==identity)throw new TypeError();
      }catch{report.findings.push(finding("installation","unknown","installation-changed","Installation identity or generation could not be confirmed unchanged after inspection."));}
      try{
        const current=pendingSnapshot(await workspace.pendingTransactions());
        if(report.pendingTransactions===null||canonicalJson(current)!==canonicalJson(report.pendingTransactions))report.findings.push(finding("transactions","unknown","pending-changed","Pending transaction inventory could not be confirmed unchanged after inspection."));
        report.pendingTransactions=current;
      }catch{report.pendingTransactions=null;report.findings.push(finding("transactions","unknown","pending-recheck-failed","Pending transaction inventory could not be rechecked."));}
    });
  }catch{report.findings.push(finding("installation","unknown","workspace-unavailable","The workspace lock or verified observation boundary could not be maintained."));}
  if(report.pendingTransactions?.length&&!report.findings.some(item=>item.code==="recovery-required"))report.findings.push(finding("transactions","conflict","recovery-required","Pending transactions require receipt recovery before installed-file health can be accepted."));
  const unknown=report.findings.some(item=>item.status==="unknown"||item.status==="unsupported");
  report.status=unknown?"unknown":report.pendingTransactions?.length?"recovery-required":report.installationStatus==='detached'?(report.detached?.markerState==='matching'&&!report.findings.some(item=>['missing','drifted','conflict'].includes(item.status))?'detached':'attention-required'):report.installationStatus==="missing"||report.installationStatus==="initialized"?"not-installed":report.installationStatus!=="installed"?"unknown":report.findings.some(item=>["missing","drifted","conflict"].includes(item.status))?"attention-required":"healthy";
  return freeze(report);
}

export function diagnoseInstallation(workspace:TransactionWorkspace):Promise<InstallationDiagnostics> {
  return collectDiagnostics(workspace,false);
}
/** The caller owns the existing workspace lock for the entire extended diagnostic. */
export function diagnoseInstallationUnderLock(workspace:TransactionWorkspace,onObservation?:ObservationConsumer):Promise<InstallationDiagnostics> {
  return collectDiagnostics(workspace,true,onObservation);
}
