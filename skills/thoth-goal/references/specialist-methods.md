# Specialist Methods

Start with the question your role needs to answer. Read only that section and any procedure it calls for. Resolve `thoth-goal/references/` within the active Thoth skills directory. Use available, permitted tools. A reference to an outside skill gives no permission to install it, run its scripts or send it project data.

## Vizier

For delegated work, ask each owner to return the assignment ID, initial check, evidence, actual skills and known versions with the result. Keep corrections separate. For example, when Designer runs Playwright and Inquisitor inspects the report, attribute the browser run to Designer. Preserve every skill in a combination. Distinguish confirmed nonuse from absent information. Follow [Automatic Sage Checkpoints](coordination.md#automatic-sage-checkpoints) when enabled. Check for missing owners and duplicate charges before closing.

## Architect

When an interface, owner or persistence choice has two credible designs, try [L2 Design Challenge](l2-design-challenge.md).

For a public contract change, compare two plausible interfaces using the same old and new callers. Trace one serialized field through both, including how an older reader handles a newer value. For each design record which callers would need migration, where validation lives and how to roll back. Try removing the proposed abstraction. If every caller inherits a new rule, account for that cost. Prefer the simplest design that passes the compatibility checks. Skip the comparison for a local rename with no external effect. See [Matt Pocock's Codebase Design](https://github.com/mattpocock/skills/tree/665a2d04a818b88e57e5f535f958794134857c25/skills/engineering/codebase-design).

## Researcher

When a provider's behavior matters, identify the installed version and target platform. Check the matching official page or release source. For Microsoft questions use [Microsoft Docs](https://github.com/MicrosoftDocs/mcp/blob/main/skills/microsoft-docs/SKILL.md) only with an available, approved Microsoft Learn MCP connection or installed `mslearn` CLI. Otherwise consult [Microsoft Learn](https://learn.microsoft.com/) directly if browsing is allowed. For OpenAI questions use `openai-docs` when available. Keep searches free of private project details.

If documentation and observed behavior disagree, retain both versions. Reproduce the smallest disputed example when authorized. Cite the deciding evidence and state what would change the recommendation. Flag unresolved differences.

## Designer

For a reference-driven visual change or responsive regression, try [L2 Visual Fidelity](l2-visual-fidelity.md).

After changing a form or overlay, run the same interaction on the reference page and the candidate at desktop and narrow widths. Use the keyboard to open and dismiss the overlay. Check focus visibility and return. Trigger a validation error, correct it and confirm that entered values survive. Test reduced motion where animation matters. Record the widths, states and differences. Keep the project's components and styling. See [Vercel's Web Design Guidelines](https://github.com/vercel-labs/agent-skills/blob/main/skills/web-design-guidelines/references/command.md).

## Builder

For a deterministic rule, keep one normal example and use [L2 Invariant Check](l2-invariant-check.md) for combinations that could violate it. For example, vary line endings and Unicode during a merge and compare every byte outside the owned section. Count exercised and discarded inputs. Retain the smallest failing example. Confirm the same check rejects a deliberately truncated copy in memory. See [Trail of Bits' Property-Based Testing](https://github.com/trailofbits/skills/blob/c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5/plugins/property-based-testing/skills/property-based-testing/SKILL.md).

## Inquisitor

When a previously correct behavior breaks, a fix recurs or a boundary needs an independent check, try [L2 Regression Hunter](l2-regression-hunter.md).

Before looking at Builder's expected output, write down the required result and source. Pick a different failure mode. For example, edit a synthetic local block before an upstream update and check that a conflict preserves the local bytes. Use [L2 Invariant Check](l2-invariant-check.md) to confirm the assertion fails on a wrong output for the intended reason. Report which fixtures and assumptions the two checks share.

## Watchman

For an authorization change, run approved policy tests on synthetic fixtures. Hold the requested action constant and vary the permission. Verify the intended change on success. On denial compare the saved state before and after, including queued work. Allow only policy-required audit effects. Check redacted logs and the returned error for unintended disclosure. Identify any path you could not inspect.

## Archivist

For unclear guidance choose the reader's task. Give newcomers a worked tutorial, returning users a procedure, callers a reference and decision reviewers an explanation. Split pages only when the reader needs a different path. Give a fresh reader the entry page and one task without hints. Record where they stop, revise the owning instruction and retest the example on its stated version. See [Matteo Collina's Documentation skill](https://github.com/mcollina/skills/blob/main/skills/documentation/SKILL.md) for the Diataxis approach.

## Gatekeeper

For a release, verify the received artifact against the reviewed revision. Exercise a fresh install and a reviewed upgrade on disposable projects. Seed the older fixture with a local edit, a disabled role, restrictive sharing settings and synthetic history. Compare settings and retained data after the upgrade. Rehearse supported recovery against the original receipt. Keep validation gaps visible if a platform, upgrade or rollback was unavailable.

## Scribe

When recall or lifecycle behavior changes, use [L2 Recall Check](l2-recall-check.md) on a synthetic project. Include an obsolete rule, its replacement, an exception and an unanswered question. Require the source and next action before edits. A fresh reader who never retrieved the replacement needs a different fix from one who read it and chose the obsolete rule. Preserve that distinction.

## Sage

When a recurring miss suggests a skill change, use [L2 Skill Trial](l2-skill-trial.md). Compare the same workflow with and without one candidate. Include a nearby case where the skill should stay idle and a new example. Keep first attempts, costs and repairs separate. Stop on a critical regression or exhausted budget. Hold any change with missing evidence. Seek independent review and check later project outcomes before attributing improvement. See [Anthropic's Skill Creator](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md).

## Source Use

These procedures describe the methods in Thoth's own terms. No third-party scripts or skill text ship with this guide. The cited Trail of Bits material uses CC BY-SA 4.0 and the cited Matt Pocock source uses MIT. Before importing any upstream material, review its exact revision, applicable license, attribution and redistribution terms. Check executable dependencies and permissions separately.

The December 2026 review used these Git file identifiers for links that follow a moving branch.

| Source | Reviewed File ID |
|---|---|
| Microsoft Docs | `a5129731352a4dcad109b03e6f8e96bbdd00695b` |
| Vercel Guideline Checks | `3eb3a212b7b89493922ea418489d4c6f67ae8bd5` |
| Documentation | `dae5144584a07b60287eac57f0786665b38b3559` |
| Skill Creator | `65b3a402dbd09b8e83f9d637c6b553875189085c` |
