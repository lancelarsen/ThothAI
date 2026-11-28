import { basename, dirname, isAbsolute, join, posix } from "node:path";
import { BASELINE_BOUNDS, WRITING_CAPABILITY, parseBaselineProfile, parseBaselineResolution, parsePortableBaselineSelection, writingAssetDigest, type BaselineProfileV1, type BaselineResolutionV1, type BaselineSelection, type PortableBaselineSelection } from "../../contracts/src/baseline.js";
import { canonicalJson, digestRecord } from "../../contracts/src/reconciliation.js";
import type { SetupProposalV1 } from "../../contracts/src/setup.js";
import type { InstallationState } from "../../contracts/src/installation.js";
import { canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";

export interface WritingCatalogEntry {name:string;path:string;enabled:boolean;scope:string}
export interface WritingReviewContext {
  profile:BaselineProfileV1;proposal:SetupProposalV1;
  packagedFiles:{path:string;content:{sha256:string}}[];
  previous:PortableBaselineSelection|null;
}
const fallbackFiles=["skills/thoth-humanize/SKILL.md","skills/thoth-humanize/LICENSE.txt"];
const limitations=["Compatibility is an assistant-reviewed assertion about pinned source and declared resources, not machine-proven semantic equivalence.","Resource coverage is declaration-limited; source inspection does not execute scripts or discover every runtime dependency.","Catalog discovery, inspected files, managed installation and actual skill exercise remain separate. No model turn is exercised by this review."];

function localMarkdownReferences(text:string):{path:string;literal:boolean}[]{
  const links=[...text.matchAll(/\]\(([^)\r\n]+)\)/gu)].map(match=>({path:match[1]!.trim().replace(/^<|>$/gu,"").split("#")[0]!,literal:false}));
  // Skills commonly name required mode files in literal code spans rather than
  // links. Cover those obvious paths without interpreting commands or scripts.
  const literals=[...text.matchAll(/`([^`\r\n]+)`/gu)].map(match=>match[1]!).filter(value=>/^(?:\.{1,2}\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.md(?:#[A-Za-z0-9_.-]+)?$/u.test(value)).map(value=>({path:value.split("#")[0]!,literal:true}));
  return [...links,...literals].filter(value=>value.path&&!/^[a-z][a-z0-9+.-]*:/iu.test(value.path));
}

/** Inspect only the catalog-selected source and explicitly declared companions. */
export async function resolveWritingBaseline(context:WritingReviewContext,catalog:WritingCatalogEntry[]|null,installation:InstallationState|undefined):Promise<BaselineResolutionV1>{
  const serialized=canonicalJson({context,catalog,...(installation?{installation}:{})});
  if(Buffer.byteLength(serialized)>8*1024*1024)throw new TypeError("Writing review input exceeds 8 MiB.");
  const snapshot=JSON.parse(serialized) as {context:WritingReviewContext;catalog:WritingCatalogEntry[]|null;installation?:InstallationState};
  context=snapshot.context;catalog=snapshot.catalog;installation=snapshot.installation;
  const profile=parseBaselineProfile(context.profile),issues:string[]=[];
  const observations:BaselineResolutionV1["observations"]={catalog:catalog?"observed":"unknown",files:"not-inspected",installation:"not-established",availability:"unknown",exercise:"not-run"};
  let selected:BaselineSelection|null=null;
  const finish=():BaselineResolutionV1=>{if(issues.length)observations.availability="unknown";return parseBaselineResolution({schemaVersion:1,capabilityId:WRITING_CAPABILITY,profile,status:issues.length?"needs-review":selected?.kind==="existing"?"reused":"proposed-packaged",selection:issues.length?null:selected,observations,issues,limitations});};
  if(!catalog){issues.push("Writing baseline needs a current complete skill catalog.");return finish();}
  const declared=context.proposal.bindings.filter(binding=>binding.capabilityId===WRITING_CAPABILITY&&binding.provider!==null);
  if(profile.writing.selection==="reuse"){
    const choice=profile.writing;
    selected={kind:"existing",providerId:choice.providerId,source:choice.source,entrypointSha256:choice.review.entrypointSha256,resources:choice.review.resources};
  }else if(profile.writing.selection==="default"&&context.previous){
    const previous=parsePortableBaselineSelection(context.previous);
    if(previous.kind==="packaged")selected=previous;
    else {
      const matches=catalog.filter(item=>item.name===previous.source.name&&item.scope===previous.source.scope);
      if(matches.length!==1||!matches[0]!.enabled)issues.push("Previously selected writing provider is missing, disabled, or ambiguous; its selection cannot silently switch to fallback.");
      else selected={...previous,source:{...previous.source,path:matches[0]!.path}};
    }
  }
  if(declared.some(binding=>selected?.kind!=="existing"||binding.provider!.id!==selected.providerId))issues.push("An existing writing capability binding requires an explicit compatible reuse review; it cannot be silently replaced.");
  if(context.proposal.workflows.some(workflow=>workflow.action===WRITING_CAPABILITY&&workflow.providerId!==null&&(selected?.kind!=="existing"||workflow.providerId!==selected.providerId)))issues.push("An existing writing workflow owner conflicts with this baseline selection.");
  if(!selected&&profile.writing.selection==="default"){
    const candidates=catalog.filter(entry=>/humaniz(?:e|er|ed|ing)?/iu.test(entry.name)&&!(entry.name==="thoth-humanize"&&installation?.artifacts.some(file=>file.path===".agents/skills/thoth-humanize/SKILL.md"&&file.ownership==="managed")));
    if(candidates.length)issues.push(`Existing humanized-writing candidates need an explicit source/resource compatibility review before selection: ${[...new Set(candidates.map(item=>item.name))].slice(0,16).join(", ")}. Catalog names alone do not establish equivalence.`);
  }
  if(issues.length)return finish();
  if(selected?.kind==="existing"){
    const source=selected.source;
    const matching=catalog.filter(entry=>entry.name===source.name&&entry.path===source.path&&entry.scope===source.scope);
    if(matching.length!==1||!matching[0]!.enabled||catalog.some(entry=>entry.name===source.name&&entry!==matching[0])){issues.push("The reused writing source is missing, disabled, or ambiguous in the current catalog.");return finish();}
    try{
      if(!isAbsolute(source.path)||basename(source.path)!=="SKILL.md")throw new Error("Unsupported entrypoint.");
      const root=await canonicalProjectRoot(dirname(source.path));
      if(join(root,"SKILL.md")!==source.path)throw new Error("Noncanonical entrypoint.");
      let total=0;const declaredPaths=new Set(["SKILL.md",...selected.resources.map(item=>item.path)]);
      for(const item of [{path:"SKILL.md",sha256:selected.entrypointSha256},...selected.resources]){
        const file=await readArtifact(root,item.path,{maxBytes:BASELINE_BOUNDS.fileBytes});
        if(!file||file.sha256!==item.sha256)throw new Error("Missing or changed resource.");
        const decoded=new TextDecoder("utf-8",{fatal:true}).decode(file.bytes);if(decoded.includes("\0"))throw new Error("Unsupported resource encoding.");
        if(item.path.toLowerCase().endsWith(".md"))for(const target of localMarkdownReferences(decoded)){
          const linked=posix.normalize(posix.join(posix.dirname(item.path),target.path));
          if(!declaredPaths.has(linked)&&!(target.literal&&declaredPaths.has(target.path)))throw new Error("A local Markdown resource is outside the declared closure.");
        }
        total+=file.sizeBytes;if(total>BASELINE_BOUNDS.totalBytes)throw new Error("Resource bound exceeded.");
      }
      observations.files="matched";observations.availability="available";
      const expectedHash=selected.entrypointSha256;
      if(installation?.artifacts.some(file=>file.ownership==="managed"&&join(installation.canonicalProjectRoot,file.path)===source.path&&file.baseline?.sha256===expectedHash))observations.installation="observed-owned";
    }catch{issues.push("Reused writing entrypoint or declared resources are missing, changed, unsafe, unreadable, or outside supported bounds.");}
  }else{
    if(!fallbackFiles.every(path=>context.packagedFiles.some(file=>file.path===path)))issues.push("The writing fallback package is missing its entrypoint or license resource.");
    const collisions=catalog.filter(entry=>entry.name==="thoth-humanize");
    for(const entry of collisions){
      const expected=installation?.artifacts.find(file=>file.path===".agents/skills/thoth-humanize/SKILL.md"&&file.ownership==="managed");
      if(!entry.enabled||!expected||entry.path!==join(installation!.canonicalProjectRoot,expected.path))issues.push("The selected writing fallback name conflicts with an existing or disabled catalog entry.");
    }
    selected={kind:"packaged",assetId:"thoth-humanize",sourceDigest:writingAssetDigest(context.packagedFiles)};
    if(context.previous?.kind==="packaged"&&context.previous.sourceDigest!==selected.sourceDigest)issues.push("Previously selected writing fallback source changed; explicit core update is required.");
    observations.files=issues.length?"not-inspected":"matched";observations.availability="proposed";
    const owned=fallbackFiles.filter(path=>installation?.artifacts.some(file=>file.path===`.agents/${path}`&&file.ownership==="managed"));
    if(owned.length){
      try{
        if(owned.length!==fallbackFiles.length)throw new Error("Incomplete fallback ownership.");
        for(const path of fallbackFiles){
          const source=context.packagedFiles.find(file=>file.path===path),baseline=installation!.artifacts.find(file=>file.path===`.agents/${path}`)!.baseline;
          const local=await readArtifact(installation!.canonicalProjectRoot,`.agents/${path}`,{maxBytes:BASELINE_BOUNDS.fileBytes});
          if(!source||baseline?.sha256!==source.content.sha256||local?.sha256!==source.content.sha256)throw new Error("Fallback drift.");
        }
        observations.installation="observed-owned";
      }catch{issues.push("Installed writing fallback entrypoint or license differs from its pinned source, is missing, or is unsafe; review the local adaptation before use.");observations.files="not-inspected";}
    }
  }
  return finish();
}

/** Recover only privately installed, digest-validated configuration, never local manifest text. */
export function previousWritingSelection(installation:InstallationState):PortableBaselineSelection|null {
  const owned=installation.artifacts.find(item=>item.path===".thoth/render-manifest.json"&&item.ownership==="managed"&&item.baseline!==null);
  if(!owned)return null;
  const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.from(owned.baseline!.contentBase64,"base64"))) as Record<string,unknown>;
  if(value.schemaVersion!==5)return null;
  const {configurationDigest,...configuration}=value;
  if(configurationDigest!==digestRecord(configuration)||value.projectId!==installation.projectId||value.projectRoot!==installation.canonicalProjectRoot)throw new TypeError("Installed writing configuration is invalid.");
  const baseline=value.baseline as Record<string,unknown>;
  if(!baseline||Object.keys(baseline).sort().join(",")!=="capabilityId,profile,schemaVersion,selection"||baseline.schemaVersion!==1||baseline.capabilityId!==WRITING_CAPABILITY||digestRecord(baseline.profile)!==digestRecord({schemaVersion:1,profile:"thoth-defaults",revision:1}))throw new TypeError("Unsupported installed writing baseline.");
  return parsePortableBaselineSelection(baseline.selection);
}
