import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { AGENT_ROLES, DOCUMENT_OWNERS, DOCUMENT_TOPICS, type AgentRole } from "../../contracts/src/index.js";
import { type InstallationState } from "../../contracts/src/installation.js";
import { contentOf, digestRecord, type FileContent } from "../../contracts/src/reconciliation.js";
import { validateSetupProposal, type SetupProposalV1, type SetupProvider } from "../../contracts/src/setup.js";
import { loadCanonicalBundle, type RenderHost } from "../../render/src/index.js";
import { inspectCodexHost, revalidateCodexHost, renderWithCodexReview, SUPPORTED_CODEX_REVIEW_RUNTIME, type CheckedRenderInput, type CodexReviewTransport, type HostReviewOptions } from "../src/host-review.js";
import { DEFAULT_BASELINE, parseBaselineResolution, type BaselineProfileV1 } from "../../contracts/src/baseline.js";
import { previousWritingSelection, type WritingReviewContext } from "../src/writing-baseline.js";
import { renderCodexAssets } from "../../render/src/index.js";

// Protocol responses and identities below are synthetic. These fixtures do not
// launch Codex or establish the behavior of any actual host session.
const pinnedVersion=SUPPORTED_CODEX_REVIEW_RUNTIME.version,marker=".fixture-root";
const content=(value:string):FileContent=>contentOf(Buffer.from(value));
const actualInstructions=content("\ufeff# Project Rules\r\nPreserve the established design and user decisions.\r\n");
const canonical=await loadCanonicalBundle();
interface Fixture {root:string;workspace:string;projectRoot:string;home:string;options:HostReviewOptions;transport:SyntheticTransport}
class SyntheticTransport implements CodexReviewTransport {
  identity:CodexReviewTransport["identity"];
  config:unknown={config:{project_doc_max_bytes:32768,project_doc_fallback_filenames:[]},origins:{},layers:[{name:{type:"user"},config:{project_root_markers:[marker]}}]};
  catalog:unknown;calls:{method:string;params:Record<string,unknown>}[]=[];fail=new Set<string>();
  constructor(root:string,home:string){
    // This is an injected claim of the supported binary, not an executable hash
    // measured by this fixture or proof of a live initialization handshake.
    this.identity={instanceId:"synthetic-instance",version:pinnedVersion,executableSha256:SUPPORTED_CODEX_REVIEW_RUNTIME.executableSha256,launchDigest:"b".repeat(64),codexHome:home,launchMode:"standard-stdio",scope:"selected-app-server"};
    (this.config as {config:Record<string,unknown>}).config.projects={[root]:{trust_level:"trusted"}};
    this.catalog={data:[{cwd:root,skills:[],errors:[]}]};
  }
  async request(method:"config/read"|"skills/list",params:Record<string,unknown>):Promise<unknown>{
    this.calls.push({method,params:structuredClone(params)});if(this.fail.has(method))throw new Error("Synthetic protocol unavailable.");
    return structuredClone(method==="config/read"?this.config:this.catalog);
  }
}
async function fixture():Promise<Fixture>{
  const parent=resolve("work/codex-host-tests");await mkdir(parent,{recursive:true});const root=await mkdtemp(join(parent,"run-"));
  const workspace=join(root,"workspace"),projectRoot=join(workspace,"apps","web"),home=join(root,"home");await Promise.all([mkdir(projectRoot,{recursive:true}),mkdir(home)]);
  await Promise.all([writeFile(join(workspace,marker),""),writeFile(join(projectRoot,"AGENTS.md"),Buffer.from(actualInstructions.contentBase64,"base64")),writeFile(join(projectRoot,"guide.md"),"Existing project authority.\n"),writeFile(join(home,"AGENTS.md"),"Global fixture instructions.\n"),writeFile(join(root,"outside.bin"),Buffer.from([0,255,32,1]))]);
  return {root,workspace,projectRoot,home,options:{projectRoot,codexHome:home,routingPath:"AGENTS.md",nativeRoles:false},transport:new SyntheticTransport(projectRoot,home)};
}
async function snapshot(root:string):Promise<unknown>{
  const entries:unknown[]=[];
  async function visit(directory:string,prefix:string):Promise<void>{
    for(const name of (await readdir(directory)).sort()){
      const absolute=join(directory,name),path=prefix?`${prefix}/${name}`:name,info=await stat(absolute);
      entries.push({path,directory:info.isDirectory(),ino:info.ino,mtimeMs:info.mtimeMs,bytes:info.isFile()?(await readFile(absolute)).toString("base64"):null});
      if(info.isDirectory())await visit(absolute,path);
    }
  }
  await visit(root,"");return entries;
}
async function unchanged<T>(f:Fixture,operation:()=>Promise<T>):Promise<T>{const before=await snapshot(f.root);try{return await operation();}finally{assert.deepEqual(await snapshot(f.root),before);}}
const inspect=(f:Fixture,options=f.options)=>inspectCodexHost(options,f.transport);
function config(f:Fixture):{config:Record<string,unknown>;origins:Record<string,unknown>;layers:Array<{name:{type:string};config:Record<string,unknown>;disabledReason?:string}>}{return f.transport.config as ReturnType<typeof config>;}
function catalog(f:Fixture,skills:unknown[],errors:unknown[]=[]):void {f.transport.catalog={data:[{cwd:f.projectRoot,skills,errors}]};}
function managed(f:Fixture):InstallationState {
  return {schemaVersion:1,recordType:"installation-state",projectId:"host-fixture",checkoutId:"host-checkout",canonicalProjectRoot:f.projectRoot,rootIdentity:"synthetic-root-identity",revision:1,lastTransactionId:"fixture-tx",installedVersion:"v1",artifacts:[{path:".agents/skills/thoth/SKILL.md",ownership:"managed",baseline:content("Previous owned skill.")}]};
}
function skill(f:Fixture,changes:Record<string,unknown>={}):Record<string,unknown>{return {name:"thoth",path:join(f.projectRoot,".agents/skills/thoth/SKILL.md"),enabled:true,scope:"repo",...changes};}
const selected:AgentRole[]=["coordinator","qa","security","gatekeeper"];
function request(f:Fixture):CheckedRenderInput {
  const provider:SetupProvider={id:"synthetic-role-pass",kind:"host",name:"Synthetic assessed role pass",source:{kind:"host-event",sessionId:"synthetic-session",eventId:"synthetic-inspection"},version:"fixture",applicability:"applicable",compatibility:"compatible",availability:"available",configuration:"not-required",exercise:"not-run",evidenceIds:["synthetic-inspection"]};
  const proposal:SetupProposalV1={schemaVersion:1,recordType:"setup-proposal",projectId:"host-fixture",scopeDirectory:".",projectRoot:f.projectRoot,inventoryDigest:"c".repeat(64),assessmentDigest:"d".repeat(64),recordedAt:"2026-11-20T12:00:00.000Z",status:"ready",pendingQuestion:null,answerStates:[],
    authorities:DOCUMENT_TOPICS.map(topic=>({topic,owner:DOCUMENT_OWNERS[topic],decisionKey:`authority:${topic}`,choice:"reuse",path:"guide.md",claimIds:["synthetic-guide"],reason:"The assessed fixture reuses an existing guide."})),
    roles:AGENT_ROLES.map(role=>({role,status:selected.includes(role)?"selected":"not-needed",claimIds:["synthetic-scope"],reason:"Only responsibilities needed by the fixture are selected."})),
    bindings:selected.map(role=>({role,capabilityId:`${role}-pass`,required:true,provider:structuredClone(provider),fallback:null,fallbackLimitations:null,reason:"Explicit synthetic role pass; no live runtime execution is claimed."})),
    workflows:[{action:"planning",owner:"existing",providerId:provider.id,thothAutomaticTrigger:false,claimIds:["synthetic-scope"],reason:"Preserve the existing planning owner."}],
    files:[{path:"guide.md",kind:"document",action:"preserve",ownership:"project",sourceState:"existing",sourceHash:content("Existing project authority.\n").sha256,reason:"Preserve the existing authority."},{path:"AGENTS.md",kind:"adapter",action:"propose-merge",ownership:"mixed",sourceState:"existing",sourceHash:actualInstructions.sha256,reason:"Propose only a scoped routing block in the observed instructions."}],issues:[],limitations:["Synthetic proposal for an injected transport test; no actual host has been verified."],applied:false};
  const checked=validateSetupProposal(proposal);assert.equal(checked.valid,true,JSON.stringify(checked));
  return {schemaVersion:1,recordType:"codex-render-request",proposal,expectedBundleDigest:canonical.digest,routing:{path:"AGENTS.md",state:"untracked",baseline:null},documents:[]};
}

