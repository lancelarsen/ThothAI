import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_ROLES, canonicalAgentRole, roleFromInput, roleSkillNames, DOCUMENT_OWNERS, DOCUMENT_TOPICS, foundationSchema,
  validateAuthorityMap, validateCapabilityProbe, validateEvidenceReference,
  validateProjectIdentity, validateProjectRelativePath, validateSourceReference,
  type AuthorityMapV1, type CapabilityProbeV1, type ValidationResult,
} from "../src/index.js";

const time = "2026-11-19T20:00:00Z";
const digest = "a".repeat(64);

function authorityMap(): AuthorityMapV1 {
  return {
    schemaVersion: 1, recordType: "authority-map", projectId: "project-thoth",
    entries: DOCUMENT_TOPICS.map((topic) => {
      const path = `${topic.toUpperCase().replaceAll("-", "_")}.md`;
      return {
        topic, owner: DOCUMENT_OWNERS[topic], status: "active", canonicalPath: path,
        sources: [{ kind: "project-file", path, sha256: digest }],
        readWhen: ["Before changing this topic"], updateWhen: ["When its authority changes"],
      };
    }),
  };
}

function probe(): CapabilityProbeV1 {
  return {
    schemaVersion: 1, recordType: "capability-probe", projectId: "project-thoth",
    checkoutId: "checkout-one", taskId: "foundation", recordedAt: time,
    host: { name: "codex", surface: "cli", version: "fixture", platform: "win32" },
    capabilities: [{
      capabilityId: "explicit-skill", availability: "available", configuration: "configured",
      exercise: "passed", evidenceIds: ["execution-one"], notes: "A controlled fixture invoked the skill.",
    }],
    evidence: [{
      evidenceId: "execution-one", kind: "execution", outcome: "passed", observedAt: time,
      source: { kind: "project-file", path: "tests/evidence/skill.json", sha256: digest },
      summary: "The fixture marker was produced by the invoked procedure.",
    }],
  };
}

function rejected<T>(result: ValidationResult<T>): void {
  assert.equal(result.valid, false, "invalid input was accepted");
  if (!result.valid) assert.ok(result.issues.length > 0, "rejection must explain its cause");
}

test("complete authority maps preserve all agreed topics and owners", () => {
  assert.equal(DOCUMENT_TOPICS.length, 15);
  assert.equal(AGENT_ROLES.length, 11);
  const input = authorityMap();
  const before = structuredClone(input);
  assert.equal(validateAuthorityMap(input).valid, true);
  assert.deepEqual(input, before);
});

test("existing guides can own more than one topic without generating duplicate manuals", () => {
  const input = authorityMap();
  for (const entry of input.entries) {
    entry.canonicalPath = "docs/project-guide.md";
    entry.sources = [{ kind: "project-file", path: "docs/project-guide.md", sha256: digest }];
  }
  assert.equal(validateAuthorityMap(input).valid, true);
});

test("unknown and inapplicable topics require an explicit reason, not fabricated content", () => {
  const input = authorityMap();
  input.entries[2] = {
    topic: "design", owner: "designer", status: "not-applicable", reason: "No application UI exists.",
    sources: [], readWhen: ["Before introducing a UI"], updateWhen: ["A UI is introduced"],
  };
  assert.equal(validateAuthorityMap(input).valid, true);
  const withoutReason: unknown = { ...input, entries: input.entries.map(({ reason: _reason, ...entry }) => entry) };
  rejected(validateAuthorityMap(withoutReason));
});

test("duplicate topics cannot hide a missing authority", () => {
  const input = authorityMap();
  input.entries[14] = structuredClone(input.entries[0]!);
  rejected(validateAuthorityMap(input));
  rejected(validateAuthorityMap({ ...authorityMap(), entries: authorityMap().entries.slice(0, 14) }));
});

test("a topic's accountable owner cannot be reassigned silently", () => {
  const input = authorityMap();
  input.entries[0]!.owner = "researcher";
  rejected(validateAuthorityMap(input));
});

test("active authorities need an actual mapped source and canonical path", () => {
  const input = authorityMap();
  input.entries[0]!.sources = [];
  rejected(validateAuthorityMap(input));
  const missingPath = authorityMap();
  const { canonicalPath: _canonicalPath, ...entry } = missingPath.entries[0]!;
  rejected(validateAuthorityMap({ ...missingPath, entries: [entry, ...missingPath.entries.slice(1)] }));
});

