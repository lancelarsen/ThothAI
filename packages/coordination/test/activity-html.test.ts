import assert from "node:assert/strict";
import test from "node:test";
import type {ActivityReport} from "../../contracts/src/activity.js";
import {renderActivityHtml} from "../src/activity-html.js";

function fixture(): ActivityReport {
  const source = {root:"project" as const,path:"review.json",sha256:"a".repeat(64),locator:"/findings/0",status:"matching" as const};
  return {schemaVersion:1,recordType:"activity-report",projectId:"project",taskId:"task",observedAt:"2026-11-29T12:00:00Z",completionProven:false,
    runs:[{id:"plan",objective:"Inspect the recovery behavior.",mode:"planning",source,entryIds:["plan:qa"]},{id:"goal",objective:"Fix recovery.",mode:"execution",source,entryIds:["goal:developer"]}],
    entries:[{id:"plan:qa",runId:"plan",parentId:null,kind:"finding",role:"qa",actualMode:"independent-agent",occurredAt:null,observedAt:null,representation:"recorded-specialist-output",text:"I found an interrupted-write failure.\nI retained the reproduction.",sources:[source],gaps:["Start time was not captured."]},
      {id:"goal:developer",runId:"goal",parentId:null,kind:"specialist-result",role:"developer",actualMode:"role-pass",occurredAt:null,observedAt:"2026-11-29T11:00:00Z",representation:"recorded-specialist-output",text:"I added recovery.",sources:[source],gaps:[]}],
    relations:[{id:"fix",from:"goal:developer",to:"plan:qa",kind:"addresses",source,status:"reported"}],
    gaps:["Native macOS verification is pending."],limitations:["Selected inputs only."]};
}

test("activity HTML preserves specialist text, attribution, unknown time, and all runs", () => {
  const html = renderActivityHtml(fixture());
  assert.ok(html.includes("I found an interrupted-write failure.\nI retained the reproduction."));
  assert.ok(html.includes("[🔍 Inquisitor]"));
  assert.ok(html.includes("[🔨 Builder]"));
  assert.ok(html.includes("Independent Agent"));
  assert.ok(html.includes("Role Pass"));
  assert.ok(html.includes("Time Unknown"));
  assert.ok(html.includes("Observation Time Unknown"));
  assert.ok(html.includes("Native macOS verification is pending."));
  assert.ok(html.includes("Planning: plan"));
  assert.ok(html.includes("Execution: goal"));
  assert.ok(html.includes("does not prove task completion"));
});

test("activity HTML keeps source content inert and generated anchors local", () => {
  const report = fixture(), attack = '<script>alert("x")</script><img src="https://example.invalid/x" onerror="alert(1)">';
  report.taskId = attack;
  report.entries[0]!.text = attack;
  report.entries[0]!.id = '" onclick="alert(1)';
  report.entries[0]!.sources[0]!.path = "javascript:alert(1)";
  report.relations[0]!.to = report.entries[0]!.id;
  const html = renderActivityHtml(report);
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img"), false);
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("javascript:alert(1)"));
  assert.equal(/href="javascript:/u.test(html), false);
  assert.equal(/<[^>]+\ssrc=/u.test(html), false);
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('href="#entry-1"'));
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/gu)].map(match => match[1]));
  for (const match of html.matchAll(/href="#([^"]+)"/gu)) assert.ok(ids.has(match[1]), `Missing anchor ${match[1]}`);
});

test("activity HTML retains missing source and relationship uncertainty", () => {
  const report = fixture();
  report.entries[0]!.sources = [];
  report.relations[0]!.status = "evidence-unavailable";
  report.relations[0]!.to = "missing-entry";
  const html = renderActivityHtml(report);
  assert.ok(html.includes("Evidence Unavailable: no source references were recorded."));
  assert.ok(html.includes("missing-entry (Entry Unavailable)"));
  assert.ok(html.includes("Evidence Unavailable"));
  assert.ok(html.includes("does not independently establish a fix or verification"));
});

test("empty activity stays explicit without inventing successful completion", () => {
  const report = fixture();
  report.runs = []; report.entries = []; report.relations = []; report.gaps = [];
  const html = renderActivityHtml(report);
  assert.ok(html.includes("No Activity Captured"));
  assert.ok(html.includes("No Runs Captured"));
  assert.ok(html.includes("does not establish complete capture"));
  assert.equal(html.includes("All Checks Passed"), false);
});

test("Order labels preserve source statements and stored role identifiers", () => {
  for (const [role, title] of Object.entries({coordinator:"👑 Vizier", architect:"📐 Architect", researcher:"🔎 Researcher", designer:"🎨 Designer", developer:"🔨 Builder", qa:"🔍 Inquisitor", security:"🛡️ Watchman", documentation:"📜 Archivist", gatekeeper:"🗝️ Gatekeeper", scribe:"🪶 Scribe", sage:"🦉 Sage", chief:"👑 Vizier", research:"🔎 Researcher", builder:"🔨 Builder"})) {
    const report = fixture();
    report.entries[0]!.role = role;
    report.entries[0]!.text = "[QA] Original statement.";
    const before = structuredClone(report);
    const html = renderActivityHtml(report);
    assert.ok(html.includes(`[${title}]`));
    assert.ok(html.includes("[QA] Original statement."));
    assert.deepEqual(report, before);
  }
});
