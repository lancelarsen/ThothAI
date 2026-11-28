import { validateProjectRelativePath, validateSourceReference, type SourceReferenceV1, type ValidationIssue, type ValidationResult } from "./index.js";
import { canonicalJson } from "./reconciliation.js";

export const INPUT_CAPTURE_BOUNDS=Object.freeze({recordBytes:256*1024,textCharacters:16384,gaps:16});

/** A curated observation of interview input, not a native transcript or raw archive.
 * Local capture identity and observation time never substitute for native IDs or
 * an unknown original occurrence time. Source authenticity is not a schema fact. */
export interface InputCaptureV1 {
  schemaVersion:1;recordType:"input-capture";captureId:string;projectId:string;scopeDirectory:string;
  decisionKey:string;text:string;capturedAt:string;occurredAt:string|null;
  origin:"direct-user"|"delegated-context";
  nativeLocator:Extract<SourceReferenceV1,{kind:"host-event"}>|null;
  gaps:string[];
}

export function validateInputCapture(input:unknown):ValidationResult<InputCaptureV1> {
  let value:unknown;
  try {const json=canonicalJson(input);if(Buffer.byteLength(json)>INPUT_CAPTURE_BOUNDS.recordBytes)throw new Error();value=JSON.parse(json);}
  catch {return {valid:false,issues:[{path:"",message:"Expected plain JSON input-capture data within the 256 KiB limit."}]};}
  const issues:ValidationIssue[]=[];
  const issue=(path:string,message:string)=>{if(issues.length<128)issues.push({path,message});};
  if(!value||typeof value!=="object"||Array.isArray(value))return {valid:false,issues:[{path:"",message:"Expected an input-capture object."}]};
  const record=value as Record<string,unknown>,keys=["schemaVersion","recordType","captureId","projectId","scopeDirectory","decisionKey","text","capturedAt","occurredAt","origin","nativeLocator","gaps"];
  if(Object.keys(record).length!==keys.length||Object.keys(record).some(key=>!keys.includes(key)))return {valid:false,issues:[{path:"",message:"Missing or unknown input-capture fields."}]};
  if(record.schemaVersion!==1)issue("/schemaVersion","Only input-capture version 1 is supported.");
  if(record.recordType!=="input-capture")issue("/recordType","Expected input-capture.");
  for(const key of ["captureId","projectId","decisionKey"])if(typeof record[key]!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(record[key]))issue(`/${key}`,"Expected a bounded stable identifier.");
  if(record.scopeDirectory!=="."&&!validateProjectRelativePath(record.scopeDirectory).valid)issue("/scopeDirectory","Expected a normalized project-relative directory scope or '.'.");
  const text=(item:unknown,at:string,max:number)=>{if(typeof item!=="string"||!item.trim()||item.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(item))issue(at,`Expected nonblank text of at most ${max} characters without unsafe controls.`);};
  text(record.text,"/text",INPUT_CAPTURE_BOUNDS.textCharacters);
  const time=(item:unknown,at:string)=>{if(typeof item!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(item)||!Number.isFinite(Date.parse(item))||new Date(item).toISOString()!==item)issue(at,"Expected a UTC ISO timestamp including milliseconds.");};
  time(record.capturedAt,"/capturedAt");if(record.occurredAt!==null)time(record.occurredAt,"/occurredAt");
  if(record.origin!=="direct-user"&&record.origin!=="delegated-context")issue("/origin","Expected direct-user or delegated-context provenance.");
  if(record.nativeLocator!==null){
    const locator=validateSourceReference(record.nativeLocator);
    if(!locator.valid||locator.value.kind!=="host-event")issue("/nativeLocator","Expected null or an actual host-event locator; a local capture is not a native event.");
  }
  if(!Array.isArray(record.gaps)||record.gaps.length>INPUT_CAPTURE_BOUNDS.gaps)issue("/gaps","Expected at most 16 explicit capture gaps.");
  else {
    record.gaps.forEach((gap,index)=>text(gap,`/gaps/${index}`,2048));
    if(!record.gaps.length&&(record.nativeLocator===null||record.occurredAt===null||record.origin==="delegated-context"))issue("/gaps","Unknown native identity, unknown occurrence time, or delegated context requires an explicit limitation.");
    if(new Set(record.gaps).size!==record.gaps.length)issue("/gaps","Duplicate capture gap.");
  }
  if(issues.length)return {valid:false,issues};
  const freeze=(item:unknown):void=>{if(item&&typeof item==="object"){for(const child of Object.values(item))freeze(child);Object.freeze(item);}};freeze(record);
  return {valid:true,value:record as unknown as InputCaptureV1};
}
