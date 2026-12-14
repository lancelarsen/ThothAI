# Update Workflow

Read for a selected Thoth release update or its recovery. Vizier integrates; affected document owners review meaning, Watchman reviews changed trust boundaries, Gatekeeper reviews compatibility and recovery, and Scribe checks knowledge/history preservation. Delegate only where the host supports it and the work benefits from it.

## Complete Update Request

`$thoth update` means review and apply the latest compatible published Thoth update to this project. It authorizes the required skill refresh and supported project update, including ordinary project-guide edits. "Check for updates" or "preview the update" authorizes inspection only. Preserve an explicit version request, organization pin, trusted fork, or channel policy; do not silently switch its source to upstream main.

Carry the request through these outcomes without asking the user to list them:

1. Inspect current project state, installation type, trusted source/channel, user-level and project-local skills, helper identity, and local modifications. Reuse the project's accepted choices. Record the complete update scope and unresolved work in the existing task handoff.
2. Resolve the trusted publishing channel to an immutable revision before downloading. For an upstream installation with no narrower policy, force-refresh the lightweight check and use the ready release manifest from `lancelarsen/ThothAI` on `main`, selecting its immutable `installerCommit`. The manifest announces a verified installer rather than every intermediate source commit; its version is not a claim of a stable package release. If the ready manifest is unavailable or invalid, report that the latest ready target is unknown; do not silently upgrade from an arbitrary main commit. An explicit trusted revision request can still be reviewed on its own evidence. Inspect that revision's installer and platform support. Refresh all sibling user-level skills, including the eleven role entrypoints, from that same revision through the available skill installer, comparing existing files for local edits and retaining recoverable copies outside skill-discovery paths. Keep user-level and managed project updates distinct. Explain the difference in chat when it affects the user's next step. Preserve local modifications; resolve conflicting edits before replacement. Keep the selected revision fixed for this update rather than chasing new commits mid-task.
3. For a managed project, provision or select the helper designated by that reviewed published installer through its supported trusted bootstrap. The installer's immutable helper source can differ from the entrypoint revision; record both. Follow the sync review/apply procedure below with actual baselines and existing storage. Preserve existing module choices and removed assets. [Include Sage by default](#include-sage-by-default) for a project that predates it. Refresh project-local procedures and selected agent charters through managed reconciliation, never by copying over owned assets or bypassing pin checks. If bootstrap cannot provision the supported target on this platform, retain the explicit gap.
4. Review project-owned guides separately from generated assets using [Project Guidance Review](../../thoth-review/references/review-modes.md#project-guidance-review). Inspect all mapped topics for coverage and clarity, then follow consequential claims into their owning sources. Check contradictions, stale command claims, navigation omissions, local links, and historical evidence presented as current instructions. Integrate relevant adopted Thoth workflow improvements into the mapped WORKFLOW and AGENTS authorities, including sufficient interview-led planning, quantitative and qualitative acceptance, and continued authorized goal execution through checkpoints. Make only evidence-backed corrections within the update's authorized scope; do not rewrite all fifteen guides, replace project facts, or change approved requirements to match a bug. Honor deliberate project overrides and ask only when incompatible intent cannot be resolved from current instructions. For a Markdown-only project, update its applicable guidance and skills within that mode; do not silently create a managed installation, helper, or memory store.
5. Preserve project decisions, agent learning, raw history, and storage identity. Verify existing memory readability with supported read-only checks where available; report missing coverage. "Update memory" means retain it and perform only supported required format migrations, not replace the user's knowledge with upstream defaults or import private history into Git.
6. After confirmed application and cleanup, follow the complete [Doctor procedure](../../thoth-doctor/SKILL.md): verify installation state, configured sources and current host catalog when prerequisites are available, mechanical document checks, and source-backed guide consistency. Use supported `--capabilities` and `--documents` modes, adding the complete verified host-option group for catalog inspection; state exact missing prerequisites or older-helper limitations. Reuse current equivalent evidence from this update and rerun affected checks after repairs. Preservation hashes establish preservation, not semantic correctness. Reconcile partial or pending operations using their original receipts before dependent host checks. Follow existing commit-and-push authorization after verified project edits, and preserve unrelated work. Record applied and already-current components, both selected revisions, each diagnostic scope, and remaining blockers in the handoff. Follow the chat reporting guidance under Record the Result. A refreshed global skill or successful download alone does not complete the project update. If already current, verify that state and avoid empty commits.

This is an agent procedure over existing installer and sync capabilities, not a new native command parser or a guarantee of automatic host activation. Do not claim an unsupported migration, complete history capture, or update of another project. After a successful update, resume any already authorized parent objective; otherwise finish the update request.

## Establish the Target

Inspect applicable instructions, the existing task/handoff, project/storage identities, installed state, and current edits. Preserve existing state if setup is unfinished or installation data is missing or damaged. When inspection confirms unfinished first setup, tell the user to resume with `$thoth install`. If the state is damaged or its identity is unclear, give the supported diagnosis or recovery step. First setup follows [Thoth Discovery](../../thoth-discover/SKILL.md).

Select an already trusted local helper using the user's requested release or established update policy. From that helper, inspect its identity and supported command help. A byte fingerprint binds content; it does not establish publisher authenticity. Do not execute an editable location hint or install a guessed latest package. If the selected helper lacks sync or cannot read the retained formats, report the exact compatibility gap.

An installed/target pin difference is expected for an update and must be reviewed by the sync workflow. Do not overwrite project pins by hand or use ordinary setup to bypass its mismatch refusal. Keep the old helper/runtime location and saved receipts available through recovery.

## Include Sage by Default

When the target includes `role.sage`, check the installed roles, module choices and project instructions. A project that predates Sage has no Sage role decision. Include Sage in its managed update without asking for a separate opt-in. Keep every other role choice intact.

- Refresh the assessment with Sage selected and a verified provider binding in the project's existing coordination mode. Include `{"id":"role.sage","state":"enabled"}` in the reviewed changes. If the provider is unavailable, report the gap. Do not reuse a stale assessment to finish with Sage missing.
- Honor a deliberate exclusion. Record Sage as `not-needed` and use `{"id":"role.sage","state":"disabled"}` for a new opt-out. Preserve removed assets. If an earlier update already marked the module disabled, keep it disabled unless the user requests Sage or the earlier review confirms the old update merely carried forward a role list that predated Sage. A role count alone cannot establish intent.
- After apply, verify the role selection, module, charter, skill, guide, helper and automatic checkpoint instructions. Respect project routing exclusions. Check automation separately where local measurement is permitted. Preserve automation off, contribution choices and history restrictions. Adding Sage grants no sharing permission.

Preview only shows the proposed change. Ordinary work, diagnosis and shared skill refresh alone leave project roles unchanged.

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

An empty changes array preserves existing choices. The [first Sage update](#include-sage-by-default) defaults to enabled with a reviewed Sage selection and binding. Other new optional modules still require an explicit change. Core and generated control assets cannot be excluded. Use the catalog's actual IDs instead of guessing from project paths. A requested restoration must be explicit and supported.

The command pattern is `sync review --project <project> --storage <storage> --codex-executable <verified-executable> --codex-home <home> --request-stdin --json`, with the complete request piped to stdin. Apply uses `sync apply` with the same inputs plus `--expected-review <review-digest>`. A project-relative request file may be used through `--request` when it belongs in an authorized excluded location. Resolve actual values; the angle-bracket forms are placeholders, not runnable inputs. Prefer stdin for local requests that should not enter Git.

Reuse discovery and established interview answers. Refresh stale evidence and ask only for consequential unresolved decisions. Preserve existing authority mappings, provider selections, local edits, disabled modules, and removed assets unless the request changes them. Do not copy private history into a release request or turn an old archived instruction into current policy.

Run sync review with the existing project/storage and the selected host configuration where required. Inspect the complete proposed change, omissions/removals, compatibility findings, ownership, and conflicts. A clean text merge still needs relevant semantic review. Do not treat unknown host evidence as verified or silently replace requested native roles with role passes.

The private installed baseline governs generated control state. If its editable project copy differs, diagnose the discrepancy; a plausible edited JSON file cannot authorize ownership, release, or module changes. Preserve unexpected occupants and local deletions until their explicit supported treatment is resolved.

## Apply the Reviewed Update

When application is already authorized and review is eligible, apply the same request through sync with its expected review digest. Do not hand-copy proposed files, write conflict markers into active instructions, or activate the clean subset of a blocked release. A changed target or local source requires fresh review; preserve existing authorization while resolving the stale input.

Retain the transaction ID as soon as it is available. Record actual helper output and final installation state. A timeout or missing acknowledgment does not prove that nothing was committed. Avoid launching a duplicate update while the original process may still be active.

Verify the requested target, preserved project decisions and local changes, deliberate removals, and relevant knowledge/history state using actual evidence. Refresh affected documentation and task records. Follow the project's local check-in policy after the logical change is verified; applying a local update does not itself authorize pushing or publishing; honor an existing applicable commit-and-push authorization without asking again.

Project-owned guide corrections follow [Review and Verify Authorized Repairs](../../thoth-review/references/review-modes.md#review-and-verify-authorized-repairs). A complete update already authorizes routine guide corrections supported by this review. Keep them separate from managed reconciliation, preserve user decisions and history, and verify the final text and incoming links. Record any unresolved semantic issue even when all managed assets match their baselines.

## Recover the Original Receipt

Check the real operation handle when it is available. Let a failed worker exit before starting recovery against its held workspace. Use the same project/storage with the helper's supported status operation to locate pending receipts when acknowledgment was lost. Keep lookup failure explicit; do not create replacement state or assume a lock file proves liveness.

Use the retained transaction's supported resume or rollback operation. The existing setup status/resume/rollback commands may supply that path when the selected helper declares compatibility. Recovery should not require new semantic assessment, fresh host activation, or re-merging the proposal. Never hand-edit the journal or delete retained slots to unblock it.

Rollback preserves later changes by refusing unsafe restoration; report and resolve that conflict without resetting unrelated work. Unsupported schemas require a compatible trusted recovery helper. Do not remove old helper locations, raw history, or learning during cleanup.

## Record the Result

Update the existing handoff with installed versus proposed versions, exact identity/receipt references, changed files, checks, conflicts, operation state, and the next action. A rejected target remains uninstalled. A no-change result needs actual unchanged-state evidence. Preserve the full project objective across updates and report remaining capture or activation gaps separately.

In chat, lead with what updated, explain any remaining blocker in project terms, and give the next step. Keep routine verification detail and internal rules in the handoff.

When the shared skills update succeeds but first setup is unfinished, use two sentences. State the shared skill result and version if known. Then tell the user to run `$thoth install` to resume the project's setup, mentioning saved answers if you verified them. End there.

> Updated the shared Thoth skills. Run `$thoth install` to resume Bard's setup with your saved answers.

Keep file counts, home paths, backups, preservation checks, Doctor, and pending project verification in the handoff for that case. If a real problem changes what the user needs to do, state the problem and the action plainly. Keep internal workflow links and quotations out of routine status messages. Explain the governing rule when the user asks why or when a permission or host requirement calls for disclosure.

## Preserve the Order's History

When a role name changes, use the [alias mapping](../../thoth/references/role-routing.md#the-order-of-thoth) to compare the same role before and after the update. Keep the original project and checkout IDs, storage binding, selected providers, role keys, notes, drafts, lesson records, learning indexes and Sage journal. Do not migrate directories or rewrite evidence for display changes. Confirm representative pre-existing records still resolve with the original identity. Where Sage is enabled, verify a refreshed report uses the same profile and retains comparable history. Preserve edited reports, report coverage gaps and never replay a checkpoint just to retest it.

## Refresh Local Status

After verifying a successful update or rollback, run `python -I <trusted-user-skills>/thoth-sage/scripts/sage.py refresh-status` from the selected project using the verified external helper. Confirm `refreshed` and compare `lastInstalledVersion` in `.thoth/local/status.json` with the verified installation. Report a skipped or stale view separately. Preserve exclusions and automation opt-outs. Never refresh during preview or inspection.