test("case aliases are rejected but exact path reuse remains valid", () => {
  const input = authorityMap();
  input.entries[1]!.canonicalPath = "agents.md";
  rejected(validateAuthorityMap(input));
  const sourceAlias = authorityMap();
  sourceAlias.entries[1]!.sources = [{ kind: "project-file", path: "agents.md", sha256: digest }];
  rejected(validateAuthorityMap(sourceAlias));
});

test("portable project paths reject escape and Windows aliasing forms", () => {
  for (const path of [
    "", "/tmp/escape.md", "../escape.md", "a/../escape.md", "./AGENTS.md", "a//b.md",
    "C:/escape.md", "C:escape.md", "\\\\server\\share\\a.md", "docs\\a.md", "docs/file.md:stream",
    "docs/CON.md", "NUL", "com1.txt", "LPT\u00b9.txt", "docs/trailing. ", "docs/a.", "docs/b ",
    "docs/a\u0000.md", "docs/<file>.md", "docs/question?.md", "docs/cafe\u0301.md",
  ]) {
    assert.equal(validateProjectRelativePath(path).valid, false, path);
  }
  for (const path of ["AGENTS.md", ".thoth/context-map.json", "docs/My Project.md", "docs/caf\u00e9.md", "docs/conventions.md"]) {
    assert.equal(validateProjectRelativePath(path).valid, true, path);
  }
  rejected(validateProjectRelativePath(12));
});

test("path restrictions also apply to authority and evidence source records", () => {
  const input = authorityMap();
  input.entries[0]!.canonicalPath = "../AGENTS.md";
  rejected(validateAuthorityMap(input));
  rejected(validateSourceReference({ kind: "project-file", path: "../evidence.json", sha256: digest }));
});

test("record validators reject unknown fields and unsupported versions without coercion", () => {
  for (const schemaVersion of [0, 2, "1", null]) {
    rejected(validateAuthorityMap({ ...authorityMap(), schemaVersion }));
    rejected(validateCapabilityProbe({ ...probe(), schemaVersion }));
  }
  rejected(validateAuthorityMap({ ...authorityMap(), installEverything: true }));
  rejected(validateCapabilityProbe({ ...probe(), complete: true }));
  rejected(validateProjectIdentity({ schemaVersion: 2, recordType: "project-identity", projectId: "p", checkoutId: "c", createdAt: time }));
});

test("project and checkout identities remain separate and dates are validated", () => {
  const identity = { schemaVersion: 1, recordType: "project-identity", projectId: "project-thoth", checkoutId: "checkout-two", createdAt: time };
  assert.equal(validateProjectIdentity(identity).valid, true);
  const { checkoutId: _checkoutId, ...withoutCheckout } = identity;
  rejected(validateProjectIdentity(withoutCheckout));
  rejected(validateProjectIdentity({ ...identity, projectId: "../other" }));
  rejected(validateProjectIdentity({ ...identity, createdAt: "2026-02-30T00:00:00Z" }));
});

test("source identity requires exact file digests or explicit external/event coordinates", () => {
  assert.equal(validateSourceReference({ kind: "external-url", url: "https://example.com/spec", revision: "v1" }).valid, true);
  assert.equal(validateSourceReference({ kind: "host-event", sessionId: "session-one", eventId: "event-one" }).valid, true);
  rejected(validateSourceReference({ kind: "project-file", path: "evidence.json", sha256: "not-a-digest" }));
  rejected(validateSourceReference({ kind: "external-url", url: "file:///etc/passwd" }));
  rejected(validateSourceReference({ kind: "host-event", eventId: "event-one" }));
});

test("a configured capability can honestly remain unexercised", () => {
  const input = probe();
  input.capabilities[0]!.exercise = "not-run";
  input.capabilities[0]!.evidenceIds = [];
  input.evidence = [];
  assert.equal(validateCapabilityProbe(input).valid, true);
});

test("successful exercise requires a resolved execution record, not inspection or prose", () => {
  assert.equal(validateCapabilityProbe(probe()).valid, true);
  const missing = probe();
  missing.evidence = [];
  rejected(validateCapabilityProbe(missing));
  const inspection = probe();
  const { outcome: _outcome, ...evidence } = inspection.evidence[0]!;
  inspection.evidence[0] = { ...evidence, kind: "inspection" };
  rejected(validateCapabilityProbe(inspection));
  const emptyRefs = probe();
  emptyRefs.capabilities[0]!.evidenceIds = [];
  rejected(validateCapabilityProbe(emptyRefs));
});

