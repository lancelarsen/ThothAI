---
name: thoth-plan
description: Turn a project request into a scoped, verifiable plan using current project evidence and a focused interview. Use for Thoth planning or when project instructions route a native planning request here; automatically discover missing context without installing Thoth or starting implementation.
---

# Thoth Plan

Start the first authored progress message, including the message before source inspection or tool calls, with the actual active role in brackets and write in first person. Use [Coordinator] for primary intake or the assigned role for an already delegated specialist.

Use the Coordinator responsibility to define the requested outcome and prepare work the current execution context or a later session can implement and verify. Reuse the project's existing specification and planning system. A small clear change needs a brief task plan; substantial work needs enough durable context to resume without guessing.

## Establish Usable Context

Identify the selected project and task, applicable instructions, current source state, relevant authorities, prior decisions, and any existing discovery or handoff. Compare recorded context with the actual scope and sources before relying on it. An installed manifest, familiar document, or inventory report alone does not establish completed discovery.

Discovery is usable when it covers this task's intent and affected boundaries, identifies relevant sources and constraints, and distinguishes settled decisions from unresolved prerequisites. Reuse completed current findings and actual prior answers. A new timestamp alone does not invalidate them. Changed requirements, relevant source/configuration changes, a different scope, or interrupted discovery require review of the affected context, while independent answers remain usable.

When discovery is missing, incomplete, or materially stale, automatically load and follow [Thoth Discovery](../thoth-discover/SKILL.md) for the necessary scope, then continue this same plan from its result. Do not ask the user to invoke it or approve that internal prerequisite. Use the host's actual skill mechanism when available; otherwise follow the available source as a procedure without claiming native activation. If its source or required tools are unavailable, state the gap and perform permitted bounded inspection that can still establish useful facts.

For a feature or small fix, discovery can return a scoped handoff. Do not force a full project-setup assessment, fifteen new documents, or an unrelated interview. An interrupted or failed discovery remains incomplete. Retain material gaps, continue independent planning, and do not present dependent choices as resolved.

## Interview Only for Meaningful Decisions

For a new project or substantial feature, clarify the outcome, intended users, constraints, tradeoffs, and observable success where existing evidence leaves a real choice. Ask one focused question at a time unless the user requests another format. Explain the decision the answer affects and reuse answered questions instead of seeking repeated confirmation.

Separate user decisions, source observations, reasoned proposals, and unknowns. Preserve known rationale without inventing it. If the user delegates a routine choice, make a supported choice within scope. A deferred required answer stays pending; silence is not a decision. A small unambiguous correction can proceed directly to its brief plan once context is usable.

## Make the Work Implementable

