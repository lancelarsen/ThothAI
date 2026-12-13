import {nativeGitContext,verifyNativeExecutable} from "../../filesystem/src/launch-context.js";
import { spawn } from "node:child_process";
import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { validateProjectRelativePath } from "../../contracts/src/index.js";
import { type DiscoveryGitV1 } from "../../contracts/src/discovery.js";

const limits=["Status excludes global/system Git configuration, executable filters, file-monitor hooks, and submodule inspection.","Excluded/private paths are not listed; dirty state can still reflect changes there.","Custom filter normalization may make this status differ from an ordinary configured Git status."];
const initial=():DiscoveryGitV1=>({status:"unavailable",scope:"selected-project",repositoryRoot:null,branch:null,head:null,dirty:null,entries:[],truncated:false,reason:null,limitations:[...limits]});
const unavailable=(reason:string):DiscoveryGitV1=>({...initial(),reason});
function contained(root:string,path:string):boolean {const r=relative(root,path);return r===""||(!isAbsolute(r)&&r!==".."&&!r.startsWith(`..${sep}`));}
async function executable(root:string):Promise<string|null> {
  const selected=nativeGitContext();if(selected){await verifyNativeExecutable(selected);return selected.executable;}
  // Do not let Windows' current-directory executable lookup select project code.
  const value=Object.entries(process.env).find(([name])=>name.toUpperCase()==="PATH")?.[1]??"";
  for(const entry of value.split(delimiter)) {
    const dir=entry.replace(/^"|"$/g,"");if(!isAbsolute(dir))continue;
    try {const path=await realpath(join(dir,process.platform==="win32"?"git.exe":"git"));if(contained(root,path))continue;if(!(await stat(path)).isFile())continue;await access(path,constants.X_OK);return path;}catch{/* Try the next trusted PATH entry. */}
  }
  return null;
}
interface Result {code:number|null;out:Buffer;err:string;failure:string|null}
async function run(exe:string,root:string,args:string[]):Promise<Result> {
  const selected=nativeGitContext();if(selected){await verifyNativeExecutable(selected);if(exe!==selected.executable)throw new Error("Explicit Git selection differs.");}
  const env={...process.env};for(const key of Object.keys(env))if(key.toUpperCase().startsWith("GIT_"))delete env[key];
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform==="win32"?"NUL":"/dev/null",GIT_CONFIG_COUNT:"0",GIT_ATTR_NOSYSTEM:"1",GIT_OPTIONAL_LOCKS:"0",GIT_TERMINAL_PROMPT:"0",GIT_NO_LAZY_FETCH:"1",LC_ALL:"C",LANG:"C"});
  return new Promise(resolve=>{
    const child=spawn(exe,["--no-pager","--no-optional-locks","-c","core.fsmonitor=false","-c","core.untrackedCache=false",...args],{cwd:root,shell:false,windowsHide:true,env,stdio:["ignore","pipe","pipe"]});
    const chunks:Buffer[]=[];let size=0,err="",failure:string|null=null;
    const stop=(reason:string)=>{failure??=reason;child.kill();};
    const timer=setTimeout(()=>stop("Git inspection exceeded its 10-second bound."),10000);
    child.stdout.on("data",(value:Buffer)=>{size+=value.length;if(size>1024*1024)stop("Git inspection exceeded its output bound.");else chunks.push(value);});
    child.stderr.on("data",(value:Buffer)=>{if(err.length+value.length>65536)stop("Git diagnostics exceeded their bound.");else err+=value.toString();});
    child.once("error",()=>{failure="Git could not be started.";});
    child.once("close",code=>{clearTimeout(timer);resolve({code,out:Buffer.concat(chunks),err,failure});});
  });
}
/** Only fixed Git plumbing, never status/diff or project filters. No private paths leave this check. */
export async function inspectLocalGitProtection(root:string):Promise<"not-repository"|"tracked"|"ignored"|"exposed"|"unavailable"> {
  try {
    const exe=await executable(root);
    if(!exe||contained(root,exe))return "unavailable";
    const top=await run(exe,root,["rev-parse","--show-toplevel"]);
    if(top.failure)return "unavailable";
    if(top.code!==0)return /^fatal: not a git repository \(or any of the parent directories\): \.git\s*$/.test(top.err)?"not-repository":"unavailable";
    if(!contained(await realpath(top.out.toString("utf8").trim()),root))return "unavailable";
    const index=await run(exe,root,["ls-files","--cached","-z","--",":(icase,literal).thoth/local"]);
    if(index.failure||index.code!==0)return "unavailable";
    if(index.out.length)return "tracked";
    const ignored=await run(exe,root,["check-ignore","--no-index","--quiet","--",".thoth/local/storage.json"]);
    if(ignored.failure||ignored.err)return "unavailable";
    return ignored.code===0?"ignored":ignored.code===1?"exposed":"unavailable";
  } catch {return "unavailable";}
}
export async function inspectGit(root:string,include:(path:string)=>boolean):Promise<DiscoveryGitV1> {
  const result=initial(),exe=await executable(root);
  if(!exe){result.reason="No Git executable outside the selected project was available on PATH.";return result;}
  const top=await run(exe,root,["rev-parse","--show-toplevel"]);
  if(top.failure||top.code!==0){result.status=!top.failure&&/not a git repository/i.test(top.err)?"not-repository":"unavailable";result.reason=result.status==="not-repository"?"The selected directory is not a Git worktree.":top.failure??"Git worktree metadata could not be inspected.";return result;}
  try {
    result.repositoryRoot=await realpath(top.out.toString("utf8").trim());
    if(!contained(result.repositoryRoot,root))throw new Error();
  }catch{return unavailable("Git reported an incompatible repository boundary.");}
  // Status may otherwise execute clean/process filters while checking changed files.
  const config=await run(exe,root,["config","--null","--name-only","--get-regexp","^(filter\\..*\\.(clean|smudge|process|required)|extensions\\.partialclone|remote\\..*\\.promisor)$"]);
  if(config.failure||![0,1].includes(config.code??-1))return unavailable("Git execution-related configuration could not be bounded safely.");
  const keys=config.out.toString("utf8").split("\0").filter(Boolean);
  if(keys.some(key=>!key.startsWith("filter.")))return unavailable("Partial-clone metadata requires separate inspection; discovery will not trigger lazy fetching.");
  const drivers=[...new Set(keys.map(key=>key.slice(0,key.lastIndexOf("."))))];
  if(drivers.length>64||drivers.some(key=>key.length>256||!/^filter\.[^\x00-\x1f\x7f=]+$/.test(key)))return unavailable("Git filter configuration exceeds the supported inspection form.");
  const overrides=drivers.flatMap(key=>["-c",`${key}.clean=`,"-c",`${key}.smudge=`,"-c",`${key}.process=`,"-c",`${key}.required=false`]);
  const status=await run(exe,root,[...overrides,"status","--porcelain=v1","-z","--untracked-files=all","--ignore-submodules=all","--no-renames","--","."]);
  if(status.failure||status.code!==0)return unavailable(status.failure??"Git status could not be inspected without project filters.");
  const prefix=relative(result.repositoryRoot,root).split(sep).join("/");
  const records=status.out.toString("utf8").split("\0").filter(Boolean);result.dirty=records.length>0;
  for(const record of records) {
    if(!/^[ MADRCU?!]{2} /.test(record))return unavailable("Git returned an unsupported status record.");
    const repoPath=record.slice(3),path=prefix?repoPath.startsWith(`${prefix}/`)?repoPath.slice(prefix.length+1):"":repoPath;
    if(!validateProjectRelativePath(path).valid){result.truncated=true;continue;}
    if(!include(path))continue;
    if(result.entries.length>=512){result.truncated=true;continue;}
    result.entries.push({path,indexStatus:record[0]!,worktreeStatus:record[1]!,originalPath:null});
  }
  const branch=await run(exe,root,["symbolic-ref","--quiet","--short","HEAD"]),head=await run(exe,root,["rev-parse","--verify","HEAD"]);
  if(branch.code===0&&!branch.failure){const value=branch.out.toString("utf8").trim();if(value.length<=256&&!/[\x00-\x1f\x7f]/.test(value))result.branch=value;}
  if(head.code===0&&!head.failure){const value=head.out.toString("utf8").trim();if(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))result.head=value;}
  result.status="observed";result.reason=result.truncated?"Some Git paths exceeded the bounded or portable report scope.":null;
  return result;
}
