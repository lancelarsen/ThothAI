import { posix, win32 } from "node:path";
import {
  DOCUMENT_OWNERS, DOCUMENT_TOPICS, validateEvidenceReference, validateProjectRelativePath,
  type AgentRole, type DocumentTopic, type EvidenceReferenceV1, type ValidationIssue, type ValidationResult,
} from "./index.js";
import { canonicalJson } from "./reconciliation.js";

export const DISCOVERY_BOUNDS = Object.freeze({
  reportBytes:4*1024*1024, sources:512, excluded:128, commands:256, instructions:256,
  specSystems:32, boundaries:256, findings:256, gitEntries:512,
  maxDepth:16, maxEntries:100000, maxFileBytes:1024*1024, maxTotalBytes:8*1024*1024,
});
export type DiscoveryConfidence = "low" | "medium" | "high" | null;
export type DiscoveryClassification = "observed" | "inferred" | "unknown" | "confirmed";

export interface DiscoverySourceV1 {
  path:string;
  status:"read" | "missing" | "unreadable" | "excluded";
  sha256:string|null;
  sizeBytes:number|null;
  reason:string|null;
}
export interface DiscoveryGitEntryV1 { path:string; indexStatus:string; worktreeStatus:string; originalPath:string|null; }
export interface DiscoveryGitV1 {
  status:"observed" | "not-repository" | "unavailable";
  scope:"selected-project";
  repositoryRoot:string|null;
  branch:string|null;
  head:string|null;
  dirty:boolean|null;
  entries:DiscoveryGitEntryV1[];
  truncated:boolean;
  reason:string|null;
  limitations:string[];
}
export interface DiscoveryCommandV1 {
  name:string;
  /** An inert generated invocation template, never a manifest's arbitrary script body. */
  command:string;
  cwd:string;
  sourcePath:string;
  sourcePointer:string;
  classification:"inferred";
  reason:string;
  executed:false;
}
export interface DiscoveryInstructionV1 {
  path:string;
  scopeDirectory:string;
  format:"agents" | "claude" | "copilot" | "cursor" | "other";
}
export interface DiscoverySpecSystemV1 { name:string; markerPaths:string[]; activation:"unknown"; }
export interface DiscoveryBoundaryV1 {
  path:string;
  kind:"root" | "package" | "workspace" | "nested-repository";
  sourcePaths:string[];
  classification:"observed" | "inferred";
}
export interface DiscoveryAuthorityV1 {
  topic:DocumentTopic;
  owner:AgentRole;
  candidatePaths:string[];
  classification:"inferred" | "unknown";
  confidence:DiscoveryConfidence;
  reason:string;
}
export interface DiscoveryFindingV1 {
  id:string;
  category:"project" | "commands" | "instructions" | "spec-system" | "boundary" | "authority" | "git" | "coverage";
  classification:DiscoveryClassification;
  confidence:DiscoveryConfidence;
  summary:string;
  sourcePaths:string[];
  /** Confirmed decisions require an actual user statement, not a filename or inference. */
  confirmation:EvidenceReferenceV1|null;
}
export interface DiscoveryCoverageV1 {
  maxDepth:number;
  maxEntries:number;
  maxFiles:number;
  maxFileBytes:number;
  maxTotalBytes:number;
  entriesVisited:number;
  filesRead:number;
  bytesRead:number;
  truncated:boolean;
  excludedPaths:string[];
  gaps:string[];
}
export interface DiscoveryReportV1 {
  schemaVersion:1;
  recordType:"discovery-report";
  projectRoot:string;
  recordedAt:string;
  scope:"bounded-inventory";
  /** Scanning alone cannot establish semantic understanding or completed setup. */
  discoveryComplete:false;
  sources:DiscoverySourceV1[];
  git:DiscoveryGitV1;
  commands:DiscoveryCommandV1[];
  instructions:DiscoveryInstructionV1[];
  specSystems:DiscoverySpecSystemV1[];
  boundaries:DiscoveryBoundaryV1[];
  authorities:DiscoveryAuthorityV1[];
  findings:DiscoveryFindingV1[];
  coverage:DiscoveryCoverageV1;
  limitations:string[];
}

