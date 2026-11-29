import {briefDigest,requireTaskBrief,requireSpecialistResult,type TaskBriefV1} from "../../contracts/src/coordination.js";
import {historyAssert,historyKeys} from "../../contracts/src/history.js";
import {ACTIVITY_BOUNDS,requireActivityRequest,selectActivityValue,type ActivityFileRef,type ActivityReport,type ActivitySource,type ActivityEntry} from "../../contracts/src/activity.js";
import type {EvidenceReferenceV1} from "../../contracts/src/index.js";

export interface ActivityObservedFile {root:"project"|"source";path:string;sha256:string|null;text:string|null}
export const activityFileKey=(root:string,path:string)=>`${root}:${path}`;
/** A deterministic projection; file observations and the report clock are supplied by the adapter. */
export function projectActivity(rawRequest:unknown,files:ActivityObservedFile[],observedAt:string):ActivityReport {
  const request=requireActivityRequest(rawRequest),byFile=new Map(files.map(file=>[activityFileKey(file.root,file.path),file]));
  const report:ActivityReport={schemaVersion:1,recordType:"activity-report",projectId:request.projectId,taskId:request.taskId,observedAt,completionProven:false,runs:[],entries:[],relations:[],gaps:[...request.gaps],limitations:[
    "Read-only snapshot of explicitly selected sources; capture coverage is incomplete.",
    "Source hashes establish byte agreement, not authenticated authorship, host execution, or archive membership.",
    "Event attribution, representation, occurrence times, and relationships are reported metadata. No native mode activation or task completion is proven.",
    "Unknown times are not inferred from file timestamps. Array order groups records, not execution chronology.",
    "Commit entries are source-backed commit references; Git objects and working-tree inclusion are not independently verified.",
  ]};
  function source(ref:ActivityFileRef,locator:string):ActivitySource {
    const file=byFile.get(activityFileKey(ref.root,ref.path));
    return {...ref,locator,status:file?.sha256===null||!file?"missing":file.sha256===ref.sha256?"matching":"stale"};
  }
  function text(ref:ActivityFileRef,pointer:string|null):string|null {
    const file=byFile.get(activityFileKey(ref.root,ref.path));
    if(!file||file.sha256!==ref.sha256||file.text===null)return null;
    const selected=pointer===null?file.text:selectActivityValue(JSON.parse(file.text),pointer);
    historyAssert(typeof selected==="string"&&selected.length<=256*1024,"Activity event must select bounded text.");return selected;
  }
  const entryIds=new Set<string>();let outputBytes=0;
  function entry(input:ActivityEntry):void {
    historyAssert(!entryIds.has(input.id),"Duplicate activity entry.");historyAssert(entryIds.size<ACTIVITY_BOUNDS.entries,"Activity entry count exceeds bound.");
    outputBytes+=Buffer.byteLength(JSON.stringify(input));historyAssert(outputBytes<=ACTIVITY_BOUNDS.outputBytes,"Activity output exceeds bound.");
    entryIds.add(input.id);report.entries.push(input);report.runs.find(run=>run.id===input.runId)!.entryIds.push(input.id);
  }
  function evidence(runId:string,parentId:string,prefix:string,items:EvidenceReferenceV1[],record:ActivitySource):void {
    for(const item of items){
      const sources:ActivitySource[]=[{...record,locator:`${record.locator}/evidence/${items.indexOf(item)}`}];
      const gaps:string[]=[];
      if(item.source.kind==="project-file"){
        const ref=source({root:"project",path:item.source.path,sha256:item.source.sha256},"");sources.push(ref);
        if(ref.status!=="matching")gaps.push(`Evidence ${ref.status}: ${item.source.path}`);
      }else gaps.push("External or host-event evidence reference is not independently verified.");
      entry({id:`${runId}:evidence:${prefix}:${item.evidenceId}`,runId,parentId,kind:"evidence",role:null,actualMode:null,occurredAt:null,observedAt:item.observedAt,representation:"reported-evidence",text:`${item.summary}\n${JSON.stringify(item.source)}${item.kind==="execution"?`\nReported outcome: ${item.outcome}`:""}`,sources,gaps});
    }
  }
  for(const selected of request.runs){
    const runSource=source(selected.source,""),file=byFile.get(activityFileKey(selected.source.root,selected.source.path));
    const run={id:selected.id,objective:"Source unavailable",mode:"unknown",source:runSource,entryIds:[] as string[]};report.runs.push(run);
    if(runSource.status!=="matching"||file?.text===null||!file){report.gaps.push(`Run ${selected.id}: source ${runSource.status}; no activity inferred.`);continue;}
    const data:unknown=JSON.parse(file.text);historyKeys(data,["brief","results"]);
    const brief=requireTaskBrief(data.brief);historyAssert(brief.projectId===request.projectId&&brief.taskId===request.taskId,"Activity run belongs to another project or task.");
    historyAssert(Array.isArray(data.results)&&data.results.length<=256,"Activity attempt bound exceeded.");
    const results=data.results.map(requireSpecialistResult),digest=briefDigest(brief),attempts=new Set<string>();
    run.objective=brief.objective;run.mode=brief.entry.mode;
    const base={runId:run.id,occurredAt:null,observedAt:null};
    const briefGaps=["Entry procedure is reported; native activation is not proven."];
    for(const file of brief.snapshot.files)if(byFile.get(activityFileKey("project",file.path))?.sha256!==file.sha256)briefGaps.push(`Task baseline has changed or is unavailable: ${file.path}`);
    for(const ref of brief.authorityRefs)if(ref.kind==="project-file"&&byFile.get(activityFileKey("project",ref.path))?.sha256!==ref.sha256)briefGaps.push(`Authority source has changed or is unavailable: ${ref.path}`);
    entry({...base,id:`${run.id}:brief`,parentId:null,kind:"task",role:"coordinator",actualMode:null,representation:"reported-task",text:brief.objective,sources:[{...runSource,locator:"/brief"}],gaps:briefGaps});
    evidence(run.id,`${run.id}:brief`,"brief",brief.evidence,{...runSource,locator:"/brief"});
    for(const dispatch of brief.dispatches){
      const matches=results.filter(result=>result.dispatchId===dispatch.dispatchId);
      entry({...base,id:`${run.id}:dispatch:${dispatch.dispatchId}`,parentId:`${run.id}:brief`,kind:"assignment",role:dispatch.role,actualMode:dispatch.mode,representation:"reported-assignment",text:dispatch.objective,sources:[{...runSource,locator:`/brief/dispatches/${brief.dispatches.indexOf(dispatch)}`}],gaps:["Start time unknown; assignment does not prove execution.",...(!matches.length?["Result not captured."]:[])]});
    }
    for(const [index,result] of results.entries()){
      const dispatch=brief.dispatches.find(item=>item.dispatchId===result.dispatchId);
      historyAssert(result.projectId===brief.projectId&&result.checkoutId===brief.checkoutId&&result.taskId===brief.taskId&&result.briefDigest===digest&&dispatch&&dispatch.role===result.role&&dispatch.mode===result.actualMode,"Activity result does not match its exact brief, dispatch, role, and mode.");
      historyAssert(!attempts.has(result.attemptId),"Duplicate activity attempt.");attempts.add(result.attemptId);
      const record={...runSource,locator:`/results/${index}`},id=`${run.id}:attempt:${result.attemptId}`;
      const gaps=[...result.unresolved,"Completion time unknown; this is a reported specialist result."];
      for(const judgment of result.acceptance)if(judgment.status!=="satisfied")gaps.push(`Acceptance ${judgment.id}: ${judgment.status}.`);
      for(const criterion of brief.acceptance)if(criterion.required&&dispatch.acceptanceIds.includes(criterion.id)&&!result.acceptance.some(judgment=>judgment.id===criterion.id))gaps.push(`Required acceptance ${criterion.id}: no judgment recorded.`);
      gaps.push(`Next action: ${result.nextAction}`);
      for(const reviewed of result.reviewedSnapshot.files){const observed=byFile.get(activityFileKey("project",reviewed.path));if(!observed||observed.sha256!==reviewed.sha256)gaps.push(`Reviewed source has changed or is unavailable: ${reviewed.path}`);}
      entry({...base,id,parentId:`${run.id}:dispatch:${result.dispatchId}`,kind:"result",role:result.role,actualMode:result.actualMode,representation:"reported-specialist-result",text:result.summary,sources:[record],gaps:[`Reported status: ${result.status}`,...gaps]});
      evidence(run.id,id,result.attemptId,result.evidence,record);
      for(const finding of result.findings)entry({...base,id:`${run.id}:finding:${result.attemptId}:${finding.id}`,parentId:id,kind:"finding",role:result.role,actualMode:result.actualMode,representation:"reported-finding",text:finding.summary,sources:[{...record,locator:`${record.locator}/findings/${result.findings.indexOf(finding)}`},...finding.evidenceIds.map(eid=>({...record,locator:`${record.locator}/evidence/${result.evidence.findIndex(item=>item.evidenceId===eid)}`}))],gaps:[`${finding.severity} finding retained; resolution is not inferred from later results.`]});
      for(const artifact of result.artifacts)entry({...base,id:`${run.id}:artifact:${result.attemptId}:${result.artifacts.indexOf(artifact)}`,parentId:id,kind:"change",role:result.role,actualMode:result.actualMode,representation:"reported-artifact",text:`${artifact.path}\nBefore: ${artifact.beforeSha256??"Absent"}\nAfter: ${artifact.afterSha256??"Absent"}`,sources:[{...record,locator:`${record.locator}/artifacts/${result.artifacts.indexOf(artifact)}`}],gaps:byFile.get(activityFileKey("project",artifact.path))?.sha256!==artifact.afterSha256?[`Artifact has changed or is unavailable: ${artifact.path}`]:[]});
    }
  }
  for(const event of request.events){
    const ref=source(event.source,event.pointer??""),body=text(event.source,event.pointer);
    entry({id:`${event.runId}:event:${event.id}`,runId:event.runId,parentId:report.entries.some(item=>item.id===`${event.runId}:brief`)?`${event.runId}:brief`:null,kind:event.kind,role:event.role,actualMode:event.actualMode,occurredAt:event.occurredAt,observedAt:null,representation:`source-file-selection (${event.representation}; declared)`,text:body??"Selected source unavailable.",sources:[ref],gaps:["Attribution, occurrence time, and representation are declared; source-file selection is not authenticated archive history.",...(body===null?[`Source ${ref.status}; text withheld.`]:[])]});
  }
  const entries=new Map(report.entries.map(item=>[item.id,item]));
  for(const relation of request.relations){
    const missing=[relation.from,relation.to].filter(id=>!entries.has(id));
    for(const id of missing){
      historyAssert(report.runs.some(run=>id.startsWith(`${run.id}:`)&&run.source.status!=="matching"),"Activity relationship references an unknown entry.");
      report.gaps.push(`Relationship ${relation.id}: entry unavailable because its run source is unavailable (${id}).`);
    }
    const ref=source(relation.source,relation.pointer??""),file=byFile.get(activityFileKey(ref.root,ref.path));
    if(ref.status==="matching"&&file?.text!==null&&file){
      const receipt=relation.pointer===null?JSON.parse(file.text):selectActivityValue(JSON.parse(file.text),relation.pointer);
      historyKeys(receipt,["from","to","kind"]);historyAssert(receipt.from===relation.from&&receipt.to===relation.to&&receipt.kind===relation.kind,"Activity relationship differs from source receipt.");
    }
    report.relations.push({id:relation.id,from:relation.from,to:relation.to,kind:relation.kind,source:ref,status:ref.status==="matching"&&!missing.length?"reported":"evidence-unavailable"});
  }
  if(!report.entries.length)report.gaps.push("No activity captured in the selected sources.");
  return report;
}

/** Collect bounded current-source comparisons without choosing a favorable specialist attempt. */
export function activityProjectPaths(brief:TaskBriefV1,results:unknown[]):string[]{
  const paths=new Set(brief.snapshot.files.map(file=>file.path));
  for(const ref of brief.authorityRefs)if(ref.kind==="project-file")paths.add(ref.path);
  for(const item of brief.evidence)if(item.source.kind==="project-file")paths.add(item.source.path);
  for(const raw of results){const result=requireSpecialistResult(raw);for(const file of result.reviewedSnapshot.files)paths.add(file.path);for(const artifact of result.artifacts)paths.add(artifact.path);for(const item of result.evidence)if(item.source.kind==="project-file")paths.add(item.source.path);}
  return [...paths];
}