test("empty and whitespace project overrides shadow AGENTS without silently selecting the lower-priority file",async()=>{
  for(const text of [""," \t\r\n"]){
    const f=await fixture();await writeFile(join(f.projectRoot,"AGENTS.override.md"),text);
    const blocked=await unchanged(f,()=>inspect(f));assert.equal(blocked.status,"needs-review");assert.equal(blocked.host.instructionSelection,"unknown");
    const selected=blocked.instructions.filter(item=>item.directory===f.projectRoot&&item.kind==="project"&&item.selected);
    assert.equal(selected.length,1);assert.equal(selected[0]!.path,"AGENTS.override.md");assert.equal(selected[0]!.sha256,content(text).sha256);
    const chosen=await unchanged(f,()=>inspect(f,{...f.options,routingPath:"AGENTS.override.md"}));assert.equal(chosen.status,"reviewed");assert.deepEqual(chosen.routingLocal,content(text));
  }
});

test("global whitespace override falls through and global text is neither charged to project capacity nor retained in the report",async()=>{
  const f=await fixture(),ancestor="Ancestor rules.\n",privateGlobal="PRIVATE_GLOBAL_CANARY_".repeat(1000);
  await Promise.all([writeFile(join(f.home,"AGENTS.override.md")," \t\r\n"),writeFile(join(f.home,"AGENTS.md"),privateGlobal),writeFile(join(f.workspace,"AGENTS.md"),ancestor)]);
  config(f).config.project_doc_max_bytes=256;
  const review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"reviewed");assert.equal(review.host.instructionBudgetBytes,256);assert.equal(review.host.otherInstructionBytes,Buffer.byteLength(ancestor));
  const selected=review.instructions.filter(item=>item.kind==="global"&&item.selected);assert.equal(selected.length,1);assert.equal(selected[0]!.path,"AGENTS.md");assert.equal(selected[0]!.sha256,content(privateGlobal).sha256);assert.equal(selected[0]!.sizeBytes,Buffer.byteLength(privateGlobal));
  assert.ok(!JSON.stringify(review).includes("PRIVATE_GLOBAL_CANARY_"));assert.ok(!JSON.stringify(review).includes(Buffer.from(privateGlobal).toString("base64")));assert.deepEqual(review.routingLocal,actualInstructions);
});

