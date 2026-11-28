import { type CoreProposalRequestV1, type MechanicalResult } from "../../contracts/src/core-proposal.js";

/** Bounded draft checks. They do not establish semantic anonymization. */
export function inspectProposalPrivacy(request:CoreProposalRequestV1):MechanicalResult {
  const text=Buffer.from(request.draft.contentBase64,"base64").toString("utf8");
  const findings:MechanicalResult["findings"]=[];
  const add=(code:string,start:number,end:number,ruleId:string|null)=>findings.push({code,ruleId,startByte:Buffer.byteLength(text.slice(0,start)),endByte:Buffer.byteLength(text.slice(0,end))});
  const bounded=():MechanicalResult=>({profile:"core-proposal-private-v1",findings:[...findings.slice(0,255),{code:"findings-bound-reached",ruleId:null,startByte:null,endByte:null}],status:"blocked"});
  for(const rule of request.privacy.disallowedLiterals){
    let offset=0;
    while(offset<text.length){const found=text.indexOf(rule.literal,offset);if(found<0)break;add("disallowed-literal",found,found+rule.literal.length,rule.ruleId);offset=found+rule.literal.length;if(findings.length>=255)return bounded();}
  }
  const patterns:[string,RegExp][]=[
    ["private-locator",/(?:\b[A-Za-z]:[\\/][^\s<>"']+|\\\\[^\s<>"']+|file:\/\/[^\s<>"']+|\/(?:Users|home)\/[^\s<>"']+|(?:\.thoth\/(?:memory|local|history)|vault\/)[^\s<>"']*)/g],
    ["credential-pattern",/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,})|\b(?:api[_-]?key|password|secret|access[_-]?token)\s*[:=]\s*["']?[^\s"']{8,})/gi],
  ];
  for(const [code,pattern] of patterns)for(const match of text.matchAll(pattern)){add(code,match.index!,match.index!+match[0].length,null);if(findings.length>=255)return bounded();}
  // Notes are private assertions, not a second channel for rule values or source quotations.
  for(const note of [...(request.semanticReview?.notes??[]),...(request.semanticReview?.limitations??[])]){
    if(request.privacy.disallowedLiterals.some(rule=>note.includes(rule.literal)))findings.push({code:"review-note-private-literal",ruleId:null,startByte:null,endByte:null});
    if(findings.length>=255)return bounded();
  }
  return {profile:"core-proposal-private-v1",findings:findings.slice(0,256),status:findings.length?"blocked":"pass"};
}
