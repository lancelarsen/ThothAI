import {
  briefDigest, requireTaskBrief, requireSpecialistResult, snapshotDigest, COORDINATION_BOUNDS, CoordinationError,
} from "../../contracts/src/coordination.js";

export interface CoordinationIssue { code:string; dispatchId:string|null; detail:string }
export interface CurrentFile { path:string; sha256:string|null }
export interface CoordinationAssessment {
  status:"ready-for-coordinator-review"|"needs-work"|"blocked";
  briefDigest:string;
  currentSnapshotDigest:string;
  issues:CoordinationIssue[];
  completionProven:false;
}

/** Pure assessment of supplied evidence. The caller must independently observe current files. */
export function assessCoordination(rawBrief:unknown, rawResults:unknown[], currentFiles:CurrentFile[]):CoordinationAssessment {
  if(!Array.isArray(rawResults)||rawResults.length>COORDINATION_BOUNDS.dispatches)throw new CoordinationError("coordination-result-bound");
  const brief=requireTaskBrief(rawBrief), digest=briefDigest(brief);
  const results=rawResults.map(requireSpecialistResult);
  const currentSnapshotDigest=snapshotDigest(currentFiles);
  const current=new Map(currentFiles.map(file=>[file.path,file.sha256]));
  const issues:CoordinationIssue[]=[];
  const issue=(code:string,dispatchId:string|null,detail:string)=>issues.push({code,dispatchId,detail});
  let blocked=false;
  const dispatchIds=new Set(brief.dispatches.map(dispatch=>dispatch.dispatchId));
  for(const result of results){
    if(!dispatchIds.has(result.dispatchId))issue("unexpected-result",result.dispatchId,"No dispatch in this brief owns this result.");
    if(result.projectId!==brief.projectId||result.checkoutId!==brief.checkoutId||result.taskId!==brief.taskId||result.briefDigest!==digest)
      issue("result-binding-mismatch",result.dispatchId,"Result does not bind this exact task brief.");
  }
  for(const dispatch of brief.dispatches){
    for(const capabilityId of dispatch.requiredCapabilities){
      const capability=brief.capabilityObservations.find(item=>item.capabilityId===capabilityId);
      if(!capability||capability.availability!=="available"||capability.exercise!=="passed"||!["configured","not-required"].includes(capability.configuration)){
        issue("unproven-capability",dispatch.dispatchId,capabilityId);
        if(capability?.availability==="unavailable")blocked=true;
      }
      for(const evidenceId of capability?.evidenceIds??[]){
        const item=brief.evidence.find(entry=>entry.evidenceId===evidenceId);
        if(!item)issue("missing-capability-evidence",dispatch.dispatchId,capabilityId);
        else if(item.source.kind==="project-file"&&(!current.has(item.source.path)||current.get(item.source.path)!==item.source.sha256))
          issue("stale-capability-evidence",dispatch.dispatchId,item.source.path);
      }
    }
    const matches=results.filter(result=>result.dispatchId===dispatch.dispatchId);
    if(matches.length!==1){issue(matches.length?"ambiguous-attempts":"missing-result",dispatch.dispatchId,"Supply exactly one explicitly selected result; preserve other attempts separately.");continue;}
    const result=matches[0]!;
    if(result.role!==dispatch.role||result.actualMode!==dispatch.mode)issue("execution-mode-mismatch",dispatch.dispatchId,"Reported role or execution mode differs from the assignment.");
    if(result.status!=="completed")issue("incomplete-result",dispatch.dispatchId,"Specialist work is incomplete.");
    if(result.status==="blocked")blocked=true;
    if(result.unresolved.length)issue("unresolved-work",dispatch.dispatchId,"Specialist reports unresolved work.");
    const reviewed=new Map(result.reviewedSnapshot.files.map(file=>[file.path,file.sha256]));
    for(const file of result.reviewedSnapshot.files){
      if(!current.has(file.path)||current.get(file.path)!==file.sha256)issue("stale-reviewed-source",dispatch.dispatchId,file.path);
    }
    for(const path of dispatch.readPaths){
      if(!reviewed.has(path))issue("unproven-read-coverage",dispatch.dispatchId,path);
    }
    for(const authority of brief.authorityRefs){
      if(authority.kind==="project-file"&&(!reviewed.has(authority.path)||reviewed.get(authority.path)!==authority.sha256))
        issue("unproven-authority-coverage",dispatch.dispatchId,authority.path);
    }
    const evidence=new Map(result.evidence.map(item=>[item.evidenceId,item]));
    for(const judgment of result.acceptance){
      if(!dispatch.acceptanceIds.includes(judgment.id))issue("unassigned-result-criterion",dispatch.dispatchId,judgment.id);
    }
    for(const item of result.evidence){
      if(item.source.kind==="project-file"&&(!current.has(item.source.path)||current.get(item.source.path)!==item.source.sha256))
        issue("stale-evidence-source",dispatch.dispatchId,item.source.path);
    }
    for(const finding of result.findings){
      if(finding.severity==="required")issue("required-finding",dispatch.dispatchId,finding.id);
    }
    for(const id of dispatch.acceptanceIds){
      const criterion=brief.acceptance.find(item=>item.id===id);
      if(criterion&&criterion.owner!==dispatch.role)issue("criterion-owner-mismatch",dispatch.dispatchId,id);
      const judgments=result.acceptance.filter(item=>item.id===id);
      if(criterion?.required&&(judgments.length!==1||judgments[0]!.status!=="satisfied"))issue("unsatisfied-criterion",dispatch.dispatchId,id);
      for(const judgment of judgments){
        if(judgment.status==="satisfied"&&(!judgment.evidenceIds.length||judgment.evidenceIds.some(key=>!evidence.has(key))))issue("missing-criterion-evidence",dispatch.dispatchId,id);
        if(judgment.evidenceIds.some(key=>{const item=evidence.get(key);return item?.kind==="execution"&&item.outcome==="failed";}))issue("failed-criterion-evidence",dispatch.dispatchId,id);
      }
    }
    for(const artifact of result.artifacts){
      if(!dispatch.writePaths.some(path=>artifact.path===path||artifact.path.startsWith(path+"/")))issue("out-of-scope-artifact",dispatch.dispatchId,artifact.path);
      if(!current.has(artifact.path)||current.get(artifact.path)!==artifact.afterSha256)issue("stale-artifact",dispatch.dispatchId,artifact.path);
      const ancestors=new Set<string>();
      function collect(id:string):void{for(const prior of brief.dispatches.find(item=>item.dispatchId===id)!.dependsOnDispatchIds){if(!ancestors.has(prior)){ancestors.add(prior);collect(prior);}}}
      collect(dispatch.dispatchId);
      const priorWriters=results.filter(item=>ancestors.has(item.dispatchId)&&item.artifacts.some(prior=>prior.path===artifact.path));
      const preceding=priorWriters.filter(writer=>!priorWriters.some(later=>{
        const seen=new Set<string>();
        function follows(id:string):boolean{if(seen.has(id))return false;seen.add(id);return brief.dispatches.find(item=>item.dispatchId===id)!.dependsOnDispatchIds.some(prior=>prior===writer.dispatchId||follows(prior));}
        return later!==writer&&follows(later.dispatchId);
      }));
      const baseline=brief.snapshot.files.find(file=>file.path===artifact.path);
      const expected=preceding.length===1?preceding[0]!.artifacts.find(prior=>prior.path===artifact.path)!.afterSha256:baseline?.sha256;
      if(preceding.length>1||expected===undefined||artifact.beforeSha256!==expected)issue("artifact-baseline-mismatch",dispatch.dispatchId,artifact.path);
    }
  }
  for(const criterion of brief.acceptance){
    if(criterion.required&&!brief.dispatches.some(dispatch=>dispatch.acceptanceIds.includes(criterion.id)))issue("unassigned-criterion",null,criterion.id);
  }
  return {status:blocked?"blocked":issues.length?"needs-work":"ready-for-coordinator-review",briefDigest:digest,currentSnapshotDigest,issues,completionProven:false};
}
