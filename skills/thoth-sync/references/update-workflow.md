# Update Workflow

Read for a selected Thoth release update or its recovery. Coordinator integrates; affected document owners review meaning, Security reviews changed trust boundaries, Gatekeeper reviews compatibility and recovery, and Scribe checks knowledge/history preservation. Delegate only where the host supports it and the work benefits from it.

## Establish the Target

Inspect applicable instructions, the existing task/handoff, project/storage identities, installed state, and current edits. An absent or corrupt installation is a diagnosis, not permission to initialize replacement state. First setup follows [Thoth Discovery](../../thoth-discover/SKILL.md).

Select an already trusted local helper using the user's requested release or established update policy. From that helper, inspect its identity and supported command help. A byte fingerprint binds content; it does not establish publisher authenticity. Do not execute an editable location hint or install a guessed latest package. If the selected helper lacks sync or cannot read the retained formats, report the exact compatibility gap.

An installed/target pin difference is expected for an update and must be reviewed by the sync workflow. Do not overwrite project pins by hand or use ordinary setup to bypass its mismatch refusal. Keep the old helper/runtime location and saved receipts available through recovery.

## Prepare a Concrete Review

Use the selected helper's versioned sync request and exact CLI contract. Include the project/checkout/task identities, expected installed and target identities, catalog identity, current semantic configuration, and explicit module or asset choices required by that version. Unknown fields and unsupported transitions need corrected inputs or implementation, not undocumented switches.

For a helper exposing version 1 sync, inspect `sync catalog --json` for its target pin and catalog. Its request uses `schemaVersion: 1`, `recordType: "sync-request"`, and these fields:

| Field | Source |
| --- | --- |
| `projectId`, `checkoutId`, `taskId` | Actual installed project/checkout and current task; workflow identity must agree. |
| `expectedInstalledPinDigest` | Retained installed helper identity confirmed through the private installation boundary. |
| `expectedTargetPinDigest`, `expectedCatalogDigest` | The selected trusted helper's current catalog result. |
| `workflow` | The existing versioned setup workflow request with current semantic assessment, routing, role mode, document choices, and applicable writing baseline. |
| `changes.modules` | Explicit `{id, state}` changes using supported module IDs and `enabled` or `disabled`. |
| `changes.assets` | Explicit `{id, state}` changes using catalog asset IDs and `selected` or `project-removed`. |

An empty changes array preserves existing choices; it is not permission to enable newly available optional modules. Core and generated control assets cannot be excluded. Use the catalog's actual IDs instead of guessing from project paths. A requested restoration must be explicit and supported.

The command pattern is `sync review --project <project> --storage <storage> --codex-executable <verified-executable> --codex-home <home> --request-stdin --json`, with the complete request piped to stdin. Apply uses `sync apply` with the same inputs plus `--expected-review <review-digest>`. A project-relative request file may be used through `--request` when it belongs in an authorized excluded location. Resolve actual values; the angle-bracket forms are placeholders, not runnable inputs. Prefer stdin for local requests that should not enter Git.

Reuse discovery and established interview answers. Refresh stale evidence and ask only for consequential unresolved decisions. Preserve existing authority mappings, provider selections, local edits, disabled modules, and removed assets unless the request changes them. Do not copy private history into a release request or turn an old archived instruction into current policy.

Run sync review with the existing project/storage and the selected host configuration where required. Inspect the complete proposed change, omissions/removals, compatibility findings, ownership, and conflicts. A clean text merge still needs relevant semantic review. Do not treat unknown host evidence as verified or silently replace requested native roles with role passes.

The private installed baseline governs generated control state. If its editable project copy differs, diagnose the discrepancy; a plausible edited JSON file cannot authorize ownership, release, or module changes. Preserve unexpected occupants and local deletions until their explicit supported treatment is resolved.

## Apply the Reviewed Update

When application is already authorized and review is eligible, apply the same request through sync with its expected review digest. Do not hand-copy proposed files, write conflict markers into active instructions, or activate the clean subset of a blocked release. A changed target or local source requires fresh review; preserve existing authorization while resolving the stale input.

Retain the transaction ID as soon as it is available. Record actual helper output and final installation state. A timeout or missing acknowledgment does not prove that nothing was committed. Avoid launching a duplicate update while the original process may still be active.

Verify the requested target, preserved project decisions and local changes, deliberate removals, and relevant knowledge/history state using actual evidence. Refresh affected documentation and task records. Follow the project's local check-in policy after the logical change is verified; applying a local update does not authorize pushing or publishing.

## Recover the Original Receipt

Check the real operation handle when it is available. Let a failed worker exit before starting recovery against its held workspace. Use the same project/storage with the helper's supported status operation to locate pending receipts when acknowledgment was lost. Keep lookup failure explicit; do not create replacement state or assume a lock file proves liveness.

Use the retained transaction's supported resume or rollback operation. The existing setup status/resume/rollback commands may supply that path when the selected helper declares compatibility. Recovery should not require new semantic assessment, fresh host activation, or re-merging the proposal. Never hand-edit the journal or delete retained slots to unblock it.

Rollback preserves later changes by refusing unsafe restoration; report and resolve that conflict without resetting unrelated work. Unsupported schemas require a compatible trusted recovery helper. Do not remove old helper locations, raw history, or learning during cleanup.

## Record the Result

Update the existing handoff with installed versus proposed versions, exact identity/receipt references, changed files, checks, conflicts, operation state, and the next action. A rejected target remains uninstalled. A no-change result needs actual unchanged-state evidence. Preserve the full project objective across updates and report remaining capture or activation gaps separately.
