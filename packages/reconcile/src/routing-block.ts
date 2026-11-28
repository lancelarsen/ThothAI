import { canonicalJson, contentOf, MAX_ARTIFACT_BYTES, type FileContent } from "../../contracts/src/reconciliation.js";

export const ROUTING_START = "<!-- thoth:routing:start -->";
export const ROUTING_END = "<!-- thoth:routing:end -->";
export interface RoutingBlockResult {
  status: "unchanged" | "proposed" | "preserved" | "conflict";
  content: FileContent | null;
  reason: string;
}

function decode(value: FileContent | null): string | null {
  if(value===null)return null;
  canonicalJson(value); // Reject accessors and non-data objects before reading fields.
  if(!value||typeof value!=="object"||Object.keys(value).sort().join(",")!=="contentBase64,sha256"||typeof value.contentBase64!=="string"||value.contentBase64.length>Math.ceil(MAX_ARTIFACT_BYTES/3)*4)throw new TypeError("Invalid routing content record.");
  const bytes=Buffer.from(value.contentBase64,"base64");
  if(bytes.length>MAX_ARTIFACT_BYTES||bytes.toString("base64")!==value.contentBase64||contentOf(bytes).sha256!==value.sha256)throw new TypeError("Routing bytes or hash are invalid.");
  // Keep the BOM as text so re-encoding preserves its exact bytes.
  const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
  if(text.includes("\0"))throw new TypeError("Routing content contains NUL.");
  return text;
}

function locate(text:string):{start:number;end:number}|null {
  const tokens=[...text.matchAll(/<!--\s*thoth:routing[^\n]*/gi)];
  if(!tokens.length)return null;
  const start=text.indexOf(ROUTING_START),last=text.indexOf(ROUTING_END);
  if(tokens.length!==2||start<0||last<start||text.indexOf(ROUTING_START,start+1)>=0||text.indexOf(ROUTING_END,last+1)>=0)throw new TypeError("Ambiguous or malformed Thoth routing markers.");
  const lineStart=(at:number)=>at===0||text[at-1]==="\n"||at===1&&text[0]==="\ufeff";
  const lineEnd=(at:number)=>at===text.length||text[at]==="\n"||text.slice(at,at+2)==="\r\n";
  if(!lineStart(start)||!lineStart(last)||!lineEnd(start+ROUTING_START.length)||!lineEnd(last+ROUTING_END.length))throw new TypeError("Routing markers must occupy complete lines.");
  return {start,end:last+ROUTING_END.length};
}

function block(value:FileContent|null):string|null {
  const text=decode(value);if(text===null)return null;
  const span=locate(text);
  if(!span||span.start!==0||span.end!==text.length)throw new TypeError("A routing baseline/incoming value must contain exactly one complete block without exterior bytes.");
  return text;
}

/** Inspect the reserved span without inferring ownership from its presence. */
export function inspectRoutingBlock(current:FileContent|null):FileContent|null {
  const text=decode(current);if(text===null)return null;
  const span=locate(text);return span?contentOf(Buffer.from(text.slice(span.start,span.end))):null;
}

/** Canonical block bytes. Caller supplies reviewed instructions, not untrusted
 * project prose interpolated into executable policy. No host activation implied. */
export function createRoutingBlock(body:string,newline:"\n"|"\r\n"="\n"):FileContent {
  if(typeof body!=="string"||body.length>MAX_ARTIFACT_BYTES||Buffer.from(body).toString("utf8")!==body||!body.trim()||/<!--\s*thoth:routing/i.test(body)||body.includes("\0")||/\r(?!\n)/.test(body)||!['\n','\r\n'].includes(newline))throw new TypeError("Invalid routing body or newline.");
  const text=ROUTING_START+newline+body.replaceAll("\r\n","\n").replace(/\n+$/u,"").replaceAll("\n",newline)+newline+ROUTING_END;
  if(Buffer.byteLength(text)>MAX_ARTIFACT_BYTES)throw new TypeError("Routing block exceeds its byte budget.");
  return contentOf(Buffer.from(text));
}

/** Pure byte proposal, not a write lease, installation receipt, or replacement
 * for mixed-file ownership checks in the transaction/preview layers. */
export function renderRoutingBlock(current:FileContent|null,baselineBlock:FileContent|null,incomingBlock:FileContent|null):RoutingBlockResult {
  const local=decode(current),baseline=block(baselineBlock),incoming=block(incomingBlock);
  const result=(status:RoutingBlockResult["status"],text:string|null,reason:string):RoutingBlockResult=>Object.freeze({status,content:text===null?null:Object.freeze(contentOf(Buffer.from(text))),reason});
  let span:ReturnType<typeof locate>;
  try{span=locate(local??"");}catch{return result("conflict",local,"Routing markers are malformed, duplicated, or ambiguous; preserve the complete local file.");}
  const observed=span?local!.slice(span.start,span.end):null;
  if(observed===incoming)return result("unchanged",local,"The current routing section already matches the requested section.");
  if(incoming===baseline)return result("preserved",local,"Upstream routing is unchanged; preserve local edits or deletion.");
  if(observed===null&&baseline!==null)return result("preserved",local,"The routing section was locally removed; do not recreate it automatically.");
  if(observed!==baseline)return result("conflict",local,"The routing section differs from its exact baseline; preserve local edits for review.");
  let rendered:string;
  if(span)rendered=local!.slice(0,span.start)+(incoming??"")+local!.slice(span.end);
  else {
    const before=local??"",newline=before.includes("\r\n")?"\r\n":"\n";
    // Added separation remains outside the managed span. Removal never guesses
    // whether adjacent whitespace was authored by the project or installer.
    const separation=before.length===0||before==="\ufeff"?"":before.endsWith("\n")?newline:newline+newline;
    rendered=before+separation+incoming+newline;
  }
  if(Buffer.byteLength(rendered)>MAX_ARTIFACT_BYTES)return result("conflict",local,"The rendered file exceeds its byte budget.");
  return result("proposed",rendered,"Only the identified routing section changes; exterior bytes are preserved.");
}
