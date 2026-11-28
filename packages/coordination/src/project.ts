import {canonicalProjectRoot,readArtifact} from "../../filesystem/src/project-files.js";
import {COORDINATION_BOUNDS,requireTaskBrief,requireSpecialistResult,snapshotDigest} from "../../contracts/src/coordination.js";
import {assessCoordination,type CurrentFile} from "./index.js";

/** Observe only explicitly referenced files. No execution, writes, or whole-tree coverage claim. */
export async function assessProjectCoordination(project:string,rawBrief:unknown,rawResults:unknown[]){
  if(!Array.isArray(rawResults)||rawResults.length>COORDINATION_BOUNDS.dispatches)throw new Error("coordination-result-bound");
  const brief=requireTaskBrief(rawBrief),results=rawResults.map(requireSpecialistResult);
  const paths=new Set<string>();
  for(const file of brief.snapshot.files)paths.add(file.path);
  for(const ref of brief.authorityRefs)if(ref.kind==="project-file")paths.add(ref.path);
  for(const item of brief.evidence)if(item.source.kind==="project-file")paths.add(item.source.path);
  for(const result of results){
    for(const file of result.reviewedSnapshot.files)paths.add(file.path);
    for(const artifact of result.artifacts)paths.add(artifact.path);
    for(const item of result.evidence)if(item.source.kind==="project-file")paths.add(item.source.path);
  }
  if(paths.size>COORDINATION_BOUNDS.files)throw new Error("coordination-file-bound");
  // Validate the combined set before I/O, including cross-record case aliases.
  snapshotDigest([...paths].map(path=>({path,sha256:null})));
  const root=await canonicalProjectRoot(project);
  async function observe():Promise<CurrentFile[]>{
    const files:CurrentFile[]=[];
    for(const path of [...paths].sort()){
      const artifact=await readArtifact(root,path);
      files.push({path,sha256:artifact?.sha256??null});
    }
    return files;
  }
  const first=await observe(),second=await observe();
  if(snapshotDigest(first)!==snapshotDigest(second))throw new Error("coordination-source-changed-during-observation");
  return {...assessCoordination(brief,results,second),observation:{kind:"bounded-project-file-read" as const,files:second,atomicSnapshot:false as const}};
}