test("nearest configured root marker bounds ancestor instructions in root-to-cwd order",async()=>{
  const f=await fixture(),middle=dirname(f.projectRoot);
  await Promise.all([writeFile(join(f.root,"AGENTS.md"),"Excluded ancestor beyond root.\n"),writeFile(join(f.workspace,"AGENTS.md"),"Workspace rules.\n"),writeFile(join(middle,"AGENTS.md"),"Package rules.\n")]);
  const review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"reviewed");
  assert.deepEqual(review.instructions.filter(item=>item.kind==="project"&&item.selected).map(item=>item.directory),[f.workspace,middle,f.projectRoot]);
  assert.equal(review.host.otherInstructionBytes,Buffer.byteLength("Workspace rules.\nPackage rules.\n"));assert.ok(!review.instructions.some(item=>item.directory===f.root));
  assert.ok(review.rootMarkers.some(item=>item.directory===f.workspace&&item.name===marker&&item.present));
});

test("an absent root marker and an explicitly empty marker list both select only cwd instructions",async()=>{
  for(const markers of [[".missing-fixture-root"],[]]){
    const f=await fixture();await writeFile(join(f.workspace,"AGENTS.md"),"Must not become project context.\n");config(f).layers[0]!.config.project_root_markers=markers;
    const review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"reviewed");assert.equal(review.host.otherInstructionBytes,0);
    assert.deepEqual(review.instructions.filter(item=>item.kind==="project"&&item.selected).map(item=>item.directory),[f.projectRoot]);
    if(markers.length===0)assert.deepEqual(review.rootMarkers,[]);else assert.ok(review.rootMarkers.every(item=>!item.present));
  }
});

test("configured fallback instruction names trim Unicode whitespace and ignore empty entries before selection",async()=>{
  const f=await fixture(),fallback=content("# Team Instructions\nKeep the established project rules.\n");
  await unlink(join(f.projectRoot,"AGENTS.md"));await writeFile(join(f.projectRoot,"TEAM.md"),Buffer.from(fallback.contentBase64,"base64"));
  config(f).config.project_doc_fallback_filenames=["", " \t\r\n", "\u2003TEAM.md\u2003", " TEAM.md "];
  const review=await unchanged(f,()=>inspect(f,{...f.options,routingPath:"TEAM.md"}));assert.equal(review.status,"reviewed");assert.deepEqual(review.routingLocal,fallback);
  const project=review.instructions.filter(item=>item.kind==="project"&&item.directory===f.projectRoot);assert.deepEqual(project.map(item=>item.path),["AGENTS.override.md","AGENTS.md","TEAM.md"]);assert.equal(project.filter(item=>item.selected).length,1);assert.equal(project.at(-1)!.selected,true);
});

test("skill inspection refreshes exactly the requested cwd and refuses errors, wrong scope, or malformed metadata",async()=>{
  const f=await fixture();assert.equal((await unchanged(f,()=>inspect(f))).status,"reviewed");
  assert.deepEqual(f.transport.calls,[{method:"config/read",params:{cwd:f.projectRoot,includeLayers:true}},{method:"skills/list",params:{cwds:[f.projectRoot],forceReload:true}}]);
  const malformed:unknown[]=[{data:[]},{data:[{cwd:f.workspace,skills:[],errors:[]}]},{data:[{cwd:f.projectRoot,skills:[],errors:[{message:"Fixture catalog failed."}]}]},{data:[{cwd:f.projectRoot,skills:[skill(f,{enabled:null})],errors:[]}]},{data:[{cwd:f.projectRoot,skills:[skill(f,{scope:"unknown"})],errors:[]}]}];
  for(const value of malformed){f.transport.catalog=value;const review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"needs-review");assert.equal(review.host.skillCatalogReviewed,false);assert.equal(review.catalogDigest,null);}
  f.transport.fail.add("skills/list");const failed=await unchanged(f,()=>inspect(f));assert.equal(failed.status,"needs-review");assert.equal(failed.host.skillCatalogReviewed,false);
});

test("existing and disabled Thoth skills conflict unless the enabled exact project path has managed ownership",async()=>{
  const f=await fixture();catalog(f,[skill(f)]);
  let review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"needs-review");assert.deepEqual(review.host.conflictingSkillNames,["thoth"]);
  f.options.installation=managed(f);review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"reviewed");assert.deepEqual(review.host.conflictingSkillNames,[]);
  for(const entries of [[skill(f,{enabled:false})],[skill(f,{path:join(f.home,"skills/thoth/SKILL.md"),scope:"user"})],[skill(f),skill(f,{path:join(f.home,"skills/thoth/SKILL.md"),scope:"user"})]]){
    catalog(f,entries);review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"needs-review");assert.deepEqual(review.host.conflictingSkillNames,["thoth"]);
  }
  f.options.installation.artifacts[0]!.ownership="project";f.options.installation.artifacts[0]!.baseline=null;catalog(f,[skill(f)]);assert.equal((await unchanged(f,()=>inspect(f))).status,"needs-review");
  catalog(f,[skill(f,{name:"unrelated-skill",enabled:false})]);review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"reviewed");assert.deepEqual(review.host.conflictingSkillNames,[]);
});

