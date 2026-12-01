---
name: thoth-doctor
description: Diagnose a Thoth project's installation, tracked-file drift, pending recovery work, and unmet capability prerequisites. Use when asked whether Thoth is working or when its routes or installed assets appear broken; report actual evidence before choosing a repair workflow.
---

# Thoth Doctor

For a direct top-level invocation, follow [Lightweight Update Notice](../thoth/SKILL.md#lightweight-update-notice) once; reuse a check already performed for this request. The advisory result never blocks the requested work or automatically installs an update.

Use the Coordinator responsibility to explain the observed problem and gather bounded evidence. Distinguish installation state, current file observations, host discovery, and actual execution. A listed skill, valid manifest, successful startup, or running service does not prove that a workflow ran successfully.

## Inspect the Selected Installation

Read the applicable project instructions and existing task evidence. Identify the project, its established external storage, and an already trusted Thoth helper. Preserve existing authorization. Do not select a program from a project-supplied location hint, fetch a guessed package, change runtime configuration, or run application scripts to make diagnosis pass.

When supported, run `thoth doctor --project <directory> --storage <existing-external-directory> --json` using that helper. It opens existing private state, checks tracked files and pending receipts, and reports limitations. It does not initialize missing state, launch Codex, or repair files. Opening storage can acquire locks and involve database recovery; do not promise zero incidental host/storage effects.

If the helper, runtime, storage, or required tools are unavailable or unsupported, report the exact unmet prerequisite and the check that could not run. Continue bounded permitted inspection of accessible instructions, files, and prior evidence where useful. Mark these observations separately from trusted private-state checks; a visible routing file cannot substitute for an unavailable installation record. Do not silently switch helpers or erase the failure.

## Inspect Configured Sources When Supported

Check the selected helper's supported interface before requesting additional modes. A guide describing a flag does not establish that an older installed helper supports it. For configured-source questions, use --capabilities when supported and keep its configured-source result separate from tracked-file health.

Offline inspection compares privately retained selections and installed resources, and measures the already running helper. Reused providers may remain unlocated because portable records omit machine paths. Do not guess a provider directory from its name or treat an unperformed lookup as a missing skill.

When current Codex catalog inspection is appropriate and covered by the task's authorization, use the complete explicit group --host codex --codex-executable <absolute-exe> --codex-home <directory> together with --capabilities. Select the supported verified executable and established host home. This starts a Codex service whose normal startup can initialize host storage and configured integrations; it performs no model turn or skill execution. Preserve configuration and trust settings. Pending recovery and detached state take precedence over active host checks.

Keep matching bytes, declared resource coverage, catalog visibility, current semantic compatibility, task prerequisites, and actual execution distinct. Changed companions need source review; exact matches do not manufacture a new compatibility approval. Legacy partial coverage or unsupported records do not authorize migration. Do not repair a helper mismatch by executing a location hint or silently switching runtimes.

## Interpret Findings Within Their Scope

Compare managed files with their recorded baselines and routing blocks with their owned scope. Preserve project-owned edits and intentional deletions; they are not automatically corruption or permission to restore a template. An unreadable or malformed observation remains unknown or conflicting, not absent. Pending transaction IDs identify recovery work, not evidence that an installation completed.

Ordinary Doctor examines tracked installation state and files. Optional configured-source checks extend that scope only as reported. Neither mode proves fresh-session loading, native specialist execution, provider semantic compatibility, complete authority coverage, or untracked-file health. Keep these areas unknown or unexercised unless separate relevant evidence establishes them. Cite the observed source, command, or trial and its scope when reporting capability. Do not infer successful action from an agent's narration alone.

## Route the Next Action

Report the practical finding, supporting evidence, affected scope, and the next useful action. Separate a proposed repair from changes actually made. Diagnosis alone does not authorize repair; an existing request that already authorizes the needed repair does not require another confirmation ritual.

For saved incomplete transactions, use the established setup status/resume/rollback procedure with the same project, storage, and transaction ID when authorized. Recovery does not need Codex. Preserve the ledger, retained files, and local changes; after cleanup uncertainty, let the old worker exit before recovery. Do not initialize replacement state or remove recovery files.

For current setup evidence or configuration changes, return to reviewed setup within its supported scope. A changed installed helper requires the separate core-update workflow, which may still be unavailable; report that gap. Application-code fixes belong to the project's ordinary implementation and review workflow. Never turn a diagnostic finding into an unannounced dependency install, host trust change, global configuration edit, or reset of project knowledge.

Return checked facts and remaining gaps plainly. Save a diagnostic report only where the task permits, and name its location if saved. The presence or successful validation of this skill is not evidence that a host selected or executed it.
