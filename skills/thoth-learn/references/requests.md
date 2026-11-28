# Learning Requests and Retrieval

Read this reference when calling the initial learning helper. Use the already selected trusted helper and its actual help. Missing initialization or a changed helper pin is a prerequisite gap, not a reason to run setup automatically.

## Commands

```text
thoth learn --project <directory> --storage <existing-external-directory> --request-stdin --json
thoth learn --project <directory> --storage <existing-external-directory> --request <project-relative-json-path> --json
thoth recall --project <directory> --storage <existing-external-directory> --project-id <id> --role <role> --query <text> --scope <directory-or-dot> --json
```

Pipe the exact request JSON to the stdin form; do not pass both input forms. A request file must be in the selected project and within the supported read boundary. Recall also accepts `--decision <key>`, `--history`, `--branch <name>`, and `--version <version>` when relevant. Role is required in this initial bounded reader. To retrieve relevant records from another role, make another scoped read; do not silently search unrelated projects.

The writer and removal-aware reader require an already initialized Windows/NTFS workspace and its established external storage. They check logical project/checkout identity and pending installation work. Recall validates existing private removal state without initialization or repair; missing storage or invalid state must not return knowledge bodies. It does not bypass suppression in history mode. Publishing learning does not modify installation generation or put lesson bodies into installation receipts. Automatic skill activation, full history capture, removal, and index rebuilding remain distinct operations.

## Request Shape

Version 1 accepts exactly these fields. The example is synthetic: replace every identity, text, time, and source with actual task evidence. An example date is not an observation.

For direct-user or delegated input, select the relevant original wording once, including any rationale and uncertainty needed for the record. Use that identical string for both `claim.text` and `capture.text`; a paraphrased claim paired with a longer verbatim capture will be rejected. Keep the rationale separately in `claim.rationale` as well, with its truthful basis. Do not remove qualifiers or invent wording to make the two fields agree. Source-inspection and execution claims use their own evidence rules below rather than a fabricated user capture.

```json
{
  "schemaVersion": 1,
  "recordType": "learning-request",
  "operationId": "remember-repair-design-1",
  "projectId": "workshop",
  "checkoutId": "checkout-one",
  "taskId": "repairs",
  "recordId": "repair-design-1",
  "decisionKey": "repair-list-design",
  "role": "designer",
  "scopeDirectory": ".",
  "claim": {
    "kind": "decision",
    "text": "Keep the existing Customers design for repair lists.",
    "rationale": null,
    "rationaleBasis": "unknown"
  },
  "evidenceBasis": "direct-user",
  "status": "accepted",
  "capturedAt": "2026-11-20T12:00:00.000Z",
  "occurredAt": null,
  "verifiedAt": null,
  "applicability": {"branch": null, "version": null},
  "sources": [],
  "dependencies": [],
  "capture": {
    "schemaVersion": 1,
    "recordType": "input-capture",
    "captureId": "repair-design-input-1",
    "projectId": "workshop",
    "scopeDirectory": ".",
    "decisionKey": "repair-list-design",
    "text": "Keep the existing Customers design for repair lists.",
    "capturedAt": "2026-11-20T12:00:00.000Z",
    "occurredAt": null,
    "origin": "direct-user",
    "nativeLocator": null,
    "gaps": ["The exact native message identity and occurrence time were unavailable."]
  },
  "predecessor": null,
  "derivedFrom": [],
  "invalidationConditions": [],
  "promotionDestinations": ["DESIGN.md"]
}
```

`claim.kind` is `decision`, `lesson`, `observation`, or `hypothesis`. `claim.rationaleBasis` distinguishes `user-stated`, `delegated-stated`, `source-stated`, `assistant-inferred`, and `unknown`; an unknown rationale is null. Use `user-stated` only with direct-user evidence, and `delegated-stated` when the reason is explicitly present in delegated context. Both require the rationale text in the matching capture; delegated evidence does not become an authenticated direct user statement. Use `tentative` for a candidate rather than representing uncertainty as an accepted rule. The helper validates consistency, not the truth of your semantic assessment.

`evidenceBasis` is `direct-user`, `delegated-context`, `source-inspection`, `execution`, `inference`, or `external-research`. Direct-user and delegated input require a matching typed capture: project, scope, decision key, exact claim text, capture/occurrence times, and origin agree. Do not convert delegated context into direct-user confirmation. Other bases use local project evidence and a null capture. Execution claims require an actual verification time. For external research, cite a local source record that retains the original reference and its limitations; the helper does not fetch or authenticate web content.

