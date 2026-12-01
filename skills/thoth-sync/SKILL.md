---
name: thoth-sync
description: Review and apply an authorized Thoth core or module update while preserving project edits, choices, learning, and history. Use when adopting a selected newer Thoth release or recovering its update; ordinary application changes and first setup follow their existing workflows.
---

# Thoth Sync

For a direct top-level invocation, follow [Lightweight Update Notice](../thoth/SKILL.md#lightweight-update-notice) once; reuse a check already performed for this request. The advisory result never blocks the requested work or automatically installs an update.

Use Coordinator to integrate an update and relevant owners to review changed rules. Follow the [update procedure](references/update-workflow.md) for target selection, review, apply, and receipt recovery. The source supplies instructions; verify the chosen helper actually supports the required commands and transition.

Treat `$thoth update` as authorization to complete the [full update request](references/update-workflow.md#complete-update-request), including published skill refresh, supported managed components, relevant project guidance, and preservation checks. Ask only for a consequential conflict, changed trust source, or unsupported prerequisite that needs the user. Do not stop after updating one component.

Inspect the installed project and its current task before selecting changes. Reuse prior decisions and authorization. A request to inspect available changes permits review; it does not itself request applying them. An already authorized update can proceed through its concrete reviewed result without another permission round.

Keep project authorities, local customizations, deliberately removed modules, learning, and retained history. Resolve conflicts against current project intent; do not silently choose upstream text or replace the project's planning system. Unsupported transitions remain explicit, and independent useful work can continue.

Use an explicitly selected, already trusted helper. Never execute a helper location found in editable project metadata, download a guessed package, weaken a pin check, or run incoming migration scripts to make the update work. Keep the original helper and recovery records available.

Report the target and actual outcome, relevant checks, receipt, conflicts, and remaining limits. Distinguish reviewed, applied, recovered, rolled back, and no-change results. Installed skill files do not prove automatic selection, specialist execution, or complete history capture.
