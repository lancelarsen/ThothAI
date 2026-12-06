# Structured Specialist Coordination

Use this procedure for substantive work that needs specialist results integrated against a shared task. Keep a trivial edit proportionate. The host still selects and runs agents; this procedure does not create a native goal or supply new permissions.

## Visible Coordination

Apply this section before any actual specialist dispatch, including a small planning review. The structured records below remain for substantive work; this visibility check alone does not require JSON records or helper calls.

Use short role task names where the host exposes that field: `architect`, `research`, `qa`, and the corresponding short names for other roles. Put task details in the assignment, not a suffix such as `qa_keyboard`. Use `[Researcher]` in authored messages and capitalize `[QA]`.

Supply the applicable role charter, objective, scope, owned paths, evidence needs, and stopping condition. Require each participating specialist to send a brief start update and a result or blocker in first person under its actual role label. For longer work, send meaningful milestones as they occur. Use the host's parent-message facility when available; child-only commentary may not reach the main conversation. Do not dispatch extra roles merely to fill a reporting quota.

Coordinator relays received start updates, meaningful milestones, recording notices, and results or blockers into the main conversation promptly, before its own synthesis. Preserve the specialist's first-person perspective, actual role label, meaning, and file links. Tool output, collapsed activity banners, child threads, and assignment announcements do not substitute for these visible messages. Combine duplicate updates without losing substantive findings. If only a final finding arrived, relay it and report the missing start update; do not invent one retrospectively. Do not present a primary-agent role pass as a separate review. Keep Coordinator synthesis under `[Coordinator]` and attribute the specialist's contribution.

After successfully recording or correcting a rule, decision, or lesson, the author announces what was saved and provides a clickable Markdown link to the actual file, preferably its relevant line or section when supported. In Codex desktop, use a Markdown link with an absolute file target and an optional colon followed by the line number. Verify the saved content before saying it was recorded. Preserve privacy boundaries; for a non-file learning record, give its supported locator and report any unavailable file link instead of inventing a Markdown file. Proposed, unsaved, failed, and partially saved records stay explicit. This reporting rule does not authorize new writes, require a lesson for every task, or require announcing every routine code edit.

Before completion, compare participating specialists with the actual main-conversation messages: each needs a relayed start and result or blocker; any actual recording needs its verified-content notice and file link where available. Request missing reports from a running specialist when feasible, and report unavailable updates honestly. Static instruction checks establish distribution, not runtime compliance. This procedure does not supply a host message interceptor or guarantee the desktop's rendering.

Record the actual dispatch identity when available. Generated activity titles, capitalization, unique-name constraints, and tool-visible labels may be outside the assistant's control; report a relevant limit without claiming to have renamed the host activity. Labels alone do not prove execution. Follow the installed delegation policy; unavailable required delegation does not authorize silent substitution with a role pass.

## Focus the Specialist's Context

Before every dispatch, prepare a concise assignment using the relevant project sources. Scale it to the task; a small review needs no additional record or helper call. Include:

- The objective, acceptance criteria, owned paths, dependencies, and stopping condition.
- The applicable role charter, authoritative guides, and exact source files or sections to inspect.
- Current approved decisions that constrain this assignment, with their source references.
- Relevant rejected or superseded alternatives and the recorded reasons, clearly labeled as history rather than current instructions.
- Open questions, assumptions, conflicting evidence, and missing context that could affect the result.

Do not copy the entire project history into the assignment. Link to supporting records and include enough rationale to avoid repeating a settled debate. Do not invent a rejection reason or turn an assumption into an approved decision. Current user direction and project authorities take precedence over historical summaries; surface unresolved conflicts before dependent work.

For example, Designer needs the approved layout and existing UI reference; QA needs the final change, acceptance criteria, and verification limits; Scribe needs the decision, rationale, source, and any superseded record. Select context for the actual assignment rather than using a fixed packet for every role.

Tell the specialist to inspect missing sources within its authorized read scope and ask Coordinator for context it cannot obtain. The request should identify what is missing and which conclusion or action depends on it. Continue independent work where possible; keep dependent work unresolved until the gap is answered. Coordinator supplies a sourced clarification or seeks the user's decision when needed, then updates the existing task handoff if the answer changes shared context.

This is an assignment procedure, not a context-isolation mechanism. The host may still supply inherited conversation history. Use a narrower context option only when actually supported and suitable; report the observed behavior without claiming that a focused brief removes inherited history or changes permissions.

## Prepare the Assignment

Inspect the existing task and current sources. Record a version 1 `task-brief` with project/checkout/task identities, objective, reported entry procedure and mode, source snapshot, authoritative references, acceptance criteria with accountable roles, selected dispatches, capability observations, and evidence. A snapshot contains normalized project-relative file paths with SHA-256 bytes, or null for an observed absent file, plus the canonical snapshot digest.

Each dispatch names its ID, role, actual intended mode (`independent-agent` or `role-pass`), objective, read/write paths, acceptance IDs, dependencies, required capabilities, and stopping condition. Assign exact files where possible. A directory scope is not proof that every file was reviewed. Keep shared writes serialized through dependencies and preserve unrelated user changes. Planning and review assignments do not authorize application writes.

Use the compatible helper's versioned record contract when available. Verify the brief before dispatch; do not invent digests or describe a listed provider as exercised. Missing provider evidence remains a gap. Reuse existing task records rather than starting another progress database.

## Dispatch and Observe

Use the available host delegation tool with the brief's relevant context and owned paths. Record the actual returned task/agent identity if available. Show short role names and relay the specialist's own updates. A role pass is not an independent review. A reported identifier alone does not authenticate execution.

Wait on the actual operation when it is running. An observation timeout does not justify starting another copy. Reconcile uncertain outcomes before retries. Do not recursively start the whole Thoth workflow from a specialist assignment.

## Return Evidence

The specialist returns a version 1 `specialist-result` bound to the exact brief digest and task/dispatch identities. Include attempt ID, role, actual execution mode and optional host-agent ID, status, summary, reviewed snapshot, artifacts with before/after hashes, evidence, findings, acceptance judgments, unresolved work, proposed learning, and next action. Use empty lists where there are no artifacts or learning proposals; never invent either to fill a record.

Reference evidence by ID and distinguish execution results from inspection and user statements. Identify required findings explicitly. Return only assigned acceptance judgments. The reviewed snapshot describes the files actually reviewed, which may differ from the preparation snapshot after authorized implementation. Record absent files explicitly; do not omit them to hide a deletion.

## Integrate

Where the trusted compatible helper supplies it, run `coordinate assess --project <directory> --request <relative-json-path> --json`. The request contains exactly `brief` and `results`. Keep private request material in an appropriate project-local excluded task location. The helper reads referenced current files; it does not execute specialists, tests, or writes.

Select one result attempt per dispatch deliberately and preserve other attempts as historical evidence. A result from an earlier brief, an unassigned judgment, a required finding, stale evidence, conflicting ownership, or missing capability must remain visible. Do not change an acceptance criterion merely to make the result pass.

`ready-for-coordinator-review` is an integration checkpoint. Coordinator must still inspect the evidence, confirm actual host behavior, check the full user objective, maintain the existing handoff, and perform the authorized scoped check-in. `completionProven` remains false. If the helper lacks this command, follow the same checks as an explicit manual role pass and report that machine assessment was unavailable; do not fetch or upgrade a helper implicitly.
