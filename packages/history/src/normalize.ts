import { canonicalJson,contentOf } from "../../contracts/src/reconciliation.js";
import { HISTORY_BOUNDS,historyAssert,historyDigest,type HistoryImportRequestV1,type HistoryObservation,type HistoryArtifact } from "../../contracts/src/history.js";

export interface SourceBytes {kind:HistoryArtifact["kind"];sha256:string;bytes:Buffer}
type JsonObject=Record<string,any>;
const object=(value:unknown):JsonObject=>value&&typeof value==="object"&&!Array.isArray(value)?value as JsonObject:{};
const identifier=(value:unknown):string|null=>typeof value==="string"&&value.length>0&&value.length<=256&&!/[\u0000-\u001f]/.test(value)?value:null;
const time=(value:unknown):string|null=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<8640000000000000?new Date(value).toISOString():null;
export function redactText(text:string,rules:HistoryImportRequestV1["redaction"]["rules"]){
  const ranges:{start:number;end:number;ruleId:string}[]=[];
  for(const rule of rules){let at=0;while((at=text.indexOf(rule.literal,at))!==-1){ranges.push({start:at,end:at+rule.literal.length,ruleId:rule.ruleId});at+=rule.literal.length;}}
  const render=(from:number,to:number)=>{
    let result="",position=from;
    for(const range of ranges.filter(r=>r.start<to&&r.end>from).sort((a,b)=>a.start-b.start)){
      const start=Math.max(from,range.start),end=Math.min(to,range.end);
      if(end<=position)continue;if(start>position)result+=text.slice(position,start);result+="[REDACTED]";position=end;
    }
    return result+text.slice(position,to);
  };
  return {text:render(0,text.length),ranges,render};
}
export function assertHistoryRedacted(value:unknown,rules:HistoryImportRequestV1["redaction"]["rules"]):void {
  if(typeof value==="string"){for(const rule of rules)historyAssert(!value.includes(rule.literal),"A configured redaction literal remains in retained metadata; import refused.");}
  else if(value&&typeof value==="object")Object.entries(value).forEach(([key,child])=>{assertHistoryRedacted(key,rules);assertHistoryRedacted(child,rules);});
}
export function normalizeHistory(request:HistoryImportRequestV1,artifacts:SourceBytes[]){
  const observations:HistoryObservation[]=[],gaps=new Set<string>(request.source.gaps.map(gap=>redactText(gap,request.redaction.rules).text));
  const selected=new Set(request.source.rootThreadIds),raw:{value:JsonObject;artifact:SourceBytes;position:number;startByte:number|null;endByte:number|null}[]=[];
  const decode=(bytes:Buffer)=>{historyAssert(!bytes.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf])),"History UTF-8 BOM is unsupported; source offsets must remain exact.");try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{throw new Error("History source is not valid UTF-8.");}};
  const parse=(text:string)=>{try{const value=JSON.parse(text);const bounded=(v:unknown,depth:number):void=>{historyAssert(depth<=32,"History JSON nesting exceeds its bound.");if(v&&typeof v==="object")Object.values(v).forEach(child=>bounded(child,depth+1));};bounded(value,0);return value;}catch{throw new Error("History source contains invalid or over-nested JSON.");}};
  for(const artifact of artifacts){
    const text=decode(artifact.bytes);historyAssert(!text.includes("\0"),"History source contains NUL.");
    if(artifact.kind==="events"){
      const lines=text.split("\n");if(lines.at(-1)==="")lines.pop();historyAssert(lines.length<=HISTORY_BOUNDS.observations,"History source exceeds observation bound.");let offset=0;
      lines.forEach((line,index)=>{historyAssert(line.trim().length>0&&Buffer.byteLength(line)<=HISTORY_BOUNDS.eventBytes,"Blank or oversized history observation.");const value=parse(line);historyAssert(value&&typeof value==="object"&&!Array.isArray(value),"Expected event object.");const end=offset+Buffer.byteLength(line);raw.push({value,artifact,position:index+1,startByte:offset,endByte:end});offset=end+1;});
    }else if(artifact.kind==="requests"){
      const values=parse(text);historyAssert(Array.isArray(values)&&values.length<=HISTORY_BOUNDS.observations,"Expected bounded request log array.");values.forEach((value,index)=>{historyAssert(Buffer.byteLength(canonicalJson(value))<=HISTORY_BOUNDS.eventBytes,"Request event exceeds 256 KiB.");raw.push({value:object(value),artifact,position:index+1,startByte:null,endByte:null});});
    }else raw.push({value:{text},artifact,position:1,startByte:0,endByte:artifact.bytes.length});
  }
  historyAssert(raw.length<=HISTORY_BOUNDS.observations,"Combined history observation bound exceeded.");
  // Only independently present standard native relationship fields expand selected roots.
  let changed=true;
  while(changed){changed=false;for(const {value,artifact} of raw){if(artifact.kind!=="events")continue;const p=object(value.params),item=object(p.item),thread=object(p.thread);
    const parent=identifier(p.threadId)??identifier(thread.parentThreadId),child=item.type==="subAgentActivity"?identifier(item.agentThreadId):identifier(thread.id);
    if(parent&&selected.has(parent)&&child&&!selected.has(child)&&((value.method==="item/started"||value.method==="item/completed")&&item.type==="subAgentActivity"||value.method==="thread/started"&&thread.parentThreadId)){
      historyAssert(selected.size<64,"Selected history lineage exceeds 64 threads.");selected.add(child);changed=true;
    }
  }}
  const deltaStreams=new Map<string,{text:string;parts:{artifactSha256:string;position:number;start:number;end:number}[]}>();
  const streamKey=(p:JsonObject)=>canonicalJson([p.threadId,p.turnId,p.itemId]);
  for(const event of raw){const p=object(event.value.params);if(event.artifact.kind!=="events"||event.value.method!=="item/agentMessage/delta"||!selected.has(p.threadId)||typeof p.delta!=="string"||!identifier(p.turnId)||!identifier(p.itemId))continue;
    const key=streamKey(p),stream=deltaStreams.get(key)??{text:"",parts:[]};stream.parts.push({artifactSha256:event.artifact.sha256,position:event.position,start:stream.text.length,end:stream.text.length+p.delta.length});stream.text+=p.delta;deltaStreams.set(key,stream);
  }
  const deltaRedactions=new Map([...deltaStreams].map(([key,stream])=>[key,{...stream,redacted:redactText(stream.text,request.redaction.rules)}]));
  const supportedItem=(item:JsonObject):JsonObject|null=>{
    const id=identifier(item.id);if(!id)return null;
    switch(item.type){
      case "agentMessage":return typeof item.text==="string"?{type:item.type,id,text:item.text,phase:identifier(item.phase)}:null;
      case "userMessage":return {type:item.type,id,content:Array.isArray(item.content)?item.content.flatMap((part:unknown)=>{const p=object(part);if(p.type==="text"&&typeof p.text==="string")return [{type:"text",text:p.text}];gaps.add("Attachments and nontext message content were not captured.");return [];}):[]};
      case "subAgentActivity":return {type:item.type,id,kind:identifier(item.kind),agentThreadId:identifier(item.agentThreadId),agentPath:identifier(item.agentPath)};
      case "collabAgentToolCall":return {type:item.type,id,tool:identifier(item.tool),status:identifier(item.status),senderThreadId:identifier(item.senderThreadId),receiverThreadIds:Array.isArray(item.receiverThreadIds)?item.receiverThreadIds.map(identifier).filter(Boolean):[]};
      case "commandExecution":return {type:item.type,id,command:typeof item.command==="string"?item.command:null,output:typeof item.aggregatedOutput==="string"?item.aggregatedOutput:null,status:identifier(item.status),exitCode:Number.isSafeInteger(item.exitCode)?item.exitCode:null,outputCoverage:"supplied-preview-only"};
      default:gaps.add("Unsupported or internal item content was omitted.");return null;
    }
  };
  for(const event of raw){
    const {value,artifact,position}=event,p=object(value.params);let threadId=identifier(p.threadId),turnId=identifier(p.turnId)??identifier(object(p.turn).id),itemId=identifier(p.itemId)??identifier(object(p.item).id);
    let eventType=identifier(value.method)??"unsupported",payload:JsonObject={},representation:HistoryObservation["representation"]="verbatim-fields";
    const annotations:HistoryObservation["redactions"]=[];
    if(artifact.kind==="text"){
      eventType=request.source.kind;payload={text:value.text};representation=request.source.kind==="summary-text"?"summary":"selected-text";
      gaps.add(request.source.kind==="summary-text"?"This supplied summary is not original dialogue or a verbatim transcript.":"This selected text is an excerpt, not a complete conversation archive.");
    }else if(artifact.kind==="requests"){
      eventType="request/"+eventType;
      if(value.method==="turn/start"&&threadId&&selected.has(threadId))payload={input:Array.isArray(p.input)?p.input.flatMap((part:unknown)=>{const item=object(part);return item.type==="text"&&typeof item.text==="string"?[{type:"text",text:item.text}]:[];}):[]};
      else {representation="omitted";gaps.add("Non-turn request/configuration/authentication payloads were excluded.");}
    }else{
      if(value.method==="thread/started")threadId=identifier(object(p.thread).id);
      if(!threadId||!selected.has(threadId)){representation="omitted";payload={};gaps.add("Out-of-scope or uncorrelated events were omitted.");}
      else switch(value.method){
        case "item/started":case "item/completed":{const item=supportedItem(object(p.item));if(item)payload={item,phase:value.method==="item/completed"?"completed":"started"};else representation="omitted";break;}
        case "item/agentMessage/delta":{
          const stream=deltaRedactions.get(streamKey(p)),part=stream?.parts.find(part=>part.artifactSha256===artifact.sha256&&part.position===position);
          if(stream&&part){payload={delta:stream.redacted.render(part.start,part.end)};for(const range of stream.redacted.ranges)if(range.start<part.end&&range.end>part.start)annotations.push({ruleId:range.ruleId,field:"delta-stream"});}
          else {representation="omitted";gaps.add("Uncorrelated text delta was omitted.");}break;
        }
        case "turn/started":case "turn/completed":payload={status:identifier(object(p.turn).status),items:Array.isArray(object(p.turn).items)?object(p.turn).items.map((i:unknown)=>supportedItem(object(i))).filter(Boolean):[]};break;
        case "thread/started":payload={parentThreadId:identifier(object(p.thread).parentThreadId)};break;
        case "thread/status/changed":payload={status:identifier(object(p.status).type)};break;
        case "thread/tokenUsage/updated":{const total=object(object(p.tokenUsage).total);payload={cumulative:Object.fromEntries(["inputTokens","outputTokens","cachedInputTokens","reasoningOutputTokens","totalTokens"].filter(key=>Number.isSafeInteger(total[key])&&total[key]>=0).map(key=>[key,total[key]]))};break;}
        default:representation="omitted";gaps.add("Unsupported notification classes were omitted without retaining their payloads.");
      }
    }
    const sanitize=(v:unknown,path:string):unknown=>{
      if(typeof v==="string"){const redacted=redactText(v,request.redaction.rules);for(const ruleId of new Set(redacted.ranges.map(r=>r.ruleId)))annotations.push({ruleId,field:path});return redacted.text;}
      if(Array.isArray(v))return v.map((item,index)=>sanitize(item,`${path}/${index}`));if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).map(([key,item])=>[key,sanitize(item,`${path}/${key}`)]));return v;
    };
    payload=sanitize(payload,"payload") as JsonObject;if(annotations.length&&representation==="verbatim-fields")representation="redacted-fields";
    if(representation==="omitted"){threadId=null;turnId=null;itemId=null;eventType="omitted";}
    observations.push({id:historyDigest({namespace:request.source.namespace,artifact:artifact.sha256,kind:artifact.kind,position}),source:{artifactKind:artifact.kind,artifactSha256:artifact.sha256,position,startByte:event.startByte,endByte:event.endByte},retainedSha256:historyDigest(payload),eventType,threadId,turnId,itemId,occurredAt:time(value.emittedAtMs)??time(p.completedAtMs),capturedAt:request.source.observedAt,representation,payload,redactions:annotations});
  }
  gaps.add("Explicit supplied sources only; no automatic, background, desktop, hook or full-history capture is established.");
  gaps.add("Only supported visible fields are retained; original source bytes are not archived wholesale.");
  if(request.source.observedAt===null)gaps.add("Observation receive/capture time was not supplied.");
  if(request.source.kind==="codex-app-server-jsonl"){
    gaps.add("Native child dispatch arguments and hidden reasoning are not captured.");
    for(const thread of selected){if(!observations.some(o=>o.threadId===thread&&o.eventType==="turn/completed"))gaps.add(`Selected thread ${thread} has no observed completed turn.`);if(!request.source.rootThreadIds.includes(thread)&&!observations.some(o=>o.threadId===thread&&(o.payload.item as JsonObject)?.type==="userMessage"))gaps.add(`Child thread ${thread} input was not observed.`);}
  }
  const redactMetadata=(v:unknown):unknown=>typeof v==="string"?redactText(v,request.redaction.rules).text:Array.isArray(v)?v.map(redactMetadata):v&&typeof v==="object"?Object.fromEntries(Object.entries(v).map(([k,value])=>[k,redactMetadata(value)])):v;
  const declaredSource={...request.source,artifacts:artifacts.map(a=>({kind:a.kind,sha256:a.sha256,byteCount:a.bytes.length}))};
  const semantic={domain:"thoth-history-import-v1",normalizer:"codex-visible-v1",archiveId:request.archiveId,projectId:request.projectId,checkoutId:request.checkoutId,taskId:request.taskId,declaredSourceDigest:historyDigest({domain:"history-declared-source-v1",source:declaredSource}),source:redactMetadata(declaredSource),policy:{profile:request.redaction.profile,digest:historyDigest({domain:"history-redaction-v1",rules:request.redaction.rules}),ruleIds:request.redaction.rules.map(rule=>rule.ruleId)}};
  const metadataRedacted=canonicalJson(redactMetadata(request.source))!==canonicalJson(request.source);
  if(metadataRedacted)gaps.add("Declared source metadata was redacted under the configured content policy.");
  const coverage={sourceKind:request.source.kind,observations:observations.length,gaps:[...gaps].sort(),redacted:metadataRedacted||observations.some(o=>o.redactions.length>0),automaticCapture:false as const,complete:false as const};
  // Metadata, escaped fields and generated diagnostics are checked too, before any disk write.
  assertHistoryRedacted({semantic,coverage,observations},request.redaction.rules);
  return {semantic,coverage,observations,importId:contentOf(Buffer.from(canonicalJson(semantic))).sha256};
}

