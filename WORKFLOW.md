# Workflow

## Commit and Push Policy

The repository owner has authorized committing and pushing completed, verified project changes to lancelarsen/ThothAI after each turn that completes project changes. Use the agreed remote and branch, currently origin/main, and follow applicable branch protection and pull-request requirements.

Stage only intended files, preserve unrelated unfinished work, and report verification or push failures. Never commit secrets, private conversation history, private pilot records, or machine-specific details. Discussion-only turns require no empty commit. Force-pushing, merging a pull request, and deployment require their own authorization.

## Publish Changes That Users Install

When a verified change affects the Thoth installer, helper, bundled skills, role charters, or other installed files, publish a new version through the existing public installer and update channel as part of completing the change. Follow the [release procedure](docs/installer-verification.md#publish-a-distinct-helper-release), verify delivery in a clean install, and confirm the public ready manifest points to the tested version before reporting completion. If qualification fails, leave the existing ready version live and report the blocker. Repository documentation and internal records that do not ship with the installer follow the normal check-in policy.

## Setup Defaults for Other Projects

During initial project setup, guide users without a remote toward creating a GitHub repository. Recommend committing and pushing each completed, verified change; offer other workflows when useful or requested, and record the user's actual choice. Reuse an existing applicable policy without repeating the question. Put the accepted policy in that project's workflow authority and a short linked reminder in its AGENTS.md. Follow the [setup choice procedure](skills/thoth-discover/references/discovery-workflow.md#choose-the-commit-and-push-policy); the recommendation alone does not authorize a push.

## Plan, Then Execute the Goal

Use a focused interview to form a sufficient plan, then execute it as the agreed goal. Reuse existing facts and answers, apply routine reversible defaults within scope, and defer nonblocking decisions with owners and revisit triggers. A plan needs objective, scope, ordered next steps, responsibilities, and quantitative and qualitative acceptance; it does not need an exhaustive specification. Quantitative criteria name relevant measures or pass/fail checks. Qualitative criteria name observable qualities, examples or reference behavior, and the reviewer.

Follow the [planning readiness and transition procedure](skills/thoth-plan/SKILL.md#know-when-the-plan-is-sufficient). Continue directly into authorized execution when the actual host mode permits it. Native `/plan` and `/goal` remain host controls; do not claim to switch modes or start a persistent goal without evidence. A planning-only or setup-only request does not authorize application implementation; finish that scope and ask one concrete next-phase question when appropriate.

After each answer, saved decision, completed slice, review, or commit/push, take the next authorized step toward the full objective. Ask only for consequential missing answers and continue independent work. Stop when the objective is verified, the user requests a pause, a host limit requires it, or a genuine blocker leaves no useful independent work. A clean working tree or successful check-in is a checkpoint, not proof that the objective is done. See [objective continuation](skills/thoth-goal/SKILL.md#continue-until-the-agreed-objective-is-done).

A clear yes to "Shall I start building the first working version from this plan as a goal?" requests the [native goal handoff](skills/thoth-goal/SKILL.md#native-goal-handoff). Inspect existing goal state, use available native tools when permitted, carry the agreed acceptance into the objective, and begin execution after confirmed creation. Preserve actual host restrictions and report when native tracking could not start.
