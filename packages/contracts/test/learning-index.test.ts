import test from "node:test";
import assert from "node:assert/strict";
import { INDEX_START,INDEX_END,proposeIndex,indexSection,renderIndexSection,requireIndexRequest,requireIndexInventory,type IndexInventory } from "../src/learning-index.js";
const inventory:IndexInventory={schemaVersion:1,projectId:"p",policy:"all-roles-all-scopes-v1",members:[{path:".thoth/memory/lessons/qa/test.md",sha256:"a".repeat(64),recordId:"test",role:"qa",scopeDirectory:"space (one)/scope&name",decisionKey:"choice",kind:"decision",status:"accepted",lifecycle:"current"}]};
test("index sections preserve handwritten BOM and CRLF exterior and link scoped metadata only",()=>{
  const before=Buffer.from("\ufeffOwner prose\r\n");const initial=proposeIndex(before,null,inventory,"qa");assert.equal(initial.status,"proposed");assert.ok(initial.after!.subarray(0,before.length).equals(before));assert.match(initial.section!.toString(),/\| QA \|/);assert.match(initial.section!.toString(),/\.\.\/\.\.\/memory\/lessons\/qa\/test.md/);assert.match(initial.section!.toString(),/scope&amp;name/);
  const exterior=Buffer.concat([initial.after!,Buffer.from("Tail\r\n")]),changed=structuredClone(inventory);changed.members[0]!.lifecycle="superseded";const next=proposeIndex(exterior,{state:"installed",sectionBase64:initial.section!.toString("base64")},changed,"qa");assert.equal(next.status,"proposed");assert.ok(next.after!.toString().endsWith("Tail\r\n"));assert.ok(next.after!.subarray(0,before.length).equals(before));assert.match(next.section!.toString(),/superseded/);
});
test("unknown, edited, duplicate and malformed blocks conflict; registered removals stay removed",()=>{
  const section=renderIndexSection(inventory,"qa"),baseline={state:"installed" as const,sectionBase64:section.toString("base64")};assert.equal(proposeIndex(section,null,inventory,"qa").status,"conflict");assert.equal(proposeIndex(Buffer.from(section.toString().replace("QA","Edited")),baseline,inventory,"qa").status,"conflict");
  for(const bytes of [Buffer.concat([section,Buffer.from("\n"),section]),Buffer.from(INDEX_START),Buffer.from(INDEX_END+"\n"+INDEX_START)])assert.equal(proposeIndex(bytes,baseline,inventory,"qa").status,"conflict");
  assert.equal(proposeIndex(Buffer.from("owner only"),baseline,inventory,"qa").status,"locally-removed");assert.equal(proposeIndex(section,{...baseline,state:"removed"},inventory,"qa").status,"conflict");assert.ok(indexSection(section)!.equals(section));
});
test("index schema refuses coerced metadata, unknown fields and unordered inventories",()=>{
  assert.throws(()=>requireIndexRequest({schemaVersion:1,recordType:"learning-index-request",projectId:["p"],checkoutId:"c",operationId:"op"}));const invalid=structuredClone(inventory) as any;invalid.members[0].kind=["decision"];assert.throws(()=>requireIndexInventory(invalid));invalid.members[0].kind="decision";invalid.members[0].claim="private";assert.throws(()=>requireIndexInventory(invalid));
});