/** Validate a bounded detached JSON snapshot; filesystem and statement truth are separate checks. */
export function validateDiscoveryReport(input:unknown):ValidationResult<DiscoveryReportV1> {
  return validateReport(input);
}

function validateReport(input:unknown):ValidationResult<DiscoveryReportV1> {
  let report:DiscoveryReportV1;
  try {
    // Canonical JSON rejects accessors, hidden fields, cycles, and sparse arrays
    // without calling user-defined serializers. Parse creates the detached record.
    const json=canonicalJson(input);
    if(Buffer.byteLength(json)>DISCOVERY_BOUNDS.reportBytes)throw new Error();
    report=JSON.parse(json) as DiscoveryReportV1;
  } catch {return {valid:false,issues:[{path:"",message:"Expected plain JSON data within the 4 MiB discovery report limit."}]};}
  const issues:ValidationIssue[]=[];
  const issue=(path:string,message:string):void=>{if(issues.length<128)issues.push({path,message});};
  const shape=(value:unknown,keys:string[],at:string):boolean=>{
    if(!value||typeof value!=="object"||Array.isArray(value)){issue(at,"Expected an object.");return false;}
    const actual=Object.keys(value);
    if(actual.length!==keys.length||actual.some(key=>!keys.includes(key))){issue(at,"Missing or unknown fields.");return false;}
    return true;
  };
  const text=(value:unknown,at:string,max=2048):boolean=>{
    if(typeof value!=="string"||value.length<1||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)){issue(at,`Expected text of 1 to ${max} characters without control characters.`);return false;}return true;
  };
  const choice=(value:unknown,values:readonly unknown[],at:string):boolean=>{
    if(!values.includes(value)){issue(at,"Unsupported value.");return false;}return true;
  };
  const integer=(value:unknown,min:number,max:number,at:string):boolean=>{
    if(!Number.isSafeInteger(min)||!Number.isSafeInteger(max)){issue(at,"The declared limit must be a valid integer before its counter can be checked.");return false;}
    if(!Number.isSafeInteger(value)||(value as number)<min||(value as number)>max){issue(at,`Expected an integer from ${min} to ${max}.`);return false;}return true;
  };
  const list=(value:unknown,max:number,at:string,min=0):value is unknown[]=>{
    if(!Array.isArray(value)||value.length<min||value.length>max){issue(at,`Expected ${min} to ${max} entries.`);return false;}return true;
  };
  const strings=(value:unknown,max:number,at:string,min=0):void=>{
    if(list(value,max,at,min))value.forEach((entry,index)=>text(entry,`${at}/${index}`));
  };
  const spellings=new Map<string,string>();
  const path=(value:unknown,at:string,directory=false):boolean=>{
    if(directory&&value===".")return true;
    const checked=validateProjectRelativePath(value);
    if(!checked.valid){issue(at,"Expected a normalized project-relative path; '.' is allowed only for a root directory scope.");return false;}
    const parts=checked.value.split("/");
    for(let index=1;index<=parts.length;index++){
      const prefix=parts.slice(0,index).join("/"),key=prefix.toLowerCase(),prior=spellings.get(key);
      if(prior!==undefined&&prior!==prefix){issue(at,"Case-variant path spelling conflicts with another report path.");return false;}
      spellings.set(key,prefix);
    }
    return true;
  };
  const absolute=(value:unknown,at:string):void=>{
    if(typeof value!=="string"||!value||value.length>32767||/[\u0000-\u001f\u007f]/u.test(value)){issue(at,"Expected a canonical absolute project path.");return;}
    const syntax=value.startsWith("/")?posix:win32;
    if(!syntax.isAbsolute(value)||syntax.normalize(value)!==value||value!==syntax.parse(value).root&&value.endsWith(syntax.sep)||syntax===win32&&(!/^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)/u.test(value)||value.includes("/")||/^\\\\[?.]\\/u.test(value)))issue(at,"Expected a canonical absolute native Windows or POSIX path.");
    if(syntax===win32&&value.replace(/^[A-Za-z]:\\/u,"").split("\\").filter(Boolean).some(segment=>/[<>:"|?*]/u.test(segment)||/[. ]$/u.test(segment)||/^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/iu.test(segment)))issue(at,"Windows path components cannot contain aliases, streams, or device names.");
  };
  if(!shape(report,["schemaVersion","recordType","projectRoot","recordedAt","scope","discoveryComplete","sources","git","commands","instructions","specSystems","boundaries","authorities","findings","coverage","limitations"],""))return {valid:false,issues};
  choice(report.schemaVersion,[1],"/schemaVersion");choice(report.recordType,["discovery-report"],"/recordType");
  choice(report.scope,["bounded-inventory"],"/scope");choice(report.discoveryComplete,[false],"/discoveryComplete");
  absolute(report.projectRoot,"/projectRoot");
  if(typeof report.recordedAt!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(report.recordedAt)||!Number.isFinite(Date.parse(report.recordedAt))||new Date(report.recordedAt).toISOString()!==report.recordedAt)issue("/recordedAt","Expected a UTC ISO timestamp including milliseconds.");
  const sources=new Map<string,DiscoverySourceV1>();let filesRead=0,bytesRead=0,excluded=0;
  if(list(report.sources,DISCOVERY_BOUNDS.sources,"/sources"))for(const [index,source] of report.sources.entries()){
    const at=`/sources/${index}`;
    if(!shape(source,["path","status","sha256","sizeBytes","reason"],at))continue;
    if(path(source.path,`${at}/path`)){
      if(sources.has(source.path))issue(`${at}/path`,"Duplicate inventory path.");else sources.set(source.path,source);
    }
    choice(source.status,["read","missing","unreadable","excluded"],`${at}/status`);
    if(source.status==="read"){
      if(typeof source.sha256!=="string"||!/^[a-f0-9]{64}$/u.test(source.sha256))issue(`${at}/sha256`,"Read evidence requires a lowercase SHA-256 fingerprint.");
      if(integer(source.sizeBytes,0,DISCOVERY_BOUNDS.maxFileBytes,`${at}/sizeBytes`))bytesRead+=source.sizeBytes!;
      choice(source.reason,[null],`${at}/reason`);filesRead++;
    }else{
      choice(source.sha256,[null],`${at}/sha256`);choice(source.sizeBytes,[null],`${at}/sizeBytes`);text(source.reason,`${at}/reason`);
      if(source.status==="excluded")excluded++;
    }
  }
  if(excluded>DISCOVERY_BOUNDS.excluded)issue("/sources","Excluded source records exceed the bounded exclusion inventory.");
  for(const source of sources.values())if(source.status==="read"&&[...sources.keys()].some(other=>other.startsWith(`${source.path}/`)))issue("/sources","A successfully read file cannot also be an inventory parent directory.");
  const reference=(value:unknown,at:string,read=false):void=>{
    if(!path(value,at))return;
    const source=sources.get(value as string);
    if(!source||read&&source.status!=="read")issue(at,read?"Reference must identify successfully read inventory evidence.":"Reference must resolve to the source inventory.");
  };
  const references=(value:unknown,at:string,read=false,min=0):void=>{
    if(!list(value,32,at,min))return;
    const unique=new Set<unknown>();
    value.forEach((entry,index)=>{reference(entry,`${at}/${index}`,read);if(unique.has(entry))issue(`${at}/${index}`,"Duplicate evidence reference.");unique.add(entry);});
  };
  const git=report.git;
  if(shape(git,["status","scope","repositoryRoot","branch","head","dirty","entries","truncated","reason","limitations"],"/git")){
    choice(git.status,["observed","not-repository","unavailable"],"/git/status");choice(git.scope,["selected-project"],"/git/scope");choice(git.truncated,[true,false],"/git/truncated");strings(git.limitations,32,"/git/limitations");
    if(git.status==="observed"){
      absolute(git.repositoryRoot,"/git/repositoryRoot");if(git.branch!==null)text(git.branch,"/git/branch",1024);
      if(git.head!==null&&(typeof git.head!=="string"||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(git.head)))issue("/git/head","Expected null or a full Git object ID.");
      choice(git.dirty,git.truncated?[true,null]:[true,false],"/git/dirty");
      if(git.reason!==null)text(git.reason,"/git/reason");
    }else{
      for(const key of ["repositoryRoot","branch","head","dirty"] as const)choice(git[key],[null],`/git/${key}`);
      choice(git.truncated,[false],"/git/truncated");text(git.reason,"/git/reason");
      if(Array.isArray(git.entries)&&git.entries.length)issue("/git/entries","Unavailable/nonrepository Git state cannot report tracked changes.");
    }
    if(list(git.entries,DISCOVERY_BOUNDS.gitEntries,"/git/entries")){
      const seen=new Set<string>();
      for(const [index,entry] of git.entries.entries()){
        const at=`/git/entries/${index}`;
        if(!shape(entry,["path","indexStatus","worktreeStatus","originalPath"],at))continue;
        if(path(entry.path,`${at}/path`)){if(seen.has(entry.path))issue(`${at}/path`,"Duplicate Git status path.");seen.add(entry.path);}
        if(entry.originalPath!==null)path(entry.originalPath,`${at}/originalPath`);
        for(const key of ["indexStatus","worktreeStatus"] as const)choice(entry[key],[" ","M","A","D","R","C","U","?","!","T"],`${at}/${key}`);
        if(entry.indexStatus===" "&&entry.worktreeStatus===" ")issue(at,"Git entries must describe an observed status change.");
      }
      if(git.dirty===false&&git.entries.some(entry=>entry&&!(entry.indexStatus==="!"&&entry.worktreeStatus==="!")))issue("/git/dirty","Changed paths cannot be reported as a clean selected scope.");
    }
  }
  if(list(report.commands,DISCOVERY_BOUNDS.commands,"/commands")){
    const seen=new Set<string>();
    for(const [index,command] of report.commands.entries()){
      const at=`/commands/${index}`;
      if(!shape(command,["name","command","cwd","sourcePath","sourcePointer","classification","reason","executed"],at))continue;
      text(command.name,`${at}/name`,128);path(command.cwd,`${at}/cwd`,true);reference(command.sourcePath,`${at}/sourcePath`,true);text(command.sourcePointer,`${at}/sourcePointer`,1024);text(command.reason,`${at}/reason`);
      choice(command.classification,["inferred"],`${at}/classification`);choice(command.executed,[false],`${at}/executed`);
      if(typeof command.command!=="string"||! /^(?:(?:npm|pnpm|yarn|bun) run [A-Za-z0-9:_][A-Za-z0-9:_-]{0,63}|make [A-Za-z0-9_.][A-Za-z0-9_.-]{0,63}|cargo (?:build|test)|go test \.\/\.\.\.|dotnet build|python -m pytest)$/u.test(command.command))issue(`${at}/command`,"Expected an allowed inert invocation template, never a script body or shell expression.");
      const key=JSON.stringify([command.cwd,command.name,command.sourcePath,command.sourcePointer]);if(seen.has(key))issue(at,"Duplicate declared command.");seen.add(key);
    }
  }
  if(list(report.instructions,DISCOVERY_BOUNDS.instructions,"/instructions")){
    const seen=new Set<string>();
    for(const [index,instruction] of report.instructions.entries()){
      const at=`/instructions/${index}`;
      if(!shape(instruction,["path","scopeDirectory","format"],at))continue;
      reference(instruction.path,`${at}/path`,true);path(instruction.scopeDirectory,`${at}/scopeDirectory`,true);choice(instruction.format,["agents","claude","copilot","cursor","other"],`${at}/format`);
      if(typeof instruction.scopeDirectory==="string"&&instruction.scopeDirectory!=="."&&typeof instruction.path==="string"&&!instruction.path.startsWith(`${instruction.scopeDirectory}/`))issue(`${at}/scopeDirectory`,"An instruction's scope directory must contain its source.");
      if(seen.has(instruction.path))issue(at,"Duplicate instruction source.");seen.add(instruction.path);
    }
  }
  if(list(report.specSystems,DISCOVERY_BOUNDS.specSystems,"/specSystems")){
    const seen=new Set<string>();
    for(const [index,system] of report.specSystems.entries()){
      const at=`/specSystems/${index}`;
      if(!shape(system,["name","markerPaths","activation"],at))continue;
      text(system.name,`${at}/name`,128);references(system.markerPaths,`${at}/markerPaths`,false,1);choice(system.activation,["unknown"],`${at}/activation`);
      if(seen.has(system.name))issue(at,"Duplicate specification system.");seen.add(system.name);
      for(const sourcePath of Array.isArray(system.markerPaths)?system.markerPaths:[])if(!["read","excluded"].includes(sources.get(sourcePath)?.status??""))issue(`${at}/markerPaths`,"A system marker must have read or explicitly excluded inventory evidence.");
    }
  }
  if(list(report.boundaries,DISCOVERY_BOUNDS.boundaries,"/boundaries",1)){
    const seen=new Set<string>();let root=0;
    for(const [index,boundary] of report.boundaries.entries()){
      const at=`/boundaries/${index}`;
      if(!shape(boundary,["path","kind","sourcePaths","classification"],at))continue;
      path(boundary.path,`${at}/path`,true);choice(boundary.kind,["root","package","workspace","nested-repository"],`${at}/kind`);choice(boundary.classification,["observed","inferred"],`${at}/classification`);
      references(boundary.sourcePaths,`${at}/sourcePaths`,false,boundary.kind==="root"?0:1);
      if(boundary.kind==="root"){root++;choice(boundary.path,["."],`${at}/path`);choice(boundary.classification,["observed"],`${at}/classification`);}
      if(boundary.kind==="nested-repository"&&boundary.path===".")issue(at,"A nested repository cannot be the selected root.");
      const key=JSON.stringify([boundary.path,boundary.kind]);if(seen.has(key))issue(at,"Duplicate boundary.");seen.add(key);
      for(const sourcePath of Array.isArray(boundary.sourcePaths)?boundary.sourcePaths:[])if(!["read","excluded"].includes(sources.get(sourcePath)?.status??""))issue(`${at}/sourcePaths`,"A boundary needs read or explicitly excluded marker evidence.");
    }
    if(root!==1)issue("/boundaries","Include exactly one observed root boundary.");
  }
  if(list(report.authorities,15,"/authorities",15)){
    const topics=new Set<string>();
    for(const [index,authority] of report.authorities.entries()){
      const at=`/authorities/${index}`;
      if(!shape(authority,["topic","owner","candidatePaths","classification","confidence","reason"],at))continue;
      if(choice(authority.topic,DOCUMENT_TOPICS,`${at}/topic`))choice(authority.owner,[DOCUMENT_OWNERS[authority.topic]],`${at}/owner`);
      if(topics.has(authority.topic))issue(`${at}/topic`,"Duplicate authority topic.");topics.add(authority.topic);
      references(authority.candidatePaths,`${at}/candidatePaths`,true);text(authority.reason,`${at}/reason`);
      if(Array.isArray(authority.candidatePaths)&&authority.candidatePaths.length){choice(authority.classification,["inferred"],`${at}/classification`);choice(authority.confidence,["low","medium","high"],`${at}/confidence`);}
      else {choice(authority.classification,["unknown"],`${at}/classification`);choice(authority.confidence,[null],`${at}/confidence`);}
    }
    if(DOCUMENT_TOPICS.some(topic=>!topics.has(topic)))issue("/authorities","All fifteen document topics must remain visible.");
  }
  if(list(report.findings,DISCOVERY_BOUNDS.findings,"/findings")){
    const seen=new Set<string>();
    for(const [index,finding] of report.findings.entries()){
      const at=`/findings/${index}`;
      if(!shape(finding,["id","category","classification","confidence","summary","sourcePaths","confirmation"],at))continue;
      if(typeof finding.id!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(finding.id))issue(`${at}/id`,"Expected a bounded finding identifier.");
      if(seen.has(finding.id))issue(`${at}/id`,"Duplicate finding identifier.");seen.add(finding.id);
      choice(finding.category,["project","commands","instructions","spec-system","boundary","authority","git","coverage"],`${at}/category`);choice(finding.classification,["observed","inferred","unknown","confirmed"],`${at}/classification`);
      choice(finding.confidence,finding.classification==="unknown"?[null]:["low","medium","high"],`${at}/confidence`);text(finding.summary,`${at}/summary`);references(finding.sourcePaths,`${at}/sourcePaths`);
      if(finding.classification==="confirmed"){
        const checked=validateEvidenceReference(finding.confirmation);
        if(!checked.valid||checked.value.kind!=="user-statement"||checked.value.source.kind!=="host-event")issue(`${at}/confirmation`,"Confirmed decisions require an identified user-statement host event.");
      }else{
        choice(finding.confirmation,[null],`${at}/confirmation`);
        if(["observed","inferred"].includes(finding.classification)&&Array.isArray(finding.sourcePaths)&&!finding.sourcePaths.length&&!(finding.category==="git"&&git?.status!=="unavailable")&&!['coverage','boundary'].includes(finding.category))issue(`${at}/sourcePaths`,"Observed or inferred findings require inventory evidence or a scoped Git/coverage/boundary observation.");
      }
    }
  }
  const coverage=report.coverage;
  if(shape(coverage,["maxDepth","maxEntries","maxFiles","maxFileBytes","maxTotalBytes","entriesVisited","filesRead","bytesRead","truncated","excludedPaths","gaps"],"/coverage")){
    integer(coverage.maxDepth,0,DISCOVERY_BOUNDS.maxDepth,"/coverage/maxDepth");integer(coverage.maxEntries,1,DISCOVERY_BOUNDS.maxEntries,"/coverage/maxEntries");integer(coverage.maxFiles,1,DISCOVERY_BOUNDS.sources,"/coverage/maxFiles");integer(coverage.maxFileBytes,1,DISCOVERY_BOUNDS.maxFileBytes,"/coverage/maxFileBytes");integer(coverage.maxTotalBytes,1,DISCOVERY_BOUNDS.maxTotalBytes,"/coverage/maxTotalBytes");
    integer(coverage.entriesVisited,0,coverage.maxEntries,"/coverage/entriesVisited");integer(coverage.filesRead,0,coverage.maxFiles,"/coverage/filesRead");integer(coverage.bytesRead,0,coverage.maxTotalBytes,"/coverage/bytesRead");choice(coverage.truncated,[true,false],"/coverage/truncated");strings(coverage.gaps,128,"/coverage/gaps",coverage.truncated?1:0);
    if(coverage.filesRead!==filesRead)issue("/coverage/filesRead","Read count differs from successfully read inventory sources.");
    if(coverage.bytesRead!==bytesRead)issue("/coverage/bytesRead","Read byte count differs from inventory evidence.");
    for(const source of sources.values())if(source.status==="read"&&Number.isSafeInteger(source.sizeBytes)&&Number.isSafeInteger(coverage.maxFileBytes)&&source.sizeBytes!>coverage.maxFileBytes)issue("/coverage/maxFileBytes","Read evidence exceeds the declared per-file budget.");
    if(list(coverage.excludedPaths,DISCOVERY_BOUNDS.excluded,"/coverage/excludedPaths")){
      const seen=new Set<string>();coverage.excludedPaths.forEach((entry,index)=>{path(entry,`/coverage/excludedPaths/${index}`);if(seen.has(entry))issue(`/coverage/excludedPaths/${index}`,"Duplicate excluded path.");seen.add(entry);});
    }
    if(git?.status==="unavailable"&&Array.isArray(coverage.gaps)&&!coverage.gaps.length)issue("/coverage/gaps","Unavailable Git evidence needs an explicit coverage gap.");
  }
  strings(report.limitations,32,"/limitations",1);
  if(issues.length)return {valid:false,issues};
  const freeze=(value:unknown):void=>{if(value&&typeof value==="object"){for(const child of Object.values(value))freeze(child);Object.freeze(value);}};
  freeze(report);
  return {valid:true,value:report};
}
