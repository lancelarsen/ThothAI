import { contentOf } from "../../contracts/src/reconciliation.js";
import type { EffectiveEntry, Reader, SourceState } from "./learning-state.js";

export async function sourceStates(refs:{path:string;sha256:string}[],read:Reader):Promise<SourceState[]> {
  const result:SourceState[]=[];
  for(const ref of refs){
    try{const bytes=await read(ref.path),actual=bytes?contentOf(bytes).sha256:null;result.push({path:ref.path,status:!bytes?"missing":actual===ref.sha256?"matching":"changed",expectedSha256:ref.sha256,actualSha256:actual});}
    catch{result.push({path:ref.path,status:"unreadable",expectedSha256:ref.sha256,actualSha256:null});}
  }
  return result;
}
export interface LearningApplicability {status:"current"|"stale"|"unknown";issues:string[];dependencies:SourceState[]}

/** One role and scope, preserving recall's applicability and uncertainty rules. */
export function learningApplicability(entries:EffectiveEntry[],complete:boolean,context:{branch?:string;version?:string},read:Reader) {
  const byId=new Map(entries.map(entry=>[entry.record.request.recordId,entry]));
  const cache=new Map<string,LearningApplicability>();
  const evaluate=async(entry:EffectiveEntry,trail=new Set<string>()):Promise<LearningApplicability>=>{
    const cached=cache.get(entry.record.request.recordId);if(cached)return cached;
    const r=entry.record.request,issues:string[]=[],dependencies=await sourceStates(r.dependencies,read);let stale=dependencies.some(item=>item.status!=="matching"),unknown=false;
    if(stale)issues.push("A current applicability dependency is missing, changed, or unreadable.");
    if(entry.effectiveGuidance.inactive||entry.effectiveGuidance.status==="disputed"){stale=true;issues.push(`Recorded guidance is ${entry.effectiveGuidance.status}; it is not current guidance.`);}else if(!complete){unknown=true;issues.push("Lifecycle coverage is incomplete; current eligibility is not established.");}
    for(const key of ["branch","version"] as const){if(r.applicability[key]===null){unknown=true;issues.push(`${key} applicability was not recorded; universal applicability is not established.`);}else if(context[key]===undefined){unknown=true;issues.push(`Required ${key} was not supplied for recall.`);}else if(r.applicability[key]!==context[key]){stale=true;issues.push(`Required ${key} differs.`);}}
    if(r.invalidationConditions.length){unknown=true;issues.push("Recorded invalidation conditions require semantic review.");}
    if(entry.lifecycle==="invalid-lineage"||entry.lifecycle==="conflict"){stale=true;issues.push(...entry.lineageIssues,"Lineage is invalid or conflicting.");}
    if(trail.has(r.recordId))return {status:"stale",issues:["Cyclic derivation."],dependencies};
    const next=new Set(trail).add(r.recordId);
    for(const ref of r.derivedFrom){const source=byId.get(ref.recordId);if(!source||source.sha256!==ref.sha256||source.lifecycle!=="current"||!source.effectiveGuidance.eligible){stale=true;issues.push(`Derived source ${ref.recordId} is missing, changed, or no longer current guidance.`);}else{const inherited=await evaluate(source,next);if(inherited.status==="stale")stale=true;if(inherited.status==="unknown")unknown=true;if(inherited.status!=="current")issues.push(`Derived source ${ref.recordId} has ${inherited.status} applicability; inspect that record for its reasons.`);}}
    const result={status:stale?"stale" as const:unknown?"unknown" as const:"current" as const,issues,dependencies};cache.set(r.recordId,result);return result;
  };
  return evaluate;
}
