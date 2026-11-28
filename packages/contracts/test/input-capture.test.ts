import assert from "node:assert/strict";
import { test } from "node:test";
import { INPUT_CAPTURE_BOUNDS, validateInputCapture, type InputCaptureV1 } from "../src/input-capture.js";

function capture():InputCaptureV1 {
  return {schemaVersion:1,recordType:"input-capture",captureId:"capture-local-1",projectId:"project-1",scopeDirectory:".",decisionKey:"project.intent",text:"Keep our existing guides.\nAsk about the remaining gaps.",capturedAt:"2026-11-20T02:00:00.000Z",occurredAt:null,origin:"direct-user",nativeLocator:null,gaps:["Native message identifiers and the original occurrence time were not exposed; this is a curated local capture."]};
}
function rejected(input:unknown):void {const result=validateInputCapture(input);assert.equal(result.valid,false);if(!result.valid)assert.ok(result.issues.length>0&&result.issues.length<=128);}

test("directly observed input retains unknown native identity and occurrence time without inventing either",()=>{
  const input=capture(),result=validateInputCapture(input);assert.equal(result.valid,true,JSON.stringify(result));if(!result.valid)return;
  assert.equal(result.value.nativeLocator,null);assert.equal(result.value.occurredAt,null);assert.equal(result.value.captureId,"capture-local-1");assert.equal(result.value.capturedAt,input.capturedAt);assert.equal(result.value.text,input.text);
});

test("delegated context is representable as context with explicit limitations",()=>{
  const input=capture();input.origin="delegated-context";input.gaps=["The parent supplied this context; it is not a directly observed user response."];
  const result=validateInputCapture(input);assert.equal(result.valid,true);if(result.valid)assert.equal(result.value.origin,"delegated-context");
  input.gaps=[];rejected(input);
});

test("known native locator and occurrence remain separate from local capture identity and time",()=>{
  const input=capture();input.nativeLocator={kind:"host-event",sessionId:"fixture-native-session",eventId:"fixture-native-message"};input.occurredAt="2026-11-19T23:00:00.000Z";input.gaps=[];
  const result=validateInputCapture(input);assert.equal(result.valid,true);if(!result.valid)return;
  assert.notEqual(result.value.captureId,result.value.nativeLocator!.eventId);assert.notEqual(result.value.capturedAt,result.value.occurredAt);
  for(const nativeLocator of [{kind:"project-file",path:"message.md",sha256:"a".repeat(64)},{kind:"host-event",captureId:"capture-local-1"},"capture-local-1"]){rejected({...capture(),nativeLocator});}
});

test("capture uncertainty cannot disappear into an empty gap list",()=>{
  rejected({...capture(),gaps:[]});
  rejected({...capture(),nativeLocator:{kind:"host-event",sessionId:"fixture-session",eventId:"fixture-event"},gaps:[]});
  rejected({...capture(),occurredAt:"2026-11-19T23:00:00.000Z",gaps:[]});
  rejected({...capture(),gaps:[" "]});rejected({...capture(),gaps:["same","same"]});
});

test("validation preserves immutable detached original text and does not call accessors or serializers",()=>{
  const input=capture(),result=validateInputCapture(input);assert.equal(result.valid,true);if(!result.valid)return;
  input.text="changed";input.gaps[0]="changed";assert.notEqual(result.value.text,input.text);assert.notEqual(result.value.gaps[0],input.gaps[0]);assert.equal(Object.isFrozen(result.value),true);assert.equal(Object.isFrozen(result.value.gaps),true);
  let calls=0;const getter=capture();Object.defineProperty(getter,"text",{enumerable:true,get(){calls++;return "invented";}});rejected(getter);rejected({...capture(),toJSON(){calls++;return capture();}});assert.equal(calls,0);
});

test("arbitrary documents and unsupported record shapes cannot masquerade as typed input capture",()=>{
  for(const value of ["# User Said\nChoose blue.",{text:"Choose blue."},{...capture(),schemaVersion:2},{...capture(),recordType:"transcript"},{...capture(),confirmed:true},{...capture(),origin:"project-document"}])rejected(value);
  const missing=capture() as unknown as Record<string,unknown>;delete missing.occurredAt;rejected(missing);
});

test("capture scope, exact timestamps, and size limits are checked without guessing missing values",()=>{
  for(const scopeDirectory of ["../outside","/absolute","docs\\scope","docs/CON"] )rejected({...capture(),scopeDirectory});
  for(const capturedAt of [null,"2026-11-20","2026-02-30T02:00:00.000Z",0])rejected({...capture(),capturedAt});
  for(const occurredAt of ["unknown","2026-11-20",false])rejected({...capture(),occurredAt});
  rejected({...capture(),text:"x".repeat(INPUT_CAPTURE_BOUNDS.textCharacters+1)});rejected({...capture(),gaps:Array.from({length:17},(_,index)=>`gap-${index}`)});
  rejected({...capture(),text:"x".repeat(INPUT_CAPTURE_BOUNDS.recordBytes)});
});

test("malformed capture primitives produce errors without object coercion exceptions",()=>{
  const input=capture();input.nativeLocator={kind:"host-event",sessionId:"fixture-session",eventId:"fixture-event"};input.occurredAt="2026-11-19T23:00:00.000Z";
  const paths:string[][]=[];const visit=(value:unknown,at:string[]):void=>{if(value!==null&&typeof value==="object")for(const [key,child] of Object.entries(value))visit(child,[...at,key]);else paths.push(at);};visit(input,[]);
  for(const path of paths){const malformed=structuredClone(input) as unknown as Record<string,unknown>;let cursor=malformed;for(const key of path.slice(0,-1))cursor=cursor[key] as Record<string,unknown>;cursor[path.at(-1)!]={toString:null,valueOf:null};assert.doesNotThrow(()=>rejected(malformed),path.join("/"));}
});