export function historyItems(observations:HistoryObservation[]){
  const groups=new Map<string,{threadId:string;turnId:string|null;itemId:string;revisions:{observationId:string;phase:string;item:JsonObject}[]}>();
  const add=(observation:HistoryObservation,item:JsonObject,phase:string)=>{
    if(!observation.threadId||!identifier(item.id))return;const key=canonicalJson([observation.threadId,observation.turnId,item.id]);
    const group=groups.get(key)??{threadId:observation.threadId,turnId:observation.turnId,itemId:item.id,revisions:[] as {observationId:string;phase:string;item:JsonObject}[]};group.revisions.push({observationId:observation.id,phase,item});groups.set(key,group);
  };
  for(const observation of observations){if(observation.payload.item)add(observation,object(observation.payload.item),String(observation.payload.phase));if(Array.isArray(observation.payload.items))for(const item of observation.payload.items)add(observation,object(item),observation.eventType==="turn/completed"?"completed":"snapshot");}
  return [...groups.values()].map(group=>{const completed=group.revisions.filter(r=>r.phase==="completed"),values=new Set(completed.map(r=>canonicalJson(r.item)));return {...group,status:values.size>1?"conflict":values.size===1?"completed":"incomplete",item:values.size===1?completed[0]!.item:null};});
}