test("unknown runtime policy and unavailable native role catalog remain unresolved without silently choosing role passes",async()=>{
  const f=await fixture();f.transport.identity.version="999.0.0";
  let review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"needs-review");assert.equal(review.host.instructionSelection,"unknown");assert.equal(review.host.instructionBudgetBytes,null);
  f.transport.identity.version=pinnedVersion;f.options.nativeRoles=true;review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"needs-review");assert.equal(review.host.nativeRoles,true);assert.equal(review.host.roleCatalogReviewed,false);
});

test("the supported version string does not establish policy for a different executable",async()=>{
  const f=await fixture();f.transport.identity.executableSha256="0".repeat(64);
  const review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"needs-review");assert.equal(review.host.version,pinnedVersion);assert.equal(review.host.instructionSelection,"unknown");assert.equal(review.host.instructionBudgetBytes,null);assert.equal(review.configDigest,null);
  const rendered=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,{codexHome:f.home,nativeRoles:false},f.transport));assert.equal(rendered.rendered,null);assert.equal(rendered.request,null);
});

test("an options home that differs from the selected server handshake rejects before configuration or catalog requests",async()=>{
  const f=await fixture(),otherHome=join(f.root,"different-home");await mkdir(otherHome);await writeFile(join(otherHome,"AGENTS.md"),"Instructions from the wrong home.\n");
  await assert.rejects(unchanged(f,()=>inspect(f,{...f.options,codexHome:otherHome})),TypeError);assert.deepEqual(f.transport.calls,[]);
  f.transport.identity.codexHome=otherHome;await assert.rejects(unchanged(f,()=>inspect(f)),TypeError);assert.deepEqual(f.transport.calls,[]);
});

test("installation review requires explicit cwd trust and never borrows trusted ancestor or repository entries",async()=>{
  const f=await fixture(),trusted=await inspect(f);assert.equal(trusted.status,"reviewed");assert.equal(trusted.projectTrust,"trusted");
  const cases:Array<{projects:unknown;expected:"unknown"|"untrusted"}>=[
    {projects:undefined,expected:"unknown"},{projects:null,expected:"unknown"},{projects:{},expected:"unknown"},
    {projects:{[f.projectRoot]:null},expected:"unknown"},{projects:{[f.projectRoot]:{trust_level:null},[f.workspace]:{trust_level:"trusted"}},expected:"unknown"},
    {projects:{[f.projectRoot]:{trust_level:"untrusted"},[f.workspace]:{trust_level:"trusted"}},expected:"untrusted"},
    {projects:{[f.workspace]:{trust_level:"trusted"}},expected:"unknown"},
  ];
  for(const item of cases){
    if(item.projects===undefined)delete config(f).config.projects;else config(f).config.projects=item.projects;
    const before=structuredClone(f.transport.config),review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"needs-review");assert.equal(review.projectTrust,item.expected);assert.deepEqual(f.transport.config,before);
    const bridge=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,{codexHome:f.home,nativeRoles:false},f.transport));assert.equal(bridge.rendered,null);assert.equal(bridge.request,null);
  }
  assert.equal((await unchanged(f,()=>revalidateCodexHost(trusted,f.options,f.transport))).status,"unknown");
});

test("Windows trust keys use exact normalized spelling before deterministic casefold matches",{skip:process.platform!=="win32"},async()=>{
  const f=await fixture(),lower=f.projectRoot.replace(/[A-Z]/g,char=>char.toLowerCase()),upper=f.projectRoot.replace(/[a-z]/g,char=>char.toUpperCase());
  config(f).config.projects={[upper]:{trust_level:"untrusted"},[lower]:{trust_level:"trusted"}};
  let review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"reviewed");assert.equal(review.projectTrust,"trusted");
  const positions=[...lower.matchAll(/[a-z]/g)].slice(0,2).map(match=>match.index),aliases=positions.map(index=>`${lower.slice(0,index)}${lower[index]!.toUpperCase()}${lower.slice(index+1)}`).sort();assert.equal(new Set(aliases).size,2);
  config(f).config.projects={[aliases[1]!]:{trust_level:"trusted"},[aliases[0]!]:{trust_level:"untrusted"}};
  review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"needs-review");assert.equal(review.projectTrust,"untrusted");
  config(f).config.projects={[upper]:{trust_level:"trusted"}};review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"reviewed");assert.equal(review.projectTrust,"trusted");
});

test("Unix trust does not adopt a differently cased project entry",{skip:process.platform==="win32"},async()=>{
  const f=await fixture();
  config(f).config.projects={[f.projectRoot.toUpperCase()]:{trust_level:"trusted"}};
  const review=await unchanged(f,()=>inspect(f));
  assert.equal(review.projectTrust,"unknown");
  assert.equal(review.status,"needs-review");
});

test("a disabled project configuration layer blocks rendering even with explicit trusted cwd",async()=>{
  const f=await fixture();config(f).layers.unshift({name:{type:"project"},config:{},disabledReason:"Synthetic host-disabled project layer"});
  const review=await unchanged(f,()=>inspect(f));assert.equal(review.projectTrust,"trusted");assert.equal(review.status,"needs-review");
  const bridge=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,{codexHome:f.home,nativeRoles:false},f.transport));assert.equal(bridge.rendered,null);assert.equal(bridge.request,null);
});

