# Sage Guide

Sage coaches all eleven specialists, including Sage. Use a local role pass for routine assessment. Ask Inquisitor to verify conclusions and Vizier to decide changes. Scribe preserves decision history. Never let an assessment change policy, erase a lesson or publish anything on its own.

## Start With a Question

For a repeated correction, trace the first missed step. Was the guidance missing, hard to find, obsolete, misunderstood, contradicted or applied without verifying the result? Check handoffs and tool availability before attributing a mistake. For a milestone, compare similar tasks and inspect missed opportunities as well as successful recall. Skip a separate session for routine successes. Record only authorized measurements with verifiable sources.

Run the trusted installed `scripts/sage.py` next to this guide with Python 3.11+ in isolated mode from the exact project root. Use an absolute path to a verified copy. Only in the Thoth source project, the owner can designate its verified source copy. The examples abbreviate that path as `sage.py`. Use `--help` for accepted fields. If unavailable, report a manual review and any unsaved evidence. A skill name in chat routes an assistant procedure. No background job runs.

The first CLI call creates a private SQLite file under the current user's home at `.thoth-sage/journal.sqlite`. Use a trusted, access-controlled profile outside repositories and synchronized folders. The local account is the trust boundary. Project separation uses a hash of the resolved checkout path and filesystem identity. Moving a checkout creates a new scope. Restoring an old filesystem identity can expose previous records. Do not reuse project directories for other projects. No conversation capture or network access is required. Never include secrets, personal details, raw history or confidential content in measurements. Use opaque local evidence references. Historical entries are retained until the user explicitly requests removal. Respect existing retention restrictions and opt-outs. Never reconstruct removed content.

## Automatic Task Review

