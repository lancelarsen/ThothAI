# Default Skill Coverage

Owner: Coordinator, with Researcher reviewing providers. Read during full project setup and when reviewing baseline coverage. A listed capability or valid profile is not proof that its provider has been installed, activated, or exercised.

## Baseline and Project Additions

Every Thoth project should receive a small default capability set, including humanized writing. Inspect existing providers first. Reuse a compatible installed provider, use an applicable packaged Thoth procedure, or propose installing a reviewed missing provider through the authorized setup workflow. Avoid duplicate skills and preserve project rules, approved plans, writing preferences, and actual host permissions. No extra confirmation is required for a resolved default within an already authorized setup.

| Capability | Responsible Roles | Trigger and Expected Result |
|---|---|---|
| Humanized Writing | Documentation; any role writing prose | Draft or revise prose in the project's voice while preserving facts, uncertainty, names, links, and explicit formatting preferences. |
| Context Continuity | Coordinator; Scribe | Maintain enough task state to resume after an interruption or context transition. |
| Skill Discovery | Researcher | Review local coverage and relevant external candidates during discovery and substantive planning, reusing a current same-request review. |
| Systematic Debugging | Developer; relevant specialists | Reproduce a failure, investigate its cause, test a bounded hypothesis, and verify the resulting fix. |
| Verification Before Completion | QA; Coordinator; relevant owners | Match completion claims to applicable evidence against the final source state and state remaining gaps. |
| Source-Backed Research | Researcher; relevant specialists | Resolve consequential uncertainty with current primary sources and distinguish findings from adopted project rules. |
| Decision and Handoff Recording | Scribe; task lead | Record meaningful decisions with sources and rationale when known; keep the active handoff current. |
| Git Hygiene | Coordinator; Gatekeeper | Preserve unrelated work, stage intended changes, and follow the project's check-in and release authorization. |

These are capability requirements, not eight additional public commands. Existing Thoth workflows may supply several of them. Framework, UI/browser, database, cloud, and deployment providers are selected for the project's actual needs. Skill-authoring tools are needed when creating skills; low-level context optimization is an optional reference when the host exposes the necessary controls.

For applicable UI planning, add an image-generation capability review for Designer's [Eight UI Concepts](../../thoth-plan/SKILL.md#explore-eight-ui-concepts). Reuse an available compatible provider and inspect its real output capabilities. This conditional project addition does not change the fixed eight-capability baseline schema below or imply that a generation service is installed.

## Provider Selection and Installation