test("failed execution cannot support a passing claim", () => {
  const input = probe();
  input.evidence[0] = { ...input.evidence[0]!, kind: "execution", outcome: "failed" };
  rejected(validateCapabilityProbe(input));
  input.capabilities[0]!.exercise = "failed";
  assert.equal(validateCapabilityProbe(input).valid, true);
});

test("passing execution cannot be reported as unavailable or unconfigured", () => {
  const unavailable = probe();
  unavailable.capabilities[0]!.availability = "unavailable";
  rejected(validateCapabilityProbe(unavailable));
  const unconfigured = probe();
  unconfigured.capabilities[0]!.configuration = "not-configured";
  rejected(validateCapabilityProbe(unconfigured));
});

test("duplicate IDs cannot redirect evidence or hide a conflicting capability", () => {
  const duplicatedEvidence = probe();
  duplicatedEvidence.evidence.push({ ...duplicatedEvidence.evidence[0]!, kind: "execution", outcome: "failed" });
  rejected(validateCapabilityProbe(duplicatedEvidence));
  const duplicatedCapability = probe();
  duplicatedCapability.capabilities.push({ ...duplicatedCapability.capabilities[0]!, exercise: "not-run" });
  rejected(validateCapabilityProbe(duplicatedCapability));
});

test("an inspection or user statement cannot carry an execution result", () => {
  rejected(validateEvidenceReference({ ...probe().evidence[0]!, kind: "user-statement" }));
  const { outcome: _outcome, ...noOutcome } = probe().evidence[0]!;
  rejected(validateEvidenceReference(noOutcome));
});

test("validation rejects accidental inputs without rewriting them", () => {
  const input = { ...probe(), schemaVersion: "1", extra: "keep-me" };
  const before = structuredClone(input);
  rejected(validateCapabilityProbe(input));
  assert.deepEqual(input, before);
  rejected(validateAuthorityMap(null));
  rejected(validateAuthorityMap([]));
});

test("schema export identifies the dialect and cannot mutate compiled validation", () => {
  assert.equal(foundationSchema.$schema, "https://json-schema.org/draft/2020-12/schema");
  const old = foundationSchema.$defs.authorityMap.properties.schemaVersion.const;
  foundationSchema.$defs.authorityMap.properties.schemaVersion.const = 99;
  assert.equal(validateAuthorityMap(authorityMap()).valid, true);
  foundationSchema.$defs.authorityMap.properties.schemaVersion.const = old;
});


test("renamed roles are canonical while stored authority owners remain unchanged", () => {
  assert.ok(AGENT_ROLES.includes("developer"));
  assert.ok(AGENT_ROLES.includes("scribe"));
  assert.ok(!AGENT_ROLES.some(role => String(role) === "builder" || String(role) === "historian" || String(role) === "scrive"));
  const input = authorityMap();
  input.entries.find(entry => entry.topic === "development")!.owner = "builder";
  input.entries.find(entry => entry.topic === "learnings")!.owner = "historian";
  const before = JSON.stringify(input);
  assert.equal(validateAuthorityMap(input).valid, true);
  assert.equal(JSON.stringify(input), before);
});

test("Scribe canonicalizes both legacy role names without rewriting authority records", () => {
  for (const legacy of ["scrive", "historian"] as const) {
    assert.equal(canonicalAgentRole(legacy), "scribe");
    const input = authorityMap();
    input.entries.find(entry => entry.topic === "learnings")!.owner = legacy;
    const before = JSON.stringify(input);
    assert.equal(validateAuthorityMap(input).valid, true);
    assert.equal(JSON.stringify(input), before);
  }
});

test("current labels and prior picker names route to stable IDs without changing stored records",()=>{
  for(const [role,name] of [["coordinator","Vizier"],["developer","Builder"],["qa","Inquisitor"],["security","Watchman"],["documentation","Archivist"]] as const){
    assert.equal(roleFromInput(name),role);
    assert.equal(roleFromInput(name.toLowerCase()),role);
    assert.equal(roleFromInput(role),role);
    assert.deepEqual(roleSkillNames(role),[`thoth-${name.toLowerCase()}`,...(role==="coordinator"?["thoth-chief"]:[]),`thoth-${role}`]);
  }
  assert.equal(roleFromInput("Chief"),"coordinator");
  assert.equal(roleFromInput("unrecognized"),"unrecognized");
});
