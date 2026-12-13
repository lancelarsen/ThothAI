import { ROLE_ALIASES, STORED_AGENT_ROLES, validateProjectRelativePath, type AgentRole } from "./index.js";
import { canonicalJson, contentOf, digestRecord } from "./reconciliation.js";
import { learningPath } from "./learning.js";

export const INDEX_BOUNDS=Object.freeze({targetBytes:128*1024,receiptBytes:1024*1024,operations:32,attempts:128,members:2000});
export const INDEX_START="<!-- thoth:learning-index:v1:start -->",INDEX_END="<!-- thoth:learning-index:v1:end -->";
export type IndexKey=AgentRole|"shared";
export interface IndexRequest {schemaVersion:1;recordType:"learning-index-request";projectId:string;checkoutId:string;operationId:string}
export interface IndexMember {path:string;sha256:string;recordId:string;role:AgentRole;scopeDirectory:string;decisionKey:string;kind:"decision"|"lesson"|"observation"|"hypothesis";status:"accepted"|"tentative";lifecycle:"current"|"superseded"|"conflict"|"invalid-lineage"}
export interface IndexMemberV2 extends IndexMember {effectiveGuidance:"active"|"retired"|"retracted"|"disputed"}
export interface IndexInventoryV1 {schemaVersion:1;projectId:string;policy:"all-roles-all-scopes-v1";members:IndexMember[]}
export interface IndexInventoryV2 {schemaVersion:2;projectId:string;policy:"all-roles-all-scopes-lifecycle-v2";members:IndexMemberV2[];lifecycleSources:{path:string;sha256:string;kind:"event"|"operation"|"capture"}[]}
export type IndexInventory=IndexInventoryV1|IndexInventoryV2;
export interface IndexBaseline {sectionBase64:string;state:"installed"|"removed"}
export const indexPath=(key:IndexKey):string=>key==="shared"?"LEARNINGS.md":`.thoth/agents/${key}/LEARNINGS.md`;
export const isIndexKey=(value:unknown):value is IndexKey=>value==="shared"||STORED_AGENT_ROLES.includes(value as AgentRole);
export function indexAssert(condition:unknown,message:string):asserts condition {if(!condition)throw new Error(message);}
export function exactKeys(value:unknown,keys:string[]):asserts value is Record<string,unknown>{indexAssert(!!value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===keys.sort().join(","),"Missing or unknown index receipt fields.");}
export function indexJson(value:unknown):Buffer{return Buffer.from(canonicalJson(value)+"\n");}
export function parseIndexJson(bytes:Buffer):unknown{indexAssert(bytes.length<=INDEX_BOUNDS.receiptBytes,"Index receipt exceeds its bound.");let value:unknown;try{value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{throw new Error("Invalid index receipt UTF-8 JSON.");}indexAssert(indexJson(value).equals(bytes),"Index receipts require exact canonical JSON bytes.");return value;}
export function requireIndexRequest(value:unknown):IndexRequest{
  exactKeys(value,["schemaVersion","recordType","projectId","checkoutId","operationId"]);indexAssert(value.schemaVersion===1&&value.recordType==="learning-index-request","Unsupported index request.");
  for(const key of ["projectId","checkoutId"])indexAssert(typeof value[key]==="string"&&value[key].trim()===value[key]&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value[key]),"Invalid index identity.");
  indexAssert(typeof value.operationId==="string"&&/^[a-z0-9][a-z0-9._-]{0,95}$/.test(value.operationId)&&validateProjectRelativePath(value.operationId).valid,"Invalid index operation ID.");return value as unknown as IndexRequest;
}
export function requireIndexInventory(value:unknown):IndexInventory{
  const version=(value as {schemaVersion?:unknown})?.schemaVersion;exactKeys(value,version===2?["schemaVersion","projectId","policy","members","lifecycleSources"]:["schemaVersion","projectId","policy","members"]);indexAssert((value.schemaVersion===1&&value.policy==="all-roles-all-scopes-v1"||value.schemaVersion===2&&value.policy==="all-roles-all-scopes-lifecycle-v2")&&typeof value.projectId==="string"&&value.projectId.trim()===value.projectId&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.projectId),"Invalid index inventory identity.");
  indexAssert(Array.isArray(value.members)&&value.members.length<=INDEX_BOUNDS.members,"Index membership exceeds its bound.");const seen=new Set<string>();
  for(const member of value.members){exactKeys(member,["path","sha256","recordId","role","scopeDirectory","decisionKey","kind","status","lifecycle",...(version===2?["effectiveGuidance"]:[])]);
    indexAssert(STORED_AGENT_ROLES.includes(member.role as AgentRole)&&typeof member.recordId==="string"&&/^[a-z0-9][a-z0-9._-]{0,95}$/.test(member.recordId)&&member.path===learningPath(member.role as AgentRole,member.recordId)&&validateProjectRelativePath(member.path).valid,"Invalid member path or identity.");
    indexAssert(typeof member.sha256==="string"&&/^[a-f0-9]{64}$/.test(member.sha256)&&!seen.has(member.path as string),"Invalid or duplicate member revision.");seen.add(member.path as string);
    indexAssert(member.scopeDirectory==="."||validateProjectRelativePath(member.scopeDirectory).valid,"Invalid member scope.");indexAssert(typeof member.decisionKey==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(member.decisionKey),"Invalid member decision key.");
    for(const [key,allowed] of [["kind",["decision","lesson","observation","hypothesis"]],["status",["accepted","tentative"]],["lifecycle",["current","superseded","conflict","invalid-lineage"]]] as const)indexAssert(typeof member[key]==="string"&&(allowed as readonly string[]).includes(member[key] as string),"Invalid member classification.");
    if(version===2)indexAssert(typeof member.effectiveGuidance==="string"&&["active","retired","retracted","disputed"].includes(member.effectiveGuidance),"Invalid lifecycle guidance classification.");
  }
  if(version===2){indexAssert(Array.isArray(value.lifecycleSources)&&value.lifecycleSources.length<=6000,"Lifecycle index source membership exceeds its bound.");const paths=new Set<string>();for(const source of value.lifecycleSources){exactKeys(source,["path","sha256","kind"]);indexAssert(typeof source.path==="string"&&validateProjectRelativePath(source.path).valid&&typeof source.sha256==="string"&&source.sha256.length===64&&/^[a-f0-9]{64}$/.test(source.sha256)&&!paths.has(source.path),"Invalid lifecycle index source.");paths.add(source.path);const parts=source.path.split("/");indexAssert(parts.length===5&&parts[0]===".thoth"&&parts[1]==="memory"&&STORED_AGENT_ROLES.includes(parts[3] as AgentRole)&&((source.kind==="event"&&parts[2]==="lifecycle"&&parts[4]!.endsWith(".md"))||(source.kind==="operation"&&parts[2]==="lifecycle-operations"&&parts[4]!.endsWith(".json"))||(source.kind==="capture"&&parts[2]==="lifecycle-captures"&&parts[4]!.endsWith(".json"))),"Lifecycle index source escaped its fixed namespace.");}indexAssert(canonicalJson(value.lifecycleSources)===canonicalJson([...value.lifecycleSources].sort((a,b)=>(a.path as string).localeCompare(b.path as string,"en"))),"Lifecycle membership must be sorted.");}
  const inventory=value as unknown as IndexInventory;indexAssert(canonicalJson(inventory.members)===canonicalJson([...inventory.members].sort((a,b)=>a.path.localeCompare(b.path,"en"))),"Inventory membership must be sorted.");return inventory;
}
export const inventoryDigest=(inventory:IndexInventory):string=>digestRecord(requireIndexInventory(inventory));
function decode(bytes:Buffer):string{indexAssert(bytes.length<=INDEX_BOUNDS.targetBytes,"Index exceeds its 128 KiB bound.");const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);indexAssert(!text.includes("\0"),"Index contains NUL.");return text;}
function locate(text:string):{start:number;end:number}|null{
  const tokens=[...text.matchAll(/<!--\s*thoth:learning-index[^\n]*/gi)];if(!tokens.length)return null;
  const start=text.indexOf(INDEX_START),endStart=text.indexOf(INDEX_END);indexAssert(tokens.length===2&&start>=0&&endStart>start,"Malformed or duplicate learning index markers.");
  for(const [at,length] of [[start,INDEX_START.length],[endStart,INDEX_END.length]]){indexAssert(at===0||text[at!-1]==="\n"||at===1&&text[0]==="\ufeff","Index markers must start a complete line.");const end=at!+length!;indexAssert(end===text.length||text[end]==="\n"||text.slice(end,end+2)==="\r\n","Index markers must end a complete line.");}
  return {start,end:endStart+INDEX_END.length};
}
export function indexSection(bytes:Buffer|null):Buffer|null{if(!bytes)return null;const text=decode(bytes),span=locate(text);return span?Buffer.from(text.slice(span.start,span.end)):null;}
const label=(value:string):string=>value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll("|","&#124;").replaceAll("\n"," ");
const link=(path:string):string=>path.split("/").map(part=>part===".."?part:encodeURIComponent(part).replaceAll("(","%28").replaceAll(")","%29")).join("/");
// Preserve the exact original label projection for existing authenticated receipts.
const priorLabel=(role:AgentRole):string=>role==="qa"?"QA":role[0]!.toUpperCase()+role.slice(1);
const currentLabel=(role:AgentRole):string=>Object.hasOwn(ROLE_ALIASES,role)?ROLE_ALIASES[role as keyof typeof ROLE_ALIASES]:priorLabel(role);
export function renderIndexSection(inventory:IndexInventory,key:IndexKey,newline:"\n"|"\r\n"="\n"):Buffer{
  return renderProjection(inventory,key,newline,currentLabel);
}
export function matchesIndexSection(inventory:IndexInventory,key:IndexKey,base64:string):boolean{
  // A whole section must match one generation and newline convention. Never relabel user text.
  for(const label of [currentLabel,priorLabel])for(const nl of ["\n","\r\n"] as const)
    if(renderProjection(inventory,key,nl,label).toString("base64")===base64)return true;
  return false;
}
function renderProjection(inventory:IndexInventory,key:IndexKey,newline:"\n"|"\r\n",roleLabel:typeof priorLabel):Buffer{
  requireIndexInventory(inventory);indexAssert(isIndexKey(key),"Unknown index key.");const members=inventory.members.filter(member=>key==="shared"?member.kind==="decision":member.role===key);
  const lines=[INDEX_START,"## Recorded Learning Navigation","",`Projection: ${inventoryDigest(inventory)}`,"","Navigation only. Use recall for current evidence and applicability; these links do not adopt policy.",""];
  if(key==="shared"){const roles=[...new Set(inventory.members.map(member=>member.role))].sort();lines.push(...roles.map(role=>`- [${roleLabel(role)} Learning](${link(indexPath(role))})`),"");}
  lines.push(`| Record | Decision Key | Scope | Role | Claim Kind | Record Status | Revision Status |${inventory.schemaVersion===2?" Lifecycle Guidance |":""}`,`| --- | --- | --- | --- | --- | --- | --- |${inventory.schemaVersion===2?" --- |":""}`);
  for(const member of members){const path=key==="shared"?member.path:`../../memory/lessons/${member.role}/${member.recordId}.md`;lines.push(`| [${member.recordId}](${link(path)}) | ${label(member.decisionKey)} | <code>${label(member.scopeDirectory)}</code> | ${roleLabel(member.role)} | ${member.kind} | ${member.status} | ${member.lifecycle} |${inventory.schemaVersion===2?` ${(member as IndexMemberV2).effectiveGuidance} |`:""}`);}
  if(!members.length)lines.push("","No recorded entries in this projection.");lines.push(INDEX_END);return Buffer.from(lines.join(newline));
}
export interface IndexProposal {status:"proposed"|"unchanged"|"locally-removed"|"conflict";after:Buffer|null;section:Buffer|null;reason:string}
export function proposeIndex(current:Buffer|null,baseline:IndexBaseline|null,inventory:IndexInventory,key:IndexKey):IndexProposal{
  return projectIndex(current,baseline,inventory,key,currentLabel);
}
/** Only replay an exact previously staged proposal, including any header created with the index. */
export function reconstructIndexProposal(current:Buffer|null,baseline:IndexBaseline|null,inventory:IndexInventory,key:IndexKey,sha256:string):IndexProposal{
  for(const label of [currentLabel,priorLabel]){
    const proposal=projectIndex(current,baseline,inventory,key,label);
    if(proposal.status==="proposed"&&contentOf(proposal.after!).sha256===sha256)return proposal;
  }
  throw new Error("Intent is not the exact permitted section/exterior proposal.");
}
function projectIndex(current:Buffer|null,baseline:IndexBaseline|null,inventory:IndexInventory,key:IndexKey,roleLabel:typeof priorLabel):IndexProposal{
  try{
    const text=current?decode(current):"",span=locate(text),observed=span?Buffer.from(text.slice(span.start,span.end)):null;
    if(baseline?.state==="removed"&&baseline.sectionBase64===""){indexAssert(!observed,"A previously removed section reappeared; review ownership explicitly.");return {status:"locally-removed",after:current,section:null,reason:"A previously owned section was removed; preserve its absence."};}
    if(baseline){const previous=Buffer.from(baseline.sectionBase64,"base64");indexAssert(previous.toString("base64")===baseline.sectionBase64&&indexSection(previous)?.equals(previous),"Invalid section baseline.");if(!observed)return {status:"locally-removed",after:current,section:null,reason:"A previously owned section was removed; preserve its absence."};if(baseline.state==="removed")throw new Error("A previously removed section reappeared; review ownership explicitly.");indexAssert(observed.equals(previous),"Generated section was locally edited.");}
    else indexAssert(!observed,"Existing marker section has no registered ownership baseline.");
    const newline=text.includes("\r\n")?"\r\n":"\n",section=renderProjection(inventory,key,newline,roleLabel);
    if(observed?.equals(section))return {status:"unchanged",after:current,section,reason:"Exact owned section already matches."};
    const prefix=current?text:`# ${key==="shared"?"Shared":roleLabel(key)} Learning${newline}`;
    const after=span?Buffer.from(text.slice(0,span.start)+section.toString()+text.slice(span.end)):Buffer.from(prefix+(prefix.length===0||prefix==="\ufeff"?"":prefix.endsWith("\n")?newline:newline+newline)+section.toString()+newline);
    indexAssert(after.length<=INDEX_BOUNDS.targetBytes,"Rendered index exceeds its byte bound.");return {status:"proposed",after,section,reason:"Only the generated navigation section changes."};
  }catch(error){return {status:"conflict",after:current,section:null,reason:(error as Error).message};}
}
