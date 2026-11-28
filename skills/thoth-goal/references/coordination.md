# Structured Specialist Coordination

Use this procedure for substantive work that needs specialist results integrated against a shared task. Keep a trivial edit proportionate. The host still selects and runs agents; this procedure does not create a native goal or supply new permissions.

## Visible Coordination

Apply this section before any actual specialist dispatch, including a small planning review. The structured records below remain for substantive work; this visibility check alone does not require JSON records or helper calls.

Use short role task names where the host exposes that field: `architect`, `research`, `qa`, and the corresponding short names for other roles. Put task details in the assignment, not a suffix such as `qa_keyboard`. Use `[Researcher]` in authored messages and capitalize `[QA]`.

Supply the applicable role charter, objective, scope, owned paths, evidence needs, and stopping condition. Ask the specialist to write its own updates and findings in first person under its actual role label.

Relay a meaningful received specialist update or finding under that role label, preserving its first-person perspective and source. A returned final finding can supply the relay when no intermediate update arrived. Do not invent updates or present a primary-agent role pass as a separate review. Keep Coordinator synthesis under `[Coordinator]` and attribute the specialist's contribution.

Record the actual dispatch identity when available. Generated activity titles, capitalization, unique-name constraints, and tool-visible labels may be outside the assistant's control; report a relevant limit without claiming to have renamed the host activity. Labels alone do not prove execution. Follow the installed delegation policy; unavailable required delegation does not authorize silent substitution with a role pass.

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