test("incomplete configuration remains unresolved while a named profile permits root-level document policy inspection",async()=>{
  const f=await fixture(),valid=structuredClone(f.transport.config);
  const malformed:unknown[]=[{}, {...valid as object,origins:null}, {...valid as object,layers:null}];
  for(const value of malformed){f.transport.config=value;const review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"needs-review");assert.equal(review.host.instructionSelection,"unknown");}
  f.transport.config=valid;config(f).config.profile="custom-profile";assert.equal((await unchanged(f,()=>inspect(f))).status,"reviewed");
  f.transport.config=structuredClone(valid);f.transport.fail.add("config/read");assert.equal((await unchanged(f,()=>inspect(f))).status,"needs-review");
});

test("root-marker policy respects high-to-low layer precedence and ignores disabled and project overrides",async()=>{
  const f=await fixture();await writeFile(join(f.workspace,"AGENTS.md"),"Ancestor rules selected by the user layer.\n");
  config(f).layers=[
    {name:{type:"user"},config:{project_root_markers:[]},disabledReason:"Synthetic disabled layer"},
    {name:{type:"project"},config:{project_root_markers:[]}},
    {name:{type:"user"},config:{project_root_markers:[marker]}},
    {name:{type:"system"},config:{project_root_markers:[]}},
  ];
  const review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"reviewed");
  assert.deepEqual(review.instructions.filter(item=>item.kind==="project"&&item.selected).map(item=>item.directory),[f.workspace,f.projectRoot]);
  assert.ok(review.rootMarkers.some(item=>item.directory===f.workspace&&item.name===marker&&item.present));
});

test("whitespace-only ancestor instructions shadow alternatives without consuming capacity while a BOM remains three bytes",async()=>{
  for(const [text,expectedBytes] of [[" \t\r\n",0],["\ufeff",3]] as const){
    const f=await fixture();await writeFile(join(f.workspace,"AGENTS.override.md"),text);await writeFile(join(f.workspace,"AGENTS.md"),"A shadowed ancestor must not contribute.\n");
    const review=await unchanged(f,()=>inspect(f));assert.equal(review.status,"reviewed");assert.equal(review.host.otherInstructionBytes,expectedBytes);
    const ancestor=review.instructions.filter(item=>item.kind==="project"&&item.directory===f.workspace&&item.selected);assert.equal(ancestor.length,1);assert.equal(ancestor[0]!.path,"AGENTS.override.md");assert.equal(ancestor[0]!.sizeBytes,Buffer.byteLength(text));
  }
});

test("revalidation detects source, configuration, catalog, marker, and selected-instance drift while unchanged observations stay current",async()=>{
  const f=await fixture();let previous=await inspect(f);assert.equal((await unchanged(f,()=>revalidateCodexHost(previous,f.options,f.transport))).status,"current");
  const mutations:Array<()=>Promise<void>>=[
    async()=>{await writeFile(join(f.home,"AGENTS.md"),"Changed global instructions.\n");},
    async()=>{await writeFile(join(f.projectRoot,"AGENTS.md"),"Changed root instructions.\n");},
    async()=>{config(f).config.project_doc_max_bytes=65536;},
    async()=>{catalog(f,[skill(f,{name:"other-skill"})]);},
    async()=>{await writeFile(join(f.projectRoot,marker),"");},
    async()=>{f.transport.identity.instanceId="another-synthetic-instance";},
  ];
  for(const change of mutations){await change();const next=await unchanged(f,()=>revalidateCodexHost(previous,f.options,f.transport));assert.equal(next.status,"changed");assert.notEqual(next.review.digest,previous.digest);previous=next.review;}
  const forged=structuredClone(previous);forged.host.otherInstructionBytes=123;assert.equal((await unchanged(f,()=>revalidateCodexHost(forged,f.options,f.transport))).status,"changed");
  f.transport.fail.add("skills/list");assert.equal((await unchanged(f,()=>revalidateCodexHost(previous,f.options,f.transport))).status,"unknown");
});

test("a transport identity that changes during a protocol request cannot produce consumable rendering evidence",async()=>{
  const f=await fixture(),initial=structuredClone(f.transport.identity),original=f.transport.request.bind(f.transport);let changes=0;
  f.transport.request=async(method,params)=>{
    const response=await original(method,params);
    if(method==="skills/list")f.transport.identity={...f.transport.identity,instanceId:`changed-during-request-${++changes}`};
    return response;
  };
  const review=await unchanged(f,()=>inspect(f));assert.equal(changes,1);assert.equal(review.status,"needs-review");assert.deepEqual(review.transport,initial);assert.notEqual(review.transport.instanceId,f.transport.identity.instanceId);
  assert.equal(review.host.instructionSelection,"reviewed");assert.equal(review.host.skillCatalogReviewed,true);assert.equal(review.projectTrust,"trusted");assert.ok(review.configDigest&&review.catalogDigest);
  const bridge=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,{codexHome:f.home,nativeRoles:false},f.transport));assert.equal(changes,2);assert.equal(bridge.review.status,"needs-review");assert.equal(bridge.rendered,null);assert.equal(bridge.request,null);
});

