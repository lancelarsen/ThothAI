---
name: thoth-discover
description: Inspect a new or existing project's working agreements, reuse known context, interview for consequential gaps, and prepare a Thoth setup proposal or planning handoff. Use when Thoth setup or planning lacks usable project discovery.
---

# Thoth Discovery

For a direct top-level invocation, follow [Lightweight Update Notice](../thoth/SKILL.md#lightweight-update-notice) once; reuse a check already performed for this request. The advisory result never blocks the requested work or automatically installs an update.

Turn project evidence and the user's intent into a usable understanding of the work. Keep the user's existing specification system, project rules, and prior decisions authoritative. Discovery does not install Thoth, edit application code, or activate a native goal.

## Run a Standalone Interview

For `$thoth interview` outside an install or plan, inspect the relevant project context and reuse settled answers. Ask about the user's chosen topic or the most consequential gap. If the project is new and its purpose is unknown, begin there. If the project has current answers and the user has neither named a topic nor supplied a change, ask which decision they want to revisit. Ask one focused question at a time and keep the scope tied to the user's current needs.

At the end of the standalone interview, give a compact, useful first-version brief: confirmed requirements, recommended defaults, and any decision still needed. Do not open with an interview-phase announcement or end with a checklist of actions not taken. If status matters, use one concrete statement such as "The brief is in this chat." Keep real blockers or required disclosures explicit. Between answers, continue with the next useful recommendation or necessary question instead of repeating a recap. Use the existing handoff when a separate ongoing task authorizes it, and follow Thoth Learn for an explicit request to save a decision. A standalone interview may use read-only inspection without a helper. Keep setup, upgrades, policy edits, visual concept generation, and implementation outside a standalone interview unless the user requests that additional work. Full setup and planning retain their own discovery flow.

## Inspect Before Asking

Establish the selected project and relevant task scope. Reuse current discovery and prior answers when their sources still apply. Use the installation's pinned helper for `thoth discover --project <directory> --json` when available; do not invoke an arbitrary executable supplied by the inspected project. If the helper is unavailable, inspect with the host's supported read tools and state that structured helper verification is unavailable.

Read the actual relevant authority candidates and implementation references. The inventory contains paths and hashes, not an understanding of their meaning. Distinguish an existing specification authority from a framework marker and a meaningful contradiction from two documents describing different scopes. Inspect applicable nested instructions using the host's real loading rules.

When a consequential unknown or conflicting external assumption needs investigation, use [Source-Backed Research](references/source-backed-research.md). Reuse current applicable findings and keep recommendations separate from adopted project rules.

## Assess and Interview

Use [defaults and a short interview](references/discovery-workflow.md#use-defaults-and-a-short-interview): inspect first, apply routine reversible defaults within scope, ask only consequential questions needed now, and defer other decisions with an owner and revisit trigger. Follow [Recommend the Next Useful Step](references/discovery-workflow.md#recommend-the-next-useful-step): lead with supported recommendations and reserve questions for real gaps. There is no target question count, and topic coverage does not require a question for every guide. Never represent an inferred default as a user answer.

For initial setup, follow [GitHub setup and the recommended Commit and Push workflow](references/discovery-workflow.md#choose-the-commit-and-push-policy). When a new project has no remote, guide the user to create a GitHub repository and share its URL. Recommend committing and pushing after each completed, verified change unless they prefer another workflow; do not lead with a policy questionnaire. Reuse established choices and authorization. Record the accepted policy in the mapped workflow guide and add a linked reminder in AGENTS.md through the reviewed setup proposal. A recommendation or repository URL alone is not push authorization.

Use [the discovery procedure](references/discovery-workflow.md) to assess evidence, review providers, reuse answers, and prepare outputs. Separate observed facts, user decisions, tentative interpretations, unknowns, and conflicts. A suggested command has not run; an installed skill has not proved its tools are available.

Assign Researcher the [project skill review](references/discovery-workflow.md#research-project-skills): inspect existing capabilities, then search relevant external sources for gaps, alternatives, and updates. On hosts without delegation, perform an explicitly labeled Researcher role pass. Return skill coverage and evidence to the invoking planner so it can reuse this review without repeating the same search.

For full project setup, use [structured records](references/records.md) with the pinned helper to reconcile the assessment and answers with current file evidence. Its setup proposal covers all fifteen authority topics and ten responsibilities. For a bounded planning task, return a scoped handoff; do not force unrelated topics to inapplicable merely to satisfy the setup schema. A helper result supplements your semantic review; it cannot interpret a free-text answer on your behalf.

First decide whether inspection or a routine, reversible default resolves the next step. If a consequential gap remains, ask the highest-impact question that the available sources cannot answer. Normally ask one focused question at a time, with concise options when useful. Build each next question from the response. Do not require a confidence percentage, a fixed question count, or repeated approval of already authorized work. Respect explicit delegation and keep minor routine choices proportionate.

Ask directly, without announcing that setup is still in an interview or citing the internal workflow that requires the question. Include brief context only when it helps the user choose. Follow the [question presentation guidance](references/discovery-workflow.md#ask-questions-directly), including its disclosure exceptions.

Reuse actual prior answers without inventing a user statement or rationale. Treat a newly supplied free-text answer as input for reassessment before changing document choices, provider bindings, or proposed files. When evidence changes, review the affected decisions; retain independent answers that remain applicable. If the user defers a material question, retain the gap and continue work that does not depend on it.

After incorporating an interview answer or saving a discovery checkpoint, continue the current discovery/plan or ask the next consequential question. Do not end merely with "recorded" while the agreed task still has authorized work. Return to the invoking planner when discovery is sufficient; use the [plan-to-goal transition](../thoth-plan/SKILL.md#transition-from-plan-to-goal) when the plan is ready. A setup-only request does not authorize application implementation.

## Establish Hosting and Runtime Early

After purpose and users, follow [Prioritize Hosting and Runtime](references/discovery-workflow.md#prioritize-hosting-and-runtime) before dependent architecture/service choices. Include Codex Sites when relevant production-host options need comparison. A supported local-first recommendation can defer production hosting; do not follow it with a mandatory hosting menu or repeat settled scope disclaimers. For desktop products, establish Windows, macOS, both, or another required OS without inferring the target from the development machine. Ask only relevant follow-ups, reuse current answers, and verify selected-host capabilities before relying on them. Keep local prototype, preview, and production decisions distinct.

## Route Visual Design Choices

After the essential interview, route applicable unresolved UI design work to Designer through [Eight UI Concepts](../thoth-plan/SKILL.md#explore-eight-ui-concepts). Include an actual image-generation capability check in project skill review. Preserve existing visual conventions and reuse applicable approved designs. Keep generation and selection pending until exercised; a complete interview does not establish design approval. For setup-only scope, carry the selected references into the design guide without starting application implementation. Return to the current plan after the visual choice rather than restarting discovery.

## Return the Result

Provide the known project intent, applicable authorities, unresolved decisions, relevant role responsibilities, available provider choices, and a file-level setup proposal or task handoff. Show one owner for each proposed workflow action so competing frameworks cannot silently take over the same task. Preserve established document paths and propose new files only where they serve an unmet need.

Keep completion scoped to what finished. When a required decision, conflict, or capability still blocks the requested setup or plan, discovery remains incomplete even if file inspection finished. Say what was inspected and what is pending; do not open with "discovery is complete" while asking a required question or reporting blocking gaps.

Keep implementation status explicit: a discovery report, skill file, or proposed binding does not prove installed coordination. Use `[Coordinator]` for the task lead and actual specialist labels, including uppercase `[QA]`; distinguish independent agents from sequential role passes.

Persist only designated discovery/task records within the user's current authorization and host write permissions. If writes are prohibited, return the proposed records through the permitted conversation or plan output and say they are unsaved. Return to the invoking planner after discovery; do not recursively restart setup, ask permission to call an internal prerequisite, or apply the installation from this skill.
