# Sage Guide

Sage coaches all eleven specialists, including Sage. Use a local role pass for routine assessment. Ask QA to verify conclusions and Chief to decide changes. Scribe preserves decision history. Never let an assessment change policy, erase a lesson or publish anything on its own.

## Start With a Question

For a repeated correction, trace the first missed step. Was the guidance missing, hard to find, obsolete, misunderstood, contradicted or applied without verifying the result? Check handoffs and tool availability before attributing a mistake. For a milestone, compare similar tasks and inspect missed opportunities as well as successful recall. Skip a separate session for routine successes. Record only authorized measurements with verifiable sources.

Run the trusted installed `scripts/sage.py` next to this guide with Python 3.11+ in isolated mode from the exact project root. Use an absolute path to a verified copy. The examples abbreviate that path as `sage.py`. Use `--help` for accepted fields. If unavailable, report a manual review and any unsaved evidence. A skill name in chat routes an assistant procedure. No background job runs.

The first CLI call creates a private SQLite file under the current user's home at `.thoth-sage/journal.sqlite`. Use a trusted, access-controlled profile outside repositories and synchronized folders. The local account is the trust boundary. Project separation uses a hash of the resolved checkout path and filesystem identity. Moving a checkout creates a new scope. Restoring an old filesystem identity can expose previous records. Do not reuse project directories for other projects. No conversation capture or network access is required. Never include secrets, personal details, raw history or confidential content in measurements. Use opaque local evidence references. Historical entries are retained until the user explicitly requests removal. Respect existing retention restrictions and opt-outs. Never reconstruct removed content.

## Evaluate Outcomes

For `$thoth-sage report`, `health` or `benchmark`, confirm permission to use the local journal. Use role names in lowercase including `chief` for new observations. Keep existing coordinator records unchanged. Save authoritative lessons with Thoth Learn. The journal holds observations about those lessons, never a second policy copy.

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

## Collect and Contribute

Choose a contribution mode with the project owner. Check `status` first. Run `configure isolated`, `configure suggest`, `configure private` or `configure manual` only after authorization. Check status again. Isolated blocks contribution and collection. Suggest is the default and requires approval of the exact candidate. Private permits submission to the local inbox when running the contribution procedure. Manual allows an approved export to standard output only. Changing a mode controls future submissions and does not revoke earlier contributions.

Keep task details within their task, project rules in their mapped authority and personal preferences in authorized private guidance. Only a validated or adapted, genuinely reusable lesson may be marked `--scope universal`. Local Sage generalizes it to a bounded combination of context, problem, change, destination and exception. Review the complete combination for sensitivity even when no project name appears. Unsupported ideas stay local. Never encode free text through field selections.

```text
python -I sage.py collect --event trial-24 --context maps --problem inconsistent-design --change reuse-reference --destination charter --exception accessibility
```

For `$thoth-sage collect`, show the candidate and digest. For `$thoth-sage contribute`, replace collect with contribute, retain identical arguments and add `--approve DIGEST` after explicit approval in Suggest. Private still requires a project-authorized operation. Manual uses `export` with the same approval. Confirm the destination before transferring an export. Only the bounded candidate travels. Local support counts represent distinct checkout paths and can include copies of one project. Manual imports do not add verified support counts. An isolated main checkout rejects imports.

## Review in Main Thoth

Only the owner designates the trusted main checkout. Run `register-main` once there with explicit authority. Use `review` for the private inbox and history. For an approved manual import pass the exported JSON on standard input to `import --approve DIGEST`. Treat incoming suggestions as hypotheses. Group equivalent candidates, seek contrary examples and test a small change on a synthetic fixture without copying source-project data.

Use `decide ID STATE --evidence REFERENCE` to record inbox to review, review to experiment, experiment to review or accepted, or rejection before acceptance. Accepted proposals can become published or superseded. Published proposals can be superseded. Acceptance, publication and supersession require separate `--qa REFERENCE` and `--chief REFERENCE` from actual reviews. These are references to check, not signatures. Keep failed experiments. Record release pins only after independent verification. No command edits a charter or publishes a release.

Chief assigns the approved change to the domain owner. Prefer a regression test or helper fix for deterministic mistakes. Consolidate shared rules, keep uncommon details in references and remove obsolete advice only after comparison. Follow the project's reviewed release and update policy. Test clean installation and reviewed upgrades against preserved local decisions. Verify the published channel and compare subsequent work. Assess Sage by improvements that survive these checks and by recommendations it should have declined.
