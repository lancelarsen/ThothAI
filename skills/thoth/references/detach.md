# Detach Thoth

Use Coordinator for an explicit request to stop using Thoth in the selected project. A request to inspect removal options calls for review; an authorized detach can proceed through a concrete reviewed result without another confirmation. Removing project history, relocating edited files, and uninstalling independent global skills are separate requests.

## Establish Capability and State

Use an already trusted local helper outside the checkout. Inspect its identity and command help before relying on detach support. This procedure does not implement the command; if the helper lacks it or cannot read existing records, state the compatibility gap and preserve the installation. Do not substitute filesystem deletion, repository cleanup, or an unreviewed download.

Inspect the current task, project/storage binding, installation status, pending transactions, and relevant edits. Use existing-only access. Recover a pending transaction through its saved receipt before starting another operation. Missing private state calls for diagnosis, not initialization.

The detach executor may be newer than the last installed release. Keep both identities distinct and retain the compatible executor outside the project for recovery. Detach does not upgrade the installed release. An older helper is not guaranteed to understand the new receipt even after rollback.

## Prepare and Inspect Review

For a helper supporting detach request version 1, prepare exactly these fields from current supported helper output and private-state inspection:

| Field | Value |
| --- | --- |
| `schemaVersion`, `recordType` | `1`, `detach-request` |
| `projectId`, `checkoutId`, `taskId` | Actual installed project/checkout and current task identities. |
| `expectedInstallationDigest` | `installation.installationDigest` from current `setup status --json`. |
| `expectedInstalledPinDigest` | `installation.installedHelperPinDigest` from that status, only when `installedHelperPinStatus` is `validated`. |
| `expectedExecutorPinDigest` | `pin.digest` from the selected trusted executor's `helper --json`. |

Use the helper's exact supported input conventions. Do not guess identifiers, treat editable project JSON as private authority, or add caller-selected deletion paths. If a required identity cannot be obtained through the supported interface, report the gap.

Status validates the installed identity against its private retained baseline and installed version. It does not authenticate the publisher or assert that the executor matches that installed release. A missing or invalid private pin is a diagnosis; an edited live pin is not a substitute. A compatible executor can report the private identity even when the project copy has drifted.

Run `detach review` with the selected project/storage and bounded request input. Inspect which files and routing spans will be removed, which edited or ambiguous assets will remain, which ownership entries will be released, and which controls stay for recovery. Resolve unsupported ownership, unsafe paths, or marker collisions before apply; do not bypass refusals by editing private state.

Explain any retained discoverable skills or routing. Edited instructions can remain active and may refer to removed files. Removing files does not prove that a running host discarded cached instructions. Preserve these edits in place unless a separate authorized change specifies otherwise.

## Apply and Recover

For authorized detach, run `detach apply` with the same request and the review's exact `--expected-review` digest. The helper must revalidate current state. A stale result requires a new review; it does not justify weakening freshness checks.

Retain the transaction ID and inspect the result through `setup status`. If acknowledgment is lost or work is interrupted, use that original receipt with `setup resume` or `setup rollback` as appropriate to the requested outcome. Check actual worker state before retrying. Do not start another detach merely because a tool call timed out.

A completed detach changes the installation digest. A later repeat uses current identities; the original request is stale. An intact marker permits a no-change repeat. A missing or altered live marker must still leave the private detached decision authoritative and block ordinary reenrollment; diagnose its drift rather than deleting more files or running setup again.

Rollback can refuse when files were edited or replaced after detach, including files whose bytes were preserved but ownership was released. Report the conflict and preserve those edits. Keep the compatible executor and private recovery records available.

## Report the Outcome

Report the actual status and receipt, removed content, released ownership, retained edits and instructions, control drift, and any required recovery. Distinguish reviewed from applied and a no-change repeat from a refused mismatch. State checks actually performed.

Project guides, learning, removal guards, and external history remain retained. A lesson tied to a removed dependency may become stale; preserving its bytes does not establish current applicability. Detach does not erase history or disable independent global providers. Reattachment requires an explicit supported transition and is not an ordinary setup retry.