`sources` holds historical provenance and `dependencies` holds source conditions relevant to current applicability. Each reference is `{ "path": "project-relative-path", "sha256": "actual-lowercase-sha256" }`. Compute hashes from actual bounded file reads. Do not use guessed hashes, native IDs, or private control/history paths. `derivedFrom` links exact prior learning revisions by record ID and SHA-256. Unknown branch/version or time values stay unknown; they do not prove universal applicability.

`promotionDestinations` records relevant authority paths; it does not edit or adopt those authorities. Indexes and current contracts need their own authorized integration and honest completion report.

## Correction and Retry

For a correction, first recall and inspect the existing record. Keep its project, role, scope, and decision identity, supply a new operation/record ID and actual replacement evidence, and set `predecessor` to the old record's exact ID and file SHA-256. A correction must be accepted; a tentative candidate cannot retire prior guidance. Preserve the old rationale. Do not invent a predecessor when the current answer is missing or conflicting.

If the save response is uncertain, keep the original operation ID and exact request. Inspect saved state before another write. A retry with changed text, timestamps, or identity is a different request and must not masquerade as the original operation. Report saved knowledge separately from leftover attempt staging or incomplete index/authority updates.

## Read the Outcome

Inspect the structured result and returned record path/hash. Confirm the immutable Markdown record and available source evidence before saying it was saved. A successful process exit alone does not prove that every requested lifecycle action completed.

A save result reports `status: saved`, the record path/hash, operation ID/request digest, and whether it replayed an existing save. A replay proves the same saved bytes; `sourceVerification: not-rechecked-on-replay` does not revalidate later source drift. Use recall to inspect current evidence. Runtime failures report `not-confirmed`; reconcile the same operation because publication may have preceded the failure. Malformed requests are invocation errors.

The save result's `policyPromotion: not-performed` and `indexes: not-updated` are actual boundaries of that save. Index publication is a separate operation below. Retained staging reports surviving directories and other occupants; `payloadInventory: not-scanned` does not establish whether an old attempt contains a copy of the information. Do not translate that report into a deletion or cleanup claim.

For recall, distinguish accepted/tentative content, superseded history, conflicting heads, changed or missing provenance, stale dependencies, and applicability gaps. Scope filters and bounded results can omit material; retain the coverage report and widen only the relevant search. Do not treat a missing or invalid source as proof that the old decision never occurred, or treat a saved historical decision as current project authority.

Retirement, retraction, and explicit content removal use their separate actions below when the bound helper supports them. Never return a generic success for an unsupported request. An explicit deletion request remains unmet until the requested content and known derivatives are actually processed within the resolved scope.

## Refresh Learning Indexes

For a supported lifecycle action, use the same index procedure after inspecting the lifecycle event and its effective-guidance result. Record save, lifecycle publication, authority withdrawal, and projection completion remain separate outcomes.

Use the same trusted helper and established project/checkout/storage identities. When the selected helper provides the index action, run a rebuild after a supported saved decision or correction; a missing action is pending integration, not permission to install another helper. Give the index operation its own stable identity, distinct from the learning save, and retain it in the task evidence.

```text
thoth learning-index rebuild --project <directory> --storage <existing-external-directory> --project-id <id> --checkout-id <id> --operation <index-operation-id> --json
thoth learning-index resume --project <directory> --storage <existing-external-directory> --project-id <id> --checkout-id <id> --operation <same-index-operation-id> --json
```

Rebuild derives navigation from bounded records across known roles and scopes. It preserves handwritten exterior content and does not recreate a deliberately removed known section. Inspect each target's result, current observation, inventory coverage/freshness, and retained-copy report. Some targets can complete while others conflict or become stale. A historical operation result is not proof that today's index is unchanged.

After uncertain acknowledgment or interruption, inspect the original operation and resume that identity; do not create another operation to bypass pending work. If inventory became stale during a retention gap, recovery must restore the verified original or report the unresolved state. Unknown occupants and edited generated sections need reconciliation, not an overwrite. A valid new rebuild can follow once earlier operations are settled.

The helper's independent private fingerprints bind issued operation/ownership evidence; they do not store document bodies or make arbitrary project metadata trustworthy. Existing storage and the supported Windows workspace are required. Retained originals, replacement attempts, metadata, and private temporary fingerprints remain known copies for future cleanup. No deletion or power-loss guarantee follows from rebuilding navigation.

Refresh affected authority/source-reference hashes through the project's established workflow after inspecting the actual changed indexes. Report a saved record, index completion, and authority integration as distinct outcomes. Do not rewrite policy, claim implementation, or create a new learning record just to repeat or recover an index operation.