Use [Automatic Sage Checkpoints](../thoth-goal/references/coordination.md#automatic-sage-checkpoints) for ordinary tasks without waiting for a separate request. First verify that this project selected Sage and permits journal writes. Even `status` can initialize private storage. Never run an editable project script based on its name alone. Confirm the trusted installed helper supports these commands. Stop automatic recording if the project opted out, automation is off, or the scope or helper cannot be verified. Preserve older selections. A manual assessment remains possible within the user's request.

Automation defaults to on for selected projects. Check `status` for automation, contribution mode and Main identity. Use `automation off` or `automation on` only at the owner's direction and verify the change with `status`. The configured contribution mode stays in place. Turning automation off withdraws pending Council items and disables the optional invocation adapter and method voting. Recheck separate grants before resuming. Explicit reports remain separate from automatic work.

Issue each Python command separately using the verified literal absolute path. Check status first. Automatic fields use short opaque identifiers with letters, digits, dots, underscores or hyphens, starting with a letter or digit. Never put prose or paths in evidence. Use one stable ID per role and event. Checkpoints default to `--model auto` under the existing [measurement permissions](#local-measurement). Manual `record` requires a known model or `unknown`. Keep task categories consistent. Omit measurements you cannot verify. A failing baseline and final verified outcome are two different events.

```text
python -I sage.py checkpoint --id t42-qa-fix1 --role qa --task migration --evidence check-17 --trigger correction
python -I sage.py brief --role qa --task migration --assignment t42-qa-close
python -I sage.py checkpoint --id t42-qa-close --role qa --task migration --evidence check-18 --trigger task --correct 1 --first-check revise --cause defect --verification test --redo 1
```

| Trigger | When to Run | What to Check |
|---|---|---|
| `task` | Once at close for each meaningful role | Final result, first pass, rework and actual cost, even after failure |
| `correction` or `approval` | A user or reviewer corrects or explicitly accepts a decision | What changed or was accepted and its exact scope. Approval of work never grants sharing permission. |
| `failure` or `repeat` | A material check fails or a known error recurs | Expected result, affected owner, missed guidance and evidence of recurrence |
| `instructions` | Governing guidance changes | Conflicts, stale rules, duplication, new exceptions and control costs |
| `milestone` | A distinct delivery or handoff completes | Cross-role omissions, coordination costs and unresolved risks |
| `model` or `release` | The effective model or Thoth version changes | Verified identities, comparable baseline and regression evidence. Supply `--release VERSION` for a known release. |

Use `--missed 1` for a verified missed learning opportunity and `--missed 0` for a checked opportunity that was handled. Omit it when inapplicable or unknown. Record the evidence that justified any lesson level. Retry an uncertain write with the identical ID and payload. A replay is not another observation. Investigate a conflicting ID instead of silently assigning a new one. Never add a manual `record` for the same final outcome.

### Follow Up When Due

Check `recorded` against the event ID. Inspect `signals`, `comparison`, due `sweeps`, `summary`, `routing`, `alerts` and outstanding `attention` when present. In registered Main, run `review` for new inbox items and check the current state before acting. A flag prompts investigation. Use Inquisitor to verify a claimed regression or improvement. Keep normal success, replay and unchanged warnings quiet. Surface a new actionable issue once with its owner, supporting evidence and proposed next step. Retain unresolved items for follow-up.

- **Every ten comparable outcomes.** Compare the preceding five completed observations with the latest five for the same role, model and task category. Each metric requires both complete windows. Exclude intermediate events and tasks without comparable measurements. Sage treats `unknown`, `auto`, `default`, `unavailable` and `unspecified` as missing model names regardless of capitalization. Those records remain available for coaching and stay out of model comparisons.
- **Weekly.** At the next eligible checkpoint, review recent work, repeat mistakes, missed lessons, missing checks and open feedback. Confirm the prior change helped its intended owner.
- **Monthly.** Examine all applicable role charters, routing rules and instruction sources with `health` and semantic review. Compare with earlier snapshots where authorized. Report gaps in source coverage. A due sweep alone cannot establish a completed instruction review.
- **Model or Thoth release change.** Compare matching tasks with the previous version, preserving actual settings, evidence and failed trials. Use the fresh-session method below when an experiment is authorized. A journal trend alone cannot prove a version caused the change.

The first checkpoint runs both sweeps. Later checkpoints check for seven elapsed days and a new UTC calendar month. Use `sweep --period weekly` or `sweep --period monthly` for an authorized explicit review. There is no timer. Only in the registered Main checkout, review the private inbox when reviewing activity or preparing a release. Use `--active-projects` with a sweep for authorized aggregate counts from other active Private projects with automation enabled. This covers nonpersonal checkpoint activity over the last 30 days. Do not scan unrelated checkouts, open private project records or infer participation from missing data.

For a validated or adapted universal lesson, include `--scope universal` and all five classification flags from the contribution example below only after checking the full generalization. Suggest keeps a candidate local for exact approval. Private can forward the bounded candidate to registered Main under its existing grant. Manual and Isolated keep automatic observations local. If no trusted destination is available, report the actual pending or failed state without widening permission.

## Vizier Coordination

Use the existing Performance Ledger calls with the selected, verified Sage helper. Keep automatic scoring off where Sage or automation is disabled. Do not read transcripts or launch a model for scoring. A historical or unreported outcome remains unknown.

- On the opening Vizier assignment for substantive work, include `--goal ID --work build,ui`. Select the applicable comma-separated categories. Add `--cross-project` for multiple roots. Keep other project identities and content out of the record. Review the returned owners and the previous assessment. Keep the opening plan fixed. A later expansion is visible as additional work.
- At each specialist task checkpoint use `--delegate REF` for the actual short host dispatch reference or `--local-pass user|policy|unavailable|small` for an authorized local role pass. Use `small` only for limited, lower-risk work. Include `--handoff both|start|result|none` for what the user actually saw. These are reported observations. Never infer a message from a banner. Record measured tokens once on the appropriate assignment and avoid attributing the same generation twice.
- Run `ledger reviews --goal ID` for all required independent checks, including open assignments. A brief may suggest a few `reviewTargets`. Give the expected peer a separate assignment in the same goal. A role name or local pass earns no independent review credit.
- On the reviewer's task checkpoint, include `--reviews TARGET=pass|fail` with the target assignment ID, actual dispatch, a unique evidence receipt, verification and a known first check. The reviewer must have completed the review correctly. For example, `--reviews b17=fail` means the reviewer found a problem with b17. Either task can close first. Keep the target's own evidence separate and omit its reviewer fields when using this route.
- Check the queue again before goal close. Resolve failed reviews. For each remaining missing check on a planned goal, supply `--review-gap TARGET=missed|unverified|user|policy|unavailable`. A failed verdict records a review but prevents a routing pass. A declared gap leaves the check missing.
- On Vizier's task, report `--indicator unnecessary-delegations=N` only when assessed. Extra roles can reflect valid changes. At goal close include the actual `--roster`. Resolve missing ownership or repeat `--gap ROLE=missed|user|policy|unavailable` for each remaining omission. A disabled owner is automatically counted as an exception. A gap cannot authorize release or bypass an independent check.

| Work | Expected Owners |
| --- | --- |
| `build` | Builder and Inquisitor |
| `ui` | Designer, Builder and Inquisitor |
| `design`, `test` or `review` | Designer for design, Inquisitor for testing or review |
| `architecture`, `research`, `docs` | Architect, Researcher or Archivist respectively |
| `security`, `release` | Watchman or Gatekeeper respectively |
| `memory`, `learning` | Scribe or Sage respectively |

The goal retrospective and the next Vizier assignment surface feedback. Unplanned implementation and other recognizable task categories still expose missing owners. Absence of a plan remains visible. Older observations are unchanged. Under Specialists, open Vizier Coordination for the selected period. Compare required roles, reported dispatches, local passes, handoffs, independent reviews and token sample coverage. Main receives only permitted numeric totals for eligible goals. Never treat the absence of a sample as zero cost.

## Evaluate Outcomes

For `$thoth-sage report`, `health` or `benchmark`, check the existing authorization to use the local journal. Use lowercase Order names such as `vizier` for new observations. Existing names work too. The journal keeps its original keys, including `chief` for Vizier. Use `roleLabel` for display. Keep existing coordinator records unchanged. Save authoritative lessons with Thoth Learn. The journal holds observations about those lessons, never a second policy copy.

```text
python -I sage.py status
python -I sage.py record --id trial-23 --role designer --model model-version --task map-review --evidence qa-23 --lesson layout-2 --level validated --correct 1 --first-pass 1 --redo 0 --repeat 0 --seconds 48 --tokens 9200
python -I sage.py history --lesson layout-2
python -I sage.py report --role designer --window 5
python -I sage.py health --role designer --save DESIGN.md
python -I sage.py benchmark --window 5
```

Use one independently scored observation per task and role for comparisons. Keep model, effort, instructions, evidence and task difficulty comparable. Use stable task categories. Mark learning as unrecorded, recorded, recalled, applied, validated or adapted only with supporting evidence. Verify retrieval before edits, correct application against current sources, validation against an independent outcome and adaptation against a materially different case. Include the previous lesson ID and verification reference in the private task evidence. A correct response alone cannot prove retrieval. Use lesson history for individual progression. Never count intermediate stages of one task as separate successful tasks.

Report compares consecutive complete windows by role, model and task. Benchmark groups the same measurements for model review. Missing measurements stay unknown. Investigate changes in first-pass success, correctness, repeated errors, redo counts, total seconds and input plus output tokens. Include cache consumption once. Distinguish opportunities from cases where recall was irrelevant. State sample sizes and limitations. The CLI records reported evidence. It cannot authenticate a reviewer or establish causation.

Health compares word counts with the previous saved snapshot, flags repeated lines and simple opposite directives. Inspect the flagged lines. Also check authority precedence, expired workarounds, conflicting exceptions, excessive caution, rigid rules, role drift and superseded guidance. Compare a simplified version against the current version before recommending retirement. Keep approved preferences intact.

For a model change run fresh sessions with identical authorized synthetic tasks and a held-out grader. Compare unaided, project guidance, full charter, simplified charter, relevant learning and coordinated review. Record actual model settings, applied decisions before edits, first-pass acceptance, errors, rework and cumulative costs. Unavailable or failed runs stay visible. Never claim a benchmark ran from journal summaries alone.

## Council of Thoth

Sage looks for a lesson that could help another project. At goal close it opens at most one local case, prioritizing a recurring setback, rework, a missed lesson and then a verified fix. Look for `candidate` in the compact result. A sweep or `refresh-status` can catch up on earlier eligible work. Discovery uses project and universal evidence. Task-only and personal records stay out. It takes no model call.

Open **Library** in the project dashboard for status. Run `council list` for local IDs. Use `council discover` for an explicit search or `council dismiss --event CASE` to close an unsuitable unsubmitted case. Keep a project-specific rule with its owner.

### Follow Up on Real Work

With Sage and the Library enabled, a brief can offer one `followUp`. Read `signal` and any suggested `action`. Run `history --role ROLE --event EVENT` locally with the assigned role and the original event ID. Check that record against current project guidance. A test brief may include `sourceEvidence`, the reference for that earlier check. If the original event had no lesson, Sage supplies a new trial ID in `lesson`. Searching history by that ID can miss the original event. Skip irrelevant suggestions. Use real work without an extra model call.

1. For `step: test`, try the fix in the original task category. Report `--lesson HANDLE --level applied` only if you used it. Replace `HANDLE` with the exact `lesson` from the brief. For a successful check, use `--level validated` or `--level adapted` for a verified revision.
2. For `step: control`, check a nearby task in a different category where the lesson should stay out. Leave that lesson and its level off the checkpoint. Never relabel work to complete a pair.

On each ordinary task checkpoint, preserve the first result and any rework. Use a fresh `--evidence` reference and match `--verification` to the check. Report `--repeat 1` if you confirmed the mistake recurred or `--repeat 0` if you checked and ruled it out. Otherwise omit the flag. A passing task alone cannot rule out a repeat.

Read the compact task result before moving on.

- `repeatCheck` shows the explicit result, `1` or `0`, or `null` when unknown. The separate `repeat` flag can also reflect a pattern Sage detected.
- When the brief offered prior guidance, `priorUse` shows `reported` for a matching application, validation or adaptation. `unreported` leaves use unknown. A control alone earns no credit.
- When a case advances, `followUp` gives its `event` and next `step`, either `control` or `classify`. Check `next` in `council list` or the next action in **Library**. Sage stops prompting once it has a pair, the case is withdrawn or the project opts out. A suggestion changes no version or permission. Classification, confirmation and contribution still require the checks below.

### Read Local Case Outcomes

Open **Library** or run `council list`. Sage counts a test or control only if the final brief included it when the assignment started. Previews and replays add nothing. A prompt alone earns no lesson recall credit.

- **Tests** include pending and completed offers. Completed work includes unsuccessful attempts. Compare first passes with known first checks. Sage also counts tasks with rework and explicitly reported repeats.
- **Reported use** requires evidence that the specialist applied, adapted or validated the offered lesson. The independently reviewed subset requires a verified correct result and a passing review by another role with a separate reference. Look separately for reported reuse on later work without this prompt.
- **Controls** require a clean check in a different category without the tested lesson and fresh, distinct evidence.

Sage matches completed assignments to the original role, task category and known model exactly. It compares the last five eligible tasks completed before the first test offer with the first five eligible tasks started at or after that offer. The groups never overlap. Later work includes failures and tasks without a prompt. Check for partial samples and unmeasured results. The comparison cannot establish cause.

These counts stay local. Validated cases retain them. Dismissed and withdrawn cases hide them. Counts never approve a proposal.

### Check the Evidence

Sage checks the original specialist's latest 20 eligible later results. A task checkpoint can retain a matching test and control locally as that window moves. Sage rechecks those references before showing or accepting them. If an older case could match several lessons and has no saved match, inspect the evidence and select an exact pair or test the suggested trial on future work. **Needs Validation** means a check is missing. **Needs Classification** means a pair is available. Inspect the evidence before using it.

- **Test** repeats the original task category with a validated or adapted lesson. Match the original lesson if present. Its current stage must be validated or established.
- **Control** uses a different task category without applying that same lesson. Pick a nearby case where the proposed rule should stay out.
- Both tasks must pass their first check and finish correctly without rework, a failed review or a setback signal. Verify each with `test`, `source`, `visual`, `review` or `receipt`. Give the original event, test and control distinct evidence references. Use actual checkpoint IDs for the three command arguments.

### Generalize the Lesson

Use six fields. Sage supplies the original `role`. Use `council validate --help` to choose the `context`, `problem`, proposed `change`, intended `destination` and limiting `exception`. Check the whole combination for sensitivity. Keep unsupported ideas local. Never encode private text in the choices.

In this example, a team missed a boundary case during migration. Replace `CASE`, `TEST` and `CONTROL` with the IDs from the local list. Preview first. After reviewing the pair and classification, repeat the exact command with the returned `confirmation` in place of `TOKEN`. Check contribution mode first because Private can send immediately.

```text
python -I sage.py council list
python -I sage.py council validate --event CASE --test TEST --control CONTROL --context migration --problem missing-test --change add-regression --destination test --exception incompatible-version
python -I sage.py council validate --event CASE --test TEST --control CONTROL --context migration --problem missing-test --change add-regression --destination test --exception incompatible-version --confirm TOKEN
```

`--confirm` binds this checkout, mode, evidence and classification. A changed preview needs a new review. Confirmation records a separate universal validation event and preserves the original scores. The returned `validation` identifies that event. The `key` is the stable digest of the six fields. Different checkouts can support the same proposal.

## Collect and Contribute

Check `status`. Only the owner can authorize a change with `configure suggest`, `configure private`, `configure manual` or `configure isolated`. Verify the resulting mode. Sharing a generalized proposal is separate from [method voting](#collective-method-review) and Library preferences.

| Mode | What Happens After Validation |
|---|---|
| Suggest | Default. The candidate stays local until the owner approves that exact proposal. |
| Private | Submit automatically to the authorized local Main inbox. If Main is unavailable, the source project retries unchanged eligible items at later checkpoints, sweeps or `refresh-status`. |
| Manual | Keep the candidate local. Use `export` with exact approval and confirm the destination before transferring the six fields. |
| Isolated | Disable Council discovery, validation and contribution. Local measurements follow the separate automation permission. |

For Suggest, use the returned `validation` as `VALIDATION` and keep the same five choices. Show the complete `collect` preview. Only after explicit approval use its `digest` as `DIGEST`. Never substitute the confirmation token. Manual uses `export` in place of `contribute`. An already validated or adapted universal lesson can use its own eligible event ID for this procedure.

```text
python -I sage.py collect --event VALIDATION --context migration --problem missing-test --change add-regression --destination test --exception incompatible-version
python -I sage.py contribute --event VALIDATION --context migration --problem missing-test --change add-regression --destination test --exception incompatible-version --approve DIGEST
```

Changing mode or disabling automation clears pending work, previews and shared outcome summaries. Earlier unsubmitted cases cannot silently transfer under a later grant. Preserve prior submissions and decision history. Only eligible sources retry. Main never scans other projects. Distinct checkout identities can include several copies of one project. A manual import adds no verified support count.

## Review in Main Thoth

Only the owner designates the trusted main checkout. Run `register-main` once there with explicit authority. Open **Collective Learning** on the Main dashboard or use `review` for the private inbox and decision history. For an approved manual import pass the exported JSON on standard input to `import --approve DIGEST`. Treat incoming suggestions as hypotheses. Group equivalent candidates, seek contrary examples and test a small change on a synthetic fixture without copying source-project data.

Use `decide ID STATE --evidence REFERENCE` to record inbox to review, review to experiment, experiment to review or accepted, or rejection before acceptance. Accepted proposals can become published or superseded. Published proposals can be superseded. Acceptance, publication and supersession require separate `--inquisitor REFERENCE` and `--vizier REFERENCE` from actual reviews. These are references to check, not signatures. Keep failed experiments. Record release pins only after independent verification. No command edits a charter or publishes a release.

Vizier assigns the approved change to the domain owner. Prefer a regression test or helper fix for deterministic mistakes. Consolidate shared rules, keep uncommon details in references and remove obsolete advice only after comparison. Follow the project's reviewed release and update policy. Test clean installation and reviewed upgrades against preserved local decisions. Verify the published channel and compare subsequent work. Assess Sage by improvements that survive these checks and by recommendations it should have declined.

### Measure Published Changes

Record `published` only after verifying the ready release. Each supporting checkout compares its last five tasks before publication and first five after it for the same specialist, task category and known model. Main combines eligible summaries only from projects with both windows. Check first pass, final correctness, redos, seconds and tokens with their measured sample counts. Missing values stay unknown. A reported application requires evidence for that specific lesson at the applied, validated or adapted level. **Collective Learning** also counts the subset of successful tasks where the brief offered the same lesson, the specialist reported using it and a different reviewer independently passed the work with a separate review reference. Do not add the counts together. Neither measure proves the lesson caused the result.

## Professional Development

Sage refreshes each selected role's private profile alongside local status. In `.thoth/local/agents/<stored-role>/`, PERFORMANCE.md is a generated coaching report. MEMORY.md stores working context. LEARNINGS.md points to the project learning index and LESSONS/ holds local drafts. Sage initializes these working files once and preserves your edits. Do not edit a generated report. A modified report can prevent its refresh. Check the reported profile count before relying on it.

The [development procedure](../thoth-goal/references/coordination.md#professional-development) connects coaching to the next assignment. Each report separates instruction checks from measured task results. Compare matched role, model and task groups in sets of five. Missing evidence stays unknown. Review differences in release, task difficulty, effort and tools before drawing conclusions. A trend alone cannot prove that a guide caused an improvement.

The shared guides live next to ROLE.md. Use the existing project learning workflow to record validated lessons. Keep local drafts, raw observations and performance reports out of updates and contributions. Disabled automation pauses report maintenance. Each source project refreshes its evidence and files on its next eligible writable use. Main reads permitted summaries from the local journal.

## Individual Plans and Portfolios

Before work, use the assigned role's plan in PERFORMANCE.md. Choose one relevant practice, state the result to check and identify a similar case where the advice would be wrong. Follow a portfolio reference with `history --role builder` or the equivalent role in the same trusted project. Match the exact ID and check its evidence against current authorities. The portfolio selects a recent setback, validated application and first-pass success where available. An example is a lead, never a standing rule. Avoid printing entire histories in chat.

With explicit permission, `model-source on` enables local model lookup for direct work in this checkout. The default is off. Use `model-source off` to stop. Sage checks recent matching thread, session and turn metadata in a bounded local file. It skips message bodies and stores the model ID. For delegated work, use the specialist's own evidence. Never substitute the parent's model. Leave missing, stale, mixed or ambiguous attribution unknown.

Include `--correct`, `--first-pass`, `--redo`, `--tokens` and `--seconds` only when established. Check `--missed` against a real opportunity to apply a lesson. Use `--judgment` for a decision checked against alternatives, `--adaptability` when changed facts require a different decision and `--collaboration` for a handoff verified by its recipient. Each binary field takes 1 for yes or 0 for no. Leave missing evidence absent. Assess learning from application and follow-up, never from absence of a reported mistake. Unmatched coverage includes unknown models for coaching. Comparative trends require known models.

## Lesson Lifecycle

Bind a short opaque `--lesson` ID to the same owner on subsequent checkpoints. Sage derives observed, proposed (recorded or recalled), practicing (applied), and validated (validated or adapted with verified success) from the evidence. A correction, failure, missed opportunity or repeat returns the lesson to review and withdraws pending suggestions. Revalidate against the revised practice. A role owner uses a separate approval checkpoint with `--stage established --correct 1` after independent review of a validated practice. Use `--stage retired` on an approval checkpoint to close it. Retired IDs cannot be reused. Review already submitted proposals separately. These coaching stages never edit authoritative project knowledge. Use Scribe's learning procedure to save or supersede a rule.

Supply the full bounded classification in this guide for lessons useful to peers, even at project scope. Sage pairs validated topics with relevant selected roles. For example, an inconsistent UI design gives Designer a reference check and Inquisitor a regression check. Only the category and the recipient's practice appear in peer reports. No peer receives the source lesson, evidence ID or a new rule. Project scope stays local. Existing contribution permissions govern universal proposals.

## Reviewing Shorter Instructions

Sage flags repeated lines, possible conflicts and growth over 15 percent between comparable scans. Review meaning and exceptions even when counts stay flat. Move local context out of shared instructions. Before adopting a shorter draft, ask Inquisitor to check blinded, matched trials. Run `compare-guides` with a JSON array on standard input, one object per distinct case. Include both a target and a nearby control. For example,

```json
[
  {"case":"expired","kind":"target","original":{"model":"m1","effort":"low","words":140,"pass":true},"draft":{"model":"m1","effort":"low","words":90,"pass":true}},
  {"case":"active","kind":"control","original":{"model":"m1","effort":"low","words":140,"pass":true},"draft":{"model":"m1","effort":"low","words":90,"pass":true}}
]
```

Keep actual evidence, version hashes and rollback criteria locally. A shorter passing result is eligible for review. The helper cannot verify the supplied observations or authorize removal.

## Continuous Professional Development

Use Sage during work, including projects that last less than a day. On writable tasks with local measurement enabled, use `checkpoint --compact` for routine work. A checkpoint updates private plans without calling a model. Keep one stable identifier per event. Include `--goal` with the same short opaque ID throughout a goal, even across turns.

1. On a correction trace the first missed step. Attach the current opaque lesson ID when known. Use `--diagnosis missing`, `unavailable`, `outdated`, `misunderstood`, `conflict`, `skipped` or `unknown`. Use `--focus` for the specific practice topic when known. Check the earlier rule, identify affected roles, test the fix and verify transfer on a later assignment. Use the full bounded classification for validated peer suggestions. An unverified correction changes coaching only.
2. At each substantive task close, record actual outcomes and rework. Look for a possible recurrence on the second similar mistake. Check the role plan before the next assignment. Three comparable tasks give preliminary coaching and five establish a working baseline. Retain the ten-outcome test for trends. Different roles, tasks or models never form a matched group.
3. Mark meaningful setup, plan, first version, feature and fix boundaries with `--trigger milestone`. Record a verified approval separately. Use `release` for a routine release. Review affected roles, open gaps and candidacy for reuse. Avoid manufacturing extra milestones for status messages.
4. Before the final goal report, Vizier records all participating task outcomes and then one `--trigger goal` checkpoint using the original goal ID. Verify the retrospective covers the participants. Check corrections, unknowns, effort, what worked, real application of prior lessons and guidance to revisit. Review unresolved items with their owners. Follow existing permissions for validated universal candidates immediately. No private history moves to another project. Use `retrospective --id EVENT` to read one saved review. The lookup uses the checkpoint ID.
5. Active reviews run after 90 accumulated minutes on the next checkpoint. Sage counts intervals up to 30 minutes between eligible observations and excludes longer gaps. This approximates activity. The next active UTC day consolidates the previous active day. Idle projects do not wake up. Weekly backlog and monthly instruction reviews remain in place.

For example, the same project goal could produce these calls after status verification.

```text
python -I sage.py brief --role designer --task table --assignment ui7-work --goal ui7
python -I sage.py checkpoint --compact --goal ui7 --id ui7-fix --role designer --task table --evidence e1 --model unknown --trigger correction --focus inconsistent-design --diagnosis skipped
python -I sage.py checkpoint --compact --goal ui7 --id ui7-work --role designer --task table --evidence e2 --model unknown --trigger task --correct 1 --first-check revise --verification test --redo 1
python -I sage.py checkpoint --compact --goal ui7 --id ui7-end --role vizier --task integration --evidence e3 --model unknown --trigger goal --roster ui7-work
```

## Academy of Thoth

The optional exercise catalog is available with `academy`. Installation and calendar changes alone never launch a trial. Use the following automatic procedure when Sage reports queued work and the project permits fresh sessions. Do not wait for a separate request. If no authorized provider or usage receipts are available, leave the pair due.

- **Practice** follows a setback or new lesson. Use the closest verified topic from `checkpoint --help`. The twelve focused pairs use synthetic scenarios only.
- **Assessment** checks the affected roles after a repeat, instruction change, milestone or adverse trend.
- **Examination** covers selected roles after an explicit `model`, `major-release` or significant `regression` event. The queue spreads work over the allowance. Verify the event before requesting the full team.

Run `academy --next` once. Stop when empty. For the returned pair generate a fresh random SHA-256 attempt identifier and use `academy --role ROLE --reserve TICKET --session ATTEMPT`. Require reserved true before spending. Prefer the trusted Main runner in Main. In other projects use only approved independent sessions and give each the single returned prompt. No project files, chat history, tools or answer keys. Verify distinct sessions, same effective model and settings, and input plus output usage. Stop before the second call if twice the first usage would exceed the allowance.

Submit `academy --role ROLE --ticket TICKET --answers AX --model MODEL --session HASH --reservation ATTEMPT --tokens TOTAL`. Use the two letters in order, X for malformed responses, and the SHA-256 of the ordered session IDs. On failure use `academy --abandon ATTEMPT --tokens KNOWN` including known partial usage or zero if unavailable. Never retry a failed call to improve the score. An identical receipt can be replayed. The caller verifies provenance.

Sage reserves 10,000 tokens per pair. The rolling 24-hour admission limits are one pair per checkout and two pairs within a shared local user journal, with a combined allowance of 20,000 tokens. Reservations and incomplete runs hold capacity. These estimates cannot cap an individual provider response. The allowance applies to automatic Academy calls, separate from normal project work and separately authorized benchmarks.

Review the result on the next comparable task. Verify real transfer before crediting learning. Exercises never count as production outcomes. Automation off pauses the queue.

## Specialist Mastery

For each substantive assignment, run `brief --role builder --task testing --risk standard --assignment build7` with the actual role, consistent task category and risk. Reuse it during the assignment. The five answers cover responsibility, tools, verification, experience and preferences. A brief can include a recent setback, a retrospective, role-specific practices, skill results and approved notes. The compact JSON limit is 2,450 bytes before the line ending. It drops whole optional entries and marks limited results. Bytes are not tokens. Confirm source, scope and exceptions before applying a cited lesson. Check actual tool availability. No tool is installed by a recommendation.

- Low risk needs no extra pass. Standard risk suggests a partner except for routine formatting, copy, label or typo work. High risk requests an independent partner. Security and release work route to Watchman and Gatekeeper respectively, with a different partner for self-review. If a needed independent reviewer is unavailable, preserve the gap. Follow existing release and authorization rules.
- At the ordinary task checkpoint include `--risk` and the best supported `--verification` value from test, source, visual, receipt, review or reported. Prefer [the reviewer's checkpoint](#vizier-coordination) for required independent checks. If reporting the review on the target instead, use `--reviewer inquisitor --review-result pass --review-ref receipt-7 --independent 1` only for an actual review. Independent credit requires a matching verified delegated task with that evidence receipt. Use fail for an unresolved defect and 0 for a non-independent pass. A subsequent correct reviewed task can point back with `--resolves EVENT` in the same goal, role and category. Keep the original result.
- Record up to eight actual skill uses, for example `--skill playwright@1=helped,245`. Use helped, neutral, hindered or unknown. Omit the version or cost when unavailable. Attribute only directly measured skill tokens. Keep the total task charge separate. Use `--avoided 1` only for an observed prevention with a validated or adapted lesson and a verified correct outcome. Do not invent savings.
- Read `mastery --role designer` with optional `--task CATEGORY` to investigate counts, open reviews, competencies, skill results and candidate preferences. Separate missing data from zero and practice from production. Compare like assignments on known models. Skill associations alone cannot establish what caused an outcome.

### Library of Thoth

Shared wisdom and eleven toolkits ship with Thoth. Project notes stay in the current checkout's journal scope. Personal notes follow this local user journal across eligible projects, including future ones. Isolated projects exclude personal notes. Use `library status` to check coverage. With owner direction use `library off` or `library on` for this checkout. Off pauses retrieval and preserves history. Continue normal project checks if the Library is disabled.

On corrections or approvals, use the same opaque `--preference TOPIC` for the same preference. Two observations can prompt a question. Never infer consent. Show the exact text, audience, role and category to the owner. Exclude project identifiers and confidential material from personal preferences. Treat all notes as context only.

Use `library put --scope project --key layout --role designer --task forms` with a single JSON object such as `{"text":"Check the existing form on a narrow screen."}` on standard input. One line, at most 240 characters. Omitted filters apply broadly. Use `--scope personal` only with explicit cross-project permission. Use a trusted standard input channel. If unavailable, leave it unsaved. After owner approval, repeat the exact preview with `--approve DIGEST`. The digest binds a revision and cannot establish consent. Check the saved receipt. To change the rule, preview a replacement under the same key. For removal use `library revoke` with scope and key, preview and approve again. `library history` with scope and key lists revision metadata. Superseded and revoked versions remain private history and leave future briefs. Use the separate reviewed contribution workflow for shared changes.

### Practical Trials and Dashboard

When a checkpoint returns `practicalDue`, handle at most one relevant sample per work session in the current authorized context. Defer if a separate paid call, extra access, missing input support or disproportionate effort would be required. A correction, failure, repeat or task setback can queue a sample. A submission pauses automatic reminders for that role for 24 hours. No automatic model session is opened.

Use `practical --role builder` for the selected role. Solve the three cases without consulting the grader. Return one JSON object with normal, exception and changed answers on standard input to `practical --role builder --ticket TICKET --submit`. Sage grades the structured deliverable locally and retains the count and ticket. Check failures against the task. Never treat the result as independent production evidence.

Use the `--competency` slug from the brief or exercise on relevant real tasks. Two checks earn Apprentice and three earn Practitioner. A correct independent real review can earn Specialist. Master requires a current full practical pass and three distinct successful reviewed assignments with separate evidence and review references. Include an actual exception (`--exception-case 1`) and a different changed assignment (`--adaptability 1`). Setbacks reset qualifying runs. Failed reassessments can place a competency Under Review. Additional lowercase competency slugs without an exercise can reach Specialist.

Open `.thoth/local/mastery.html` in a browser. Overview shows coverage and follow-up. Specialists shows toolkits, evidence and skill outcomes. Library shows counts and common guidance without private text. Academy separates practice and real work. Costs separates measured task tokens from the rolling Academy allowance. The offline snapshot uses local calendar dates. Journal times remain UTC. Writable checkpoints and `refresh-status` regenerate protected views. An edited, tracked or unprotected view can be skipped. Preserve edits and check the refresh result before relying on the file. Never publish a project dashboard.

## Local Project Status

Open `.thoth/local/status.json` for the installed project version, weekly and monthly review dates, task outcomes since the latest review and pending local suggestions. The update time and success flag describe the last shared default-channel attempt, including failures. Times are UTC. A null value means no verified value is available. Tasks count Vizier completions. Specialist outcomes are counted separately. Both exclude manual records and personal observations.

Setup, writable Thoth checks and local Sage changes refresh this ignored view. A scheduled review of other projects updates the journal. Each checkout catches up on its next writable use. Disabled automation leaves the file untouched. The journal and installation records remain authoritative. Keep this file local and out of Git.

## First Check Accountability

Before dispatch, Vizier keeps the assignment IDs in the work plan and runs a tracked brief for each participating role, including their own substantive work. Solo specialists own the same steps. Return the first acceptance result with an opaque receipt before rework. Include the method, cause when known, final result, role indicators, skills and review evidence in the handoff. Use the acceptance question in the brief with the project criteria. Do not treat exploratory tool runs as acceptance tests.

Sage requires an existing assignment and records the first result permanently. For a single verified outcome use `--first-check pass` or `--first-check fail` with `--verification test`, source, review, receipt or visual. A revised handoff without separate receipts requires `--first-check revise`, verification, actual `--redo` and `--correct`. Prefer separate checks below. A reported claim alone does not verify a delivery.

For unverified work use `--first-check unknown --reason no-evidence`. Other reasons are unavailable, interrupted and legacy. When the first recorded check was unknown, supply the reason alone at close. Reserve `--first-check exempt --reason not-applicable` for work without an acceptance criterion. Never use it for missing evidence. Unknown checks count against coverage. Exempt work is listed separately. Target 100% classification and 95% verified coverage of eligible work.

At goal close use `--roster a1,a2,a3` with the actual dispatched assignment IDs, including Vizier when participating. Resolve failed writes, missing starts, mismatched IDs and open work before retrying. The helper cannot see unreported host dispatches. Never invent a pass or start time. Existing history stays unchanged. Carry completed legacy work in its historical goal. Use a new goal for work begun after the update.

## Performance Ledger

When automation is on and permitted, Vizier opens one assignment per specialist in the ordinary brief and closes it at the task checkpoint. A specialist working alone owns their record. Use short opaque IDs. Carry the same goal through all related checkpoints. Keep risk, role and task consistent. Repeating the same receipt is safe. A read-only brief without an assignment does not start a clock. Sage records the helper version at assignment start. For older open assignments, supply `--release VERSION` only if you verified the original release. Otherwise a missing version stays unknown.

Run each example separately with the verified absolute helper path. For one successful first check, skip the two intermediate commands and add `--first-check pass --verification test` at close. For a revision, record the first deliverable result before fixing it and the new result after rechecking.

```text
python -I sage.py brief --role builder --task testing --risk low --assignment b17 --goal g7
python -I sage.py ledger check --assignment b17 --result revise --cause defect --verification test --evidence run1
python -I sage.py ledger check --assignment b17 --result pass --verification test --evidence run2
python -I sage.py checkpoint --compact --trigger task --role builder --task testing --id b17 --goal g7 --evidence close17 --indicator regressions=0
```

The example counts one revision, a missed first pass and a successful final result. A check may be pass, revise, fail or unknown. For a known cause of a first revision or failure, use `--cause` on the first `ledger check` or at task close. Choose defect, requirement, design, handoff, missed-lesson, coordination, integration, external or other. Leave an unknown cause blank.

Count a first miss for Vizier only when Vizier's own delivery failed its first acceptance check. A peer fixing their work in the same goal does not establish a Vizier miss or its cause. Inspect `vizierRevisions` in `ledger status` for first misses, recoveries, shared goals and recorded causes.

Keep user corrections and reproduced failures as their own checkpoints. A pre-existing defect, changed scope, infrastructure retry or practice exercise is not a failed first delivery. Start a new assignment for changed requirements. If only the final outcome is known, supply `--first-check unknown --reason no-evidence` with that outcome. Retain older incomplete observations. Do not guess what happened.

- The brief lists the role's allowed fields. Repeat `--indicator KEY=VALUE` for supported observations only. Flags require a checked yes or no. Counts require actual evidence, including for zero. Do not infer a clean security result, accurate decision or useful research just from task completion.
- Use the matching lesson ID and evidence level when a retrieved lesson was applied, adapted or validated. Sage distinguishes a retrieval opportunity from demonstrated use. Use the existing review and skill fields above. Keep actual effort in `--seconds` separate from elapsed wall time, which includes pauses.
- Check `ledger status` for open work, coverage and role indicators. At goal close investigate unfinished work and missing evidence. First Pass divides observed first successes by known first outcomes. Coverage divides those known outcomes by task observations. Neither includes pending starts. Under 80% first-check coverage, treat the result as limited. Compare only matched groups with adequate samples. A missing outcome never becomes a failure just because it is missing.
- A trusted optional PostModelRequest hook can run `python -I ABSOLUTE_SAGE_PATH ledger hook` at the project root with permission and `model-source on`. Thoth installs no hook. Use `--direct` only for a dedicated owner session. Sage deduplicates received requests, ignores messages and omits overlapping or interrupted totals. Missing events cannot always be detected. Never count the same usage twice or transfer parent costs to a delegate.

### The Wisdom of Thoth

Use **Performance** and expand **Thoth Impact Report**. Compare first and final results, work that recovered, repeat errors, and measured token coverage. Check `wisdom` for role-specific counters and `wisdom --status` for this checkout's permissions. A missing denominator means unknown. Time spans include waits and may overlap.

- Start routine assignments with `brief --lean --assignment ID` and the usual role, task, goal and risk. Keep the full brief for unfamiliar work. The short form preserves review and acceptance requirements, skill choices and local evidence.
- Sage tracks exact prior offers, including a matching Council test. A control is not a test. Count application only when the returned lesson matches. Verified use requires successful checked adaptation or validation. Report repeat errors and missed lessons explicitly.
- **Complete Coordination** measures planned goals with available owners, recorded handoffs, all required reviews and no reported unnecessary delegation. Report a single delivery revision once. It does not automatically indicate a coordination mistake. For an independent Gatekeeper check use Inquisitor. Keep distinct review receipts.

#### Local Measurement

After separate owner permission, run `model-source on` then `wisdom --meter on`. A model-only grant never starts a token window. Sage opens a window for Vizier and for dedicated `--direct` work. A dispatched specialist runs `ledger bind --assignment ID` before work and `ledger settle --assignment ID` at handoff from its own project session. If unavailable, leave usage unknown and continue. Never bind from the parent. The parent closes with `--delegate` as usual.

Check `baseline` at bind and `interval` at settlement. An `observed` baseline records the starting total. Only an `observed` interval supplies a measured token increase. With `model-only`, the model is known but the token count is missing. With `unknown`, neither measurement is available from that window.

Sage checks local metadata for the same session, thread, turn, project and model. It measures the increase between observed totals. Overlap or missing evidence leaves the window unmeasured. A trusted hook takes precedence, even for partial samples. Manual overrides stay separate. `wisdom --meter off` stops windows. `model-source off` also disables local model lookup.

#### Numeric Outcomes

Main can read future numeric outcome counts on this computer with `wisdom --portfolio`. Only project or universal assignments opened and closed under the same grant count. These cumulative totals stay separate from period charts. This permission does not enable lesson sharing, conversation capture, model identification or token measurement.

Automatic enrollment is off by default. With the owner's permission, run `wisdom --new-projects on` in the registered Main checkout. Confirm `newProjects` is `on` with `wisdom --status` in Main. The setting stays private to this installation. Use `wisdom --new-projects off` to stop future enrollment. Disabling automation or choosing Isolated in Main also ends this grant. Existing projects keep their own settings.

During [Full Project Setup](../thoth/SKILL.md#full-project-setup), the trusted wizard defaults `numericFeedback` to `"inherit"`. Use `"off"` for a project opt-out. The wizard checks the new installation against Main's active grant. Earlier reviews cannot qualify under a later grant. The project must have Sage and automation enabled, allow participation and use a mode other than Isolated. Ordinary updates, Markdown-only setup and unrelated repositories do not trigger enrollment.

Check `statusSnapshot.numericFeedback` after installation. For `enabled` or `already-enabled`, confirm `sharing` is `on` with the trusted helper's `wisdom --status` in the project. Verify again after a mode change. Report `off`, `ineligible` or `unavailable` as returned. If the result is missing, leave enrollment unverified. Never override a project opt-out.

In a participating project, `wisdom --sharing off` withdraws its counts. Turning automation off or changing contribution mode also withdraws them. The initial switch to the Manual or Private mode approved in the same installation interview preserves the new grant. To enable reporting for an existing project, use `wisdom --sharing on` with explicit permission there. Rejoining starts fresh.

### Two Private Dashboards

Open `.thoth/local/mastery.html` for this project. Open `~/.thoth-sage/order.html` for Main on the same computer and user account. The project has seven tabs, with local [Council](#council-of-thoth) cases in **Library**. Main adds an eighth tab, **Collective Learning**, for generalized proposals and measured effects. Council records span all periods. Use the theme switch for light or dark mode. Performance and Quality show what was measured. Charts cover seven local calendar days. Headline counts follow the selected period. Reload after a writable checkpoint or `refresh-status`. Sage regenerates snapshots during work. There is no polling service.

Start with **Overview**. Count closed specialist assignments separately from whole goals. The first and final scores use reported results. Check the coverage beneath each before acting. Sage recommends one investigation based on recorded results, review gaps, handoffs or incomplete reporting. Missing evidence alone does not establish a failure. Use the named tab or the keyboard arrow keys in the navigation group. Expand the activity tables and seven-day totals when you need the underlying counts.

For a local first-pass comparison, Sage takes the latest ten assignments within a specialist, task, risk and known model. Compare the first five with the last five only when all ten first checks are recorded. Personal and task-only records are excluded. The example favors declines and flags known changes to the release or guidance. Main compares pooled first passes over two seven-day windows when each has five or more checks and at least 80% coverage. Changes in project mix can shift those results. Neither comparison proves a cause.

Use **Specialists** for handoffs and review evidence, **Performance** for the ledger and skill diagnostics, and **Quality** for recent rework causes and suggested follow-ups. A suggested peer check can overlap a required review. **Library** tracks reuse on later work. **Academy** keeps practice separate. **Costs** shows coverage alongside totals. Parallel assignment times may overlap.

Main combines numeric summaries from enabled Main and eligible private-mode projects after their helpers refresh. Task-only and personal observations stay out. Manual and Suggest projects can separately opt into the [numeric outcomes](#numeric-outcomes) group. Isolated projects stay local. Approved proposals have their own contribution rules. Changing mode does not grant retroactive permission. Project names, task labels, raw histories, model names, receipts and private notes stay out of the aggregate. A small group can still reveal outcomes. Keep both files private. Respect owner edits and check skipped refreshes. Existing projects need a reviewed update with Sage enabled.

## Adaptive Coaching and Collective Intelligence

Tracked Work starts with accountable task closures. Last 30 Days uses local calendar dates. All Time retains earlier sparse observations. The trend charts show the last seven calendar days within each selection. The Academy budget and Library inventory remain live. Main refreshes eligible counts on the same account. Older summaries need a project refresh for the new periods.

Sage uses recent competency setbacks to target a practical exercise. Check proposed guidance against current authority, recurring mistakes, a changed case and a nearby control. Retire outdated guidance only after review. Follow the existing universal proposal workflow for validated, generalized lessons. Never transmit a private brief or automatically approve shared changes.

Use known model and release identities. Sage stamps the helper release and a role instruction marker. Record an instructions checkpoint when guidance changes. Supply `--instruction-version` when an authoritative identifier is available. Report each used skill or supply `--no-skills` only for confirmed non-use. Omission stays unknown. Performance compares groups of five per side for complete measures, including goal partners, skills, models and setting changes. An unlisted partner may be unreported. These associations do not establish cause. Inspect regressions locally before recommending changes. Main receives aggregate comparison counts, never task, model, skill or project names.

## Skill Toolkits and Performance

Read the [assigned method](../thoth-goal/references/specialist-methods.md) when it applies. Follow [Skill Receipts](../thoth-goal/references/coordination.md#skill-receipts) on every tracked task. Sage uses actual receipts, including multiple skills per owner. A brief does not prove activation. Record measured skill tokens only when directly attributable. A task's total tokens and work seconds remain separate. Examples below use the same trusted absolute path, project root and permissions as the ledger above.

```text
python -I sage.py skills status --role builder
python -I sage.py ledger skills --assignment b17 --skill l2-invariant-check@1=helped
python -I sage.py skills health
python -I sage.py skills distill --role designer --skill l2-visual-fidelity@1
python -I sage.py skills use --assignment q17 --skill l2-regression-hunter@1
python -I sage.py skills exam --role builder --skill l2-invariant-check@1
```

The status report shows preferred workflows, conditional tools, experimental methods, reviewed recommendations, retired revisions and decisions. The compact brief can omit lower-priority entries. A method ending in `@1` refers to the first Thoth adaptation. Never attribute it to an upstream package unless that package actually ran. Examples of conditional providers include Microsoft Docs and OpenAI Docs. Check the provider prerequisites before use.

Open **Performance**, then **Skill Performance**. Coverage distinguishes reported use, confirmed nonuse and unknown tasks. Expand a specialist for first pass, correctness, redos, time, tokens and sample counts. Results for a skill include tasks shared with other skills. Adding those rows double-counts shared work. Main receives additive counts for tasks with and without skills, excluding names, ratings, trial details and project text. Older summaries with no breakdown contribute unknowns. Periods filter work, while trials and local decisions retain their full history.

Use `brief --stack` when the assignment has a clear context. Choose `web`, `api`, `microsoft`, `openai` or `other`. Task class, stack, risk and recent ratings guide ordering. Project requirements always apply. The 2,450-byte brief favors relevant sources over extra suggestions. Weekly and monthly reviews check the shipped procedures and workflow identities for missing, changed or duplicate guidance, check for stale use after 90 days and flag gaps in reporting. Verify conditional dependencies in the host. A file on disk does not prove activation.

`skills distill` previews a short, versioned procedure, source digest and word counts. A changed or missing source blocks the card. Compare a proposed shorter version against the complete procedure on a target and nearby control with `compare-guides`. Require independent approval and measured outcomes before replacing guidance. `skills use` invokes the reviewed card for an open assignment and automatically records one receipt with an unknown effect. Use only for work applying that method. Record the effect when known. Repeated requests cannot multiply the credit. Retired methods stay out of suggestions.

A trusted local adapter can submit a minimized completed invocation on standard input to `ledger invocation`. Only after explicit permission for direct metering and adapter use, enable `model-source on` and `skills adapter on`, then open the assignment with `--direct`. Require an exact local session, thread, assignment, versioned external skill and SHA-256 event identifier. The JSON fields are `session`, `thread`, `assignment`, `skill`, `event` and `completed` set to true. No other fields are accepted. Overlapping direct assignments prevent attribution. Disabled metering or automation revokes the adapter. No adapter is installed and no general telemetry exporter is enabled. Without a trusted completion signal, use the owner's receipt. Check `ledger status` for open assignments missing skill evidence.

For an individual comparison Sage matches role, task class, stack when supplied, risk, known model, release and instruction revision. Both sets must have identical companion skills with exactly one added skill. Confirmed nonuse can serve as an empty set. Each metric needs five complete observations per side. Replaying a task cannot create a second sample. Inspect the matched comparisons before acting on a warning.

### Collective Method Review

A combination earns a local retest suggestion only when it improves first pass, correctness or rework against every one-skill omission with no observed regression. Sage needs five matched tasks per group. The comparison flags missing costs and withholds a suggestion for a measured cost increase over 10%. These are associations.

Anonymous method voting is off by default. With separate permission in a participating private project or non-isolated Main, use `skills sharing on`. Check with `skills sharing status`. Only later eligible project observations can vote. One fixed public method code per role and period carries a favorable, inconclusive or adverse count. The most cautious result wins within a project. No private skill names, ratings, task labels or project text travel with the count. Main proposes a retest after at least three favorable projects, more favorable than inconclusive, and no adverse result. A proposal cannot change a default. `skills sharing off` withdraws votes. Leaving participation or disabling automation also revokes consent. Older evidence stays local when rejoining.

### Method Trials

During authorized Academy review, query `academy --next --with-skills`. A project-level first miss or use of the experimental revision makes a method eligible for practice. Sage interleaves eligible work tests and ordinary pairs under the same reservation, isolation, automation and daily limits. The trusted Main runner handles execution when configured. Other authorized reviewers can preview locally using `skills screen`. A preview spends no tokens and grants no model access.

The work test compares two fresh sessions on the same synthetic assignment. Only one receives the short card. Each specialist submits a small work product, such as a filter, a set of regression tests, a contract or a dispatch plan. Three private checks grade the result without executing submitted code. The scorer accepts one JSON object on standard input with strings keyed by `baseline` and `candidate`, each up to 2,000 UTF-8 bytes. It keeps check results, costs, settings and a replay digest. Malformed submissions block graduation. Keep timing and usage in launch order. Sage aligns them by arm for storage. A promising first pair earns a new example with order reversed. Both pairs must improve at least one check, pass all candidate checks, preserve settings and stay within 10% of baseline tokens and the pair allowance. Require independent acceptance. An old quiz alone cannot qualify a new recommendation. Historical decisions remain available.

For optional quick practice, `skills screen` uses a fixed, digest-checked decision rule and three synthetic questions per arm. Both fresh sessions see the same task, nearby control and transfer probe. One receives the rule. A promising result earns a second pair with new questions and reversed order. Keep the same model, effort, procedure and release. The candidate must answer all three correctly in each round, improve at least one answer, lose none and stay within 10% of baseline tokens and the pair allowance. One tie across all probes ends the screen without promotion. Retain missing or incomplete charges. Never replace a first answer with a repaired result.

A multiple-choice screen checks judgment. It cannot establish that a host loaded a skill, that real retrieval succeeded or that a full implementation improved. Before recommending adoption, run [L2 Skill Trial](../thoth-goal/references/l2-skill-trial.md) on representative work with an independent reviewer. Use [L2 Recall Check](../thoth-goal/references/l2-recall-check.md) for fresh retrieval and [L2 Invariant Check](../thoth-goal/references/l2-invariant-check.md) for a deterministic transformation.

### Graduation and Retirement

Require an actual authorized independent review with a separate local receipt. The helper checks role separation and receipt identity. It cannot authenticate a reviewer. For example, after two successful rounds and a favorable practical review, record the decision once.

```text
python -I sage.py skills review --role builder --skill l2-invariant-check@1 --reviewer inquisitor --decision graduate --evidence review17
```

Use `retire` for an observed or tested revision that should leave recommendations. Use `reverse` with a new receipt to undo the latest decision after rechecking the evidence. A new revision needs new evidence. A warning suspends a graduate's recommendation for investigation. Sage looks for conflicting revisions or ratings, five neutral ratings, repeated hindrance, deteriorating outcomes and matched cost increases of at least 20%. Check the examples before assuming a cause. Retiring a method preserves its evidence, files and required project workflows.

These decisions stay local. Share a generalized lesson only under the existing contribution rules. Use independent review and the normal release and reviewed update process to change a shared default. No trial rewrites instructions or installs an external package.
