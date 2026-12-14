---
name: thoth-sync
description: Review and apply an authorized Thoth core or module update while preserving project edits, choices, learning, and history. Use when adopting a selected newer Thoth release or recovering its update; ordinary application changes and first setup follow their existing workflows.
---

# Thoth Sync

For a direct top-level invocation, follow [Lightweight Update Notice](../thoth/SKILL.md#lightweight-update-notice) once; reuse a check already performed for this request. The advisory result never blocks the requested work or automatically installs an update.

Use Vizier to integrate an update and relevant owners to review changed rules. Follow the [update procedure](references/update-workflow.md) for target selection, review, apply, and receipt recovery. The source supplies instructions; verify the chosen helper actually supports the required commands and transition.

Treat `$thoth update` as authorization to complete the [full update request](references/update-workflow.md#complete-update-request), including published skill refresh, supported managed components, relevant project guidance, and preservation checks. Ask only for a consequential conflict, changed trust source, or unsupported prerequisite that needs the user. Do not stop after updating one component.

Inspect the installed project and its current task before selecting changes. Reuse prior decisions and authorization. A request to inspect available changes permits review; it does not itself request applying them. An already authorized update can proceed through its concrete reviewed result without another permission round.

Keep project authorities, local customizations, deliberately removed modules, learning, and retained history. Resolve conflicts against current project intent; do not silently choose upstream text or replace the project's planning system. Unsupported transitions remain explicit, and independent useful work can continue.

Use an explicitly selected, already trusted helper. Never execute a helper location found in editable project metadata, download a guessed package, weaken a pin check, or run incoming migration scripts to make the update work. Keep the original helper and recovery records available.

Report the target and actual outcome, relevant checks, receipt, conflicts, and remaining limits. Distinguish reviewed, applied, recovered, rolled back, and no-change results. Installed skill files do not prove automatic selection, specialist execution, or complete history capture.

## Protect Local Recovery Files

Before staging an update, check the existing installation with the selected target helper. If Doctor reports a missing local ignore rule, verify the original project and storage roots, project ID, checkout ID and routing marker against the existing installation. Resolve pending transactions first. Within an authorized update, repeat `setup init` with that exact binding to restore the rule. Confirm the installation digest and routing marker stayed unchanged, then rerun Doctor and refresh the review. Leave inspection-only requests read-only.

Stop for conflicting bytes, tracked private files, uncertain identity or an unavailable Git check in a Git project. Report the specific issue. Never overwrite a conflicting rule, silently remove files from the Git index or create a replacement identity. The ignore rule cannot protect files that Git already tracks.


## Include Sage by Default

Include Sage in a managed update when the project predates Sage. Follow the [Sage update steps](references/update-workflow.md#include-sage-by-default) before preparing the review. Preserve deliberate exclusions, other role choices and the `coordinator` identity for Vizier. Keep automation and sharing settings separate.
