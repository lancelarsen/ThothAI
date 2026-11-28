---
name: thoth-plan
description: Turn a project request into a scoped, verifiable plan using current project evidence and a focused interview. Use for Thoth planning or when project instructions route a native planning request here; automatically discover missing context without installing Thoth or starting implementation.
---

# Thoth Plan

Start the first authored progress message, including the message before source inspection or tool calls, with the actual active role in brackets and write in first person. Use [Coordinator] for primary intake or the assigned role for an already delegated specialist.

Use the Coordinator responsibility to define the requested outcome and prepare work another session can implement and verify. Reuse the project's existing specification and planning system. A small clear change needs a brief task plan; substantial work needs enough durable context to resume without guessing.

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

## Preserve Host Mode and Authorization

Remain within the host's actual planning mode, permissions, and goal lifecycle. This skill does not activate a native mode, create or resume a goal, or authorize implementation. If planning occurs within an existing authorized goal, preserve its objective and return the plan to that execution context without altering its lifecycle.

Planning authorization covers inspection, questions, and permitted planning records. It does not authorize setup initialization, installation, application edits, dependency changes, deployment, or repair. Preserve authorization already supplied for later work without inventing another approval requirement; the plan itself neither grants nor revokes it.

## Leave a Resumable Result

Use the shared [Context Continuity](../thoth-goal/references/context-continuity.md) procedure when recording or resuming substantial planning. Apply it within the host's planning permissions; it does not authorize implementation or change the goal lifecycle.

Use existing task records when they fit. For substantial work without an equivalent, use a task-specific location such as `.thoth/changes/<task-id>/` for the brief, plan, and `handoff.md`; do not create a universal PLANS.md or overwrite another task's status. The assigned lead integrates the handoff.

Record the objective and acceptance, relevant source references, current branch/revision when known, decisions and open questions, ordered remaining work, ownership, intended files, pre-existing edits to preserve, checks actually performed versus still planned, and the next concrete action. Keep detail proportional and avoid duplicating source manuals. Update progress and changed assumptions during planning so a later session can compare the record with current state.

Persist only designated planning records when the user's scope and host write rules permit. If writes are prohibited, return the plan and handoff through the permitted conversation or plan output and explicitly state in the final result that both are unsaved. Name the implementation owner and next concrete action; if no owner is assigned, identify a proposed responsible role rather than inventing an assignment. Distinguish checks actually executed from checks still planned. Do not create a handoff file when writes are prohibited. Report what is ready, what remains conditional, and what evidence is still missing. A saved plan or validated skill is not proof of installed coordination or successful implementation.
