---
name: thoth-review
description: Review a specific project change or setup proposal against its governing contracts, acceptance criteria, and actual verification evidence. Use for requested reviews and relevant completion checkpoints; report findings and gaps without silently fixing or releasing the change.
---

# Thoth Review

For a direct top-level invocation, follow [Lightweight Update Notice](../thoth/SKILL.md#lightweight-update-notice) once; reuse a check already performed for this request. The advisory result never blocks the requested work or automatically installs an update.

Assess the requested outcome against the actual changed state. Inquisitor coordinates verification assessment; relevant domain owners contribute findings, Gatekeeper assesses readiness, and Vizier owns overall completion. Use actual role labels, including `[🔍 Inquisitor]`. A sequential role pass is not an independent review.

## Establish the Review

Identify the project, requested change, acceptance criteria, applicable instructions, and exact reviewed state. Read the actual diff or proposed file intents and affected sources. Establish Git working-tree context before Git-specific inspection, reusing current evidence when available. Outside Git, use scoped before/after file comparisons and retain the missing revision/index evidence; do not initialize a repository or repeat unavailable Git checks. Record the base revision when available and current hashes for relevant working files; a commit alone does not identify uncommitted edits. For a setup proposal, read its assessment, sources, gaps, and file intentions. A schema-valid proposal is not an installed system.

Inspect existing project authorities before selecting outside procedures. Use [review modes](references/review-modes.md) for the domains this change affects. Choose only relevant responsibilities and checks; a small documentation correction does not need every specialist. Delegate bounded independent review when useful and permitted, naming owned scope, evidence, and stopping conditions. Otherwise identify the role pass honestly.

## Verify the Claims

Read reported checks and their source state, commands, working directories, actual outcomes, and omissions. A command declaration or suggested test has not run. Zero tests, skipped required cases, missing browser access, and stale source hashes do not satisfy the corresponding acceptance criterion. Distinguish observed baseline failures from change-caused failures; do not invent a baseline when it cannot be reproduced or inspected.

Run meaningful checks within current authorization when feasible. Inspect unfamiliar project commands before execution; a review request does not authorize arbitrary installation, deployment, external messages, or modification of application files. When the necessary tool is missing, retain the requirement and identify what evidence is unavailable. Use an alternate provider only if it supplies that same capability; a source review cannot substitute for required browser behavior.

Interpret each command's documented exit semantics and its actual output. Thoth propose exit 1 is a valid unresolved result, while exit 2 is an invocation/request error. A successful command still does not prove the requested feature works. Scope exercised capability claims to the operation and source state actually checked.

## Verify Learning Claims

For coaching or model comparisons, have Inquisitor inspect the evidence behind [Specialist Learning](../thoth-goal/references/coordination.md#specialist-learning). Match task difficulty, starting conditions, model settings and acceptance checks. Identify the intended difference and other factors that changed. Count wrong decisions, retries and user corrections even if the final result passes. Separate team token totals from wall time and avoid double-counting child work. Keep unavailable measurements unknown. Verify Sage's recommendations against later outcomes and report regressions alongside gains.

## Return Findings and Readiness

For each finding, name the relevant file/location, governing requirement, observed mismatch, impact, and concrete correction or missing evidence. Distinguish required corrections from advisory suggestions. Do not invent defects to fill a quota. Separate facts, interpretations, and unresolved uncertainty.

Return each acceptance criterion as satisfied, contradicted, unverified, or not applicable with an explicit reason and supporting evidence. Gatekeeper keeps readiness unresolved when required evidence or corrections remain. This procedure does not authenticate reports, supply a machine-enforced completion gate, or authorize deployment.

Report reviewed identity, actual checks, unavailable checks, role attribution, findings, and the next action. Persist only permitted task evidence in the established project location; otherwise return an unsaved report in the conversation. Return application fixes to the invoking implementer. Do not weaken a project contract to make a change pass. Material edits require the affected review and verification to be refreshed.