test("rendering bridge replaces caller-supplied host assertions and local routing bytes with fresh scoped observations",async()=>{
  const f=await fixture(),input=request(f),callerHost:RenderHost={surface:"desktop",version:"unverified-caller",instructionSelection:"reviewed",instructionBudgetBytes:1,otherInstructionBytes:1,skillCatalogReviewed:true,roleCatalogReviewed:true,conflictingSkillNames:["thoth"],conflictingRoleNames:["qa"],nativeRoles:true};
  const supplied={...input,host:callerHost,routing:{...input.routing,local:content("Invented caller text.")}},before=structuredClone(supplied);
  const value=await unchanged(f,()=>renderWithCodexReview(supplied,canonical,{codexHome:f.home,nativeRoles:false},f.transport));
  assert.equal(value.review.status,"reviewed");assert.equal(value.rendered?.status,"rendered");assert.ok(value.request);assert.deepEqual(value.request.host,value.review.host);assert.deepEqual(value.request.routing.local,actualInstructions);
  assert.equal(value.request.host.surface,"cli");assert.equal(value.request.host.version,pinnedVersion);assert.equal(value.request.host.nativeRoles,false);assert.equal(value.request.host.roleCatalogReviewed,false);
  const rendered=Buffer.from(value.rendered!.routing!.proposal!.contentBase64,"base64");assert.ok(rendered.subarray(0,Buffer.from(actualInstructions.contentBase64,"base64").length).equals(Buffer.from(actualInstructions.contentBase64,"base64")));assert.ok(!rendered.includes(Buffer.from("Invented caller text.")));
  assert.deepEqual(supplied,before);assert.ok(Object.isFrozen(value.request));assert.equal(value.rendered!.applied,false);assert.ok(!value.rendered!.artifacts.some(item=>item.path.startsWith(".codex/agents/")));
});

test("rendering bridge refuses unknown policy, conflicting catalog, and native catalog uncertainty even when caller flags claim review",async()=>{
  for(const scenario of ["runtime","catalog","native"]){
    const f=await fixture(),input=request(f);if(scenario==="runtime")f.transport.identity.version="unknown-version";if(scenario==="catalog")catalog(f,[skill(f)]);
    const supplied={...input,host:{instructionSelection:"reviewed",skillCatalogReviewed:true,roleCatalogReviewed:true,nativeRoles:false}};
    const result=await unchanged(f,()=>renderWithCodexReview(supplied,canonical,{codexHome:f.home,nativeRoles:scenario==="native"},f.transport));
    assert.equal(result.review.status,"needs-review");assert.equal(result.rendered,null);assert.equal(result.request,null);if(scenario==="native")assert.equal(result.review.host.nativeRoles,true);
  }
});

test("fresh host evidence cannot make a proposal's stale routing-file hash consumable",async()=>{
  const f=await fixture(),input=request(f),changed="The user changed these rules after the setup assessment.\n";await writeFile(join(f.projectRoot,"AGENTS.md"),changed);
  const result=await unchanged(f,()=>renderWithCodexReview(input,canonical,{codexHome:f.home,nativeRoles:false},f.transport));
  assert.equal(result.review.status,"reviewed");assert.deepEqual(result.review.routingLocal,content(changed));assert.equal(result.rendered?.status,"needs-review");assert.deepEqual(result.rendered?.artifacts,[]);assert.equal(result.request,null);assert.equal(result.rendered?.applied,false);
});

test("host reviews retain immutable provenance and reject unscoped identities or unsupported launch modes",async()=>{
  const f=await fixture(),review=await unchanged(f,()=>inspect(f)),{digest,...unsigned}=review;assert.equal(digest,digestRecord(unsigned));assert.ok(Object.isFrozen(review)&&Object.isFrozen(review.host));
  assert.equal(review.transport.scope,"selected-app-server");assert.ok(review.limitations.length>0);
  const valid=structuredClone(f.transport.identity);
  for(const identity of [{...valid,executableSha256:"bad"},{...valid,scope:"desktop-session"},{...valid,launchMode:"programmatic-default-overrides"}]){
    const calls=f.transport.calls.length;f.transport.identity=identity as CodexReviewTransport["identity"];await assert.rejects(unchanged(f,()=>inspect(f)),TypeError);assert.equal(f.transport.calls.length,calls);
  }
});

