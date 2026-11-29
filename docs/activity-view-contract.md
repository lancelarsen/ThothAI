# Local Activity View

Owner: Architect. Read for the task activity interface, source selection, and presentation semantics.

## Purpose

One read-only task view connects planning and execution runs, specialist attempts, findings, changes, checks, and commit references. It reuses existing [coordination records](../packages/contracts/src/coordination.ts) and explicitly selected source exports. It preserves missing evidence and reported attribution. It does not create another task database, start agents, activate native modes, record new history, or establish completion.

## Command

```text
thoth activity --project <directory> --request <relative-json-path> [--source-root <export-directory>] [--json | --html]
```

The default output is readable text. JSON returns an `activity-report`; HTML is a self-contained local page with expandable evidence and internal relationship navigation. All formats go to stdout. Exit 0 means a bounded report rendered, including any gaps; invalid inputs or unsafe reads fail with exit 2. A successful report always retains `completionProven: false`.

The request is read inside the explicit project. File references select either `project` or `source`; the latter uses the explicit `--source-root`, defaulting to the project. Use an external private source root for retained history exports. No path is executed, fetched, or automatically discovered. The command writes nothing; any shell redirection is a separate caller-controlled write. Save private HTML and exports outside Git and disposable checkouts.

## Request

The authoritative types and validation are in [activity.ts](../packages/contracts/src/activity.ts). Every field in this example is required; hashes below are placeholders to replace with the actual file SHA-256.

```json
{
  "schemaVersion": 1,
  "recordType": "activity-request",
  "projectId": "example-project",
  "taskId": "example-task",
  "runs": [
    {"id": "plan", "source": {"root": "source", "path": "plan.json", "sha256": "REPLACE_WITH_SHA256"}},
    {"id": "goal", "source": {"root": "source", "path": "goal.json", "sha256": "REPLACE_WITH_SHA256"}}
  ],
  "events": [],
  "relations": [],
  "gaps": ["Only the selected records are included; full host capture is unavailable."]
}
```

Each run source contains exactly `brief` and `results`, using the existing version 1 coordination contracts. Briefs must belong to the selected project/task. Results must match their exact brief digest, checkout, task, dispatch, role, and execution mode. All supplied attempts are retained; the view never chooses the most favorable attempt. Existing current-file observations reveal stale reviewed sources. A declared assignment is not evidence that an agent started.

An optional event selects text from an observed file. `pointer: null` selects the whole UTF-8 text file; a JSON pointer selects a string from a JSON export. For example:

```json
{
  "id": "qa-message",
  "runId": "goal",
  "kind": "message",
  "role": "qa",
  "actualMode": "independent-agent",
  "occurredAt": null,
  "representation": "selected-text",
  "source": {"root": "source", "path": "history-export.json", "sha256": "REPLACE_WITH_SHA256"},
  "pointer": "/observations/0/payload/text"
}
```

Use the actual shape of the selected export, not a guessed pointer. Events support `message`, `started`, `change`, `verification`, `commit`, and `gap`. Metadata, including role, execution mode, representation, and occurrence time, is explicitly declared and does not authenticate authorship. Null time stays unknown. Selected text is copied without rewriting it into first person. A reported specialist summary is labeled separately from source-file selections.

Use existing history list/read tools to obtain supported archive exports; preserve their coverage limits in the request. This view validates selected file bytes, not archive membership. It does not read raw private-store internals or supply an automatic history connector. Missing/stale sources withhold selected text and expose the gap. It never substitutes current bytes for an expected historical version silently.

## Evidence And Relationships

Stable entry IDs identify the selected run and record location:

| Entry | ID |
| --- | --- |
| Task Brief | `<run>:brief` |
| Assignment | `<run>:dispatch:<dispatchId>` |
| Specialist Attempt | `<run>:attempt:<attemptId>` |
| Finding | `<run>:finding:<attemptId>:<findingId>` |
| Artifact | `<run>:artifact:<attemptId>:<arrayIndex>` |
| Selected Event | `<run>:event:<eventId>` |

Relationships name `from`, `to`, and one of `addresses`, `verifies`, or `included-in`, with an ID and hash-bound file source plus nullable JSON pointer. The selected receipt must contain exactly the same `from`, `to`, and `kind` fields. For example, a change event can `addresses` a finding, a verification event can `verifies` the change, and the change can be `included-in` a commit event. All are reported relationships; source-byte agreement does not prove semantic resolution. Missing relation evidence is labeled unavailable.

Each entry carries its source path, expected hash, locator, and source status. External URLs and host references remain inert evidence descriptions. Commit events are source-backed references, not independent Git-object verification. Findings remain visible after linked changes or later successful reviews. This view does not run the separate current-attempt coordination assessment.

## Bounds And Safety

Version 1 bounds requests to 1 MiB, individual source reads to 8 MiB, aggregate input to 32 MiB, 32 runs, 256 events, 256 relationships, and 512 files. Projection also limits entries to 4,096 and their aggregate payload to 16 MiB. Existing coordination record bounds also apply. The shared artifact resolver enforces normalized paths and descendant containment. Files are checked again after projection; this is a bounded observation, not an atomic filesystem snapshot or hostile-concurrency guarantee. Hash-only comparisons support binary assets without decoding them as text.

HTML escapes source text and uses only generated internal anchors, native disclosure elements, and inline styling. It loads no scripts, network resources, or source URLs. Terminal output escapes control sequences; invalid source errors do not echo private JSON fragments. Displayed order is record grouping, not proof of execution chronology. Report observation time is distinct from occurrence time. No redaction beyond the selected source is performed; use appropriately redacted exports.

## Verification

Meaningful checks cover planning plus execution, repeated attempts, unknown times, absent results, foreign identities, stale evidence, safe reads, exact selected text, receipt matching, inert HTML, and actual CLI behavior. Real-browser desktop/narrow and keyboard checks supplement unit tests. The published source passed 32 activity and coordination tests on Windows. Real-browser desktop/narrow layout, keyboard expansion, and live anchor navigation remain unverified. The view uses explicit source selection and does not automatically capture conversations.
