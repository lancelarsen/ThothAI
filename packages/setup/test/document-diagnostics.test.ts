import assert from "node:assert/strict";
import { test } from "node:test";
import { documentAnchors, inspectDocumentLinks, type DocumentReader } from "../src/document-diagnostics.js";
function reader(files: Record<string, string>, excluded: string[] = []): DocumentReader {
  return async(path, text) => excluded.includes(path) ? {status:"unknown"} : files[path] === undefined ? {status:"missing"} : {status:"read",content:text?files[path]!:null,sha256:text?files[path]!:null};
}
test("mapped aliases, reference links, images, encoded spaces and duplicate headings are checked",async()=>{
  const files={"guides/intent.md":"# Intent\n[API](../interface.md#contract)\n[Later][api]\n[api]: ../interface.md#contract-1\n![Diagram](<../diagram one.png>)\n[External](https://example.com/#anything)\n",
    "interface.md":"# Contract\n# Contract\n", "diagram one.png":"binary"};
  const result=await inspectDocumentLinks(["guides/intent.md"],reader(files));
  assert.equal(result.status,"checks-passed");assert.equal(result.coverage.localLinks,3);assert.equal(result.coverage.externalLinksSkipped,1);assert.equal(result.semanticReview,"not-run");
});
test("broken file and missing heading produce separate bounded evidence without file bodies",async()=>{
  const files={"PROJECT.md":"PRIVATE_BODY\n[Source](src/missing.ts)\n[Heading](API.md#absent)\n","API.md":"# API\n"};
  const result=await inspectDocumentLinks(["PROJECT.md"],reader(files));
  assert.equal(result.status,"attention-required");assert.deepEqual(result.findings.map(f=>f.code),["link-target-missing","link-anchor-missing"]);
  assert.deepEqual(result.findings.map(f=>f.line),[2,3]);assert(!JSON.stringify(result).includes("PRIVATE_BODY"));
});
test("fenced, inline, indented and commented examples do not become active references",async()=>{
  const content="# Title\n```md\n[bad](missing.md)\n```\n~~~\n[bad](missing.md)\n~~~\n`[bad](missing.md)`\n    [bad](missing.md)\n<!--\n[bad](missing.md)\n-->\n";
  const result=await inspectDocumentLinks(["guide.md"],reader({"guide.md":content}));assert.equal(result.coverage.localLinks,0);assert.equal(result.status,"checks-passed");
});
test("escapes and excluded targets are unknown without leaking outside or private locations",async()=>{
  const result=await inspectDocumentLinks(["guide.md"],reader({"guide.md":"[escape](../../outside/SECRET.md)\n[private](.thoth/local/SECRET.md)\n[bad](%ZZ)\n"}));
  assert.equal(result.status,"unavailable");assert.equal(result.coverage.complete,false);assert(!JSON.stringify(result).includes("SECRET"));
});
test("excluded and unsafe files remain unavailable rather than missing",async()=>{
  const result=await inspectDocumentLinks(["guide.md"],reader({"guide.md":"[x](ignored.md)"},["ignored.md"]));
  assert.equal(result.findings[0]?.code,"link-target-unavailable");assert.equal(result.status,"unavailable");
});
test("a changed source cannot receive a passing result",async()=>{
  let reads=0;const result=await inspectDocumentLinks(["guide.md"],async()=>({status:"read",content:++reads===1?"# One":"# Two",sha256:String(reads)}));
  assert.equal(result.status,"unavailable");assert.equal(result.findings[0]?.code,"document-observation-changed");
});
test("heading recognition includes Setext, explicit anchors and link labels",()=>{
  assert.deepEqual([...documentAnchors("Setext\n======\n# [API](api.md) Rules\n<a id=\"custom\"></a>\n")],["setext","api-rules","custom"]);
});
test("large document sets explicitly fail coverage",async()=>{
  const result=await inspectDocumentLinks(Array.from({length:257},(_,i)=>`${i}.md`),async()=>({status:"read",content:"# Title",sha256:"same"}));
  assert.equal(result.status,"unavailable");assert.equal(result.coverage.documents,256);assert(result.findings.some(f=>f.code==="document-budget-exceeded"));
});
test("encoded filename delimiters are not confused with URL fragments",async()=>{
  const result=await inspectDocumentLinks(["guide.md"],reader({"guide.md":"[x](a%23b.md#section)","a#b.md":"# Section"}));
  assert.equal(result.status,"checks-passed");
});
test("pathological long Markdown lines explicitly exceed bounded parsing coverage",async()=>{
  const result=await inspectDocumentLinks(["guide.md"],reader({"guide.md":"[".repeat(20000)}));
  assert.equal(result.status,"unavailable");assert.equal(result.findings[0]?.code,"markdown-line-budget-exceeded");
});
test("URL query parameters do not become part of local filenames",async()=>{
  const result=await inspectDocumentLinks(["guide.md"],reader({"guide.md":"# Section\n[x](guide.md?plain=1#section)"}));
  assert.equal(result.status,"checks-passed");
});
test("oversized linked headings are unknown rather than missing",async()=>{
  const result=await inspectDocumentLinks(["guide.md"],reader({"guide.md":"[x](target.md#heading)","target.md":"# "+"[".repeat(20000)}));
  assert.equal(result.status,"unavailable");assert.equal(result.findings[0]?.code,"markdown-line-budget-exceeded");
});