function writingContext(f:Fixture,profile:BaselineProfileV1=DEFAULT_BASELINE):WritingReviewContext{return {profile,proposal:request(f).proposal,packagedFiles:canonical.files,previous:null};}
async function userWriting(f:Fixture):Promise<BaselineProfileV1>{
  const directory=join(f.home,"skills","humanize-writing");await mkdir(directory,{recursive:true});
  const entry="---\nname: humanize-writing\n---\nPreserve user voice and facts. [Style](style.md)\n",resource="Project style overrides general advice.\n";
  await writeFile(join(directory,"SKILL.md"),entry);await writeFile(join(directory,"style.md"),resource);
  catalog(f,[{name:"humanize-writing",path:join(directory,"SKILL.md"),enabled:true,scope:"user"}]);
  return {schemaVersion:1,profile:"thoth-defaults",revision:1,writing:{selection:"reuse",providerId:"existing-writing",source:{kind:"codex-catalog",name:"humanize-writing",scope:"user",path:join(directory,"SKILL.md")},review:{entrypointSha256:content(entry).sha256,resources:[{path:"style.md",sha256:content(resource).sha256}],compatibility:{status:"compatible",summary:"Inspected both files: preserve project voice, facts and explicit project formatting; no competing orchestration."}}}};
}
test("default writing selects only the packaged fallback closure and leaves V1 rendering unchanged",async()=>{
  const f=await fixture(),input=request(f),options={...f.options,writing:writingContext(f)};
  const result=await unchanged(f,()=>renderWithCodexReview(input,canonical,options,f.transport));
  assert.equal(result.review.writing?.status,"proposed-packaged");assert.equal(result.review.writing?.observations.availability,"proposed");assert.equal(result.review.writing?.observations.exercise,"not-run");
  assert.equal(result.request?.schemaVersion,2);assert.equal(result.rendered?.status,"rendered");
  const files=result.rendered!.artifacts.filter(item=>item.path.includes("thoth-humanize/"));assert.equal(files.length,2);
  for(const file of files)assert.deepEqual(file.content,canonical.files.find(source=>source.path===file.source)!.content);
  const legacy=await renderWithCodexReview(input,canonical,f.options,f.transport);assert.equal(legacy.request?.schemaVersion,1);assert.ok(!legacy.rendered!.artifacts.some(item=>item.path.includes("thoth-humanize/")));
});
test("user-global writing reuse verifies source/resources without fallback duplication or portable path leakage",async()=>{
  const f=await fixture(),profile=await userWriting(f),options={...f.options,writing:writingContext(f,profile)};
  const result=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,options,f.transport));
  assert.equal(result.review.writing?.status,"reused");assert.equal(result.review.writing?.observations.installation,"not-established");assert.equal(result.rendered?.status,"rendered");
  assert.ok(!result.rendered!.artifacts.some(file=>file.path.includes("thoth-humanize/")));
  for(const file of result.rendered!.artifacts)assert.ok(!Buffer.from(file.content.contentBase64,"base64").toString().includes(f.home));
  assert.ok(!Buffer.from(result.rendered!.routing!.proposal!.contentBase64,"base64").toString().includes(f.home));
  assert.equal((await revalidateCodexHost(result.review,options,f.transport)).status,"current");
  if(profile.writing.selection!=="reuse")throw new Error();
  await writeFile(join(dirname(profile.writing.source.path),"style.md"),"changed style");
  assert.equal((await revalidateCodexHost(result.review,options,f.transport)).status,"unknown");
});
test("default candidates, missing companions, omitted local links and disabled or ambiguous sources remain explicit gaps",async()=>{
  for(const scenario of ["candidate","missing","omitted","disabled","ambiguous"]){
    const f=await fixture(),profile=await userWriting(f);if(profile.writing.selection!=="reuse")throw new Error();
    if(scenario==="missing")await unlink(join(dirname(profile.writing.source.path),"style.md"));
    if(scenario==="omitted")profile.writing.review.resources=[];
    if(scenario==="disabled")catalog(f,[{...profile.writing.source,enabled:false}]);
    if(scenario==="ambiguous")catalog(f,[{...profile.writing.source,enabled:true},{...profile.writing.source,path:join(f.home,"other","SKILL.md"),enabled:true}]);
    const options={...f.options,writing:writingContext(f,scenario==="candidate"?DEFAULT_BASELINE:profile)};
    const result=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,options,f.transport));
    assert.equal(result.review.writing?.status,"needs-review",scenario);assert.equal(result.review.writing?.observations.availability,"unknown");assert.equal(result.rendered,null);
  }
});
test("selected fallback collisions block while an unselected fallback name cannot block verified reuse",async()=>{
  const f=await fixture(),profile=await userWriting(f);if(profile.writing.selection!=="reuse")throw new Error();
  catalog(f,[{...profile.writing.source,enabled:true},{name:"thoth-humanize",path:join(f.home,"other","SKILL.md"),enabled:true,scope:"user"}]);
  const reuse=await renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f,profile)},f.transport);assert.equal(reuse.rendered?.status,"rendered");
  const fallback={schemaVersion:1,profile:"thoth-defaults",revision:1,writing:{selection:"packaged",assetId:"thoth-humanize"}} as const;
  const blocked=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f,fallback)},f.transport));assert.equal(blocked.review.writing?.status,"needs-review");assert.match(blocked.review.issues.join(" "),/conflict/);
});
test("repeat writing setup restores private portable selection and refreshed compatibility prose does not churn assets",async()=>{
  const f=await fixture(),profile=await userWriting(f),initial=await renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f,profile)},f.transport);
  const manifest=initial.rendered!.artifacts.find(file=>file.path===".thoth/render-manifest.json")!;
  const installation={...managed(f),artifacts:[{path:manifest.path,ownership:"managed" as const,baseline:manifest.content}]};
  const previous=previousWritingSelection(installation);assert.equal(previous?.kind,"existing");assert.ok(!JSON.stringify(previous).includes(f.home));
  const repeated=await renderWithCodexReview(request(f),canonical,{...f.options,installation,writing:{...writingContext(f),previous}},f.transport);
  assert.deepEqual(repeated.rendered!.artifacts,initial.rendered!.artifacts);assert.deepEqual(repeated.rendered!.routing,initial.rendered!.routing);
  if(profile.writing.selection!=="reuse")throw new Error();profile.writing.review.compatibility.summary="Refreshed review of unchanged entrypoint and companion bytes.";
  const refreshed=await renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f,profile)},f.transport);assert.deepEqual(refreshed.rendered!.artifacts,initial.rendered!.artifacts);
  catalog(f,[]);const missing=await renderWithCodexReview(request(f),canonical,{...f.options,installation,writing:{...writingContext(f),previous}},f.transport);assert.equal(missing.review.writing?.status,"needs-review");assert.equal(missing.rendered,null);
});
test("baseline resolution rejects contradictory supplied source, readiness and package pin before rendering",async()=>{
  const f=await fixture(),profile=await userWriting(f),result=await renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f,profile)},f.transport);
  for(const mutate of [
    (value:any)=>{value.selection.providerId="different";},(value:any)=>{value.selection.resources=[];},(value:any)=>{value.observations.availability="proposed";},(value:any)=>{value.profile.writing={selection:"packaged",assetId:"thoth-humanize"};},(value:any)=>{value.observations.exercise="passed";},
  ]){const changed=structuredClone(result.review.writing);mutate(changed);assert.throws(()=>parseBaselineResolution(changed));}
  catalog(f,[]);const packaged=await renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f)},f.transport);
  const tampered=structuredClone(packaged.request!);if(tampered.schemaVersion!==2||tampered.baseline.selection?.kind!=="packaged")throw new Error();tampered.baseline.selection.sourceDigest="0".repeat(64);
  assert.equal(renderCodexAssets(tampered,canonical).status,"needs-review");
});

