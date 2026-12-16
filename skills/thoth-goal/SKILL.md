---
name: thoth-goal
description: Implement authorized project work or resume interrupted work from current source and task evidence. Use for Thoth execution coordination, including native goal requests routed by project instructions; integrate relevant specialists, verification, documentation, and scoped check-ins without replacing the host's goal lifecycle.
---

# Thoth Goal

For a direct top-level invocation, follow [Lightweight Update Notice](../thoth/SKILL.md#lightweight-update-notice) once; reuse a check already performed for this request. The advisory result never blocks the requested work or automatically installs an update.

Start the first authored progress message, including the message before source inspection or tool calls, with the actual active role in brackets and write in first person. Use [𓂀 Vizier] for primary intake or the assigned role for an already delegated specialist.

Follow [Specialist Routing](references/coordination.md#specialist-routing) before substantive work. Resolve the actual destination and dispatch relevant selected specialists when permitted. Require both visible updates and reconcile the planned owners at close.

Use Vizier to preserve the requested outcome and integrate work; use Builder for implementation and relevant specialists for their actual responsibilities. Carry authorized work through verification and its required handoff/check-in. A successful slice does not complete a larger objective.

Use [Specialist Methods](references/specialist-methods.md) for the assigned role and task. Load only the relevant procedure. Confirm prerequisites and return actual skill use with the first result.

## Reconcile Before Acting

Read the request, applicable instructions, plan or clear task brief, acceptance criteria, and existing handoff. Inspect the current project files and identify pre-existing changes to preserve. Establish whether the selected project is inside a Git working tree before requesting branch/revision, staged diff, unstaged diff, or untracked status. Reuse reliable current evidence; otherwise make one bounded repository-context check and inspect its result before issuing Git-specific checks. Confirm the discovered repository scope belongs to the selected project. If Git is unavailable or the project is outside a working tree, use scoped before/after file comparisons and report revision/index evidence as unavailable. Do not repeat failing Git commands or initialize a repository merely to satisfy this procedure. In an established working tree, retain the relevant branch, revision, staged, unstaged, and untracked checks. A handoff records prior observations; it does not prove current state, completed checks, or additional authorization.

Use [Context Continuity](references/context-continuity.md) for a checkpoint, supported interruption, transfer, or resumed task. Keep the existing handoff current without claiming control over native compaction or complete conversation capture.

On resume, distinguish finished work, partial changes, uncertain outcomes, and remaining requirements. Check saved receipts and real process handles when relevant before retrying an interrupted operation. An observation timeout alone does not mean a live job failed. Do not duplicate a write, restart a still-running operation, or discard partial work merely because its prior report is incomplete.

Use [Thoth Plan](../thoth-plan/SKILL.md) when substantial work lacks an applicable plan or consequential context has changed; it calls discovery as needed and returns to the same task. Reuse known answers and existing specification authorities. A clear bounded request can proceed with proportionate inspection and a brief task record.

## Native Goal Handoff

When the user explicitly requests a native goal, including a clear yes to the planning question that names goal execution, use the host's real goal tools when available and permitted. Ordinary implementation authorization or loading this skill alone is not a native-goal request.

1. Reconcile the confirmed plan, scope, and quantitative and qualitative acceptance. Inspect the host's current goal with `get_goal` or its documented equivalent before creating anything. If goal state cannot be read, report that uncertainty and do not blindly create or overwrite a goal.
2. If the matching goal is active, continue it without creating a duplicate. Preserve its objective and existing limits. A different unfinished goal requires a scope decision; do not complete, replace, or repurpose it to clear the slot. For a paused goal or a budget/usage-limited goal, follow the host's actual resume controls and the user's current direction; never claim that create/update resumed it when those tools cannot do so. Read-only state reconciliation does not override an explicit pause.
3. If no unfinished goal exists and execution is permitted, call `create_goal` or the documented equivalent. Put the agreed outcome, scope, plan reference, and required quantitative and qualitative acceptance in the concrete objective. Do not merely name a file or say "build the app." Include a token budget only when the user explicitly supplied one; do not derive it from estimates or previous tasks.
4. Inspect the creation result before announcing that a native goal started. If the call fails or its outcome is uncertain, read the current goal state before retrying. Keep the original scope and continue the actual created goal; do not create duplicate operations after an interrupted acknowledgment.
5. After confirmed creation, begin the next authorized implementation step in the same turn. Do not stop at "goal created." Continue through verification and the existing goal lifecycle. Complete the goal only when the whole agreed objective is actually achieved.

If the host is still in native Plan mode, preserve that restriction and give the exact supported action needed to leave it. If native goal tools are unavailable, say native tracking has not started and identify `/goal` as the user action only when the host actually supports it. Ordinary procedural execution may continue when authorized and permitted, but must not be presented as the requested native goal. Do not simulate a slash command by writing it in chat, bypass the host through a subagent, or claim activation from a saved plan.

## Continue Until the Agreed Objective Is Done

Use the sufficient plan and its quantitative and qualitative criteria as the execution contract. Preserve both when updating the plan. Replan only the affected scope when evidence or user direction changes; do not repeatedly restart discovery or planning after each slice.

After recording an answer, saving a decision, completing a slice, receiving a review, or making a commit/push, compare remaining work with the full agreed objective and take the next authorized step. These are checkpoints, not automatic stopping points. Brief progress updates may accompany continued work; do not make the user say "continue" merely to finish already authorized work.

When a consequential answer is needed, ask the specific question and explain what depends on it. Continue useful work that does not depend on that answer. If no independent progress is possible, preserve the exact blocker and next action and wait for the user or external prerequisite. Respect explicit pause/stop requests, actual host permissions and mode restrictions, and native goal budgets or lifecycle limits.

Before ending as complete, verify every required outcome, including qualitative review, against the current state. A clean working tree, successful commit, passing build, or completed phase is not the full objective. Report unresolved evidence honestly. When a narrower setup-only or planning-only request finishes, mark that scope complete and ask a concrete question about the next phase rather than silently starting an application build. Do not invent extra work after the agreed objective is fulfilled.

## Select the Work and Providers

### Match the Work to the Responsibility

Use the project's assignment and review rules first. Choose the lightest approach that satisfies them.

- **Lightweight.** For a bounded fix or a question, have the owning role check the relevant source and run the smallest meaningful check.
- **Standard.** For an ordinary feature or resumed task, identify the affected responsibilities. Reuse a current decision and its evidence across the team. Add a specialist when their judgment can change an outcome.
- **Comprehensive.** For a consequential policy change, cross-cutting risk or required independent review, give a separate reviewer the acceptance criteria, current sources and specific failure to look for. Keep the implementer's checks and independent findings distinct.

### Apply and Improve Specialist Knowledge

Use [Specialist Learning](references/coordination.md#specialist-learning) when prior decisions, feedback or corrections matter. Check relevant current guidance before editing. Share the source with affected roles and verify the result. Reuse evidence while scope and inputs remain unchanged. Superseded guidance explains prior choices only. Route a verified correction once to its owner. Keep routine successes out of the lesson index.

### Select Specialists

Before any specialist dispatch, read [Visible Coordination](references/coordination.md#visible-coordination). Apply its lightweight visibility rules even to a small review; keep structured briefs and results for substantive work. Honor the installed delegation policy and actual host permissions.

When a new or material UI design choice remains unresolved, return to [Choose UI Concepts](../thoth-plan/SKILL.md#choose-ui-concepts) before dependent implementation; preserve the existing goal and continue independent work. Reuse an applicable approved design instead of generating again.

Before material UI changes, have Designer identify the closest production reference and its components, spacing, controls, states, and responsive behavior. Consult Architect before changing shared interfaces, data contracts, migrations, or layer boundaries. Involve Watchman for affected trust boundaries and Gatekeeper for relevant deployment, monitoring, rollback, or recovery decisions. These consultations can be honest role passes when independent agents are unavailable; role labels grant no permissions.

Read a selected provider's actual skill/source and necessary references before using it. Check compatibility with project rules, current tools, and authorization. Installed or listed availability does not establish execution. Use an alternative only when it supplies the required capability; retain an unmet check when it does not. Missing capabilities do not prevent independent useful work.

For a consequential unknown interface, conflicting source, or stale external assumption, use [Source-Backed Research](../thoth-discover/references/source-backed-research.md) for the affected question, then return to this task.

Delegate only relevant work through available, permitted tools. Give each specialist the objective, current state, applicable contracts, owned paths, dependencies, expected evidence, and stopping condition. Keep write scopes disjoint and serialize shared-file integration and Git operations. Use actual `[𓂀 Vizier]`, `[🔨 Builder]`, `[📐 Architect]`, `[🔍 Inquisitor]`, or other role labels and relay specialists' findings accurately.

## Implement, Check, and Review

For substantive delegated work, use [Structured Specialist Coordination](references/coordination.md) to bind assignments and results to the task and reviewed source. Use the actual host for dispatch and a compatible helper for evidence assessment when available; neither structured records nor a readiness result prove native activation or goal completion.

Implement a useful bounded slice that advances the agreed acceptance criteria. Preserve unrelated work and established design/architecture conventions. Inspect unfamiliar commands before running them; do not expand task scope through a provider's installation, deployment, or cleanup instructions. Initial Thoth installation uses its setup workflow, not ad hoc file replacement disguised as application work.

Run meaningful checks against the actual changed source. Record commands, working directories, observed outcomes, and the reviewed revision or relevant working-file hashes. Distinguish baseline failures from task-caused failures using evidence. Empty selections, skipped required cases, or a passing build do not establish the requested behavior. For UI changes, compare with the selected production reference in a real browser at desktop and narrow widths.

Use [Thoth Review](../thoth-review/SKILL.md) for the relevant completion checks. Review returns findings; implementation owns the fixes. Resolve required findings against the governing contracts, then refresh affected tests and review after material edits. Do not relax acceptance to make a failure pass or count evidence from an earlier source state as current.

Before completing each logical change, record a concrete document-impact review in the existing handoff using [Project Guidance Review](../thoth-review/references/review-modes.md#project-guidance-review). For each affected authority, name its owner, the changed behavior or decision, the source evidence, and whether the guide was updated, remains accurate with a reason, or has an unresolved discrepancy. Check removed features and renamed states against product/design/roadmap guidance, changed commands against their owning configuration, source moves or new major subsystems against CODEMAP and incoming links, and revised acceptance against TESTING. Keep current instructions distinct from historical run results and mark superseded rules wherever they still govern work. Rerun affected link/anchor checks and semantic review after edits. Do not substitute a generic "docs checked" claim or passing build for this evidence, rewrite an approved contract to match a bug, or rewrite unaffected guides. An unresolved required authority correction prevents completion of the logical change.

For a defect, failed check, or unexpected result, use [Systematic Debugging](references/systematic-debugging.md) to reproduce the relevant conditions, test an explanation, and verify the correction. Continue independent work while retaining the exact blocker and evidence needed to resume dependent work.

## Evaluate Task Outcomes

For a Sage-enabled project, follow [Automatic Sage Checkpoints](references/coordination.md#automatic-sage-checkpoints) during work and at close. Include ordinary tasks even when no new lesson is warranted. Use one --goal ID throughout, check the Continuous Professional Development retrospective before the final goal report and respect token reservations. Reuse earlier checkpoints, respect disabled automation and keep routine results quiet.

## Record and Check In the Logical Change

At a meaningful checkpoint, assess whether the work established a new reusable project decision, constraint, or explanation. Compare it with current authorities and relevant existing learning so a routine fix does not produce a duplicate lesson. When new learning is supported and scoped writes are authorized, follow [Thoth Learn](../thoth-learn/SKILL.md) through the bound helper, then verify the saved record and report its index outcome separately. A task handoff preserves continuation state; it does not substitute for saving an identified reusable lesson. Do not require another remember command for this authorized checkpoint. If nothing new is justified, record no lesson; if persistence is unavailable, report the proposed learning as unsaved and name the missing prerequisite.

Update affected project authorities and the task's established handoff with completed work, decisions, evidence, remaining gaps, and next action. If there is no equivalent task record, use `.thoth/changes/<task-id>/handoff.md` within permitted scope. Record meaningful rationale in existing project-owned history/learning locations when authorized; do not invent lessons, inaccessible conversations, or calls to unavailable learn/recall/sync skills. Keep raw history and sensitive local data out of Git. If records cannot be written, report them as unsaved.

Follow the project's authorized logical check-in workflow after the change is verified. Prepare documentation and handoff before committing. Inspect the intended commit snapshot and include only task changes. A path-scoped commit is suitable only when the entire selected file contents are intended; do not use it blindly for mixed staged/unstaged hunks in the same file. Preserve unrelated staged entries as well as unstaged contents, without resetting, stashing, or sweeping them into this commit.

If intended changes cannot yet be isolated safely, retain them and report that specific check-in gap. After committing, inspect the resulting commit and remaining index/worktree to confirm scope and preservation. Associate the commit through Git or existing receipts rather than creating recursive record-only commits just to insert the preceding commit hash. A local commit does not itself authorize push, publication, or deployment. Honor applicable existing user authorization and project push policy without asking again; do not infer deployment permission from push permission.

## Preserve the Goal and Report the Result

Honor the host's actual goal objective, budget, permissions, pause/stop rules, and continuation controls. Direct use of this skill does not create an unsolicited native goal. A bounded task can execute without persistent goal tracking; report that limit when relevant. Incorporate user corrections without silently replacing the original objective, and never mark the whole goal complete because one slice passed.

Before claiming completion, compare every required outcome with current evidence and retain contradicted, missing, or unverified items. Report what changed, what was checked, any commit, and remaining work or risks. Source availability, installed files, agent narration, and successful command exit are evidence only for what they actually demonstrate.
