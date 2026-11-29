import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";
import { digestRecord } from "../../contracts/src/reconciliation.js";
import { SUPPORTED_CODEX_REVIEW_RUNTIME, type CodexReviewTransport } from "./host-review.js";
import { ReviewProtocol } from "./review-protocol.js";
import { settleCodexSkillCatalog, type CatalogReadinessObservation } from "./catalog-readiness.js";
import { hostEnvironmentKey, supportedCodexPlatform, verifyCodexRuntime } from "./runtime-policy.js";

export interface CodexReviewLaunch {executable:string;projectRoot:string;codexHome:string}
export interface OpenCodexReviewTransport extends CodexReviewTransport {projectRoot:string;catalogReadiness?:Readonly<CatalogReadinessObservation>;limitations:readonly string[];close():Promise<void>}
function within(parent:string,child:string):boolean{const path=relative(parent,child);return path===""||!isAbsolute(path)&&path!==".."&&!path.startsWith(`..${sep}`);}

/** A standalone review has no originating shell tool call. Keep material host
 * configuration, but remove the pinned host's per-call correlation identifier
 * from both the actual child environment and its freshness fingerprint. */
export function reviewChildEnvironment(inherited:NodeJS.ProcessEnv):NodeJS.ProcessEnv{
  const environment={...inherited};
  for(const key of Object.keys(environment))if(hostEnvironmentKey(key)==="CODEX_TOOL_CALL_ID")delete environment[key];
  return environment;
}

/** Launch the explicitly selected, known helper host. It does not download a
 * binary, grant project trust, override catalog configuration, or start a turn.
 * Ordinary host startup can still initialize host storage and integrations. */
export async function openCodexReviewTransport(input:CodexReviewLaunch):Promise<OpenCodexReviewTransport>{
  const options={...input},env=reviewChildEnvironment(process.env);
  if(!supportedCodexPlatform())throw new Error("Codex review launch requires Windows, macOS, or Linux on x64 or ARM64.");
  if(!options.executable||!isAbsolute(options.executable))throw new TypeError("Select an explicit absolute Codex executable.");
  const projectRoot=await canonicalProjectRoot(options.projectRoot),codexHome=await canonicalProjectRoot(options.codexHome);
  for(const [key,value] of Object.entries(env))if(value&&(hostEnvironmentKey(key)==="CODEX_EXEC_SERVER_URL"||hostEnvironmentKey(key).startsWith("CODEX_EXEC_SERVER_NOISE")))throw new Error("Remote or custom execution environments are unsupported for local Codex review.");
  try{await lstat(join(codexHome,"environments.toml"));throw new Error("A configured execution environment requires a separate review policy.");}
  catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
  const binaryRoot=await canonicalProjectRoot(dirname(options.executable)),executable=join(binaryRoot,basename(options.executable));
  if(within(projectRoot,executable)||within(projectRoot,codexHome)||within(codexHome,projectRoot))throw new Error("Select a Codex executable outside the target and a separate host home.");
  const file=await readArtifact(binaryRoot,basename(executable),{maxBytes:512*1024*1024});
  if(!file)throw new Error("The selected Codex executable is not the supported verified build.");
  await verifyCodexRuntime(executable,file.sha256,env);
  const args=["app-server","--strict-config","--stdio"];
  // Match each OS's environment naming while selecting this child's home.
  for(const key of Object.keys(env))if(["CODEX_HOME","CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED"].includes(hostEnvironmentKey(key)))delete env[key];
  env.CODEX_HOME=codexHome;
  // Pinned-build internal control: disable inherited remote-control startup in
  // this child only, without changing the user's persistent remote preference.
  env.CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED="1";
  const launchDigest=digestRecord({executable,args,cwd:projectRoot,environmentDigest:digestRecord(env)});
  const protocol=new ReviewProtocol(spawn(executable,args,{cwd:projectRoot,env,shell:false,windowsHide:true,stdio:["pipe","pipe","pipe"]}));
  try{
    const handshake=await protocol.request("initialize",{clientInfo:{name:"thoth_setup",version:"0.1.0"},capabilities:{experimentalApi:true,explicitGatewayOauth:true}});
    if(!handshake||typeof handshake!=="object"||Array.isArray(handshake)||!("codexHome" in handshake)||typeof handshake.codexHome!=="string"||await canonicalProjectRoot(handshake.codexHome)!==codexHome)throw new Error("Codex handshake did not confirm the selected home.");
    protocol.initialized();protocol.assertAlive();
    const catalogReadiness=await settleCodexSkillCatalog(protocol,projectRoot);
    protocol.assertAlive();
    const identity=Object.freeze({instanceId:randomUUID(),version:SUPPORTED_CODEX_REVIEW_RUNTIME.version,executableSha256:file.sha256,launchDigest,codexHome,launchMode:"standard-stdio" as const,scope:"selected-app-server" as const});
    return Object.freeze({identity,projectRoot,catalogReadiness,limitations:Object.freeze([
      "This is a selected standalone app-server, not the current Desktop session. Normal host startup can write host storage and initialize configured integrations.",
      "The client sends only initialization, configuration reads, and skill listing. It does not grant trust, request login, start model turns, or change persistent configuration.",
      "Remote-control startup is disabled only in this child using the pinned build's internal environment control; other host versions require a new compatibility review.",
      "Startup skill sampling observed a bounded stable interval, not catalog completeness or plugin readiness. Timing and sample counts are diagnostic only; the final host freshness check remains required.",
      "Executable bytes are checked before launch; this is not an atomic executable lease or publisher/loaded-memory attestation."
    ]),request(method:"config/read"|"skills/list",params:Record<string,unknown>):Promise<unknown>{
      const expected=method==="config/read"?{cwd:projectRoot,includeLayers:true}:method==="skills/list"?{cwds:[projectRoot],forceReload:true}:null;
      if(expected===null||digestRecord(params)!==digestRecord(expected))throw new TypeError("Review queries must use the selected project and fixed read-only parameters.");
      return protocol.request(method,expected);
    },close:()=>protocol.close()});
  }catch(error){
    try{await protocol.close();}
    catch(cleanup){throw new AggregateError([error,cleanup],"Codex review failed and connection cleanup reported a failure.");}
    throw error;
  }
}
