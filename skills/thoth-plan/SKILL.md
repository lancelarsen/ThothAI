---
name: thoth-plan
description: Turn a project request into a scoped, verifiable plan using current project evidence and a focused interview. Use for Thoth planning or when project instructions route a native planning request here; automatically discover missing context without installing Thoth or starting implementation.
---

# Thoth Plan

For a direct top-level invocation, follow [Lightweight Update Notice](../thoth/SKILL.md#lightweight-update-notice) once; reuse a check already performed for this request. The advisory result never blocks the requested work or automatically installs an update.

Start the first authored progress message, including the message before source inspection or tool calls, with the actual active role in brackets and write in first person. Use [👑 Vizier] for primary intake or the assigned role for an already delegated specialist.

As Vizier, define the requested outcome and prepare work the current execution context or a later session can implement and verify. Reuse the project's existing specification and planning system. A small clear change needs a brief task plan; substantial work needs enough durable context to resume without guessing.

## Establish Usable Context

Identify the selected project and task, applicable instructions, current source state, relevant authorities, prior decisions, and any existing discovery or handoff. Compare recorded context with the actual scope and sources before relying on it. An installed manifest, familiar document, or inventory report alone does not establish completed discovery.

Discovery is usable when it covers this task's intent and affected boundaries, identifies relevant sources and constraints, and distinguishes settled decisions from unresolved prerequisites. Reuse completed current findings and actual prior answers. A new timestamp alone does not invalidate them. Changed requirements, relevant source/configuration changes, a different scope, or interrupted discovery require review of the affected context, while independent answers remain usable.

When discovery is missing, incomplete, or materially stale, automatically load and follow [Thoth Discovery](../thoth-discover/SKILL.md) for the necessary scope, then continue this same plan from its result. Do not ask the user to invoke it or approve that internal prerequisite. Use the host's actual skill mechanism when available; otherwise follow the available source as a procedure without claiming native activation. If its source or required tools are unavailable, state the gap and perform permitted bounded inspection that can still establish useful facts.

For a feature or small fix, discovery can return a scoped handoff. Do not force a full project-setup assessment, fifteen new documents, or an unrelated interview. An interrupted or failed discovery remains incomplete. Retain material gaps, continue independent planning, and do not present dependent choices as resolved.

## Interview Only for Meaningful Decisions

For a new project or substantial feature, clarify the outcome, intended users, constraints, tradeoffs, and observable success where existing evidence leaves a real choice. Ask one focused question at a time unless the user requests another format. Explain the decision the answer affects only when that helps the user choose, and reuse answered questions instead of seeking repeated confirmation. Follow [Ask Questions Directly](../thoth-discover/references/discovery-workflow.md#ask-questions-directly): omit routine workflow narration and internal rule citations around questions while preserving required disclosures.

Separate user decisions, source observations, reasoned proposals, and unknowns. Preserve known rationale without inventing it. Make routine, reversible choices within the authorized planning scope without requiring separate delegation. Follow [Recommend the Next Useful Step](../thoth-discover/references/discovery-workflow.md#recommend-the-next-useful-step) for concrete defaults and concise wording. A deferred required answer stays pending; silence is not a decision. A small unambiguous correction can proceed directly to its brief plan once context is usable.

Before choosing frameworks, services, packaging, or target-dependent UI behavior, resolve the [hosting and runtime questions](../thoth-discover/references/discovery-workflow.md#prioritize-hosting-and-runtime). Reuse confirmed targets, distinguish development/preview/production, and include verification on the intended browser or native OS in acceptance. Unknown production hosting need not block an explicitly local prototype or independent work, but cannot be silently assumed before a dependent commitment.

## Choose UI Concepts

Honor the user's requested count, approved direction and explicit preferences first. Finish the essential interview and have Designer choose the smallest set that resolves the open decision. Skip new concepts for backend work, small fixes following an established pattern or an applicable approved design. Two or three distinct options often suffice for a focused new control. A new screen with several plausible layouts may benefit from four to six. Use eight or more for broad exploration when warranted or requested. Explain the choice briefly and avoid padding a set with cosmetic variants. Honor instructions to skip concepts or delegate selection.

1. Designer inspects the closest production references, existing components/tokens, the mapped DESIGN authority, and approved constraints. For existing applications, all concepts must fit that design language unless the user explicitly requests a redesign. Keep product requirements and representative content consistent across alternatives so differences are meaningful. Explore relevant layout, hierarchy, controls, or interaction presentation rather than unrelated decorative themes.
2. Check the actual image-generation provider and read its applicable skill instructions. Researcher includes image generation in the project-relevant capability review when this step applies. Provider availability, permissions, and supported output must be established; do not install a guessed provider, purchase credits, or bypass host restrictions. If unavailable or a call fails, report the missing capability or partial count, keep the visual step pending, and continue independent planning. Text descriptions, stock images, or code-only wireframes do not count as generated concept images.
3. Generate the selected number of separate concept images, numbered in order with short memorable names. Each image should show the relevant UI or element at a legible size using the agreed content and constraints. Include required modes or responsive variants where they affect the decision; variants within one concept do not count as additional concepts. A comparison sheet may supplement the set, but cannot replace individually inspectable images. Use safe representative data rather than private production content unless its use is authorized.
4. Inspect every image for readability, required features, and consistency with the reference design. Correct material omissions before presenting the set as ready. Show every actual image through the host's supported image display, with stable number/name mappings and concise tradeoffs. Recommend the strongest options and ask: "Which concept or combination do you prefer?" Do not claim that the full set was shown when only some outputs are available. If the host cannot display them, preserve available artifacts and report the viewing gap.
5. Wait for the user's selection, combination, or requested revision before dependent UI implementation. An explicit delegation to Designer permits a supported selection; absent that, a recommendation is not approval. Reuse an approved selection instead of generating a new set after each answer or checkpoint. If a combination or revision leaves material ambiguity, refine only the affected concept and resolve that ambiguity; do not restart the entire interview or set by default.
6. Record the chosen number/name, actual image references, accepted combination details, rationale when known, and concrete component/layout/color/interaction constraints in the project's mapped DESIGN.md or equivalent. Retain generated artifacts in the project's established design location when authorized, or a scoped location such as `docs/design/concepts/<task-id>/`, and use durable links. Distinguish alternatives from approved references. If artifacts or records cannot be saved, report them as unsaved; do not invent paths or treat temporary display URLs as durable project references. Preserve private assets under the project's storage policy.
7. Finish the implementation plan using the chosen design as its visual reference and qualitative acceptance evidence, then follow the plan-to-goal transition. When an execution goal already exists, return to that goal without creating another or asking again. Generated concepts are design references, not implemented UI or proof of accessibility, responsive behavior, or correct functionality. Browser verification against the approved reference remains required after implementation.

## Make the Work Implementable

Before any specialist dispatch, read [Visible Coordination](../thoth-goal/references/coordination.md#visible-coordination). Apply its lightweight visibility rules even to a small review; keep structured briefs and results for substantive work. Honor the installed delegation policy and actual host permissions.

Before finalizing a substantive plan, assign Researcher a focused [project skill review](../thoth-discover/references/discovery-workflow.md#research-project-skills). Map the planned work to available capabilities and check skills.sh plus relevant official catalogs or owning repositories for missing skills, useful alternatives, and updates. Reuse a current discovery review when it covers the same request; otherwise refresh the affected scope. Small clear changes need a proportionate capability check. If delegation is unavailable, identify the Researcher role pass accurately. Include chosen providers, reasons, prerequisites, and unresolved gaps in the plan; a search result is not an installed capability.

Describe the intended behavior, scope, and material exclusions in terms the user can assess. Identify the owning subsystem and governing contracts, then order useful implementation slices by dependency. Keep the full requested outcome intact rather than redefining success around the easiest slice.

For each meaningful slice, identify the responsible role, affected paths or write scope, prerequisites, acceptance evidence, and relevant document updates. Choose only specialists whose findings affect the work. When delegating permitted planning research, provide bounded inputs, expected evidence, and a stopping condition; retain one owner for shared records. Use actual role labels, including `[👑 Vizier]` and `[🔍 Inquisitor]`, and distinguish independent specialists from sequential role passes.

For repeated work, identify the relevant prior lesson, its owner and what would demonstrate progress or regression. When comparing models or team practices, hold the task, starting state and acceptance checks constant. Specify how to capture first-pass correctness, user corrections, rework, elapsed time and token usage where available.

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
