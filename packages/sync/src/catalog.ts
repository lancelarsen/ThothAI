import { fileURLToPath } from "node:url";
import { catalogAsset, parseReleaseCatalog, SYNC_FORMATS, syncCheck, type ReleaseCatalog, type ReleaseModule } from "../../contracts/src/sync.js";
import { canonicalProjectRoot, readArtifact } from "../../filesystem/src/project-files.js";
import { digestRecord } from "../../contracts/src/reconciliation.js";
import type { CanonicalBundle } from "../../render/src/index.js";

/** Maintainer generation only. Runtime consumes the fixed measured catalog. */
export function createReleaseCatalog(bundle:CanonicalBundle,schemaVersion:1|2|3=3):ReleaseCatalog {
  const modules=new Map<string,ReleaseModule>();
  for(const mapping of [...bundle.files.map(file=>catalogAsset(file.path)),...['helper-pin','render-manifest','routing'].map(id=>catalogAsset(null,id))]){
    let mod=modules.get(mapping.moduleId);
    if(!mod){mod={id:mapping.moduleId,version:bundle.version,required:mapping.moduleId==='core',dependencies:mapping.moduleId==='core'?[]:['core'],assets:[]};modules.set(mod.id,mod);}
    mod.assets.push(mapping.asset);
  }
  return parseReleaseCatalog({schemaVersion,recordType:'thoth-release-catalog',release:{packageName:bundle.packageName,version:bundle.version,canonicalBundleDigest:bundle.digest},compatibility:{sourceManifests:schemaVersion===1?[4,5]:schemaVersion===2?[4,5,6]:[4,5,6,7],migrations:schemaVersion===1?['codex-manifest-4-5-v1']:schemaVersion===2?['codex-manifest-4-5-6-v2']:['codex-manifest-4-5-6-7-v3'],formats:SYNC_FORMATS},modules:[...modules.values()].sort((a,b)=>a.id.localeCompare(b.id)).map(mod=>({...mod,assets:mod.assets.sort((a,b)=>a.id.localeCompare(b.id))}))});
}
export async function loadReleaseCatalog(bundle:CanonicalBundle):Promise<ReleaseCatalog> {
  const root=await canonicalProjectRoot(fileURLToPath(new URL('../../../../',import.meta.url)));
  const file=await readArtifact(root,'release/catalog.json');
  if(!file)throw new TypeError('The selected helper has no packaged release catalog.');
  let input:unknown;try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(file.bytes));}catch{throw new TypeError('The packaged release catalog is not valid JSON.');}
  const catalog=parseReleaseCatalog(input);
  return validateCatalogBundle(catalog,bundle);
}
/** Support resources remain measured even when a release stops emitting one. */
export function validateCatalogBundle(input:unknown,bundle:CanonicalBundle):ReleaseCatalog {
  const catalog=parseReleaseCatalog(input),complete=createReleaseCatalog(bundle,catalog.schemaVersion);
  syncCheck(digestRecord(catalog.release)===digestRecord(complete.release)&&digestRecord(catalog.compatibility)===digestRecord(complete.compatibility),'Release catalog identity or compatibility differs from its measured package.');
  syncCheck(catalog.modules.length===complete.modules.length,'Release must retain the known module descriptors.');
  for(const mod of catalog.modules){
    const expected=complete.modules.find(item=>item.id===mod.id);syncCheck(expected&&mod.version===expected.version&&mod.required===expected.required&&digestRecord(mod.dependencies)===digestRecord(expected.dependencies),'Release module descriptor differs from its supported definition.');
    for(const asset of mod.assets)syncCheck(expected.assets.some(item=>digestRecord(item)===digestRecord(asset)),'Release emission names an unmeasured or unsupported resource.');
  }
  return catalog;
}