Before any specialist dispatch, read [Visible Coordination](../thoth-goal/references/coordination.md#visible-coordination). Apply its lightweight visibility rules even to a small review; keep structured briefs and results for substantive work. Honor the installed delegation policy and actual host permissions.

Before finalizing a substantive plan, assign Researcher a focused [project skill review](../thoth-discover/references/discovery-workflow.md#research-project-skills). Map the planned work to available capabilities and check skills.sh plus relevant official catalogs or owning repositories for missing skills, useful alternatives, and updates. Reuse a current discovery review when it covers the same request; otherwise refresh the affected scope. Small clear changes need a proportionate capability check. If delegation is unavailable, identify the Researcher role pass accurately. Include chosen providers, reasons, prerequisites, and unresolved gaps in the plan; a search result is not an installed capability.

Describe the intended behavior, scope, and material exclusions in terms the user can assess. Identify the owning subsystem and governing contracts, then order useful implementation slices by dependency. Keep the full requested outcome intact rather than redefining success around the easiest slice.

For each meaningful slice, identify the responsible role, affected paths or write scope, prerequisites, acceptance evidence, and relevant document updates. Choose only specialists whose findings affect the work. When delegating permitted planning research, provide bounded inputs, expected evidence, and a stopping condition; retain one owner for shared records. Use actual role labels, including `[Coordinator]` and `[QA]`, and distinguish independent specialists from sequential role passes.

Plan verification against observable outcomes. Name the relevant commands, working directories, fixtures, or manual checks when supported by inspected project sources; mark uncertain commands for verification. A planned check has not run. For existing UI, identify the closest production reference and established components/states, and include comparison at desktop and narrow widths. For interface or data changes, address affected boundaries, compatibility, and migration/recovery only where relevant. Match checks to the change rather than prescribing a universal test suite.

Identify required skills/tools and their actual prerequisites. A listed provider does not prove availability or successful execution. Keep unavailable verification and other capability gaps visible; a role pass cannot manufacture a browser, runtime, or missing evidence. Research consequential uncertainty from appropriate sources and record which findings were adopted versus left as proposals.

## Know When the Plan Is Sufficient

Use the interview to establish an implementable outcome, not an exhaustive specification. Reuse inspected facts, apply explained reversible defaults within scope, and defer nonblocking choices with an owner and revisit trigger. A small task can satisfy this in a short brief; do not require a fixed question count, page count, or another approval of settled decisions.

A sufficient plan identifies the agreed objective and boundaries, a first useful step and remaining dependencies, responsible roles, required capabilities, and both kinds of acceptance:

- **Quantitative:** Relevant counts, thresholds, or observable pass/fail conditions, with the check or measurement that will establish them. Do not invent arbitrary metrics merely to make a plan look measurable.
- **Qualitative:** The intended experience or quality, with concrete examples, an existing reference, or a review rubric and responsible reviewer. For example, match the established UI at desktop and narrow widths, keep the primary action easy to find, or make error messages explain the next action. A passing build alone cannot establish these judgments.

Stop expanding the plan once the next implementation steps are clear and consequential prerequisites are settled. Record later questions without blocking unrelated work. Do not drop required outcomes to make a plan appear ready.

After each answer, incorporate it and continue planning or ask the next necessary question. Saving the answer, updating guides, or committing a planning checkpoint does not itself end the interview. When the plan is sufficient, follow the plan-to-goal transition below.

## Preserve Host Mode and Authorization

Remain within the host's actual planning mode, permissions, and goal lifecycle. Loading this skill alone does not activate a native mode, create or resume a goal, or authorize implementation. If planning occurs within an existing authorized goal, preserve its objective and return the plan to that execution context without altering its lifecycle.

Planning authorization covers inspection, questions, and permitted planning records. It does not authorize setup initialization, installation, application edits, dependency changes, deployment, or repair. Preserve authorization already supplied for later work without inventing another approval requirement; the plan itself neither grants nor revokes it.

## Transition From Plan to Goal

The default lifecycle is `/plan` followed by `/goal`: build enough shared understanding to act, then execute the same agreed objective and quantitative/qualitative criteria. Use the host's real native controls when available and authorized; these skill names and instructions do not activate native modes by themselves.

If execution is already authorized and the actual host mode permits it, return directly to [Thoth Goal](../thoth-goal/SKILL.md) and continue the next concrete step. Do not end with a generic offer to proceed or ask for permission again. Preserve an existing native goal instead of creating a duplicate.

If the request is planning-only, present the sufficient plan as that request's completed result. When offering the next phase, ask naturally: "Shall I start building the first working version from this plan as a goal?" Adapt the question to the actual project when needed. Let the question stand on its own; do not append routine workflow explanations, quote skill instructions, or cite internal rules to justify the transition. Explain when the user asks why or when an actual host requirement requires disclosure. This is a next-phase choice after completing the requested planning, not an extra skill-imposed approval gate; never relabel a real permission requirement to avoid explaining it.

If the host remains in a planning-only mode or lacks native goal controls, explain the exact required user action or the available procedural execution path; do not claim a mode switch or persistent goal without evidence. Lack of native goal controls alone does not block already authorized execution that the host permits. If a consequential answer still blocks the plan, ask that question and continue independent work.

## Act on the Goal Confirmation

A clear affirmative reply to the explicit "as a goal" question requests native goal execution for that agreed plan. Carry the question, answer, selected plan, scope, and quantitative/qualitative acceptance into the next turn. Follow [Native Goal Handoff](../thoth-goal/SKILL.md#native-goal-handoff) immediately when actual host mode permits. Do not ask the user to type `/goal` or repeat authorization when the native tools can perform the requested action. An ambiguous reply, design selection alone, hypothetical example, or agreement to ordinary building does not by itself request native goal creation.

## Leave a Resumable Result

Use the shared [Context Continuity](../thoth-goal/references/context-continuity.md) procedure when recording or resuming substantial planning. Apply it within the host's planning permissions; it does not authorize implementation or change the goal lifecycle.

Use existing task records when they fit. For substantial work without an equivalent, use a task-specific location such as `.thoth/changes/<task-id>/` for the brief, plan, and `handoff.md`; do not create a universal PLANS.md or overwrite another task's status. The assigned lead integrates the handoff.

Record the objective and acceptance, relevant source references, current branch/revision when known, decisions and open questions, ordered remaining work, ownership, intended files, pre-existing edits to preserve, checks actually performed versus still planned, and the next concrete action. Keep detail proportional and avoid duplicating source manuals. Update progress and changed assumptions during planning so a later session can compare the record with current state.

Persist only designated planning records when the user's scope and host write rules permit. If writes are prohibited, return the plan and handoff through the permitted conversation or plan output and explicitly state in the final result that both are unsaved. Name the implementation owner and next concrete action; if no owner is assigned, identify a proposed responsible role rather than inventing an assignment. Distinguish checks actually executed from checks still planned. Do not create a handoff file when writes are prohibited. Report what is ready, what remains conditional, and what evidence is still missing. A saved plan or validated skill is not proof of installed coordination or successful implementation.
