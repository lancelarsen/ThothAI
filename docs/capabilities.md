# Capabilities and Evidence

ThothAI's promise is **Bringing Wisdom to Your Agents**. Here, wisdom means accessible project knowledge, reusable skills, accountable specialists, retained lessons, and evidence that lets a person inspect the work.

This assessment separates published source, observed behavior in the tested profile, and work still in development. Private pilot evidence is summarized here; raw project history and private acceptance artifacts are not published. Source links let readers inspect the mechanisms but do not independently reproduce the private trials.

## What We Can Substantiate

| Promise | Evidence and Current Boundary |
| --- | --- |
| Start setup with one command | After skill installation, `$thoth Set up this project.` starts discovery, interview, review, apply, and checks. Guided setup was exercised on empty and existing Windows x64/local NTFS fixtures. This is a guided entrypoint, with prerequisites and any material questions still to resolve. |
| Support existing or new projects | The setup trials covered both, including preservation of owner-edited guidance, refusal of a stale review, successful refreshed setup, and unchanged repeat runs. Coverage is bounded to the tested projects and host profile. |
| Give agents project context | Discovery and guide mapping establish fifteen authority topics. Planning and delegation procedures require relevant context, decisions, and acceptance criteria. These mechanisms provide context; they do not prove every agent always uses every relevant fact. |
| Supply skills and specialist responsibilities | Nine coordination workflows, a supporting writing utility, and ten role charters are published. The pilot observed actual specialist contributions. Codex controls delegation, and a sequential role pass is identified as such. |
| Remember decisions across chats | The Windows pilot exercised authorized save, current readback, and fresh-chat recall with sources and rationale. It also preserved an explicit no-save request. Memory is project-scoped and depends on accessible storage. |
| Adapt when knowledge changes | Implemented learning operations include correction, supersession, retirement/retraction, and explicit reinstatement. Their records distinguish historical rationale from current guidance. This changes saved project knowledge; it does not retrain the underlying model. |
| Make work traceable | Coordination records, source snapshots, findings, review evidence, handoffs, and transaction receipts exist. Traceability covers recorded observations. Authorize conversation history per project and retain raw history in private local storage outside Git. Scribe can reference accessible retained material. Complete automatic capture is not established. |
| Preserve knowledge through updates | The accepted private pilot updated a project while preserving selected providers, project knowledge, and history, then verified status, recall, and an unchanged repeat. This is evidence for that tested transition. |

The guided setup trials retained 72 project file hashes for the empty fixture and 71 for the existing fixture across their no-change repeats. The accepted private pilot used helper `0.1.0-dev.32`; later published guided setup used `0.1.0-dev.33`. These are historical acceptance observations, not a claim that every current development change has been requalified.

## Claims Still to Prove

| Desired Outcome | What Remains |
| --- | --- |
| Works wherever Codex runs, with the required permissions | Exercise the published Mac/Linux implementation through full workflows on native macOS and Linux, then qualify and update the pinned installer. Windows ARM64 also remains open. Permissions are necessary, along with compatible tools, dependencies, and supported filesystem behavior. See [platform support](platform-support.md). |
| Reliably improves agents' results | Run broader matched comparisons with retained outcomes, failures, costs, and independent judgments. Existing small comparisons do not establish a general intelligence, quality, or speed advantage. |
| Automatically remembers everything useful | Establish supported capture coverage and selection behavior. Current explicit persistence and bounded capture leave known gaps; a conversation is not automatically a saved lesson. |
| Automatically adapts future behavior | Verify that later tasks retrieve and correctly apply the changed lesson, including stale or conflicting evidence. Successful storage and recall alone do not prove changed behavior. |
| One activity view for planning and execution | The [local read-only task view](activity-view-contract.md) is published with passing automated tests. The synthetic report was checked in Chrome at desktop and narrow widths, with keyboard source expansion and run/finding navigation. This does not establish complete capture or real project-history acceptance. |
| Every workflow activates automatically | Extend installed-routing tests across native entrypoints, fresh chats, and crowded skill catalogs. Procedures and installed files do not establish universal activation or host enforcement. |

## Inspect the Mechanisms

- [Setup entrypoint and procedures](../skills/thoth/SKILL.md), [bootstrap and wizard](../skills/thoth/scripts), and [setup implementation](../packages/setup/src/index.ts).
- [Role charters](../agents) and [focused specialist assignments](../skills/thoth-goal/references/coordination.md).
- [Learning procedure](../skills/thoth-learn/SKILL.md), [recall procedure](../skills/thoth-recall/SKILL.md), [memory service](../packages/memory/src/index.ts), and [learning state](../packages/memory/src/learning-state.ts).
- [Coordination evaluation](../packages/coordination/src/index.ts), [project source observations](../packages/coordination/src/project.ts), and [history service](../packages/history/src/index.ts).
- [Update procedure](../skills/thoth-sync/SKILL.md) and [project lifecycle guide](project-lifecycle-guide.md).

## Verify It in a Project

After setup, ask Codex to show the actual installation status, mapped guides, available roles, and memory readiness. Record a harmless project decision with a known rationale, then ask for it in a fresh chat. Correct that decision and verify both the current guidance and retained history. Give a later task an acceptance criterion that requires the revised decision, and inspect whether the work follows it.

For traceability, follow one task from its assignment through specialist output, source changes, tests, review, and any authorized commit. An unavailable source, unrun check, missing contribution, or incomplete capture interval should appear as a gap. These checks make the product promise reviewable in the environment where it will be used.