Apply the [project skill review](discovery-workflow.md#research-project-skills) to each baseline capability. Record its actual provider, source/revision or content identity, inspected supporting resources, applicable license when distributing, compatibility, prerequisites, and readiness. Keep discovered, selected, installed, available, configured, and exercised states distinct. A missing required provider remains an explicit setup gap; an unresolved default does not prohibit unrelated work whose prerequisites are satisfied.

The external candidates reviewed for this baseline are selection evidence, not a fixed dependency list. Preserve a working existing provider unless a replacement is justified. A material adaptation has its own identity and evidence; upstream popularity does not establish the derivative's quality. Do not install an entire competing orchestration framework to obtain one utility procedure, alter global host configuration, or execute an unreviewed update-all command.

Resolve same-name collisions and review exact installation scope before applying changes. Include resources needed by the selected procedure, preserve redistribution notices, and report unsupported host/platform requirements. Repeated setup should preserve the privately recorded selection and review its current source. Updates follow the project's versioned reconciliation workflow and preserve local adaptations.

## Full Default Profile

Check the selected trusted helper's actual contract exports before constructing records. Setup workflow version 3 carries the version 1 workflow fields plus `baseline`; version 4 carries the same full profile with explicit delegated mode instead of role passes. That baseline is `BaselineProfileV2`: `schemaVersion: 2`, `profile: "thoth-defaults"`, `revision: 2`, and `capabilities` containing exactly eight unique `{capabilityId, selection}` entries. Follow [reviewed records](records.md#reviewed-default-records) for the separate host-delegation binding; the eight default skills do not themselves establish child-agent execution.

| Capability ID | Fixed Procedure ID |
|---|---|
| `writing.humanized` | `thoth.humanize` |
| `context.continuity` | `thoth.context-continuity` |
| `skills.discovery` | `thoth.skill-discovery` |
| `debugging.systematic` | `thoth.systematic-debugging` |
| `verification.before-completion` | `thoth.completion-verification` |
| `research.source-backed` | `thoth.source-backed-research` |
| `records.decisions-and-handoffs` | `thoth.decisions-and-handoffs` |
| `git.hygiene` | `thoth.git-hygiene` |

Each selection has one of these shapes:

- `{selection: "default"}` leaves a review gap. A fresh implicit workflow version 1 now produces eight such gaps. A familiar provider name or prior private selection does not supply a current compatibility review.
- `{selection: "procedure", procedureId, review}` selects the fixed packaged procedure after inspecting its required resources and fit for this project.
- `{selection: "reuse", providerId, source, entrypointSha256, resources, review}` selects an existing inspected catalog provider. `source` contains `kind: "codex-catalog"`, the observed name, scope (`user`, `repo`, `system`, or `admin`), and absolute `SKILL.md` path. `resources` contains relative path/SHA-256 pairs beneath that skill's root.

Both explicit choices require `review: {proposalDigest, sourceDigest, status: "compatible", summary}`. Write a specific summary of the inspected source's fit, restrictions, and applicable project rules. Inspect the full required resource set before making that assertion. Do not invent a host event or project-relative source to represent a user-global provider. The resolver requires a unique enabled current catalog match and checks exact resource bytes; omitted local references, disabled sources, ambiguous names, and conflicting workflow owners remain gaps.

Use the shipped `DEFAULT_PROCEDURES` registry and its digest functions as described in [Reviewed Default Records](records.md#reviewed-default-records). Do not reproduce the registry from this table, guess hashes, or automatically stamp every procedure compatible. Packaged procedures may share resources. The writing utility requires both `SKILL.md` and `LICENSE.txt`; preserve both, and do not emit it when a reviewed existing writer is selected.

Keep configured coverage separate from task readiness. A result can resolve all eight selected sources while reporting a command, browser, Git repository, trusted helper, or private store prerequisite as unknown or unavailable. Evidence for an available or unavailable prerequisite must identify actual inspection or execution. Missing evidence stays unknown; a readable procedure does not supply the tool. Exercise remains `not-run` until an actual operation has its own evidence. Unresolved semantic provider bindings still block setup; continue unrelated work where its prerequisites are satisfied.

## Legacy Writing and Updates

### Writing Profile

Legacy baseline version 1 remains writing-only. Explicit setup workflow version 2 carries `baseline: {schemaVersion: 1, profile: "thoth-defaults", revision: 1, writing}`. Its choices remain `selection: "default"`, `selection: "packaged"` with `assetId: "thoth-humanize"`, or `selection: "reuse"` with `providerId`, catalog `source`, and the legacy `review` containing `entrypointSha256`, `resources`, and `compatibility: {status: "compatible", summary}`. These are different fields from the full profile; do not mix the schemas or describe writing-only coverage as eight resolved defaults.

Existing legacy installations retain their prior profile until an explicit supported update. An installed full profile cannot be downgraded with a writing-only request. Use the pinned helper's supported sync workflow for an installed update; ordinary setup must not bypass helper mismatch, sync ownership, or detached-state guards. Recover prior identities from supported private installed-state handling, never by treating an edited project manifest as authority. Reinspect affected sources and refresh the proposal-bound review without silently replacing the chosen provider. An intentionally removed required resource remains a gap until the reviewed update explicitly resolves it.

## Context Continuity

Load skill metadata and relevant references progressively. Making a baseline available does not mean placing every skill's full instructions in every task context.

The core plan/goal workflows supply [Context Continuity](../../thoth-goal/references/context-continuity.md) through the existing task handoff. Use that shared procedure for checkpoint contents, source and lifecycle reconciliation, live operation checks, write-prohibited planning, and continuation. Do not install a competing planner or create another global summary for the same task.

The host controls native conversation compaction. This procedure does not supply a compaction hook, token counter, context replacement API, or access to unobserved messages. Use such capabilities only when actually exposed and verified. Maintain checkpoints without waiting for an event the host may never expose.

## Acceptance Still Required

Verify fresh setup, reuse of existing compatible providers, conflicting names/rules, missing prerequisites, supported Windows commands, repeat setup, and reviewed updates. Exercise positive and near-negative triggers with the installed assets. Verify continuity against a known objective, changed files, evidence, unresolved work, and retired or removed guidance. A valid manifest, copied skill, or passing Markdown check alone does not prove the defaults work.