## Retire or Retract Guidance

Use this action only when the selected trusted helper supplies `learning-lifecycle`. Older helpers can save and recall without supporting lifecycle publication; report that gap instead of installing another version or changing storage by hand.

```text
thoth learning-lifecycle --project <directory> --storage <existing-external-directory> --request <project-relative-json> --json
thoth learning-lifecycle --project <directory> --storage <existing-external-directory> --request-stdin --json
```

Resolve the exact current record and any existing lifecycle event before constructing the request. Use `retire` for guidance that no longer applies and `retract` for a claim whose support was withdrawn. Both retain history. An explicit request to remove content remains a different operation and must not receive a generic success from this action.

The version 1 `learning-lifecycle-request` contains:

| Field | Required Meaning |
| --- | --- |
| `operationId`, `eventId` | Stable, distinct operation and event identities; keep the exact request on retry. |
| `projectId`, `checkoutId`, `taskId`, `decisionKey`, `scopeDirectory` | Actual selected project and target context, consistent with the existing record. |
| `action` | `retire` or `retract`. |
| `target` | Exact `{role, recordId, sha256}` for the current record revision. |
| `previousEvent` | `null` only when no lifecycle event exists; otherwise the exact single current `{eventId, sha256}` for that target. |
| `reason` | Bounded `{text, basis}` describing the withdrawal. Basis is `user-stated`, `delegated-stated`, `source-stated`, or `assistant-inferred`. Do not invent an explanation beyond the supplied instruction/evidence. |
| `evidenceBasis` | The actual direct-user, delegated-context, source-inspection, execution, inference, or external-research basis. |
| `capture` | Matching selected input for direct/delegated evidence, otherwise `null`. Preserve exact reason text, target decision context, origin, timestamps, and capture gaps. |
| `sources` | Exact project-relative paths and SHA-256 hashes supporting non-user evidence; inspect their current bytes. |
| `capturedAt`, `occurredAt`, `verifiedAt` | UTC timestamps with milliseconds; occurrence and verification may be explicitly unknown. Execution evidence requires verification time. |

Include `schemaVersion: 1` and `recordType: "learning-lifecycle-request"`. A lifecycle event is not an ordinary learning claim or a replacement policy. A subsequent event may clarify retirement versus retraction using the exact prior lifecycle head; neither action reactivates the record. Do not resolve competing heads by timestamp or create a null-predecessor event to bypass them.

Inspect the returned event and actual target state before confirming persistence. Prepared metadata or a captured instruction alone does not establish a published event. After uncertain acknowledgment, reconcile and retry the original identity and exact request. Report incomplete or disputed lifecycle evidence explicitly; later source loss cannot silently revive inactive guidance.

A successful event report uses `status: persisted`, the event path/hash and operation identity, `effectiveGuidance`, and a separate coverage report. `recordPersistence: unchanged` preserves the original claim; `authorityWithdrawal`, `indexes`, and `contentRemoval` report work this event publication did not perform. Replay confirms the exact stored event while reporting current observed provenance without reactivation. A runtime `not-confirmed` result may follow partial preparation or publication, so inspect the original operation before retrying. Do not treat a persisted event with incomplete coverage as completed rule withdrawal.

Then inspect the owning authority. If the request withdraws an adopted rule, update that specific rule through the established document workflow and preserve unrelated content. Refresh navigation through the supported index action. Report event publication, authority changes, and each index outcome separately, including any still-active rule or edited index that prevented full integration. Original records, captures, retained attempts, and historical indexes have not been deleted by this workflow.


## Reinstate or Replace Withdrawn Guidance

Use this workflow for an explicit request to follow retained retired/retracted guidance again or replace it with changed guidance. A hypothetical question, tentative suggestion, ordinary correction, or earlier successful save is not reinstatement. Confirm the trusted bound helper supports version 2 learning requests; do not switch helpers or hand-edit records to bypass an unsupported operation.

Use `learn` with the same project, existing external storage, and request-file/stdin forms shown above. Version 2 retains the version 1 request fields, sets `schemaVersion: 2` and `status: "accepted"`, requires a nonnull exact `predecessor`, and adds this required `transition` object:

