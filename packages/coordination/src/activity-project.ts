import {canonicalProjectRoot,readArtifact} from "../../filesystem/src/project-files.js";
import {ACTIVITY_BOUNDS,requireActivityRequest,type ActivityFileRef} from "../../contracts/src/activity.js";
import {historyAssert,historyKeys} from "../../contracts/src/history.js";
import {requireTaskBrief,snapshotDigest} from "../../contracts/src/coordination.js";
import {activityFileKey,activityProjectPaths,projectActivity,type ActivityObservedFile} from "./activity.js";

/** Read explicit files only. Source root is an operator-selected export directory, not an archive store adapter. */
export async function readProjectActivity(project:string,requestPath:string,sourceRoot?:string){
  const root=await canonicalProjectRoot(project),sources=sourceRoot===undefined?root:await canonicalProjectRoot(sourceRoot);
  const requestFile=await readArtifact(root,requestPath,{maxBytes:ACTIVITY_BOUNDS.requestBytes});
  historyAssert(requestFile,"Activity request does not exist.");
  const request=requireActivityRequest(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(requestFile.bytes)));
  const selections=[...request.runs.map(run=>run.source),...request.events.map(event=>event.source),...request.relations.map(relation=>relation.source)];
  const observed=new Map<string,ActivityObservedFile>();let total=requestFile.bytes.length;
  async function read(ref:Pick<ActivityFileRef,"root"|"path">,decode=true):Promise<ActivityObservedFile>{
    const key=activityFileKey(ref.root,ref.path),prior=observed.get(key);if(prior)return prior;
    historyAssert(observed.size<ACTIVITY_BOUNDS.files,"Activity source count exceeds bound.");
    const artifact=await readArtifact(ref.root==="project"?root:sources,ref.path,{maxBytes:ACTIVITY_BOUNDS.sourceBytes});
    total+=artifact?.bytes.length??0;historyAssert(total<=ACTIVITY_BOUNDS.totalBytes,"Activity source bytes exceed aggregate bound.");
    const expected=artifact&&selections.some(selected=>activityFileKey(selected.root,selected.path)===key&&selected.sha256===artifact.sha256);
    const file={...ref,sha256:artifact?.sha256??null,text:artifact&&decode&&expected?new TextDecoder("utf-8",{fatal:true}).decode(artifact.bytes):null};observed.set(key,file);return file;
  }
  // Check aliases in each explicit root before source reads.
  for(const selectedRoot of ["project","source"] as const)snapshotDigest([...new Set(selections.filter(ref=>ref.root===selectedRoot).map(ref=>ref.path))].map(path=>({path,sha256:null})));
  for(const ref of selections)await read(ref);
  for(const run of request.runs){
    const file=observed.get(activityFileKey(run.source.root,run.source.path))!;
    if(file.sha256!==run.source.sha256||file.text===null)continue;
    const data:unknown=JSON.parse(file.text);historyKeys(data,["brief","results"]);
    const brief=requireTaskBrief(data.brief);historyAssert(brief.projectId===request.projectId&&brief.taskId===request.taskId,"Activity source task binding differs.");
    historyAssert(Array.isArray(data.results)&&data.results.length<=256,"Activity attempt bound exceeded.");
    const paths=activityProjectPaths(brief,data.results);snapshotDigest(paths.map(path=>({path,sha256:null})));
    for(const path of paths)await read({root:"project",path},false);
  }
  const report=projectActivity(request,[...observed.values()],new Date().toISOString());
  // Detect movement during this bounded observation; this is not an atomic filesystem snapshot.
  for(const file of observed.values()){
    const after=await readArtifact(file.root==="project"?root:sources,file.path,{maxBytes:ACTIVITY_BOUNDS.sourceBytes});
    historyAssert((after?.sha256??null)===file.sha256,"Activity source changed during observation.");
  }
  historyAssert((await readArtifact(root,requestPath,{maxBytes:ACTIVITY_BOUNDS.requestBytes}))?.sha256===requestFile.sha256,"Activity request changed during observation.");
  return report;
}