test("installed packaged writing checks live entrypoint and license before reporting matched coverage",async()=>{
  const f=await fixture(),initial=await renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f)},f.transport);
  const files=initial.rendered!.artifacts.filter(file=>file.path.includes("thoth-humanize/")||file.path===".thoth/render-manifest.json");
  for(const file of files){await mkdir(dirname(join(f.projectRoot,file.path)),{recursive:true});await writeFile(join(f.projectRoot,file.path),Buffer.from(file.content.contentBase64,"base64"));}
  const installation={...managed(f),artifacts:files.map(file=>({path:file.path,ownership:"managed" as const,baseline:file.content}))};
  catalog(f,[{name:"thoth-humanize",path:join(f.projectRoot,".agents/skills/thoth-humanize/SKILL.md"),enabled:true,scope:"repo"}]);
  const options={...f.options,installation,writing:{...writingContext(f),previous:previousWritingSelection(installation)}};
  const repeated=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,options,f.transport));assert.equal(repeated.review.writing?.observations.installation,"observed-owned");assert.equal(repeated.rendered?.status,"rendered");
  for(const file of files.filter(file=>file.path.includes("thoth-humanize/"))){
    await writeFile(join(f.projectRoot,file.path),"Owner's local adaptation.\n");
    const drift=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,options,f.transport));assert.equal(drift.review.writing?.status,"needs-review");assert.equal(drift.review.writing?.observations.availability,"unknown");assert.equal(drift.rendered,null);
    await writeFile(join(f.projectRoot,file.path),Buffer.from(file.content.contentBase64,"base64"));
  }
});

async function inlineWriting(f:Fixture):Promise<BaselineProfileV1>{
  const profile=await userWriting(f);if(profile.writing.selection!=="reuse")throw new Error();
  const root=dirname(profile.writing.source.path);await mkdir(join(root,"references/writing"),{recursive:true});
  const entry="Read `references/writing/original.md` for drafting and `references/writing/rewriting.md` for editing.\n";
  const original="Draft from supported facts, then read `references/writing/rewriting.md`.\n",rewriting="Preserve facts and project formatting.\n";
  await writeFile(join(root,"SKILL.md"),entry);await writeFile(join(root,"references/writing/original.md"),original);await writeFile(join(root,"references/writing/rewriting.md"),rewriting);
  profile.writing.review.entrypointSha256=content(entry).sha256;
  profile.writing.review.resources=[{path:"references/writing/original.md",sha256:content(original).sha256},{path:"references/writing/rewriting.md",sha256:content(rewriting).sha256}];
  return profile;
}
test("inline required writing modes cannot be omitted together or individually",async()=>{
  for(const count of [0,1]){
    const f=await fixture(),profile=await inlineWriting(f);if(profile.writing.selection!=="reuse")throw new Error();profile.writing.review.resources=profile.writing.review.resources.slice(0,count);
    const result=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f,profile)},f.transport));assert.equal(result.review.writing?.status,"needs-review");assert.equal(result.rendered,null);
  }
});
test("declared inline writing modes including skill-root paths inside companions are reusable",async()=>{
  const f=await fixture(),profile=await inlineWriting(f);
  const result=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f,profile)},f.transport));assert.equal(result.review.writing?.status,"reused");assert.equal(result.rendered?.status,"rendered");assert.ok(!result.rendered!.artifacts.some(file=>file.path.includes("thoth-humanize/")));
});
test("changing a required inline writing mode invalidates source revalidation",async()=>{
  const f=await fixture(),profile=await inlineWriting(f),options={...f.options,writing:writingContext(f,profile)};
  const reviewed=await inspectCodexHost(options,f.transport);assert.equal(reviewed.writing?.status,"reused");if(profile.writing.selection!=="reuse")throw new Error();
  await writeFile(join(dirname(profile.writing.source.path),"references/writing/rewriting.md"),"Changed source.\n");
  const changed=await unchanged(f,()=>revalidateCodexHost(reviewed,options,f.transport));assert.equal(changed.status,"unknown");assert.equal(changed.review.writing?.observations.availability,"unknown");
});
test("a transitive inline companion reference must also be declared",async()=>{
  const f=await fixture(),profile=await inlineWriting(f);if(profile.writing.selection!=="reuse")throw new Error();
  const root=dirname(profile.writing.source.path),text="Read `references/writing/more.md` before drafting.\n";
  await writeFile(join(root,"references/writing/original.md"),text);await writeFile(join(root,"references/writing/more.md"),"Additional required source.\n");profile.writing.review.resources[0]!.sha256=content(text).sha256;
  const blocked=await unchanged(f,()=>renderWithCodexReview(request(f),canonical,{...f.options,writing:writingContext(f,profile)},f.transport));assert.equal(blocked.review.writing?.status,"needs-review");assert.equal(blocked.rendered,null);
});