| Field | Required Evidence |
|---|---|
| `action` | `reinstate` preserves the predecessor's exact claim text and kind. `replace` changes at least one of them. Both may supply a new supported rationale. |
| `previousEvent` | Exact `{eventId, sha256}` of the predecessor's unique current retirement/retraction event. |
| `intent.reason` | `{text, basis}` explaining this transition; use the same provenance bases as a lifecycle reason. |
| `intent.evidenceBasis` | Actual direct-user, delegated-context, source-inspection, execution, inference, or external-research basis. A declared basis does not authenticate intent. |
| `intent.capture` | Matching selected direct/delegated instruction, or `null` for supported non-user evidence. Preserve exact reason text, context, origin, times, and capture gaps. |
| `intent.sources` | Inspected project-relative source paths and exact hashes supporting the new intent. |
| `intent.capturedAt`, `intent.occurredAt`, `intent.verifiedAt` | Actual times with explicitly unknown occurrence or verification represented as `null`; execution evidence needs verification time. |

Resolve the exact single current decision-lineage predecessor from storage-aware recall, including historical evidence when needed. Keep project, role, scope, decision, and applicability agreement. Preserve the old claim, rationale, and withdrawal. Historical source drift alone does not undo a valid withdrawal; broken canonical lineage or competing heads must be resolved before publication.

Capture transition intent independently from claim support. "Use that rule again" is not an exact quotation of the resulting policy. Cite the inspected retained rule as historical claim evidence when appropriate, and capture the actual new instruction separately. Do not copy stale dependencies or invent a verbatim user statement. The helper publishes any required version 2 claim/transition capture wrapper before the new immutable record; preparation alone does not establish reinstatement.

Read the saved result, current guidance, and coverage. After uncertain acknowledgment, retry the exact original request and operation identity. A replay confirms historical persistence while respecting subsequent withdrawal. The valid transition affects only the direct predecessor relationship; lessons derived from the old revision remain subject to their own review.

Restore or change an adopted rule in its actual authority within the request's scope, preserving neighboring rules. Rebuild navigation separately through the supported index command. Report record persistence, current applicability, authority changes, and each index outcome independently. A new learning record does not establish that the application or process already implements the rule.

This workflow does not reintroduce explicitly removed content. Preserve private suppression and report the unsupported request instead of reconstructing deleted payloads, clearing guards, or choosing new IDs to bypass them.

## Remove Selected Content

Use this workflow only for an explicit request to remove the selected information and its history. A hypothetical example requests no mutation. First check that the already trusted helper supports `learning-remove`; do not upgrade, install, or hand-edit storage to bypass an unavailable operation.

Resolve exact targets through supported storage-aware recall. Inspect current authorities and known exports independently; the managed-copy helper does not perform arbitrary authority redaction or search every external store. Preserve unrelated knowledge and raw history unless their removal is explicitly included. If a mixed document cannot be redacted without choosing between meanings, clarify that choice. Do not copy selected sensitive text into a new permanent task note merely to describe its deletion.

The version 1 request contains exactly `schemaVersion: 1`, `recordType: "learning-removal-request"`, stable `operationId`, actual `projectId`, `checkoutId`, and `taskId`, `scope: "decision-history"`, `intent: "remove-selected-content"`, exact `targets` entries `{role, recordId, sha256}`, and `sources` entries `{path, sha256}` establishing the actual removal instruction. Source declarations do not authenticate user intent. Use a narrowly selected input record with truthful provenance; preserve unknown times and native identities rather than inventing them. Avoid echoing the information being removed when a target reference and the user's removal instruction are sufficient.

```text
thoth learning-remove review --project <directory> --storage <existing-external-directory> --request-stdin --json
thoth learning-remove apply --project <directory> --storage <existing-external-directory> --request-stdin --review-digest <exact-review-digest> --json
thoth learning-remove resume --project <directory> --storage <existing-external-directory> --project-id <id> --checkout-id <id> --operation <original-operation-id> --json
```

The file form uses `--request <project-relative-json-path>` instead of stdin. Review the actual copy inventory, coverage, unresolved items, and retained metadata before applying. Use the same request and exact review digest; stale observations require a new review, not forced deletion. A clear authorized request does not need repeated confirmation merely because the helper has a review step. A new or broader scope still needs its actual meaning resolved.

After uncertain acknowledgment, resume the original operation. It must preserve replay suppression and recover forward without restoring removed content. Preserve changed occupants and unknown stages. An absent observation is not proof that the last call performed deletion, and an accepted disposition is not proof of completed removal.

Report the processed managed copies, current residuals, retained identifier/digest metadata, authority outcome, and known external or unscanned copies. The helper's completion status applies to its declared scope. Do not claim deletion from Git, host chats, backups, raw archives, other checkouts, or arbitrary project exports that were not processed. If the user's requested information remains in those copies or retained metadata, keep that portion incomplete. Normal recall and historical recall must not reopen suppressed bodies through a manual fallback.
